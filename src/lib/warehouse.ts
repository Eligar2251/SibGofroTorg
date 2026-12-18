// =========================================================
// FILE: src/lib/warehouse.ts
// Складской учёт — Supabase (PostgreSQL).
// Полная версия с созданием контрагентов, связями и кэшем.
// =========================================================

import { normalizeDimensionValues } from "./dimension-profiles";
import { createHash } from "crypto";
import { revalidateTag, unstable_cache } from "next/cache";
import { getAdminDb } from "./supabase";
import { getProductEffectivePrice } from "./types";
import { isAutoPurposeForDocNumbers } from "./payment-purpose";
import { filterStockAffectingItems, normalizeServiceFlag } from "./product-service";
// Прямые правки счетов владельцем: подмешиваются в остатки кассы.
import { getMoneyAdjustments } from "./money-accounts";
// Ревизия пишет остатки напрямую — нужно сбросить memory-кеш товаров,
// иначе витрина ещё до двух минут отдаёт старые значения.
import { invalidateProductsCache } from "./supabase-queries";
import { getWarehouseAssemblies } from "./warehouse-assembly-store";
import { summarizeProductAssemblies } from "./warehouse-assembly";
import { orderIdsByRequest } from "./employee-order";
import type {
  StockDocItem,
  CounterpartyRole,
  CounterpartyDetails,
  Counterparty,
  ReceiptStatus,
  WarehouseReceipt,
  DealStatus,
  CustomerDeal,
  BankPaymentType,
  BankPayment,
  BankAccountId,
  BankAccountTransfer,
  WarehouseStockRow,
  ProductStockReceiptHistory,
  ProductStockDealHistory,
  ProductStockSummary,
  CounterpartyBalance,
  Employee,
  Salary,
  SalarySource,
  CashKind,
  CashCollectionItem,
  CashCollectionExpense,
  ConsignmentManualSale,
} from "./warehouse-shared";
import {
  includedVat,
  VAT_RATE,
  normalizeCashKind,
  CASH_CARD_HOLDER_SETTING_KEY,
  DEFAULT_CASH_CARD_HOLDER,
  getBankSummary,
  getCashCarryoverSummary,
  getWarehouseBusinessDate,
  getDealPaidMap,
  getReceiptPaidMap,
  getCounterpartyBalances,
  getPendingPaymentCounterpartyBalances,
  shippedQtyMap,
  orderedQtyMap,
  dealRemainingItems,
  dealRemainingQty,
  isDealFullyShipped,
  dealNeedsDelivery,
  isSalaryExcludedFromBalance,
  isYmCardSalaryComment,
  isVmCardSalaryComment,
  isImmediateVmPayment,
  cashItemCardAmounts,
  isWastepaperSalaryComment,
  isWastepaperThirdPartySalaryComment,
  salarySourceToDb,
  isImmediateYmPayment,
  isRentSalaryComment,
  getSalaryPeriodMonth,
  stripSalaryMetaTags,
  normalizePriceTier,
  type PriceTier,
} from "./warehouse-shared";

export {
  includedVat,
  VAT_RATE,
  normalizeCashKind,
  CASH_CARD_HOLDER_SETTING_KEY,
  DEFAULT_CASH_CARD_HOLDER,
  type StockDocItem,
  type CounterpartyRole,
  type CounterpartyDetails,
  type Counterparty,
  type ReceiptStatus,
  type WarehouseReceipt,
  type DealStatus,
  type CustomerDeal,
  type BankPaymentType,
  type BankPayment,
  type WarehouseStockRow,
  type ProductStockReceiptHistory,
  type ProductStockDealHistory,
  type ProductStockSummary,
  type CounterpartyBalance,
  type Employee,
  type Salary,
  type SalarySource,
  type CashKind,
  type CashCollectionItem,
  type CashCollectionExpense,
  getCollectedBreakdown,
  getBankSummary,
  getDealPaidMap,
  getReceiptPaidMap,
  getCounterpartyBalances,
  getPendingPaymentCounterpartyBalances,
  shippedQtyMap,
  orderedQtyMap,
  dealRemainingItems,
  dealRemainingQty,
  isDealFullyShipped,
  dealNeedsDelivery,
} from "./warehouse-shared";

// ─── Утилиты ───────────────────────────────────────────────

function toIso(raw: any): string | null {
  if (!raw) return null;
  if (typeof raw === "string") return raw;
  if (raw instanceof Date) return raw.toISOString();
  return null;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function cleanText(value: unknown, max: number): string | null {
  const result = String(value ?? "").trim().slice(0, max);
  return result || null;
}

/**
 * Чистит имя контрагента от «невидимого» мусора из буфера обмена:
 *  - схлопывает любые пробелы (в т.ч. неразрывные \u00A0) в один обычный;
 *  - вырезает zero-width символы (\u200B\u200C\u200D\u2060), которые
 *    попадают в буфер при копировании с сайтов/из Excel и незаметно
 *    меняют хэш-id контрагента (из-за этого «вставленный» контрагент
 *    не находился и создавался заново при каждом копировании);
 *  - обрезает до 200 символов.
 */
function sanitizeCounterpartyName(name: string): string {
  return String(name || "")
    .replace(/[\u200B-\u200D\u2060]/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 200);
}

function normalizeCounterpartyName(name: string): string {
  return sanitizeCounterpartyName(name)
    .toLocaleLowerCase("ru-RU")
    .replace(/[«»\"']/g, "");
}

function counterpartyIdForName(name: string): string {
  return `cp_${createHash("sha256")
    .update(normalizeCounterpartyName(name))
    .digest("hex")
    .slice(0, 32)}`;
}

function mapCounterpartyRow(row: any): Counterparty {
  return {
    id: row.id,
    name: String(row.name || ""),
    normalizedName: String(row.normalized_name || "") || normalizeCounterpartyName(row.name),
    roles: Array.isArray(row.roles) ? row.roles.filter((r: unknown) => r === "supplier" || r === "customer") : [],
    supplierPrices: row.supplier_prices && typeof row.supplier_prices === "object"
      ? Object.fromEntries(Object.entries(row.supplier_prices).map(([id, price]) => [id, Math.max(0, Number(price) || 0)]))
      : {},
    priceTier: normalizePriceTier(row.price_tier),
    // Если миграция migration_counterparty_cash.sql ещё не применена,
    // колонки нет — считаем всех обычными (безналичными).
    isCash: row.is_cash === true,
    phone: row.phone ?? null,
    email: row.email ?? null,
    inn: row.inn ?? null,
    kpp: row.kpp ?? null,
    ogrn: row.ogrn ?? null,
    fullName: row.full_name ?? null,
    shortName: row.short_name ?? null,
    legalAddress: row.legal_address ?? null,
    taxSystem: row.tax_system ?? null,
    bankAccount: row.bank_account ?? null,
    bankName: row.bank_name ?? null,
    bankCity: row.bank_city ?? null,
    bik: row.bik ?? null,
    correspondentAccount: row.correspondent_account ?? null,
    address: row.address ?? null,
    contactName: row.contact_name ?? null,
    comment: row.comment ?? null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapReceiptRow(row: any): WarehouseReceipt {
  const items = Array.isArray(row.items) ? row.items : [];
  const storedReceived = Array.isArray(row.received_items) ? row.received_items : [];
  // Совместимость: старые полностью проведённые поставки создавались до
  // received_items, но их товар уже лежит на складе — считаем принятым весь состав.
  const receivedItems =
    storedReceived.length > 0
      ? storedReceived
      : row.status === "posted"
        ? items.map((item: any) => ({
            productId: String(item.productId || ""),
            name: String(item.name || ""),
            receivedQty: Math.max(0, Number(item.quantity) || 0),
          }))
        : [];
  return {
    id: row.id,
    number: Number(row.number),
    date: row.date,
    supplier: row.supplier,
    status: row.status,
    counterpartyId: row.counterparty_id || null,
    phone: row.phone ?? null,
    email: row.email ?? null,
    inn: row.inn ?? null,
    kpp: row.kpp ?? null,
    address: row.address ?? null,
    contactName: row.contact_name ?? null,
    comment: row.comment ?? null,
    bankAccount: row.bank_account ?? null,
    bankName: row.bank_name ?? null,
    bankCity: row.bank_city ?? null,
    bik: row.bik ?? null,
    correspondentAccount: row.correspondent_account ?? null,
    invoiceNumber: row.invoice_number ?? null,
    invoiceDate: row.invoice_date ?? null,
    isConsignment: row.is_consignment === true,
    items,
    receivedItems,
    total: Number(row.total || 0),
    bankAdjustment: Number(row.bank_adjustment || 0),
    vatRate: Number(row.vat_rate ?? VAT_RATE),
    vatAmount: Number(row.vat_amount || 0),
    linkedDealIds: Array.isArray(row.linked_deal_ids) ? row.linked_deal_ids : [],
    linkedDealNumbers: Array.isArray(row.linked_deal_numbers) ? row.linked_deal_numbers : [],
    needsTransport: Boolean(row.needs_transport),
    transportPlannedDate: row.transport_planned_date
      ? String(row.transport_planned_date).slice(0, 10)
      : null,
    transportFinishedAt: toIso(row.transport_finished_at),
    paidOverdeliveryItems: Array.isArray(row.paid_overdelivery_items)
      ? row.paid_overdelivery_items
          .filter((item: any) => item && typeof item === "object" && item.productId)
          .map((item: any) => ({
            productId: String(item.productId),
            paidQty: Math.max(0, Number(item.paidQty) || 0),
            paidAt: item.paidAt ? String(item.paidAt) : null,
          }))
      : [],
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapConsignmentManualRow(row: any): ConsignmentManualSale {
  return {
    id: row.id,
    receiptId: row.receipt_id,
    productId: row.product_id,
    productName: row.product_name || "",
    quantity: Number(row.quantity || 0),
    comment: row.comment ?? null,
    updatedAt: toIso(row.updated_at),
  };
}

/** Ручные продажи товара на реализации (все записи). */
export async function getConsignmentManualSales(): Promise<ConsignmentManualSale[]> {
  const db = getAdminDb();
  const { data, error } = await db
    .from("consignment_manual_sales")
    .select("*")
    .order("created_at", { ascending: true });
  if (error) {
    // Таблица появляется после миграции — до её применения считаем
    // ручных продаж пустыми, а не роняем страницу учёта.
    if (String(error.message).includes("does not exist")) return [];
    throw error;
  }
  return (data || []).map(mapConsignmentManualRow);
}

function mapDealRow(row: any): CustomerDeal {
  return {
    id: row.id,
    number: Number(row.number),
    date: row.date,
    customerName: row.customer_name,
    counterpartyId: row.counterparty_id || null,
    customerPhone: row.customer_phone ?? null,
    phone: row.phone ?? null,
    email: row.email ?? null,
    inn: row.inn ?? null,
    kpp: row.kpp ?? null,
    address: row.address ?? null,
    contactName: row.contact_name ?? null,
    comment: row.comment ?? null,
    items: Array.isArray(row.items) ? row.items : [],
    total: Number(row.total || 0),
    bankAdjustment: Number(row.bank_adjustment || 0),
    vatRate: Number(row.vat_rate ?? VAT_RATE),
    vatAmount: Number(row.vat_amount || 0),
    status: row.status,
    cancelReason: row.cancel_reason ?? null,
    hasDelivery: row.has_delivery ?? false,
    deliveryType: row.delivery_type || null,
    deliveryCost: row.delivery_cost != null ? Number(row.delivery_cost) : null,
    deliveryAddress: row.delivery_address || row.address || null,
    deliveryPlannedDate: row.delivery_planned_date || null,
    deliveryReleasedAt: toIso(row.delivery_released_at),
    deliveryNote: row.delivery_note || null,
    deliveryContact: row.delivery_contact || null,
    deliveryPhone: row.delivery_phone || null,
    deliveryDriverId: row.delivery_driver_id || null,
    deliveryDriverName: row.delivery_driver_name || null,
    shippedItems: Array.isArray(row.shipped_items) ? row.shipped_items : [],
    deliveryItems: Array.isArray(row.delivery_items) ? row.delivery_items : [],
    isReserved: Boolean(row.is_reserved),
    isInternal: Boolean(row.is_internal),
    isArchive: Boolean(row.is_archive),
    archiveNote: row.archive_note ?? null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

/**
 * Нормализует тариф доставки: сумма — единственный источник правды.
 *
 * 0 ₽ (или пусто) → доставка бесплатная, даже если тип пришёл как "paid".
 * Это позволяет вручную поставить 0 конкретному клиенту, когда заказ ниже
 * порога бесплатной доставки, и такой «нулевой тариф» корректно сохранится.
 */
export function normalizeDeliveryTariff(
  hasDelivery: boolean,
  rawCost: unknown
): { type: "free" | "paid" | null; cost: number } {
  if (!hasDelivery) return { type: null, cost: 0 };
  const cost = Math.max(0, Number(rawCost) || 0);
  return cost > 0 ? { type: "paid", cost: round2(cost) } : { type: "free", cost: 0 };
}

function parseDealDelivery(data: any): {
  has_delivery: boolean;
  delivery_type: "free" | "paid" | null;
  delivery_cost: number;
  delivery_address: string | null;
  delivery_planned_date: string | null;
  delivery_note: string | null;
  delivery_contact: string | null;
  delivery_phone: string | null;
  delivery_released_at?: string | null;
} {
  const hasDelivery = Boolean(data.hasDelivery);
  // Тип доставки выводим из суммы: 0 ₽ = бесплатная, >0 ₽ = платная.
  const tariff = normalizeDeliveryTariff(hasDelivery, data.deliveryCost);
  const deliveryType = tariff.type;
  const deliveryCost = tariff.cost;
  const deliveryAddress = hasDelivery
    ? cleanText(data.deliveryAddress ?? data.address, 400)
    : cleanText(data.deliveryAddress, 400);
  return {
    has_delivery: hasDelivery,
    delivery_type: deliveryType,
    delivery_cost: deliveryCost,
    delivery_address: deliveryAddress,
    delivery_planned_date:
      hasDelivery && data.deliveryPlannedDate
        ? String(data.deliveryPlannedDate).slice(0, 10)
        : null,
    delivery_note: hasDelivery
      ? cleanText(data.deliveryNote, 1000)
      : null,
    delivery_contact: hasDelivery ? cleanText(data.deliveryContact ?? data.contactName, 160) : null,
    delivery_phone: hasDelivery ? cleanText(data.deliveryPhone ?? data.customerPhone, 60) : null,
  };
}

function mapAccountTransferRow(row: any): BankAccountTransfer {
  const accounts: BankAccountId[] = ["cash", "bank", "ym_card", "vm_card"];
  const fromAccount = accounts.includes(row.from_account) ? row.from_account : "bank";
  const toAccount = accounts.includes(row.to_account) ? row.to_account : "cash";
  return {
    id: row.id,
    number: Number(row.number || 0),
    date: String(row.date || "").slice(0, 10),
    fromAccount,
    toAccount,
    amount: Number(row.amount || 0),
    comment: row.comment ?? null,
    createdBy: row.created_by ?? null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapPaymentRow(row: any): BankPayment {
  return {
    id: row.id,
    number: Number(row.number),
    date: row.date,
    direction: row.direction,
    type: row.type || "regular",
    // migration_vm_card.sql разрешает третье направление — «карта В.М.».
    // Раньше маппер его терял, и такой платёж выглядел как обычная наличка.
    cashDestination:
      row.cash_destination === "card" ||
      row.cash_destination === "cash" ||
      row.cash_destination === "vm_card"
        ? row.cash_destination
        : null,
    counterparty: row.counterparty,
    counterpartyId: row.counterparty_id || null,
    dealIds: Array.isArray(row.deal_ids) ? row.deal_ids : [],
    dealNumbers: Array.isArray(row.deal_numbers) ? row.deal_numbers : [],
    receiptIds: Array.isArray(row.receipt_ids) ? row.receipt_ids : [],
    receiptNumbers: Array.isArray(row.receipt_numbers) ? row.receipt_numbers : [],
    amount: Number(row.amount || 0),
    invoiceNumber: row.invoice_number ?? null,
    vatRate: Number(row.vat_rate ?? VAT_RATE),
    vatAmount: Number(row.vat_amount || 0),
    isPaid: row.is_paid ?? false,
    paidAt: row.paid_at ?? null,
    excludeFromBalance: row.exclude_from_balance ?? false,
    purchasePlanId: row.purchase_plan_id ? String(row.purchase_plan_id) : null,
    comment: row.comment ?? null,
    paymentPurpose: row.payment_purpose ?? null,
    paymentPriority: Number(row.payment_priority ?? 5),
    paymentKind: row.payment_kind ?? "01",
    exportedAt: row.exported_at ?? null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapEmployeeRow(row: any): Employee {
  return {
    id: row.id,
    name: row.name,
    position: row.position ?? null,
    phone: row.phone ?? null,
    comment: row.comment ?? null,
    // Колонки sort_order может ещё не быть (миграция не применена) —
    // тогда порядок остаётся прежним.
    sortOrder: row.sort_order === undefined || row.sort_order === null
      ? null
      : Number(row.sort_order),
    createdAt: toIso(row.created_at),
  };
}

function mapSalaryRow(row: any): Salary {
  return {
    id: row.id,
    employeeId: row.employee_id ?? null,
    employeeName: row.employee_name,
    amount: Number(row.amount || 0),
    date: row.date,
    periodMonth: getSalaryPeriodMonth(row.comment, row.date),
    // Виртуальные счета живут в теге комментария (миграция БД не нужна):
    // [Карта ЮМ] → ym_card; [Карта В.М.] → vm_card;
    // [Макулатура] → wastepaper (наличка макулатуры,
    // source=cash) / wastepaper_bank (безнал, source=bank) /
    // wastepaper_third ([Сторонние:…] — сторонние средства макулатуры).
    source: isYmCardSalaryComment(row.comment)
      ? "ym_card"
      : isVmCardSalaryComment(row.comment)
        ? "vm_card"
        : isWastepaperSalaryComment(row.comment)
        ? isWastepaperThirdPartySalaryComment(row.comment)
          ? "wastepaper_third"
          : row.source === "bank"
            ? "wastepaper_bank"
            : "wastepaper"
        : row.source,
    isPaid: row.is_paid ?? false,
    paidAt: row.paid_at ?? null,
    comment: row.comment ?? null,
    createdAt: toIso(row.created_at),
  };
}

// ─── Следующий номер документа ─────────────────────────────

async function nextNumber(key: string): Promise<number> {
  const db = getAdminDb();
  const { data, error } = await db.rpc("fn_next_counter", { p_key: key });
  if (error) {
    const { data: counter } = await db.from("doc_counters").select("value").eq("key", key).maybeSingle();
    const newVal = (counter?.value || 0) + 1;
    await db.from("doc_counters").upsert({ key, value: newVal });
    return newVal;
  }
  return Number(data);
}

// ─── Кэш контрагентов ──────────────────────────────────────

let memoryCounterpartiesCache: { at: number; data: Counterparty[] } | null = null;

async function fetchCounterpartyRows(): Promise<Counterparty[]> {
  const now = Date.now();
  if (memoryCounterpartiesCache && now - memoryCounterpartiesCache.at < 60_000) {
    return memoryCounterpartiesCache.data;
  }
  try {
    const db = getAdminDb();
    const { data, error } = await db.from("counterparties").select("*");
    if (error) throw error;
    // Страховка от дублей: если в БД по какой-то причине завелось две
    // строки с одним id (старые версии без PRIMARY KEY), отдаём только
    // одну — иначе React падает с «two children with the same key».
    const seen = new Set<string>();
    const mapped = (data || [])
      .map(mapCounterpartyRow)
      .filter((row) => {
        if (seen.has(row.id)) return false;
        seen.add(row.id);
        return true;
      });
    memoryCounterpartiesCache = { at: now, data: mapped };
    return mapped;
  } catch (error: any) {
    console.error("fetchCounterpartyRows error:", error?.message || error);
    return memoryCounterpartiesCache?.data || [];
  }
}

let memorySupplierPricesCache: { at: number; data: { counterpartyId: string; productId: string; price: number }[] } | null = null;

async function fetchSupplierPriceRows(): Promise<{ counterpartyId: string; productId: string; price: number }[]> {
  const now = Date.now();
  if (memorySupplierPricesCache && now - memorySupplierPricesCache.at < 60_000) {
    return memorySupplierPricesCache.data;
  }
  try {
    const db = getAdminDb();
    const { data: priceData } = await db.from("supplier_prices").select("*");
    const { data: receiptData } = await db.from("warehouse_receipts").select("id, supplier, counterparty_id, items").limit(1000);

    const rows: { counterpartyId: string; productId: string; price: number }[] = [];

    for (const row of priceData || []) {
      rows.push({
        counterpartyId: row.counterparty_id,
        productId: String(row.product_id),
        price: Math.max(0, Number(row.price) || 0),
      });
    }

    for (const receipt of receiptData || []) {
      const counterpartyId = receipt.counterparty_id || counterpartyIdForName(String(receipt.supplier || ""));
      const items = Array.isArray(receipt.items) ? receipt.items : [];
      for (const item of items) {
        const productId = String(item.productId || "");
        if (!counterpartyId || !productId) continue;
        rows.push({ counterpartyId, productId, price: Math.max(0, Number(item.price) || 0) });
      }
    }

    const filtered = rows.filter((r) => r.counterpartyId && r.productId);
    memorySupplierPricesCache = { at: now, data: filtered };
    return filtered;
  } catch (error: any) {
    console.error("fetchSupplierPriceRows error:", error?.message || error);
    return memorySupplierPricesCache?.data || [];
  }
}

const getCachedCounterpartyRows = unstable_cache(
  fetchCounterpartyRows, ["warehouse-counterparties"],
  { revalidate: 60, tags: ["warehouse-counterparties"] }
);

const getCachedSupplierPriceRows = unstable_cache(
  fetchSupplierPriceRows, ["warehouse-supplier-prices"],
  { revalidate: 60, tags: ["warehouse-supplier-prices"] }
);

/**
 * Сбрасывает кэш контрагентов и цен поставщиков.
 *
 * Вызывается и после смены рабочей базы: иначе после переключения
 * до минуты показывались контрагенты и цены из прежней базы.
 */
export function invalidateCounterpartyCache(includeSupplierPrices = false) {
  // Сбрасываем и memory-кэш: иначе после создания контрагента из модалки
  // он до 60 секунд «не появлялся» в списках (unstable_cache перезапускал
  // fetchCounterpartyRows, а тот возвращал старый memory-кэш) — выглядело
  // как «контрагент не сохранился».
  memoryCounterpartiesCache = null;
  if (includeSupplierPrices) {
    memorySupplierPricesCache = null;
  }
  revalidateTag("warehouse-counterparties", { expire: 0 });
  if (includeSupplierPrices) {
    revalidateTag("warehouse-supplier-prices", { expire: 0 });
  }
}

// ─── Counterparties CRUD ───────────────────────────────────

export async function getCounterparties(options?: { includeSupplierPrices?: boolean }): Promise<Counterparty[]> {
  const [baseRows, priceRows] = await Promise.all([
    getCachedCounterpartyRows(),
    options?.includeSupplierPrices ? getCachedSupplierPriceRows() : Promise.resolve([]),
  ]);
  // Дубли по id убираем и здесь — списки контрагентов идут в React-ключи.
  const seen = new Set<string>();
  const unique = baseRows.filter((row) => {
    if (seen.has(row.id)) return false;
    seen.add(row.id);
    return true;
  });
  if (!priceRows.length) return unique;
  const priceMap = new Map<string, Record<string, number>>();
  for (const row of priceRows) {
    if (!priceMap.has(row.counterpartyId)) priceMap.set(row.counterpartyId, {});
    priceMap.get(row.counterpartyId)![row.productId] = row.price;
  }
  return unique.map((c) => ({
    ...c,
    supplierPrices: priceMap.get(c.id) || c.supplierPrices || {},
  }));
}

/**
 * Создаёт или обновляет контрагента. Возвращает ID.
 * Автоматически добавляет роль (customer/supplier) если её нет.
 *
 * Устойчив к дублям: если в таблице завелось несколько строк с одним id
 * (старые версии без PRIMARY KEY), схлопывает их в одну — иначе `maybeSingle`
 * падал на дубле, а `upsert` оставлял мусор, и контрагент «не сохранялся».
 */
async function ensureCounterparty(
  name: string,
  role: CounterpartyRole,
  details: CounterpartyDetails & { comment?: string | null } = {}
): Promise<string> {
  const db = getAdminDb();
  const cleanName = sanitizeCounterpartyName(name);
  const id = counterpartyIdForName(cleanName);
  const normalizedName = normalizeCounterpartyName(cleanName);

  // Проверяем существование. limit(1) вместо maybeSingle(): при дублях
  // maybeSingle вернул бы ошибку «more than one row», которую код молча
  // проглатывал, и контрагент не обновлялся.
  const { data: existing } = await db
    .from("counterparties")
    .select("roles")
    .eq("id", id)
    .limit(1)
    .maybeSingle();

  let roles: string[] = [];
  if (existing && Array.isArray(existing.roles)) {
    roles = existing.roles;
    if (!roles.includes(role)) roles.push(role);
  } else {
    roles = [role];
  }

  const payload: Record<string, any> = {
    id,
    name: cleanName,
    normalized_name: normalizedName,
    roles,
    updated_at: new Date().toISOString(),
  };

  // Заполняем детали
  const fields: Record<string, string> = {
    phone: "phone", email: "email", inn: "inn", kpp: "kpp", ogrn: "ogrn",
    fullName: "full_name", shortName: "short_name", legalAddress: "legal_address",
    taxSystem: "tax_system", bankAccount: "bank_account", bankName: "bank_name",
    bankCity: "bank_city",
    bik: "bik", correspondentAccount: "correspondent_account",
    address: "address", contactName: "contact_name",
  };
  for (const [jsKey, dbKey] of Object.entries(fields)) {
    const val = details[jsKey as keyof typeof details];
    if (val != null && val !== "") payload[dbKey] = String(val).slice(0, dbKey === "address" ? 400 : 160);
  }
  if (details.comment) payload.comment = cleanText(details.comment, 1000);

  // Лечим дубли: если строк с этим id больше одной — пересоздаём одну чистую.
  const { data: dupRows } = await db
    .from("counterparties")
    .select("id")
    .eq("id", id)
    .limit(2);
  if ((dupRows || []).length > 1) {
    const { error: delErr } = await db.from("counterparties").delete().eq("id", id);
    if (!delErr) {
      const { error: insErr } = await db.from("counterparties").insert(payload);
      if (insErr) {
        // Вставилась не сразу — пробуем обычный upsert (не блокируем документ).
        await db.from("counterparties").upsert(payload);
      }
    } else {
      await db.from("counterparties").upsert(payload);
    }
  } else {
    const { error } = await db.from("counterparties").upsert(payload);
    if (error) {
      console.error("ensureCounterparty upsert error:", error?.message || error);
    }
  }

  invalidateCounterpartyCache();
  return id;
}

export async function saveCounterparty(data: {
  id?: string | null;
  name: string;
  roles: CounterpartyRole[];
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
  comment?: string | null;
  priceTier?: PriceTier | null;
  isCash?: boolean | null;
}): Promise<{ id: string }> {
  const db = getAdminDb();
  const name = sanitizeCounterpartyName(data.name);
  const id = data.id || counterpartyIdForName(name);
  const normalizedName = normalizeCounterpartyName(name);

  const payload: Record<string, any> = {
    id, name, normalized_name: normalizedName, roles: data.roles,
    phone: data.phone ?? null, email: data.email ?? null,
    inn: data.inn ?? null, kpp: data.kpp ?? null, ogrn: data.ogrn ?? null,
    full_name: data.fullName ?? null, short_name: data.shortName ?? null,
    legal_address: data.legalAddress ?? null, tax_system: data.taxSystem ?? null,
    bank_account: data.bankAccount ?? null, bank_name: data.bankName ?? null,
    bank_city: data.bankCity ?? null,
    bik: data.bik ?? null, correspondent_account: data.correspondentAccount ?? null,
    address: data.address ?? null, contact_name: data.contactName ?? null,
    comment: data.comment ?? null,
    price_tier: normalizePriceTier(data.priceTier),
    is_cash: data.isCash === true,
  };

  const { error } = await db.from("counterparties").upsert(payload);
  if (error) throw error;
  invalidateCounterpartyCache();
  return { id };
}

export async function deleteCounterparty(id: string): Promise<void> {
  const db = getAdminDb();
  const { error } = await db.from("counterparties").delete().eq("id", id);
  if (error) throw error;
  invalidateCounterpartyCache(true);
}

// ─── Stock operations ──────────────────────────────────────

/**
 * Единая точка изменения остатка товара.
 *
 * Важно: остаток НЕ обрезается по нулю. Раньше списание обрезалось
 * (`Math.max(0, …)`), из-за чего при отгрузке «в минус» часть количества
 * просто терялась, и при отмене/возврате на склад возвращалось меньше,
 * чем было списано. Теперь склад может уйти в минус — это честно
 * показывает нехватку и гарантирует, что возврат восстановит остаток
 * ровно до исходного значения.
 */
/**
 * Какие из позиций являются услугами (products.is_service). Услуга склад не
 * двигает вообще: не приходуются, не списывается, не резервируется.
 *
 * БД без supabase/migration_product_services.sql отдаёт ошибку «колонки нет» —
 * тогда считаем, что услуг нет, и склад работает ровно как раньше.
 */
async function serviceProductIdsOf(ids: unknown): Promise<Set<string>> {
  const unique = [
    ...new Set(
      (Array.isArray(ids) ? ids : [])
        .map((id) => String(id ?? "").trim())
        .filter(Boolean)
    ),
  ];
  if (unique.length === 0) return new Set();
  const db = getAdminDb();
  const { data, error } = await db
    .from("products")
    .select("id")
    .in("id", unique)
    .eq("is_service", true);
  if (error) {
    console.warn("[warehouse] is_service недоступен — считаем все позиции товарами:", (error as any).message);
    return new Set();
  }
  return new Set((data || []).map((row: any) => String(row.id)));
}

async function isServiceProductId(productId: string): Promise<boolean> {
  return (await serviceProductIdsOf([productId])).has(String(productId));
}

async function adjustStock(productId: string, delta: number): Promise<void> {
  const id = String(productId || "");
  const qty = Number(delta) || 0;
  if (!id || qty === 0) return;

  const db = getAdminDb();
  let { data: product, error: selectError } = await db
    .from("products")
    .select("stock_qty, is_service")
    .eq("id", id)
    .maybeSingle();
  // Миграция услуг не применена — читаем остаток без флага.
  if (selectError && /is_service/i.test(String((selectError as any).message || ""))) {
    ({ data: product, error: selectError } = await db
      .from("products")
      .select("stock_qty")
      .eq("id", id)
      .maybeSingle());
  }

  if (selectError) {
    throw new Error(`Не удалось прочитать остаток товара ${id}: ${selectError.message}`);
  }
  if (!product) {
    throw new Error(`Товар ${id} не найден при изменении остатка`);
  }
  if (normalizeServiceFlag((product as any).is_service)) return;

  const newQty = Number(product.stock_qty || 0) + qty;
  const { error: updateError } = await db
    .from("products")
    .update({
      stock_qty: newQty,
      in_stock: Math.floor(newQty) >= 1,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);

  if (updateError) {
    throw new Error(`Не удалось обновить остаток товара ${id}: ${updateError.message}`);
  }
  invalidateProductsCache();
  try {
    revalidateTag("products", { expire: 0 });
  } catch {
    /* outside Next request store in tests */
  }
}

async function applyStockDelta(items: StockDocItem[], direction: 1 | -1): Promise<void> {
  const list = Array.isArray(items) ? items : [];
  // Услуги отфильтрованы разом — иначе на каждую строку был бы запрос к БД.
  const services = await serviceProductIdsOf(list.map((it) => it?.productId));
  for (const item of filterStockAffectingItems(list, services)) {
    await adjustStock(item.productId, direction * (Number(item.quantity) || 0));
  }
}

/** Накопительно принятое количество поставки, включая старые posted-записи. */
function receiptReceivedMap(receipt: {
  status?: string | null;
  items?: unknown;
  received_items?: unknown;
}): Map<string, number> {
  const map = new Map<string, number>();
  const stored = Array.isArray(receipt.received_items) ? receipt.received_items : [];
  const source =
    stored.length > 0
      ? stored
      : receipt.status === "posted" && Array.isArray(receipt.items)
        ? receipt.items.map((item: any) => ({
            productId: item?.productId,
            receivedQty: item?.quantity,
          }))
        : [];
  for (const item of source as any[]) {
    const productId = String(item?.productId || "");
    const quantity = Math.max(
      0,
      Number(item?.receivedQty ?? item?.quantity) || 0
    );
    if (!productId || quantity <= 0) continue;
    map.set(productId, (map.get(productId) || 0) + quantity);
  }
  return map;
}

/** Заказанные позиции, агрегированные по товару с ценой за единицу. */
function receiptOrderedRows(items: unknown): Map<string, {
  name: string;
  quantity: number;
  total: number;
  unitPrice: number;
}> {
  const map = new Map<string, { name: string; quantity: number; total: number; unitPrice: number }>();
  for (const raw of Array.isArray(items) ? items : []) {
    const item = raw as Record<string, unknown>;
    const productId = String(item?.productId || "");
    if (!productId) continue;
    const quantity = Math.max(0, Number(item.quantity) || 0);
    const price = Math.max(0, Number(item.price) || 0);
    const rawTotal = Number(item.lineTotal);
    const lineTotal = Number.isFinite(rawTotal) && rawTotal > 0
      ? rawTotal
      : quantity * price;
    const row = map.get(productId) || {
      name: String(item.name || "Товар"),
      quantity: 0,
      total: 0,
      unitPrice: price,
    };
    row.quantity += quantity;
    row.total += lineTotal;
    row.unitPrice = row.quantity > 0 ? row.total / row.quantity : row.unitPrice;
    map.set(productId, row);
  }
  return map;
}

function normalizeShippedEntries(
  shippedItems: { productId: string; name?: string; shippedQty: number }[] | null | undefined
): { productId: string; shippedQty: number }[] {
  const map = shippedQtyMap(shippedItems);
  return [...map.entries()]
    .filter(([, qty]) => qty > 0)
    .map(([productId, shippedQty]) => ({ productId, shippedQty }));
}

/**
 * Приводит склад в соответствие с кумулятивным shipped_items.
 *
 * Это жёсткая защита от рассинхрона: сначала считаем, сколько было
 * отгружено ДО операции и сколько стало ПОСЛЕ, и только разницу
 * применяем к складу. Тогда ручная частичная отгрузка, перевозка,
 * отмена отгрузки и отмена заказа используют одну и ту же механику,
 * а счётчик в заказе не расходится с остатком на складе.
 */
async function applyShippedItemsDelta(
  previousShippedItems: { productId: string; name?: string; shippedQty: number }[] | null | undefined,
  nextShippedItems: { productId: string; name?: string; shippedQty: number }[] | null | undefined
): Promise<void> {
  const prev = shippedQtyMap(previousShippedItems);
  const next = shippedQtyMap(nextShippedItems);
  const productIds = new Set<string>([...prev.keys(), ...next.keys()]);

  for (const productId of productIds) {
    const before = prev.get(productId) || 0;
    const after = next.get(productId) || 0;
    const delta = after - before;
    if (delta === 0) continue;
    // delta > 0 → отгрузили больше → списываем со склада.
    // delta < 0 → часть вернули/отменили → возвращаем на склад.
    await adjustStock(productId, -delta);
  }
}

/**
 * Старые заказы могли быть проведены без shipped_items. Для них при
 * отмене/удалении всё ещё возвращаем на склад весь состав заказа.
 */
async function returnLegacyCompletedDealToStock(deal: {
  items?: unknown;
  shipped_items?: unknown;
  status?: string | null;
}): Promise<void> {
  const shippedTotal = normalizeShippedEntries(
    (Array.isArray(deal.shipped_items) ? deal.shipped_items : []) as {
      productId: string;
      shippedQty: number;
    }[]
  ).reduce((sum, item) => sum + item.shippedQty, 0);

  if (shippedTotal > 0) return;

  if (deal.status === "completed") {
    await applyStockDelta((deal.items || []) as StockDocItem[], 1);
  }
}

export async function setWarehouseStock(productId: string, quantity: number): Promise<void> {
  const db = getAdminDb();
  if (await isServiceProductId(productId)) {
    throw new Error(
      "Услуга не имеет склада: остаток по ней не заполняется. Измените цену в карточке позиции."
    );
  }
  const rawQty = Number(quantity);
  if (!Number.isFinite(rawQty)) throw new Error("Остаток должен быть числом");
  // Отрицательный остаток — допустимый учётный долг: он показывает,
  // сколько товара уже отдали клиентам и должны перекрыть поставкой.
  const qty = Math.round(rawQty * 1000) / 1000;
  const { error } = await db.from("products").update({
    stock_qty: qty,
    in_stock: Math.floor(qty) >= 1,
    updated_at: new Date().toISOString(),
  }).eq("id", productId);
  if (error) throw error;
  invalidateProductsCache();
  try {
    revalidateTag("products", { expire: 0 });
  } catch {
    /* outside Next request store in tests */
  }
}

export interface StockRevisionItem {
  productId: string;
  /**
   * id варианта (если у товара есть варианты и ревизия идёт по
   * конкретному варианту — например, «красный 5 шт.», «XL 2 шт.»).
   * NULL — пересчитываем основной остаток товара (без вариантов).
   */
  variantId?: string | null;
  /** Имя варианта — для записи в журнал ревизии. */
  variantName?: string | null;
  name?: string;
  /** Остаток по учёту на момент печати бланка */
  accountedQty: number;
  /** Фактический остаток, посчитанный на складе */
  actualQty: number;
}

/**
 * Применить ревизию: записать фактические остатки.
 *
 * Пишем именно факт (а не дельту): пересчёт на складе — это истина в
 * последней инстанции. Возвращаем список реальных изменений для журнала
 * действий, сравнивая с текущим значением в БД, а не с тем, что было
 * напечатано в бланке (остаток мог измениться, пока шёл пересчёт).
 *
 * Если у позиции указан `variantId` — обновляем остаток варианта
 * (`product_variants.stock_qty`). В этом случае `products.stock_qty`
 * не меняется: он остаётся «сводным» и считается агрегатором вариантов
 * в `getCachedProducts` (см. `aggregateVariants`).
 */
export async function applyStockRevision(items: StockRevisionItem[]): Promise<{
  updated: number;
  skipped: number;
  changes: { productId: string; name: string; from: number; to: number; diff: number; variantId?: string | null; variantName?: string | null }[];
}> {
  const db = getAdminDb();
  const changes: { productId: string; name: string; from: number; to: number; diff: number; variantId?: string | null; variantName?: string | null }[] = [];
  let skipped = 0;
  // Инвентаризация считается по складу, а услуга на складе не лежит.
  const revisionServices = await serviceProductIdsOf(
    (Array.isArray(items) ? items : []).map((item: any) => item?.productId)
  );

  for (const item of items) {
    if (revisionServices.has(String(item?.productId || "").trim())) {
      skipped += 1;
      continue;
    }
    const productId = String(item.productId || "").trim();
    if (!productId) {
      skipped += 1;
      continue;
    }
    const rawActual = Number(item.actualQty);
    const actual = Math.max(0, Math.round((Number.isFinite(rawActual) ? rawActual : 0) * 1000) / 1000);

    const { data: product } = await db
      .from("products")
      .select("id, name, stock_qty")
      .eq("id", productId)
      .maybeSingle();
    if (!product) {
      skipped += 1;
      continue;
    }

    const current = Number(product.stock_qty || 0);
    if (current === actual) {
      skipped += 1;
      continue;
    }

    const { error } = await db
      .from("products")
      .update({
        stock_qty: actual,
        in_stock: Math.floor(actual) >= 1,
        updated_at: new Date().toISOString(),
      })
      .eq("id", productId);
    if (error) throw error;

    changes.push({
      productId,
      name: product.name || item.name || "",
      from: current,
      to: actual,
      diff: actual - current,
      variantId: null,
      variantName: null,
    });
  }

  invalidateProductsCache();
  try {
    revalidateTag("products", { expire: 0 });
  } catch {
    /* outside Next request store in tests */
  }
  return { updated: changes.length, skipped, changes };
}

// ─── Items helpers ─────────────────────────────────────────

function itemsTotal(items: StockDocItem[]): number {
  return round2(items.reduce((s, it) => s + it.lineTotal, 0));
}

function cleanItems(rawItems: any[]): StockDocItem[] {
  return (Array.isArray(rawItems) ? rawItems : [])
    .map((it: any) => {
      // Вариант
      const variantId =
        it.variantId == null || it.variantId === ""
          ? null
          : String(it.variantId);
      const variantName =
        it.variantName == null || it.variantName === ""
          ? null
          : String(it.variantName).slice(0, 200);

      // Вариативность рулон/метры
      let unit: 'roll' | 'meter' | 'piece' | null = null;
      const rawUnit = String(it.unit || it.saleUnit || "").toLowerCase();
      if (rawUnit === 'meter' || rawUnit === 'm' || rawUnit === 'м') unit = 'meter';
      else if (rawUnit === 'roll' || rawUnit === 'рулон') unit = 'roll';
      else if (rawUnit === 'piece' || rawUnit === 'шт') unit = 'piece';

      let metersPerRoll: number | null = null;
      if (it.metersPerRoll != null) {
        const m = Number(it.metersPerRoll);
        if (Number.isFinite(m) && m > 0) metersPerRoll = m;
      }
      if (unit === 'roll' && !metersPerRoll && !it.isCuttable) {
        unit = 'piece';
      }

      // saleQuantity — исходное в единице продажи, base — в рулонах
      let saleQuantity: number | null = null;
      if (it.saleQuantity != null) {
        const sq = Number(it.saleQuantity);
        if (Number.isFinite(sq) && sq >= 0) saleQuantity = sq;
      }
      let baseQuantity: number | null = null;
      // quantity в старом формате — это base (рулоны). В новом может быть sale или base.
      const rawQty = it.quantity != null ? Number(it.quantity) : NaN;

      // Если указана saleQuantity и unit meter — base = sale / mpr
      if (saleQuantity != null && unit === 'meter' && metersPerRoll) {
        baseQuantity = saleQuantity / metersPerRoll;
      } else if (saleQuantity != null && unit !== 'meter') {
        baseQuantity = saleQuantity;
      } else if (Number.isFinite(rawQty)) {
        // rawQty считаем base, если unit meter и saleQuantity не указана, но metersPerRoll есть,
        // пробуем определить: если rawQty большая (метры) > base, то возможно это метры?
        // Для совместимости: если unit meter и metersPerRoll, а saleQuantity отсутствует,
        // считаем rawQty как метры.
        if (unit === 'meter' && metersPerRoll && saleQuantity == null) {
          saleQuantity = rawQty;
          baseQuantity = rawQty / metersPerRoll;
        } else {
          baseQuantity = rawQty;
          if (saleQuantity == null) saleQuantity = rawQty;
        }
      }

      // Если до сих пор нет base, пробуем baseQuantity поле
      if (baseQuantity == null && it.baseQuantity != null) {
        const bq = Number(it.baseQuantity);
        if (Number.isFinite(bq)) baseQuantity = bq;
      }

      baseQuantity = Math.max(0, Math.min(100_000, Number(baseQuantity) || 0));
      // Разрешаем дробные рулоны (5.9) — не floor
      // Сохраняем до 3 знаков после запятой
      baseQuantity = Math.round(baseQuantity * 1000) / 1000;

      saleQuantity = saleQuantity == null ? baseQuantity : Math.max(0, Number(saleQuantity) || 0);

      let lineTotal = Math.max(0, Number(it.lineTotal) || 0);
      let price = Math.max(0, Number(it.price) || 0);
      let salePrice: number | null = null;
      if (it.salePrice != null) {
        const sp = Number(it.salePrice);
        if (Number.isFinite(sp) && sp >= 0) salePrice = sp;
      }

      // Если salePrice нет, но price есть и unit meter — считаем price как за метр
      if (salePrice == null && unit === 'meter') {
        salePrice = price || 0;
        // Пересчитаем lineTotal если не указан
        if (lineTotal <= 0 && saleQuantity > 0 && salePrice > 0) {
          lineTotal = round2(saleQuantity * salePrice);
        }
      }

      if (lineTotal > 0 && baseQuantity > 0) {
        price = round2(lineTotal / baseQuantity);
      } else if (saleQuantity > 0 && salePrice != null) {
        lineTotal = round2(saleQuantity * salePrice);
        price = baseQuantity > 0 ? round2(lineTotal / baseQuantity) : salePrice;
      } else {
        lineTotal = round2(price * baseQuantity);
      }

      // Если unit не указан, но есть saleQuantity отличающаяся — определим
      if (!unit && saleQuantity != null && baseQuantity != null && metersPerRoll) {
        // Если saleQuantity сильно больше base (в 10+ раз) — вероятно это метры
        if (Math.abs(saleQuantity - baseQuantity * metersPerRoll) < 0.01) {
          unit = 'meter';
        }
      }

      const result: any = {
        productId: String(it.productId || ""),
        variantId,
        variantName,
        name: String(it.name || "").slice(0, 300),
        sku: it.sku ? String(it.sku).slice(0, 60) : null,
        quantity: baseQuantity,
        price,
        lineTotal: round2(lineTotal),
      };
      if (unit && unit !== 'piece') result.unit = unit;
      if (metersPerRoll) result.metersPerRoll = metersPerRoll;
      if (saleQuantity != null && Math.abs(saleQuantity - baseQuantity) > 0.0001) result.saleQuantity = Math.round(saleQuantity * 100) / 100;
      else if (unit === 'meter') result.saleQuantity = Math.round(saleQuantity * 100) / 100;
      if (salePrice != null && unit === 'meter') result.salePrice = salePrice;
      if (it.cutUnitName) result.cutUnitName = String(it.cutUnitName).slice(0,10);
      return result;
    })
    .filter((it: any) => it.productId && it.quantity > 0);
}

// ─── Receipts CRUD ─────────────────────────────────────────

export async function createReceipt(data: any): Promise<{ id: string; number: number }> {
  const items = cleanItems(data.items);
  if (!data.supplier?.trim()) throw new Error("Укажите поставщика");
  if (items.length === 0) throw new Error("Добавьте хотя бы одну позицию");
  // «Заберём сами» — водителю нужен адрес, откуда забирать товар.
  if (data.needsTransport === true && !String(data.address || "").trim()) {
    throw new Error("Укажите адрес поставщика — по нему водитель поедет за товаром");
  }

  const total = itemsTotal(items);
  const noPayment = data.noPayment === true;
  if (total <= 0 && !noPayment) throw new Error("Укажите сумму поступления больше нуля");

  const db = getAdminDb();

  const linkedDealIds = Array.isArray(data.linkedDealIds) ? data.linkedDealIds : [];
  const linkedPaymentIds = Array.isArray(data.linkedPaymentIds) ? data.linkedPaymentIds : [];

  // Разбивка оплаты на части. Для «поставки без оплаты» счета поставщику
  // не создаём — ниже добавится закрывающая запись вне баланса.
  const paymentSplits = noPayment
    ? []
    : (Array.isArray(data.paymentSplits) ? data.paymentSplits : [])
        .map((n: any) => round2(Number(n) || 0))
        .filter((n: number) => n > 0);
  if (!noPayment && paymentSplits.length === 0) paymentSplits.push(total);

  // Номера связанных заказов
  const linkedDealNumbers: number[] = [];
  for (const dealId of linkedDealIds) {
    const { data: deal } = await db.from("customer_deals").select("number").eq("id", dealId).maybeSingle();
    if (deal) linkedDealNumbers.push(Number(deal.number) || 0);
  }

  const number = await nextNumber("receipt");
  const date = data.date || new Date().toISOString().slice(0, 10);
  const supplier = sanitizeCounterpartyName(String(data.supplier || ""));
  const vatRate = data.vatRate !== undefined ? Number(data.vatRate) : VAT_RATE;
  const vatAmount = includedVat(total, vatRate);

  // ★ Создаём контрагента-поставщика И сохраняем цены поставки
  const supplierPrices: Record<string, number> = {};
  for (const item of items) {
    if (item.productId && item.price > 0) {
      supplierPrices[item.productId] = item.price;
    }
  }
  const bankDetails = {
    bankAccount: cleanText(data.bankAccount, 40),
    bankName: cleanText(data.bankName, 200),
    bankCity: cleanText(data.bankCity, 100),
    bik: cleanText(data.bik, 20),
    correspondentAccount: cleanText(data.correspondentAccount, 40),
  };
  const counterpartyId = await ensureCounterparty(supplier, "supplier", {
    phone: cleanText(data.phone, 60),
    email: cleanText(data.email, 160),
    inn: cleanText(data.inn, 20),
    kpp: cleanText(data.kpp, 20),
    address: cleanText(data.address, 400),
    contactName: cleanText(data.contactName, 160),
    comment: data.comment,
    ...bankDetails,
  });

  // Сохраняем цены поставщика
  if (Object.keys(supplierPrices).length > 0) {
    // Обновляем supplier_prices в таблице counterparties
    const { data: cp } = await db.from("counterparties").select("supplier_prices").eq("id", counterpartyId).maybeSingle();
    const existingPrices = cp?.supplier_prices || {};
    const mergedPrices = { ...existingPrices, ...supplierPrices };
    await db.from("counterparties").update({ supplier_prices: mergedPrices }).eq("id", counterpartyId);

    // Также записываем в таблицу supplier_prices
    for (const [productId, price] of Object.entries(supplierPrices)) {
      await db.from("supplier_prices").upsert({
        counterparty_id: counterpartyId, product_id: productId, price,
      });
    }
    invalidateCounterpartyCache(true);
  }

  // ★ Создаём поступление
  const { data: receiptResult, error: receiptError } = await db.from("warehouse_receipts").insert({
    number, date, supplier, counterparty_id: counterpartyId, status: "draft",
    phone: cleanText(data.phone, 60), email: cleanText(data.email, 160),
    inn: cleanText(data.inn, 20), kpp: cleanText(data.kpp, 20),
    address: cleanText(data.address, 400), contact_name: cleanText(data.contactName, 160),
    comment: data.comment ? String(data.comment).slice(0, 500) : null,
    bank_account: bankDetails.bankAccount || null,
    bank_name: bankDetails.bankName || null,
    bank_city: bankDetails.bankCity || null,
    bik: bankDetails.bik || null,
    correspondent_account: bankDetails.correspondentAccount || null,
    invoice_number: data.invoiceNumber ? cleanText(data.invoiceNumber, 50) : null,
    invoice_date: data.invoiceDate ? String(data.invoiceDate).slice(0, 10) : null,
    items, total, bank_adjustment: 0, vat_rate: vatRate, vat_amount: vatAmount,
    linked_deal_ids: linkedDealIds, linked_deal_numbers: linkedDealNumbers,
    is_consignment: data.isConsignment === true,
    // «Заберём сами» — поставка встаёт в очередь перевозок учёта
    // («забор груза»); забор возможен только по адресу поставщика.
    needs_transport: data.needsTransport === true,
    transport_planned_date: data.needsTransport && data.transportPlannedDate
      ? String(data.transportPlannedDate).slice(0, 10)
      : null,
  }).select("id").single();
  if (receiptError) throw receiptError;
  const receiptId = receiptResult.id;

  if (noPayment) {
    // Закрываем поступление как «без оплаты»: запись видна в истории как
    // внебалансовая, не меняет банк/кассу, но не оставляет долг поставщику.
    if (total > 0) {
      const payNumber = await nextNumber("payment");
      await db.from("bank_payments").insert({
        number: payNumber, date,
        direction: "outgoing", type: "regular",
        counterparty: supplier || "Поставщик", counterparty_id: counterpartyId,
        deal_ids: [], deal_numbers: [],
        receipt_ids: [receiptId], receipt_numbers: [number],
        amount: total, invoice_number: null,
        vat_rate: vatRate, vat_amount: vatAmount,
        is_paid: true, paid_at: date,
        exclude_from_balance: true,
        comment: `Поставка без оплаты по приходному ордеру ПО-${number}`,
      });
    }
  } else {
    // ★ Создаём исходящие платежи (по разбивке).
    // payment_purpose оставляем пустым (null), чтобы при выгрузке в банк (1С)
    // назначение всегда строилось по актуальному номеру/дате счёта и части —
    // иначе при создании поставки без номера счёта в базу навсегда записывался
    // внутренний номер ПО и позже вписанный номер счёта игнорировался.
    const cleanInvoiceNo = data.invoiceNumber ? cleanText(data.invoiceNumber, 50) : null;
    for (let i = 0; i < paymentSplits.length; i++) {
      const splitAmount = paymentSplits[i];
      if (splitAmount <= 0) continue;
      const payNumber = await nextNumber("payment");
      await db.from("bank_payments").insert({
        number: payNumber, date,
        direction: "outgoing", type: "regular",
        counterparty: supplier || "Поставщик", counterparty_id: counterpartyId,
        deal_ids: [], deal_numbers: [],
        receipt_ids: [receiptId], receipt_numbers: [number],
        amount: splitAmount, invoice_number: cleanInvoiceNo,
        vat_rate: vatRate, vat_amount: includedVat(splitAmount, vatRate),
        is_paid: false, paid_at: null,
        exclude_from_balance: false,
        comment: `Оплата поставщику по приходному ордеру ПО-${number}${paymentSplits.length > 1 ? ` (часть ${i+1})` : ""}`,
        payment_purpose: null,
        payment_priority: 5,
        payment_kind: "01",
      });
    }
  }

  // Привязываем существующие платежи к поступлению
  for (const payId of noPayment ? [] : linkedPaymentIds) {
    const { data: pay } = await db.from("bank_payments").select("receipt_ids, receipt_numbers").eq("id", payId).maybeSingle();
    if (pay) {
      const receiptIds = Array.isArray(pay.receipt_ids) ? [...pay.receipt_ids, receiptId] : [receiptId];
      const receiptNumbers = Array.isArray(pay.receipt_numbers) ? [...pay.receipt_numbers, number] : [number];
      await db.from("bank_payments").update({ receipt_ids: receiptIds, receipt_numbers: receiptNumbers }).eq("id", payId);
    }
  }

  revalidateTag("warehouse-receipts", { expire: 0 });
  revalidateTag("warehouse-payments", { expire: 0 });
  revalidateTag("warehouse-counterparties", { expire: 0 });
  revalidateTag("products", { expire: 0 });
  return { id: receiptId, number };
}

/**
 * Приёмка поставки на склад (проведение приходного ордера).
 *
 * ★ Перепоставка: принять можно БОЛЬШЕ заказанного. Факт сохраняется целиком,
 *   а за количество сверх заказа возникает отдельный долг поставщику по
 *   закупочной цене за единицу. Он отображается во вкладке «Поставки → Долги»
 *   и скрывается после отметки «Оплачено».
 *   • количество не урезается по заказанному (received_items хранит факт,
 *     в т.ч. сверх заказа);
 *   • сумма исходного приходного ордера и платежи по нему не меняются;
 *   • себестоимость единицы с учётом долга за излишек остаётся закупочной
 *     (2000 ₽ / 200 шт. + 100 шт. по 10 ₽ = 10 ₽ за каждую из 300 шт.).
 *
 * `options.allowOverdelivery` — флаг явной ручной приёмки: только с ним
 *   можно ввести больше заказанного. Рейс («Доставки» → завершить) вызывает
 *   функцию без флага, поэтому там количество по-прежнему урезается по
 *   остатку — иначе уже принятый вручную груз встал бы на склад второй раз.
 *
 * `options.acceptExtraOnPosted` разрешает дописать излишек в уже полностью
 * принятую поставку (кнопка «Принять ещё»). Без флага полностью принятая
 * поставка остаётся закрытой — это защита от повторного проведения рейсом,
 * который возил этот же груз.
 */
export async function postReceipt(
  id: string,
  receivedItems?: { productId: string; quantity: number }[],
  options?: { allowOverdelivery?: boolean; acceptExtraOnPosted?: boolean }
): Promise<{ fullyReceived: boolean; receivedNow: number; overQty: number }> {
  const db = getAdminDb();
  const { data: receipt, error: readError } = await db
    .from("warehouse_receipts")
    .select("id, status, items, received_items")
    .eq("id", id)
    .single();
  if (readError) throw readError;
  if (!receipt) throw new Error("Поступление не найдено");
  const acceptExtra = options?.acceptExtraOnPosted === true;
  const allowOver = options?.allowOverdelivery === true || acceptExtra;
  if (receipt.status === "posted" && !acceptExtra) {
    throw new Error("Поставка уже принята полностью");
  }

  const orderedItems = (Array.isArray(receipt.items) ? receipt.items : []) as StockDocItem[];
  const orderedByProduct = new Map<string, number>();
  const itemByProduct = new Map<string, StockDocItem>();
  for (const item of orderedItems) {
    const productId = String(item.productId || "");
    if (!productId) continue;
    orderedByProduct.set(
      productId,
      (orderedByProduct.get(productId) || 0) + Math.max(0, Number(item.quantity) || 0)
    );
    if (!itemByProduct.has(productId)) itemByProduct.set(productId, item);
  }

  const alreadyReceived = receiptReceivedMap(receipt);
  const requested = new Map<string, number>();
  if (receivedItems === undefined) {
    // Старые вызовы (например импорт Excel) принимают весь остаток.
    // Для уже принятой поставки остатка нет — дописать излишек можно только
    // явным списком количеств (кнопка «Принять ещё»).
    if (acceptExtra && receipt.status === "posted") {
      throw new Error("Поставка уже принята полностью");
    }
    for (const [productId, ordered] of orderedByProduct) {
      requested.set(productId, Math.max(0, ordered - (alreadyReceived.get(productId) || 0)));
    }
  } else {
    for (const item of receivedItems) {
      const productId = String(item?.productId || "");
      const quantity = Math.max(0, Number(item?.quantity) || 0);
      if (!productId || quantity <= 0) continue;
      requested.set(productId, (requested.get(productId) || 0) + quantity);
    }
  }

  const deltaItems: StockDocItem[] = [];
  for (const [productId, ordered] of orderedByProduct) {
    const previous = alreadyReceived.get(productId) || 0;
    const remaining = Math.max(0, ordered - previous);
    const wanted = Math.max(0, requested.get(productId) || 0);
    // ★ Ручная приёмка может превысить заказ (перепоставка) — весь товар
    //   встаёт на склад, а долг за лишнее количество рассчитывается в реестре.
    //   Автоматические вызовы (завершение рейса, импорт) урезаются по остатку.
    const receiveNow =
      Math.round((allowOver ? wanted : Math.min(remaining, wanted)) * 1000) / 1000;
    if (receiveNow <= 0.0009) continue;
    const source = itemByProduct.get(productId)!;
    deltaItems.push({ ...source, quantity: receiveNow });
    alreadyReceived.set(productId, Math.round((previous + receiveNow) * 1000) / 1000);
  }
  if (deltaItems.length === 0) {
    throw new Error("Укажите количество, которое фактически приехало");
  }

  await applyStockDelta(deltaItems, 1);

  // Перепоставка (принято больше заказанного) тоже считается полным приёмом:
  // заказ закрыт, а излишек уже на складе.
  const fullyReceived = [...orderedByProduct].every(
    ([productId, ordered]) => (alreadyReceived.get(productId) || 0) >= ordered - 0.0009
  );
  const receivedRows = [...orderedByProduct.keys()]
    .map((productId) => ({
      productId,
      name: itemByProduct.get(productId)?.name || "",
      // Фактическое количество, включая излишек сверх заказа.
      receivedQty: Math.max(0, alreadyReceived.get(productId) || 0),
    }))
    .filter((item) => item.receivedQty > 0.0009);
  const overQty = round2(
    [...orderedByProduct].reduce(
      (sum, [productId, ordered]) =>
        sum + Math.max(0, (alreadyReceived.get(productId) || 0) - ordered),
      0
    )
  );

  const { error } = await db
    .from("warehouse_receipts")
    .update({
      status: fullyReceived ? "posted" : "draft",
      received_items: receivedRows,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (error) throw error;

  revalidateTag("warehouse-receipts", { expire: 0 });
  revalidateTag("products", { expire: 0 });
  return {
    fullyReceived,
    receivedNow: round2(
      deltaItems.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0)
    ),
    overQty,
  };
}

export async function cancelReceipt(id: string): Promise<void> {
  const db = getAdminDb();
  const { data: receipt, error: readError } = await db
    .from("warehouse_receipts")
    .select("id, status, items, received_items")
    .eq("id", id)
    .single();
  if (readError) throw readError;
  if (!receipt) throw new Error("Поступление не найдено");
  const received = receiptReceivedMap(receipt);
  if (received.size === 0) throw new Error("По поставке ещё ничего не принято");

  const items = (Array.isArray(receipt.items) ? receipt.items : []) as StockDocItem[];
  const byProduct = new Map(items.map((item) => [String(item.productId), item]));
  const reverseItems = [...received.entries()].map(([productId, quantity]) => ({
    ...(byProduct.get(productId) || ({ productId, name: "", sku: null, price: 0, lineTotal: 0 } as StockDocItem)),
    productId,
    quantity,
  }));
  await applyStockDelta(reverseItems, -1);
  const updatedAt = new Date().toISOString();
  const basePayload = {
    status: "draft",
    received_items: [],
    updated_at: updatedAt,
  };
  let { error } = await db
    .from("warehouse_receipts")
    .update({ ...basePayload, transport_finished_at: null })
    .eq("id", id);
  // До применения миграции по долгам старые сценарии отмены продолжают работать.
  if (error && /transport_finished_at|column|schema cache/i.test(error.message)) {
    const fallback = await db
      .from("warehouse_receipts")
      .update(basePayload)
      .eq("id", id);
    error = fallback.error;
  }
  if (error) throw error;
  revalidateTag("warehouse-receipts", { expire: 0 });
  revalidateTag("products", { expire: 0 });
}

/**
 * Пометка поставки «Заберём сами» (и дата забора) без правки документа:
 * работает и для частично принятой поставки, где обычное редактирование
 * запрещено. Снятие пометки убирает поставку из активных рейсов — та же
 * логика, что у макулатуры (removeWpDocFromActiveTransports).
 */
export async function setReceiptTransport(
  id: string,
  data: { needsTransport: boolean; transportPlannedDate?: string | null }
): Promise<void> {
  const db = getAdminDb();
  const { data: existing, error } = await db
    .from("warehouse_receipts")
    .select("id, number, status, received_items, address")
    .eq("id", id)
    .maybeSingle();
  if (error || !existing) throw new Error("Поставка не найдена");
  if (existing.status === "posted") {
    throw new Error("Поставка уже принята полностью — перевозка не нужна");
  }
  if (data.needsTransport && !String(existing.address || "").trim()) {
    throw new Error("Укажите адрес забора в карточке поставки — куда ехать водителю");
  }
  const { error: updateError } = await db
    .from("warehouse_receipts")
    .update({
      needs_transport: data.needsTransport === true,
      transport_planned_date:
        data.needsTransport === true && data.transportPlannedDate
          ? String(data.transportPlannedDate).slice(0, 10)
          : null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (updateError) throw updateError;
  if (!data.needsTransport) await removeReceiptFromActiveTransports(id);
  revalidateTag("warehouse-receipts", { expire: 0 });
}

/**
 * Закрыть перевозку по недопоставке: зафиксировать, что остаток по ордеру
 * поставщик не привезёт в рамках этой перевозки, и снять поставку с очереди.
 * Недостающие позиции после этого отображаются как долг поставщика.
 */
export async function finishReceiptTransport(
  id: string
): Promise<{ shortageQty: number; shortageAmount: number }> {
  const db = getAdminDb();
  const { data: receipt, error: readError } = await db
    .from("warehouse_receipts")
    .select("id, number, status, items, received_items, transport_finished_at")
    .eq("id", id)
    .maybeSingle();
  if (readError) {
    if (/transport_finished_at|column|schema cache/i.test(readError.message)) {
      throw new Error("Примените supabase/migration_receipt_debts.sql для учёта долгов по поставкам");
    }
    throw readError;
  }
  if (!receipt) throw new Error("Поставка не найдена");
  if (receipt.transport_finished_at) {
    return { shortageQty: 0, shortageAmount: 0 };
  }

  const ordered = receiptOrderedRows(receipt.items);
  const received = receiptReceivedMap(receipt);
  const receivedTotal = [...received.values()].reduce((sum, quantity) => sum + quantity, 0);
  if (receivedTotal <= 0.0009) {
    throw new Error("Сначала примите фактически приехавший товар");
  }

  let shortageQty = 0;
  let shortageAmount = 0;
  for (const [productId, row] of ordered) {
    const missing = Math.max(0, row.quantity - (received.get(productId) || 0));
    if (missing <= 0.0009) continue;
    shortageQty += missing;
    const unitPrice = row.quantity > 0 ? row.total / row.quantity : row.unitPrice;
    shortageAmount += missing * Math.max(0, unitPrice);
  }
  shortageQty = Math.round(shortageQty * 1000) / 1000;
  shortageAmount = round2(shortageAmount);
  if (shortageQty <= 0.0009) {
    throw new Error("Недопоставки нет — поставка принята полностью");
  }

  const now = new Date().toISOString();
  const { error: updateError } = await db
    .from("warehouse_receipts")
    .update({
      transport_finished_at: now,
      needs_transport: false,
      transport_planned_date: null,
      updated_at: now,
    })
    .eq("id", id);
  if (updateError) {
    if (updateError.code === "42703" || /transport_finished_at/i.test(updateError.message)) {
      throw new Error("Примените supabase/migration_receipt_debts.sql для учёта долгов по поставкам");
    }
    throw updateError;
  }

  await removeReceiptFromActiveTransports(id);
  revalidateTag("warehouse-receipts", { expire: 0 });
  revalidateTag("warehouse-deals", { expire: 0 });
  return { shortageQty, shortageAmount };
}

/**
 * Отметить принятую перепоставку как оплаченную. В долгах скрывается только
 * уже оплаченный объём; если позже примут ещё коробки, новый излишек останется
 * открытым долгом.
 */
export async function markReceiptOverdeliveryPaid(
  id: string,
  productId: string
): Promise<{ paidQty: number; amount: number }> {
  const db = getAdminDb();
  const { data: receipt, error: readError } = await db
    .from("warehouse_receipts")
    .select("id, status, items, received_items, paid_overdelivery_items")
    .eq("id", id)
    .maybeSingle();
  if (readError) {
    if (/paid_overdelivery_items|column|schema cache/i.test(readError.message)) {
      throw new Error("Примените supabase/migration_receipt_debts.sql для учёта долгов по поставкам");
    }
    throw readError;
  }
  if (!receipt) throw new Error("Поставка не найдена");

  const ordered = receiptOrderedRows(receipt.items);
  const row = ordered.get(String(productId));
  if (!row) throw new Error("Товар не найден в поставке");
  const received = receiptReceivedMap(receipt).get(String(productId)) || 0;
  const excessQty = Math.round(Math.max(0, received - row.quantity) * 1000) / 1000;
  if (excessQty <= 0.0009) throw new Error("По этой позиции нет долга за излишек");

  const paidItems = Array.isArray(receipt.paid_overdelivery_items)
    ? receipt.paid_overdelivery_items.filter((item: any) => item && typeof item === "object")
    : [];
  const existingPaidQty = paidItems
    .filter((item: any) => String(item.productId || "") === String(productId))
    .reduce((sum: number, item: any) => sum + Math.max(0, Number(item.paidQty) || 0), 0);
  if (existingPaidQty >= excessQty - 0.0009) {
    throw new Error("Долг за этот излишек уже отмечен оплаченным");
  }

  const now = new Date().toISOString();
  const nextPaidItems = paidItems.filter(
    (item: any) => String(item.productId || "") !== String(productId)
  );
  nextPaidItems.push({ productId: String(productId), paidQty: excessQty, paidAt: now });
  const { error: updateError } = await db
    .from("warehouse_receipts")
    .update({
      paid_overdelivery_items: nextPaidItems,
      updated_at: now,
    })
    .eq("id", id);
  if (updateError) {
    if (updateError.code === "42703" || /paid_overdelivery_items/i.test(updateError.message)) {
      throw new Error("Примените supabase/migration_receipt_debts.sql для учёта долгов по поставкам");
    }
    throw updateError;
  }

  revalidateTag("warehouse-receipts", { expire: 0 });
  const unitPrice = row.quantity > 0 ? row.total / row.quantity : row.unitPrice;
  return {
    paidQty: excessQty - existingPaidQty,
    amount: round2((excessQty - existingPaidQty) * Math.max(0, unitPrice)),
  };
}

/** Убрать поставку из всех активных перевозок (сняли «Заберём сами»/удалили). */
async function removeReceiptFromActiveTransports(receiptId: string): Promise<void> {
  const db = getAdminDb();
  try {
    const { data: rows } = await db
      .from("transports")
      .select("*")
      .in("status", ACTIVE_TRANSPORT_STATUSES);
    for (const row of rows || []) {
      const items = (Array.isArray(row.items) ? row.items : []) as TransportItem[];
      const next = items.filter((it) => String(it.receiptId || "") !== String(receiptId));
      if (next.length === items.length) continue;
      await writeTransportItems(row, next);
    }
  } catch (e) {
    console.error("removeReceiptFromActiveTransports:", e);
  }
}

export async function updateReceipt(id: string, data: any): Promise<void> {
  const db = getAdminDb();
  const { data: existing, error: existErr } = await db.from("warehouse_receipts").select("*").eq("id", id).single();
  if (existErr || !existing) throw new Error("Поступление не найдено");
  if (existing.status === "posted") throw new Error("Нельзя редактировать проведённое поступление");
  if (receiptReceivedMap(existing).size > 0) {
    throw new Error("Нельзя редактировать частично принятую поставку. Сначала отмените приход");
  }

  const items = cleanItems(data.items);
  if (!data.supplier?.trim()) throw new Error("Укажите поставщика");
  if (items.length === 0) throw new Error("Добавьте хотя бы одну позицию");
  const linesTotal = itemsTotal(items);
  const noPayment = data.noPayment === true;
  if (linesTotal <= 0 && !noPayment) throw new Error("Укажите сумму поступления больше нуля");

  const vatRate = data.vatRate !== undefined ? Number(data.vatRate) : Number(existing.vat_rate ?? VAT_RATE);
  const linkedDealIds = Array.isArray(data.linkedDealIds) ? data.linkedDealIds : (Array.isArray(existing.linked_deal_ids) ? existing.linked_deal_ids : []);
  const linkedPaymentIds = Array.isArray(data.linkedPaymentIds) ? data.linkedPaymentIds : [];

  // Номера связанных заказов
  const linkedDealNumbers: number[] = [];
  for (const dealId of linkedDealIds) {
    const { data: deal } = await db.from("customer_deals").select("number").eq("id", dealId).maybeSingle();
    if (deal) linkedDealNumbers.push(Number(deal.number) || 0);
  }

  // Считаем оплаченную сумму по существующим платежам
  const { data: existingPayments } = await db.from("bank_payments")
    .select("*");
  const receiptPayments = (existingPayments || []).filter((p: any) =>
    Array.isArray(p.receipt_ids) && p.receipt_ids.includes(id)
  );
  const paidTotal = receiptPayments.reduce((sum: number, p: any) => {
    const links = Math.max(1, (p.receipt_ids || []).length);
    return p.is_paid === true && p.direction === "outgoing"
      ? sum + (Number(p.amount) || 0) / links
      : sum;
  }, 0);

  // Итог поставки — это ВСЕГДА сумма позиций (как при создании).
  // Раньше здесь было `total = effectivePaidTotal > 0 ? effectivePaidTotal : linesTotal`,
  // из-за чего при редактировании частично оплаченной поставки итог
  // подменялся уже оплаченной суммой: плашка «Оплачено X из Y» исчезала,
  // а итоговая сумма «слетала». Оплаченная часть учитывается отдельно
  // через платежи (paidTotal), а не через total поставки.
  const total = linesTotal;
  const bankAdjustment = 0;

  const supplier = sanitizeCounterpartyName(data.supplier);
  const bankDetailsUpd = {
    bankAccount: cleanText(data.bankAccount, 40),
    bankName: cleanText(data.bankName, 200),
    bankCity: cleanText(data.bankCity, 100),
    bik: cleanText(data.bik, 20),
    correspondentAccount: cleanText(data.correspondentAccount, 40),
  };
  const details = {
    phone: cleanText(data.phone, 60),
    email: cleanText(data.email, 160),
    inn: cleanText(data.inn, 20),
    kpp: cleanText(data.kpp, 20),
    address: cleanText(data.address, 400),
    contactName: cleanText(data.contactName, 160),
    ...bankDetailsUpd,
  };
  if (data.needsTransport === true && !String(details.address || "").trim()) {
    throw new Error("Укажите адрес поставщика — по нему водитель поедет за товаром");
  }

  // Обновляем поступление
  await db.from("warehouse_receipts").update({
    date: String(data.date || "").slice(0, 10),
    supplier,
    phone: details.phone, email: details.email,
    inn: details.inn, kpp: details.kpp,
    address: details.address, contact_name: details.contactName,
    comment: data.comment ? String(data.comment).slice(0, 500) : null,
    bank_account: bankDetailsUpd.bankAccount || null,
    bank_name: bankDetailsUpd.bankName || null,
    bank_city: bankDetailsUpd.bankCity || null,
    bik: bankDetailsUpd.bik || null,
    correspondent_account: bankDetailsUpd.correspondentAccount || null,
    invoice_number: data.invoiceNumber ? cleanText(data.invoiceNumber, 50) : null,
    invoice_date: data.invoiceDate ? String(data.invoiceDate).slice(0, 10) : null,
    items, total, bank_adjustment: bankAdjustment,
    vat_rate: vatRate, vat_amount: includedVat(total, vatRate),
    linked_deal_ids: linkedDealIds, linked_deal_numbers: linkedDealNumbers,
    is_consignment: data.isConsignment === true,
    // «Заберём сами»: пометку можно ставить/снимать и в карточке поставки.
    ...(data.needsTransport !== undefined
      ? {
          needs_transport: data.needsTransport === true,
          transport_planned_date:
            data.needsTransport === true && data.transportPlannedDate
              ? String(data.transportPlannedDate).slice(0, 10)
              : null,
        }
      : {}),
    updated_at: new Date().toISOString(),
  }).eq("id", id);

  // ★ Создаём/обновляем контрагента с ценами
  const counterpartyId = await ensureCounterparty(supplier, "supplier", {
    ...details,
    comment: data.comment,
  });
  const supplierPrices: Record<string, number> = {};
  for (const item of items) {
    if (item.productId && item.price > 0) supplierPrices[item.productId] = item.price;
  }
  if (Object.keys(supplierPrices).length > 0) {
    const { data: cp } = await db.from("counterparties").select("supplier_prices").eq("id", counterpartyId).maybeSingle();
    const mergedPrices = { ...(cp?.supplier_prices || {}), ...supplierPrices };
    await db.from("counterparties").update({ supplier_prices: mergedPrices }).eq("id", counterpartyId);
    for (const [productId, price] of Object.entries(supplierPrices)) {
      await db.from("supplier_prices").upsert({ counterparty_id: counterpartyId, product_id: productId, price });
    }
  }
  // Обновляем counterparty_id на поступлении
  await db.from("warehouse_receipts").update({ counterparty_id: counterpartyId }).eq("id", id);

  // ★ Синхронизация платежей (включая номер счёта и сброс устаревшего авто-назначения)
  const cleanInvoiceNo = data.invoiceNumber ? cleanText(data.invoiceNumber, 50) : null;
  const prevReceiptInvoice = existing.invoice_number
    ? String(existing.invoice_number).trim() || null
    : null;
  const invoiceChangedOnReceipt = cleanInvoiceNo !== prevReceiptInvoice;

  const paidSoloPayments = receiptPayments.filter((p: any) => {
    if (p.is_paid !== true || p.direction !== "outgoing" || p.exclude_from_balance === true) {
      return false;
    }
    const receiptLinks = (p.receipt_ids || []).length;
    const dealLinks = (p.deal_ids || []).length;
    return receiptLinks === 1 && dealLinks === 0;
  });
  if (!noPayment) {
    for (const p of paidSoloPayments) {
      const nextInv = invoiceChangedOnReceipt
        ? cleanInvoiceNo
        : (p.invoice_number || cleanInvoiceNo || null);
      const clearAuto = isAutoPurposeForDocNumbers(p.payment_purpose, [
        existing.number,
        prevReceiptInvoice,
        p.number,
        p.invoice_number,
      ]);
      if (nextInv !== (p.invoice_number ?? null) || clearAuto) {
        await db
          .from("bank_payments")
          .update({
            invoice_number: nextInv,
            ...(clearAuto ? { payment_purpose: null } : {}),
          })
          .eq("id", p.id);
      }
    }
  }

  const unpaidSoloPayments = receiptPayments.filter((p: any) => {
    if (p.is_paid === true) return false;
    const receiptLinks = (p.receipt_ids || []).length;
    const dealLinks = (p.deal_ids || []).length;
    return receiptLinks === 1 && dealLinks === 0;
  });
  const noPaymentClosers = receiptPayments.filter((p: any) => {
    const receiptLinks = (p.receipt_ids || []).length;
    const dealLinks = (p.deal_ids || []).length;
    return p.direction === "outgoing" && p.is_paid === true && p.exclude_from_balance === true && receiptLinks === 1 && dealLinks === 0;
  });
  const noPaymentPaidTotal = noPaymentClosers.reduce(
    (sum: number, p: any) => sum + (Number(p.amount) || 0),
    0
  );
  const paidForRegularSync = noPayment
    ? paidTotal
    : Math.max(0, round2(paidTotal - noPaymentPaidTotal));
  const remaining = Math.max(0, round2(linesTotal - paidForRegularSync));

  if (noPayment) {
    // Переключили поступление в режим «без оплаты»: убираем обычные
    // неоплаченные счета и оставляем одну закрывающую запись вне баланса.
    for (const p of unpaidSoloPayments) {
      await db.from("bank_payments").delete().eq("id", p.id);
    }
    if (linesTotal > 0) {
      const keep = noPaymentClosers[0];
      if (keep) {
        await db.from("bank_payments").update({
          date: String(data.date || "").slice(0, 10),
          counterparty: supplier || "Поставщик", counterparty_id: counterpartyId,
          amount: linesTotal,
          vat_rate: vatRate, vat_amount: includedVat(linesTotal, vatRate),
          is_paid: true, paid_at: String(data.date || "").slice(0, 10),
          exclude_from_balance: true,
          comment: `Поставка без оплаты по приходному ордеру ПО-${existing.number}`,
        }).eq("id", keep.id);
      } else {
        const payNumber = await nextNumber("payment");
        await db.from("bank_payments").insert({
          number: payNumber,
          date: String(data.date || "").slice(0, 10),
          direction: "outgoing", type: "regular",
          counterparty: supplier || "Поставщик", counterparty_id: counterpartyId,
          deal_ids: [], deal_numbers: [],
          receipt_ids: [id], receipt_numbers: [existing.number],
          amount: linesTotal, invoice_number: null,
          vat_rate: vatRate, vat_amount: includedVat(linesTotal, vatRate),
          is_paid: true, paid_at: String(data.date || "").slice(0, 10),
          exclude_from_balance: true,
          comment: `Поставка без оплаты по приходному ордеру ПО-${existing.number}`,
        });
      }
      for (const p of noPaymentClosers.slice(1)) {
        await db.from("bank_payments").delete().eq("id", p.id);
      }
    } else {
      for (const p of noPaymentClosers) {
        await db.from("bank_payments").delete().eq("id", p.id);
      }
    }
  } else {
    // Если сняли режим «без оплаты», удаляем старую закрывающую запись,
    // иначе она продолжит закрывать долг поставщику без реального платежа.
    for (const p of noPaymentClosers) {
      await db.from("bank_payments").delete().eq("id", p.id);
    }

  const requested = (Array.isArray(data.paymentSplits) ? data.paymentSplits : [])
    .map((n: any) => round2(Number(n) || 0))
    .filter((n: number) => n > 0);

  // Целевые суммы
  let targets: number[];
  if (remaining <= 0) {
    targets = [];
  } else if (requested.length > 0) {
    const reqSum = requested.reduce((s: number, n: number) => s + n, 0);
    const factor = reqSum > 0 ? remaining / reqSum : 1;
    targets = requested.map((n: number) => round2(n * factor));
    const headSum = targets.slice(0, -1).reduce((s: number, n: number) => s + n, 0);
    targets[targets.length - 1] = round2(remaining - headSum);
    targets = targets.filter((n: number) => n > 0);
  } else {
    targets = [remaining];
  }

  if (targets.length > 0 && unpaidSoloPayments.length === targets.length) {
    // Количество совпало — обновляем суммы, номер счёта и очищаем устаревшее авто-назначение
    for (let i = 0; i < unpaidSoloPayments.length; i++) {
      const p = unpaidSoloPayments[i];
      const nextInv = invoiceChangedOnReceipt
        ? cleanInvoiceNo
        : (p.invoice_number || cleanInvoiceNo || null);
      const clearAuto = isAutoPurposeForDocNumbers(p.payment_purpose, [
        existing.number,
        prevReceiptInvoice,
        p.number,
        p.invoice_number,
      ]);
      await db.from("bank_payments").update({
        counterparty: supplier, counterparty_id: counterpartyId,
        amount: targets[i],
        invoice_number: nextInv,
        vat_rate: vatRate,
        vat_amount: includedVat(targets[i], vatRate),
        ...(clearAuto ? { payment_purpose: null } : {}),
      }).eq("id", p.id);
    }
  } else {
    // Количество изменилось — удаляем старые неоплаченные и создаём новые
    const inheritedInvoice = invoiceChangedOnReceipt
      ? cleanInvoiceNo
      : (cleanInvoiceNo ??
          unpaidSoloPayments.map((p: any) => p.invoice_number).find(Boolean) ??
          null);
    for (const p of unpaidSoloPayments) {
      await db.from("bank_payments").delete().eq("id", p.id);
    }
    for (let i = 0; i < targets.length; i++) {
      const payNumber = await nextNumber("payment");
      await db.from("bank_payments").insert({
        number: payNumber,
        date: String(data.date || "").slice(0, 10),
        direction: "outgoing", type: "regular",
        counterparty: supplier || "Поставщик", counterparty_id: counterpartyId,
        deal_ids: [], deal_numbers: [],
        receipt_ids: [id], receipt_numbers: [existing.number],
        amount: targets[i], invoice_number: inheritedInvoice,
        vat_rate: vatRate, vat_amount: includedVat(targets[i], vatRate),
        is_paid: false, paid_at: null,
        exclude_from_balance: false,
        comment: `Оплата поставщику по приходному ордеру ПО-${existing.number}${targets.length > 1 ? ` (часть ${i + 1})` : ""}`,
        payment_purpose: null,
        payment_priority: 5,
        payment_kind: "01",
      });
    }
  }
  }

  // Привязываем существующие платежи
  for (const payId of noPayment ? [] : linkedPaymentIds) {
    const { data: pay } = await db.from("bank_payments").select("receipt_ids, receipt_numbers").eq("id", payId).maybeSingle();
    if (pay) {
      const receiptIds = Array.isArray(pay.receipt_ids) ? [...new Set([...pay.receipt_ids, id])] : [id];
      const receiptNumbers = Array.isArray(pay.receipt_numbers) ? [...new Set([...pay.receipt_numbers, existing.number])] : [existing.number];
      await db.from("bank_payments").update({ receipt_ids: receiptIds, receipt_numbers: receiptNumbers }).eq("id", payId);
    }
  }

  invalidateCounterpartyCache(true);
  revalidateTag("warehouse-receipts", { expire: 0 });
  revalidateTag("warehouse-payments", { expire: 0 });
  revalidateTag("products", { expire: 0 });
}

/**
 * Обновляет номер/дату счёта (и при передаче — банковские реквизиты поставщика)
 * у поступления в ЛЮБОМ статусе (включая уже проведённые и частично принятые
 * поставки), не затрагивая складские остатки и позиции, и синхронизирует
 * исходящие платежи этой поставки.
 */
export async function updateReceiptInvoice(
  id: string,
  data: {
    invoiceNumber?: string | null;
    invoiceDate?: string | null;
    bankAccount?: string | null;
    bankName?: string | null;
    bankCity?: string | null;
    bik?: string | null;
    correspondentAccount?: string | null;
    inn?: string | null;
    kpp?: string | null;
  }
): Promise<void> {
  const db = getAdminDb();
  const { data: existing, error: existErr } = await db
    .from("warehouse_receipts")
    .select("*")
    .eq("id", id)
    .single();
  if (existErr || !existing) throw new Error("Поступление не найдено");

  const cleanInvoiceNo =
    data.invoiceNumber !== undefined
      ? (data.invoiceNumber ? cleanText(data.invoiceNumber, 50) : null)
      : (existing.invoice_number ?? null);
  const cleanInvoiceDate =
    data.invoiceDate !== undefined
      ? (data.invoiceDate ? String(data.invoiceDate).slice(0, 10) : null)
      : (existing.invoice_date ?? null);

  const patch: Record<string, any> = {
    invoice_number: cleanInvoiceNo,
    invoice_date: cleanInvoiceDate,
    updated_at: new Date().toISOString(),
  };
  if (data.bankAccount !== undefined) patch.bank_account = cleanText(data.bankAccount, 40) || null;
  if (data.bankName !== undefined) patch.bank_name = cleanText(data.bankName, 200) || null;
  if (data.bankCity !== undefined) patch.bank_city = cleanText(data.bankCity, 100) || null;
  if (data.bik !== undefined) patch.bik = cleanText(data.bik, 20) || null;
  if (data.correspondentAccount !== undefined) patch.correspondent_account = cleanText(data.correspondentAccount, 40) || null;
  if (data.inn !== undefined) patch.inn = cleanText(data.inn, 20) || null;
  if (data.kpp !== undefined) patch.kpp = cleanText(data.kpp, 20) || null;

  const { error: updErr } = await db.from("warehouse_receipts").update(patch).eq("id", id);
  if (updErr) throw updErr;

  const prevReceiptInvoice = existing.invoice_number
    ? String(existing.invoice_number).trim() || null
    : null;
  const invoiceChanged = cleanInvoiceNo !== prevReceiptInvoice;

  const { data: existingPayments } = await db
    .from("bank_payments")
    .select("id,number,direction,exclude_from_balance,receipt_ids,deal_ids,invoice_number,payment_purpose")
    .eq("direction", "outgoing");

  for (const p of existingPayments || []) {
    if (p.exclude_from_balance === true) continue;
    const rids = Array.isArray(p.receipt_ids) ? p.receipt_ids : [];
    const dids = Array.isArray(p.deal_ids) ? p.deal_ids : [];
    if (rids.length !== 1 || String(rids[0]) !== String(id) || dids.length !== 0) continue;

    const nextInv = invoiceChanged
      ? cleanInvoiceNo
      : (p.invoice_number || cleanInvoiceNo || null);
    const clearAuto = isAutoPurposeForDocNumbers(p.payment_purpose, [
      existing.number,
      prevReceiptInvoice,
      p.number,
      p.invoice_number,
    ]);
    if (nextInv !== (p.invoice_number ?? null) || clearAuto) {
      await db
        .from("bank_payments")
        .update({
          invoice_number: nextInv,
          ...(clearAuto ? { payment_purpose: null } : {}),
        })
        .eq("id", p.id);
    }
  }

  revalidateTag("warehouse-receipts", { expire: 0 });
  revalidateTag("warehouse-payments", { expire: 0 });
}

export async function deleteReceipt(id: string): Promise<void> {
  const db = getAdminDb();
  const { data: existing } = await db.from("warehouse_receipts").select("*").eq("id", id).single();
  if (!existing) throw new Error("Поступление не найдено");
  if (receiptReceivedMap(existing).size > 0) {
    throw new Error("Сначала отмените уже принятый товар, затем удалите поставку");
  }

  // Удаляем ВСЕ связанные платежи (оплаченные и неоплаченные)
  try {
    const { data: allPayments } = await db.from("bank_payments").select("*");
    const linked = (allPayments || []).filter((p: any) =>
      Array.isArray(p.receipt_ids) && p.receipt_ids.includes(id)
    );
    for (const payment of linked) {
      // Оплаченные — только отвязываем, неоплаченные — удаляем
      if (payment.is_paid) {
        const newIds = (payment.receipt_ids || []).filter((rid: string) => rid !== id);
        const newNums = (payment.receipt_numbers || []).filter((_: any, i: number) =>
          (payment.receipt_ids || [])[i] !== id
        );
        await db.from("bank_payments").update({
          receipt_ids: newIds,
          receipt_numbers: newNums,
        }).eq("id", payment.id);
      } else {
        await db.from("bank_payments").delete().eq("id", payment.id);
      }
    }
  } catch (e) {
    console.error("deleteReceipt: ошибка удаления платежей:", e);
  }

  // Удалённой поставки в рейсах быть не должно: убираем её точки из
  // активных перевозок, чтобы в путевом листе не висел несуществующий груз.
  await removeReceiptFromActiveTransports(id);

  await db.from("warehouse_receipts").delete().eq("id", id);
  revalidateTag("warehouse-receipts", { expire: 0 });
  revalidateTag("warehouse-payments", { expire: 0 });
}

// ─── Deals CRUD ────────────────────────────────────────────

export async function createDeal(data: any): Promise<{ id: string; number: number }> {
  const items = cleanItems(data.items);
  if (!data.customerName?.trim()) throw new Error("Укажите покупателя");
  if (items.length === 0) throw new Error("Добавьте хотя бы одну позицию");

  // Хознужды — списание товара на собственные нужды: цены могут быть
  // нулевыми, счёт покупателю не выставляется. Для обычного заказа
  // проверку оставляем: бесплатная продажа почти всегда опечатка.
  const isInternal = data.isInternal === true;
  const linesTotal = itemsTotal(items);
  if (linesTotal <= 0 && !isInternal) {
    throw new Error(
      "Укажите цену товаров, итог заказа должен быть больше нуля. Чтобы списать товар бесплатно, включите «Хознужды»."
    );
  }

  const db = getAdminDb();
  const linkedPaymentIds = Array.isArray(data.linkedPaymentIds) ? data.linkedPaymentIds : [];

  const number = await nextNumber("deal");
  const paymentNumber = await nextNumber("payment");
  const date = data.date || new Date().toISOString().slice(0, 10);
  const customerName = sanitizeCounterpartyName(String(data.customerName));
  const vatRate =
    data.vatRate !== undefined && data.vatRate !== null
      ? Number(data.vatRate)
      : VAT_RATE;
  const delivery = parseDealDelivery(data);
  if (delivery.has_delivery && !delivery.delivery_address) {
    throw new Error("Укажите адрес доставки");
  }
  if (delivery.has_delivery && delivery.delivery_type === "paid" && delivery.delivery_cost <= 0) {
    throw new Error("Укажите сумму платной доставки");
  }
  // Итог заказа = товары + платная доставка
  const total = round2(linesTotal + (delivery.delivery_cost || 0));
  const vatAmount = includedVat(total, vatRate);

  const details = {
    phone: cleanText(data.customerPhone, 60),
    email: cleanText(data.email, 160),
    inn: cleanText(data.inn, 20),
    kpp: cleanText(data.kpp, 20),
    address: cleanText(data.address, 400) || delivery.delivery_address,
    contactName: cleanText(data.contactName, 160),
  };

  // ★ Создаём контрагента-покупателя
  const counterpartyId = await ensureCounterparty(customerName, "customer", {
    ...details, comment: data.comment,
  });

  // ★ Создаём заказ покупателя
  const { data: dealResult, error: dealError } = await db.from("customer_deals").insert({
    number, date, customer_name: customerName, counterparty_id: counterpartyId,
    customer_phone: details.phone,
    phone: details.phone, email: details.email,
    inn: details.inn, kpp: details.kpp,
    address: details.address, contact_name: details.contactName,
    comment: data.comment ? String(data.comment).slice(0, 500) : null,
    items, total, bank_adjustment: round2(total - linesTotal),
    vat_rate: vatRate, vat_amount: vatAmount,
    status: "new",
    is_reserved: data.isReserved === true,
    is_internal: isInternal,
    ...delivery,
  }).select("id").single();
  if (dealError) throw dealError;

  // ★ Создаём входящий счёт(ы) — с учётом разбиения на части
  const paymentSplits = (Array.isArray(data.paymentSplits) ? data.paymentSplits : [])
    .map((n: any) => round2(Number(n) || 0))
    .filter((n: number) => n > 0);

  const targets: number[] = [];
  if (paymentSplits.length > 1) {
    // Масштабируем части, чтобы их сумма = total
    const reqSum = paymentSplits.reduce((s: number, n: number) => s + n, 0);
    const factor = reqSum > 0 ? total / reqSum : 1;
    for (let i = 0; i < paymentSplits.length; i++) {
      targets.push(i === paymentSplits.length - 1
        ? round2(total - targets.reduce((s, v) => round2(s + v), 0))
        : round2(paymentSplits[i] * factor)
      );
    }
  } else {
    targets.push(total);
  }

  // По хознуждам денег не ждут — счёт не создаём вовсе.
  if (isInternal) targets.length = 0;

  // Наличная касса и карта ЮМ работают одинаково: платёж сразу проведён.
  // Расчётный счёт остаётся ожидаемым до ручного проведения в банке.
  const payMethod = String(data.paymentMethod || "regular");
  const isCash = payMethod === "cash";
  const isYmCard = payMethod === "ym_card";
  const isVmCard = payMethod === "vm_card";
  const isImmediatePayment = isCash || isYmCard || isVmCard;
  const paymentType: BankPaymentType = isCash
    ? "cash"
    : isYmCard
      ? "ym_card"
      : isVmCard
        ? "vm_card"
        : "regular";
  // paid_at — текстовая дата YYYY-MM-DD (как во всех остальных местах).
  // Раньше сюда писался полный ISO-таймстамп, из-за чего дата оплаты
  // выпадала из общего формата.
  const paidDate = date || new Date().toISOString().slice(0, 10);

  for (let i = 0; i < targets.length; i++) {
    const payNum = targets.length > 1 ? await nextNumber("payment") : paymentNumber;
    // Ошибку вставки не глотаем: иначе заказ создавался бы без платежа,
    // и оплата «пропадала» бы молча.
    const { error: payError } = await db.from("bank_payments").insert({
      number: payNum, date,
      direction: "incoming",
      type: paymentType,
      counterparty: customerName, counterparty_id: counterpartyId,
      deal_ids: [dealResult.id], deal_numbers: [number],
      receipt_ids: [], receipt_numbers: [],
      amount: targets[i], invoice_number: null,
      vat_rate: vatRate, vat_amount: includedVat(targets[i], vatRate),
      is_paid: isImmediatePayment,
      paid_at: isImmediatePayment ? paidDate : null,
      exclude_from_balance: false,
      comment: isCash
        ? `Оплата наличными по заказу ЗК-${number}${targets.length > 1 ? ` (часть ${i + 1})` : ""}`
        : isYmCard
          ? `Оплата на карту ЮМ по заказу ЗК-${number}${targets.length > 1 ? ` (часть ${i + 1})` : ""}`
          : isVmCard
            ? `Оплата на карту В.М. по заказу ЗК-${number}${targets.length > 1 ? ` (часть ${i + 1})` : ""}`
            : `Счёт покупателю по заказу ЗК-${number}${targets.length > 1 ? ` (часть ${i + 1})` : ""}`,
    });
    if (payError) {
      console.error("createDeal: не удалось создать платёж:", payError);
      throw new Error(`Не удалось создать платёж: ${payError.message}`);
    }
  }

  // Привязываем существующие платежи
  for (const payId of linkedPaymentIds) {
    const { data: pay } = await db.from("bank_payments").select("deal_ids, deal_numbers").eq("id", payId).maybeSingle();
    if (pay) {
      const dealIds = Array.isArray(pay.deal_ids) ? [...pay.deal_ids, dealResult.id] : [dealResult.id];
      const dealNumbers = Array.isArray(pay.deal_numbers) ? [...pay.deal_numbers, number] : [number];
      await db.from("bank_payments").update({ deal_ids: dealIds, deal_numbers: dealNumbers }).eq("id", payId);
    }
  }

  revalidateTag("warehouse-deals", { expire: 0 });
  revalidateTag("warehouse-payments", { expire: 0 });
  revalidateTag("warehouse-counterparties", { expire: 0 });
  return { id: dealResult.id, number };
}

/**
 * Массовая загрузка старых проведённых заказов контрагентов (архив).
 *
 * Отличия от обычного createDeal:
 *  - заказы создаются сразу со статусом «completed» и пометкой is_archive;
 *  - склад НЕ затрагивается (нет отгрузки, нет движения остатков);
 *  - банк НЕ затрагивается (не создаются платежи/счета);
 *  - контрагент создаётся автоматически, если его ещё нет;
 *  - суммы попадают в отчёты и в автоматический прогноз выручки.
 *
 * Строки группируются по дате: одна дата → один заказ с позициями.
 */
export async function importHistoricalDeals(data: {
  customerName: string;
  rows: {
    date?: string | null;
    productId?: string | null;
    name?: string;
    sku?: string | null;
    quantity: number;
    price: number;
  }[];
  comment?: string | null;
}): Promise<{
  created: number;
  totalSum: number;
  deals: { id: string; number: number; date: string; total: number }[];
}> {
  const customerName = sanitizeCounterpartyName(String(data.customerName || ""));
  if (!customerName) throw new Error("Укажите контрагента");
  const rawRows = Array.isArray(data.rows) ? data.rows : [];
  if (rawRows.length === 0) throw new Error("Добавьте хотя бы одну позицию");

  const today = new Date().toISOString().slice(0, 10);
  const comment = data.comment ? String(data.comment).slice(0, 500) : null;

  // Собираем строки: чистим, считаем сумму строки, фильтруем непустые
  const rows = rawRows
    .map((row) => {
      const quantity = Math.max(0, Number(row.quantity) || 0);
      const price = Math.max(0, Number(row.price) || 0);
      const name = String(row.name || "").trim();
      return {
        date: /^\d{4}-\d{2}-\d{2}$/.test(String(row.date || ""))
          ? String(row.date)
          : today,
        productId: row.productId ? String(row.productId) : null,
        name,
        sku: row.sku ? String(row.sku).slice(0, 80) : null,
        quantity,
        price,
        lineTotal: round2(quantity * price),
      };
    })
    .filter((r) => r.name && r.quantity > 0);

  if (rows.length === 0) {
    throw new Error("Нет заполненных строк: укажите товар, количество и цену");
  }
  const totalSum = round2(rows.reduce((s, r) => s + r.lineTotal, 0));
  if (totalSum <= 0) throw new Error("Сумма загрузки должна быть больше нуля");

  // Контрагент создаётся автоматически (роль — покупатель)
  const counterpartyId = await ensureCounterparty(customerName, "customer", {
    comment: comment ?? undefined,
  });

  // Группируем по дате: одна дата → один заказ с несколькими позициями
  const byDate = new Map<string, typeof rows>();
  for (const row of rows) {
    const list = byDate.get(row.date) || [];
    list.push(row);
    byDate.set(row.date, list);
  }

  const db = getAdminDb();
  const createdDeals: { id: string; number: number; date: string; total: number }[] = [];

  for (const [date, group] of byDate) {
    const items = group.map((r) => ({
      productId: r.productId || "",
      name: r.name,
      sku: r.sku ?? null,
      quantity: r.quantity,
      price: r.price,
      lineTotal: r.lineTotal,
      unit: "piece" as const,
    }));
    const total = itemsTotal(items);
    const number = await nextNumber("deal");
    const vatRate = VAT_RATE;
    const vatAmount = includedVat(total, vatRate);

    const { data: inserted, error } = await db
      .from("customer_deals")
      .insert({
        number,
        date,
        customer_name: customerName,
        counterparty_id: counterpartyId,
        items,
        total,
        bank_adjustment: 0,
        vat_rate: vatRate,
        vat_amount: vatAmount,
        status: "completed",
        is_archive: true,
        archive_note: comment,
        comment: comment
          ? `Архив (загрузка): ${comment}`.slice(0, 500)
          : "Архивный заказ (массовая загрузка)",
      })
      .select("id")
      .single();
    if (error) throw error;
    createdDeals.push({ id: inserted.id, number, date, total });
  }

  revalidateTag("warehouse-deals", { expire: 0 });
  revalidateTag("warehouse-counterparties", { expire: 0 });
  return { created: createdDeals.length, totalSum, deals: createdDeals };
}

/**
 * Прямая связь «заказ в учёте ↔ заявка на сайте».
 * Любое изменение жизненного цикла заказа покупателя (ЗК) отражаем
 * в исходной заявке сайта: менеджер видит актуальный статус на странице
 * заявок, а клиент — в личном кабинете (кабинет читает ту же строку orders).
 * Ошибка синхронизации не должна откатывать операцию учёта — только логируем.
 */
async function syncWebsiteOrderFromDeal(
  dealId: string,
  status: "new" | "in_progress" | "ready" | "completed" | "rejected",
  closeReason: string | null = null,
  opts?: { fromStatuses?: string[] }
): Promise<void> {
  try {
    const db = getAdminDb();
    let q = db
      .from("orders")
      .update({
        status,
        close_reason: closeReason,
        updated_at: new Date().toISOString(),
      })
      .eq("deal_id", dealId);
    // Не откатываем заявку назад по воронке: например, частичная отгрузка
    // не должна сбрасывать «Готов к выдаче» обратно в «В работе».
    if (opts?.fromStatuses?.length) {
      q = q.in("status", opts.fromStatuses);
    }
    const { error } = await q;
    if (error) throw error;
    revalidateTag("orders", { expire: 0 });
  } catch (e) {
    console.error(`syncWebsiteOrderFromDeal(ЗК ${dealId} → ${status}):`, e);
  }
}

export async function postDeal(id: string, shippedItems?: { productId: string; quantity: number }[]): Promise<{ fullyShipped: boolean }> {
  const db = getAdminDb();
  const { data: deal } = await db.from("customer_deals").select("*").eq("id", id).single();
  if (!deal) throw new Error("Заказ не найден");
  if (deal.status === "completed") throw new Error("Уже проведён");
  if (deal.status === "cancelled") throw new Error("Заказ отменён");

  const dealItems = (deal.items || []) as StockDocItem[];
  // Остаток к отгрузке с учётом уже отгруженного (в т.ч. перевозками).
  const remainingRows = dealRemainingItems(dealItems, deal.shipped_items);
  const remainingMap = new Map(remainingRows.map((r) => [r.productId, r.remaining]));

  // ★ Считаем, сколько списываем ИМЕННО СЕЙЧАС.
  //   Раньше «полная отгрузка» списывала весь заказ повторно, даже если часть
  //   уже ушла перевозкой, — склад уходил в минус на величину дубля, а при
  //   отмене возвращалось только количество из shipped_items. Отсюда и
  //   пропадавшие ящики. Теперь списываем строго остаток.
  let toShip: { productId: string; quantity: number }[];
  if (!shippedItems || shippedItems.length === 0) {
    toShip = remainingRows
      .filter((r) => r.remaining > 0)
      .map((r) => ({ productId: r.productId, quantity: r.remaining }));
  } else {
    const requested = new Map<string, number>();
    for (const si of shippedItems) {
      const pid = String(si?.productId || "");
      const qty = Math.max(0, Number(si?.quantity) || 0);
      if (!pid || qty <= 0) continue;
      requested.set(pid, (requested.get(pid) || 0) + qty);
    }
    toShip = [];
    for (const [pid, qty] of requested) {
      // Больше остатка отгрузить нельзя — иначе shipped_items разойдётся
      // со складом и возврат при отмене будет неполным.
      const capped = Math.min(qty, remainingMap.get(pid) ?? 0);
      if (capped > 0) toShip.push({ productId: pid, quantity: capped });
    }
  }

  // Обновляем кумулятивный shipped_items (по одной строке на товар)
  const shippedMap = shippedQtyMap(deal.shipped_items);
  for (const s of toShip) {
    shippedMap.set(s.productId, (shippedMap.get(s.productId) || 0) + s.quantity);
  }
  const orderedIds = orderedQtyMap(dealItems);
  const names = new Map<string, string>();
  for (const it of dealItems) {
    const pid = String(it.productId || "");
    if (pid && !names.has(pid)) names.set(pid, String(it.name || ""));
  }
  const newShipped = [...orderedIds.keys()].map((productId) => ({
    productId,
    name: names.get(productId) || "",
    shippedQty: shippedMap.get(productId) || 0,
  }));

  // Склад меняем по дельте shipped_items, а не по локальному списку.
  // Так ручная частичная отгрузка всегда даёт тот же результат,
  // что и последующая перевозка/отмена — без расхождения счётчика
  // заказа и фактического остатка на складе.
  await applyShippedItemsDelta(
    (Array.isArray(deal.shipped_items) ? deal.shipped_items : []) as {
      productId: string;
      name?: string;
      shippedQty: number;
    }[],
    newShipped
  );

  // Заказ без позиций закрываем сразу — списывать нечего.
  const fullyShipped =
    dealItems.length === 0 ? true : isDealFullyShipped(dealItems, newShipped);

  const updatePayload: any = {
    shipped_items: newShipped,
    updated_at: new Date().toISOString(),
  };

  if (fullyShipped) {
    updatePayload.status = "completed";
    updatePayload.delivery_released_at = new Date().toISOString();
  }

  await db.from("customer_deals").update(updatePayload).eq("id", id);
  // Перевозки должны видеть новый остаток: уменьшаем плановые количества,
  // а полностью отгруженный заказ убираем из активных перевозок.
  await syncDealTransportState(id);
  // ★ Заявка на сайте (и в ЛК клиента): полностью проведённый заказ —
  //   заявка закрывается («Проведена» → архив), частичная отгрузка — «В работе»
  //   (но не сбрасываем «Готов к выдаче», если менеджер уже собрал заказ).
  await syncWebsiteOrderFromDeal(
    id,
    fullyShipped ? "completed" : "in_progress",
    null,
    fullyShipped ? undefined : { fromStatuses: ["new", "in_progress"] }
  );
  revalidateTag("warehouse-deals", { expire: 0 });
  revalidateTag("products", { expire: 0 });
  revalidateTag("deliveries", { expire: 0 });
  return { fullyShipped };
}

/** Отменить отгрузку (вернуть товары на склад, очистить shipped_items) */
export async function unshipDeal(id: string): Promise<void> {
  const db = getAdminDb();
  const { data: deal } = await db.from("customer_deals").select("*").eq("id", id).single();
  if (!deal) throw new Error("Заказ не найден");

  // Возвращаем на склад ровно то, что числится в shipped_items.
  await applyShippedItemsDelta(
    (Array.isArray(deal.shipped_items) ? deal.shipped_items : []) as {
      productId: string;
      name?: string;
      shippedQty: number;
    }[],
    []
  );
  await returnLegacyCompletedDealToStock(deal);

  await db.from("customer_deals").update({
    shipped_items: [],
    // Отгрузка отменена — заказ снова активен и должен вернуться в доставки.
    status: "new",
    delivery_released_at: null,
    updated_at: new Date().toISOString(),
  }).eq("id", id);

  await syncDealTransportState(id);
  // ★ Заявка на сайте возвращается из архива в «В работе».
  await syncWebsiteOrderFromDeal(id, "in_progress", null);
  revalidateTag("warehouse-deals", { expire: 0 });
  revalidateTag("products", { expire: 0 });
  revalidateTag("deliveries", { expire: 0 });
}

export async function cancelDeal(id: string, reason: string | null = null): Promise<void> {
  const db = getAdminDb();
  const { data: deal } = await db.from("customer_deals").select("*").eq("id", id).single();
  if (!deal) throw new Error("Заказ не найден");
  if (deal.status === "cancelled") throw new Error("Уже отменён");

  // Если были отгрузки — возвращаем на склад ровно списанные количества.
  await applyShippedItemsDelta(
    (Array.isArray(deal.shipped_items) ? deal.shipped_items : []) as {
      productId: string;
      name?: string;
      shippedQty: number;
    }[],
    []
  );
  await returnLegacyCompletedDealToStock(deal);

  await db.from("customer_deals").update({
    status: "cancelled", cancel_reason: reason,
    shipped_items: [],
    delivery_released_at: null,
    updated_at: new Date().toISOString(),
  }).eq("id", id);
  // Отменённый заказ убираем из активных перевозок.
  await removeDealFromActiveTransports(id);
  // ★ Заявка на сайте (и в ЛК клиента) тоже закрывается: «Отменена».
  await syncWebsiteOrderFromDeal(id, "rejected", reason || "Заказ отменён");
  revalidateTag("warehouse-deals", { expire: 0 });
  revalidateTag("products", { expire: 0 });
  revalidateTag("deliveries", { expire: 0 });
}

export async function updateDeal(id: string, data: any): Promise<void> {
  const db = getAdminDb();
  const { data: existing, error: existErr } = await db.from("customer_deals").select("*").eq("id", id).single();
  if (existErr || !existing) throw new Error("Заказ не найден");
  if (existing.status === "completed") throw new Error("Нельзя редактировать проведённый заказ");

  const items = cleanItems(data.items);
  if (!data.customerName?.trim()) throw new Error("Укажите покупателя");
  if (items.length === 0) throw new Error("Добавьте хотя бы одну позицию");
  const isInternal =
    data.isInternal !== undefined
      ? data.isInternal === true
      : Boolean(existing.is_internal);
  const linesTotal = itemsTotal(items);
  if (linesTotal <= 0 && !isInternal) {
    throw new Error(
      "Укажите цену товаров, итог заказа должен быть больше нуля. Чтобы списать товар бесплатно, включите «Хознужды»."
    );
  }

  const vatRate =
    data.vatRate !== undefined && data.vatRate !== null
      ? Number(data.vatRate)
      : Number(existing.vat_rate ?? VAT_RATE);
  const delivery = parseDealDelivery({
    hasDelivery:
      data.hasDelivery !== undefined
        ? data.hasDelivery
        : existing.has_delivery,
    deliveryType:
      data.deliveryType !== undefined
        ? data.deliveryType
        : existing.delivery_type,
    deliveryCost:
      data.deliveryCost !== undefined
        ? data.deliveryCost
        : existing.delivery_cost,
    deliveryAddress:
      data.deliveryAddress !== undefined
        ? data.deliveryAddress
        : existing.delivery_address,
    deliveryPlannedDate:
      data.deliveryPlannedDate !== undefined
        ? data.deliveryPlannedDate
        : existing.delivery_planned_date,
    deliveryNote:
      data.deliveryNote !== undefined
        ? data.deliveryNote
        : existing.delivery_note,
    deliveryContact: data.deliveryContact,
    deliveryPhone: data.deliveryPhone,
    contactName: data.contactName,
    customerPhone: data.customerPhone,
    address: data.address ?? existing.address,
  });
  if (delivery.has_delivery && !delivery.delivery_address) {
    throw new Error("Укажите адрес доставки");
  }
  if (delivery.has_delivery && delivery.delivery_type === "paid" && delivery.delivery_cost <= 0) {
    throw new Error("Укажите сумму платной доставки");
  }
  const total = round2(linesTotal + (delivery.delivery_cost || 0));
  const vatAmount = includedVat(total, vatRate);
  const customerName = sanitizeCounterpartyName(String(data.customerName));
  const date = String(data.date || "").slice(0, 10);

  const details = {
    phone: cleanText(data.customerPhone, 60),
    email: cleanText(data.email, 160),
    inn: cleanText(data.inn, 20),
    kpp: cleanText(data.kpp, 20),
    address: cleanText(data.address, 400) || delivery.delivery_address,
    contactName: cleanText(data.contactName, 160),
  };

  // ★ Создаём/обновляем контрагента
  const counterpartyId = await ensureCounterparty(customerName, "customer", {
    ...details, comment: data.comment,
  });

  // Считаем оплаченную сумму по существующим платежам
  const { data: existingPayments } = await db.from("bank_payments").select("*");
  const dealPayments = (existingPayments || []).filter((p: any) =>
    Array.isArray(p.deal_ids) && p.deal_ids.includes(id)
  );
  const paidTotal = dealPayments.reduce((sum: number, p: any) => {
    const links = Math.max(1, (p.deal_ids || []).length);
    return p.is_paid === true && p.direction === "incoming"
      ? sum + (Number(p.amount) || 0) / links
      : sum;
  }, 0);
  const bankAdjustment = round2(total - linesTotal);

  // Обновляем заказ
  await db.from("customer_deals").update({
    date, customer_name: customerName, counterparty_id: counterpartyId,
    customer_phone: details.phone,
    phone: details.phone, email: details.email,
    inn: details.inn, kpp: details.kpp,
    address: details.address, contact_name: details.contactName,
    comment: data.comment ? String(data.comment).slice(0, 500) : null,
    items, total, bank_adjustment: bankAdjustment,
    vat_rate: vatRate, vat_amount: vatAmount,
    is_reserved: data.isReserved === true,
    is_internal: isInternal,
    ...delivery,
    updated_at: new Date().toISOString(),
  }).eq("id", id);

  // ★ Синхронизация входящих платежей
  const unpaidSoloPayments = dealPayments.filter((p: any) => {
    if (p.is_paid === true) return false;
    const dealLinks = (p.deal_ids || []).length;
    const receiptLinks = (p.receipt_ids || []).length;
    return dealLinks === 1 && receiptLinks === 0;
  });

  // Способ оплаты наследуем из существующего ПЛ, если форма его не передала.
  const inheritedMethod = dealPayments.some(
    (payment: any) => payment.type === "cash" && payment.direction === "incoming"
  )
    ? "cash"
    : dealPayments.some(
        (payment: any) => payment.direction === "incoming" && payment.type === "vm_card"
      )
      ? "vm_card"
      : dealPayments.some(
          (payment: any) =>
            payment.direction === "incoming" &&
            (payment.type === "ym_card" || payment.cash_destination === "card")
        )
        ? "ym_card"
        : "regular";
  const requestedMethod =
    data.paymentMethod !== undefined
      ? String(data.paymentMethod)
      : inheritedMethod;
  const dealPaymentMethod =
    requestedMethod === "cash" ||
    requestedMethod === "ym_card" ||
    requestedMethod === "vm_card"
      ? requestedMethod
      : "regular";
  const payType: BankPaymentType = dealPaymentMethod;
  const isImmediatePayment = dealPaymentMethod !== "regular";

  const remaining = Math.max(0, round2(total - paidTotal));

  // Разбиение на части (аналогично receipts)
  const paymentSplits = (Array.isArray(data.paymentSplits) ? data.paymentSplits : [])
    .map((n: any) => round2(Number(n) || 0))
    .filter((n: number) => n > 0);

  let targets: number[];
  if (remaining <= 0) {
    targets = [];
  } else if (paymentSplits.length > 1) {
    const reqSum = paymentSplits.reduce((s: number, n: number) => s + n, 0);
    const factor = reqSum > 0 ? remaining / reqSum : 1;
    targets = paymentSplits.map((n: number) => round2(n * factor));
    const headSum = targets.slice(0, -1).reduce((s: number, n: number) => s + n, 0);
    targets[targets.length - 1] = round2(remaining - headSum);
    targets = targets.filter((n: number) => n > 0);
  } else {
    targets = [remaining];
  }

  const payDate = date || new Date().toISOString().slice(0, 10);

  if (targets.length > 0 && unpaidSoloPayments.length === targets.length) {
    // Количество совпало — обновляем суммы (и тип, если заказ наличный)
    for (let i = 0; i < unpaidSoloPayments.length; i++) {
      await db.from("bank_payments").update({
        counterparty: customerName, counterparty_id: counterpartyId,
        type: payType,
        amount: targets[i], vat_rate: vatRate, vat_amount: includedVat(targets[i], vatRate),
        comment: dealPaymentMethod === "cash"
          ? `Оплата наличными по заказу ЗК-${existing.number}${targets.length > 1 ? ` (часть ${i + 1})` : ""}`
          : dealPaymentMethod === "ym_card"
            ? `Оплата на карту ЮМ по заказу ЗК-${existing.number}${targets.length > 1 ? ` (часть ${i + 1})` : ""}`
            : dealPaymentMethod === "vm_card"
              ? `Оплата на карту В.М. по заказу ЗК-${existing.number}${targets.length > 1 ? ` (часть ${i + 1})` : ""}`
              : `Счёт покупателю по заказу ЗК-${existing.number}${targets.length > 1 ? ` (часть ${i + 1})` : ""}`,
        // Наличка и карты считаются полученными сразу.
        is_paid: isImmediatePayment,
        paid_at: isImmediatePayment ? payDate : null,
      }).eq("id", unpaidSoloPayments[i].id);
    }
  } else {
    // Количество изменилось — удаляем старые неоплаченные и создаём новые
    for (const p of unpaidSoloPayments) {
      await db.from("bank_payments").delete().eq("id", p.id);
    }
    for (let i = 0; i < targets.length; i++) {
      const payNumber = await nextNumber("payment");
      await db.from("bank_payments").insert({
        number: payNumber, date,
        direction: "incoming", type: payType,
        counterparty: customerName, counterparty_id: counterpartyId,
        deal_ids: [id], deal_numbers: [existing.number],
        receipt_ids: [], receipt_numbers: [],
        amount: targets[i], invoice_number: null,
        vat_rate: vatRate, vat_amount: includedVat(targets[i], vatRate),
        // Наличные и ЮМ проводим сразу, расчётный счёт ждёт поступления.
        is_paid: isImmediatePayment,
        paid_at: isImmediatePayment ? payDate : null,
        exclude_from_balance: false,
        comment: dealPaymentMethod === "cash"
          ? `Оплата наличными по заказу ЗК-${existing.number}${targets.length > 1 ? ` (часть ${i + 1})` : ""}`
          : dealPaymentMethod === "ym_card"
            ? `Оплата на карту ЮМ по заказу ЗК-${existing.number}${targets.length > 1 ? ` (часть ${i + 1})` : ""}`
            : dealPaymentMethod === "vm_card"
              ? `Оплата на карту В.М. по заказу ЗК-${existing.number}${targets.length > 1 ? ` (часть ${i + 1})` : ""}`
              : `Счёт покупателю по заказу ЗК-${existing.number}${targets.length > 1 ? ` (часть ${i + 1})` : ""}`,
      });
    }
  }

  // Привязываем существующие платежи
  const linkedPaymentIds = Array.isArray(data.linkedPaymentIds) ? data.linkedPaymentIds : [];
  for (const payId of linkedPaymentIds) {
    const { data: pay } = await db.from("bank_payments").select("deal_ids, deal_numbers").eq("id", payId).maybeSingle();
    if (pay) {
      const dealIds = Array.isArray(pay.deal_ids) ? [...new Set([...pay.deal_ids, id])] : [id];
      const dealNumbers = Array.isArray(pay.deal_numbers) ? [...new Set([...pay.deal_numbers, existing.number])] : [existing.number];
      await db.from("bank_payments").update({ deal_ids: dealIds, deal_numbers: dealNumbers }).eq("id", payId);
    }
  }

  invalidateCounterpartyCache();
  revalidateTag("warehouse-deals", { expire: 0 });
  revalidateTag("warehouse-payments", { expire: 0 });
}

export async function deleteDeal(id: string): Promise<void> {
  const db = getAdminDb();
  const { data: existing } = await db.from("customer_deals").select("*").eq("id", id).single();
  if (!existing) throw new Error("Заказ не найден");

  // Если были отгрузки — возвращаем на склад ровно списанные количества.
  await applyShippedItemsDelta(
    (Array.isArray(existing.shipped_items) ? existing.shipped_items : []) as {
      productId: string;
      name?: string;
      shippedQty: number;
    }[],
    []
  );
  await returnLegacyCompletedDealToStock(existing);
  // Заказа больше нет — убираем его из активных перевозок.
  await removeDealFromActiveTransports(id);

  // ★ Удаляем связанные НЕПРОВЕДЁННЫЕ платежи, чтобы не приходилось
  //   чистить их руками в банке. Проведённые (is_paid) не трогаем —
  //   они уже повлияли на баланс; только отвязываем удаляемый заказ.
  try {
    const { data: payments } = await db
      .from("bank_payments")
      .select("*")
      .contains("deal_ids", [id]);

    for (const payment of payments || []) {
      const dealIds = Array.isArray(payment.deal_ids)
        ? payment.deal_ids.map((d: unknown) => String(d))
        : [];
      const dealNumbers = Array.isArray(payment.deal_numbers)
        ? payment.deal_numbers
        : [];
      const receiptLinks = Array.isArray(payment.receipt_ids) ? payment.receipt_ids : [];
      const onlyThisDeal = dealIds.length === 1 && dealIds[0] === String(id) && receiptLinks.length === 0;

      if (!payment.is_paid && onlyThisDeal) {
        // Непроведённый платёж, привязанный только к этому заказу — удаляем.
        await db.from("bank_payments").delete().eq("id", payment.id);
        continue;
      }

      // Остальные (проведённые или общие) — отвязываем заказ, платёж живёт.
      const newDealIds: string[] = [];
      const newDealNumbers: unknown[] = [];
      for (let i = 0; i < dealIds.length; i++) {
        if (dealIds[i] === String(id)) continue;
        newDealIds.push(dealIds[i]);
        if (i < dealNumbers.length) newDealNumbers.push(dealNumbers[i]);
      }
      await db
        .from("bank_payments")
        .update({ deal_ids: newDealIds, deal_numbers: newDealNumbers })
        .eq("id", payment.id);
    }
  } catch (e) {
    console.error("deleteDeal: ошибка удаления/отвязки платежей:", e);
  }

  // ★ Если заказ был создан из заявки с сайта — отвязываем заявку,
  //   чтобы не остался битый бейдж «В учёте: ЗК-…» и заявку можно было
  //   снова передать в работу.
  try {
    const sourceOrderId = existing.source_order_id ? String(existing.source_order_id) : null;
    if (sourceOrderId) {
      await db
        .from("orders")
        .update({
          deal_id: null,
          deal_number: null,
          payment_id: null,
          status: "new",
          close_reason: null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", sourceOrderId)
        .eq("deal_id", id);
    }
  } catch (e) {
    console.error("deleteDeal: ошибка отвязки исходной заявки:", e);
  }

  await db.from("customer_deals").delete().eq("id", id);
  revalidateTag("warehouse-deals", { expire: 0 });
  revalidateTag("warehouse-payments", { expire: 0 });
  revalidateTag("orders", { expire: 0 });
  revalidateTag("products", { expire: 0 });
}

/** Обновить только поля доставки заказа учёта */
export async function updateDealDelivery(
  id: string,
  data: {
    hasDelivery?: boolean;
    deliveryType?: "free" | "paid" | null;
    deliveryCost?: number | null;
    deliveryAddress?: string | null;
    deliveryPlannedDate?: string | null;
    deliveryReleasedAt?: string | null;
    deliveryNote?: string | null;
    deliveryDriverId?: string | null;
    deliveryDriverName?: string | null;
    deliveryItems?: { productId: string; name: string; quantity: number }[];
    clearRelease?: boolean;
    clearDriver?: boolean;
  }
): Promise<CustomerDeal> {
  const db = getAdminDb();
  const { data: existing, error: existErr } = await db
    .from("customer_deals")
    .select("*")
    .eq("id", id)
    .single();
  if (existErr || !existing) throw new Error("Заказ не найден");

  const payload: Record<string, any> = { updated_at: new Date().toISOString() };

  if (data.hasDelivery !== undefined) payload.has_delivery = data.hasDelivery;
  if (data.deliveryType !== undefined) payload.delivery_type = data.deliveryType;
  if (data.deliveryCost !== undefined) {
    // ★ Сумма — источник правды для тарифа. Указали 0 (например, доставка
    //   бесплатна именно для этого клиента, хотя заказ ниже порога) —
    //   доставка становится бесплатной, а не «платной за 0 ₽».
    const willHaveDelivery =
      data.hasDelivery !== undefined ? data.hasDelivery : Boolean(existing.has_delivery);
    const tariff = normalizeDeliveryTariff(willHaveDelivery, data.deliveryCost);
    payload.delivery_cost = tariff.cost;
    payload.delivery_type = tariff.type;
  }
  if (data.deliveryAddress !== undefined) {
    payload.delivery_address = data.deliveryAddress
      ? String(data.deliveryAddress).trim().slice(0, 400)
      : null;
  }
  if (data.deliveryPlannedDate !== undefined) {
    payload.delivery_planned_date = data.deliveryPlannedDate || null;
  }
  if (data.clearRelease) {
    payload.delivery_released_at = null;
  } else if (data.deliveryReleasedAt !== undefined) {
    payload.delivery_released_at = data.deliveryReleasedAt;
  }
  if (data.deliveryNote !== undefined) {
    payload.delivery_note = data.deliveryNote
      ? String(data.deliveryNote).trim().slice(0, 1000)
      : null;
  }
  if (data.clearDriver) {
    payload.delivery_driver_id = null;
    payload.delivery_driver_name = null;
  } else {
    if (data.deliveryDriverId !== undefined) {
      payload.delivery_driver_id = data.deliveryDriverId || null;
    }
    if (data.deliveryDriverName !== undefined) {
      payload.delivery_driver_name = data.deliveryDriverName
        ? String(data.deliveryDriverName).trim().slice(0, 200)
        : null;
    }
  }

  if (data.deliveryItems !== undefined) {
    payload.delivery_items = data.deliveryItems;
  }

  if (data.hasDelivery === false) {
    payload.delivery_type = null;
    payload.delivery_cost = 0;
    payload.delivery_planned_date = null;
    payload.delivery_released_at = null;
    payload.delivery_driver_id = null;
    payload.delivery_driver_name = null;
    payload.delivery_items = [];
  }

  // Пересчёт total: позиции + платная доставка
  const items = Array.isArray(existing.items) ? existing.items : [];
  const linesTotal = round2(
    items.reduce((s: number, it: any) => s + (Number(it.lineTotal) || 0), 0)
  );
  const willHave =
    payload.has_delivery !== undefined
      ? payload.has_delivery
      : existing.has_delivery;
  const rawCost =
    payload.delivery_cost !== undefined
      ? payload.delivery_cost
      : existing.delivery_cost;
  // Тип и сумма всегда согласованы: 0 ₽ → бесплатная, > 0 ₽ → платная.
  const tariff = normalizeDeliveryTariff(Boolean(willHave), rawCost);
  const willCost = tariff.cost;
  if (willHave) {
    const addr =
      payload.delivery_address !== undefined
        ? payload.delivery_address
        : existing.delivery_address || existing.address;
    if (!addr) throw new Error("Адрес доставки обязателен");
  }
  payload.delivery_type = tariff.type;
  payload.delivery_cost = willCost;
  const total = round2(linesTotal + willCost);
  payload.total = total;
  payload.bank_adjustment = round2(total - linesTotal);
  payload.vat_amount = includedVat(total, Number(existing.vat_rate ?? VAT_RATE));
  // синхронизируем address если пуст
  if (payload.delivery_address && !existing.address) {
    payload.address = payload.delivery_address;
  }

  const { data: result, error } = await db
    .from("customer_deals")
    .update(payload)
    .eq("id", id)
    .select("*")
    .single();
  if (error) throw error;

  // Подтянуть сумму неоплаченного входящего счёта (solo)
  const { data: payments } = await db.from("bank_payments").select("*");
  const dealPayments = (payments || []).filter(
    (p: any) => Array.isArray(p.deal_ids) && p.deal_ids.includes(id)
  );
  const unpaidSolo = dealPayments.filter((p: any) => {
    if (p.is_paid) return false;
    return (p.deal_ids || []).length === 1 && (p.receipt_ids || []).length === 0;
  });
  if (unpaidSolo.length === 1) {
    await db
      .from("bank_payments")
      .update({
        amount: total,
        vat_amount: includedVat(total, Number(existing.vat_rate ?? VAT_RATE)),
      })
      .eq("id", unpaidSolo[0].id);
  }

  revalidateTag("warehouse-deals", { expire: 0 });
  revalidateTag("warehouse-payments", { expire: 0 });
  revalidateTag("deliveries", { expire: 0 });
  return mapDealRow(result);
}

/** Заказы учёта с доставкой */
export async function getDealDeliveries(opts: {
  filter?: "unreleased" | "released" | "all";
  limit?: number;
  /**
   * true (по умолчанию) — отдавать только заказы, по которым остался долг.
   * Полностью отгруженные и отменённые заказы в доставке не нужны:
   * везти нечего, заказ закрыт.
   */
  onlyPending?: boolean;
} = {}): Promise<CustomerDeal[]> {
  const db = getAdminDb();
  let q = db
    .from("customer_deals")
    .select("*")
    .eq("has_delivery", true)
    .order("delivery_planned_date", { ascending: true, nullsFirst: true })
    .order("created_at", { ascending: false })
    .limit(opts.limit || 500);
  if (opts.filter === "unreleased") q = q.is("delivery_released_at", null);
  else if (opts.filter === "released") q = q.not("delivery_released_at", "is", null);
  const { data, error } = await q;
  if (error) throw error;
  const deals = (data || []).map(mapDealRow);
  if (opts.onlyPending === false) return deals;
  // Тот же предикат, что и на вкладке «Учёт → Доставки», — списки не расходятся.
  return deals.filter(dealNeedsDelivery);
}

// ─── Payments CRUD ─────────────────────────────────────────

const BANK_ACCOUNT_IDS: BankAccountId[] = ["cash", "bank", "ym_card", "vm_card"];

export async function createAccountTransfer(data: {
  date: string;
  fromAccount: BankAccountId;
  toAccount: BankAccountId;
  amount: number;
  comment?: string | null;
  createdBy?: string | null;
}): Promise<{ id: string; number: number }> {
  const fromAccount = String(data.fromAccount) as BankAccountId;
  const toAccount = String(data.toAccount) as BankAccountId;
  const amount = Math.round((Number(data.amount) || 0) * 100) / 100;
  const date = String(data.date || "").slice(0, 10);
  if (!BANK_ACCOUNT_IDS.includes(fromAccount) || !BANK_ACCOUNT_IDS.includes(toAccount)) {
    throw new Error("Неизвестный счёт перевода");
  }
  if (fromAccount === toAccount) throw new Error("Счёт-источник и счёт-получатель должны отличаться");
  if (!date) throw new Error("Укажите дату перевода");
  if (!Number.isFinite(amount) || amount <= 0) throw new Error("Сумма перевода должна быть больше нуля");

  const db = getAdminDb();
  const number = await nextNumber("bank_account_transfer");
  const { data: result, error } = await db
    .from("bank_account_transfers")
    .insert({
      number,
      date,
      from_account: fromAccount,
      to_account: toAccount,
      amount,
      comment: cleanText(data.comment, 500),
      created_by: cleanText(data.createdBy, 160),
    })
    .select("id")
    .single();
  if (error) throw error;
  revalidateTag("warehouse-account-transfers", { expire: 0 });
  return { id: result.id, number };
}

export async function createPayment(data: any): Promise<{ id: string; number: number }> {
  const db = getAdminDb();
  const number = await nextNumber("payment");
  const vatRate = data.vatRate != null ? Number(data.vatRate) : VAT_RATE;
  const vatAmount = includedVat(data.amount || 0, vatRate);

  const counterparty = sanitizeCounterpartyName(String(data.counterparty || ""));
  // ★ Создаём/обновляем контрагента: раньше платежи никогда не заводили
  //   контрагентов (counterparty_id всегда был null), из-за чего вставленный
  //   в модалку платежа новый контрагент «не сохранялся» в справочнике.
  const role: CounterpartyRole = data.direction === "outgoing" ? "supplier" : "customer";
  let counterpartyId: string | null = null;
  if (counterparty) {
    counterpartyId = await ensureCounterparty(counterparty, role, {
      comment: data.comment,
    });
  }

  const cleanInvoice = data.invoiceNumber ? cleanText(data.invoiceNumber, 50) : null;
  const receiptIdsList = Array.isArray(data.receiptIds) ? data.receiptIds : [];
  const receiptNumbersList: number[] = [];
  for (const rid of receiptIdsList) {
    const { data: rec } = await db
      .from("warehouse_receipts")
      .select("id,number,invoice_number")
      .eq("id", rid)
      .maybeSingle();
    if (rec) {
      receiptNumbersList.push(Number(rec.number) || 0);
      // Если поставка изначально была создана без номера счёта, а пользователь
      // указал его при заведении платежа — записываем номер счёта и в поставку.
      if (
        data.direction === "outgoing" &&
        receiptIdsList.length === 1 &&
        cleanInvoice &&
        !rec.invoice_number
      ) {
        await db
          .from("warehouse_receipts")
          .update({ invoice_number: cleanInvoice, updated_at: new Date().toISOString() })
          .eq("id", rec.id);
        revalidateTag("warehouse-receipts", { expire: 0 });
      }
    }
  }

  const { data: result, error } = await db.from("bank_payments").insert({
    number, date: String(data.date || "").slice(0, 10),
    direction: data.direction, type: data.type || "regular",
    counterparty,
    counterparty_id: counterpartyId,
    deal_ids: data.dealIds || [], deal_numbers: [],
    receipt_ids: receiptIdsList, receipt_numbers: receiptNumbersList,
    amount: Number(data.amount || 0), invoice_number: cleanInvoice,
    vat_rate: vatRate, vat_amount: vatAmount,
    is_paid: data.isPaid ?? false,
    // Наличка остаётся в кассе, а безнал на карту физлица сдаётся
    // инкассацией. Оба вида входят в кассовый регистр, но с разной меткой.
    cash_destination: data.direction === "incoming" && (data.type === "cash" || data.type === "transfer")
      ? (data.type === "transfer"
          ? "card"
          : data.cashDestination === "card" || data.cashDestination === "vm_card"
            ? data.cashDestination
            : "cash")
      : null,
    paid_at: data.isPaid ? new Date().toISOString().slice(0, 10) : null,
    exclude_from_balance: data.excludeFromBalance ?? false,
    comment: cleanText(data.comment, 500),
    payment_purpose: data.paymentPurpose ? cleanText(data.paymentPurpose, 500) : null,
    payment_priority: Number(data.paymentPriority ?? 5) || 5,
    payment_kind: data.paymentKind ? String(data.paymentKind).slice(0, 10) : "01",
    // Платёж можно сразу отнести к закупке — она покажет его у себя
    // в списке «Платежи по закупке».
    ...(data.purchasePlanId ? { purchase_plan_id: String(data.purchasePlanId) } : {}),
  }).select("id").single();
  if (error) throw error;
  revalidateTag("warehouse-payments", { expire: 0 });
  revalidateTag("warehouse-counterparties", { expire: 0 });
  return { id: result.id, number };
}

export async function updatePayment(id: string, data: any): Promise<void> {
  const db = getAdminDb();
  const payload: Record<string, any> = { updated_at: new Date().toISOString() };

  if (data.isPaid !== undefined) {
    payload.is_paid = data.isPaid;
    if (data.isPaid) {
      // Проведение не должно самовольно переносить документ на сегодняшнюю
      // дату. Это особенно важно для кассы: платёж за закрытую смену должен
      // попасть именно в выбранный день. Если форма не передала дату,
      // сохраняем уже указанную дату документа.
      let paidDate = data.date ? String(data.date).slice(0, 10) : "";
      if (!paidDate) {
        const { data: existing, error: readError } = await db
          .from("bank_payments")
          .select("date")
          .eq("id", id)
          .maybeSingle();
        if (readError) throw readError;
        paidDate = String(existing?.date || "").slice(0, 10);
      }
      if (!paidDate) throw new Error("Укажите дату платежа перед проведением");
      payload.date = paidDate;
      payload.paid_at = paidDate;
    } else {
      payload.paid_at = null;
      if (data.date !== undefined) payload.date = String(data.date).slice(0, 10);
    }
  }

  if (data.excludeFromBalance !== undefined) payload.exclude_from_balance = data.excludeFromBalance;
  if (data.type !== undefined) {
    payload.type = data.type;
    // Тип платежа — источник истины: наличка по умолчанию остаётся в кассе,
    // безнал на карту всегда сдаётся инкассацией, расчётный счёт не кассовый.
    if (data.direction === "incoming" || data.cashDestination !== undefined) {
      // Третье направление (карта В.М.) не должно превращаться в наличку
      // при редактировании платежа — иначе заказ потеряет счёт в архиве.
      const destination =
        data.cashDestination === "card" || data.cashDestination === "vm_card"
          ? data.cashDestination
          : "cash";
      payload.cash_destination = data.type === "transfer"
        ? "card"
        : data.type === "cash"
          ? destination
          : null;
    }
  } else if (data.cashDestination !== undefined) {
    payload.cash_destination =
      data.cashDestination === "card" ||
      data.cashDestination === "cash" ||
      data.cashDestination === "vm_card"
        ? data.cashDestination
        : null;
  }
  if (data.amount !== undefined) payload.amount = Number(data.amount);
  if (data.comment !== undefined) payload.comment = cleanText(data.comment, 500);
  if (data.date !== undefined && payload.date === undefined) {
    payload.date = String(data.date).slice(0, 10);
  }
  if (data.counterparty !== undefined) {
    const counterparty = sanitizeCounterpartyName(String(data.counterparty));
    payload.counterparty = counterparty;
    // Меняется контрагент — заводим/обновляем его в справочнике и привязываем.
    // Роль определяем по направлению платежа (из БД, если не передано).
    if (counterparty) {
      let direction: string = data.direction;
      if (direction === undefined) {
        const { data: existing } = await db
          .from("bank_payments")
          .select("direction")
          .eq("id", id)
          .maybeSingle();
        direction = existing?.direction;
      }
      const role: CounterpartyRole =
        direction === "outgoing" ? "supplier" : "customer";
      payload.counterparty_id = await ensureCounterparty(counterparty, role, {
        comment: data.comment,
      });
    } else {
      payload.counterparty_id = null;
    }
  }
  if (data.invoiceNumber !== undefined) {
    payload.invoice_number = data.invoiceNumber ? cleanText(data.invoiceNumber, 50) : null;
  }
  if (data.dealIds !== undefined) payload.deal_ids = data.dealIds;
  if (data.receiptIds !== undefined) payload.receipt_ids = data.receiptIds;
  if (data.paymentPurpose !== undefined) payload.payment_purpose = data.paymentPurpose ? cleanText(data.paymentPurpose, 500) : null;
  if (data.paymentPriority !== undefined) payload.payment_priority = Number(data.paymentPriority) || 5;
  if (data.paymentKind !== undefined) payload.payment_kind = data.paymentKind ? String(data.paymentKind).slice(0, 10) : "01";

  // Если менялся номер счёта (или привязка к поставке), синхронизируем
  // устаревший авто-текст назначения платежа и (при пустом счёте в поставке)
  // дописываем номер счёта в связанную поставку.
  if (data.invoiceNumber !== undefined || data.receiptIds !== undefined) {
    const { data: curPay } = await db
      .from("bank_payments")
      .select("number,direction,invoice_number,payment_purpose,receipt_ids,receipt_numbers")
      .eq("id", id)
      .maybeSingle();
    if (curPay) {
      const nextRids: string[] = Array.isArray(
        data.receiptIds !== undefined ? data.receiptIds : curPay.receipt_ids
      )
        ? (data.receiptIds !== undefined ? data.receiptIds : curPay.receipt_ids)
        : [];
      let linkedRec: { id: string; number: number; invoice_number: string | null } | null = null;
      if (nextRids.length === 1) {
        const { data: rec } = await db
          .from("warehouse_receipts")
          .select("id,number,invoice_number")
          .eq("id", nextRids[0])
          .maybeSingle();
        if (rec) linkedRec = rec as any;
      }
      if (data.receiptIds !== undefined && nextRids.length > 0) {
        const nums: number[] = [];
        for (const rid of nextRids) {
          if (linkedRec && String(linkedRec.id) === String(rid)) {
            nums.push(Number(linkedRec.number) || 0);
          } else {
            const { data: rec } = await db
              .from("warehouse_receipts")
              .select("number")
              .eq("id", rid)
              .maybeSingle();
            if (rec) nums.push(Number(rec.number) || 0);
          }
        }
        payload.receipt_numbers = nums;
      }

      const nextInvoice =
        data.invoiceNumber !== undefined
          ? (payload.invoice_number as string | null)
          : (curPay.invoice_number ?? null);
      const prevInvoice = curPay.invoice_number ?? null;
      const incomingPurpose =
        data.paymentPurpose !== undefined
          ? (payload.payment_purpose as string | null)
          : undefined;
      const purposeUnchangedFromDb =
        incomingPurpose === undefined ||
        (incomingPurpose || null) === (curPay.payment_purpose || null);

      if (
        nextInvoice !== prevInvoice &&
        purposeUnchangedFromDb &&
        isAutoPurposeForDocNumbers(curPay.payment_purpose, [
          curPay.number,
          prevInvoice,
          ...(Array.isArray(curPay.receipt_numbers) ? curPay.receipt_numbers : []),
          linkedRec?.number,
          linkedRec?.invoice_number,
        ])
      ) {
        payload.payment_purpose = null;
      }

      if (
        (curPay.direction === "outgoing" || data.direction === "outgoing") &&
        nextInvoice &&
        linkedRec &&
        !linkedRec.invoice_number
      ) {
        await db
          .from("warehouse_receipts")
          .update({ invoice_number: nextInvoice, updated_at: new Date().toISOString() })
          .eq("id", linkedRec.id);
        revalidateTag("warehouse-receipts", { expire: 0 });
      }
    }
  }
  if (data.vatRate !== undefined) {
    const rate = Number(data.vatRate) || 0;
    payload.vat_rate = rate;
    if (data.amount !== undefined) payload.vat_amount = includedVat(Number(data.amount) || 0, rate);
    else {
      // Сумму не меняли — пересчитываем НДС от старой.
      const { data: cur } = await db.from("bank_payments").select("amount").eq("id", id).maybeSingle();
      payload.vat_amount = includedVat(Number(cur?.amount) || 0, rate);
    }
  }
  const { error } = await db.from("bank_payments").update(payload).eq("id", id);
  if (error) throw error;
  revalidateTag("warehouse-payments", { expire: 0 });
  revalidateTag("warehouse-counterparties", { expire: 0 });
}

export async function deletePayment(id: string): Promise<void> {
  const db = getAdminDb();
  const { data: existing } = await db.from("bank_payments").select("*").eq("id", id).single();
  if (!existing) throw new Error("Платёж не найден");
  if (existing.is_paid) throw new Error("Нельзя удалить проведённый платёж");
  await db.from("bank_payments").delete().eq("id", id);
  revalidateTag("warehouse-payments", { expire: 0 });
}

// ─── Warehouse data loaders ────────────────────────────────

async function fetchReceipts(): Promise<WarehouseReceipt[]> {
  const db = getAdminDb();
  const { data, error } = await db.from("warehouse_receipts").select("*").order("date", { ascending: false });
  if (error) throw error;
  return (data || []).map(mapReceiptRow);
}
async function fetchDeals(): Promise<CustomerDeal[]> {
  const db = getAdminDb();
  const { data, error } = await db.from("customer_deals").select("*").order("date", { ascending: false });
  if (error) throw error;
  return (data || []).map(mapDealRow);
}
async function fetchPayments(): Promise<BankPayment[]> {
  const db = getAdminDb();
  const { data, error } = await db.from("bank_payments").select("*").order("date", { ascending: false });
  if (error) throw error;
  return (data || []).map(mapPaymentRow);
}
async function fetchAccountTransfers(): Promise<BankAccountTransfer[]> {
  const db = getAdminDb();
  const { data, error } = await db
    .from("bank_account_transfers")
    .select("*")
    .order("date", { ascending: false })
    .order("created_at", { ascending: false });
  if (error) throw error;
  return (data || []).map(mapAccountTransferRow);
}
/**
 * PostgREST отдаёт ошибку PGRST204, когда колонки нет в схеме — то есть
 * миграция не применена. Такие ошибки не роняют раздел, а просто
 * означают «старая схема».
 */
function isMissingColumnError(error: any): boolean {
  const code = String(error?.code || "");
  const message = String(error?.message || "");
  return (
    code === "PGRST204" ||
    /Could not find the '.*' column/i.test(message) ||
    /column .* does not exist/i.test(message)
  );
}

async function fetchEmployees(): Promise<Employee[]> {
  const db = getAdminDb();
  // Порядок строк задаёт пользователь (employees.sort_order); пока
  // колонки нет, остаётся прежний — свежие сверху.
  let { data, error } = await db
    .from("employees")
    .select("*")
    .order("sort_order", { ascending: true })
    .order("created_at", { ascending: false });
  if (error && isMissingColumnError(error)) {
    // Миграция не применена — читаем как раньше.
    ({ data, error } = await db
      .from("employees")
      .select("*")
      .order("created_at", { ascending: false }));
  }
  if (error) throw error;
  return (data || []).map(mapEmployeeRow);
}
async function fetchSalaries(): Promise<Salary[]> {
  const db = getAdminDb();
  const { data, error } = await db.from("salaries").select("*").order("date", { ascending: false });
  if (error) throw error;
  return (data || []).map(mapSalaryRow);
}

export const getCachedReceipts = () => unstable_cache(fetchReceipts, ["warehouse-receipts"], { revalidate: 60, tags: ["warehouse-receipts"] })();
export const getCachedDeals = () => unstable_cache(fetchDeals, ["warehouse-deals"], { revalidate: 60, tags: ["warehouse-deals"] })();
export const getCachedPayments = () => unstable_cache(fetchPayments, ["warehouse-payments"], { revalidate: 60, tags: ["warehouse-payments"] })();
export const getCachedAccountTransfers = () => unstable_cache(fetchAccountTransfers, ["warehouse-account-transfers"], { revalidate: 60, tags: ["warehouse-account-transfers"] })();
export const getCachedEmployees = () => unstable_cache(fetchEmployees, ["warehouse-employees"], { revalidate: 60, tags: ["warehouse-employees"] })();
export const getCachedSalaries = () => unstable_cache(fetchSalaries, ["warehouse-salaries"], { revalidate: 60, tags: ["warehouse-salaries"] })();

// Aliases
export const getReceipts = getCachedReceipts;
export const getDeals = getCachedDeals;
export const getPayments = getCachedPayments;
export const getAccountTransfers = getCachedAccountTransfers;
export const getEmployees = getCachedEmployees;
export const getSalaries = getCachedSalaries;

// ─── Employees & Salaries ──────────────────────────────────

export async function saveEmployee(data: { id?: string | null; name: string; position?: string | null; phone?: string | null; comment?: string | null }): Promise<{ id: string }> {
  const db = getAdminDb();
  if (data.id) {
    const { error } = await db.from("employees").update({
      name: data.name, position: data.position ?? null, phone: data.phone ?? null, comment: data.comment ?? null,
    }).eq("id", data.id);
    if (error) throw error;
    revalidateTag("warehouse-employees", { expire: 0 });
    return { id: data.id };
  }
  // Новый сотрудник встаёт в начало списка (свежие сверху — как было
  // раньше). Номер строки считаем по минимальному sort_order; пока
  // колонки нет, номер не пишем — порядок и так получится прежним.
  const { data: existing } = await db.from("employees").select("*");
  const orders = (existing || [])
    .map((row: any) => Number(row?.sort_order))
    .filter((n: number) => Number.isFinite(n));
  const minOrder = orders.length ? Math.min(...orders) : 0;
  const payload: Record<string, unknown> = {
    name: data.name, position: data.position ?? null, phone: data.phone ?? null, comment: data.comment ?? null,
  };
  if (existing && existing.length && orders.length) {
    payload.sort_order = minOrder - 1;
  }
  let { data: result, error } = await db.from("employees").insert(payload).select("id").single();
  if (error && isMissingColumnError(error)) {
    // Миграция не применена — добавляем сотрудника как раньше.
    delete payload.sort_order;
    ({ data: result, error } = await db.from("employees").insert(payload).select("id").single());
  }
  if (error) throw error;
  if (!result) throw new Error("Сотрудник не сохранён");
  revalidateTag("warehouse-employees", { expire: 0 });
  return { id: result.id };
}

/**
 * Сохраняет порядок строк таблицы зарплат: перечисленные сотрудники
 * идут в указанном порядке (1, 2, 3…), остальные — следом.
 * Номера строк переписываются у всех, чтобы порядок был однозначным.
 */
export async function reorderEmployees(ids: string[]): Promise<void> {
  const db = getAdminDb();
  const requested = ids.map((id) => String(id || "").trim()).filter(Boolean);
  if (requested.length === 0) return;
  const { data, error } = await db
    .from("employees")
    .select("id")
    .order("created_at", { ascending: false });
  if (error) throw error;
  const currentIds = (data || []).map((row: any) => String(row.id));
  const finalIds = orderIdsByRequest(currentIds, requested);
  for (let i = 0; i < finalIds.length; i++) {
    const { error: updateError } = await db
      .from("employees")
      .update({ sort_order: i + 1 })
      .eq("id", finalIds[i]);
    if (updateError) {
      if (isMissingColumnError(updateError)) {
        throw new Error(
          "Не применена миграция порядка сотрудников: supabase/migration_employee_order.sql"
        );
      }
      throw updateError;
    }
  }
  revalidateTag("warehouse-employees", { expire: 0 });
}

export async function deleteEmployee(id: string): Promise<void> {
  const db = getAdminDb();
  const { error } = await db.from("employees").delete().eq("id", id);
  if (error) throw error;
  revalidateTag("warehouse-employees", { expire: 0 });
}

export async function createSalary(data: { employeeId?: string | null; employeeName: string; amount: number; date: string; source: SalarySource; isPaid?: boolean; comment?: string | null }): Promise<{ id: string }> {
  const db = getAdminDb();
  const rawSource = String(data.source || "");
  // Деньги макулатуры — отдельные счета: в БД source=cash|bank + тег
  // [Макулатура], по которому выплата уходит из балансов учёта в финансы
  // модуля макулатуры (см. salarySourceToDb).
  const { source: dbSource, comment: dbComment } = salarySourceToDb(rawSource, data.comment || "");
  const { data: result, error } = await db.from("salaries").insert({
    employee_id: data.employeeId ?? null, employee_name: data.employeeName,
    amount: data.amount, date: data.date.slice(0, 10), source: dbSource,
    is_paid: data.isPaid ?? false, paid_at: data.isPaid ? data.date.slice(0, 10) : null,
    comment: dbComment || null,
  }).select("id").single();
  if (error) throw error;
  revalidateTag("warehouse-salaries", { expire: 0 });
  return { id: result.id };
}

export async function updateSalary(id: string, data: Partial<Salary>): Promise<void> {
  const db = getAdminDb();
  const payload: Record<string, any> = {};
  if (data.amount !== undefined) payload.amount = data.amount;
  if (data.date) payload.date = data.date.slice(0, 10);
  if (data.employeeId !== undefined) payload.employee_id = data.employeeId || null;
  if (data.employeeName !== undefined) payload.employee_name = data.employeeName;
  // Перенос УЖЕ ПРОВЕДЁННОЙ выплаты на другой день меняет только paid_at и
  // приходит без isPaid. Раньше paid_at писался ИСКЛЮЧИТЕЛЬНО внутри ветки
  // `if (data.isPaid !== undefined)`, поэтому такой PATCH формировал пустой
  // payload: запрос отвечал success, строка в БД не менялась, а после
  // router.refresh() ячейка возвращалась на старое место — то самое
  // «перетаскиваю, а оно не работает и лагает».
  if (data.paidAt !== undefined && data.isPaid === undefined) {
    payload.paid_at = data.paidAt ? String(data.paidAt).slice(0, 10) : null;
  }
  if (data.source) {
    const rawSource = String(data.source);
    let baseComment = data.comment;
    // Смена счёта макулатуры без нового комментария: теги живут в
    // комментарии, поэтому берём текущий текст из БД и переставляем их.
    if (baseComment === undefined && (rawSource === "wastepaper" || rawSource === "wastepaper_bank" || rawSource === "wastepaper_third")) {
      const { data: current } = await db.from("salaries").select("comment").eq("id", id).maybeSingle();
      baseComment = current?.comment ?? "";
    }
    const mapped = salarySourceToDb(rawSource, String(baseComment || ""));
    payload.source = mapped.source;
    if (baseComment !== undefined) payload.comment = mapped.comment;
  }
  if (data.isPaid !== undefined) { payload.is_paid = data.isPaid; payload.paid_at = data.isPaid ? (data.paidAt || data.date?.slice(0, 10) || null) : null; }
  if (data.comment !== undefined && !payload.comment) payload.comment = data.comment;
  // Пустой payload раньше означал «запрос прошёл, но ничего не изменилось».
  // Такой тихий no-op маскировал ошибки на клиенте — теперь просто выходим.
  if (Object.keys(payload).length === 0) return;
  const { error } = await db.from("salaries").update(payload).eq("id", id);
  if (error) throw error;
  revalidateTag("warehouse-salaries", { expire: 0 });
}

/** Одна зарплата напрямую из БД (без кэша) — для проверок в API модулей. */
export async function getSalaryById(id: string): Promise<Salary | null> {
  const { data, error } = await getAdminDb().from("salaries").select("*").eq("id", id).maybeSingle();
  if (error) throw error;
  return data ? mapSalaryRow(data) : null;
}

export async function deleteSalary(id: string): Promise<void> {
  const db = getAdminDb();
  const { error } = await db.from("salaries").delete().eq("id", id);
  if (error) throw error;
  revalidateTag("warehouse-salaries", { expire: 0 });
}

// ─── Cash collections (фактические сводки смены) ──────────

export interface CashCollectionRow {
  id: string;
  date: string;
  /** Все отмеченные поступления смены: наличные + карта ЮМ. */
  amount: number;
  /** Фактический остаток наличных в кассе; undefined у старых записей. */
  cashAmount?: number;
  /** Отмеченные поступления на карту ЮМ; сводка сама их не переводит. */
  transferAmount: number;
  /** Отмеченные поступления на вторую карту — В.М. */
  vmTransferAmount: number;
  /** Разметка платежей, вошедших в сдачу */
  items: CashCollectionItem[];
  /** Траты дня из наличной кассы и с карты ЮМ. */
  expenses: CashCollectionExpense[];
  /** Общая сумма трат двух касс. */
  expensesAmount: number;
  /** Все поступления за день: наличные + карта ЮМ. */
  incomeAmount: number;
  note?: string | null;
  createdAt?: string | null;
}

async function fetchCashCollections(): Promise<CashCollectionRow[]> {
  const db = getAdminDb();
  const { data, error } = await db
    .from("cash_collections")
    .select("*")
    .order("date", { ascending: false });
  if (error) throw error;
  return (data || []).map((row: any) => {
    const amount = Number(row.amount) || 0;
    const transferAmount = Number(row.transfer_amount) || 0;
    // Колонка появилась с картой В.М.: до миграции её нет — считаем нулём.
    const vmTransferAmount = Number(row.vm_transfer_amount) || 0;
    // undefined отличает старые записи до появления разбивки. Для них
    // баланс сохраняет прежнюю семантику «вся сумма ушла из кассы».
    const cashAmount =
      row.cash_amount != null ? Number(row.cash_amount) || 0 : undefined;
    return {
      id: row.id,
      date: row.date,
      amount,
      cashAmount,
      transferAmount,
      vmTransferAmount,
      items: (Array.isArray(row.items) ? row.items : []).map((it: any) => ({
        ...it,
        // "transfer" — устаревшее имя для инкассации на карту.
        kind: normalizeCashKind(it?.kind),
      })),
      // Траты и приход появились позже; у старых сдач их нет —
      // тогда приходом считаем саму сумму сдачи, трат нет.
      expenses: Array.isArray(row.expenses) ? row.expenses : [],
      expensesAmount: Number(row.expenses_amount) || 0,
      incomeAmount:
        row.income_amount != null ? Number(row.income_amount) || 0 : amount,
      note: row.note ?? null,
      createdAt: toIso(row.created_at),
    };
  });
}

export const getCashCollections = () =>
  unstable_cache(fetchCashCollections, ["warehouse-cash-collections"], {
    revalidate: 60,
    tags: ["warehouse-cash-collections"],
  })();

/**
 * Текущий остаток кассы по серверным данным.
 *
 * ВАЖНО: остаток считается ровно одной функцией — getBankSummary из
 * warehouse-shared. Здесь намеренно НЕТ собственной копии формулы.
 *
 * История бага (из-за чего касса уходила в минус):
 * раньше эта функция дублировала расчёт и вычитала ВСЕ выплаченные
 * налом зарплаты, тогда как getBankSummary (по которой считается число
 * в админке) пропускает зарплаты, помеченные тегом «[Вне баланса]».
 * Такие выплаты идут в обход кассы: они показываются в разделе ЗП, но
 * на текущий остаток влиять не должны.
 *
 * В результате две формулы расходились ровно на сумму «внебалансовых»
 * зарплат: в интерфейсе касса показывала, например, 7981 ₽, а сервер
 * при сдаче видел −35269 ₽ и блокировал инкассацию сообщением
 * «Остаток кассы отрицательный — учёт разошёлся». Минуса в данных при
 * этом не было: расходилась только арифметика.
 *
 * Пока расчёт живёт в одном месте, такое разойтись не может.
 */
function computeCashBalance(
  payments: BankPayment[],
  salaries: Salary[],
  collections: CashCollectionRow[]
): number {
  const { cashBalance } = getBankSummary(payments, salaries, collections);
  return Math.round(cashBalance * 100) / 100;
}

/** Даты обычных сохранённых смен; служебные noAccounting сюда не входят. */
function getSubmittedShiftDates(collections: CashCollectionRow[]): Set<string> {
  const dates = new Set<string>();
  for (const collection of collections) {
    if ((collection.items || []).some((item) => item.noAccounting)) continue;
    const date = String(collection.date || "").slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(date)) dates.add(date);
  }
  return dates;
}

/**
 * Поступления, ещё не отмеченные в фактической сводке смены.
 *
 * В список входят операции текущего дня и незакрытых прошлых смен. Если
 * за прошлую дату уже есть сохранённая сводка, её платежи не возвращаются.
 * Будущие операции появятся в свой день. Сохранение не двигает деньги.
 */
export async function getPendingCashPayments(): Promise<{
  pending: {
    paymentId: string;
    number: number;
    date: string;
    counterparty: string;
    amount: number;
    kind: CashKind;
    comment: string | null;
  }[];
  /** Ранее скрытые старые наличные платежи (старой версией функции). */
  closed: {
    paymentId: string;
    number: number;
    date: string;
    counterparty: string;
    amount: number;
    comment: string | null;
  }[];
  /** Наличные в балансе без исходного ПЛ (старый ручной учёт). */
  unlinkedCashBalance: number;
  expenses: CashExpenseRow[];
  /** Фактическая кассовая сводка по датам; перенос показан отдельно. */
  dailySummaries: Record<
    string,
    {
      openingBalance: number;
      /** Ещё не отмеченные наличные поступления за день. */
      todayIncoming: number;
      /** Ещё не отмеченные поступления на карту ЮМ за день. */
      todayCardIncoming: number;
      /** Ещё не отмеченные поступления на карту В.М. за день. */
      todayVmIncoming: number;
      /** Все ещё не отмеченные расходы двух касс за день. */
      todayOutgoing: number;
      todayCashOutgoing: number;
      todayCardOutgoing: number;
      /** Фактический остаток наличной кассы. */
      closingBalance: number;
      /** Фактический остаток карты ЮМ. */
      closingCardBalance: number;
      /** Фактический остаток карты В.М. */
      closingVmBalance: number;
    }
  >;
}> {
  const [payments, salaries, collections, accountTransfers] = await Promise.all([
    fetchPayments(),
    fetchSalaries(),
    fetchCashCollections(),
    fetchAccountTransfers(),
  ]);
  // Прямые правки счетов владельцем двигают остатки наравне с документами.
  const moneyAdjustments = await getMoneyAdjustments().catch(() => []);
  const carryover = getCashCarryoverSummary(
    payments,
    salaries,
    collections,
    getWarehouseBusinessDate(),
    accountTransfers,
    moneyAdjustments
  );
  const linkedRemaining = carryover.origins.reduce(
    (sum, origin) => sum + origin.remainingAmount,
    0
  );
  const unlinkedCashBalance = Math.max(
    0,
    round2(carryover.currentBalance - linkedRemaining)
  );
  const pendingCash = listPendingCashPayments(payments, collections);
  const businessDate = getWarehouseBusinessDate();
  const submittedShiftDates = getSubmittedShiftDates(collections);
  const collectedExpenseIds = new Set<string>();
  for (const collection of collections) {
    for (const expense of collection.expenses || []) {
      if (expense?.kind && expense?.id) {
        collectedExpenseIds.add(`${expense.kind}:${expense.id}`);
      }
    }
  }
  const shiftExpenses = listCashExpenses(payments, salaries).filter((expense) => {
    if (!expense.date || expense.date > businessDate) return false;
    if (expense.date < businessDate && submittedShiftDates.has(expense.date)) {
      return false;
    }
    return !collectedExpenseIds.has(`${expense.kind}:${expense.id}`);
  });
  const summaryDates = new Set<string>([
    businessDate,
    ...pendingCash.map((payment) => String(payment.date || "").slice(0, 10)),
    ...shiftExpenses.map((expense) => expense.date),
  ]);
  const dailySummaries: Record<
    string,
    {
      openingBalance: number;
      todayIncoming: number;
      todayCardIncoming: number;
      todayVmIncoming: number;
      todayOutgoing: number;
      todayCashOutgoing: number;
      todayCardOutgoing: number;
      closingBalance: number;
      closingCardBalance: number;
      closingVmBalance: number;
    }
  > = {};
  for (const date of summaryDates) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const summary = getCashCarryoverSummary(payments, salaries, collections, date, accountTransfers);
    const pendingOfDay = pendingCash.filter(
      (payment) => String(payment.date || "").slice(0, 10) === date
    );
    const todayIncoming = pendingOfDay
      .filter((payment) => getShiftIncomeKind(payment) === "cash")
      .reduce((sum, payment) => sum + payment.amount, 0);
    const todayCardIncoming = pendingOfDay
      .filter((payment) => getShiftIncomeKind(payment) === "card")
      .reduce((sum, payment) => sum + payment.amount, 0);
    const todayVmIncoming = pendingOfDay
      .filter((payment) => getShiftIncomeKind(payment) === "vm_card")
      .reduce((sum, payment) => sum + payment.amount, 0);
    const expensesOfDay = shiftExpenses.filter((expense) => expense.date === date);
    const todayCashOutgoing = expensesOfDay
      .filter((expense) => expense.sourceKind === "cash")
      .reduce((sum, expense) => sum + expense.amount, 0);
    const todayCardOutgoing = expensesOfDay
      .filter((expense) => expense.sourceKind === "card")
      .reduce((sum, expense) => sum + expense.amount, 0);
    const balances = getBankSummary(
      payments,
      salaries,
      collections,
      date,
      undefined,
      accountTransfers,
      moneyAdjustments
    );
    dailySummaries[date] = {
      openingBalance: summary.openingBalance,
      todayIncoming: round2(todayIncoming),
      todayCardIncoming: round2(todayCardIncoming),
      todayVmIncoming: round2(todayVmIncoming),
      todayOutgoing: round2(todayCashOutgoing + todayCardOutgoing),
      todayCashOutgoing: round2(todayCashOutgoing),
      todayCardOutgoing: round2(todayCardOutgoing),
      closingBalance: summary.currentBalance,
      closingCardBalance: round2(balances.ymCardBalance),
      closingVmBalance: round2(balances.vmCardBalance),
    };
  }

  return {
    pending: pendingCash.map((p) => ({
      paymentId: String(p.id),
      number: p.number,
      date: p.date,
      counterparty: p.counterparty,
      amount: p.amount,
      kind: getShiftIncomeKind(p) || "cash",
      comment: p.comment ?? null,
    })),
    closed: payments
      .filter(
        (p) =>
          p.isPaid &&
          p.excludeFromBalance &&
          p.type === "cash" &&
          p.direction === "incoming" &&
          p.amount > 0
      )
      .map((p) => ({
        paymentId: String(p.id),
        number: p.number,
        date: p.date,
        counterparty: p.counterparty,
        amount: p.amount,
        comment: p.comment ?? null,
      }))
      .sort((a, b) => b.date.localeCompare(a.date) || b.number - a.number),
    unlinkedCashBalance,
    // Обе кассы равноправны: отдаём расходы наличными и с карты ЮМ.
    expenses: shiftExpenses,
    dailySummaries,
  };
}

/** Вид входящего платежа, который нужно отметить в сводке смены. */
function getShiftIncomeKind(p: BankPayment): CashKind | null {
  if (
    !p.isPaid ||
    p.excludeFromBalance ||
    p.direction !== "incoming" ||
    p.amount <= 0
  ) {
    return null;
  }
  if (isImmediateYmPayment(p)) return "card";
  // Вторая карта — своя касса смены: такие поступления не идут в наличные.
  if (isImmediateVmPayment(p)) return "vm_card";
  if (p.type === "cash") return "cash";
  return null;
}

/** Платёж относится к наличной кассе, а не к карте ЮМ. */
function isCashDeskIncome(p: BankPayment): boolean {
  return getShiftIncomeKind(p) === "cash";
}

/** Суммы только по платежам, реально отмеченным в конкретной сводке. */
function summarizeCollectionItems(items: CashCollectionItem[]): {
  cash: number;
  card: number;
  vmCard: number;
  total: number;
} {
  let cash = 0;
  let card = 0;
  let vmCard = 0;
  for (const item of items) {
    if (item.noAccounting) continue;
    const amount = Math.max(0, Number(item.amount) || 0);
    const parts = cashItemCardAmounts(item);
    card += parts.ym;
    vmCard += parts.vm;
    cash += Math.max(0, amount - parts.ym - parts.vm);
  }
  return {
    cash: round2(cash),
    card: round2(card),
    vmCard: round2(vmCard),
    total: round2(cash + card + vmCard),
  };
}

/** Расход из кассы или с карты ЮМ (зарплата или исходящий платёж). */
export interface CashExpenseRow {
  kind: "salary" | "payment";
  id: string;
  date: string;
  title: string;
  amount: number;
  comment: string | null;
  /** Откуда оплачено: наличная касса, карта ЮМ или карта В.М. */
  sourceKind: "cash" | "card" | "vm_card";
}

/**
 * Расходы смены (наличные из кассы и переводы с карты ЮМ).
 */
function listCashExpenses(
  payments: BankPayment[],
  salaries: Salary[]
): CashExpenseRow[] {
  const rows: CashExpenseRow[] = [];

  for (const s of salaries) {
    if (!s.isPaid || s.amount <= 0) continue;
    if (isSalaryExcludedFromBalance(s.comment)) continue;
    if (isRentSalaryComment(s.comment, s.source)) continue;
    // Наличка макулатуры — не касса смены: расход виден в модуле макулатуры.
    if (s.source === "wastepaper" || isWastepaperSalaryComment(s.comment)) continue;
    const isVmSalaryExpense =
      s.source === "vm_card" || isVmCardSalaryComment(s.comment);
    const isYm =
      s.source === "ym_card" ||
      isVmSalaryExpense ||
      isYmCardSalaryComment(s.comment);
    if (s.source !== "cash" && !isYm) continue;
    rows.push({
      kind: "salary",
      id: String(s.id),
      date: (s.paidAt || s.date || "").slice(0, 10),
      title: `Зарплата — ${s.employeeName || "сотрудник"}`,
      amount: s.amount,
      comment: stripSalaryMetaTags(s.comment) || null,
      sourceKind: isVmSalaryExpense ? "vm_card" : isYm ? "card" : "cash",
    });
  }

  for (const p of payments) {
    if (
      !p.isPaid ||
      p.excludeFromBalance ||
      p.direction !== "outgoing" ||
      p.amount <= 0
    ) {
      continue;
    }
    const isVmExpense =
      p.type === "vm_card" ||
      (p.comment &&
        (p.comment.includes("[Карта В.М.]") || p.comment.includes("[В.М.]")));
    const isYm =
      p.type === "ym_card" ||
      isVmExpense ||
      p.type === "transfer" ||
      p.cashDestination === "card" ||
      (p.comment && (p.comment.includes("[Карта ЮМ]") || p.comment.includes("[ЮМ]")));
    if (p.type !== "cash" && !isYm) continue;
    rows.push({
      kind: "payment",
      id: String(p.id),
      date: (p.paidAt || p.date || "").slice(0, 10),
      title: `ПЛ-${p.number} — ${p.counterparty || "расход"}`,
      amount: p.amount,
      comment: p.comment ?? null,
      sourceKind: isVmExpense ? "vm_card" : isYm ? "card" : "cash",
    });
  }

  return rows.sort((a, b) => a.date.localeCompare(b.date));
}

/** Поступления смены, ещё не размеченные ни в одной сдаче (касса и карта ЮМ). */
function listPendingCashPayments(
  payments: BankPayment[],
  collections: CashCollectionRow[]
): BankPayment[] {
  const collected = new Set<string>();
  for (const c of collections) {
    for (const it of c.items || []) {
      if (it?.paymentId) collected.add(String(it.paymentId));
    }
  }
  const today = getWarehouseBusinessDate();
  const submittedShiftDates = getSubmittedShiftDates(collections);
  return payments
    .filter((p) => {
      // Отмечаем оба фактических способа получения денег в смене:
      // наличные в кассу и поступление на карту ЮМ. Расчётный счёт сюда
      // не относится. Сама отметка не меняет ни один из балансов.
      if (getShiftIncomeKind(p) == null) return false;
      const paymentDate = String(p.date || "").slice(0, 10);
      if (!paymentDate || paymentDate > today) return false;
      // Незакрытая вчерашняя смена должна оставаться доступной. Но если
      // сводка за прошлую дату уже сохранена, не подтягиваем из неё старые
      // переводы, которых не было в прежней версии разметки.
      if (paymentDate < today && submittedShiftDates.has(paymentDate)) {
        return false;
      }
      return !collected.has(String(p.id));
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.number - b.number);
}

/**
 * Сохранить фактическую сводку смены кассы.
 *
 * Документ не является движением денег: не переводит, не списывает и не
 * создаёт повторный приход. Перенос с прошлого дня рассчитывается из
 * кассового регистра и хранится отдельно от дневного прихода/прибыли.
 */
export async function collectCash(
  note?: string | null,
  items?: {
    paymentId: string;
    kind?: CashKind | "transfer";
    cashAmount?: number;
    cardAmount?: number;
    expenseAmount?: number;
  }[],
  collectionDate?: string | null,
  // Оставлены в сигнатуре для совместимости со старым клиентом. Закрытие
  // смены больше не создаёт ручных переводов или расходов.
  _unlinkedCash?: { amount: number; kind: CashKind } | null,
  _carryoverExpense?: { amount: number; comment?: string | null } | null
): Promise<{
  amount: number;
  cashIncomeAmount: number;
  cashAmount: number;
  transferAmount: number;
  /** Сколько из отмеченного ушло на вторую карту — В.М. */
  vmTransferAmount: number;
  date: string;
}> {
  const db = getAdminDb();
  const [payments, salaries, collections, accountTransfers] = await Promise.all([
    fetchPayments(),
    fetchSalaries(),
    fetchCashCollections(),
    fetchAccountTransfers(),
  ]);

  const requestedDate = String(collectionDate || "").slice(0, 10);
  if (requestedDate && !/^\d{4}-\d{2}-\d{2}$/.test(requestedDate)) {
    throw new Error("Укажите корректную дату закрытия смены");
  }
  const date = requestedDate || getWarehouseBusinessDate();
  const cleanNote = note ? cleanText(note, 500) : null;

  const pending = listPendingCashPayments(payments, collections);
  const requested = items !== undefined
    ? items
    : pending
        .filter((payment) => String(payment.date || "").slice(0, 10) === date)
        .map((payment) => ({ paymentId: String(payment.id) }));

  const alreadyCollected = new Set<string>();
  for (const collection of collections) {
    for (const item of collection.items || []) {
      if (item?.paymentId) alreadyCollected.add(String(item.paymentId));
    }
  }
  const paymentById = new Map(payments.map((payment) => [String(payment.id), payment]));
  const rows: CashCollectionItem[] = [];
  const seen = new Set<string>();

  for (const raw of requested) {
    const id = String(raw?.paymentId || "").trim();
    if (!id || seen.has(id)) continue;
    const payment = paymentById.get(id);
    if (!payment) throw new Error("Платёж не найден");
    const paymentKind = getShiftIncomeKind(payment);
    if (!paymentKind) {
      // Старый клиент мог прислать банковский или исходящий платёж. Он не
      // должен блокировать закрытие смены, но к поступлениям смены не относится.
      continue;
    }
    if (alreadyCollected.has(id)) {
      throw new Error("Один из платежей уже вошёл в предыдущий отчёт смены");
    }
    const paymentDate = String(payment.date || "").slice(0, 10);
    if (paymentDate !== date) {
      throw new Error(
        `ПЛ-${payment.number} относится к смене за ${paymentDate}, а не за ${date}`
      );
    }
    seen.add(id);
    rows.push({
      paymentId: id,
      number: payment.number,
      counterparty: payment.counterparty,
      amount: payment.amount,
      kind: paymentKind,
      cashAmount: paymentKind === "cash" ? payment.amount : 0,
      cardAmount: paymentKind === "card" ? payment.amount : 0,
      expenseAmount: 0,
    });
  }

  // На одну дату держим одну фактическую сводку. Если смену сохранили ещё
  // раз после нового платежа, обновляем её, а не создаём дубли.
  const existingSummary = collections.find((collection) => {
    if (String(collection.date || "").slice(0, 10) !== date) return false;
    return !(collection.items || []).some((item) => item.noAccounting);
  });
  const mergedRows = new Map<string, CashCollectionItem>();
  for (const item of existingSummary?.items || []) {
    if (item.paymentId) mergedRows.set(String(item.paymentId), item);
  }
  for (const item of rows) mergedRows.set(String(item.paymentId), item);
  const allRows = [...mergedRows.values()];

  // Расходы уже являются отдельными проведёнными платежами/зарплатами и
  // влияют на свою кассу сами. Здесь сохраняем только снимок обеих касс.
  const expensesOfDay = listCashExpenses(payments, salaries).filter(
    (expense) => expense.date === date
  );
  const expenseRows: CashCollectionExpense[] = expensesOfDay.map((expense) => ({
    kind: expense.kind,
    id: expense.id,
    title: expense.title,
    amount: expense.amount,
    sourceKind: expense.sourceKind,
    comment: expense.comment,
  }));

  // Фактический остаток включает перенос с прошлых дней, приход и расходы
  // текущего дня. Сам документ закрытия ничего в этой формуле не меняет.
  const cashSummary = getCashCarryoverSummary(
    payments,
    salaries,
    collections,
    date,
    accountTransfers
  );
  const closingBalance = round2(cashSummary.currentBalance);
  const collectionIncome = summarizeCollectionItems(allRows);
  const newlyMarkedIncome = summarizeCollectionItems(rows);
  const factualExpenses = round2(
    expenseRows.reduce((sum, expense) => sum + expense.amount, 0)
  );
  const payload = {
    date,
    // Итог документа складывается только из его отмеченных items. Уже
    // сданные платежи остаются в сохранённой истории, но повторно в новую
    // сумму не попадают. transfer_amount — только расшифровка, не движение.
    amount: collectionIncome.total,
    cash_amount: closingBalance,
    transfer_amount: collectionIncome.card,
    vm_transfer_amount: collectionIncome.vmCard,
    items: allRows,
    expenses: expenseRows,
    income_amount: collectionIncome.total,
    expenses_amount: factualExpenses,
    note: cleanNote,
  };
  const { error } = existingSummary
    ? await db.from("cash_collections").update(payload).eq("id", existingSummary.id)
    : await db.from("cash_collections").insert(payload);
  if (error) throw error;

  revalidateTag("warehouse-cash-collections", { expire: 0 });
  return {
    // В ответе — только сумма платежей, отмеченных этим сохранением.
    // Старые items нужны в документе для истории, но повторно не считаются.
    amount: newlyMarkedIncome.total,
    cashIncomeAmount: newlyMarkedIncome.cash,
    cashAmount: closingBalance,
    transferAmount: newlyMarkedIncome.card,
    vmTransferAmount: newlyMarkedIncome.vmCard,
    date,
  };
}

/**
 * Мгновенно закрыть все кассовые смены за все дни до текущего включительно.
 *
 * Для каждой даты, где есть неотмеченные поступления смены (или расходы дня
 * без сохранённой сводки), сохраняется одна фактическая сводка — ровно как
 * «Сдать кассу» за эту дату. Документ ничего не переводит и не списывает:
 * поступления только помечаются, расходы фиксируются снимком.
 */
export async function closeAllCashShifts(note?: string | null): Promise<{
  closedDates: string[];
  closedCount: number;
}> {
  const [payments, salaries, collections] = await Promise.all([
    fetchPayments(),
    fetchSalaries(),
    fetchCashCollections(),
  ]);
  const today = getWarehouseBusinessDate();

  // Даты с неотмеченными поступлениями смены — незакрытые смены.
  const dateSet = new Set<string>();
  for (const payment of listPendingCashPayments(payments, collections)) {
    const date = String(payment.date || "").slice(0, 10);
    if (date && date <= today) dateSet.add(date);
  }

  // Дни, где были расходы смены (наличные или карты), но сводки ещё нет.
  const submittedShiftDates = getSubmittedShiftDates(collections);
  for (const expense of listCashExpenses(payments, salaries)) {
    if (!expense.date || expense.date > today) continue;
    if (submittedShiftDates.has(expense.date)) continue;
    dateSet.add(expense.date);
  }

  // Сводки сохраняем по одной и строго последовательно: collectCash
  // перечитывает данные перед каждой датой, поэтому уже отмеченные
  // платежи не попадут в следующие смены повторно.
  const closedDates = [...dateSet].sort();
  for (const date of closedDates) {
    await collectCash(note ?? null, undefined, date);
  }
  return { closedDates, closedCount: closedDates.length };
}

/**
 * Закрыть старые наличные платежи без инкассации.
 *
 * Инкассация ведётся с определённой даты, а в списке висят более ранние
 * платежи времён, когда кассовый учёт не вёлся. Их нужно только скрыть из
 * будущей сдачи. Создаём нулевую служебную запись: никаких оплат, списаний,
 * внесений и изменений текущего остатка не происходит.
 *
 * Затрагивается только видимость наличных приходов (type='cash'). Сам
 * платёж и его влияние на баланс не изменяются.
 */
export async function closeOldCashPayments(
  paymentIds: string[],
  collectionDate?: string | null
): Promise<{ closed: number; amount: number; date: string }> {
  const db = getAdminDb();
  const ids = [...new Set(paymentIds.map((x) => String(x || "").trim()))].filter(
    Boolean
  );
  if (ids.length === 0) throw new Error("Не выбрано ни одного платежа");

  const payments = await fetchPayments();
  const byId = new Map(payments.map((p) => [String(p.id), p]));

  let amount = 0;
  for (const id of ids) {
    const p = byId.get(id);
    if (!p) throw new Error("Платёж не найден");
    if (!isCashDeskIncome(p)) {
      throw new Error(
        `ПЛ-${p.number} нельзя закрыть: это не наличное поступление в кассу`
      );
    }
    amount += p.amount;
  }

  const selected = ids.map((id) => byId.get(id)!);
  const requestedDate = String(collectionDate || "").slice(0, 10);
  if (requestedDate && !/^\d{4}-\d{2}-\d{2}$/.test(requestedDate)) {
    throw new Error("Укажите корректную дату закрытия смены");
  }
  const closedAt = requestedDate || new Date().toISOString().slice(0, 10);
  // Нулевая запись закрытия используется только как настройка видимости:
  // listPendingCashPayments увидит paymentId в items и уберёт старый платёж
  // из списка сдачи. amount/transfer/cash = 0, поэтому баланс, банк и касса
  // вообще не меняются.
  const { error } = await db.from("cash_collections").insert({
    date: closedAt,
    amount: 0,
    cash_amount: 0,
    transfer_amount: 0,
    income_amount: 0,
    expenses_amount: 0,
    expenses: [],
    items: selected.map((p) => ({
      paymentId: String(p.id),
      number: p.number,
      counterparty: p.counterparty,
      amount: p.amount,
      kind: "cash",
      cashAmount: 0,
      cardAmount: 0,
      expenseAmount: 0,
      noAccounting: true,
    })),
    note: `Закрыто без учёта и перевода: ${selected.length} плат. на ${round2(amount)} ₽`,
  });
  if (error) throw error;

  revalidateTag("warehouse-cash-collections", { expire: 0 });
  return { closed: ids.length, amount: round2(amount), date: closedAt };
}

/**
 * Откат старой версии «закрыть без инкассации», которая ошибочно ставила
 * exclude_from_balance и тем самым вычитала весь наличный приход из кассы.
 */
export async function restoreClosedOldCashPayments(
  paymentIds: string[]
): Promise<{ restored: number; amount: number }> {
  const db = getAdminDb();
  const ids = [...new Set(paymentIds.map((id) => String(id || "").trim()))].filter(Boolean);
  if (ids.length === 0) throw new Error("Не выбрано ни одного платежа");

  const payments = await fetchPayments();
  const selected = payments.filter(
    (payment) =>
      ids.includes(String(payment.id)) &&
      payment.isPaid &&
      payment.excludeFromBalance &&
      payment.type === "cash" &&
      payment.direction === "incoming"
  );
  if (selected.length !== ids.length) {
    throw new Error("Один из закрытых наличных платежей не найден");
  }

  const { error } = await db
    .from("bank_payments")
    .update({ exclude_from_balance: false })
    .in("id", ids);
  if (error) throw error;

  const amount = selected.reduce((sum, payment) => sum + payment.amount, 0);
  revalidateTag("warehouse-payments", { expire: 0 });
  revalidateTag("warehouse-cash-collections", { expire: 0 });
  return { restored: selected.length, amount: round2(amount) };
}

export async function deleteCashCollection(id: string): Promise<void> {
  const db = getAdminDb();
  const { data: existing, error: readError } = await db
    .from("cash_collections")
    .select("items")
    .eq("id", id)
    .maybeSingle();
  if (readError) throw readError;

  const { error } = await db.from("cash_collections").delete().eq("id", id);
  if (error) throw error;

  // Старая версия закрытия могла одновременно поставить платежам
  // exclude_from_balance. При отмене документа гарантированно возвращаем
  // его ПЛ в баланс и список сдачи. Для обычных платежей update идемпотентен.
  const paymentIds = [
    ...new Set(
      (Array.isArray(existing?.items) ? existing.items : [])
        .map((item: any) => String(item?.paymentId || ""))
        .filter((paymentId: string) => paymentId && !paymentId.startsWith("manual:"))
    ),
  ];
  if (paymentIds.length > 0) {
    const { error: restoreError } = await db
      .from("bank_payments")
      .update({ exclude_from_balance: false })
      .in("id", paymentIds);
    if (restoreError) throw restoreError;
  }

  revalidateTag("warehouse-cash-collections", { expire: 0 });
  revalidateTag("warehouse-payments", { expire: 0 });
  revalidateTag("warehouse-salaries", { expire: 0 });
}

// ─── Convert order to deal (КЛЮЧЕВАЯ ФУНКЦИЯ) ──────────────

export async function convertOrderToDeal(orderId: string): Promise<{ dealId: string; dealNumber: number; paymentId: string; skipped: boolean }> {
  const db = getAdminDb();
  const { data: order } = await db.from("orders").select("*").eq("id", orderId).single();
  if (!order) throw new Error("Заявка не найдена");
  if (order.deal_id) return { dealId: order.deal_id, dealNumber: order.deal_number || 0, paymentId: order.payment_id || "", skipped: true };

  const items: StockDocItem[] = Array.isArray(order.items)
    ? order.items.map((i: any) => ({
        productId: String(i.productId || ""),
        // variantId/variantName — чтобы склад и перевозки учитывали
        // конкретный вариант (цвет/размер) и не «съезжали» с остатка
        // при переименовании в админке.
        variantId:
          i.variantId == null || i.variantId === ""
            ? null
            : String(i.variantId),
        variantName:
          i.variantName == null || i.variantName === ""
            ? null
            : String(i.variantName).slice(0, 200),
        name: String(i.name || "").slice(0, 200),
        sku: i.sku ? String(i.sku).slice(0, 80) : "—",
        quantity: Math.max(0, Math.min(100_000, Number(i.quantity) || 0)),
        price: Math.max(0, Number(i.price) || 0),
        lineTotal: round2(Math.max(0, Number(i.quantity) || 0) * Math.max(0, Number(i.price) || 0)),
      }))
    : [];

  if (items.length === 0) throw new Error("В заявке нет товаров");

  const linesTotal = itemsTotal(items);
  const number = await nextNumber("deal");
  const date = new Date().toISOString().slice(0, 10);
  const personName = order.customer_name || "Клиент";
  // Для юрлиц главный идентификатор в учёте — карточка предприятия
  // (наименование организации из заявки), а не имя контакта из ЛК.
  const isLegalEntity = order.customer_type === "legal";
  const companyName = cleanText(order.company_name, 200);
  const customerName = isLegalEntity && companyName ? companyName : personName;
  // Адрес из заявки сайта (клиент указал при оформлении)
  const orderAddress = cleanText(
    order.delivery_address || order.actual_address || order.legal_address,
    400
  );

  // ★ Создаём/обновляем контрагента-покупателя.
  //   Юрлицо → контрагент с наименованием организации и полными
  //   реквизитами из карточки предприятия (ИНН/КПП/ОГРН/адреса/банк),
  //   контактное лицо сохраняется отдельно.
  const counterpartyId = await ensureCounterparty(customerName, "customer", {
    phone: order.customer_phone,
    email: order.customer_email,
    inn: order.inn,
    kpp: order.kpp,
    ogrn: order.ogrn,
    fullName: isLegalEntity ? companyName ?? undefined : undefined,
    shortName: cleanText(order.short_name, 200) ?? undefined,
    legalAddress: cleanText(order.legal_address, 400),
    taxSystem: order.tax_system,
    bankAccount: order.bank_account,
    bankName: order.bank_name,
    bik: order.bik,
    correspondentAccount: order.correspondent_account,
    address: orderAddress,
    contactName: isLegalEntity ? personName : undefined,
    comment: order.comment,
  });

  // Сумму берём из заявки сайта: она уже включает выбранную клиентом
  // доставку и возможные скидки корзины. Если по старым заявкам total_sum
  // не заполнен, используем сумму товарных строк.
  const requestedTotal = round2(Number(order.total_sum) || 0);
  const total = requestedTotal > 0 ? requestedTotal : linesTotal;
  const bankAdjustment = round2(total - linesTotal);
  const deliveryCostFromOrder = Math.max(0, Number(order.delivery_cost) || 0);
  const inferredDeliveryCost =
    deliveryCostFromOrder > 0
      ? round2(deliveryCostFromOrder)
      : bankAdjustment > 0
        ? bankAdjustment
        : 0;
  const hasDelivery = Boolean(
    order.has_delivery || order.delivery_address || inferredDeliveryCost > 0
  );
  const deliveryType = hasDelivery
    ? order.delivery_type === "paid" || inferredDeliveryCost > 0
      ? "paid"
      : "free"
    : null;
  const deliveryCost = deliveryType === "paid" ? inferredDeliveryCost : 0;
  const vatAmount = includedVat(total, VAT_RATE);

  // ★ Создаём заказ покупателя с привязкой к контрагенту
  const { data: dealResult, error: dealError } = await db.from("customer_deals").insert({
    number, date, customer_name: customerName, counterparty_id: counterpartyId,
    customer_phone: order.customer_phone,
    phone: order.customer_phone,
    email: order.customer_email || null,
    inn: order.inn || null,
    kpp: order.kpp || null,
    address: orderAddress,
    contact_name: isLegalEntity ? personName : null,
    comment: order.comment ? `Из заявки с сайта. ${String(order.comment).slice(0, 400)}` : "Из заявки с сайта",
    items, total, bank_adjustment: bankAdjustment,
    vat_rate: VAT_RATE, vat_amount: vatAmount,
    status: "new", source_order_id: orderId,
    has_delivery: hasDelivery,
    delivery_type: deliveryType,
    delivery_cost: deliveryCost,
    delivery_address: hasDelivery ? orderAddress : null,
    delivery_note: cleanText(order.delivery_note, 1000),
  }).select("id").single();
  if (dealError) throw dealError;

  // ★ Создаём входящий платёж — тип зависит от способа оплаты из заявки
  const paymentNumber = await nextNumber("payment");
  const orderPayMethod = String(order.payment_method || "");
  const isCash = orderPayMethod === "cash";
  const isTransfer = orderPayMethod === "transfer";
  // paid_at — текстовая дата YYYY-MM-DD, как и в остальных местах учёта.
  const paidDate = date || new Date().toISOString().slice(0, 10);
  const payComment = isCash
    ? `Оплата наличными по заказу ЗК-${number} (из заявки с сайта)`
    : isTransfer
    ? `Перевод по заказу ЗК-${number} (из заявки с сайта)`
    : `Счёт покупателю по заказу ЗК-${number} (из заявки с сайта)`;

  const { data: paymentResult, error: paymentError } = await db.from("bank_payments").insert({
    number: paymentNumber, date,
    direction: "incoming",
    type: isCash ? "cash" : "regular",
    counterparty: customerName, counterparty_id: counterpartyId,
    deal_ids: [dealResult.id], deal_numbers: [number],
    receipt_ids: [], receipt_numbers: [],
    amount: total, vat_rate: VAT_RATE, vat_amount: vatAmount,
    is_paid: isCash,
    paid_at: isCash ? paidDate : null,
    exclude_from_balance: false,
    comment: payComment,
  }).select("id").single();
  if (paymentError) {
    console.error("Payment creation error:", paymentError);
    throw new Error(`Не удалось создать платёж: ${paymentError.message}`);
  }
  if (!paymentResult) {
    throw new Error("Платёж не был создан (пустой результат)");
  }

  // ★ Связываем заявку с созданными документами
  await db.from("orders").update({
    deal_id: dealResult.id, deal_number: number,
    payment_id: paymentResult.id, updated_at: new Date().toISOString(),
  }).eq("id", orderId);

  revalidateTag("warehouse-deals", { expire: 0 });
  revalidateTag("warehouse-payments", { expire: 0 });
  revalidateTag("orders", { expire: 0 });
  revalidateTag("warehouse-counterparties", { expire: 0 });
  return { dealId: dealResult.id, dealNumber: number, paymentId: paymentResult.id, skipped: false };
}

/**
 * Убрать заявку из работы: удаляем созданный из неё заказ учёта и
 * автоматически созданный платёж, затем возвращаем заявку в статус «Новая».
 * Ручные платежи не удаляем — только отвязываем их от удаляемого ЗК.
 */
export async function returnOrderFromWork(orderId: string): Promise<{
  dealId: string | null;
  paymentIds: string[];
}> {
  const db = getAdminDb();
  const { data: order, error: orderError } = await db
    .from("orders")
    .select("*")
    .eq("id", orderId)
    .single();
  if (orderError || !order) throw new Error("Заявка не найдена");

  const dealId = order.deal_id ? String(order.deal_id) : null;
  const paymentIds: string[] = [];

  if (dealId) {
    const { data: deal } = await db
      .from("customer_deals")
      .select("*")
      .eq("id", dealId)
      .maybeSingle();

    if (deal) {
      const shipped = (Array.isArray(deal.shipped_items) ? deal.shipped_items : []) as {
        shippedQty?: number;
      }[];
      const shippedTotal = shipped.reduce((sum, item) => sum + (Number(item.shippedQty) || 0), 0);
      if (deal.status === "completed" || shippedTotal > 0) {
        throw new Error(
          "Нельзя убрать из работы: заказ в учёте уже отгружен. Сначала отмените отгрузку в учёте."
        );
      }

      const { data: payments } = await db
        .from("bank_payments")
        .select("*")
        .contains("deal_ids", [dealId]);

      for (const payment of payments || []) {
        const dealIds = Array.isArray(payment.deal_ids)
          ? payment.deal_ids.map((id: unknown) => String(id))
          : [];
        const dealNumbers = Array.isArray(payment.deal_numbers)
          ? payment.deal_numbers
          : [];
        const receiptIds = Array.isArray(payment.receipt_ids) ? payment.receipt_ids : [];
        const isAutoPayment =
          order.payment_id && String(payment.id) === String(order.payment_id);
        const hasOnlyThisDeal =
          dealIds.length === 1 && dealIds[0] === dealId && receiptIds.length === 0;

        if (isAutoPayment && hasOnlyThisDeal) {
          const { error } = await db.from("bank_payments").delete().eq("id", payment.id);
          if (error) throw error;
          paymentIds.push(String(payment.id));
          continue;
        }

        const newDealIds: string[] = [];
        const newDealNumbers: unknown[] = [];
        for (let i = 0; i < dealIds.length; i++) {
          if (dealIds[i] === dealId) continue;
          newDealIds.push(dealIds[i]);
          if (i < dealNumbers.length) newDealNumbers.push(dealNumbers[i]);
        }
        const { error } = await db
          .from("bank_payments")
          .update({ deal_ids: newDealIds, deal_numbers: newDealNumbers })
          .eq("id", payment.id);
        if (error) throw error;
      }

      const { error: deleteDealError } = await db
        .from("customer_deals")
        .delete()
        .eq("id", dealId);
      if (deleteDealError) throw deleteDealError;
    }
  }

  const { error: updateOrderError } = await db.from("orders").update({
    status: "new",
    close_reason: null,
    deal_id: null,
    deal_number: null,
    payment_id: null,
    updated_at: new Date().toISOString(),
  }).eq("id", orderId);
  if (updateOrderError) throw updateOrderError;

  revalidateTag("orders", { expire: 0 });
  revalidateTag("warehouse-deals", { expire: 0 });
  revalidateTag("warehouse-payments", { expire: 0 });
  return { dealId, paymentIds };
}

// ─── Supplier prices ───────────────────────────────────────

export async function updateSupplierPriceList(
  counterpartyId: string,
  prices: { productId: string; price: number }[]
): Promise<void> {
  const db = getAdminDb();
  const { data: cp } = await db.from("counterparties").select("roles, supplier_prices").eq("id", counterpartyId).maybeSingle();
  if (!cp) throw new Error("Поставщик не найден");
  const roles = Array.isArray(cp.roles) ? cp.roles : [];
  if (!roles.includes("supplier")) {
    await db.from("counterparties").update({ roles: [...roles, "supplier"] }).eq("id", counterpartyId);
  }
  const inline: Record<string, number> = { ...(cp.supplier_prices || {}) };
  for (const row of prices) {
    const productId = String(row.productId || "").trim();
    if (!productId) continue;
    const price = Math.max(0, Number(row.price) || 0);
    inline[productId] = price;
    await db.from("supplier_prices").upsert({ counterparty_id: counterpartyId, product_id: productId, price });
  }
  await db.from("counterparties").update({ supplier_prices: inline }).eq("id", counterpartyId);
  invalidateCounterpartyCache(true);
}

// ─── Customer cabinet operations ───────────────────────────

async function buildOrderItemsFromProducts(
  rawItems: {
    productId?: string;
    quantity?: number;
    variantId?: string | null;
    variantName?: string | null;
  }[]
): Promise<StockDocItem[]> {
  const db = getAdminDb();
  // Ключ слияния одинаковых строк: один и тот же товар в разных
  // вариантах — это разные позиции.
  type Key = string;
  const merged = new Map<Key, { productId: string; quantity: number; variantId: string | null; variantName: string | null }>();
  for (const item of Array.isArray(rawItems) ? rawItems : []) {
    const productId = String(item.productId || "").trim();
    const quantity = Math.max(0, Math.min(100_000, Number(item.quantity) || 0));
    if (!productId || quantity <= 0) continue;
    const variantId =
      item.variantId == null || item.variantId === ""
        ? null
        : String(item.variantId);
    const variantName =
      item.variantName == null || item.variantName === ""
        ? null
        : String(item.variantName).slice(0, 200);
    const key: Key = `${productId}::${variantId || ""}`;
    const prev = merged.get(key);
    if (prev) {
      prev.quantity += quantity;
    } else {
      merged.set(key, { productId, quantity, variantId, variantName });
    }
  }
  const result: StockDocItem[] = [];
  for (const { productId, quantity, variantId, variantName } of merged.values()) {
    const { data: product } = await db.from("products").select("*").eq("id", productId).maybeSingle();
    if (!product || product.is_visible === false) continue;
    const productSku: string | null = product.sku ? String(product.sku) : null;
    const basePrice = getProductEffectivePrice({
      price: product.price != null ? Number(product.price) : null,
      discountType: product.discount_type ?? null,
      discountValue: product.discount_value ?? null,
    });
    const safePrice = Math.max(0, Number(basePrice) || 0);
    const nameWithVariant = variantName
      ? `${String(product.name || "Товар")} (${variantName})`.slice(0, 200)
      : String(product.name || "Товар").slice(0, 200);
    result.push({
      productId,
      variantId,
      variantName,
      name: nameWithVariant,
      sku: productSku ? String(productSku).slice(0, 80) : "—",
      quantity,
      price: safePrice,
      lineTotal: round2(quantity * safePrice),
    });
  }
  return result;
}

export async function reviseWebsiteOrderByCustomer(
  orderId: string,
  data: {
    items: {
      productId?: string;
      quantity?: number;
      variantId?: string | null;
      variantName?: string | null;
    }[];
    comment?: string | null;
  }
): Promise<{ totalSum: number; paidTotal: number; additionalDue: number }> {
  const db = getAdminDb();
  const { data: order } = await db.from("orders").select("*").eq("id", orderId).single();
  if (!order) throw new Error("Заказ не найден");
  if (order.type !== "order") throw new Error("Можно менять только заказ из корзины");
  // Закрытая заявка (проведена или отменена) меняется у нас и у клиента
  // одновременно — «воскрешать» её редактированием из ЛК нельзя.
  if (order.status === "completed" || order.status === "rejected") {
    throw new Error("Заявка уже закрыта. Для нового заказа оформите заявку заново.");
  }

  const items = await buildOrderItemsFromProducts(data.items);
  if (items.length === 0) throw new Error("В заказе должен быть хотя бы один товар");
  const total = itemsTotal(items);
  const comment = cleanText(data.comment, 2000);

  let paidTotal = 0;
  let additionalDue = total;
  const dealId = order.deal_id ? String(order.deal_id) : "";

  if (dealId) {
    const { data: deal } = await db.from("customer_deals").select("*").eq("id", dealId).single();
    if (deal) {
      if (deal.status === "completed") await applyStockDelta(deal.items as StockDocItem[], 1);
      const { data: payments } = await db.from("bank_payments").select("*").contains("deal_ids", [dealId]);
      for (const p of payments || []) {
        if (p.is_paid && p.direction === "incoming") {
          const links = Math.max(1, (p.deal_ids || []).length);
          paidTotal += Number(p.amount || 0) / links;
        }
      }
      paidTotal = round2(paidTotal);
      additionalDue = Math.max(0, round2(total - paidTotal));
      await db.from("customer_deals").update({
        items, total, bank_adjustment: 0, vat_rate: VAT_RATE,
        vat_amount: includedVat(total, VAT_RATE), status: "new",
        comment: [deal.comment, "Клиент изменил заказ из личного кабинета"].filter(Boolean).join(". ").slice(0, 500),
      }).eq("id", dealId);
    }
  }

  if (!dealId) additionalDue = total;

  await db.from("orders").update({
    // variantId/variantName сохраняем в заявке — иначе при следующем
    // конвертировании в учёт потеряем «цвет/размер» клиента.
    items: items.map(({ productId, name, sku, quantity, price, variantId, variantName }) => ({
      productId,
      name,
      sku: sku ?? "—",
      quantity,
      price,
      variantId: variantId ?? null,
      variantName: variantName ?? null,
    })),
    total_sum: total, status: "new", close_reason: null,
    comment: comment || order.comment || null,
    customer_edited_at: new Date().toISOString(),
  }).eq("id", orderId);

  revalidateTag("orders", { expire: 0 });
  revalidateTag("warehouse-deals", { expire: 0 });
  revalidateTag("warehouse-payments", { expire: 0 });
  return { totalSum: total, paidTotal, additionalDue };
}

/**
 * Ручная правка состава заявки менеджером из админки.
 *
 * Отличия от клиентской правки (reviseWebsiteOrderByCustomer):
 *   • статус НЕ сбрасывается в «new» — менеджер правит опечатку или
 *     согласованную с клиентом замену, и терять текущий этап сборки
 *     нельзя;
 *   • закрытая заявка не редактируется (иначе «воскресла» бы у клиента);
 *   • позиции пересобираются из БД товаров, поэтому цены и названия
 *     всегда настоящие — руками цену вписать нельзя.
 */
export async function reviseWebsiteOrderByManager(
  orderId: string,
  data: {
    items: {
      productId?: string;
      quantity?: number;
      variantId?: string | null;
      variantName?: string | null;
    }[];
    comment?: string | null;
  }
): Promise<{ totalSum: number }> {
  const db = getAdminDb();
  const { data: order } = await db.from("orders").select("*").eq("id", orderId).maybeSingle();
  if (!order) throw new Error("Заявка не найдена");
  if (order.type !== "order") throw new Error("Менять состав можно только у заказа с позициями");
  if (order.status === "completed" || order.status === "rejected") {
    throw new Error("Заявка закрыта — её состав больше не редактируется");
  }

  const items = await buildOrderItemsFromProducts(data.items);
  if (items.length === 0) throw new Error("В заказе должен быть хотя бы один товар");
  const total = itemsTotal(items);
  const comment = cleanText(data.comment, 2000);

  const dealId = order.deal_id ? String(order.deal_id) : "";
  if (dealId) {
    const { data: deal } = await db.from("customer_deals").select("*").eq("id", dealId).maybeSingle();
    if (deal) {
      // Проведённый заказ уже списал товар со склада — возвращаем его
      // перед перезаписью позиций, иначе остатки «съедут».
      if (deal.status === "completed") await applyStockDelta(deal.items as StockDocItem[], 1);
      await db
        .from("customer_deals")
        .update({
          items,
          total,
          vat_rate: VAT_RATE,
          vat_amount: includedVat(total, VAT_RATE),
          comment: [deal.comment, "Состав изменён менеджером из админки"]
            .filter(Boolean)
            .join(". ")
            .slice(0, 500),
        })
        .eq("id", dealId);
    }
  }

  const { error } = await db
    .from("orders")
    .update({
      items: items.map(({ productId, name, sku, quantity, price, variantId, variantName }) => ({
        productId,
        name,
        sku: sku ?? "—",
        quantity,
        price,
        variantId: variantId ?? null,
        variantName: variantName ?? null,
      })),
      total_sum: total,
      comment: comment ?? order.comment ?? null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", orderId);
  if (error) throw error;

  revalidateTag("orders", { expire: 0 });
  revalidateTag("warehouse-deals", { expire: 0 });
  revalidateTag("warehouse-payments", { expire: 0 });
  return { totalSum: total };
}

export async function cancelWebsiteOrderByCustomer(orderId: string): Promise<void> {
  const db = getAdminDb();
  const { data: order } = await db.from("orders").select("*").eq("id", orderId).maybeSingle();
  if (!order) throw new Error("Заказ не найден");

  // Закрытая заявка не отменяется повторно.
  if (order.status === "rejected") throw new Error("Заявка уже отменена");
  if (order.status === "completed") {
    throw new Error(
      "Заказ уже проведён. Для возврата свяжитесь с менеджером по телефону."
    );
  }

  // Если есть связанный заказ в учёте — отменяем и его
  // (отменённая отгрузка вернёт товары на склад).
  if (order.deal_id) {
    try {
      await cancelDeal(String(order.deal_id), "Клиент отменил заявку из личного кабинета");
    } catch (e) {
      console.error("cancelWebsiteOrderByCustomer: ошибка отмены deal:", e);
    }
  }

  // ★ Заявку НЕ удаляем из БД: переводим в «Отменена» — прямая связь
  //   статусов: у клиента в ЛК она закрывается («Отменён»), а менеджер видит
  //   отмену во вкладке «Отменённые», а не теряет заявку бесследно.
  const { error } = await db.from("orders").update({
    status: "rejected",
    close_reason: "Клиент отменил заявку из личного кабинета",
    updated_at: new Date().toISOString(),
  }).eq("id", orderId);
  if (error) throw error;

  revalidateTag("orders", { expire: 0 });
  revalidateTag("warehouse-deals", { expire: 0 });
}

// ─── Warehouse stock view ──────────────────────────────────

export async function getWarehouseStock(): Promise<WarehouseStockRow[]> {
  const db = getAdminDb();
  const baseCols = "id, name, sku, stock_qty, stock_warn_qty, in_stock, price, price_wholesale, purchase_price, is_visible, is_cuttable, cut_meters_per_roll, cut_price_per_meter, cut_unit_name, dimension_length, dimension_width, dimension_height, dimension_unit";
  // Колонки, добавленные отдельными миграциями: в старой БД их может не быть,
  // тогда читаем без них (позиции не должны исчезать из-за миграции).
  const cols = [...baseCols.split(",").map((c) => c.trim()), "dimension_values", "is_service"];
  let data: any[] | null = null;
  for (;;) {
    const res = await db
      .from("products")
      .select(cols.join(", "))
      .order("name", { ascending: true });
    if (!res.error) {
      data = res.data;
      break;
    }
    const msg = String((res.error as any).message || "");
    const missing = cols.find((col) => new RegExp(`\\b${col}\\b`).test(msg));
    if (!missing) throw res.error;
    cols.splice(cols.indexOf(missing), 1);
  }
  return (data || []).map((row: any) => ({
    id: row.id, name: row.name, sku: row.sku || null,
    stockQty: Number(row.stock_qty || 0),
    stockWarnQty: row.stock_warn_qty != null ? Number(row.stock_warn_qty) : null,
    inStock: Math.floor(Number(row.stock_qty || 0)) >= 1,
    price: row.price != null ? Number(row.price) : null,
    priceWholesale: row.price_wholesale != null ? Number(row.price_wholesale) : null,
    purchasePrice: row.purchase_price != null ? Number(row.purchase_price) : null,
    isVisible: row.is_visible ?? true,
    // Услуга — строка учёта без склада: её не показывают в «Остатках»,
    // по ней не считают резерв и инвентаризацию.
    isService: row.is_service === true,
    isCuttable: row.is_cuttable ?? false,
    cutMetersPerRoll: row.cut_meters_per_roll != null ? Number(row.cut_meters_per_roll) : null,
    cutPricePerMeter: row.cut_price_per_meter != null ? Number(row.cut_price_per_meter) : null,
    cutUnitName: row.cut_unit_name || 'м',
    // Габариты — нужны в бланке/акте ревизии
    dimensionLength: row.dimension_length != null ? Number(row.dimension_length) : null,
    dimensionWidth: row.dimension_width != null ? Number(row.dimension_width) : null,
    dimensionHeight: row.dimension_height != null ? Number(row.dimension_height) : null,
    dimensionUnit: row.dimension_unit ?? null,
    dimensionValues: normalizeDimensionValues(row.dimension_values),
  }));
}

/**
 * Читает все документы с товаром постранично. PostgREST обычно ограничивает
 * ответ 1000 строками, а в этой истории нужны в том числе старые архивные
 * документы без обрезания.
 */
async function fetchProductReceiptRows(productId: string): Promise<any[]> {
  const db = getAdminDb();
  const rows: any[] = [];
  const pageSize = 1000;
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await db
      .from("warehouse_receipts")
      .select("id, number, date, supplier, status, items, received_items")
      // Для JSONB-массива PostgREST нужен сериализованный JSON. Если передать
      // массив объектов напрямую, supabase-js превратит его в [object Object].
      .contains("items", JSON.stringify([{ productId }]))
      .order("date", { ascending: false })
      .order("number", { ascending: false })
      .range(from, from + pageSize - 1);
    if (error) throw error;
    const page = data || [];
    rows.push(...page);
    if (page.length < pageSize) break;
  }
  return rows;
}

async function fetchProductDealRows(productId: string): Promise<any[]> {
  const db = getAdminDb();
  const rows: any[] = [];
  const pageSize = 1000;
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await db
      .from("customer_deals")
      .select("id, number, date, customer_name, status, items, shipped_items")
      .contains("items", JSON.stringify([{ productId }]))
      .order("date", { ascending: false })
      .order("number", { ascending: false })
      .range(from, from + pageSize - 1);
    if (error) throw error;
    const page = data || [];
    rows.push(...page);
    if (page.length < pageSize) break;
  }
  return rows;
}

function productItemQuantity(items: unknown, productId: string): number {
  if (!Array.isArray(items)) return 0;
  return items.reduce((sum: number, item: any) => {
    if (String(item?.productId || "") !== productId) return sum;
    return sum + Math.max(0, Number(item?.quantity) || 0);
  }, 0);
}

function productShippedQuantity(items: unknown, productId: string): number {
  if (!Array.isArray(items)) return 0;
  return items.reduce((sum: number, item: any) => {
    if (String(item?.productId || "") !== productId) return sum;
    return sum + Math.max(0, Number(item?.shippedQty) || 0);
  }, 0);
}

function productReceivedQuantity(items: unknown, productId: string): number {
  if (!Array.isArray(items)) return 0;
  return items.reduce((sum: number, item: any) => {
    if (String(item?.productId || "") !== productId) return sum;
    return sum + Math.max(0, Number(item?.receivedQty) || 0);
  }, 0);
}

/**
 * Расширенная сводка товара: все поступления и все заказы, включая архив.
 * Загружается по кнопке конкретной строки склада, поэтому открытие вкладки
 * «Склад» не тянет целиком многолетнюю историю документов.
 */
async function fetchProductStockSummary(productId: string): Promise<ProductStockSummary> {
  const db = getAdminDb();
  const [{ data: product, error: productError }, receiptRows, dealRows] =
    await Promise.all([
      db
        .from("products")
        .select("id, name, sku, stock_qty, purchase_price")
        .eq("id", productId)
        .maybeSingle(),
      fetchProductReceiptRows(productId),
      fetchProductDealRows(productId),
    ]);

  if (productError) throw productError;
  if (!product) throw new Error("Товар не найден");

  const receipts: ProductStockReceiptHistory[] = receiptRows.map((row: any) => {
    const matchingItems = (Array.isArray(row.items) ? row.items : []).filter(
      (item: any) => String(item?.productId || "") === productId
    );
    const orderedQty = productItemQuantity(matchingItems, productId);
    const storedReceived = productReceivedQuantity(row.received_items, productId);
    // Фактически принятое может превышать заказанное (перепоставка) —
    // не урезаем, иначе расхождение уедет в «свой остаток» товара.
    const receivedQty =
      storedReceived > 0 || (Array.isArray(row.received_items) && row.received_items.length > 0)
        ? storedReceived
        : row.status === "posted"
          ? orderedQty
          : 0;
    const overQty = Math.max(0, receivedQty - orderedQty);
    const plannedLineTotal = round2(
      matchingItems.reduce((sum: number, item: any) => {
        const itemQty = Math.max(0, Number(item?.quantity) || 0);
        const rawTotal = item?.lineTotal;
        const total = Number(rawTotal);
        const hasLineTotal =
          rawTotal !== null &&
          rawTotal !== undefined &&
          rawTotal !== "" &&
          Number.isFinite(total);
        return sum +
          (hasLineTotal
            ? Math.max(0, total)
            : itemQty * Math.max(0, Number(item?.price) || 0));
      }, 0)
    );
    // При перепоставке излишек не бесплатный: за него возникает отдельный
    // долг по той же закупочной цене. Учитываем его в себестоимости, чтобы
    // 1000 шт. по 10 ₽ + ещё 100 шт. не превращались в товар по 9,09 ₽/шт.
    const orderedUnitPrice = orderedQty > 0 ? plannedLineTotal / orderedQty : 0;
    const overdeliveryCost = Math.max(0, receivedQty - orderedQty) * orderedUnitPrice;
    const actualReceiptCost = plannedLineTotal + overdeliveryCost;
    const factUnitPrice =
      receivedQty > 0
        ? actualReceiptCost / receivedQty
        : orderedUnitPrice;
    return {
      id: String(row.id),
      number: Number(row.number) || 0,
      date: String(row.date || ""),
      supplier: String(row.supplier || ""),
      status: row.status === "posted" ? "posted" : "draft",
      quantity: receivedQty,
      orderedQty,
      overQty,
      remainingQty: Math.max(0, orderedQty - receivedQty),
      unitPrice: round2(factUnitPrice),
      lineTotal: receivedQty > 0 ? round2(factUnitPrice * receivedQty) : 0,
    };
  });

  const deals: ProductStockDealHistory[] = dealRows.map((row: any) => {
    const status: DealStatus =
      row.status === "completed" || row.status === "cancelled"
        ? row.status
        : "new";
    const orderedQty = productItemQuantity(row.items, productId);
    const recordedShipped = productShippedQuantity(row.shipped_items, productId);
    // Старые проведённые заказы не имели shipped_items, но при проведении
    // весь состав уже списывался. Поэтому completed = отгружено полностью.
    const shippedQty =
      status === "cancelled"
        ? 0
        : status === "completed"
          ? orderedQty
          : Math.min(orderedQty, recordedShipped);

    const matchingItems = (Array.isArray(row.items) ? row.items : []).filter(
      (item: any) => String(item?.productId || "") === productId
    );
    const unitPrice = matchingItems.length > 0 ? Number(matchingItems[0]?.price) || 0 : 0;

    return {
      id: String(row.id),
      number: Number(row.number) || 0,
      date: String(row.date || ""),
      customerName: String(row.customer_name || ""),
      status,
      orderedQty,
      shippedQty,
      remainingQty:
        status === "cancelled" ? 0 : Math.max(0, orderedQty - shippedQty),
      unitPrice,
    };
  });

  // Фактически принятое учитывается на складе сразу, даже если поставка
  // частичная и остаётся активной. «Ожидается» — только неполученный остаток.
  const postedReceiptQty = receipts.reduce(
    (sum, receipt) => sum + receipt.quantity,
    0
  );
  const draftReceiptQty = receipts.reduce(
    (sum, receipt) => sum + (receipt.remainingQty || 0),
    0
  );
  const activeDeals = deals.filter((deal) => deal.status !== "cancelled");
  const orderedQty = activeDeals.reduce((sum, deal) => sum + deal.orderedQty, 0);
  const shippedQty = activeDeals.reduce((sum, deal) => sum + deal.shippedQty, 0);
  const pendingOrderQty = activeDeals.reduce(
    (sum, deal) => sum + deal.remainingQty,
    0
  );
  const currentStockQty = Number(product.stock_qty || 0);
  const allAssemblies = await getWarehouseAssemblies().catch(() => []);
  const assemblySummary = summarizeProductAssemblies(allAssemblies, productId);
  const ownStockQty =
    Math.round(
      (currentStockQty +
        shippedQty -
        postedReceiptQty -
        assemblySummary.netQty) *
        1000
    ) / 1000;

  return {
    productId,
    productName: String(product.name || ""),
    sku: product.sku ? String(product.sku) : null,
    purchasePrice:
      product.purchase_price != null ? Number(product.purchase_price) : null,
    currentStockQty,
    receipts,
    deals,
    assemblies: assemblySummary.events,
    assembledInQty: assemblySummary.assembledInQty,
    assembledOutQty: assemblySummary.assembledOutQty,
    postedReceiptQty,
    draftReceiptQty,
    orderedQty,
    shippedQty,
    pendingOrderQty,
    shortageQty: Math.max(0, pendingOrderQty - currentStockQty),
    // Балансовая формула: остаток = наши остатки + поступления + выпуск комплектаций − расход в комплектацию − отгрузки.
    ownStockQty,
  };
}

export async function getProductStockSummary(
  rawProductId: string
): Promise<ProductStockSummary> {
  const productId = String(rawProductId || "").trim();
  if (!productId) throw new Error("Не указан товар");
  return unstable_cache(
    () => fetchProductStockSummary(productId),
    ["warehouse-product-stock-summary", productId],
    {
      revalidate: 60,
      tags: ["products", "warehouse-receipts", "warehouse-deals", "warehouse-assemblies"],
    }
  )();
}

export async function getReceiptById(id: string): Promise<WarehouseReceipt | null> {
  const db = getAdminDb();
  const { data, error } = await db.from("warehouse_receipts").select("*").eq("id", id).maybeSingle();
  if (error || !data) return null;
  return mapReceiptRow(data);
}

// ══════════════════════════════════════
//   ПЕРЕВОЗКИ (TRANSPORTS)
// ══════════════════════════════════════

export interface TransportItem {
  /** null — своя (самостоятельная) точка без заказа учёта */
  dealId: string | null;
  dealNumber: number | null;
  /**
   * Привязка к приёму/сдаче макулатуры (wp_intakes / wp_shipments).
   * Приём едет как «забор груза», сдача — как «сдача груза».
   */
  wpDocId?: string | null;
  wpDocKind?: "intake" | "shipment" | null;
  wpDocNumber?: number | null;
  /**
   * Привязка к поставке (warehouse_receipts). Едет как «забор груза»:
   * при завершении рейса поставка принимается на склад с фактическими
   * количествами (остаток остаётся в поставке).
   */
  receiptId?: string | null;
  receiptNumber?: number | null;
  /**
   * Свободный номер своей строки, вписанный руками: накладная, заявка
   * клиента, номер заказа поставщика. Печатается рядом с контрагентом
   * в путевом листе и в шапке полоски под УПД.
   */
  docLabel?: string | null;
  customerName: string;
  contactName?: string | null;
  address: string | null;
  phone: string | null;
  deliveryNote?: string | null;
  /** Ориентировочное время на точке («09:30») — печатается в путевом листе */
  plannedTime?: string | null;
  items: {
    productId: string | null;
    name: string;
    orderedQty: number;
    transportQty: number;
    /** Единица измерения для бланка («кг» у макулатуры). */
    unit?: string | null;
  }[];
  totalSum: number | null;
  /**
   * Пометка на точке (для путевого листа водителю):
   *  - "delivery" — доставка товара клиенту (по умолчанию);
   *  - "pickup"   — забор груза у контрагента;
   *  - "handover" — сдача груза (например, на переработку).
   * Влияет только на бланк: списание склада считается по позициям заказа
   * и от пометки не зависит.
   */
  tripType?: "delivery" | "pickup" | "handover" | null;
}

export interface Transport {
  id: string;
  number: number;
  date: string;
  plannedDate: string | null;
  driverId: string | null;
  driverName: string | null;
  driverPhone: string | null;
  status: "draft" | "active" | "completed" | "archived";
  note: string | null;
  items: TransportItem[];
  totalItems: number;
  completedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

function mapTransportRow(row: any): Transport {
  return {
    id: row.id,
    number: Number(row.number),
    date: row.date || "",
    plannedDate: row.planned_date || null,
    driverId: row.driver_id || null,
    driverName: row.driver_name || null,
    driverPhone: row.driver_phone || null,
    status: row.status || "draft",
    note: row.note || null,
    items: Array.isArray(row.items) ? row.items : [],
    totalItems: Number(row.total_items || 0),
    completedAt: toIso(row.completed_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

const ACTIVE_TRANSPORT_STATUSES = ["draft", "active"];

/** Остаток к отгрузке по заказу: productId → сколько ещё не отгружено. */
async function dealRemainingMap(dealId: string): Promise<Map<string, number> | null> {
  const db = getAdminDb();
  const { data: deal } = await db
    .from("customer_deals")
    .select("id, items, shipped_items, status")
    .eq("id", dealId)
    .maybeSingle();
  if (!deal) return null;
  // Отменённый заказ везти нечего.
  if (deal.status === "cancelled") return new Map();
  return new Map(
    dealRemainingItems(deal.items as any[], deal.shipped_items as any[]).map((r) => [
      r.productId,
      r.remaining,
    ])
  );
}

/**
 * Приводит позиции перевозки к фактическому остатку заказа.
 * Возвращает обновлённую позицию либо null, если везти уже нечего
 * (заказ полностью отгружен / отменён / удалён).
 */
function capTransportItem(
  item: TransportItem,
  remaining: Map<string, number> | null
): TransportItem | null {
  if (!remaining) return null;
  const left = new Map(remaining);
  const items = item.items
    .map((line) => {
      // Своя строка (без товара склада, productId = null) не урезается —
      // везём ровно столько, сколько написал диспетчер.
      const pid = line.productId ? String(line.productId) : "";
      const available = pid ? (left.get(pid) ?? 0) : Number.MAX_SAFE_INTEGER;
      const transportQty = Math.max(0, Math.min(Number(line.transportQty) || 0, available));
      if (pid) left.set(pid, available - transportQty);
      return {
        ...line,
        // «Заказано» показываем как актуальный долг по заказу: то, что уже
        // отпущено вручную, из перевозки уходит.
        orderedQty: available,
        transportQty,
      };
    })
    .filter((line) => line.transportQty > 0);
  const total = items.reduce((s, l) => s + l.transportQty, 0);
  if (total <= 0) return null;
  return { ...item, items };
}

/**
 * Синхронизирует активные перевозки с фактическим состоянием заказа:
 * плановые количества урезаются до реального остатка, а полностью
 * отгруженный (или отменённый) заказ убирается из перевозки.
 */
async function syncDealTransportState(dealId: string): Promise<void> {
  const db = getAdminDb();
  try {
    const { data: rows } = await db
      .from("transports")
      .select("*")
      .in("status", ACTIVE_TRANSPORT_STATUSES);
    const affected = (rows || []).filter((row: any) =>
      (Array.isArray(row.items) ? row.items : []).some(
        (it: any) => String(it?.dealId) === String(dealId)
      )
    );
    if (affected.length === 0) return;

    const remaining = await dealRemainingMap(dealId);

    for (const row of affected) {
      const items = (Array.isArray(row.items) ? row.items : []) as TransportItem[];
      const next: TransportItem[] = [];
      for (const item of items) {
        if (String(item.dealId) !== String(dealId)) {
          next.push(item);
          continue;
        }
        const capped = capTransportItem(item, remaining);
        if (capped) next.push(capped);
      }
      await writeTransportItems(row, next);
    }
  } catch (e) {
    console.error("syncDealTransportState:", e);
  }
}

/** Убрать заказ из всех активных перевозок (отмена/удаление заказа). */
async function removeDealFromActiveTransports(dealId: string): Promise<void> {
  const db = getAdminDb();
  try {
    const { data: rows } = await db
      .from("transports")
      .select("*")
      .in("status", ACTIVE_TRANSPORT_STATUSES);
    for (const row of rows || []) {
      const items = (Array.isArray(row.items) ? row.items : []) as TransportItem[];
      const next = items.filter((it) => String(it.dealId) !== String(dealId));
      if (next.length === items.length) continue;
      await writeTransportItems(row, next);
    }
  } catch (e) {
    console.error("removeDealFromActiveTransports:", e);
  }
}

/**
 * Записывает пересчитанный состав перевозки. Опустевшая перевозка больше
 * не висит в активных: всё, что в ней было, уже отпущено (или отменено),
 * поэтому помечаем её завершённой.
 */
async function writeTransportItems(row: any, items: TransportItem[]): Promise<void> {
  const db = getAdminDb();
  const totalItems = items.reduce(
    (s, it) => s + it.items.reduce((s2, i) => s2 + (Number(i.transportQty) || 0), 0),
    0
  );
  const payload: Record<string, any> = {
    items,
    total_items: totalItems,
    updated_at: new Date().toISOString(),
  };
  if (items.length === 0) {
    payload.status = "completed";
    payload.completed_at = row.completed_at || new Date().toISOString();
  }
  await db.from("transports").update(payload).eq("id", row.id);
}

/**
 * Дотягивает из сделки (customer_deals) контактное лицо и заметку
 * курьеру для позиций перевозки, у которых они не сохранены (старые
 * перевозки, созданные до появления этих полей). Пакетный запрос.
 *
 * Здесь же активные перевозки показываются с актуальными количествами:
 * если товар отпустили вручную в «Заказах», в перевозке остаётся только
 * реальный долг, а закрытые заказы из неё исчезают.
 */
async function enrichTransportItems(transports: Transport[]): Promise<void> {
  const dealIds = [
    ...new Set(
      transports
        .flatMap((t) => t.items.map((i) => (i.dealId ? String(i.dealId) : "")))
        .filter(Boolean)
    ),
  ];
  const hasWpItems = transports.some((t) =>
    t.items.some((i) => !i.dealId && i.wpDocId && i.wpDocKind)
  );
  const hasReceiptItems = transports.some((t) =>
    t.items.some((i) => !i.dealId && !i.wpDocId && i.receiptId)
  );
  if (dealIds.length === 0 && !hasWpItems && !hasReceiptItems) return;
  const db = getAdminDb();
  const dealMap = new Map<string, any>();
  if (dealIds.length > 0) {
    const { data: deals } = await db
      .from("customer_deals")
      .select("id, contact_name, delivery_note, items, shipped_items, status")
      .in("id", dealIds);
    for (const d of deals || []) dealMap.set(String((d as any).id), d);
  }

  // Точки макулатуры: подтягиваем статус документов, чтобы из активных
  // рейсов исчезали ТОЛЬКО отменённые и удалённые приёмы/сдачи.
  //
  // Раньше «живым» считался ещё и документ с needs_transport = true.
  // Из-за этого макулатура таинственно пропадала из путевого листа:
  // достаточно было снять/переставить галочку «забрать нашим транспортом»
  // (или закрыть рейс) — и точка исчезала из уже собранной перевозки,
  // хотя из transports её ничто не удаляло. Теперь снятие с перевозки —
  // это явное действие (removeWpDocFromActiveTransports), а чтение
  // показывает ровно то, что лежит в рейсе.
  const wpAlive = new Map<string, boolean>();
  // true — статусы удалось прочитать, можно фильтровать отменённые.
  // Если запрос не удался, показываем точки как есть: пустой список
  // из-за ошибки не должен «съедать» макулатуру из путевого листа.
  let wpStatusOk = false;
  try {
    const wpIntakeIds = [
      ...new Set(
        transports
          .flatMap((t) =>
            t.items
              .filter((i) => !i.dealId && i.wpDocKind === "intake" && i.wpDocId)
              .map((i) => String(i.wpDocId))
          )
      ),
    ];
    const wpShipmentIds = [
      ...new Set(
        transports
          .flatMap((t) =>
            t.items
              .filter((i) => !i.dealId && i.wpDocKind === "shipment" && i.wpDocId)
              .map((i) => String(i.wpDocId))
          )
      ),
    ];
    if (wpIntakeIds.length > 0) {
      const { data: rows, error } = await db
        .from("wp_intakes")
        .select("id, status, needs_transport")
        .in("id", wpIntakeIds);
      if (error) throw error;
      for (const r of rows || []) {
        wpAlive.set(`intake:${r.id}`, r.status !== "cancelled");
      }
    }
    if (wpShipmentIds.length > 0) {
      const { data: rows, error } = await db
        .from("wp_shipments")
        .select("id, status, needs_transport")
        .in("id", wpShipmentIds);
      if (error) throw error;
      for (const r of rows || []) {
        wpAlive.set(`shipment:${r.id}`, r.status !== "cancelled");
      }
    }
    wpStatusOk = true;
  } catch (e) {
    console.error("enrichTransportItems: wp-статусы недоступны:", e);
  }

  // Поставки («Заберём сами»): документ жив, пока существует, а количества
  // показываем по остатку к приёмке (заказано − уже принято) — приняли
  // часть, и в рейсе остаётся только то, чего ещё нет на складе.
  const receiptIds = [
    ...new Set(
      transports
        .flatMap((t) =>
          t.items
            .filter((i) => !i.dealId && !i.wpDocId && i.receiptId)
            .map((i) => String(i.receiptId))
        )
    ),
  ];
  const receiptMap = new Map<string, any>();
  let receiptStatusOk = false;
  if (receiptIds.length > 0) {
    try {
      const { data: rows, error } = await db
        .from("warehouse_receipts")
        .select("id, status, items, received_items")
        .in("id", receiptIds);
      if (error) throw error;
      for (const r of rows || []) receiptMap.set(String(r.id), r);
      receiptStatusOk = true;
    } catch (e) {
      console.error("enrichTransportItems: поставки недоступны:", e);
    }
  }

  for (const t of transports) {
    // Завершённые и архивные перевозки — исторические документы,
    // их состав не пересчитываем.
    const isActive = t.status === "draft" || t.status === "active";
    const items: TransportItem[] = [];
    for (const i of t.items) {
      const deal = i.dealId ? dealMap.get(String(i.dealId)) : undefined;
      const enriched: TransportItem = {
        ...i,
        contactName: i.contactName ?? deal?.contact_name ?? null,
        deliveryNote: i.deliveryNote ?? deal?.delivery_note ?? null,
      };
      // Точка макулатуры: в активном рейсе скрываем только отменённый
      // (или уже удалённый) документ — иначе в путевом листе висел бы
      // приём, которого больше нет. Помеченный «в перевозку» документ
      // показываем, пока он лежит точкой в рейсе: снятие с перевозки
      // удаляет точку явно, а не «на чтении».
      if (!i.dealId && i.wpDocId && i.wpDocKind) {
        if (isActive && wpStatusOk) {
          const alive = wpAlive.get(`${i.wpDocKind}:${i.wpDocId}`);
          if (alive !== true) continue;
        }
        items.push(enriched);
        continue;
      }
      // Точка поставки: живую показываем, удалённую — нет; количества
      // урезаем по остатку к приёмке (часть уже могли принять).
      if (!i.dealId && i.receiptId) {
        if (isActive && receiptStatusOk) {
          const row = receiptMap.get(String(i.receiptId));
          if (!row) continue;
          const remaining = new Map<string, number>();
          for (const it of Array.isArray(row.items) ? row.items : []) {
            const pid = String(it?.productId || "");
            if (!pid) continue;
            remaining.set(pid, (remaining.get(pid) || 0) + Math.max(0, Number(it?.quantity) || 0));
          }
          for (const r of Array.isArray(row.received_items) ? row.received_items : []) {
            const pid = String(r?.productId || "");
            if (!pid) continue;
            remaining.set(
              pid,
              Math.max(0, (remaining.get(pid) || 0) - Math.max(0, Number(r?.receivedQty) || 0))
            );
          }
          const capped = capTransportItem(enriched, remaining);
          if (capped) items.push(capped);
          continue;
        }
        items.push(enriched);
        continue;
      }
      // Своя точка (без заказа): адрес и груз набраны вручную, урезать
      // нечего — иначе такие точки исчезали из активных перевозок и из
      // путевого листа, ломая порядок маршрута.
      if (!i.dealId) {
        items.push(enriched);
        continue;
      }
      if (!isActive) {
        items.push(enriched);
        continue;
      }
      if (!deal || deal.status === "cancelled") continue;
      const remaining = new Map(
        dealRemainingItems(deal.items, deal.shipped_items).map((r) => [
          r.productId,
          r.remaining,
        ])
      );
      const capped = capTransportItem(enriched, remaining);
      if (capped) items.push(capped);
    }
    t.items = items;
    if (isActive) {
      t.totalItems = items.reduce(
        (s, it) => s + it.items.reduce((s2, i) => s2 + (Number(i.transportQty) || 0), 0),
        0
      );
    }
  }
}

export async function getTransports(opts: { status?: string; limit?: number } = {}): Promise<Transport[]> {
  const db = getAdminDb();
  let q = db.from("transports").select("*").order("created_at", { ascending: false });
  if (opts.status && opts.status !== "all") q = q.eq("status", opts.status);
  q = q.limit(opts.limit || 200);
  const { data, error } = await q;
  if (error) throw error;
  const transports = (data || []).map(mapTransportRow);
  await enrichTransportItems(transports);
  return transports;
}

export async function getTransportById(id: string): Promise<Transport | null> {
  const db = getAdminDb();
  const { data, error } = await db.from("transports").select("*").eq("id", id).maybeSingle();
  if (error || !data) return null;
  const transport = mapTransportRow(data);
  await enrichTransportItems([transport]);
  return transport;
}

/**
 * Оставляет в рейсе только реально загруженный груз.
 *
 * ИСКЛЮЧЕНИЕ — точки макулатуры (ПМ-/СМ-): вес приёма часто неизвестен до
 * взвешивания на площадке, поэтому строка с нулём — не «пустая», а
 * «вес уточним на месте». Раньше такие точки выкидывались при сохранении:
 * макулатура пропадала из только что созданного путевого листа (а если
 * кроме неё в рейсе ничего не было — перевозка не создавалась вовсе).
 */
function onlyLoadedTransportItems(items: TransportItem[]): TransportItem[] {
  return (Array.isArray(items) ? items : [])
    .map((item) => {
      const lines = Array.isArray(item.items) ? item.items : [];
      const loaded = lines.filter((line) => Number(line.transportQty) > 0);
      if (loaded.length > 0) return { ...item, items: loaded };
      if (isWpTransportItem(item) && lines.length > 0) {
        return { ...item, items: [lines[0]] };
      }
      return { ...item, items: [] };
    })
    .filter((item) => {
      if (item.items.length > 0) return true;
      // Своя строка перевозки без груза (адрес/номер вписали руками,
      // груз уточнят позже) — сохраняем: иначе строка исчезала бы
      // после сохранения, хотя диспетчер её только что добавил.
      return isManualTransportItem(item) && hasManualRowContent(item);
    });
}

/** Своя строка перевозки: не привязана ни к заказу, ни к документам. */
function isManualTransportItem(item: {
  dealId?: string | null;
  wpDocId?: string | null;
  receiptId?: string | null;
}): boolean {
  return !item.dealId && !item.wpDocId && !item.receiptId;
}

/**
 * «Пустая строка» перевозки: у своей строки вписан хотя бы адрес, номер
 * документа или контрагент. Такую строку сохраняем и печатаем, даже если
 * груз ещё не указан — в бланке под него оставлено место.
 */
function hasManualRowContent(item: {
  address?: string | null;
  customerName?: string | null;
  docLabel?: string | null;
}): boolean {
  return Boolean(
    (item.address || "").trim() ||
      (item.customerName || "").trim() ||
      (item.docLabel || "").trim()
  );
}

/** Точка привязана к приёму/сдаче макулатуры (wp_intakes / wp_shipments). */
function isWpTransportItem(item: TransportItem): boolean {
  const wpDocId = (item as { wpDocId?: string | null }).wpDocId;
  const wpDocKind = (item as { wpDocKind?: string | null }).wpDocKind;
  return Boolean(wpDocId) && (wpDocKind === "intake" || wpDocKind === "shipment");
}

export async function createTransport(data: {
  date: string;
  plannedDate?: string;
  driverId?: string;
  driverName?: string;
  driverPhone?: string;
  note?: string;
  items: TransportItem[];
}): Promise<{ id: string; number: number }> {
  const db = getAdminDb();
  const loadedItems = onlyLoadedTransportItems(data.items);
  if (loadedItems.length === 0) throw new Error("Добавьте хотя бы одну загруженную позицию");

  const number = await nextNumber("deal"); // Используем тот же счётчик
  const totalItems = loadedItems.reduce((s, it) => s + it.items.reduce((s2, i) => s2 + i.transportQty, 0), 0);

  const { data: result, error } = await db.from("transports").insert({
    number,
    date: data.date,
    planned_date: data.plannedDate || null,
    driver_id: data.driverId || null,
    driver_name: data.driverName || null,
    driver_phone: data.driverPhone || null,
    status: "draft",
    note: data.note || null,
    items: loadedItems,
    total_items: totalItems,
  }).select("id, number").single();
  if (error) throw error;

  revalidateTag("warehouse-deals", { expire: 0 });
  return { id: result.id, number };
}

export async function updateTransport(id: string, data: {
  date?: string;
  plannedDate?: string;
  driverId?: string;
  driverName?: string;
  driverPhone?: string;
  note?: string;
  items?: TransportItem[];
  status?: string;
}): Promise<void> {
  const db = getAdminDb();
  const payload: Record<string, any> = { updated_at: new Date().toISOString() };
  if (data.date !== undefined) payload.date = data.date;
  if (data.plannedDate !== undefined) payload.planned_date = data.plannedDate || null;
  if (data.driverId !== undefined) payload.driver_id = data.driverId || null;
  if (data.driverName !== undefined) payload.driver_name = data.driverName || null;
  if (data.driverPhone !== undefined) payload.driver_phone = data.driverPhone || null;
  if (data.note !== undefined) payload.note = data.note || null;
  if (data.items !== undefined) {
    const loadedItems = onlyLoadedTransportItems(data.items);
    payload.items = loadedItems;
    payload.total_items = loadedItems.reduce(
      (s, it) => s + it.items.reduce((s2, i) => s2 + i.transportQty, 0),
      0
    );
  }
  if (data.status !== undefined) payload.status = data.status;
  const { error } = await db.from("transports").update(payload).eq("id", id);
  if (error) throw error;
  revalidateTag("warehouse-deals", { expire: 0 });
}

/**
 * Фактически принятые количества по поставке — диспетчер может указать
 * их в момент завершения рейса («приняли меньше»). Если не указаны,
 * берём количества из точек перевозки.
 */
export interface ReceiptAcceptanceOverride {
  receiptId: string;
  items: { productId: string; quantity: number }[];
}

/**
 * Сколько фактически везём клиенту по заказу (ЗК).
 *
 * Диспетчер правит числа в точке рейса («Сохранить порядок») или прямо в
 * окне завершения — списываем ровно их, а не весь заказ. Недовезённый
 * остаток остаётся в заказе, и его можно взять следующим рейсом.
 */
export interface DealShipmentOverride {
  dealId: string;
  items: { productId: string; quantity: number }[];
}

/**
 * Завершить перевозку:
 *  • заказы ЗК — отпускаем отгруженные количества (shipped_items). Сколько
 *    везём — из точки рейса, а если диспетчер поправил при завершении
 *    (opts.deals) — оттуда. Заказ закрывается («completed» + «проведена»
 *    заявка на сайте) только когда отгружен полностью: при недогрузе он
 *    остаётся открытым и снова попадает в список доставок с остатком;
 *  • поставки ПО- — принимаем товар на склад с фактическими количествами
 *    (остаток остаётся в поставке как «остаток по приёмке», а сама
 *    поставка — в очереди перевозок);
 *  • макулатура ПМ- — ничего не проводим, только пометки «перевозка
 *    выполнена» и «ожидание взвешивания» (вес, склад и платёж — вручную).
 */
export async function completeTransport(
  id: string,
  opts: {
    receipts?: ReceiptAcceptanceOverride[];
    deals?: DealShipmentOverride[];
  } = {}
): Promise<void> {
  const db = getAdminDb();
  const { data: transport } = await db.from("transports").select("*").eq("id", id).single();
  if (!transport) throw new Error("Перевозка не найдена");
  if (transport.status === "completed" || transport.status === "archived") throw new Error("Перевозка уже завершена");

  const items = (transport.items || []) as TransportItem[];
  const receiptOverrides = new Map(
    (opts.receipts || [])
      .filter((row) => row?.receiptId)
      .map((row) => [String(row.receiptId), row])
  );
  // Сколько реально везём по каждому заказу (правка при завершении рейса).
  const dealOverrides = new Map(
    (opts.deals || [])
      .filter((row) => row?.dealId)
      .map((row) => [
        String(row.dealId),
        new Map(
          (row.items || []).map((line) => [
            String(line.productId),
            Math.max(0, Number(line.quantity) || 0),
          ])
        ),
      ])
  );
  // Фактически отгруженный состав (после урезки по остаткам) сохраняем
  // в документ перевозки, чтобы бланк и архив совпадали со складом.
  const postedItems: TransportItem[] = [];

  // Обновляем shipped_items для каждого заказа
  for (const ti of items) {
    // Своя точка (без заказа учёта): склад не трогаем, но в документ
    // перевозки строку сохраняем — иначе она исчезала из завершённого бланка.
    if (!ti.dealId) {
      const loaded = (ti.items || []).filter((line) => (Number(line.transportQty) || 0) > 0);
      // Точка макулатуры без веса («взвесим на площадке») остаётся в
      // документе даже с нулевой строкой — иначе забор пропадал из
      // завершённого путевого листа и из истории рейса.
      const keepLines =
        loaded.length > 0
          ? loaded
          : isWpTransportItem(ti) && (ti.items || []).length > 0
            ? [(ti.items || [])[0]]
            : [];
      if (keepLines.length > 0) postedItems.push({ ...ti, items: keepLines });
      // «Пустая строка» перевозки: груз так и не вписали, но адрес и номер
      // есть — строку сохраняем, чтобы она осталась в завершённом бланке
      // и в истории рейса (склад такая строка не двигает).
      else if (isManualTransportItem(ti) && hasManualRowContent(ti)) {
        postedItems.push({ ...ti, items: [] });
      }
      // Точка поставки: рейс выполнен — принимаем товар на склад с
      // фактическими количествами (диспетчер мог указать их при
      // завершении). Непринятый остаток остаётся в поставке — его
      // добирают кнопкой «Принять остаток» в разделе «Поставки».
      if (ti.receiptId && !ti.wpDocId) {
        const override = receiptOverrides.get(String(ti.receiptId));
        const requested = (
          override && override.items.length > 0
            ? override.items
            : (ti.items || []).map((line) => ({
                productId: String(line.productId || ""),
                quantity: Number(line.transportQty) || 0,
              }))
        ).filter((line) => line.productId && Number(line.quantity) > 0);
        let fullyReceived = false;
        if (requested.length > 0) {
          try {
            const posted = await postReceipt(
              String(ti.receiptId),
              requested.map((line) => ({
                productId: line.productId,
                quantity: Number(line.quantity) || 0,
              }))
            );
            fullyReceived = posted.fullyReceived;
          } catch (e) {
            console.error("completeTransport: приёмка поставки:", e);
          }
        }
        // Пометку «Заберём сами» снимаем только у полностью принятой
        // поставки. Приняли меньше — поставка остаётся в очереди перевозок
        // с остатком по приёмке (как заказ, отгруженный частично).
        if (fullyReceived) {
          try {
            await db
              .from("warehouse_receipts")
              .update({
                needs_transport: false,
                updated_at: new Date().toISOString(),
              })
              .eq("id", ti.receiptId);
          } catch (e) {
            console.error("completeTransport: снять needs_transport у поставки:", e);
          }
        }
      }
      // Точка макулатуры: рейс выполнен — приём/сдача больше не ждёт
      // перевозки и уходит из очереди «Ожидают формирования».
      // Приём при этом НИЧЕГО не проводит: склад макулатуры и платёж не
      // двигаются, ставим только пометки «перевозка выполнена» (приём
      // уходит из доставок до конца работы с ним) и «приёмка выполнена ·
      // ожидание взвешивания» (снимется, когда впишут вес). Вес
      // макулатурщик вписывает руками, и уже сохранение приёма двигает
      // склад и деньги.
      if (ti.wpDocId && ti.wpDocKind) {
        try {
          const table = ti.wpDocKind === "intake" ? "wp_intakes" : "wp_shipments";
          await db
            .from(table)
            .update({
              needs_transport: false,
              ...(ti.wpDocKind === "intake"
                ? { awaiting_weight: true, transport_done: true }
                : {}),
              updated_at: new Date().toISOString(),
            })
            .eq("id", ti.wpDocId);
        } catch (e) {
          console.error("completeTransport: снять needs_transport:", e);
        }
      }
      continue;
    }
    const { data: deal } = await db
      .from("customer_deals")
      .select("shipped_items, items, status")
      .eq("id", ti.dealId)
      .maybeSingle();
    if (!deal || deal.status === "cancelled") continue;

    const dealItems = (deal.items || []) as StockDocItem[];
    // ★ Списываем не больше остатка: часть заказа могли уже отпустить
    //   вручную в «Заказах» после формирования перевозки.
    const remaining = new Map(
      dealRemainingItems(dealItems, deal.shipped_items as any[]).map((r) => [
        r.productId,
        r.remaining,
      ])
    );
    const shippedMap = shippedQtyMap(deal.shipped_items as any[]);
    const postedLines: TransportItem["items"] = [];
    const override = dealOverrides.get(String(ti.dealId));

    for (const item of ti.items) {
      const pid = item.productId ? String(item.productId) : "";
      // Строка, вписанная руками (без товара склада): на склад не влияет,
      // но в документе перевозки должна остаться — иначе «ручная» строка
      // исчезала из бланка после завершения перевозки.
      if (!pid) {
        const manualQty = Math.max(0, Number(item.transportQty) || 0);
        if (manualQty > 0) postedLines.push({ ...item, transportQty: manualQty });
        continue;
      }
      const available = remaining.get(pid) ?? 0;
      // Сколько везём: число из точки рейса, а если диспетчер поправил его
      // в окне завершения — исправленное. Больше остатка заказа не берём.
      const wanted = override?.has(pid)
        ? override.get(pid)!
        : Number(item.transportQty) || 0;
      const qty = Math.max(0, Math.min(wanted, available));
      if (qty <= 0) continue;
      remaining.set(pid, available - qty);
      shippedMap.set(pid, (shippedMap.get(pid) || 0) + qty);
      postedLines.push({ ...item, transportQty: qty });
    }

    if (postedLines.length > 0) {
      postedItems.push({ ...ti, items: postedLines });
    }

    const names = new Map<string, string>();
    for (const it of dealItems) {
      const pid = String(it.productId || "");
      if (pid && !names.has(pid)) names.set(pid, String(it.name || ""));
    }
    const newShipped = [...orderedQtyMap(dealItems).keys()].map((productId) => ({
      productId,
      name: names.get(productId) || "",
      shippedQty: shippedMap.get(productId) || 0,
    }));

    await applyShippedItemsDelta(
      (Array.isArray(deal.shipped_items) ? deal.shipped_items : []) as {
        productId: string;
        name?: string;
        shippedQty: number;
      }[],
      newShipped
    );

    const updatePayload: any = { shipped_items: newShipped, updated_at: new Date().toISOString() };
    const dealFullyShipped = isDealFullyShipped(dealItems, newShipped);
    if (dealFullyShipped) {
      updatePayload.status = "completed";
      updatePayload.delivery_released_at = new Date().toISOString();
    }
    await db.from("customer_deals").update(updatePayload).eq("id", ti.dealId);
    // ★ Заявка на сайте: полностью отгруженный заказ — «Проведена» (закрыта),
    //   частичная отгрузка — «В работе» (не сбрасывая «Готов к выдаче»).
    await syncWebsiteOrderFromDeal(
      String(ti.dealId),
      dealFullyShipped ? "completed" : "in_progress",
      null,
      dealFullyShipped ? undefined : { fromStatuses: ["new", "in_progress"] }
    );
  }

  await db.from("transports").update({
    status: "completed",
    items: postedItems,
    total_items: postedItems.reduce(
      (s, it) => s + it.items.reduce((s2, i) => s2 + i.transportQty, 0),
      0
    ),
    completed_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }).eq("id", id);

  revalidateTag("warehouse-deals", { expire: 0 });
  revalidateTag("products", { expire: 0 });
  revalidateTag("deliveries", { expire: 0 });
}

/** Удалить перевозку (только draft/active) */
export async function deleteTransport(id: string): Promise<void> {
  const db = getAdminDb();
  const { data: transport } = await db.from("transports").select("status").eq("id", id).maybeSingle();
  if (!transport) throw new Error("Перевозка не найдена");
  if (transport.status === "completed") throw new Error("Нельзя удалить завершённую перевозку");
  await db.from("transports").delete().eq("id", id);
  revalidateTag("warehouse-deals", { expire: 0 });
}

/** Архивировать перевозку */
export async function archiveTransport(id: string): Promise<void> {
  const db = getAdminDb();
  await db.from("transports").update({ status: "archived", updated_at: new Date().toISOString() }).eq("id", id);
  revalidateTag("warehouse-deals", { expire: 0 });
}
