// =========================================================
// FILE: src/lib/employee-order.ts
// ПОРЯДОК СОТРУДНИКОВ В ТАБЛИЦЕ ЗАРПЛАТ
//
// В таблице зарплат строки идут по сотрудникам, и порядок этот
// задаёт сам пользователь: перетащил строку за ручку — сотрудник
// встал на новое место, и этот порядок сохранился.
//
// Номер строки хранится в employees.sort_order (меньше — выше).
// Пока миграция не применена, колонки нет: тогда порядок остаётся
// прежним (свежие сверху), а перестановка не работает — приложение
// не ломается, просто порядок не сохраняется.
//
// Файл без server-only зависимостей: его читают и клиент (перетаскивание),
// и сервер (сохранение порядка), и тесты.
// =========================================================

/** Минимум данных сотрудника, нужный для сортировки и перестановки. */
export interface OrderableEmployee {
  id: string;
  /** Номер строки в таблице: меньше — выше. */
  sortOrder?: number | null;
  /** Дата создания — запасной порядок, пока sort_order не задан. */
  createdAt?: string | null;
}

/** Приводит значение номера строки к числу; NaN и мусор → 0. */
function orderNumber(value: number | null | undefined): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Порядок сотрудников как в таблице зарплат: по номеру строки, а при
 * равных номерах — по дате создания (свежие сверху, как было раньше).
 */
export function compareEmployees(
  a: OrderableEmployee,
  b: OrderableEmployee
): number {
  const ao = orderNumber(a.sortOrder);
  const bo = orderNumber(b.sortOrder);
  if (ao !== bo) return ao - bo;
  const ac = a.createdAt || "";
  const bc = b.createdAt || "";
  if (ac !== bc) return ac < bc ? 1 : -1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Отсортированная копия списка сотрудников. */
export function sortEmployees<T extends OrderableEmployee>(list: T[]): T[] {
  return [...list].sort(compareEmployees);
}

/**
 * Переносит сотрудника draggedId на место targetId: перетаскиваемый
 * занимает позицию цели, остальные сдвигаются. Возвращает новый массив
 * (исходный не меняется).
 */
export function moveEmployeeTo<T extends OrderableEmployee>(
  list: T[],
  draggedId: string,
  targetId: string
): T[] {
  if (draggedId === targetId) return [...list];
  const next = [...list];
  const from = next.findIndex((e) => e.id === draggedId);
  const to = next.findIndex((e) => e.id === targetId);
  if (from < 0 || to < 0) return next;
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

/**
 * Сдвигает сотрудника на delta строк: -1 — вверх, +1 — вниз.
 * За границы списка не выходит.
 */
export function moveEmployeeBy<T extends OrderableEmployee>(
  list: T[],
  id: string,
  delta: number
): T[] {
  const index = list.findIndex((e) => e.id === id);
  if (index < 0) return [...list];
  const target = index + delta;
  if (target < 0 || target >= list.length) return [...list];
  const next = [...list];
  const [moved] = next.splice(index, 1);
  next.splice(target, 0, moved);
  return next;
}

/**
 * Расставляет сотрудников по запрошенному списку id: перечисленные идут
 * в указанном порядке, остальные — следом, в прежнем порядке.
 * Неизвестные и повторяющиеся id игнорируются.
 */
export function orderIdsByRequest(
  currentIds: string[],
  requestedIds: string[]
): string[] {
  const known = new Set(currentIds);
  const used = new Set<string>();
  const out: string[] = [];
  for (const id of requestedIds) {
    if (!known.has(id) || used.has(id)) continue;
    used.add(id);
    out.push(id);
  }
  for (const id of currentIds) {
    if (!used.has(id)) out.push(id);
  }
  return out;
}

/** То же, но для списка сотрудников: возвращает переставленный список. */
export function applyEmployeeOrder<T extends OrderableEmployee>(
  list: T[],
  requestedIds: string[]
): T[] {
  const byId = new Map(list.map((e) => [e.id, e]));
  return orderIdsByRequest(
    list.map((e) => e.id),
    requestedIds
  ).map((id) => byId.get(id)!);
}
