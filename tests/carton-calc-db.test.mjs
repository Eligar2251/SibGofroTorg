// =========================================================
// FILE: tests/carton-calc-db.test.mjs
// Проверки серверной части базы калькулятора гофрокартона:
//
//   • лист разбирается: название, марка, габарит и цена за лист;
//   • всё, что человек не вводит (площадь, цена за м²), считается
//     само и не может разойтись с габаритом;
//   • база, пришедшая со старой схемы, разбирается без потерь;
//   • пустая база остаётся пустой (если человек удалил всё осознанно).
//
// Запуск: npm run test:carton-calc
// =========================================================

import test from "node:test";
import assert from "node:assert/strict";

import {
  blankDatabase,
  emptyDatabase,
  parseDatabase,
  parseDatabaseStrict,
  parseDie,
  parseFormat,
  serializeDatabase,
  DEFAULT_DIES,
  DEFAULT_FORMATS,
} from "../src/lib/carton-calc/database.ts";
import {
  formatAreaM2,
  formatPricePerM2,
  formatSheetPrice,
  sheetAreaM2,
  sheetPricePerM2,
} from "../src/lib/carton-calc/pricing.ts";

const TOL = 1e-9;

/* ── разбор отдельных записей ─────────────────────────────────── */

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

test("лист: марка и цена за лист читаются из базы", () => {
  const format = parseFormat({
    id: "f-2",
    name: "2050×1200",
    boardName: "Т32 BC",
    w: 2050,
    l: 1200,
    price: 420,
  });
  assert.ok(format);
  assert.equal(format.name, "2050×1200");
  assert.equal(format.boardName, "Т32 BC");
  assert.equal(format.w, 2050);
  assert.equal(format.l, 1200);
  assert.equal(format.price, 420);
});

test("лист без габарита — отбрасывается", () => {
  assert.equal(parseFormat({ id: "f-3", name: "Пустой", w: 0, l: 0 }), null);
});

test("лист без названия — получает название по габариту", () => {
  const format = parseFormat({ id: "f-4", w: 1000, l: 1200, price: 180 });
  assert.ok(format);
  assert.equal(format.name, "1000×1200");
});

test("марка листа читается и из старого поля board_name", () => {
  const format = parseFormat({
    id: "f-5",
    name: "2050×1200",
    board_name: "Т23 C",
    w: 2050,
    l: 1200,
    price: 420,
  });
  assert.ok(format);
  assert.equal(format.boardName, "Т23 C");
});

/* ── база целиком ─────────────────────────────────────────────── */

test("база по умолчанию: штанцформы и листы на месте", () => {
  const db = emptyDatabase();
  assert.equal(db.dies.length, DEFAULT_DIES.length);
  assert.equal(db.formats.length, DEFAULT_FORMATS.length);
  // У каждого листа есть габарит — без него он не годится.
  for (const f of db.formats) {
    assert.ok(f.w > 0 && f.l > 0, `у листа ${f.name} должен быть габарит`);
  }
});

test("старая база разбирается и дополняется", () => {
  // Так выглядела база до переезда на новую модель: марки отдельно,
  // у листов нет ни марки, ни цены.
  const legacy = {
    version: 1,
    boards: [{ id: "b-t22b", name: "Т22 B", pricePerM2: 145, wave: "B", layers: 3 }],
    dies: [{ id: "d-300x200", name: "Коробка 300×200", a: 300, b: 200 }],
    formats: [{ id: "f-1000x1200", name: "1000×1200", w: 1000, l: 1200 }],
  };
  const db = parseDatabase(legacy);
  assert.equal(db.dies.length, 1);
  assert.equal(db.formats.length, 1);
  assert.equal(db.formats[0].price, 0, "цены не было — значит ноль");
  assert.equal(db.formats[0].boardName, "", "марки не было — значит пусто");
});

test("битая база не ломает приложение — возвращаются дефолты", () => {
  const db = parseDatabase("{ это не json");
  assert.ok(db.dies.length > 0);
  assert.ok(db.formats.length > 0);
});

test("пустая база остаётся пустой, когда её удалили осознанно", () => {
  const db = parseDatabaseStrict({ version: 1, dies: [], formats: [] });
  assert.equal(db.dies.length, 0);
  assert.equal(db.formats.length, 0);
});

test("база переживает круг: JSON → разбор → JSON → разбор", () => {
  const db = emptyDatabase();
  db.formats[0].price = 250;
  db.formats[0].boardName = "Т32 BC";
  const restored = parseDatabase(serializeDatabase(db));
  assert.equal(restored.formats[0].price, 250);
  assert.equal(restored.formats[0].boardName, "Т32 BC");
  assert.deepEqual(restored, db);
});

/* ── пустая база: человек заводит всё с нуля ─────────────────── */

test("пустая база пуста: ни листов, ни штанцформ", () => {
  const db = blankDatabase();
  assert.equal(db.dies.length, 0, "штанцформ нет");
  assert.equal(db.formats.length, 0, "листов нет");
});

test("пустой список в базе остаётся пустым — стартовый набор не возвращается", () => {
  const db = parseDatabaseStrict({ version: 1, dies: [], formats: [] });
  assert.equal(db.dies.length, 0, "штанцформы не подставились");
  assert.equal(db.formats.length, 0, "листы не подставились");
});

test("пустая база переживает круг: JSON → разбор → JSON → разбор", () => {
  const db = blankDatabase();
  const restored = parseDatabaseStrict(serializeDatabase(db));
  assert.equal(restored.formats.length, 0);
  assert.equal(restored.dies.length, 0);
});

/* ── деньги: всё считается от цены за лист ──────────────────── */

test("площадь листа считается как W×L", () => {
  assert.ok(Math.abs(sheetAreaM2(1000, 1200) - 1.2) < TOL);
  assert.ok(Math.abs(sheetAreaM2(2050, 1200) - 2.46) < TOL);
});

test("цена за м² считается из цены за лист", () => {
  // Лист 1000×1200 стоит 180 ₽ → 180 / 1,2 = 150 ₽/м²
  assert.ok(Math.abs(sheetPricePerM2(180, 1.2) - 150) < TOL);
  assert.ok(Math.abs(sheetPricePerM2(420, 2.46) - 170.73170731707316) < TOL);
});

test("лист без площади не даёт цены за м², но и не ломает расчёт", () => {
  assert.equal(sheetPricePerM2(180, 0), 0);
});

test("формат листа: площадь и цена за м² считаются сами", () => {
  const format = { id: "f", name: "1000×1200", boardName: "Т22 B", w: 1000, l: 1200, price: 180 };
  assert.ok(Math.abs(formatAreaM2(format) - 1.2) < TOL);
  assert.ok(Math.abs(formatPricePerM2(format) - 150) < TOL);
  assert.equal(formatSheetPrice(format), 180);
});

test("цена листа — это и есть заданная цена", () => {
  assert.equal(formatSheetPrice({ price: 420 }), 420);
  assert.equal(formatSheetPrice({ price: 0 }), 0);
});
