// =========================================================
// FILE: src/app/[adminPath]/warehouse/page.tsx
// Учёт: Склад (остатки + поступления), Заказы, Банк
// =========================================================

import { notFound } from "next/navigation";
import {
  getWarehouseStock,
  getReceipts,
  getReceiptById,
  getDeals,
  getPayments,
  getAccountTransfers,
  getEmployees,
  getSalaries,
  getCounterparties,
  getTransports,
  getCashCollections,
  getConsignmentManualSales,
} from "@/lib/warehouse";
import {
  buildReceiptTransportQueue,
  dealNeedsDelivery,
  getPriceTierDiscounts,
  receiptTakenIdsFromTransports,
} from "@/lib/warehouse-shared";
import { getWpIntakes, getWpProducts, getWpShipments } from "@/lib/wastepaper-account";
import {
  buildWpTypeLabels,
  buildWpTransportQueue,
  wpTakenKeysFromTransports,
} from "@/lib/wastepaper-account-shared";
import { WarehouseManager } from "@/components/admin/WarehouseManager";
import { WarehouseRealtime } from "@/components/admin/WarehouseRealtime";
import { getAdminDb } from "@/lib/supabase";
import { getSettings } from "@/lib/supabase-queries";
import {
  HIDDEN_MONEY_ACCOUNTS_KEY,
  parseHiddenMoneyAccounts,
} from "@/lib/money-accounts-shared";
import { verifySession } from "@/lib/auth";
import { getMoneyAdjustments } from "@/lib/money-accounts";
import { redactMoneyAdjustments } from "@/lib/money-accounts-shared";
import { getPurchasePlans } from "@/lib/purchase-plans";
import { getWarehouseAssemblies } from "@/lib/warehouse-assembly-store";
import type { PickerProduct } from "@/components/admin/ProductPicker";
import type {
  CounterpartyDocument,
  CounterpartyOption,
} from "@/components/admin/WarehouseCounterparties";
import { ADMIN_PATH } from "@/lib/admin-path";


export const dynamic = "force-dynamic";

function toIso(raw: any): string | null {
  if (!raw) return null;
  if (typeof raw?.toDate === "function") return raw.toDate().toISOString();
  if (raw._seconds != null) return new Date(raw._seconds * 1000).toISOString();
  if (raw.seconds != null) return new Date(raw.seconds * 1000).toISOString();
  if (typeof raw === "string") return raw;
  return null;
}

async function getClientsForWarehouse() {
  const db = getAdminDb();
  const [usersRes, ordersRes] = await Promise.all([
    db.from("users").select("*").order("created_at", { ascending: false }).limit(200),
    db.from("orders").select("*").order("created_at", { ascending: false }).limit(500),
  ]);
  const orders = (ordersRes.data || []).map((d: any) => ({
    id: d.id,
    userId: d.user_id ?? null,
    customerPhoneDigits: d.customer_phone_digits ?? null,
    customerName: d.customer_name ?? null,
    customerPhone: d.customer_phone ?? null,
    type: d.type ?? "inquiry",
    status: d.status ?? "new",
    totalSum: d.total_sum ?? null,
    productInfo: d.product_info ?? null,
    items: d.items ?? null,
    createdAt: toIso(d.created_at),
  }));
  return (usersRes.data || []).map((d: any) => {
    const uid = d.id;
    const userOrders = orders.filter(
      (o: any) => o.userId === uid || (d.phone_digits && o.customerPhoneDigits === d.phone_digits)
    );
    return {
      id: uid,
      name: d.name ?? null,
      phone: d.phone ?? null,
      email: d.email ?? null,
      customerType: d.customer_type ?? "individual",
      companyName: d.company_name ?? null,
      inn: d.inn ?? null,
      createdAt: toIso(d.created_at),
      ordersCount: userOrders.length,
      completedCount: userOrders.filter((o: any) => o.status === "completed").length,
      totalSpent: userOrders.filter((o: any) => o.status === "completed").reduce((s: number, o: any) => s + (o.totalSum || 0), 0),
      lastOrderAt: userOrders[0]?.createdAt ?? null,
      orders: userOrders,
    };
  });
}

export default async function AdminWarehousePage({
  params,
  searchParams,
}: {
  params: Promise<{ adminPath: string }>;
  searchParams: Promise<{
    tab?: string;
    sub?: string;
    product?: string;
    receipt?: string;
    assembly?: string;
    deal?: string;
    payment?: string;
    transport?: string;
    action?: string;
  }>;
}) {
  const { adminPath } = await params;
  if (adminPath !== ADMIN_PATH) notFound();

  const sp = await searchParams;
  const session = await verifySession();
  // Прямые правки счетов владельцем. Остальным ролям уходит урезанная
  // версия (без комментария и автора) — иначе балансы разошлись бы.
  const moneyAdjustments = redactMoneyAdjustments(
    await getMoneyAdjustments().catch(() => []),
    session?.role ?? null
  );
  // Вкладки «Планы поставок», «Закупки» и «План» убраны из интерфейса
  // (2026-11-24). Старые ссылки на них (и на ещё более старые
  // `tab=suppliers` / `tab=forecast`) открываем «Склад» — иначе страница
  // осталась бы пустой: вкладки в интерфейсе больше нет.
  const REMOVED_TABS = ["plans", "purchases", "plan", "suppliers", "forecast"];
  const WAREHOUSE_TABS = [
    "stock",
    "assembly",
    "receipts",
    "deals",
    "deliveries",
    "bank",
    "salaries",
    "counterparties",
    "clients",
    "reports",
  ];
  const requestedTab = String(sp.tab || "stock");
  const initialTab: any = REMOVED_TABS.includes(requestedTab)
    ? "stock"
    : WAREHOUSE_TABS.includes(requestedTab)
      ? requestedTab
      : "stock";
  const initialSub: any = sp.sub || "stock";

  // Экономия квоты Firestore: вкладки учёта грузятся лениво по URL.
  // Раньше при открытии «Склад» читались сразу поставки, заказы, банк,
  // зарплаты, клиенты и контрагенты. Теперь каждая верхняя вкладка тянет
  // только необходимые ей коллекции.
  const needStock = ["stock", "assembly", "deals", "supplies", "receipts", "deliveries", "reports"].includes(initialTab) || !!sp.product;
  const needAssemblies = initialTab === "assembly" || initialTab === "stock" || !!sp.assembly;
  // На вкладке заказов поступления нужны для пометки «в поставке»: связь
  // хранится на приходном ордере в linked_deal_ids.
  // На вкладке «Доставки» перевозки строятся в том числе по поставкам
  // «Заберём сами» — нужны сами приходные ордера (остаток по приёмке).
  const needReceipts = ["supplies", "receipts", "deals", "bank", "counterparties", "reports", "deliveries"].includes(initialTab) || !!sp.receipt;
  // Ручные продажи реестра «Товар на реализации» (лёгкий запрос).
  const needConsignmentManual = needReceipts;
  // "receipts" обязателен: на вкладке «Поставки» работает реестр
  // «Товар на реализации», который считает продажи по заказам учёта.
  // Без заказов реестр всегда показывал нули.
  const needDeals = ["deals", "bank", "counterparties", "supplies", "receipts", "deliveries", "reports"].includes(initialTab) || !!sp.deal;
  // Платежи нужны и на актуальной вкладке `receipts`: по ним карточки
  // активных и архивных поступлений получают пометки «Оплачен/Оплачено».
  // Старый ключ `supplies` оставляем для совместимости со ссылками.
  const needPayments =
    ["bank", "deals", "supplies", "receipts", "reports"].includes(initialTab) ||
    !!sp.payment ||
    !!sp.receipt;
  const needAccountTransfers = initialTab === "bank" || initialTab === "reports";
  const needEmployees = initialTab === "salaries" || initialTab === "deliveries";
  const needSalaries = initialTab === "salaries" || initialTab === "bank" || initialTab === "reports";
  // Простые планы поставок больше не тянут тяжёлые прайсы/контрагентов.
  const needCounterparties = ["counterparties", "supplies", "deals", "receipts", "bank"].includes(initialTab);
  const needClients = initialTab === "counterparties";
  const needTransports =
    initialTab === "deliveries" || initialTab === "reports" || !!sp.transport;
  const needCashCollections = initialTab === "bank" || initialTab === "reports";

  const [
    stock,
    loadedReceipts,
    deals,
    payments,
    accountTransfers,
    employees,
    salaries,
    counterpartyRows,
    focusedReceipt,
    clients,
    transportsData,
    cashCollections,
    consignmentManual,
    purchasePlans,
    assemblies,
    wpIntakes,
    wpShipments,
    wpProducts,
  ] = await Promise.all([
    needStock ? getWarehouseStock() : Promise.resolve([]),
    needReceipts ? getReceipts() : Promise.resolve([]),
    needDeals ? getDeals() : Promise.resolve([]),
    needPayments ? getPayments() : Promise.resolve([]),
    needAccountTransfers ? getAccountTransfers() : Promise.resolve([]),
    needEmployees ? getEmployees() : Promise.resolve([]),
    needSalaries ? getSalaries() : Promise.resolve([]),
    needCounterparties ? getCounterparties({ includeSupplierPrices: initialTab === "receipts" || initialTab === "deals" || initialTab === "bank" }) : Promise.resolve([]),
    sp.receipt ? getReceiptById(sp.receipt) : Promise.resolve(null),
    needClients ? getClientsForWarehouse() : Promise.resolve([]),
    needTransports
      ? getTransports({ limit: initialTab === "reports" ? 1000 : 200 })
      : Promise.resolve([]),
    needCashCollections ? getCashCollections() : Promise.resolve([]),
    needConsignmentManual ? getConsignmentManualSales() : Promise.resolve([]),
    initialTab === "purchases" ? getPurchasePlans() : Promise.resolve([]),
    needAssemblies ? getWarehouseAssemblies().catch(() => []) : Promise.resolve([]),
    // Очередь макулатуры для тех же рейсов — только вкладке перевозок.
    needTransports ? getWpIntakes(500).catch(() => []) : Promise.resolve([]),
    needTransports ? getWpShipments(300).catch(() => []) : Promise.resolve([]),
    needTransports ? getWpProducts().catch(() => []) : Promise.resolve([]),
  ]);

  const receipts =
    focusedReceipt &&
    !loadedReceipts.some((receipt) => receipt.id === focusedReceipt.id)
      ? [focusedReceipt, ...loadedReceipts]
      : loadedReceipts;

  const pickerProducts: PickerProduct[] = stock.map((p) => ({
    id: p.id,
    name: p.name,
    sku: p.sku,
    price: p.price,
    priceWholesale: p.priceWholesale,
    purchasePrice: p.purchasePrice ?? null,
    stockQty: p.stockQty,
    isCuttable: (p as any).isCuttable ?? false,
    cutMetersPerRoll: (p as any).cutMetersPerRoll ?? null,
    cutPricePerMeter: (p as any).cutPricePerMeter ?? null,
    cutUnitName: (p as any).cutUnitName || 'м',
    // Услуга: в пикере помечена, склад по ней не двигается.
    isService: (p as any).isService === true,
  }));

  const counterpartyOptions: CounterpartyOption[] = counterpartyRows.map(
    (item) => ({
      id: item.id,
      name: item.name,
      roles: item.roles,
      supplierPrices: item.supplierPrices ?? {},
      phone: item.phone ?? null,
      email: item.email ?? null,
      inn: item.inn ?? null,
      kpp: item.kpp ?? null,
      ogrn: item.ogrn ?? null,
      fullName: item.fullName ?? null,
      shortName: item.shortName ?? null,
      legalAddress: item.legalAddress ?? null,
      taxSystem: item.taxSystem ?? null,
      bankAccount: item.bankAccount ?? null,
      bankName: item.bankName ?? null,
      bankCity: item.bankCity ?? null,
      bik: item.bik ?? null,
      correspondentAccount: item.correspondentAccount ?? null,
      address: item.address ?? null,
      contactName: item.contactName ?? null,
      comment: item.comment ?? null,
      // Без priceTier/isCash карточка контрагента их не видела и молча
      // сбрасывала в значения по умолчанию при каждом сохранении.
      priceTier: item.priceTier ?? "regular",
      isCash: item.isCash ?? false,
    })
  );

  const counterpartyDocuments: Record<string, CounterpartyDocument[]> = {};
  const normalizeName = (value: string) =>
    value
      .trim()
      .toLocaleLowerCase("ru-RU")
      .replace(/[«»"']/g, "")
      .replace(/\s+/g, " ");

  const dealStatusLabel: Record<string, string> = {
    new: "Новый",
    completed: "Отпущен",
    cancelled: "Отменён",
  };

  for (const item of counterpartyRows) {
    counterpartyDocuments[item.id] = [
      ...deals
        .filter(
          (deal) =>
            deal.counterpartyId === item.id ||
            normalizeName(deal.customerName) === item.normalizedName
        )
        .map((deal) => ({
          id: deal.id,
          kind: "deal" as const,
          number: deal.number,
          date: deal.date,
          total: deal.total,
          status: dealStatusLabel[deal.status] || deal.status,
          itemCount: deal.items.length,
        })),
      ...receipts
        .filter(
          (receipt) =>
            receipt.counterpartyId === item.id ||
            normalizeName(receipt.supplier) === item.normalizedName
        )
        .map((receipt) => ({
          id: receipt.id,
          kind: "receipt" as const,
          number: receipt.number,
          date: receipt.date,
          total: receipt.total,
          status: null,
          itemCount: receipt.items.length,
        })),
    ].sort((a, b) => b.date.localeCompare(a.date));
  }

  // Подготовка данных для перевозок
  const activeTransportDealIds = new Set(
    (transportsData || [])
      .filter((t: any) => t.status === "draft" || t.status === "active")
      .flatMap((t: any) => (t.items || []).map((it: any) => it.dealId))
  );

  const pendingDeals = deals
    // Полностью отпущенные и отменённые заказы в доставке не нужны:
    // везти нечего. Частично отгруженные остаются — их надо довезти.
    .filter((d) => dealNeedsDelivery(d) && !activeTransportDealIds.has(d.id))
    .map((d) => ({
      id: d.id,
      number: d.number,
      customerName: d.customerName || "Без имени",
      contactName: d.contactName ?? null,
      customerPhone: d.customerPhone ?? d.phone ?? null,
      deliveryAddress: d.deliveryAddress ?? d.address ?? null,
      deliveryNote: d.deliveryNote ?? null,
      deliveryType: d.deliveryType ?? null,
      deliveryCost: d.deliveryCost ?? null,
      items: (d.items || []).map((it: any) => ({ productId: it.productId, name: it.name, quantity: it.quantity })),
      totalSum: d.total ?? null,
      shippedItems: Array.isArray(d.shippedItems) ? d.shippedItems : [],
      deliveryItems: Array.isArray(d.deliveryItems) ? d.deliveryItems : [],
    }));

  const drivers = employees.map((e) => ({ id: e.id, name: e.name, phone: e.phone ?? null }));

  // Приёмы/сдачи с пометкой «в перевозку», ещё не взятые в активный рейс, —
  // очередь того же конструктора рейса на вкладке «Доставки».
  const wpTypeLabels = buildWpTypeLabels(wpProducts);
  const pendingWpDocs = buildWpTransportQueue({
    intakes: wpIntakes,
    shipments: wpShipments,
    takenKeys: wpTakenKeysFromTransports(transportsData),
    typeLabels: wpTypeLabels,
  });

  // Поставки «Заберём сами» — та же очередь рейса: забор товара у поставщика
  // с приёмкой на склад при завершении перевозки.
  const pendingReceipts = buildReceiptTransportQueue({
    receipts,
    takenIds: receiptTakenIdsFromTransports(transportsData),
  });

  // Настройки нужны всегда: от них зависят скрытые денежные счета и
  // вкладки банка (например, скрытая карта ЮМ).
  const settings = await getSettings().catch(() => ({} as Record<string, string>));
  const hiddenMoneyAccounts = parseHiddenMoneyAccounts(
    settings[HIDDEN_MONEY_ACCOUNTS_KEY]
  );
  const deliveryPriceRaw = Number(settings.delivery_price);
  const freeThresholdRaw = Number(settings.free_delivery_threshold);
  const deliveryPrice =
    Number.isFinite(deliveryPriceRaw) && deliveryPriceRaw >= 0
      ? deliveryPriceRaw
      : 800;
  const freeDeliveryThreshold =
    Number.isFinite(freeThresholdRaw) && freeThresholdRaw >= 0
      ? freeThresholdRaw
      : 30000;
  const tierDiscounts = getPriceTierDiscounts(settings);

  return (
    <div>
      <WarehouseRealtime />
      <WarehouseManager
      adminPath={ADMIN_PATH}
      initialTab={initialTab}
      initialSub={initialSub}
      quickAction={sp.action || null}
      focusDealId={sp.deal || null}
      focusReceiptId={sp.receipt || null}
      focusProductId={sp.product || null}
      focusPaymentId={sp.payment || null}
      focusTransportId={sp.transport || null}
      stock={stock}
      receipts={receipts}
      deals={deals}
      payments={payments}
      accountTransfers={accountTransfers}
      moneyAdjustments={moneyAdjustments}
      employees={employees}
      salaries={salaries}
      counterpartyRows={counterpartyRows}
      pickerProducts={pickerProducts}
      counterpartyOptions={counterpartyOptions}
      counterpartyDocuments={counterpartyDocuments}
      clients={clients}
      deliveryPrice={deliveryPrice}
      freeDeliveryThreshold={freeDeliveryThreshold}
      transports={transportsData}
      pendingDeals={pendingDeals}
      pendingWpDocs={pendingWpDocs}
      pendingReceipts={pendingReceipts}
      drivers={drivers}
      cashCollections={cashCollections}
      consignmentManual={consignmentManual}
      purchasePlans={purchasePlans}
      assemblies={assemblies}
      companyPhone={settings.phone || undefined}
      companyAddress={settings.address || undefined}
      tierDiscounts={tierDiscounts}
      hiddenMoneyAccounts={hiddenMoneyAccounts}
    />
    </div>
  );
}
