// =========================================================
// FILE: tests/carton-calc-migration.test.mjs
// Проверки файла миграции supabase/migration_carton_calc.sql.
//
// Миграцию читает и применяет человек (SQL Editor), поэтому ошибка в
// ней всплывает только на боевой базе. Здесь мы ловим заранее:
//   • обе таблицы создаются и включают RLS;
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

test("создаются обе таблицы справочников", () => {
  for (const table of ["carton_calc_dies", "carton_calc_sheets"]) {
    assert.ok(
      sql.includes(`CREATE TABLE IF NOT EXISTS ${table}`),
      `должна создаваться таблица ${table}`,
    );
  }
});

test("на таблицах включён RLS без политик", () => {
  for (const table of ["carton_calc_dies", "carton_calc_sheets"]) {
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

test("отдельной таблицы марок картона больше нет", () => {
  // Марка картона живёт в строке листа: цена за м² и цена за лист
  // лежали бы в разных местах и разошлись бы.
  assert.ok(
    !sql.includes("CREATE TABLE IF NOT EXISTS carton_calc_boards"),
    "таблица марок картона не должна создаваться",
  );
  assert.ok(
    sql.includes("DROP TABLE IF EXISTS carton_calc_boards CASCADE;"),
    "старую таблицу марок надо убрать (CASCADE — чтобы не споткнуться о внешние ключи)",
  );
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

test("лист хранит название, марку, габарит и цену за лист", () => {
  const block = sql.slice(
    sql.indexOf("CREATE TABLE IF NOT EXISTS carton_calc_sheets"),
    sql.indexOf("CREATE INDEX IF NOT EXISTS idx_carton_calc_sheets_order"),
  );
  for (const column of ["name", "board_name", "w_mm", "l_mm", "price"]) {
    assert.ok(block.includes(column), `в sheets должна быть колонка ${column}`);
  }
  assert.ok(block.includes("CHECK (w_mm > 0)"), "w_mm должен быть больше нуля");
  assert.ok(block.includes("CHECK (l_mm > 0)"), "l_mm должен быть больше нуля");
});

test("лист хранит производные величины: площадь и цену за м²", () => {
  const block = sql.slice(
    sql.indexOf("CREATE TABLE IF NOT EXISTS carton_calc_sheets"),
    sql.indexOf("CREATE INDEX IF NOT EXISTS idx_carton_calc_sheets_order"),
  );
  assert.ok(block.includes("area_m2"), "площадь листа должна храниться");
  assert.ok(block.includes("price_per_m2"), "цена за м² должна храниться");
  // Закупочной цены в CREATE TABLE быть не должно: человек задаёт
  // цену за лист, а всё остальное считается.
  const create = sql.slice(
    sql.indexOf("CREATE TABLE IF NOT EXISTS carton_calc_sheets"),
    sql.indexOf("ALTER TABLE carton_calc_sheets ADD COLUMN"),
  );
  assert.ok(
    !create.includes("purchase_price"),
    "закупочной цены листа больше нет — человек задаёт цену за лист",
  );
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
  for (const key of ["'a'", "'b'", "'w'", "'l'", "'price'", "'boardName'"]) {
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
    full.includes("CREATE TABLE IF NOT EXISTS carton_calc_sheets"),
    "в полной миграции должны быть таблицы калькулятора",
  );
});

test("новые таблицы включены в бэкап локальной базы", () => {
  const db = fs.readFileSync(
    path.join(ROOT, "src/lib/local-json-db.ts"),
    "utf8",
  );
  for (const table of ["carton_calc_dies", "carton_calc_sheets"]) {
    assert.ok(
      db.includes(`"${table}"`),
      `таблица ${table} должна попадать в бэкап`,
    );
  }
});

/* ── повторный запуск миграции не должен дублировать базу ─────────── */

test("перенос из settings помечается меткой — повторный запуск пропустит перенос", () => {
  assert.ok(
    sql.includes("carton_calc_migrated_v2_at"),
    "должна быть метка переноса в settings",
  );
  assert.ok(
    sql.includes(
      "IF EXISTS (SELECT 1 FROM settings WHERE key = 'carton_calc_migrated_v2_at')",
    ),
    "перенос должен проверять метку и выходить, если перенос уже был",
  );
});

test("перенос не выполняется, если таблицы уже не пусты", () => {
  // Иначе повторный запуск добавил бы те же строки второй раз.
  assert.ok(
    sql.includes("IF EXISTS (SELECT 1 FROM carton_calc_dies)"),
    "должна быть проверка непустоты таблицы штанцформ",
  );
  assert.ok(
    sql.includes("OR EXISTS (SELECT 1 FROM carton_calc_sheets)"),
    "должна быть проверка непустоты таблицы листов",
  );
});

test("метка переноса ставится через ON CONFLICT — без ошибки на повторе", () => {
  const inserts = sql.match(/INSERT INTO settings \(key, value\)/g) || [];
  assert.ok(inserts.length >= 1, "метка должна ставиться в settings");
  // ON CONFLICT без цели работает, даже если на settings.key нет
  // уникального индекса: старая база могла остаться без первичного ключа.
  assert.ok(
    sql.includes("ON CONFLICT DO NOTHING"),
    "повторная вставка метки не должна падать",
  );
  assert.ok(
    !/ON CONFLICT \(key\)/.test(sql),
    "ON CONFLICT (key) требует уникального индекса на settings.key",
  );
  // Метку пишем только key и value: колонки updated_at в старой базе
  // может не быть, и из-за неё весь скрипт откатывался бы.
  assert.ok(
    !sql.includes("INSERT INTO settings (key, value, updated_at)"),
    "updated_at у метки писать нельзя — такой колонки может не быть",
  );
});

test("миграция не падает на старой базе", () => {
  // Функция триггера могла не появиться в базе, собранной из старой
  // схемы: ошибка на CREATE TRIGGER откатывала весь скрипт, и таблицы
  // не появлялись вовсе.
  assert.ok(
    sql.includes("update_updated_at_column"),
    "миграция должна создавать функцию триггера, если её нет",
  );
  assert.ok(
    /CREATE FUNCTION public\.update_updated_at_column\(\)/.test(sql),
    "функция триггера создаётся на месте",
  );
  // Ошибка в метке переноса не должна ронять всю миграцию.
  assert.ok(
    sql.includes("EXCEPTION WHEN OTHERS THEN"),
    "вставка метки должна быть защищена от ошибки",
  );
});

test("перенос защищён от отсутствия таблицы settings", () => {
  assert.ok(
    sql.includes("to_regclass('public.settings') IS NULL"),
    "миграция должна работать и на базе без таблицы settings",
  );
});

/* ── миграция доводит до ума старую схему ─────────────────────────── */

test("миграция добавляет недостающие колонки и убирает лишние", () => {
  // Таблица могла остаться от прошлой версии миграции.
  assert.ok(
    sql.includes(
      "ALTER TABLE carton_calc_sheets ADD COLUMN IF NOT EXISTS price_per_m2",
    ),
    "надо добавить колонку цены за м², если её нет",
  );
  assert.ok(
    sql.includes("ALTER TABLE carton_calc_sheets ADD COLUMN IF NOT EXISTS board_name"),
    "надо добавить колонку марки, если её нет",
  );
  assert.ok(
    sql.includes("ALTER TABLE carton_calc_sheets DROP COLUMN IF EXISTS purchase_price"),
    "колонку закупочной цены надо убрать",
  );
});

test("производные величины пересчитываются в конце миграции", () => {
  assert.ok(
    sql.includes("UPDATE carton_calc_sheets"),
    "после переноса площадь и цена за м² должны быть пересчитаны",
  );
  assert.ok(
    sql.includes("price / ((w_mm * l_mm) / 1000000.0)"),
    "цена за м² считается из цены листа и его площади",
  );
});

/* ── перенос не должен терять данные ────────────────────────────── */

test("перенос листа забирает марку и цену за лист", () => {
  // Без этих колонок старая база переезжала бы с пустыми ценами —
  // человек потерял бы то, что набивал руками.
  const insert = sql.slice(sql.indexOf("INSERT INTO carton_calc_sheets"));
  assert.ok(insert.includes("price"), "цена листа должна переноситься");
  assert.ok(insert.includes("board_name"), "марка картона должна переноситься");
  assert.ok(
    sql.includes("item->>'price'"),
    "нужно читать поле price из старого JSON",
  );
  assert.ok(
    sql.includes("item->>'boardName'"),
    "нужно читать поле boardName из старого JSON",
  );
});

test("лист без своей цены получает её из старой марки картона", () => {
  // Так листы со старой схемы не остаются с нулевой ценой.
  assert.ok(
    sql.includes("board_prices"),
    "цены марок картона из старой базы должны собираться",
  );
  assert.ok(
    sql.includes("item->>'pricePerM2'"),
    "нужно читать цену за м² из старых марок",
  );
});

/* ── нет конфликтов с другими миграциями ─────────────────────────── */

test("другие миграции не трогают таблицы калькулятора", () => {
  const tables = ["carton_calc_dies", "carton_calc_sheets"];
  const dir = path.join(ROOT, "supabase");
  const others = fs
    .readdirSync(dir)
    .filter(
      (f) =>
        f.endsWith(".sql") &&
        f !== "migration_carton_calc.sql" &&
        // Пересборка таблиц — отдельный файл, он их по заданию удаляет.
        f !== "migration_carton_calc_reset.sql" &&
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

test("пересборка таблиц живёт в отдельном файле и возвращает базу из настроек", () => {
  // Файл пересборки — единственный, кто по заданию удаляет таблицы
  // калькулятора. Он обязателен: без него человек, у которого в
  // таблицах скопились строки с одинаковым client_id, не смог бы
  // вернуть базу из резервной копии в настройках.
  const reset = path.join(ROOT, "supabase/migration_carton_calc_reset.sql");
  assert.ok(fs.existsSync(reset), "файл пересборки должен существовать");
  const text = fs.readFileSync(reset, "utf8");
  for (const table of ["carton_calc_dies", "carton_calc_sheets"]) {
    assert.ok(
      new RegExp(`DROP\\s+TABLE\\s+IF\\s+EXISTS\\s+${table}\\s+CASCADE`, "i").test(
        text,
      ),
      `пересборка должна удалять таблицу ${table}`,
    );
    assert.ok(
      new RegExp(`CREATE\\s+TABLE\\s+IF\\s+NOT\\s+EXISTS\\s+${table}`, "i").test(
        text,
      ),
      `пересборка должна создавать таблицу ${table} заново`,
    );
  }
  assert.ok(
    text.includes("carton_calc_database"),
    "пересборка должна возвращать базу из резервной копии в настройках",
  );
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
