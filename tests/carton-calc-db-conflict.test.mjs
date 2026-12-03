// =========================================================
// FILE: tests/carton-calc-db-conflict.test.mjs
// Регрессия: сохранение базы калькулятора падало с отказом базы
//
//   duplicate key value violates unique constraint
//   "idx_carton_calc_sheets_client_id"
//
// и база уезжала в настройки: «База сохранена в настройках базы
// (в таблицы записать не удалось: база отказала: …)».
//
// ПОЧЕМУ ПАДАЛО
// Идентификатор строки (client_id) в базе уникален. Если строка с
// тем же идентификатором уже лежит в таблице — запись новой строки
// отвергается индексом. Такое бывает, когда:
//   • в таблице скопились строки с одинаковым идентификатором
//     (прежняя запись, ручная правка, перенос из старой базы);
//   • общий список строк прочитан не полностью (PostgREST отдаёт не
//     больше max-rows строк) и держатель идентификатора в него не
//     попал — тогда приложение вставляло «вторую» строку.
//
// ЧТО ПРОВЕРЯЕМ
//   1) строка с уже занятым идентификатором обновляется, а не
//      плодится копия (и запись не падает);
//   2) если общий список прочитан не полностью, держатель
//      идентификатора находится точечным запросом;
//   3) одинаковые идентификаторы в самой базе (дубликаты) не мешают
//      записи: лишний освобождается;
//   4) при настоящем отказе базы человек получает подсказку про
//      пересборку таблиц, а данные остаются в настройках.
//
// Запуск: npm run test:carton-calc-api
// =========================================================

import assert from "node:assert/strict";
import test from "node:test";

const { PUT } = await import("../src/app/api/admin/carton-calc/route.ts");
const {
  STUB_DB,
  STUB_FAIL_DUPLICATE_CLIENT_ID,
  STUB_GHOST_ROWS,
  resetStubDb,
  setStubMaxRows,
} = await import("./stubs/stub-supabase.ts");

/** Запрос PUT: сервер ждёт {database}. */
function putRequest(database) {
  return { json: async () => ({ database }) };
}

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
    {
      id: "f-2",
      name: "1000×1200",
      boardName: "Т22 B",
      w: 1000,
      l: 1200,
      price: 180,
    },
  ],
};

/** Таблицы в готовом виде + содержимое листов. */
function readyTables(sheets = []) {
  resetStubDb({
    carton_calc_dies: [],
    carton_calc_sheets: sheets,
    settings: [],
  });
}

/** Строки листов: сколько строк с таким client_id. */
function sheetRows(clientId) {
  return STUB_DB.carton_calc_sheets.rows.filter(
    (row) => row.client_id === clientId,
  );
}

/* ── 1. Строка с занятым идентификатором обновляется ──────────────── */

test("повторное сохранение не падает: строки с client_id обновляются", async () => {
  // ГЛАВНАЯ регрессия. Первая запись проходит (в базе ещё нет строк с
  // client_id), а следующие — падали с «duplicate key value violates
  // unique constraint idx_carton_calc_sheets_client_id»: приложение
  // вставляло новую строку с тем же идентификатором, а старая
  // оставалась в базе.
  readyTables();

  const first = await PUT(putRequest(BASE));
  assert.equal((await first.json()).storage, "tables", "первая запись — в таблицы");

  const second = await PUT(putRequest(BASE));
  const body = await second.json();
  assert.equal(second.status, 200, "вторая запись не должна падать");
  assert.equal(body.storage, "tables", "вторая запись — тоже в таблицы");
  assert.equal(body.storageReason, undefined, "отказа базы быть не должно");

  assert.equal(sheetRows("f-1").length, 1, "строка не размножилась");
  assert.equal(sheetRows("f-2").length, 1, "строка не размножилась");
  assert.equal(
    STUB_DB.carton_calc_dies.rows.filter((r) => r.client_id === "d-1").length,
    1,
    "штанцформа не размножилась",
  );
});

test("строка с уже занятым client_id обновляется, а не плодится копия", async () => {
  // В базе лист f-1 лежит под «чужим» id (как после переноса из
  // старой базы, где id был не UUID).
  readyTables([
    {
      id: "11111111-1111-4111-8111-111111111111",
      client_id: "f-1",
      name: "2050×1200",
      board_name: "Т32 BC",
      w_mm: 2050,
      l_mm: 1200,
      area_m2: 2.46,
      price: 300,
      price_per_m2: 121.95,
      sort_order: 0,
      is_active: true,
    },
  ]);

  const res = await PUT(putRequest(BASE));
  const body = await res.json();

  assert.equal(res.status, 200, "сохранение не должно падать");
  assert.equal(body.storage, "tables", "база должна лечь в таблицы");
  assert.equal(body.storageReason, undefined, "отказа базы быть не должно");

  const rows = sheetRows("f-1");
  assert.equal(rows.length, 1, "копия строки не появилась");
  assert.equal(
    Number(rows[0].price),
    420,
    "строка обновилась: цена из приложения",
  );
  assert.equal(
    rows[0].id,
    "11111111-1111-4111-8111-111111111111",
    "идентичность строки в базе сохранилась",
  );
});

/* ── 2. Держатель идентификатора не попал в общий список ─────────── */

test("если общий список строк прочитан не полностью, держатель client_id находится точечно", async () => {
  // Таблица большая, а PostgREST отдаёт не больше одной строки за
  // запрос: в общий список попадает только f-2, а держатель f-1 — нет.
  readyTables([
    {
      id: "22222222-2222-4222-8222-222222222222",
      client_id: "f-2",
      name: "1000×1200",
      board_name: "Т22 B",
      w_mm: 1000,
      l_mm: 1200,
      area_m2: 1.2,
      price: 180,
      price_per_m2: 150,
      sort_order: 1,
      is_active: true,
    },
    {
      id: "33333333-3333-4333-8333-333333333333",
      client_id: "f-1",
      name: "2050×1200",
      board_name: "Т32 BC",
      w_mm: 2050,
      l_mm: 1200,
      area_m2: 2.46,
      price: 300,
      price_per_m2: 121.95,
      sort_order: 0,
      is_active: true,
    },
  ]);
  setStubMaxRows(1);

  try {
    // Сохраняем один лист: точечный запрос по его client_id вернёт
    // ровно одну строку — и PostgREST её не порежет.
    const res = await PUT(
      putRequest({
        version: 1,
        dies: [],
        formats: [BASE.formats[0]],
      }),
    );
    const body = await res.json();

    assert.equal(res.status, 200);
    assert.equal(
      body.storage,
      "tables",
      "база должна лечь в таблицы: держатель найден точечным запросом",
    );
    assert.equal(sheetRows("f-1").length, 1, "копия строки не появилась");
    assert.equal(Number(sheetRows("f-1")[0].price), 420, "строка обновилась");
  } finally {
    setStubMaxRows(null);
  }
});

/* ── 3. Дубликаты идентификатора в самой таблице ─────────────────── */

test("одинаковые client_id в таблице не мешают записи: лишний освобождается", async () => {
  // Ровно та поломка, из-за которой запись падала: один идентификатор
  // занимают две строки.
  readyTables([
    {
      id: "44444444-4444-4444-8444-444444444444",
      client_id: "f-1",
      name: "2050×1200",
      board_name: "Т32 BC",
      w_mm: 2050,
      l_mm: 1200,
      area_m2: 2.46,
      price: 300,
      price_per_m2: 121.95,
      sort_order: 0,
      is_active: true,
    },
    {
      id: "55555555-5555-4555-8555-555555555555",
      client_id: "f-1",
      name: "2050×1200 (копия)",
      board_name: "Т32 BC",
      w_mm: 2050,
      l_mm: 1200,
      area_m2: 2.46,
      price: 300,
      price_per_m2: 121.95,
      sort_order: 1,
      is_active: true,
    },
  ]);

  const res = await PUT(putRequest(BASE));
  const body = await res.json();

  assert.equal(res.status, 200, "сохранение не должно падать");
  assert.equal(body.storage, "tables", "база должна лечь в таблицы");
  assert.equal(sheetRows("f-1").length, 1, "второй строки с тем же id не осталось");
  assert.equal(Number(sheetRows("f-1")[0].price), 420, "осталась строка приложения");
});

/* ── 4. Одинаковые идентификаторы в самой базе ───────────────────── */

test("одинаковые id в сохраняемой базе не плодят копий", async () => {
  readyTables();
  const withDupe = {
    version: 1,
    dies: [],
    formats: [
      ...BASE.formats,
      {
        id: "f-1",
        name: "2050×1200 (из файла)",
        boardName: "Т32 BC",
        w: 2050,
        l: 1200,
        price: 999,
      },
    ],
  };

  const res = await PUT(putRequest(withDupe));
  const body = await res.json();

  assert.equal(res.status, 200);
  assert.equal(body.storage, "tables");
  assert.equal(sheetRows("f-1").length, 1, "копия не появилась");
  assert.equal(Number(sheetRows("f-1")[0].price), 999, "осталась последняя версия");
});

/* ── 5. Ответ базы короче, чем таблица ───────────────────────────── */

test("дубликаты client_id находятся, даже если база отдаёт не все строки", async () => {
  // Ровно та поломка, из-за которой запись падала, — плюс ограничение
  // ответа базы (db-max-rows). В таблице пять строк с ОДНИМ client_id,
  // а база отдаёт за запрос только две строки: точечный поиск держателя
  // тогда видел не всех, лишние копии оставались с занятым
  // идентификатором — и запись падала с «duplicate key value».
  readyTables(
    Array.from({ length: 5 }, (_, i) => ({
      id: `88888888-8888-4888-8888-${String(i).padStart(12, "0")}`,
      client_id: "f-1",
      name: `2050×1200 (копия ${i})`,
      board_name: "Т32 BC",
      w_mm: 2050,
      l_mm: 1200,
      area_m2: 2.46,
      price: 300,
      price_per_m2: 121.95,
      sort_order: i,
      is_active: true,
    })),
  );
  setStubMaxRows(2);

  try {
    const res = await PUT(putRequest(BASE));
    const body = await res.json();

    assert.equal(res.status, 200, "сохранение не должно падать");
    assert.equal(
      body.storage,
      "tables",
      "база должна лечь в таблицы: все копии найдены, лишние освобождены",
    );
    assert.equal(sheetRows("f-1").length, 1, "копия строки не появилась");
    assert.equal(Number(sheetRows("f-1")[0].price), 420, "строка обновилась");
  } finally {
    setStubMaxRows(null);
  }
});

test("таблица читается целиком: строки за пределами ответа тоже видны", async () => {
  // Держатель идентификатора — в самом конце таблицы, а база отдаёт
  // за запрос по две строки. Если бы общий список строк читался
  // «как приехало», держатель в него не попал бы — и запись вставила
  // бы вторую строку с тем же идентификатором.
  const rows = Array.from({ length: 8 }, (_, i) => ({
    id: `99999999-9999-4999-8999-${String(i).padStart(12, "0")}`,
    client_id: `x-${i}`,
    name: `Лист ${i}`,
    board_name: "Т22 B",
    w_mm: 1000,
    l_mm: 1200,
    area_m2: 1.2,
    price: 100,
    price_per_m2: 83.33,
    sort_order: i,
    is_active: true,
  }));
  rows.push({
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    client_id: "f-1",
    name: "2050×1200",
    board_name: "Т32 BC",
    w_mm: 2050,
    l_mm: 1200,
    area_m2: 2.46,
    price: 300,
    price_per_m2: 121.95,
    sort_order: 99,
    is_active: true,
  });
  readyTables(rows);
  setStubMaxRows(2);

  try {
    const res = await PUT(putRequest(BASE));
    const body = await res.json();

    assert.equal(res.status, 200, "сохранение не должно падать");
    assert.equal(body.storage, "tables", "база должна лечь в таблицы");
    assert.equal(sheetRows("f-1").length, 1, "копия строки не появилась");
    assert.equal(Number(sheetRows("f-1")[0].price), 420, "строка обновилась");
    assert.equal(
      sheetRows("f-1")[0].id,
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      "обновлена именно та строка, что лежала в базе",
    );
    // Чужих строк в таблице не осталось: список строк был прочитан
    // целиком, а не «как приехало».
    assert.equal(
      STUB_DB.carton_calc_sheets.rows.length,
      2,
      "в таблице остались только строки базы калькулятора",
    );
  } finally {
    setStubMaxRows(null);
  }
});

/* ── 6. Гонка: идентификатор заняли между чтением и записью ──────── */

test("занятый между чтением и записью client_id освобождается, база пишется", async () => {
  // Ровно то, что происходит на боевой базе: пока приложение читало
  // таблицу, туда вставили строку с нашим идентификатором (другая
  // сессия). Запись упёрлась в «duplicate key value» — приложение
  // должно само освободить идентификатор и записать базу, а не
  // отправлять человека пересобирать таблицы.
  readyTables();
  STUB_GHOST_ROWS.push({
    table: "carton_calc_sheets",
    row: {
      id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      client_id: "f-1",
      name: "2050×1200 (из другой сессии)",
      board_name: "Т32 BC",
      w_mm: 2050,
      l_mm: 1200,
      area_m2: 2.46,
      price: 300,
      price_per_m2: 121.95,
      sort_order: 0,
      is_active: true,
    },
  });

  try {
    const res = await PUT(putRequest(BASE));
    const body = await res.json();

    assert.equal(res.status, 200, "сохранение не должно падать");
    assert.equal(
      body.storage,
      "tables",
      "база должна лечь в таблицы: конфликт приложение починило само",
    );
    assert.equal(
      Number(body.duplicatesReleased ?? 0),
      1,
      "человеку сказано, что один лишний идентификатор убран",
    );
    assert.equal(sheetRows("f-1").length, 1, "копия строки не появилась");
    assert.equal(Number(sheetRows("f-1")[0].price), 420, "строка обновилась");
  } finally {
    STUB_GHOST_ROWS.length = 0;
  }
});

/* ── 7. Настоящий отказ базы: подсказка про пересборку ────────────── */

test("при отказе по уникальности человек получает подсказку про пересборку таблиц", async () => {
  readyTables();
  STUB_FAIL_DUPLICATE_CLIENT_ID.push("carton_calc_sheets");

  const res = await PUT(putRequest(BASE));
  const body = await res.json();

  assert.equal(res.status, 200, "сохранение не должно падать");
  assert.equal(body.storage, "settings", "данные уехали в настройки");
  assert.equal(body.storageReason, "write-error");
  assert.ok(
    String(body.storageError ?? "").includes("duplicate key"),
    "в тексте ошибки должен быть отказ базы",
  );
  assert.ok(
    String(body.notice ?? "").includes("migration_carton_calc_reset.sql"),
    "должна быть подсказка про пересборку таблиц калькулятора",
  );

  // Резервная копия в настройках на месте — данные не потеряны.
  const saved = STUB_DB.settings.rows.find(
    (r) => r.key === "carton_calc_database",
  );
  assert.ok(saved, "резервная копия в настройках есть");
  const parsed = JSON.parse(String(saved.value));
  assert.equal(parsed.formats.length, 2, "оба листа в копии");
  assert.equal(parsed.dies.length, 1, "штанцформа в копии");
});
