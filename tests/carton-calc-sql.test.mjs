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

/**
 * Таблицы в СТАРОМ виде: так выглядела база после прошлой версии
 * миграции (марки картона отдельно, у листа есть закупочная цена).
 * Миграция должна довести её до нового вида, не потеряв данные.
 */
const OLD_SCHEMA = `
CREATE TABLE IF NOT EXISTS carton_calc_boards (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  price_per_m2 NUMERIC(12,2) NOT NULL DEFAULT 0,
  purchase_per_m2 NUMERIC(12,2) NOT NULL DEFAULT 0,
  wave TEXT NOT NULL DEFAULT '',
  layers INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS carton_calc_sheets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  w_mm NUMERIC(10,2) NOT NULL CHECK (w_mm > 0),
  l_mm NUMERIC(10,2) NOT NULL CHECK (l_mm > 0),
  area_m2 NUMERIC(12,6) NOT NULL DEFAULT 0,
  purchase_price NUMERIC(14,2),
  price NUMERIC(14,2),
  board_name TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS carton_calc_dies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  a_mm NUMERIC(10,2) NOT NULL CHECK (a_mm > 0),
  b_mm NUMERIC(10,2) NOT NULL CHECK (b_mm > 0),
  note TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;

/**
 * Старая база калькулятора — ровно то, что писало приложение:
 * марки картона отдельно, у листов марка и цена за лист.
 */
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
      boardName: "Т32 BC",
      w: 2050,
      l: 1200,
      areaM2: 2.46,
      purchasePrice: 0,
      price: 420,
    },
    {
      id: "f-2",
      name: "1000×1200",
      boardName: "Т22 B",
      w: 1000,
      l: 1200,
      areaM2: 1.2,
      purchasePrice: 0,
      price: 0,
    },
    {
      id: "f-3",
      name: "800×1200",
      boardName: "",
      w: 800,
      l: 1200,
      areaM2: 0.96,
      purchasePrice: 0,
      price: 0,
    },
  ],
};

/** Чистая база со старой записью калькулятора (или без неё). */
async function freshDb({
  legacy = LEGACY,
  raw = null,
  oldSchema = false,
  base = BASE_SCHEMA,
  extra = "",
} = {}) {
  const db = await PGlite.create({ extensions: { pgcrypto } });
  await db.exec(base);
  if (oldSchema) await db.exec(OLD_SCHEMA);
  if (extra) await db.exec(extra);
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
  const d = await db.query("SELECT COUNT(*)::int n FROM carton_calc_dies");
  const s = await db.query("SELECT COUNT(*)::int n FROM carton_calc_sheets");
  return [d.rows[0].n, s.rows[0].n];
}

/** Листы по названию — так проверки не зависят от порядка строк. */
async function sheetsByName(db) {
  const rows = (await db.query("SELECT * FROM carton_calc_sheets")).rows;
  return Object.fromEntries(rows.map((r) => [r.name, r]));
}

/* ── миграция выполняется ───────────────────────────────────────── */

test("миграция выполняется на настоящем PostgreSQL без ошибок", { timeout: 60000 }, async () => {
  const db = await freshDb();
  try {
    await applyMigration(db);
    const t = await db.query(
      "SELECT COUNT(*)::int n FROM information_schema.tables WHERE table_schema='public' AND table_name LIKE 'carton_calc_%'",
    );
    assert.equal(t.rows[0].n, 2, "созданы ровно две таблицы: листы и штанцформы");
  } finally {
    await db.close();
  }
});

test("перенос переносит всю старую базу в таблицы", { timeout: 60000 }, async () => {
  const db = await freshDb();
  try {
    await applyMigration(db);
    assert.deepEqual(await counts(db), [2, 3], "штанцформы и листы на месте");

    const s = await sheetsByName(db);
    assert.equal(s["2050×1200"].price, "420.00", "своя цена листа сохранена");
    assert.equal(s["2050×1200"].board_name, "Т32 BC", "марка перенесена");
    assert.equal(s["2050×1200"].area_m2, "2.460000", "площадь посчитана");
    assert.equal(
      s["2050×1200"].price_per_m2,
      "170.7317",
      "цена за м² посчитана: 420 / 2,46",
    );
    // У листа без своей цены цена считается из марки: 145 ₽/м² × 1,2 м².
    assert.equal(s["1000×1200"].price, "174.00", "цена посчитана из марки картона");
    assert.equal(s["1000×1200"].board_name, "Т22 B", "марка перенесена");
    assert.equal(s["1000×1200"].price_per_m2, "145.0000");
    // Ни цены, ни марки — цена остаётся пустой.
    assert.equal(s["800×1200"].price, null, "лист без цены остался без цены");
    assert.equal(s["800×1200"].price_per_m2, "0.0000");
  } finally {
    await db.close();
  }
});

test("таблица марок картона убирается — марка живёт в листе", { timeout: 60000 }, async () => {
  const db = await freshDb();
  try {
    await applyMigration(db);
    const t = await db.query(
      "SELECT to_regclass('public.carton_calc_boards') AS t",
    );
    assert.equal(t.rows[0].t, null, "таблица марок картона удалена");
    const cols = (
      await db.query(
        "SELECT column_name FROM information_schema.columns WHERE table_name='carton_calc_sheets'",
      )
    ).rows.map((r) => r.column_name);
    assert.ok(cols.includes("board_name"), "марка осталась в таблице листов");
    assert.ok(cols.includes("price_per_m2"), "есть колонка цены за м²");
    assert.ok(!cols.includes("purchase_price"), "колонка закупочной цены убрана");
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
    assert.deepEqual(await counts(db), [2, 3], "после трёх запусков всё то же");
  } finally {
    await db.close();
  }
});

test("если базу заполнили вручную, перенос её не трогает", { timeout: 60000 }, async () => {
  const db = await freshDb();
  try {
    await applyMigration(db);
    await db.exec("DELETE FROM carton_calc_dies");
    await db.exec("DELETE FROM carton_calc_sheets");
    await db.exec(
      "INSERT INTO carton_calc_sheets (name, w_mm, l_mm, price, board_name) VALUES ('Свой лист', 1000, 1000, 111, 'Т22 B')",
    );
    await db.exec("DELETE FROM settings WHERE key = 'carton_calc_migrated_v2_at'");
    await applyMigration(db);
    assert.deepEqual(await counts(db), [0, 1], "свой лист на месте, чужие не добавились");
    const s = await sheetsByName(db);
    assert.equal(s["Свой лист"].price, "111.00", "цена не тронута");
    assert.equal(s["Свой лист"].area_m2, "1.000000", "площадь пересчитана");
    assert.equal(s["Свой лист"].price_per_m2, "111.0000", "цена за м² пересчитана");
  } finally {
    await db.close();
  }
});

/* ── миграция поверх старой схемы ───────────────────────────────── */

test("миграция доводит до ума старую схему и сохраняет данные", { timeout: 60000 }, async () => {
  const db = await freshDb({ oldSchema: true });
  try {
    await applyMigration(db);
    assert.deepEqual(await counts(db), [2, 3], "перенос прошёл в уже существующие таблицы");
    const s = await sheetsByName(db);
    assert.equal(s["2050×1200"].price_per_m2, "170.7317", "цена за м² посчитана");
    const t = await db.query(
      "SELECT to_regclass('public.carton_calc_boards') AS t",
    );
    assert.equal(t.rows[0].t, null, "старая таблица марок удалена");
    const cols = (
      await db.query(
        "SELECT column_name FROM information_schema.columns WHERE table_name='carton_calc_sheets'",
      )
    ).rows.map((r) => r.column_name);
    assert.ok(!cols.includes("purchase_price"), "старая колонка закупки убрана");
    assert.ok(cols.includes("price_per_m2"), "новая колонка добавлена");
  } finally {
    await db.close();
  }
});

test("в старой схеме с данными перенос их не трогает", { timeout: 60000 }, async () => {
  const db = await freshDb({ oldSchema: true });
  try {
    await db.exec(
      "INSERT INTO carton_calc_sheets (name, w_mm, l_mm, price, board_name) VALUES ('Свой лист', 1000, 1000, 111, 'Т22 B')",
    );
    await applyMigration(db);
    const s = await sheetsByName(db);
    assert.equal(Object.keys(s).length, 1, "остался только свой лист");
    assert.equal(s["Свой лист"].price, "111.00", "цена не тронута");
    assert.equal(s["Свой лист"].price_per_m2, "111.0000", "цена за м² пересчитана");
  } finally {
    await db.close();
  }
});

/* ── битые данные не должны срывать миграцию ────────────────────── */

test("старой базы нет — миграция проходит, таблицы пусты", { timeout: 60000 }, async () => {
  const db = await freshDb({ legacy: null });
  try {
    await applyMigration(db);
    assert.deepEqual(await counts(db), [0, 0]);
  } finally {
    await db.close();
  }
});

test("битый JSON не срывает миграцию", { timeout: 60000 }, async () => {
  const db = await freshDb({ raw: "{это не json" });
  try {
    await applyMigration(db);
    assert.deepEqual(await counts(db), [0, 0], "таблицы пусты, ошибки нет");
  } finally {
    await db.close();
  }
});

test("JSON не-объект не срывает миграцию", { timeout: 60000 }, async () => {
  const db = await freshDb({ raw: "[1,2,3]" });
  try {
    await applyMigration(db);
    assert.deepEqual(await counts(db), [0, 0]);
  } finally {
    await db.close();
  }
});

test("мусор в числах превращается в ноль, а не в ошибку", { timeout: 60000 }, async () => {
  const db = await freshDb({
    legacy: {
      version: 1,
      boards: [],
      dies: [{ id: "y", name: "Без габарита", a: 0, b: 0 }],
      formats: [{ id: "z", name: "Мусор", w: "не число", l: null, price: "abc" }],
    },
  });
  try {
    await applyMigration(db);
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
    assert.equal(rls.rows.length, 2);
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


/* ── «враждебная» старая база ──────────────────────────────────────
   На боевой базе миграция падала целиком: любая ошибка в скрипте
   откатывала его, и таблицы не появлялись. Ниже — проверки на базы,
   где раньше всё ломалось.
   ────────────────────────────────────────────────────────────────── */

/** База без функции update_updated_at_column(): триггеры её зовут. */
const BASE_WITHOUT_TRIGGER_FN = `
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);
`;

/** Настройки без updated_at и без первичного ключа — как на старой базе. */
const BASE_ODD_SETTINGS = `
CREATE TABLE IF NOT EXISTS settings (
  key TEXT,
  value TEXT
);
`;

test("миграция работает на базе без функции триггера", { timeout: 60000 }, async () => {
  const db = await freshDb({ base: BASE_WITHOUT_TRIGGER_FN });
  try {
    await applyMigration(db);
    const t = await db.query(
      "SELECT COUNT(*)::int n FROM information_schema.tables WHERE table_schema='public' AND table_name LIKE 'carton_calc_%'",
    );
    assert.equal(t.rows[0].n, 2, "таблицы созданы, несмотря на отсутствие функции");
    const fn = await db.query(
      "SELECT COUNT(*)::int n FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='update_updated_at_column'",
    );
    assert.equal(fn.rows[0].n, 1, "функция создана миграцией");
  } finally {
    await db.close();
  }
});

test("миграция работает на базе с нестандартной таблицей settings", { timeout: 60000 }, async () => {
  const db = await freshDb({ base: BASE_ODD_SETTINGS });
  try {
    await applyMigration(db);
    assert.deepEqual(await counts(db), [2, 3], "данные перенесены");
  } finally {
    await db.close();
  }
});

test("миграция работает на базе вовсе без таблицы settings", { timeout: 60000 }, async () => {
  const db = await freshDb({ base: "", legacy: null });
  try {
    await applyMigration(db);
    const t = await db.query(
      "SELECT COUNT(*)::int n FROM information_schema.tables WHERE table_schema='public' AND table_name LIKE 'carton_calc_%'",
    );
    assert.equal(t.rows[0].n, 2, "таблицы созданы даже без settings");
    assert.deepEqual(await counts(db), [0, 0], "переносить нечего — таблицы пустые");
  } finally {
    await db.close();
  }
});

test("устаревшая таблица марок убирается, даже если на неё ссылается чужой ключ", { timeout: 60000 }, async () => {
  const db = await freshDb({
    base: BASE_ODD_SETTINGS,
    oldSchema: true,
    extra: `
      CREATE TABLE IF NOT EXISTS carton_calc_old_refs (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        board_id UUID REFERENCES carton_calc_boards(id)
      );
    `,
  });
  try {
    await applyMigration(db);
    const t = await db.query("SELECT to_regclass('public.carton_calc_boards') AS t");
    assert.equal(t.rows[0].t, null, "таблица марок убрана вместе с зависимостями");
    assert.deepEqual(await counts(db), [2, 3], "данные перенесены");
  } finally {
    await db.close();
  }
});

/* ── файл СТАРОЙ программы калькулятора ──────────────────────────
   В старом файле листы лежат в «entries», а если их нет — в
   «priceLists[].entries». Раньше миграция такой файл понимала как
   пустую базу: листы молча терялись. Теперь они переезжают.
   ──────────────────────────────────────────────────────────────── */

/** Старый файл программы калькулятора: листы в «entries». */
const LEGACY_V2_ENTRIES = {
  app: "carton-calc",
  version: 2,
  entries: [
    { id: "e-1", name: "2050×1200", boardName: "Т32 BC", w: 2050, l: 1200, price: 420 },
    { id: "e-2", name: "1000×1200", boardName: "Т22 B", w: 1000, l: 1200, price: 180 },
  ],
  calcs: [{ name: "Коробка", qty: 100 }],
};

/** Старый файл программы калькулятора: листы внутри прайсов. */
const LEGACY_V2_PRICE_LISTS = {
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

test("файл старой программы: листы из entries переезжают в таблицы", { timeout: 60000 }, async () => {
  const db = await freshDb({ legacy: LEGACY_V2_ENTRIES });
  try {
    await applyMigration(db);
    assert.deepEqual(await counts(db), [0, 2], "оба листа из старого файла на месте");
    const s = await sheetsByName(db);
    assert.equal(s["2050×1200"].price, "420.00", "цена листа сохранена");
    assert.equal(s["2050×1200"].board_name, "Т32 BC", "марка сохранена");
    assert.equal(s["2050×1200"].area_m2, "2.460000", "площадь посчитана");
    assert.equal(s["1000×1200"].price, "180.00");
  } finally {
    await db.close();
  }
});

test("файл старой программы: прайсы переезжают как листы с маркой прайса", { timeout: 60000 }, async () => {
  const db = await freshDb({ legacy: LEGACY_V2_PRICE_LISTS });
  try {
    await applyMigration(db);
    assert.deepEqual(await counts(db), [0, 2], "записи прайсов не потеряны");
    const s = await sheetsByName(db);
    assert.equal(s["2050×1200"].board_name, "Т32 BC", "марка — название прайса");
    assert.equal(s["2050×1200"].price, "420.00");
    assert.equal(s["1000×1200"].board_name, "Т22 B");
  } finally {
    await db.close();
  }
});

test("перенесённые строки помнят свой идентификатор (client_id)", { timeout: 60000 }, async () => {
  const db = await freshDb({ legacy: LEGACY });
  try {
    await applyMigration(db);
    const rows = (await db.query("SELECT client_id FROM carton_calc_sheets")).rows;
    assert.ok(
      rows.some((r) => r.client_id === "f-1"),
      "идентификатор листа сохранён — приложение узнает свою строку",
    );
    const dies = (await db.query("SELECT client_id FROM carton_calc_dies")).rows;
    assert.ok(
      dies.some((r) => r.client_id === "d-1"),
      "идентификатор штанцформы сохранён",
    );
  } finally {
    await db.close();
  }
});

/* ── старая таблица с текстовым id ────────────────────────────────
   Колонка id в базе — UUID. На совсем старых базах она была строкой.
   Миграция приводит её к UUID: иначе вставка падала бы с «invalid
   input syntax for type uuid».
   ──────────────────────────────────────────────────────────────── */

const OLD_TEXT_ID_SCHEMA = `
CREATE TABLE IF NOT EXISTS carton_calc_dies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  a_mm NUMERIC(10,2) NOT NULL,
  b_mm NUMERIC(10,2) NOT NULL,
  note TEXT
);
CREATE TABLE IF NOT EXISTS carton_calc_sheets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  board_name TEXT,
  w_mm NUMERIC(10,2) NOT NULL,
  l_mm NUMERIC(10,2) NOT NULL,
  area_m2 NUMERIC(12,6) NOT NULL DEFAULT 0,
  price NUMERIC(14,2),
  price_per_m2 NUMERIC(12,4) NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;

test("миграция приводит текстовый id к UUID и не теряет строки", { timeout: 60000 }, async () => {
  const db = await freshDb({ oldSchema: false, legacy: null });
  try {
    await db.exec(OLD_TEXT_ID_SCHEMA);
    await db.exec(
      "INSERT INTO carton_calc_dies (id, name, a_mm, b_mm) VALUES ('d-1', 'Коробка 300×200', 300, 200)",
    );
    await db.exec(
      "INSERT INTO carton_calc_sheets (id, name, w_mm, l_mm, price) VALUES ('f-1', '2050×1200', 2050, 1200, 420)",
    );
    await applyMigration(db);

    const dies = await db.query("SELECT id, name FROM carton_calc_dies");
    assert.equal(dies.rows.length, 1, "штанцформа на месте");
    assert.equal(dies.rows[0].name, "Коробка 300×200", "данные не потеряны");
    assert.match(
      String(dies.rows[0].id),
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      "id теперь UUID",
    );
    const sheets = await db.query("SELECT id, name, price FROM carton_calc_sheets");
    assert.equal(sheets.rows.length, 1, "лист на месте");
    assert.equal(Number(sheets.rows[0].price), 420, "цена не потеряна");
  } finally {
    await db.close();
  }
});
