// =========================================================
// FILE: tests/salary-employee-order.test.mjs
// ПОРЯДОК СОТРУДНИКОВ В ТАБЛИЦЕ ЗАРПЛАТ
//
// Проверяем:
//   • чистую логику перестановки (src/lib/employee-order.ts);
//   • API сохранения порядка (PUT .../employees/order) на настоящем
//     обработчике route.ts с тестовой базой;
//   • миграцию employees.sort_order (в т.ч. что повторный запуск
//     не стирает расставленный вручную порядок);
//   • что клиент шлёт порядок на сервер и рисует ручку перетаскивания.
//
// Запуск: node --experimental-strip-types --import ./tests/ts-register.mjs \
//         --test tests/salary-employee-order.test.mjs
// =========================================================

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const {
  compareEmployees,
  sortEmployees,
  moveEmployeeTo,
  moveEmployeeBy,
  orderIdsByRequest,
  applyEmployeeOrder,
} = await import("../src/lib/employee-order.ts");

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

// ─── Чистая логика ──────────────────────────────────────────

test("сортировка идёт по номеру строки, при равенстве — свежие сверху", () => {
  const list = [
    { id: "a", sortOrder: 2, createdAt: "2026-01-01T00:00:00Z" },
    { id: "b", sortOrder: 1, createdAt: "2026-02-01T00:00:00Z" },
    { id: "c", sortOrder: null, createdAt: "2026-03-01T00:00:00Z" },
    { id: "d", sortOrder: 2, createdAt: "2026-04-01T00:00:00Z" },
  ];
  assert.deepEqual(sortEmployees(list).map((e) => e.id), ["c", "b", "d", "a"]);
  // Исходный массив не трогаем.
  assert.equal(list[0].id, "a");
  assert.equal(compareEmployees({ id: "x", sortOrder: 1 }, { id: "y", sortOrder: 2 }) < 0, true);
});

test("мусор в номере строки не ломает сортировку", () => {
  const list = [
    { id: "a", sortOrder: Number.NaN },
    { id: "b", sortOrder: "5" },
    { id: "c", sortOrder: undefined },
  ];
  assert.deepEqual(sortEmployees(list).map((e) => e.id), ["a", "c", "b"]);
});

test("перетаскивание: сотрудник встаёт на место цели, остальные сдвигаются", () => {
  const list = [
    { id: "a" },
    { id: "b" },
    { id: "c" },
    { id: "d" },
  ];
  assert.deepEqual(moveEmployeeTo(list, "a", "c").map((e) => e.id), ["b", "c", "a", "d"]);
  assert.deepEqual(moveEmployeeTo(list, "d", "a").map((e) => e.id), ["d", "a", "b", "c"]);
  // Перетаскивание на себя и на неизвестного — без изменений.
  assert.deepEqual(moveEmployeeTo(list, "a", "a").map((e) => e.id), ["a", "b", "c", "d"]);
  assert.deepEqual(moveEmployeeTo(list, "a", "zzz").map((e) => e.id), ["a", "b", "c", "d"]);
  // Исходный массив не тронут.
  assert.deepEqual(list.map((e) => e.id), ["a", "b", "c", "d"]);
});

test("кнопки «выше/ниже» двигают на одну строку и не выходят за края", () => {
  const list = [{ id: "a" }, { id: "b" }, { id: "c" }];
  assert.deepEqual(moveEmployeeBy(list, "c", -1).map((e) => e.id), ["a", "c", "b"]);
  assert.deepEqual(moveEmployeeBy(list, "a", 1).map((e) => e.id), ["b", "a", "c"]);
  assert.deepEqual(moveEmployeeBy(list, "a", -1).map((e) => e.id), ["a", "b", "c"]);
  assert.deepEqual(moveEmployeeBy(list, "c", 1).map((e) => e.id), ["a", "b", "c"]);
  assert.deepEqual(moveEmployeeBy(list, "zzz", 1).map((e) => e.id), ["a", "b", "c"]);
});

test("запрошенный порядок: перечисленные идут первыми, остальные — следом", () => {
  assert.deepEqual(orderIdsByRequest(["a", "b", "c"], ["c", "a"]), ["c", "a", "b"]);
  // Неизвестные и повторяющиеся id игнорируются.
  assert.deepEqual(orderIdsByRequest(["a", "b"], ["x", "b", "b"]), ["b", "a"]);
  assert.deepEqual(orderIdsByRequest(["a", "b"], []), ["a", "b"]);
});

test("applyEmployeeOrder возвращает переставленных сотрудников", () => {
  const list = [{ id: "a" }, { id: "b" }, { id: "c" }];
  const out = applyEmployeeOrder(list, ["c", "b", "a"]);
  assert.deepEqual(out.map((e) => e.id), ["c", "b", "a"]);
  assert.deepEqual(list.map((e) => e.id), ["a", "b", "c"]);
});

// ─── API сохранения порядка ────────────────────────────────

const { PUT } = await import("../src/app/api/admin/warehouse/employees/order/route.ts");
const { resetStubDb, STUB_DB } = await import("./stubs/stub-supabase.ts");

function seedEmployees() {
  resetStubDb({
    employees: [
      { id: "e1", name: "Иван", created_at: "2026-01-03T00:00:00Z" },
      { id: "e2", name: "Пётр", created_at: "2026-01-02T00:00:00Z" },
      { id: "e3", name: "Сидор", created_at: "2026-01-01T00:00:00Z" },
    ],
  });
}

function orderOf(id) {
  const row = STUB_DB.employees.rows.find((r) => r.id === id);
  return row ? Number(row.sort_order) : null;
}

test("API сохраняет порядок: номера строк идут по списку id", async () => {
  seedEmployees();
  const res = await PUT(
    new Request("http://localhost/api/admin/warehouse/employees/order", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: ["e3", "e1", "e2"] }),
    })
  );
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.success, true);
  assert.equal(orderOf("e3"), 1);
  assert.equal(orderOf("e1"), 2);
  assert.equal(orderOf("e2"), 3);
});

test("API игнорирует неизвестные id и не заводит новых сотрудников", async () => {
  seedEmployees();
  const res = await PUT(
    new Request("http://localhost/api/admin/warehouse/employees/order", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: ["e2", "нет-такого", "e1"] }),
    })
  );
  assert.equal(res.status, 200);
  assert.equal(STUB_DB.employees.rows.length, 3);
  assert.equal(orderOf("e2"), 1);
  assert.equal(orderOf("e1"), 2);
  assert.equal(orderOf("e3"), 3);
});

test("API отказывает в пустом порядке", async () => {
  seedEmployees();
  const res = await PUT(
    new Request("http://localhost/api/admin/warehouse/employees/order", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [] }),
    })
  );
  assert.equal(res.status, 400);
  const data = await res.json();
  assert.ok(String(data.error || "").length > 0);
});

// ─── Миграция ───────────────────────────────────────────────

test("миграция добавляет колонку sort_order и не трогает её повторно", () => {
  const sql = read("supabase/migration_employee_order.sql");
  assert.match(sql, /ADD COLUMN IF NOT EXISTS sort_order INTEGER/);
  // Расстановка номеров защищена меткой: повторный запуск миграции
  // не должен возвращать сотрудников к сортировке по дате.
  assert.match(sql, /employee_order_migrated_at/);
  assert.match(sql, /IF already_done THEN[\s\S]*?RETURN;/);
  assert.match(sql, /WHERE sort_order <> 0/);
  // Номера расставляются в прежнем порядке (свежие сверху).
  assert.match(sql, /ORDER BY created_at DESC/);
});

test("миграция подключена к общему файлу миграций", () => {
  const builder = read("scripts/build-full-migration.mjs");
  assert.match(builder, /"migration_employee_order\.sql"/);
  const full = read("supabase/FULL_DATABASE_MIGRATION.sql");
  assert.match(full, /МИГРАЦИЯ: migration_employee_order\.sql/);
  assert.match(full, /ADD COLUMN IF NOT EXISTS sort_order INTEGER/);
});

test("базовая схема объявляет колонку sort_order", () => {
  const schema = read("supabase/schema.sql");
  assert.match(schema, /CREATE TABLE IF NOT EXISTS employees \([\s\S]*?sort_order INTEGER NOT NULL DEFAULT 0/);
});

// ─── Клиент ─────────────────────────────────────────────────

test("клиент шлёт порядок на сервер и рисует ручку перетаскивания", () => {
  const client = read("src/components/admin/WarehouseSalaries.tsx");
  // Ручка перетаскивания строки.
  assert.match(client, /whsal-drag-handle/);
  assert.match(client, /GripVertical/);
  // Сохранение порядка — запрос на .../employees/order.
  assert.match(client, /\$\{scope\.employeesApi\}\/order/);
  assert.match(client, /method: "PUT"/);
  assert.match(client, /ids: ordered\.map\(\(e\) => e\.id\)/);
  // Перестановка считается чистой функцией из employee-order.
  assert.match(client, /moveEmployeeTo/);
  assert.match(client, /moveEmployeeBy/);
  // Кнопки «выше/ниже» в справочнике сотрудников.
  assert.match(client, /title="Поставить выше"/);
  assert.match(client, /title="Поставить ниже"/);
});

test("сервер читает сотрудников по номеру строки", () => {
  const warehouse = read("src/lib/warehouse.ts");
  assert.match(warehouse, /\.order\("sort_order", \{ ascending: true \}\)/);
  assert.match(warehouse, /export async function reorderEmployees/);
  assert.match(warehouse, /update\(\{ sort_order: i \+ 1 \}\)/);
});

test("оба модуля зарплат умеют сохранять порядок", () => {
  const sgt = read("src/app/api/admin/warehouse/employees/order/route.ts");
  const wp = read("src/app/api/admin/wp/employees/order/route.ts");
  assert.match(sgt, /reorderEmployees/);
  assert.match(wp, /reorderEmployees/);
});

// ─── Миграция на настоящем PostgreSQL ──────────────────────
// Разбор SQL не видит тела DO-блока: ошибка в PL/pgSQL всплывает
// только при выполнении. Поэтому миграцию запускаем по-настоящему.

const { PGlite } = await import("@electric-sql/pglite");

const MIGRATION_PATH = path.join(ROOT, "supabase/migration_employee_order.sql");

/** Старая схема: колонки sort_order ещё нет. */
const OLD_SCHEMA = `
CREATE TABLE IF NOT EXISTS employees (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL DEFAULT '',
  position TEXT,
  phone TEXT,
  comment TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);
`;

/**
 * Совсем старая база: настройки без updated_at и без первичного ключа.
 * Из-за этого миграция падала целиком и номера строк не проставлялись.
 */
const ODD_SCHEMA = `
CREATE TABLE IF NOT EXISTS employees (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT,
  value TEXT
);
`;

async function freshDb(base = OLD_SCHEMA) {
  const db = await PGlite.create();
  await db.exec(base);
  return db;
}

async function applyMigration(db) {
  await db.exec(fs.readFileSync(MIGRATION_PATH, "utf8"));
}

async function seedEmployeeRows(db) {
  await db.exec(`
    INSERT INTO employees (id, name, created_at) VALUES
      ('11111111-1111-1111-1111-111111111111', 'Иван',  '2026-01-03T00:00:00Z'),
      ('22222222-2222-2222-2222-222222222222', 'Пётр',  '2026-01-02T00:00:00Z'),
      ('33333333-3333-3333-3333-333333333333', 'Сидор', '2026-01-01T00:00:00Z');
  `);
}

async function orderMap(db) {
  const res = await db.query("SELECT id, sort_order FROM employees");
  const map = {};
  for (const row of res.rows) map[row.id] = Number(row.sort_order);
  return map;
}

test("миграция выполняется на старой схеме и расставляет номера как прежний порядок", async () => {
  const db = await freshDb();
  await seedEmployeeRows(db);
  await applyMigration(db);
  const map = await orderMap(db);
  // Прежний порядок был «свежие сверху»: Иван был первым.
  assert.equal(map["11111111-1111-1111-1111-111111111111"], 1);
  assert.equal(map["22222222-2222-2222-2222-222222222222"], 2);
  assert.equal(map["33333333-3333-3333-3333-333333333333"], 3);
  await db.close();
});

test("повторный запуск миграции не стирает порядок, расставленный вручную", async () => {
  const db = await freshDb();
  await seedEmployeeRows(db);
  await applyMigration(db);
  // Пользователь переставил строки: Сидор — наверх.
  await db.exec(
    "UPDATE employees SET sort_order = 10 WHERE id = '33333333-3333-3333-3333-333333333333'"
  );
  await applyMigration(db);
  const map = await orderMap(db);
  assert.equal(map["33333333-3333-3333-3333-333333333333"], 10);
  assert.equal(map["11111111-1111-1111-1111-111111111111"], 1);
  await db.close();
});

test("миграция проходит на пустой таблице сотрудников и не падает", async () => {
  const db = await freshDb();
  await applyMigration(db);
  await applyMigration(db);
  const res = await db.query("SELECT COUNT(*)::int n FROM employees");
  assert.equal(res.rows[0].n, 0);
  await db.close();
});

test("после миграции в базе есть колонка sort_order", async () => {
  const db = await freshDb();
  await applyMigration(db);
  const res = await db.query(
    "SELECT column_name, is_nullable, column_default FROM information_schema.columns WHERE table_name = 'employees' AND column_name = 'sort_order'"
  );
  assert.equal(res.rows.length, 1);
  assert.equal(res.rows[0].is_nullable, "NO");
  await db.close();
});

test("миграция порядка работает на базе с нестандартной таблицей settings", async () => {
  const db = await freshDb(ODD_SCHEMA);
  await seedEmployeeRows(db);
  await applyMigration(db);
  const map = await orderMap(db);
  assert.equal(map["11111111-1111-1111-1111-111111111111"], 1);
  assert.equal(map["33333333-3333-3333-3333-333333333333"], 3);
  await db.close();
});

test("миграция порядка работает на базе вовсе без таблицы settings", async () => {
  const db = await freshDb(`
    CREATE TABLE IF NOT EXISTS employees (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
  await seedEmployeeRows(db);
  await applyMigration(db);
  const map = await orderMap(db);
  assert.equal(map["11111111-1111-1111-1111-111111111111"], 1);
  await db.close();
});
