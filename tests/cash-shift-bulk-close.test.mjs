// =========================================================
// FILE: tests/cash-shift-bulk-close.test.mjs
// МГНОВЕННОЕ ЗАКРЫТИЕ ВСЕХ КАССОВЫХ СМЕН (action=close-all)
//
// Проверяем closeAllCashShifts из src/lib/warehouse.ts на
// in-memory базе (tests/stubs/stub-supabase.ts):
//   • закрываются все незакрытые дни до текущего включительно;
//   • день с уже сохранённой сводкой не задваивается и не
//     переотмечает старые платежи;
//   • сегодняшняя сводка дополняется (merge), а не дублируется;
//   • день только с расходами получает сводку со снимком трат;
//   • будущие платежи не трогаются;
//   • повторный вызов ничего не делает (идемпотентность);
//   • API-маршрут и кнопка в «Кассовых сменах» связаны с action.
//
// Запуск: node --experimental-strip-types --import ./tests/api-register.mjs \
//         --test tests/cash-shift-bulk-close.test.mjs
// =========================================================

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const { closeAllCashShifts } = await import("../src/lib/warehouse.ts");
const { getWarehouseBusinessDate } = await import("../src/lib/warehouse-shared.ts");
const { resetStubDb, STUB_DB } = await import("./stubs/stub-supabase.ts");

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

/** Дата со сдвигом в днях от рабочей даты компании (Новосибирск). */
function day(offset) {
  const base = getWarehouseBusinessDate();
  const d = new Date(`${base}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

function payment(overrides) {
  return {
    id: "p",
    number: 1,
    date: day(0),
    direction: "incoming",
    type: "cash",
    cash_destination: null,
    counterparty: "ООО Ромашка",
    amount: 1000,
    is_paid: true,
    paid_at: day(0),
    exclude_from_balance: false,
    comment: null,
    created_at: `${day(0)}T09:00:00Z`,
    updated_at: `${day(0)}T09:00:00Z`,
    ...overrides,
  };
}

function collection(overrides) {
  return {
    id: "col",
    date: day(0),
    amount: 0,
    cash_amount: 0,
    transfer_amount: 0,
    vm_transfer_amount: 0,
    items: [],
    expenses: [],
    income_amount: 0,
    expenses_amount: 0,
    note: null,
    created_at: `${day(0)}T10:00:00Z`,
    ...overrides,
  };
}

function item(paymentId, amount, kind = "cash") {
  return {
    paymentId,
    number: 1,
    counterparty: "ООО Ромашка",
    amount,
    kind,
    cashAmount: kind === "cash" ? amount : 0,
    cardAmount: kind === "card" ? amount : 0,
    expenseAmount: 0,
  };
}

/** Полный набор: 4 закрываемых дня + 1 закрытый + будущее. */
function seed() {
  resetStubDb({
    bank_payments: [
      // День −4: незакрытая смена, наличный приход.
      payment({ id: "p-open", number: 101, date: day(-4) }),
      // День −3: сводка УЖЕ есть — старый платёж не должен переотмечаться,
      // а новый «хвост» не подтягивается в закрытый день.
      payment({ id: "p-old-d3", number: 102, date: day(-3) }),
      payment({ id: "p-tail-d3", number: 103, date: day(-3) }),
      // День −2: незакрытая смена, приход на карту ЮМ.
      payment({ id: "p-ym", number: 104, date: day(-2), type: "ym_card" }),
      // Сегодня: сводка есть, но платёж ещё не отмечен — должен влиться.
      payment({ id: "p-old-today", number: 105, date: day(0) }),
      payment({ id: "p-today", number: 106, date: day(0) }),
      // Будущее — не трогаем.
      payment({ id: "p-future", number: 107, date: day(1) }),
    ],
    salaries: [
      // День −1: только расход (наличная зарплата) — сводки нет.
      {
        id: "s-cash",
        employee_id: null,
        employee_name: "Иван Иванов",
        amount: 500,
        date: day(-1),
        source: "cash",
        is_paid: true,
        paid_at: null,
        comment: null,
        created_at: `${day(-1)}T09:00:00Z`,
      },
    ],
    cash_collections: [
      // Закрытый день −3: сводка сохранена, хвост p-tail-d3 не подтягиваем.
      collection({
        id: "col-d3",
        date: day(-3),
        amount: 1000,
        cash_amount: 1000,
        income_amount: 1000,
        items: [item("p-old-d3", 1000)],
      }),
      // Сегодня: сводка есть, но её нужно дополнить (merge).
      collection({
        id: "col-today",
        date: day(0),
        amount: 1000,
        cash_amount: 1000,
        income_amount: 1000,
        items: [item("p-old-today", 1000)],
      }),
    ],
    bank_account_transfers: [],
  });
}

// ─── Поведение closeAllCashShifts ─────────────────────────

test("mass close covers every open day up to now, nothing else", async () => {
  seed();

  const result = await closeAllCashShifts("Массовое закрытие смен");

  // Закрыты: −4 (наличный приход), −2 (ЮМ), −1 (только расход), 0 (merge).
  assert.deepEqual(result.closedDates, [day(-4), day(-2), day(-1), day(0)]);
  assert.equal(result.closedCount, 4);

  const rows = STUB_DB.cash_collections.rows;
  // Было 2 сводки + по одной на три открытых дня; сегодня — merge в
  // существующую сводку (update, не insert), поэтому строк ровно 5.
  assert.equal(rows.length, 5);

  const byDate = (date) => rows.filter((row) => row.date === date);
  assert.equal(byDate(day(-4)).length, 1);
  assert.equal(byDate(day(-2)).length, 1);
  assert.equal(byDate(day(-1)).length, 1);
  assert.equal(byDate(day(0)).length, 1, "сегодня — одна сводка, merge без дублей");

  // Закрытый день −3 не задет: ровно одна старая сводка, без новых items.
  const d3 = byDate(day(-3));
  assert.equal(d3.length, 1);
  assert.equal(d3[0].id, "col-d3");
  assert.deepEqual(
    d3[0].items.map((it) => it.paymentId),
    ["p-old-d3"],
    "хвостовой платёж закрытого дня не переотмечается"
  );

  // Приходы отмечены в своих днях.
  const d4Items = byDate(day(-4))[0].items;
  assert.deepEqual(d4Items.map((it) => it.paymentId), ["p-open"]);
  assert.equal(d4Items[0].kind, "cash");

  const d2Items = byDate(day(-2))[0].items;
  assert.deepEqual(d2Items.map((it) => it.paymentId), ["p-ym"]);
  assert.equal(d2Items[0].kind, "card", "приход на ЮМ помечается картой");

  // День только с расходами: сводка со снимком трат и без приходов.
  const d1 = byDate(day(-1))[0];
  assert.deepEqual(d1.items, []);
  assert.equal(d1.expenses.length, 1);
  assert.equal(d1.expenses[0].kind, "salary");
  assert.equal(d1.expenses[0].amount, 500);

  // Сегодняшняя сводка дополнена новым платежом, старые items сохранены.
  const today = byDate(day(0))[0];
  assert.equal(today.id, "col-today");
  assert.deepEqual(
    today.items.map((it) => it.paymentId).sort(),
    ["p-old-today", "p-today"]
  );

  // Будущий платёж не тронут.
  assert.equal(
    rows.flatMap((row) => row.items).some((it) => it.paymentId === "p-future"),
    false
  );
});

test("повторный запуск ничего не меняет (идемпотентность)", async () => {
  seed();
  await closeAllCashShifts("Массовое закрытие смен");
  const rowsAfterFirst = STUB_DB.cash_collections.rows.length;

  const second = await closeAllCashShifts("Массовое закрытие смен");
  assert.deepEqual(second.closedDates, []);
  assert.equal(second.closedCount, 0);
  assert.equal(STUB_DB.cash_collections.rows.length, rowsAfterFirst);
});

// ─── Связка API и интерфейса ──────────────────────────────

test("API кассовых смен обрабатывает action=close-all через closeAllCashShifts", () => {
  const source = read("src/app/api/admin/warehouse/cash-collections/route.ts");
  assert.match(source, /body\.action === "close-all"/);
  assert.match(source, /closeAllCashShifts\(/);
  assert.match(source, /logAdminAction\(/);
});

test("кнопка «Закрыть все смены» отправляет action=close-all", () => {
  const source = read("src/components/admin/WarehouseManager.tsx");
  assert.match(source, /Закрыть все смены/);
  assert.match(source, /action: "close-all"/);
  assert.match(source, /handleCloseAllCashShifts/);
});

test("closeAllCashShifts сохраняет сводки последовательно по одной дате", () => {
  const source = read("src/lib/warehouse.ts");
  const start = source.indexOf("export async function closeAllCashShifts");
  assert.notEqual(start, -1, "closeAllCashShifts экспортируется из warehouse.ts");
  const body = source.slice(start, source.indexOf("\nexport ", start + 10));
  assert.match(body, /listPendingCashPayments/);
  assert.match(body, /listCashExpenses/);
  assert.match(body, /await collectCash\(/);
});
