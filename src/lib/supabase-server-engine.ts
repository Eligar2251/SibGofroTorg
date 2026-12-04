import { pcLocalRoute } from "./pc-local-runtime";
import { activePcQuery } from "./pc-readonly-query";
// =========================================================
// FILE: src/lib/supabase-server-engine.ts
// Серверное ядро маршрутизации БД (только Node.js):
//   • Supabase #1 (Основной / Бегет / из переменных окружения)
//   • Supabase #2 (Облачный / Резервный Supabase, настраивается в админке)
//   • Локальная JSON-БД (.sgt-data/local-db.json — 100% автономная работа)
//   • Автоматическое аварийное переключение (Auto-Failover) при падении БД
//   • Фоновое зеркалирование изменений в локальную JSON-БД
// =========================================================

import fs from "node:fs";
import path from "node:path";

import { readFullBackupSettings } from "./full-backup-settings";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  clearDbFailoverState,
  getDbFailoverState,
  getDbRuntimeConfig,
  getSgtDataDir,
  recordDbFailover,
  resolveSupabaseCredentials,
  type DbBackendMode,
} from "./db-runtime-config";
import {
  getLocalDbSummary,
  getLocalJsonDbClient,
  type LocalJsonSupabaseClient,
} from "./local-json-db";

const SUPABASE_FETCH_TIMEOUT_MS = Number(
  process.env.SUPABASE_FETCH_TIMEOUT_MS || 8_000
);

/**
 * Окно Circuit Breaker при падении основной БД (20 секунд):
 * чтобы админка открывалась мгновенно без 8-секундных таймаутов на каждом запросе.
 */
const FAILOVER_CIRCUIT_COOLDOWN_MS = 20_000;

function getActiveCircuitFallback(): DbBackendMode | null {
  const st = getDbFailoverState();
  if (!st.activeFallbackBackend || !st.failedAt) return null;
  const elapsed = Date.now() - new Date(st.failedAt).getTime();
  // Never silently switch back from a different remote database: writes made
  // there are not replicated to the original. Local pending writes also need
  // explicit reconciliation before returning to a remote database.
  if (st.activeFallbackBackend !== "local" || getLocalDbSummary().pendingMutationsCount > 0 ||
      (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < FAILOVER_CIRCUIT_COOLDOWN_MS)) {
    return st.activeFallbackBackend;
  }
  return null;
}

/**
 * Ключ, которым подключаемся к базе.
 *
 * supabase-js всегда ставит `Authorization: Bearer <ключ>`. Свой
 * PostgREST принимает такой заголовок, только если ключ — настоящий
 * JWT: иначе сервер отвечает «invalid JWT», и база выглядит
 * недоступной. Обычно ключ anon — это JWT, но ключ можно задать и
 * строкой. Поэтому при отказе 401 запрос повторяется один раз без
 * заголовка Authorization — остаётся `apikey`, которого достаточно.
 */
function isJwtLikeKey(key: string): boolean {
  return String(key || "").split(".").length === 3;
}

function fetchWithTimeout(
  timeoutMs = SUPABASE_FETCH_TIMEOUT_MS,
  options: { key?: string } = {}
): typeof fetch {
  const { key = "" } = options;
  const keyIsJwt = !key || isJwtLikeKey(key);
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const signal = init?.signal
      ? AbortSignal.any([init.signal, controller.signal])
      : controller.signal;
    const nextInit: RequestInit = { ...init, signal };
    try {
      const response = await fetch(input, nextInit);
      if (response.status !== 401 || keyIsJwt) return response;
      // Ключ не JWT, а сервер отверг Bearer: повторяем только с apikey.
      const headers = new Headers(init?.headers || {});
      headers.delete("authorization");
      const retryController = new AbortController();
      const retryTimer = setTimeout(() => retryController.abort(), timeoutMs);
      const retrySignal = init?.signal
        ? AbortSignal.any([init.signal, retryController.signal])
        : retryController.signal;
      try {
        return await fetch(input, { ...nextInit, signal: retrySignal, headers });
      } finally {
        clearTimeout(retryTimer);
      }
    } finally {
      clearTimeout(timer);
    }
  };
}


function localServerUnavailable() {
  return { data: null, error: { code: "LOCAL_SERVER_DISABLED", message: "Серверная JSON-БД переведена в режим чтения для сохранения старых данных; рабочая БД на ПК ещё не подключена." } };
}

function remoteUnavailable(message: string) {
  return { data: null, error: { code: "DB_UNAVAILABLE", message } };
}

// A timeout or dropped connection does not prove the first database rolled
// back. Replaying a write or an RPC elsewhere could create it twice.
function unconfirmedFailoverWrite() {
  return {data:null,error:{code:"DB_FAILOVER_READ_ONLY",message:"Резервная БД выбрана автоматически только для чтения. Проверьте актуальность и явно переключите источник перед записью."}};
}
function uncertainWrite() {
  return { data: null, error: { code: "DB_WRITE_OUTCOME_UNKNOWN", message: "Связь прервалась во время записи. Она могла сохраниться в исходной БД; проверьте результат перед повтором или переключением. Автоматический повтор в другой БД отменён." } };
}

const clientCache = new Map<string, SupabaseClient>();

/**
 * Недоступные базы.
 *
 * Если сервер не отвечает, каждый запрос к нему ждёт полный таймаут
 * (8 секунд) — сайт и админка открывались «очень долго». Помечаем
 * базу недоступной на короткое время: следующие запросы падают сразу,
 * без ожидания, и приложение успевает перейти на резерв.
 */
const UNHEALTHY_TTL_MS = 15_000;
const unhealthyBackends = new Map<string, { at: number; reason: string }>();

/**
 * Отметки «база не отвечает» хранятся и на диске: приложение может
 * работать в нескольких процессах, и падение базы должно ощущаться
 * одинаково во всех.
 */
function healthFilePath(): string {
  return path.join(getSgtDataDir(), "db-health.json");
}

function loadHealthFile(): Record<string, { at: number; reason: string }> {
  try {
    const raw = JSON.parse(fs.readFileSync(healthFilePath(), "utf8"));
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

function saveHealthFile(): void {
  try {
    const dir = getSgtDataDir();
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const dest = healthFilePath();
    const tmp = `${dest}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(unhealthyBackends)), {
      encoding: "utf8",
      mode: 0o600,
    });
    fs.renameSync(tmp, dest);
  } catch {
    /* нет доступа к диску — работаем только с памятью процесса */
  }
}

export function getBackendHealth(url: string): {
  reachable: boolean;
  reason: string | null;
} {
  const rec = unhealthyBackends.get(url);
  if (rec) {
    if (Date.now() - rec.at > UNHEALTHY_TTL_MS) {
      unhealthyBackends.delete(url);
      return { reachable: true, reason: null };
    }
    return { reachable: false, reason: rec.reason };
  }
  // Читаем с диска (другой процесс мог увидеть падение).
  const fromFile = loadHealthFile()[url];
  if (!fromFile) return { reachable: true, reason: null };
  if (Date.now() - fromFile.at > UNHEALTHY_TTL_MS) return { reachable: true, reason: null };
  unhealthyBackends.set(url, fromFile);
  return { reachable: false, reason: fromFile.reason };
}

function markBackendUnhealthy(url: string, reason: string): void {
  if (!url) return;
  unhealthyBackends.set(url, { at: Date.now(), reason });
  saveHealthFile();
}

function clearBackendUnhealthy(url: string): void {
  if (unhealthyBackends.delete(url)) saveHealthFile();
}

/**
 * Состояние зеркала записи в другую базу.
 *
 * Пишем в обе базы: рабочая получает запись всегда, вторая — если
 * она доступна. Если вторая база недоступна, запись в неё не
 * уходит, но основная запись не ломается.
 */
export interface MirrorWriteState {
  enabled: boolean;
  lastAt: string | null;
  lastTarget: string | null;
  lastError: string | null;
  lastOk: boolean | null;
}

const mirrorState: MirrorWriteState = {
  enabled: false,
  lastAt: null,
  lastTarget: null,
  lastError: null,
  lastOk: null,
};

export function getMirrorWriteState(): MirrorWriteState {
  return { ...mirrorState };
}

export function createDirectSupabaseClient(
  url: string,
  key: string,
  timeoutMs = SUPABASE_FETCH_TIMEOUT_MS
): SupabaseClient {
  const cleanUrl = url.trim().replace(/\/+$/, "");
  const cleanKey = key.trim();
  const cacheKey = `${cleanUrl}::${cleanKey}::${timeoutMs}`;
  const cached = clientCache.get(cacheKey);
  if (cached) return cached;

  const client = createClient(cleanUrl, cleanKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
    global: {
      fetch: fetchWithTimeout(timeoutMs, { key: cleanKey }),
    },
  });
  clientCache.set(cacheKey, client);
  return client;
}

export function isRemoteServerFailure(errorOrThrown: any): boolean {
  if (!errorOrThrown) return false;
  const code = String(errorOrThrown.code || "");
  if (
    /^(PGRST116|PGRST204|PGRST205|23505|23503|23502|22P02|42P01|42703)$/.test(
      code
    )
  ) {
    return false;
  }

  const msg = String(
    errorOrThrown.message ||
      errorOrThrown.details ||
      errorOrThrown.hint ||
      errorOrThrown
  );

  return (
    /fetch failed|Failed to fetch|NetworkError|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENOTFOUND|UND_ERR|AbortError|aborted|socket hang up/i.test(
      msg
    ) ||
    /<!DOCTYPE html|<html|502 Bad Gateway|503 Service|504 Gateway|521 |522 |523 |524 /i.test(
      msg
    ) ||
    /connection to server|database system is (starting|shutting|in recovery)|remaining connection slots|too many clients|upstream connect error|Bad gateway|Service Unavailable|Gateway Timeout/i.test(
      msg
    )
  );
}

interface RecordedCall {
  method: string;
  args: any[];
}

/**
 * Дублирует запись во вторую удалённую базу.
 *
 * Зачем: две базы должны работать как одно целое — запись, сделанная
 * в рабочей базе, попадает и в резервную. Если резервная база
 * недоступна, запись в неё просто не уходит: основная запись при
 * этом считается успешной.
 *
 * Ошибки зеркала не ломают основную операцию — они показываются в
 * панели «База данных» как состояние зеркала.
 */
async function mirrorMutationToPeer(
  source: DbBackendMode,
  proxy: SmartQueryProxy
): Promise<void> {
  const cfg = getDbRuntimeConfig();
  mirrorState.enabled = Boolean(cfg.mirrorWritesToPeer);
  if (!cfg.mirrorWritesToPeer) return;
  if (source === "local") return;

  const peer: DbBackendMode = source === "primary" ? "secondary" : "primary";
  const peerCreds = resolveSupabaseCredentials(peer);
  const sourceCreds = resolveSupabaseCredentials(source);

  mirrorState.lastAt = new Date().toISOString();
  mirrorState.lastTarget = peerCreds.label;

  if (!peerCreds.configured) {
    mirrorState.lastOk = null;
    mirrorState.lastError = `Вторая база не настроена (${peerCreds.label})`;
    return;
  }
  if (peerCreds.url === sourceCreds.url) {
    mirrorState.lastOk = null;
    mirrorState.lastError = "Обе базы указывают на один сервер";
    return;
  }

  // Недоступная база: не тратим время на ожидание.
  const health = getBackendHealth(peerCreds.url);
  if (!health.reachable) {
    mirrorState.lastOk = false;
    mirrorState.lastError = `${peerCreds.label}: ${health.reason || "недоступна"}`;
    return;
  }

  try {
    // Короткий таймаут: зеркало не должно задерживать ответ adminке.
    const peerClient = createDirectSupabaseClient(
      peerCreds.url,
      peerCreds.readKey,
      3_000
    );
    const res = await proxy.replayTo(peerClient);
    if (res?.error) {
      const message = res.error.message || String(res.error.code || "ошибка");
      // Дубль по ключу — строка уже есть: это нормально для зеркала.
      const isDuplicate =
        res.error.code === "23505" || /duplicate key|уже существует/i.test(message);
      if (isDuplicate) {
        mirrorState.lastOk = true;
        mirrorState.lastError = null;
        return;
      }
      mirrorState.lastOk = false;
      mirrorState.lastError = `${peerCreds.label}: ${message}`;
      if (isRemoteServerFailure(res.error)) {
        markBackendUnhealthy(peerCreds.url, message);
      }
      return;
    }
    clearBackendUnhealthy(peerCreds.url);
    mirrorState.lastOk = true;
    mirrorState.lastError = null;
  } catch (e: any) {
    const message = e?.message || String(e);
    mirrorState.lastOk = false;
    mirrorState.lastError = `${peerCreds.label}: ${message}`;
    markBackendUnhealthy(peerCreds.url, message);
  }
}

class SmartQueryProxy implements PromiseLike<any> {
  private table: string;
  private calls: RecordedCall[] = [];
  private mutationOp: "insert" | "update" | "upsert" | "delete" | null = null;
  private mutationPayload: any = null;
  private hasExplicitSelect = false;

  constructor(table: string) {
    this.table = table;
  }

  private record(method: string, args: any[]): this {
    if (
      method === "insert" ||
      method === "update" ||
      method === "upsert" ||
      method === "delete"
    ) {
      this.mutationOp = method;
      this.mutationPayload = args[0];
    }
    if (method === "select") {
      this.hasExplicitSelect = true;
    }
    this.calls.push({ method, args });
    return this;
  }

  select(...args: any[]) {
    return this.record("select", args);
  }
  insert(...args: any[]) {
    return this.record("insert", args);
  }
  update(...args: any[]) {
    return this.record("update", args);
  }
  upsert(...args: any[]) {
    return this.record("upsert", args);
  }
  delete(...args: any[]) {
    return this.record("delete", args);
  }
  eq(...args: any[]) {
    return this.record("eq", args);
  }
  neq(...args: any[]) {
    return this.record("neq", args);
  }
  gt(...args: any[]) {
    return this.record("gt", args);
  }
  gte(...args: any[]) {
    return this.record("gte", args);
  }
  lt(...args: any[]) {
    return this.record("lt", args);
  }
  lte(...args: any[]) {
    return this.record("lte", args);
  }
  in(...args: any[]) {
    return this.record("in", args);
  }
  is(...args: any[]) {
    return this.record("is", args);
  }
  not(...args: any[]) {
    return this.record("not", args);
  }
  like(...args: any[]) {
    return this.record("like", args);
  }
  ilike(...args: any[]) {
    return this.record("ilike", args);
  }
  contains(...args: any[]) {
    return this.record("contains", args);
  }
  or(...args: any[]) {
    return this.record("or", args);
  }
  order(...args: any[]) {
    return this.record("order", args);
  }
  limit(...args: any[]) {
    return this.record("limit", args);
  }
  range(...args: any[]) {
    return this.record("range", args);
  }
  single(...args: any[]) {
    return this.record("single", args);
  }
  maybeSingle(...args: any[]) {
    return this.record("maybeSingle", args);
  }

  private replayOn(
    targetClient: SupabaseClient | LocalJsonSupabaseClient,
    forceSelectForMirror = false
  ): any {
    let q: any = (targetClient as any).from(this.table);
    for (const call of this.calls) {
      if (typeof q[call.method] === "function") {
        q = q[call.method](...call.args);
      }
    }
    if (
      forceSelectForMirror &&
      (this.mutationOp === "insert" || this.mutationOp === "upsert") &&
      !this.hasExplicitSelect &&
      typeof q.select === "function"
    ) {
      q = q.select("*");
    }
    return q;
  }

  /** Повторяет собранный запрос на другом клиенте (зеркало записи). */
  replayTo(targetClient: SupabaseClient | LocalJsonSupabaseClient): any {
    return this.replayOn(targetClient, false);
  }

  private async execute(): Promise<any> {
    const pc = pcLocalRoute();
    if (pc.kind === "error") return remoteUnavailable(pc.message);
    if (pc.kind === "readonly") {
      try { const local = activePcQuery(this.table,this.calls); return local.error || await this.replayOn(local.client,false); }
      catch (e) { return remoteUnavailable(`Локальная копия недоступна: ${e instanceof Error ? e.message : String(e)}`); }
    }
    const cfg = getDbRuntimeConfig();

    if (cfg.activeBackend === "local") {
      if (this.mutationOp) return localServerUnavailable();
      return await this.replayOn(getLocalJsonDbClient(), false); // legacy recovery, read-only
    }

    // Если основная БД недавно упала — в течение 20 сек мгновенно направляем
    // запросы в резерв (без задержек и зависаний страниц админки!)
    if (cfg.autoFailover) {
      const fastFallback = getActiveCircuitFallback();
      if (fastFallback === "local") return localServerUnavailable();
      if (fastFallback === "primary" || fastFallback === "secondary") {
        const fbCreds = resolveSupabaseCredentials(fastFallback);
        // Запись в отключённую базу не уходит: если исходная база
        // недоступна (это видно по прошлым запросам), запись точно до
        // неё не дошла — её можно спокойно выполнить в рабочей базе.
        // Если же соединение оборвалось посреди самой записи, исход
        // база могла сохранить её — тогда повтор небезопасен.
        const sourceCreds = resolveSupabaseCredentials(cfg.activeBackend);
        const sourceIsDown =
          sourceCreds.url !== fbCreds.url &&
          !getBackendHealth(sourceCreds.url).reachable;
        if (this.mutationOp && !sourceIsDown) return unconfirmedFailoverWrite();
        if (fbCreds.configured) {
          try {
            const fbClient = createDirectSupabaseClient(
              fbCreds.url,
              fbCreds.readKey
            );
            const fbRes = await this.replayOn(fbClient, false);
            if (this.mutationOp && fbRes?.error && isRemoteServerFailure(fbRes.error)) return uncertainWrite();
            if (this.mutationOp && !fbRes?.error) {
              // Рабочая база получила запись: вторая (недоступная) — нет.
              await mirrorMutationToPeer(fastFallback, this);
            }
            return fbRes;
          } catch (e) {
            if (this.mutationOp) return uncertainWrite();
          }
        }
        return remoteUnavailable("Резервный Supabase недоступен; запись в серверный JSON отключена.");
      }
    }

    const activeTarget = cfg.activeBackend;
    const creds = resolveSupabaseCredentials(activeTarget);

    if (creds.configured) {
      // База только что не отвечала — не ждём снова полный таймаут.
      const health = getBackendHealth(creds.url);
      if (!health.reachable) {
        return remoteUnavailable(
          `${creds.label}: ${health.reason || "недоступна"} (повтор будет через ${Math.ceil(UNHEALTHY_TTL_MS / 1000)} с)`
        );
      }
      try {
        // Ключ для чтения: секретный, если есть, иначе публичный.
        // С URL + anon-ключом сайт работает как раньше.
        const client = createDirectSupabaseClient(
          creds.url,
          creds.readKey
        );

        const res = await this.replayOn(client, false);
        if (res?.error && isRemoteServerFailure(res.error)) {
          throw new Error(res.error.message || "Supabase server unavailable");
        }
        if (!res?.error) {
          clearBackendUnhealthy(creds.url);
          if (getDbFailoverState().activeFallbackBackend) {
            clearDbFailoverState();
          }
          // Запись дублируем во вторую базу: обе работают как одно целое.
          if (this.mutationOp) {
            await mirrorMutationToPeer(activeTarget, this);
          }
        }
        return res;
      } catch (primaryErr: any) {
        if (isRemoteServerFailure(primaryErr)) {
          markBackendUnhealthy(
            creds.url,
            primaryErr?.message || String(primaryErr)
          );
        }
        if (this.mutationOp && isRemoteServerFailure(primaryErr)) return uncertainWrite();
        if (!cfg.autoFailover || !isRemoteServerFailure(primaryErr)) {
          return {
            data: null,
            error: {
              code: "DB_UNAVAILABLE",
              message: primaryErr?.message || String(primaryErr),
            },
          };
        }

        const errMsg = primaryErr?.message || String(primaryErr);

        const altTarget: "primary" | "secondary" =
          activeTarget === "primary" ? "secondary" : "primary";
        const altCreds = resolveSupabaseCredentials(altTarget);
        if (!readFullBackupSettings().enabled && altCreds.configured && altCreds.url !== creds.url) {
          try {
            const altClient = createDirectSupabaseClient(
              altCreds.url,
              altCreds.readKey
            );
            const altRes = await this.replayOn(
              altClient,
              false
            );
            if (!altRes?.error) {
              recordDbFailover(altTarget, errMsg);
              return altRes;
            }
          } catch {
            /* fallback to local */
          }
        }

        return remoteUnavailable(errMsg);
      }
    }

    if (this.mutationOp) return remoteUnavailable(`${creds.label}: параметры подключения не заданы. Запись в другую базу без проверки копии отменена.`);
    if (cfg.autoFailover) {
      const altTarget: "primary" | "secondary" =
        activeTarget === "primary" ? "secondary" : "primary";
      const altCreds = resolveSupabaseCredentials(altTarget);
      if (!readFullBackupSettings().enabled && altCreds.configured) {
        try {
          const altClient = createDirectSupabaseClient(
            altCreds.url,
            altCreds.readKey
          );
          const altRes = await this.replayOn(altClient, false);
          if (!altRes?.error) {
            recordDbFailover(
              altTarget,
              `${creds.label}: не указаны URL или service_role ключ`
            );
            return altRes;
          }
        } catch {
          /* fallback to local */
        }
      }
      return remoteUnavailable(`${creds.label}: не заданы параметры подключения`);
    }

    return {
      data: null,
      error: {
        code: "DB_NOT_CONFIGURED",
        message: `${creds.label}: укажите SUPABASE_URL и SUPABASE_SERVICE_ROLE_KEY или переключитесь на локальную JSON-БД`,
      },
    };
  }

  then<TResult1 = any, TResult2 = never>(
    onFulfilled?: ((value: any) => TResult1 | PromiseLike<TResult1>) | null,
    onRejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
  ): Promise<TResult1 | TResult2> {
    return this.execute().then(onFulfilled, onRejected);
  }
}

class SmartAdminSupabaseClient {
  from(table: string): any {
    return new SmartQueryProxy(table);
  }

  async rpc(fnName: string, args?: Record<string, any>): Promise<any> {
    const pc = pcLocalRoute();
    if (pc.kind === "error") return remoteUnavailable(pc.message);
    if (pc.kind === "readonly") return { data:null, error:{code:"PC_READ_ONLY",message:"RPC отключены в режиме чтения локальной копии."} };
    const cfg = getDbRuntimeConfig();
    if (cfg.activeBackend === "local") {
      return localServerUnavailable();
    }

    if (cfg.autoFailover) {
      const fallback = getActiveCircuitFallback();
      if (fallback === "local") return localServerUnavailable();
      if (fallback === "primary" || fallback === "secondary") return unconfirmedFailoverWrite();
    }

    const activeTarget = cfg.activeBackend;
    const creds = resolveSupabaseCredentials(activeTarget);

    if (creds.configured) {
      try {
        // Ключ для чтения: секретный, если есть, иначе публичный.
        // С URL + anon-ключом сайт работает как раньше.
        const client = createDirectSupabaseClient(
          creds.url,
          creds.readKey
        );
        const res = await client.rpc(fnName, args);
        if (res?.error && isRemoteServerFailure(res.error)) {
          throw new Error(res.error.message || "RPC unavailable");
        }
        return res;
      } catch (err: any) {
        if (isRemoteServerFailure(err)) return uncertainWrite();
        return { data: null, error: { code: "DB_UNAVAILABLE", message: err?.message || String(err) } };
      }
    }

    if (cfg.autoFailover) {
      return remoteUnavailable(`${creds.label}: не заданы параметры подключения`);
    }

    return {
      data: null,
      error: {
        code: "DB_NOT_CONFIGURED",
        message: `${creds.label}: не заданы параметры подключения`,
      },
    };
  }
}

const smartAdminClient = new SmartAdminSupabaseClient();

export function getAdminDb(): SupabaseClient {
  return smartAdminClient as unknown as SupabaseClient;
}

export function getPublicDb(): SupabaseClient {
  const pc = pcLocalRoute();
  if (pc.kind === "readonly" || pc.kind === "error") return smartAdminClient as unknown as SupabaseClient;
  const cfg = getDbRuntimeConfig();
  if (cfg.activeBackend === "local") {
    return smartAdminClient as unknown as SupabaseClient;
  }
  if (cfg.autoFailover) {
    return smartAdminClient as unknown as SupabaseClient;
  }
  const creds = resolveSupabaseCredentials(cfg.activeBackend);
  if (creds.url && (creds.anonKey || creds.serviceRoleKey)) {
    return createDirectSupabaseClient(
      creds.url,
      creds.anonKey || creds.serviceRoleKey
    );
  }
  return smartAdminClient as unknown as SupabaseClient;
}

export function getSupabaseUrl_pub(): string {
  const cfg = getDbRuntimeConfig();
  if (cfg.activeBackend === "secondary") {
    const sec = resolveSupabaseCredentials("secondary");
    if (sec.url) return sec.url;
  }
  const pri = resolveSupabaseCredentials("primary");
  return pri.url;
}

export function getSupabaseAnonKey_pub(): string {
  const cfg = getDbRuntimeConfig();
  if (cfg.activeBackend === "secondary") {
    const sec = resolveSupabaseCredentials("secondary");
    if (sec.anonKey) return sec.anonKey;
  }
  const pri = resolveSupabaseCredentials("primary");
  return pri.anonKey;
}

export function getActiveDatabaseConnectionInfo(): {
  configuredMode: DbBackendMode;
  effectiveMode: DbBackendMode;
  label: string;
  url: string;
  serviceRoleKey: string;
  /** Ключ, которым читаем базу: секретный, если есть, иначе публичный. */
  readKey: string;
} {
  const cfg = getDbRuntimeConfig();
  const pc = pcLocalRoute();
  if (pc.kind === "readonly" || pc.kind === "error") return { configuredMode:cfg.activeBackend, effectiveMode:"local", label:"Локальная копия ПК (только чтение)", url:"", serviceRoleKey:"", readKey:"" };
  const failover = getDbFailoverState();
  const effectiveMode = failover.activeFallbackBackend || cfg.activeBackend;

  if (effectiveMode === "local") {
    return {
      configuredMode: cfg.activeBackend,
      effectiveMode: "local",
      label: "Локальная JSON-БД",
      url: "",
      serviceRoleKey: "",
      readKey: "",
    };
  }

  const creds = resolveSupabaseCredentials(effectiveMode);
  return {
    configuredMode: cfg.activeBackend,
    effectiveMode,
    label: creds.label,
    url: creds.url,
    serviceRoleKey: creds.serviceRoleKey,
    readKey: creds.readKey,
  };
}

export async function probeDatabaseBackend(
  target: DbBackendMode
): Promise<{
  target: DbBackendMode;
  label: string;
  configured: boolean;
  reachable: boolean;
  latencyMs: number | null;
  productsCount: number | null;
  error: string | null;
}> {
  const started = Date.now();

  if (target === "local") {
    const pc = pcLocalRoute();
    if (pc.kind === "error") return { target, label:"Локальная копия ПК", configured:true, reachable:false, latencyMs:Date.now()-started, productsCount:null, error:pc.message };
    if (pc.kind === "readonly") {
      try { const q=activePcQuery("products",[{method:"select",args:["id",{count:"exact",head:true}]}]); const res=q.error || await q.client.from("products").select("id",{count:"exact",head:true});
        return {target,label:"Локальная копия ПК (только чтение)",configured:true,reachable:!res.error,latencyMs:Date.now()-started,productsCount:("count" in res ? res.count??null : null),error:res.error?.message||null};
      } catch(e) {return {target,label:"Локальная копия ПК",configured:true,reachable:false,latencyMs:Date.now()-started,productsCount:null,error:e instanceof Error?e.message:String(e)};}
    }
    try {
      const res = await getLocalJsonDbClient()
        .from("products")
        .select("id", { count: "exact", head: true });
      return {
        target: "local",
        label: "Локальная JSON-БД (.sgt-data/local-db.json)",
        configured: true,
        reachable: !res.error,
        latencyMs: Date.now() - started,
        productsCount: res.count ?? 0,
        error: res.error?.message || null,
      };
    } catch (e: any) {
      return {
        target: "local",
        label: "Локальная JSON-БД",
        configured: true,
        reachable: false,
        latencyMs: Date.now() - started,
        productsCount: null,
        error: e?.message || String(e),
      };
    }
  }

  const creds = resolveSupabaseCredentials(target);
  if (!creds.configured) {
    return {
      target,
      label: creds.label,
      configured: false,
      reachable: false,
      latencyMs: null,
      productsCount: null,
      error: "Не указаны URL и ключ (достаточно публичного anon-ключа)",
    };
  }

  try {
    const client = createDirectSupabaseClient(
      creds.url,
      creds.readKey,
      4_500
    );
    const { count, error } = await client
      .from("products")
      .select("id", { count: "exact", head: true });

    if (error) {
      return {
        target,
        label: creds.label,
        configured: true,
        reachable: false,
        latencyMs: Date.now() - started,
        productsCount: null,
        error: error.message || String(error.code || "Ошибка ответа БД"),
      };
    }

    return {
      target,
      label: creds.label,
      configured: true,
      reachable: true,
      latencyMs: Date.now() - started,
      productsCount: count ?? 0,
      error: null,
    };
  } catch (e: any) {
    return {
      target,
      label: creds.label,
      configured: true,
      reachable: false,
      latencyMs: Date.now() - started,
      productsCount: null,
      error: e?.message || String(e),
    };
  }
}
