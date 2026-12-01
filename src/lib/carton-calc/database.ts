// =========================================================
// FILE: src/lib/carton-calc/database.ts
// База данных калькулятора гофрокартона: штанцформы и листы.
//
// Лист — это название, марка картона, габарит и цена за лист.
// Отдельного справочника «марки картона» нет: марка живёт в строке
// листа, иначе цена за м² и цена за лист лежали бы в разных местах и
// разошлись бы. Площадь и цена за м² не хранятся — они считаются от
// габарита и цены (см. pricing.ts), поэтому не могут устареть.
//
// Одна запись целиком (JSON) хранится в settings под ключом
// CARTON_CALC_DB_KEY — это запасной путь, пока не применена миграция
// на отдельные таблицы.
//
// Модуль не знает про React и про базу: только разбор и сборка.
// Серверную часть (Supabase) держит src/lib/carton-calc-db.ts.
// =========================================================

import type { CartonDie, SheetFormat } from "./types";

/** Ключ в settings, где лежит вся база калькулятора. */
export const CARTON_CALC_DB_KEY = "carton_calc_database";

/** Версия формата — чтобы при изменении структуры старые записи не ломали импорт. */
export const CARTON_CALC_DB_VERSION = 1;

export interface CartonCalcDatabase {
  version: number;
  /** База штанцформ: габариты заготовок. */
  dies: CartonDie[];
  /** Листы: название, марка, габарит, цена за лист. */
  formats: SheetFormat[];
}

/** Стандартные форматы листа гофрокартона (мм). */
export const DEFAULT_FORMATS: SheetFormat[] = [
  { id: "f-700x1100", name: "700×1100", boardName: "", w: 700, l: 1100, price: 0 },
  { id: "f-800x1200", name: "800×1200", boardName: "", w: 800, l: 1200, price: 0 },
  { id: "f-1000x1200", name: "1000×1200", boardName: "", w: 1000, l: 1200, price: 0 },
  { id: "f-1200x1200", name: "1200×1200", boardName: "", w: 1200, l: 1200, price: 0 },
  { id: "f-1100x1400", name: "1100×1400", boardName: "", w: 1100, l: 1400, price: 0 },
  { id: "f-1200x1600", name: "1200×1600", boardName: "", w: 1200, l: 1600, price: 0 },
  { id: "f-1200x2000", name: "1200×2000", boardName: "", w: 1200, l: 2000, price: 0 },
  { id: "f-2050x1200", name: "2050×1200", boardName: "", w: 2050, l: 1200, price: 0 },
];

/** База штанцформ по умолчанию: типовые коробки. */
export const DEFAULT_DIES: CartonDie[] = [
  { id: "d-300x200", name: "Коробка 300×200", a: 300, b: 200, note: "Мелкая коробка" },
  { id: "d-400x300", name: "Коробка 400×300", a: 400, b: 300, note: "Средняя коробка" },
  { id: "d-600x400", name: "Коробка 600×400", a: 600, b: 400, note: "Крупная коробка" },
];

export function emptyDatabase(): CartonCalcDatabase {
  return {
    version: CARTON_CALC_DB_VERSION,
    dies: DEFAULT_DIES.map((d) => ({ ...d })),
    formats: DEFAULT_FORMATS.map((f) => ({ ...f })),
  };
}

const num = (value: unknown, fallback = 0): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

const str = (value: unknown, fallback = ""): string => {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return fallback;
  return String(value);
};

function uniqueId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/** Разбор одной штанцформы из недоверенного источника. */
export function parseDie(raw: unknown, index = 0): CartonDie | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const a = num(obj.a, 0);
  const b = num(obj.b, 0);
  if (!(a > 0) || !(b > 0)) return null;
  return {
    id: str(obj.id).trim() || uniqueId(`d${index}`),
    name: str(obj.name).trim() || `Форма ${index + 1}`,
    a,
    b,
    note: str(obj.note).trim(),
  };
}

/**
 * Разбор одного листа из недоверенного источника.
 *
 * Лист без габарита бесполезен — его выбрасываем. Цена за лист может
 * быть нулевой (цена ещё не проставлена) — такой лист оставляем.
 */
export function parseFormat(raw: unknown, index = 0): SheetFormat | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const w = num(obj.w, 0);
  const l = num(obj.l, 0);
  if (!(w > 0) || !(l > 0)) return null;
  return {
    id: str(obj.id).trim() || uniqueId(`f${index}`),
    name: str(obj.name).trim() || `${Math.round(w)}×${Math.round(l)}`,
    boardName: str(obj.boardName ?? obj.board_name ?? obj.board).trim(),
    w,
    l,
    price: num(obj.price, 0),
  };
}

/**
 * Разбор базы из недоверенного источника (JSON-импорт, ответ сервера).
 * Мусор отбрасывается, недостающее добирается дефолтами.
 *
 * allowEmpty: не заменять пустые списки дефолтами. Нужно, когда база
 * пришла с сервера и человек осознанно удалил всё — тогда пустая база
 * должна остаться пустой, а не превратиться в дефолтную.
 */
export function parseDatabase(
  raw: unknown,
  options: { allowEmpty?: boolean } = {},
): CartonCalcDatabase {
  const base = emptyDatabase();
  const allowEmpty = options.allowEmpty === true;
  if (!raw) return allowEmpty ? { ...base, dies: [], formats: [] } : base;

  let data: unknown = raw;
  if (typeof raw === "string") {
    try {
      data = JSON.parse(raw);
    } catch {
      return base;
    }
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return allowEmpty ? { ...base, dies: [], formats: [] } : base;
  }
  const obj = data as Record<string, unknown>;

  const dies = Array.isArray(obj.dies)
    ? obj.dies.map(parseDie).filter((d): d is CartonDie => Boolean(d))
    : base.dies;
  const formats = Array.isArray(obj.formats)
    ? obj.formats.map(parseFormat).filter((f): f is SheetFormat => Boolean(f))
    : base.formats;

  return {
    version: num(obj.version, CARTON_CALC_DB_VERSION),
    dies: dies.length || allowEmpty ? dies : base.dies,
    formats: formats.length || allowEmpty ? formats : base.formats,
  };
}

/** Разбор базы, где пустые списки — осознанный выбор пользователя. */
export function parseDatabaseStrict(raw: unknown): CartonCalcDatabase {
  return parseDatabase(raw, { allowEmpty: true });
}

/** Сборка базы в строку для сохранения. */
export function serializeDatabase(db: CartonCalcDatabase): string {
  return JSON.stringify({
    version: CARTON_CALC_DB_VERSION,
    dies: db.dies,
    formats: db.formats,
  });
}

/** Новый id для записи базы. */
export function createDieId(): string {
  return uniqueId("d");
}

export function createFormatId(): string {
  return uniqueId("f");
}
