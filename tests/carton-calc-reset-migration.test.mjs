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
const CHECK = path.join(ROOT, "supabase/check_carton_calc.sql");
const FIX_ACCESS = path.join(ROOT, "supabase/fix_service_role_access.sql");
const ANON_ACCESS = path.join(ROOT, "supabase/enable_anon_access.sql");
const ANON_REVOKE = path.join(ROOT, "supabase/revoke_anon_access.sql");
const FULL = path.join(ROOT, "supabase/FULL_DATABASE_MIGRATION.sql");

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

test("без копии в настройках база возвращается из копии таблиц", { timeout: 60000 }, async () => {
  // Копии в настройках нет — но данные лежат в самих таблицах.
  // Пустые таблицы хуже, чем восстановленные: поэтому пересборка
  // берёт копию таблиц (схлопывая одинаковые идентификаторы).
  const db = await freshDb({ backup: null });
  try {
    await applyReset(db);
    const sheets = await rows(db, "carton_calc_sheets");
    assert.equal(sheets.length, 1, "строка из таблиц вернулась");
    assert.equal(sheets[0].client_id, "f-1");
    const dies = await rows(db, "carton_calc_dies");
    assert.equal(dies.length, 1, "штанцформа из таблиц вернулась");
  } finally {
    await db.close();
  }
});

test("битая копия в настройках не роняет пересборку", { timeout: 60000 }, async () => {
  const db = await freshDb({ backup: "{ это не json" });
  try {
    await applyReset(db);
    const sheets = await rows(db, "carton_calc_sheets");
    assert.equal(sheets.length, 1, "мусор в настройках не превращается в строки");
    assert.equal(sheets[0].client_id, "f-1", "вернулась строка из копии таблиц");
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

test("пересборка проходит даже на таблицах старой схемы", { timeout: 60000 }, async () => {
  // Раньше копия читалась прямыми обращениями к колонкам
  // (client_id, board_name, price). На старой схеме такой отказ
  // уводил в откат ВСЮ пересборку: восстановиться было нечем —
  // скрипт не мог починить базу, которую сам же и сломал.
  // Теперь копия снимается через to_jsonb(строка) и не зависит от
  // набора колонок.
  const db = await PGlite.create({ extensions: { pgcrypto } });
  try {
    await db.exec(BASE_SCHEMA);
    await db.exec(`
      CREATE TABLE carton_calc_sheets (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL,
        w_mm NUMERIC(10,2) NOT NULL,
        l_mm NUMERIC(10,2) NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE carton_calc_dies (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL,
        a_mm NUMERIC(10,2) NOT NULL,
        b_mm NUMERIC(10,2) NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      INSERT INTO carton_calc_sheets (name, w_mm, l_mm) VALUES ('2050×1200', 2050, 1200);
      INSERT INTO carton_calc_dies (name, a_mm, b_mm) VALUES ('Коробка 300×200', 300, 200);
    `);
    await db.query(
      "INSERT INTO settings (key, value) VALUES ('carton_calc_database', $1)",
      [JSON.stringify(BACKUP)],
    );

    await applyReset(db);

    const cols = await db.query(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema='public' AND table_name='carton_calc_sheets'`,
    );
    assert.ok(
      cols.rows.some((r) => r.column_name === "client_id"),
      "таблица пересобрана в новой схеме (с client_id)",
    );
    const sheets = await rows(db, "carton_calc_sheets");
    assert.equal(sheets.length, 2, "база из настроек вернулась");
    const backup = await db.query(
      "SELECT value FROM settings WHERE key = 'carton_calc_database_before_reset'",
    );
    assert.equal(backup.rows.length, 1, "копия прежних таблиц есть");
    const doc = JSON.parse(String(backup.rows[0].value));
    assert.equal(doc.formats.length, 1, "старая строка тоже сохранена");
  } finally {
    await db.close();
  }
});

test("строка, которой нет в настройках, тоже возвращается из копии таблиц", { timeout: 60000 }, async () => {
  // Копия в настройках может отставать от таблиц: например, строку
  // добавили в базу, а копию обновить не успели (запись падала).
  // Такая строка не должна исчезнуть при пересборке — она лежит в
  // копии таблиц, снятой на первом шаге.
  const db = await freshDb();
  try {
    await db.exec(`
      INSERT INTO carton_calc_sheets (name, w_mm, l_mm, client_id)
      VALUES ('Лист только из таблиц', 1000, 700, 'f-9');
    `);
    await applyReset(db);
    const sheets = await rows(db, "carton_calc_sheets");
    const only = sheets.find((r) => r.client_id === "f-9");
    assert.ok(only, "строка из таблиц вернулась");
    assert.equal(only.name, "Лист только из таблиц");
    // И база из настроек на месте.
    assert.ok(
      sheets.some((r) => r.client_id === "f-1"),
      "строка из настроек тоже на месте",
    );
  } finally {
    await db.close();
  }
});

test("при одинаковом идентификаторе побеждают настройки", { timeout: 60000 }, async () => {
  // В таблицах строка называлась «старое название», в настройках —
  // «новое название». Настройки — источник истины (туда пишет
  // приложение), значит, после пересборки должно остаться новое.
  const db = await freshDb();
  try {
    await db.exec(`
      UPDATE carton_calc_sheets SET name = 'старое название'
       WHERE client_id = 'f-1';
    `);
    await applyReset(db);
    const sheets = await rows(db, "carton_calc_sheets");
    const sheet = sheets.find((r) => r.client_id === "f-1");
    assert.ok(sheet, "лист f-1 на месте");
    assert.equal(sheet.name, "2050×1200", "название взято из настроек");
  } finally {
    await db.close();
  }
});

/* ── доступ служебной роли на своём PostgreSQL ─────────────────────── */

test("на своём PostgreSQL служебная роль обходит RLS — иначе сайт пустой", { timeout: 180000 }, async () => {
  // Ровно то, из-за чего на второй базе (Beget) «в базе данные есть,
  // а на сайте их нет»: роль service_role создана нами, но без
  // BYPASSRLS. 46 таблиц из 60 имеют RLS включённым и без политик —
  // для такой таблицы роль без BYPASSRLS видит ноль строк.
  const db = await PGlite.create({ extensions: { pgcrypto } });
  try {
    await db.exec(fs.readFileSync(FULL, "utf8"));

    const role = await db.query(
      "SELECT rolbypassrls FROM pg_roles WHERE rolname = 'service_role'",
    );
    assert.equal(role.rows.length, 1, "роль service_role создана");
    assert.equal(
      role.rows[0].rolbypassrls,
      true,
      "service_role обходит RLS, как в Supabase",
    );

    // И это правда: данные в таблице без политик видны под service_role.
    await db.exec(
      "INSERT INTO admins (username, password_hash, role) VALUES ('ivan', 'x', 'owner')",
    );
    await db.exec(
      "GRANT USAGE ON SCHEMA public TO service_role; GRANT SELECT ON ALL TABLES IN SCHEMA public TO service_role;",
    );
    await db.exec("SET ROLE service_role;");
    const seen = await db.query("SELECT count(*)::int n FROM admins");
    assert.equal(
      seen.rows[0].n,
      1,
      "под service_role видна строка из таблицы без политик RLS",
    );
  } finally {
    await db.close();
  }
});

test("правка доступа выдаёт BYPASSRLS и роли пользователю PostgREST", { timeout: 120000 }, async () => {
  // Скрипт для уже развёрнутой базы: роли созданы миграцией, но без
  // BYPASSRLS. Скрипт должен это починить и выдать роли тому, кто
  // подключён (пользователь PostgREST).
  const db = await PGlite.create({ extensions: { pgcrypto } });
  try {
    await db.exec(BASE_SCHEMA);
    await db.exec(`
      CREATE ROLE anon NOLOGIN;
      CREATE ROLE authenticated NOLOGIN;
      CREATE ROLE service_role NOLOGIN;
      CREATE TABLE admins (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        username TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'admin'
      );
      ALTER TABLE admins ENABLE ROW LEVEL SECURITY;
      INSERT INTO admins (username, password_hash, role) VALUES ('ivan', 'x', 'owner');
    `);

    const before = await db.query(
      "SELECT rolbypassrls FROM pg_roles WHERE rolname = 'service_role'",
    );
    assert.equal(before.rows[0].rolbypassrls, false, "до правки права не было");

    await db.exec(fs.readFileSync(FIX_ACCESS, "utf8"));

    const after = await db.query(
      "SELECT rolbypassrls FROM pg_roles WHERE rolname = 'service_role'",
    );
    assert.equal(after.rows[0].rolbypassrls, true, "после правки BYPASSRLS выдан");

    await db.exec(
      "GRANT USAGE ON SCHEMA public TO service_role; GRANT SELECT ON ALL TABLES IN SCHEMA public TO service_role;",
    );
    await db.exec("SET ROLE service_role;");
    const seen = await db.query("SELECT count(*)::int n FROM admins");
    assert.equal(seen.rows[0].n, 1, "данные видны под service_role");
  } finally {
    await db.close();
  }
});

/* ── доступ по публичному ключу ───────────────────────────────────── */

test("по публичному ключу служебные таблицы всё равно видны", { timeout: 120000 }, async () => {
  // Случай «секретного ключа нет»: сайт читает базу под ролью anon.
  // Без прав и политики RLS таблицы выглядят пустыми — «в базе данные
  // есть, а на сайте их нет». Скрипт enable_anon_access.sql это чинит.
  const db = await PGlite.create({ extensions: { pgcrypto } });
  try {
    await db.exec(BASE_SCHEMA);
    await db.exec(`
      CREATE ROLE anon NOLOGIN;
      CREATE TABLE admins (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        username TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'admin'
      );
      ALTER TABLE admins ENABLE ROW LEVEL SECURITY;
      INSERT INTO admins (username, password_hash, role) VALUES ('ivan', 'x', 'owner');
    `);

    // До скрипта anon не имеет прав на таблицу вовсе.
    await db.exec("GRANT USAGE ON SCHEMA public TO anon;");
    await db.exec("SET ROLE anon;");
    await assert.rejects(
      async () => db.query("SELECT count(*)::int n FROM admins"),
      /permission denied/i,
      "до скрипта доступа нет вовсе"
    );
    await db.exec("RESET ROLE;");

    await db.exec(fs.readFileSync(ANON_ACCESS, "utf8"));

    await db.exec("SET ROLE anon;");
    const after = await db.query("SELECT count(*)::int n FROM admins");
    assert.equal(after.rows[0].n, 1, "после скрипта данные видны под anon");
  } finally {
    await db.close();
  }
});

test("откат возвращает базу к прежнему состоянию", { timeout: 120000 }, async () => {
  const db = await PGlite.create({ extensions: { pgcrypto } });
  try {
    await db.exec(BASE_SCHEMA);
    await db.exec(`
      CREATE ROLE anon NOLOGIN;
      CREATE TABLE admins (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        username TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'admin'
      );
      ALTER TABLE admins ENABLE ROW LEVEL SECURITY;
      INSERT INTO admins (username, password_hash, role) VALUES ('ivan', 'x', 'owner');
      GRANT USAGE ON SCHEMA public TO anon;
    `);

    await db.exec(fs.readFileSync(ANON_ACCESS, "utf8"));
    await db.exec(fs.readFileSync(ANON_REVOKE, "utf8"));

    await db.exec("SET ROLE anon;");
    await assert.rejects(
      async () => db.query("SELECT count(*)::int n FROM admins"),
      /permission denied/i,
      "после отката доступа снова нет"
    );
  } finally {
    await db.close();
  }
});

/* ── диагностика ──────────────────────────────────────────────────── */

test("диагностика базы выполняется и не падает на сломанной базе", { timeout: 60000 }, async () => {
  // Скрипт диагностики должен работать всегда: и когда таблиц нет,
  // и когда в настройках битый JSON. Иначе «проверка базы» сама
  // становится источником проблем.
  const db = await PGlite.create({ extensions: { pgcrypto } });
  try {
    await db.exec(BASE_SCHEMA);
    // 1. Таблиц калькулятора вообще нет.
    await db.exec(fs.readFileSync(CHECK, "utf8"));

    // 2. Таблицы есть, в настройках битый JSON.
    await db.exec(BROKEN_TABLES);
    await db.query(
      "INSERT INTO settings (key, value) VALUES ('carton_calc_database', $1)",
      ["{ это не json"],
    );
    await db.exec(fs.readFileSync(CHECK, "utf8"));
  } finally {
    await db.close();
  }
});

/* ── атомарность пересборки ───────────────────────────────────────── */

test("пересборка идёт в одной транзакции", async () => {
  // Требование: пересборка атомарна. Значит, скрипт обязан открыть
  // транзакцию в начале и закрыть её в конце — иначе ошибка на
  // середине оставит базу наполовину пересобранной.
  const sql = fs.readFileSync(RESET, "utf8");
  const begin = sql.search(/^BEGIN;\s*$/m);
  const commit = sql.search(/^COMMIT;\s*$/m);
  assert.ok(begin >= 0, "в начале скрипта должна быть транзакция (BEGIN;)");
  assert.ok(commit >= 0, "в конце скрипта транзакция должна закрываться (COMMIT;)");
  assert.ok(begin < commit, "транзакция открывается раньше, чем закрывается");
  // Всё, что меняет данные, должно быть внутри транзакции.
  const drop = sql.search(/^DROP TABLE/m);
  assert.ok(drop > begin, "удаление таблиц — внутри транзакции");
  const insert = sql.search(/INSERT INTO carton_calc/i);
  assert.ok(insert > begin && insert < commit, "возврат базы — внутри транзакции");
});

test("при ошибке пересборка откатывается целиком — база не остаётся наполовину", { timeout: 60000 }, async () => {
  // Ломаем скрипт на середине: после удаления и создания таблиц
  // добавляем заведомо падающую команду. Транзакция должна
  // откатиться — и в базе останется ровно то, что было до запуска.
  const db = await freshDb();
  try {
    const before = await rows(db, "carton_calc_sheets");
    assert.equal(before.length, 2, "до пересборки в таблице две строки");

    const sql = fs.readFileSync(RESET, "utf8");
    const broken = sql.replace(
      /^COMMIT;\s*$/m,
      "DO $boom$ BEGIN RAISE EXCEPTION 'сбой пересборки'; END $boom$;\nCOMMIT;",
    );
    assert.notEqual(broken, sql, "в скрипт вставлена падающая команда");

    await assert.rejects(
      () => db.exec(broken),
      /сбой пересборки/,
      "пересборка с ошибкой должна падать",
    );

    // Транзакция осталась сломанной — откатываем её (в СУБД так же:
    // ошибка внутри транзакции оставляет её прерванной, и всё, что
    // было после, откатывается).
    await db.exec("ROLLBACK;");

    // Таблица осталась на месте — то есть откат вернул её.
    const after = await rows(db, "carton_calc_sheets");
    assert.equal(after.length, 2, "строки остались на месте — откат сработал");
    assert.deepEqual(
      after.map((r) => r.client_id).sort(),
      before.map((r) => r.client_id).sort(),
      "состав строк не изменился",
    );
    assert.equal(
      after.find((r) => r.client_id === "f-1").name,
      "2050×1200",
      "строка не переписалась — это исходная запись",
    );

    // Резервная копия тоже откатилась: её не должно быть.
    const backup = await db.query(
      "SELECT value FROM settings WHERE key = 'carton_calc_database_before_reset'",
    );
    assert.equal(
      backup.rows.length,
      0,
      "резервная копия откатилась вместе с остальным — база не тронута",
    );

    // И база по-прежнему рабочая: пересборка после сбоя проходит.
    await applyReset(db);
    const rebuilt = await rows(db, "carton_calc_sheets");
    assert.equal(rebuilt.length, 2, "после сбоя пересборка снова работает");
  } finally {
    await db.close();
  }
});

test("после пересборки таблицы снова принимают запись", { timeout: 60000 }, async () => {
  // Пересборка должна не только «пройти», но и оставить рабочую
  // базу: уникальный индекс на месте и новая строка пишется.
  const db = await freshDb();
  try {
    await applyReset(db);
    await db.exec(`
      INSERT INTO carton_calc_sheets (name, board_name, w_mm, l_mm, area_m2, price_per_m2, price, client_id)
      VALUES ('2050×1200', 'Т32 BC', 2050, 1200, 2.46, 170.73, 430, 'f-new');
    `);
    const rowsAfter = await rows(db, "carton_calc_sheets");
    assert.equal(
      rowsAfter.filter((r) => r.client_id === "f-new").length,
      1,
      "новая строка записалась",
    );

    // Уникальный индекс работает: тот же идентификатор — второй раз не пустит.
    await assert.rejects(
      () =>
        db.exec(`
          INSERT INTO carton_calc_sheets (name, board_name, w_mm, l_mm, area_m2, price_per_m2, price, client_id)
          VALUES ('2050×1200 (копия)', 'Т32 BC', 2050, 1200, 2.46, 170.73, 430, 'f-new');
        `),
      /duplicate key/,
      "одинаковый client_id база не принимает",
    );

    // Транзакция закрыта: изменения зафиксированы.
    const snapshot = await db.query(
      "SELECT COUNT(*)::int n FROM carton_calc_sheets",
    );
    assert.equal(snapshot.rows[0].n, 3, "изменения зафиксированы в базе");
  } finally {
    await db.close();
  }
});
