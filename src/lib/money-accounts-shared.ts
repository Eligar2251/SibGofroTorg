// =========================================================
// FILE: src/lib/money-accounts-shared.ts
// Клиентская (безопасная для браузера) часть денежных правок владельца:
// подписи и приватность. Серверные функции — в money-accounts.ts.
// =========================================================

import { isOwner, type AdminRole } from "./admin-rbac";
import type { BankAccountId, MoneyAdjustment } from "./warehouse-shared";

/** Короткие подписи счетов для компактных карточек-плиток. */
export const MONEY_ACCOUNT_SHORT_LABELS: Record<BankAccountId, string> = {
  cash: "Касса",
  bank: "Р/с",
  ym_card: "Карта ЮМ",
  vm_card: "Карта В.М.",
};

/** Плюс/минус в человекочитаемом виде: +14 ₽ / −14 ₽ */
export function formatMoneyDelta(delta: number): string {
  const value = Math.round((Number(delta) || 0) * 100) / 100;
  const sign = value > 0 ? "+" : value < 0 ? "−" : "";
  return `${sign}${Math.abs(value).toLocaleString("ru-RU")} ₽`;
}

/** Сумма правок по каждому счёту (для сверки/подсказок). */
export function sumAdjustmentsByAccount(
  adjustments: MoneyAdjustment[]
): Record<BankAccountId, number> {
  const totals = { cash: 0, bank: 0, ym_card: 0, vm_card: 0 } as Record<
    BankAccountId,
    number
  >;
  for (const item of adjustments) {
    if (totals[item.account] === undefined) continue;
    totals[item.account] += Number(item.delta) || 0;
  }
  return totals;
}

/**
 * Приватность: чужие роли получают правки без комментария, автора и
 * снимка «стало» — только сумму и дату, чтобы итоговый баланс совпадал
 * у всех, но источник движения оставался виден лишь владельцу.
 */
export function redactMoneyAdjustments(
  adjustments: MoneyAdjustment[],
  role: AdminRole | null
): MoneyAdjustment[] {
  if (isOwner(role)) return adjustments;
  return adjustments.map((item) => ({
    id: item.id,
    account: item.account,
    delta: item.delta,
    date: item.date,
    note: null,
    createdBy: null,
    createdAt: null,
    balanceAfter: null,
    label: "Прочее",
  }));
}

// ─── Скрытые денежные счета ─────────────────────────────────
// Владелец может скрыть карту (например, карту ЮМ) из банка,
// настроек и всех расчётов, где есть выбор карты или счёта:
// скрытый счёт не предлагается при выборе и не маячит балансом,
// но уже созданные документы и их подписи не переписываются.
// Настройка хранится в settings одной JSON-строкой и меняется
// только владельцем (см. /api/admin/settings).

export const HIDDEN_MONEY_ACCOUNTS_KEY = "hidden_money_accounts";

/** Какие счета вообще можно скрыть: только карты, касса и р/с — ядро учёта. */
export const HIDEABLE_MONEY_ACCOUNTS: readonly BankAccountId[] = [
  "ym_card",
  "vm_card",
];

/** Разбор значения настройки: только известные карты, без дублей. */
export function parseHiddenMoneyAccounts(raw: unknown): BankAccountId[] {
  let list: unknown = raw;
  if (typeof raw === "string") {
    const text = raw.trim();
    if (!text) return [];
    try {
      list = JSON.parse(text);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  const out: BankAccountId[] = [];
  for (const item of list) {
    const id = String(item || "").trim() as BankAccountId;
    if ((HIDEABLE_MONEY_ACCOUNTS as readonly string[]).includes(id) && !out.includes(id)) {
      out.push(id);
    }
  }
  return out;
}

/** Сериализация для settings: «[\"ym_card\"]». Пустой список — «[]». */
export function serializeHiddenMoneyAccounts(
  hidden: readonly BankAccountId[]
): string {
  return JSON.stringify(parseHiddenMoneyAccounts(hidden as unknown));
}

/** Скрыт ли счёт (для выбора счетов и балансов). */
export function isMoneyAccountHidden(
  hidden: readonly BankAccountId[] | null | undefined,
  account: BankAccountId
): boolean {
  return Boolean(hidden && hidden.includes(account));
}

/** Видимые счета выбора: полный список минус скрытые. */
export function visibleMoneyAccounts(
  hidden: readonly BankAccountId[] | null | undefined
): BankAccountId[] {
  const all: BankAccountId[] = ["cash", "bank", "ym_card", "vm_card"];
  return all.filter((account) => !isMoneyAccountHidden(hidden, account));
}
