// =========================================================
// FILE: tests/production-plans-local-db.test.mjs
// Планы на изготовление в автономном режиме (локальная JSON-БД).
// Запуск: npm run test:production-plan-local
// =========================================================

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

process.env.SGT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "sgt-plans-"));

const store = await import("../src/lib/production-plan-store.ts");
const { getLocalJsonDbClient } = await import("../src/lib/local-json-db.ts");

test("план создаётся, правится, проводится, отменяется и удаляется", async () => {
  const db = getLocalJsonDbClient();
  await db.from("products").insert([
    { id: "sheet", name: "Лист", stock_qty: 100, purchase_price: 40, price: 80 },
    { id: "box", name: "Коробка", stock_qty: 0, purchase_price: 0, price: 55 },
  ]);
  const line = {
    id: "l1", productId: "box", name: "Коробка", sheetProductId: "sheet",
    sheetName: "Лист", perSheet: 4, quantity: 40, quantityManual: true,
  };
  const stock = async () =>
    Object.fromEntries(
      (await db.from("products").select("*")).data.map((p) => [p.id, Number(p.stock_qty)]),
    );

  const plan = await store.createProductionPlan({ lines: [line] }, "Тест");
  const edited = await store.updateProductionPlan(plan.id, {
    rev: plan.rev, date: plan.date, lines: [{ ...line, quantity: 80 }],
  });
  assert.equal(edited.lines[0].sheets, 20);

  const { plan: posted } = await store.postProductionPlan(plan.id, { rev: edited.rev });
  assert.equal(posted.status, "posted");
  assert.deepEqual(await stock(), { sheet: 80, box: 80 });

  await store.unpostProductionPlan(plan.id);
  assert.deepEqual(await stock(), { sheet: 100, box: 0 });

  await store.deleteProductionPlan(plan.id);
  assert.deepEqual(await store.listProductionPlans(), []);
});
