// =========================================================
// FILE: tests/carton-calc-db.test.mjs
// Проверки серверной части базы калькулятора гофрокартона:
//
//   • новые поля (закупочная цена, цена листа, площадь м²) читаются
//     и пишутся без потерь;
//   • база, пришедшая со старой схемы (без новых полей), разбирается
//     и дополняется значениями по умолчанию;
//   • пустая база остаётся пустой (если человек удалил всё осознанно).
//
// Запуск: npm run test:carton-calc
// =========================================================

import test from "node:test";
import assert from "node:assert/strict";

import {
  emptyDatabase,
  parseBoard,
  parseDatabase,
  parseDatabaseStrict,
  parseDie,
  parseFormat,
  serializeDatabase,
  DEFAULT_BOARDS,
  DEFAULT_DIES,
  DEFAULT_FORMATS,
} from "../src/lib/carton-calc/database.ts";
import {
  formatPurchasePrice,
  formatSheetPrice,
  boardSheetPrice,
  sheetMarginPercent,
  sheetAreaM2,
} from "../src/lib/carton-calc/pricing.ts";

const TOL = 1e-9;

/* ── разбор отдельных записей ─────────────────────────────────── */

test("марка картона: закупочная цена читается из базы", () => {
  const board = parseBoard({
    id: "b-1",
    name: "Т22 B",
    pricePerM2: 145,
    purchasePerM2: 116,
    wave: "B",
    layers: 3,
  });
  assert.ok(board);
  assert.equal(board.pricePerM2, 145);
  assert.equal(board.purchasePerM2, 116);
  assert.equal(board.wave, "B");
  assert.equal(board.layers, 3);
});

test("марка картона без закупки: берётся 80% от продажной цены", () => {
  const board = parseBoard({ id: "b-2", name: "Т23 C", pricePerM2: 100 });
  assert.ok(board);
  assert.equal(board.purchasePerM2, 80);
});

test("марка картона без цены — отбрасывается", () => {
  assert.equal(parseBoard({ id: "b-3", name: "Без цены" }), null);
  assert.equal(parseBoard({ id: "b-4", name: "Ноль", pricePerM2: 0 }), null);
});

test("штанцформа: название и размеры сохраняются", () => {
  const die = parseDie({ id: "d-1", name: "Коробка 300×200", a: 300, b: 200 });
  assert.ok(die);
  assert.equal(die.name, "Коробка 300×200");
  assert.equal(die.a, 300);
  assert.equal(die.b, 200);
});

test("штанцформа без габарита — отбрасывается", () => {
  assert.equal(parseDie({ id: "d-2", name: "Пустая", a: 0, b: 0 }), null);
  assert.equal(parseDie({ id: "d-3", name: "Без B", a: 300, b: 0 }), null);
});

test("формат листа: площадь считается из габарита", () => {
  const format = parseFormat({ id: "f-1", name: "1200×800", w: 1200, l: 800 });
  assert.ok(format);
  assert.equal(format.w, 1200);
  assert.equal(format.l, 800);
  assert.ok(Math.abs(format.areaM2 - 0.96) < TOL, "1200×800 = 0,96 м²");
});

test("формат листа: заданная площадь и цены сохраняются", () => {
  const format = parseFormat({
    id: "f-2",
    name: "2050×1200",
    w: 2050,
    l: 1200,
    areaM2: 2.46,
    purchasePrice: 300,
    price: 420,
    boardName: "Т32 BC",
  });
  assert.ok(format);
  assert.ok(Math.abs(format.areaM2 - 2.46) < TOL);
  assert.equal(format.purchasePrice, 300);
  assert.equal(format.price, 420);
  assert.equal(format.boardName, "Т32 BC");
});

test("формат листа без габарита — отбрасывается", () => {
  assert.equal(parseFormat({ id: "f-3", name: "Пустой", w: 0, l: 0 }), null);
});

/* ── база целиком ─────────────────────────────────────────────── */

test("база по умолчанию: марки, штанцформы и форматы на месте", () => {
  const db = emptyDatabase();
  assert.equal(db.boards.length, DEFAULT_BOARDS.length);
  assert.equal(db.dies.length, DEFAULT_DIES.length);
  assert.equal(db.formats.length, DEFAULT_FORMATS.length);
  // У каждой марки есть закупочная цена, у каждого листа — площадь.
  for (const b of db.boards) {
    assert.ok(b.purchasePerM2 > 0, `у марки ${b.name} должна быть закупка`);
  }
  for (const f of db.formats) {
    assert.ok(f.areaM2 > 0, `у листа ${f.name} должна быть площадь`);
  }
});

test("старая база без новых полей разбирается и дополняется", () => {
  // Так выглядела база до миграции: без закупки, без цен листа.
  const legacy = {
    version: 1,
    boards: [{ id: "b-t22b", name: "Т22 B", pricePerM2: 145, wave: "B", layers: 3 }],
    dies: [{ id: "d-300x200", name: "Коробка 300×200", a: 300, b: 200 }],
    formats: [{ id: "f-1000x1200", name: "1000×1200", w: 1000, l: 1200 }],
  };
  const db = parseDatabase(legacy);
  assert.equal(db.boards.length, 1);
  assert.equal(db.boards[0].purchasePerM2, 116, "закупка дополнена");
  assert.equal(db.dies.length, 1);
  assert.equal(db.formats.length, 1);
  assert.ok(Math.abs(db.formats[0].areaM2 - 1.2) < TOL, "площадь посчитана");
  assert.equal(db.formats[0].price, 0);
});

test("битая база не ломает приложение — возвращаются дефолты", () => {
  const db = parseDatabase("{ это не json");
  assert.ok(db.boards.length > 0);
  assert.ok(db.dies.length > 0);
  assert.ok(db.formats.length > 0);
});

test("пустая база остаётся пустой, когда её удалили осознанно", () => {
  const db = parseDatabaseStrict({ version: 1, boards: [], dies: [], formats: [] });
  assert.equal(db.boards.length, 0);
  assert.equal(db.dies.length, 0);
  assert.equal(db.formats.length, 0);
});

test("база переживает круг: JSON → разбор → JSON → разбор", () => {
  const db = emptyDatabase();
  db.boards[0].purchasePerM2 = 111;
  db.formats[0].price = 250;
  db.formats[0].purchasePrice = 200;
  const restored = parseDatabase(serializeDatabase(db));
  assert.equal(restored.boards[0].purchasePerM2, 111);
  assert.equal(restored.formats[0].price, 250);
  assert.equal(restored.formats[0].purchasePrice, 200);
  assert.deepEqual(restored, db);
});

/* ── деньги ───────────────────────────────────────────────────── */

test("цена листа: своя цена формата важнее цены за м²", () => {
  const board = { pricePerM2: 145, purchasePerM2: 116 };
  // Формат без своей цены — считаем из марки.
  const fromBoard = formatSheetPrice(board, { w: 1000, l: 1200, price: 0 });
  assert.ok(Math.abs(fromBoard - boardSheetPrice(board, 1000, 1200)) < TOL);
  assert.ok(Math.abs(fromBoard - 174) < TOL, "1,2 м² × 145 ₽ = 174 ₽");

  // Формат со своей ценой — берём её.
  const own = formatSheetPrice(board, { w: 1000, l: 1200, price: 180 });
  assert.equal(own, 180);
});

test("закупочная цена листа: своя закупка формата важнее марки", () => {
  const board = { pricePerM2: 145, purchasePerM2: 116 };
  const fromBoard = formatPurchasePrice(board, {
    w: 1000,
    l: 1200,
    purchasePrice: 0,
  });
  assert.ok(Math.abs(fromBoard - 139.2) < TOL, "1,2 м² × 116 ₽ = 139,20 ₽");

  const own = formatPurchasePrice(board, {
    w: 1000,
    l: 1200,
    purchasePrice: 135,
  });
  assert.equal(own, 135);
});

test("наценка считается от закупочной цены", () => {
  assert.ok(Math.abs(sheetMarginPercent(100, 150) - 50) < TOL);
  assert.ok(Math.abs(sheetMarginPercent(100, 100) - 0) < TOL);
  assert.ok(Math.abs(sheetMarginPercent(100, 80) + 20) < TOL, "минус — продаём дешевле");
  assert.equal(sheetMarginPercent(0, 150), 0, "без закупки наценки нет");
});

test("площадь листа считается как W×L", () => {
  assert.ok(Math.abs(sheetAreaM2(1000, 1200) - 1.2) < TOL);
  assert.ok(Math.abs(sheetAreaM2(2050, 1200) - 2.46) < TOL);
});
