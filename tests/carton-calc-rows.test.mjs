// =========================================================
// FILE: tests/carton-calc-rows.test.mjs
// Проверки маппинга «строка таблицы ↔ запись базы».
//
// Именно этот код пишет в Supabase и читает из неё. Ошибка в нём не
// видна на странице: база молча сохранится не с теми полями. Поэтому
// маппинг покрыт отдельно — он чистый, без базы.
//
// Запуск: npm run test:carton-calc
// =========================================================

import test from "node:test";
import assert from "node:assert/strict";

import {
  boardFromRow,
  boardToRow,
  dieFromRow,
  dieToRow,
  formatFromRow,
  formatToRow,
} from "../src/lib/carton-calc-db.ts";

const TOL = 1e-9;
const NOW = "2026-11-24T00:00:00.000Z";

/* ── марки картона ─────────────────────────────────────────────── */

test("строка марки → запись базы: все поля на месте", () => {
  const board = boardFromRow({
    id: "b-1",
    name: "Т22 B",
    price_per_m2: 145,
    purchase_per_m2: 116,
    wave: "B",
    layers: 3,
  });
  assert.equal(board.id, "b-1");
  assert.equal(board.name, "Т22 B");
  assert.equal(board.pricePerM2, 145);
  assert.equal(board.purchasePerM2, 116);
  assert.equal(board.wave, "B");
  assert.equal(board.layers, 3);
});

test("строка марки → запись базы: numeric приходит строкой", () => {
  // Supabase отдаёт numeric строкой, если клиент не приводит типы.
  const board = boardFromRow({
    id: "b-2",
    name: "Т32 BC",
    price_per_m2: "198.50",
    purchase_per_m2: "158",
    wave: "BC",
    layers: "5",
  });
  assert.equal(board.pricePerM2, 198.5);
  assert.equal(board.purchasePerM2, 158);
  assert.equal(board.layers, 5);
});

test("строка марки → запись базы: мусор не ломает разбор", () => {
  const board = boardFromRow({
    id: "b-3",
    name: "Битая",
    price_per_m2: "не число",
    purchase_per_m2: null,
    wave: null,
    layers: null,
  });
  assert.equal(board.pricePerM2, 0);
  assert.equal(board.purchasePerM2, 0);
  assert.equal(board.wave, "");
  assert.equal(board.layers, 0);
});

test("запись базы → строка марки: колонки называются как в миграции", () => {
  const row = boardToRow(
    {
      id: "b-1",
      name: "Т22 B",
      pricePerM2: 145,
      purchasePerM2: 116,
      wave: "B",
      layers: 3,
    },
    0,
    NOW,
  );
  assert.equal(row.name, "Т22 B");
  assert.equal(row.price_per_m2, 145);
  assert.equal(row.purchase_per_m2, 116);
  assert.equal(row.wave, "B");
  assert.equal(row.layers, 3);
  assert.equal(row.sort_order, 0);
  assert.equal(row.is_active, true);
  assert.equal(row.updated_at, NOW);
});

/* ── штанцформы ────────────────────────────────────────────────── */

test("строка штанцформы → запись базы", () => {
  const die = dieFromRow({
    id: "d-1",
    name: "Коробка 300×200",
    a_mm: "300",
    b_mm: "200",
    note: "Мелкая коробка",
  });
  assert.equal(die.name, "Коробка 300×200");
  assert.equal(die.a, 300);
  assert.equal(die.b, 200);
  assert.equal(die.note, "Мелкая коробка");
});

test("строка штанцформы без заметки → пустая заметка", () => {
  const die = dieFromRow({
    id: "d-2",
    name: "Крышка",
    a_mm: 500,
    b_mm: 300,
    note: null,
  });
  assert.equal(die.note, "");
});

test("запись базы → строка штанцформы", () => {
  const row = dieToRow(
    { id: "d-1", name: "Коробка 300×200", a: 300, b: 200, note: "Мелкая" },
    2,
    NOW,
  );
  assert.equal(row.name, "Коробка 300×200");
  assert.equal(row.a_mm, 300);
  assert.equal(row.b_mm, 200);
  assert.equal(row.note, "Мелкая");
  assert.equal(row.sort_order, 2);
});

/* ── форматы листа ─────────────────────────────────────────────── */

test("строка формата → запись базы: площадь и цены", () => {
  const format = formatFromRow({
    id: "f-1",
    name: "2050×1200",
    w_mm: "2050",
    l_mm: "1200",
    area_m2: "2.460000",
    purchase_price: "300",
    price: "420",
    board_name: "Т32 BC",
  });
  assert.equal(format.w, 2050);
  assert.equal(format.l, 1200);
  assert.ok(Math.abs(format.areaM2 - 2.46) < TOL);
  assert.equal(format.purchasePrice, 300);
  assert.equal(format.price, 420);
  assert.equal(format.boardName, "Т32 BC");
});

test("строка формата без площади → площадь считается из габарита", () => {
  const format = formatFromRow({
    id: "f-2",
    name: "1000×1200",
    w_mm: 1000,
    l_mm: 1200,
    area_m2: 0,
    purchase_price: null,
    price: null,
    board_name: null,
  });
  assert.ok(Math.abs(format.areaM2 - 1.2) < TOL, "площадь посчитана");
  assert.equal(format.purchasePrice, 0, "пустая закупка — ноль");
  assert.equal(format.price, 0, "пустая цена — ноль");
  assert.equal(format.boardName, "");
});

test("запись базы → строка формата: площадь пересчитывается, пустые цены — null", () => {
  const row = formatToRow(
    {
      id: "f-1",
      name: "2050×1200",
      w: 2050,
      l: 1200,
      areaM2: 99, // площадь в базе «не та» — пересчитываем
      purchasePrice: 0,
      price: 420,
      boardName: "Т32 BC",
    },
    1,
    NOW,
  );
  assert.ok(
    Math.abs(row.area_m2 - 2.46) < TOL,
    "площадь всегда пересчитывается из габарита",
  );
  assert.equal(row.purchase_price, null, "нулевая цена пишется как null");
  assert.equal(row.price, 420);
  assert.equal(row.board_name, "Т32 BC");
  assert.equal(row.sort_order, 1);
  assert.equal(row.is_active, true);
});

/* ── круг: запись → строка → запись ────────────────────────────── */

test("марка выдерживает круг запись → строка → запись", () => {
  const original = {
    id: "b-1",
    name: "Т22 B",
    pricePerM2: 145,
    purchasePerM2: 116,
    wave: "B",
    layers: 3,
  };
  const back = boardFromRow({
    id: original.id,
    name: boardToRow(original, 0, NOW).name,
    price_per_m2: boardToRow(original, 0, NOW).price_per_m2,
    purchase_per_m2: boardToRow(original, 0, NOW).purchase_per_m2,
    wave: boardToRow(original, 0, NOW).wave,
    layers: boardToRow(original, 0, NOW).layers,
  });
  assert.deepEqual(back, original);
});

test("формат листа выдерживает круг запись → строка → запись", () => {
  const original = {
    id: "f-1",
    name: "2050×1200",
    w: 2050,
    l: 1200,
    areaM2: 2.46,
    purchasePrice: 300,
    price: 420,
    boardName: "Т32 BC",
  };
  const row = formatToRow(original, 0, NOW);
  const back = formatFromRow({
    id: original.id,
    name: row.name,
    w_mm: row.w_mm,
    l_mm: row.l_mm,
    area_m2: row.area_m2,
    purchase_price: row.purchase_price,
    price: row.price,
    board_name: row.board_name,
  });
  assert.deepEqual(back, original);
});

/* ── идентификаторы строк ────────────────────────────────────────── */

const UUID = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";

test("UUID сохраняется при записи — строка не меняет идентичность", () => {
  const row = boardToRow(
    {
      id: UUID,
      name: "Т22 B",
      pricePerM2: 145,
      purchasePerM2: 116,
      wave: "B",
      layers: 3,
    },
    0,
    NOW,
  );
  assert.equal(row.id, UUID, "UUID должен сохраниться");
});

test("старый строковый id не идёт в колонку UUID — Postgres сгенерирует свой", () => {
  const row = boardToRow(
    {
      id: "b-t22b",
      name: "Т22 B",
      pricePerM2: 145,
      purchasePerM2: 0,
      wave: "B",
      layers: 3,
    },
    0,
    NOW,
  );
  assert.equal(row.id, undefined, "не-UUID не должен попадать в колонку id");
});

test("пустой id тоже пропускается", () => {
  const row = formatToRow(
    {
      id: "",
      name: "2050×1200",
      w: 2050,
      l: 1200,
      areaM2: 2.46,
      purchasePrice: 0,
      price: 0,
      boardName: "",
    },
    0,
    NOW,
  );
  assert.equal(row.id, undefined);
});
