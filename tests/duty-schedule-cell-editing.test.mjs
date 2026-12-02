// =========================================================
// FILE: tests/duty-schedule-cell-editing.test.mjs
// Правка ячейки в табеле охраны: одна форма на ячейку.
//
// Раньше правка определялась только по дате, поэтому клик по ячейке
// открывал форму сразу во всех строках сотрудников: окна перекрывали
// друг друга, а обработчик «клик мимо — закрыть» закрывал их все
// разом — в поле нельзя было попасть, и часы не менялись.
//
// Запуск: npm run test:duty-schedule
// =========================================================

import assert from "node:assert/strict";
import test from "node:test";

import {
  isCellEditing,
  isClickInsideCellEditor,
} from "../src/components/admin/duty-schedule/cell-editing.ts";

const DATE = "2026-11-12";

test("правка видна только в своей ячейке", () => {
  const editing = { kind: "cell", date: DATE, empId: "emp-1" };
  assert.equal(isCellEditing(editing, DATE, "emp-1"), true, "своя ячейка");
});

test("та же дата у другого сотрудника — не его ячейка", () => {
  const editing = { kind: "cell", date: DATE, empId: "emp-1" };
  assert.equal(
    isCellEditing(editing, DATE, "emp-2"),
    false,
    "у другого сотрудника форма открываться не должна",
  );
});

test("другая дата — не та ячейка", () => {
  const editing = { kind: "cell", date: DATE, empId: "emp-1" };
  assert.equal(isCellEditing(editing, "2026-11-13", "emp-1"), false);
});

test("правка имени или суммы не открывает форму ячейки", () => {
  assert.equal(
    isCellEditing({ kind: "name", empId: "emp-1" }, DATE, "emp-1"),
    false,
  );
  assert.equal(
    isCellEditing({ kind: "amount", empId: "emp-1" }, DATE, "emp-1"),
    false,
  );
});

test("без правки ничего не редактируется", () => {
  assert.equal(isCellEditing(null, DATE, "emp-1"), false);
  assert.equal(isCellEditing(undefined, DATE, "emp-1"), false);
});

/* ── клик мимо ─────────────────────────────────────────────────── */

test("клик внутри формы ячейки не закрывает текущую форму", () => {
  // Соседняя форма в другой строке: клик по ней — это не «клик мимо».
  const inside = {
    closest: (selector) => (selector === ".ds-cell-editor" ? {} : null),
  };
  assert.equal(isClickInsideCellEditor(inside), true);
});

test("клик по таблице — это клик мимо", () => {
  const outside = { closest: () => null };
  assert.equal(isClickInsideCellEditor(outside), false);
});

test("неизвестная цель не считается кликом по форме", () => {
  assert.equal(isClickInsideCellEditor(null), false);
  assert.equal(isClickInsideCellEditor({}), false);
});
