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
import {
  importLegacyDatabase,
  looksLikeLegacy,
  type LegacyCalcState,
} from "./legacy";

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

/**
 * Пустая база: ни листов, ни штанцформ.
 *
 * Это то, с чего человек начинает: базу он завёл сам, с нуля.
 * Стартовый набор (emptyDatabase) подставляться не должен — иначе
 * после первого сохранения чужие строки снова появляются в базе.
 */
export function blankDatabase(): CartonCalcDatabase {
  return {
    version: CARTON_CALC_DB_VERSION,
    dies: [],
    formats: [],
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

/**
 * Разбор одной штанцформы из недоверенного источника.
 *
 * keepIncomplete: строку без габарита (a или b не заполнены) не
 * отбрасываем, а оставляем как есть. Нужно при сохранении: иначе
 * строка, которую человек ещё не заполнил, молча исчезала бы из
 * интерфейса — и из базы вместе с ней.
 */
export function parseDie(
  raw: unknown,
  index = 0,
  options: { keepIncomplete?: boolean } = {},
): CartonDie | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const a = num(obj.a, 0);
  const b = num(obj.b, 0);
  if (!(a > 0) || !(b > 0)) {
    if (!options.keepIncomplete) return null;
  }
  const fefco = str(obj.fefco).trim().slice(0, 24);
  const epsDieId = str(obj.epsDieId).trim().slice(0, 120);
  return {
    id: str(obj.id).trim() || uniqueId(`d${index}`),
    name: str(obj.name).trim() || `Форма ${index + 1}`,
    a,
    b,
    note: str(obj.note).trim(),
    // Связь с EPS/CAD: в табличной базе этих колонок нет (FEFCO тогда
    // живёт в названии и примечании), в JSON-базе поля доезжают как есть.
    ...(fefco ? { fefco } : {}),
    ...(epsDieId ? { epsDieId } : {}),
  };
}

/**
 * Разбор одного листа из недоверенного источника.
 *
 * Лист без габарита бесполезен — его выбрасываем. Цена за лист может
 * быть нулевой (цена ещё не проставлена) — такой лист оставляем.
 */
export function parseFormat(
  raw: unknown,
  index = 0,
  options: { keepIncomplete?: boolean } = {},
): SheetFormat | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const w = num(obj.w, 0);
  const l = num(obj.l, 0);
  if (!(w > 0) || !(l > 0)) {
    if (!options.keepIncomplete) return null;
  }
  return {
    id: str(obj.id).trim() || uniqueId(`f${index}`),
    name: str(obj.name).trim() || `${Math.round(w)}×${Math.round(l)}`,
    boardName: str(obj.boardName ?? obj.board_name ?? obj.board).trim(),
    w,
    l,
    price: num(obj.price, 0),
  };
}

/* ─────────────────── форматы файлов импорта ─────────────────── */

/**
 * Формат файла.
 *
 *  · «current» — наш формат: {version, dies, formats};
 *  · «legacy-v2» — файл старой программы калькулятора:
 *    {app: "carton-calc", version: 2, entries, priceLists, calcs, fields}.
 *    В нём справочника штанцформ нет, а листы лежат в «entries»
 *    (у старой программы это были цены на лист по маркам картона);
 *  · «unknown» — разобрать не удалось.
 */
export type CartonCalcFileFormat = "current" | "legacy-v2" | "unknown";

export interface CartonCalcImportReport {
  format: CartonCalcFileFormat;
  /** Сколько листов взято из файла. */
  formats: number;
  /** Сколько штанцформ взято из файла. */
  dies: number;
  /** Что в файле было, но в этом калькуляторе нет. */
  ignored: string[];
  /** Поля расчёта из старой программы (для восстановления формы). */
  calcFields: Record<string, unknown> | null;
  /** Состояние расчёта из старой программы — если файл старый. */
  calcState: LegacyCalcState | null;
  /** Что удалось перенести и что не удалось. */
  notes: string[];
  /** Прайсы и сохранённые расчёты из старого файла — как есть. */
  priceLists: unknown[];
  calcs: unknown[];
}

/** Формат файла по его содержимому. */
function detectFormat(obj: Record<string, unknown>): CartonCalcFileFormat {
  if (Array.isArray(obj.dies) || Array.isArray(obj.formats)) return "current";
  if (looksLikeLegacy(obj)) return "legacy-v2";
  return "unknown";
}

/**
 * Разбор базы из недоверенного источника (JSON-импорт, ответ сервера).
 * Мусор отбрасывается, недостающее добирается дефолтами.
 *
 * Поддерживаются два формата: наш ({version, dies, formats}) и файл
 * старой программы калькулятора ({app: "carton-calc", entries, …}).
 *
 * allowEmpty: не заменять пустые списки дефолтами. Нужно, когда база
 * пришла с сервера и человек осознанно удалил всё — тогда пустая база
 * должна остаться пустой, а не превратиться в дефолтную.
 *
 * fallback: база, из которой берётся недостающее. Импорт в интерфейсе
 * передаёт сюда текущую базу: в файле старой программы штанцформ нет,
 * и подставлять дефолтные — значит затереть те, что человек навёл
 * сам. Без fallback подставляются значения по умолчанию.
 */
export function parseDatabase(
  raw: unknown,
  options: {
    allowEmpty?: boolean;
    fallback?: CartonCalcDatabase;
    /** Не отбрасывать строки без габарита (при сохранении). */
    keepIncomplete?: boolean;
  } = {},
): CartonCalcDatabase {
  return parseDatabaseWithReport(raw, options).database;
}

/**
 * То же, но с отчётом: каким форматом был файл, что из него взято и
 * что осталось не понято. Отчёт нужен интерфейсу, чтобы честно сказать
 * человеку, что именно загрузилось.
 */
export function parseDatabaseWithReport(
  raw: unknown,
  options: {
    allowEmpty?: boolean;
    fallback?: CartonCalcDatabase;
    /** Не отбрасывать строки без габарита (при сохранении). */
    keepIncomplete?: boolean;
  } = {},
): { database: CartonCalcDatabase; report: CartonCalcImportReport } {
  const base = options.fallback ?? emptyDatabase();
  const allowEmpty = options.allowEmpty === true;
  const empty = (): CartonCalcDatabase =>
    allowEmpty ? { ...base, dies: [], formats: [] } : base;
  const report: CartonCalcImportReport = {
    format: "unknown",
    formats: 0,
    dies: 0,
    ignored: [],
    calcFields: null,
    calcState: null,
    notes: [],
    priceLists: [],
    calcs: [],
  };

  if (!raw) return { database: empty(), report };

  let data: unknown = raw;
  if (typeof raw === "string") {
    try {
      data = JSON.parse(raw);
    } catch {
      return { database: base, report };
    }
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return { database: empty(), report };
  }
  const obj = data as Record<string, unknown>;

  report.format = detectFormat(obj);

  // ── Старый формат: отдельные правила ─────────────────────────
  if (report.format === "legacy-v2") {
    const legacy = importLegacyDatabase(obj);
    report.formats = legacy.formats.length;
    report.dies = legacy.dies.length;
    report.calcState = legacy.calcState;
    report.notes = legacy.notes;
    report.priceLists = legacy.priceLists;
    report.calcs = legacy.calcs;
    if (obj.fields && typeof obj.fields === "object") {
      report.calcFields = obj.fields as Record<string, unknown>;
    }
    if (legacy.calcs.length) {
      report.ignored.push(
        `сохранённые расчёты (${legacy.calcs.length}) — в этом калькуляторе их нет, файл сохранён без изменений`,
      );
    }

    // Штанцформ в старом файле может не быть вовсе — тогда берём текущие.
    const dies = legacy.dies.length ? legacy.dies : base.dies;
    // Листов может не оказаться (файл не тот) — тогда не выбрасываем базу.
    const formats = legacy.formats.length ? legacy.formats : base.formats;

    return {
      database: {
        version: CARTON_CALC_DB_VERSION,
        dies: dies.length || allowEmpty ? dies : base.dies,
        formats: formats.length || allowEmpty ? formats : base.formats,
      },
      report,
    };
  }

  // ── Текущий формат ────────────────────────────────────────────
  if (report.format !== "current") {
    // Файл не наш: из него не берём ничего, база остаётся прежней.
    // Отчёт честно показывает ноль — интерфейс по нему поймёт, что
    // импортировать нечего, и не станет затирать базу.
    return { database: empty(), report };
  }

  const keepIncomplete = options.keepIncomplete === true;
  const dies = Array.isArray(obj.dies)
    ? obj.dies
        .map((d) => parseDie(d, 0, { keepIncomplete }))
        .filter((d): d is CartonDie => Boolean(d))
    : base.dies;
  const formats = Array.isArray(obj.formats)
    ? obj.formats
        .map((f) => parseFormat(f, 0, { keepIncomplete }))
        .filter((f): f is SheetFormat => Boolean(f))
    : base.formats;

  report.dies = dies.length;
  report.formats = formats.length;

  return {
    database: {
      version: num(obj.version, CARTON_CALC_DB_VERSION),
      dies: dies.length || allowEmpty ? dies : base.dies,
      formats: formats.length || allowEmpty ? formats : base.formats,
    },
    report,
  };
}

/** Разбор базы, где пустые списки — осознанный выбор пользователя. */
export function parseDatabaseStrict(raw: unknown): CartonCalcDatabase {
  return parseDatabase(raw, { allowEmpty: true });
}

/**
 * Разбор базы для сохранения.
 *
 * Отличие от parseDatabaseStrict: строки без габарита не отбрасываются.
 * При сохранении человек мог ещё не заполнить размеры — такая строка
 * должна остаться у него в интерфейсе (чтобы он её дозаполнил), а не
 * исчезнуть вместе с кнопкой «Сохранить».
 */
export function parseDatabaseForSave(raw: unknown): CartonCalcDatabase {
  return parseDatabase(raw, { allowEmpty: true, keepIncomplete: true });
}

/**
 * Готова ли штанцформа к записи в таблицы.
 *
 * В базе a_mm и b_mm — NOT NULL CHECK (> 0): заготовка без габарита
 * в расчёте не годится, и база такую строку не примет.
 */
export function isCompleteDie(die: CartonDie): boolean {
  return die.a > 0 && die.b > 0;
}

/** Готов ли лист к записи в таблицы (габарит заполнен). */
export function isCompleteFormat(format: SheetFormat): boolean {
  return format.w > 0 && format.l > 0;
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
