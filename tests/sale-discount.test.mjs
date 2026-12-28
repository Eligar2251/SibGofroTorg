// =========================================================
// FILE: tests/sale-discount.test.mjs
// Проверки массовых скидок: округление цены со скидкой
// (до 0,5 ₽ / 1 ₽), даты акции и подпись периода распродажи.
// =========================================================

import test from "node:test";
import assert from "node:assert/strict";

import {
  formatSaleDate,
  getProductEffectivePrice,
  isDiscountPeriodActive,
  roundDiscountedPrice,
  saleDateKey,
  salePeriodLabel,
} from "../src/lib/types.ts";

const NOW = new Date(2026, 11, 15, 12, 0, 0); // 15 декабря 2026 (локальное время)

test("округление цены: шаг 0,5 и 1, без округления — как есть", () => {
  assert.equal(roundDiscountedPrice(229.5, 0.5), 229.5);
  assert.equal(roundDiscountedPrice(229.4, 0.5), 229.5);
  assert.equal(roundDiscountedPrice(229.2, 0.5), 229);
  assert.equal(roundDiscountedPrice(229.5, 1), 230);
  assert.equal(roundDiscountedPrice(229.4, 1), 229);
  assert.equal(roundDiscountedPrice(229.37, null), 229.37);
  assert.equal(roundDiscountedPrice(229.37, 0), 229.37);
});

test("эффективная цена: прежнее поведение без округления сохранено", () => {
  // Процент без округления — до рубля, как раньше.
  assert.equal(
    getProductEffectivePrice({ price: 259, discountType: "percent", discountValue: 10 }),
    233
  );
  // Фиксированная скидка без округления — без изменений.
  assert.equal(
    getProductEffectivePrice({ price: 1000, discountType: "fixed", discountValue: 100 }),
    900
  );
  // Нет скидки — цена как есть; нет цены — null.
  assert.equal(getProductEffectivePrice({ price: 500 }), 500);
  assert.equal(getProductEffectivePrice({ price: null }), null);
});

test("эффективная цена: округление до 0,5 и до 1 (массовые скидки)", () => {
  // 255 − 10% = 229.5 — с полтинником остаётся 229.5, до рубля — 230.
  assert.equal(
    getProductEffectivePrice({
      price: 255,
      discountType: "percent",
      discountValue: 10,
      discountRounding: 0.5,
    }),
    229.5
  );
  assert.equal(
    getProductEffectivePrice({
      price: 255,
      discountType: "percent",
      discountValue: 10,
      discountRounding: 1,
    }),
    230
  );
  // 1000 − 15% = 850 при любом округлении.
  assert.equal(
    getProductEffectivePrice({
      price: 1000,
      discountType: "percent",
      discountValue: 15,
      discountRounding: 0.5,
    }),
    850
  );
});

test("saleDateKey: локальная дата без уезда в UTC", () => {
  assert.equal(saleDateKey(new Date(2026, 0, 5)), "2026-01-05");
  assert.equal(saleDateKey(new Date(2026, 11, 31, 23, 59)), "2026-12-31");
});

test("период акции: границы включительно, без дат — бессрочно", () => {
  assert.equal(isDiscountPeriodActive({}, NOW), true);
  assert.equal(
    isDiscountPeriodActive({ saleStart: "2026-12-01", saleEnd: "2026-12-31" }, NOW),
    true
  );
  assert.equal(isDiscountPeriodActive({ saleStart: "2026-12-15" }, NOW), true);
  assert.equal(isDiscountPeriodActive({ saleEnd: "2026-12-15" }, NOW), true);
  assert.equal(isDiscountPeriodActive({ saleStart: "2026-12-16" }, NOW), false);
  assert.equal(isDiscountPeriodActive({ saleEnd: "2026-12-14" }, NOW), false);
  // Битые значения дат игнорируем (бессрочно), а не прячем скидку.
  assert.equal(isDiscountPeriodActive({ saleStart: "завтра" }, NOW), true);
});

test("эффективная цена вне периода акции — без скидки", () => {
  const base = {
    price: 1000,
    discountType: "percent",
    discountValue: 15,
    discountRounding: 1,
  };
  // Даты специально экстремальные, чтобы тест не зависел от сегодняшней даты.
  assert.equal(
    getProductEffectivePrice({ ...base, saleStart: "2000-01-01", saleEnd: "2000-01-31" }),
    1000
  );
  assert.equal(
    getProductEffectivePrice({ ...base, saleStart: "2000-01-01", saleEnd: "2999-12-31" }),
    850
  );
});

test("подпись периода распродажи: общий старт и конец товаров секции", () => {
  const y = new Date().getFullYear();
  assert.equal(salePeriodLabel([]), null);
  assert.equal(salePeriodLabel([{}]), null);
  assert.equal(
    salePeriodLabel([{ saleStart: `${y}-12-01`, saleEnd: `${y}-12-31` }]),
    "с 1 декабря по 31 декабря"
  );
  // Несколько товаров: берём самую раннюю дату начала и самую позднюю конца.
  assert.equal(
    salePeriodLabel([
      { saleStart: `${y}-12-05`, saleEnd: `${y}-12-20` },
      { saleStart: `${y}-12-01`, saleEnd: `${y}-12-31` },
      {},
    ]),
    "с 1 декабря по 31 декабря"
  );
  assert.equal(salePeriodLabel([{ saleEnd: `${y}-12-31` }]), "до 31 декабря");
  assert.equal(salePeriodLabel([{ saleStart: `${y}-12-01` }]), "с 1 декабря");
});

test("formatSaleDate: текущий год без года, другой год — с годом", () => {
  const y = new Date().getFullYear();
  assert.equal(formatSaleDate(`${y}-03-08`), "8 марта");
  assert.match(formatSaleDate("2031-03-08"), /^8 марта 2031/);
});
