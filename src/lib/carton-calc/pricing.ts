// =========================================================
// FILE: src/lib/carton-calc/pricing.ts
// Деньги калькулятора гофрокартона: площади, цена за м², цена листа,
// цена коробки, партия.
//
// Человек задаёт цену за лист. Всё остальное считается:
//   площадь листа  = W × L / 1e6
//   цена за м²     = цена листа ÷ площадь листа
//   коробок с листа= раскладка заготовок по габариту
// Поэтому цена за м² никогда не расходится с ценой за лист.
//
// Все суммы — в рублях.
// =========================================================

import type { SheetFormat } from "./types";

/** Площадь листа, м². */
export function sheetAreaM2(wMm: number, lMm: number): number {
  return (wMm * lMm) / 1e6;
}

/**
 * Цена за 1 м² по цене листа.
 *
 * Обратный счёт: человек знает, сколько стоит лист, а м² считается.
 */
export function sheetPricePerM2(price: number, areaM2: number): number {
  if (!(areaM2 > 0)) return 0;
  return price / areaM2;
}

/** Площадь формата листа, м². */
export function formatAreaM2(format: Pick<SheetFormat, "w" | "l">): number {
  return sheetAreaM2(format.w, format.l);
}

/** Цена за 1 м² формата листа, ₽. */
export function formatPricePerM2(format: Pick<SheetFormat, "w" | "l" | "price">): number {
  return sheetPricePerM2(format.price, formatAreaM2(format));
}

/** Цена листа, ₽. У листа своя цена — она и есть ответ. */
export function formatSheetPrice(format: Pick<SheetFormat, "price">): number {
  return format.price > 0 ? format.price : 0;
}

/**
 * Цена листа площадью areaM2 м² по цене за м².
 *
 * Обратный счёт: человек задаёт цену за лист, но при переборе размеров
 * листа известна уже цена за м² — из неё считаем цену каждого варианта.
 */
export function sheetPrice(areaM2: number, perM2: number): number {
  return areaM2 * perM2;
}

/**
 * Материал на одну коробку: цена листа, делённая на число коробок
 * с листа. Ровно то же, что цена за м² × площадь коробки, — но без
 * округлений на каждом шаге.
 */
export function boxMaterial(sheetCost: number, perSheet: number): number {
  if (!(perSheet > 0)) return 0;
  return sheetCost / perSheet;
}

/**
 * Цена коробки: материал (цена листа ÷ коробок с листа) плюс работа.
 */
export function boxPrice(sheetCost: number, perSheet: number, work: number): number {
  if (!(perSheet > 0)) return Number.NaN;
  return sheetCost / perSheet + work;
}

/**
 * Цена коробки в миксе: лист делится поровну между всеми коробками на
 * нём, поэтому у каждой коробки своя доля цены листа.
 */
export function mixBoxPrice(params: {
  /** Цена листа, ₽. */
  sheetCost: number;
  /** Сколько коробок (любых) на листе. */
  totalOnSheet: number;
  /** Работа за коробку, ₽. */
  work: number;
}): number {
  const { sheetCost, totalOnSheet, work } = params;
  if (!(totalOnSheet > 0)) return Number.NaN;
  return sheetCost / totalOnSheet + work;
}

/**
 * Материал на все коробки одной формы на листе (микс): доля формы в
 * общем количестве коробок × цена листа.
 */
export function mixDieMaterial(params: {
  sheetCost: number;
  totalOnSheet: number;
  countOfDie: number;
}): number {
  const { sheetCost, totalOnSheet, countOfDie } = params;
  if (!(totalOnSheet > 0)) return Number.NaN;
  return (sheetCost * countOfDie) / totalOnSheet;
}

/** Разбивка тиража: сколько листов и что в итоге по деньгам. */
export interface BatchBreakdown {
  /** Листов на тираж. */
  sheets: number;
  /** Коробок получится (с запасом на целые листы). */
  boxes: number;
  /** Материал на весь тираж. */
  materialTotal: number;
  /** Работа за весь тираж. */
  workTotal: number;
  /** Всего по тиражу. */
  grandTotal: number;
  /** Средняя цена коробки по тиражу. */
  perBox: number;
}

export function batchBreakdown(params: {
  /** Нужно коробок. */
  qty: number;
  /** Коробок с одного листа. */
  perSheet: number;
  /** Цена листа. */
  sheetCost: number;
  /** Работа за коробку. */
  work: number;
}): BatchBreakdown {
  const { qty, perSheet, sheetCost, work } = params;
  const sheets = perSheet > 0 && qty > 0 ? Math.ceil(qty / perSheet) : 0;
  const boxes = sheets * perSheet;
  const materialTotal = sheets * sheetCost;
  const workTotal = boxes * work;
  const grandTotal = materialTotal + workTotal;
  return {
    sheets,
    boxes,
    materialTotal,
    workTotal,
    grandTotal,
    perBox: boxes > 0 ? grandTotal / boxes : Number.NaN,
  };
}

/**
 * Деньги по миксу: листы на заказ и цена коробки каждой формы.
 *
 * Листов берём столько, сколько требует самая «требовательная» форма;
 * материал списывается на сделанные коробки поровну, поэтому цена
 * материала на коробку одинакова для всех форм микса.
 */
export interface MixBatchBreakdown {
  /** Листов на заказ. */
  sheets: number;
  /** Сколько коробок каждой формы будет сделано. */
  produced: Record<string, number>;
  /** Всего коробок. */
  boxes: number;
  /** Материал на весь заказ. */
  materialTotal: number;
  /** Работа за весь заказ. */
  workTotal: number;
  /** Всего по заказу. */
  grandTotal: number;
  /** Материал на одну коробку (одинаков для всех форм). */
  materialPerBox: number;
  /** Цена коробки по каждой форме. */
  pricePerBox: Record<string, number>;
}

export function mixBatchBreakdown(params: {
  /** Листов на заказ. */
  sheets: number;
  /** Сколько коробок каждой формы помещается на лист. */
  perSheet: Record<string, number>;
  /** Сколько коробок каждой формы нужно всего. */
  demand: Record<string, number>;
  /** Цена листа. */
  sheetCost: number;
  /** Работа за коробку по каждой форме. */
  workPerDie?: Record<string, number>;
}): MixBatchBreakdown {
  const { sheets, perSheet, demand, sheetCost } = params;
  const workPerDie = params.workPerDie ?? {};

  const produced: Record<string, number> = {};
  let boxes = 0;
  for (const [id, per] of Object.entries(perSheet)) {
    const made = sheets * per;
    if (made > 0) produced[id] = made;
    boxes += made;
  }

  const materialTotal = sheets * sheetCost;
  const materialPerBox = boxes > 0 ? materialTotal / boxes : 0;

  let workTotal = 0;
  const pricePerBox: Record<string, number> = {};
  for (const [id, count] of Object.entries(produced)) {
    const work = workPerDie[id] ?? 0;
    workTotal += count * work;
    pricePerBox[id] = materialPerBox + work;
  }

  return {
    sheets,
    produced,
    boxes,
    materialTotal,
    workTotal,
    grandTotal: materialTotal + workTotal,
    materialPerBox,
    pricePerBox,
  };
}

/** Форматирование денег: 1 234,50 ₽. */
export function formatMoney(value: number): string {
  if (!Number.isFinite(value)) return "—";
  return `${value.toLocaleString("ru-RU", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} ₽`;
}

/** Форматирование числа без дробной части: 1 234. */
export function formatInt(value: number): string {
  if (!Number.isFinite(value)) return "—";
  return value.toLocaleString("ru-RU", { maximumFractionDigits: 0 });
}

/** Форматирование числа с заданной точностью. */
export function formatNum(value: number, digits = 2): string {
  if (!Number.isFinite(value)) return "—";
  return value.toLocaleString("ru-RU", { maximumFractionDigits: digits });
}

/** Разбор числа из строки (запятая или точка). */
export function parseNumber(raw: unknown): number {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : 0;
  const cleaned = String(raw ?? "").replace(/\s+/g, "").replace(",", ".");
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : 0;
}
