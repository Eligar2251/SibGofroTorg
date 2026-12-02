// =========================================================
// FILE: src/components/admin/duty-schedule/cell-editing.ts
// Какая ячейка табеля сейчас редактируется.
//
// Модуль чистый (без React): правило «одна форма на ячейку» должно
// проверяться тестом, а не только глазами.
//
// ПОЧЕМУ ТАК
// Смена на дату есть у нескольких сотрудников, поэтому одного дня
// недостаточно: если определять правку только по дате, форма
// открывалась сразу во всех строках таблицы. Формы перекрывали друг
// друга, а обработчик «клик мимо — закрыть» закрывал их все разом —
// поле нельзя было нажать, и часы в ячейке не менялись.
// =========================================================

/** Что сейчас правят в таблице табеля. */
export type TableEditing =
  | { kind: "cell"; date: string; empId: string }
  | { kind: "name"; empId: string }
  | { kind: "phone"; empId: string }
  | { kind: "amount"; empId: string };

/**
 * Редактируется ли эта ячейка.
 *
 * Совпадать должны и дата, и сотрудник: правка одной ячейки не
 * задевает другие строки.
 */
export function isCellEditing(
  editing: TableEditing | null | undefined,
  date: string,
  empId: string,
): boolean {
  if (!editing || editing.kind !== "cell") return false;
  return editing.date === date && editing.empId === empId;
}

/**
 * Клик попал внутрь формы ячейки.
 *
 * Форм может быть открыто несколько (по одной в строке), поэтому клик
 * по соседней форме не должен закрывать текущую.
 */
export function isClickInsideCellEditor(target: EventTarget | null): boolean {
  const el = target as { closest?: (selector: string) => unknown } | null;
  if (!el || typeof el.closest !== "function") return false;
  return Boolean(el.closest(".ds-cell-editor"));
}
