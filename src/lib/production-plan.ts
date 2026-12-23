// =========================================================
// FILE: src/lib/production-plan.ts
// План на изготовление.
//
// ПОРЯДОК РАБОТЫ
// План — отдельный документ (ПЛ-…). Его составляют заранее, правят
// сколько угодно и печатают для цеха; склад он не трогает. Когда всё
// готово, план можно ПРОВЕСТИ: по нему создаётся одна комплектация
// КМП-… (листы списываются, коробки приходуются). Можно и не проводить.
// Отменили проведение — план снова черновик и снова правится.
//
// РАСЧЁТ СТРОКИ
// В строке три числа: коробок с листа, листов, коробок. Ввёл коробки —
// посчитались листы, ввёл листы — посчитались коробки. Вписанное руками
// число программа не перетирает: рядом показывает, сколько вышло бы по
// расчёту, и вернуть автоматику можно одним нажатием.
//
// ПЕЧАТЬ
// На бумаге нет числа листов — только что и сколько сделать, оплачено ли
// и квадратик «Выполнено» для отметки ручкой.
//
// Модуль чистый (без React и без базы) — покрыт тестами.
// =========================================================

import {
  DEFAULT_ASSEMBLY_SURCHARGE_RUB,
  isPrintOnlyLine,
  roundMoney,
  roundQty,
  type AssemblyDraftLine,
  type AssemblyPreset,
  type WarehouseAssembly,
} from "./warehouse-assembly";

/** Больше строк в одном плане не бывает — защита от мусора в запросе. */
const MAX_LINES = 300;

/* ──────────────── документ ──────────────── */

export type ProductionPlanStatus = "draft" | "posted";

/** Строка плана: что сделать и из какого листа. */
export interface PlanLine {
  id: string;
  /** Коробка со склада. Пусто — название вписано руками. */
  productId: string;
  name: string;
  sku: string;
  /** Лист со склада. Пусто — название вписано руками. */
  sheetProductId: string;
  sheetName: string;
  /** Коробок с одного листа. 0 — не указано, считать не из чего. */
  perSheet: number;
  /** Коробок к изготовлению. */
  quantity: number;
  /** Количество коробок вписано руками. */
  quantityManual: boolean;
  /** Листов на строку. */
  sheets: number;
  /** Количество листов вписано руками. */
  sheetsManual: boolean;
  paid: boolean;
}

export interface ProductionPlanDoc {
  id: string;
  /** Номер ПЛ-…. */
  number: number;
  /** Дата плана YYYY-MM-DD. */
  date: string;
  status: ProductionPlanStatus;
  lines: PlanLine[];
  comment: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  /** Комплектация, которой план проведён. */
  assemblyId: string | null;
  assemblyNumber: number | null;
  /** Номер версии: не даёт двум вкладкам затереть правки друг друга. */
  rev: number;
}

export function emptyPlanLine(id: string): PlanLine {
  return {
    id,
    productId: "",
    name: "",
    sku: "",
    sheetProductId: "",
    sheetName: "",
    perSheet: 0,
    quantity: 0,
    quantityManual: false,
    sheets: 0,
    sheetsManual: false,
    paid: false,
  };
}

/** Дата в формате YYYY-MM-DD; пустое или мусор — сегодня. */
export function normalizePlanDate(value: string | null | undefined): string {
  const raw = String(value ?? "").slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  return new Date().toISOString().slice(0, 10);
}

/** «12.11.2026» — так дату видят в цеху. */
export function formatPlanDate(iso: string): string {
  const raw = String(iso ?? "").slice(0, 10);
  const [y, m, d] = raw.split("-");
  if (!y || !m || !d) return raw || "—";
  return `${d}.${m}.${y}`;
}

/* ──────────────── расчёт строки ──────────────── */

/**
 * «0,333 коробки с листа» — это на самом деле 3 листа на коробку.
 * Без поправки 100 таких коробок потребовали бы 301 лист вместо 300.
 */
function exactPerSheet(perSheet: number): number {
  if (perSheet >= 1) return perSheet;
  const sheetsPerBox = Math.round(1 / perSheet);
  return Math.abs(perSheet * sheetsPerBox - 1) < 0.002
    ? 1 / sheetsPerBox
    : perSheet;
}

/** Сколько листов нужно на коробки строки. null — считать не из чего. */
export function calcSheets(
  line: Pick<PlanLine, "quantity" | "perSheet">,
): number | null {
  if (!(line.perSheet > 0) || !(line.quantity > 0)) return null;
  // Неполный лист — всё равно лист. Поправка гасит погрешность деления.
  return Math.ceil(line.quantity / exactPerSheet(line.perSheet) - 1e-6);
}

/** Сколько коробок выйдет из листов строки. null — считать не из чего. */
export function calcQuantity(
  line: Pick<PlanLine, "sheets" | "perSheet">,
): number | null {
  if (!(line.perSheet > 0) || !(line.sheets > 0)) return null;
  return Math.floor(line.sheets * exactPerSheet(line.perSheet) + 1e-6);
}

/** Пересчитывает то, что не вписано руками. */
export function recalcPlanLine(line: PlanLine): PlanLine {
  if (line.quantityManual && line.sheetsManual) return line;
  if (line.quantityManual) return { ...line, sheets: calcSheets(line) ?? 0 };
  if (line.sheetsManual) return { ...line, quantity: calcQuantity(line) ?? 0 };
  return { ...line, quantity: 0, sheets: 0 };
}

function cleanNumber(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? roundQty(n) : 0;
}

/** Коробок с листа храним точнее остального: от этого числа всё считается. */
function cleanPerSheet(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 10000) / 10000 : 0;
}

/** Правка числа в строке. null — поле очистили, снова считаем сами. */
export function setPlanNumber(
  line: PlanLine,
  field: "quantity" | "sheets" | "perSheet",
  value: number | null,
): PlanLine {
  if (field === "perSheet") {
    return recalcPlanLine({ ...line, perSheet: cleanPerSheet(value) });
  }
  const clean = cleanNumber(value);
  if (field === "quantity") {
    return recalcPlanLine({
      ...line,
      quantity: clean,
      quantityManual: value !== null,
    });
  }
  return recalcPlanLine({
    ...line,
    sheets: clean,
    sheetsManual: value !== null,
  });
}

/* ──────────────── проверка и итоги ──────────────── */

function text(value: unknown, max: number): string {
  return String(value ?? "").trim().slice(0, max);
}

/** Приводит строки из запроса или из базы к нормальному виду. */
export function normalizePlanLines(raw: unknown): PlanLine[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, MAX_LINES).flatMap((entry, index) => {
    if (!entry || typeof entry !== "object") return [];
    const item = entry as Record<string, unknown>;
    return [
      recalcPlanLine({
        id: text(item.id, 60) || `l${index + 1}`,
        productId: text(item.productId, 100),
        name: text(item.name, 300),
        sku: text(item.sku, 80),
        sheetProductId: text(item.sheetProductId, 100),
        sheetName: text(item.sheetName, 300),
        perSheet: cleanPerSheet(item.perSheet),
        quantity: cleanNumber(item.quantity),
        quantityManual: item.quantityManual === true,
        sheets: cleanNumber(item.sheets),
        sheetsManual: item.sheetsManual === true,
        paid: item.paid === true,
      }),
    ];
  });
}

/** Совсем пустая строка: на бумаге на ней дописывают от руки. */
export function isBlankPlanLine(line: PlanLine): boolean {
  return (
    !line.name && !line.sheetName && line.quantity <= 0 && line.sheets <= 0
  );
}

/** Строка, которая при проведении двигает склад. */
function isStockLine(line: PlanLine): boolean {
  return Boolean(line.productId || line.sheetProductId);
}

export function planTotals(lines: readonly PlanLine[]): {
  positions: number;
  quantity: number;
  sheets: number;
  paid: number;
} {
  const filled = lines.filter((line) => !isBlankPlanLine(line));
  return {
    positions: filled.length,
    quantity: roundQty(filled.reduce((s, line) => s + line.quantity, 0)),
    sheets: roundQty(filled.reduce((s, line) => s + line.sheets, 0)),
    paid: filled.filter((line) => line.paid).length,
  };
}

/** Сколько каких листов со склада нужно на весь план. */
export function planSheetNeeds(
  lines: readonly PlanLine[],
): Array<{ productId: string; name: string; sheets: number }> {
  const map = new Map<
    string,
    { productId: string; name: string; sheets: number }
  >();
  for (const line of lines) {
    if (!line.sheetProductId || !(line.sheets > 0)) continue;
    const prev = map.get(line.sheetProductId);
    map.set(line.sheetProductId, {
      productId: line.sheetProductId,
      name: line.sheetName,
      sheets: roundQty((prev?.sheets ?? 0) + line.sheets),
    });
  }
  return [...map.values()];
}

/**
 * Что мешает провести план. Пустой список — можно проводить.
 * Строки, целиком вписанные руками, не мешают: склад они не трогают.
 */
export function planPostProblems(lines: readonly PlanLine[]): string[] {
  const problems: string[] = [];
  lines.forEach((line, index) => {
    if (!isStockLine(line)) return;
    const missing = [
      line.productId ? "" : "коробка не выбрана из склада",
      line.sheetProductId ? "" : "лист не выбран из склада",
      line.quantity > 0 ? "" : "не указано, сколько коробок",
      line.sheets > 0 ? "" : "не указано, сколько листов",
    ].filter(Boolean);
    if (missing.length) {
      problems.push(`Строка ${index + 1}: ${missing.join(", ")}`);
    }
  });
  if (!problems.length && !lines.some(isStockLine)) {
    problems.push(
      "Нет ни одной строки со складскими позициями — проводить нечего",
    );
  }
  return problems;
}

/* ──────────────── проведение ──────────────── */

/**
 * План → строки комплектации.
 *
 * Все строки идут одним документом КМП-…. Цена коробки считается по
 * СВОЕЙ строке плана — цена её листа × листов ÷ коробок + 2 ₽, — а не
 * делится поровну на весь документ: листы в строках бывают разные.
 */
export function planToAssembly(
  lines: readonly PlanLine[],
  sheetPrices: Record<string, number | null | undefined>,
): { spent: AssemblyDraftLine[]; produced: AssemblyDraftLine[] } {
  const spent: AssemblyDraftLine[] = planSheetNeeds(
    lines.filter((line) => line.productId),
  ).map((need) => ({ productId: need.productId, quantity: need.sheets }));

  const boxes = new Map<string, { quantity: number; cost: number }>();
  const manual: PlanLine[] = [];
  for (const line of lines) {
    if (isBlankPlanLine(line)) continue;
    if (!line.productId || !line.sheetProductId) {
      manual.push(line);
      continue;
    }
    const prev = boxes.get(line.productId) ?? { quantity: 0, cost: 0 };
    boxes.set(line.productId, {
      quantity: roundQty(prev.quantity + line.quantity),
      cost:
        prev.cost + line.sheets * (Number(sheetPrices[line.sheetProductId]) || 0),
    });
  }

  const produced: AssemblyDraftLine[] = [...boxes].map(([productId, box]) => ({
    productId,
    quantity: box.quantity,
    // Цены листа нет — цена прихода нулевая, как и в обычной комплектации.
    unitPrice:
      box.cost > 0 && box.quantity > 0
        ? roundMoney(box.cost / box.quantity + DEFAULT_ASSEMBLY_SURCHARGE_RUB)
        : 0,
  }));

  for (const line of manual) {
    if (line.name) {
      produced.push({
        productId: "",
        name: line.name,
        sku: line.sku || null,
        quantity: line.quantity,
      });
    }
    if (line.sheetName) {
      spent.push({ productId: "", name: line.sheetName, quantity: line.sheets });
    }
  }
  return { spent, produced };
}

/* ──────────────── подсказки ──────────────── */

/** Связка «коробка — лист — сколько выходит» из прошлых документов. */
export interface SheetHint {
  productId: string;
  sheetProductId: string;
  perSheet: number;
}

/** Собирает связки: сначала из планов (свежие первыми), потом из КМП. */
export function collectSheetHints(
  plans: readonly ProductionPlanDoc[],
  presets: readonly AssemblyPreset[],
): SheetHint[] {
  const fromPlans = [...plans]
    .sort((a, b) => b.number - a.number)
    .flatMap((plan) => plan.lines)
    .filter((l) => l.productId && l.sheetProductId && l.perSheet > 0)
    .map(({ productId, sheetProductId, perSheet }) => ({
      productId,
      sheetProductId,
      perSheet,
    }));
  const fromAssemblies = presets
    .filter((preset) => preset.kind === "assembly" && preset.ratio > 0)
    .map((preset) => ({
      productId: preset.producedProductId,
      sheetProductId: preset.spentProductId,
      perSheet: preset.ratio,
    }));
  return [...fromPlans, ...fromAssemblies];
}

export function findSheetHint(
  hints: readonly SheetHint[],
  productId: string,
  sheetProductId?: string,
): SheetHint | null {
  if (!productId) return null;
  return (
    hints.find(
      (hint) =>
        hint.productId === productId &&
        (!sheetProductId || hint.sheetProductId === sheetProductId),
    ) ?? null
  );
}

/* ──────────────── печать ──────────────── */

/** Строка печатного бланка. */
export interface PlanPrintRow {
  name: string;
  sku: string | null;
  quantity: number;
  /** null — неизвестно: печатаем «да / нет», чтобы отметили ручкой. */
  paid: boolean | null;
}

/** Печатный бланк плана. Числа листов в нём нет намеренно. */
export interface PlanPrint {
  /** «План ПЛ-3», «КМП-12» или «черновик». */
  source: string;
  planDate: string;
  rows: PlanPrintRow[];
  /** Из каких листов делать — только названия. */
  materials: string[];
  totalQuantity: number;
  comment: string | null;
  createdBy: string | null;
}

function uniqueNames(names: Array<string | null | undefined>): string[] {
  return [...new Set(names.map((n) => String(n ?? "").trim()).filter(Boolean))];
}

/** Бланк по плану. Пустые строки остаются — на них пишут от руки. */
export function printFromPlan(
  plan: Pick<ProductionPlanDoc, "date" | "lines" | "comment" | "createdBy"> & {
    number?: number | null;
  },
): PlanPrint {
  return {
    source: plan.number ? `План ПЛ-${plan.number}` : "Черновик плана",
    planDate: normalizePlanDate(plan.date),
    rows: plan.lines.map((line) => ({
      name: line.name,
      sku: line.sku || null,
      quantity: line.quantity,
      paid: isBlankPlanLine(line) ? null : line.paid,
    })),
    materials: uniqueNames(plan.lines.map((line) => line.sheetName)),
    totalQuantity: planTotals(plan.lines).quantity,
    comment: plan.comment?.trim() || null,
    createdBy: plan.createdBy ?? null,
  };
}

/** Бланк по комплектации, проведённой без плана: оплата неизвестна. */
export function printFromAssembly(
  assembly: Pick<
    WarehouseAssembly,
    "number" | "date" | "spentItems" | "producedItems" | "comment" | "createdBy"
  >,
): PlanPrint {
  const produced = (assembly.producedItems ?? []).filter(
    (item) => isPrintOnlyLine(item) || Number(item.quantity) > 0,
  );
  return {
    source: `Комплектация КМП-${assembly.number}`,
    planDate: normalizePlanDate(assembly.date),
    rows: produced.map((item) => ({
      name: item.name,
      sku: item.sku ?? null,
      quantity: roundQty(item.quantity),
      paid: null,
    })),
    materials: uniqueNames((assembly.spentItems ?? []).map((i) => i.name)),
    totalQuantity: roundQty(
      produced.reduce((s, item) => s + (Number(item.quantity) || 0), 0),
    ),
    comment: assembly.comment ?? null,
    createdBy: assembly.createdBy ?? null,
  };
}
