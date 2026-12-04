// =========================================================
// FILE: tests/db-transfer-service.test.mjs
// Интеграционная проверка переноса данных между двумя базами:
// серверный снимок источника, транзакционная замена в целевой базе
// и сверка результата.
// =========================================================

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sgt-db-transfer-'));
process.env.SGT_DATA_DIR = temp;

const { transferBetweenBackends, compareBackends, probeTransferBackend } = await import(
  '../src/lib/db-transfer-service.ts'
);
const { saveDbRuntimeConfig } = await import('../src/lib/db-runtime-config.ts');
const { saveFullBackupSettings, readFullBackupSettings } = await import(
  '../src/lib/full-backup-settings.ts'
);

test.after(() => fs.rmSync(temp, { recursive: true, force: true }));

/** Поднимает две базы с общей миграцией и подменяет fetch на них. */
async function withTwoDatabases(run) {
  const primary = new PGlite();
  const secondary = new PGlite();
  const originalFetch = globalThis.fetch;
  const sql = fs.readFileSync('supabase/migration_complete_app_backup.sql', 'utf8');
  const setup = `create role anon; create role authenticated; create role service_role;
    create table products(id text primary key, name text);
    create table orders(id text primary key, sum int);`;
  const envNames = [
    'SUPABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
    'SUPABASE_SECONDARY_URL',
    'SUPABASE_SECONDARY_SECRET_KEY',
  ];
  const previous = envNames.map((key) => process.env[key]);
  try {
    await primary.exec(setup);
    await secondary.exec(setup);
    await primary.exec(sql);
    await secondary.exec(sql);

    process.env.SUPABASE_URL = 'https://primary.test';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake-primary-secret';
    process.env.SUPABASE_SECONDARY_URL = 'https://secondary.test';
    process.env.SUPABASE_SECONDARY_SECRET_KEY = 'fake-secondary-secret';

    globalThis.fetch = async (input, init) => {
      const url = String(input);
      const db = url.includes('primary.test') ? primary : secondary;
      const json = (value, status = 200) =>
        new Response(JSON.stringify(value), {
          status,
          headers: { 'Content-Type': 'application/json' },
        });
      try {
        if (url.includes('/rest/v1/rpc/sgt_export_app_data')) {
          const snapshot = (await db.query('select public.sgt_export_app_data() as v')).rows[0].v;
          return json(snapshot);
        }
        if (url.includes('/rest/v1/rpc/sgt_restore_app_data')) {
          const parsed = JSON.parse(String(init.body));
          const result = (
            await db.query('select public.sgt_restore_app_data($1::jsonb) as v', [
              JSON.stringify(parsed.p_snapshot),
            ])
          ).rows[0].v;
          return json(result);
        }
        // Схема API: список таблиц и RPC-функций.
        if (/\/rest\/v1\/?$/.test(url)) {
          const tables = (
            await db.query(
              `select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
               where n.nspname = 'public' and c.relkind = 'r' order by c.relname`
            )
          ).rows.map((row) => row.name);
          // Служебные функции выданы только service_role. Если запрос
          // пришёл с публичным ключом, PostgREST их не показывает —
          // повторяем это в заглушке.
          const headers = new Headers(init?.headers || {});
          const apikey = String(headers.get('apikey') || '');
          const isPublicKey = apikey.startsWith('sb_publishable_');
          const functions = isPublicKey
            ? []
            : (
              await db.query(
                `select p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                 where n.nspname = 'public' and p.proname like 'sgt_%' order by p.proname`
              )
            ).rows.map((row) => row.name);
          return json({
            definitions: Object.fromEntries(tables.map((name) => [name, { properties: {} }])),
            paths: Object.fromEntries(functions.map((name) => [`/rpc/${name}`, {}])),
          });
        }
        if (url.includes('/rest/v1/products')) {
          const rows = await db.query('select count(*)::int as n from products');
          return new Response(null, {
            status: 200,
            headers: {
              'Content-Range': `0-0/${rows.rows[0].n}`,
              'Content-Type': 'application/json',
            },
          });
        }
        throw new Error(`Unexpected URL ${url}`);
      } catch (e) {
        return json({ message: e.message, code: 'TEST' }, 400);
      }
    };

    saveDbRuntimeConfig({ activeBackend: 'primary', autoFailover: true });
    saveFullBackupSettings({
      enabled: false,
      intervalSec: 150,
      targets: { local: false, primary: false, secondary: false },
    });
    await run({ primary, secondary });
  } finally {
    globalThis.fetch = originalFetch;
    envNames.forEach((key, index) =>
      previous[index] === undefined
        ? delete process.env[key]
        : (process.env[key] = previous[index])
    );
    await primary.close();
    await secondary.close();
  }
}

test('the transfer copies every table and both databases end up identical', async () => {
  await withTwoDatabases(async ({ primary, secondary }) => {
    await primary.exec(
      "insert into products(id,name) values ('p1','Короб'), ('p2','Плёнка'); insert into orders(id,sum) values ('o1',1500);"
    );
    await secondary.exec("insert into products(id,name) values ('old','Старый товар');");

    const before = await compareBackends('primary', 'secondary');
    assert.equal(before.identical, false);
    assert.equal(before.totalSource, 3);
    assert.equal(before.totalTarget, 1);

    const result = await transferBetweenBackends('primary', 'secondary', { confirmReplace: true });
    assert.equal(result.rows, 3);
    assert.equal(result.comparison.identical, true);
    assert.ok(result.summary.includes('Перенос выполнен'));

    const products = await secondary.query('select id,name from products order by id');
    assert.deepEqual(products.rows, [
      { id: 'p1', name: 'Короб' },
      { id: 'p2', name: 'Плёнка' },
    ]);
    const orders = await secondary.query('select id,sum from orders');
    assert.deepEqual(orders.rows, [{ id: 'o1', sum: 1500 }]);
  });
});

test('a transfer without an explicit confirmation is refused', async () => {
  await withTwoDatabases(async () => {
    await assert.rejects(
      transferBetweenBackends('primary', 'secondary'),
      /Подтвердите полную замену/
    );
  });
});

test('a transfer into the same database is refused', async () => {
  await withTwoDatabases(async () => {
    await assert.rejects(
      transferBetweenBackends('primary', 'primary', { confirmReplace: true }),
      /разные базы|совпадают/
    );
  });
});

test('a database without the copy functions is reported as not ready', async () => {
  await withTwoDatabases(async ({ secondary }) => {
    await secondary.exec('drop function public.sgt_restore_app_data(jsonb);');
    const status = await probeTransferBackend('secondary');
    assert.equal(status.reachable, true);
    assert.equal(status.hasSchema, true);
    assert.equal(status.hasCopyFunctions, false);
    await assert.rejects(
      transferBetweenBackends('primary', 'secondary', { confirmReplace: true }),
      /sgt_restore_app_data/
    );
  });
});

test('the probe explains that the schema description may be stale', async () => {
  // База настроена и отвечает, а служебных функций в описании схемы
  // нет. Человеку надо сказать не только «примените миграцию», но и
  // «обновите описание схемы» — иначе он заново переустанавливает
  // уже установленную миграцию, и ничего не меняется.
  await withTwoDatabases(async ({ secondary }) => {
    await secondary.exec('drop function public.sgt_restore_app_data(jsonb);');
    const status = await probeTransferBackend('secondary');
    assert.ok(status.error, 'причина объяснена');
    assert.ok(
      status.error.includes("NOTIFY pgrst, 'reload schema'"),
      'сказано, как обновить описание схемы'
    );
  });
});

test('a public key is reported as the real cause', async () => {
  // С публичным ключом PostgREST не показывает функции, выданные
  // только service_role. База выглядит «без миграции», хотя миграция
  // выполнена. Сообщение должно прямо называть ключ причиной — иначе
  // человек заново переустанавливает миграцию, а дело было в ключе.
  await withTwoDatabases(async () => {
    const previous = process.env.SUPABASE_SECONDARY_SECRET_KEY;
    process.env.SUPABASE_SECONDARY_SECRET_KEY = 'sb_publishable_public_key';
    try {
      const status = await probeTransferBackend('secondary');
      assert.equal(status.hasSchema, true, 'таблицы видны и при публичном ключе');
      assert.equal(status.hasCopyFunctions, false, 'служебные функции скрыты');
      assert.ok(status.error, 'причина объяснена');
      assert.ok(
        status.error.includes('публичный ключ'),
        'сообщение прямо называет ключ причиной'
      );
      assert.ok(
        /секретн/i.test(status.error) && status.error.includes('service_role'),
        'сообщение говорит, что служебные функции выданы только служебной роли'
      );
      assert.ok(
        status.error.includes('enable_anon_access.sql'),
        'сообщение называет скрипт, который открывает доступ по публичному ключу'
      );
      assert.ok(
        status.error.includes('mint-service-key'),
        'сообщение подсказывает, как получить секретный ключ на своём PostgreSQL'
      );
    } finally {
      if (previous === undefined) delete process.env.SUPABASE_SECONDARY_SECRET_KEY;
      else process.env.SUPABASE_SECONDARY_SECRET_KEY = previous;
    }
  });
});

test('the probe reports an unconfigured database without touching the network', async () => {
  await withTwoDatabases(async () => {
    const previous = process.env.SUPABASE_SECONDARY_URL;
    const previousKey = process.env.SUPABASE_SECONDARY_SECRET_KEY;
    delete process.env.SUPABASE_SECONDARY_URL;
    delete process.env.SUPABASE_SECONDARY_SECRET_KEY;
    try {
      const { saveDbRuntimeConfig: save } = await import('../src/lib/db-runtime-config.ts');
      save({ secondary: { label: 'Supabase #2', url: '', anonKey: '', serviceRoleKey: '' } });
      const status = await probeTransferBackend('secondary');
      assert.equal(status.configured, false);
      assert.equal(status.reachable, false);
      assert.ok(status.error.includes('URL'));
    } finally {
      if (previous !== undefined) process.env.SUPABASE_SECONDARY_URL = previous;
      if (previousKey !== undefined) process.env.SUPABASE_SECONDARY_SECRET_KEY = previousKey;
    }
  });
});
