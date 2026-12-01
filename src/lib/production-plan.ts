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
// Последняя колонка таблицы пустая: работник ставит ручкой галочку и
// пишет реальное количество, если что-то пошло не так. Поэтому план
// НЕ меняет складские остатки и не требует подтверждения: это бумага
// для цеха.
//
// Модуль чистый (без React и без базы) — его можно покрыть тестами.
// =========================================================

import { roundQty, type WarehouseAssembly } from "./warehouse-assembly";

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

/** Готовый план на изготовление. */
export interface ProductionPlan {
  /** Номер комплектации-источника (КМП-…). */
  assemblyNumber: number;
  /** Дата комплектации-источника. */
  assemblyDate: string;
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
 */
export function buildProductionPlan(
  assembly: Pick<
    WarehouseAssembly,
    "number" | "date" | "spentItems" | "producedItems" | "comment" | "createdBy"
  >,
  options: { planDate?: string | null } = {},
): ProductionPlan {
  const spent: ProductionPlanSpent[] = (assembly.spentItems ?? [])
    .filter((item) => Number(item.quantity) > 0)
    .map((item) => ({
      name: item.name,
      sku: item.sku ?? null,
      quantity: roundQty(Number(item.quantity) || 0),
    }));

  const produced = (assembly.producedItems ?? []).filter(
    (item) => Number(item.quantity) > 0,
  );

  const totalSheets = roundQty(
    spent.reduce((sum, item) => sum + item.quantity, 0),
  );
  const totalQuantity = roundQty(
    produced.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0),
  );

  const sheetsPerRow = distributeSheets(
    totalSheets,
    produced.map((item) => Number(item.quantity) || 0),
  );

  const rows: ProductionPlanRow[] = produced.map((item, idx) => ({
    index: idx + 1,
    name: item.name,
    sku: item.sku ?? null,
    quantity: roundQty(Number(item.quantity) || 0),
    sheetsSpent: sheetsPerRow[idx] ?? 0,
  }));

  return {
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
