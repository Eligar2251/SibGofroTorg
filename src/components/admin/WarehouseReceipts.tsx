// =========================================================
// FILE: src/components/admin/WarehouseReceipts.tsx
// Приходный ордер: количество + ОБЩАЯ сумма партии (с НДС),
// цена за единицу вычисляется автоматически
// =========================================================

"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  CheckCircle,
  Copy,
  Edit2,
  Plus,
  Trash2,
  X,
  Loader2,
  Truck,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import {
  ProductPicker,
  type PickerProduct,
} from "@/components/admin/ProductPicker";
import {
  SearchCombobox,
  SearchMultiSelect,
  type PickerOption,
} from "@/components/admin/SearchPicker";
import { ModalPortal } from "@/components/admin/ModalPortal";
import { includedVat, VAT_RATE, VAT_RATES } from "@/lib/vat";
import type { CounterpartyOption } from "@/components/admin/WarehouseCounterparties";
import {
  buildReceiptDebtRows,
  isReceiptArchived,
  type BankPayment,
  type ReceiptDebtRow,
  type WarehouseReceipt,
} from "@/lib/warehouse-shared";
import { useEscapeClose } from "@/hooks/use-escape-close";
import { CLIENT_ADMIN_PATH } from "@/lib/admin-path-client";

interface ReceiptItemDraft {
  productId: string;
  name: string;
  sku: string | null;
  /** Услуга (не складская позиция): на приход по ней ничего не встанет. */
  isService?: boolean;
  quantity: number | "";
  /** Пустая строка нужна, чтобы ноль можно было стереть и ввести своё число. */
  lineTotal: number | "";
}

export interface EditableReceipt {
  id: string;
  date: string;
  supplier: string;
  phone?: string | null;
  email?: string | null;
  inn?: string | null;
  kpp?: string | null;
  address?: string | null;
  contactName?: string | null;
  comment?: string | null;
  /** Банковские реквизиты поставщика (обязательны для выгрузки платёжки). */
  bankAccount?: string | null;
  bankName?: string | null;
  bankCity?: string | null;
  bik?: string | null;
  correspondentAccount?: string | null;
  /** Номер и дата счёта от поставщика (для назначения платежа). */
  invoiceNumber?: string | null;
  invoiceDate?: string | null;
  items: ReceiptItemDraft[];
  vatRate?: number;
  isConsignment?: boolean;
  /** «Заберём сами»: поставка встаёт в очередь перевозок («забор груза»). */
  needsTransport?: boolean;
  /** Желаемая дата забора (подсказка диспетчеру). */
  transportPlannedDate?: string | null;
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function fmtDate(raw: string | null | undefined): string {
  if (!raw) return "—";
  const d = new Date(raw);
  if (isNaN(d.getTime())) return raw;
  return d.toLocaleDateString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

const fmt = (n: number) => n.toLocaleString("ru-RU");

function receivedQtyMap(receipt: WarehouseReceipt): Map<string, number> {
  const map = new Map<string, number>();
  for (const item of receipt.receivedItems || []) {
    const productId = String(item.productId || "");
    if (!productId) continue;
    map.set(
      productId,
      (map.get(productId) || 0) + Math.max(0, Number(item.receivedQty) || 0)
    );
  }
  // Типовой fallback для старых данных до применения миграции.
  if (map.size === 0 && receipt.status === "posted") {
    for (const item of receipt.items) {
      map.set(
        item.productId,
        (map.get(item.productId) || 0) + Math.max(0, Number(item.quantity) || 0)
      );
    }
  }
  return map;
}


/** Округление до копеек, чтобы не копился хвост из float-арифметики */
function roundKopeck(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Разбить сумму на count частей с разницей:
 * - Для 2 частей: первая округлена до чётного рубля (без копеек),
 *   вторая добирает остаток. Пример: 278638.80 → 139318 + 139320.80
 * - Для 3+: первые (count-1) одинаковые, остаток в последней.
 */
function splitEvenly(totalSum: number, count: number): string[] {
  const sum = roundKopeck(totalSum);
  if (count <= 1) return [String(sum)];
  if (sum <= 0) return Array.from({ length: count }, () => "0");

  if (count === 2) {
    const p1 = Math.floor(sum / 4) * 2;
    const p2 = roundKopeck(sum - p1);
    return [String(p1), String(p2)];
  }

  const base = Math.floor((sum / count) * 100) / 100;
  const next: string[] = [];
  let allocated = 0;
  for (let i = 0; i < count; i++) {
    if (i === count - 1) {
      next.push(String(roundKopeck(sum - allocated)));
    } else {
      next.push(String(base));
      allocated = roundKopeck(allocated + base);
    }
  }
  return next;
}

export function ReceiptForm({
  products,
  counterparties = [],
  deals = [],
  payments = [],
  initialReceipt,
  duplicateOf,
  hidePrimaryTrigger = false,
  compactCopyTrigger = false,
  autoOpen = false,
}: {
  products: PickerProduct[];
  counterparties?: CounterpartyOption[];
  deals?: any[];
  payments?: BankPayment[];
  initialReceipt?: EditableReceipt & { linkedDealIds?: string[] };
  /** Поступление-образец для копирования: создаёт новую поставку с теми же позициями и поставщиком. */
  duplicateOf?: EditableReceipt | null;
  /** Скрыть основную кнопку («Изменить» / «Оформить поступление») и оставить только кнопку «Копировать». */
  hidePrimaryTrigger?: boolean;
  /** Компактная кнопка копирования для шапки свёрнутой карточки. */
  compactCopyTrigger?: boolean;
  /** Открыть форму сразу при переходе с панели управления. */
  autoOpen?: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(autoOpen);
  const [copyOpen, setCopyOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [date, setDate] = useState(initialReceipt?.date || todayIso());
  const [supplier, setSupplier] = useState(initialReceipt?.supplier || "");
  const [phone, setPhone] = useState(initialReceipt?.phone || "");
  const [email, setEmail] = useState(initialReceipt?.email || "");
  const [inn, setInn] = useState(initialReceipt?.inn || "");
  const [kpp, setKpp] = useState(initialReceipt?.kpp || "");
  const [address, setAddress] = useState(initialReceipt?.address || "");
  const [contactName, setContactName] = useState(
    initialReceipt?.contactName || ""
  );
  const [comment, setComment] = useState(initialReceipt?.comment || "");
  const [bankAccount, setBankAccount] = useState(initialReceipt?.bankAccount || "");
  const [bankName, setBankName] = useState(initialReceipt?.bankName || "");
  const [bankCity, setBankCity] = useState(initialReceipt?.bankCity || "");
  const [bik, setBik] = useState(initialReceipt?.bik || "");
  const [correspondentAccount, setCorrespondentAccount] = useState(
    initialReceipt?.correspondentAccount || ""
  );
  const [invoiceNumber, setInvoiceNumber] = useState(initialReceipt?.invoiceNumber || "");
  const [invoiceDate, setInvoiceDate] = useState(initialReceipt?.invoiceDate || "");
  const [vatRate, setVatRate] = useState<number>(
    initialReceipt?.vatRate ?? VAT_RATE
  );
  const [items, setItems] = useState<ReceiptItemDraft[]>(
    initialReceipt?.items || []
  );
  const [selectedDeals, setSelectedDeals] = useState<string[]>(
    initialReceipt?.linkedDealIds || []
  );
  const [selectedPayments, setSelectedPayments] = useState<string[]>([]);

  // При редактировании — существующие неоплаченные платежи поступления.
  // По их количеству выставляем число частей, чтобы при пересохранении
  // разбивка не слетала на «1 платёж» (а удалённый платёж пересоздавался).
  const existingUnpaid = useMemo(() => {
    if (!initialReceipt) return [] as BankPayment[];
    return payments.filter(
      (p) =>
        p.direction === "outgoing" &&
        !p.isPaid &&
        (p.receiptIds || []).includes(initialReceipt.id)
    );
  }, [payments, initialReceipt]);

  const initialNoPayment = Boolean(
    initialReceipt &&
      payments.some(
        (p) =>
          p.direction === "outgoing" &&
          p.isPaid &&
          p.excludeFromBalance &&
          (p.receiptIds || []).includes(initialReceipt.id)
      )
  );
  const [noPayment, setNoPayment] = useState(initialNoPayment);
  const [isConsignment, setIsConsignment] = useState(Boolean(initialReceipt?.isConsignment));
  // «Заберём сами»: товар забирает наша машина — поставка попадает
  // в очередь перевозок («Доставки») и едет в путевом листе как забор груза.
  const [needsTransport, setNeedsTransport] = useState(
    Boolean(initialReceipt?.needsTransport)
  );
  const [transportPlannedDate, setTransportPlannedDate] = useState(
    initialReceipt?.transportPlannedDate || ""
  );
  const [paymentCount, setPaymentCount] = useState(
    initialReceipt && existingUnpaid.length > 1 ? existingUnpaid.length : 1
  );
  const [splitAmounts, setSplitAmounts] = useState<string[]>([""]);
  /** Пользователь вручную правил суммы частей — автопересчёт выключаем */
  const [splitTouched, setSplitTouched] = useState(false);

  const total = useMemo(
    () => items.reduce((s, it) => s + (Number(it.lineTotal) || 0), 0),
    [items]
  );
  useEscapeClose(() => {
    setOpen(false);
    setCopyOpen(false);
  }, open || copyOpen);

  // Пересчитываем части при изменении итога, если суммы ещё не правили
  // вручную. Без этого выбор «2 платежа» до ввода позиций (или изменение
  // позиций после) оставлял устаревшие/нулевые/отрицательные суммы, и в банк
  // уходил один общий платёж вместо нескольких.
  useEffect(() => {
    if (paymentCount > 1 && !splitTouched) {
      setSplitAmounts(splitEvenly(total, paymentCount));
    }
  }, [total, paymentCount, splitTouched]);

  function handleSplitCountChange(count: number) {
    setPaymentCount(count);
    setSplitTouched(false);
    setSplitAmounts(splitEvenly(total, count));
  }

  /** Итоговый массив сумм платежей, который уходит на сервер */
  function buildPaymentSplits(): number[] {
    if (noPayment) return [];
    if (paymentCount <= 1) return [roundKopeck(total)];
    const parts = splitAmounts
      .map((v) => roundKopeck(Number(v) || 0))
      .filter((v) => v > 0);
    // Если введённые части пустые/нулевые — делим итог сами
    return parts.length > 0 ? parts : splitEvenly(total, paymentCount).map(Number);
  }

  function applyReceipt(
    rec: (EditableReceipt & { linkedDealIds?: string[] }) | null | undefined,
    copy = false
  ) {
    setDate(copy ? todayIso() : rec?.date || todayIso());
    setSupplier(rec?.supplier || "");
    setPhone(rec?.phone || "");
    setEmail(rec?.email || "");
    setInn(rec?.inn || "");
    setKpp(rec?.kpp || "");
    setAddress(rec?.address || "");
    setContactName(rec?.contactName || "");
    setComment(rec?.comment || "");
    setBankAccount(rec?.bankAccount || "");
    setBankName(rec?.bankName || "");
    setBankCity(rec?.bankCity || "");
    setBik(rec?.bik || "");
    setCorrespondentAccount(rec?.correspondentAccount || "");
    // При копировании новой поставки номер и дата счёта очищаются (новый счёт поставщика)
    setInvoiceNumber(copy ? "" : rec?.invoiceNumber || "");
    setInvoiceDate(copy ? "" : rec?.invoiceDate || "");
    setVatRate(rec?.vatRate ?? VAT_RATE);
    setItems((rec?.items || []).map((it) => ({ ...it })));
    setSelectedDeals(copy ? [] : rec?.linkedDealIds || []);
    setSelectedPayments([]);
    setNoPayment(copy ? false : initialNoPayment);
    setIsConsignment(Boolean(rec?.isConsignment));
    setNeedsTransport(Boolean(rec?.needsTransport));
    setTransportPlannedDate(copy ? "" : rec?.transportPlannedDate || "");
    if (!copy && initialReceipt && existingUnpaid.length > 1) {
      setPaymentCount(existingUnpaid.length);
      setSplitAmounts(existingUnpaid.map((p) => String(p.amount)));
      setSplitTouched(true);
    } else {
      setPaymentCount(1);
      setSplitAmounts([""]);
      setSplitTouched(false);
    }
    setError("");
  }

  function resetForm() {
    applyReceipt(initialReceipt, false);
  }

  function openForm() {
    applyReceipt(initialReceipt, false);
    setCopyOpen(false);
    setOpen(true);
  }

  function openCopy(e?: React.MouseEvent) {
    e?.stopPropagation();
    applyReceipt(duplicateOf || null, true);
    setOpen(false);
    setCopyOpen(true);
  }

  function selectSupplier(value: string) {
    setSupplier(value);
    // Ищем контрагента по имени без фильтра по ролям: если контрагент
    // отмечен только как покупатель, но пользователь вручную вписал его
    // в поставщик, всё равно должны подтянуться его реквизиты.
    const found = counterparties.find(
      (item) =>
        item.name.toLocaleLowerCase("ru-RU") ===
          value.trim().toLocaleLowerCase("ru-RU")
    );
    if (!found) {
      // Новый поставщик: сбрасываем реквизиты предыдущего, чтобы поступление
      // не сохранилось с чужим телефоном/ИНН. Контрагент создастся на сервере.
      if (value.trim()) {
        setPhone("");
        setEmail("");
        setInn("");
        setKpp("");
        setAddress("");
        setContactName("");
        setBankAccount("");
        setBankName("");
        setBankCity("");
        setBik("");
        setCorrespondentAccount("");
      }
      return;
    }
    setPhone(found.phone || "");
    setEmail(found.email || "");
    setInn(found.inn || "");
    setKpp(found.kpp || "");
    setAddress(found.address || "");
    setContactName(found.contactName || "");
    setBankAccount(found.bankAccount || "");
    setBankName(found.bankName || "");
    setBankCity(found.bankCity || "");
    setBik(found.bik || "");
    setCorrespondentAccount(found.correspondentAccount || "");
    if (found.supplierPrices) {
      setItems((current) =>
        current.map((item) => {
          const price = found.supplierPrices?.[item.productId];
          return price != null && price > 0
            ? {
                ...item,
                lineTotal: price * (Number(item.quantity) || 1),
              }
            : item;
        })
      );
    }
  }

  function addItem(p: PickerProduct, pickedQty?: number) {
    // Количество приходит из «быстрого создания» позиции в пикере.
    const startQty =
      pickedQty != null && Number.isFinite(pickedQty) && pickedQty > 0
        ? Math.round(pickedQty * 1000) / 1000
        : 1;
    setItems((prev) => {
      const existing = prev.find((it) => it.productId === p.id);
      if (existing) return prev;
      // Сначала берём последнюю закупочную цену именно этого поставщика.
      const selectedSupplier = counterparties.find(
        (item) =>
          item.name.toLocaleLowerCase("ru-RU") ===
          supplier.trim().toLocaleLowerCase("ru-RU")
      );
      // Сначала берём последнюю закупочную цену именно этого поставщика,
      // затем закупочную цену из карточки товара. Продажные цены
      // (оптовая/розничная) — только крайний запасной вариант, иначе
      // в поставках «на реализации» закупочная цена оказывалась
      // равной цене продажи.
      const suggested =
        selectedSupplier?.supplierPrices?.[p.id] ??
        (p.purchasePrice != null && p.purchasePrice > 0 ? p.purchasePrice : undefined) ??
        p.priceWholesale ??
        p.price ??
        0;
      return [
        ...prev,
        {
          productId: p.id,
          name: p.name,
          sku: p.sku,
          isService: Boolean((p as any).isService),
          quantity: startQty,
          // Для услуги цену берём как цену позиции, без «скидок закупки».
          lineTotal: suggested > 0 ? suggested * startQty : "",
        },
      ];
    });
  }

  function setItem(productId: string, patch: Partial<ReceiptItemDraft>) {
    setItems((prev) =>
      prev.map((it) => (it.productId === productId ? { ...it, ...patch } : it))
    );
  }

  function removeItem(productId: string) {
    setItems((prev) => prev.filter((it) => it.productId !== productId));
  }

  function toggleDeal(id: string) {
    setSelectedDeals((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  }

  function togglePayment(id: string) {
    setSelectedPayments((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  }

  const availablePayments = payments.filter(
    (p) =>
      p.counterparty.toLocaleLowerCase("ru-RU") ===
        supplier.toLocaleLowerCase("ru-RU") &&
      p.isPaid &&
      (!p.receiptIds || p.receiptIds.length === 0)
  );

  // Варианты для переиспользуемых контролов выбора с поиском
  const supplierOptions: PickerOption[] = useMemo(
    () =>
      counterparties
        .filter((item) => item.roles.includes("supplier"))
        .map((item) => ({
          id: item.id,
          title: item.name,
          meta: [item.contactName, item.phone, item.inn]
            .filter(Boolean)
            .join(" · "),
        })),
    [counterparties]
  );

  const newDeals = useMemo(
    () => deals.filter((d) => d.status === "new"),
    [deals]
  );

  const dealOptions: PickerOption[] = useMemo(
    () =>
      newDeals.map((d) => {
        const names = (d.items?.map((it: any) => it.name) || []).join(", ");
        return {
          id: d.id,
          title: `ЗК-${d.number} · ${d.customerName}`,
          meta: `${fmtDate(d.date)} · ${fmt(d.total)} ₽`,
          hint: names || undefined,
          keywords: names,
          right: `${fmt(d.total)} ₽`,
        };
      }),
    [newDeals]
  );

  const paymentOptions: PickerOption[] = useMemo(
    () =>
      availablePayments.map((p) => ({
        id: p.id,
        title: `ПЛ-${p.number} · ${fmt(p.amount)} ₽`,
        meta: `${fmtDate(p.date)} · ${p.type === "cash" ? "Наличные" : "Безнал"}`,
        right: `${fmt(p.amount)} ₽`,
      })),
    [availablePayments]
  );

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (!supplier.trim()) {
      setError("Укажите поставщика");
      return;
    }
    if (items.length === 0) {
      setError("Добавьте хотя бы одну позицию");
      return;
    }
    // Банковские реквизиты поставщика обязательны — без них платёжку не выгрузить
    // в Альфа-Банк (1CClientBankExchange). Просим заполнить р/с, БИК и название банка.
    if (!noPayment) {
      if (!bankAccount.trim()) {
        setError("Укажите расчётный счёт поставщика (нужен для выгрузки в банк)");
        return;
      }
      if (!bik.trim()) {
        setError("Укажите БИК банка поставщика");
        return;
      }
      if (!bankName.trim()) {
        setError("Укажите наименование банка поставщика");
        return;
      }
    }
    setSaving(true);
    try {
      const isEditMode = Boolean(initialReceipt) && !copyOpen;
      const res = await fetch(
        isEditMode && initialReceipt
          ? `/api/admin/warehouse/receipts/${initialReceipt.id}`
          : "/api/admin/warehouse/receipts",
        {
        method: isEditMode ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          date,
          supplier: supplier.trim(),
          phone: phone.trim() || null,
          email: email.trim() || null,
          inn: inn.trim() || null,
          kpp: kpp.trim() || null,
          address: address.trim() || null,
          contactName: contactName.trim() || null,
          comment: comment.trim() || null,
          bankAccount: bankAccount.trim() || null,
          bankName: bankName.trim() || null,
          bankCity: bankCity.trim() || null,
          bik: bik.trim() || null,
          correspondentAccount: correspondentAccount.trim() || null,
          invoiceNumber: invoiceNumber.trim() || null,
          invoiceDate: invoiceDate || null,
          items: items.map((it) => ({
            productId: it.productId,
            name: it.name,
            sku: it.sku,
            quantity: Number(it.quantity) || 0,
            lineTotal: Number(it.lineTotal) || 0,
          })),
          vatRate,
          linkedDealIds: selectedDeals,
          linkedPaymentIds: noPayment ? [] : selectedPayments,
          noPayment,
          isConsignment,
          needsTransport,
          transportPlannedDate: needsTransport ? transportPlannedDate || null : null,
          paymentSplits: buildPaymentSplits(),
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error || "Не удалось сохранить поступление");
        setSaving(false);
        return;
      }
      setOpen(false);
      setCopyOpen(false);
      if (!initialReceipt || copyOpen) {
        resetForm();
      }
      router.refresh();
    } catch {
      setError("Ошибка сети");
    }
    setSaving(false);
  }

  return (
    <>
      {!hidePrimaryTrigger && (
        <button
          type="button"
          className={
            initialReceipt
              ? "admin-btn admin-btn--ghost admin-btn--sm"
              : "admin-btn admin-btn--primary"
          }
          onClick={openForm}
        >
          {initialReceipt ? <Edit2 size={14} /> : <Plus size={15} />}
          {initialReceipt ? "Изменить" : "Оформить поступление"}
        </button>
      )}
      {duplicateOf && (
        <button
          type="button"
          className="admin-btn admin-btn--ghost admin-btn--sm"
          onClick={openCopy}
          onKeyDown={(e) => e.stopPropagation()}
          title="Скопировать поставку: новое поступление с тем же поставщиком, реквизитами и списком товаров"
        >
          <Copy size={13} />
          {compactCopyTrigger ? "" : " Копировать"}
        </button>
      )}

      {(open || copyOpen) && (
        <ModalPortal>
        <div className="admin-modal-overlay" data-admin="true">
          <div
            className="admin-modal wh-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="admin-modal__head">
              <h3 className="admin-modal__title">
                {copyOpen
                  ? "Копирование поставки"
                  : initialReceipt
                    ? "Редактирование поступления"
                    : "Новое поступление"}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  setCopyOpen(false);
                }}
                className="admin-modal__close"
                aria-label="Закрыть"
              >
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleSubmit}>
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
                  <label className="admin-label">Поставщик *</label>
                  <SearchCombobox
                    options={supplierOptions}
                    value={supplier}
                    onChange={(value) => selectSupplier(value)}
                    placeholder="Начните вводить название..."
                    emptyText="Такого поставщика нет — впишите нового"
                  />
                </div>
                <div className="admin-field">
                  <label className="admin-label">Ставка НДС</label>
                  <select
                    className="admin-select"
                    value={vatRate}
                    onChange={(e) => setVatRate(Number(e.target.value))}
                  >
                    {VAT_RATES.map((r) => (
                      <option key={r.value} value={r.value}>
                        {r.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="wh-counterparty-details" style={{ marginBottom: 12 }}>
                <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 8, color: "var(--adm-ink)" }}>
                  Банковские реквизиты поставщика <span style={{ color: "var(--adm-kraft)" }}>*</span>
                  <span style={{ fontWeight: 400, fontSize: 11, color: "var(--adm-ink-muted)", marginLeft: 6 }}>
                    (подставляются из карточки контрагента, нужны для выгрузки платёжки в Альфа-Банк)
                  </span>
                </div>
                <div className="wh-form-grid">
                  <div className="admin-field"><label className="admin-label">Расчётный счёт *</label><input className="admin-input" value={bankAccount} onChange={(e) => setBankAccount(e.target.value)} placeholder="40702810..." required /></div>
                  <div className="admin-field"><label className="admin-label">Банк *</label><input className="admin-input" value={bankName} onChange={(e) => setBankName(e.target.value)} placeholder="Филиал банка..." /></div>
                  <div className="admin-field"><label className="admin-label">Город банка</label><input className="admin-input" value={bankCity} onChange={(e) => setBankCity(e.target.value)} placeholder="г. Новосибирск" /></div>
                  <div className="admin-field"><label className="admin-label">БИК *</label><input className="admin-input" value={bik} onChange={(e) => setBik(e.target.value)} placeholder="045004774" /></div>
                  <div className="admin-field"><label className="admin-label">Корр. счёт</label><input className="admin-input" value={correspondentAccount} onChange={(e) => setCorrespondentAccount(e.target.value)} placeholder="30101810..." /></div>
                  <div className="admin-field"><label className="admin-label">Номер счёта</label><input className="admin-input" value={invoiceNumber} onChange={(e) => setInvoiceNumber(e.target.value)} placeholder="№ счёта от поставщика" /></div>
                  <div className="admin-field"><label className="admin-label">Дата счёта</label><input type="date" className="admin-input" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} /></div>
                </div>
              </div>

              <details className="wh-counterparty-details">
                <summary>Прочие реквизиты поставщика</summary>
                <div className="wh-form-grid">
                  <div className="admin-field"><label className="admin-label">Контактное лицо</label><input className="admin-input" value={contactName} onChange={(e) => setContactName(e.target.value)} /></div>
                  <div className="admin-field"><label className="admin-label">Телефон</label><input className="admin-input" value={phone} onChange={(e) => setPhone(e.target.value)} /></div>
                  <div className="admin-field"><label className="admin-label">Email</label><input type="text" className="admin-input" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
                  <div className="admin-field"><label className="admin-label">ИНН</label><input className="admin-input" value={inn} onChange={(e) => setInn(e.target.value)} /></div>
                  <div className="admin-field"><label className="admin-label">КПП</label><input className="admin-input" value={kpp} onChange={(e) => setKpp(e.target.value)} /></div>
                  <div className="admin-field"><label className="admin-label">Адрес</label><input className="admin-input" value={address} onChange={(e) => setAddress(e.target.value)} /></div>
                </div>
              </details>

              {/* Перевозка: «Заберём сами» — та же логика, что у макулатуры.
                  Поставка встаёт в очередь раздела «Доставки», водитель
                  забирает товар у поставщика (в путевом листе — забор груза),
                  а при завершении рейса поставка принимается на склад. */}
              <div className="deal-delivery-block">
                <div className="deal-delivery-block__head">
                  <Truck size={14} />
                  <span>Перевозка</span>
                  <label className="deal-delivery-block__toggle">
                    <input
                      type="checkbox"
                      checked={needsTransport}
                      onChange={(e) => setNeedsTransport(e.target.checked)}
                    />
                    Заберём сами
                  </label>
                </div>

                {needsTransport ? (
                  <div className="deal-delivery-block__body">
                    <div className="admin-field" style={{ maxWidth: 220 }}>
                      <label className="admin-label">Забрать не позже</label>
                      <input
                        type="date"
                        className="admin-input"
                        value={transportPlannedDate}
                        onChange={(e) => setTransportPlannedDate(e.target.value)}
                      />
                    </div>
                    <p className="deal-delivery-block__empty" style={{ marginTop: 0 }}>
                      Поставка встанет в очередь перевозок («Доставки» → «Ожидают
                      формирования»): водитель заберёт товар по адресу поставщика
                      (поле «Адрес» в реквизитах выше). При завершении рейса
                      поставка принимается на склад — фактическое количество
                      укажете там же, остаток останется в поставке.
                    </p>
                  </div>
                ) : (
                  <p className="deal-delivery-block__empty">
                    Самопривоз: поставщик привезёт товар сам. Включите, если за
                    грузом нужно отправить нашу машину.
                  </p>
                )}
              </div>

              <div className="admin-field">
                <label className="admin-label">Товары и услуги</label>
                <ProductPicker
                  products={products}
                  onPick={addItem}
                  createLabel="Новая позиция (товар или услуга)"
                />
              </div>

              <div className="admin-field" style={{ marginTop: 12 }}>
                <label className="admin-check" style={{ marginBottom: 10 }}>
                  <input type="checkbox" checked={isConsignment} onChange={(e) => setIsConsignment(e.target.checked)} />
                  Товар на реализации — отслеживать продажи и сумму по закупочной цене поставщика
                </label>
                <label className="admin-label">Оплата поставщику</label>
                <label className="admin-check" style={{ marginBottom: 8 }}>
                  <input
                    type="checkbox"
                    checked={noPayment}
                    onChange={(e) => setNoPayment(e.target.checked)}
                  />
                  Поставка без оплаты — товар добавится на склад, долг поставщику не создаётся
                </label>
                {!noPayment && (
                  <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                    {[1, 2, 3].map(count => (
                      <button
                        key={count}
                        type="button"
                        className={`admin-btn ${paymentCount === count ? 'admin-btn--primary' : 'admin-btn--ghost'}`}
                        style={{ flex: 1 }}
                        onClick={() => handleSplitCountChange(count)}
                      >
                        {count} {count === 1 ? 'платеж' : 'платежа'}
                      </button>
                    ))}
                  </div>
                )}
                {noPayment && (
                  <div className="wh-form-hint" style={{ margin: "0 0 8px" }}>
                    В банке будет создана закрывающая запись «вне баланса»: она не изменит кассу/счёт,
                    но поступление будет считаться оплаченным.
                  </div>
                )}

                {!noPayment && paymentCount > 1 && (
                  <>
                    <div className="wh-form-grid" style={{ marginTop: 8 }}>
                      {splitAmounts.map((val, idx) => (
                        <div key={idx} className="admin-field">
                          <label className="admin-label">Сумма части {idx + 1}, ₽</label>
                          <input
                            type="number"
                            className="admin-input"
                            min={0}
                            step={0.01}
                            value={val}
                            onChange={(e) => {
                              const next = [...splitAmounts];
                              next[idx] = e.target.value;
                              setSplitAmounts(next);
                              setSplitTouched(true);
                            }}
                          />
                        </div>
                      ))}
                    </div>
                    <div className="wh-form-hint" style={{ margin: "6px 0 0" }}>
                      Сумма частей:{" "}
                      <strong>
                        {fmt(
                          splitAmounts.reduce(
                            (s, v) => s + (Number(v) || 0),
                            0
                          )
                        )}{" "}
                        ₽
                      </strong>{" "}
                      из {fmt(total)} ₽
                      {Math.abs(
                        splitAmounts.reduce((s, v) => s + (Number(v) || 0), 0) -
                          total
                      ) > 0.009 && " — не сходится с итогом!"}
                    </div>
                  </>
                )}
              </div>

              <div className="admin-field" style={{ marginTop: 12 }}>
                <label className="admin-label">Заказать под клиента (привязка к заказу)</label>
                {newDeals.length === 0 ? (
                  <div className="wh-deal-pick__empty">Нет активных заказов</div>
                ) : (
                  <SearchMultiSelect
                    options={dealOptions}
                    selectedIds={selectedDeals}
                    onToggle={toggleDeal}
                    placeholder="Поиск заказа по номеру, клиенту или товару…"
                    emptyText="Заказы не найдены"
                  />
                )}
              </div>

              {!noPayment && (
                <div className="admin-field" style={{ marginTop: 12 }}>
                  <label className="admin-label">Привязать существующую оплату</label>
                  {availablePayments.length === 0 ? (
                    <div className="wh-deal-pick__empty">Нет свободных платежей для этого поставщика</div>
                  ) : (
                    <SearchMultiSelect
                      options={paymentOptions}
                      selectedIds={selectedPayments}
                      onToggle={togglePayment}
                      placeholder="Поиск платежа по номеру или сумме…"
                      emptyText="Платежи не найдены"
                    />
                  )}
                </div>
              )}

              {items.length > 0 && (
                <div className="wh-items wh-items--receipt">
                  <div className="wh-item-row wh-item-row--head">
                    <span>Товар</span>
                    <span>Кол-во</span>
                    <span>Сумма партии, ₽</span>
                    <span />
                  </div>
                  {items.map((it) => {
                    const qty = Number(it.quantity) || 0;
                    const sum = Number(it.lineTotal) || 0;
                    const unit = qty > 0 ? sum / qty : 0;
                    return (
                      <div key={it.productId} className="wh-item-row">
                        <span className="wh-item-row__name">
                          {it.name}
                          {it.sku && (
                            <span className="wh-item-row__sku">{it.sku}</span>
                          )}
                          {it.isService && (
                            <span
                              className="admin-badge"
                              style={{
                                marginLeft: 6,
                                fontSize: 10,
                                padding: "0 4px",
                                background: "rgba(16,122,87,0.12)",
                                border: "1px solid rgba(16,122,87,0.28)",
                              }}
                              title="Позиция-услуга: на склад ничего не приходует и не списывает"
                            >
                              услуга
                            </span>
                          )}
                          {qty > 0 && sum > 0 && (
                            <span className="wh-item-row__hint">
                              = {unit.toLocaleString("ru-RU", {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              })}{" "}
                              ₽/шт
                            </span>
                          )}
                        </span>
                        <input
                          type="number"
                          className="admin-input"
                          min={1}
                          step={1}
                          value={it.quantity}
                          onChange={(e) => {
                            const nextQty =
                              e.target.value === ""
                                ? ""
                                : Number(e.target.value);
                            const oldQty = Number(it.quantity) || 0;
                            const oldTotal = Number(it.lineTotal) || 0;
                            const unitPrice = oldQty > 0 ? oldTotal / oldQty : 0;
                            setItem(it.productId, {
                              quantity: nextQty,
                              ...(nextQty !== "" && unitPrice > 0
                                ? { lineTotal: unitPrice * nextQty }
                                : {}),
                            });
                          }}
                        />
                        <input
                          type="number"
                          className="admin-input"
                          min={0}
                          step={0.01}
                          value={it.lineTotal}
                          onChange={(e) =>
                            setItem(it.productId, {
                              lineTotal:
                                e.target.value === ""
                                  ? ""
                                  : Number(e.target.value),
                            })
                          }
                        />
                        <button
                          type="button"
                          className="wh-item-row__del"
                          onClick={() => removeItem(it.productId)}
                          aria-label="Убрать позицию"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="admin-field">
                <label className="admin-label">Комментарий</label>
                <input
                  type="text"
                  className="admin-input"
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  placeholder="Необязательно"
                />
              </div>

              {error && <div className="wh-form-error">{error}</div>}

              <div className="wh-form-footer">
                <div className="wh-form-total">
                  Итого (с НДС): <strong>{fmt(total)} ₽</strong>
                  <span className="wh-form-vat">
                    в т.ч. НДС {vatRate > 0 ? `${vatRate}%` : "0%"} — {fmt(includedVat(total, vatRate))} ₽
                  </span>
                </div>
                <div className="admin-form-actions">
                  <button
                    type="button"
                    className="admin-btn admin-btn--ghost"
                    onClick={() => {
                      setOpen(false);
                      setCopyOpen(false);
                    }}
                    disabled={saving}
                  >
                    Отмена
                  </button>
                  <button
                    type="submit"
                    className="admin-btn admin-btn--primary"
                    disabled={saving || items.length === 0}
                  >
                    {saving && <Loader2 size={14} className="animate-spin" />}
                    {copyOpen
                      ? "Создать копию поставки"
                      : initialReceipt
                        ? "Сохранить изменения"
                        : "Сохранить поступление"}
                  </button>
                </div>
              </div>
              <p className="wh-form-hint">
                Вводите сумму за всю партию позиции, как в счёте поставщика
                (с НДС). Поступление сначала сохранится без изменения склада.
                Оплатите связанный счёт в банке, затем вручную проведите
                поступление в списке.
              </p>
            </form>
          </div>
        </div>
        </ModalPortal>
      )}
    </>
  );
}

/**
 * Карточка поступления: компактный свёрнутый вид (основная информация) +
 * раскрытие по клику до полных деталей и действий.
 */
export function ReceiptCard({
  receipt: r,
  paidAmount,
  products,
  counterparties,
  deals,
  payments,
}: {
  receipt: WarehouseReceipt;
  paidAmount: number;
  products: PickerProduct[];
  counterparties: CounterpartyOption[];
  deals: any[];
  payments: BankPayment[];
}) {
  const [expanded, setExpanded] = useState(false);
  const receivedByProduct = receivedQtyMap(r);
  // Заказ и приём считаем по товарам (а не по строкам): одна позиция может
  // лежать в документе несколькими строками.
  const orderedByProduct = new Map<string, number>();
  for (const item of r.items) {
    const productId = String(item.productId || "");
    if (!productId) continue;
    orderedByProduct.set(
      productId,
      (orderedByProduct.get(productId) || 0) + Math.max(0, Number(item.quantity) || 0)
    );
  }
  const orderedQty = [...orderedByProduct.values()].reduce((sum, qty) => sum + qty, 0);
  // Фактически принятое не урезаем по заказанному: при перепоставке
  // (приехало больше, чем заказано) карточка должна показывать излишек.
  const receivedQty = [...orderedByProduct.keys()].reduce(
    (sum, productId) => sum + Math.max(0, receivedByProduct.get(productId) || 0),
    0
  );
  const overQty = [...orderedByProduct].reduce(
    (sum, [productId, ordered]) =>
      sum + Math.max(0, (receivedByProduct.get(productId) || 0) - ordered),
    0
  );
  const shortageQty = [...orderedByProduct].reduce(
    (sum, [productId, ordered]) =>
      sum + Math.max(0, ordered - (receivedByProduct.get(productId) || 0)),
    0
  );
  const hasReceived = receivedQty > 0.0009;
  const isArchived = isReceiptArchived(r);
  const isPartiallyReceived = hasReceived && !isArchived;
  const hasNoPayment = payments.some(
    (p) =>
      p.direction === "outgoing" &&
      p.isPaid &&
      p.excludeFromBalance &&
      (p.receiptIds || []).includes(r.id)
  );
  const isFullyPaid = r.total <= 0 || paidAmount >= r.total;
  const hasDebt = r.status === "posted" && !isFullyPaid;

  return (
    <div id={`receipt-${r.id}`} className="admin-order">
      {/* Шапка — div[role=button]: внутри неё живёт ещё одна кнопка
          («Заберём сами»), а вложенные <button> недопустимы. */}
      <div
        className="receipt-head"
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setExpanded((v) => !v);
          }
        }}
      >
        <span className="admin-order__id">ПО-{r.number}</span>
        {r.invoiceNumber && (
          <span className="admin-badge admin-badge--muted" title="Номер счёта поставщика">
            Счёт № {r.invoiceNumber}
          </span>
        )}
        <span
          className={`admin-badge ${
            isArchived
              ? "admin-badge--green"
              : isPartiallyReceived
                ? "admin-badge--blue"
                : "admin-badge--amber"
          }`}
        >
          {r.status === "posted"
            ? "Принято полностью"
            : r.transportFinishedAt
              ? "Завершено с недопоставкой"
              : isPartiallyReceived
              ? "Принято частично"
              : "Не принято"}
        </span>
        {hasReceived && (
          <span className="admin-badge admin-badge--indigo">
            {fmt(receivedQty)} из {fmt(orderedQty)} шт.
          </span>
        )}
        {overQty > 0.0009 && (
          <span
            className="admin-badge admin-badge--green"
            title="Принято больше заказанного: стоимость излишка рассчитана по закупочной цене и отражена во вкладке «Долги»"
          >
            Сверх заказа +{fmt(overQty)}
          </span>
        )}
        {hasNoPayment ? (
          <span className="admin-badge admin-badge--blue">Без оплаты</span>
        ) : isFullyPaid ? (
          <span className="admin-badge admin-badge--green">Оплачен</span>
        ) : paidAmount > 0 ? (
          <span className="admin-badge admin-badge--blue">
            Оплачено {fmt(paidAmount)} из {fmt(r.total)} ₽
          </span>
        ) : (
          <span className="admin-badge admin-badge--amber">Не оплачен</span>
        )}
        {hasDebt && (
          <span className="admin-badge admin-badge--red">
            <AlertTriangle size={10} /> Долг
          </span>
        )}
        <span className="receipt-head__supplier">{r.supplier || "—"}</span>
        <span className="receipt-head__date">{fmtDate(r.date)}</span>
        <span className="receipt-head__total">{fmt(r.total)} ₽</span>
        {/* Кнопка «Заберём сами» — как «В перевозку» в макулатуре:
            поставка встаёт в очередь раздела «Доставки». */}
        {!isArchived && <ReceiptTransportToggle receipt={r} />}
        <span onClick={(e) => e.stopPropagation()}>
          <ReceiptForm
            products={products}
            counterparties={counterparties}
            deals={deals}
            payments={payments}
            hidePrimaryTrigger
            compactCopyTrigger
            duplicateOf={{
              id: r.id,
              date: r.date,
              supplier: r.supplier,
              phone: r.phone ?? null,
              email: r.email ?? null,
              inn: r.inn ?? null,
              kpp: r.kpp ?? null,
              address: r.address ?? null,
              contactName: r.contactName ?? null,
              comment: r.comment ?? null,
              bankAccount: r.bankAccount ?? null,
              bankName: r.bankName ?? null,
              bankCity: r.bankCity ?? null,
              bik: r.bik ?? null,
              correspondentAccount: r.correspondentAccount ?? null,
              invoiceNumber: r.invoiceNumber ?? null,
              invoiceDate: r.invoiceDate ?? null,
              items: r.items.map((item) => ({
                productId: item.productId,
                name: item.name,
                sku: item.sku ?? null,
                quantity: item.quantity,
                lineTotal: item.lineTotal,
              })),
              vatRate: r.vatRate,
              isConsignment: r.isConsignment,
              needsTransport: r.needsTransport,
              transportPlannedDate: r.transportPlannedDate,
            }}
          />
        </span>
        <span className="receipt-head__chevron">
          {expanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </span>
      </div>

      {expanded && (
        <div className="admin-order__row" style={{ paddingTop: 14 }}>
          <div className="admin-order__main">
            <div className="admin-order__grid">
              <div className="admin-order__meta">
                <span className="admin-order__meta-label wh-meta-label">
                  Поставщик:
                </span>
                <span className="admin-order__meta-val">{r.supplier || "—"}</span>
              </div>
              {r.inn && (
                <div className="admin-order__meta">
                  <span className="admin-order__meta-label wh-meta-label">ИНН:</span>
                  <span className="admin-order__meta-val">
                    {r.inn}
                    {r.kpp ? ` · КПП ${r.kpp}` : ""}
                  </span>
                </div>
              )}
              {(r.invoiceNumber || r.invoiceDate) && (
                <div className="admin-order__meta">
                  <span className="admin-order__meta-label wh-meta-label">Счёт:</span>
                  <span className="admin-order__meta-val">
                    {r.invoiceNumber ? `№ ${r.invoiceNumber}` : "без номера"}
                    {r.invoiceDate ? ` от ${fmtDate(r.invoiceDate)}` : ""}
                  </span>
                </div>
              )}
            </div>

            <div className="admin-order__items">
              <div className="admin-order__items-title">Товары (с НДС)</div>
              {r.items.map((it, idx) => {
                // Фактическое принятое количество, включая оплачиваемый излишек.
                const received = Math.max(0, receivedByProduct.get(it.productId) || 0);
                const remaining = Math.max(0, (Number(it.quantity) || 0) - received);
                const over = Math.max(0, received - (Number(it.quantity) || 0));
                return (
                  <div key={idx} className="admin-order__item">
                    <Link
                      href={`/${CLIENT_ADMIN_PATH}/products/${it.productId}`}
                      prefetch={false}
                      style={{ color: "inherit", fontWeight: 650 }}
                    >
                      {it.name}
                      <span className="wh-item-unit">{fmt(it.price)} ₽/шт</span>
                    </Link>
                    <span className="receipt-qty-progress">
                      <span>заказано <b>{fmt(it.quantity)}</b></span>
                      <span className="receipt-qty-progress__received">принято <b>{fmt(received)}</b></span>
                      {remaining > 0.0009 && (
                        <span className="receipt-qty-progress__remaining">{r.transportFinishedAt ? "недопоставка" : "осталось"} <b>{fmt(remaining)}</b></span>
                      )}
                      {over > 0.0009 && (
                        <span
                          className="receipt-qty-progress__over"
                          title="За излишек рассчитан долг поставщику по закупочной цене"
                        >
                          сверх <b>+{fmt(over)}</b>
                        </span>
                      )}
                    </span>
                    <span className="admin-order__item-sum">{fmt(it.lineTotal)} ₽</span>
                  </div>
                );
              })}
              <div className="admin-order__total">
                <span>
                  Итого (с НДС)
                  <small className="wh-vat-note">
                    НДС {r.vatRate}%: {fmt(r.vatAmount)} ₽
                  </small>
                </span>
                <span>{fmt(r.total)} ₽</span>
              </div>
              {r.linkedDealNumbers && r.linkedDealNumbers.length > 0 && (
                <div
                  style={{
                    marginTop: 10,
                    borderTop: "1px dashed var(--adm-border)",
                    paddingTop: 8,
                  }}
                >
                  <div
                    style={{
                      fontSize: 10,
                      fontWeight: 700,
                      color: "var(--adm-sand)",
                      textTransform: "uppercase",
                      marginBottom: 4,
                    }}
                  >
                    Под заказ для:
                  </div>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {r.linkedDealNumbers.map((n, idx) => (
                      <Link
                        key={n}
                        className="admin-badge admin-badge--blue"
                        href={`/${CLIENT_ADMIN_PATH}/warehouse?tab=deals&deal=${r.linkedDealIds?.[idx] || ""}`}
                        prefetch={false}
                        style={{ textDecoration: "none" }}
                      >
                        ЗК-{n}
                      </Link>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {r.comment && (
              <div className="admin-order__comment">
                <strong>Комментарий</strong>
                {r.comment}
              </div>
            )}
          </div>

          <div className="admin-order__side">
            <ReceiptForm
              products={products}
              counterparties={counterparties}
              deals={deals}
              payments={payments}
              hidePrimaryTrigger={hasReceived}
              initialReceipt={
                !hasReceived
                  ? {
                      id: r.id,
                      date: r.date,
                      supplier: r.supplier,
                      phone: r.phone ?? null,
                      email: r.email ?? null,
                      inn: r.inn ?? null,
                      kpp: r.kpp ?? null,
                      address: r.address ?? null,
                      contactName: r.contactName ?? null,
                      comment: r.comment ?? null,
                      bankAccount: r.bankAccount ?? null,
                      bankName: r.bankName ?? null,
                      bankCity: r.bankCity ?? null,
                      bik: r.bik ?? null,
                      correspondentAccount: r.correspondentAccount ?? null,
                      invoiceNumber: r.invoiceNumber ?? null,
                      invoiceDate: r.invoiceDate ?? null,
                      items: r.items.map((item) => ({
                        productId: item.productId,
                        name: item.name,
                        sku: item.sku ?? null,
                        quantity: item.quantity,
                        lineTotal: item.lineTotal,
                      })),
                      vatRate: r.vatRate,
                      isConsignment: r.isConsignment,
                      needsTransport: r.needsTransport,
                      transportPlannedDate: r.transportPlannedDate,
                      linkedDealIds: r.linkedDealIds,
                    }
                  : undefined
              }
              duplicateOf={{
                id: r.id,
                date: r.date,
                supplier: r.supplier,
                phone: r.phone ?? null,
                email: r.email ?? null,
                inn: r.inn ?? null,
                kpp: r.kpp ?? null,
                address: r.address ?? null,
                contactName: r.contactName ?? null,
                comment: r.comment ?? null,
                bankAccount: r.bankAccount ?? null,
                bankName: r.bankName ?? null,
                bankCity: r.bankCity ?? null,
                bik: r.bik ?? null,
                correspondentAccount: r.correspondentAccount ?? null,
                invoiceNumber: r.invoiceNumber ?? null,
                invoiceDate: r.invoiceDate ?? null,
                items: r.items.map((item) => ({
                  productId: item.productId,
                  name: item.name,
                  sku: item.sku ?? null,
                  quantity: item.quantity,
                  lineTotal: item.lineTotal,
                })),
                vatRate: r.vatRate,
                isConsignment: r.isConsignment,
                needsTransport: r.needsTransport,
                transportPlannedDate: r.transportPlannedDate,
              }}
            />
            {hasReceived && <ReceiptInvoiceButton receipt={r} />}
            {/* «Принять ещё» позволяет внести фактический излишек; он попадёт в долги. */}
            <ReceiptPostButton receipt={r} paidEnough={isFullyPaid} />
            {hasReceived && shortageQty > 0.0009 && !r.transportFinishedAt && (
              <ReceiptFinishTransportButton receipt={r} shortageQty={shortageQty} />
            )}
            {r.transportFinishedAt && (
              <div className="receipt-transport-finished">
                <CheckCircle size={13} /> Перевозка завершена
              </div>
            )}
            {hasReceived && <ReceiptCancelButton receiptId={r.id} partial={r.status !== "posted"} />}
            {!hasReceived && <ReceiptDeleteButton receiptId={r.id} />}
          </div>
        </div>
      )}
    </div>
  );
}

/** Отдельная вкладка «Долги» внутри раздела «Поставки». */
export function ReceiptDebts({ receipts }: { receipts: WarehouseReceipt[] }) {
  const router = useRouter();
  const debts = useMemo(() => buildReceiptDebtRows(receipts), [receipts]);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [error, setError] = useState("");
  const supplierOwes = debts.filter((debt) => debt.direction === "supplier_owes");
  const weOwe = debts.filter((debt) => debt.direction === "we_owe");
  const supplierOwesTotal = roundKopeck(supplierOwes.reduce((sum, debt) => sum + debt.amount, 0));
  const weOweTotal = roundKopeck(weOwe.reduce((sum, debt) => sum + debt.amount, 0));

  async function markPaid(debt: ReceiptDebtRow) {
    if (
      !confirm(
        `Подтвердите оплату долга ${fmt(debt.amount)} ₽ за ${fmt(debt.quantity)} шт. по ПО-${debt.receiptNumber}. После подтверждения эта сумма исчезнет из открытых долгов.`
      )
    ) return;

    setSavingKey(debt.key);
    setError("");
    try {
      const response = await fetch(`/api/admin/warehouse/receipts/${debt.receiptId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "mark-overdelivery-paid", productId: debt.productId }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Не удалось отметить долг оплаченным");
      router.refresh();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Ошибка сети");
    } finally {
      setSavingKey(null);
    }
  }

  return (
    <div className="receipt-debts">
      <div className="receipt-debt-summary">
        <div className="receipt-debt-summary__item receipt-debt-summary__item--incoming">
          <span>Поставщики должны вам</span>
          <strong>{fmt(supplierOwesTotal)} ₽</strong>
          <small>{supplierOwes.length} позиций с недопоставкой</small>
        </div>
        <div className="receipt-debt-summary__item receipt-debt-summary__item--outgoing">
          <span>Вы должны поставщикам</span>
          <strong>{fmt(weOweTotal)} ₽</strong>
          <small>{weOwe.length} неоплаченных излишков</small>
        </div>
      </div>

      {error && <div className="wh-form-error">{error}</div>}
      <div className="admin-card receipt-debt-list">
        <div className="admin-card__head">
          <div>
            <h3 className="admin-card__title">Открытые долги по поставкам</h3>
            <p className="admin-sub" style={{ margin: "4px 0 0" }}>
              Недостача фиксируется после завершения перевозки. Излишек считается долгом сразу по закупочной цене.
            </p>
          </div>
        </div>
        {debts.length === 0 ? (
          <div className="admin-empty">
            <div className="admin-empty__icon"><CheckCircle size={34} /></div>
            <p>Открытых долгов по поставкам нет</p>
          </div>
        ) : (
          <div className="receipt-debt-list__rows">
            {debts.map((debt) => {
              const supplierOwesUs = debt.direction === "supplier_owes";
              return (
                <article className="receipt-debt-row" key={debt.key}>
                  <div className="receipt-debt-row__main">
                    <div className="receipt-debt-row__top">
                      <Link
                        href={`/${CLIENT_ADMIN_PATH}/warehouse?tab=receipts&receipt=${debt.receiptId}`}
                        prefetch={false}
                        className="receipt-debt-row__receipt"
                      >
                        ПО-{debt.receiptNumber} · {fmtDate(debt.receiptDate)}
                      </Link>
                      <span className={`admin-badge ${supplierOwesUs ? "admin-badge--blue" : "admin-badge--amber"}`}>
                        {supplierOwesUs ? "Поставщик должен вам" : "Вы должны поставщику"}
                      </span>
                    </div>
                    <strong className="receipt-debt-row__supplier">{debt.supplierName}</strong>
                    <span className="receipt-debt-row__product">{debt.productName}</span>
                    <span className="receipt-debt-row__calculation">
                      {fmt(debt.quantity)} шт. × {fmt(debt.unitPrice)} ₽/шт.
                    </span>
                  </div>
                  <div className="receipt-debt-row__amount">
                    <strong>{fmt(debt.amount)} ₽</strong>
                    <small>{supplierOwesUs ? "сумма недопоставки" : "к оплате за излишек"}</small>
                    {!supplierOwesUs && (
                      <button
                        type="button"
                        className="admin-btn admin-btn--primary admin-btn--sm"
                        onClick={() => markPaid(debt)}
                        disabled={savingKey === debt.key}
                      >
                        {savingKey === debt.key ? <Loader2 size={13} className="animate-spin" /> : <CheckCircle size={13} />}
                        Оплачено
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/** Закрыть перевозку по недопоставке и создать задолженность поставщика. */
function ReceiptFinishTransportButton({
  receipt,
  shortageQty,
}: {
  receipt: WarehouseReceipt;
  shortageQty: number;
}) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function finish() {
    if (
      !confirm(
        `Завершить перевозку ПО-${receipt.number}? Недопоставка ${fmt(shortageQty)} шт. будет записана как долг поставщика во вкладке «Поставки → Долги».`
      )
    ) return;

    setSaving(true);
    setError("");
    try {
      const response = await fetch(`/api/admin/warehouse/receipts/${receipt.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "finish-transport" }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Не удалось завершить перевозку");
      router.refresh();
    } catch (finishError) {
      setError(finishError instanceof Error ? finishError.message : "Ошибка сети");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="receipt-finish-transport">
      <button
        type="button"
        className="admin-status__btn admin-status__btn--outline"
        onClick={finish}
        disabled={saving}
        title="Завершить перевозку и зафиксировать недопоставку как долг поставщика"
      >
        {saving ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle size={14} />}
        Завершить перевозку
      </button>
      <span>Недостача {fmt(shortageQty)} шт. попадёт в долги поставщика.</span>
      {error && <span className="receipt-finish-transport__error">{error}</span>}
    </div>
  );
}

/**
 * Пометка «Заберём сами» прямо в карточке поставки: поставка встаёт
 * в очередь раздела «Доставки» (в путевом листе — «забор груза»), а при
 * завершении рейса принимается на склад. Работает и для частично
 * принятой поставки, где обычное редактирование запрещено.
 */
function ReceiptTransportToggle({ receipt }: { receipt: WarehouseReceipt }) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const on = Boolean(receipt.needsTransport);

  async function toggle(event: React.MouseEvent) {
    // Клик по кнопке не должен сворачивать/раскрывать карточку.
    event.stopPropagation();
    if (!on && !String(receipt.address || "").trim()) {
      alert(
        "Укажите адрес забора в карточке поставки (реквизиты поставщика) — без него водитель не знает, куда ехать."
      );
      return;
    }
    setSaving(true);
    try {
      const res = await fetch(`/api/admin/warehouse/receipts/${receipt.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "transport", needsTransport: !on }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Не удалось обновить перевозку");
      router.refresh();
    } catch (e) {
      alert(e instanceof Error ? e.message : "Ошибка сети");
    }
    setSaving(false);
  }

  return (
    <button
      type="button"
      className={on ? "admin-badge admin-badge--blue" : "admin-btn admin-btn--ghost admin-btn--sm"}
      style={on ? { border: 0, cursor: "pointer" } : undefined}
      onClick={toggle}
      disabled={saving}
      title={
        on
          ? "В очереди перевозок (забор груза). Нажмите, чтобы снять."
          : "Забрать товар нашим транспортом — поставка попадёт в «Доставки»"
      }
    >
      {saving ? (
        <Loader2 size={11} className="animate-spin" />
      ) : (
        <Truck size={on ? 11 : 13} style={on ? { verticalAlign: "-1px", marginRight: 3 } : undefined} />
      )}{" "}
      {on
        ? `Забор${receipt.transportPlannedDate ? ` · ${fmtDate(receipt.transportPlannedDate)}` : ""}`
        : "Заберём сами"}
    </button>
  );
}

export function ReceiptPostButton({
  receipt,
  paidEnough,
}: {
  receipt: WarehouseReceipt;
  paidEnough: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  // Закрытие только крестиком и Escape: клик по подложке не закрывает —
  // иначе выделение текста с отпусканием мыши за окном закрывало окно.
  useEscapeClose(() => setOpen(false), open && !saving);
  const received = receivedQtyMap(receipt);
  // Позиции поставки к приёмке. Строки не урезаются по остатку и остаются
  // доступны после полного приёма, чтобы внести реальный излишек.
  const postRows = (() => {
    const map = new Map<
      string,
      { productId: string; name: string; ordered: number; received: number; remaining: number; lineTotal: number; unitPrice: number }
    >();
    for (const item of receipt.items) {
      const productId = String(item.productId || "");
      if (!productId) continue;
      const quantity = Math.max(0, Number(item.quantity) || 0);
      const lineTotal = Math.max(0, Number(item.lineTotal) || quantity * (Number(item.price) || 0));
      const row =
        map.get(productId) ||
        { productId, name: item.name, ordered: 0, received: 0, remaining: 0, lineTotal: 0, unitPrice: 0 };
      row.ordered += quantity;
      row.lineTotal += lineTotal;
      map.set(productId, row);
    }
    for (const row of map.values()) {
      row.received = Math.max(0, received.get(row.productId) || 0);
      row.remaining = Math.max(0, row.ordered - row.received);
      row.unitPrice = row.ordered > 0 ? row.lineTotal / row.ordered : 0;
    }
    return [...map.values()];
  })();
  const hasReceived = [...received.values()].some((quantity) => quantity > 0.0009);
  // Поставка уже закрыта — кнопка работает как «Принять ещё» (излишек).
  const isPosted = receipt.status === "posted";
  const qtyOf = (productId: string) =>
    Math.max(0, Math.round((Number(quantities[productId]) || 0) * 1000) / 1000);
  const overTotal = roundKopeck(
    postRows.reduce(
      (sum, row) => sum + Math.max(0, qtyOf(row.productId) - row.remaining),
      0
    )
  );
  const overDebtTotal = roundKopeck(
    postRows.reduce(
      (sum, row) =>
        sum + Math.max(0, qtyOf(row.productId) - row.remaining) * row.unitPrice,
      0
    )
  );

  function showPostModal() {
    if (
      !paidEnough &&
      !confirm(
        "Поступление еще не оплачено в банке. Принять фактически приехавший товар без подтверждения оплаты?"
      )
    ) {
      return;
    }
    setQuantities(
      Object.fromEntries(
        postRows.map((row) => [row.productId, isPosted ? 0 : row.remaining])
      )
    );
    setError("");
    setOpen(true);
  }

  async function post() {
    const items = postRows
      .map((row) => ({ productId: row.productId, quantity: qtyOf(row.productId) }))
      .filter((item) => item.quantity > 0.0009);
    if (items.length === 0) {
      setError(
        isPosted
          ? "Укажите, сколько приехало сверх заказа"
          : "Укажите количество, которое фактически приехало"
      );
      return;
    }
    if (
      overTotal > 0.0009 &&
      !confirm(
        `Принять на ${fmt(overTotal)} шт. больше заказанного?\n\nЗа излишек появится долг поставщику ${fmt(overDebtTotal)} ₽ по закупочной цене. Его можно отметить оплаченным во вкладке «Поставки → Долги».`
      )
    ) {
      return;
    }

    setSaving(true);
    setError("");
    try {
      const response = await fetch(`/api/admin/warehouse/receipts/${receipt.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        // allowOverdelivery — ручная приёмка, можно принять больше заказа;
        // за излишек будет рассчитан отдельный долг поставщику.
        body: JSON.stringify({
          action: "post",
          items,
          allowOverdelivery: true,
          acceptExtra: isPosted,
        }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Не удалось принять поставку");
      setOpen(false);
      router.refresh();
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "Ошибка сети");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className={`admin-status__btn ${
          !isPosted && paidEnough
            ? "admin-status__btn--primary"
            : "admin-status__btn--outline"
        }`}
        onClick={showPostModal}
        disabled={saving || postRows.length === 0}
        title={
          isPosted
            ? "Принять излишек; стоимость попадёт в долги поставщику"
            : paidEnough
              ? "Указать фактически приехавшее количество (можно больше заказанного)"
              : "Товар будет зачислен, но останется долг перед поставщиком"
        }
      >
        {saving ? (
          <Loader2 size={14} className="animate-spin" />
        ) : (
          <CheckCircle size={14} />
        )}
        {isPosted
          ? "Принять ещё"
          : hasReceived
            ? "Принять остаток"
            : paidEnough
              ? "Принять на склад"
              : "Принять без оплаты"}
      </button>

      {open && (
        <ModalPortal>
          <div className="admin-modal-overlay" data-admin="true">
            <div
              className="admin-modal receipt-post-modal"
              style={{ maxWidth: 680 }}
              onClick={(event) => event.stopPropagation()}
            >
              <div className="admin-modal__head">
                <div>
                  <h3 className="admin-modal__title">
                    {isPosted ? `Излишек по ПО-${receipt.number}` : `Приёмка ПО-${receipt.number}`}
                  </h3>
                  <p className="admin-modal__desc" style={{ margin: "4px 0 0" }}>
                    {isPosted
                      ? "Поставка уже принята. Укажите, сколько приехало сверх заказа — за излишек появится долг поставщику по закупочной цене."
                      : "Укажите, сколько фактически приехало сейчас. Можно принять больше заказа: сумма излишка станет долгом поставщику. Неполученный остаток останется в активных поставках, пока перевозка не завершена."}
                  </p>
                </div>
                <button type="button" className="admin-modal__close" onClick={() => setOpen(false)} disabled={saving} aria-label="Закрыть">
                  <X size={16} />
                </button>
              </div>

              <div className="receipt-post-list">
                <div className="receipt-post-row receipt-post-row--head">
                  <span>Товар</span>
                  <span>Заказано</span>
                  <span>Уже принято</span>
                  <span>Приехало сейчас</span>
                  <span>Останется</span>
                </div>
                {postRows.map((row) => {
                  const now = qtyOf(row.productId);
                  const over = Math.max(0, now - row.remaining);
                  const isOver = over > 0.0009;
                  return (
                    <div key={row.productId} className="receipt-post-row">
                      <strong>{row.name}</strong>
                      <span>{fmt(row.ordered)}</span>
                      <span>{fmt(row.received)}</span>
                      <input
                        type="number"
                        className={`admin-input${isOver ? " receipt-post-input--over" : ""}`}
                        min={0}
                        step={0.001}
                        title={
                          isPosted
                            ? "Количество сверх заказа — появится долг поставщику"
                            : `Фактически приехало. Остаток к приёмке ${fmt(row.remaining)}; сверх него возникнет долг по закупочной цене`
                        }
                        value={quantities[row.productId] ?? (isPosted ? 0 : row.remaining)}
                        onChange={(event) =>
                          setQuantities((previous) => ({
                            ...previous,
                            [row.productId]: Math.max(0, Number(event.target.value) || 0),
                          }))
                        }
                      />
                      <b className={isOver ? "receipt-post-over" : undefined}>
                        {isOver ? `+${fmt(Math.round(over * 1000) / 1000)} сверх` : fmt(Math.max(0, row.remaining - now))}
                      </b>
                    </div>
                  );
                })}
              </div>

              {overTotal > 0.0009 && (
                <div className="receipt-post-note">
                  <AlertTriangle size={12} />
                  <span>
                    Перепоставка <b>+{fmt(overTotal)}</b> сверх заказа. Долг поставщику —
                    <b> {fmt(overDebtTotal)} ₽</b> по закупочной цене; после оплаты его можно убрать из вкладки «Долги».
                  </span>
                </div>
              )}

              {error && <div className="wh-form-error" style={{ marginTop: 12 }}>{error}</div>}

              <div className="admin-modal__actions" style={{ marginTop: 16 }}>
                <button type="button" className="admin-btn admin-btn--ghost" onClick={() => setOpen(false)} disabled={saving}>
                  Отмена
                </button>
                <button type="button" className="admin-btn admin-btn--primary" onClick={post} disabled={saving}>
                  {saving ? <Loader2 size={14} className="animate-spin" /> : <Truck size={14} />}
                  {isPosted ? "Поставить излишек на склад" : "Принять указанное"}
                </button>
              </div>
            </div>
          </div>
        </ModalPortal>
      )}
    </>
  );
}

export function ReceiptCancelButton({
  receiptId,
  partial = false,
}: {
  receiptId: string;
  partial?: boolean;
}) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);

  async function cancel() {
    if (
      !confirm(
        partial
          ? "Отменить всю частичную приёмку? Уже принятые количества будут вычтены со склада."
          : "Вернуть поступление в черновики? Остатки на складе будут уменьшены."
      )
    )
      return;
    setSaving(true);
    const response = await fetch(`/api/admin/warehouse/receipts/${receiptId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "cancel" }),
    });
    const body = await response.json().catch(() => ({}));
    if (response.ok) router.refresh();
    else alert(body.error || "Не удалось отменить проведение");
    setSaving(false);
  }

  return (
    <button
      type="button"
      className="admin-status__btn admin-status__btn--outline-red"
      onClick={cancel}
      disabled={saving}
      title={partial ? "Отменить частичную приёмку" : "Вернуть в черновик (списать со склада)"}
    >
      {saving ? (
        <Loader2 size={14} className="animate-spin" />
      ) : (
        <X size={14} />
      )}
      {partial ? "Отменить приёмку" : "Отменить приход"}
    </button>
  );
}

/**
 * Быстрое редактирование номера/даты счёта (и реквизитов поставщика) для уже
 * принятой или частично принятой поставки — без отмены прихода на склад.
 */
function ReceiptInvoiceButton({ receipt }: { receipt: WarehouseReceipt }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [invoiceNumber, setInvoiceNumber] = useState(receipt.invoiceNumber || "");
  const [invoiceDate, setInvoiceDate] = useState(receipt.invoiceDate || "");
  const [bankAccount, setBankAccount] = useState(receipt.bankAccount || "");
  const [bankName, setBankName] = useState(receipt.bankName || "");
  const [bankCity, setBankCity] = useState(receipt.bankCity || "");
  const [bik, setBik] = useState(receipt.bik || "");
  const [correspondentAccount, setCorrespondentAccount] = useState(
    receipt.correspondentAccount || ""
  );
  const [inn, setInn] = useState(receipt.inn || "");
  const [kpp, setKpp] = useState(receipt.kpp || "");

  useEscapeClose(() => setOpen(false), open);

  function openModal() {
    setInvoiceNumber(receipt.invoiceNumber || "");
    setInvoiceDate(receipt.invoiceDate || "");
    setBankAccount(receipt.bankAccount || "");
    setBankName(receipt.bankName || "");
    setBankCity(receipt.bankCity || "");
    setBik(receipt.bik || "");
    setCorrespondentAccount(receipt.correspondentAccount || "");
    setInn(receipt.inn || "");
    setKpp(receipt.kpp || "");
    setError("");
    setOpen(true);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError("");
    try {
      const res = await fetch(`/api/admin/warehouse/receipts/${receipt.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "invoice",
          invoiceNumber: invoiceNumber.trim() || null,
          invoiceDate: invoiceDate || null,
          bankAccount: bankAccount.trim() || null,
          bankName: bankName.trim() || null,
          bankCity: bankCity.trim() || null,
          bik: bik.trim() || null,
          correspondentAccount: correspondentAccount.trim() || null,
          inn: inn.trim() || null,
          kpp: kpp.trim() || null,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(body.error || "Не удалось сохранить номер счёта");
        setSaving(false);
        return;
      }
      setOpen(false);
      router.refresh();
    } catch {
      setError("Ошибка сети");
    }
    setSaving(false);
  }

  return (
    <>
      <button
        type="button"
        className="admin-btn admin-btn--ghost admin-btn--sm"
        onClick={openModal}
        title="Указать или изменить номер счёта и банковские реквизиты поставщика"
      >
        <Edit2 size={14} />
        {receipt.invoiceNumber ? "Счёт / реквизиты" : "Указать № счёта"}
      </button>

      {open && (
        <ModalPortal>
          <div className="admin-modal-overlay">
            <div
              className="admin-modal"
              onClick={(e) => e.stopPropagation()}
              style={{ maxWidth: 560, width: "100%" }}
            >
              <div className="admin-modal__head">
                <h3 className="admin-modal__title">
                  Счёт и реквизиты · ПО-{receipt.number}
                </h3>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="admin-modal__close"
                  aria-label="Закрыть"
                >
                  <X size={16} />
                </button>
              </div>
              <form onSubmit={handleSave} className="admin-stack" style={{ paddingTop: 8 }}>
                <div className="wh-form-grid">
                  <div className="admin-field">
                    <label className="admin-label">Номер счёта</label>
                    <input
                      className="admin-input"
                      value={invoiceNumber}
                      onChange={(e) => setInvoiceNumber(e.target.value)}
                      placeholder="№ счёта от поставщика"
                      autoFocus
                    />
                  </div>
                  <div className="admin-field">
                    <label className="admin-label">Дата счёта</label>
                    <input
                      type="date"
                      className="admin-input"
                      value={invoiceDate}
                      onChange={(e) => setInvoiceDate(e.target.value)}
                    />
                  </div>
                </div>
                <details className="wh-counterparty-details">
                  <summary>Банковские реквизиты поставщика</summary>
                  <div className="wh-form-grid">
                    <div className="admin-field">
                      <label className="admin-label">Расчётный счёт</label>
                      <input className="admin-input" value={bankAccount} onChange={(e) => setBankAccount(e.target.value)} />
                    </div>
                    <div className="admin-field">
                      <label className="admin-label">Банк</label>
                      <input className="admin-input" value={bankName} onChange={(e) => setBankName(e.target.value)} />
                    </div>
                    <div className="admin-field">
                      <label className="admin-label">Город банка</label>
                      <input className="admin-input" value={bankCity} onChange={(e) => setBankCity(e.target.value)} />
                    </div>
                    <div className="admin-field">
                      <label className="admin-label">БИК</label>
                      <input className="admin-input" value={bik} onChange={(e) => setBik(e.target.value)} />
                    </div>
                    <div className="admin-field">
                      <label className="admin-label">Корр. счёт</label>
                      <input className="admin-input" value={correspondentAccount} onChange={(e) => setCorrespondentAccount(e.target.value)} />
                    </div>
                    <div className="admin-field">
                      <label className="admin-label">ИНН</label>
                      <input className="admin-input" value={inn} onChange={(e) => setInn(e.target.value)} />
                    </div>
                    <div className="admin-field">
                      <label className="admin-label">КПП</label>
                      <input className="admin-input" value={kpp} onChange={(e) => setKpp(e.target.value)} />
                    </div>
                  </div>
                </details>
                {error && <div className="wh-form-error">{error}</div>}
                <div className="admin-modal__actions">
                  <button
                    type="button"
                    className="admin-btn admin-btn--ghost"
                    onClick={() => setOpen(false)}
                    disabled={saving}
                  >
                    Отмена
                  </button>
                  <button
                    type="submit"
                    className="admin-btn admin-btn--primary"
                    disabled={saving}
                  >
                    {saving ? <Loader2 size={14} className="animate-spin" /> : null}
                    Сохранить
                  </button>
                </div>
              </form>
            </div>
          </div>
        </ModalPortal>
      )}
    </>
  );
}

export function ReceiptDeleteButton({ receiptId }: { receiptId: string }) {
  const router = useRouter();
  const [deleting, setDeleting] = useState(false);

  async function handleDelete() {
    if (
      !confirm(
        "Удалить поступление? Если оно уже проведено, склад будет сторнирован. Связанный неоплаченный счёт тоже удалится."
      )
    )
      return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/admin/warehouse/receipts/${receiptId}`, {
        method: "DELETE",
      });
      if (res.ok) router.refresh();
    } catch (err) {
      console.error(err);
    }
    setDeleting(false);
  }

  return (
    <button
      type="button"
      onClick={handleDelete}
      disabled={deleting}
      className="admin-btn admin-btn--icon admin-btn--danger-ghost"
      title="Удалить (сторно складу)"
    >
      {deleting ? (
        <Loader2 size={15} className="animate-spin" />
      ) : (
        <Trash2 size={15} />
      )}
    </button>
  );
}
