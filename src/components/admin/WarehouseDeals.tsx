// =========================================================
// FILE: src/components/admin/WarehouseDeals.tsx
// Заказ покупателя: форма + действия (провести/отменить/удалить)
// =========================================================

"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Archive,
  Copy,
  Edit2,
  Plus,
  Trash2,
  X,
  Loader2,
  CheckCircle,
  XCircle,
  Gift,
  Banknote,
  CreditCard,
  Truck,
  RotateCcw,
  Wallet,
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
  priceTierDiscountPercent,
  applyTierDiscount,
  normalizePriceTier,
} from "@/lib/warehouse-shared";
import type { BankPayment } from "@/lib/warehouse-shared";
import { useHiddenMoneyAccounts } from "@/components/admin/HiddenMoneyAccounts";
import { isMoneyAccountHidden } from "@/lib/money-accounts-shared";
import { useEscapeClose } from "@/hooks/use-escape-close";

/** Округление до копеек */
function roundKopeck(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Разбить сумму на count частей с разницей:
 * - Первая часть округлена вниз до чётного числа рублей (нет копеек)
 * - Последняя часть добирает остаток (с копейками)
 * - Сумма частей = total до копейки
 *
 * Пример: 278 638,80 → 139 318,00 + 139 320,80
 */
function splitEvenly(totalSum: number, count: number): string[] {
  const sum = roundKopeck(totalSum);
  if (count <= 1) return [String(sum)];
  if (sum <= 0) return Array.from({ length: count }, () => "0");

  if (count === 2) {
    // Первая часть — до чётного рубля (нет копеек, чётное число)
    const p1 = Math.floor(sum / 4) * 2;
    const p2 = roundKopeck(sum - p1);
    return [String(p1), String(p2)];
  }

  // 3+ частей: первые (count-1) одинаковые до копейки, остаток в последней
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

interface DealItemDraft {
  productId: string;
  name: string;
  sku: string | null;
  // quantity в единице продажи (рулон или метры)
  quantity: number | "";
  price: number | "";
  stockQty: number;
  /** Услуга: остаток не проверяем и склад по ней не двигаем. */
  isService?: boolean;
  /** Цена подставлена автоматически (со скидкой уровня покупателя) —
      при смене покупателя пересчитывается; ручная правка снимает флаг. */
  autoPrice?: boolean;
  // вариативность
  isCuttable?: boolean;
  metersPerRoll?: number | null;
  cutPricePerMeter?: number | null;
  unit?: 'roll' | 'meter';
  // baseQty для списания склада (дробные рулоны)
  baseQty?: number;
}

export interface EditableDeal {
  id: string;
  date: string;
  customerName: string;
  customerPhone?: string | null;
  email?: string | null;
  inn?: string | null;
  kpp?: string | null;
  address?: string | null;
  contactName?: string | null;
  comment?: string | null;
  items: DealItemDraft[];
  vatRate?: number;
  hasDelivery?: boolean;
  deliveryType?: "free" | "paid" | null;
  deliveryCost?: number | null;
  deliveryAddress?: string | null;
  /** Дата планируемой доставки в формате YYYY-MM-DD. */
  deliveryPlannedDate?: string | null;
  deliveryNote?: string | null;
  deliveryContact?: string | null;
  deliveryPhone?: string | null;
  /** Способ оплаты: расчётный счёт, наличная касса или карта ЮМ. */
  paymentMethod?: "regular" | "cash" | "ym_card" | "vm_card" | null;
  /** Заказ зарезервирован (выставлен счёт) — товар не уходит другим клиентам. */
  isReserved?: boolean;
  isInternal?: boolean;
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

function cuttableStockBreakdown(stockRolls: number, metersPerRoll: number | null | undefined) {
  const rolls = Math.max(0, Number(stockRolls) || 0);
  const mpr = Math.max(0, Number(metersPerRoll) || 0);
  if (!mpr) return { fullRolls: Math.floor(rolls), remainderMeters: 0, totalMeters: rolls, rolls };
  const fullRolls = Math.floor(rolls + 1e-9);
  const remainderMeters = Math.round((rolls - fullRolls) * mpr * 100) / 100;
  const totalMeters = Math.round(rolls * mpr * 100) / 100;
  return { fullRolls, remainderMeters, totalMeters, rolls };
}
function formatCutStock(rolls: number, mpr: number | null | undefined, unitName?: string) {
  const u = unitName || 'м';
  const bd = cuttableStockBreakdown(rolls, mpr);
  if (!mpr) return `${Number(rolls || 0).toLocaleString('ru-RU')} шт.`;
  if (bd.remainderMeters > 0.009) return `${bd.fullRolls} рул. + ${bd.remainderMeters} ${u} (${bd.totalMeters} ${u})`;
  return `${bd.fullRolls} рул. · ${bd.totalMeters} ${u}`;
}
function baseQtyForSale(qty: number, unit: 'roll'|'meter', mpr: number | null | undefined): number {
  if (unit === 'meter' && mpr && mpr > 0) return qty / mpr;
  return qty;
}

type DealPaymentMethod = "regular" | "cash" | "ym_card" | "vm_card";

function normalizeDealPaymentMethod(value: unknown): DealPaymentMethod {
  return value === "cash" || value === "ym_card" || value === "vm_card"
    ? value
    : "regular";
}

export function DealForm({
  products,
  counterparties = [],
  payments = [],
  initialDeal,
  duplicateOf,
  hidePrimaryTrigger = false,
  compactCopyTrigger = false,
  deliveryPrice = 800,
  freeDeliveryThreshold = 30000,
  reservedStockById,
  tierDiscounts = { special: 5, exclusive: 10 },
  autoOpen = false,
}: {
  products: PickerProduct[];
  counterparties?: CounterpartyOption[];
  payments?: BankPayment[];
  initialDeal?: EditableDeal & { linkedPaymentIds?: string[] };
  /** Заказ-образец для копирования: рядом с «Изменить» появляется кнопка «Копировать»,
      открывающая форму нового заказа, предзаполненную данными образца. */
  duplicateOf?: EditableDeal | null;
  /** Скрыть основную кнопку («Изменить» / «Новый заказ») и показать только кнопку копирования. */
  hidePrimaryTrigger?: boolean;
  /** Компактная иконка копирования для свёрнутой строки заказа. */
  compactCopyTrigger?: boolean;
  /** Тариф курьера из настроек (₽) */
  deliveryPrice?: number;
  /** Порог бесплатной доставки из настроек (₽) */
  freeDeliveryThreshold?: number;
  /** Карта зарезервированного кол-ва по другим заказам (для подсказки «свободно X»). */
  reservedStockById?: Map<string, number>;
  /** Скидки ценовых уровней контрагентов (из настроек админки). */
  tierDiscounts?: { special: number; exclusive: number };
  /** Открыть форму сразу при переходе с панели управления. */
  autoOpen?: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(autoOpen);
  // Копирование заказа: форма нового заказа, предзаполненная из образца.
  const [copyOpen, setCopyOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [date, setDate] = useState(initialDeal?.date || todayIso());
  const [customerName, setCustomerName] = useState(
    initialDeal?.customerName || ""
  );
  const [customerPhone, setCustomerPhone] = useState(
    initialDeal?.customerPhone || ""
  );
  const [email, setEmail] = useState(initialDeal?.email || "");
  const [inn, setInn] = useState(initialDeal?.inn || "");
  const [kpp, setKpp] = useState(initialDeal?.kpp || "");
  const [address, setAddress] = useState(initialDeal?.address || "");
  const [contactName, setContactName] = useState(
    initialDeal?.contactName || ""
  );
  const [comment, setComment] = useState(initialDeal?.comment || "");
  const [items, setItems] = useState<DealItemDraft[]>(initialDeal?.items || []);
  const [selectedPayments, setSelectedPayments] = useState<string[]>(
    initialDeal?.linkedPaymentIds || []
  );
  const [vatRate, setVatRate] = useState<number>(
    initialDeal?.vatRate ?? VAT_RATE
  );
  const [hasDelivery, setHasDelivery] = useState(
    Boolean(initialDeal?.hasDelivery)
  );
  // null = считать по тарифу автоматически; иначе ручная сумма
  const [deliveryCostOverride, setDeliveryCostOverride] = useState<string | null>(
    initialDeal?.hasDelivery &&
      initialDeal?.deliveryType === "paid" &&
      initialDeal?.deliveryCost != null
      ? String(initialDeal.deliveryCost)
      : null
  );
  const [deliveryAddress, setDeliveryAddress] = useState(
    initialDeal?.deliveryAddress || initialDeal?.address || ""
  );
  const [deliveryNote, setDeliveryNote] = useState(
    initialDeal?.deliveryNote || ""
  );
  const [deliveryContact, setDeliveryContact] = useState(
    initialDeal?.contactName || initialDeal?.deliveryContact || ""
  );
  const [deliveryPhone, setDeliveryPhone] = useState(
    initialDeal?.customerPhone || initialDeal?.deliveryPhone || ""
  );

  // ── Способ оплаты ──
  // При редактировании подхватываем реальный способ оплаты заказа:
  // раньше здесь всегда стоял "regular", и сохранение наличного заказа
  // сбрасывало оплату в обычный неоплаченный счёт.
  const [paymentMethod, setPaymentMethod] = useState<DealPaymentMethod>(
    normalizeDealPaymentMethod(initialDeal?.paymentMethod)
  );

  // Скрытые счета (настройка владельца): скрытая карта не предлагается
  // как способ оплаты — чтобы не маячилась в выборе.
  const hiddenAccounts = useHiddenMoneyAccounts();
  const hideYm = isMoneyAccountHidden(hiddenAccounts, "ym_card");
  const hideVm = isMoneyAccountHidden(hiddenAccounts, "vm_card");

  // Резерв товара (выставлен счёт — не продаём другим).
  const [isReserved, setIsReserved] = useState<boolean>(Boolean(initialDeal?.isReserved));
  // Хознужды: списание товара без оплаты (образцы, своя упаковка, брак).
  const [isInternal, setIsInternal] = useState<boolean>(Boolean(initialDeal?.isInternal));

  // ── Разбиение платежа на части ──
  // Непроведённые платежи ИМЕННО этого заказа (раньше фильтр не учитывал
  // текущий заказ и подтягивал чужие неоплаты со всего банка — из-за этого
  // при открытии заказа счётчик частей мог самопроизвольно стать 6).
  const existingUnpaid = useMemo(() => {
    if (!initialDeal) return [] as BankPayment[];
    return payments.filter(
      (p) =>
        p.direction === "incoming" &&
        !p.isPaid &&
        (p.dealIds || []).length === 1 &&
        (p.dealIds || []).map(String).includes(String(initialDeal.id)) &&
        (p.receiptIds || []).length === 0
    );
  }, [payments, initialDeal]);

  // По умолчанию — 1 платёж. При редактировании заказа, у которого уже есть
  // несколько непроведённых частей, подставляем их количество, но не больше 3
  // (кнопок выбора больше нет, а значение «6» без кнопки ломало интерфейс).
  const initialPaymentCount = Math.min(
    initialDeal && existingUnpaid.length > 1 ? existingUnpaid.length : 1,
    3
  );
  const [paymentCount, setPaymentCount] = useState(initialPaymentCount);
  const [splitAmounts, setSplitAmounts] = useState<string[]>([""]);
  const [splitTouched, setSplitTouched] = useState(false);
  // Закрытие только крестиком и Escape: клик по подложке не закрывает —
  // иначе выделение текста с отпусканием мыши за окном закрывало окно.
  useEscapeClose(() => {
    setOpen(false);
    setCopyOpen(false);
    resetForm();
  }, open || copyOpen);

  const itemsTotal = items.reduce(
    (sum, item) => sum + (Number(item.quantity) || 0) * (Number(item.price) || 0),
    0
  );
  const tariffCost =
    freeDeliveryThreshold > 0 && itemsTotal >= freeDeliveryThreshold
      ? 0
      : Math.max(0, Number(deliveryPrice) || 0);
  const deliveryType: "free" | "paid" =
    hasDelivery &&
    (deliveryCostOverride != null
      ? Number(deliveryCostOverride) > 0
      : tariffCost > 0)
      ? "paid"
      : "free";
  const deliveryAmount = !hasDelivery
    ? 0
    : deliveryCostOverride != null
    ? Math.max(0, Number(deliveryCostOverride) || 0)
    : tariffCost;
  const total = itemsTotal + deliveryAmount;
  const isFreeByTariff =
    hasDelivery &&
    deliveryCostOverride == null &&
    freeDeliveryThreshold > 0 &&
    itemsTotal >= freeDeliveryThreshold;

  // Пересчёт частей при изменении итога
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

  function buildPaymentSplits(): number[] {
    if (paymentCount <= 1) return [roundKopeck(total)];
    const parts = splitAmounts
      .map((v) => roundKopeck(Number(v) || 0))
      .filter((v) => v > 0);
    return parts.length > 0 ? parts : splitEvenly(total, paymentCount).map(Number);
  }

  function applyDeal(
    deal: (EditableDeal & { linkedPaymentIds?: string[] }) | null | undefined,
    copy = false
  ) {
    // Копия всегда «сегодня», без резерва и без привязки к платежам:
    // это новый заказ, просто с теми же позициями и реквизитами.
    setDate(copy ? todayIso() : (deal?.date || todayIso()));
    setCustomerName(deal?.customerName || "");
    setCustomerPhone(deal?.customerPhone || "");
    setEmail(deal?.email || "");
    setInn(deal?.inn || "");
    setKpp(deal?.kpp || "");
    setAddress(deal?.address || "");
    setContactName(deal?.contactName || "");
    setComment(deal?.comment || "");
    setItems((deal?.items || []).map((it) => ({ ...it })));
    setSelectedPayments(copy ? [] : (deal?.linkedPaymentIds || []));
    setVatRate(deal?.vatRate ?? VAT_RATE);
    setHasDelivery(Boolean(deal?.hasDelivery));
    setDeliveryCostOverride(
      deal?.hasDelivery &&
        deal?.deliveryType === "paid" &&
        deal?.deliveryCost != null
        ? String(deal.deliveryCost)
        : null
    );
    setDeliveryAddress(deal?.deliveryAddress || deal?.address || "");
    setDeliveryNote(deal?.deliveryNote || "");
    setDeliveryContact(deal?.contactName || deal?.deliveryContact || "");
    setDeliveryPhone(deal?.customerPhone || deal?.deliveryPhone || "");
    setError("");
    setPaymentCount(1);
    setSplitAmounts([""]);
    setSplitTouched(false);
    setPaymentMethod(normalizeDealPaymentMethod(deal?.paymentMethod));
    setIsReserved(copy ? false : Boolean(deal?.isReserved));
    setIsInternal(Boolean(deal?.isInternal));
  }

  function resetForm() {
    applyDeal(initialDeal, false);
  }

  function openCopy(e?: React.MouseEvent) {
    e?.stopPropagation();
    applyDeal(duplicateOf || null, true);
    setOpen(false);
    setCopyOpen(true);
  }

  function pickCustomerAddress(found: CounterpartyOption): string {
    return (
      found.address ||
      found.legalAddress ||
      ""
    ).trim();
  }

  function selectCustomer(value: string) {
    setCustomerName(value);
    // Сменили покупателя — пересчитываем автоцены позиций под скидку
    // его ценового уровня (правленные вручную цены не трогаем).
    const nextDiscount = discountPercentForName(value);
    setItems((prev) =>
      prev.map((it) => {
        if (!it.autoPrice) return it;
        const product = products.find((p) => p.id === it.productId);
        if (!product || product.price == null || product.price <= 0) return it;
        return { ...it, price: applyTierDiscount(product.price, nextDiscount) };
      })
    );
    const found = counterparties.find(
      (item) =>
        item.roles.includes("customer") &&
        item.name.toLocaleLowerCase("ru-RU") ===
          value.trim().toLocaleLowerCase("ru-RU")
    );
    if (!found) {
      // Новый (не найденный) покупатель: сбрасываем реквизиты предыдущего
      // контрагента, чтобы заказ не сохранился с чужим телефоном/ИНН.
      // Сам контрагент создастся на сервере при сохранении заказа.
      if (value.trim()) {
        setCustomerPhone("");
        setEmail("");
        setInn("");
        setKpp("");
        setAddress("");
        setContactName("");
        setDeliveryAddress("");
      }
      return;
    }
    setCustomerPhone(found.phone || "");
    setEmail(found.email || "");
    setInn(found.inn || "");
    setKpp(found.kpp || "");
    const addr = pickCustomerAddress(found);
    setAddress(found.address || found.legalAddress || "");
    setContactName(found.contactName || "");
    // Авто-подстановка адреса доставки из карточки клиента
    if (addr) {
      setDeliveryAddress(addr);
    }
    // Контрагент с галочкой «за наличку» — способ оплаты сразу «Наличные».
    // Выбор остаётся ручным: можно переключить обратно любой кнопкой.
    if (found.isCash === true) setPaymentMethod("cash");
  }

  // Выбранный покупатель с галочкой «за наличку» (тот же поиск по имени,
  // что и в selectCustomer) — для подсказки под способом оплаты.
  const selectedCustomerIsCash = useMemo(() => {
    const name = customerName.trim().toLocaleLowerCase("ru-RU");
    if (!name) return false;
    return (
      counterparties.find(
        (item) =>
          item.roles.includes("customer") &&
          item.name.toLocaleLowerCase("ru-RU") === name
      )?.isCash === true
    );
  }, [counterparties, customerName]);

  /** Скидка ценового уровня покупателя по имени (0 — обычный уровень). */
  function discountPercentForName(name: string): number {
    const found = counterparties.find(
      (item) =>
        item.roles.includes("customer") &&
        item.name.toLocaleLowerCase("ru-RU") ===
          name.trim().toLocaleLowerCase("ru-RU")
    );
    if (!found) return 0;
    return priceTierDiscountPercent(normalizePriceTier(found.priceTier), tierDiscounts);
  }

  function addItem(p: PickerProduct, pickedQty?: number) {
    // Количество передаётся из «быстрого создания» позиции (там же задаётся
    // и цена) — для обычного выбора из списка его нет.
    const startQty =
      pickedQty != null && Number.isFinite(pickedQty) && pickedQty > 0
        ? Math.round(pickedQty * 1000) / 1000
        : 1;
    setItems((prev) => {
      const existing = prev.find((it) => it.productId === p.id);
      if (existing) {
        // для резаных — не суммируем автоматом, чтобы не путать единицы
        if (existing.isCuttable) {
          return prev;
        }
        return prev.map((it) =>
          it.productId === p.id
            ? { ...it, quantity: (Number(it.quantity) || 0) + 1, baseQty: it.unit === 'meter' ? ((Number(it.quantity) || 0) + 1) / (Number(it.metersPerRoll) || 100) : (Number(it.quantity) || 0) + 1 }
            : it
        );
      }
      // Цена продажи подставляется автоматически СО СКИДКОЙ ценового
      // уровня покупателя (спец/эксклюзив из карточки контрагента).
      // Цену можно переписать вручную — тогда автопересчёт снимается.
      const basePrice = p.price != null && p.price > 0 ? p.price : null;
      const discount = discountPercentForName(customerName);
      const isCut = Boolean((p as any).isCuttable);
      const mpr = (p as any).cutMetersPerRoll != null ? Number((p as any).cutMetersPerRoll) : null;
      const pricePerMeter = (p as any).cutPricePerMeter != null ? Number((p as any).cutPricePerMeter) : null;
      return [
        ...prev,
        {
          productId: p.id,
          name: p.name,
          sku: p.sku,
          quantity: startQty,
          price: basePrice != null ? applyTierDiscount(basePrice, discount) : "",
          stockQty: p.stockQty,
          isService: Boolean((p as any).isService),
          autoPrice: basePrice != null,
          isCuttable: isCut,
          metersPerRoll: mpr,
          cutPricePerMeter: pricePerMeter,
          unit: (isCut ? 'roll' : 'piece') as any,
          baseQty: startQty,
        },
      ];
    });
  }

  function setItem(productId: string, patch: Partial<DealItemDraft>) {
    setItems((prev) =>
      prev.map((it) => (it.productId === productId ? { ...it, ...patch } : it))
    );
  }

  function removeItem(productId: string) {
    setItems((prev) => prev.filter((it) => it.productId !== productId));
  }

  function togglePayment(id: string) {
    setSelectedPayments((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  }

  const availablePayments = payments.filter(
    (p) =>
      p.counterparty.toLocaleLowerCase("ru-RU") ===
        customerName.toLocaleLowerCase("ru-RU") &&
      p.isPaid &&
      (!p.dealIds || p.dealIds.length === 0)
  );

  // Варианты для переиспользуемых контролов выбора с поиском
  const customerOptions: PickerOption[] = useMemo(
    () =>
      counterparties
        .filter((item) => item.roles.includes("customer"))
        .map((item) => ({
          id: item.id,
          title: item.name,
          meta: [item.contactName, item.phone, item.inn]
            .filter(Boolean)
            .join(" · "),
        })),
    [counterparties]
  );

  const paymentOptions: PickerOption[] = useMemo(
    () =>
      availablePayments.map((p) => ({
        id: p.id,
        title: `ПЛ-${p.number} · ${fmt(p.amount)} ₽`,
        meta: `${fmtDate(p.date)} · ${p.type === "cash" ? "Наличные" : p.type === "ym_card" ? "Карта ЮМ" : p.type === "vm_card" ? "Карта В.М." : "Расчётный счёт"}`,
        right: `${fmt(p.amount)} ₽`,
      })),
    [availablePayments]
  );

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (!customerName.trim()) {
      setError("Укажите покупателя");
      return;
    }
    if (items.length === 0) {
      setError("Добавьте хотя бы одну позицию");
      return;
    }
    if (hasDelivery && !deliveryAddress.trim()) {
      setError("Укажите адрес доставки");
      return;
    }
    setSaving(true);
    try {
      const isEditMode = Boolean(initialDeal) && !copyOpen;
      const res = await fetch(
        isEditMode && initialDeal
          ? `/api/admin/warehouse/deals/${initialDeal.id}`
          : "/api/admin/warehouse/deals",
        {
        method: isEditMode ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          date,
          customerName: customerName.trim(),
          customerPhone: customerPhone.trim() || null,
          email: email.trim() || null,
          inn: inn.trim() || null,
          kpp: kpp.trim() || null,
          address: address.trim() || deliveryAddress.trim() || null,
          contactName: contactName.trim() || null,
          comment: comment.trim() || null,
          vatRate,
          hasDelivery,
          deliveryType: hasDelivery ? deliveryType : null,
          deliveryCost: hasDelivery ? deliveryAmount : 0,
          deliveryAddress: hasDelivery ? deliveryAddress.trim() : null,
          deliveryNote:
            hasDelivery && deliveryNote.trim() ? deliveryNote.trim() : null,
          deliveryContact: hasDelivery ? deliveryContact.trim() || null : null,
          deliveryPhone: hasDelivery ? deliveryPhone.trim() || null : null,
          items: items.map((it) => {
            const isMeter = it.unit === 'meter';
            const mpr = it.metersPerRoll || 100;
            const saleQty = Number(it.quantity) || 0;
            const baseQty = isMeter ? saleQty / mpr : saleQty;
            return {
              productId: it.productId,
              name: it.name,
              sku: it.sku,
              // quantity для совместимости — base (рулоны)
              quantity: baseQty,
              price: baseQty > 0 ? Math.round(((saleQty * (Number(it.price)||0)) / baseQty) * 100) / 100 : Number(it.price)||0,
              lineTotal: Math.round(saleQty * (Number(it.price)||0) * 100) / 100,
              // расширенные поля для резаных
              unit: it.isCuttable ? (it.unit || 'roll') : 'piece',
              metersPerRoll: it.isCuttable ? (it.metersPerRoll || null) : null,
              saleQuantity: saleQty,
              salePrice: Number(it.price)||0,
              cutUnitName: it.isCuttable ? 'м' : null,
            };
          }),
          linkedPaymentIds: selectedPayments,
          paymentSplits: buildPaymentSplits(),
          paymentMethod,
          isReserved,
          isInternal,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error || "Не удалось сохранить заказ");
        setSaving(false);
        return;
      }
      setOpen(false);
      setCopyOpen(false);
      resetForm();
      router.refresh();
    } catch {
      setError("Ошибка сети");
    }
    setSaving(false);
  }

  return (
    <>
      <div className="deal-form-triggers">
        {!hidePrimaryTrigger && (
          <button
            type="button"
            className={
              initialDeal
                ? "admin-btn admin-btn--ghost admin-btn--sm"
                : "admin-btn admin-btn--primary"
            }
            onClick={() => setOpen(true)}
          >
            {initialDeal ? <Edit2 size={14} /> : <Plus size={15} />}
            {initialDeal ? "Изменить" : "Новый заказ"}
          </button>
        )}
        {duplicateOf && (
          <button
            type="button"
            className="admin-btn admin-btn--ghost admin-btn--sm"
            onClick={openCopy}
            onKeyDown={(e) => e.stopPropagation()}
            title="Скопировать заказ: новый заказ с теми же позициями и реквизитами"
          >
            <Copy size={13} />
            {compactCopyTrigger ? "" : " Копировать"}
          </button>
        )}
      </div>

      {(open || copyOpen) && (
        <ModalPortal>
        {/* data-admin="true" — портал рендерится в document.body вне обёртки
            AdminShell, поэтому без этого атрибута скоуп-стили админки
            (в т.ч. кастомный чекбокс доставки) в модалке не применялись. */}
        <div
          className="admin-modal-overlay"
          data-admin="true">
          <div
            className="admin-modal wh-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="admin-modal__head">
              <h3 className="admin-modal__title">
                {copyOpen
                  ? "Копирование заказа"
                  : initialDeal
                    ? "Редактирование заказа"
                    : "Заказ покупателя"}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  setCopyOpen(false);
                  resetForm();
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
                  <label className="admin-label">Покупатель *</label>
                  <SearchCombobox
                    options={customerOptions}
                    value={customerName}
                    onChange={(value) => selectCustomer(value)}
                    placeholder="Начните вводить название..."
                    emptyText="Такого покупателя нет — впишите нового"
                  />
                  {(() => {
                    const pct = discountPercentForName(customerName);
                    return pct > 0 ? (
                      <span className="admin-hint" style={{ marginTop: 4 }}>
                        Ценовой уровень со скидкой {pct}% — цены товаров
                        подставляются уже со скидкой (уровень меняется в
                        карточке контрагента).
                      </span>
                    ) : null;
                  })()}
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
                <div className="admin-field">
                  <label className="admin-label">Телефон</label>
                  <input
                    type="tel"
                    className="admin-input"
                    value={customerPhone}
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    placeholder="+7 ..."
                  />
                </div>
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
              </div>

              <details className="wh-counterparty-details">
                <summary>Полная информация о покупателе</summary>
                <div className="wh-form-grid">
                  <div className="admin-field"><label className="admin-label">Контактное лицо</label><input className="admin-input" value={contactName} onChange={(e) => setContactName(e.target.value)} /></div>
                  <div className="admin-field"><label className="admin-label">Email</label><input type="text" className="admin-input" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
                  <div className="admin-field"><label className="admin-label">ИНН</label><input className="admin-input" value={inn} onChange={(e) => setInn(e.target.value)} /></div>
                  <div className="admin-field"><label className="admin-label">КПП</label><input className="admin-input" value={kpp} onChange={(e) => setKpp(e.target.value)} /></div>
                  <div className="admin-field" style={{ gridColumn: "1 / -1" }}>
                    <label className="admin-label">Адрес клиента</label>
                    <input
                      className="admin-input"
                      value={address}
                      onChange={(e) => {
                        setAddress(e.target.value);
                        // если доставка включена и адрес доставки совпадал — синхронизируем
                        if (hasDelivery && (!deliveryAddress || deliveryAddress === address)) {
                          setDeliveryAddress(e.target.value);
                        }
                      }}
                      placeholder="Подставится в доставку автоматически"
                    />
                  </div>
                </div>
              </details>

              <div className="admin-field">
                <label className="admin-label">Товары и услуги</label>
                <ProductPicker
                  products={products}
                  onPick={addItem}
                  createLabel="Новая позиция (товар или услуга)"
                />
              </div>

              {items.length > 0 && (
                <div className="wh-items wh-items--deal">
                  <div className="wh-item-row wh-item-row--head">
                    <span>Товар</span>
                    <span>Кол-во / Ед.</span>
                    <span>Цена, ₽</span>
                    <span>Сумма</span>
                    <span />
                  </div>
                  {items.map((it) => {
                    // Свободный остаток = на складе − резерв по ДРУГИМ заказам
                    const baseRequested = it.unit === 'meter' ? baseQtyForSale(Number(it.quantity) || 0, 'meter', it.metersPerRoll) : Number(it.quantity) || 0;
                    const otherReserved =
                      (reservedStockById?.get(it.productId) || 0) -
                      (initialDeal?.isReserved
                        ? Math.max(0, baseRequested)
                        : 0);
                    const freeQty = Math.max(0, (it.stockQty || 0) - Math.max(0, otherReserved));
                    const freeBreakdown = it.isCuttable ? cuttableStockBreakdown(freeQty, it.metersPerRoll) : null;
                    // Уже отгруженное по заказу со склада списано: «хватит ли»
                    // проверяем только по неотгруженному остатку заказа, иначе
                    // после частичной выдачи позиция «краснеет» как дефицит.
                    const shippedForItem =
                      ((initialDeal as any)?.shippedItems || []).find(
                        (s: any) => s.productId === it.productId
                      )?.shippedQty || 0;
                    const needFree = Math.max(0, baseRequested - Number(shippedForItem || 0));
                    // Услуга на складе не лежит: «не хватает» по ней быть не может.
                    const overFree = !it.isService && needFree > freeQty + 0.0009;
                    const stockHint = it.isService
                      ? 'услуга · склад не трогает'
                      : it.isCuttable
                      ? `${formatCutStock(it.stockQty, it.metersPerRoll)}${freeBreakdown ? ` · своб. ${formatCutStock(freeQty, it.metersPerRoll)}` : ''}`
                      : `ост. ${it.stockQty}`;
                    return (
                    <div key={it.productId} className="wh-item-row" style={{ alignItems: 'flex-start' }}>
                      <span className="wh-item-row__name" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <span>{it.name}{it.sku && <span className="wh-item-row__sku" style={{ marginLeft: 6 }}>{it.sku}</span>}</span>
                        <span style={{ fontSize: 11, color: 'var(--adm-muted)' }}>{stockHint}</span>
                        {it.isCuttable && (
                          <span style={{ display: 'flex', gap: 4, marginTop: 4 }}>
                            <button
                              type="button"
                              className={`admin-btn admin-btn--sm ${it.unit === 'roll' ? 'admin-btn--primary' : 'admin-btn--ghost'}`}
                              style={{ padding: '2px 8px', fontSize: 11 }}
                              onClick={() => {
                                const newUnit: 'roll'|'meter' = 'roll';
                                const mpr = it.metersPerRoll || 100;
                                const curQty = Number(it.quantity) || 0;
                                // если было в метрах, конвертим метры -> рулоны
                                const newQty = it.unit === 'meter' ? Math.max(0.1, Math.round((curQty / mpr) * 100) / 100) : curQty;
                                setItem(it.productId, {
                                  unit: newUnit,
                                  quantity: newQty || 1,
                                  price: (products.find(p=>p.id===it.productId) as any)?.price || it.price,
                                  baseQty: Number(newQty||0),
                                });
                              }}
                            >
                              Рулон
                            </button>
                            <button
                              type="button"
                              className={`admin-btn admin-btn--sm ${it.unit === 'meter' ? 'admin-btn--primary' : 'admin-btn--ghost'}`}
                              style={{ padding: '2px 8px', fontSize: 11 }}
                              onClick={() => {
                                const newUnit: 'roll'|'meter' = 'meter';
                                const mpr = it.metersPerRoll || 100;
                                const curQty = Number(it.quantity) || 0;
                                const newQtyMeters = it.unit === 'roll' ? Math.round(curQty * mpr) : curQty || 10;
                                const perMeter = it.cutPricePerMeter || (Number(it.price)||0) / (mpr||100);
                                setItem(it.productId, {
                                  unit: newUnit,
                                  quantity: newQtyMeters,
                                  price: perMeter,
                                  cutPricePerMeter: perMeter,
                                  baseQty: newQtyMeters / mpr,
                                  autoPrice: false,
                                });
                              }}
                            >
                              Метры
                            </button>
                          </span>
                        )}
                        {overFree && (
                          <span className="wh-item-row__warn">
                            не хватает! свободно: {it.isCuttable ? formatCutStock(freeQty, it.metersPerRoll) : freeQty} {reservedStockById ? "(с учётом резервов)" : ""}
                          </span>
                        )}
                      </span>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <input
                        type="number"
                        className="admin-input"
                        min={it.isCuttable && it.unit === 'roll' ? 0.1 : 1}
                        step={it.isCuttable && it.unit === 'roll' ? 0.1 : 1}
                        value={it.quantity}
                        onChange={(e) => {
                          const raw = e.target.value === "" ? "" : Number(e.target.value);
                          const mpr = it.metersPerRoll || 100;
                          setItem(it.productId, {
                            quantity: raw,
                            baseQty: raw === "" ? 0 : (it.unit === 'meter' ? (Number(raw)||0)/mpr : Number(raw)||0),
                          });
                        }}
                      />
                      <span style={{ fontSize: 10, color: 'var(--adm-muted)', textAlign: 'center' }}>{it.isCuttable ? (it.unit === 'meter' ? 'м' : 'рул.') : 'шт.'}</span>
                      </div>
                      <input
                        type="number"
                        className="admin-input"
                        min={0}
                        step={0.01}
                        value={it.price}
                        onChange={(e) =>
                          setItem(it.productId, {
                            price:
                              e.target.value === ""
                                ? ""
                                : Number(e.target.value),
                            autoPrice: false,
                          })
                        }
                      />
                      <span className="wh-item-row__sum" style={{ display: 'flex', flexDirection: 'column' }}>
                        <span>{fmt((Number(it.quantity) || 0) * (Number(it.price) || 0))} ₽</span>
                        {it.isCuttable && it.unit === 'meter' && (
                          <span style={{ fontSize: 10, color: 'var(--adm-muted)' }}>
                            {baseQtyForSale(Number(it.quantity)||0, 'meter', it.metersPerRoll).toFixed(3)} рул.
                          </span>
                        )}
                      </span>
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

              {/* Доставка — в том же окне оформления заказа */}
              <div className="deal-delivery-block">
                <div className="deal-delivery-block__head">
                  <Truck size={14} />
                  <span>Доставка</span>
                  <label className="deal-delivery-block__toggle">
                    <input
                      type="checkbox"
                      checked={hasDelivery}
                      onChange={(e) => {
                        const on = e.target.checked;
                        setHasDelivery(on);
                        if (on) {
                          // авто-адрес: поле адреса → контрагент → уже введённый
                          const fromCp = counterparties.find(
                            (c) =>
                              c.roles.includes("customer") &&
                              c.name.toLocaleLowerCase("ru-RU") ===
                                customerName.trim().toLocaleLowerCase("ru-RU")
                          );
                          const auto =
                            deliveryAddress ||
                            address ||
                            (fromCp ? pickCustomerAddress(fromCp) : "") ||
                            "";
                          if (auto) setDeliveryAddress(auto);
                          setDeliveryCostOverride(null); // тариф по умолчанию
                        }
                      }}
                    />
                    Нужна доставка
                  </label>
                </div>

                {hasDelivery ? (
                  <div className="deal-delivery-block__body">
                    <div className="deal-delivery-tariff">
                      {deliveryType === "free" || isFreeByTariff ? (
                        <span className="admin-badge admin-badge--green">
                          <Gift size={11} /> Бесплатная
                          {isFreeByTariff
                            ? ` · заказ от ${fmt(freeDeliveryThreshold)} ₽`
                            : ""}
                        </span>
                      ) : (
                        <span className="admin-badge admin-badge--amber">
                          <Banknote size={11} /> По тарифу {fmt(tariffCost)} ₽
                        </span>
                      )}
                      <span className="deal-delivery-tariff__hint">
                        Тариф: {fmt(deliveryPrice)} ₽ · бесплатно от{" "}
                        {fmt(freeDeliveryThreshold)} ₽
                      </span>
                    </div>

                    <div className="wh-form-grid">
                      <div
                        className="admin-field"
                        style={{ gridColumn: "1 / -1" }}
                      >
                        <label className="admin-label">
                          Адрес доставки{" "}
                          <span style={{ color: "var(--adm-rust)" }}>*</span>
                        </label>
                        <input
                          className="admin-input"
                          value={deliveryAddress}
                          onChange={(e) => setDeliveryAddress(e.target.value)}
                          placeholder="Подставится из карточки клиента, можно изменить"
                        />
                      </div>
                      <div className="admin-field">
                        <label className="admin-label">
                          Стоимость, ₽
                          {deliveryCostOverride == null ? " (тариф)" : " (вручную)"}
                        </label>
                        <input
                          className="admin-input"
                          type="number"
                          min={0}
                          step={1}
                          value={
                            deliveryCostOverride != null
                              ? deliveryCostOverride
                              : String(deliveryAmount)
                          }
                          onChange={(e) =>
                            setDeliveryCostOverride(e.target.value)
                          }
                          placeholder={String(tariffCost)}
                        />
                        {deliveryCostOverride != null && (
                          <button
                            type="button"
                            className="admin-btn admin-btn--ghost admin-btn--sm"
                            style={{ marginTop: 6 }}
                            onClick={() => setDeliveryCostOverride(null)}
                          >
                            Вернуть тариф
                          </button>
                        )}
                      </div>
                      <div
                        className="admin-field"
                        style={{ gridColumn: "1 / -1" }}
                      >
                        <label className="admin-label">Заметка курьеру</label>
                        <input
                          className="admin-input"
                          value={deliveryNote}
                          onChange={(e) => setDeliveryNote(e.target.value)}
                          placeholder="Код домофона, этаж..."
                        />
                      </div>
                      <div className="admin-field">
                        <label className="admin-label">Контактное лицо</label>
                        <input
                          className="admin-input"
                          value={deliveryContact}
                          onChange={(e) => setDeliveryContact(e.target.value)}
                          placeholder="Имя для связи"
                        />
                      </div>
                      <div className="admin-field">
                        <label className="admin-label">Телефон доставки</label>
                        <input
                          className="admin-input"
                          type="tel"
                          value={deliveryPhone}
                          onChange={(e) => setDeliveryPhone(e.target.value)}
                          placeholder="+7 ..."
                        />
                      </div>
                    </div>
                  </div>
                ) : (
                  <p className="deal-delivery-block__empty">
                    Включите, если нужна доставка. Адрес подтянется из клиента,
                    стоимость — по тарифу из настроек.
                  </p>
                )}
              </div>

              <div className="admin-field" style={{ marginTop: 12 }}>
                <label className="admin-label">
                  <Wallet size={12} style={{ verticalAlign: "-1px" }} /> Способ оплаты
                </label>
                <div style={{ display: 'flex', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className={`admin-btn ${paymentMethod === 'regular' ? 'admin-btn--primary' : 'admin-btn--ghost'}`}
                    style={{ flex: 1 }}
                    onClick={() => setPaymentMethod('regular')}
                  >
                    <CreditCard size={14} /> По счёту (безнал)
                  </button>
                  <button
                    type="button"
                    className={`admin-btn ${paymentMethod === 'cash' ? 'admin-btn--primary' : 'admin-btn--ghost'}`}
                    style={{ flex: 1 }}
                    onClick={() => setPaymentMethod('cash')}
                  >
                    <Banknote size={14} /> Наличные
                  </button>
                  {!hideYm && (
                    <button
                      type="button"
                      className={`admin-btn ${paymentMethod === 'ym_card' ? 'admin-btn--primary' : 'admin-btn--ghost'}`}
                      style={{ flex: 1 }}
                      onClick={() => setPaymentMethod('ym_card')}
                    >
                      <CreditCard size={14} /> Карта ЮМ
                    </button>
                  )}
                  {!hideVm && (
                    <button
                      type="button"
                      className={`admin-btn ${paymentMethod === 'vm_card' ? 'admin-btn--primary' : 'admin-btn--ghost'}`}
                      style={{ flex: 1 }}
                      onClick={() => setPaymentMethod('vm_card')}
                      title="Вторая карта — свой счёт"
                    >
                      <CreditCard size={14} /> Карта В.М.
                    </button>
                  )}
                </div>
                {paymentMethod !== 'regular' && (
                  <p className="wh-form-hint" style={{ margin: 0 }}>
                    Платёж сразу помечается оплаченным и попадает{" "}
                    {paymentMethod === 'cash'
                      ? 'в наличную кассу'
                      : paymentMethod === 'vm_card'
                        ? 'на карту В.М.'
                        : 'на карту ЮМ'}.
                  </p>
                )}
                {paymentMethod === "cash" && selectedCustomerIsCash && (
                  <p className="wh-form-hint" style={{ margin: "6px 0 0" }}>
                    💵 Контрагент помечен «за наличку» — способ подставлен автоматически, можно изменить.
                  </p>
                )}
              </div>

              <div className="admin-field" style={{ marginTop: 12 }}>
                <label className="admin-label">
                  <Banknote size={12} style={{ verticalAlign: "-1px" }} /> Оплата (разбить на части?)
                </label>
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

                {paymentCount > 1 && (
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
                        {fmt(splitAmounts.reduce((s, v) => s + (Number(v) || 0), 0))} ₽
                      </strong>{" "}
                      из {fmt(total)} ₽
                      {Math.abs(splitAmounts.reduce((s, v) => s + (Number(v) || 0), 0) - total) > 0.009 && " — не сходится с итогом!"}
                    </div>
                  </>
                )}
              </div>

              <div className="admin-field" style={{ marginTop: 12 }}>
                <label className="admin-label">Привязать существующую оплату</label>
                {availablePayments.length === 0 ? (
                  <div className="wh-deal-pick__empty">Нет свободных платежей для этого клиента</div>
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

              <div className="admin-field" style={{ marginTop: 10 }}>
                <label className="admin-checkbox" style={{ fontSize: 14, fontWeight: 700 }}>
                  <input
                    type="checkbox"
                    checked={isInternal}
                    onChange={(e) => setIsInternal(e.target.checked)}
                  />
                  <span>
                    <b style={{ color: "var(--adm-kraft, #8a6d3b)" }}>
                      {isInternal ? "🏠 Хознужды — без оплаты" : "🏠 Хознужды (списать без оплаты)"}
                    </b>
                    <span className="wh-form-hint" style={{ display: "block", fontWeight: 400, marginTop: 2 }}>
                      Цены можно оставить нулевыми: счёт покупателю не выставляется и денег
                      по заказу не ждут. Товар при этом списывается со склада как обычно —
                      движение видно в отчётах. Для образцов, своей упаковки, брака и подарков.
                    </span>
                  </span>
                </label>
              </div>

              <div className="admin-field" style={{ marginTop: 10 }}>
                <label className="admin-checkbox" style={{ fontSize: 14, fontWeight: 700 }}>
                  <input
                    type="checkbox"
                    checked={isReserved}
                    onChange={(e) => setIsReserved(e.target.checked)}
                  />
                  <span>
                    <b style={{ color: "var(--adm-indigo)" }}>
                      {isReserved ? "🔒 Зарезервировать товар" : "📋 Зарезервировать товар (выставлен счёт)"}
                    </b>
                    <span className="wh-form-hint" style={{ display: "block", fontWeight: 400, marginTop: 2 }}>
                      При включении товар по этому заказу не будет продаваться другим клиентам.
                      После отгрузки резерв снимается автоматически.
                    </span>
                  </span>
                </label>
              </div>

              {error && <div className="wh-form-error">{error}</div>}

              <div className="wh-form-footer">
                <div className="wh-form-total">
                  Итого (с НДС): <strong>{fmt(total)} ₽</strong>
                  {deliveryAmount > 0 && (
                    <span className="wh-form-vat" style={{ display: "block" }}>
                      товары {fmt(itemsTotal)} ₽ + доставка {fmt(deliveryAmount)} ₽
                    </span>
                  )}
                  <span className="wh-form-vat">
                    в т.ч. НДС{" "}
                    {vatRate > 0 ? `${vatRate}%` : vatRate === -1 ? "без НДС" : "0%"}{" "}
                    — {fmt(includedVat(total, vatRate))} ₽
                  </span>
                </div>
                <div className="admin-form-actions">
                  <button
                    type="button"
                    className="admin-btn admin-btn--ghost"
                    onClick={() => {
                      setOpen(false);
                      setCopyOpen(false);
                      resetForm();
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
                      ? "Создать копию заказа"
                      : initialDeal
                        ? "Сохранить изменения"
                        : "Сохранить заказ"}
                  </button>
                </div>
              </div>
              <p className="wh-form-hint">
                {copyOpen
                  ? "Копия — новый заказ (без списания со склада), в банке автоматически появится входящий счёт. После оплаты кнопка «Отпустить товар» спишет позиции."
                  : initialDeal
                    ? "При изменении отпущенного заказа остатки склада будут автоматически скорректированы."
                    : "Заказ создаётся без списания, а в банке автоматически появится входящий счёт. После оплаты кнопка «Отпустить товар» спишет позиции со склада."}
              </p>
            </form>
          </div>
        </div>
        </ModalPortal>
      )}
    </>
  );
}

// ─── Действия по заказу ──────────────────────────────────

const CANCEL_REASONS = [
  "Клиент отказался",
  "Нет товара на складе",
  "Ошибка в заказе",
  "Другая причина",
];

interface ShippedItem {
  productId: string;
  name?: string;
  shippedQty: number;
}

export function DealActions({
  dealId,
  status,
  hasShortage = false,
  paidEnough = false,
  dealItems = [],
  shippedItems = [],
  isArchive = false,
}: {
  dealId: string;
  status: "new" | "completed" | "cancelled";
  hasShortage?: boolean;
  paidEnough?: boolean;
  dealItems?: { productId: string; name: string; quantity: number }[];
  shippedItems?: ShippedItem[];
  /** Архивный заказ из массовой загрузки: склад не трогаем (только удаление). */
  isArchive?: boolean;
}) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [showShipModal, setShowShipModal] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [customReason, setCustomReason] = useState("");
  // Количества для частичной отгрузки (productId → qty)
  const [shipQtys, setShipQtys] = useState<Record<string, number>>({});
  // Закрытие только крестиком и Escape: клик по подложке не закрывает —
  // иначе выделение текста с отпусканием мыши за окном закрывало окно.
  useEscapeClose(() => setShowShipModal(false), showShipModal);
  useEscapeClose(() => setShowCancelModal(false), showCancelModal);

  const hasPartialShip = shippedItems.some((s) => s.shippedQty > 0);

  function initShipQtys() {
    const qtys: Record<string, number> = {};
    for (const item of dealItems) {
      const shipped = shippedItems.find((s) => s.productId === item.productId)?.shippedQty || 0;
      qtys[item.productId] = item.quantity - shipped;
    }
    setShipQtys(qtys);
  }

  async function callApi(payload: Record<string, unknown>, method = "PATCH") {
    setSaving(true);
    try {
      const res = await fetch(`/api/admin/warehouse/deals/${dealId}`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: method === "PATCH" ? JSON.stringify(payload) : undefined,
      });
      if (res.ok) {
        setShowCancelModal(false);
        setShowShipModal(false);
        router.refresh();
      } else {
        const data = await res.json().catch(() => ({}));
        alert(data.error || "Ошибка");
      }
    } catch (err) {
      console.error(err);
    }
    setSaving(false);
  }

  function handleCancelSubmit() {
    const reason = cancelReason === "Другая причина" ? customReason : cancelReason;
    callApi({ action: "cancel", reason: reason || null });
  }

  function handleDelete() {
    if (!confirm("Удалить заказ? Если товар уже отпущен, он вернётся на склад (сторно)."))
      return;
    callApi({}, "DELETE");
  }

  function handlePartialShip() {
    const items = Object.entries(shipQtys)
      .filter(([, qty]) => qty > 0)
      .map(([productId, quantity]) => ({ productId, quantity }));
    if (items.length === 0) {
      alert("Укажите количество хотя бы для одного товара");
      return;
    }
    callApi({ action: "post", shippedItems: items });
  }

  function handleUnship() {
    if (!confirm("Отменить отгрузку? Все отгруженные товары вернутся на склад."))
      return;
    callApi({ action: "unship" });
  }

  return (
    <div className="admin-status">
      {status === "new" && (
        <div className="admin-status__btns">
          <button
            type="button"
            onClick={() => {
              if (dealItems.length > 0) {
                initShipQtys();
                setShowShipModal(true);
              } else {
                if (hasShortage && !confirm("Товара на складе не хватает — остаток уйдёт в минус. Отпустить всё равно?"))
                  return;
                callApi({ action: "post" });
              }
            }}
            disabled={saving}
            className={`admin-status__btn ${paidEnough ? "admin-status__btn--primary" : "admin-status__btn--outline"}`}
            title={paidEnough ? "Списать товар со склада" : "Отпустить товар до оплаты"}
          >
            {saving ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle size={14} />}
            {paidEnough ? "Отпустить товар" : "Отпустить без оплаты"}
          </button>
          {hasPartialShip && (
            <button
              type="button"
              onClick={handleUnship}
              disabled={saving}
              className="admin-status__btn admin-status__btn--outline"
              title="Отменить отгрузку, вернуть товары на склад"
            >
              <RotateCcw size={14} /> Отменить отгрузку
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowCancelModal(true)}
            disabled={saving}
            className="admin-status__btn admin-status__btn--outline-red"
          >
            <XCircle size={14} /> Отменить
          </button>
          <button
            type="button"
            onClick={handleDelete}
            disabled={saving}
            className="admin-status__btn admin-status__btn--delete"
            title="Удалить заказ"
          >
            <Trash2 size={14} /> Удалить
          </button>
        </div>
      )}

      {status === "completed" && (
        <div className="admin-status__btns">
          {isArchive ? (
            <span
              className="admin-status__note"
              title="Архивный заказ из массовой загрузки — склад и банк не затрагиваются"
            >
              <Archive size={13} /> Архив (импорт) — склад не затрагивается
            </span>
          ) : (
            <button
              type="button"
              onClick={handleUnship}
              disabled={saving}
              className="admin-status__btn admin-status__btn--outline"
              title="Отменить отгрузку, вернуть товары на склад"
            >
              <RotateCcw size={14} /> Отменить отгрузку
            </button>
          )}
          {!isArchive && (
            <button
              type="button"
              onClick={() => setShowCancelModal(true)}
              disabled={saving}
              className="admin-status__btn admin-status__btn--outline-red"
            >
              <XCircle size={14} /> Отменить
            </button>
          )}
          <button
            type="button"
            onClick={handleDelete}
            disabled={saving}
            className="admin-status__btn admin-status__btn--delete"
            title={isArchive ? "Удалить архивный заказ" : "Удалить заказ"}
          >
            <Trash2 size={14} /> Удалить
          </button>
        </div>
      )}

      {status === "cancelled" && (
        <div className="admin-status__btns">
          <button
            type="button"
            onClick={handleDelete}
            disabled={saving}
            className="admin-status__btn admin-status__btn--delete"
            title="Удалить заказ"
          >
            <Trash2 size={14} /> Удалить
          </button>
        </div>
      )}

      {/* ── Модалка частичной отгрузки ── */}
      {showShipModal && (
        <ModalPortal>
          <div className="admin-modal-overlay">
            <div className="admin-modal" onClick={(e) => e.stopPropagation()}>
              <div className="admin-modal__head">
                <h3 className="admin-modal__title">Отгрузка товара</h3>
                <button type="button" onClick={() => setShowShipModal(false)} className="admin-modal__close" aria-label="Закрыть">
                  <X size={14} />
                </button>
              </div>
              <p className="admin-modal__desc">
                Укажите количество для отгрузки. Оставшиеся позиции останутся в заказе.
              </p>
              {hasShortage && (
                <div className="admin-order__close-reason" style={{ marginBottom: 12 }}>
                  Товара на складе не хватает, но отгрузка разрешена. Остаток уйдёт в минус
                  и покажет, сколько товара нужно довезти.
                </div>
              )}
              <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 14 }}>
                {dealItems.map((item) => {
                  const shipped = shippedItems.find((s) => s.productId === item.productId)?.shippedQty || 0;
                  const remaining = item.quantity - shipped;
                  return (
                    <div key={item.productId} className="admin-field" style={{ margin: 0 }}>
                      <label className="admin-label" style={{ display: "flex", justifyContent: "space-between" }}>
                        <span>{item.name}</span>
                        <span style={{ fontWeight: 400, color: "var(--adm-sand)" }}>
                          заказано: {item.quantity} {shipped > 0 && `· уже отгружено: ${shipped}`}
                        </span>
                      </label>
                      <input
                        type="number"
                        className="admin-input"
                        min={0}
                        max={remaining}
                        value={shipQtys[item.productId] ?? remaining}
                        onChange={(e) => setShipQtys((prev) => ({ ...prev, [item.productId]: Math.min(Number(e.target.value) || 0, remaining) }))}
                      />
                      <span className="admin-hint">Останется: {remaining - (shipQtys[item.productId] ?? remaining)} шт.</span>
                    </div>
                  );
                })}
              </div>
              <div className="admin-modal__actions">
                <button type="button" onClick={() => setShowShipModal(false)} className="admin-btn admin-btn--ghost" disabled={saving}>
                  Отмена
                </button>
                <button type="button" onClick={handlePartialShip} className="admin-btn admin-btn--primary" disabled={saving}>
                  {saving ? <Loader2 size={14} className="animate-spin" /> : <Truck size={14} />}
                  Отгрузить
                </button>
              </div>
            </div>
          </div>
        </ModalPortal>
      )}

      {/* ── Модалка отмены заказа ── */}
      {showCancelModal && (
        <ModalPortal>
          <div className="admin-modal-overlay">
            <div className="admin-modal">
              <div className="admin-modal__head">
                <h3 className="admin-modal__title">Отменить заказ</h3>
                <button type="button" onClick={() => setShowCancelModal(false)} className="admin-modal__close" aria-label="Закрыть">
                  <X size={14} />
                </button>
              </div>
              <p className="admin-modal__desc">
                {status === "completed" || hasPartialShip
                  ? "Заказ был отпущен (полностью или частично): товар вернётся на остатки склада (сторно)."
                  : "Заказ не проводился, остатки не изменятся."}
              </p>
              <div className="admin-radio-list">
                {CANCEL_REASONS.map((reason) => (
                  <label key={reason} className="admin-radio-item">
                    <input type="radio" name="deal-cancel-reason" value={reason}
                      checked={cancelReason === reason}
                      onChange={(e) => setCancelReason(e.target.value)} />
                    <span>{reason}</span>
                  </label>
                ))}
              </div>
              {cancelReason === "Другая причина" && (
                <textarea className="admin-textarea" placeholder="Укажите причину..."
                  value={customReason} onChange={(e) => setCustomReason(e.target.value)} rows={3} />
              )}
              <div className="admin-modal__actions">
                <button type="button" onClick={() => setShowCancelModal(false)} className="admin-btn admin-btn--ghost" disabled={saving}>
                  Назад
                </button>
                <button type="button" onClick={handleCancelSubmit} className="admin-btn admin-btn--danger"
                  disabled={saving || !cancelReason || (cancelReason === "Другая причина" && !customReason.trim())}>
                  {saving && <Loader2 size={14} className="animate-spin" />}
                  Отменить заказ
                </button>
              </div>
            </div>
          </div>
        </ModalPortal>
      )}
    </div>
  );
}
