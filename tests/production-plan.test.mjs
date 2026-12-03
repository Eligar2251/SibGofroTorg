// =========================================================
// FILE: tests/production-plan.test.mjs
// План на изготовление по комплектации.
//
// Проверяется то, что работник увидит на бумаге:
//   • дата плана (по умолчанию — дата комплектации);
//   • позиции к изготовлению и их количество;
//   • сколько листов потрачено — считается автоматически;
//   • сумма листов по позициям совпадает с потраченным сырьём.
//
// Запуск: npm run test:production-plan
// =========================================================

import test from "node:test";
import assert from "node:assert/strict";

import {
  buildManualProductionPlan,
  buildProductionPlan,
  distributeSheets,
  formatPlanDate,
  normalizePlanDate,
} from "../src/lib/production-plan.ts";
import {
  DEFAULT_PRODUCTION_PLAN_SETTINGS,
  normalizeProductionPlanSettings,
} from "../src/lib/production-plan-settings.ts";

/** Комплектация: 250 листов → 1000 коробок. */
const ASSEMBLY = {
  number: 12,
  date: "2026-11-24",
  spentItems: [
    {
      productId: "p-sheet",
      name: "Гофролист Т-24 2000×1200",
      sku: "GL-24",
      quantity: 250,
      unitCost: 420,
      lineCost: 105000,
    },
  ],
  producedItems: [
    {
      productId: "p-box",
      name: "Коробка 600×400×400",
      sku: "KB-600",
      quantity: 1000,
      unitCost: 107,
      lineCost: 107000,
    },
  ],
  comment: "Срочно",
  createdBy: "Владелец",
};

/* ── делёж листов ─────────────────────────────────────────────── */

test("одна позиция получает все листы", () => {
  assert.deepEqual(distributeSheets(250, [1000]), [250]);
});

test("листы делятся пропорционально количеству", () => {
  const shares = distributeSheets(100, [1000, 500, 500]);
  assert.deepEqual(shares, [50, 25, 25]);
});

test("сумма долей равна исходному числу листов", () => {
  const shares = distributeSheets(7, [3, 1, 1]);
  const sum = shares.reduce((s, v) => s + v, 0);
  assert.ok(Math.abs(sum - 7) < 1e-9, `сумма ${sum} должна быть 7`);
});

test("остаток округления достаётся последней позиции", () => {
  const shares = distributeSheets(1, [1, 1, 1]);
  assert.deepEqual(shares, [0.33, 0.33, 0.34]);
});

test("листов нет — доли нулевые", () => {
  assert.deepEqual(distributeSheets(0, [100, 50]), [0, 0]);
});

test("пустой список позиций — пустой результат", () => {
  assert.deepEqual(distributeSheets(10, []), []);
});

/* ── план ─────────────────────────────────────────────────────── */

test("план: дата — по комплектации, позиции и количество на месте", () => {
  const plan = buildProductionPlan(ASSEMBLY);
  assert.equal(plan.planDate, "2026-11-24");
  assert.equal(plan.assemblyNumber, 12);
  assert.equal(plan.rows.length, 1);
  assert.equal(plan.rows[0].index, 1);
  assert.equal(plan.rows[0].name, "Коробка 600×400×400");
  assert.equal(plan.rows[0].sku, "KB-600");
  assert.equal(plan.rows[0].quantity, 1000);
  assert.equal(plan.rows[0].sheetsSpent, 250, "листы посчитаны автоматически");
  assert.equal(plan.totalQuantity, 1000);
  assert.equal(plan.totalSheets, 250);
});

test("план: дата можно задать свою (план на другой день)", () => {
  const plan = buildProductionPlan(ASSEMBLY, { planDate: "2026-11-25" });
  assert.equal(plan.planDate, "2026-11-25");
  assert.equal(plan.assemblyDate, "2026-11-24", "дата комплектации не меняется");
});

test("план: мусорная дата не ломает план", () => {
  const plan = buildProductionPlan(ASSEMBLY, { planDate: "завтра" });
  assert.match(plan.planDate, /^\d{4}-\d{2}-\d{2}$/);
});

test("план: несколько позиций — листы поделены, сумма сходится", () => {
  const plan = buildProductionPlan({
    ...ASSEMBLY,
    producedItems: [
      {
        productId: "p-1",
        name: "Коробка 600×400×400",
        sku: "KB-600",
        quantity: 600,
        unitCost: 100,
        lineCost: 60000,
      },
      {
        productId: "p-2",
        name: "Крышка",
        sku: "KP-1",
        quantity: 400,
        unitCost: 50,
        lineCost: 20000,
      },
    ],
  });
  assert.equal(plan.rows.length, 2);
  const sum = plan.rows.reduce((s, r) => s + r.sheetsSpent, 0);
  assert.ok(Math.abs(sum - 250) < 1e-9, `сумма листов ${sum} должна быть 250`);
  assert.equal(plan.rows[0].sheetsSpent, 150);
  assert.equal(plan.rows[1].sheetsSpent, 100);
});

test("план: сырьё и комментарий переносятся", () => {
  const plan = buildProductionPlan(ASSEMBLY);
  assert.equal(plan.spent.length, 1);
  assert.equal(plan.spent[0].name, "Гофролист Т-24 2000×1200");
  assert.equal(plan.spent[0].quantity, 250);
  assert.equal(plan.comment, "Срочно");
  assert.equal(plan.createdBy, "Владелец");
});

test("план: позиции без количества в план не попадают", () => {
  const plan = buildProductionPlan({
    ...ASSEMBLY,
    producedItems: [
      ...ASSEMBLY.producedItems,
      {
        productId: "p-zero",
        name: "Пустая",
        sku: null,
        quantity: 0,
        unitCost: null,
        lineCost: 0,
      },
    ],
  });
  assert.equal(plan.rows.length, 1);
});

test("план: вписанные руками позиции печатаются, но листов не получают", () => {
  const plan = buildProductionPlan({
    ...ASSEMBLY,
    producedItems: [
      ...ASSEMBLY.producedItems,
      {
        productId: "",
        name: "Крышка (вручную)",
        sku: null,
        quantity: 0,
        unitCost: null,
        lineCost: 0,
        printOnly: true,
      },
    ],
    spentItems: [
      ...ASSEMBLY.spentItems,
      {
        productId: "",
        name: "Скотч (вручную)",
        sku: null,
        quantity: 0,
        unitCost: null,
        lineCost: 0,
        printOnly: true,
      },
    ],
  });

  assert.equal(plan.rows.length, 2, "ручная позиция попала в бланк");
  assert.equal(plan.rows[1].name, "Крышка (вручную)");
  assert.equal(plan.rows[1].sheetsSpent, 0, "пустая ручная строка листов не получает");
  assert.equal(plan.rows[0].sheetsSpent, 250, "листы остались у складской позиции");
  assert.equal(plan.totalSheets, 250, "ручное сырьё в расчёт листов не входит");
  assert.equal(plan.spent.length, 2, "ручное сырьё с наименованием видно в бланке");
  assert.equal(plan.spent[0].name, "Гофролист Т-24 2000×1200");
  assert.equal(plan.spent[1].name, "Скотч (вручную)");
});

test("план: ручная позиция с количеством участвует в делёже листов", () => {
  const plan = buildProductionPlan({
    ...ASSEMBLY,
    producedItems: [
      ...ASSEMBLY.producedItems,
      {
        productId: "",
        name: "Крышка (вручную)",
        sku: null,
        quantity: 1000,
        unitCost: null,
        lineCost: 0,
        printOnly: true,
      },
    ],
  });

  assert.equal(plan.rows.length, 2);
  assert.equal(plan.rows[0].sheetsSpent, 125);
  assert.equal(plan.rows[1].sheetsSpent, 125);
  assert.equal(plan.totalSheets, 250, "сумма долей сошлась");
});

test("план: пустая строка бланка остаётся в бланке", () => {
  const plan = buildProductionPlan({
    ...ASSEMBLY,
    producedItems: [
      ...ASSEMBLY.producedItems,
      {
        productId: "",
        name: "",
        sku: null,
        quantity: 0,
        unitCost: null,
        lineCost: 0,
        printOnly: true,
      },
    ],
  });

  assert.equal(plan.rows.length, 2, "пустая строка не выбрасывается");
  assert.equal(plan.rows[1].name, "");
  assert.equal(plan.rows[1].sheetsSpent, 0);
  assert.equal(plan.rows[0].sheetsSpent, 250, "листы не ушли в пустую строку");
});

/* ── даты ─────────────────────────────────────────────────────── */

test("дата нормализуется к YYYY-MM-DD", () => {
  assert.equal(normalizePlanDate("2026-11-24"), "2026-11-24");
  assert.equal(normalizePlanDate("2026-11-24T10:00:00Z"), "2026-11-24");
  assert.match(normalizePlanDate(null), /^\d{4}-\d{2}-\d{2}$/);
  assert.match(normalizePlanDate("ерунда"), /^\d{4}-\d{2}-\d{2}$/);
});

test("дата печатается по-русски", () => {
  assert.equal(formatPlanDate("2026-11-24"), "24.11.2026");
  assert.equal(formatPlanDate(""), "—");
});

/* ── план без комплектации ───────────────────────────────────── */

test("план без комплектации: позиции и сырьё вводятся руками", () => {
  const plan = buildManualProductionPlan(
    [
      { name: "Коробка 600×400×400", sku: "KB-600", quantity: 1000 },
      { name: "Крышка", sku: "KP-600", quantity: 500 },
    ],
    {
      planDate: "2026-11-24",
      spent: [{ name: "Гофролист Т-24 2000×1200", quantity: 250 }],
      comment: "Без комплектации",
    },
  );

  assert.equal(plan.source, "manual", "план сделан без комплектации");
  assert.equal(plan.assemblyNumber, null, "комплектации нет");
  assert.equal(plan.assemblyDate, null);
  assert.equal(plan.planDate, "2026-11-24");
  assert.equal(plan.rows.length, 2);
  assert.equal(plan.totalQuantity, 1500, "всего изготовить");
  assert.equal(plan.totalSheets, 250, "всего листов");
  assert.equal(plan.spent.length, 1, "сырьё показано");
  assert.equal(plan.comment, "Без комплектации");
});

test("план без комплектации: листы делятся пропорционально количеству", () => {
  const plan = buildManualProductionPlan(
    [
      { name: "Коробка", quantity: 1000 },
      { name: "Крышка", quantity: 500 },
    ],
    { spent: [{ name: "Лист", quantity: 300 }] },
  );

  assert.deepEqual(
    plan.rows.map((row) => row.sheetsSpent),
    [200, 100],
  );
  assert.equal(plan.totalSheets, 300, "сумма долей равна сырью");
});

test("план без комплектации: свои листы у позиции не пересчитываются", () => {
  const plan = buildManualProductionPlan(
    [
      { name: "Коробка", quantity: 1000, sheets: 120 },
      { name: "Крышка", quantity: 500 },
    ],
    { spent: [{ name: "Лист", quantity: 300 }] },
  );

  assert.equal(plan.rows[0].sheetsSpent, 120, "заданное число сохранено");
  assert.equal(plan.rows[1].sheetsSpent, 180, "остаток сырья — второй позиции");
  assert.equal(plan.totalSheets, 300);
});

test("план без комплектации: пустые позиции сохраняются в бланке", () => {
  const plan = buildManualProductionPlan(
    [
      { name: "", quantity: 100 },
      { name: "Коробка", quantity: 0 },
      { name: "Крышка", quantity: 10 },
    ],
    { spent: [] },
  );

  assert.equal(plan.rows.length, 3, "все строки редактора попали в бланк");
  assert.equal(plan.rows[0].name, "");
  assert.equal(plan.rows[1].name, "Коробка");
  assert.equal(plan.rows[2].name, "Крышка");
  assert.equal(plan.totalQuantity, 110);
});

test("план без комплектации: листы достаются только строкам с количеством", () => {
  const plan = buildManualProductionPlan(
    [
      { name: "", quantity: 0 },
      { name: "Коробка", quantity: 1000 },
      { name: "Крышка", quantity: 1000 },
    ],
    { spent: [{ name: "Лист", quantity: 300 }] },
  );

  assert.equal(plan.rows[0].sheetsSpent, 0, "пустая строка листов не получает");
  assert.equal(plan.rows[1].sheetsSpent, 150);
  assert.equal(plan.rows[2].sheetsSpent, 150);
  assert.equal(plan.totalSheets, 300, "сумма долей сошлась с сырьём");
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
