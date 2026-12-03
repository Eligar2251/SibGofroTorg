// =========================================================
// FILE: tests/carton-calc-save-message.test.mjs
// Что калькулятор говорит человеку после сохранения базы.
//
// Главное — правда в сообщении. Раньше на любой отказ от базы
// показывалось одно «таблицы калькулятора недоступны», и человек
// искал миграцию, хотя дело было в его же строке.
//
// Запуск: npm run test:carton-calc-save-message
// =========================================================

import assert from "node:assert/strict";
import test from "node:test";

import {
  calcSaveMessage,
  duplicatesFixedText,
  skippedRowsText,
  storageReasonText,
} from "../src/lib/carton-calc/save-message.ts";

test("база записана в таблицы — всё в порядке", () => {
  const msg = calcSaveMessage({ storage: "tables" });
  assert.equal(msg.kind, "ok");
  assert.match(msg.text, /в таблицах листов и штанцформ/);
  assert.doesNotMatch(msg.text, /настройках базы/);
});

test("незаполненные строки перечислены — человек знает, что дозаполнить", () => {
  const msg = calcSaveMessage({
    storage: "tables",
    skipped: [
      { kind: "die", name: "Новая штанцформа", reason: "не заполнен размер заготовки (A × B)" },
    ],
  });
  assert.match(msg.text, /Не записаны/);
  assert.match(msg.text, /штанцформа «Новая штанцформа»/);
  assert.match(msg.text, /Заполните размеры и сохраните ещё раз/);
});

test("отказ базы показан честно, а не как «таблицы недоступны»", () => {
  const msg = calcSaveMessage({
    storage: "settings",
    reason: "write-error",
    error: 'null value in column "price_per_m2" violates not-null constraint',
  });
  assert.equal(msg.kind, "warn");
  assert.match(msg.text, /в таблицы записать не удалось/);
  assert.match(msg.text, /price_per_m2/);
  assert.doesNotMatch(msg.text, /таблицы калькулятора недоступны/);
  assert.match(msg.text, /Данные не потеряны/);
});

test("неприменённая миграция говорит про миграцию", () => {
  const msg = calcSaveMessage({
    storage: "settings",
    reason: "missing-tables",
    notice: "Выполните supabase/migration_carton_calc.sql",
  });
  assert.match(msg.text, /нужна миграция/);
  assert.match(msg.text, /migration_carton_calc\.sql/);
});

test("старые таблицы — тоже миграция, но другая причина", () => {
  const msg = calcSaveMessage({
    storage: "settings",
    reason: "old-tables",
  });
  assert.match(msg.text, /в старом виде/);
  assert.match(msg.text, /нужна миграция/);
});

test("подсказка сервера не теряется", () => {
  const msg = calcSaveMessage({
    storage: "tables",
    notice: "База лежит в настройках",
  });
  assert.match(msg.text, /База лежит в настройках/);
});

/* ── отдельные куски текста ────────────────────────────────────── */

test("причина без ошибки — тоже читается", () => {
  assert.match(storageReasonText("write-error", null), /база отказала/);
  assert.equal(storageReasonText(null), "");
});

test("список незаписанных строк собирается в одну строку", () => {
  const text = skippedRowsText([
    { kind: "sheet", name: "Лист", reason: "не заполнены размеры" },
    { kind: "die", name: "Форма", reason: "не заполнен размер" },
  ]);
  assert.match(text, /лист «Лист»/);
  assert.match(text, /штанцформа «Форма»/);
  assert.equal(skippedRowsText([]), "");
  assert.equal(skippedRowsText(null), "");
});

/* ── сообщение о починенных дубликатах ──────────────────────────── */

test("о починенных копиях строк сказано прямо", () => {
  const msg = calcSaveMessage({
    storage: "tables",
    duplicatesReleased: 2,
  });
  assert.equal(msg.kind, "ok", "запись удалась — это не ошибка");
  assert.match(msg.text, /2 лишние копии строк/, "человек видит, что было чинить");
  assert.match(
    msg.text,
    /migration_carton_calc_reset\.sql/,
    "и понимает, что делать, если это повторится",
  );
});

test("одна копия — тоже говорим", () => {
  const msg = calcSaveMessage({ storage: "tables", duplicatesReleased: 1 });
  assert.match(msg.text, /1 лишняя копия строк/);
  assert.match(msg.text, /идентификатором/);
});

test("пять и больше — правильная форма слова", () => {
  const many = calcSaveMessage({ storage: "tables", duplicatesReleased: 5 });
  assert.match(many.text, /5 лишних копий строк/);
  const eleven = calcSaveMessage({ storage: "tables", duplicatesReleased: 11 });
  assert.match(eleven.text, /11 лишних копий строк/);
});

test("без починенных копий лишнего текста нет", () => {
  const msg = calcSaveMessage({ storage: "tables" });
  assert.doesNotMatch(msg.text, /лишних копий/);
  assert.equal(duplicatesFixedText(0), "");
  assert.equal(duplicatesFixedText(null), "");
  assert.equal(duplicatesFixedText(undefined), "");
  assert.equal(duplicatesFixedText(-1), "");
});
