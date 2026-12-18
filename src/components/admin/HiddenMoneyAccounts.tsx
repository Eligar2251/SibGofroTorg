"use client";

// Контекст скрытых денежных счетов (настройка владельца, например
// скрытая карта ЮМ). Провайдер оборачивает дерево склада/настроек,
// дочерние компоненты через хук прячут счета из выборов и балансов.

import { createContext, useContext, type ReactNode } from "react";
import type { BankAccountId } from "@/lib/warehouse-shared";
import {
  isMoneyAccountHidden,
  visibleMoneyAccounts,
} from "@/lib/money-accounts-shared";

const HiddenMoneyAccountsContext = createContext<readonly BankAccountId[]>([]);

export function HiddenMoneyAccountsProvider({
  hidden,
  children,
}: {
  hidden: readonly BankAccountId[];
  children: ReactNode;
}) {
  return (
    <HiddenMoneyAccountsContext.Provider value={hidden}>
      {children}
    </HiddenMoneyAccountsContext.Provider>
  );
}

/** Скрытые счета из ближайшего провайдера (пусто — ничего не скрыто). */
export function useHiddenMoneyAccounts(): readonly BankAccountId[] {
  return useContext(HiddenMoneyAccountsContext);
}

/** Скрыт ли конкретный счёт в текущем дереве. */
export function useIsMoneyAccountHidden(account: BankAccountId): boolean {
  return isMoneyAccountHidden(useHiddenMoneyAccounts(), account);
}

/** Видимые счета выбора в текущем дереве. */
export function useVisibleMoneyAccounts(): BankAccountId[] {
  return visibleMoneyAccounts(useHiddenMoneyAccounts());
}
