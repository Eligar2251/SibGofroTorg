// =========================================================
// FILE: tests/production-plan.test.mjs
// План на изготовление: расчёт строк, проверка перед проведением,
// перевод в комплектацию и печатный бланк.
//
// Запуск: npm run test:production-plan
// =========================================================

import test from "node:test";
import assert from "node:assert/strict";

import {
  calcSheets,
  collectSheetHints,
  emptyPlanLine,
  findSheetHint,
  formatPlanDate,
  normalizePlanDate,
  normalizePlanLines,
  planPostProblems,
  planSheetNeeds,
  planToAssembly,
  planTotals,
  printFromAssembly,
  printFromPlan,
  setPlanNumber,
} from "../src/lib/production-plan.ts";
import {
  DEFAULT_PRODUCTION_PLAN_SETTINGS,
  normalizeProductionPlanSettings,
} from "../src/lib/production-plan-settings.ts";

/** Складская строка: 4 коробки с листа, 100 коробок. */
function stockLine(patch = {}) {
  return {
    ...emptyPlanLine("l1"),
    productId: "box",
    name: "Коробка 600×400×400",
    sku: "KB-600",
    sheetProductId: "sheet",
    sheetName: "Гофролист Т-24",
    perSheet: 4,
    quantity: 100,
    quantityManual: true,
    sheets: 25,
    ...patch,
  };
}

/* ── расчёт листов и коробок ─────────────────────────────────── */

test("вписали коробки — листы посчитались с округлением вверх", () => {
  let line = setPlanNumber(emptyPlanLine("a"), "perSheet", 4);
  line = setPlanNumber(line, "quantity", 101);
  assert.equal(line.sheets, 26);
  assert.equal(line.sheetsManual, false);
});

test("вписали листы — коробки посчитались", () => {
  let line = setPlanNumber(emptyPlanLine("a"), "sheets", 25);
  assert.equal(line.quantity, 0, "выход с листа ещё не указан");
  line = setPlanNumber(line, "perSheet", 4);
  assert.equal(line.quantity, 100);
});

test("вписанное руками не перетирается пересчётом", () => {
  let line = setPlanNumber(stockLine(), "sheets", 27);
  assert.deepEqual([line.quantity, line.sheets], [100, 27]);
  line = setPlanNumber(line, "perSheet", 5);
  assert.deepEqual([line.quantity, line.sheets], [100, 27]);
  assert.equal(calcSheets(line), 20, "расчёт остаётся виден рядом");
});

test("очистили поле — снова считает программа", () => {
  const manual = setPlanNumber(stockLine(), "sheets", 27);
  const auto = setPlanNumber(manual, "sheets", null);
  assert.equal(auto.sheets, 25);
  assert.equal(auto.sheetsManual, false);
});

test("коробка из нескольких листов считается без лишних листов", () => {
  let line = setPlanNumber(emptyPlanLine("a"), "perSheet", 0.333);
  line = setPlanNumber(line, "quantity", 1000);
  assert.equal(line.sheets, 3000);
});

test("строки из запроса чистятся, расчёт восстанавливается", () => {
  const [line, ...rest] = normalizePlanLines([
    { name: " Коробка ", perSheet: "4", quantity: 8, quantityManual: true, sheets: 999, paid: "да" },
    null,
  ]);
  assert.equal(rest.length, 0);
  assert.equal(line.name, "Коробка");
  assert.equal(line.sheets, 2, "нерукописное число пересчитано");
  assert.equal(line.paid, false);
  assert.deepEqual(normalizePlanLines("мусор"), []);
});

test("итоги: пустые строки не считаются", () => {
  const totals = planTotals([stockLine({ paid: true }), stockLine(), emptyPlanLine("x")]);
  assert.deepEqual(totals, { positions: 2, quantity: 200, sheets: 50, paid: 1 });
});

/* ── проведение ──────────────────────────────────────────────── */

test("проведению мешают только недозаполненные складские строки", () => {
  const manual = { ...emptyPlanLine("m"), name: "Лоток" };
  assert.deepEqual(planPostProblems([stockLine(), manual]), []);
  assert.match(planPostProblems([manual])[0], /проводить нечего/);
  assert.match(
    planPostProblems([stockLine(), stockLine({ sheetProductId: "" })])[0],
    /^Строка 2: лист не выбран из склада$/,
  );
});

test("цена коробки считается по листу своей строки", () => {
  const { spent, produced } = planToAssembly(
    [
      stockLine(), // 25 листов по 40 → 10 + 2
      stockLine({ id: "l2", productId: "tray", sheetProductId: "sheet2", perSheet: 2, quantity: 10, sheets: 5 }), // 100 / 2 + 2
    ],
    { sheet: 40, sheet2: 100 },
  );
  assert.deepEqual(spent, [
    { productId: "sheet", quantity: 25 },
    { productId: "sheet2", quantity: 5 },
  ]);
  assert.deepEqual(produced.map((p) => p.unitPrice), [12, 52]);
});

test("одинаковые коробки и листы складываются", () => {
  const lines = [stockLine(), stockLine({ id: "l2", quantity: 20, sheets: 5 })];
  assert.equal(planSheetNeeds(lines)[0].sheets, 30);
  const { produced } = planToAssembly(lines, { sheet: 40 });
  assert.equal(produced.length, 1);
  assert.equal(produced[0].quantity, 120);
  assert.equal(produced[0].unitPrice, 12);
});

/* ── подсказки ───────────────────────────────────────────────── */

test("лист и выход подсказываются из прошлых планов", () => {
  const plan = { number: 3, lines: [stockLine()] };
  const hints = collectSheetHints([plan], [
    { kind: "assembly", producedProductId: "box", spentProductId: "other", ratio: 6 },
  ]);
  assert.equal(findSheetHint(hints, "box").sheetProductId, "sheet");
  assert.equal(findSheetHint(hints, "box", "other").perSheet, 6);
  assert.equal(findSheetHint(hints, "нет такой"), null);
});

/* ── печать ──────────────────────────────────────────────────── */

test("в печатном бланке нет оплаты, артикула и числа листов", () => {
  const print = printFromPlan({
    number: 7,
    date: "2026-12-23",
    lines: [stockLine({ paid: true, sheets: 7777, sheetsManual: true }), stockLine(), emptyPlanLine("x")],
    comment: " Срочно ",
    createdBy: "Владелец",
  });
  assert.equal(print.source, "План ПЛ-7");
  assert.equal(print.rows.length, 3, "пустая строка остаётся — в неё пишут ручкой");
  for (const row of print.rows) assert.deepEqual(Object.keys(row), ["name", "quantity"]);
  assert.equal(print.totalQuantity, 200);
  assert.deepEqual(print.materials, ["Гофролист Т-24"]);
  assert.equal(print.comment, "Срочно");
  assert.ok(!JSON.stringify(print).includes("7777"), "листы не попали в бланк");
});

test("бланк по комплектации: только название и количество", () => {
  const print = printFromAssembly({
    number: 12,
    date: "2026-11-24",
    spentItems: [{ productId: "s", name: "Гофролист", sku: null, quantity: 7777 }],
    producedItems: [{ productId: "b", name: "Коробка", sku: "K", quantity: 1000 }],
    comment: null,
    createdBy: null,
  });
  assert.equal(print.source, "Комплектация КМП-12");
  assert.deepEqual(print.rows, [{ name: "Коробка", quantity: 1000 }]);
  assert.ok(!JSON.stringify(print).includes("7777"));
});

test("несохранённый план печатается без пометки «черновик»", () => {
  const print = printFromPlan({ date: "2026-12-23", lines: [stockLine()], comment: null, createdBy: null });
  assert.equal(print.source, "");
});

test("дата: мусор заменяется, печатается по-русски", () => {
  assert.match(normalizePlanDate("вчера"), /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(normalizePlanDate("2026-11-24T10:00:00Z"), "2026-11-24");
  assert.equal(formatPlanDate("2026-11-24"), "24.11.2026");
});

/* ── настройки бланка ────────────────────────────────────────── */

test("настройки бланка: мусор заменяется значениями по умолчанию", () => {
  const settings = normalizeProductionPlanSettings({ fontScale: "ерунда" });
  assert.equal(settings.fontScale, DEFAULT_PRODUCTION_PLAN_SETTINGS.fontScale);
  assert.equal(settings.title, DEFAULT_PRODUCTION_PLAN_SETTINGS.title);
  assert.equal(settings.showSpent, true);
});

test("настройки бланка: размер шрифта округляется к доступному", () => {
  assert.equal(normalizeProductionPlanSettings({ fontScale: 1.02 }).fontScale, 1);
  assert.equal(normalizeProductionPlanSettings({ fontScale: 1.3 }).fontScale, 1.15);
  assert.equal(normalizeProductionPlanSettings({ fontScale: 0.1 }).fontScale, 0.9);
});

test("настройки бланка: галочки и заголовок сохраняются", () => {
  const settings = normalizeProductionPlanSettings({
    fontScale: 1.15,
    showSpent: false,
    showHint: false,
    showSignatures: false,
    showCompany: false,
    title: "Задание цеху",
  });
  assert.equal(settings.fontScale, 1.15);
  assert.equal(settings.showSpent, false);
  assert.equal(settings.showHint, false);
  assert.equal(settings.showSignatures, false);
  assert.equal(settings.showCompany, false);
  assert.equal(settings.title, "Задание цеху");
});
