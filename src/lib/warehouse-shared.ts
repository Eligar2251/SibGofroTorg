// src/lib/warehouse-shared.ts
// Shared types and pure logic functions for warehouse/bank.
// Safe for both Client and Server components.

import { includedVat, VAT_RATE, VAT_RATES } from "./vat";
export { includedVat, VAT_RATE, VAT_RATES } from "./vat";

export interface StockDocItem {
  productId: string;
  /** id варианта (если выбран в заказе/поступлении). NULL — без варианта. */
  variantId?: string | null;
  /** Snapshot имени варианта (на случай, если админ переименует). */
  variantName?: string | null;
  name: string;
  sku?: string | null;
  /** 
   * Базовое кол-во для списания склада — в рулонах/шт (может быть дробным 5.9).
   * Для резаных товаров: если продажа в метрах, сюда попадает base = meters / metersPerRoll
   */
  quantity: number;
  price: number;
  lineTotal: number;
  // ── Вариативность рулон / метры ──
  /** Единица продажи: roll | meter | piece (по умолчанию roll/piece) */
  unit?: 'roll' | 'meter' | 'piece' | null;
  /** Метров в рулоне на момент продажи (снапшот) */
  metersPerRoll?: number | null;
  /** Исходное кол-во в единице продажи (напр. 10 метров) */
  saleQuantity?: number | null;
  /** Цена за единицу продажи (напр. за метр) */
  salePrice?: number | null;
  /** Единица отмотки подпись, напр. 'м' */
  cutUnitName?: string | null;
}

export type CounterpartyRole = "supplier" | "customer";

export interface CounterpartyDetails {
  phone?: string | null;
  email?: string | null;
  inn?: string | null;
  kpp?: string | null;
  ogrn?: string | null;
  fullName?: string | null;
  shortName?: string | null;
  legalAddress?: string | null;
  taxSystem?: string | null;
  bankAccount?: string | null;
  bankName?: string | null;
  bankCity?: string | null;
  bik?: string | null;
  correspondentAccount?: string | null;
  address?: string | null;
  contactName?: string | null;
}

export interface Counterparty extends CounterpartyDetails {
  id: string;
  name: string;
  normalizedName: string;
  roles: CounterpartyRole[];
  supplierPrices?: Record<string, number>;
  /** Вариант цены контрагента: обычный / спец (скидка) / эксклюзив (скидка больше). */
  priceTier?: PriceTier;
  /**
   * Контрагент рассчитывается наличными (галочка «за наличку» в карточке).
   * Его заказы отдельно выводятся кнопкой «Касса» в архиве заказов, а в
   * новом заказе способ оплаты подставляется «Наличные» автоматически.
   */
  isCash?: boolean;
  comment?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

// ── Варианты цен (ценовые уровни контрагентов) ──────────────
// «Обычная» — цена как в карточке товара (все по умолчанию).
// «Спец» и «Эксклюзив» — скидка от цены продажи; проценты задаются
// в настройках админки (price_tier_special_discount /
// price_tier_exclusive_discount) и применяются при оформлении заказа.
export type PriceTier = "regular" | "special" | "exclusive";

export const PRICE_TIER_IDS: readonly PriceTier[] = ["regular", "special", "exclusive"];

export function normalizePriceTier(value: unknown): PriceTier {
  return value === "special" || value === "exclusive" ? value : "regular";
}

/** Скидки уровней из настроек (дефолты: спец 5%, эксклюзив 10%). */
export function getPriceTierDiscounts(
  settings: Record<string, string | undefined> | null | undefined
): { special: number; exclusive: number } {
  const parse = (raw: string | undefined, fallback: number) => {
    const trimmed = String(raw ?? "").trim();
    if (!trimmed) return fallback;
    const n = Number(trimmed.replace(",", "."));
    return Number.isFinite(n) && n >= 0 && n <= 100 ? Math.round(n * 100) / 100 : fallback;
  };
  return {
    special: parse(settings?.price_tier_special_discount, 5),
    exclusive: parse(settings?.price_tier_exclusive_discount, 10),
  };
}

export function priceTierDiscountPercent(
  tier: PriceTier | null | undefined,
  discounts: { special: number; exclusive: number }
): number {
  if (tier === "special") return discounts.special;
  if (tier === "exclusive") return discounts.exclusive;
  return 0;
}

/** Цена со скидкой уровня (округление до копеек). */
export function applyTierDiscount(price: number, discountPercent: number): number {
  if (!Number.isFinite(price) || price <= 0) return price;
  const pct = Math.min(100, Math.max(0, Number(discountPercent) || 0));
  return Math.round(price * (1 - pct / 100) * 100) / 100;
}

export type ReceiptStatus = "draft" | "posted";

/** Закрытие с недопоставкой архивирует документ, но не означает полную приёмку. */
export function isReceiptArchived(
  receipt: Pick<WarehouseReceipt, "status" | "transportFinishedAt">
): boolean {
  return receipt.status === "posted" || Boolean(receipt.transportFinishedAt);
}

/** Ручная продажа товара на реализации (плюс к автоподсчёту по отгрузкам). */
export interface ConsignmentManualSale {
  id: string;
  receiptId: string;
  productId: string;
  productName: string;
  quantity: number;
  comment?: string | null;
  updatedAt?: string | null;
}

export interface WarehouseReceipt extends CounterpartyDetails {
  id: string;
  number: number;
  date: string;
  supplier: string;
  status: ReceiptStatus;
  counterpartyId?: string | null;
  comment?: string | null;
  /** Номер счёта от поставщика (для платёжного поручения). */
  invoiceNumber?: string | null;
  /** Дата счёта от поставщика (для назначения платежа). */
  invoiceDate?: string | null;
  /** Поставка товара на реализацию: продажи учитываются по закупочной цене. */
  isConsignment?: boolean;
  items: StockDocItem[];
  /** Накопительно принято на склад по позициям; пусто у непроведённой поставки. */
  receivedItems?: { productId: string; name?: string; receivedQty: number }[];
  total: number;
  bankAdjustment: number;
  vatRate: number;
  vatAmount: number;
  linkedDealIds?: string[];
  linkedDealNumbers?: number[];
  /**
   * TRUE — товар по поставке забираем нашим транспортом («Заберём сами»):
   * поставка встаёт в очередь перевозок учёта и едет в путевом листе как
   * «забор груза». FALSE — самопривоз поставщика.
   */
  needsTransport?: boolean;
  /** Желаемая дата забора (подсказка диспетчеру, необязательно). */
  transportPlannedDate?: string | null;
  /** Когда недопоставка была подтверждена как окончательная (перевозка закрыта). */
  transportFinishedAt?: string | null;
  /** Уже оплаченные излишки по товарам: [{productId, paidQty, paidAt}]. */
  paidOverdeliveryItems?: {
    productId: string;
    paidQty: number;
    paidAt?: string | null;
  }[];
  createdAt?: string | null;
  updatedAt?: string | null;
}

export type ReceiptDebtDirection = "supplier_owes" | "we_owe";

/** Открытая задолженность по количеству в приходном ордере. */
export interface ReceiptDebtRow {
  key: string;
  receiptId: string;
  receiptNumber: number;
  receiptDate: string;
  supplierName: string;
  productId: string;
  productName: string;
  direction: ReceiptDebtDirection;
  quantity: number;
  unitPrice: number;
  amount: number;
}

/**
 * Строит долги по расхождениям поставок.
 * Недостача попадает в реестр только после явного завершения перевозки;
 * за принятый сверх заказа товар долг виден сразу, пока не отмечен оплаченным.
 */
export function buildReceiptDebtRows(receipts: WarehouseReceipt[]): ReceiptDebtRow[] {
  const debts: ReceiptDebtRow[] = [];
  const roundQty = (value: number) => Math.round(value * 1000) / 1000;
  const roundMoney = (value: number) => Math.round(value * 100) / 100;

  for (const receipt of receipts || []) {
    const ordered = new Map<string, { name: string; quantity: number; total: number; fallbackPrice: number }>();
    for (const item of receipt.items || []) {
      const productId = String(item.productId || "");
      if (!productId) continue;
      const quantity = Math.max(0, Number(item.quantity) || 0);
      const lineTotal = Math.max(
        0,
        Number(item.lineTotal) || quantity * Math.max(0, Number(item.price) || 0)
      );
      const row = ordered.get(productId) || {
        name: String(item.name || "Товар"),
        quantity: 0,
        total: 0,
        fallbackPrice: Math.max(0, Number(item.price) || 0),
      };
      row.quantity += quantity;
      row.total += lineTotal;
      if (!row.name && item.name) row.name = String(item.name);
      ordered.set(productId, row);
    }

    const received = new Map<string, number>();
    const receivedRows = Array.isArray(receipt.receivedItems) ? receipt.receivedItems : [];
    const receivedSource =
      receivedRows.length > 0
        ? receivedRows
        : receipt.status === "posted"
          ? (receipt.items || []).map((item) => ({
              productId: item.productId,
              receivedQty: item.quantity,
            }))
          : [];
    for (const item of receivedSource) {
      const productId = String(item.productId || "");
      const quantity = Math.max(0, Number(item.receivedQty) || 0);
      if (!productId || quantity <= 0) continue;
      received.set(productId, (received.get(productId) || 0) + quantity);
    }

    const paidOverdelivery = new Map<string, number>();
    for (const item of receipt.paidOverdeliveryItems || []) {
      const productId = String(item.productId || "");
      if (!productId) continue;
      paidOverdelivery.set(
        productId,
        (paidOverdelivery.get(productId) || 0) + Math.max(0, Number(item.paidQty) || 0)
      );
    }

    for (const [productId, orderedRow] of ordered) {
      const orderedQty = Math.max(0, orderedRow.quantity);
      if (orderedQty <= 0) continue;
      const receivedQty = Math.max(0, received.get(productId) || 0);
      const rawUnitPrice =
        orderedRow.total > 0
          ? orderedRow.total / orderedQty
          : orderedRow.fallbackPrice;
      const unitPrice = roundMoney(rawUnitPrice);
      const common = {
        receiptId: receipt.id,
        receiptNumber: Number(receipt.number) || 0,
        receiptDate: String(receipt.date || ""),
        supplierName: String(receipt.supplier || "Поставщик не указан"),
        productId,
        productName: orderedRow.name || "Товар",
        unitPrice,
      };

      const shortage = receipt.transportFinishedAt
        ? roundQty(Math.max(0, orderedQty - receivedQty))
        : 0;
      if (shortage > 0.0009) {
        debts.push({
          ...common,
          key: `${receipt.id}:supplier_owes:${productId}`,
          direction: "supplier_owes",
          quantity: shortage,
          amount: roundMoney(shortage * rawUnitPrice),
        });
      }

      const overdelivery = Math.max(0, receivedQty - orderedQty);
      const unpaidOverdelivery = roundQty(
        Math.max(0, overdelivery - (paidOverdelivery.get(productId) || 0))
      );
      if (unpaidOverdelivery > 0.0009) {
        debts.push({
          ...common,
          key: `${receipt.id}:we_owe:${productId}`,
          direction: "we_owe",
          quantity: unpaidOverdelivery,
          amount: roundMoney(unpaidOverdelivery * rawUnitPrice),
        });
      }
    }
  }

  return debts.sort(
    (a, b) =>
      b.receiptDate.localeCompare(a.receiptDate) ||
      b.receiptNumber - a.receiptNumber ||
      a.productName.localeCompare(b.productName, "ru-RU")
  );
}

/* ── Поставки в перевозках («Заберём сами») ───────────────
   Поставка (приходный ордер) с needs_transport попадает в ту же очередь
   «Ожидают формирования», что заказы ЗК и макулатура: забор груза у
   поставщика. Груз точки — остаток по приёмке (заказано − уже принято). */

/** Остаток по позиции поставки: сколько ещё не принято на склад. */
export function receiptRemainingQty(
  receipt: Pick<WarehouseReceipt, "items" | "receivedItems" | "status">,
  productId: string
): number {
  const ordered = (receipt.items || [])
    .filter((item) => String(item.productId) === String(productId))
    .reduce((sum, item) => sum + Math.max(0, Number(item.quantity) || 0), 0);
  const received = (receipt.receivedItems || [])
    .filter((item) => String(item.productId) === String(productId))
    .reduce((sum, item) => sum + Math.max(0, Number(item.receivedQty) || 0), 0);
  return Math.max(0, ordered - received);
}

/** Позиции поставки с остатком к приёмке — груз для точки маршрута. */
export function receiptRemainingLines(
  receipt: Pick<WarehouseReceipt, "items" | "receivedItems" | "status">
): { productId: string; name: string; qty: number; orderedQty: number }[] {
  const seen = new Set<string>();
  const out: { productId: string; name: string; qty: number; orderedQty: number }[] = [];
  for (const item of receipt.items || []) {
    const productId = String(item.productId || "");
    if (!productId || seen.has(productId)) continue;
    seen.add(productId);
    const remaining = receiptRemainingQty(receipt, productId);
    if (remaining <= 0.0009) continue;
    out.push({
      productId,
      name: String(item.name || ""),
      qty: remaining,
      orderedQty: remaining,
    });
  }
  return out;
}

/** Поставка ждёт перевозки: помечена «Заберём сами» и не принята полностью. */
export function receiptNeedsTransport(
  receipt: Pick<WarehouseReceipt, "needsTransport" | "status">
): boolean {
  return Boolean(receipt.needsTransport) && receipt.status !== "posted";
}

/** Документ поставки, ожидающий перевозки (для конструктора рейса). */
export interface ReceiptTransportQueueDoc {
  id: string;
  number: number;
  supplierName: string;
  contactName: string | null;
  phone: string | null;
  address: string | null;
  /** Комментарий документа — водителю как заметка на точке. */
  note: string | null;
  date: string;
  /** Желаемая дата забора (если указана). */
  plannedDate: string | null;
  lines: { productId: string; name: string; qty: number; orderedQty: number }[];
}

/** Подпись поставки в очереди и в путевом листе: «ПО-12». */
export function receiptQueueDocLabel(doc: Pick<ReceiptTransportQueueDoc, "number">): string {
  return `ПО-${doc.number}`;
}

/** Поставки, уже лежащие точками в активных (черновик/в пути) перевозках. */
export function receiptTakenIdsFromTransports(
  transports:
    | {
        status: string;
        items?: { receiptId?: string | null }[] | null;
      }[]
    | null
    | undefined
): Set<string> {
  const taken = new Set<string>();
  for (const t of transports || []) {
    if (t.status !== "draft" && t.status !== "active") continue;
    for (const it of t.items || []) {
      if (it?.receiptId) taken.add(String(it.receiptId));
    }
  }
  return taken;
}

/**
 * Очередь «ожидают формирования» по поставкам: помечены «Заберём сами»,
 * ещё не приняты полностью и не взяты в активный рейс. Сортировка —
 * сначала с желаемой датой забора (раньше — выше), затем по номеру.
 */
export function buildReceiptTransportQueue(args: {
  receipts: WarehouseReceipt[];
  takenIds: Set<string>;
}): ReceiptTransportQueueDoc[] {
  const out: ReceiptTransportQueueDoc[] = [];
  for (const r of args.receipts) {
    if (!receiptNeedsTransport(r)) continue;
    if (args.takenIds.has(String(r.id))) continue;
    const lines = receiptRemainingLines(r);
    if (lines.length === 0) continue;
    out.push({
      id: String(r.id),
      number: Number(r.number) || 0,
      supplierName: r.supplier || "Без имени",
      contactName: r.contactName ?? null,
      phone: r.phone ?? null,
      address: r.address ?? null,
      note: r.comment ?? null,
      date: String(r.date || "").slice(0, 10),
      plannedDate: r.transportPlannedDate ? String(r.transportPlannedDate).slice(0, 10) : null,
      lines,
    });
  }
  const rank = (d: ReceiptTransportQueueDoc) => d.plannedDate || `~${d.date}`;
  out.sort((a, b) => rank(a).localeCompare(rank(b)) || a.number - b.number);
  return out;
}

export type DealStatus = "new" | "completed" | "cancelled";

export interface CustomerDeal extends CounterpartyDetails {
  id: string;
  number: number;
  date: string;
  customerName: string;
  counterpartyId?: string | null;
  customerPhone?: string | null;
  comment?: string | null;
  items: StockDocItem[];
  total: number;
  bankAdjustment: number;
  vatRate: number;
  vatAmount: number;
  status: DealStatus;
  cancelReason?: string | null;
  /** Выставлен счёт / товар зарезервирован за клиентом. */
  isReserved?: boolean;
  /** Есть ли доставка у заказа учёта */
  hasDelivery?: boolean;
  deliveryType?: "free" | "paid" | null;
  deliveryCost?: number | null;
  deliveryAddress?: string | null;
  deliveryPlannedDate?: string | null;
  deliveryReleasedAt?: string | null;
  deliveryNote?: string | null;
  deliveryContact?: string | null;
  deliveryPhone?: string | null;
  /** Водитель, назначенный на доставку */
  deliveryDriverId?: string | null;
  deliveryDriverName?: string | null;
  /** Частично отгруженные товары: [{productId, name, shippedQty}] */
  shippedItems?: { productId: string; name?: string; shippedQty: number }[];
  /** Количество товара, запланированное к доставке: [{productId, name, quantity}] */
  deliveryItems?: { productId: string; name: string; quantity: number }[];
  /**
   * Хознужды: списание товара на собственные нужды без оплаты.
   * Итог может быть 0, входящий счёт в банке не создаётся,
   * склад списывается как обычно.
   */
  isInternal?: boolean;
  /** Архивный заказ из массовой загрузки (старые проведённые заказы вне складского учёта). */
  isArchive?: boolean;
  /** Комментарий к партии импорта архивных заказов. */
  archiveNote?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

export type BankPaymentType =
  | "regular"
  | "refund"
  | "cash"
  | "transfer"
  | "deposit"
  | "ym_card"
  | "vm_card"
  | "advertising"   // Реклама
  | "website"       // Сайт/хостинг
  | "monthly";      // Ежемесячные платежи (коммунальные, подписки)

export type BankAccountId = "cash" | "bank" | "ym_card" | "vm_card";

/** Внутренний перевод денег между счетами компании. Не является доходом или расходом. */
export interface BankAccountTransfer {
  id: string;
  number: number;
  date: string;
  fromAccount: BankAccountId;
  toAccount: BankAccountId;
  amount: number;
  comment?: string | null;
  createdBy?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

/**
 * Прямая правка денежного счёта владельцем: документ не создаётся,
 * деньги просто добавляются (+delta) или исчезают (−delta).
 * Записи хранятся в таблице `money_adjustments` и подмешиваются в расчёт
 * балансов (getBankSummary / getCashCarryoverSummary).
 */
export interface MoneyAdjustment {
  id: string;
  account: BankAccountId;
  /** Положительная — деньги пришли, отрицательная — списаны. */
  delta: number;
  /** Дата (YYYY-MM-DD), с которой правка действует. */
  date: string;
  /** Комментарий владельца. Для остальных ролей скрыт. */
  note?: string | null;
  createdBy?: string | null;
  createdAt?: string | null;
  /** Остаток счёта после правки (снимок для журнала владельца). */
  balanceAfter?: number | null;
  /**
   * Подпись для кассового регистра. Владелец видит «Правка владельца»,
   * остальные роли — нейтральное «Прочее», чтобы не раскрывать источник.
   */
  label?: string | null;
}

/** Все денежные счета компании в фиксированном порядке. */
export const MONEY_ACCOUNT_IDS: readonly BankAccountId[] = [
  "cash",
  "bank",
  "ym_card",
  "vm_card",
];

export const BANK_ACCOUNT_LABELS: Record<BankAccountId, string> = {
  cash: "Наличные",
  bank: "Расчётный счёт",
  ym_card: "Карта ЮМ",
  vm_card: "Карта В.М.",
};

export interface BankPayment {
  id: string;
  number: number;
  date: string;
  direction: "incoming" | "outgoing";
  type?: BankPaymentType;
  /** Предвыбор сдачи кассы для наличного входящего платежа. */
  cashDestination?: CashKind | null;
  counterparty: string;
  counterpartyId?: string | null;
  dealIds: string[];
  dealNumbers: number[];
  receiptIds: string[];
  receiptNumbers: number[];
  amount: number;
  invoiceNumber?: string | null;
  vatRate: number;
  vatAmount: number;
  isPaid: boolean;
  /** Если true, платёж проведён, но не учитывается в текущем балансе (старый учёт) */
  excludeFromBalance?: boolean;
  /** Закупка, к которой отнесён платёж (см. модуль «Закупки»). */
  purchasePlanId?: string | null;
  paidAt?: string | null;
  comment?: string | null;
  /** Назначение платежа (для выгрузки в 1С/Клиент-Банк). */
  paymentPurpose?: string | null;
  /** Очерёдность платежа (поле 21 платёжного поручения), по умолч. 5. */
  paymentPriority?: number;
  /** Вид платежа (поле 5: "01" — электронно). */
  paymentKind?: string | null;
  /** Когда был выгружен в 1С/Клиент-Банк (дата iso YYYY-MM-DD). */
  exportedAt?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

export interface WarehouseStockRow {
  id: string;
  name: string;
  sku: string | null;
  stockQty: number;
  stockWarnQty?: number | null;
  inStock: boolean;
  price: number | null;
  priceWholesale: number | null;
  purchasePrice?: number | null;
  isVisible: boolean;
  /** TRUE — позиция-услуга: остаток не ведётся, в «Остатках» не показывается. */
  isService?: boolean;
  // Вариативность
  isCuttable?: boolean | null;
  cutMetersPerRoll?: number | null;
  cutPricePerMeter?: number | null;
  cutUnitName?: string | null;
  /** Габариты товара в мм (или в иных единицах из dimensionUnit).
   *  Подхватываются в ревизию склада, чтобы кладовщик мог
   *  пересчитать остатки по позициям и сразу видеть, что именно
   *  он считает — ящик 670×370×370, а не абстрактный SKU. */
  dimensionLength?: number | null;
  dimensionWidth?: number | null;
  dimensionHeight?: number | null;
  dimensionUnit?: string | null;
  dimensionValues?: import("@/lib/dimension-profiles").DimensionValue[] | null;
}

 // ── Хелперы для резаных товаров ──
export function getCuttableBreakdown(stockRolls: number, metersPerRoll: number | null | undefined) {
  const rolls = Math.max(0, Number(stockRolls) || 0);
  const mpr = Math.max(0, Number(metersPerRoll) || 0);
  if (!mpr) return { fullRolls: Math.floor(rolls), remainderMeters: 0, totalMeters: rolls, rolls };
  const fullRolls = Math.floor(rolls + 1e-9);
  const remainderMeters = Math.round((rolls - fullRolls) * mpr * 100) / 100;
  const totalMeters = Math.round(rolls * mpr * 100) / 100;
  return { fullRolls, remainderMeters, totalMeters, rolls };
}

export function formatCuttableStock(stockRolls: number, metersPerRoll: number | null | undefined, unitName?: string | null) {
  const { fullRolls, remainderMeters, totalMeters } = getCuttableBreakdown(stockRolls, metersPerRoll);
  const u = unitName || 'м';
  if (!metersPerRoll) return `${Number(stockRolls || 0).toLocaleString('ru-RU')} шт.`;
  if (remainderMeters > 0.009) return `${fullRolls} рул. + ${remainderMeters} ${u} (${totalMeters} ${u} всего)`;
  return `${fullRolls} рул. · ${totalMeters} ${u}`;
}

export function getStockItemBaseQuantity(item: { quantity?: number; baseQuantity?: number; saleQuantity?: number; unit?: string | null; metersPerRoll?: number | null } & any): number {
  if (item == null) return 0;
  // quantity уже base
  const q = Number(item.quantity);
  if (Number.isFinite(q) && q > 0) return q;
  // fallback: saleQuantity / mpr
  if (item.unit === 'meter' && item.metersPerRoll) {
    const sale = Number(item.saleQuantity);
    const mpr = Number(item.metersPerRoll);
    if (sale > 0 && mpr > 0) return sale / mpr;
  }
  return 0;
}

export function getStockItemDisplaySale(item: StockDocItem): { saleQty: number; unit: 'roll'|'meter'|'piece'; pricePerSale: number; metersPerRoll?: number | null } {
  const base = Number(item.quantity) || 0;
  const isRoll = (item.unit as any) === 'roll' && Boolean((item as any).isCuttable || item.metersPerRoll);
  const unit = (item.unit as any) === 'meter' ? 'meter' : isRoll ? 'roll' : 'piece';
  const mpr = item.metersPerRoll != null ? Number(item.metersPerRoll) : null;
  const saleQty = item.saleQuantity != null ? Number(item.saleQuantity) : (unit === 'meter' && mpr ? base * mpr : base);
  const pricePerSale = item.salePrice != null ? Number(item.salePrice) : Number(item.price) || 0;
  return { saleQty, unit, pricePerSale, metersPerRoll: mpr };
}


/** Строка поступления в расширенной складской сводке товара. */
export interface ProductStockReceiptHistory {
  id: string;
  number: number;
  date: string;
  supplier: string;
  status: ReceiptStatus;
  /** Фактически уже принято на склад (может быть больше заказанного — перепоставка). */
  quantity: number;
  /** Заказано у поставщика. */
  orderedQty?: number;
  /** Принято сверх заказа; за количество возникает отдельный долг поставщику. */
  overQty?: number;
  /** Осталось принять. */
  remainingQty?: number;
  unitPrice: number;
  lineTotal: number;
}

/** Строка заказа в расширенной складской сводке товара. */
export interface ProductStockDealHistory {
  id: string;
  number: number;
  date: string;
  customerName: string;
  status: DealStatus;
  orderedQty: number;
  shippedQty: number;
  /** Сколько ещё нужно отгрузить. Для отменённого заказа всегда 0. */
  remainingQty: number;
  unitPrice: number;
}

/**
 * Полная история одной складской позиции.
 *
 * `ownStockQty` — расчётный остаток, который не объясняется проведёнными
 * поступлениями: текущий остаток + все отгрузки − проведённые поступления.
 * Положительное значение показываем как «Наши остатки» (товар внесли
 * вручную/он был до начала учёта), отрицательное — как недостачу по учёту.
 */
export interface ProductStockSummary {
  productId: string;
  productName: string;
  sku: string | null;
  /** Общая закупочная цена из карточки товара — фолбэк для маржи,
      когда поставок по товару ещё нет. */
  purchasePrice?: number | null;
  currentStockQty: number;
  receipts: ProductStockReceiptHistory[];
  deals: ProductStockDealHistory[];
  assemblies?: Array<{
    id: string;
    number: number;
    date: string;
    kind: "assembly" | "disassembly";
    role: "spent" | "produced";
    qtyChange: number;
    unitCost: number | null;
    counterpartLabel: string;
    comment: string | null;
  }>;
  assembledInQty?: number;
  assembledOutQty?: number;
  postedReceiptQty: number;
  draftReceiptQty: number;
  orderedQty: number;
  shippedQty: number;
  pendingOrderQty: number;
  /** Нехватка текущего остатка для всех ещё не отгруженных заказов. */
  shortageQty: number;
  /** Ручной/начальный остаток; отрицательное значение = расхождение. */
  ownStockQty: number;
}

export interface CounterpartyBalance {
  name: string;
  type: "customer" | "supplier";
  docsTotal: number;
  paidTotal: number;
  balance: number;
  lastPaymentDate: string | null;
  docsCount: number;
}

/** Сотрудник для учёта зарплат */
export interface Employee {
  id: string;
  name: string;
  position?: string | null;
  phone?: string | null;
  comment?: string | null;
  /**
   * Номер строки в таблице зарплат: меньше — выше. Задаётся
   * пользователем перетаскиванием строки; пока миграция не применена,
   * остаётся пустым и порядок держится по дате создания.
   */
  sortOrder?: number | null;
  createdAt?: string | null;
}

/**
 * Счёт, с которого выплачивается зарплата.
 *  · cash — наличная касса учёта;
 *  · bank — р/с (фактически «Аренда → карта», см. isRentSalaryComment);
 *  · ym_card — карта ЮМ (в БД source=bank + тег [Карта ЮМ]);
 *  · vm_card — карта В.М. (в БД source=bank + тег [Карта В.М.]);
 *  · wastepaper — наличка макулатуры (в БД source=cash + тег [Макулатура]).
 *    Такая выплата НЕ трогает кассу учёта: деньги уходят из наличной
 *    кассы отдельного модуля «Учёт макулатуры» и отражаются там расходом.
 *  · wastepaper_bank — безнал макулатуры (в БД source=bank + тег
 *    [Макулатура]): расход безналичного счёта модуля макулатуры.
 *  · wastepaper_third — сторонние деньги макулатуры (в БД source=bank +
 *    теги [Макулатура] [Сторонние:откуда]): выплата из средств, которые
 *    в кассу/на счёт модуля не попадали; «откуда» — пометка источника.
 * Все три wastepaper_* — счета модуля «Учёт макулатура», балансы СГТ они
 * не трогают (см. isWastepaperSalary).
 */
export type SalarySource =
  | "cash"
  | "bank"
  | "ym_card"
  | "vm_card"
  | "wastepaper"
  | "wastepaper_bank"
  | "wastepaper_third";

/** Счёт модуля макулатуры, с которого идёт зарплата wastepaper_*. */
export type WastepaperSalaryAccount = "cash" | "bank" | "third_party";

/** Источники зарплат модуля «Учёт макулатура» (в порядке кнопок формы). */
export const WASTEPAPER_SALARY_SOURCES: readonly SalarySource[] = [
  "wastepaper",
  "wastepaper_bank",
  "wastepaper_third",
];

export function isWastepaperSalarySource(source: unknown): source is "wastepaper" | "wastepaper_bank" | "wastepaper_third" {
  return source === "wastepaper" || source === "wastepaper_bank" || source === "wastepaper_third";
}

/** Источник зарплаты макулатуры по счёту модуля (и обратно — см. wastepaperSalaryAccount). */
export function wastepaperSalarySourceFor(account: WastepaperSalaryAccount): SalarySource {
  return account === "bank" ? "wastepaper_bank" : account === "third_party" ? "wastepaper_third" : "wastepaper";
}

/** Начисление/выплата зарплаты сотруднику */
export interface Salary {
  id: string;
  employeeId: string | null;
  employeeName: string;
  amount: number;
  /** Плановая/фактическая дата выплаты. */
  date: string;
  /** Расчётный месяц зарплаты (YYYY-MM), может отличаться от даты выплаты. */
  periodMonth?: string | null;
  /** cash = касса (наличные), bank = расчётный счёт (безнал) */
  source: SalarySource;
  isPaid: boolean;
  paidAt?: string | null;
  comment?: string | null;
  createdAt?: string | null;
}

/** Служебные теги в комментарии зарплаты. */
export const SALARY_RENT_TAG = "[Аренда]";
export const SALARY_EXCLUDE_BALANCE_TAG = "[Вне баланса]";
export const SALARY_DEBT_PAYMENT_TAG = "[Долг]";
export const SALARY_YM_CARD_TAG = "[Карта ЮМ]";
export const SALARY_YM_CARD_TAG_SHORT = "[ЮМ]";
/** Вторая карта — «Карта В.М.»: отдельный счёт, как и карта ЮМ. */
export const SALARY_VM_CARD_TAG = "[Карта В.М.]";
export const SALARY_VM_CARD_TAG_SHORT = "[В.М.]";
/** Выплата из денег макулатуры (отдельный модуль учёта). */
export const SALARY_WASTEPAPER_TAG = "[Макулатура]";
/**
 * Зарплата макулатуры из сторонних средств: [Сторонние:откуда] (или просто
 * [Сторонние], если источник не указан). Пишется только вместе с
 * [Макулатура]; в БД такая запись хранится с source="bank".
 */
export const SALARY_WASTEPAPER_THIRD_TAG_PREFIX = "Сторонние";
const SALARY_WASTEPAPER_THIRD_TAG_RE = /\[Сторонние(?::([^\]]*))?\]/g;
/** Расчётный месяц хранится служебной пометкой — миграция БД не нужна. */
export const SALARY_PERIOD_TAG_PREFIX = "Период:";
const SALARY_PERIOD_TAG_RE = /\[Период:(\d{4}-\d{2})\]/g;
// composeSalaryComment пишет тег без «#» ([Цвет:2563eb]), поэтому «#» в
// разборе необязателен — иначе цвет не читался, а тег оставался в тексте.
const SALARY_COLOR_TAG_RE = /\[Цвет:#?([0-9a-fA-F]{3,8})\]/g;

function salaryHasTag(comment: string | null | undefined, tag: string): boolean {
  return (comment || "").includes(tag);
}

/** Выплата прошла по схеме «с аренды на карту» или с source="bank" (если это не карта ЮМ). ЗП с р/с банка не платится, только аренда. */
export function isRentSalaryComment(comment: string | null | undefined, source?: string | null): boolean {
  if (salaryHasTag(comment, SALARY_RENT_TAG)) return true;
  if (
    source === "bank" &&
    !isYmCardSalaryComment(comment) &&
    !isVmCardSalaryComment(comment)
  ) {
    return true;
  }
  return false;
}

/**
 * Выплата наличными из кассы макулатуры. В БД такая запись хранится как
 * source="cash" + тег [Макулатура]: наличную кассу учёта она не уменьшает,
 * зато попадает расходом «Наличка» в финансы модуля «Учёт макулатуры».
 */
export function isWastepaperSalaryComment(comment: string | null | undefined): boolean {
  return salaryHasTag(comment, SALARY_WASTEPAPER_TAG);
}

/** Выплата из денег макулатуры (любой её счёт) — по виртуальному source или по тегу. */
export function isWastepaperSalary(
  salary: Pick<Salary, "comment"> & { source?: string | null }
): boolean {
  return isWastepaperSalarySource(salary.source) || isWastepaperSalaryComment(salary.comment);
}

/** Есть ли в комментарии пометка «сторонние средства» ([Сторонние…]). */
export function isWastepaperThirdPartySalaryComment(comment: string | null | undefined): boolean {
  return new RegExp(SALARY_WASTEPAPER_THIRD_TAG_RE.source).test(String(comment || ""));
}

/** Снимает тег [Сторонние…] (смена счёта макулатуры со «сторонних» на другой). */
export function stripSalaryThirdPartyTag(comment: string | null | undefined): string {
  return String(comment || "").replace(SALARY_WASTEPAPER_THIRD_TAG_RE, "").replace(/\s+/g, " ").trim();
}

/** Откуда пришли сторонние деньги (текст из тега [Сторонние:…]), иначе "". */
export function getSalaryThirdPartyOrigin(comment: string | null | undefined): string {
  const match = String(comment || "").match(new RegExp(SALARY_WASTEPAPER_THIRD_TAG_RE.source));
  return String(match?.[1] || "").trim();
}

/**
 * Счёт модуля макулатуры, с которого идёт зарплата: по виртуальному
 * source (наличка / безнал / сторонние), для «сырых» записей из БД — по
 * тегам и source БД. null — зарплата не из макулатуры.
 */
export function wastepaperSalaryAccount(
  salary: Pick<Salary, "comment"> & { source?: string | null }
): WastepaperSalaryAccount | null {
  if (salary.source === "wastepaper_third") return "third_party";
  if (salary.source === "wastepaper_bank") return "bank";
  if (salary.source === "wastepaper") return "cash";
  if (!isWastepaperSalaryComment(salary.comment)) return null;
  if (isWastepaperThirdPartySalaryComment(salary.comment)) return "third_party";
  return salary.source === "bank" ? "bank" : "cash";
}

/** Подпись счёта макулатуры: «наличные» / «безнал» / «сторонние». */
export function wastepaperSalaryAccountLabel(account: WastepaperSalaryAccount | null): string {
  return account === "bank" ? "безнал" : account === "third_party" ? "сторонние" : "наличные";
}

/**
 * Короткая подпись источника зарплаты для списков учёта:
 * «касса», «карта ЮМ», «банк», «макулатура (наличные/безнал/сторонние)».
 */
export function salarySourceShortLabel(
  salary: Pick<Salary, "comment"> & { source?: string | null }
): string {
  const wpAccount = wastepaperSalaryAccount(salary);
  if (wpAccount) return `макулатура (${wastepaperSalaryAccountLabel(wpAccount)})`;
  if (salary.source === "cash") return "касса";
  if (salary.source === "ym_card") return "карта ЮМ";
  if (salary.source === "vm_card") return "карта В.М.";
  return "банк";
}

/** Историческая выплата: показывается в ЗП, но не влияет на текущий баланс. */
export function isSalaryExcludedFromBalance(comment: string | null | undefined): boolean {
  return salaryHasTag(comment, SALARY_EXCLUDE_BALANCE_TAG);
}

/** Выплата относится к долгу, а не к зарплате текущего месяца. */
export function isDebtSalaryComment(comment: string | null | undefined): boolean {
  return salaryHasTag(comment, SALARY_DEBT_PAYMENT_TAG);
}

/**
 * Расчётный месяц зарплаты. Для старых записей без пометки совпадает с
 * месяцем даты — их учёт остаётся ровно таким, каким был раньше.
 */
export function getSalaryPeriodMonth(
  comment: string | null | undefined,
  fallbackDate?: string | null
): string {
  const match = String(comment || "").match(/\[Период:(\d{4}-\d{2})\]/);
  if (match?.[1]) return match[1];
  return String(fallbackDate || "").slice(0, 7);
}

/** Кастомный цвет плитки зарплаты из комментария (без миграции БД). */
export function getSalaryColor(comment: string | null | undefined): string | null {
  const match = String(comment || "").match(/\[Цвет:#?([0-9a-fA-F]{3,8})\]/);
  if (!match?.[1]) return null;
  const hex = match[1].toLowerCase();
  // Раньше в форме создания зарплаты был захардкожен дефолт #2563eb,
  // который записывался в комментарий каждой созданной записи.
  // Игнорируем его, чтобы касса и аренда в плане окрашивались по своим счетам.
  if (hex === "2563eb") return null;
  return `#${hex}`;
}

/** Убирает служебные теги из комментария для отображения в UI. */
export function stripSalaryMetaTags(comment: string | null | undefined): string {
  return String(comment || "")
    .replaceAll(SALARY_RENT_TAG, "")
    .replaceAll(SALARY_EXCLUDE_BALANCE_TAG, "")
    .replaceAll(SALARY_DEBT_PAYMENT_TAG, "")
    .replaceAll(SALARY_YM_CARD_TAG, "")
    .replaceAll(SALARY_YM_CARD_TAG_SHORT, "")
    .replaceAll(SALARY_WASTEPAPER_TAG, "")
    .replace(SALARY_WASTEPAPER_THIRD_TAG_RE, "")
    .replace(SALARY_PERIOD_TAG_RE, "")
    .replace(SALARY_COLOR_TAG_RE, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Собирает комментарий зарплаты с нужными служебными тегами. */
export function composeSalaryComment(options: {
  comment?: string | null;
  rent?: boolean;
  excludeFromBalance?: boolean;
  debtPayment?: boolean;
  ymCard?: boolean;
  /** Вторая карта — «Карта В.М.»: свой счёт, как и карта ЮМ. */
  vmCard?: boolean;
  /** Из денег макулатуры (отдельный модуль учёта). */
  wastepaper?: boolean;
  /**
   * Счёт макулатуры: наличка (по умолчанию), безнал или сторонние средства.
   * Для third_party добавляется тег [Сторонние:откуда].
   */
  wastepaperAccount?: WastepaperSalaryAccount | null;
  /** Откуда пришли сторонние деньги (пометка к [Сторонние:…]). */
  thirdPartyOrigin?: string | null;
  /** Расчётный месяц YYYY-MM: например, выплата в июле за июнь. */
  periodMonth?: string | null;
  /** Кастомный HEX-цвет плитки. */
  color?: string | null;
}): string | null {
  const tags: string[] = [];
  // Счёт выплаты — ровно один тег: карта ЮМ, карта В.М., деньги макулатуры
  // или аренда.
  if (options.ymCard) {
    tags.push(SALARY_YM_CARD_TAG);
  } else if (options.vmCard) {
    tags.push(SALARY_VM_CARD_TAG);
  } else if (options.wastepaper) {
    tags.push(SALARY_WASTEPAPER_TAG);
    if (options.wastepaperAccount === "third_party") {
      const origin = String(options.thirdPartyOrigin || "")
        .replace(/[\[\]]/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 120);
      tags.push(origin ? `[${SALARY_WASTEPAPER_THIRD_TAG_PREFIX}:${origin}]` : `[${SALARY_WASTEPAPER_THIRD_TAG_PREFIX}]`);
    }
  } else if (options.rent) {
    tags.push(SALARY_RENT_TAG);
  }
  if (options.excludeFromBalance) tags.push(SALARY_EXCLUDE_BALANCE_TAG);
  if (options.debtPayment) tags.push(SALARY_DEBT_PAYMENT_TAG);
  if (/^\d{4}-\d{2}$/.test(options.periodMonth || "")) {
    tags.push(`[${SALARY_PERIOD_TAG_PREFIX}${options.periodMonth}]`);
  }
  const color = String(options.color || "").trim();
  if (/^#[0-9a-fA-F]{3,8}$/.test(color) && color.toLowerCase() !== "#2563eb") {
    tags.push(`[Цвет:${color.slice(1).toLowerCase()}]`);
  }
  const clean = stripSalaryMetaTags(options.comment);
  const joined = [...tags, clean].filter(Boolean).join(" ").trim();
  return joined || null;
}

/**
 * Виртуальный источник зарплаты → представление в БД: source (cash|bank,
 * CHECK-ограничение таблицы) + служебные теги комментария.
 *  · ym_card → bank + [Карта ЮМ];
 *  · rent → bank + [Аренда];
 *  · wastepaper → cash + [Макулатура] (наличка макулатуры);
 *  · wastepaper_bank → bank + [Макулатура] (безнал макулатуры);
 *  · wastepaper_third → bank + [Макулатура] [Сторонние:откуда].
 * Для источников макулатуры тег [Сторонние…] переставляется/снимается
 * в зависимости от выбранного счёта, чтобы смена счёта в форме работала.
 */
export function salarySourceToDb(rawSource: string, comment: string): { source: "cash" | "bank"; comment: string } {
  let c = String(comment || "");
  if (rawSource === "ym_card") {
    if (!c.includes("[Карта ЮМ]") && !c.includes("[ЮМ]")) c = `[Карта ЮМ] ${c}`.trim();
    return { source: "bank", comment: c };
  }
  if (rawSource === "vm_card") {
    if (!c.includes(SALARY_VM_CARD_TAG) && !c.includes(SALARY_VM_CARD_TAG_SHORT)) {
      c = `${SALARY_VM_CARD_TAG} ${c}`.trim();
    }
    return { source: "bank", comment: c };
  }
  if (rawSource === "rent") {
    if (!c.includes("[Аренда]")) c = `[Аренда] ${c}`.trim();
    return { source: "bank", comment: c };
  }
  if (rawSource === "wastepaper" || rawSource === "wastepaper_bank" || rawSource === "wastepaper_third") {
    const origin = getSalaryThirdPartyOrigin(c);
    c = stripSalaryThirdPartyTag(c);
    if (!c.includes("[Макулатура]")) c = `[Макулатура] ${c}`.trim();
    if (rawSource === "wastepaper_third") {
      const thirdTag = origin ? `[Сторонние:${origin}]` : "[Сторонние]";
      c = c.replace("[Макулатура]", `[Макулатура] ${thirdTag}`);
    }
    return { source: rawSource === "wastepaper" ? "cash" : "bank", comment: c };
  }
  return { source: rawSource === "cash" ? "cash" : "bank", comment: c };
}

/**
 * Устаревшее направление старых кассовых документов. Новая фактическая
 * сводка смены ничего не распределяет, но тип сохранён для чтения истории.
 * Значение "transfer" — прежний псевдоним "card".
 */
export type CashKind = "cash" | "card" | "vm_card";

/** Идентификатор банковской карты в учёте: ЮМ и вторая карта В.М. */
export type BankCardId = "ym" | "vm";

/** Описание карты для форм, печати и настроек банка. */
export interface BankCardMeta {
  id: BankCardId;
  /** Полное название счёта. */
  label: string;
  /** Короткое название для бейджей и списков. */
  short: string;
  /** Ключ настройки с ФИО владельца карты. */
  holderKey: string;
  /** Ключ настройки с номером карты. */
  numberKey: string;
  /** Ключ настройки с телефоном, привязанным к карте. */
  phoneKey: string;
  /** Ключ настройки с названием банка. */
  bankKey: string;
}

/**
 * Две карты учёта: ЮМ и В.М. Это отдельные денежные счета — на каждую
 * попадают только те деньги, которые переведены именно на неё.
 */
export const BANK_CARDS: readonly BankCardMeta[] = [
  {
    id: "ym",
    label: "Карта ЮМ",
    short: "ЮМ",
    holderKey: "bank_card_ym_holder",
    numberKey: "bank_card_ym_number",
    phoneKey: "bank_card_ym_phone",
    bankKey: "bank_card_ym_bank",
  },
  {
    id: "vm",
    label: "Карта В.М.",
    short: "В.М.",
    holderKey: "bank_card_vm_holder",
    numberKey: "bank_card_vm_number",
    phoneKey: "bank_card_vm_phone",
    bankKey: "bank_card_vm_bank",
  },
];

export function bankCardById(id: BankCardId | string | null | undefined): BankCardMeta {
  return BANK_CARDS.find((c) => c.id === id) || BANK_CARDS[0];
}

/**
 * ФИО для печати карты: имя и отчество полностью, фамилия инициалом —
 * «Вадим Маркович П.». Понимает и «П. Вадим Маркович», и «Пуртов Вадим
 * Маркович», и уже готовое «Вадим Маркович П.».
 */
/**
 * Похоже ли слово на русское отчество (или на patronymic-форму «-ұлы/-кызы»).
 * Нужно, чтобы «Юлия Марковна» печаталось как есть, а «Вадим Пуртов» —
 * как «Вадим П.».
 */
export function isPatronymic(word: string): boolean {
  return /(ович|евич|ич|овна|евна|ична|вна|улы|кызы)$/i.test(String(word || ""));
}

export function formatCardHolderName(value: string | null | undefined): string {
  const parts = String(value || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "";
  const isInitial = (word: string) => /^[А-ЯЁA-Z]\.?$/.test(word);
  const initials = parts.filter(isInitial).map((w) => `${w.replace(/\./g, "").toUpperCase()}.`);
  const words = parts.filter((w) => !isInitial(w));
  const initialOf = (word: string) => `${word.charAt(0).toUpperCase()}.`;
  if (words.length >= 3) {
    // «Фамилия Имя Отчество» → «Имя Отчество Ф.»
    const [surname, first, middle] = words;
    return `${first} ${middle} ${initialOf(surname)}`;
  }
  if (words.length === 2) {
    // «Имя Отчество» (+ инициал фамилии, если он уже написан)
    if (initials.length > 0) return `${words[0]} ${words[1]} ${initials[0]}`;
    // Второе слово похоже на отчество — значит фамилии в записи нет,
    // печатаем как есть: «Юлия Марковна».
    if (isPatronymic(words[1])) return `${words[0]} ${words[1]}`;
    // Иначе считаем парой «Имя Фамилия»: «Вадим Пуртов» → «Вадим П.»
    return `${words[0]} ${initialOf(words[1])}`;
  }
  if (words.length === 1) {
    return initials.length > 0 ? `${words[0]} ${initials[0]}` : words[0];
  }
  return parts.join(" ");
}

/** Ключ настройки с ФИО получателя инкассации на карту. */
export const CASH_CARD_HOLDER_SETTING_KEY = "cash_collection_card_holder";

/** Получатель инкассации на карту по умолчанию (меняется в настройках). */
export const DEFAULT_CASH_CARD_HOLDER = "Юлия Марковна";

/** Приводит значение из БД/клиента к актуальному виду направления сдачи. */
export function normalizeCashKind(raw: unknown): CashKind {
  if (raw === "vm_card" || raw === "vm") return "vm_card";
  return raw === "card" || raw === "transfer" ? "card" : "cash";
}

/** Платёж, вошедший в сводку смены; поля разбивки оставлены для истории. */
export interface CashCollectionItem {
  paymentId: string;
  number?: number | null;
  counterparty?: string | null;
  /** Полная сумма платежа */
  amount: number;
  /** Способ поступления; у старых записей — направление инкассации. */
  kind: CashKind;
  /** Наличная часть поступления. */
  cashAmount?: number;
  /** Часть, поступившая на карту ЮМ; в новой сводке это метка без движения денег. */
  cardAmount?: number;
  /** Часть, поступившая на вторую карту — В.М. */
  vmCardAmount?: number;
  /** Сколько из платежа забрали на расходы (ЗП и прочее) */
  expenseAmount?: number;
  /** Старый платёж скрыт из сдачи без движения по кассе. */
  noAccounting?: boolean;
}

/** Снимок расхода одной из двух касс смены: наличной или карты ЮМ. */
export interface CashCollectionExpense {
  kind: "salary" | "payment";
  id: string;
  title: string;
  amount: number;
  /** Откуда фактически оплачено: наличная касса или карта ЮМ. */
  sourceKind?: CashKind;
  comment?: string | null;
}

/**
 * Фактическая сводка закрытой смены. Документ ничего не переводит и не
 * списывает: он только помечает поступления наличными и на карту ЮМ.
 * Балансы формируются исходными платежами и расходами, а не этой записью.
 */
export interface CashCollection {
  id: string;
  /** Дата закрытия смены (YYYY-MM-DD) */
  date: string;
  /** Все отмеченные поступления смены: наличные + карта ЮМ, без переноса. */
  amount: number;
  /** Фактический остаток наличных в кассе на конец смены. */
  cashAmount?: number;
  /** Поступления смены на карту ЮМ. Это метка, а не новое движение денег. */
  transferAmount?: number;
  /** Поступления смены на вторую карту — В.М. */
  vmTransferAmount?: number;
  /** Разметка платежей, вошедших в сдачу */
  items?: CashCollectionItem[];
  /** Снимок трат этого дня из наличной кассы и с карты ЮМ. */
  expenses?: CashCollectionExpense[];
  /** Все поступления за день: наличные + карта ЮМ, без переноса. */
  incomeAmount?: number;
  /** Общая сумма трат двух касс за день. */
  expensesAmount?: number;
  note?: string | null;
  createdAt?: string | null;
}

/**
 * Разбивка отмеченных поступлений смены. Для новых записей источником
 * истины служат items; fallback сохраняет читаемость старых документов.
 */
/**
 * Разбивка одного поступления смены по кассам: сколько на карту ЮМ и
 * сколько на карту В.М. Старые записи без разбивки читаются как раньше:
 * kind="card" целиком уходит на ЮМ.
 */
export function cashItemCardAmounts(item: CashCollectionItem): {
  ym: number;
  vm: number;
} {
  const amount = Math.max(0, Number(item.amount) || 0);
  const ym = Math.min(
    amount,
    Math.max(
      0,
      Number(
        item.cardAmount != null
          ? item.cardAmount
          : item.kind === "card"
            ? amount
            : 0
      ) || 0
    )
  );
  const vm = Math.min(
    Math.max(0, amount - ym),
    Math.max(
      0,
      Number(
        item.vmCardAmount != null
          ? item.vmCardAmount
          : item.kind === "vm_card"
            ? amount
            : 0
      ) || 0
    )
  );
  return { ym, vm };
}

export function getCashCollectionIncomeBreakdown(collection: CashCollection): {
  cash: number;
  card: number;
  vmCard: number;
  total: number;
} {
  let cash = 0;
  let card = 0;
  let vmCard = 0;

  for (const item of collection.items || []) {
    if (item.noAccounting) continue;
    const amount = Math.max(0, Number(item.amount) || 0);
    const parts = cashItemCardAmounts(item);
    card += parts.ym;
    vmCard += parts.vm;
    // Приход считается до расходов: expenseAmount не уменьшает сумму,
    // фактически полученную от клиента в этой смене.
    cash += Math.max(0, amount - parts.ym - parts.vm);
  }

  const itemTotal = cash + card + vmCard;
  if (itemTotal > 0.009) {
    return {
      cash: Math.round(cash * 100) / 100,
      card: Math.round(card * 100) / 100,
      vmCard: Math.round(vmCard * 100) / 100,
      total: Math.round(itemTotal * 100) / 100,
    };
  }

  const total = Math.max(
    0,
    Number(collection.incomeAmount ?? collection.amount) || 0
  );
  const fallbackVm = Math.min(
    total,
    Math.max(0, Number(collection.vmTransferAmount) || 0)
  );
  const fallbackCard = Math.min(
    Math.max(0, total - fallbackVm),
    Math.max(0, Number(collection.transferAmount) || 0)
  );
  return {
    cash: Math.round((total - fallbackCard - fallbackVm) * 100) / 100,
    card: Math.round(fallbackCard * 100) / 100,
    vmCard: Math.round(fallbackVm * 100) / 100,
    total: Math.round(total * 100) / 100,
  };
}

/** Разбивка расходов сохранённой смены между наличной кассой и ЮМ. */
export function getCashCollectionExpenseBreakdown(collection: CashCollection): {
  cash: number;
  card: number;
  vmCard: number;
  total: number;
} {
  let cash = 0;
  let card = 0;
  let vmCard = 0;
  for (const expense of collection.expenses || []) {
    const amount = Math.max(0, Number(expense.amount) || 0);
    if (expense.sourceKind === "card") card += amount;
    else if (expense.sourceKind === "vm_card") vmCard += amount;
    else cash += amount;
  }

  const detailedTotal = cash + card + vmCard;
  if (detailedTotal > 0.009 || (collection.expenses || []).length > 0) {
    return {
      cash: Math.round(cash * 100) / 100,
      card: Math.round(card * 100) / 100,
      vmCard: Math.round(vmCard * 100) / 100,
      total: Math.round(detailedTotal * 100) / 100,
    };
  }

  // До появления sourceKind в сводку записывались только наличные расходы.
  const legacyTotal = Math.max(0, Number(collection.expensesAmount) || 0);
  return {
    cash: Math.round(legacyTotal * 100) / 100,
    card: 0,
    vmCard: 0,
    total: Math.round(legacyTotal * 100) / 100,
  };
}

export function normalizeName(name: string): string {
  return (name || "")
    .trim()
    .toLocaleLowerCase("ru-RU")
    .replace(/[«»"']/g, "")
    .replace(/\s+/g, " ");
}

// ─── Отгрузка: единые расчёты «заказано / отгружено / остаток» ──────
// Используются и на сервере (списание склада, синхронизация перевозок),
// и на клиенте (списки доставок, модалка перевозки), чтобы цифры везде
// совпадали.

export interface ShippedEntry {
  productId: string;
  name?: string;
  shippedQty: number;
}

/** productId → сколько всего уже отгружено по заказу (кумулятивно). */
export function shippedQtyMap(
  shippedItems: ShippedEntry[] | null | undefined
): Map<string, number> {
  const map = new Map<string, number>();
  for (const s of Array.isArray(shippedItems) ? shippedItems : []) {
    const id = String(s?.productId || "");
    if (!id) continue;
    map.set(id, (map.get(id) || 0) + (Number(s?.shippedQty) || 0));
  }
  return map;
}

/** productId → сколько всего заказано (дубли строк складываются). */
export function orderedQtyMap(
  items: { productId: string; quantity: number }[] | null | undefined
): Map<string, number> {
  const map = new Map<string, number>();
  for (const it of Array.isArray(items) ? items : []) {
    const id = String(it?.productId || "");
    if (!id) continue;
    map.set(id, (map.get(id) || 0) + (Number(it?.quantity) || 0));
  }
  return map;
}

/** Остаток к отгрузке по каждой позиции заказа. */
export function dealRemainingItems(
  items: { productId: string; name?: string; quantity: number }[] | null | undefined,
  shippedItems: ShippedEntry[] | null | undefined
): { productId: string; name: string; ordered: number; shipped: number; remaining: number }[] {
  const ordered = orderedQtyMap(items);
  const shipped = shippedQtyMap(shippedItems);
  const names = new Map<string, string>();
  for (const it of Array.isArray(items) ? items : []) {
    const id = String(it?.productId || "");
    if (id && !names.has(id)) names.set(id, String(it?.name || ""));
  }
  return [...ordered.entries()].map(([productId, orderedQty]) => {
    const shippedQty = shipped.get(productId) || 0;
    return {
      productId,
      name: names.get(productId) || "",
      ordered: orderedQty,
      shipped: shippedQty,
      remaining: Math.max(0, orderedQty - shippedQty),
    };
  });
}

/** Сколько единиц товара по заказу ещё не отгружено (долг перед клиентом). */
export function dealRemainingQty(
  items: { productId: string; quantity: number }[] | null | undefined,
  shippedItems: ShippedEntry[] | null | undefined
): number {
  return dealRemainingItems(items, shippedItems).reduce(
    (sum, row) => sum + row.remaining,
    0
  );
}

/**
 * Заказ отгружен полностью — долга перед клиентом нет.
 * Заказ без позиций полностью отгруженным не считается.
 */
export function isDealFullyShipped(
  items: { productId: string; quantity: number }[] | null | undefined,
  shippedItems: ShippedEntry[] | null | undefined
): boolean {
  const rows = dealRemainingItems(items, shippedItems);
  if (rows.length === 0) return false;
  return rows.every((row) => row.remaining <= 0);
}

/**
 * Нужно ли ещё везти заказ — единый критерий для всех списков доставки.
 *
 * Показываем, только пока есть долг по товару:
 *   • полностью отгружен или проведён   → заказ закрыт, в доставке не нужен;
 *   • отгружен частично                 → остаётся, надо довезти остаток;
 *   • отменён / отмечен отпущенным      → не нужен.
 *
 * Важно: этим предикатом обязаны пользоваться ВСЕ места, где строится
 * список доставок. Раньше вкладка «Учёт → Доставки» фильтровала заказы
 * сама (`d.hasDelivery && …`) и показывала уже отпущенные.
 */
export function dealNeedsDelivery(deal: {
  hasDelivery?: boolean | null;
  status?: string | null;
  deliveryReleasedAt?: string | null;
  items?: { productId: string; quantity: number }[] | null;
  shippedItems?: ShippedEntry[] | null;
}): boolean {
  if (!deal.hasDelivery) return false;
  // Проведённый/отпущенный заказ уже увезён. Это также закрывает старые
  // заказы, у которых shipped_items ещё не заполнялся.
  if (
    deal.status === "cancelled" ||
    deal.status === "completed" ||
    Boolean(deal.deliveryReleasedAt)
  ) {
    return false;
  }

  const items = Array.isArray(deal.items) ? deal.items : [];
  // Заказ без позиций (например, только услуга доставки): ориентируемся
  // на статус — проведённый считаем закрытым.
  if (items.length === 0) return deal.status !== "completed";

  return dealRemainingQty(items, deal.shippedItems) > 0;
}

export interface CashCarryoverOrigin {
  paymentId: string;
  number: number;
  date: string;
  counterparty: string;
  originalAmount: number;
  remainingAmount: number;
}

export interface CashCarryoverSummary {
  date: string;
  /** Остаток на начало выбранного дня. */
  openingBalance: number;
  todayIncoming: number;
  todayOutgoing: number;
  todayCardTransfers: number;
  /** Текущий остаток кассы по всем проведённым движениям. */
  currentBalance: number;
  /** Сколько текущего остатка пришло до выбранного дня. */
  previousDaysRemaining: number;
  origins: CashCarryoverOrigin[];
}

/** Платёж, который уже учтён на карте ЮМ самим ПЛ, минуя наличную кассу. */
export function isImmediateYmPayment(p: BankPayment | null | undefined): boolean {
  if (!p) return false;
  if (p.type === "transfer" || p.type === "ym_card") return true;
  if (p.type === "cash" && p.cashDestination === "card") return true;
  return false;
}

/** Платёж, который уже учтён на карте В.М. самим ПЛ, минуя наличную кассу. */
export function isImmediateVmPayment(p: BankPayment | null | undefined): boolean {
  // migration_vm_card.sql разрешает cash_destination='vm_card' для старых
  // наличных документов, размеченных как вторая карта. Такой платёж тоже
  // не должен попадать в наличную кассу (и в архиве показывается как В.М.).
  return Boolean(p) && (p?.type === "vm_card" || p?.cashDestination === "vm_card");
}

/** Платеж, который считается наличкой в кассе (только регулярная наличка). */
function isRegularCashForCashDesk(p: BankPayment): boolean {
  if (!p.isPaid || p.excludeFromBalance) return false;
  if (p.type !== "cash") return false;
  if (p.amount <= 0) return false;
  if (
    p.direction === "incoming" &&
    (p.cashDestination === "card" || p.cashDestination === "vm_card")
  ) {
    return false;
  }
  return true;
}

/** Рабочая дата компании — Новосибирск, а не UTC сервера/Vercel. */
export function getWarehouseBusinessDate(date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Novosibirsk",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${value.year}-${value.month}-${value.day}`;
}

/**
 * Детальный кассовый регистр: остаток, перенос с прошлых дней и источники.
 *
 * Расходы списываются FIFO из исходных наличных поступлений, поэтому
 * перенесённая наличка не только входит в баланс, но и сохраняет ссылку на
 * исходный ПЛ и контрагента.
 *
 * Новые документы сводки смены в расчёте не участвуют: они только снимок
 * факта. Исторические записи с реальным cardAmount сохраняют прежний перевод
 * из кассы в ЮМ, чтобы обновление кода не меняло уже сложившиеся балансы.
 * Прямые переводы и ЮМ сами по себе в наличную кассу не входят.
 */
export function getCashCarryoverSummary(
  payments: BankPayment[],
  salaries: Salary[] = [],
  collections: CashCollection[] = [],
  date = getWarehouseBusinessDate(),
  accountTransfers: BankAccountTransfer[] = [],
  moneyAdjustments: MoneyAdjustment[] = []
): CashCarryoverSummary {
  type CashLot = CashCarryoverOrigin;
  type CashEvent =
    | { date: string; priority: number; type: "in"; amount: number; lot: CashLot }
    | {
        date: string;
        priority: number;
        type: "out" | "card";
        amount: number;
        targets?: { paymentId: string; amount: number }[];
      };

  const paymentById = new Map<string, BankPayment>();
  for (const payment of payments) paymentById.set(String(payment.id), payment);

  const events: CashEvent[] = [];
  for (const payment of payments) {
    if (!payment.isPaid || payment.excludeFromBalance) continue;
    // В кассу попадает только регулярная наличка, без переводов на ЮМ/В.М.
    if (payment.type !== "cash") continue;
    if (
      payment.direction === "incoming" &&
      (payment.cashDestination === "card" || payment.cashDestination === "vm_card")
    ) {
      continue;
    }
    const amount = Math.max(0, Number(payment.amount) || 0);
    if (amount <= 0) continue;
    // Именно дата платежа определяет, в какой дневной баланс он входит.
    // paidAt — техническая дата проведения и не должна возвращать платёж
    // в сегодняшний остаток после ручного переноса документа на завтра.
    const operationDate = String(payment.date || "").slice(0, 10);
    if (payment.direction === "incoming") {
      events.push({
        date: operationDate,
        priority: 0,
        type: "in",
        amount,
        lot: {
          paymentId: String(payment.id),
          number: payment.number,
          date: operationDate,
          counterparty: payment.counterparty || "Без контрагента",
          originalAmount: amount,
          remainingAmount: amount,
        },
      });
    } else {
      events.push({ date: operationDate, priority: 1, type: "out", amount });
    }
  }

  // Внутренние переводы в/из наличной кассы — такие же движения кассы,
  // но без встречного дохода/расхода компании.
  for (const transfer of accountTransfers) {
    const amount = Math.max(0, Number(transfer.amount) || 0);
    const operationDate = String(transfer.date || "").slice(0, 10);
    if (amount <= 0 || !operationDate) continue;
    if (transfer.toAccount === "cash") {
      events.push({
        date: operationDate,
        priority: 0,
        type: "in",
        amount,
        lot: {
          paymentId: `transfer:${transfer.id}`,
          number: transfer.number,
          date: operationDate,
          counterparty: `Перевод с ${BANK_ACCOUNT_LABELS[transfer.fromAccount]}`,
          originalAmount: amount,
          remainingAmount: amount,
        },
      });
    } else if (transfer.fromAccount === "cash") {
      events.push({ date: operationDate, priority: 1, type: "out", amount });
    }
  }

  // Прямые правки наличной кассы владельцем (без документов): плюс
  // становится обычным поступлением, минус — расходом, который по FIFO
  // «съедает» остаток. Так снятые 14 ₽ действительно исчезают из кассы.
  for (const adjustment of moneyAdjustments) {
    if (adjustment.account !== "cash") continue;
    const delta = Number(adjustment.delta) || 0;
    const amount = Math.abs(delta);
    const operationDate = String(adjustment.date || adjustment.createdAt || "").slice(0, 10);
    if (amount <= 0 || !operationDate) continue;
    if (delta > 0) {
      events.push({
        date: operationDate,
        priority: 0,
        type: "in",
        amount,
        lot: {
          paymentId: `money-adjustment:${adjustment.id}`,
          number: 0,
          date: operationDate,
          counterparty: adjustment.label || "Правка владельца",
          originalAmount: amount,
          remainingAmount: amount,
        },
      });
    } else {
      events.push({ date: operationDate, priority: 1, type: "out", amount });
    }
  }

  for (const salary of salaries) {
    if (
      !salary.isPaid ||
      salary.source !== "cash" ||
      salary.amount <= 0 ||
      isSalaryExcludedFromBalance(salary.comment) ||
      isRentSalaryComment(salary.comment) ||
      // Наличка макулатуры — отдельная касса: её расход учитывается в
      // модуле «Учёт макулатуры», а не в кассе учёта.
      isWastepaperSalaryComment(salary.comment)
    ) {
      continue;
    }
    events.push({
      date: String(salary.paidAt || salary.date || "").slice(0, 10),
      priority: 1,
      type: "out",
      amount: Math.max(0, Number(salary.amount) || 0),
    });
  }

  // Новые фактические сводки могут помечать поступления на карту (ЮМ или
  // В.М.), но каждый такой item ссылается на ПЛ, уже учтённый на карте,
  // поэтому ниже он пропускается и повторного движения не создаёт.
  // Исторические документы до перехода на новую модель содержат реальные
  // переводы из наличной кассы на карту — их по-прежнему нельзя забывать.
  for (const collection of collections) {
    const eligibleCardItems: { paymentId: string; amount: number }[] = [];
    let eligibleCardTotal = 0;
    for (const item of collection.items || []) {
      const paymentId = String(item.paymentId || "");
      if (!paymentId) continue;
      if (paymentId.startsWith("manual:")) {
        const parts = cashItemCardAmounts(item);
        const cardAmount = parts.ym + parts.vm;
        if (cardAmount > 0) {
          eligibleCardItems.push({ paymentId, amount: cardAmount });
          eligibleCardTotal += cardAmount;
        }
        continue;
      }
      const payment = paymentById.get(paymentId);
      if (payment && (isImmediateYmPayment(payment) || isImmediateVmPayment(payment))) {
        // Уже учтён самим платежом как прямой перевод на карту.
        continue;
      }
      const parts = cashItemCardAmounts(item);
      const cardAmount = parts.ym + parts.vm;
      if (cardAmount > 0) {
        eligibleCardItems.push({ paymentId, amount: cardAmount });
        eligibleCardTotal += cardAmount;
      }
    }
    if (eligibleCardTotal <= 0) continue;
    events.push({
      date: String(collection.date || "").slice(0, 10),
      priority: 2,
      type: "card",
      amount: eligibleCardTotal,
      targets: eligibleCardItems,
    });
  }

  events.sort(
    (a, b) =>
      a.date.localeCompare(b.date) || a.priority - b.priority
  );

  const lots: CashLot[] = [];
  let openingBalance = 0;
  let currentBalance = 0;
  let todayIncoming = 0;
  let todayOutgoing = 0;
  let todayCardTransfers = 0;

  const consumeLot = (lot: CashLot, requested: number): number => {
    const used = Math.min(lot.remainingAmount, Math.max(0, requested));
    lot.remainingAmount = Math.round((lot.remainingAmount - used) * 100) / 100;
    return used;
  };

  const consumeFifo = (requested: number): void => {
    let left = Math.max(0, requested);
    for (const lot of lots) {
      if (left <= 0.009) break;
      left -= consumeLot(lot, left);
    }
  };

  for (const event of events) {
    // Будущие документы могут быть уже проведены, но в фактический баланс
    // на выбранную дату попадут только в свой день. Это защищает кассу от
    // случайного платежа «за 30-е», пока сегодня ещё 29-е.
    if (!event.date || event.date > date) continue;

    const signed = event.type === "in" ? event.amount : -event.amount;
    currentBalance += signed;
    if (event.date < date) openingBalance += signed;
    if (event.date === date) {
      if (event.type === "in") todayIncoming += event.amount;
      else if (event.type === "card") todayCardTransfers += event.amount;
      else todayOutgoing += event.amount;
    }

    if (event.type === "in") {
      lots.push({ ...event.lot });
      continue;
    }

    let targeted = 0;
    for (const target of event.targets || []) {
      const lot = lots.find(
        (item) => item.paymentId === target.paymentId && item.remainingAmount > 0
      );
      if (lot) targeted += consumeLot(lot, target.amount);
    }
    consumeFifo(Math.max(0, event.amount - targeted));
  }

  const origins = lots
    .filter((lot) => lot.remainingAmount > 0.009)
    .map((lot) => ({
      ...lot,
      originalAmount: Math.round(lot.originalAmount * 100) / 100,
      remainingAmount: Math.round(lot.remainingAmount * 100) / 100,
    }));
  const previousDaysRemaining = origins
    .filter((origin) => origin.date < date)
    .reduce((sum, origin) => sum + origin.remainingAmount, 0);

  return {
    date,
    openingBalance: Math.round(openingBalance * 100) / 100,
    todayIncoming: Math.round(todayIncoming * 100) / 100,
    todayOutgoing: Math.round(todayOutgoing * 100) / 100,
    todayCardTransfers: Math.round(todayCardTransfers * 100) / 100,
    currentBalance: Math.round(currentBalance * 100) / 100,
    previousDaysRemaining: Math.round(previousDaysRemaining * 100) / 100,
    origins,
  };
}

export interface PendingTransfersSummary {
  /** Неразмеченные к переводу поступления за выбранную дату. */
  today: number;
  /** То же за прошлые дни (если смену давно не закрывали). */
  older: number;
  total: number;
}

/**
 * Раньше наличка, которую предстояло перевести на карту, считалась
 * отдельно (type=transfer / cashDestination=card). Теперь переводы сразу
 * отображаются в карте ЮМ, минуя кассу, поэтому pending = 0.
 * Оставлено для обратной совместимости, чтобы UI не ломался.
 */
export function getPendingTransfersSummary(
  _payments: BankPayment[] = [],
  _collections: CashCollection[] = [],
  _date = getWarehouseBusinessDate()
): PendingTransfersSummary {
  return { today: 0, older: 0, total: 0 };
}

/** Сводка по банку и кассе. Зарплата влияет только после фактической
 *  выплаты; начисленная зарплата не является ожидаемым банковским платежом. */
export function isYmCardSalaryComment(comment: string | null | undefined): boolean {
  const c = String(comment || "");
  return c.includes(SALARY_YM_CARD_TAG) || c.includes(SALARY_YM_CARD_TAG_SHORT);
}

/** Выплата с карты В.М. — второй карты, отдельного счёта денег. */
export function isVmCardSalaryComment(comment: string | null | undefined): boolean {
  const c = String(comment || "");
  return c.includes(SALARY_VM_CARD_TAG) || c.includes(SALARY_VM_CARD_TAG_SHORT);
}

/** Сводка по банку, кассе и карте ЮМ.
 * ИЗМЕНЕНИЕ 2026: переводы (type=transfer и cash с cashDestination=card)
 * в кассе НЕ учитываются, а сразу отображаются в карте ЮМ. При этом
 * после сдачи кассы они не начисляются повторно — коллекции с
 * такими платежами игнорируются для кассы и для ЮМ (они уже учтены
 * напрямую как immediate YM).
 */
export function getBankSummary(
  payments: BankPayment[],
  salaries: Salary[] = [],
  collections: CashCollection[] = [],
  asOfDate = getWarehouseBusinessDate(),
  deals?: CustomerDeal[],
  accountTransfers: BankAccountTransfer[] = [],
  moneyAdjustments: MoneyAdjustment[] = []
) {
  let bankBalance = 0;
  let cashBalance = 0;
  let ymCardBalance = 0;
  // Карта В.М. — вторая карта: свой баланс, свой прогноз, свои ожидания.
  let vmCardBalance = 0;
  let rentBalance = 0;
  let expectedIn = 0;
  let expectedOut = 0;
  let ymExpectedIn = 0;
  let ymExpectedOut = 0;
  let vmExpectedIn = 0;
  let vmExpectedOut = 0;
  let rentExpectedIn = 0;
  let rentExpectedOut = 0;
  const debtPool = deals ? getDealDebtPool(deals, payments) : null;
  const paymentById = new Map<string, BankPayment>();
  for (const p of payments) paymentById.set(String(p.id), p);

  for (const p of payments) {
    if (p.excludeFromBalance) continue;
    const isYm = p.type === "ym_card";
    const isVm = p.type === "vm_card";
    const isImmediateYm = isImmediateYmPayment(p);
    const isImmediateVm = isImmediateVmPayment(p);
    if (p.isPaid) {
      const paymentDate = String(p.date || "").slice(0, 10);
      if (!paymentDate || paymentDate > asOfDate) continue;
      const amt = p.direction === "incoming" ? p.amount : -p.amount;
      if (isImmediateYm) {
        // переводы сразу в ЮМ, минуя кассу
        ymCardBalance += amt;
      } else if (isImmediateVm || isVm) {
        // переводы и оплаты сразу на карту В.М., минуя кассу
        vmCardBalance += amt;
      } else if (p.type === "cash") {
        // регулярная наличка — считается отдельно через getCashCarryoverSummary
      } else if (isYm) {
        ymCardBalance += amt;
      } else {
        bankBalance += amt;
      }
    } else {
      if (isImmediateYm || isYm) {
        if (p.direction === "incoming") ymExpectedIn += p.amount;
        else ymExpectedOut += p.amount;
      } else if (isImmediateVm || isVm) {
        if (p.direction === "incoming") vmExpectedIn += p.amount;
        else vmExpectedOut += p.amount;
      } else if (p.type === "cash") {
        // наличка ожидаемая не влияет на р/с прогноз (по новому ТЗ)
      } else {
        if (p.direction === "incoming") {
          expectedIn += offsetIncomingByDealPayments(p, debtPool);
        } else expectedOut += p.amount;
      }
    }
  }
  for (const s of salaries) {
    const bypassBalance = isSalaryExcludedFromBalance(s.comment);
    if (bypassBalance) continue;
    // Выплата из кассы макулатуры — деньги отдельного модуля: не трогает
    // ни кассу, ни р/с, ни карту ЮМ, ни аренду (см. getWpBalance).
    if (isWastepaperSalary(s)) continue;
    const isYm = s.source === "ym_card" || isYmCardSalaryComment(s.comment);
    if (isYm) {
      // карта ЮМ — перевод / выплата с карты
      if (s.isPaid) {
        const salaryDate = String(s.paidAt || s.date || "").slice(0, 10);
        if (!salaryDate || salaryDate > asOfDate) continue;
        ymCardBalance -= s.amount;
      } else {
        ymExpectedOut += s.amount;
      }
      continue;
    }
    const isVm = s.source === "vm_card" || isVmCardSalaryComment(s.comment);
    if (isVm) {
      // карта В.М. — вторая карта: списывает только её
      if (s.isPaid) {
        const salaryDate = String(s.paidAt || s.date || "").slice(0, 10);
        if (!salaryDate || salaryDate > asOfDate) continue;
        vmCardBalance -= s.amount;
      } else {
        vmExpectedOut += s.amount;
      }
      continue;
    }
    const isRent = isRentSalaryComment(s.comment, s.source);
    if (isRent) {
      // аренда — отдельный счёт, не трогает основной р/с и кассу
      if (s.isPaid) {
        const salaryDate = String(s.paidAt || s.date || "").slice(0, 10);
        if (!salaryDate || salaryDate > asOfDate) continue;
        rentBalance -= s.amount;
      } else {
        // ожидаемая аренда — к выплате
        rentExpectedOut += s.amount;
      }
      continue;
    }
    if (s.source === "bank") {
      // ЗП с расчётного счёта вообще не платится, только аренда.
      // Поэтому обычные ЗП с source=bank игнорируем — они не должны
      // списывать основной банк. Если такая ЗП всё-таки заведена
      // по ошибке, она просто не повлияет на баланс (админ её
      // переведёт в аренду или в кассу/ЮМ).
      continue;
    }
    // cash — учитывается через getCashCarryoverSummary, здесь не трогаем
  }
  // Прямые правки владельца: без документов, поэтому просто сдвигаем
  // остаток нужного счёта. Наличка уже учтена кассовым регистром ниже.
  for (const adjustment of moneyAdjustments) {
    const delta = Number(adjustment.delta) || 0;
    const operationDate = String(adjustment.date || adjustment.createdAt || "").slice(0, 10);
    if (!operationDate || operationDate > asOfDate) continue;
    if (adjustment.account === "bank") bankBalance += delta;
    else if (adjustment.account === "ym_card") ymCardBalance += delta;
    else if (adjustment.account === "vm_card") vmCardBalance += delta;
  }

  cashBalance = getCashCarryoverSummary(
    payments,
    salaries,
    collections,
    asOfDate,
    accountTransfers,
    moneyAdjustments
  ).currentBalance;

  // Переводы между безналичными счетами и картами меняют только
  // распределение денег. Движения кассы уже учтены выше через её регистр.
  for (const transfer of accountTransfers) {
    const amount = Math.max(0, Number(transfer.amount) || 0);
    const operationDate = String(transfer.date || "").slice(0, 10);
    if (amount <= 0 || !operationDate || operationDate > asOfDate) continue;
    const apply = (account: BankAccountId, delta: number) => {
      if (account === "bank") bankBalance += delta;
      else if (account === "ym_card") ymCardBalance += delta;
      else if (account === "vm_card") vmCardBalance += delta;
      // cashBalance уже рассчитан детальным кассовым регистром.
    };
    if (transfer.fromAccount !== "cash") apply(transfer.fromAccount, -amount);
    if (transfer.toAccount !== "cash") apply(transfer.toAccount, amount);
  }

  let collectedCash = 0;
  let collectedCashOnly = 0;
  let collectedTransfer = 0;
  // Новые сводки не влияют на баланс: их card-items ссылаются на ПЛ,
  // которые уже сами учтены на ЮМ. Исторические документы с cardAmount
  // отражают уже совершённые переводы в ЮМ — их сохраняем в расчёте,
  // иначе баланс ЮМ проваливается на всю их сумму.
  for (const collection of collections) {
    const collectionDate = String(collection.date || "").slice(0, 10);
    if (!collectionDate || collectionDate > asOfDate) continue;
    collectedCash += Number(collection.amount) || 0;
    collectedCashOnly = Number(collection.cashAmount) || collectedCashOnly;
    let eligibleTransfer = 0;
    let eligibleVmTransfer = 0;
    for (const item of collection.items || []) {
      const paymentId = String(item.paymentId || "");
      if (!paymentId) continue;
      if (paymentId.startsWith("manual:")) {
        const parts = cashItemCardAmounts(item);
        eligibleTransfer += parts.ym;
        eligibleVmTransfer += parts.vm;
        continue;
      }
      const payment = paymentById.get(paymentId);
      if (payment && (isImmediateYmPayment(payment) || isImmediateVmPayment(payment))) {
        // Прямой перевод уже учтён самим ПЛ — не начисляем второй раз.
        continue;
      }
      const parts = cashItemCardAmounts(item);
      eligibleTransfer += parts.ym;
      eligibleVmTransfer += parts.vm;
    }
    collectedTransfer += eligibleTransfer;
    ymCardBalance += eligibleTransfer;
    vmCardBalance += eligibleVmTransfer;
  }
  const bankForecast = bankBalance + expectedIn - expectedOut;
  const bankIncomeTotal = bankBalance + expectedIn;
  const ymForecast = ymCardBalance + ymExpectedIn - ymExpectedOut;
  const vmForecast = vmCardBalance + vmExpectedIn - vmExpectedOut;
  const rentForecast = rentBalance + rentExpectedIn - rentExpectedOut;
  const totalForecast = bankBalance + cashBalance + ymCardBalance + vmCardBalance + expectedIn - expectedOut + ymExpectedIn - ymExpectedOut + vmExpectedIn - vmExpectedOut;
  const totalWithRentForecast = totalForecast + rentBalance + rentExpectedIn - rentExpectedOut;
  return {
    // Итоговый баланс включает обе карты: ЮМ и В.М.
    balance: bankBalance + cashBalance + ymCardBalance + vmCardBalance,
    bankBalance,
    cashBalance,
    ymCardBalance,
    vmCardBalance,
    rentBalance,
    cashBalanceNegative: cashBalance < -0.009,
    collectedCash,
    collectedCashOnly,
    collectedTransfer,
    expectedIn,
    expectedOut,
    ymExpectedIn,
    ymExpectedOut,
    ymForecast,
    vmExpectedIn,
    vmExpectedOut,
    vmForecast,
    rentExpectedIn,
    rentExpectedOut,
    rentForecast,
    bankForecast,
    bankIncomeTotal,
    forecast: totalForecast,
    forecastCashPlusBank: bankForecast + cashBalance,
    forecastWithYm: totalForecast,
    forecastWithRent: totalWithRentForecast,
    totalWithoutCash: bankBalance + ymCardBalance + vmCardBalance,
    totalWithoutCashForecast: bankForecast + ymForecast + vmForecast,
  };
}

export function getCollectedBreakdown(
  collections: CashCollection[] = []
): { cash: number; transfer: number; vmTransfer: number; total: number } {
  let cash = 0;
  let transfer = 0;
  let vmTransfer = 0;
  for (const collection of collections) {
    const breakdown = getCashCollectionIncomeBreakdown(collection);
    cash += breakdown.cash;
    transfer += breakdown.card;
    vmTransfer += breakdown.vmCard;
  }
  return {
    cash: Math.round(cash * 100) / 100,
    transfer: Math.round(transfer * 100) / 100,
    vmTransfer: Math.round(vmTransfer * 100) / 100,
    total: Math.round((cash + transfer + vmTransfer) * 100) / 100,
  };
}

/**
 * Оплачено по каждому заказу (id → сумма проведённых входящих платежей).
 * Платежи «вне баланса» тоже закрывают документ, но не влияют на банк/кассу
 * в getBankSummary. Так старые/архивные оплаты не создают ложный долг и
 * экстренные уведомления «отпущено без оплаты».
 */
export function getDealPaidMap(payments: BankPayment[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const p of payments) {
    if (!p.isPaid || p.direction !== "incoming") continue;
    if (!p.dealIds || p.dealIds.length === 0) continue;
    
    const share = p.amount / p.dealIds.length;
    for (const dealId of p.dealIds) {
      map.set(dealId, (map.get(dealId) || 0) + share);
    }
  }
  return map;
}

/**
 * Остаток долга по каждому заказу: итог заказа минус оплаты, уже
 * полученные проведёнными платежами (в т.ч. «вне баланса» — деньги
 * по заказу получены, даже если платёж архивный). Отменённые заказы
 * ничего не должны.
 */
export function getDealDebtPool(
  deals: CustomerDeal[],
  payments: BankPayment[]
): Map<string, number> {
  const received = getDealPaidMap(payments);
  const pool = new Map<string, number>();
  for (const d of deals) {
    if (d.status === "cancelled") continue;
    const debt = (Number(d.total) || 0) - (received.get(d.id) || 0);
    if (debt > 0.009) pool.set(d.id, debt);
  }
  return pool;
}

/**
 * Ожидаемая сумма непроведённого входящего платежа с учётом уже
 * полученных оплат по тем же заказам.
 *
 * Контрагент оплатил 90 000 из 213 000 отдельным проведённым платежом —
 * ожидающий платёж по этому заказу попадает в «ожидаем» не на 213 000,
 * а на остаток долга 123 000. Ограничение идёт через остаток долга
 * заказа (getDealDebtPool), поэтому схема «ожидающий платёж уменьшили
 * вручную и создали новый на остаток» тоже считается верно.
 * Долг «съедается» последовательно, чтобы несколько ожидающих платежей
 * по одному заказу не задваивали сумму. Если заказы не переданы
 * (пустой список) — ведём себя как раньше: ожидаем полную сумму платежа.
 */
export function offsetIncomingByDealPayments(
  payment: BankPayment,
  debtPool: Map<string, number> | null
): number {
  if (payment.direction !== "incoming") return payment.amount;
  // Заказы не переданы (например, расчёт только по платежам) —
  // ожидаем полную сумму платежа, как раньше.
  if (debtPool === null) return payment.amount;
  if (!payment.dealIds || payment.dealIds.length === 0) return payment.amount;
  let left = payment.amount;
  for (const dealId of payment.dealIds) {
    if (left <= 0.009) break;
    const debt = debtPool.get(dealId) || 0;
    if (debt <= 0.009) continue;
    const take = Math.min(left, debt);
    left -= take;
    debtPool.set(dealId, debt - take);
  }
  return Math.max(0, payment.amount - left);
}

/**
 * Оплачено по каждому поступлению (id → сумма проведённых исходящих).
 * «Вне баланса» закрывает документ, но не меняет текущий банк/кассу.
 */
export function getReceiptPaidMap(payments: BankPayment[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const p of payments) {
    if (!p.isPaid || p.direction !== "outgoing") continue;
    if (!p.receiptIds || p.receiptIds.length === 0) continue;
    
    const share = p.amount / p.receiptIds.length;
    for (const receiptId of p.receiptIds) {
      map.set(receiptId, (map.get(receiptId) || 0) + share);
    }
  }
  return map;
}

/** Долги по контрагентам на основании непроведённых платежей банка. */
export function getPendingPaymentCounterpartyBalances(
  payments: BankPayment[],
  deals?: CustomerDeal[]
): CounterpartyBalance[] {
  const result = new Map<string, CounterpartyBalance>();
  // Остатки долгов по заказам — частичные оплаты, пришедшие отдельными
  // платежами, уменьшают ожидаемое по контрагенту (см. getBankSummary).
  const debtPool = deals ? getDealDebtPool(deals, payments) : null;

  const getRow = (name: string, type: "customer" | "supplier") => {
    const norm = normalizeName(name);
    if (!norm) return null;
    const key = `${type}:${norm}`;
    if (!result.has(key)) {
      result.set(key, {
        name: name.trim(),
        type,
        docsTotal: 0,
        paidTotal: 0,
        balance: 0,
        lastPaymentDate: null,
        docsCount: 0,
      });
    }
    return result.get(key)!;
  };

  for (const p of payments) {
    if (p.isPaid) continue;
    if (p.excludeFromBalance) continue;
    if (!p.counterparty || p.amount <= 0) continue;

    const hasDealLink = p.dealIds && p.dealIds.length > 0;
    const hasReceiptLink = p.receiptIds && p.receiptIds.length > 0;
    let type: "customer" | "supplier";
    if (hasDealLink) type = "customer";
    else if (hasReceiptLink) type = "supplier";
    else type = p.direction === "outgoing" ? "supplier" : "customer";

    const row = getRow(p.counterparty, type);
    if (!row) continue;

    // Для покупателей положительный баланс = должны нам (ожидаемый приход).
    // Для поставщиков положительный баланс = мы должны (ожидаемый расход).
    if (type === "customer") {
      if (p.direction === "incoming") {
        row.docsTotal += offsetIncomingByDealPayments(p, debtPool);
      } else row.paidTotal += p.amount;
    } else {
      if (p.direction === "outgoing") row.docsTotal += p.amount;
      else row.paidTotal += p.amount;
    }

    row.docsCount += 1;
    if (!row.lastPaymentDate || p.date > row.lastPaymentDate) {
      row.lastPaymentDate = p.date;
    }
  }

  const list = [...result.values()].map((row) => ({
    ...row,
    docsTotal: Math.round(row.docsTotal * 100) / 100,
    paidTotal: Math.round(row.paidTotal * 100) / 100,
    balance: Math.round((row.docsTotal - row.paidTotal) * 100) / 100,
  }));

  list.sort((a, b) => {
    const aDebt = a.balance > 0.009 ? 1 : 0;
    const bDebt = b.balance > 0.009 ? 1 : 0;
    if (aDebt !== bDebt) return bDebt - aDebt;
    return a.name.localeCompare(b.name, "ru");
  });

  return list;
}

export function getCounterpartyBalances(
  deals: CustomerDeal[],
  receipts: WarehouseReceipt[],
  payments: BankPayment[]
): CounterpartyBalance[] {
  const result = new Map<string, CounterpartyBalance>();

  const getRow = (name: string, type: "customer" | "supplier") => {
    const norm = normalizeName(name);
    if (!norm) return null;
    const key = `${type}:${norm}`;
    if (!result.has(key)) {
      result.set(key, {
        name: name.trim(),
        type,
        docsTotal: 0,
        paidTotal: 0,
        balance: 0,
        lastPaymentDate: null,
        docsCount: 0,
      });
    }
    return result.get(key)!;
  };

  const activeDealIds = new Set<string>();
  const receiptIds = new Set<string>();

  // 1. Process all documents
  for (const d of deals) {
    if (d.status === "cancelled") continue;
    activeDealIds.add(d.id);
    const row = getRow(d.customerName, "customer");
    if (row) {
      row.docsTotal += d.total;
      row.docsCount += 1;
    }
  }
  for (const r of receipts) {
    receiptIds.add(r.id);
    if (!r.supplier) continue;
    const row = getRow(r.supplier, "supplier");
    if (row) {
      row.docsTotal += r.total;
      row.docsCount += 1;
    }
  }

  // 2. Process ALL paid payments for debt balance.
  // В долг контрагента идут ВСЕ проведённые платежи, в том числе не
  // привязанные к документам (расходы, прочие выплаты). Платежи с пометкой
  // «вне баланса» (excludeFromBalance) исключаем — это старый/архивный учёт,
  // который не должен влиять на текущий долг.
  for (const p of payments) {
    if (!p.isPaid) continue;
    if (p.excludeFromBalance) continue;

    const hasDealLink = p.dealIds && p.dealIds.length > 0;
    const hasReceiptLink = p.receiptIds && p.receiptIds.length > 0;

    const normName = normalizeName(p.counterparty);
    if (!normName) continue;

    // Роль контрагента: по привязке, иначе по направлению платежа.
    // Исходящий без привязки — это расход у поставщика;
    // входящий без привязки — поступление от покупателя.
    let type: "customer" | "supplier";
    if (hasDealLink) type = "customer";
    else if (hasReceiptLink) type = "supplier";
    else type = p.direction === "outgoing" ? "supplier" : "customer";

    const row = getRow(p.counterparty, type);
    if (!row) continue;

    const amount = p.amount;
    if (type === "customer") {
      row.paidTotal += (p.direction === "incoming" ? amount : -amount);
    } else {
      row.paidTotal += (p.direction === "outgoing" ? amount : -amount);
    }

    const payDate = p.paidAt || p.date;
    if (!row.lastPaymentDate || payDate > row.lastPaymentDate) {
      row.lastPaymentDate = payDate;
    }
  }

  // 3. Добавляем непроведённые платежи без действующего документа.
  // Документы уже дают долг (docsTotal - paidTotal), поэтому платежи,
  // привязанные к существующему заказу/поступлению, второй раз не считаем.
  // А вот самостоятельные ожидающие оплаты должны быть видны в блоках
  // «Покупатели должны нам» / «Поставщики мы должны».
  for (const p of payments) {
    if (p.isPaid) continue;
    if (p.excludeFromBalance) continue;

    const hasActiveDealLink =
      Array.isArray(p.dealIds) && p.dealIds.some((id) => activeDealIds.has(id));
    const hasReceiptLink =
      Array.isArray(p.receiptIds) && p.receiptIds.some((id) => receiptIds.has(id));
    if (hasActiveDealLink || hasReceiptLink) continue;

    const normName = normalizeName(p.counterparty);
    if (!normName) continue;

    const hasAnyDealLink = p.dealIds && p.dealIds.length > 0;
    const hasAnyReceiptLink = p.receiptIds && p.receiptIds.length > 0;
    let type: "customer" | "supplier";
    if (hasAnyDealLink) type = "customer";
    else if (hasAnyReceiptLink) type = "supplier";
    else type = p.direction === "outgoing" ? "supplier" : "customer";

    const row = getRow(p.counterparty, type);
    if (!row) continue;

    const amount = p.amount;
    if (type === "customer") {
      if (p.direction === "incoming") row.docsTotal += amount;
      else row.paidTotal += amount;
    } else {
      if (p.direction === "outgoing") row.docsTotal += amount;
      else row.paidTotal += amount;
    }
    row.docsCount += 1;
    if (!row.lastPaymentDate || p.date > row.lastPaymentDate) {
      row.lastPaymentDate = p.date;
    }
  }

  const list = [...result.values()].map((row) => ({
    ...row,
    docsTotal: Math.round(row.docsTotal * 100) / 100,
    paidTotal: Math.round(row.paidTotal * 100) / 100,
    balance: Math.round((row.docsTotal - row.paidTotal) * 100) / 100,
  }));

  // Sort: Debtors first (balance > 0.009), then name
  list.sort((a, b) => {
    const aDebt = a.balance > 0.009 ? 1 : 0;
    const bDebt = b.balance > 0.009 ? 1 : 0;
    if (aDebt !== bDebt) return bDebt - aDebt;
    return a.name.localeCompare(b.name, "ru");
  });
  
  return list;
}
