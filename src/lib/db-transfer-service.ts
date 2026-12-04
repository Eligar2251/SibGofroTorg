// =========================================================
// FILE: src/lib/db-transfer-service.ts
// Серверная часть переноса данных между двумя удалёнными базами:
// проверка готовности, сверка содержимого и сам перенос.
//
// Перенос опирается на существующие SQL-функции базы:
//   sgt_export_app_data()  — снимок всех таблиц public;
//   sgt_restore_app_data() — транзакционная замена данных в целевой базе.
// Обе создаются общей миграцией supabase/FULL_DATABASE_MIGRATION.sql.
//
// БЕЗОПАСНОСТЬ
//   • перенос полностью заменяет таблицы в целевой базе;
//   • перед переносом сверяются схема и число строк;
//   • автокопирование на время переноса должно быть выключено;
//   • подтверждение полной замены обязательно (confirmReplace).
// =========================================================

import {
  captureFullSnapshot,
  effectiveSource,
  restoreFullSnapshotTargets,
  markReplicaCopied,
  type FullSnapshot,
} from "./full-backup";
import { resolveSupabaseCredentials } from "./db-runtime-config";
import { looksLikePublicKey } from "./supabase-key-role";
import { createDirectSupabaseClient } from "./supabase-server-engine";
import {
  buildTransferPlan,
  compareSnapshots,
  describeComparison,
  type BackendStatus,
  type TransferBackend,
  type TransferComparison,
  type RestoreReport,
  describeRestoreReport,
  type TransferPlan,
} from "./db-transfer";

/** Как база выглядит снаружи: нужен Supabase-совместимый REST-адрес. */
export function backendLabel(target: TransferBackend): string {
  return resolveSupabaseCredentials(target).label;
}

/** Две базы не должны совпадать по адресу — иначе перенос бессмыслен. */
export function sameBackendAddress(a: TransferBackend, b: TransferBackend): boolean {
  const left = resolveSupabaseCredentials(a);
  const right = resolveSupabaseCredentials(b);
  if (!left.url || !right.url) return false;
  return left.url.replace(/\/+$/, "") === right.url.replace(/\/+$/, "");
}

interface ApiSchema {
  tables: string[];
  rpcFunctions: string[];
}

/**
 * Читает схему API базы (PostgREST OpenAPI).
 *
 * Один запрос даёт и список таблиц, и список RPC-функций: наличие
 * sgt_export_app_data / sgt_restore_app_data означает, что общая
 * миграция применена и база готова к переносу.
 */
async function fetchApiSchema(
  url: string,
  key: string,
  timeoutMs = 8_000
): Promise<ApiSchema | null> {
  const clean = url.replace(/\/+$/, "");
  // Ключ отправляем в `apikey` — этого достаточно и Supabase, и
  // своему PostgREST.
  //
  // Заголовок `Authorization` добавляем ТОЛЬКО для классических
  // JWT-ключей (три части через точку). Для новых ключей Supabase
  // (`sb_secret_…`, `sb_publishable_…`) это не JWT: сервер такой
  // заголовок не разбирает и отвечает отказом, из-за чего база
  // выглядит недоступной. Для своего PostgREST с ключом-строкой
  // (не JWT) — то же самое.
  const isJwtKey = key.split(".").length === 3;
  const headers: Record<string, string> = {
    apikey: key,
    Accept: "application/openapi+json",
  };
  if (isJwtKey) headers.Authorization = `Bearer ${key}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${clean}/rest/v1/`, {
      headers,
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const spec: any = await response.json();
    const definitions =
      spec?.definitions || spec?.components?.schemas || spec?.consumes?.definitions;
    const tables: string[] = definitions && typeof definitions === "object"
      ? Object.keys(definitions)
      : [];
    const paths = spec?.paths && typeof spec.paths === "object" ? spec.paths : {};
    const rpcFunctions = Object.keys(paths)
      .filter((path) => path.startsWith("/rpc/"))
      .map((path) => path.slice("/rpc/".length));
    return { tables, rpcFunctions };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Проверяет одну базу: настроена ли, отвечает ли, применена ли миграция.
 */
export async function probeTransferBackend(
  target: TransferBackend
): Promise<BackendStatus> {
  const creds = resolveSupabaseCredentials(target);
  const label = creds.label || (target === "primary" ? "Supabase #1" : "Supabase #2");

  if (!creds.configured) {
    return {
      backend: target,
      label,
      configured: false,
      reachable: false,
      hasSchema: false,
      hasCopyFunctions: null,
      productsCount: null,
      error: "Не указаны URL и ключ (достаточно публичного anon-ключа)",
    };
  }

  if (!/^https?:\/\//i.test(creds.url)) {
    return {
      backend: target,
      label,
      configured: true,
      reachable: false,
      hasSchema: false,
      hasCopyFunctions: null,
      productsCount: null,
      error:
        "Указан не Supabase-совместимый адрес. Нужен REST-адрес (https://…supabase.co), а не строка подключения postgresql://.",
    };
  }

  const schema = await fetchApiSchema(creds.url, creds.readKey);
  if (!schema) {
    return {
      backend: target,
      label,
      configured: true,
      reachable: false,
      hasSchema: false,
      hasCopyFunctions: null,
      productsCount: null,
      error: "Нет связи с базой или она не отдаёт схему API",
    };
  }

  const hasSchema = schema.tables.length > 0;
  const rpcNames = schema.rpcFunctions;
  const hasCopyFunctions =
    rpcNames.includes("sgt_export_app_data") &&
    rpcNames.includes("sgt_restore_app_data");

  let productsCount: number | null = null;
  if (hasSchema && schema.tables.includes("products")) {
    try {
      const client = createDirectSupabaseClient(creds.url, creds.readKey, 8_000);
      const { count, error } = await client
        .from("products")
        .select("id", { count: "exact", head: true });
      productsCount = error ? null : count ?? 0;
    } catch {
      productsCount = null;
    }
  }

  // База настроена и отвечает, но служебных функций в описании схемы
  // нет. Причин две, и их надо различать:
  //   1. указан публичный ключ — PostgREST не показывает функции,
  //      выданные только service_role (миграция тут ни при чём);
  //   2. миграция применена, но PostgREST не обновил описание схемы
  //      (лечится одной строкой в SQL Editor).
  let error: string | null = null;
  if (hasSchema && !hasCopyFunctions) {
    // Адрес базы показываем: очень часто «вторая база» настроена не
    // на ту, на которой выполнили миграцию, — и человек ищет ошибку
    // там, где её нет.
    const host = (() => {
      try {
        return new URL(creds.url).host;
      } catch {
        return creds.url;
      }
    })();
    if (looksLikePublicKey(creds.readKey)) {
      error =
        "Указан публичный ключ (роль anon). Служебные функции переноса ему не выданы — их видит только service_role. " +
        "Чтобы всё работало и по URL+anon: выполните на этой базе supabase/enable_anon_access.sql " +
        "(выдаёт роли anon права на таблицы и служебные функции). " +
        "Либо возьмите секретный ключ: на своём PostgreSQL его можно подписать самому — node scripts/mint-service-key.mjs --anon <публичный ключ> --secret-file <файл с PGRST_JWT_SECRET>.";
    } else {
      error =
        "Миграция выполнена, но PostgREST не обновил описание схемы: выполните в SQL Editor этой базы NOTIFY pgrst, 'reload schema'; — и нажмите «Обновить».";
    }
    error += ` Проверен адрес: ${host}.`;
  }

  return {
    backend: target,
    label,
    configured: true,
    reachable: true,
    hasSchema,
    hasCopyFunctions,
    productsCount,
    keyIsPublic: looksLikePublicKey(creds.readKey),
    error,
  };
}

/** Снимок конкретной базы (не только рабочей). */
export async function captureBackendSnapshot(
  target: TransferBackend
): Promise<FullSnapshot> {
  return captureFullSnapshot(target);
}

/** Сверяет содержимое двух баз по числу строк в каждой таблице. */
export async function compareBackends(
  source: TransferBackend,
  target: TransferBackend
): Promise<TransferComparison> {
  const [sourceSnapshot, targetSnapshot] = await Promise.all([
    captureBackendSnapshot(source),
    captureBackendSnapshot(target),
  ]);
  return compareSnapshots(sourceSnapshot, targetSnapshot);
}

export interface TransferResult {
  source: TransferBackend;
  target: TransferBackend;
  /** Сколько строк перенесено. */
  rows: number;
  /** Сверка после переноса. */
  comparison: TransferComparison;
  /** Текстовое описание результата для человека. */
  summary: string;
  /** Отчёт базы: что перенесено, какие таблицы пропущены и почему. */
  report?: RestoreReport | null;
}

/**
 * Переносит данные из одной базы в другую.
 *
 * Порядок: план → снимок источника → сверка → замена в целевой базе →
 * повторная сверка. Если что-то расходится — перенос считается неудачным,
 * но данные в целевой базе уже заменены (восстановление транзакционное,
 * поэтому целевая база либо обновилась целиком, либо не изменилась).
 */
export async function transferBetweenBackends(
  source: TransferBackend,
  target: TransferBackend,
  options: { confirmReplace?: boolean } = {}
): Promise<TransferResult> {
  if (source === target) throw new Error("Источник и целевая база совпадают");
  if (options.confirmReplace !== true) {
    throw new Error("Подтвердите полную замену данных в целевой базе");
  }
  if (sameBackendAddress(source, target)) {
    throw new Error("Обе базы указывают на один сервер — перенос не нужен");
  }

  const [sourceStatus, targetStatus] = await Promise.all([
    probeTransferBackend(source),
    probeTransferBackend(target),
  ]);

  let comparison: TransferComparison | null = null;
  let snapshot: FullSnapshot | null = null;
  if (sourceStatus.hasSchema && targetStatus.hasSchema) {
    // Снимаем снимок источника один раз и используем его и для сверки,
    // и для переноса: так обе операции видят одни и те же данные.
    snapshot = await captureBackendSnapshot(source);
    const targetSnapshot = await captureBackendSnapshot(target);
    comparison = compareSnapshots(snapshot, targetSnapshot);
  }

  const plan: TransferPlan = buildTransferPlan(sourceStatus, targetStatus, comparison);
  if (!plan.ready) {
    throw new Error(plan.problems.join(" "));
  }

  if (!snapshot) snapshot = await captureBackendSnapshot(source);

  const results = await restoreFullSnapshotTargets(snapshot, [target]);
  const failure = results.find((r) => !r.ok);
  if (failure) {
    throw new Error(
      `Перенос в ${targetStatus.label} не выполнен: ${failure.error || "неизвестная ошибка"}`
    );
  }
  const report = (results[0]?.report as RestoreReport | null) ?? null;

  // Целевая база получила точную копию источника: помечаем её готовой
  // к переключению рабочей базы (если копия сделана из активной базы).
  if (effectiveSource() === source) {
    markReplicaCopied(target, source, `Перенос из ${sourceStatus.label}: ${snapshot.totalRows} строк`);
  }

  const after = await compareBackends(source, target);
  const details = describeRestoreReport(report);
  return {
    source,
    target,
    rows: snapshot.totalRows,
    comparison: after,
    report,
    summary:
      (after.identical
        ? `Перенос выполнен: ${snapshot.totalRows} строк. ${describeComparison(after)}`
        : `Перенос выполнен, но после переноса есть расхождения. ${describeComparison(after)}`) +
      (details ? ` Отчёт базы: ${details}.` : ""),
  };
}
