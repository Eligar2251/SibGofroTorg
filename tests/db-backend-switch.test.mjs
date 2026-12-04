// =========================================================
// FILE: tests/db-backend-switch.test.mjs
// Переключение между двумя базами (Beget и облачный Supabase):
//   • данные новой базы появляются сразу, а не через пару минут;
//   • достаточно URL + публичного (anon) ключа — как раньше;
//   • перенос между базами доступен и по публичному ключу.
//
// ЗАЧЕМ ФАЙЛ
// 1. Страницы сайта отдаются как ISR (`export const revalidate = 120`),
//    а товары и категории читаются через unstable_cache с тегами.
//    Кэш живёт 2 минуты и не знает, из какой базы пришли данные:
//    после переключения сайт показывал старую базу — «данные не сразу
//    подгружаются». Переключение обязано сбрасывать и кэш данных, и
//    кэш страниц.
// 2. Раньше подключение считалось настроенным только если указан
//    СЕКРЕТНЫЙ ключ (service_role). С одним лишь публичным ключом
//    база выглядела «не настроенной», и запросы молча уходили на
//    другую базу. URL + anon-ключ должны работать как раньше.
//
// Запуск: npm run test:db-backend-switch
// =========================================================

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

import {
  getDbRuntimeConfig,
  resolveSupabaseCredentials,
  saveDbRuntimeConfig,
} from "../src/lib/db-runtime-config.ts";

const ROOT = process.cwd();
const SWITCH_ROUTE = path.join(
  ROOT,
  "src/app/api/admin/database/backend/route.ts"
);
const SERVER_ENGINE = path.join(ROOT, "src/lib/supabase-server-engine.ts");
const TRANSFER_SERVICE = path.join(ROOT, "src/lib/db-transfer-service.ts");
const ANON_ACCESS = path.join(ROOT, "supabase/enable_anon_access.sql");
const FULL = path.join(ROOT, "supabase/FULL_DATABASE_MIGRATION.sql");

const ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.anon.partsig";
const SERVICE_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.service.partsig";

/** Временная папка с конфигурацией баз. */
function useTempConfigDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sgt-db-config-"));
  process.env.SGT_DATA_DIR = dir;
  return dir;
}

function writeConfig(config) {
  const dir = path.join(process.env.SGT_DATA_DIR);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "db-runtime-config.json"),
    JSON.stringify(config, null, 2),
    "utf8"
  );
}

/* ── 1. URL + публичный ключ снова достаточны ─────────────────────── */

test("база с одним публичным ключом считается настроенной", () => {
  useTempConfigDir();
  writeConfig({
    activeBackend: "primary",
    autoFailover: false,
    primary: {
      label: "Supabase #1 (основной)",
      url: "https://nelagengickom.beget.app",
      anonKey: ANON_KEY,
      serviceRoleKey: "",
    },
    secondary: {
      label: "Supabase #2 (резервный)",
      url: "https://abcdefgh.supabase.co",
      anonKey: "sb_publishable_second",
      serviceRoleKey: "sb_secret_second",
    },
  });

  const primary = resolveSupabaseCredentials("primary");
  assert.equal(primary.configured, true, "URL + anon-ключ — это настроенная база");
  assert.equal(primary.readKey, ANON_KEY, "читаем тем ключом, который задан");
  assert.equal(primary.writable, false, "секретного ключа нет — запись без оговорок невозможна");
  assert.equal(primary.url, "https://nelagengickom.beget.app");
});

test("секретный ключ имеет приоритет при чтении", () => {
  useTempConfigDir();
  writeConfig({
    activeBackend: "primary",
    primary: {
      label: "Supabase #1",
      url: "https://nelagengickom.beget.app",
      anonKey: ANON_KEY,
      serviceRoleKey: SERVICE_KEY,
    },
    secondary: { label: "Supabase #2", url: "", anonKey: "", serviceRoleKey: "" },
  });

  const primary = resolveSupabaseCredentials("primary");
  assert.equal(primary.readKey, SERVICE_KEY);
  assert.equal(primary.writable, true);
  assert.equal(primary.configured, true);
});

test("без ключей база не настроена", () => {
  useTempConfigDir();
  writeConfig({
    activeBackend: "primary",
    primary: { label: "Supabase #1", url: "https://nelagengickom.beget.app", anonKey: "", serviceRoleKey: "" },
    secondary: { label: "Supabase #2", url: "", anonKey: "", serviceRoleKey: "" },
  });

  const primary = resolveSupabaseCredentials("primary");
  assert.equal(primary.configured, false);
  assert.equal(primary.readKey, "");
});

test("переключение на вторую базу сохраняется и читается сразу", () => {
  useTempConfigDir();
  writeConfig({
    activeBackend: "primary",
    primary: { label: "Supabase #1", url: "https://a.beget.app", anonKey: ANON_KEY, serviceRoleKey: "" },
    secondary: { label: "Supabase #2", url: "https://b.supabase.co", anonKey: "sb_publishable_b", serviceRoleKey: "" },
  });

  saveDbRuntimeConfig({
    activeBackend: "secondary",
    secondary: { label: "Supabase #2", url: "https://b.supabase.co", anonKey: "sb_publishable_b" },
  });

  assert.equal(getDbRuntimeConfig().activeBackend, "secondary");
  const secondary = resolveSupabaseCredentials("secondary");
  assert.equal(secondary.configured, true, "вторая база настроена по URL + anon");
  assert.equal(secondary.readKey, "sb_publishable_b");
});

/* ── 2. Переключение сбрасывает кэши ──────────────────────────────── */

test("переключение базы сбрасывает кэш данных и кэш страниц", () => {
  const route = fs.readFileSync(SWITCH_ROUTE, "utf8");
  assert.match(route, /revalidateTag\(/, "кэш данных по тегам сбрасывается");
  assert.match(
    route,
    /revalidatePath\(\s*"\/"\s*,\s*"layout"\s*\)/,
    "кэш страниц (ISR) сбрасывается — иначе сайт 2 минуты показывает старую базу"
  );
  for (const tag of ["products", "categories", "settings", "home-tiles"]) {
    assert.ok(
      route.includes(`"${tag}"`),
      `тег ${tag} сбрасывается при переключении`
    );
  }
  // Схема, товары в памяти и Realtime тоже должны обновиться.
  assert.match(route, /invalidateDatabaseSchemaCache\(\)/);
  assert.match(route, /invalidateProductsCache\(\)/);
  assert.match(route, /reconnectRealtimeHub\(\)/);
});

test("при переключении сбрасываются ВСЕ теги кэша данных приложения", () => {
  // Список тегов в маршруте переключения должен покрывать каждый
  // unstable_cache-тег в проекте: иначе часть разделов продолжит
  // показывать старую базу ещё две минуты.
  const route = fs.readFileSync(SWITCH_ROUTE, "utf8");
  const block = route.slice(
    route.indexOf("const DATA_TAGS"),
    route.indexOf("];", route.indexOf("const DATA_TAGS"))
  );
  const known = new Set(["dimension-profiles"]);

  const libDir = path.join(ROOT, "src/lib");
  for (const file of fs.readdirSync(libDir)) {
    if (!file.endsWith(".ts")) continue;
    const text = fs.readFileSync(path.join(libDir, file), "utf8");
    const re = /tags:\s*\[([^\]]*)\]/g;
    let m;
    while ((m = re.exec(text))) {
      for (const raw of m[1].split(",")) {
        const tag = raw.trim().replace(/^["'`]|["'`]$/g, "");
        if (!tag || tag.includes("${")) continue;
        if (/^[A-Z_]+$/.test(tag)) continue; // константа — учтена отдельно
        known.add(tag);
      }
    }
  }

  const missing = [...known].filter((tag) => !block.includes(`"${tag}"`));
  assert.deepEqual(
    missing,
    [],
    `эти теги не сбрасываются при переключении: ${missing.join(", ")}`
  );
});

test("чтение базы идёт тем ключом, который задан", () => {
  const engine = fs.readFileSync(SERVER_ENGINE, "utf8");
  assert.ok(
    !/createDirectSupabaseClient\(\s*creds\.url,\s*creds\.serviceRoleKey/.test(engine),
    "клиент не создаётся с пустым секретным ключом — иначе база выглядит недоступной"
  );
  assert.match(
    engine,
    /createDirectSupabaseClient\(\s*creds\.url,\s*creds\.readKey/,
    "клиент создаётся с ключом для чтения (секретный, иначе публичный)"
  );
});

test("перенос между базами работает по публичному ключу", () => {
  const service = fs.readFileSync(TRANSFER_SERVICE, "utf8");
  assert.match(
    service,
    /fetchApiSchema\(creds\.url,\s*creds\.readKey\)/,
    "схема базы для переноса читается ключом для чтения"
  );
  assert.match(
    service,
    /createDirectSupabaseClient\(creds\.url,\s*creds\.readKey/,
    "данные для переноса читаются ключом для чтения"
  );
});

/* ── 3. Роль anon на своей базе ───────────────────────────────────── */

test("публичный ключ видит данные и служебные функции после enable_anon_access.sql", { timeout: 120000 }, async () => {
  // Именно это нужно для связи между двумя базами: перенос ходит по
  // служебным функциям sgt_export_app_data / sgt_restore_app_data.
  // Без прав роли anon они недоступны, и перенос «не работает».
  const db = await PGlite.create({ extensions: { pgcrypto } });
  try {
    await db.exec(`
      CREATE ROLE anon NOLOGIN;
      CREATE ROLE authenticated NOLOGIN;
      CREATE ROLE service_role NOLOGIN BYPASSRLS;
      CREATE TABLE products (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL
      );
      ALTER TABLE products ENABLE ROW LEVEL SECURITY;
      INSERT INTO products (name) VALUES ('Коробка');
      CREATE FUNCTION public.sgt_export_app_data() RETURNS jsonb
        LANGUAGE sql AS $$ SELECT jsonb_build_object('products', 1) $$;
      CREATE FUNCTION public.sgt_restore_app_data(p_snapshot jsonb) RETURNS jsonb
        LANGUAGE sql AS $$ SELECT p_snapshot $$;
      REVOKE ALL ON FUNCTION public.sgt_export_app_data() FROM PUBLIC, anon, authenticated;
      REVOKE ALL ON FUNCTION public.sgt_restore_app_data(jsonb) FROM PUBLIC, anon, authenticated;
      GRANT EXECUTE ON FUNCTION public.sgt_export_app_data() TO service_role;
      GRANT EXECUTE ON FUNCTION public.sgt_restore_app_data(jsonb) TO service_role;
    `);

    // До скрипта роли anon недоступно ничего.
    await db.exec("SET ROLE anon;");
    await assert.rejects(
      async () => db.query("SELECT count(*)::int n FROM products"),
      /permission denied/i,
      "до скрипта anon не видит данные"
    );
    await db.exec("RESET ROLE;");

    await db.exec(fs.readFileSync(ANON_ACCESS, "utf8"));

    await db.exec("SET ROLE anon;");
    const rows = await db.query("SELECT count(*)::int n FROM products");
    assert.equal(rows.rows[0].n, 1, "после скрипта anon видит данные");

    const fn = await db.query(
      "SELECT has_function_privilege('anon', 'public.sgt_export_app_data()', 'EXECUTE') AS ok"
    );
    assert.equal(fn.rows[0].ok, true, "роль anon может вызывать служебные функции переноса");

    const fn2 = await db.query(
      "SELECT has_function_privilege('anon', 'public.sgt_restore_app_data(jsonb)', 'EXECUTE') AS ok"
    );
    assert.equal(fn2.rows[0].ok, true, "роль anon может заливать данные в базу");
  } finally {
    await db.close();
  }
});

test("общая миграция отдаёт служебные функции только служебной роли", () => {
  const migration = fs.readFileSync(FULL, "utf8");
  assert.match(
    migration,
    /REVOKE ALL ON FUNCTION public\.sgt_export_app_data\(\) FROM PUBLIC, anon, authenticated;/,
    "миграция не открывает служебные функции всем подряд"
  );
  assert.match(
    migration,
    /GRANT EXECUTE ON FUNCTION public\.sgt_export_app_data\(\) TO service_role;/,
    "служебные функции выданы служебной роли"
  );
});
