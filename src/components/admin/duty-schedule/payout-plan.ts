// =========================================================
// FILE: src/components/admin/duty-schedule/payout-plan.ts
// Раскладка зарплаты охраны по дням выплат.
//
// ПРАВИЛА
//   • у каждого человека свой шаг и свои дни недели: двое по 5000 ₽ в
//     пн/вт/пт, третий 10 000 ₽ по средам — любого можно поменять;
//   • в один день на всех вместе — не больше лимита (10 000 ₽);
//   • что меньше шага («осталось 1045 ₽»), платится в дни остатков —
//     по четвергам, с тем же лимитом;
//   • раскладываем, пока не разойдётся вся зарплата. Не хватило своих
//     дней — берём дни остатков, потом остальные дни выплат. Не хватило
//     и их — честно говорим, сколько не поместилось.
//
// Модуль чистый (без React) — покрыт тестами.
// =========================================================

import type { Employee, PayoutPlanSettings, PayoutRule } from "./types";
import { daysInMonth, formatDate, getWeekday } from "./scheduleGenerator";

export const DEFAULT_DAILY_LIMIT = 10_000;

/** Четверг. */
const DEFAULT_REMAINDER_WEEKDAYS = [4];

/** Правило, пока человеку не задали своё: чередующиеся охранники — по
 *  5000 в пн/вт/пт, закреплённый — 10 000 по средам. */
export function defaultPayoutRule(employee: Employee | null): PayoutRule {
  return employee?.role === "fixed"
    ? { step: 10_000, weekdays: [3] }
    : { step: 5_000, weekdays: [1, 2, 5] };
}

/** Ключ правила: из табеля — по id, вписанный вручную — по имени (его id
 *  каждый месяц новый). */
export function payoutRuleKey(person: {
  employeeId: string;
  employeeName: string;
}): string {
  return person.employeeId && person.employeeId !== "custom"
    ? person.employeeId
    : `name:${person.employeeName.trim().toLowerCase()}`;
}

function cleanMoney(value: unknown, fallback: number): number {
  const n = Math.round(Number(value));
  return value != null && Number.isFinite(n) && n >= 0 ? n : fallback;
}

function cleanWeekdays(value: unknown, fallback: number[]): number[] {
  if (!Array.isArray(value)) return [...fallback];
  return [...new Set(value.map(Number))]
    .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
    .sort((a, b) => a - b);
}

/** Настройки из базы: мусор заменяем значениями по умолчанию. */
export function normalizePayoutPlan(raw: unknown): PayoutPlanSettings {
  const src = (raw && typeof raw === "object" ? raw : {}) as Partial<PayoutPlanSettings>;
  const rules: Record<string, PayoutRule> = {};
  if (src.rules && typeof src.rules === "object") {
    for (const [key, rule] of Object.entries(src.rules)) {
      if (!rule || typeof rule !== "object") continue;
      rules[key] = {
        step: cleanMoney(rule.step, 0),
        weekdays: cleanWeekdays(rule.weekdays, []),
      };
    }
  }
  return {
    dailyLimit: cleanMoney(src.dailyLimit, DEFAULT_DAILY_LIMIT),
    remainderWeekdays: cleanWeekdays(
      src.remainderWeekdays,
      DEFAULT_REMAINDER_WEEKDAYS
    ),
    rules,
  };
}

export interface PayoutPlanPerson {
  key: string;
  /** Сколько ещё выплатить, ₽. */
  amount: number;
  rule: PayoutRule;
}

export interface PlannedPayout {
  key: string;
  date: string;
  amount: number;
  /** Остаток меньше шага или то, чему не хватило своих дней. */
  remainder: boolean;
}

export interface PayoutPlanResult {
  /** По датам; внутри дня — в порядке списка людей. */
  rows: PlannedPayout[];
  /** Что не поместилось в месяц: ключ человека → сумма. */
  unplaced: Record<string, number>;
}

/** Раскладывает зарплату по дням месяца, начиная с даты startDate. */
export function planPayouts(params: {
  year: number;
  month: number;
  /** 'YYYY-MM-DD' — первый возможный день выплаты. */
  startDate?: string;
  dailyLimit: number;
  remainderWeekdays: number[];
  people: PayoutPlanPerson[];
}): PayoutPlanResult {
  const { year, month, startDate = "", dailyLimit, remainderWeekdays, people } = params;

  const days: Array<{ date: string; weekday: number; free: number }> = [];
  for (let d = 1; d <= daysInMonth(year, month); d += 1) {
    const date = formatDate(year, month, d);
    if (date < startDate) continue;
    days.push({ date, weekday: getWeekday(year, month, d), free: dailyLimit });
  }

  const state = people.map((person, index) => ({
    ...person,
    index,
    left: Math.max(0, Math.round(person.amount)),
    // Шаг больше дневного лимита выплатить нельзя — платим по лимиту.
    step: Math.min(person.rule.step, dailyLimit),
    count: 0,
    lastDate: "",
  }));
  const planned = new Map<string, PlannedPayout & { index: number }>();

  const pay = (
    person: (typeof state)[number],
    day: (typeof days)[number],
    amount: number,
    remainder: boolean
  ) => {
    const id = `${day.date}|${person.index}`;
    const row = planned.get(id);
    if (row) row.amount += amount;
    else {
      planned.set(id, {
        key: person.key,
        date: day.date,
        amount,
        remainder,
        index: person.index,
      });
    }
    person.left -= amount;
    day.free -= amount;
  };

  // 1. Полные шаги по своим дням. На всех не хватило — первым получает
  //    тот, кому платили реже.
  for (const day of days) {
    const queue = state
      .filter((p) => p.step > 0 && p.rule.weekdays.includes(day.weekday))
      .sort((a, b) => a.count - b.count || a.index - b.index);
    for (const person of queue) {
      if (person.left < person.step || day.free < person.step) continue;
      pay(person, day, person.step, false);
      person.count += 1;
      person.lastDate = day.date;
    }
  }

  // 2. Остатки. Мелкие первыми: они вместе помещаются в один день.
  const remainderDays = days.filter((d) => remainderWeekdays.includes(d.weekday));
  const otherDays = days.filter(
    (d) =>
      !remainderWeekdays.includes(d.weekday) &&
      people.some((p) => p.rule.weekdays.includes(d.weekday))
  );
  const rest = state
    .filter((p) => p.left > 0)
    .sort((a, b) => a.left - b.left || a.index - b.index);
  for (const person of rest) {
    // Остаток логично отдавать после основных выплат, а не до них.
    const ordered = [
      ...remainderDays.filter((d) => d.date > person.lastDate),
      ...remainderDays.filter((d) => d.date <= person.lastDate),
    ];
    // Сначала ищем день, куда остаток влезает целиком.
    const whole = ordered.find((d) => d.free >= person.left);
    if (whole) {
      pay(person, whole, person.left, true);
      continue;
    }
    for (const day of [...ordered, ...otherDays]) {
      if (person.left <= 0) break;
      const amount = Math.min(person.left, day.free);
      if (amount > 0) pay(person, day, amount, true);
    }
  }

  const unplaced: Record<string, number> = {};
  for (const person of state) {
    if (person.left > 0) unplaced[person.key] = person.left;
  }
  return {
    rows: [...planned.values()]
      .sort((a, b) => a.date.localeCompare(b.date) || a.index - b.index)
      .map(({ key, date, amount, remainder }) => ({ key, date, amount, remainder })),
    unplaced,
  };
}

/** Дни, в которые всем вместе выходит больше лимита (после ручных правок). */
export function daysOverLimit(
  payouts: ReadonlyArray<{ date: string; amount: number }>,
  dailyLimit: number
): Array<{ date: string; total: number }> {
  const totals = new Map<string, number>();
  for (const p of payouts) {
    if (p.date) totals.set(p.date, (totals.get(p.date) ?? 0) + (p.amount || 0));
  }
  return [...totals]
    .filter(([, total]) => total > dailyLimit)
    .map(([date, total]) => ({ date, total }))
    .sort((a, b) => a.date.localeCompare(b.date));
}
