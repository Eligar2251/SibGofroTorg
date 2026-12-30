// =========================================================
// FILE: src/lib/rent-invoice-document.ts
// Печатный бланк «Счёт на оплату» для модуля аренды (аренда и ЭЭ).
//
// Документ собирается АВТОМАТИЧЕСКИ из уже введённых данных:
//   • поставщик/получатель — организация, на чей счёт приходят деньги
//     (accountOrg: БАУ/ИП Пакин, у СИТ деньги идут на БАУ);
//   • покупатель/грузополучатель — арендатор (контрагент) из карточки;
//   • строки — начисление rent_invoices (+ показания счётчика для ЭЭ).
// Макет бланка (RentInvoiceDocument.tsx) — точная копия прежней
// мини-программы; здесь только данные, форматирование и расчёты.
// =========================================================

import {
  electricityPeriodMonthKey,
  isElectricityInvoice,
  normalizeElectricityPeriod,
  rentMonthLabel,
  roundMoney2,
  stripElectricityTag,
  type RentInvoice,
  type RentInvoiceVat,
  type RentMeterReading,
  type RentOrg,
  type RentTenant,
} from "./rent-shared";

// ── Типы документа ───────────────────────────────────────

export interface RentInvoiceDocParty {
  name: string;
  inn: string;
  kpp: string;
  addr: string;
}

export type RentInvoiceDocPartyKey = "supplier" | "shipper" | "buyer" | "consignee";

export const RENT_INVOICE_DOC_ROLES: { key: RentInvoiceDocPartyKey; title: string }[] = [
  { key: "supplier", title: "Поставщик" },
  { key: "shipper", title: "Грузоотправитель" },
  { key: "buyer", title: "Покупатель" },
  { key: "consignee", title: "Грузополучатель" },
];

export interface RentInvoiceDocBank {
  bankName: string;
  bik: string;
  bankAcc: string;
  recName: string;
  recInn: string;
  recKpp: string;
  recAcc: string;
}

export interface RentInvoiceDocItem {
  art: string;
  name: string;
  unit: string;
  qty: number;
  price: number;
}

export interface RentInvoiceDocumentData {
  /** Человекочитаемый номер счёта: ЭЭ-287 / АР-287. */
  code: string;
  kind: "rent" | "electricity";
  dateIso: string;
  bank: RentInvoiceDocBank;
  parties: Record<RentInvoiceDocPartyKey, RentInvoiceDocParty>;
  items: RentInvoiceDocItem[];
  vat: RentInvoiceVat;
  resp: string;
  /** Краткое имя контрагента (арендатора) — для имени файла. */
  tenantName: string;
  periodStart: string;
  periodEnd: string;
}

// ── Форматирование ───────────────────────────────────────

export function rentInvoiceDocCode(invoice: Pick<RentInvoice, "number" | "comment" | "kind">): string {
  return `${isElectricityInvoice(invoice) ? "ЭЭ" : "АР"}-${invoice.number}`;
}

export function rentInvoiceMoney(n: number): string {
  return (Number.isFinite(n) ? n : 0).toLocaleString("ru-RU", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function rentInvoiceQty(n: number): string {
  return Number(n || 0).toLocaleString("ru-RU", { maximumFractionDigits: 3 });
}

const MONTHS_GENITIVE = [
  "января", "февраля", "марта", "апреля", "мая", "июня",
  "июля", "августа", "сентября", "октября", "ноября", "декабря",
];

/** 2026-11-05 → «5 ноября 2026 г.» */
export function rentInvoiceDateWords(iso: string | null | undefined): string {
  if (!iso) return "";
  const [y, m, d] = String(iso).slice(0, 10).split("-").map(Number);
  if (!y || !m || !d || m < 1 || m > 12) return "";
  return `${d} ${MONTHS_GENITIVE[m - 1]} ${y} г.`;
}

export function rentInvoicePartyText(p: RentInvoiceDocParty): string {
  return [
    p.name,
    p.inn ? `ИНН ${p.inn}` : "",
    p.kpp ? `КПП ${p.kpp}` : "",
    p.addr,
  ]
    .filter(Boolean)
    .join(", ");
}

/** Итоги документа по строкам (как в мини-программе). */
export function rentInvoiceDocTotals(doc: Pick<RentInvoiceDocumentData, "items" | "vat">): {
  total: number;
  vatSum: number;
  rate: number;
  itemSums: number[];
} {
  const itemSums = doc.items.map((it) => roundMoney2((Number(it.qty) || 0) * (Number(it.price) || 0)));
  const total = roundMoney2(itemSums.reduce((a, b) => a + b, 0));
  const rate = doc.vat === "none" ? 0 : Number(doc.vat) || 0;
  const vatSum = rate ? roundMoney2((total * rate) / (100 + rate)) : 0;
  return { total, vatSum, rate, itemSums };
}

// ── Сумма прописью ───────────────────────────────────────

const ONES_M = ["", "один", "два", "три", "четыре", "пять", "шесть", "семь", "восемь", "девять"];
const ONES_F = ["", "одна", "две", "три", "четыре", "пять", "шесть", "семь", "восемь", "девять"];
const TEENS = ["десять", "одиннадцать", "двенадцать", "тринадцать", "четырнадцать", "пятнадцать", "шестнадцать", "семнадцать", "восемнадцать", "девятнадцать"];
const TENS = ["", "", "двадцать", "тридцать", "сорок", "пятьдесят", "шестьдесят", "семьдесят", "восемьдесят", "девяносто"];
const HUNDS = ["", "сто", "двести", "триста", "четыреста", "пятьсот", "шестьсот", "семьсот", "восемьсот", "девятьсот"];
const SCALES: { f: [string, string, string] | null; fem: boolean }[] = [
  { f: null, fem: false },
  { f: ["тысяча", "тысячи", "тысяч"], fem: true },
  { f: ["миллион", "миллиона", "миллионов"], fem: false },
  { f: ["миллиард", "миллиарда", "миллиардов"], fem: false },
];

function pluralForm(n: number, f: [string, string, string]): string {
  const n100 = Math.abs(n) % 100;
  const n10 = n100 % 10;
  if (n100 > 10 && n100 < 20) return f[2];
  if (n10 > 1 && n10 < 5) return f[1];
  if (n10 === 1) return f[0];
  return f[2];
}

function triadWords(n: number, fem: boolean): string {
  const h = Math.floor(n / 100);
  const t = Math.floor(n / 10) % 10;
  const u = n % 10;
  const w: string[] = [];
  if (h) w.push(HUNDS[h]);
  if (t === 1) {
    w.push(TEENS[u]);
  } else {
    if (t) w.push(TENS[t]);
    if (u) w.push(fem ? ONES_F[u] : ONES_M[u]);
  }
  return w.join(" ");
}

/** 1234567 → «один миллион двести тридцать четыре тысячи пятьсот шестьдесят семь». */
export function rentInvoiceNumberToWords(n: number): string {
  const value = Math.floor(Math.abs(Number(n) || 0));
  if (value === 0) return "ноль";
  const out: string[] = [];
  for (let s = SCALES.length - 1; s >= 0; s--) {
    const c = Math.floor(value / Math.pow(1000, s)) % 1000;
    if (!c) continue;
    out.push(triadWords(c, SCALES[s].fem));
    const scale = SCALES[s].f;
    if (scale) out.push(pluralForm(c, scale));
  }
  return out.join(" ");
}

/** 1224 → «Одна тысяча двести двадцать четыре рубля 00 копеек». */
export function rentInvoiceSumToWords(total: number): string {
  const cents = Math.round((Number(total) || 0) * 100);
  const rub = Math.floor(cents / 100);
  const kop = cents % 100;
  let w = rentInvoiceNumberToWords(rub);
  w = w.charAt(0).toUpperCase() + w.slice(1);
  return `${w} ${pluralForm(rub, ["рубль", "рубля", "рублей"])} ${String(kop).padStart(2, "0")} ${pluralForm(kop, ["копейка", "копейки", "копеек"])}`;
}

// ── Сборка документа из карточек ─────────────────────────

function partyFromOrg(org: RentOrg | undefined | null): RentInvoiceDocParty {
  if (!org) return { name: "", inn: "", kpp: "", addr: "" };
  return {
    name: org.legalName || org.name || "",
    inn: org.inn || "",
    kpp: org.kpp || "",
    addr: org.address || "",
  };
}

function partyFromTenant(tenant: RentTenant | undefined | null): RentInvoiceDocParty {
  if (!tenant) return { name: "", inn: "", kpp: "", addr: "" };
  return {
    name: tenant.legalName || tenant.name || "",
    inn: tenant.inn || "",
    kpp: tenant.kpp || "",
    addr: tenant.address || "",
  };
}

function findReadingForInvoice(
  invoice: RentInvoice,
  readings?: RentMeterReading[]
): RentMeterReading | null {
  if (!readings || readings.length === 0) return null;
  const byInvoice = readings.find((r) => r.invoiceId === invoice.id);
  if (byInvoice) return byInvoice;
  const period = normalizeElectricityPeriod(invoice.periodStart);
  return (
    readings.find(
      (r) => r.tenantId === invoice.tenantId && normalizeElectricityPeriod(r.period) === period
    ) || null
  );
}

const MONTHS_NOMINATIVE = [
  "январь", "февраль", "март", "апрель", "май", "июнь",
  "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь",
];

/** «за ноябрь 2026 г.» — месяц в именительном падеже после «за». */
function monthYearNominative(iso: string): string {
  const [y, m] = String(iso).slice(0, 7).split("-").map(Number);
  if (!y || !m || m < 1 || m > 12) return "";
  return `${MONTHS_NOMINATIVE[m - 1]} ${y} г.`;
}

function monthsSpan(periodStart: string, periodEnd: string): number {
  const [sy, sm] = periodStart.split("-").map(Number);
  const [ey, em] = periodEnd.split("-").map(Number);
  if (!sy || !sm || !ey || !em) return 1;
  return Math.max(1, (ey - sy) * 12 + (em - sm) + 1);
}

function buildItems(opts: {
  invoice: RentInvoice;
  tenant: RentTenant | null | undefined;
  reading: RentMeterReading | null;
}): RentInvoiceDocItem[] {
  const { invoice, tenant, reading } = opts;
  const amount = roundMoney2(Number(invoice.amount) || 0);

  if (isElectricityInvoice(invoice)) {
    const monthKey = electricityPeriodMonthKey(invoice.periodStart);
    const monthLabel = monthYearNominative(monthKey);
    // Если показания сходятся с суммой счёта копейка в копейку — строка
    // разворачивается по показаниям: расход × тариф.
    if (
      reading &&
      reading.readingStart != null &&
      reading.readingEnd != null &&
      reading.consumption > 0 &&
      Math.abs(roundMoney2(reading.consumption * reading.tariff) - amount) < 0.005
    ) {
      const range = ` (${rentInvoiceQty(reading.readingStart)} → ${rentInvoiceQty(reading.readingEnd)} кВт⋅ч)`;
      return [
        {
          art: "",
          name: `Электроэнергия за ${monthLabel}${range}`,
          unit: "кВт⋅ч",
          qty: reading.consumption,
          price: reading.tariff,
        },
      ];
    }
    const fromComment = stripElectricityTag(invoice.comment).trim();
    const name = /^электроэнергия\b/i.test(fromComment)
      ? fromComment
      : `Электроэнергия за ${monthLabel}`;
    return [{ art: "", name, unit: "услуга", qty: 1, price: amount }];
  }

  // Аренда
  const span = monthsSpan(invoice.periodStart, invoice.periodEnd);
  const officePart = tenant?.office ? ` (${tenant.office})` : "";
  const name =
    span === 1
      ? `Аренда${officePart} за ${monthYearNominative(invoice.periodStart)}`
      : `Аренда${officePart} за период с ${rentInvoiceDateWords(invoice.periodStart)} по ${rentInvoiceDateWords(invoice.periodEnd)}`;
  return [
    {
      art: "",
      name,
      unit: span === 1 ? "мес" : "услуга",
      qty: 1,
      price: amount,
    },
  ];
}

/**
 * Собирает бланк счёта из начисления, карточки арендатора и карточки
 * организации-получателя. `supplierOrg` — организация, на чей расчётный
 * счёт приходят деньги (invoice.accountOrgId).
 */
export function buildRentInvoiceDocument(opts: {
  invoice: RentInvoice;
  tenant?: RentTenant | null;
  supplierOrg?: RentOrg | null;
  readings?: RentMeterReading[];
}): RentInvoiceDocumentData {
  const { invoice, tenant, supplierOrg } = opts;
  const supplier = partyFromOrg(supplierOrg);
  const buyer = partyFromTenant(tenant);
  const reading = isElectricityInvoice(invoice)
    ? findReadingForInvoice(invoice, opts.readings)
    : null;

  return {
    code: rentInvoiceDocCode(invoice),
    kind: isElectricityInvoice(invoice) ? "electricity" : "rent",
    dateIso: invoice.issueDate || "",
    bank: {
      bankName: supplierOrg?.bankName || "",
      bik: supplierOrg?.bik || "",
      bankAcc: supplierOrg?.correspondentAccount || "",
      recName: supplierOrg?.legalName || supplierOrg?.name || "",
      recInn: supplierOrg?.inn || "",
      recKpp: supplierOrg?.kpp || "",
      recAcc: supplierOrg?.bankAccount || "",
    },
    parties: {
      supplier,
      // Как в исходной мини-программе: грузоотправитель = поставщик.
      shipper: { ...supplier },
      buyer,
      // Грузополучатель по умолчанию тот же контрагент; адрес при
      // необходимости правится в окне предпросмотра перед скачиванием.
      consignee: { ...buyer },
    },
    items: buildItems({ invoice, tenant, reading }),
    vat: supplierOrg?.invoiceVat || "none",
    resp: supplierOrg?.invoiceResp || "",
    tenantName: tenant?.name || "",
    periodStart: invoice.periodStart || "",
    periodEnd: invoice.periodEnd || "",
  };
}

// ── Подсказки о незаполненных реквизитах ─────────────────

export function collectRentInvoiceDocWarnings(opts: {
  tenant?: RentTenant | null;
  supplierOrg?: RentOrg | null;
}): string[] {
  const warnings: string[] = [];
  const { tenant, supplierOrg } = opts;
  if (!tenant) {
    warnings.push("не найден арендатор");
  } else {
    if (!tenant.legalName?.trim()) warnings.push("у арендатора не заполнено полное наименование");
    if (!tenant.inn?.trim()) warnings.push("у арендатора не заполнен ИНН");
    if (!tenant.kpp?.trim()) warnings.push("у арендатора не заполнен КПП");
    if (!tenant.address?.trim()) warnings.push("у арендатора не заполнен юридический адрес");
  }
  if (!supplierOrg) {
    warnings.push("не найдены реквизиты организации-получателя");
  } else {
    if (!supplierOrg.legalName?.trim() && !supplierOrg.name?.trim())
      warnings.push("у организации-получателя не заполнено наименование");
    if (!supplierOrg.inn?.trim()) warnings.push("у организации-получателя не заполнен ИНН");
    if (!supplierOrg.kpp?.trim()) warnings.push("у организации-получателя не заполнен КПП");
    if (!supplierOrg.address?.trim()) warnings.push("у организации-получателя не заполнен адрес");
    if (!supplierOrg.bankName?.trim() || !supplierOrg.bik?.trim())
      warnings.push("у организации-получателя не заполнены банк/БИК");
    if (!supplierOrg.bankAccount?.trim())
      warnings.push("у организации-получателя не заполнен расчётный счёт");
    if (!supplierOrg.correspondentAccount?.trim())
      warnings.push("у организации-получателя не заполнен корр. счёт банка");
  }
  return warnings;
}

// ── Имя загружаемого файла ───────────────────────────────

function sanitizeFilePart(s: string): string {
  return s
    .replace(/[\\/:*?"<>|«»“”„]/g, "")
    .replace(/\s+/g, " ")
    .replace(/[. ]+$/g, "")
    .trim();
}

/**
 * Имя PDF: «Счет_ЭЭ-287_ООО НООСФЕРА_Ноябрь 2026.pdf» —
 * контрагент и месяц расчётного периода.
 */
export function rentInvoiceDocFilename(doc: Pick<RentInvoiceDocumentData, "code" | "tenantName" | "periodStart">): string {
  const tenant = sanitizeFilePart(doc.tenantName || "") || "контрагент";
  const month = sanitizeFilePart(rentMonthLabel(electricityPeriodMonthKey(doc.periodStart || ""))) || "период";
  return `Счет_${doc.code}_${tenant}_${month}.pdf`;
}
