// =========================================================
// FILE: tests/print-label-text.test.mjs
// Текстовая этикетка 40×60 (без кода): текст и кегли.
//
// Проверяется то, что человек делает в админке:
//   • название и размер можно поправить руками — правка важнее
//     карточки товара;
//   • пустая строка в поле означает «вернуть как в карточке»;
//   • у каждой этикетки может быть свой кегль, общий — по умолчанию;
//   • битые настройки не ломают бланк.
//
// Запуск: npm run test:print-labels
// =========================================================

import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_TAPE_TEXT,
  TAPE_FONT_LIMITS,
  clampTapeFont,
  mergeTapeOverride,
  normalizeTapeTextSettings,
  resetTapeOverrideFonts,
  resolveTapeFonts,
  resolveTapeSizes,
  resolveTapeTitle,
} from "../src/lib/print-label-text.ts";

/* ── настройки ─────────────────────────────────────────────────── */

test("мусор в настройках заменяется значениями по умолчанию", () => {
  const settings = normalizeTapeTextSettings({ nameFontPt: "ерунда" });
  assert.equal(settings.nameFontPt, DEFAULT_TAPE_TEXT.nameFontPt);
  assert.equal(settings.sizesFontPt, DEFAULT_TAPE_TEXT.sizesFontPt);
});

test("пустые настройки = значения по умолчанию", () => {
  assert.deepEqual(normalizeTapeTextSettings(null), DEFAULT_TAPE_TEXT);
  assert.deepEqual(normalizeTapeTextSettings([]), DEFAULT_TAPE_TEXT);
});

test("кегль за пределами допустимого обрезается", () => {
  assert.equal(clampTapeFont(1, "nameFontPt", 12), TAPE_FONT_LIMITS.nameFontPt[0]);
  assert.equal(clampTapeFont(999, "nameFontPt", 12), TAPE_FONT_LIMITS.nameFontPt[1]);
  assert.equal(clampTapeFont("ерунда", "nameFontPt", 12), 12);
  assert.equal(clampTapeFont(15, "sizesFontPt", 10), 15);
});

/* ── текст этикетки ────────────────────────────────────────────── */

test("название: правка человека важнее карточки товара", () => {
  assert.equal(
    resolveTapeTitle({ title: "Коробка своя", sizes: null }, "Коробка из БД"),
    "Коробка своя",
  );
});

test("название без правки берётся из карточки товара", () => {
  assert.equal(resolveTapeTitle(undefined, "Коробка из БД"), "Коробка из БД");
  assert.equal(resolveTapeTitle({ title: null, sizes: null }, "Коробка из БД"), "Коробка из БД");
});

test("пустая строка в поле = вернуть значение из карточки", () => {
  assert.equal(resolveTapeTitle({ title: "   ", sizes: null }, "Коробка из БД"), "Коробка из БД");
  assert.equal(resolveTapeSizes({ title: null, sizes: "  " }, "600×400×400 мм"), "600×400×400 мм");
});

test("размер: правка человека важнее карточки товара", () => {
  assert.equal(
    resolveTapeSizes({ title: null, sizes: "500×300×200 мм" }, "600×400×400 мм"),
    "500×300×200 мм",
  );
});

/* ── кегли ─────────────────────────────────────────────────────── */

test("свои кегли этикетки важнее общих", () => {
  const fonts = resolveTapeFonts(
    { title: null, sizes: null, nameFontPt: 18, sizesFontPt: 14 },
    DEFAULT_TAPE_TEXT,
  );
  assert.equal(fonts.name, 18);
  assert.equal(fonts.sizes, 14);
});

test("без своих кеглей берутся общие", () => {
  const fonts = resolveTapeFonts(undefined, DEFAULT_TAPE_TEXT);
  assert.equal(fonts.name, DEFAULT_TAPE_TEXT.nameFontPt);
  assert.equal(fonts.sizes, DEFAULT_TAPE_TEXT.sizesFontPt);
});

/* ── правки ────────────────────────────────────────────────────── */

test("новая правка не затирает предыдущую", () => {
  const first = mergeTapeOverride(undefined, { title: "Своё" });
  const second = mergeTapeOverride(first, { nameFontPt: 18 });
  assert.equal(second.title, "Своё", "текст сохранился");
  assert.equal(second.nameFontPt, 18, "новый кегль применился");
  assert.equal(second.sizes, null, "размер остался из карточки");
});

test("пустая строка сохраняется как null — вернуть значение из карточки", () => {
  const merged = mergeTapeOverride(
    { title: "Своё", sizes: "500×300", nameFontPt: 18 },
    { title: "", sizes: "" },
  );
  assert.equal(merged.title, null);
  assert.equal(merged.sizes, null);
  assert.equal(merged.nameFontPt, 18, "кегль не потерялся");
});

test("сброс кеглей оставляет текст этикетки", () => {
  const reset = resetTapeOverrideFonts({
    title: "Своё",
    sizes: "500×300",
    nameFontPt: 18,
    sizesFontPt: 14,
  });
  assert.equal(reset.title, "Своё");
  assert.equal(reset.sizes, "500×300");
  assert.equal(reset.nameFontPt, undefined, "кегль сброшен");
  assert.equal(reset.sizesFontPt, undefined, "кегль сброшен");
});
