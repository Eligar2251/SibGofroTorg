// =========================================================
// FILE: tests/duty-schedule-payout-plan.test.mjs
// Раскладка зарплаты охраны по дням выплат.
// Запуск: npm run test:duty-schedule
// =========================================================

import assert from "node:assert/strict";
import test from "node:test";

import {
  daysOverLimit,
  defaultPayoutRule,
  normalizePayoutPlan,
  payoutRuleKey,
  planPayouts,
} from "../src/components/admin/duty-schedule/payout-plan.ts";

const PAIR = { step: 5000, weekdays: [1, 2, 5] };
const WED = { step: 10000, weekdays: [3] };
const weekday = (iso) => new Date(`${iso}T12:00:00`).getDay();

/** Декабрь 2026: 1-е — вторник; пн 4, вт 5, ср 5, чт 5, пт 4. */
function plan(people, extra = {}) {
  const res = planPayouts({
    year: 2026, month: 12, dailyLimit: 10000, remainderWeekdays: [4],
    people: people.map(([key, amount, rule]) => ({ key, amount, rule })), ...extra,
  });
  const byDay = new Map();
  for (const r of res.rows) byDay.set(r.date, (byDay.get(r.date) ?? 0) + r.amount);
  const limit = extra.dailyLimit ?? 10000;
  for (const [date, sum] of byDay) assert.ok(sum <= limit, `${date}: ${sum}`);
  for (const [key, amount] of people) {
    const paid = res.rows.filter((r) => r.key === key).reduce((s, r) => s + r.amount, 0);
    assert.equal(paid + (res.unplaced[key] ?? 0), Math.max(0, amount), `${key}: сумма сходится`);
  }
  return { ...res, of: (key) => res.rows.filter((r) => r.key === key) };
}

test("двое по 5000, третий 10 000 по средам, остатки по четвергам", () => {
  const p = plan([["x", 21045, PAIR], ["j", 20700, PAIR], ["o", 19320, WED]]);
  assert.deepEqual(p.unplaced, {});
  assert.deepEqual(p.of("x").map((r) => r.amount), [5000, 5000, 5000, 5000, 1045]);
  assert.deepEqual(p.of("x").slice(0, 4).map((r) => r.date), ["2026-12-01", "2026-12-04", "2026-12-07", "2026-12-08"]);
  assert.deepEqual(p.of("x").slice(0, 4).map((r) => r.date), p.of("j").slice(0, 4).map((r) => r.date), "платим паре в один день");
  assert.deepEqual(p.of("o").map((r) => [weekday(r.date), r.amount]), [[3, 10000], [4, 9320]]);
  for (const r of p.rows.filter((r) => r.remainder)) assert.equal(weekday(r.date), 4);
  // 1045 + 700 вместе в один четверг, 9320 — в другой: иначе больше 10 000.
  const small = p.rows.filter((r) => r.remainder && r.amount < 5000);
  assert.equal(new Set(small.map((r) => r.date)).size, 1);
});

test("надбавка +25 000 раскладывается вместе с зарплатой", () => {
  const p = plan([["x", 21045 + 25000, PAIR], ["j", 20700, PAIR], ["o", 19320, WED]]);
  assert.deepEqual(p.unplaced, {});
  assert.equal(p.of("x").filter((r) => r.amount === 5000).length, 9);
  assert.equal(p.of("x").at(-1).amount, 1045);
});

test("своих дней не хватило — добираем четвергами, потом другими днями", () => {
  const p = plan([["o", 88000, WED], ["x", 5000, PAIR]]);
  assert.deepEqual(p.unplaced, {});
  assert.equal(p.of("o").filter((r) => weekday(r.date) === 3).length, 5);
  assert.ok(p.of("o").some((r) => weekday(r.date) === 4));
});

test("в месяц не помещается — говорим сколько, лимит не нарушаем", () => {
  const p = plan([["o", 120000, WED]]);
  assert.deepEqual(p.unplaced, { o: 20000 });
});

test("на всех в день не хватает — платим по очереди", () => {
  const p = plan([["a", 20000, PAIR], ["b", 20000, PAIR], ["c", 20000, PAIR]]);
  const counts = ["a", "b", "c"].map((k) => p.of(k).length);
  assert.deepEqual(counts, [4, 4, 4]);
});

test("дата начала, нулевой шаг, шаг больше лимита и переплата", () => {
  assert.ok(plan([["x", 12000, PAIR]], { startDate: "2026-12-15" }).rows.every((r) => r.date >= "2026-12-15"));
  assert.ok(plan([["x", 12000, { step: 0, weekdays: [] }]]).rows.every((r) => weekday(r.date) === 4));
  assert.deepEqual(plan([["x", 6000, WED]], { dailyLimit: 3000 }).of("x").map((r) => r.amount), [3000, 3000]);
  assert.deepEqual(plan([["x", -500, PAIR]]).rows, []);
  assert.deepEqual(plan([["x", 5000, PAIR]], { dailyLimit: 0 }).unplaced, { x: 5000 });
});

test("настройки: по умолчанию, мусор и пустые дни", () => {
  const empty = normalizePayoutPlan(undefined);
  assert.deepEqual(empty, { dailyLimit: 10000, remainderWeekdays: [4], rules: {} });
  const odd = normalizePayoutPlan({ dailyLimit: "x", remainderWeekdays: [], rules: { a: { step: "7000", weekdays: [5, 1, 9, 1] }, b: null } });
  assert.deepEqual(odd, { dailyLimit: 10000, remainderWeekdays: [], rules: { a: { step: 7000, weekdays: [1, 5] } } });
  assert.deepEqual(defaultPayoutRule({ role: "fixed" }), WED);
  assert.deepEqual(defaultPayoutRule(null), PAIR);
  assert.equal(payoutRuleKey({ employeeId: "custom", employeeName: " Иванов " }), "name:иванов");
});

test("дни больше лимита после ручной правки", () => {
  const list = [{ date: "2026-12-02", amount: 10000 }, { date: "2026-12-02", amount: 1 }, { date: "2026-12-03", amount: 10000 }];
  assert.deepEqual(daysOverLimit(list, 10000), [{ date: "2026-12-02", total: 10001 }]);
});
