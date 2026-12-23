// =========================================================
// FILE: tests/api-production-plans.test.mjs
// Планы на изготовление через настоящие API-роуты: создание, правка,
// проведение комплектацией КМП-…, отмена, удаление.
// Запуск: npm run test:production-plan-api
// =========================================================

import assert from "node:assert/strict";
import test from "node:test";

const { GET, POST } = await import(
  "../src/app/api/admin/warehouse/production-plans/route.ts"
);
const { PUT, PATCH, DELETE } = await import(
  "../src/app/api/admin/warehouse/production-plans/[id]/route.ts"
);
const assemblyApi = await import(
  "../src/app/api/admin/warehouse/assemblies/[id]/route.ts"
);
const { STUB_DB, STUB_FAIL_WRITES, STUB_MISSING_TABLES, resetStubDb } = await import(
  "./stubs/stub-supabase.ts"
);

function seed(sheetStock = 500) {
  STUB_MISSING_TABLES.length = 0;
  resetStubDb({
    products: [
      { id: "sheet", name: "Гофролист Т-24", sku: "GL", stock_qty: sheetStock, in_stock: true, purchase_price: 40, price: 80 },
      { id: "box", name: "Коробка 600", sku: "KB", stock_qty: 0, in_stock: false, purchase_price: 0, price: 55 },
    ],
    warehouse_production_plans: [],
    warehouse_assemblies: [],
    warehouse_receipts: [],
    doc_counters: [{ key: "receipt", value: 0 }],
    counterparties: [],
    supplier_prices: [],
    bank_payments: [],
    transports: [],
    settings: [],
    activity_logs: [],
  });
}

const LINE = {
  id: "l1",
  productId: "box",
  name: "Коробка 600",
  sheetProductId: "sheet",
  sheetName: "Гофролист Т-24",
  perSheet: 4,
  quantity: 100,
  quantityManual: true,
};

const stock = (id) =>
  Number(STUB_DB.products.rows.find((r) => r.id === id).stock_qty);

async function call(handler, id, body) {
  const res = await handler(
    new Request("http://test.local/api", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
    }),
    { params: Promise.resolve({ id }) },
  );
  return { status: res.status, body: await res.json() };
}

async function createPlan(lines = [LINE]) {
  const { status, body } = await call(POST, "", { date: "2026-12-23", lines, comment: "Срочно" });
  assert.equal(status, 200, body.error);
  return body.plan;
}

const listPlans = async () => (await (await GET()).json()).plans;

test("создание и правка плана не трогают склад", async () => {
  seed();
  const plan = await createPlan();
  assert.equal(plan.number, 1);
  assert.equal(plan.status, "draft");
  assert.equal(plan.lines[0].sheets, 25);

  const edited = await call(PUT, plan.id, {
    rev: plan.rev,
    date: "2026-12-24",
    comment: "",
    lines: [{ ...LINE, sheets: 27, sheetsManual: true, paid: true }],
  });
  assert.equal(edited.status, 200, edited.body.error);
  const [saved] = await listPlans();
  assert.equal(saved.date, "2026-12-24");
  assert.equal(saved.lines[0].sheets, 27);
  assert.equal(saved.lines[0].paid, true);
  assert.deepEqual([stock("sheet"), stock("box")], [500, 0]);
  assert.equal(STUB_DB.warehouse_assemblies.rows.length, 0);
});

test("проведение создаёт КМП, отмена возвращает остатки и правку", async () => {
  seed();
  const plan = await createPlan();
  const posted = await call(PATCH, plan.id, { action: "post", rev: plan.rev });
  assert.equal(posted.status, 200, posted.body.error);
  assert.equal(posted.body.plan.status, "posted");
  assert.equal(posted.body.plan.assemblyNumber, 1);
  assert.equal(posted.body.assembly.producedItems[0].unitCost, 12);
  assert.deepEqual([stock("sheet"), stock("box")], [475, 100]);

  const again = await call(PATCH, plan.id, { action: "post", rev: posted.body.plan.rev });
  assert.equal(again.status, 400);
  assert.match(again.body.error, /уже проведён/);
  assert.equal(stock("sheet"), 475, "второй раз листы не списались");

  assert.equal((await call(DELETE, plan.id)).status, 400, "проведённый не удалить");

  const undone = await call(PATCH, plan.id, { action: "unpost" });
  assert.equal(undone.status, 200, undone.body.error);
  assert.equal(undone.body.plan.status, "draft");
  assert.deepEqual([stock("sheet"), stock("box")], [500, 0]);

  assert.equal((await call(DELETE, plan.id)).status, 200);
  assert.deepEqual(await listPlans(), []);
});

test("два одновременных проведения списывают листы один раз", async () => {
  seed();
  const plan = await createPlan();
  const results = await Promise.all([
    call(PATCH, plan.id, { action: "post", rev: plan.rev }),
    call(PATCH, plan.id, { action: "post", rev: plan.rev }),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 400]);
  assert.equal(stock("sheet"), 475);
});

test("у проведённого плана меняются только оплата и комментарий", async () => {
  seed();
  const plan = await createPlan();
  const { body } = await call(PATCH, plan.id, { action: "post", rev: plan.rev });
  const edited = await call(PUT, plan.id, {
    rev: body.plan.rev,
    comment: "Оплачено наличными",
    lines: [{ ...LINE, quantity: 9999, paid: true }],
  });
  assert.equal(edited.status, 200, edited.body.error);
  const [saved] = await listPlans();
  assert.equal(saved.status, "posted");
  assert.equal(saved.lines[0].paid, true);
  assert.equal(saved.lines[0].quantity, 100);
  assert.equal(saved.comment, "Оплачено наличными");
});

test("отмена КМП из журнала возвращает план в черновики", async () => {
  seed();
  const plan = await createPlan();
  const { body } = await call(PATCH, plan.id, { action: "post", rev: plan.rev });
  const cancelled = await call(assemblyApi.PATCH, body.assembly.id, { action: "cancel" });
  assert.equal(cancelled.status, 200, cancelled.body.error);
  const [saved] = await listPlans();
  assert.equal(saved.status, "draft");
  const reposted = await call(PATCH, plan.id, { action: "post", rev: saved.rev });
  assert.equal(reposted.status, 200, reposted.body.error);
  assert.equal(stock("sheet"), 475);
});

test("нехватка листов: без согласия не проводится и план не застревает", async () => {
  seed(10);
  const plan = await createPlan();
  const refused = await call(PATCH, plan.id, { action: "post", rev: plan.rev });
  assert.equal(refused.status, 400);
  assert.equal(stock("sheet"), 10);
  const [saved] = await listPlans();
  assert.equal(saved.status, "draft");
  const forced = await call(PATCH, plan.id, { action: "post", rev: saved.rev, allowNegativeStock: true });
  assert.equal(forced.status, 200, forced.body.error);
  assert.equal(stock("sheet"), -15);
});

test("правка из устаревшей вкладки не затирает свежую", async () => {
  seed();
  const plan = await createPlan();
  await call(PUT, plan.id, { rev: plan.rev, lines: [{ ...LINE, quantity: 40 }] });
  const stale = await call(PUT, plan.id, { rev: plan.rev, lines: [] });
  assert.equal(stale.status, 400);
  assert.match(stale.body.error, /в другой вкладке/);
  assert.equal((await listPlans())[0].lines[0].quantity, 40);
});

test("без таблицы раздел открывается и объясняет, что делать", async () => {
  seed();
  STUB_MISSING_TABLES.push("warehouse_production_plans");
  const res = await GET();
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.match(body.notice, /migration_production_plans\.sql/);
  const created = await call(POST, "", { lines: [LINE] });
  assert.equal(created.status, 400);
  assert.match(created.body.error, /migration_production_plans\.sql/);
  STUB_MISSING_TABLES.length = 0;
});

test("отказ базы в правах объясняется по-русски, а не текстом Postgres", async () => {
  seed();
  STUB_FAIL_WRITES.push("warehouse_production_plans");
  const created = await call(POST, "", { lines: [LINE] });
  STUB_FAIL_WRITES.length = 0;
  assert.equal(created.status, 400);
  assert.match(created.body.error, /нет прав доступа.*migration_production_plans\.sql/);
});
