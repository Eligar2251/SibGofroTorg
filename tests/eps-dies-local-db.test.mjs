// =========================================================
// FILE: tests/eps-dies-local-db.test.mjs
// Штанцы из EPS в автономном режиме (локальная JSON-БД).
// Запуск: npm run test:eps-die-local
// =========================================================

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

process.env.SGT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "sgt-eps-"));
const store = await import("../src/lib/eps-die/store.ts");

test("штанц сохраняется, меняется и удаляется", async () => {
  const drawing = {
    version: 1,
    styles: [{ color: "#000000", spot: "", width: 0.2, dash: [], fill: false, role: "cut" }],
    lines: [{ s: 0, d: "M0 0L120 0L120 80L0 80Z" }],
  };
  const die = await store.createEpsDie({ name: "Лоток", fileName: "a.eps", drawing }, "Тест");
  await store.updateEpsDie(die.id, { name: "Лоток 2", fileName: "a.eps", drawing });
  const [saved] = await store.listEpsDies();
  assert.deepEqual([saved.name, saved.w, saved.h], ["Лоток 2", 120, 80]);
  assert.deepEqual((await store.getEpsDie(die.id)).drawing, drawing);
  await store.deleteEpsDie(die.id);
  assert.deepEqual(await store.listEpsDies(), []);
});
