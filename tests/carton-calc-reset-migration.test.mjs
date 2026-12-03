// =========================================================
// FILE: tests/carton-calc-reset-migration.test.mjs
// Пересборка таблиц калькулятора: supabase/migration_carton_calc_reset.sql
//
// ЗАЧЕМ ФАЙЛ
// На боевой базе запись падала с отказом:
//   duplicate key value violates unique constraint
//   "idx_carton_calc_sheets_client_id"
// — в таблицах скопились строки с одинаковым идентификатором.
// Пересборка (удалить таблицы → создать заново → вернуть базу из
// резервной копии в настройках) обязана:
//   • выполниться на настоящем PostgreSQL (PGlite) без ошибок;
//   • вернуть базу из настроек;
//   • схлопнуть повторяющиеся идентификаторы (иначе уникальный
//     индекс снова откажет);
//   • сохранить прежнее содержимое таблиц отдельной копией;
//   • быть идемпотентной: повторный запуск не плодит строки.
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
const RESET = path.join(ROOT, "supabase/migration_carton_calc_reset.sql");
const MIGRATION = path.join(ROOT, "supabase/migration_carton_calc.sql");

/** Базовая схема: функция триггера и таблица настроек. */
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
`;

/**
 * Таблицы калькулятора «в сломанном» виде:
 * уникального индекса по client_id нет, и один идентификатор
 * занимают две строки — ровно та картина, из-за которой запись
 * падала с «duplicate key value».
 */
const BROKEN_TABLES = `
CREATE TABLE carton_calc_sheets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  board_name TEXT NOT NULL DEFAULT '',
  w_mm NUMERIC(10,2) NOT NULL CHECK (w_mm > 0),
  l_mm NUMERIC(10,2) NOT NULL CHECK (l_mm > 0),
  area_m2 NUMERIC(12,6) NOT NULL DEFAULT 0,
  price_per_m2 NUMERIC(12,4) NOT NULL DEFAULT 0,
  price NUMERIC(14,2),
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  note TEXT,
  client_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE carton_calc_dies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  a_mm NUMERIC(10,2) NOT NULL CHECK (a_mm > 0),
  b_mm NUMERIC(10,2) NOT NULL CHECK (b_mm > 0),
  note TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  client_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;

const BACKUP = {
  version: 1,
  dies: [
    { id: "d-1", name: "Коробка 300×200", a: 300, b: 200, note: "" },
    { id: "d-2", name: "Крышка", a: 500, b: 300, note: "мелкая" },
  ],
  formats: [
    { id: "f-1", name: "2050×1200", boardName: "Т32 BC", w: 2050, l: 1200, price: 420 },
    { id: "f-2", name: "1000×1200", boardName: "Т22 B", w: 1000, l: 1200, price: 180 },
  ],
};

/** База с настройками и (по желанию) сломанными таблицами. */
async function freshDb({ backup = BACKUP, broken = true } = {}) {
  const db = await PGlite.create({ extensions: { pgcrypto } });
  await db.exec(BASE_SCHEMA);
  if (broken) {
    await db.exec(BROKEN_TABLES);
    // Один идентификатор — две строки: так выглядит поломанная база.
    await db.exec(`
      INSERT INTO carton_calc_sheets (name, w_mm, l_mm, client_id)
      VALUES ('2050×1200', 2050, 1200, 'f-1'), ('2050×1200 (копия)', 2050, 1200, 'f-1');
      INSERT INTO carton_calc_dies (name, a_mm, b_mm, client_id)
      VALUES ('Коробка 300×200', 300, 200, 'd-1'), ('Коробка 300×200 (копия)', 300, 200, 'd-1');
    `);
  }
  if (backup !== null) {
    await db.query(
      "INSERT INTO settings (key, value) VALUES ('carton_calc_database', $1)",
      [typeof backup === "string" ? backup : JSON.stringify(backup)],
    );
  }
  return db;
}

async function applyReset(db) {
  await db.exec(fs.readFileSync(RESET, "utf8"));
}

async function rows(db, table) {
  return (await db.query(`SELECT * FROM ${table} ORDER BY sort_order, name`)).rows;
}

/* ── пересборка работает ──────────────────────────────────────────── */

test("пересборка выполняется на настоящем PostgreSQL без ошибок", { timeout: 60000 }, async () => {
  const db = await freshDb();
  try {
    await applyReset(db);
    const t = await db.query(
      "SELECT COUNT(*)::int n FROM information_schema.tables WHERE table_schema='public' AND table_name LIKE 'carton_calc_%'",
    );
    assert.equal(t.rows[0].n, 2, "обе таблицы на месте");
  } finally {
    await db.close();
  }
});

test("база возвращается из резервной копии в настройках", { timeout: 60000 }, async () => {
  const db = await freshDb();
  try {
    await applyReset(db);
    const sheets = await rows(db, "carton_calc_sheets");
    const dies = await rows(db, "carton_calc_dies");
    assert.equal(sheets.length, 2, "оба листа вернулись");
    assert.equal(dies.length, 2, "обе штанцформы вернулись");
    const sheet = sheets.find((r) => r.client_id === "f-1");
    assert.ok(sheet, "лист f-1 на месте");
    assert.equal(sheet.name, "2050×1200");
    assert.equal(sheet.board_name, "Т32 BC");
    assert.equal(Number(sheet.w_mm), 2050);
    assert.equal(Number(sheet.l_mm), 1200);
    assert.equal(Number(sheet.price), 420, "цена за лист не потерялась");
    // Производные считаются заново: цена за м² = цена листа ÷ площадь.
    assert.ok(Math.abs(Number(sheet.price_per_m2) - 420 / 2.46) < 0.01);
  } finally {
    await db.close();
  }
});

test("повторяющиеся идентификаторы схлопываются — уникальный индекс снова работает", { timeout: 60000 }, async () => {
  const db = await freshDb();
  try {
    await applyReset(db);
    const dupes = await db.query(
      "SELECT client_id, COUNT(*)::int n FROM carton_calc_sheets GROUP BY client_id HAVING COUNT(*) > 1",
    );
    assert.deepEqual(dupes.rows, [], "одинаковых client_id быть не должно");
    const idx = await db.query(
      "SELECT indexname FROM pg_indexes WHERE tablename = 'carton_calc_sheets' AND indexname = 'idx_carton_calc_sheets_client_id'",
    );
    assert.equal(idx.rows.length, 1, "уникальный индекс по client_id создан");
    // Запись той же строки (по её id в базе) обновляет её, а не
    // плодит копию — именно так пишет приложение.
    await db.exec(`
      INSERT INTO carton_calc_sheets (id, name, board_name, w_mm, l_mm, area_m2, price_per_m2, price, client_id)
      SELECT id, '2050×1200', 'Т32 BC', 2050, 1200, 2.46, 170.73, 430, 'f-1'
        FROM carton_calc_sheets WHERE client_id = 'f-1'
      ON CONFLICT (id) DO UPDATE SET price = EXCLUDED.price;
    `);
    const after = await rows(db, "carton_calc_sheets");
    assert.equal(after.length, 2, "строк не стало больше");
    assert.equal(
      Number(after.find((r) => r.client_id === "f-1").price),
      430,
      "строка обновилась",
    );
  } finally {
    await db.close();
  }
});

test("прежнее содержимое таблиц сохраняется отдельной копией", { timeout: 60000 }, async () => {
  const db = await freshDb();
  try {
    await applyReset(db);
    const res = await db.query(
      "SELECT value FROM settings WHERE key = 'carton_calc_database_before_reset'",
    );
    assert.equal(res.rows.length, 1, "копия прежних таблиц есть");
    const doc = JSON.parse(String(res.rows[0].value));
    assert.equal(doc.formats.length, 2, "оба листа из сломанной таблицы сохранены");
    assert.equal(doc.dies.length, 2, "обе штанцформы из сломанной таблицы сохранены");
  } finally {
    await db.close();
  }
});

test("пересборка идемпотентна: повторный запуск не плодит строки", { timeout: 60000 }, async () => {
  const db = await freshDb();
  try {
    await applyReset(db);
    await applyReset(db);
    const sheets = await rows(db, "carton_calc_sheets");
    const dies = await rows(db, "carton_calc_dies");
    assert.equal(sheets.length, 2, "листов столько же, сколько было");
    assert.equal(dies.length, 2, "штанцформ столько же, сколько было");
  } finally {
    await db.close();
  }
});

test("без резервной копии в настройках таблицы просто пустеют — без ошибки", { timeout: 60000 }, async () => {
  const db = await freshDb({ backup: null });
  try {
    await applyReset(db);
    const sheets = await rows(db, "carton_calc_sheets");
    assert.equal(sheets.length, 0, "листов нет, но пересборка не упала");
  } finally {
    await db.close();
  }
});

test("битая копия в настройках не роняет пересборку", { timeout: 60000 }, async () => {
  const db = await freshDb({ backup: "{ это не json" });
  try {
    await applyReset(db);
    const sheets = await rows(db, "carton_calc_sheets");
    assert.equal(sheets.length, 0, "мусор в настройках не превращается в строки");
  } finally {
    await db.close();
  }
});

test("пересборка даёт ту же схему, что и основная миграция", { timeout: 60000 }, async () => {
  const db = await freshDb({ broken: false });
  try {
    await db.exec(fs.readFileSync(MIGRATION, "utf8"));
    const before = await db.query(
      `SELECT column_name, data_type, is_nullable
         FROM information_schema.columns
        WHERE table_schema='public' AND table_name='carton_calc_sheets'
        ORDER BY column_name`,
    );
    const sheetsBefore = before.rows;

    await applyReset(db);
    const after = await db.query(
      `SELECT column_name, data_type, is_nullable
         FROM information_schema.columns
        WHERE table_schema='public' AND table_name='carton_calc_sheets'
        ORDER BY column_name`,
    );
    assert.deepEqual(
      after.rows,
      sheetsBefore,
      "набор колонок после пересборки совпадает с основной миграцией",
    );
  } finally {
    await db.close();
  }
});
