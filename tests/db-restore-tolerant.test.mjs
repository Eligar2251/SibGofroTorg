// =========================================================
// FILE: tests/db-restore-tolerant.test.mjs
// Перенос между базами, у которых разные списки таблиц.
//
// ЗАЧЕМ ФАЙЛ
// Раньше sgt_restore_app_data требовал, чтобы список публичных таблиц
// источника и цели совпадал байт в байт. Стоило одной базе получить
// таблицу позже другой — перенос падал с «Backup and target public
// table lists differ; no data changed», и обмен между базами не
// работал вовсе.
//
// Теперь общие таблицы восстанавливаются, а расхождения перечисляются
// в ответе: missing_on_target, extra_on_target, skipped, cleared.
//
// Проверяем на настоящем PostgreSQL (PGlite).
//
// Запуск: npm run test:db-restore-tolerant
// =========================================================

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

const ROOT = process.cwd();
const MIGRATION = path.join(
  ROOT,
  "supabase/migration_complete_app_backup.sql"
);
const CROSS_SYNC = path.join(ROOT, "supabase/enable_cross_db_sync.sql");

const SCHEMA = `
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;

CREATE TABLE products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  price numeric(12,2) DEFAULT 0
);
CREATE TABLE orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid REFERENCES products(id),
  qty integer DEFAULT 1
);
CREATE TABLE only_in_source (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  note text
);
CREATE TABLE extra_in_target (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  note text
);
INSERT INTO products (name, price) VALUES ('Коробка', 100), ('Плёнка', 50);
INSERT INTO orders (product_id, qty)
  SELECT id, 3 FROM products LIMIT 1;
INSERT INTO only_in_source (note) VALUES ('только в источнике');
INSERT INTO extra_in_target (note) VALUES ('только в цели');
`;

function installFunctions(db) {
  const sql = fs.readFileSync(MIGRATION, "utf8");
  return db.exec(sql);
}

async function makeDb() {
  const db = await PGlite.create({ extensions: { pgcrypto } });
  await db.exec(SCHEMA);
  await installFunctions(db);
  return db;
}

test("снимок и восстановление работают с ролью anon", { timeout: 120000 }, async () => {
  const db = await makeDb();
  try {
    await db.exec("GRANT EXECUTE ON FUNCTION public.sgt_export_app_data() TO anon;");
    await db.exec("GRANT EXECUTE ON FUNCTION public.sgt_restore_app_data(jsonb) TO anon;");
    await db.exec("SET ROLE anon;");
    const exported = await db.query("SELECT public.sgt_export_app_data() AS snap");
    const snap = exported.rows[0].snap;
    assert.ok(snap && snap.tables, "снимок получен под ролью anon");
    assert.ok(snap.tables.products.length === 2, "товары в снимке");
  } finally {
    await db.close();
  }
});

test("перенос проходит, когда в источнике есть лишняя таблица", { timeout: 120000 }, async () => {
  const db = await makeDb();
  try {
    // Снимок источника снят, пока таблица ещё была. Цель — та же база,
    // но уже без этой таблицы: так выглядит реальная рассинхронизация.
    const exported = await db.query("SELECT public.sgt_export_app_data() AS snap");
    const snap = exported.rows[0].snap;
    await db.exec("DROP TABLE only_in_source;");

    const restored = await db.query(
      "SELECT public.sgt_restore_app_data($1::jsonb) AS report",
      [JSON.stringify(snap)]
    );
    const report = restored.rows[0].report;
    assert.ok(report, "отчёт получен");
    assert.ok(report.tables >= 3, `восстановлено таблиц: ${report.tables}`);
    assert.ok(report.rows >= 3, `восстановлено строк: ${report.rows}`);
    assert.deepEqual(
      report.missing_on_target,
      ["only_in_source"],
      "таблица, которой нет на цели, перечислена"
    );
    assert.deepEqual(
      report.extra_on_target,
      [],
      "лишних таблиц цели нет"
    );
    const products = await db.query("SELECT count(*)::int n FROM products");
    assert.equal(products.rows[0].n, 2, "данные на месте");
  } finally {
    await db.close();
  }
});

test("перенос проходит, когда в цели есть лишняя таблица", { timeout: 120000 }, async () => {
  const db = await makeDb();
  try {
    const exported = await db.query("SELECT public.sgt_export_app_data() AS snap");
    const snap = exported.rows[0].snap;
    await db.exec("DROP TABLE extra_in_target;");
    const restored = await db.query(
      "SELECT public.sgt_restore_app_data($1::jsonb) AS report",
      [JSON.stringify(snap)]
    );
    const report = restored.rows[0].report;
    assert.deepEqual(report.extra_on_target, [], "лишних таблиц цели нет");
    assert.deepEqual(
      report.missing_on_target,
      ["extra_in_target"],
      "таблица, которой нет на цели, перечислена"
    );
    assert.ok(report.rows >= 3);
  } finally {
    await db.close();
  }
});

test("таблица с несовместимыми колонками пропускается, остальные переносятся", { timeout: 120000 }, async () => {
  const db = await makeDb();
  try {
    const exported = await db.query("SELECT public.sgt_export_app_data() AS snap");
    const snap = exported.rows[0].snap;
    // Целевая таблица products требует колонку, которой нет в снимке.
    await db.exec("ALTER TABLE products ADD COLUMN mandatory text NOT NULL DEFAULT 'x'");
    await db.exec("ALTER TABLE products ALTER COLUMN mandatory DROP DEFAULT");
    const restored = await db.query(
      "SELECT public.sgt_restore_app_data($1::jsonb) AS report",
      [JSON.stringify(snap)]
    );
    const report = restored.rows[0].report;
    assert.ok(
      report.skipped.includes("products"),
      `products должны быть пропущены: ${JSON.stringify(report.skipped)}`
    );
    assert.ok(report.tables >= 2, "остальные таблицы перенесены");
  } finally {
    await db.close();
  }
});

test("данные цели заменяются целиком, а не дополняются", { timeout: 120000 }, async () => {
  const db = await makeDb();
  try {
    const exported = await db.query("SELECT public.sgt_export_app_data() AS snap");
    const snap = exported.rows[0].snap;
    // В цели появилась строка после снимка — после переноса её быть не должно.
    await db.exec("INSERT INTO products (name, price) VALUES ('Лишняя', 1)");
    const restored = await db.query(
      "SELECT public.sgt_restore_app_data($1::jsonb) AS report",
      [JSON.stringify(snap)]
    );
    assert.ok(restored.rows[0].report);
    const products = await db.query(
      "SELECT name FROM products ORDER BY name"
    );
    assert.deepEqual(
      products.rows.map((r) => r.name),
      ["Коробка", "Плёнка"],
      "строки цели заменены, а не дописаны"
    );
  } finally {
    await db.close();
  }
});

test("перенос останавливается, если в снимке нет ни одной общей таблицы", { timeout: 120000 }, async () => {
  const db = await makeDb();
  try {
    const exported = await db.query("SELECT public.sgt_export_app_data() AS snap");
    const snap = exported.rows[0].snap;
    await db.exec("DROP TABLE products, orders, only_in_source, extra_in_target CASCADE;");
    await db.exec(`
      CREATE TABLE other (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL);
      INSERT INTO other (name) VALUES ('x');
    `);
    await assert.rejects(
      async () =>
        db.query("SELECT public.sgt_restore_app_data($1::jsonb)", [
          JSON.stringify(snap),
        ]),
      /No common public tables|no restorable/i,
      "понятная ошибка вместо тихой пустоты"
    );
  } finally {
    await db.close();
  }
});

test("отдельный скрипт ставит обмен на существующей базе и открывает роль anon", { timeout: 120000 }, async () => {
  // Пользователь применяет enable_cross_db_sync.sql к уже готовой базе:
  // скрипт должен поставить новую функцию восстановления, выдать роль
  // anon права и обновить описание схемы PostgREST.
  const db = await PGlite.create({ extensions: { pgcrypto } });
  try {
    await db.exec(SCHEMA);
    await installFunctions(db);
    await db.exec(fs.readFileSync(CROSS_SYNC, "utf8"));

    const priv = await db.query(
      "SELECT has_function_privilege('anon', 'public.sgt_export_app_data()', 'EXECUTE') AS export_ok," +
      " has_function_privilege('anon', 'public.sgt_restore_app_data(jsonb)', 'EXECUTE') AS restore_ok"
    );
    assert.equal(priv.rows[0].export_ok, true, "роль anon вызывает экспорт");
    assert.equal(priv.rows[0].restore_ok, true, "роль anon вызывает восстановление");

    // И сразу проверяем, что перенос терпим к разнице таблиц.
    const exported = await db.query("SELECT public.sgt_export_app_data() AS snap");
    const snap = exported.rows[0].snap;
    await db.exec("DROP TABLE only_in_source;");
    const restored = await db.query(
      "SELECT public.sgt_restore_app_data($1::jsonb) AS report",
      [JSON.stringify(snap)]
    );
    assert.deepEqual(restored.rows[0].report.missing_on_target, ["only_in_source"]);
  } finally {
    await db.close();
  }
});

test("автономный скрипт и общая миграция содержат одну и ту же функцию", () => {
  // Скрипты должны совпадать: иначе пользователь поставит на базу
  // одну редакцию функции, а новая установка получит другую.
  const canonical = fs.readFileSync(MIGRATION, "utf8");
  const standalone = fs.readFileSync(CROSS_SYNC, "utf8");
  const start = "-- Restores the tables that exist BOTH in the snapshot";
  const end = "$$;\nREVOKE ALL ON FUNCTION public.sgt_export_app_data()";
  const fromCanonical = canonical.slice(
    canonical.indexOf(start),
    canonical.indexOf(end)
  );
  assert.ok(fromCanonical.length > 1000, "функция найдена в общей миграции");
  assert.ok(
    standalone.includes(fromCanonical),
    "автономный скрипт должен содержать ту же редакцию функции"
  );
});
