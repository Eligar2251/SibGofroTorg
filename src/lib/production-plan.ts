// =========================================================
// FILE: src/lib/production-plan.ts
// План на изготовление для работника.
//
// План — это печатная таблица, которую получают цеховой работник:
// что изготовить, сколько и сколько листов на это потрачено.
// Источник плана — комплектация (КМП-…): сначала её проводят, потом
// печатают план по ней.
//
// Количество листов считается автоматически: комплектация списывает
// листы (сырьё) и приходует коробки (выход). Если позиция выхода одна,
// на неё приходится всё сырьё. Если позиций несколько, листы делятся
// между ними пропорционально количеству — столько же, сколько сырья
// приходится на единицу каждой позиции.
//
// Последняя колонка таблицы «Выполнено» — пустой квадратик: работник
// ставит ручкой галочку, когда позиция готова. Поэтому план НЕ меняет
// складские остатки и не требует подтверждения: это бумага для цеха.
//
// Модуль чистый (без React и без базы) — его можно покрыть тестами.
// =========================================================

import {
  isPrintOnlyLine,
  roundQty,
  type WarehouseAssembly,
} from "./warehouse-assembly";

/** Строка плана: одна позиция к изготовлению. */
export interface ProductionPlanRow {
  /** Порядковый номер строки. */
  index: number;
  /** Наименование позиции (что изготовить). */
  name: string;
  /** Артикул, если есть. */
  sku: string | null;
  /** Сколько единиц нужно изготовить (по комплектации). */
  quantity: number;
  /** Сколько листов на позицию потрачено (посчитано автоматически). */
  sheetsSpent: number;
}

/** Сырьё: что списывает комплектация. */
export interface ProductionPlanSpent {
  name: string;
  sku: string | null;
  quantity: number;
}

/** Откуда план: из комплектации или составлен руками. */
export type ProductionPlanSource = "assembly" | "manual";

/** Готовый план на изготовление. */
export interface ProductionPlan {
  /** Откуда план: «assembly» — из комплектации, «manual» — без неё. */
  source: ProductionPlanSource;
  /** Номер комплектации-источника (КМП-…). У ручного плана — null. */
  assemblyNumber: number | null;
  /** Дата комплектации-источника. У ручного плана — null. */
  assemblyDate: string | null;
  /** Дата плана. По умолчанию — дата комплектации. */
  planDate: string;
  /** Позиции к изготовлению. */
  rows: ProductionPlanRow[];
  /** Сырьё (листы), списанное комплектацией. */
  spent: ProductionPlanSpent[];
  /** Всего единиц к изготовлению. */
  totalQuantity: number;
  /** Всего листов по плану. */
  totalSheets: number;
  /** Комментарий комплектации — печатаем под таблицей. */
  comment: string | null;
  /** Кто проводил комплектацию. */
  createdBy: string | null;
}

/** Сколько знаков после запятой показываем у листов. */
const SHEETS_PRECISION = 2;

/**
 * Делит листы между позициями пропорционально количеству.
 *
 * Сумма долей всегда равна исходному числу листов: последней позиции
 * достаётся остаток (иначе «пол-листа» терялось бы на округлении).
 *
 * Одна позиция получает всё сырьё — это обычный случай: один лист →
 * один вид коробок.
 */
export function distributeSheets(
  totalSheets: number,
  quantities: number[],
): number[] {
  const total = Number(totalSheets) || 0;
  const qtys = quantities.map((q) => (Number(q) || 0));
  if (!qtys.length) return [];
  if (total <= 0) return qtys.map(() => 0);

  const sum = qtys.reduce((s, q) => s + q, 0);
  if (sum <= 0) return qtys.map(() => 0);
  if (qtys.length === 1) return [roundSheets(total)];

  const factor = 10 ** SHEETS_PRECISION;
  const shares = qtys.map((q) => Math.round((total * q) / sum * factor) / factor);
  // Остаток отдаём последней позиции: сумма долей должна совпасть
  // с исходным количеством листов.
  const allocated = shares.reduce((s, v) => s + v, 0);
  const last = shares.length - 1;
  shares[last] = roundSheets(Math.max(0, shares[last] + (total - allocated)));
  return shares;
}

/** Округление листов до «лист/сотые доли листа». */
function roundSheets(value: number): number {
  const factor = 10 ** SHEETS_PRECISION;
  return Math.round(value * factor) / factor;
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

/**
 * Собирает план на изготовление по комплектации.
 *
 * План строится по ПОЛУЧЕННЫМ позициям (коробкам): их и надо изготовить.
 * Листы берутся из списанных позиций (сырья).
 *
 * Строки, вписанные руками (без складского товара), в бланк попадают
 * как есть: работник должен увидеть, что человек дописал от руки.
 * Пустые строки тоже остаются — на них дописывают в цеху.
 * При этом в расчёте листов они не участвуют: листы делятся только
 * между настоящими позициями, иначе сумма «потерялась» бы.
 */
export function buildProductionPlan(
  assembly: Pick<
    WarehouseAssembly,
    "number" | "date" | "spentItems" | "producedItems" | "comment" | "createdBy"
  >,
  options: { planDate?: string | null } = {},
): ProductionPlan {
  const spentItems = assembly.spentItems ?? [];
  const producedItems = assembly.producedItems ?? [];

  // Сырьё: складские позиции (с количеством) + ручные с наименованием.
  // Совсем пустые строки в сводку «Сырьё» не идут — там нечего писать.
  const spent: ProductionPlanSpent[] = spentItems
    .filter((item) =>
      isPrintOnlyLine(item)
        ? String(item.name ?? "").trim() !== ""
        : Number(item.quantity) > 0
    )
    .map((item) => ({
      name: item.name,
      sku: item.sku ?? null,
      quantity: roundQty(Number(item.quantity) || 0),
    }));

  // Листы считаются по СКЛАДСКИМ позициям — ровно как раньше.
  // Ручные строки сырья (например «скотч — 2 шт.») в расчёт листов
  // не входят: это не листы картона, и сумма долей должна сойтись.
  const totalSheets = roundQty(
    spentItems
      .filter((item) => !isPrintOnlyLine(item))
      .reduce((sum, item) => sum + (Number(item.quantity) || 0), 0),
  );

  // Позиции к изготовлению: складские (с количеством) + все ручные,
  // включая пустые строки бланка.
  const produced = producedItems.filter(
    (item) => isPrintOnlyLine(item) || Number(item.quantity) > 0,
  );
  const totalQuantity = roundQty(
    produced.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0),
  );

  // Листы делятся только между строками с количеством: пустая строка
  // бланка не должна «съесть» листы и не должна ломать сумму долей.
  const quantities = produced.map((item) => Number(item.quantity) || 0);
  const activeIndexes = quantities
    .map((qty, idx) => (qty > 0 ? idx : -1))
    .filter((idx) => idx >= 0);
  const activeShares = distributeSheets(
    totalSheets,
    activeIndexes.map((idx) => quantities[idx]),
  );
  const sheetsByIndex = new Map<number, number>();
  activeIndexes.forEach((idx, pos) => sheetsByIndex.set(idx, activeShares[pos] ?? 0));

  const rows: ProductionPlanRow[] = produced.map((item, idx) => ({
    index: idx + 1,
    name: item.name,
    sku: item.sku ?? null,
    quantity: roundQty(Number(item.quantity) || 0),
    sheetsSpent: sheetsByIndex.get(idx) ?? 0,
  }));

  return {
    source: "assembly",
    assemblyNumber: assembly.number,
    assemblyDate: assembly.date,
    planDate: normalizePlanDate(options.planDate ?? assembly.date),
    rows,
    spent,
    totalQuantity,
    totalSheets,
    comment: assembly.comment ?? null,
    createdBy: assembly.createdBy ?? null,
  };
}

/* ──────────────── план без комплектации ──────────────── */

/** Позиция ручного плана: то, что человек ввёл сам. */
export interface ManualPlanItem {
  /** Наименование позиции (что изготовить). */
  name: string;
  /** Артикул, если есть. */
  sku?: string | null;
  /** Сколько единиц изготовить. */
  quantity: number;
  /**
   * Листов на позицию. Если не задано (null) — считаются
   * автоматически: сырьё делится между позициями пропорционально
   * количеству, как и в плане по комплектации.
   */
  sheets?: number | null;
}

/** Сырьё ручного плана: что расходуется. */
export interface ManualPlanSpentItem {
  name: string;
  sku?: string | null;
  quantity: number;
}

/** Настройки сборки ручного плана. */
export interface ManualPlanOptions {
  /** Дата плана. По умолчанию — сегодня. */
  planDate?: string | null;
  /** Сырьё: листы и материалы, которые расходуются. */
  spent?: ManualPlanSpentItem[];
  /** Комментарий к плану — печатается под таблицей. */
  comment?: string | null;
  /** Кто выдал план. */
  createdBy?: string | null;
}

/**
 * Собирает план на изготовление БЕЗ комплектации.
 *
 * Нужен, когда работник зовут изготовить то, что не проходило через
 * склад: человек вводит позиции руками, а листы считаются по тому же
 * правилу, что и в плане по комплектации (сырьё делится между
 * позициями пропорционально количеству).
 *
 * Если для позиции листы заданы вручную — берутся как есть, а
 * оставшееся сырьё делится между остальными позициями.
 *
 * Все строки редактора попадают в бланк как есть — включая пустые:
 * работник дописывает на них от руки.
 */
export function buildManualProductionPlan(
  items: ManualPlanItem[],
  options: ManualPlanOptions = {},
): ProductionPlan {
  // Строки редактора сохраняются все: пустые тоже (на них пишут в цеху).
  const clean = (items ?? []).map((item) => ({
    name: String(item?.name ?? "").trim(),
    sku: item?.sku ? String(item.sku) : null,
    quantity: roundQty(Number(item?.quantity) || 0),
    sheets:
      item?.sheets == null
        ? null
        : Number.isFinite(Number(item.sheets)) && Number(item.sheets) >= 0
          ? roundQty(Number(item.sheets))
          : null,
  }));

  // Сырьё в сводку бланка: с наименованием или с количеством.
  const spent: ProductionPlanSpent[] = (options.spent ?? [])
    .filter(
      (item) =>
        String(item?.name ?? "").trim() !== "" ||
        (Number(item?.quantity) || 0) > 0
    )
    .map((item) => ({
      name: String(item.name ?? "").trim(),
      sku: item.sku ?? null,
      quantity: roundQty(Number(item.quantity) || 0),
    }));

  const spentTotal = roundQty(spent.reduce((s, item) => s + item.quantity, 0));

  // Листы, заданные руками, — как есть. Остаток сырья делим между
  // позициями, где листы не заданы.
  const explicit: (number | null)[] = clean.map((item) => item.sheets);
  const explicitTotal = roundQty(
    explicit.reduce<number>((s, value) => s + (value ?? 0), 0),
  );
  const rest = roundQty(Math.max(0, spentTotal - explicitTotal));
  const autoIndexes = explicit
    .map((value, index) => (value == null ? index : -1))
    .filter((index) => index >= 0);
  // Листы делятся только между строками с количеством: пустая строка
  // бланка не должна ни получить листы, ни сломать сумму долей.
  const autoQtyIndexes = autoIndexes.filter((index) => clean[index].quantity > 0);
  const autoShares = distributeSheets(
    rest,
    autoQtyIndexes.map((index) => clean[index].quantity),
  );
  const autoSheetByIndex = new Map<number, number>();
  autoQtyIndexes.forEach((index, pos) =>
    autoSheetByIndex.set(index, autoShares[pos] ?? 0)
  );

  const rows: ProductionPlanRow[] = clean.map((item, index) => ({
    index: index + 1,
    name: item.name,
    sku: item.sku,
    quantity: item.quantity,
    sheetsSpent: explicit[index] ?? autoSheetByIndex.get(index) ?? 0,
  }));

  const totalQuantity = roundQty(
    rows.reduce((s, row) => s + row.quantity, 0),
  );
  const totalSheets = roundQty(
    rows.reduce((s, row) => s + row.sheetsSpent, 0),
  );

  return {
    source: "manual",
    assemblyNumber: null,
    assemblyDate: null,
    planDate: normalizePlanDate(options.planDate ?? null),
    rows,
    spent,
    totalQuantity,
    totalSheets,
    comment: options.comment?.trim() || null,
    createdBy: options.createdBy ?? null,
  };
}
