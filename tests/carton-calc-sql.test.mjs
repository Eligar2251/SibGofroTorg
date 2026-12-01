// =========================================================
// FILE: tests/carton-calc-sql.test.mjs
// Миграция калькулятора — на настоящем PostgreSQL.
//
// Разбор SQL (libpg-query) проверяет только внешнюю оболочку оператора.
// Тело DO-блока для него — обычная строка, поэтому синтаксис внутри
// он не видит: ошибка в PL/pgSQL всплывает только при выполнении.
// Так и вышло — блок переноса не запускался, а проверка его «разбора»
// была зелёной.
//
// Здесь миграция выполняется по-настоящему (PGlite — это PostgreSQL,
// собранный в WebAssembly). Проверяем и запуск, и перенос данных.
//
// Запуск: npm run test:carton-calc
// =========================================================

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

const ROOT = process.cwd();
const MIGRATION = path.join(ROOT, "supabase/migration_carton_calc.sql");

/** Базовая схема, на которой живёт приложение. */
const BASE_SCHEMA = `
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);
DROP TRIGGER IF EXISTS trg_settings_updated ON settings;
CREATE TRIGGER trg_settings_updated BEFORE UPDATE ON settings
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
`;

/** Старая база калькулятора — ровно то, что пишет приложение. */
const LEGACY = {
  version: 1,
  boards: [
    { id: "b-t22b", name: "Т22 B", pricePerM2: 145, purchasePerM2: 116, wave: "B", layers: 3 },
    { id: "b-t32bc", name: "Т32 BC", pricePerM2: 198, purchasePerM2: 158, wave: "BC", layers: 5 },
  ],
  dies: [
    { id: "d-1", name: "Коробка 300×200", a: 300, b: 200 },
    { id: "d-2", name: "Крышка", a: 500, b: 300, note: "мелкая" },
  ],
  formats: [
    {
      id: "f-1",
      name: "2050×1200",
      w: 2050,
      l: 1200,
      areaM2: 2.46,
      purchasePrice: 300,
      price: 420,
      boardName: "Т32 BC",
    },
    { id: "f-2", name: "1000×1200", w: 1000, l: 1200, areaM2: 1.2, purchasePrice: 0, price: 0, boardName: "" },
  ],
};

/** Чистая база со старой записью калькулятора (или без неё). */
async function freshDb({ legacy = LEGACY, raw = null } = {}) {
  const db = await PGlite.create({ extensions: { pgcrypto } });
  await db.exec(BASE_SCHEMA);
  if (raw !== null) {
    await db.query(
      "INSERT INTO settings (key, value) VALUES ('carton_calc_database', $1)",
      [raw],
    );
  } else if (legacy !== null) {
    await db.query(
      "INSERT INTO settings (key, value) VALUES ('carton_calc_database', $1)",
      [JSON.stringify(legacy)],
    );
  }
  return db;
}

/** Выполняет файл миграции целиком. */
async function applyMigration(db) {
  const sql = fs.readFileSync(MIGRATION, "utf8");
  await db.exec(sql);
}

async function counts(db) {
  const b = await db.query("SELECT COUNT(*)::int n FROM carton_calc_boards");
  const d = await db.query("SELECT COUNT(*)::int n FROM carton_calc_dies");
  const s = await db.query("SELECT COUNT(*)::int n FROM carton_calc_sheets");
  return [b.rows[0].n, d.rows[0].n, s.rows[0].n];
}

/* ── миграция выполняется ───────────────────────────────────────── */

test("миграция выполняется на настоящем PostgreSQL без ошибок", { timeout: 60000 }, async () => {
  const db = await freshDb();
  try {
    await applyMigration(db);
    const t = await db.query(
      "SELECT COUNT(*)::int n FROM information_schema.tables WHERE table_schema='public' AND table_name LIKE 'carton_calc_%'",
    );
    assert.equal(t.rows[0].n, 3, "созданы все три таблицы");
  } finally {
    await db.close();
  }
});

test("перенос переносит всю старую базу в таблицы", { timeout: 60000 }, async () => {
  const db = await freshDb();
  try {
    await applyMigration(db);
    assert.deepEqual(await counts(db), [2, 2, 2], "все записи на местах");

    const boards = await db.query(
      "SELECT name, price_per_m2, purchase_per_m2, wave, layers FROM carton_calc_boards ORDER BY name",
    );
    assert.equal(boards.rows[0].name, "Т22 B");
    assert.equal(boards.rows[0].price_per_m2, "145.00", "цена за м²");
    assert.equal(boards.rows[0].purchase_per_m2, "116.00", "закупочная цена");
    assert.equal(boards.rows[0].wave, "B");
    assert.equal(boards.rows[0].layers, 3);

    const dies = await db.query(
      "SELECT name, a_mm, b_mm, note FROM carton_calc_dies ORDER BY name",
    );
    assert.equal(dies.rows[0].a_mm, "300.00", "сторона A");
    assert.equal(dies.rows[0].b_mm, "200.00", "сторона B");
    assert.equal(dies.rows[1].note, "мелкая", "заметка");

    const sheets = await db.query(
      "SELECT name, w_mm, l_mm, area_m2, purchase_price, price, board_name FROM carton_calc_sheets ORDER BY name",
    );
    assert.equal(sheets.rows[1].w_mm, "2050.00");
    assert.equal(sheets.rows[1].l_mm, "1200.00");
    assert.equal(sheets.rows[1].area_m2, "2.460000", "площадь посчитана из габарита");
    assert.equal(sheets.rows[1].purchase_price, "300.00", "закупка листа");
    assert.equal(sheets.rows[1].price, "420.00", "цена листа");
    assert.equal(sheets.rows[1].board_name, "Т32 BC", "марка по умолчанию");
  } finally {
    await db.close();
  }
});

/* ── повторный запуск ───────────────────────────────────────────── */

test("повторный запуск не дублирует записи", { timeout: 60000 }, async () => {
  const db = await freshDb();
  try {
    await applyMigration(db);
    await applyMigration(db);
    await applyMigration(db);
    assert.deepEqual(await counts(db), [2, 2, 2], "после трёх запусков всё то же");
  } finally {
    await db.close();
  }
});

test("если базу заполнили вручную, перенос её не трогает", { timeout: 60000 }, async () => {
  const db = await freshDb();
  try {
    await applyMigration(db);
    await db.exec("DELETE FROM carton_calc_boards");
    await db.exec("DELETE FROM carton_calc_dies");
    await db.exec("DELETE FROM carton_calc_sheets");
    await db.exec(
      "INSERT INTO carton_calc_boards (name, price_per_m2) VALUES ('Своя марка', 100)",
    );
    await db.exec("DELETE FROM settings WHERE key = 'carton_calc_migrated_at'");
    await applyMigration(db);
    assert.deepEqual(await counts(db), [1, 0, 0], "своя марка на месте, чужие не добавились");
    const marker = await db.query(
      "SELECT COUNT(*)::int n FROM settings WHERE key = 'carton_calc_migrated_at'",
    );
    assert.equal(marker.rows[0].n, 1, "метка поставлена снова");
  } finally {
    await db.close();
  }
});

/* ── битые данные не должны срывать миграцию ────────────────────── */

test("старой базы нет — миграция проходит, таблицы пусты", { timeout: 60000 }, async () => {
  const db = await freshDb({ legacy: null });
  try {
    await applyMigration(db);
    assert.deepEqual(await counts(db), [0, 0, 0]);
  } finally {
    await db.close();
  }
});

test("битый JSON не срывает миграцию", { timeout: 60000 }, async () => {
  const db = await freshDb({ raw: "{это не json" });
  try {
    await applyMigration(db);
    assert.deepEqual(await counts(db), [0, 0, 0], "таблицы пусты, ошибки нет");
  } finally {
    await db.close();
  }
});

test("JSON не-объект не срывает миграцию", { timeout: 60000 }, async () => {
  const db = await freshDb({ raw: "[1,2,3]" });
  try {
    await applyMigration(db);
    assert.deepEqual(await counts(db), [0, 0, 0]);
  } finally {
    await db.close();
  }
});

test("мусор в числах превращается в ноль, а не в ошибку", { timeout: 60000 }, async () => {
  const db = await freshDb({
    legacy: {
      version: 1,
      boards: [
        { id: "x", name: "Битая", pricePerM2: "abc", purchasePerM2: "", wave: "B", layers: "много" },
      ],
      dies: [{ id: "y", name: "Без габарита", a: 0, b: 0 }],
      formats: [{ id: "z", name: "Мусор", w: "не число", l: null }],
    },
  });
  try {
    await applyMigration(db);
    const boards = await db.query(
      "SELECT price_per_m2, purchase_per_m2, layers FROM carton_calc_boards",
    );
    assert.equal(boards.rows[0].price_per_m2, "0.00", "битая цена → 0");
    assert.equal(boards.rows[0].purchase_per_m2, "0.00");
    assert.equal(boards.rows[0].layers, 0, "битые слои → 0");

    const dies = await db.query("SELECT COUNT(*)::int n FROM carton_calc_dies");
    assert.equal(dies.rows[0].n, 0, "штанцформа без габарита пропущена");

    const sheets = await db.query("SELECT COUNT(*)::int n FROM carton_calc_sheets");
    assert.equal(sheets.rows[0].n, 0, "лист без габарита пропущен");
  } finally {
    await db.close();
  }
});

/* ── защита таблиц ──────────────────────────────────────────────── */

test("RLS включён, а политик для anon нет", { timeout: 60000 }, async () => {
  const db = await freshDb();
  try {
    await applyMigration(db);
    const rls = await db.query(
      "SELECT relname, relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND relname LIKE 'carton_calc_%' ORDER BY relname",
    );
    assert.equal(rls.rows.length, 3);
    for (const row of rls.rows) {
      assert.equal(row.relrowsecurity, true, `RLS включён на ${row.relname}`);
    }
    const policies = await db.query(
      "SELECT COUNT(*)::int n FROM pg_policies WHERE tablename LIKE 'carton_calc_%'",
    );
    assert.equal(policies.rows[0].n, 0, "клиентских политик нет — пишем через service_role");
  } finally {
    await db.close();
  }
});
