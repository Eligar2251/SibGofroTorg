// =========================================================
// FILE: src/lib/carton-calc-db.ts
// Серверная часть базы калькулятора гофрокартона.
//
// Три справочника в своих таблицах (supabase/migration_carton_calc.sql):
//   carton_calc_boards — марки картона (цена за м², закупка, гофра, слои);
//   carton_calc_dies   — штанцформы (название и габарит A×B);
//   carton_calc_sheets — форматы листа (W×L, площадь м², цены листа).
//
// Набор небольшой и меняется редко, но должен быть один на всю компанию:
// иначе два менеджера посчитают одну коробку по-разному.
//
// Пишем только через getAdminDb (service_role), поэтому RLS на таблицах
// включена без политик.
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
  parseDatabase,
  serializeDatabase,
  type CartonCalcDatabase,
} from "./carton-calc/database";
import type {
  CartonBoard,
  CartonDie,
  SheetFormat,
} from "./carton-calc/types";

/** Максимальный размер базы в символах (защита от абсурдных данных). */
const MAX_DB_CHARS = 400_000;

export class CartonCalcDbError extends Error {
  status: number;

  constructor(message: string, status = 500) {
    super(message);
    this.name = "CartonCalcDbError";
    this.status = status;
  }
}

/** Таблицы ещё не созданы — показываем, какую миграцию выполнить. */
const HINT =
  "Таблиц калькулятора картона нет в базе. Выполните supabase/migration_carton_calc.sql в Supabase → SQL Editor.";

function hintIfMissing(error: unknown): string | null {
  const msg = String((error as { message?: unknown })?.message ?? "").toLowerCase();
  if (
    msg.includes("carton_calc_") ||
    msg.includes("schema cache") ||
    msg.includes("does not exist") ||
    msg.includes("relation")
  ) {
    return HINT;
  }
  return null;
}

/** Есть ли таблицы калькулятора в базе. */
export async function cartonCalcTablesExist(): Promise<boolean> {
  try {
    const db = getAdminDb();
    const { error } = await db.from("carton_calc_boards").select("id").limit(1);
    return !error;
  } catch {
    return false;
  }
}

/* ─────────────────────────── чтение ─────────────────────────── */

interface BoardRow {
  id: string;
  name: string;
  price_per_m2: number | string;
  purchase_per_m2: number | string;
  wave: string;
  layers: number;
}

interface DieRow {
  id: string;
  name: string;
  a_mm: number | string;
  b_mm: number | string;
  note: string | null;
}

interface SheetRow {
  id: string;
  name: string;
  w_mm: number | string;
  l_mm: number | string;
  area_m2: number | string;
  purchase_price: number | string | null;
  price: number | string | null;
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

/** Строка таблицы марок картона → запись базы. */
export function boardFromRow(r: BoardRow): CartonBoard {
  return {
    id: r.id,
    name: r.name,
    pricePerM2: num(r.price_per_m2),
    purchasePerM2: num(r.purchase_per_m2),
    wave: r.wave ?? "",
    layers: num(r.layers),
  };
}

/** Строка таблицы штанцформ → запись базы. */
export function dieFromRow(r: DieRow): CartonDie {
  return {
    id: r.id,
    name: r.name,
    a: num(r.a_mm),
    b: num(r.b_mm),
    note: r.note ?? "",
  };
}

/** Строка таблицы форматов листа → запись базы. */
export function formatFromRow(r: SheetRow): SheetFormat {
  const w = num(r.w_mm);
  const l = num(r.l_mm);
  return {
    id: r.id,
    name: r.name,
    w,
    l,
    // Площадь из габарита, если в базе она пустая или битая.
    areaM2: num(r.area_m2) > 0 ? num(r.area_m2) : (w * l) / 1e6,
    purchasePrice: r.purchase_price === null ? 0 : num(r.purchase_price),
    price: r.price === null ? 0 : num(r.price),
    boardName: r.board_name ?? "",
  };
}

/** Запись базы → строка таблицы марок картона. */
export function boardToRow(b: CartonBoard, sortOrder: number, now: string) {
  return {
    id: uuidOrUndefined(b.id),
    name: b.name,
    price_per_m2: b.pricePerM2,
    purchase_per_m2: b.purchasePerM2 ?? 0,
    wave: b.wave ?? "",
    layers: b.layers ?? 0,
    sort_order: sortOrder,
    is_active: true,
    updated_at: now,
  };
}

/** Запись базы → строка таблицы штанцформ. */
export function dieToRow(d: CartonDie, sortOrder: number, now: string) {
  return {
    id: uuidOrUndefined(d.id),
    name: d.name,
    a_mm: d.a,
    b_mm: d.b,
    note: d.note ?? "",
    sort_order: sortOrder,
    is_active: true,
    updated_at: now,
  };
}

/** Запись базы → строка таблицы форматов листа. */
export function formatToRow(f: SheetFormat, sortOrder: number, now: string) {
  return {
    id: uuidOrUndefined(f.id),
    name: f.name,
    w_mm: f.w,
    l_mm: f.l,
    // Площадь всегда пересчитываем из габарита: она производная.
    area_m2: (f.w * f.l) / 1e6,
    purchase_price: f.purchasePrice ? f.purchasePrice : null,
    price: f.price ? f.price : null,
    board_name: f.boardName ?? "",
    sort_order: sortOrder,
    is_active: true,
    updated_at: now,
  };
}

/**
 * Читает базу из таблиц. Возвращает null, если таблиц в базе нет
 * (миграция не применена) — тогда вызывающий читает из settings.
 */
async function readFromTables(): Promise<CartonCalcDatabase | null> {
  const db = getAdminDb();

  const [boards, dies, sheets] = await Promise.all([
    db
      .from("carton_calc_boards")
      .select("id,name,price_per_m2,purchase_per_m2,wave,layers")
      .eq("is_active", true)
      .order("sort_order", { ascending: true })
      .order("name", { ascending: true }),
    db
      .from("carton_calc_dies")
      .select("id,name,a_mm,b_mm,note")
      .eq("is_active", true)
      .order("sort_order", { ascending: true })
      .order("name", { ascending: true }),
    db
      .from("carton_calc_sheets")
      .select("id,name,w_mm,l_mm,area_m2,purchase_price,price,board_name")
      .eq("is_active", true)
      .order("sort_order", { ascending: true })
      .order("name", { ascending: true }),
  ]);

  for (const res of [boards, dies, sheets]) {
    if (res.error) {
      const hint = hintIfMissing(res.error);
      if (hint) return null;
      throw new CartonCalcDbError(
        res.error.message || "Не удалось прочитать базу калькулятора",
        500,
      );
    }
  }

  const boardRows = (boards.data ?? []) as BoardRow[];
  const dieRows = (dies.data ?? []) as DieRow[];
  const sheetRows = (sheets.data ?? []) as SheetRow[];

  // Пустые таблицы — это осознанное решение человека («база пуста»),
  // поэтому отличаем «таблиц нет» (null) от «таблицы пусты» (пустая база).
  const raw = {
    version: 1,
    boards: boardRows.map(boardFromRow),
    dies: dieRows.map(dieFromRow),
    formats: sheetRows.map(formatFromRow),
  };

  return parseDatabase(raw, { allowEmpty: true });
}

/**
 * Есть ли в базе хоть что-то: строки справочников.
 */
function hasContent(db: CartonCalcDatabase): boolean {
  return (
    db.boards.length > 0 || db.dies.length > 0 || db.formats.length > 0
  );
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
 * «storage» нужен интерфейсу, чтобы сказать человеку, где лежит база:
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
      return { database: parseDatabase(null), source: "empty" };
    }
    const raw = (data as { value?: unknown } | null)?.value;
    if (raw == null) return { database: parseDatabase(null), source: "empty" };
    const legacy = parseDatabase(raw);
    if (!hasContent(legacy)) {
      return { database: parseDatabase(null), source: "empty" };
    }
    return { database: legacy, source: "settings" };
  } catch (error) {
    console.warn("[carton-calc] чтение базы:", error);
    return { database: parseDatabase(null), source: "empty" };
  }
}

/* ─────────────────────────── запись ─────────────────────────── */

/** Заменяет содержимое таблицы целиком: сначала чистим, потом пишем. */
async function replaceTable(
  table: string,
  rows: Record<string, unknown>[],
) {
  const db = getAdminDb();
  const { error: delError } = await db.from(table).delete().neq("id", "00000000-0000-0000-0000-000000000000");
  if (delError) {
    const hint = hintIfMissing(delError);
    if (hint) throw new CartonCalcDbError(hint, 503);
    throw new CartonCalcDbError(
      delError.message || `Не удалось очистить таблицу ${table}`,
      500,
    );
  }
  if (!rows.length) return;

  const { error } = await db.from(table).insert(rows);
  if (error) {
    const hint = hintIfMissing(error);
    if (hint) throw new CartonCalcDbError(hint, 503);
    throw new CartonCalcDbError(
      error.message || `Не удалось сохранить таблицу ${table}`,
      500,
    );
  }
}

/**
 * Сохраняет базу целиком: в таблицы (если они есть) и в старую запись
 * settings — чтобы калькулятор одинаково работал и до применения
 * миграции, и после.
 */
export async function saveCartonCalcDatabase(
  database: CartonCalcDatabase,
): Promise<CartonCalcDatabase> {
  const clean = parseDatabase(database, { allowEmpty: true });
  const text = serializeDatabase(clean);
  if (text.length > MAX_DB_CHARS) {
    throw new CartonCalcDbError("База получилась слишком большой", 400);
  }

  const db = getAdminDb();
  const now = new Date().toISOString();

  // Таблицы есть? Пишем в них.
  const tablesReady = await cartonCalcTablesExist();
  if (tablesReady) {
    await replaceTable(
      "carton_calc_boards",
      clean.boards.map((b, i) => boardToRow(b, i, now)),
    );
    await replaceTable(
      "carton_calc_dies",
      clean.dies.map((d, i) => dieToRow(d, i, now)),
    );
    await replaceTable(
      "carton_calc_sheets",
      clean.formats.map((f, i) => formatToRow(f, i, now)),
    );
  } else {
    // Миграция не применена — сообщаем, но старую запись всё равно пишем,
    // чтобы данные не пропали.
    console.warn("[carton-calc] таблиц нет — сохраняем в settings:", HINT);
  }

  // Старая запись — страховка и источник для переноса при миграции.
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
      const hint = hintIfMissing(error);
      if (hint) throw new CartonCalcDbError(hint, 503);
      throw new CartonCalcDbError(
        error.message || "Не удалось сохранить базу",
        500,
      );
    }
  } catch (error) {
    if (error instanceof CartonCalcDbError) throw error;
    const message =
      (error as { message?: string })?.message || "Не удалось сохранить базу";
    throw new CartonCalcDbError(message, 500);
  }

  return clean;
}
