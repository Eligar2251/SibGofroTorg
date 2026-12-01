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
  dieFromRow,
  dieToRow,
  formatFromRow,
  formatToRow,
} from "../src/lib/carton-calc-db.ts";

const TOL = 1e-9;
const NOW = "2026-11-24T00:00:00.000Z";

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

/* ── листы ─────────────────────────────────────────────────────── */

test("строка листа → запись базы: марка и цена за лист", () => {
  const format = formatFromRow({
    id: "f-1",
    name: "2050×1200",
    board_name: "Т32 BC",
    w_mm: "2050",
    l_mm: "1200",
    area_m2: "2.460000",
    price: "420",
    price_per_m2: "170.7317",
  });
  assert.equal(format.name, "2050×1200");
  assert.equal(format.boardName, "Т32 BC");
  assert.equal(format.w, 2050);
  assert.equal(format.l, 1200);
  assert.equal(format.price, 420);
});

test("строка листа без цены → цена 0, а не ошибка", () => {
  const format = formatFromRow({
    id: "f-2",
    name: "1000×1200",
    board_name: null,
    w_mm: 1000,
    l_mm: 1200,
    area_m2: "1.200000",
    price: null,
    price_per_m2: null,
  });
  assert.equal(format.price, 0);
  assert.equal(format.boardName, "");
});

test("запись базы → строка листа: площадь и цена за м² пересчитываются", () => {
  const row = formatToRow(
    {
      id: "f-1",
      name: "2050×1200",
      boardName: "Т32 BC",
      w: 2050,
      l: 1200,
      price: 420,
    },
    1,
    NOW,
  );
  assert.equal(row.name, "2050×1200");
  assert.equal(row.board_name, "Т32 BC");
  assert.equal(row.w_mm, 2050);
  assert.equal(row.l_mm, 1200);
  assert.ok(
    Math.abs(row.area_m2 - 2.46) < TOL,
    "площадь всегда пересчитывается из габарита",
  );
  assert.ok(
    Math.abs(row.price_per_m2 - 420 / 2.46) < 1e-4,
    "цена за м² всегда пересчитывается из цены листа",
  );
  assert.equal(row.price, 420);
  assert.equal(row.sort_order, 1);
  assert.equal(row.is_active, true);
});

test("лист без цены пишется как null, производные — нули", () => {
  const row = formatToRow(
    {
      id: "f-2",
      name: "800×1200",
      boardName: "",
      w: 800,
      l: 1200,
      price: 0,
    },
    0,
    NOW,
  );
  assert.equal(row.price, null, "нулевая цена пишется как null");
  assert.equal(row.price_per_m2, null);
  assert.ok(Math.abs(row.area_m2 - 0.96) < TOL, "площадь считается всегда");
});

/* ── идентификаторы строк ─────────────────────────────────────── */

const UUID = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";

test("UUID сохраняется при записи — строка не меняет идентичность", () => {
  const row = formatToRow(
    {
      id: UUID,
      name: "2050×1200",
      boardName: "Т32 BC",
      w: 2050,
      l: 1200,
      price: 420,
    },
    0,
    NOW,
  );
  assert.equal(row.id, UUID, "UUID должен сохраниться");
});

test("старый строковый id не идёт в колонку UUID — Postgres сгенерирует свой", () => {
  const row = formatToRow(
    {
      id: "f-t22b",
      name: "2050×1200",
      boardName: "Т32 BC",
      w: 2050,
      l: 1200,
      price: 420,
    },
    0,
    NOW,
  );
  assert.equal(row.id, undefined, "не-UUID не должен попадать в колонку id");
});

test("пустой id тоже пропускается", () => {
  const row = dieToRow(
    { id: "", name: "Крышка", a: 500, b: 300 },
    0,
    NOW,
  );
  assert.equal(row.id, undefined);
});

/* ── круг: запись → строка → запись ────────────────────────────── */

test("лист выдерживает круг запись → строка → запись", () => {
  const original = {
    id: "f-1",
    name: "2050×1200",
    boardName: "Т32 BC",
    w: 2050,
    l: 1200,
    price: 420,
  };
  const row = formatToRow(original, 0, NOW);
  const back = formatFromRow({
    id: original.id,
    name: row.name,
    board_name: row.board_name,
    w_mm: row.w_mm,
    l_mm: row.l_mm,
    area_m2: row.area_m2,
    price: row.price,
    price_per_m2: row.price_per_m2,
  });
  assert.deepEqual(back, original);
});
