// =========================================================
// FILE: src/components/admin/duty-schedule/PayoutPlanPanel.tsx
// Настройка авторасчёта выплат: кому сколько за раз и по каким дням,
// лимит в день и дни для остатков. Сама раскладка — payout-plan.ts.
// =========================================================

"use client";

import { Calculator } from "lucide-react";
import type { PayoutPlanSettings, PayoutRule } from "./types";
import { WEEKDAYS_SHORT_RU } from "./scheduleGenerator";

/** Неделя начинается с понедельника. */
const WEEK = [1, 2, 3, 4, 5, 6, 0];

function WeekdayPicker({
  value,
  onChange,
  label,
}: {
  value: number[];
  onChange: (next: number[]) => void;
  label: string;
}) {
  return (
    <span className="ds-plan-days" role="group" aria-label={label}>
      {WEEK.map((day) => {
        const on = value.includes(day);
        return (
          <button
            key={day}
            type="button"
            className={`ds-plan-day${on ? " ds-plan-day--on" : ""}`}
            aria-pressed={on}
            onClick={() =>
              onChange(on ? value.filter((d) => d !== day) : [...value, day])
            }
          >
            {WEEKDAYS_SHORT_RU[day]}
          </button>
        );
      })}
    </span>
  );
}

function MoneyInput({
  value,
  onChange,
  label,
}: {
  value: number;
  onChange: (next: number) => void;
  label: string;
}) {
  return (
    <input
      type="number"
      className="ds-payout-amount-input ds-plan-money"
      min={0}
      step={500}
      value={value || ""}
      placeholder="0"
      aria-label={label}
      onChange={(e) =>
        onChange(Math.max(0, Math.round(Number(e.target.value) || 0)))
      }
    />
  );
}

export interface PlanPanelPerson {
  key: string;
  name: string;
  /** Итого к выплате за период, ₽. */
  total: number;
  rule: PayoutRule;
}

export function PayoutPlanPanel({
  people,
  plan,
  onChange,
  startDate,
  minDate,
  maxDate,
  onStartDate,
  onFill,
  warning,
}: {
  people: PlanPanelPerson[];
  plan: PayoutPlanSettings;
  onChange: (next: PayoutPlanSettings) => void;
  startDate: string;
  minDate: string;
  maxDate: string;
  onStartDate: (date: string) => void;
  onFill: () => void;
  /** Что не поместилось при последнем расчёте. */
  warning: string | null;
}) {
  const setRule = (person: PlanPanelPerson, patch: Partial<PayoutRule>) =>
    onChange({
      ...plan,
      rules: { ...plan.rules, [person.key]: { ...person.rule, ...patch } },
    });

  return (
    <div className="ds-plan">
      <div className="ds-plan-people">
        {people.map((person) => (
          <div key={person.key} className="ds-plan-row">
            <span className="ds-plan-name">
              {person.name || "Без имени"}
              <span className="ds-muted">
                {" "}
                · {person.total.toLocaleString("ru-RU")} ₽
              </span>
            </span>
            <label className="ds-plan-field">
              по
              <MoneyInput
                value={person.rule.step}
                onChange={(step) => setRule(person, { step })}
                label={`${person.name}: сумма одной выплаты`}
              />
              ₽
            </label>
            <WeekdayPicker
              value={person.rule.weekdays}
              onChange={(weekdays) => setRule(person, { weekdays })}
              label={`${person.name}: дни выплат`}
            />
          </div>
        ))}
        <div className="ds-plan-row ds-plan-row--rest">
          <span className="ds-plan-name">
            Остатки
            <span className="ds-muted"> · что меньше суммы выплаты</span>
          </span>
          <WeekdayPicker
            value={plan.remainderWeekdays}
            onChange={(remainderWeekdays) =>
              onChange({ ...plan, remainderWeekdays })
            }
            label="Дни выплаты остатков"
          />
        </div>
      </div>

      <div className="ds-plan-foot">
        <label className="ds-plan-field">
          Максимум в день на всех
          <MoneyInput
            value={plan.dailyLimit}
            onChange={(dailyLimit) => onChange({ ...plan, dailyLimit })}
            label="Максимум в день на всех"
          />
          ₽
        </label>
        <label
          className="ds-plan-field"
          title="Выплаты раньше этой даты останутся как есть и вычтутся из зарплаты"
        >
          Считать с
          <input
            type="date"
            className="ds-payroll-date"
            value={startDate}
            min={minDate}
            max={maxDate}
            onChange={(e) => onStartDate(e.target.value || minDate)}
          />
        </label>
        <button
          type="button"
          className="ds-btn ds-btn--primary"
          onClick={onFill}
          disabled={!people.length}
        >
          <Calculator size={14} /> Рассчитать выплаты
        </button>
      </div>

      {warning && (
        <div className="ds-transfer-warning ds-plan-warning" role="alert">
          {warning}
        </div>
      )}
    </div>
  );
}
