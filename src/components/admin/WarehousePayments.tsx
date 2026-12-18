// =========================================================
// FILE: src/components/admin/WarehousePayments.tsx
// Банк: форма платежа (поступление/расход, привязка к заказам
// или поступлениям, автозаполнение контрагента и суммы),
// проведение, редактирование, удаление.
// Платёж всегда создаётся «в ожидании» и потом проводится кнопкой.
// =========================================================

"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Plus,
  Trash2,
  X,
  Loader2,
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle,
  Undo2,
  Pencil,
  RotateCcw,
  Banknote,
  CreditCard,
  UserRound,
  Download,
  Copy,
} from "lucide-react";
import {
  SearchCombobox,
  SearchMultiSelect,
  type PickerOption,
} from "@/components/admin/SearchPicker";
import { ModalPortal } from "@/components/admin/ModalPortal";
import { includedVat, VAT_RATE } from "@/lib/vat";
import type { CounterpartyOption } from "@/components/admin/WarehouseCounterparties";
import type { BankPaymentType, CashKind } from "@/lib/warehouse-shared";
import { useHiddenMoneyAccounts } from "@/components/admin/HiddenMoneyAccounts";
import { isMoneyAccountHidden } from "@/lib/money-accounts-shared";
import { useEscapeClose } from "@/hooks/use-escape-close";
import {
  buildPurposeLines,
  isAutoPurposeForDocNumbers,
  PAYMENT_PRIORITIES,
  PAYMENT_KINDS,
  formatRuDate,
} from "@/lib/payment-purpose";

export interface DealLinkOption {
  id: string;
  number: number;
  date: string;
  customerName: string;
  total: number;
  status: string;
  /** Сколько уже оплачено по этому заказу (входящие проведённые) */
  paidAmount: number;
}

export interface ReceiptLinkOption {
  id: string;
  number: number;
  date: string;
  supplier: string;
  total: number;
  /** Сколько уже оплачено поставщику по этому поступлению */
  paidAmount: number;
  /** Банковские реквизиты поставщика (для автоподстановки платёжки). */
  inn?: string | null;
  kpp?: string | null;
  bankAccount?: string | null;
  bankName?: string | null;
  bankCity?: string | null;
  bik?: string | null;
  correspondentAccount?: string | null;
  /** Номер/дата счёта от поставщика (для назначения платежа). */
  invoiceNumber?: string | null;
  invoiceDate?: string | null;
  /** Ставка НДС поступления. */
  vatRate?: number;
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

const fmt = (n: number) => n.toLocaleString("ru-RU");

type LinkMode = "deals" | "receipts" | "none";

/** Данные, которые переносятся при копировании платежа. */
export interface PaymentCopySource {
  counterparty: string;
  amount: number;
  direction: "incoming" | "outgoing";
}

export function PaymentForm({
  deals,
  receipts,
  counterparties = [],
  purchasePlans = [],
  copyFrom = null,
  autoOpen = false,
  hideTrigger = false,
  onClose,
}: {
  deals: DealLinkOption[];
  receipts: ReceiptLinkOption[];
  counterparties?: CounterpartyOption[];
  /** Активные закупки — исходящий платёж можно сразу отнести к одной из них. */
  purchasePlans?: { id: string; productName: string }[];
  /** Копия платежа: подставляем только контрагента и сумму. */
  copyFrom?: PaymentCopySource | null;
  /** Открыть модалку сразу при монтировании (режим копирования). */
  autoOpen?: boolean;
  /** Не рисовать кнопку «Новый платёж» (триггер снаружи). */
  hideTrigger?: boolean;
  onClose?: () => void;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(autoOpen);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [direction, setDirection] = useState<"incoming" | "outgoing">(
    copyFrom?.direction || "incoming"
  );
  const [type, setType] = useState<BankPaymentType>("regular");
  // При копировании привязку к документам не переносим: платёж новый,
  // заказ/поступление у него, как правило, другие.
  const [linkMode, setLinkMode] = useState<LinkMode>(
    copyFrom ? "none" : "deals"
  );
  // Дата всегда сегодняшняя — её админ меняет вручную.
  const [date, setDate] = useState(todayIso());
  const [counterparty, setCounterparty] = useState(copyFrom?.counterparty || "");
  const [cpTouched, setCpTouched] = useState(Boolean(copyFrom?.counterparty));
  const [amount, setAmount] = useState<string>(
    copyFrom && copyFrom.amount > 0 ? String(copyFrom.amount) : ""
  );
  const [amountTouched, setAmountTouched] = useState(
    Boolean(copyFrom && copyFrom.amount > 0)
  );
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [comment, setComment] = useState("");
  const [excludeFromBalance, setExcludeFromBalance] = useState(false);
  const [purchasePlanId, setPurchasePlanId] = useState("");
  const [selectedDeals, setSelectedDeals] = useState<string[]>([]);
  const [selectedReceipts, setSelectedReceipts] = useState<string[]>([]);

  // Поля платёжного поручения (для выгрузки в банк).
  const [paymentPurpose, setPaymentPurpose] = useState("");
  const [purposeEdited, setPurposeEdited] = useState(false);
  const [paymentPriority, setPaymentPriority] = useState<number>(5);
  const [paymentKind, setPaymentKind] = useState<string>("01");
  const [paymentVatRate, setPaymentVatRate] = useState<number>(VAT_RATE);
  const [paymentWithoutVat, setPaymentWithoutVat] = useState(false);

  const activeDeals = useMemo(
    () =>
      deals.filter(
        (d) =>
          d.status !== "cancelled" &&
          (!counterparty.trim() ||
            d.customerName
              .toLocaleLowerCase("ru-RU")
              .includes(counterparty.toLocaleLowerCase("ru-RU")) ||
            counterparty
              .toLocaleLowerCase("ru-RU")
              .includes(d.customerName.toLocaleLowerCase("ru-RU")))
      ),
    [deals, counterparty]
  );

  const activeReceipts = useMemo(
    () =>
      receipts.filter(
        (r) =>
          !counterparty.trim() ||
          r.supplier
            .toLocaleLowerCase("ru-RU")
            .includes(counterparty.toLocaleLowerCase("ru-RU")) ||
          counterparty
            .toLocaleLowerCase("ru-RU")
            .includes(r.supplier.toLocaleLowerCase("ru-RU"))
      ),
    [receipts, counterparty]
  );

  // Варианты для переиспользуемых контролов выбора с поиском
  // Для расхода — все контрагенты (не только поставщики: может быть возврат, оплата любому)
  const counterpartyOptions: PickerOption[] = useMemo(
    () =>
      counterparties
        .map((item) => ({
          id: item.id,
          title: item.name,
          meta: [item.contactName, item.phone, item.inn]
            .filter(Boolean)
            .join(" · "),
        })),
    [counterparties]
  );

  const dealOptions: PickerOption[] = useMemo(
    () =>
      activeDeals.map((d) => {
        const rest = Math.max(0, d.total - d.paidAmount);
        return {
          id: d.id,
          title: `ЗК-${d.number} · ${d.customerName}`,
          meta: `${d.status === "completed" ? "отпущен" : "новый"} · ${
            direction === "incoming"
              ? `осталось ${fmt(rest)} ₽`
              : `${fmt(d.total)} ₽`
          }`,
          right: `${fmt(direction === "incoming" ? rest : d.total)} ₽`,
        };
      }),
    [activeDeals, direction]
  );

  const receiptOptions: PickerOption[] = useMemo(
    () =>
      activeReceipts.map((r) => {
        const rest = Math.max(0, r.total - r.paidAmount);
        return {
          id: r.id,
          title: `ПО-${r.number} · ${r.supplier || "Поставщик"}`,
          meta: `осталось ${fmt(rest)} ₽ из ${fmt(r.total)} ₽`,
          right: `${fmt(rest)} ₽`,
        };
      }),
    [activeReceipts]
  );
  // Закрытие только крестиком и Escape: клик по подложке не закрывает —
  // иначе выделение текста с отпусканием мыши за окном закрывало окно.
  useEscapeClose(() => setOpen(false), open);

  function autoAmount(
    dl: string[],
    rc: string[],
    dir: "incoming" | "outgoing"
  ): number {
    let sum = 0;
    for (const id of dl) {
      const d = deals.find((x) => x.id === id);
      if (!d) continue;
      // По заказу: поступление — остаток долга, расход — полная сумма
      sum += dir === "incoming" ? Math.max(0, d.total - d.paidAmount) : d.total;
    }
    for (const id of rc) {
      const r = receipts.find((x) => x.id === id);
      if (!r) continue;
      sum += Math.max(0, r.total - r.paidAmount);
    }
    return sum;
  }

  function autoCounterparty(
    dl: string[],
    rc: string[]
  ): string {
    // Контрагент подставляется из первого выбранного документа
    if (dl.length > 0) {
      const d = deals.find((x) => x.id === dl[0]);
      if (d) return d.customerName;
    }
    if (rc.length > 0) {
      const r = receipts.find((x) => x.id === rc[0]);
      if (r) return r.supplier;
    }
    return "";
  }

  function refreshAuto(
    dl: string[],
    rc: string[],
    dir: "incoming" | "outgoing",
    cpWasTouched: boolean,
    amountWasTouched: boolean
  ) {
    if (!amountWasTouched) {
      const auto = autoAmount(dl, rc, dir);
      setAmount(auto > 0 ? String(auto) : "");
    }
    if (!cpWasTouched) {
      setCounterparty(autoCounterparty(dl, rc));
    }
  }

  function toggleDeal(id: string) {
    const next = selectedDeals.includes(id)
      ? selectedDeals.filter((x) => x !== id)
      : [...selectedDeals, id];
    setSelectedDeals(next);
    refreshAuto(next, selectedReceipts, direction, cpTouched, amountTouched);
  }

  function toggleReceipt(id: string) {
    const next = selectedReceipts.includes(id)
      ? selectedReceipts.filter((x) => x !== id)
      : [...selectedReceipts, id];
    setSelectedReceipts(next);
    refreshAuto(selectedDeals, next, direction, cpTouched, amountTouched);
  }

  function switchDirection(dir: "incoming" | "outgoing") {
    setDirection(dir);
    // При смене направления сбрасываем тип на regular, если текущий тип несовместим
    if (dir === "incoming" && type === "transfer") {
      setType("regular");
    }
    if (dir === "outgoing" && type === "deposit") {
      setType("regular");
    }

    // Для входящих — привязка к заказам, для расходов — к поступлениям
    const mode: LinkMode = dir === "incoming" ? "deals" : "receipts";
    setLinkMode(mode);
    setSelectedDeals([]);
    setSelectedReceipts([]);
    setCpTouched(false);
    setAmountTouched(false);
    setCounterparty("");
    setAmount("");
  }

  function switchType(t: BankPaymentType) {
    setType(t);
    // Автоматически переключаем направление для специфических типов
    if (t === "deposit") setDirection("incoming");
    if (t === "transfer") setDirection("outgoing");

    // "regular" и "cash" могут быть любым направлением, их не трогаем.
    // "refund" тоже может быть в обе стороны (возврат нам или от нас).

    // По умолчанию включаем привязку для всех типов, кроме "deposit"
    if (t === "deposit") {
      setLinkMode("none");
      setSelectedDeals([]);
      setSelectedReceipts([]);
    } else {
      setLinkMode(direction === "incoming" ? "deals" : "receipts");
    }
  }

  function switchLinkMode(mode: LinkMode) {
    setLinkMode(mode);
    if (mode === "none") {
      setSelectedDeals([]);
      setSelectedReceipts([]);
      if (!amountTouched) setAmount("");
      if (!cpTouched) setCounterparty("");
    }
  }

  function closeModal() {
    setOpen(false);
    onClose?.();
  }

  function resetForm() {
    setDirection("incoming");
    setType("regular");
    setLinkMode("deals");
    setDate(todayIso());
    setCounterparty("");
    setCpTouched(false);
    setAmount("");
    setAmountTouched(false);
    setInvoiceNumber("");
    setComment("");
    setSelectedDeals([]);
    setSelectedReceipts([]);
    setPurchasePlanId("");
    setPaymentPurpose("");
    setPurposeEdited(false);
    setPaymentPriority(5);
    setPaymentKind("01");
    setPaymentVatRate(VAT_RATE);
    setPaymentWithoutVat(false);
    setError("");
  }

  // Определяем связанный документ для автогенерации назначения платежа.
  const primaryReceipt = useMemo(
    () =>
      selectedReceipts.length > 0
        ? receipts.find((r) => r.id === selectedReceipts[0]) || null
        : null,
    [receipts, selectedReceipts]
  );
  const primaryDeal = useMemo(
    () =>
      selectedDeals.length > 0
        ? deals.find((d) => d.id === selectedDeals[0]) || null
        : null,
    [deals, selectedDeals]
  );

  // Сколько ещё платежей с этим же поступлением (вместе с текущим) для
  // правильной автоподстановки "первая часть/вторая часть".
  const totalPartsForReceipt = useMemo(() => {
    if (!primaryReceipt) return 1;
    return Math.max(1, paymentsForReceipt(primaryReceipt.id, /*ignoreNew=*/false));
  }, [primaryReceipt]);

  // Хелпер: считает уже существующих неоплаченных платежей по поступлению.
  function paymentsForReceipt(rid: string, _ignoreNew: boolean): number {
    // На клиенте мы не знаем все платежи, поэтому ориентируемся только по
    // выбранному в этой форме поступлению и считаем 1 (этот платёж).
    // Настоящий подсчёт делает сервер при создании платежа.
    return 1;
  }

  // При выборе поступления подтягиваем его ставку НДС автоматически.
  // Зависим только от идентификатора и самой ставки, а не от объекта
  // поступления: после фонового обновления списка приходит новый объект,
  // и эффект перезаписал бы ставку, выставленную вручную.
  const primaryReceiptId = primaryReceipt?.id ?? null;
  const primaryReceiptVatRate = primaryReceipt?.vatRate ?? null;
  useEffect(() => {
    if (!primaryReceiptId) return;
    const rate = Number(primaryReceiptVatRate);
    if (Number.isFinite(rate)) {
      if (rate <= 0) {
        setPaymentWithoutVat(true);
      } else {
        setPaymentWithoutVat(false);
        setPaymentVatRate(rate);
      }
    }
  }, [primaryReceiptId, primaryReceiptVatRate]);

  // Живой предпросмотр назначения платежа (правила 1С).
  const purposePreview = useMemo(() => {
    const amt = Number(amount) || 0;
    const rate = paymentWithoutVat ? 0 : paymentVatRate;
    return buildPurposeLines({
      amount: amt,
      vatRate: rate,
      docNumber: invoiceNumber || primaryReceipt?.invoiceNumber || primaryReceipt?.number || null,
      docDate: primaryReceipt?.invoiceDate || primaryReceipt?.date || date,
      docKind: "по счёту",
      baseText: purposeEdited ? paymentPurpose : null,
      partIndex: null,
      partTotal: null,
      withoutVat: paymentWithoutVat,
    });
  }, [amount, paymentVatRate, paymentWithoutVat, paymentPurpose, purposeEdited, invoiceNumber, primaryReceipt, date]);

  /** Автозаполнить назначение платежа по сумме/документу/НДС. */
  function autoFillPurpose() {
    setPaymentPurpose("");
    setPurposeEdited(false);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const amountNum = Number(amount);
    if (!counterparty.trim()) {
      setError("Укажите контрагента");
      return;
    }
    if (!amountNum || amountNum <= 0) {
      setError("Укажите сумму платежа");
      return;
    }
    setSaving(true);
    try {
      const res = await fetch("/api/admin/warehouse/payments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          date,
          direction,
          type,
          counterparty: counterparty.trim(),
          dealIds: linkMode === "deals" ? selectedDeals : [],
          receiptIds: linkMode === "receipts" ? selectedReceipts : [],
          amount: amountNum,
          invoiceNumber: invoiceNumber.trim() || null,
          // Всегда создаём «в ожидании» — проводим потом кнопкой
          isPaid: false,
          excludeFromBalance,
          comment: comment.trim() || null,
          // Привязка к закупке имеет смысл только для исходящих платежей
          purchasePlanId:
            direction === "outgoing" && purchasePlanId ? purchasePlanId : null,
          // Поля платёжного поручения
          paymentPurpose: purposeEdited ? paymentPurpose.trim() || null : null,
          paymentPriority,
          paymentKind,
          vatRate: paymentWithoutVat ? 0 : paymentVatRate,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error || "Не удалось сохранить платёж");
        setSaving(false);
        return;
      }
      closeModal();
      resetForm();
      router.refresh();
    } catch {
      setError("Ошибка сети");
    }
    setSaving(false);
  }

  const linkModes: { value: LinkMode; label: string }[] =
    direction === "incoming"
      ? [
          { value: "deals", label: "К заказу" },
          { value: "none", label: "Без привязки" },
        ]
      : [
          { value: "receipts", label: "К поступлению" },
          { value: "deals", label: "К заказу" },
          { value: "none", label: "Без привязки" },
        ];

  // Скрытые счета (настройка владельца): скрытая карта не предлагается
  // как тип платежа — чтобы не маячилась в выборе. «Безнал на карту» (transfer)
  // тоже зачитывается на ЮМ, поэтому прячем его вместе с картой ЮМ.
  const hiddenAccounts = useHiddenMoneyAccounts();
  const hideYm = isMoneyAccountHidden(hiddenAccounts, "ym_card");
  const hideVm = isMoneyAccountHidden(hiddenAccounts, "vm_card");

  const paymentTypes: { value: BankPaymentType; label: string; icon: any }[] = [
    { value: "regular", label: "Оплата счёта (расчётный счёт)", icon: CheckCircle },
    { value: "refund", label: "Возврат", icon: RotateCcw },
    { value: "cash", label: "Наличка (в кассу)", icon: Banknote },
    // «Безнал на карту» — это зачёт на карту ЮМ (isImmediateYmPayment),
    // поэтому прячем вместе с ней.
    { value: "transfer", label: "Безнал на карту (в кассу)", icon: CreditCard },
    { value: "ym_card", label: "Карта ЮМ", icon: CreditCard },
    { value: "vm_card", label: "Карта В.М.", icon: CreditCard },
    { value: "deposit", label: "Внесение", icon: Download },
    { value: "advertising", label: "Реклама", icon: CreditCard },
    { value: "website", label: "Сайт/хостинг", icon: CreditCard },
    { value: "monthly", label: "Ежемесячные платежи", icon: Banknote },
  ];

  return (
    <>
      {!hideTrigger && (
        <button
          type="button"
          className="admin-btn admin-btn--primary"
          onClick={() => setOpen(true)}
        >
          <Plus size={15} /> Новый платёж
        </button>
      )}

      {open && (
        <ModalPortal>
        <div className="admin-modal-overlay">
          <div
            className="admin-modal wh-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="admin-modal__head">
              <h3 className="admin-modal__title">
                {copyFrom ? "Копия платежа" : "Платёж"}
              </h3>
              <button
                type="button"
                onClick={closeModal}
                className="admin-modal__close"
                aria-label="Закрыть"
              >
                <X size={16} />
              </button>
            </div>

            {copyFrom && (
              <p className="wh-form-hint" style={{ marginTop: 0 }}>
                Скопированы контрагент и сумма. Дату, комментарий, тип платежа
                и привязку задайте заново.
              </p>
            )}

            <form onSubmit={handleSubmit}>
              <div className="wh-direction">
                <button
                  type="button"
                  className={`wh-direction__btn wh-direction__btn--in${
                    direction === "incoming" ? " wh-direction__btn--active" : ""
                  }`}
                  onClick={() => switchDirection("incoming")}
                >
                  <ArrowDownLeft size={14} /> Поступление
                </button>
                <button
                  type="button"
                  className={`wh-direction__btn wh-direction__btn--out${
                    direction === "outgoing" ? " wh-direction__btn--active" : ""
                  }`}
                  onClick={() => switchDirection("outgoing")}
                >
                  <ArrowUpRight size={14} /> Расход
                </button>
              </div>

              <div className="admin-field" style={{ marginBottom: 12 }}>
                <label className="admin-label">Тип платежа</label>
                <div className="wh-linkmode">
                  {paymentTypes
                    .filter(
                      (t) =>
                        !(hideYm && (t.value === "ym_card" || t.value === "transfer")) &&
                        !(hideVm && t.value === "vm_card")
                    )
                    .map((t) => (
                    <button
                      key={t.value}
                      type="button"
                      className={`wh-linkmode__btn${
                        type === t.value ? " wh-linkmode__btn--active" : ""
                      }`}
                      onClick={() => switchType(t.value)}
                    >
                      <t.icon size={12} style={{ marginRight: 4 }} />
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="admin-field">
                <label className="admin-label">
                  Привязка{" "}
                  <span className="wh-label-hint">
                    (контрагент и сумма подставятся сами)
                  </span>
                </label>
                <div className="wh-linkmode">
                  {linkModes.map((m) => (
                    <button
                      key={m.value}
                      type="button"
                      className={`wh-linkmode__btn${
                        linkMode === m.value ? " wh-linkmode__btn--active" : ""
                      }`}
                      onClick={() => switchLinkMode(m.value)}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>

                {linkMode === "deals" &&
                  (activeDeals.length === 0 ? (
                    <div className="wh-deal-pick__empty">
                      Нет заказов для привязки
                    </div>
                  ) : (
                    <SearchMultiSelect
                      options={dealOptions}
                      selectedIds={selectedDeals}
                      onToggle={toggleDeal}
                      placeholder="Поиск заказа по номеру или клиенту…"
                      emptyText="Заказы не найдены"
                    />
                  ))}

                {linkMode === "receipts" &&
                  (activeReceipts.length === 0 ? (
                    <div className="wh-deal-pick__empty">
                      Нет поступлений для привязки
                    </div>
                  ) : (
                    <SearchMultiSelect
                      options={receiptOptions}
                      selectedIds={selectedReceipts}
                      onToggle={toggleReceipt}
                      placeholder="Поиск поступления по номеру или поставщику…"
                      emptyText="Поступления не найдены"
                    />
                  ))}
              </div>

              {direction === "outgoing" && purchasePlans.length > 0 && (
                <div className="admin-field">
                  <label className="admin-label">Закупка (необязательно)</label>
                  <select
                    className="admin-select"
                    value={purchasePlanId}
                    onChange={(e) => setPurchasePlanId(e.target.value)}
                  >
                    <option value="">— не относится к закупке —</option>
                    {purchasePlans.map((plan) => (
                      <option key={plan.id} value={plan.id}>
                        {plan.productName}
                      </option>
                    ))}
                  </select>
                  <span className="admin-hint">
                    Платёж появится в карточке закупки и попадёт в её «оплачено».
                  </span>
                </div>
              )}

              <div className="wh-form-grid">
                <div className="admin-field">
                  <label className="admin-label">Дата</label>
                  <input
                    type="date"
                    className="admin-input"
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                    required
                  />
                </div>
                <div className="admin-field">
                  <label className="admin-label">
                    {direction === "incoming" ? "Плательщик *" : "Получатель *"}
                  </label>
                  <SearchCombobox
                    options={counterpartyOptions}
                    value={counterparty}
                    onChange={(value) => {
                      setCounterparty(value);
                      setCpTouched(true);
                    }}
                    placeholder={
                      direction === "incoming"
                        ? "От кого платёж"
                        : "Кому платёж"
                    }
                    emptyText="Не найдено — можно вписать вручную"
                  />
                </div>
                <div className="admin-field">
                  <label className="admin-label">Сумма, ₽ *</label>
                  <input
                    type="number"
                    className="admin-input"
                    min={0}
                    step={0.01}
                    value={amount}
                    onChange={(e) => {
                      setAmount(e.target.value);
                      setAmountTouched(true);
                    }}
                    required
                  />
                </div>
                <div className="admin-field">
                  <label className="admin-label">Номер счёта</label>
                  <input
                    type="text"
                    className="admin-input"
                    value={invoiceNumber}
                    onChange={(e) => setInvoiceNumber(e.target.value)}
                    placeholder="Номер из вашей программы"
                  />
                </div>
                <div className="admin-field">
                  <label className="admin-label">Комментарий</label>
                  <input
                    type="text"
                    className="admin-input"
                    value={comment}
                    onChange={(e) => setComment(e.target.value)}
                    placeholder={
                      direction === "outgoing"
                        ? "Например: фура с завода"
                        : "Например: оплата по счёту"
                    }
                  />
                </div>
              </div>

              {direction === "outgoing" && type === "regular" && (
                <div className="admin-card" style={{ marginTop: 12, padding: 12, background: "rgba(0,0,0,.02)" }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>Платёжное поручение (для выгрузки в банк)</div>
                    <button
                      type="button"
                      className="admin-btn admin-btn--ghost admin-btn--sm"
                      onClick={autoFillPurpose}
                      title="Пересчитать автоматически по номеру/дате/НДС"
                    >
                      Авто
                    </button>
                  </div>

                  <div className="wh-form-grid">
                    <div className="admin-field">
                      <label className="admin-label">Вид оплаты</label>
                      <select
                        className="admin-select"
                        value={paymentKind}
                        onChange={(e) => setPaymentKind(e.target.value)}
                      >
                        {PAYMENT_KINDS.map((k) => (
                          <option key={k.value} value={k.value}>{k.label}</option>
                        ))}
                      </select>
                    </div>
                    <div className="admin-field">
                      <label className="admin-label">Очерёдность</label>
                      <select
                        className="admin-select"
                        value={paymentPriority}
                        onChange={(e) => setPaymentPriority(Number(e.target.value))}
                      >
                        {PAYMENT_PRIORITIES.map((p) => (
                          <option key={p} value={p}>{p}</option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="wh-form-grid">
                    <div className="admin-field">
                      <label className="admin-label">Ставка НДС</label>
                      <select
                        className="admin-select"
                        value={paymentWithoutVat ? "-1" : String(paymentVatRate)}
                        onChange={(e) => {
                          const v = e.target.value;
                          if (v === "-1") { setPaymentWithoutVat(true); }
                          else { setPaymentWithoutVat(false); setPaymentVatRate(Number(v) || VAT_RATE); }
                        }}
                      >
                        <option value="22">22% (основная)</option>
                        <option value="20">20%</option>
                        <option value="10">10%</option>
                        <option value="0">0%</option>
                        <option value="-1">Без НДС</option>
                      </select>
                    </div>
                  </div>

                  <div className="admin-field">
                    <label className="admin-label">Назначение платежа (редактируемое)</label>
                    <textarea
                      className="admin-textarea"
                      rows={2}
                      value={paymentPurpose}
                      onChange={(e) => { setPaymentPurpose(e.target.value); setPurposeEdited(true); }}
                      placeholder="Оставьте пустым — сформируется автоматически по сумме, номеру/дате счёта и НДС"
                    />
                    <span className="admin-hint">
                      Пустым — автозаполнение по 1С-правилам при сохранении. При вводе текста вручную автопересчёт отключается.
                    </span>
                  </div>

                  <div style={{
                    marginTop: 6,
                    padding: "8px 10px",
                    background: "var(--adm-bg)",
                    borderRadius: 6,
                    fontSize: 12,
                    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                    color: "var(--adm-ink)",
                    border: "1px dashed var(--adm-border)",
                    lineHeight: 1.45,
                    wordBreak: "break-word",
                  }}>
                    <div style={{ color: "var(--adm-ink-muted)", marginBottom: 4 }}>Предпросмотр как в Клиент-Банке:</div>
                    <div>1: {purposePreview.main}</div>
                    <div>2: {purposePreview.sumLine}</div>
                    <div>3: {purposePreview.vatLine}</div>
                    <div style={{ color: "var(--adm-kraft)", marginTop: 4 }}>→ {purposePreview.combined}</div>
                  </div>
                </div>
              )}

              <div style={{ marginTop: 12 }}>
                <label className="admin-check">
                  <input
                    type="checkbox"
                    checked={excludeFromBalance}
                    onChange={(e) => setExcludeFromBalance(e.target.checked)}
                  />
                  <span>Вне баланса: закрывает документ, но не влияет на банк/кассу</span>
                </label>
              </div>

              {error && <div className="wh-form-error">{error}</div>}

              <div className="wh-form-footer">
                <div className="wh-form-total">
                  Сумма (с НДС): <strong>{fmt(Number(amount) || 0)} ₽</strong>
                  <span className="wh-form-vat">
                    в т.ч. НДС {VAT_RATE}% —{" "}
                    {fmt(includedVat(Number(amount) || 0))} ₽
                  </span>
                </div>
                <div className="admin-form-actions">
                  <button
                    type="button"
                    className="admin-btn admin-btn--ghost"
                    onClick={closeModal}
                    disabled={saving}
                  >
                    Отмена
                  </button>
                  <button
                    type="submit"
                    className="admin-btn admin-btn--primary"
                    disabled={saving}
                  >
                    {saving && <Loader2 size={14} className="animate-spin" />}
                    Сохранить платёж
                  </button>
                </div>
              </div>
              <p className="wh-form-hint">
                Платёж создаётся «в ожидании» и не меняет баланс. Когда деньги
                пройдут — проведите его кнопкой в списке.
              </p>
            </form>
          </div>
        </div>
        </ModalPortal>
      )}
    </>
  );
}

// ─── Действия по платежу ─────────────────────────────────

export function PaymentControls({
  paymentId,
  isPaid,
  excludeFromBalance = false,
  deals = [],
  receipts = [],
  counterparties = [],
  edit,
}: {
  paymentId: string;
  isPaid: boolean;
  excludeFromBalance?: boolean;
  deals?: DealLinkOption[];
  receipts?: ReceiptLinkOption[];
  counterparties?: CounterpartyOption[];
  edit: {
    date: string;
    type?: BankPaymentType;
    cashDestination?: CashKind | null;
    counterparty: string;
    amount: number;
    invoiceNumber: string | null;
    comment: string | null;
    dealIds?: string[];
    receiptIds?: string[];
    direction: "incoming" | "outgoing";
    paymentPurpose?: string | null;
    paymentPriority?: number | null;
    paymentKind?: string | null;
    vatRate?: number | null;
  };
}) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [showEdit, setShowEdit] = useState(false);
  // Копия платежа: форма монтируется только по клику, чтобы не держать
  // тяжёлые списки заказов/поступлений в каждой строке банка.
  const [showCopy, setShowCopy] = useState(false);
  const [editDate, setEditDate] = useState(edit.date);
  // Скрытые счета (настройка владельца) не предлагаются при выборе.
  // «Безнал на карту» (transfer) зачитывается на ЮМ — прячем вместе с ней.
  const hiddenAccounts = useHiddenMoneyAccounts();
  const hideYm = isMoneyAccountHidden(hiddenAccounts, "ym_card");
  const hideVm = isMoneyAccountHidden(hiddenAccounts, "vm_card");

  const [editType, setEditType] = useState<BankPaymentType>(
    edit.type || "regular"
  );
  const [editCashDestination, setEditCashDestination] = useState<"cash" | "card" | "vm_card">(
    edit.cashDestination === "vm_card"
      ? "vm_card"
      : edit.cashDestination === "card" || edit.type === "transfer"
        ? "card"
        : "cash"
  );
  const [editCounterparty, setEditCounterparty] = useState(edit.counterparty);
  const [editAmount, setEditAmount] = useState(
    edit.amount > 0 ? String(edit.amount) : ""
  );
  const [editInvoiceNumber, setEditInvoiceNumber] = useState(
    edit.invoiceNumber || ""
  );
  const [editComment, setEditComment] = useState(edit.comment || "");
  const [editExclude, setEditExclude] = useState(excludeFromBalance);
  const [editDealIds, setEditDealIds] = useState<string[]>(edit.dealIds || []);
  const [editReceiptIds, setEditReceiptIds] = useState<string[]>(
    edit.receiptIds || []
  );
  const firstEditReceiptId = edit.receiptIds?.[0];
  const initialLinkedReceipt = firstEditReceiptId
    ? receipts.find((r) => r.id === firstEditReceiptId) || null
    : null;
  const initialPurposeIsAuto = isAutoPurposeForDocNumbers(edit.paymentPurpose, [
    edit.invoiceNumber,
    initialLinkedReceipt?.invoiceNumber,
    initialLinkedReceipt?.number,
  ]);
  const [editPurpose, setEditPurpose] = useState(
    initialPurposeIsAuto ? "" : edit.paymentPurpose || ""
  );
  const [editPurposeTouched, setEditPurposeTouched] = useState(
    Boolean(edit.paymentPurpose) && !initialPurposeIsAuto
  );
  const [editPriority, setEditPriority] = useState<number>(edit.paymentPriority || 5);
  const [editPayKind, setEditPayKind] = useState<string>(edit.paymentKind || "01");
  const [editVatRate, setEditVatRate] = useState<number>(edit.vatRate ?? VAT_RATE);
  const [editWithoutVat, setEditWithoutVat] = useState<boolean>((edit.vatRate ?? VAT_RATE) <= 0);
  const [error, setError] = useState("");

  function openEditModal() {
    const rid = edit.receiptIds?.[0];
    const linkedReceipt = rid
      ? receipts.find((r) => r.id === rid) || null
      : null;
    const autoPurpose = isAutoPurposeForDocNumbers(edit.paymentPurpose, [
      edit.invoiceNumber,
      linkedReceipt?.invoiceNumber,
      linkedReceipt?.number,
    ]);
    setEditDate(edit.date);
    setEditType(edit.type || "regular");
    setEditCashDestination(
      edit.cashDestination === "vm_card"
        ? "vm_card"
        : edit.cashDestination === "card" || edit.type === "transfer"
          ? "card"
          : "cash"
    );
    setEditCounterparty(edit.counterparty);
    setEditAmount(edit.amount > 0 ? String(edit.amount) : "");
    setEditInvoiceNumber(edit.invoiceNumber || "");
    setEditComment(edit.comment || "");
    setEditExclude(excludeFromBalance);
    setEditDealIds(edit.dealIds || []);
    setEditReceiptIds(edit.receiptIds || []);
    setEditPurpose(autoPurpose ? "" : edit.paymentPurpose || "");
    setEditPurposeTouched(Boolean(edit.paymentPurpose) && !autoPurpose);
    setEditPriority(edit.paymentPriority || 5);
    setEditPayKind(edit.paymentKind || "01");
    setEditVatRate(edit.vatRate ?? VAT_RATE);
    setEditWithoutVat((edit.vatRate ?? VAT_RATE) <= 0);
    setError("");
    setShowEdit(true);
  }

  const activeDeals = useMemo(
    () =>
      deals.filter(
        (d) =>
          d.status !== "cancelled" &&
          (!editCounterparty.trim() ||
            d.customerName
              .toLocaleLowerCase("ru-RU")
              .includes(editCounterparty.toLocaleLowerCase("ru-RU")) ||
            editCounterparty
              .toLocaleLowerCase("ru-RU")
              .includes(d.customerName.toLocaleLowerCase("ru-RU")))
      ),
    [deals, editCounterparty]
  );

  const activeReceipts = useMemo(
    () =>
      receipts.filter(
        (r) =>
          !editCounterparty.trim() ||
          r.supplier
            .toLocaleLowerCase("ru-RU")
            .includes(editCounterparty.toLocaleLowerCase("ru-RU")) ||
          editCounterparty
            .toLocaleLowerCase("ru-RU")
            .includes(r.supplier.toLocaleLowerCase("ru-RU"))
      ),
    [receipts, editCounterparty]
  );

  // Все контрагенты (не только по роли)
  const editCounterpartyOptions: PickerOption[] = useMemo(
    () =>
      counterparties
        .map((item) => ({
          id: item.id,
          title: item.name,
          meta: [item.contactName, item.phone, item.inn]
            .filter(Boolean)
            .join(" · "),
        })),
    [counterparties]
  );

  const editDealOptions: PickerOption[] = useMemo(
    () =>
      activeDeals.map((d) => ({
        id: d.id,
        title: `ЗК-${d.number} · ${d.customerName}`,
        meta: `${d.status === "completed" ? "отпущен" : "новый"}`,
        right: `${fmt(d.total)} ₽`,
      })),
    [activeDeals]
  );

  const editReceiptOptions: PickerOption[] = useMemo(
    () =>
      receipts.map((r) => ({
        id: r.id,
        title: `ПО-${r.number} · ${r.supplier || "Поставщик"}`,
        meta: `всего ${fmt(r.total)} ₽`,
        right: `${fmt(r.total)} ₽`,
      })),
    [receipts]
  );

  const editPrimaryReceipt = useMemo(
    () => (editReceiptIds.length > 0 ? receipts.find((r) => r.id === editReceiptIds[0]) || null : null),
    [receipts, editReceiptIds]
  );
  const editPurposePreview = useMemo(() => {
    const amt = Number(editAmount) || 0;
    return buildPurposeLines({
      amount: amt,
      vatRate: editWithoutVat ? 0 : editVatRate,
      docNumber: editInvoiceNumber || editPrimaryReceipt?.invoiceNumber || editPrimaryReceipt?.number || null,
      docDate: editPrimaryReceipt?.invoiceDate || editPrimaryReceipt?.date || editDate,
      docKind: "по счёту",
      baseText: editPurposeTouched ? editPurpose : null,
      withoutVat: editWithoutVat,
    });
  }, [editAmount, editVatRate, editWithoutVat, editPurpose, editPurposeTouched, editInvoiceNumber, editPrimaryReceipt, editDate]);

  // Закрытие только крестиком и Escape: клик по подложке не закрывает —
  // иначе выделение текста с отпусканием мыши за окном закрывало окно.
  useEscapeClose(() => setShowEdit(false), showEdit);

  async function togglePaid() {
    setSaving(true);
    try {
      const res = await fetch(`/api/admin/warehouse/payments/${paymentId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isPaid: !isPaid }),
      });
      if (res.ok) {
        router.refresh();
      } else {
        const body = await res.json().catch(() => ({}));
        alert(body.error || "Не удалось изменить статус платежа");
      }
    } catch (err) {
      console.error(err);
    }
    setSaving(false);
  }

  async function handleEditSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const amountNum = Number(editAmount);
    if (!editCounterparty.trim()) {
      setError("Укажите контрагента");
      return;
    }
    if (!amountNum || amountNum <= 0) {
      setError("Укажите сумму");
      return;
    }
    setSaving(true);
    try {
      const res = await fetch(`/api/admin/warehouse/payments/${paymentId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          date: editDate,
          type: editType,
          cashDestination: edit.direction === "incoming" && (editType === "cash" || editType === "transfer")
            ? (editType === "transfer" ? "card" : editCashDestination)
            : null,
          counterparty: editCounterparty.trim(),
          amount: amountNum,
          invoiceNumber: editInvoiceNumber.trim() || null,
          comment: editComment.trim() || null,
          excludeFromBalance: editExclude,
          dealIds: editDealIds,
          receiptIds: editReceiptIds,
          paymentPurpose: editPurposeTouched ? editPurpose.trim() || null : null,
          paymentPriority: editPriority,
          paymentKind: editPayKind,
          vatRate: editWithoutVat ? 0 : editVatRate,
        }),
      });
      if (res.ok) {
        setShowEdit(false);
        router.refresh();
      } else {
        const data = await res.json().catch(() => ({}));
        setError(data.error || "Ошибка сохранения");
      }
    } catch {
      setError("Ошибка сети");
    }
    setSaving(false);
  }

  async function handleDelete() {
    if (!confirm("Удалить платёж из учёта?")) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/admin/warehouse/payments/${paymentId}`, {
        method: "DELETE",
      });
      if (res.ok) {
        router.refresh();
      } else {
        const body = await res.json().catch(() => ({}));
        alert(body.error || "Не удалось удалить платёж");
      }
    } catch (err) {
      console.error(err);
    }
    setSaving(false);
  }

  return (
    <div className="wh-pay-controls">
      {excludeFromBalance && (
        <span className="admin-badge admin-badge--muted" style={{ marginBottom: 4, width: '100%', justifyContent: 'center' }}>
          Вне баланса
        </span>
      )}
      {!isPaid ? (
        <button
          type="button"
          onClick={togglePaid}
          disabled={saving}
          className="admin-status__btn admin-status__btn--primary"
          title="Провести платёж — деньги прошли, учесть в балансе"
        >
          {saving ? (
            <Loader2 size={14} className="animate-spin" />
          ) : (
            <CheckCircle size={14} />
          )}
          Провести
        </button>
      ) : (
        <button
          type="button"
          onClick={togglePaid}
          disabled={saving}
          className="admin-status__btn admin-status__btn--outline-red"
          title="Вернуть в ожидание — исключить из баланса"
        >
          {saving ? (
            <Loader2 size={14} className="animate-spin" />
          ) : (
            <Undo2 size={14} />
          )}
          В ожидание
        </button>
      )}
      <button
        type="button"
        onClick={openEditModal}
        disabled={saving}
        className="admin-status__btn admin-status__btn--edit"
        title="Редактировать платёж"
      >
        <Pencil size={14} />
        Изменить
      </button>
      <button
        type="button"
        onClick={() => setShowCopy(true)}
        disabled={saving}
        className="admin-status__btn admin-status__btn--outline"
        title="Создать новый платёж с тем же контрагентом и суммой"
      >
        <Copy size={14} />
        Копировать
      </button>
      <button
        type="button"
        onClick={handleDelete}
        disabled={saving}
        className="admin-status__btn admin-status__btn--delete"
        title="Удалить платёж"
      >
        <Trash2 size={14} />
        Удалить
      </button>

      {showCopy && (
        <PaymentForm
          deals={deals}
          receipts={receipts}
          counterparties={counterparties}
          copyFrom={{
            counterparty: edit.counterparty,
            amount: edit.amount,
            direction: edit.direction,
          }}
          autoOpen
          hideTrigger
          onClose={() => setShowCopy(false)}
        />
      )}

      {showEdit && (
        <ModalPortal>
        <div className="admin-modal-overlay">
          <div
            className="admin-modal"
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth: 420 }}
          >
            <div className="admin-modal__head">
              <h3 className="admin-modal__title">Изменить платёж</h3>
              <button
                type="button"
                onClick={() => setShowEdit(false)}
                className="admin-modal__close"
                aria-label="Закрыть"
              >
                <X size={16} />
              </button>
            </div>
            <form onSubmit={handleEditSubmit} className="admin-stack">
              <div className="admin-field">
                <label className="admin-label">Тип платежа</label>
                <div className="wh-linkmode">
                  {([
                    { value: "regular", label: "Оплата счёта (расчётный счёт)", icon: CheckCircle },
                    { value: "refund", label: "Возврат", icon: RotateCcw },
                    { value: "cash", label: "Наличка (в кассу)", icon: Banknote },
                    { value: "transfer", label: "Безнал на карту (в кассу)", icon: CreditCard },
                    { value: "ym_card", label: "Карта ЮМ", icon: CreditCard },
    { value: "vm_card", label: "Карта В.М.", icon: CreditCard },
                    { value: "deposit", label: "Внесение", icon: Download },
                    { value: "advertising", label: "Реклама", icon: CreditCard },
                    { value: "website", label: "Сайт/хостинг", icon: CreditCard },
                    { value: "monthly", label: "Ежемесячные платежи", icon: Banknote },
                  ] as const)
                    .filter(
                      (t) =>
                        !(hideYm && (t.value === "ym_card" || t.value === "transfer")) &&
                        !(hideVm && t.value === "vm_card")
                    )
                    .map((t) => (
                    <button
                      key={t.value}
                      type="button"
                      className={`wh-linkmode__btn${editType === t.value ? " wh-linkmode__btn--active" : ""}`}
                      onClick={() => setEditType(t.value)}
                    >
                      <t.icon size={12} style={{ marginRight: 4 }} />
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>

              {edit.direction === "incoming" && editType === "cash" && (
                <div className="admin-field">
                  <label className="admin-label">После сдачи кассы</label>
                  <div className="wh-direction wh-direction--compact">
                    <button type="button" className={`wh-direction__btn${editCashDestination === "cash" ? " wh-direction__btn--active" : ""}`} onClick={() => setEditCashDestination("cash")}><Banknote size={13} /> Оставить в кассе</button>
                    {!hideYm && (
                      <button type="button" className={`wh-direction__btn${editCashDestination === "card" ? " wh-direction__btn--active" : ""}`} onClick={() => setEditCashDestination("card")}><CreditCard size={13} /> На карту Ю. М.</button>
                    )}
                    {!hideVm && (
                      <button type="button" className={`wh-direction__btn${editCashDestination === "vm_card" ? " wh-direction__btn--active" : ""}`} onClick={() => setEditCashDestination("vm_card")} title="Деньги сразу учтутся на карте В.М. и попадут в отдельный фильтр архива"><CreditCard size={13} /> На карту В.М.</button>
                    )}
                  </div>
                </div>
              )}

              <div className="admin-field">
                <label className="admin-label">Привязка к документам</label>
                {edit.direction === "incoming" ? (
                  <SearchMultiSelect
                    options={editDealOptions}
                    selectedIds={editDealIds}
                    onToggle={(id) => setEditDealIds((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id])}
                    placeholder="Поиск заказа…"
                    emptyText="Заказы не найдены"
                    maxHeight={160}
                  />
                ) : (
                  <SearchMultiSelect
                    options={editReceiptOptions}
                    selectedIds={editReceiptIds}
                    onToggle={(id) => setEditReceiptIds((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id])}
                    placeholder="Поиск поступления…"
                    emptyText="Поступления не найдены"
                    maxHeight={160}
                  />
                )}
              </div>

              <div className="wh-form-grid">
                <div className="admin-field">
                  <label className="admin-label">Дата</label>
                  <input type="date" className="admin-input" value={editDate} onChange={(e) => setEditDate(e.target.value)} required />
                </div>
                <div className="admin-field">
                  <label className="admin-label">Сумма, ₽ *</label>
                  <input type="number" className="admin-input" min={0} step={0.01} value={editAmount} onChange={(e) => setEditAmount(e.target.value)} required />
                </div>
              </div>

              <div className="admin-field">
                <label className="admin-label">Контрагент *</label>
                <SearchCombobox
                  options={editCounterpartyOptions}
                  value={editCounterparty}
                  onChange={(value) => setEditCounterparty(value)}
                  placeholder="Начните вводить название…"
                  emptyText="Не найдено — можно вписать вручную"
                />
              </div>

              <div className="wh-form-grid">
                <div className="admin-field">
                  <label className="admin-label">Номер счёта</label>
                  <input
                    type="text"
                    className="admin-input"
                    value={editInvoiceNumber}
                    onChange={(e) => setEditInvoiceNumber(e.target.value)}
                    placeholder={
                      editPrimaryReceipt?.invoiceNumber
                        ? `Из поставки: ${editPrimaryReceipt.invoiceNumber}`
                        : "№ счёта от поставщика"
                    }
                  />
                </div>
                <div className="admin-field">
                  <label className="admin-label">Комментарий</label>
                  <input type="text" className="admin-input" value={editComment} onChange={(e) => setEditComment(e.target.value)} placeholder="Необязательно" />
                </div>
              </div>

              {edit.direction === "outgoing" && editType === "regular" && (
                <div className="admin-card" style={{ marginTop: 4, padding: 12, background: "rgba(0,0,0,.02)" }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>Платёжное поручение (поля для банка)</div>
                    <button
                      type="button"
                      className="admin-btn admin-btn--ghost admin-btn--sm"
                      onClick={() => { setEditPurpose(""); setEditPurposeTouched(false); }}
                    >
                      Авто
                    </button>
                  </div>
                  <div className="wh-form-grid">
                    <div className="admin-field">
                      <label className="admin-label">Вид оплаты</label>
                      <select className="admin-select" value={editPayKind} onChange={(e) => setEditPayKind(e.target.value)}>
                        {PAYMENT_KINDS.map((k) => (<option key={k.value} value={k.value}>{k.label}</option>))}
                      </select>
                    </div>
                    <div className="admin-field">
                      <label className="admin-label">Очерёдность</label>
                      <select className="admin-select" value={editPriority} onChange={(e) => setEditPriority(Number(e.target.value))}>
                        {PAYMENT_PRIORITIES.map((p) => (<option key={p} value={p}>{p}</option>))}
                      </select>
                    </div>
                  </div>
                  <div className="wh-form-grid">
                    <div className="admin-field">
                      <label className="admin-label">Ставка НДС</label>
                      <select
                        className="admin-select"
                        value={editWithoutVat ? "-1" : String(editVatRate)}
                        onChange={(e) => {
                          const v = e.target.value;
                          if (v === "-1") { setEditWithoutVat(true); }
                          else { setEditWithoutVat(false); setEditVatRate(Number(v) || VAT_RATE); }
                        }}
                      >
                        <option value="22">22%</option>
                        <option value="20">20%</option>
                        <option value="10">10%</option>
                        <option value="0">0%</option>
                        <option value="-1">Без НДС</option>
                      </select>
                    </div>
                  </div>
                  <div className="admin-field">
                    <label className="admin-label">Назначение платежа (редактируемое)</label>
                    <textarea
                      className="admin-textarea"
                      rows={2}
                      value={editPurpose}
                      onChange={(e) => { setEditPurpose(e.target.value); setEditPurposeTouched(true); }}
                      placeholder="Оставьте пустым — автогенерация по 1С"
                    />
                  </div>
                  <div style={{
                    marginTop: 4, padding: "8px 10px", background: "var(--adm-bg)",
                    borderRadius: 6, fontSize: 12,
                    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                    border: "1px dashed var(--adm-border)", lineHeight: 1.45, wordBreak: "break-word",
                  }}>
                    <div style={{ color: "var(--adm-ink-muted)", marginBottom: 4 }}>Предпросмотр:</div>
                    <div>1: {editPurposePreview.main}</div>
                    <div>2: {editPurposePreview.sumLine}</div>
                    <div>3: {editPurposePreview.vatLine}</div>
                    <div style={{ color: "var(--adm-kraft)", marginTop: 4 }}>→ {editPurposePreview.combined}</div>
                  </div>
                </div>
              )}

              <label className="admin-check">
                <input type="checkbox" checked={editExclude} onChange={(e) => setEditExclude(e.target.checked)} />
                <span>Вне баланса: закрывает документ, но не влияет на банк/кассу</span>
              </label>

              {error && <div className="wh-form-error">{error}</div>}
              <div className="admin-modal__actions">
                <button type="button" onClick={() => setShowEdit(false)} className="admin-btn admin-btn--ghost" disabled={saving}>Отмена</button>
                <button type="submit" className="admin-btn admin-btn--primary" disabled={saving}>
                  {saving && <Loader2 size={14} className="animate-spin" />}
                  Сохранить
                </button>
              </div>
            </form>
          </div>
        </div>
        </ModalPortal>
      )}
    </div>
  );
}
