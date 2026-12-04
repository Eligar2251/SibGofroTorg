// =========================================================
// FILE: tests/db-transfer.test.mjs
// Проверка логики переноса данных между двумя базами:
// сверка содержимого, разбор расхождений и план переноса.
// =========================================================

import assert from 'node:assert/strict';
import test from 'node:test';

const {
  buildTransferPlan,
  compareSnapshots,
  compareTableCounts,
  describeComparison,
  describeRestoreReport,
  snapshotTableCounts,
  MIGRATION_HINT,
  COPY_FUNCTION_HINT,
} = await import('../src/lib/db-transfer.ts');

const ready = (backend, label) => ({
  backend,
  label,
  configured: true,
  reachable: true,
  hasSchema: true,
  hasCopyFunctions: true,
  productsCount: 10,
  error: null,
});

test('counts rows per table of a snapshot and ignores malformed entries', () => {
  const counts = snapshotTableCounts({
    tables: { products: [{ id: 1 }, { id: 2 }], orders: [], broken: 'нет' },
  });
  assert.equal(counts.products, 2);
  assert.equal(counts.orders, 0);
  assert.equal(counts.broken, 0);
  assert.deepEqual(snapshotTableCounts(null), {});
  assert.deepEqual(snapshotTableCounts({}), {});
});

test('two identical databases compare as identical', () => {
  const snapshot = { tables: { products: [1, 2, 3], orders: [1] } };
  const result = compareSnapshots(snapshot, snapshot);
  assert.equal(result.identical, true);
  assert.equal(result.totalSource, 4);
  assert.equal(result.totalTarget, 4);
  assert.deepEqual(result.missingInTarget, []);
  assert.deepEqual(result.extraInTarget, []);
  assert.ok(describeComparison(result).includes('совпадает'));
});

test('differing row counts are reported per table', () => {
  const result = compareSnapshots(
    { tables: { products: [1, 2, 3], orders: [1, 2] } },
    { tables: { products: [1, 2], orders: [1, 2] } }
  );
  assert.equal(result.identical, false);
  assert.equal(result.totalSource, 5);
  assert.equal(result.totalTarget, 4);
  const products = result.diffs.find((d) => d.table === 'products');
  assert.equal(products.status, 'different');
  assert.equal(products.source, 3);
  assert.equal(products.target, 2);
  assert.ok(describeComparison(result).includes('различаются строки'));
});

test('tables missing in the target block the restore', () => {
  const result = compareTableCounts({ products: 2, orders: 1 }, { products: 2 });
  assert.equal(result.identical, false);
  assert.deepEqual(result.missingInTarget, ['orders']);
  assert.deepEqual(result.extraInTarget, []);
  const missing = result.diffs.find((d) => d.table === 'orders');
  assert.equal(missing.status, 'missing');
  assert.equal(missing.target, null);
});

test('extra tables in the target are reported', () => {
  const result = compareTableCounts({ products: 2 }, { products: 2, leftovers: 7 });
  assert.equal(result.identical, false);
  assert.deepEqual(result.extraInTarget, ['leftovers']);
  const extra = result.diffs.find((d) => d.table === 'leftovers');
  assert.equal(extra.status, 'extra');
  assert.equal(extra.source, 0);
  assert.equal(extra.target, 7);
});

test('a ready plan has no problems when both databases match', () => {
  const plan = buildTransferPlan(ready('primary', 'Supabase #1'), ready('secondary', 'Supabase #2'), {
    diffs: [],
    totalSource: 5,
    totalTarget: 5,
    identical: true,
    missingInTarget: [],
    extraInTarget: [],
  });
  assert.equal(plan.ready, true);
  assert.deepEqual(plan.problems, []);
});

test('an unconfigured, unreachable or unmigrated database blocks the transfer', () => {
  const unconfigured = buildTransferPlan(
    { ...ready('primary', 'Supabase #1'), configured: false },
    ready('secondary', 'Supabase #2')
  );
  assert.equal(unconfigured.ready, false);
  assert.ok(unconfigured.problems[0].includes('не настроена'));

  const unreachable = buildTransferPlan(
    { ...ready('primary', 'Supabase #1'), reachable: false, error: 'таймаут' },
    ready('secondary', 'Supabase #2')
  );
  assert.equal(unreachable.ready, false);
  assert.ok(unreachable.problems[0].includes('таймаут'));

  const noSchema = buildTransferPlan(
    { ...ready('primary', 'Supabase #1'), hasSchema: false },
    ready('secondary', 'Supabase #2')
  );
  assert.equal(noSchema.ready, false);
  assert.ok(noSchema.problems[0].includes(MIGRATION_HINT));

  const noFunctions = buildTransferPlan(
    { ...ready('primary', 'Supabase #1'), hasCopyFunctions: false },
    ready('secondary', 'Supabase #2')
  );
  assert.equal(noFunctions.ready, false);
  assert.ok(noFunctions.problems[0].includes('sgt_export_app_data'));
});

test('schema differences no longer block the transfer — they become warnings', () => {
  // Раньше разница в списках таблиц полностью отменяла перенос:
  // «Backup and target public table lists differ». Теперь общие
  // таблицы переносятся, а расхождения описываются в отчёте базы.
  const plan = buildTransferPlan(ready('primary', 'Supabase #1'), ready('secondary', 'Supabase #2'), {
    diffs: [],
    totalSource: 2,
    totalTarget: 0,
    identical: false,
    missingInTarget: ['orders'],
    extraInTarget: ['leftovers'],
  });
  assert.equal(plan.ready, true, 'перенос не отменяется');
  assert.equal(plan.problems.length, 0, 'препятствий нет');
  const warnings = (plan.warnings || []).join(' ');
  assert.ok(warnings.includes('orders'), 'названы таблицы, которых нет на цели');
  assert.ok(warnings.includes('leftovers'), 'названы лишние таблицы цели');
});

/* ── подсказка про служебные функции ──────────────────────────────── */

test('нет служебных функций — подсказка говорит и про миграцию, и про схему', () => {
  // Раньше человеку говорили только «примените миграцию». Если он её
  // уже выполнил, совет был бесполезен: он заново и заново
  // переустанавливал миграцию, а база так и не «появлялась».
  // Теперь сказано и второе: обновить описание схемы PostgREST.
  const plan = buildTransferPlan(
    { ...ready('primary', 'Supabase #1'), hasCopyFunctions: false },
    ready('secondary', 'Supabase #2')
  );
  assert.equal(plan.ready, false);
  const text = plan.problems.join(' ');
  assert.ok(text.includes('sgt_export_app_data'), 'названа конкретная функция');
  assert.ok(text.includes(COPY_FUNCTION_HINT), 'дана подсказка с обоими вариантами');
  assert.ok(
    text.includes("NOTIFY pgrst, 'reload schema'"),
    'сказано, как обновить описание схемы'
  );
  assert.ok(text.includes('FULL_DATABASE_MIGRATION.sql'), 'не забыт и вариант с миграцией');
});

test('нет служебных функций в целевой базе — тоже понятная подсказка', () => {
  const plan = buildTransferPlan(
    ready('primary', 'Supabase #1'),
    { ...ready('secondary', 'Supabase #2'), hasCopyFunctions: false }
  );
  assert.equal(plan.ready, false);
  const text = plan.problems.join(' ');
  assert.ok(text.includes('sgt_restore_app_data'));
  assert.ok(text.includes("NOTIFY pgrst, 'reload schema'"));
});

/* ── отчёт восстановления ────────────────────────────────────────── */

test('отчёт базы пересказывает, что перенесено и что пропущено', () => {
  const text = describeRestoreReport({
    tables: 58,
    rows: 1234,
    missing_on_target: ['warehouse_assemblies'],
    extra_on_target: ['leftovers'],
    skipped: ['orders'],
    cleared: ['old_orders'],
  });
  assert.ok(text.includes('58'), 'названо число таблиц');
  assert.ok(text.includes('1234'), 'названо число строк');
  assert.ok(text.includes('warehouse_assemblies'), 'названы отсутствующие таблицы');
  assert.ok(text.includes('leftovers'), 'названы лишние таблицы');
  assert.ok(text.includes('orders'), 'названы пропущенные таблицы');
  assert.ok(text.includes('old_orders'), 'названы очищенные таблицы');
  assert.equal(describeRestoreReport(null), '', 'пустой отчёт не добавляет текста');
});
