// =========================================================
// FILE: src/lib/carton-calc/legacy.ts
// Импорт базы из файла СТАРОЙ программы калькулятора.
//
// Формат старого файла (version 2):
//   {
//     "app": "carton-calc",
//     "version": 2,
//     "entries":    [ {id, name, w, l, price}, … ],   // форматы листов
//     "priceLists": [ {id, name, entries: [ … ]}, … ],// прайсы (марки/цены)
//     "calcs":      [ … ],                            // сохранённые расчёты
//     "fields":     { … }                             // значения полей формы
//   }
//
// Текущий формат калькулятора — {version, dies, formats}. Между ними
// нет общих полей, поэтому старый файл обычный разбор базы видел как
// «пустую базу» и молча подставлял значения по умолчанию.
//
// ПРАВИЛА ПРЕОБРАЗОВАНИЯ (важно для проверки результата):
//   • entries → строки листов: название, габарит, цена за лист;
//   • priceLists[].entries → тоже строки листов: марка (название прайса)
//     живёт в строке листа, цена берётся из прайса. Так ничего не
//     теряется и остаётся в той же модели, что и текущий калькулятор;
//   • priceLists и calcs дополнительно сохраняются как есть — на случай,
//     если формат окажется не тем, о котором мы думаем;
//   • fields → состояние расчёта (по возможности).
// Всё, что не удалось перенести, попадает в notes — импортёр покажет
// это человеку, а не промолчит.
//
// Модуль чистый: ни React, ни базы — только разбор и преобразование.
// =========================================================

import type { CartonDie, SheetFormat } from "./types";

/** Состояние расчёта, к которому приводим поля старой формы. */
export interface LegacyCalcState {
  formatId: string;
  customW: number;
  customL: number;
  customPrice: number;
  gap: number;
  edge: number;
  mode: "none" | "rot" | "smart";
  allowRotation: boolean;
  qty: number;
  work: number;
  rows: Array<{
    dieId: string;
    demand: number;
    allowRotate: boolean;
    forceRotate: boolean;
  }>;
}

/** Что получилось из старого файла. */
export interface LegacyImportResult {
  /** Строки листов. */
  formats: SheetFormat[];
  /** Штанцформы (в старом файле их может не быть). */
  dies: CartonDie[];
  /** Прайсы — сохраняем как есть, чтобы ничего не потерять. */
  priceLists: unknown[];
  /** Сохранённые расчёты — сохраняем как есть. */
  calcs: unknown[];
  /** Значения полей старой формы → состояние расчёта (если разобралось). */
  calcState: LegacyCalcState | null;
  /** Что именно сделано и что не удалось перенести. */
  notes: string[];
}

const num = (value: unknown, fallback = 0): number => {
  if (value === null || value === undefined || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

const str = (value: unknown, fallback = ""): string => {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return fallback;
  return String(value);
};

/** Первое значение, которое реально есть (не пустое и не undefined). */
function first(...values: unknown[]): unknown {
  for (const value of values) {
    if (value === null || value === undefined || value === "") continue;
    return value;
  }
  return undefined;
}

let counter = 0;
function genId(prefix: string): string {
  counter += 1;
  return `${prefix}-legacy-${Date.now().toString(36)}-${counter}`;
}

/** Режим раскладки: неизвестное значение превращаем в «умный». */
function parseMode(value: unknown): "none" | "rot" | "smart" {
  const mode = str(value).toLowerCase();
  if (mode === "none" || mode === "rot" || mode === "smart") return mode;
  return "smart";
}

/**
 * Разбирает элемент списка как строку листа.
 *
 * Габарит берём из w/l (ширины/длины), допускаем width/length.
 * Цена — за лист (price). Если в элементе вместо цены за лист лежит
 * цена за м² (pricePerM2), пересчитываем в цену листа: иначе человек
 * увидел бы цену за м² там, где ждёт цену за лист.
 */
function parseSheetEntry(
  raw: unknown,
  index: number,
  fallbackBoard: string,
): SheetFormat | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  const w = num(first(obj.w, obj.width, obj.wMm, obj.sheetW), 0);
  const l = num(first(obj.l, obj.length, obj.height, obj.lMm, obj.sheetL), 0);
  if (!(w > 0) || !(l > 0)) return null;

  const pricePerM2 = num(
    first(obj.pricePerM2, obj.price_per_m2, obj.perM2, obj.priceM2),
    0,
  );
  const rawPrice = num(first(obj.price, obj.pricePerSheet, obj.cost, obj.sum), 0);
  const price =
    pricePerM2 > 0 && rawPrice <= 0 ? (pricePerM2 * (w * l)) / 1e6 : rawPrice;

  const boardName = str(
    first(obj.boardName, obj.board_name, obj.board, obj.mark, obj.grade),
    "",
  ).trim();

  return {
    id: str(obj.id).trim() || genId(`f${index}`),
    name:
      str(obj.name).trim() ||
      str(first(obj.title, obj.label)).trim() ||
      `${Math.round(w)}×${Math.round(l)}`,
    boardName: boardName || fallbackBoard,
    w,
    l,
    price,
  };
}

/** Ищет базовый формат, к которому относится элемент прайса. */
function findBaseFormat(
  bases: SheetFormat[],
  raw: unknown,
): SheetFormat | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const id = str(obj.id).trim();
  if (id) {
    const byId = bases.find((f) => f.id === id);
    if (byId) return byId;
  }
  const formatId = str(first(obj.formatId, obj.format_id, obj.sheetId)).trim();
  if (formatId) {
    const byFormatId = bases.find((f) => f.id === formatId);
    if (byFormatId) return byFormatId;
  }
  const name = str(first(obj.name, obj.formatName, obj.format_name)).trim();
  if (name) {
    const lower = name.toLowerCase();
    const byName = bases.find(
      (f) => f.name.toLowerCase() === lower || f.id.toLowerCase() === lower,
    );
    if (byName) return byName;
  }
  const w = num(first(obj.w, obj.width), 0);
  const l = num(first(obj.l, obj.length), 0);
  if (w > 0 && l > 0) {
    return bases.find((f) => f.w === w && f.l === l);
  }
  return undefined;
}

/**
 * Приводит значения полей старой формы к состоянию расчёта.
 *
 * Имена полей в старой программе неизвестны заранее, поэтому берём
 * первое подходящее из набора синонимов. Расчёт, который не удалось
 * восстановить, просто останется дефолтным.
 */
export function parseLegacyCalcFields(
  raw: unknown,
): LegacyCalcState | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  const rowsRaw = Array.isArray(obj.rows) ? obj.rows : [];
  const rows = rowsRaw
    .map((row, index) => {
      if (!row || typeof row !== "object") return null;
      const r = row as Record<string, unknown>;
      const dieId = str(first(r.dieId, r.die_id, r.id)).trim();
      if (!dieId) return null;
      return {
        dieId,
        demand: num(first(r.demand, r.qty, r.count, r.amount), 0),
        allowRotate:
          first(r.allowRotate, r.allow_rotate) === undefined
            ? true
            : Boolean(first(r.allowRotate, r.allow_rotate)),
        forceRotate: Boolean(first(r.forceRotate, r.force_rotate, r.forced)),
      };
    })
    .filter((row): row is NonNullable<typeof row> => Boolean(row));

  return {
    formatId: str(first(obj.formatId, obj.format_id, obj.format)).trim(),
    customW: num(first(obj.customW, obj.custom_w, obj.w, obj.width, obj.sheetW), 0),
    customL: num(first(obj.customL, obj.custom_l, obj.l, obj.length, obj.sheetL), 0),
    customPrice: num(
      first(obj.customPrice, obj.custom_price, obj.price, obj.sheetPrice),
      0,
    ),
    gap: num(first(obj.gap, obj.gapMm, obj.gap_mm), 0),
    edge: num(first(obj.edge, obj.edgeMm, obj.edge_mm), 0),
    mode: parseMode(obj.mode),
    allowRotation:
      first(obj.allowRotation, obj.allow_rotation, obj.rotation) === undefined
        ? true
        : Boolean(first(obj.allowRotation, obj.allow_rotation, obj.rotation)),
    qty: num(first(obj.qty, obj.quantity, obj.count, obj.tirazh), 0),
    work: num(first(obj.work, obj.workPrice, obj.labor), 0),
    rows,
  };
}

/**
 * Преобразует старый файл в строки листов и штанцформ.
 *
 * Пустой результат (ни одного листа) означает, что файл не в том
 * формате, который мы ожидали: импортёр сообщит об этом человеку.
 */
export function importLegacyDatabase(raw: unknown): LegacyImportResult {
  const notes: string[] = [];
  const formats: SheetFormat[] = [];
  const dies: CartonDie[] = [];

  const obj =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};

  // ── Форматы листов: сначала «entries» ──────────────────────────
  const entriesRaw = Array.isArray(obj.entries) ? obj.entries : [];
  const bases: SheetFormat[] = [];
  entriesRaw.forEach((entry, index) => {
    const sheet = parseSheetEntry(entry, index, "");
    if (sheet) {
      bases.push(sheet);
      formats.push(sheet);
    }
  });
  if (entriesRaw.length) {
    notes.push(`Форматов листа из раздела entries: ${bases.length} из ${entriesRaw.length}`);
  }

  // ── Прайсы: каждая запись прайса — тоже строка листа ───────────
  const priceListsRaw = Array.isArray(obj.priceLists) ? obj.priceLists : [];
  let priceRows = 0;
  let priceLost = 0;
  priceListsRaw.forEach((list, listIndex) => {
    if (!list || typeof list !== "object" || Array.isArray(list)) return;
    const listObj = list as Record<string, unknown>;
    const board = str(
      first(listObj.name, listObj.board, listObj.boardName, listObj.title),
      "",
    ).trim();
    const listEntries = Array.isArray(listObj.entries) ? listObj.entries : [];
    listEntries.forEach((entry, index) => {
      const sheet = parseSheetEntry(entry, listIndex * 1000 + index, board);
      if (sheet) {
        // Если запись прайса ссылается на базовый формат — наследуем
        // его габарит и название: в прайсе их может не быть.
        const base = findBaseFormat(bases, entry);
        if (base) {
          sheet.name = base.name;
          sheet.w = base.w;
          sheet.l = base.l;
          if (!sheet.price) sheet.price = base.price;
        }
        formats.push(sheet);
        priceRows += 1;
      } else {
        priceLost += 1;
      }
    });
  });
  if (priceListsRaw.length) {
    notes.push(
      priceLost
        ? `Записей из прайсов перенесено в листы: ${priceRows}, без габарита пропущено: ${priceLost}`
        : `Записей из прайсов перенесено в листы: ${priceRows}`,
    );
  }

  // ── Штанцформы: в старом файле их может не быть ───────────────
  const diesRaw = Array.isArray(obj.dies) ? obj.dies : [];
  diesRaw.forEach((die, index) => {
    if (!die || typeof die !== "object") return;
    const d = die as Record<string, unknown>;
    const a = num(first(d.a, d.aMm, d.a_mm), 0);
    const b = num(first(d.b, d.bMm, d.b_mm), 0);
    if (!(a > 0) || !(b > 0)) return;
    dies.push({
      id: str(d.id).trim() || genId(`d${index}`),
      name: str(first(d.name, d.title)).trim() || `Форма ${index + 1}`,
      a,
      b,
      note: str(d.note).trim(),
    });
  });

  // ── Сохранённые расчёты и поля формы ───────────────────────────
  const calcs = Array.isArray(obj.calcs) ? obj.calcs : [];
  const calcState = parseLegacyCalcFields(obj.fields);

  // Дубликаты id убираем: они приходят из файла и могут совпасть.
  const seen = new Set<string>();
  const uniqueFormats = formats.filter((f) => {
    if (seen.has(f.id)) return false;
    seen.add(f.id);
    return true;
  });

  return {
    formats: uniqueFormats,
    dies,
    priceLists: priceListsRaw,
    calcs,
    calcState,
    notes,
  };
}

/**
 * Похож ли файл на старый формат калькулятора.
 *
 * Признаки: поле app = "carton-calc" или разделы entries/priceLists.
 */
export function looksLikeLegacy(raw: unknown): boolean {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;
  if (obj.app === "carton-calc") return true;
  return Array.isArray(obj.entries) || Array.isArray(obj.priceLists);
}
