// =========================================================
// FILE: tests/custom-boxes.test.mjs
// Проверки конфигурации и навигации закрытой страницы
// «Изготовление самосборных коробов на заказ».
// =========================================================

import test from "node:test";
import assert from "node:assert/strict";

import {
  buildCustomBoxOrderPayload,
  cloneDefaultCustomBoxesConfig,
  CUSTOM_BOXES_MAX_ITEMS,
  CUSTOM_BOXES_PUBLIC_PATH,
  DEFAULT_CUSTOM_BOXES_CONFIG,
  isLightCardboardColor,
  parseCustomBoxesConfig,
  sanitizeCustomBoxImageUrl,
  sanitizeCustomBoxesConfig,
} from "../src/lib/custom-boxes.ts";
import {
  ADMIN_NAV_CATALOG,
  ADMIN_NAV_DEFAULT_GROUP,
  ADMIN_NAV_LAYOUT_VERSION,
  presetNavLayout,
  sanitizeNavLayout,
} from "../src/lib/admin-nav.ts";
import { canAccessAdminApi, canAccessAdminPage } from "../src/lib/admin-rbac.ts";
import {
  HOME_SALE_TITLE_DEFAULT,
  resolveHomeSaleTitle,
} from "../src/lib/site-config.ts";

const ALL_NAV_IDS = ADMIN_NAV_CATALOG.map((item) => item.id);

test("дефолтная конфигурация содержит все обязательные условия из ТЗ", () => {
  const cfg = DEFAULT_CUSTOM_BOXES_CONFIG;
  assert.equal(CUSTOM_BOXES_PUBLIC_PATH, "/samosbornye-korobki-na-zakaz");
  assert.equal(cfg.general.minQty, 500);
  assert.equal(cfg.general.leadTimeQtyBase, 1000);
  assert.equal(cfg.general.leadTimeNormalDays, 2);
  assert.equal(cfg.general.leadTimeBusyDays, 5);
  assert.match(cfg.general.priceNote, /заявк/i);
  assert.match(cfg.general.samplePolicyText, /образец/i);
  assert.match(cfg.general.samplePolicyText, /ответственност/i);
  assert.ok(cfg.fefcoTypes.length >= 4);
  assert.ok(cfg.cardboards.length >= 4);
  assert.ok(cfg.sizes.length >= 4);
  assert.equal(cfg.general.allowCustomSize, true);
});

test("parseCustomBoxesConfig безопасно падает на дефолт при пустом или битом JSON", () => {
  assert.deepEqual(parseCustomBoxesConfig(null), cloneDefaultCustomBoxesConfig());
  assert.deepEqual(parseCustomBoxesConfig(""), cloneDefaultCustomBoxesConfig());
  assert.deepEqual(parseCustomBoxesConfig("{broken"), cloneDefaultCustomBoxesConfig());
});

test("sanitizeCustomBoxImageUrl разрешает локальные пути и http/https, блокирует javascript:/data:", () => {
  assert.equal(sanitizeCustomBoxImageUrl("/images/fefco/fefco-0427.jpg"), "/images/fefco/fefco-0427.jpg");
  assert.equal(sanitizeCustomBoxImageUrl("https://res.cloudinary.com/demo/box.webp"), "https://res.cloudinary.com/demo/box.webp");
  assert.equal(sanitizeCustomBoxImageUrl("//evil.example/a.png"), "");
  assert.equal(sanitizeCustomBoxImageUrl("javascript:alert(1)"), "");
  assert.equal(sanitizeCustomBoxImageUrl("data:text/html,hi"), "");
});

test("sanitizeCustomBoxesConfig ограничивает сроки, тираж, дубли ID и длину массивов", () => {
  const manySizes = Array.from({ length: CUSTOM_BOXES_MAX_ITEMS + 10 }, (_, i) => ({
    id: "dup",
    lengthMm: 200 + i,
    widthMm: 150,
    heightMm: 80,
    label: "",
    description: "ok",
    enabled: true,
  }));

  const cleaned = sanitizeCustomBoxesConfig({
    general: {
      minQty: -50,
      leadTimeQtyBase: 0,
      leadTimeNormalDays: 6,
      leadTimeBusyDays: 2, // меньше обычного — должен подняться до 6
      allowCustomSize: false,
    },
    sizes: manySizes,
    cardboards: [
      { id: "c1", code: "Т-23 Е", name: "Бурый", enabled: true },
      { id: "c1", code: "Т-24 В", name: "Белый", enabled: false },
    ],
    fefcoTypes: [
      {
        id: "f1",
        code: "0427",
        name: "С ушками",
        imageUrl: "javascript:bad()",
        enabled: true,
      },
    ],
  });

  assert.equal(cleaned.general.minQty, 500);
  assert.equal(cleaned.general.leadTimeQtyBase, 1000);
  assert.equal(cleaned.general.leadTimeNormalDays, 6);
  assert.equal(cleaned.general.leadTimeBusyDays, 6);
  assert.equal(cleaned.general.allowCustomSize, false);
  assert.equal(cleaned.sizes.length, CUSTOM_BOXES_MAX_ITEMS);
  assert.equal(new Set(cleaned.sizes.map((s) => s.id)).size, CUSTOM_BOXES_MAX_ITEMS);
  assert.equal(cleaned.cardboards.length, 2);
  assert.notEqual(cleaned.cardboards[0].id, cleaned.cardboards[1].id);
  assert.equal(cleaned.cardboards[1].enabled, false);
  assert.equal(cleaned.fefcoTypes[0].imageUrl, "");
});

test("buildCustomBoxOrderPayload формирует структурированный запрос в пределах лимитов API", () => {
  const payload = buildCustomBoxOrderPayload({
    fefcoCode: "0427",
    fefcoName: "Самосборный с крышкой",
    sizeText: "240 × 180 × 70 мм",
    isCustomSize: true,
    cardboardCode: "Т-23 Е",
    cardboardName: "Микрогофрокартон бурый",
    quantity: 1200,
    sampleAcknowledged: true,
    userComment: "Нужна печать логотипа в 1 цвет",
    leadTimeQtyBase: 1000,
    leadTimeNormalDays: 2,
    leadTimeBusyDays: 5,
  });

  assert.equal(payload.quantity, 1200);
  assert.ok(payload.productInfo.length <= 300);
  assert.ok(payload.comment.length <= 2000);
  assert.match(payload.productInfo, /FEFCO 0427/);
  assert.match(payload.productInfo, /240 × 180 × 70 мм/);
  assert.match(payload.productInfo, /Т-23 Е/);
  assert.match(payload.comment, /свой размер/);
  assert.match(payload.comment, /подтверждено клиентом/);
  assert.match(payload.comment, /печать логотипа/);
});

test("isLightCardboardColor распознаёт белый и светлый картон", () => {
  assert.equal(isLightCardboardColor("Белый"), true);
  assert.equal(isLightCardboardColor("светлый лайнер"), true);
  assert.equal(isLightCardboardColor("Бурый"), false);
});

test("вкладка custom-boxes зарегистрирована в группе g_tools и доступна owner/admin/manager", () => {
  const item = ADMIN_NAV_CATALOG.find((n) => n.id === "custom-boxes");
  assert.ok(item);
  assert.equal(item.suffix, "/custom-boxes");
  assert.equal(ADMIN_NAV_DEFAULT_GROUP["custom-boxes"], "g_tools");

  const preset = presetNavLayout(ALL_NAV_IDS);
  const tools = preset.groups.find((g) => g.id === "g_tools");
  assert.ok(tools?.itemIds.includes("custom-boxes"));

  const stored = {
    version: ADMIN_NAV_LAYOUT_VERSION,
    order: [{ type: "group", id: "g_tools" }],
    groups: [
      { id: "g_tools", label: "Инструменты", icon: "wrench", itemIds: ["box-finder"] },
    ],
    icons: {},
    labels: {},
  };
  const updated = sanitizeNavLayout(stored, ALL_NAV_IDS);
  const updatedTools = updated?.groups.find((g) => g.id === "g_tools");
  assert.ok(updatedTools?.itemIds.includes("custom-boxes"));

  assert.equal(canAccessAdminPage("owner", "/sec/custom-boxes", "sec"), true);
  assert.equal(canAccessAdminPage("admin", "/sec/custom-boxes", "sec"), true);
  assert.equal(canAccessAdminPage("manager", "/sec/custom-boxes", "sec"), true);
  assert.equal(canAccessAdminPage("lawyer", "/sec/custom-boxes", "sec"), false);
  assert.equal(canAccessAdminPage("wastepaper", "/sec/custom-boxes", "sec"), false);

  assert.equal(canAccessAdminApi("manager", "/api/admin/custom-boxes", "PUT"), true);
  assert.equal(canAccessAdminApi("lawyer", "/api/admin/custom-boxes", "GET"), false);
});

test("наценки и привязка штанца проходят санитайзер и попадают в заявку", () => {
  const cleaned = sanitizeCustomBoxesConfig({
    general: { customSizeMarkupRub: 7 },
    sizes: [
      { id: "s1", label: "200 × 150 × 80 мм", lengthMm: 200, widthMm: 150, heightMm: 80, markupRub: 12, enabled: true },
    ],
    cardboards: [
      { id: "c1", code: "Т-24 В", name: "Гофрокартон бурый", markupPct: 15, enabled: true },
    ],
    fefcoTypes: [
      { id: "f1", code: "0427", name: "Самосборный", dieId: " epsdie_abc-1 ", enabled: true },
    ],
  });
  assert.equal(cleaned.general.customSizeMarkupRub, 7);
  assert.equal(cleaned.sizes[0].markupRub, 12);
  assert.equal(cleaned.cardboards[0].markupPct, 15);
  assert.equal(cleaned.fefcoTypes[0].dieId, "epsdie_abc-1");
  // Дефолты без наценок — нули, привязки нет.
  const dflt = cloneDefaultCustomBoxesConfig();
  assert.equal(dflt.general.customSizeMarkupRub, 0);
  assert.ok(dflt.sizes.every((x) => x.markupRub === 0));
  assert.ok(dflt.cardboards.every((x) => x.markupPct === 0));
  assert.ok(dflt.fefcoTypes.every((x) => x.dieId === ""));

  const payload = buildCustomBoxOrderPayload({
    fefcoCode: "0427",
    fefcoName: "Самосборный",
    sizeText: "200 × 150 × 80 мм",
    isCustomSize: false,
    cardboardCode: "Т-24 В",
    cardboardName: "Гофрокартон бурый",
    quantity: 500,
    sampleAcknowledged: true,
    userComment: "",
    leadTimeQtyBase: 1000,
    leadTimeNormalDays: 2,
    leadTimeBusyDays: 5,
    cardboardMarkupPct: 15,
    sizeMarkupRub: 12,
    dieName: "Коробка 200×150",
  });
  assert.match(payload.comment, /Наценка за марку картона: \+15%/);
  assert.match(payload.comment, /Наценка за размер: \+12 ₽\/шт/);
  assert.match(payload.comment, /Штанц из CAD по FEFCO: Коробка 200×150/);
});

test("толщина, стандартный лист, цена за м² и работа проходят санитайзер с клампами", () => {
  const cleaned = sanitizeCustomBoxesConfig({
    general: { workFeeRub: 2.5, bigWorkFeeRub: 10, bigBoxThresholdMm: 450 },
    cardboards: [
      {
        id: "c1", code: "Т-23 Е", name: "Бурый", enabled: true,
        thicknessMm: 1.5, sheetWidthMm: 1440, sheetLengthMm: 1150, pricePerM2Rub: 32.5,
      },
      {
        id: "c2", code: "Т-24 В", name: "Бурый", enabled: true,
        thicknessMm: -3, sheetWidthMm: 999999, sheetLengthMm: "мусор", pricePerM2Rub: -10,
      },
    ],
  });
  assert.equal(cleaned.general.workFeeRub, 2.5);
  assert.equal(cleaned.general.bigWorkFeeRub, 10);
  assert.equal(cleaned.general.bigBoxThresholdMm, 450);
  assert.equal(cleaned.cardboards[0].thicknessMm, 1.5);
  assert.equal(cleaned.cardboards[0].sheetWidthMm, 1440);
  assert.equal(cleaned.cardboards[0].sheetLengthMm, 1150);
  assert.equal(cleaned.cardboards[0].pricePerM2Rub, 32.5);
  // Отрицательные значения режутся в 0, мусор — в 0, огромные габариты клампятся.
  assert.equal(cleaned.cardboards[1].thicknessMm, 0);
  assert.equal(cleaned.cardboards[1].pricePerM2Rub, 0);
  assert.equal(cleaned.cardboards[1].sheetLengthMm, 0);
  assert.ok(cleaned.cardboards[1].sheetWidthMm <= 100000);

  // Дефолты: работа 2 ₽, большая 10 ₽, порог 400 мм; у Т-23 Е лист 1440×1150.
  const dflt = cloneDefaultCustomBoxesConfig();
  assert.equal(dflt.general.workFeeRub, 2);
  assert.equal(dflt.general.bigWorkFeeRub, 10);
  assert.equal(dflt.general.bigBoxThresholdMm, 400);
  const t23 = dflt.cardboards.find((c) => /Т-23 Е/.test(c.code) && c.thicknessMm > 0);
  assert.ok(t23, "у дефолтов есть марка Т-23 Е с толщиной");
  assert.equal(t23.sheetWidthMm, 1440);
  assert.equal(t23.sheetLengthMm, 1150);
  assert.ok(dflt.cardboards.every((c) => c.pricePerM2Rub === 0));
});

test("цена листа выводится из цены за м² (старые конфиги), наценка к себестоимости по умолчанию 60%", () => {
  const cleaned = sanitizeCustomBoxesConfig({
    cardboards: [
      {
        id: "c1", code: "Т-23 Е", name: "Бурый", enabled: true,
        sheetWidthMm: 1440, sheetLengthMm: 1150, pricePerM2Rub: 30,
      },
      {
        id: "c2", code: "Т-24 В", name: "Бурый", enabled: true,
        sheetWidthMm: 1440, sheetLengthMm: 1150, sheetPriceRub: 80,
      },
    ],
  });
  // 30 ₽/м² × 1,656 м² = 49,68 ₽ за лист — посчиталось само.
  assert.equal(cleaned.cardboards[0].sheetPriceRub, 49.68);
  // Явно заданная цена листа не перезаписывается.
  assert.equal(cleaned.cardboards[1].sheetPriceRub, 80);
  assert.equal(cleaned.general.priceMarginPct, 60);

  const clamped = sanitizeCustomBoxesConfig({ general: { priceMarginPct: 5000 } });
  assert.equal(clamped.general.priceMarginPct, 1000);
  const dflt = cloneDefaultCustomBoxesConfig();
  assert.equal(dflt.general.priceMarginPct, 60);
  assert.ok(dflt.cardboards.every((c) => c.sheetPriceRub === 0));
});

test("несколько вариантов штанца на один FEFCO: миграция dieId и сохранение вариантов", () => {
  // Старый конфиг: один штанц в dieId — становится первым вариантом.
  const legacy = sanitizeCustomBoxesConfig({
    fefcoTypes: [
      { id: "f1", code: "0470", name: "С крышкой", dieId: " epsdie_old-1 ", enabled: true },
    ],
  });
  assert.equal(legacy.fefcoTypes[0].dieId, "epsdie_old-1");
  assert.equal(legacy.fefcoTypes[0].dieVariants.length, 1);
  assert.equal(legacy.fefcoTypes[0].dieVariants[0].dieId, "epsdie_old-1");
  assert.equal(legacy.fefcoTypes[0].dieVariants[0].label, "");

  // Новый формат: 0470 с двумя вариантами закрывания.
  const multi = sanitizeCustomBoxesConfig({
    fefcoTypes: [
      {
        id: "f1", code: "0470", name: "С крышкой", enabled: true,
        dieVariants: [
          { id: "v-lock", dieId: "epsdie_lock", label: "Закрывание замком" },
          { id: "v-flap", dieId: "epsdie_flap", label: "Закрывание внахлёст" },
          { id: "v-broken", dieId: "", label: "Без штанца" },
        ],
      },
    ],
  });
  const fefco = multi.fefcoTypes[0];
  assert.equal(fefco.dieVariants.length, 2);
  assert.equal(fefco.dieVariants[0].label, "Закрывание замком");
  assert.equal(fefco.dieVariants[1].dieId, "epsdie_flap");
  assert.equal(fefco.dieId, "epsdie_lock", "dieId дублирует первый вариант");
  assert.equal(new Set(fefco.dieVariants.map((v) => v.id)).size, 2);

  const dflt = cloneDefaultCustomBoxesConfig();
  assert.ok(dflt.fefcoTypes.every((f) => f.dieVariants.length === 0 && f.dieId === ""));

  // Выбранный вариант попадает в заявку производству.
  const payload = buildCustomBoxOrderPayload({
    fefcoCode: "0470",
    fefcoName: "С крышкой",
    sizeText: "300 × 200 × 150 мм",
    isCustomSize: false,
    cardboardCode: "Т-23 Е",
    cardboardName: "Гофрокартон бурый",
    quantity: 500,
    sampleAcknowledged: true,
    userComment: "",
    leadTimeQtyBase: 1000,
    leadTimeNormalDays: 2,
    leadTimeBusyDays: 5,
    dieVariantLabel: "Закрывание замком",
    dieName: "Штанц 0470 замок",
  });
  assert.match(payload.comment, /Вариант конструкции: Закрывание замком/);
  assert.match(payload.comment, /Штанц из CAD по FEFCO: Штанц 0470 замок/);
});

test("заголовок распродажи на главной: настройка из админки или дефолт", () => {
  assert.equal(resolveHomeSaleTitle(undefined), "Распродажа остатков");
  assert.equal(resolveHomeSaleTitle(""), "Распродажа остатков");
  assert.equal(resolveHomeSaleTitle("   "), HOME_SALE_TITLE_DEFAULT);
  assert.equal(resolveHomeSaleTitle("Новогодние скидки"), "Новогодние скидки");
  assert.equal(resolveHomeSaleTitle("  Новогодние скидки  "), "Новогодние скидки");
  assert.equal(resolveHomeSaleTitle("я".repeat(200)).length, 120);
});
