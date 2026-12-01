// =========================================================
// FILE: tests/carton-calc-migration.test.mjs
// Проверки файла миграции supabase/migration_carton_calc.sql.
//
// Миграцию читает и применяет человек (SQL Editor), поэтому ошибка в
// ней всплывает только на боевой базе. Здесь мы ловим заранее:
//   • все три таблицы создаются и включают RLS;
//   • перенос из settings есть и разбирает старые ключи;
//   • файл включён в сборку полной миграции.
//
// ВАЖНО: эти проверки смотрят только текст файла. Синтаксис тела
// DO-блока по тексту не проверить — для внешнего разборщика тело
// PL/pgSQL это просто строка. Поэтому выполнение миграции проверяет
// отдельный тест tests/carton-calc-sql.test.mjs на настоящем
// PostgreSQL (PGlite).
//
// Запуск: npm run test:carton-calc
// =========================================================

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const MIGRATION = path.join(ROOT, "supabase/migration_carton_calc.sql");
const FULL = path.join(ROOT, "supabase/FULL_DATABASE_MIGRATION.sql");
const BUILDER = path.join(ROOT, "scripts/build-full-migration.mjs");

const sql = fs.readFileSync(MIGRATION, "utf8");

test("файл миграции существует", () => {
  assert.ok(fs.existsSync(MIGRATION), "миграция калькулятора должна лежать в supabase/");
  assert.ok(sql.length > 500, "файл не должен быть пустым");
});

test("создаются все три таблицы справочников", () => {
  for (const table of [
    "carton_calc_boards",
    "carton_calc_dies",
    "carton_calc_sheets",
  ]) {
    assert.ok(
      sql.includes(`CREATE TABLE IF NOT EXISTS ${table}`),
      `должна создаваться таблица ${table}`,
    );
  }
});

test("на таблицах включён RLS без политик", () => {
  for (const table of [
    "carton_calc_boards",
    "carton_calc_dies",
    "carton_calc_sheets",
  ]) {
    assert.ok(
      sql.includes(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;`),
      `на ${table} должен быть включён RLS`,
    );
  }
  // Политики не создаём: доступ только с service_role.
  assert.ok(
    !/CREATE POLICY[\s\S]{0,200}carton_calc/i.test(sql),
    "политики RLS создавать нельзя — таблицы служебные",
  );
});

test("марка картона хранит цену, закупку, гофру и слои", () => {
  const block = sql.slice(
    sql.indexOf("CREATE TABLE IF NOT EXISTS carton_calc_boards"),
    sql.indexOf("CREATE INDEX IF NOT EXISTS idx_carton_calc_boards_order"),
  );
  for (const column of [
    "name",
    "price_per_m2",
    "purchase_per_m2",
    "wave",
    "layers",
  ]) {
    assert.ok(block.includes(column), `в boards должна быть колонка ${column}`);
  }
});

test("штанцформа хранит название и габарит", () => {
  const block = sql.slice(
    sql.indexOf("CREATE TABLE IF NOT EXISTS carton_calc_dies"),
    sql.indexOf("CREATE INDEX IF NOT EXISTS idx_carton_calc_dies_order"),
  );
  for (const column of ["name", "a_mm", "b_mm"]) {
    assert.ok(block.includes(column), `в dies должна быть колонка ${column}`);
  }
  // Габарит должен быть положительным.
  assert.ok(block.includes("CHECK (a_mm > 0)"), "a_mm должен быть больше нуля");
  assert.ok(block.includes("CHECK (b_mm > 0)"), "b_mm должен быть больше нуля");
});

test("формат листа хранит габарит, площадь и цены", () => {
  const block = sql.slice(
    sql.indexOf("CREATE TABLE IF NOT EXISTS carton_calc_sheets"),
    sql.indexOf("CREATE INDEX IF NOT EXISTS idx_carton_calc_sheets_order"),
  );
  for (const column of [
    "name",
    "w_mm",
    "l_mm",
    "area_m2",
    "purchase_price",
    "price",
  ]) {
    assert.ok(block.includes(column), `в sheets должна быть колонка ${column}`);
  }
});

test("миграция переносит старую базу из settings", () => {
  assert.ok(
    sql.includes("carton_calc_database"),
    "миграция должна читать старую базу из settings",
  );
  assert.ok(
    sql.includes("jsonb_array_elements"),
    "старый JSON нужно разбирать по элементам",
  );
  // Старые ключи полей — те, что были в JSON-базе.
  for (const key of ["pricePerM2", "'a'", "'b'", "'w'", "'l'"]) {
    assert.ok(sql.includes(key), `в переносе должен учитываться ключ ${key}`);
  }
});

test("перенос не падает на мусоре в данных", () => {
  // Числа берутся через CASE с проверкой regex — иначе одна битая
  // запись сорвала бы всю миграцию.
  assert.ok(
    sql.includes("~ '^-?[0-9]+"),
    "числа должны проверяться regex перед приведением к numeric",
  );
  assert.ok(
    sql.includes("EXCEPTION WHEN OTHERS"),
    "битый JSON должен перехватываться, а не ронять миграцию",
  );
});

test("миграция включена в сборку полной миграции", () => {
  const builder = fs.readFileSync(BUILDER, "utf8");
  assert.ok(
    builder.includes("migration_carton_calc.sql"),
    "миграция должна быть в списке сборки FULL_DATABASE_MIGRATION.sql",
  );
  assert.ok(fs.existsSync(FULL), "полная миграция должна быть собрана");
  const full = fs.readFileSync(FULL, "utf8");
  assert.ok(
    full.includes("CREATE TABLE IF NOT EXISTS carton_calc_boards"),
    "в полной миграции должны быть таблицы калькулятора",
  );
});

test("новые таблицы включены в бэкап локальной базы", () => {
  const db = fs.readFileSync(
    path.join(ROOT, "src/lib/local-json-db.ts"),
    "utf8",
  );
  for (const table of [
    "carton_calc_boards",
    "carton_calc_dies",
    "carton_calc_sheets",
  ]) {
    assert.ok(
      db.includes(`"${table}"`),
      `таблица ${table} должна попадать в бэкап`,
    );
  }
});

/* ── повторный запуск миграции не должен дублировать базу ─────────── */

test("перенос из settings помечается меткой — повторный запуск пропустит перенос", () => {
  assert.ok(
    sql.includes("carton_calc_migrated_at"),
    "должна быть метка переноса в settings",
  );
  assert.ok(
    sql.includes("IF EXISTS (SELECT 1 FROM settings WHERE key = 'carton_calc_migrated_at')"),
    "перенос должен проверять метку и выходить, если перенос уже был",
  );
});

test("перенос не выполняется, если таблицы уже не пусты", () => {
  // Иначе повторный запуск добавил бы те же строки второй раз.
  assert.ok(
    sql.includes("IF EXISTS (SELECT 1 FROM carton_calc_boards)"),
    "должна быть проверка непустоты таблицы марок",
  );
  assert.ok(
    sql.includes("OR EXISTS (SELECT 1 FROM carton_calc_dies)"),
    "должна быть проверка непустоты таблицы штанцформ",
  );
  assert.ok(
    sql.includes("OR EXISTS (SELECT 1 FROM carton_calc_sheets)"),
    "должна быть проверка непустоты таблицы листов",
  );
});

test("метка переноса ставится через ON CONFLICT — без ошибки на повторе", () => {
  const inserts = sql.match(/INSERT INTO settings \(key, value, updated_at\)/g) || [];
  assert.ok(inserts.length >= 1, "метка должна ставиться в settings");
  assert.ok(
    sql.includes("ON CONFLICT (key) DO NOTHING"),
    "повторная вставка метки не должна падать",
  );
});

test("перенос защищён от отсутствия таблицы settings", () => {
  assert.ok(
    sql.includes("to_regclass('public.settings') IS NULL"),
    "миграция должна работать и на базе без таблицы settings",
  );
});

/* ── нет конфликтов с другими миграциями ─────────────────────────── */

test("другие миграции не трогают таблицы калькулятора", () => {
  const tables = [
    "carton_calc_boards",
    "carton_calc_dies",
    "carton_calc_sheets",
  ];
  const dir = path.join(ROOT, "supabase");
  const others = fs
    .readdirSync(dir)
    .filter(
      (f) =>
        f.endsWith(".sql") &&
        f !== "migration_carton_calc.sql" &&
        f !== "FULL_DATABASE_MIGRATION.sql",
    );

  for (const file of others) {
    const text = fs.readFileSync(path.join(dir, file), "utf8");
    for (const table of tables) {
      assert.ok(
        !new RegExp(`ALTER\\s+TABLE\\s+${table}\\b`, "i").test(text),
        `${file}: не должен менять таблицу ${table}`,
      );
      assert.ok(
        !new RegExp(`DROP\\s+TABLE[^;]*\\b${table}\\b`, "i").test(text),
        `${file}: не должен удалять таблицу ${table}`,
      );
    }
  }
});

test("миграция калькулятора не конфликтует с миграцией резки (products)", () => {
  // migration_cuttable.sql добавляет колонки в products — таблицы
  // калькулятора он не касается.
  const cuttable = path.join(ROOT, "supabase/migration_cuttable.sql");
  if (!fs.existsSync(cuttable)) return;
  const text = fs.readFileSync(cuttable, "utf8");
  assert.ok(
    !text.includes("carton_calc_"),
    "миграция резки не должна трогать таблицы калькулятора",
  );
});


/* ── перенос не должен терять данные ────────────────────────────── */

test("перенос листа забирает закупку, цену и марку по умолчанию", () => {
  // Без этих колонок старая база переезжала бы с пустыми ценами —
  // человек потерял бы то, что набивал руками.
  const block = sql.slice(sql.indexOf("INSERT INTO carton_calc_sheets"));
  const insert = block.slice(0, block.indexOf(";"));
  assert.ok(
    insert.includes("purchase_price"),
    "закупочная цена листа должна переноситься",
  );
  assert.ok(insert.includes("price"), "цена листа должна переноситься");
  assert.ok(
    insert.includes("board_name"),
    "марка картона по умолчанию должна переноситься",
  );
  assert.ok(
    insert.includes("item->>'purchasePrice'"),
    "нужно читать поле purchasePrice из старого JSON",
  );
  assert.ok(
    insert.includes("item->>'price'"),
    "нужно читать поле price из старого JSON",
  );
  assert.ok(
    insert.includes("item->>'boardName'"),
    "нужно читать поле boardName из старого JSON",
  );
});

test("перенос марки забирает закупочную цену", () => {
  const block = sql.slice(sql.indexOf("INSERT INTO carton_calc_boards"));
  const insert = block.slice(0, block.indexOf(";"));
  assert.ok(
    insert.includes("purchase_per_m2"),
    "закупочная цена марки должна переноситься",
  );
  assert.ok(
    insert.includes("item->>'purchasePerM2'"),
    "нужно читать поле purchasePerM2 из старого JSON",
  );
});
