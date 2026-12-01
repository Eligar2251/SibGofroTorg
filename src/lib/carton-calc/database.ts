// =========================================================
// FILE: src/lib/carton-calc/database.ts
// База данных калькулятора гофрокартона: каркас, штанцформы, форматы листа.
//
// Одна запись целиком (JSON) хранится в settings под ключом
// CARTON_CALC_DB_KEY. Так же устроены шаблоны фото (photo_templates) —
// набор небольшой, отдельные таблицы избыточны, а запись переживает
// перезагрузку и доступна с любого устройства.
//
// Модуль не знает про React и про базу: только разбор и сборка.
// Серверную часть (Supabase) держит src/lib/carton-calc-db.ts.
// =========================================================

import type { CartonBoard, CartonDie, SheetFormat } from "./types";

/** Ключ в settings, где лежит вся база калькулятора. */
export const CARTON_CALC_DB_KEY = "carton_calc_database";

/** Версия формата — чтобы при изменении структуры старые записи не ломали импорт. */
export const CARTON_CALC_DB_VERSION = 1;

export interface CartonCalcDatabase {
  version: number;
  /** База картона: марки и цены за м². */
  boards: CartonBoard[];
  /** База штанцформ: габариты заготовок. */
  dies: CartonDie[];
  /** Форматы листа, которые берём в расчёт. */
  formats: SheetFormat[];
}

/** Стандартные форматы листа гофрокартона (мм). */
export const DEFAULT_FORMATS: SheetFormat[] = [
  { id: "f-700x1100", name: "700×1100", w: 700, l: 1100, areaM2: 0.77, purchasePrice: 0, price: 0, boardName: "" },
  { id: "f-800x1200", name: "800×1200", w: 800, l: 1200, areaM2: 0.96, purchasePrice: 0, price: 0, boardName: "" },
  { id: "f-1000x1200", name: "1000×1200", w: 1000, l: 1200, areaM2: 1.2, purchasePrice: 0, price: 0, boardName: "" },
  { id: "f-1200x1200", name: "1200×1200", w: 1200, l: 1200, areaM2: 1.44, purchasePrice: 0, price: 0, boardName: "" },
  { id: "f-1100x1400", name: "1100×1400", w: 1100, l: 1400, areaM2: 1.54, purchasePrice: 0, price: 0, boardName: "" },
  { id: "f-1200x1600", name: "1200×1600", w: 1200, l: 1600, areaM2: 1.92, purchasePrice: 0, price: 0, boardName: "" },
  { id: "f-1200x2000", name: "1200×2000", w: 1200, l: 2000, areaM2: 2.4, purchasePrice: 0, price: 0, boardName: "" },
  { id: "f-2050x1200", name: "2050×1200", w: 2050, l: 1200, areaM2: 2.46, purchasePrice: 0, price: 0, boardName: "" },
];

/**
 * База картона по умолчанию: ориентировочные цены, меняются пользователем.
 * Закупочная цена — ориентировочно 80% от продажной.
 */
export const DEFAULT_BOARDS: CartonBoard[] = [
  { id: "b-t22b", name: "Т22 B", pricePerM2: 145, purchasePerM2: 116, wave: "B", layers: 3 },
  { id: "b-t23c", name: "Т23 C", pricePerM2: 165, purchasePerM2: 132, wave: "C", layers: 3 },
  { id: "b-t21b", name: "Т21 B", pricePerM2: 132, purchasePerM2: 106, wave: "B", layers: 3 },
  { id: "b-t23b", name: "Т23 B", pricePerM2: 152, purchasePerM2: 122, wave: "B", layers: 3 },
  { id: "b-t32bc", name: "Т32 BC", pricePerM2: 198, purchasePerM2: 158, wave: "BC", layers: 5 },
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
    boards: DEFAULT_BOARDS.map((b) => ({ ...b })),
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

/** Разбор одной марки картона из недоверенного источника. */
export function parseBoard(raw: unknown, index = 0): CartonBoard | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const name = str(obj.name).trim();
  const pricePerM2 = num(obj.pricePerM2 ?? obj.price, 0);
  // Без цены марка бесполезна в расчёте — такую запись отбрасываем.
  if (!(pricePerM2 > 0)) return null;
  // Закупочная цена: если её нет — считаем 80% от продажной, чтобы
  // наценка была видна сразу, а не появлялась только после ручной правки.
  const purchaseRaw = num(obj.purchasePerM2 ?? obj.purchase, 0);
  return {
    id: str(obj.id).trim() || uniqueId(`b${index}`),
    name: name || `Картон ${index + 1}`,
    pricePerM2,
    purchasePerM2: purchaseRaw > 0 ? purchaseRaw : Math.round(pricePerM2 * 0.8),
    wave: str(obj.wave).trim(),
    layers: num(obj.layers, 0),
  };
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

/** Разбор одного формата листа из недоверенного источника. */
export function parseFormat(raw: unknown, index = 0): SheetFormat | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const w = num(obj.w, 0);
  const l = num(obj.l, 0);
  if (!(w > 0) || !(l > 0)) return null;
  return {
    id: str(obj.id).trim() || uniqueId(`f${index}`),
    name: str(obj.name).trim() || `${Math.round(w)}×${Math.round(l)}`,
    w,
    l,
    // Площадь: из габарита, но если в базе она задана — берём её.
    areaM2: num(obj.areaM2 ?? obj.area, (w * l) / 1e6),
    purchasePrice: num(obj.purchasePrice ?? obj.purchase, 0),
    price: num(obj.price, 0),
    boardName: str(obj.boardName ?? obj.board_name).trim(),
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
  if (!raw) return allowEmpty ? { ...base, boards: [], dies: [], formats: [] } : base;

  let data: unknown = raw;
  if (typeof raw === "string") {
    try {
      data = JSON.parse(raw);
    } catch {
      return base;
    }
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return allowEmpty ? { ...base, boards: [], dies: [], formats: [] } : base;
  }
  const obj = data as Record<string, unknown>;

  const boards = Array.isArray(obj.boards)
    ? obj.boards.map(parseBoard).filter((b): b is CartonBoard => Boolean(b))
    : base.boards;
  const dies = Array.isArray(obj.dies)
    ? obj.dies.map(parseDie).filter((d): d is CartonDie => Boolean(d))
    : base.dies;
  const formats = Array.isArray(obj.formats)
    ? obj.formats.map(parseFormat).filter((f): f is SheetFormat => Boolean(f))
    : base.formats;

  return {
    version: num(obj.version, CARTON_CALC_DB_VERSION),
    boards: boards.length || allowEmpty ? boards : base.boards,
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
    boards: db.boards,
    dies: db.dies,
    formats: db.formats,
  });
}

/** Новый id для записи базы. */
export function createBoardId(): string {
  return uniqueId("b");
}

export function createDieId(): string {
  return uniqueId("d");
}

export function createFormatId(): string {
  return uniqueId("f");
}
