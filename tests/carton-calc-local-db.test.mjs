// =========================================================
// FILE: tests/carton-calc-local-db.test.mjs
// База калькулятора в автономном режиме (локальная JSON-БД).
//
// Когда сервер недоступен, админка работает с локальной копией базы.
// Там тоже должна работать запись калькулятора: иначе в режиме
// автономии человек не мог бы ни сохранить, ни удалить строку.
//
// Запуск: npm run test:carton-calc-local
// =========================================================

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// Изолированная временная папка: тест не должен трогать рабочую БД.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sgt-carton-local-"));
process.env.SGT_DATA_DIR = tmpDir;

const {
  getCartonCalcDatabaseWithSource,
  saveCartonCalcDatabase,
} = await import("../src/lib/carton-calc-db.ts");
const { getLocalJsonDbClient } = await import("../src/lib/local-json-db.ts");

const BASE = {
  version: 1,
  dies: [{ id: "d-1", name: "Коробка 300×200", a: 300, b: 200, note: "" }],
  formats: [
    {
      id: "f-1",
      name: "2050×1200",
      boardName: "Т32 BC",
      w: 2050,
      l: 1200,
      price: 420,
    },
  ],
};

async function rows(table) {
  const res = await getLocalJsonDbClient().from(table).select("*");
  return res.data ?? [];
}

test("в локальном режиме база сохраняется в таблицы", async () => {
  const saved = await saveCartonCalcDatabase(BASE);
  assert.equal(saved.storage, "tables", "локальная БД — это тоже таблицы");

  const sheets = await rows("carton_calc_sheets");
  assert.equal(sheets.length, 1, "лист записан");
  assert.equal(sheets[0].name, "2050×1200");
  assert.equal(Number(sheets[0].price), 420);

  const dies = await rows("carton_calc_dies");
  assert.equal(dies.length, 1, "штанцформа записана");
});

test("в локальном режиме читается то, что записано", async () => {
  const { database, source } = await getCartonCalcDatabaseWithSource();
  assert.equal(source, "tables");
  assert.equal(database.formats.length, 1);
  assert.equal(database.formats[0].price, 420);
  assert.equal(database.dies.length, 1);
  assert.equal(database.dies[0].name, "Коробка 300×200");
});

test("повторное сохранение в локальном режиме не плодит дубликаты", async () => {
  await saveCartonCalcDatabase(BASE);
  await saveCartonCalcDatabase(BASE);
  assert.equal((await rows("carton_calc_sheets")).length, 1, "лист всё ещё один");
  assert.equal((await rows("carton_calc_dies")).length, 1);
});

test("удаление строки в локальном режиме убирает её из таблиц", async () => {
  await saveCartonCalcDatabase({
    version: 1,
    dies: [],
    formats: BASE.formats,
  });
  assert.equal((await rows("carton_calc_dies")).length, 0, "штанцформа удалена");
  assert.equal((await rows("carton_calc_sheets")).length, 1, "лист остался");
});

test("резервная копия в settings тоже заполняется", async () => {
  await saveCartonCalcDatabase(BASE);
  const settings = await rows("settings");
  const record = settings.find((r) => r.key === "carton_calc_database");
  assert.ok(record, "запись в settings есть");
  const parsed = JSON.parse(String(record.value));
  assert.equal(parsed.formats.length, 1);
  assert.equal(parsed.formats[0].price, 420);
});
