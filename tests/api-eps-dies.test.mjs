// =========================================================
// FILE: tests/api-eps-dies.test.mjs
// Штанцы из EPS через настоящие API-роуты.
// Запуск: npm run test:eps-die-api
// =========================================================

import assert from "node:assert/strict";
import test from "node:test";

const { GET, POST } = await import("../src/app/api/admin/eps-dies/route.ts");
const one = await import("../src/app/api/admin/eps-dies/[id]/route.ts");
const { STUB_DB, STUB_FAIL_WRITES, STUB_MISSING_TABLES, resetStubDb } = await import(
  "./stubs/stub-supabase.ts"
);

const DRAWING = {
  version: 1,
  styles: [
    { color: "#ff0000", spot: "CutContour", width: 0.2, dash: [], fill: false, role: "cut" },
    { color: "#0000ff", spot: "", width: 0.2, dash: [], fill: false, role: "crease" },
  ],
  lines: [
    { s: 0, d: "M0 0L300.5 0L300.5 200L0 200Z" },
    { s: 1, d: "M100 0L100 200" },
  ],
};

function seed() {
  STUB_MISSING_TABLES.length = 0;
  STUB_FAIL_WRITES.length = 0;
  resetStubDb({ eps_dies: [], activity_logs: [] });
}

async function call(handler, id, body) {
  const response = await handler(
    new Request("http://test.local/api", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
    }),
    { params: Promise.resolve({ id }) },
  );
  return { status: response.status, body: await response.json() };
}
const list = async () => (await GET()).json();

test("сохранение, правка масштаба, открытие и удаление", async () => {
  seed();
  const created = await call(POST, "", { name: " Короб ", fileName: "короб.eps", drawing: DRAWING });
  assert.equal(created.status, 200, created.body.error);
  const { die } = created.body;
  assert.deepEqual([die.name, die.w, die.h, die.scale], ["Короб", 300.5, 200, 1]);
  assert.deepEqual(die.summary.blanks[0].across, [100]);

  const { body: opened } = await call(one.GET, die.id);
  assert.deepEqual(opened.die.drawing, DRAWING);

  const changed = await call(one.PUT, die.id, { ...die, scale: 2, drawing: DRAWING });
  assert.deepEqual([changed.body.die.w, changed.body.die.h], [601, 400]);
  // Чертёж остаётся в размерах файла, множитель хранится отдельно.
  assert.deepEqual((await call(one.GET, die.id)).body.die.drawing, DRAWING);

  const { dies } = await list();
  assert.equal(dies.length, 1);
  assert.equal(dies[0].drawing, undefined, "в списке чертежей нет");

  assert.equal((await call(one.DELETE, die.id)).status, 200);
  assert.equal(STUB_DB.eps_dies.rows.length, 0);
  assert.equal((await call(one.DELETE, die.id)).status, 400);
});

test("привязка к товарам: в списке, без повторов, не теряется при правке", async () => {
  seed();
  const { die } = (
    await call(POST, "", { name: "К", drawing: DRAWING, productIds: ["p1", "p2", "p1", " ", null] })
  ).body;
  assert.deepEqual(die.summary.productIds, ["p1", "p2"]);
  assert.deepEqual((await list()).dies[0].summary.productIds, ["p1", "p2"]);

  // Правка без поля товаров привязку не трогает, пустой список — снимает.
  const renamed = await call(one.PUT, die.id, { name: "К2", drawing: DRAWING });
  assert.deepEqual(renamed.body.die.summary.productIds, ["p1", "p2"]);
  await call(one.PUT, die.id, { name: "К2", drawing: DRAWING, productIds: [] });
  assert.deepEqual((await call(one.GET, die.id)).body.die.summary.productIds, []);
});

test("цена работы сохраняется, при правке без неё остаётся прежней", async () => {
  seed();
  const { die } = (await call(POST, "", { name: "К", drawing: DRAWING, work: 4.505 })).body;
  assert.equal(die.summary.work, 4.51);
  const renamed = await call(one.PUT, die.id, { name: "К2", drawing: DRAWING });
  assert.equal(renamed.body.die.summary.work, 4.51);
  for (const work of [-5, "много", null]) {
    assert.equal((await call(one.PUT, die.id, { name: "К", drawing: DRAWING, work })).body.die.summary.work, 0);
  }
});

test("неверные данные не сохраняются", async () => {
  seed();
  for (const bad of [
    { name: "", drawing: DRAWING },
    { name: "К", drawing: null },
    { name: "К", scale: 0, drawing: DRAWING },
    { name: "К", drawing: { ...DRAWING, lines: [{ s: 0, d: "<svg>" }] } },
  ]) {
    assert.equal((await call(POST, "", bad)).status, 400);
  }
  assert.equal(STUB_DB.eps_dies.rows.length, 0);
});

test("нет таблицы или прав: подсказка про миграцию", async () => {
  seed();
  STUB_MISSING_TABLES.push("eps_dies");
  const body = await list();
  assert.deepEqual(body.dies, []);
  assert.match(body.notice, /migration_eps_dies\.sql/);
  STUB_MISSING_TABLES.length = 0;

  STUB_FAIL_WRITES.push("eps_dies");
  const refused = await call(POST, "", { name: "К", drawing: DRAWING });
  assert.equal(refused.status, 400);
  assert.match(refused.body.error, /нет прав доступа.*migration_eps_dies\.sql/);
  STUB_FAIL_WRITES.length = 0;
});
