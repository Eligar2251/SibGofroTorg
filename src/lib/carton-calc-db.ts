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

/**
 * Сколько строк читаем за один запрос к базе.
 *
 * PostgREST отдаёт не больше db-max-rows строк за ответ, поэтому
 * таблицу читаем постранично — иначе часть строк (а с ней и держателей
 * client_id) осталась бы незамеченной, и запись снова вставила бы
 * вторую строку с тем же идентификатором.
 */
const READ_PAGE_SIZE = 200;

/**
 * Предохранитель: больше стольких страниц за один проход не читаем.
 *
 * Таблицы калькулятора маленькие, страниц обычно одна. Ограничение
 * нужно на случай испорченной базы с миллионами строк: лучше лишняя
 * страница не доехать, чем зависнуть на чтении. О неполном чтении
 * пишем в журнал — видно, что строки могли не попасть в список.
 */
const READ_MAX_PAGES = 100;

/**
 * Сколько client_id искать за один запрос.
 *
 * В адрес запроса помещается не бесконечно много значений, поэтому
 * идентификаторы ищем частями. Внутри части ответ читается
 * постранично (см. READ_PAGE_SIZE) — иначе PostgREST срезал бы его
 * по db-max-rows, и часть держателей осталась бы незамеченной.
 */
const HOLDER_CHUNK = 50;

/**
 * Сколько id удалять за один запрос.
 *
 * В адрес запроса помещается не бесконечно много значений, поэтому
 * удаление идёт частями.
 */
const DELETE_CHUNK = 100;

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
 * В таблицах скопились строки с одинаковым идентификатором.
 *
 * Такое бывает после неудачной записи или ручной правки: уникальный
 * индекс по client_id не даёт базе принять новую строку. Помогает
 * пересборка: файл supabase/migration_carton_calc_reset.sql удаляет
 * таблицы калькулятора, создаёт их заново и возвращает базу из
 * резервной копии в настройках.
 */
export const HINT_RESET_CALC_TABLES =
  "В таблицах калькулятора скопились строки с одинаковым идентификатором. Выполните в Supabase → SQL Editor файл supabase/migration_carton_calc_reset.sql — он удалит таблицы калькулятора, создаст их заново и вернёт базу из резервной копии в настройках.";

/**
 * Текст ошибки базы — вместе с подробностями.
 *
 * PostgREST отдаёт в message короткую причину («duplicate key value
 * violates unique constraint …»), а в details — что именно совпало
 * («Key (client_id)=(f-1) already exists.»). Человеку нужен весь
 * текст: по одному message непонятно, какая строка мешает.
 */
export function dbErrorText(error: unknown): string {
  const source =
    error instanceof CartonCalcDbError && error.cause ? error.cause : error;
  const message =
    error instanceof Error
      ? error.message
      : String((source as { message?: unknown })?.message ?? error ?? "");
  const details = String((source as { details?: unknown })?.details ?? "").trim();
  const hint = String((source as { hint?: unknown })?.hint ?? "").trim();
  const parts = [String(message ?? "").trim()];
  if (details && !parts[0].includes(details)) parts.push(details);
  if (hint && !parts.join(" ").includes(hint)) parts.push(hint);
  return parts.filter(Boolean).join(" — ");
}

/**
 * Отказ базы именно из-за одинакового client_id.
 *
 * Сообщение Postgres: «duplicate key value violates unique constraint
 * "idx_carton_calc_sheets_client_id"». По нему мы понимаем, что
 * нужна пересборка таблиц, а не миграция.
 */
export function isDuplicateClientIdError(error: unknown): boolean {
  const source =
    error instanceof CartonCalcDbError && error.cause ? error.cause : error;
  const text = [
    String((error as { message?: unknown })?.message ?? ""),
    String((source as { message?: unknown })?.message ?? ""),
    String((source as { details?: unknown })?.details ?? ""),
    String((source as { hint?: unknown })?.hint ?? ""),
  ]
    .join(" ")
    .toLowerCase();
  if (!text.includes("duplicate key")) return false;
  return text.includes("client_id") || text.includes("idx_carton_calc");
}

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
 *
 * Читаем постранично: PostgREST отдаёт не больше db-max-rows строк за
 * ответ, а без этого человек увидел бы в калькуляторе только часть
 * базы (и сохранение «съело» бы остальные строки).
 */
async function selectRows<T>(
  db: ReturnType<typeof getAdminDb>,
  table: string,
  columns: string,
): Promise<{ rows: T[]; error: unknown }> {
  // Порядок закреплён до конца (включая id): иначе страницы могли бы
  // пересекаться, и часть строк терялась бы.
  const query = (cols: string, from: number, to: number) =>
    db
      .from(table)
      .select(cols, { count: "exact" })
      .eq("is_active", true)
      .order("sort_order", { ascending: true })
      .order("name", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to);

  const withClient = await readAllPages<T>(table, (from, to) =>
    query(`${columns},client_id`, from, to),
  );
  if (withClient.error && schemaProblem(withClient.error) === "column") {
    return readAllPages<T>(table, (from, to) => query(columns, from, to));
  }
  return { rows: withClient.rows, error: withClient.error };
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
  /** id строки → её client_id. Нужно, чтобы освободить занятый client_id. */
  clientById: Map<string, string>;
}

/** Страница ответа базы — то, что нужно для постраничного чтения. */
interface PageResult {
  data: unknown;
  error: { message?: string } | null;
  count?: number | null;
}

/**
 * Читает всё содержимое таблицы — страницами до конца.
 *
 * PostgREST (db-max-rows) отдаёт не больше N строк за ответ, поэтому
 * простой select без постраничного чтения видел только первые N строк
 * таблицы. Дальше держатель client_id в список не попадал — и запись
 * вставляла НОВУЮ строку с тем же client_id, а база отвечала отказом:
 *
 *   duplicate key value violates unique constraint
 *   "idx_carton_calc_sheets_client_id"
 *
 * Сверяемся с общим числом строк (count): пока страницы не кончились —
 * берём следующую. Порядок строк должен быть закреплён запросом,
 * иначе страницы могли бы пересекаться.
 */
async function readAllPages<T>(
  table: string,
  fetchPage: (from: number, to: number) => PromiseLike<PageResult>,
): Promise<{ rows: T[]; error: unknown }> {
  const rows: T[] = [];
  let total: number | null = null;
  let from = 0;

  for (let page = 0; page < READ_MAX_PAGES; page += 1) {
    const res = await fetchPage(from, from + READ_PAGE_SIZE - 1);
    if (res.error) return { rows: [], error: res.error };
    const data = (res.data ?? []) as unknown as T[];
    if (typeof res.count === "number") total = res.count;
    rows.push(...data);
    from += data.length;
    if (!data.length) break; // страниц больше нет
    if (total !== null && rows.length >= total) break; // прочитано целиком
  }

  if (total !== null && rows.length < total) {
    console.warn(
      `[carton-calc] ${table}: прочитано ${rows.length} строк из ${total} — список неполный`,
    );
  }
  return { rows, error: null };
}

/**
 * Читает таблицу ЦЕЛИКОМ — постранично.
 *
 * Порядок закреплён по id: иначе страницы могли бы пересекаться.
 */
async function readTableRows(
  table: string,
  columns: string,
): Promise<Array<Record<string, unknown>>> {
  const db = getAdminDb();
  const res = await readAllPages<Record<string, unknown>>(
    table,
    (from, to) =>
      db
        .from(table)
        .select(columns, { count: "exact" })
        .order("id")
        .range(from, to),
  );
  if (res.error) {
    const error = res.error as { message?: string };
    throw new CartonCalcDbError(
      error.message || `Не удалось прочитать таблицу ${table}`,
      500,
      res.error,
    );
  }
  return res.rows;
}

/**
 * Читает текущие строки таблицы — чтобы узнать id уже существующих
 * строк и не создать вместо них новые.
 *
 * Читаем ЦЕЛИКОМ (постранично): обрезанный список строк — это и была
 * причина «duplicate key value»: строка с уже занятым client_id в
 * него не попадала, и приложение вставляло вторую копию.
 */
async function readExistingIndex(table: string): Promise<ExistingIndex> {
  const byClient = new Map<string, string>();
  const ids: string[] = [];
  const clientById = new Map<string, string>();

  let rows: Array<Record<string, unknown>>;
  try {
    rows = await readTableRows(table, "id,client_id");
  } catch (error) {
    // Старая таблица: колонки client_id ещё нет.
    if (schemaProblem(error) !== "column") throw error;
    rows = await readTableRows(table, "id");
  }

  for (const row of rows) {
    const id = typeof row.id === "string" ? row.id : "";
    if (!id) continue;
    ids.push(id);
    const client =
      typeof row.client_id === "string" ? row.client_id.trim() : "";
    if (!client) continue;
    if (!byClient.has(client)) byClient.set(client, id);
    clientById.set(id, client);
  }

  return { byClient, ids, clientById };
}

/**
 * Ищет строки, которые УЖЕ держат наши client_id.
 *
 * Зачем: между чтением таблицы и записью база могла измениться (или
 * часть строк не попала в список из-за постраничного чтения). Тогда
 * строка с тем же client_id не попадала в existing.byClient — и запись
 * вставляла НОВУЮ строку с тем же client_id. А база отвечала отказом:
 *
 *   duplicate key value violates unique constraint
 *   "idx_carton_calc_sheets_client_id"
 *
 * Держатель находится точечным запросом: он обновляет именно его, и
 * строка остаётся той же строкой, а не плодит копию.
 *
 * Ответ точечного запроса тоже может быть обрезан (db-max-rows), поэтому
 * и его читаем постранично — до конца.
 */
async function readHolders(
  table: string,
  clientIds: string[],
): Promise<Array<{ id: string; client_id: string }>> {
  const wanted = [
    ...new Set(clientIds.map((c) => c.trim()).filter((c) => c.length > 0)),
  ];
  if (!wanted.length) return [];

  const db = getAdminDb();
  const found: Array<{ id: string; client_id: string }> = [];
  const wantedSet = new Set(wanted);

  // Идентификаторы ищем частями: в адрес запроса помещается не
  // бесконечно много значений. Внутри части — постранично, чтобы
  // PostgREST не срезал ответ по db-max-rows.
  for (let i = 0; i < wanted.length; i += HOLDER_CHUNK) {
    const chunk = wanted.slice(i, i + HOLDER_CHUNK);
    const res = await readAllPages<{
      id?: unknown;
      client_id?: unknown;
    }>(table, (from, to) =>
      db
        .from(table)
        .select("id,client_id", { count: "exact" })
        .in("client_id", chunk)
        .order("id")
        .range(from, to),
    );
    if (res.error) {
      // В старой таблице колонки client_id нет — искать нечего.
      if (schemaProblem(res.error) === "column") return [];
      const error = res.error as { message?: string };
      throw new CartonCalcDbError(
        error.message || `Не удалось прочитать таблицу ${table}`,
        500,
        res.error,
      );
    }
    for (const row of res.rows) {
      const id = typeof row.id === "string" ? row.id : "";
      const client =
        typeof row.client_id === "string" ? row.client_id.trim() : "";
      if (id && client && wantedSet.has(client)) {
        found.push({ id, client_id: client });
      }
    }
  }

  return found;
}

/**
 * Дописывает найденных держателей client_id в общий список строк.
 *
 * Возвращает строки, которые держат client_id, но ещё не попали в
 * индекс: по ним видно дубликаты (одним client_id владели две
 * строки) — их надо освободить перед записью.
 */
function mergeHolders(
  existing: ExistingIndex,
  holders: Array<{ id: string; client_id: string }>,
): Array<{ id: string; client_id: string }> {
  const extra: Array<{ id: string; client_id: string }> = [];
  for (const holder of holders) {
    if (!existing.ids.includes(holder.id)) {
      existing.ids.push(holder.id);
      extra.push(holder);
    }
    // Первая строка на client_id — главная: её и будем обновлять.
    if (!existing.byClient.has(holder.client_id)) {
      existing.byClient.set(holder.client_id, holder.id);
    }
    if (!existing.clientById.has(holder.id)) {
      existing.clientById.set(holder.id, holder.client_id);
    }
  }
  return extra;
}

/**
 * Освобождает client_id, который держит НЕ та строка.
 *
 * Уникальный индекс не даёт двум строкам иметь один client_id. Если
 * такой «дубликат» остался в таблице (от прежней миграции, от сбоя
 * записи или от ручной правки), новая строка с тем же client_id база
 * не примет — и откажет всей записи.
 *
 * Освобождаем client_id у лишних строк (ставим NULL): данные не
 * теряются — строка остаётся в таблице, а её содержание перезапишет
 * строка приложения с тем же client_id. NULL уникальным индексом не
 * считается, поэтому ограничение больше не мешает.
 */
async function releaseDuplicateClients(
  table: string,
  prepared: PreparedRow[],
  existing: ExistingIndex,
): Promise<void> {
  const targetByClient = new Map<string, string>();
  for (const row of prepared) {
    if (row.clientId && !targetByClient.has(row.clientId)) {
      targetByClient.set(row.clientId, row.id);
    }
  }
  if (!targetByClient.size) return;

  const release: string[] = [];
  for (const [id, client] of existing.clientById) {
    const target = targetByClient.get(client);
    if (!target) continue; // этот client_id никому не нужен
    if (target === id) continue; // это наша строка — её не трогаем
    release.push(id);
  }
  if (!release.length) return;

  const db = getAdminDb();
  // Частями: в адрес запроса помещается не бесконечно много id.
  for (let i = 0; i < release.length; i += DELETE_CHUNK) {
    const chunk = release.slice(i, i + DELETE_CHUNK);
    const { error } = await db
      .from(table)
      .update({ client_id: null })
      .in("id", chunk);
    if (error) {
      // Не смогли освободить — не ломаем запись: база сама скажет,
      // если ограничение мешает (сообщение будет точным).
      console.warn(
        `[carton-calc] не удалось освободить client_id в ${table}:`,
        error.message || error,
      );
      break;
    }
  }
}

/**
 * Освобождает client_id, которые держат ЧУЖИЕ строки.
 *
 * Вызывается, когда база отказала по уникальности: перечитываем
 * таблицу целиком (данные могли измениться между чтением и записью)
 * и снимаем client_id со строк, которые держат наш идентификатор,
 * но имеют другой id. Данные строки при этом не теряются — мы
 * ставим NULL, а её содержимое перезапишет строка приложения.
 *
 * Возвращает, сколько идентификаторов освобождено.
 */
async function freeConflictingClients(
  table: string,
  prepared: PreparedRow[],
): Promise<number> {
  const ourClients = new Set<string>();
  const ourIds = new Set<string>();
  for (const row of prepared) {
    if (row.clientId) ourClients.add(row.clientId);
    ourIds.add(row.id);
  }
  if (!ourClients.size) return 0;

  const fresh = await readExistingIndex(table);
  const release: string[] = [];
  for (const [id, client] of fresh.clientById) {
    if (!ourClients.has(client)) continue;
    if (ourIds.has(id)) continue; // это наша строка — её не трогаем
    release.push(id);
  }
  if (!release.length) return 0;

  const db = getAdminDb();
  for (let i = 0; i < release.length; i += DELETE_CHUNK) {
    const chunk = release.slice(i, i + DELETE_CHUNK);
    const { error } = await db
      .from(table)
      .update({ client_id: null })
      .in("id", chunk);
    if (error) {
      console.warn(
        `[carton-calc] не удалось освободить конфликтующий client_id в ${table}:`,
        error.message || error,
      );
      return 0;
    }
  }
  return release.length;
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
 *
 * ГЛАВНОЕ (бывшая ошибка): id, взятый у существующей строки в шаге 1,
 * НЕЛЬЗЯ тут же считать «занятым» и заменять на новый.
 *
 * Раньше для этого был один общий набор claimedIds: шаг 1 клал в него
 * id найденной строки, а второй шаг видел «id уже занят» и подставлял
 * СЛУЧАЙНЫЙ UUID. В итоге приложение вставляло НОВУЮ строку с тем же
 * client_id, а старая строка оставалась в базе — и Postgres отвечал:
 *
 *   duplicate key value violates unique constraint
 *   "idx_carton_calc_sheets_client_id"
 *
 * То есть первая запись проходила (в базе ещё не было строк с
 * client_id), а все следующие — нет. Теперь наборы разные: claimed —
 * id'ы, взятые у существующих строк (шаг 1), used — id'ы, занятые
 * именно в этой пачке (шаг 2).
 */
function prepareRows(
  rows: Record<string, unknown>[],
  existing: ExistingIndex,
): PreparedRow[] {
  const usedClients = new Set<string>();
  const prepared: PreparedRow[] = [];

  // Шаг 1: строки, которые уже есть в базе.
  const idByClient = new Map<string, string>();
  const claimed = new Set<string>();
  for (const row of rows) {
    const client = typeof row.client_id === "string" ? row.client_id.trim() : "";
    if (!client || idByClient.has(client)) continue;
    const existingId = existing.byClient.get(client);
    if (!existingId || claimed.has(existingId)) continue;
    claimed.add(existingId);
    idByClient.set(client, existingId);
  }

  // id'ы, занятые в этой пачке: каждый — только один раз.
  const used = new Set<string>();

  rows.forEach((row, index) => {
    const rawClient =
      typeof row.client_id === "string" ? row.client_id.trim() : "";
    let clientId: string | null = rawClient || null;
    // id из шага 1 — это id НАШЕЙ строки, его не отвергаем.
    let id: string | null = idByClient.get(rawClient) ?? null;

    if (!id) {
      const rawId = typeof row.id === "string" ? row.id : "";
      // Свой id базы (строка пришла из таблицы) — но только если он
      // не занят ни другой строкой этой пачки, ни существующей
      // строкой, за которой закреплён другой client_id.
      if (UUID_RE.test(rawId) && !used.has(rawId) && !claimed.has(rawId)) {
        id = rawId;
      }
    }
    if (!id) {
      const seed = clientId
        ? `client:${clientId}`
        : `row:${index}:${String(row.name ?? "")}`;
      id = stableUuid(seed);
    }
    if (used.has(id)) {
      // Такой id уже занят другой строкой ЭТОЙ пачки — берём другой.
      id = randomUuid();
    }
    if (clientId && usedClients.has(clientId)) {
      // Идентификатор в базе уникален: у первой строки он остаётся,
      // у второй — пусто (иначе запись упала бы на ограничении).
      clientId = null;
    }

    used.add(id);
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
  // Удаляем частями: в адрес запроса помещается не бесконечно много
  // id, а список строк теперь читается целиком и может быть длинным.
  for (let i = 0; i < stale.length; i += DELETE_CHUNK) {
    const chunk = stale.slice(i, i + DELETE_CHUNK);
    const { error } = await db.from(table).delete().in("id", chunk);
    if (error) {
      throw new CartonCalcDbError(
        error.message || `Не удалось очистить таблицу ${table}`,
        500,
        error,
      );
    }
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
): Promise<{ duplicatesReleased: number }> {
  const existing = await readExistingIndex(table);

  // Кто уже держит наши client_id? Общий список строк мог быть
  // прочитан не полностью, и тогда запись вставила бы вторую строку
  // с тем же client_id — а база отвечала бы «duplicate key value
  // violates unique constraint idx_carton_calc_sheets_client_id».
  // Точечный поиск находит держателя, и мы обновляем именно его.
  const holders = await readHolders(
    table,
    rows.map((row) =>
      typeof row.client_id === "string" ? row.client_id : "",
    ),
  );
  mergeHolders(existing, holders);

  const prepared = prepareRows(rows, existing);

  // Свои правила проверяем ДО записи: база отказала бы всей пачкой
  // строк, а человек не понял бы, какую именно надо исправить.
  validateTableRows(table, rows);

  // Освобождаем client_id у строк-дубликатов (одним client_id
  // владели две строки) — иначе запись упала бы на ограничении.
  await releaseDuplicateClients(table, prepared, existing);

  let duplicatesReleased = 0;
  if (prepared.length) {
    try {
      await upsertRows(table, prepared, true);
    } catch (error) {
      if (schemaProblem(error) === "column") {
        // Колонки client_id может не быть (старая миграция) — пишем без
        // неё, идентичность строк всё равно держится на id.
        await upsertRows(table, prepared, false);
      } else if (isDuplicateClientIdError(error)) {
        // База всё-таки отказала по идентификатору: значит, кто-то
        // держит наш client_id другой строкой, и мы её не увидели
        // (строка появилась между чтением и записью, или её не было в
        // списке из-за обрезанного ответа базы).
        //
        // Не сдаёмся: перечитываем таблицу целиком, освобождаем
        // конфликтующие идентификаторы (ставим NULL — данные строки
        // остаются) и пробуем записать ещё раз. Человеку в такой
        // ситуации не нужно ни пересобирать таблицы, ни терять базу.
        duplicatesReleased = await freeConflictingClients(table, prepared);
        if (!duplicatesReleased) throw error;
        console.warn(
          `[carton-calc] в ${table} освобождено ${duplicatesReleased} конфликтующих client_id — повторяем запись`,
        );
        await upsertRows(table, prepared, true);
      } else {
        throw error;
      }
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
  return { duplicatesReleased };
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
 * Убирает строки с одинаковым идентификатором.
 *
 * Идентификатор строки (client_id) в базе уникален: две строки с
 * одним идентификатором база не примет — отказ «duplicate key value
 * violates unique constraint idx_carton_calc_sheets_client_id».
 * Такое возможно, если в базу попал файл с повторяющимися
 * идентификаторами. Оставляем последнюю версию строки — та, что
 * была в интерфейсе последней.
 */
export function dedupeById<T extends { id: string }>(rows: T[]): T[] {
  const byId = new Map<string, T>();
  for (const row of rows) {
    const id = String(row.id ?? "").trim();
    if (!id) continue;
    byId.set(id, row);
  }
  return [...byId.values()];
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
  /** Сколько одинаковых client_id освободили, чтобы запись прошла. */
  duplicatesReleased?: number;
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
  const dieRows = dedupeById(clean.dies.filter(isCompleteDie));
  const formatRows = dedupeById(clean.formats.filter(isCompleteFormat));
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
  let duplicatesReleased = 0;
  if (schema === "ready") {
    const diePayload = dieRows.map((d, i) => dieToRow(d, i, now));
    const sheetPayload = formatRows.map((f, i) => formatToRow(f, i, now));
    try {
      // Проверяем обе таблицы ДО записи: если одна не проходит, не
      // пишем ни одну — чтобы база не осталась наполовину обновлённой.
      validateTableRows("carton_calc_dies", diePayload);
      validateTableRows("carton_calc_sheets", sheetPayload);
      const dies = await replaceTable(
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
      const sheets = await replaceTable(
        "carton_calc_sheets",
        sheetPayload,
        {
          preserveClientIds: clean.formats
            .filter((f) => !isCompleteFormat(f))
            .map((f) => f.id),
        },
      );
      duplicatesReleased = dies.duplicatesReleased + sheets.duplicatesReleased;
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
        storageError = dbErrorText(error);
        // Отказ по уникальности client_id — единственный случай, когда
        // нужна не миграция, а пересборка таблиц: в них скопились
        // строки с одинаковым идентификатором. Говорим человеку, что
        // именно сделать.
        if (isDuplicateClientIdError(error)) {
          notice = HINT_RESET_CALC_TABLES;
        }
      }
      // Дубликаты, которые мы починили сами, попадут в ответ
      // (duplicatesReleased): человек увидит, что копии строк были.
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
    // Сколько одинаковых идентификаторов пришлось освободить, чтобы
    // запись прошла. Человеку полезно знать: значит, в таблицах были
    // копии строк.
    ...(duplicatesReleased ? { duplicatesReleased } : {}),
  };
}
