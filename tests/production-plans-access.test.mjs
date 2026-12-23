// =========================================================
// FILE: tests/production-plans-access.test.mjs
// Права на таблицу планов: сохраняются ли они тем ключом, с которым
// работает сайт. Запуск: npm run test:production-plan-access
// =========================================================

import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = fs.readFileSync("supabase/migration_production_plans.sql", "utf8");
const enableAnon = fs.readFileSync("supabase/enable_anon_access.sql", "utf8");
const INSERT =
  "INSERT INTO warehouse_production_plans (id, date) VALUES ('p1', '2026-12-23') RETURNING id";

/** База, где до появления планов уже жила другая таблица. */
async function openDatabase() {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    GRANT USAGE ON SCHEMA public TO anon, service_role;
    CREATE FUNCTION update_updated_at_column() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN NEW.updated_at = NOW(); RETURN NEW; END $$;
    CREATE TABLE warehouse_assemblies (id TEXT PRIMARY KEY);
    ALTER TABLE warehouse_assemblies ENABLE ROW LEVEL SECURITY;
  `);
  return db;
}

async function insertAs(db, role) {
  await db.exec(`SET ROLE ${role}`);
  try {
    return (await db.query(INSERT)).rows.length;
  } finally {
    await db.exec("RESET ROLE");
  }
}

test("база на публичном ключе: миграция чинит отказ RLS", async () => {
  const db = await openDatabase();
  try {
    await db.exec(enableAnon);
    // Так таблица выглядела у заказчика: появилась после enable_anon_access.
    await db.exec(migration);
    await db.exec("DROP POLICY sgt_anon_full ON warehouse_production_plans");
    await assert.rejects(insertAs(db, "anon"), /row-level security/);

    await db.exec(migration);
    assert.equal(await insertAs(db, "anon"), 1);
  } finally {
    await db.close();
  }
});

test("база на секретном ключе: планы пишет сервер, публике закрыто", async () => {
  const db = await openDatabase();
  try {
    await db.exec(migration);
    await db.exec(migration);
    // У роли нет BYPASSRLS — как на своей базе: доступ даёт политика.
    assert.equal(await insertAs(db, "service_role"), 1);
    await db.exec("GRANT SELECT, INSERT ON warehouse_production_plans TO anon");
    await assert.rejects(insertAs(db, "anon"), /row-level security/);
  } finally {
    await db.close();
  }
});
