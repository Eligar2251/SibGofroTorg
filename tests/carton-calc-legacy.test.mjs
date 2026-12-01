// =========================================================
// FILE: tests/carton-calc-legacy.test.mjs
// Импорт файла СТАРОЙ программы калькулятора гофрокартона.
//
// Главная беда была в том, что обычный разбор базы не знал про
// «entries» и «priceLists»: такой файл выглядел как пустая база, и
// человек получал «успешный» импорт с дефолтами вместо своих данных.
//
// Здесь проверяется, что:
//   • старый файл узнаётся и его листы переезжают в базу;
//   • прайсы (priceLists) тоже становятся листами, а не теряются;
//   • отчёт честно говорит, что было в файле и что не перенеслось;
//   • файл, который не наш, не выдаётся за успешный импорт.
//
// Запуск: npm run test:carton-calc
// =========================================================

import test from "node:test";
import assert from "node:assert/strict";

import {
  emptyDatabase,
  parseDatabase,
  parseDatabaseWithReport,
  serializeDatabase,
} from "../src/lib/carton-calc/database.ts";
import {
  importLegacyDatabase,
  looksLikeLegacy,
} from "../src/lib/carton-calc/legacy.ts";

/** Старый файл: листы в «entries». */
const LEGACY_ENTRIES = {
  app: "carton-calc",
  version: 2,
  entries: [
    { id: "e-1", name: "2050×1200", boardName: "Т32 BC", w: 2050, l: 1200, price: 420 },
    { id: "e-2", name: "1000×1200", boardName: "Т22 B", w: 1000, l: 1200, price: 180 },
  ],
  calcs: [{ name: "Коробка 300×200", qty: 1000 }],
  fields: {
    formatId: "e-1",
    customW: 1200,
    customL: 800,
    gap: 3,
    edge: 5,
    mode: "smart",
    qty: 500,
    work: 200,
    rows: [{ dieId: "d-1", demand: 10, allowRotate: true }],
  },
};

/** Старый файл: листы внутри прайсов. */
const LEGACY_PRICE_LISTS = {
  app: "carton-calc",
  version: 2,
  priceLists: [
    {
      id: "p-1",
      name: "Т32 BC",
      entries: [{ id: "pe-1", name: "2050×1200", w: 2050, l: 1200, price: 420 }],
    },
    {
      id: "p-2",
      name: "Т22 B",
      entries: [{ id: "pe-2", name: "1000×1200", w: 1000, l: 1200, price: 180 }],
    },
  ],
};

/* ── узнавание ─────────────────────────────────────────────────── */

test("старый файл узнаётся по app и по разделам", () => {
  assert.equal(looksLikeLegacy(LEGACY_ENTRIES), true);
  assert.equal(looksLikeLegacy(LEGACY_PRICE_LISTS), true);
  assert.equal(looksLikeLegacy({ version: 1, dies: [], formats: [] }), false);
  assert.equal(looksLikeLegacy(null), false);
  assert.equal(looksLikeLegacy("строка"), false);
});

test("отчёт говорит, что файл старый", () => {
  const { report } = parseDatabaseWithReport(LEGACY_ENTRIES);
  assert.equal(report.format, "legacy-v2");
  assert.equal(report.formats, 2, "оба листа из файла");
  assert.equal(report.calcs.length, 1, "сохранённые расчёты не потеряны");
  assert.ok(
    report.ignored.some((line) => line.includes("расчёты")),
    "про сохранённые расчёты сказано честно",
  );
});

/* ── перенос ───────────────────────────────────────────────────── */

test("листы из entries переезжают в базу — не дефолты", () => {
  const { database, report } = parseDatabaseWithReport(LEGACY_ENTRIES);
  assert.equal(report.format, "legacy-v2");
  assert.equal(database.formats.length, 2, "листы из файла, а не дефолтные");
  assert.equal(database.formats[0].name, "2050×1200");
  assert.equal(database.formats[0].boardName, "Т32 BC");
  assert.equal(database.formats[0].price, 420, "цена за лист сохранена");
  assert.equal(database.formats[1].price, 180);
});

test("прайсы (priceLists) становятся листами с маркой прайса", () => {
  const { database, report } = parseDatabaseWithReport(LEGACY_PRICE_LISTS);
  assert.equal(report.format, "legacy-v2");
  assert.equal(database.formats.length, 2, "записи прайсов не потеряны");
  const first = database.formats[0];
  assert.equal(first.name, "2050×1200");
  assert.equal(first.boardName, "Т32 BC", "марка — название прайса");
  assert.equal(first.price, 420);
  assert.equal(database.formats[1].boardName, "Т22 B");
});

test("в отчёте видно, сколько чего перенесено", () => {
  const { report } = parseDatabaseWithReport(LEGACY_ENTRIES);
  assert.ok(report.notes.length > 0, "отчёт не пустой");
  assert.ok(
    report.notes.some((n) => n.includes("entries")),
    "сказано, откуда взялись листы",
  );
});

test("расчёт из старого файла восстанавливается", () => {
  const { report } = parseDatabaseWithReport(LEGACY_ENTRIES);
  assert.ok(report.calcState, "состояние расчёта разобрано");
  assert.equal(report.calcState.formatId, "e-1");
  assert.equal(report.calcState.gap, 3);
  assert.equal(report.calcState.edge, 5);
  assert.equal(report.calcState.qty, 500);
  assert.equal(report.calcState.rows.length, 1);
  assert.equal(report.calcState.rows[0].dieId, "d-1");
});

test("штанцформ в старом файле нет — свои не затираются", () => {
  // Текущая база человека: со своими штанцформами.
  const current = {
    ...emptyDatabase(),
    dies: [{ id: "d-mine", name: "Моя коробка", a: 123, b: 456, note: "" }],
  };
  const { database } = parseDatabaseWithReport(LEGACY_ENTRIES, {
    fallback: current,
  });
  assert.equal(database.dies.length, 1);
  assert.equal(database.dies[0].id, "d-mine", "своя штанцформа на месте");
  assert.equal(database.formats.length, 2, "листы взяты из файла");
});

test("файл не наш — отчёт честно говорит «не наш»", () => {
  const { report } = parseDatabaseWithReport({ hello: "world" });
  assert.equal(report.format, "unknown");
  assert.equal(report.formats, 0);
  assert.equal(report.dies, 0);
});

test("битый JSON не превращается в «успешный импорт»", () => {
  const { report } = parseDatabaseWithReport("{ это не json");
  assert.equal(report.format, "unknown");
});

test("мусор в листах старого файла отбрасывается, а не ломает импорт", () => {
  const legacy = {
    app: "carton-calc",
    version: 2,
    entries: [
      { id: "ok", name: "Нормальный", w: 1000, l: 1200, price: 100 },
      { id: "bad", name: "Без габарита", w: 0, l: 0, price: 50 },
      { id: "nan", name: "Мусор", w: "не число", l: null },
    ],
  };
  const { database, report } = parseDatabaseWithReport(legacy);
  assert.equal(report.formats, 1, "остался только нормальный лист");
  assert.equal(database.formats[0].name, "Нормальный");
});

test("цена за м² пересчитывается в цену листа", () => {
  const legacy = {
    app: "carton-calc",
    version: 2,
    entries: [
      { id: "m2", name: "1000×1200", w: 1000, l: 1200, pricePerM2: 150 },
    ],
  };
  const { database } = parseDatabaseWithReport(legacy);
  assert.equal(database.formats.length, 1);
  assert.ok(
    Math.abs(database.formats[0].price - 180) < 1e-9,
    "150 ₽/м² × 1,2 м² = 180 ₽ за лист",
  );
});

test("импорт напрямую: прайсы и расчёты остаются в отчёте", () => {
  const result = importLegacyDatabase(LEGACY_PRICE_LISTS);
  assert.equal(result.formats.length, 2);
  assert.equal(result.priceLists.length, 2, "прайсы сохранены как есть");
  assert.equal(result.calcs.length, 0);
});

/* ── наш формат не сломан ─────────────────────────────────────── */

test("текущий формат по-прежнему разбирается как текущий", () => {
  const db = emptyDatabase();
  db.formats[0].price = 250;
  const { database, report } = parseDatabaseWithReport(serializeDatabase(db));
  assert.equal(report.format, "current");
  assert.equal(database.formats[0].price, 250);
});

test("разбор базы без отчёта работает как раньше", () => {
  const db = parseDatabase(LEGACY_ENTRIES);
  assert.equal(db.formats.length, 2);
  assert.equal(db.formats[0].price, 420);
});
