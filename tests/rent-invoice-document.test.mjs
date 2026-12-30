// =========================================================
// FILE: tests/rent-invoice-document.test.mjs
// Проверка печатного бланка «Счёт на оплату» для аренды и ЭЭ
// (src/lib/rent-invoice-document.ts):
//   • стороны из карточек: поставщик = организация-получатель,
//     покупатель/грузополучатель = арендатор;
//   • строка ЭЭ разворачивается по показаниям (расход × тариф),
//     при ручной правке суммы — одной строкой на сумму счёта;
//   • сумма прописью, НДС, имя файла «контрагент + месяц»;
//   • месяц строки и имени файла — из периода счёта (любой месяц,
//     включая переход через год);
//   • подсказки о незаполненных реквизитах карточек.
// Запуск: npm run test:rent-invoice-doc
// =========================================================

import assert from "node:assert/strict";
import test from "node:test";
import {
  buildRentInvoiceDocument,
  collectRentInvoiceDocWarnings,
  rentInvoiceDateWords,
  rentInvoiceDocFilename,
  rentInvoiceDocTotals,
  rentInvoiceNumberToWords,
  rentInvoiceSumToWords,
} from "../src/lib/rent-invoice-document.ts";

const supplierOrg = {
  id: "bau",
  name: "БАУ",
  shortName: "БАУ",
  legalName: 'ООО "Стройинвесторг"',
  inn: "5403139290",
  kpp: "540201001",
  address: "630105, Новосибирская обл, Новосибирск г, Линейная ул, дом № 53, кв.9",
  bankAccount: "40702810704500010581",
  bankName: 'ООО "Банк Точка" Г. МОСКВА',
  bik: "044525104",
  correspondentAccount: "30101810745374525104",
  payDay: 3,
  invoiceDay: 25,
  paysToOrgId: null,
  invoiceResp: "Залетин А. С.",
  invoiceVat: "none",
  comment: null,
};

const tenant = {
  id: "tenant-1",
  orgId: "bau",
  name: 'ООО «НООСФЕРА»',
  office: "оф.429/2",
  contractNumber: "12",
  contractDate: "2026-01-01",
  monthlyRent: 25000,
  electricityTariff: 9,
  periodMonths: 1,
  dueDay: null,
  invoiceDay: null,
  deferralDays: 0,
  payMethod: "bank",
  contactName: null,
  phone: null,
  email: null,
  inn: "5404037446",
  legalName: "Общество с ограниченной ответственностью «НООСФЕРА»",
  kpp: "540401001",
  address: "Новосибирская обл, Новосибирск г, Станционная ул, дом № 2а, оф.429/2",
  comment: null,
  status: "active",
};

const electricityInvoice = {
  id: "inv-el-287",
  number: 287,
  tenantId: tenant.id,
  orgId: "bau",
  accountOrgId: "bau",
  kind: "electricity",
  periodStart: "2026-11-01",
  periodEnd: "2026-11-30",
  issueDate: "2026-12-11",
  dueDate: "2027-01-03",
  amount: 1110.6,
  status: "awaiting",
  paidAt: null,
  payMethod: null,
  comment:
    "[ЭЭ] Электроэнергия за ноябрь 2026: 123,4 кВт⋅ч × 9 ₽ (1 000 → 1 123,4)",
};

const reading = {
  id: "rd-1",
  tenantId: tenant.id,
  period: "2026-11-01",
  tariff: 9,
  readingStart: 1000,
  readingEnd: 1123.4,
  consumption: 123.4,
  amount: 1110.6,
  invoiceId: electricityInvoice.id,
  comment: null,
};

test("сумма прописью: рубли и копейки, женский/мужской род", () => {
  assert.equal(rentInvoiceSumToWords(0), "Ноль рублей 00 копеек");
  assert.equal(rentInvoiceSumToWords(1), "Один рубль 00 копеек");
  assert.equal(rentInvoiceSumToWords(2.5), "Два рубля 50 копеек");
  assert.equal(
    rentInvoiceSumToWords(1224),
    "Одна тысяча двести двадцать четыре рубля 00 копеек"
  );
  assert.equal(
    rentInvoiceSumToWords(1110.6),
    "Одна тысяча сто десять рублей 60 копеек"
  );
  assert.equal(
    rentInvoiceSumToWords(1234567.89),
    "Один миллион двести тридцать четыре тысячи пятьсот шестьдесят семь рублей 89 копеек"
  );
  assert.equal(rentInvoiceNumberToWords(21000), "двадцать одна тысяча");
});

test("дата счёта словами", () => {
  assert.equal(rentInvoiceDateWords("2026-12-11"), "11 декабря 2026 г.");
  assert.equal(rentInvoiceDateWords(""), "");
});

test("ЭЭ: стороны из карточек, строка по показаниям, итог = сумме счёта", () => {
  const doc = buildRentInvoiceDocument({
    invoice: electricityInvoice,
    tenant,
    supplierOrg,
    readings: [reading],
  });

  assert.equal(doc.code, "ЭЭ-287");
  assert.equal(doc.kind, "electricity");
  assert.equal(doc.dateIso, "2026-12-11");
  assert.equal(doc.resp, "Залетин А. С.");

  // Банк получателя и получатель — организация-поставщик.
  assert.equal(doc.bank.bankName, 'ООО "Банк Точка" Г. МОСКВА');
  assert.equal(doc.bank.bik, "044525104");
  assert.equal(doc.bank.bankAcc, "30101810745374525104");
  assert.equal(doc.bank.recName, 'ООО "Стройинвесторг"');
  assert.equal(doc.bank.recInn, "5403139290");
  assert.equal(doc.bank.recKpp, "540201001");
  assert.equal(doc.bank.recAcc, "40702810704500010581");

  // Поставщик = грузоотправитель; покупатель = грузополучатель = арендатор
  // (полное наименование, ИНН, КПП, адрес из карточки).
  assert.equal(doc.parties.supplier.name, 'ООО "Стройинвесторг"');
  assert.deepEqual(doc.parties.shipper, doc.parties.supplier);
  assert.equal(
    doc.parties.buyer.name,
    "Общество с ограниченной ответственностью «НООСФЕРА»"
  );
  assert.equal(doc.parties.buyer.inn, "5404037446");
  assert.equal(doc.parties.buyer.kpp, "540401001");
  assert.match(doc.parties.buyer.addr, /Станционная/);
  assert.deepEqual(doc.parties.consignee, doc.parties.buyer);

  assert.equal(doc.items.length, 1);
  assert.equal(doc.items[0].qty, 123.4);
  assert.equal(doc.items[0].unit, "кВт⋅ч");
  assert.equal(doc.items[0].price, 9);
  assert.match(doc.items[0].name, /Электроэнергия за ноябрь 2026 г\./);
  assert.match(doc.items[0].name, /1\s000 → 1\s123,4 кВт⋅ч/);

  const totals = rentInvoiceDocTotals(doc);
  assert.equal(totals.total, 1110.6);
  assert.equal(totals.vatSum, 0); // без НДС по умолчанию

  assert.equal(
    rentInvoiceDocFilename(doc),
    "Счет_ЭЭ-287_ООО НООСФЕРА_Ноябрь 2026.pdf"
  );
  assert.deepEqual(collectRentInvoiceDocWarnings({ tenant, supplierOrg }), []);
});

test("ЭЭ: месяц счёта следует за периодом выставления, а не зашит в ноябрь", () => {
  const decInvoice = {
    ...electricityInvoice,
    periodStart: "2026-12-01",
    periodEnd: "2026-12-31",
    comment:
      "[ЭЭ] Электроэнергия за декабрь 2026: 123,4 кВт⋅ч × 9 ₽ (1 000 → 1 123,4)",
  };
  const decReading = { ...reading, period: "2026-12-01" };
  const decDoc = buildRentInvoiceDocument({
    invoice: decInvoice,
    tenant,
    supplierOrg,
    readings: [decReading],
  });
  assert.match(decDoc.items[0].name, /Электроэнергия за декабрь 2026 г\./);
  assert.match(rentInvoiceDocFilename(decDoc), /Декабрь 2026\.pdf$/);

  // Переход через год тоже должен работать.
  const janInvoice = {
    ...decInvoice,
    periodStart: "2027-01-01",
    periodEnd: "2027-01-31",
    comment:
      "[ЭЭ] Электроэнергия за январь 2027: 123,4 кВт⋅ч × 9 ₽ (1 000 → 1 123,4)",
  };
  const janReading = { ...decReading, period: "2027-01-01" };
  const janDoc = buildRentInvoiceDocument({
    invoice: janInvoice,
    tenant,
    supplierOrg,
    readings: [janReading],
  });
  assert.match(janDoc.items[0].name, /Электроэнергия за январь 2027 г\./);
  assert.match(rentInvoiceDocFilename(janDoc), /Январь 2027\.pdf$/);
});

test("ЭЭ: вручную изменённая сумма не расходится с показаниями — одна строка на сумму счёта", () => {
  const inv = { ...electricityInvoice, amount: 1000 };
  const doc = buildRentInvoiceDocument({
    invoice: inv,
    tenant,
    supplierOrg,
    readings: [reading],
  });
  assert.equal(doc.items.length, 1);
  assert.equal(doc.items[0].qty, 1);
  assert.equal(doc.items[0].price, 1000);
  assert.equal(rentInvoiceDocTotals(doc).total, 1000);
});

test("аренда: строка за месяц с офисом, НДС считается из итога", () => {
  const rentInvoice = {
    id: "inv-rent-300",
    number: 300,
    tenantId: tenant.id,
    orgId: "bau",
    accountOrgId: "bau",
    kind: "rent",
    periodStart: "2026-11-01",
    periodEnd: "2026-11-30",
    issueDate: "2026-10-25",
    dueDate: "2026-11-03",
    amount: 25000,
    status: "awaiting",
    paidAt: null,
    payMethod: null,
    comment: null,
  };
  const doc = buildRentInvoiceDocument({
    invoice: rentInvoice,
    tenant,
    supplierOrg,
    readings: [reading],
  });
  assert.equal(doc.code, "АР-300");
  assert.equal(doc.items[0].name, "Аренда (оф.429/2) за ноябрь 2026 г.");
  assert.equal(doc.items[0].unit, "мес");
  assert.match(rentInvoiceDocFilename(doc), /Счет_АР-300_ООО НООСФЕРА_Ноябрь 2026\.pdf$/);

  const withVat = { ...doc, vat: "20", items: [{ art: "", name: "x", unit: "мес", qty: 1, price: 1200 }] };
  const totals = rentInvoiceDocTotals(withVat);
  assert.equal(totals.total, 1200);
  assert.equal(totals.vatSum, 200);
});

test("подсказки о незаполненных реквизитах карточек", () => {
  const warnings = collectRentInvoiceDocWarnings({
    tenant: { ...tenant, legalName: null, kpp: null, address: null },
    supplierOrg: { ...supplierOrg, bankName: null },
  });
  assert.ok(warnings.some((w) => w.includes("полное наименование")));
  assert.ok(warnings.some((w) => w.includes("КПП")));
  assert.ok(warnings.some((w) => w.includes("адрес")));
  assert.ok(warnings.some((w) => w.includes("банк/БИК")));
});

test("пустые реквизиты не ломают сборку документа", () => {
  const doc = buildRentInvoiceDocument({
    invoice: electricityInvoice,
    tenant: { ...tenant, legalName: null, inn: null, kpp: null, address: null },
    supplierOrg: null,
    readings: [],
  });
  // Покупатель откатывается к короткому названию из карточки.
  assert.equal(doc.parties.buyer.name, 'ООО «НООСФЕРА»');
  assert.equal(doc.parties.supplier.name, "");
  assert.equal(rentInvoiceDocTotals(doc).total, 1110.6);
});
