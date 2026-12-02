// =========================================================
// FILE: src/lib/carton-calc-db.ts
// Серверная часть базы калькулятора гофрокартона.
//
// Два справочника в своих таблицах (supabase/migration_carton_calc.sql):
//   carton_calc_dies   — штанцформы (название и габарит A×B);
//   carton_calc_sheets — листы (название, марка картона, W×L, цена листа).
//
// Отдельной таблицы «марки картона» нет: марка живёт в строке листа.
// Площадь и цена за м² — производные, их пересчитывает сервер при
// записи, поэтому в базе они всегда соответствуют габариту и цене.
//
// Набор небольшой и меняется редко, но должен быть один на всю компанию:
// иначе два менеджера посчитают одну коробку по-разному.
//
// Пишем только через getAdminDb (service_role), поэтому RLS на таблицах
// включена без политик.
//
// ИДЕНТИФИКАТОРЫ СТРОК
// В приложении у строки свой идентификатор («f-2050x1200»). В базе
// колонка id — UUID. Чтобы строка не «размножалась» при каждой записи,
// рядом с id лежит client_id — тот же идентификатор приложения.
//
// ЗАПИСЬ БЕЗ ОКНА ПОТЕРИ ДАННЫХ
// Раньше запись шла так: сначала DELETE от всех, потом INSERT. Между
// этими двумя запросами таблица была пустой — если в этот момент
// кто-то открыл калькулятор (или запись упала), данные исчезали.
//
// Теперь порядок обратный: сначала UPSERT новых строк, и только потом
// удаление тех, которых больше нет в базе. Полностью «устаревшие»
// строки исчезают, но в базе всё это время лежит старая версия —
// прочитать её можно в любой момент, ничего не пропадёт.
//
// СТАРАЯ БАЗА: до миграции всё лежало одной записью в settings под
// ключом carton_calc_database. Миграция переносит её в таблицы, но на
// боевой базе она может быть ещё не применена — тогда getDatabase
// читает из settings, а saveDatabase пишет и туда, и в таблицы (если
// они есть). Так калькулятор работает и до, и после миграции.
// =========================================================

import { getAdminDb } from "./supabase";
import {
  CARTON_CALC_DB_KEY,
  blankDatabase,
  isCompleteDie,
  isCompleteFormat,
  parseDatabase,
  serializeDatabase,
  type CartonCalcDatabase,
} from "./carton-calc/database";
import type { CartonDie, SheetFormat } from "./carton-calc/types";

/** Максимальный размер базы в символах (защита от абсурдных данных). */
const MAX_DB_CHARS = 400_000;

export class CartonCalcDbError extends Error {
  status: number;
  /** Исходная ошибка базы — по ней видно, чего именно не хватило. */
  cause?: unknown;

  constructor(message: string, status = 500, cause?: unknown) {
    super(message);
    this.name = "CartonCalcDbError";
    this.status = status;
    this.cause = cause;
  }
}

/** Таблиц калькулятора нет вовсе — нужна миграция. */
export const HINT_TABLE_MISSING =
  "Таблиц калькулятора картона нет в базе. Выполните supabase/migration_carton_calc.sql в Supabase → SQL Editor.";

/** Таблицы есть, но в старом виде (нет новых колонок) — нужна миграция. */
export const HINT_TABLE_OLD =
  "Таблицы калькулятора картона в базе старой версии. Выполните supabase/migration_carton_calc.sql в Supabase → SQL Editor — он доведёт их до нужного вида.";

/**
 * Какая именно нехватка в схеме:
 *   «table»  — таблицы нет;
 *   «column» — таблица есть, но в старом виде (нет колонки).
 * Иначе — null: ошибка никак не про схему.
 */
export function schemaProblem(error: unknown): "table" | "column" | null {
  const source =
    error instanceof CartonCalcDbError && error.cause ? error.cause : error;
  const code = String((source as { code?: unknown })?.code ?? "");
  const message = String((source as { message?: unknown })?.message ?? "");
  if (code === "PGRST205" || /could not find the table/i.test(message)) {
    return "table";
  }
  if (code === "PGRST204" || /could not find the '.*' column/i.test(message)) {
    return "column";
  }
  return null;
}

/** Подсказка по ошибке схемы. Только про таблицы калькулятора. */
function hintIfMissing(error: unknown): string | null {
  const problem = schemaProblem(error);
  if (problem === "table") return HINT_TABLE_MISSING;
  if (problem === "column") return HINT_TABLE_OLD;
  return null;
}

/**
 * Готовы ли таблицы калькулятора к работе.
 *
 * Проверяем не только существование таблиц, но и наличие нужных колонок:
 * на базе, где таблицы остались от прошлой версии миграции, таблица есть,
 * а колонок (board_name, price_per_m2) — нет. Запись в такую таблицу
 * падает, поэтому и проверять надо по колонкам.
 */
export async function cartonCalcTablesReady(): Promise<boolean> {
  try {
    const db = getAdminDb();
    const sheets = await db
      .from("carton_calc_sheets")
      .select("id,name,board_name,w_mm,l_mm,price")
      .limit(1);
    if (sheets.error) return false;
    const dies = await db
      .from("carton_calc_dies")
      .select("id,name,a_mm,b_mm")
      .limit(1);
    return !dies.error;
  } catch {
    return false;
  }
}

/** Состояние схемы таблиц калькулятора. */
export type CartonCalcSchemaState = "ready" | "missing" | "old";

/**
 * В каком состоянии схема таблиц.
 *
 * Нужна, чтобы подсказка была точной: «таблиц нет» и «таблицы старые» —
 * разные действия (в первом случае таблиц вообще нет, во втором их надо
 * просто обновить миграцией).
 */
export async function cartonCalcSchemaState(): Promise<CartonCalcSchemaState> {
  try {
    const db = getAdminDb();
    const { error } = await db.from("carton_calc_sheets").select("id").limit(1);
    if (error) {
      return schemaProblem(error) === "table" ? "missing" : "old";
    }
  } catch {
    return "missing";
  }
  return (await cartonCalcTablesReady()) ? "ready" : "old";
}

/** Есть ли таблицы калькулятора в базе (без проверки колонок). */
export async function cartonCalcTablesExist(): Promise<boolean> {
  try {
    const db = getAdminDb();
    const { error } = await db.from("carton_calc_sheets").select("id").limit(1);
    return !error;
  } catch {
    return false;
  }
}

/* ─────────────────────────── чтение ─────────────────────────── */

interface DieRow {
  id: string;
  client_id?: string | null;
  name: string;
  a_mm: number | string;
  b_mm: number | string;
  note: string | null;
}

interface SheetRow {
  id: string;
  client_id?: string | null;
  name: string;
  w_mm: number | string;
  l_mm: number | string;
  area_m2: number | string;
  price: number | string | null;
  price_per_m2: number | string | null;
  board_name: string | null;
}

const num = (value: unknown): number => {
  if (value === null || value === undefined || value === "") return 0;
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

/* ─────────────────── маппинг строк ↔ базы (чистые функции) ─────────────────── */

/** UUID в верхнем регистре или undefined, если это не UUID. */
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Идентификатор строки, если он годится для колонки UUID.
 *
 * В колонке id — UUID, а в старой базе (settings) идентификаторы были
 * произвольными строками («b-t22b»). Такие вставить нельзя, поэтому
 * для них id не подставляется — Postgres сгенерирует новый. UUID из
 * таблицы, наоборот, сохраняем: тогда строка не меняет идентичность
 * при каждой перезаписи базы.
 */
function uuidOrUndefined(id: string | undefined): string | undefined {
  if (!id) return undefined;
  return UUID_RE.test(id) ? id : undefined;
}

/* ── устойчивые идентификаторы ──────────────────────────────────
   Из произвольной строки приложения («f-2050x1200») получается один
   и тот же UUID — всегда. Это нужно, чтобы строка при повторной
   записи оставалась той же строкой, а не плодила новые.
   ─────────────────────────────────────────────────────────────── */

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

/** 32-битный FNV-1a с заданным смещением. */
function fnv1a(text: string, seed: number): number {
  let hash = seed >>> 0;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, FNV_PRIME) >>> 0;
  }
  return hash >>> 0;
}

/**
 * UUID из строки-«затравки»: одна и та же затравка — всегда один и
 * тот же UUID. Версия 5 и вариант RFC 4122 — как у настоящих UUID.
 */
export function stableUuid(seed: string): string {
  const parts: string[] = [];
  for (let i = 0; i < 4; i += 1) {
    const seedValue = (FNV_OFFSET + Math.imul(i + 1, 0x9e3779b1)) >>> 0;
    parts.push(fnv1a(seed, seedValue).toString(16).padStart(8, "0"));
  }
  const hex = parts.join("");
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${variant}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
}

/** Случайный UUID — для строк, у которых нет своего идентификатора. */
function randomUuid(): string {
  const cryptoRef = globalThis.crypto as
    | { randomUUID?: () => string }
    | undefined;
  if (cryptoRef && typeof cryptoRef.randomUUID === "function") {
    return cryptoRef.randomUUID();
  }
  return stableUuid(`rand:${Date.now()}:${Math.random()}:${Math.random()}`);
}

/** Строка таблицы штанцформ → запись базы. */
export function dieFromRow(r: DieRow): CartonDie {
  return {
    // Идентификатор приложения (client_id) стабильнее, чем UUID базы:
    // он переживает перезапись базы, и расчёт не «отваливается».
    id: (r.client_id ?? "").trim() || r.id,
    name: r.name,
    a: num(r.a_mm),
    b: num(r.b_mm),
    note: r.note ?? "",
  };
}

/** Строка таблицы листов → запись базы. */
export function formatFromRow(r: SheetRow): SheetFormat {
  const w = num(r.w_mm);
  const l = num(r.l_mm);
  return {
    id: (r.client_id ?? "").trim() || r.id,
    name: r.name,
    boardName: r.board_name ?? "",
    w,
    l,
    price: r.price === null ? 0 : num(r.price),
  };
}

/**
 * Запись базы → строка таблицы штанцформ.
 *
 * client_id — идентификатор строки в приложении. Он не меняется при
 * перезаписи базы, поэтому приложение узнаёт «свою» строку и
 * обновляет её, а не создаёт новую.
 */
export function dieToRow(d: CartonDie, sortOrder: number, now: string) {
  return {
    id: uuidOrUndefined(d.id),
    client_id: d.id || null,
    name: d.name,
    a_mm: d.a,
    b_mm: d.b,
    note: d.note ?? "",
    sort_order: sortOrder,
    is_active: true,
    updated_at: now,
  };
}

/**
 * Запись базы → строка таблицы листов.
 *
 * ВНИМАНИЕ: price_per_m2 в базе объявлена как NOT NULL DEFAULT 0.
 * Раньше сюда писалось null, когда цена листа ещё не проставлена, —
 * и Postgres отвечал отказом («null value in column price_per_m2»).
 * Отказ ломал запись ВСЕХ листов: база молча уезжала в settings, а
 * человек видел «таблицы калькулятора недоступны». Поэтому в колонки
 * без явного NULL пишем число: цены нет — 0.
 */
export function formatToRow(f: SheetFormat, sortOrder: number, now: string) {
  const area = (f.w * f.l) / 1e6;
  const price = f.price > 0 ? f.price : 0;
  return {
    id: uuidOrUndefined(f.id),
    client_id: f.id || null,
    name: f.name,
    board_name: f.boardName ?? "",
    w_mm: f.w,
    l_mm: f.l,
    // Площадь и цена за м² — производные: пересчитываем из габарита
    // и цены за лист, чтобы в базе не лежало устаревшее.
    area_m2: area,
    price,
    price_per_m2: area > 0 && price > 0 ? price / area : 0,
    sort_order: sortOrder,
    is_active: true,
    updated_at: now,
  };
}

/**
 * Читает строки таблицы калькулятора.
 *
 * Сначала пробуем читать вместе с client_id (идентификатором строки в
 * приложении). Если такой колонки в базе нет — читаем без неё: старые
 * базы до этой миграции её не знают.
 */
async function selectRows<T>(
  db: ReturnType<typeof getAdminDb>,
  table: string,
  columns: string,
): Promise<{ rows: T[]; error: unknown }> {
  const query = (cols: string) =>
    db
      .from(table)
      .select(cols)
      .eq("is_active", true)
      .order("sort_order", { ascending: true })
      .order("name", { ascending: true });

  const withClient = await query(`${columns},client_id`);
  if (withClient.error && schemaProblem(withClient.error) === "column") {
    const plain = await query(columns);
    return {
      rows: (plain.data ?? []) as unknown as T[],
      error: plain.error,
    };
  }
  return {
    rows: (withClient.data ?? []) as unknown as T[],
    error: withClient.error,
  };
}

/**
 * Читает базу из таблиц. Возвращает null, если таблиц в базе нет
 * (миграция не применена) — тогда вызывающий читает из settings.
 */
async function readFromTables(): Promise<CartonCalcDatabase | null> {
  const db = getAdminDb();

  // client_id появился не сразу: на старых базах его нет. Тогда читаем
  // без него — идентификатором строки будет UUID базы.
  const dieRes = await selectRows<DieRow>(
    db,
    "carton_calc_dies",
    "id,name,a_mm,b_mm,note",
  );
  const sheetRes = await selectRows<SheetRow>(
    db,
    "carton_calc_sheets",
    "id,name,w_mm,l_mm,area_m2,price,price_per_m2,board_name",
  );

  if (dieRes.error) {
    if (hintIfMissing(dieRes.error)) return null;
    throw new CartonCalcDbError(
      String((dieRes.error as { message?: string })?.message) ||
        "Не удалось прочитать базу калькулятора",
      500,
    );
  }
  if (sheetRes.error) {
    if (hintIfMissing(sheetRes.error)) return null;
    throw new CartonCalcDbError(
      String((sheetRes.error as { message?: string })?.message) ||
        "Не удалось прочитать базу калькулятора",
      500,
    );
  }

  const dieRows = dieRes.rows;
  const sheetRows = sheetRes.rows;

  // Пустые таблицы — это осознанное решение человека («база пуста»),
  // поэтому отличаем «таблиц нет» (null) от «таблицы пусты» (пустая база).
  const raw = {
    version: 1,
    dies: dieRows.map(dieFromRow),
    formats: sheetRows.map(formatFromRow),
  };

  return parseDatabase(raw, { allowEmpty: true });
}

/**
 * Есть ли в базе хоть что-то: строки справочников.
 */
function hasContent(db: CartonCalcDatabase): boolean {
  return db.dies.length > 0 || db.formats.length > 0;
}

/**
 * Читает базу.
 *
 * Порядок: таблицы → старая запись в settings → значения по умолчанию.
 *
 * Почему не «таблицы, если они есть»: локальная JSON-БД создаёт любую
 * таблицу по первому обращению и не сообщает об ошибке «нет такой
 * таблицы». Поэтому пустые таблицы ещё ничего не значат — до миграции
 * база лежит в settings. Берём таблицы, только если в них есть строки;
 * иначе пробуем settings.
 *
 * Чтобы источники не расходились, при записи мы пишем одно и то же
 * в оба места: и в таблицы, и в settings. Тогда старый путь не может
 * внезапно вернуть старые данные.
 */
export async function getCartonCalcDatabase(): Promise<CartonCalcDatabase> {
  const { database } = await getCartonCalcDatabaseWithSource();
  return database;
}

/**
 * То же, но с указанием, откуда взялись данные.
 *
 * «source» нужен интерфейсу, чтобы сказать человеку, где лежит база:
 * в таблицах (миграция применена) или ещё в настройках (миграция не
 * применена). Отдельно от факта существования таблиц: локальная
 * JSON-БД создаёт таблицу по первому обращению, поэтому «таблица
 * есть» ещё не значит «данные в ней».
 */
export async function getCartonCalcDatabaseWithSource(): Promise<{
  database: CartonCalcDatabase;
  source: "tables" | "settings" | "empty";
}> {
  try {
    const fromTables = await readFromTables();
    if (fromTables && hasContent(fromTables)) {
      return { database: fromTables, source: "tables" };
    }
  } catch (error) {
    console.warn("[carton-calc] чтение из таблиц:", error);
  }

  // Таблиц нет или они пусты — старая база в settings.
  try {
    const db = getAdminDb();
    const { data, error } = await db
      .from("settings")
      .select("value")
      .eq("key", CARTON_CALC_DB_KEY)
      .maybeSingle();
    if (error) {
      console.warn("[carton-calc] чтение базы:", error.message || error);
      return { database: blankDatabase(), source: "empty" };
    }
    const raw = (data as { value?: unknown } | null)?.value;
    if (raw == null) return { database: blankDatabase(), source: "empty" };
    // allowEmpty: пустой список — это осознанное решение человека
    // («база пуста»), а не отсутствие данных. Подставлять стартовый
    // набор здесь нельзя: после сохранения чужие строки вернулись бы.
    const legacy = parseDatabase(raw, { allowEmpty: true });
    if (!hasContent(legacy)) {
      return { database: blankDatabase(), source: "empty" };
    }
    return { database: legacy, source: "settings" };
  } catch (error) {
    console.warn("[carton-calc] чтение базы:", error);
    return { database: blankDatabase(), source: "empty" };
  }
}

/* ─────────────────────────── запись ─────────────────────────── */

/** Что уже есть в таблице: по чему узнать свою строку. */
interface ExistingIndex {
  /** client_id строки → её id в базе. */
  byClient: Map<string, string>;
  /** id всех строк, которые сейчас лежат в таблице. */
  ids: string[];
}

/**
 * Читает текущие строки таблицы — чтобы узнать id уже существующих
 * строк и не создать вместо них новые.
 */
async function readExistingIndex(table: string): Promise<ExistingIndex> {
  const byClient = new Map<string, string>();
  const ids: string[] = [];
  const db = getAdminDb();

  let res = await db.from(table).select("id,client_id");
  if (res.error && schemaProblem(res.error) === "column") {
    // Старая таблица: колонки client_id ещё нет.
    res = await db.from(table).select("id");
  }
  if (res.error) {
    throw new CartonCalcDbError(
      res.error.message || `Не удалось прочитать таблицу ${table}`,
      500,
      res.error,
    );
  }

  for (const row of (res.data ?? []) as Array<{
    id?: unknown;
    client_id?: unknown;
  }>) {
    const id = typeof row.id === "string" ? row.id : "";
    if (!id) continue;
    ids.push(id);
    const client =
      typeof row.client_id === "string" ? row.client_id.trim() : "";
    if (!client) continue;
    if (!byClient.has(client)) byClient.set(client, id);
  }

  return { byClient, ids };
}

/** Строка, готовая к записи: свой id в базе и идентификатор приложения. */
interface PreparedRow {
  id: string;
  clientId: string | null;
  row: Record<string, unknown>;
}

/**
 * Раздаёт строкам идентификаторы.
 *
 * Порядок выбора id:
 *   1. строка уже есть в базе (по client_id) — берём её прежний id,
 *      чтобы это была та же строка, а не новая;
 *   2. идентификатор приложения сам UUID — берём его (строка пришла
 *      из таблицы, значит id базы ей уже знаком);
 *   3. иначе — устойчивый UUID из идентификатора приложения: тот же
 *      самый при каждой записи.
 */
function prepareRows(
  rows: Record<string, unknown>[],
  existing: ExistingIndex,
): PreparedRow[] {
  const claimedIds = new Set<string>();
  const usedClients = new Set<string>();
  const prepared: PreparedRow[] = [];

  // Шаг 1: строки, которые уже есть в базе.
  const idByClient = new Map<string, string>();
  for (const row of rows) {
    const client = typeof row.client_id === "string" ? row.client_id.trim() : "";
    if (!client || idByClient.has(client)) continue;
    const existingId = existing.byClient.get(client);
    if (!existingId || claimedIds.has(existingId)) continue;
    claimedIds.add(existingId);
    idByClient.set(client, existingId);
  }

  rows.forEach((row, index) => {
    const rawClient =
      typeof row.client_id === "string" ? row.client_id.trim() : "";
    let clientId: string | null = rawClient || null;
    let id: string | null = idByClient.get(rawClient) ?? null;

    if (!id) {
      const rawId = typeof row.id === "string" ? row.id : "";
      if (UUID_RE.test(rawId) && !claimedIds.has(rawId)) id = rawId;
    }
    if (!id) {
      const seed = clientId
        ? `client:${clientId}`
        : `row:${index}:${String(row.name ?? "")}`;
      id = stableUuid(seed);
    }
    if (claimedIds.has(id)) {
      // Такой id уже занят в этой же пачке — берём другой.
      id = randomUuid();
    }
    if (clientId && usedClients.has(clientId)) {
      // Идентификатор в базе уникален: у первой строки он остаётся,
      // у второй — пусто (иначе запись упала бы на ограничении).
      clientId = null;
    }

    claimedIds.add(id);
    if (clientId) usedClients.add(clientId);

    prepared.push({
      id,
      clientId,
      row: { ...row, id, client_id: clientId },
    });
  });

  return prepared;
}

/**
 * Ограничения таблиц калькулятора.
 *
 * Нужны, чтобы не ждать отказа от базы. Если строка правил не
 * проходит, Postgres откажет ВСЮ запись, а человек увидит
 * «таблицы калькулятора недоступны» — и не поймёт, в чём дело.
 * Своя проверка даёт точное сообщение: какая строка и какое поле.
 */
const TABLE_RULES: Record<
  string,
  { notNull: string[]; positive: string[] }
> = {
  carton_calc_sheets: {
    notNull: [
      "name",
      "board_name",
      "w_mm",
      "l_mm",
      "area_m2",
      "price_per_m2",
      "sort_order",
      "is_active",
      "updated_at",
    ],
    positive: ["w_mm", "l_mm"],
  },
  carton_calc_dies: {
    notNull: [
      "name",
      "a_mm",
      "b_mm",
      "sort_order",
      "is_active",
      "updated_at",
    ],
    positive: ["a_mm", "b_mm"],
  },
};

/**
 * Проверяет строки перед записью — по правилам самой таблицы.
 *
 * Колонки, которых нет в строке, не проверяем: у базы для них есть
 * значения по умолчанию.
 */
function validateTableRows(
  table: string,
  rows: Record<string, unknown>[],
): void {
  const rules = TABLE_RULES[table];
  if (!rules) return;
  for (const row of rows) {
    const title = String(row.name ?? "").trim() || "без названия";
    for (const column of rules.notNull) {
      if (!(column in row)) continue;
      const value = row[column];
      if (value === null || value === undefined) {
        throw new CartonCalcDbError(
          `Строка «${title}»: поле «${column}» не может быть пустым`,
          500,
        );
      }
    }
    for (const column of rules.positive) {
      const value = Number(row[column]);
      if (!Number.isFinite(value) || value <= 0) {
        throw new CartonCalcDbError(
          `Строка «${title}»: не заполнены размеры (${column})`,
          500,
        );
      }
    }
  }
}

/** Пишет строки в таблицу (upsert по id). */
async function upsertRows(
  table: string,
  prepared: PreparedRow[],
  withClientId: boolean,
): Promise<void> {
  if (!prepared.length) return;
  const db = getAdminDb();
  const payload = prepared.map((p) => {
    const row = { ...p.row };
    if (!withClientId) delete row.client_id;
    return row;
  });
  const { error } = await db.from(table).upsert(payload, { onConflict: "id" });
  if (error) {
    throw new CartonCalcDbError(
      error.message || `Не удалось сохранить таблицу ${table}`,
      500,
      error,
    );
  }
}

/**
 * Убирает строки, которых больше нет в базе.
 *
 * Вызывается ПОСЛЕ записи новых строк: пока идёт запись, в таблице
 * лежит старая версия базы — прочитать её можно в любой момент.
 *
 * Удаляем по конкретным id («этих строк больше нет»), а не «всё, кроме
 * списка оставшихся»: так случайно появившаяся рядом строка не
 * исчезнет зря.
 */
async function deleteStaleRows(
  table: string,
  existingIds: string[],
  keepIds: string[],
): Promise<void> {
  const keep = new Set(keepIds);
  const stale = existingIds.filter((id) => !keep.has(id));
  if (!stale.length) return;

  const db = getAdminDb();
  const { error } = await db.from(table).delete().in("id", stale);
  if (error) {
    throw new CartonCalcDbError(
      error.message || `Не удалось очистить таблицу ${table}`,
      500,
      error,
    );
  }
}

/**
 * Заменяет содержимое таблицы целиком — без окна, когда база пуста.
 *
 * Порядок: сначала записываем новые строки (upsert), потом убираем
 * те, которых больше нет. Поэтому в базе всё это время лежит старая
 * версия, и прочитать её можно в любой момент: данные не пропадают,
 * даже если запись прервётся на середине.
 *
 * Ошибку не «переряжаем» в подсказку про миграцию: вызывающий сам
 * разберётся, чего не хватило — таблицы или колонки, — и при нужде
 * сохранит базу в settings. Поэтому исходная ошибка БД сохраняется
 * в cause.
 */
async function replaceTable(
  table: string,
  rows: Record<string, unknown>[],
  options: { preserveClientIds?: string[] } = {},
): Promise<void> {
  const existing = await readExistingIndex(table);
  const prepared = prepareRows(rows, existing);

  // Свои правила проверяем ДО записи: база отказала бы всей пачкой
  // строк, а человек не понял бы, какую именно надо исправить.
  validateTableRows(table, rows);

  if (prepared.length) {
    try {
      await upsertRows(table, prepared, true);
    } catch (error) {
      // Колонки client_id может не быть (старая миграция) — пишем без
      // неё, идентичность строк всё равно держится на id.
      if (schemaProblem(error) !== "column") throw error;
      await upsertRows(table, prepared, false);
    }
  }

  // Строки, которые в базе есть, а записать их нельзя (не заполнены
  // размеры), сохраняем: человек их ещё дозаполнит. Удаляем только
  // те, которых в базе калькулятора больше нет.
  const keep = new Set(prepared.map((p) => p.id));
  for (const clientId of options.preserveClientIds ?? []) {
    const id = existing.byClient.get(clientId);
    if (id) keep.add(id);
  }

  await deleteStaleRows(table, existing.ids, [...keep]);
}

/**
 * Строка, которую не удалось записать в таблицы.
 *
 * Обычно это строка, которую человек ещё не заполнил: у листа не
 * проставлены размеры, у штанцформы — габарит заготовки. В базу такая
 * строка не пишется (там NOT NULL CHECK), но у человека в интерфейсе
 * она остаётся — чтобы он её дозаполнил.
 */
export interface SkippedCalcRow {
  /** Что это за строка. */
  kind: "sheet" | "die";
  /** Название строки. */
  name: string;
  /** Чего не хватает. */
  reason: string;
}

/**
 * Сохраняет базу целиком: в таблицы (если они готовы) и в запись
 * settings — чтобы калькулятор одинаково работал и до применения
 * миграции, и после.
 *
 * ГЛАВНОЕ: отсутствие таблиц (или их старый вид) — не причина отказать.
 * Раньше сохранение падало с текстом «Таблиц калькулятора картона нет в
 * базе», и человек не мог ни сохранить, ни удалить строку: база
 * оставалась в старом виде. Теперь в такой ситуации база пишется в
 * settings (как и раньше задумывалось), данные не теряются, а человек
 * получает подсказку, какую миграцию применить.
 *
 * В settings пишем всегда: это страховка и источник для переноса при
 * миграции.
 *
 * ЧЕСТНО О ПРИЧИНЕ. Раньше любой отказ от базы (в том числе «значение
 * не может быть пустым» или «нет таблицы») показывался как «таблицы
 * калькулятора недоступны» — и человек искал миграцию, хотя дело было
 * в его же данных. Теперь причина отказа возвращается отдельно
 * (storageReason / storageError), и интерфейс говорит правду.
 */
export async function saveCartonCalcDatabase(
  database: CartonCalcDatabase,
): Promise<{
  database: CartonCalcDatabase;
  /** Куда в итоге легла база. */
  storage: "tables" | "settings";
  /** Подсказка про миграцию — если таблицы недоступны. */
  notice?: string;
  /** Почему база оказалась в settings. */
  storageReason?: "missing-tables" | "old-tables" | "write-error";
  /** Текст ошибки базы — если дело в ней, а не в миграции. */
  storageError?: string;
  /** Строки, которые не удалось записать в таблицы (не заполнены размеры). */
  skipped?: SkippedCalcRow[];
}> {
  // Разбор с keepIncomplete: строка, которую человек ещё не заполнил,
  // не должна исчезать из интерфейса после сохранения.
  const clean = parseDatabase(database, {
    allowEmpty: true,
    keepIncomplete: true,
  });
  const text = serializeDatabase(clean);
  if (text.length > MAX_DB_CHARS) {
    throw new CartonCalcDbError("База получилась слишком большая", 400);
  }

  const db = getAdminDb();
  const now = new Date().toISOString();

  let storage: "tables" | "settings" = "settings";
  let notice: string | undefined;
  let storageReason:
    | "missing-tables"
    | "old-tables"
    | "write-error"
    | undefined;
  let storageError: string | undefined;

  // Строки без размеров в таблицы не пишем (там NOT NULL CHECK), но
  // сообщаем о них: человек увидит, что строка осталась у него в
  // интерфейсе незаписанной, и дозаполнит её.
  const dieRows = clean.dies.filter(isCompleteDie);
  const formatRows = clean.formats.filter(isCompleteFormat);
  const skipped: SkippedCalcRow[] = [
    ...clean.formats
      .filter((f) => !isCompleteFormat(f))
      .map((f) => ({
        kind: "sheet" as const,
        name: f.name || "Лист без названия",
        reason: "не заполнены размеры (ширина × длина)",
      })),
    ...clean.dies
      .filter((d) => !isCompleteDie(d))
      .map((d) => ({
        kind: "die" as const,
        name: d.name || "Штанцформа без названия",
        reason: "не заполнен размер заготовки (A × B)",
      })),
  ];

  const schema = await cartonCalcSchemaState();
  if (schema === "ready") {
    const diePayload = dieRows.map((d, i) => dieToRow(d, i, now));
    const sheetPayload = formatRows.map((f, i) => formatToRow(f, i, now));
    try {
      // Проверяем обе таблицы ДО записи: если одна не проходит, не
      // пишем ни одну — чтобы база не осталась наполовину обновлённой.
      validateTableRows("carton_calc_dies", diePayload);
      validateTableRows("carton_calc_sheets", sheetPayload);
      await replaceTable(
        "carton_calc_dies",
        diePayload,
        {
          // Строки, которые в базе уже есть, но записать их нельзя,
          // оставляем на месте — человек их дозаполнит.
          preserveClientIds: clean.dies
            .filter((d) => !isCompleteDie(d))
            .map((d) => d.id),
        },
      );
      await replaceTable(
        "carton_calc_sheets",
        sheetPayload,
        {
          preserveClientIds: clean.formats
            .filter((f) => !isCompleteFormat(f))
            .map((f) => f.id),
        },
      );
      storage = "tables";
    } catch (error) {
      // Таблицы есть, но записать в них не вышло: старая схема, RLS или
      // чужая ошибка. Данные не теряем — пишем в settings.
      const problem = schemaProblem(error);
      console.warn(
        "[carton-calc] запись в таблицы не удалась, сохраняем в settings:",
        error,
      );
      if (problem === "column") {
        storageReason = "old-tables";
        notice = HINT_TABLE_OLD;
      } else if (problem === "table") {
        storageReason = "missing-tables";
        notice = HINT_TABLE_MISSING;
      } else {
        storageReason = "write-error";
        storageError =
          error instanceof Error
            ? error.message
            : String((error as { message?: string })?.message ?? error);
      }
    }
  } else {
    // Миграция не применена (или таблицы в старом виде) — пишем в
    // settings и говорим, что надо применить миграцию. Ошибкой это не
    // считаем: работать можно.
    storageReason = schema === "missing" ? "missing-tables" : "old-tables";
    notice = schema === "missing" ? HINT_TABLE_MISSING : HINT_TABLE_OLD;
    console.warn("[carton-calc] таблицы не готовы — сохраняем в settings");
  }

  // Запись в settings — страховка: оттуда база переедет в таблицы при
  // миграции. Если таблицы уже записались, сбой тут не означает потерю
  // данных — поэтому молча заносим в лог и не срываем сохранение.
  try {
    const { error } = await db.from("settings").upsert(
      {
        key: CARTON_CALC_DB_KEY,
        value: text,
        updated_at: now,
      },
      { onConflict: "key" },
    );
    if (error) {
      throw new CartonCalcDbError(
        error.message || "Не удалось сохранить базу",
        500,
        error,
      );
    }
  } catch (error) {
    if (storage === "tables") {
      // Данные уже в таблицах — сохранение состоялось.
      console.warn(
        "[carton-calc] резервная копия в settings не обновилась:",
        error,
      );
    } else {
      if (error instanceof CartonCalcDbError) throw error;
      const message =
        (error as { message?: string })?.message || "Не удалось сохранить базу";
      throw new CartonCalcDbError(message, 500);
    }
  }

  return {
    database: clean,
    storage,
    notice,
    ...(storageReason ? { storageReason } : {}),
    ...(storageError ? { storageError } : {}),
    // О пропущенных строках говорим, только когда база легла в таблицах:
    // в settings она записалась целиком, ничего не потеряно.
    ...(storage === "tables" && skipped.length ? { skipped } : {}),
  };
}
