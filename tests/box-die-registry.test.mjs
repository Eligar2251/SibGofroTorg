// =========================================================
// FILE: tests/box-die-registry.test.mjs
// Проверки реестра «коробка → FEFCO + штанцформа», примерной цены
// самосборной коробки по прайсу и навигации страницы «Штанцформы».
//
// Запуск: npm run test:box-die
// =========================================================

import test from "node:test";
import assert from "node:assert/strict";

import {
  BOX_DIE_ID_PREFIX,
  boxDieEntryToCartonDie,
  boxDieRegistryToCartonDies,
  classifyBoxDieProductKind,
  compareBoxDieProducts,
  findBoxDieEntry,
  parseBoxDieRegistry,
  productFefcoMap,
  customSizeFefcoMap,
  sanitizeBoxDieRegistry,
} from "../src/lib/box-die-registry.ts";
import {
  autoCustomBoxCardboardMarkupPct,
  baseCustomBoxPricePerM2Rub,
  calculateCustomBoxCost,
  effectiveCustomBoxPricePerM2Rub,
  estimateCustomBoxPrice,
  formatCustomBoxPriceRange,
} from "../src/lib/custom-box-price.ts";
import {
  buildCustomBoxOrderPayload,
} from "../src/lib/custom-boxes.ts";
import {
  ADMIN_NAV_CATALOG,
  ADMIN_NAV_DEFAULT_GROUP,
  ADMIN_NAV_LAYOUT_VERSION,
  presetNavLayout,
  sanitizeNavLayout,
} from "../src/lib/admin-nav.ts";
import { canAccessAdminApi, canAccessAdminPage } from "../src/lib/admin-rbac.ts";

const ALL_NAV_IDS = ADMIN_NAV_CATALOG.map((item) => item.id);

// ─── Реестр ───────────────────────────────────────────────

test("sanitizeBoxDieRegistry отбрасывает пустые записи и битые цели", () => {
  const cleaned = sanitizeBoxDieRegistry({
    entries: [
      // Валидная запись с FEFCO.
      {
        id: "reg-1",
        target: "product",
        targetId: "p-1",
        title: "Коробка 300×200×150",
        lengthMm: 300,
        widthMm: 200,
        heightMm: 150,
        fefco: " 0427 ",
        dieA: 640,
        dieB: 430,
        note: "хорошая",
      },
      // Пустая (нет FEFCO и габарита) — не сохраняется.
      {
        target: "product",
        targetId: "p-2",
        title: "Без привязки",
        fefco: "",
        dieA: 0,
        dieB: 0,
      },
      // Неизвестная цель — не сохраняется.
      { target: "alien", targetId: "x", fefco: "0201" },
      // Дубль (product:p-1) — берём только первый.
      { target: "product", targetId: "p-1", fefco: "0201" },
      // FEFCO без габарита — сохраняется (номер показывается на сайте).
      { target: "custom-size", targetId: "size-1", fefco: "0421" },
    ],
  });
  assert.equal(cleaned.entries.length, 2);
  assert.equal(cleaned.entries[0].fefco, "0427");
  assert.equal(cleaned.entries[0].dieA, 640);
  assert.equal(cleaned.entries[1].target, "custom-size");

  const parsed = parseBoxDieRegistry("{broken");
  assert.equal(parsed.entries.length, 0);
  assert.deepEqual(parseBoxDieRegistry(null), { version: 1, entries: [] });
});

test("boxDieEntryToCartonDie создаёт стабильные штанцформы для калькулятора", () => {
  const entry = sanitizeBoxDieRegistry({
    entries: [
      {
        id: "reg-7",
        target: "product",
        targetId: "p-1",
        title: "Коробка 300×200×150",
        lengthMm: 300,
        widthMm: 200,
        heightMm: 150,
        fefco: "0427",
        dieA: 640,
        dieB: 430,
        note: "станок №2",
      },
    ],
  }).entries[0];

  const die = boxDieEntryToCartonDie(entry);
  assert.ok(die);
  assert.equal(die.id, `${BOX_DIE_ID_PREFIX}reg-7`);
  assert.equal(die.a, 640);
  assert.equal(die.b, 430);
  assert.match(die.name, /FEFCO 0427/);
  assert.match(die.name, /Коробка 300×200×150/);
  assert.match(die.note, /300×200×150/);
  assert.match(die.note, /станок №2/);

  // Без габарита штанцформы — в калькулятор не попадает.
  assert.equal(
    boxDieEntryToCartonDie({ ...entry, dieA: 0, dieB: 0 }),
    null
  );
  // Менее 10 мм — тоже нет.
  assert.equal(
    boxDieEntryToCartonDie({ ...entry, dieA: 5, dieB: 430 }),
    null
  );

  const registry = {
    version: 1,
    entries: [entry, { ...entry, id: "reg-8", dieA: 0, dieB: 0 }],
  };
  assert.equal(boxDieRegistryToCartonDies(registry).length, 1);
});

test("карты FEFCO по товарам и пресетам + поиск записи", () => {
  const registry = sanitizeBoxDieRegistry({
    entries: [
      { id: "reg-1", target: "product", targetId: "p-1", fefco: "0427" },
      { id: "reg-2", target: "custom-size", targetId: "size-1", fefco: "0421" },
    ],
  });
  assert.deepEqual(productFefcoMap(registry), { "p-1": "0427" });
  assert.deepEqual(customSizeFefcoMap(registry), { "size-1": "0421" });
  assert.equal(findBoxDieEntry(registry, "product", "p-1")?.fefco, "0427");
  assert.equal(findBoxDieEntry(registry, "product", "p-2"), null);
});

// ─── Примерная цена по прайсу ──────────────────────────────

const PRICES = [
  { id: "b-30", name: "Коробка 200×150×80", lengthMm: 200, widthMm: 150, heightMm: 80, price: 30 },
  { id: "b-45", name: "Коробка 250×180×100", lengthMm: 250, widthMm: 180, heightMm: 100, price: 45 },
  { id: "b-60", name: "Коробка 300×220×100", lengthMm: 300, widthMm: 220, heightMm: 100, price: 60 },
];

test("примерная цена: точный двойник даёт узкий диапазон вокруг его цены", () => {
  const estimate = estimateCustomBoxPrice(200, 150, 80, PRICES);
  assert.equal(estimate.kind, "range");
  // Ориентир — цена самой коробки (30 ₽), коридор ±5 ₽.
  assert.equal(estimate.min, 25);
  assert.equal(estimate.max, 35);
  assert.equal(estimate.matchCount, 1);
});

test("примерная цена: размер между двумя коробками — узкий диапазон по ближайшим", () => {
  // Размер между первыми двумя коробками — обе почти одинаково близки.
  const estimate = estimateCustomBoxPrice(225, 165, 90, PRICES);
  assert.equal(estimate.kind, "range");
  assert.equal(estimate.min, 32);
  assert.equal(estimate.max, 42);
  assert.equal(estimate.matchCount, 2);
  assert.ok(estimate.max - estimate.min <= 10, "диапазон не шире 10 ₽");
  const text = formatCustomBoxPriceRange(estimate);
  assert.match(text, /^от [\d\s]+ до [\d\s]+ ₽$/);
});

test("примерная цена: наценка за марку картона (%) и за размер (₽) из админки", () => {
  const base = estimateCustomBoxPrice(200, 150, 80, PRICES);
  assert.equal(base.kind, "range");
  const marked = estimateCustomBoxPrice(200, 150, 80, PRICES, { markupPct: 20, deltaRub: 5 });
  assert.equal(marked.kind, "range");
  // 30 * 1.2 + 5 = 41 → коридор 36..46, наценки эхом в результате.
  assert.equal(marked.min, 36);
  assert.equal(marked.max, 46);
  assert.equal(marked.markupPct, 20);
  assert.equal(marked.deltaRub, 5);
  assert.ok(marked.max - marked.min <= 10, "диапазон по-прежнему не шире 10 ₽");
});

test("примерная цена: диапазон никогда не шире 10 ₽", () => {
  for (const [l, w, h] of [
    [200, 150, 80],
    [225, 165, 90],
    [210, 155, 85],
    [260, 190, 110],
    [300, 220, 100],
    [150, 120, 70],
  ]) {
    const estimate = estimateCustomBoxPrice(l, w, h, PRICES);
    if (estimate.kind !== "range") continue;
    assert.ok(
      estimate.max - estimate.min <= 10,
      `${l}×${w}×${h}: ${estimate.min}..${estimate.max} шире 10 ₽`
    );
  }
});

test("примерная цена: дальние коробки не размывают диапазон (регресс «от 19 до 60»)", () => {
  // В прайсе есть дешёвая коробка совсем другого размера (19 ₽) и
  // дорогая большая (60 ₽) — они НЕ должны растягивать диапазон.
  const catalog = [
    { id: "b-30", name: "Коробка 200×150×80", lengthMm: 200, widthMm: 150, heightMm: 80, price: 30 },
    { id: "b-19", name: "Коробка 600×100×66", lengthMm: 600, widthMm: 100, heightMm: 66, price: 19 },
    { id: "b-60", name: "Коробка 300×220×100", lengthMm: 300, widthMm: 220, heightMm: 100, price: 60 },
  ];
  const estimate = estimateCustomBoxPrice(200, 150, 80, catalog);
  assert.equal(estimate.kind, "range");
  assert.equal(estimate.min, 25);
  assert.equal(estimate.max, 35);
  assert.equal(estimate.matchCount, 1);
});

test("примерная цена: очень большая коробка ни на что не похожа — «цена после расчёта»", () => {
  const estimate = estimateCustomBoxPrice(1500, 1200, 1000, PRICES);
  assert.equal(estimate.kind, "after-quote");
  assert.equal(formatCustomBoxPriceRange(estimate), "");
});

test("примерная цена: мусорные размеры и пустой прайс — «после расчёта»", () => {
  assert.equal(estimateCustomBoxPrice(0, 150, 80, PRICES).kind, "after-quote");
  assert.equal(estimateCustomBoxPrice(NaN, 150, 80, PRICES).kind, "after-quote");
  assert.equal(estimateCustomBoxPrice(200, 150, 80, []).kind, "after-quote");
  // Коробки без цены в прайс не берутся.
  assert.equal(
    estimateCustomBoxPrice(200, 150, 80, [
      { id: "x", name: "Без цены", lengthMm: 200, widthMm: 150, heightMm: 80, price: 0 },
    ]).kind,
    "after-quote"
  );
});

// ─── Заявка ───────────────────────────────────────────────

test("в заявку попадает примерная цена по подбору, если она есть", () => {
  const base = {
    fefcoCode: "0427",
    fefcoName: "Самосборный",
    sizeText: "200 × 150 × 80 мм",
    isCustomSize: false,
    cardboardCode: "Т-23 Е",
    cardboardName: "Микрогофрокартон",
    quantity: 500,
    sampleAcknowledged: true,
    userComment: "",
    leadTimeQtyBase: 1000,
    leadTimeNormalDays: 2,
    leadTimeBusyDays: 5,
  };
  const withoutEstimate = buildCustomBoxOrderPayload(base);
  assert.ok(!withoutEstimate.comment.includes("Примерная цена"));

  const withEstimate = buildCustomBoxOrderPayload({
    ...base,
    estimatedPriceText: "от 30 до 45 ₽ за шт.",
  });
  assert.match(withEstimate.comment, /Примерная цена по подбору: от 30 до 45 ₽ за шт\./);
});

// ─── Навигация и права ────────────────────────────────────

test("реестр входит в объединённый раздел «Штанцы и CAD» в группе «Инструменты»", () => {
  assert.equal(
    ADMIN_NAV_CATALOG.find((i) => i.id === "box-die-registry"),
    undefined,
    "старого пункта box-die-registry в меню больше нет",
  );
  const item = ADMIN_NAV_CATALOG.find((i) => i.id === "cad-dies");
  assert.ok(item, "объединённый пункт cad-dies должен быть в каталоге");
  assert.equal(item.suffix, "/cad");
  assert.equal(item.icon, "scissors");
  assert.equal(ADMIN_NAV_DEFAULT_GROUP["cad-dies"], "g_tools");

  const preset = presetNavLayout(ALL_NAV_IDS);
  const tools = preset.groups.find((group) => group.id === "g_tools");
  assert.ok(tools.itemIds.includes("cad-dies"));
  for (const oldId of ["carton-calc", "eps-dies", "eps-layout", "box-die-registry"]) {
    assert.ok(!tools.itemIds.includes(oldId), `старого пункта ${oldId} в пресете нет`);
    assert.equal(ADMIN_NAV_CATALOG.find((i) => i.id === oldId), undefined);
  }
});

test("сохранённая раскладка получает новую вкладку в «Инструменты»", () => {
  const stored = {
    version: ADMIN_NAV_LAYOUT_VERSION,
    order: [{ type: "group", id: "g_tools" }],
    groups: [
      // Раскладка сохранена до объединения разделов: в ней прежние пункты.
      { id: "g_tools", label: "Инструменты", icon: "wrench", itemIds: ["carton-calc", "eps-dies"] },
    ],
    icons: {},
    labels: {},
  };
  const layout = sanitizeNavLayout(stored, ALL_NAV_IDS);
  const tools = layout.groups.find((group) => group.id === "g_tools");
  assert.ok(tools.itemIds.includes("cad-dies"), "новая объединённая вкладка добавлена в «Инструменты»");
  assert.ok(!tools.itemIds.includes("carton-calc"), "старый пункт выпал из раскладки");
});

test("страница и API доступны owner/admin/manager, но не макулатурщику", () => {
  for (const role of ["owner", "admin", "manager"]) {
    assert.equal(
      canAccessAdminPage(role, "/secret/cad", "secret"),
      true,
      `${role} видит объединённый раздел`
    );
    assert.equal(
      canAccessAdminPage(role, "/secret/box-die-registry", "secret"),
      true,
      `${role} проходит по старому адресу (редирект)`
    );
    assert.equal(
      canAccessAdminApi(role, "/api/admin/box-die-registry", "PUT"),
      true,
      `${role} пишет API`
    );
  }
  assert.equal(canAccessAdminPage("wastepaper", "/secret/cad", "secret"), false);
  assert.equal(
    canAccessAdminPage("wastepaper", "/secret/box-die-registry", "secret"),
    false
  );
  assert.equal(
    canAccessAdminApi("wastepaper", "/api/admin/box-die-registry", "PUT"),
    false
  );
});

// ─── Фильтры и сортировка списка штанцформ ─────────────────

test("классификация товаров: лотки, самосборные, прочие", () => {
  assert.equal(classifyBoxDieProductKind("Лоток 200×150×80"), "tray");
  assert.equal(classifyBoxDieProductKind("Гофролотки 300×200"), "tray");
  assert.equal(classifyBoxDieProductKind("Лотковая упаковка"), "tray");
  assert.equal(
    classifyBoxDieProductKind("Коробка самосборная 300×200×150"),
    "self-assembly"
  );
  assert.equal(classifyBoxDieProductKind("Самосборный короб 250×250×100"), "self-assembly");
  // FEFCO серии 4xx — самосборные конструкции, даже без слова в названии.
  assert.equal(classifyBoxDieProductKind("Коробка 300×200×150", "0427"), "self-assembly");
  assert.equal(classifyBoxDieProductKind("Коробка 300×200×150", "430"), "self-assembly");
  // Лоток остаётся лотком, даже если FEFCO 4xx.
  assert.equal(classifyBoxDieProductKind("Лоток 200×150×80", "0427"), "tray");
  assert.equal(classifyBoxDieProductKind("Гофрокартон в листах"), "other");
  assert.equal(classifyBoxDieProductKind("Коробка 300×200×150", "201"), "other");
  assert.equal(classifyBoxDieProductKind(""), "other");
});

test("сортировка списка: по имени, FEFCO и «сначала без штанцформы»", () => {
  const rows = [
    { name: "Ящик", fefco: "", bound: false },
    { name: "Ананас", fefco: "0427", bound: true },
    { name: "Лоток", fefco: "201", bound: true },
    { name: "Банан", fefco: "", bound: true },
  ];
  const sortWith = (sort) =>
    [...rows].sort((a, b) => compareBoxDieProducts(sort, a, b)).map((r) => r.name);

  assert.deepEqual(sortWith("name-asc"), ["Ананас", "Банан", "Лоток", "Ящик"]);
  assert.deepEqual(sortWith("name-desc"), ["Ящик", "Лоток", "Банан", "Ананас"]);
  // Пустой FEFCO уходит в конец.
  assert.deepEqual(sortWith("fefco"), ["Ананас", "Лоток", "Банан", "Ящик"]);
  // Сначала строки без штанцформы, внутри групп — по имени.
  assert.deepEqual(sortWith("unbound-first"), ["Ящик", "Ананас", "Банан", "Лоток"]);
});

test("фильтры и сортировка реестра сохраняются в localStorage", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync("src/components/admin/BoxDieRegistryClient.tsx", "utf8");
  assert.match(source, /sibgofro:box-die-registry:ui/);
  assert.match(source, /localStorage\.setItem/);
  assert.match(source, /localStorage\.getItem/);
  assert.match(source, /Только без штанцформы/);
  assert.match(source, /classifyBoxDieProductKind/);
  assert.match(source, /compareBoxDieProducts/);
});

test("calculateCustomBoxCost: материал по листу + работа, клиент — диапазон +5 вверх", () => {
  const base = {
    blankW: 700,
    blankH: 500,
    sheetWidthMm: 1440,
    sheetLengthMm: 1150,
    pricePerM2Rub: 30,
    lengthMm: 320,
    widthMm: 240,
    heightMm: 120,
    workFeeRub: 2,
    bigWorkFeeRub: 10,
    bigBoxThresholdMm: 400,
  };
  const cost = calculateCustomBoxCost(base);
  assert.ok(cost, "развёртка должна помещаться на лист 1440×1150");
  assert.equal(cost.perSheet, 4);
  assert.equal(cost.sheetPriceRub, 49.68);
  assert.equal(cost.materialRub, 12.42);
  assert.equal(cost.workRub, 2);
  assert.equal(cost.isBigBox, false);
  // Себестоимость = материал + работа; цена = себестоимость + 60% сверху.
  assert.equal(cost.costRub, 14.42);
  assert.equal(cost.marginPct, 60);
  assert.equal(cost.marginRub, 8.65);
  assert.equal(cost.totalRub, 23.07);
  assert.equal(cost.clientMinRub, 24);
  assert.equal(cost.clientMaxRub, 29);

  // Большая коробка: порог по наибольшей стороне — работает ставка 10 ₽.
  const big = calculateCustomBoxCost({ ...base, lengthMm: 400 });
  assert.ok(big);
  assert.equal(big.isBigBox, true);
  assert.equal(big.workRub, 10);
  assert.equal(big.costRub, 22.42);
  assert.equal(big.totalRub, 35.87);

  // Наценки марки (%) и размера (₽) применяются поверх материала и работы.
  const marked = calculateCustomBoxCost({ ...base, markupPct: 10, sizeMarkupRub: 3 });
  assert.ok(marked);
  // (14,42 × 1,1 + наценка за размер) × 1,6: сначала марка, потом 60% сверху.
  assert.equal(marked.cardboardMarkupRub, 1.44);
  assert.equal(marked.totalRub, 28.38);
  assert.equal(marked.markupRub, 13.96);
  assert.equal(marked.clientMinRub, 29);
  assert.equal(marked.clientMaxRub, 34);

  // Наценку к себестоимости можно переопределить (0 — чистая себестоимость).
  const clean = calculateCustomBoxCost({ ...base, marginPct: 0 });
  assert.ok(clean);
  assert.equal(clean.totalRub, 14.42);

  // Не помещается на лист / нет цены за м² / битые габариты — null.
  assert.equal(calculateCustomBoxCost({ ...base, blankW: 1500, blankH: 1200 }), null);
  assert.equal(calculateCustomBoxCost({ ...base, pricePerM2Rub: 0 }), null);
  assert.equal(calculateCustomBoxCost({ ...base, blankW: 0 }), null);
  assert.equal(calculateCustomBoxCost({ ...base, sheetWidthMm: 0 }), null);
});

test("цена за м² считается от цены листа, наценка за картон — авто по м²", () => {
  const base = { sheetWidthMm: 1440, sheetLengthMm: 1150, sheetPriceRub: 49.68, pricePerM2Rub: 0 };
  const pricier = { sheetWidthMm: 1440, sheetLengthMm: 1150, sheetPriceRub: 74.52, pricePerM2Rub: 0 };
  const legacy = { sheetWidthMm: 1440, sheetLengthMm: 1150, pricePerM2Rub: 30 };
  // 49,68 ₽ за лист 1,656 м² — ровно 30 ₽/м².
  assert.equal(effectiveCustomBoxPricePerM2Rub(base), 30);
  assert.equal(effectiveCustomBoxPricePerM2Rub(legacy), 30);
  assert.equal(effectiveCustomBoxPricePerM2Rub({ sheetWidthMm: 0, sheetLengthMm: 0, pricePerM2Rub: 0 }), 0);

  const all = [base, pricier];
  assert.equal(baseCustomBoxPricePerM2Rub(all), 30);
  assert.equal(autoCustomBoxCardboardMarkupPct(base, all), 0);
  assert.equal(autoCustomBoxCardboardMarkupPct(pricier, all), 50);

  // Отключённая дешёвая марка базу не задаёт.
  const disabledCheap = { ...base, sheetPriceRub: 24.84, enabled: false };
  assert.equal(baseCustomBoxPricePerM2Rub([disabledCheap, pricier]), 45);
  assert.equal(autoCustomBoxCardboardMarkupPct(pricier, [disabledCheap, pricier]), 0);
});
