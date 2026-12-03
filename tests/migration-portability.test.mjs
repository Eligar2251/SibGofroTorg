import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

const MIGRATION = 'supabase/FULL_DATABASE_MIGRATION.sql';

// Файл миграции один и тот же для обеих баз (основной Supabase и резервной
// Beget). На обычном PostgreSQL без Supabase в нём не должно быть шагов,
// которые доступны только в Supabase: роли anon/authenticated/service_role и
// функция auth.role() создаёт сам файл.
test('shared migration applies to plain PostgreSQL without Supabase roles', { timeout: 120000 }, async () => {
  const db = new PGlite({ extensions: { pgcrypto } });
  try {
    const sql = fs.readFileSync(MIGRATION, 'utf8');
    await db.exec(sql);

    const tables = (await db.query(
      "SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r'",
    )).rows[0].n;
    assert.ok(tables >= 58, `expected at least 58 public tables, got ${tables}`);

    const roles = (await db.query(
      "SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') ORDER BY rolname",
    )).rows.map((r) => r.rolname);
    assert.deepEqual(roles, ['anon', 'authenticated', 'service_role']);

    const roleFn = await db.query("SELECT auth.role()::text AS role");
    assert.equal(roleFn.rows[0].role, 'service_role');

    // Политики служебных таблиц опираются на auth.role() = 'service_role'.
    const servicePolicies = await db.query(
      "SELECT count(*)::int AS n FROM pg_policies WHERE schemaname='public' AND qual LIKE '%auth.role()%'",
    );
    assert.ok(servicePolicies.rows[0].n > 0, 'expected RLS policies based on auth.role()');

    // Роль anon не должна получать служебный доступ.
    await db.exec('GRANT USAGE ON SCHEMA auth TO anon; GRANT EXECUTE ON FUNCTION auth.role() TO anon;');
    await db.exec('SET ROLE anon;');
    try {
      const anonRole = await db.query('SELECT auth.role()::text AS role');
      assert.equal(anonRole.rows[0].role, 'anon');
    } finally {
      await db.exec('RESET ROLE;');
    }

    // RPC копирования — обязательный контракт переноса между базами.
    const copyFns = (await db.query(
      "SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN ('sgt_export_app_data','sgt_restore_app_data') ORDER BY p.proname",
    )).rows.map((r) => r.proname);
    assert.deepEqual(copyFns, ['sgt_export_app_data', 'sgt_restore_app_data']);

    const exported = await db.query('SELECT public.sgt_export_app_data() IS NOT NULL AS ok');
    assert.equal(exported.rows[0].ok, true);
  } finally {
    await db.close();
  }
});
