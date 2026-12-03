// =========================================================
// FILE: tests/api-carton-calc.test.mjs
// Сквозной тест API базы калькулятора гофрокартона.
//
// Проверяется ровно то, что человек делает в админке:
//
//   • сохранение пишет ПОЛНУЮ базу (и в таблицы, и в settings);
//   • если таблиц нет или они в старом виде — сохранение не падает,
//     а база уезжает в settings, а интерфейс получает подсказку;
//   • устаревшие строки удаляются, но сначала записываются новые:
//     окна, когда база пуста, не возникает;
//   • повторное сохранение не плодит дубликаты.
//
// Запуск: npm run test:carton-calc-api
// =========================================================

import assert from "node:assert/strict";
import test from "node:test";

const { GET, PUT } = await import(
  "../src/app/api/admin/carton-calc/route.ts"
);
const {
  STUB_DB,
  STUB_DELETES,
  STUB_FAIL_ON_COLUMNS,
  STUB_FAIL_WRITES,
  STUB_MISSING_TABLES,
  STUB_OPS,
  resetStubDb,
  setStubMaxRows,
} = await import("./stubs/stub-supabase.ts");

/** Запрос PUT: сервер ждёт {database}. */
function putRequest(database) {
  return {
    json: async () => ({ database }),
  };
}

const BASE = {
  version: 1,
  dies: [
    { id: "d-1", name: "Коробка 300×200", a: 300, b: 200, note: "" },
    { id: "d-2", name: "Крышка", a: 500, b: 300, note: "" },
  ],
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

/** Таблицы калькулятора в готовом виде. */
function readyTables(rows = []) {
  resetStubDb({
    carton_calc_dies: [],
    carton_calc_sheets: rows,
    settings: [],
  });
}

test("сохранение без таблиц не падает — база уезжает в settings", async () => {
  resetStubDb({ settings: [] });
  STUB_MISSING_TABLES.push("carton_calc_sheets", "carton_calc_dies");

  const res = await PUT(putRequest(BASE));
  const body = await res.json();

  assert.equal(res.status, 200, "сохранение не должно падать");
  assert.equal(body.success, true);
  assert.equal(body.storage, "settings", "база лежит в настройках");
  assert.ok(body.notice, "человеку сказано, что надо применить миграцию");

  // Полная база записана — все листы и все штанцформы.
  const saved = STUB_DB.settings.rows.find((r) => r.key === "carton_calc_database");
  assert.ok(saved, "запись в settings есть");
  const parsed = JSON.parse(String(saved.value));
  assert.equal(parsed.formats.length, 2, "оба листа записаны");
  assert.equal(parsed.dies.length, 2, "обе штанцформы записаны");
  assert.equal(parsed.formats[0].price, 420, "цена листа не потерялась");
});

test("чтение без таблиц отдаёт базу из settings и подсказку", async () => {
  resetStubDb({
    settings: [
      {
        key: "carton_calc_database",
        value: JSON.stringify(BASE),
        updated_at: "2026-11-24T00:00:00.000Z",
      },
    ],
  });
  STUB_MISSING_TABLES.push("carton_calc_sheets", "carton_calc_dies");

  const res = await GET();
  const body = await res.json();

  assert.equal(res.status, 200);
  assert.equal(body.storage, "settings");
  assert.ok(body.notice, "есть подсказка про миграцию");
  assert.equal(body.database.formats.length, 2, "листы прочитаны");
  assert.equal(body.database.dies.length, 2, "штанцформы прочитаны");
});

test("чтение отдаёт всю базу, даже если база отдаёт не все строки за раз", async () => {
  // PostgREST отдаёт не больше db-max-rows строк за ответ. Без
  // постраничного чтения человек увидел бы в калькуляторе только
  // часть базы — а сохранение потом «съело» бы остальные строки.
  const rows = Array.from({ length: 7 }, (_, i) => ({
    id: `bbbbbbbb-bbbb-4bbb-8bbb-${String(i).padStart(12, "0")}`,
    client_id: `f-${i}`,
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
  readyTables(rows);
  setStubMaxRows(2);

  try {
    const res = await GET();
    const body = await res.json();

    assert.equal(res.status, 200);
    assert.equal(body.storage, "tables", "база прочитана из таблиц");
    assert.equal(
      body.database.formats.length,
      7,
      "видна вся база, а не только первые две строки",
    );
  } finally {
    setStubMaxRows(null);
  }
});

test("сохранение в готовые таблицы пишет и таблицы, и settings", async () => {
  readyTables();

  const res = await PUT(putRequest(BASE));
  const body = await res.json();

  assert.equal(res.status, 200);
  assert.equal(body.success, true);
  assert.equal(body.storage, "tables", "база записана в таблицы");
  assert.equal(body.notice, undefined, "подсказка не нужна — миграция применена");

  assert.equal(STUB_DB.carton_calc_sheets.rows.length, 2, "оба листа в таблице");
  assert.equal(STUB_DB.carton_calc_dies.rows.length, 2, "обе штанцформы в таблице");

  const sheet = STUB_DB.carton_calc_sheets.rows[0];
  assert.equal(sheet.name, "2050×1200");
  assert.equal(sheet.board_name, "Т32 BC");
  assert.equal(Number(sheet.price), 420);
  assert.ok(sheet.id, "у строки есть id");
  assert.equal(sheet.client_id, "f-1", "идентификатор строки сохранён");

  // Резервная копия в settings тоже записана.
  const saved = STUB_DB.settings.rows.find((r) => r.key === "carton_calc_database");
  assert.ok(saved, "резервная копия есть");
  assert.equal(JSON.parse(String(saved.value)).formats.length, 2);
});

test("устаревшие строки удаляются, а новые остаются", async () => {
  // В таблице лежит старая строка, которой больше нет в базе.
  readyTables([
    {
      id: "11111111-1111-4111-8111-111111111111",
      client_id: "f-old",
      name: "Старый лист",
      board_name: "",
      w_mm: 700,
      l_mm: 1100,
      area_m2: 0.77,
      price: 100,
      price_per_m2: 129.87,
      sort_order: 0,
      is_active: true,
    },
  ]);

  const res = await PUT(putRequest(BASE));
  const body = await res.json();
  assert.equal(body.storage, "tables");

  const names = STUB_DB.carton_calc_sheets.rows.map((r) => r.name).sort();
  assert.deepEqual(names, ["1000×1200", "2050×1200"], "старый лист удалён");
});

test("сначала записываем, потом удаляем — окна пустой базы нет", async () => {
  readyTables([
    {
      id: "11111111-1111-4111-8111-111111111111",
      client_id: "f-old",
      name: "Старый лист",
      board_name: "",
      w_mm: 700,
      l_mm: 1100,
      area_m2: 0.77,
      price: 100,
      price_per_m2: 129.87,
      sort_order: 0,
      is_active: true,
    },
  ]);

  await PUT(putRequest(BASE));

  const upsertAt = STUB_OPS.findIndex(
    (op) => op.op === "upsert" && op.table === "carton_calc_sheets",
  );
  const deleteAt = STUB_OPS.findIndex(
    (op) => op.op === "delete" && op.table === "carton_calc_sheets",
  );
  assert.ok(upsertAt >= 0, "строки записаны");
  assert.ok(deleteAt >= 0, "устаревшие строки удалены");
  assert.ok(
    upsertAt < deleteAt,
    "сначала запись, потом удаление: база не остаётся пустой",
  );
});

test("повторное сохранение не плодит дубликаты", async () => {
  readyTables();

  await PUT(putRequest(BASE));
  await PUT(putRequest(BASE));
  await PUT(putRequest(BASE));

  assert.equal(
    STUB_DB.carton_calc_sheets.rows.length,
    2,
    "столько же листов, сколько было",
  );
  assert.equal(STUB_DB.carton_calc_dies.rows.length, 2, "штанцформ тоже");
});

test("старая схема без client_id — запись всё равно идёт в таблицы", async () => {
  readyTables();
  // PostgREST так отвечает, когда колонки нет в схеме.
  STUB_FAIL_ON_COLUMNS.push("client_id");

  const res = await PUT(putRequest(BASE));
  const body = await res.json();

  assert.equal(res.status, 200, "сохранение не должно падать");
  assert.equal(body.storage, "tables", "запись в таблицы удалась");
  assert.equal(STUB_DB.carton_calc_sheets.rows.length, 2, "оба листа записаны");
  assert.equal(
    STUB_DB.carton_calc_sheets.rows[0].client_id,
    undefined,
    "без колонки client_id её не пишем — зато идентичность строк держится на id",
  );
});

test("нехватка нужной колонки — база уезжает в settings, сохранение не падает", async () => {
  readyTables();
  // Столбца, без которого запись невозможна, в схеме нет.
  STUB_FAIL_ON_COLUMNS.push("board_name");

  const res = await PUT(putRequest(BASE));
  const body = await res.json();

  assert.equal(res.status, 200, "сохранение не должно падать");
  assert.equal(body.storage, "settings", "данные ушли в settings");
  assert.ok(body.notice, "есть подсказка про миграцию");
  const saved = STUB_DB.settings.rows.find((r) => r.key === "carton_calc_database");
  assert.ok(saved, "база записана в settings");
  assert.equal(JSON.parse(String(saved.value)).dies.length, 2);
  assert.equal(JSON.parse(String(saved.value)).formats.length, 2);
});

test("пустая база сохраняется как пустая — дефолты не возвращаются", async () => {
  readyTables();

  const res = await PUT(putRequest({ version: 1, dies: [], formats: [] }));
  const body = await res.json();

  assert.equal(res.status, 200);
  assert.equal(body.storage, "tables");
  assert.equal(body.database.formats.length, 0);
  assert.equal(body.database.dies.length, 0);
  assert.equal(
    STUB_DB.carton_calc_sheets.rows.length,
    0,
    "старые листы удалены, новых нет",
  );
});

test("удаление строки убирает её и из таблиц, и из резервной копии", async () => {
  readyTables();

  await PUT(putRequest(BASE));
  const reduced = {
    version: 1,
    dies: BASE.dies.slice(0, 1),
    formats: BASE.formats.slice(0, 1),
  };
  await PUT(putRequest(reduced));

  assert.equal(STUB_DB.carton_calc_sheets.rows.length, 1, "лист остался один");
  assert.equal(STUB_DB.carton_calc_dies.rows.length, 1, "штанцформа осталась одна");
  const saved = STUB_DB.settings.rows.find((r) => r.key === "carton_calc_database");
  const parsed = JSON.parse(String(saved.value));
  assert.equal(parsed.formats.length, 1, "в резервной копии тоже одна");
});

test("удаление идёт по конкретным id устаревших строк", async () => {
  readyTables([
    {
      id: "11111111-1111-4111-8111-111111111111",
      client_id: "f-old",
      name: "Старый лист",
      board_name: "",
      w_mm: 700,
      l_mm: 1100,
      area_m2: 0.77,
      price: 100,
      price_per_m2: 129.87,
      sort_order: 0,
      is_active: true,
    },
  ]);

  await PUT(putRequest(BASE));
  const deletes = STUB_DELETES.filter((d) => d.table === "carton_calc_sheets");
  assert.ok(deletes.length > 0, "удаление было");
  const filter = deletes[deletes.length - 1].filters.find(
    (f) => f.operator === "in",
  );
  assert.ok(filter, "удаляем по списку id");
  assert.deepEqual(
    filter.value,
    ["11111111-1111-4111-8111-111111111111"],
    "удаляется ровно та строка, которой больше нет",
  );
});

test("пустая база остаётся пустой: стартовый набор не подставляется", async () => {
  readyTables();

  const res = await PUT(putRequest({ version: 1, dies: [], formats: [] }));
  const body = await res.json();

  assert.equal(res.status, 200, "сохранение пустой базы не должно падать");
  assert.equal(body.success, true);
  assert.equal(body.database.formats.length, 0, "в ответе нет листов");
  assert.equal(body.database.dies.length, 0, "в ответе нет штанцформ");

  const getRes = await GET();
  const getBody = await getRes.json();
  assert.equal(getBody.database.formats.length, 0, "после чтения листов не появилось");
  assert.equal(getBody.database.dies.length, 0, "после чтения штанцформ не появилось");
  assert.equal(getBody.storage, "tables", "пустая база живёт в таблицах");
  assert.equal(STUB_DB.carton_calc_sheets.rows.length, 0, "в таблице листов пусто");
  assert.equal(STUB_DB.carton_calc_dies.rows.length, 0, "в таблице штанцформ пусто");
});

test("удалённые листы не возвращаются после сохранения пустой базы", async () => {
  readyTables([
    {
      id: "11111111-1111-4111-8111-111111111111",
      client_id: "f-1",
      name: "2050×1200",
      board_name: "Т32 BC",
      w_mm: 2050,
      l_mm: 1200,
      area_m2: 2.46,
      price: 420,
      price_per_m2: 170.73,
      sort_order: 0,
      is_active: true,
    },
  ]);

  await PUT(putRequest({ version: 1, dies: [], formats: [] }));
  assert.equal(STUB_DB.carton_calc_sheets.rows.length, 0, "старый лист удалён");

  const getRes = await GET();
  const getBody = await getRes.json();
  assert.equal(
    getBody.database.formats.length,
    0,
    "после сохранения пустой базы старые листы не появляются",
  );
});

/* ── Тот самый случай: лист без цены ронял всю запись ────────────── */

test("лист без цены сохраняется в таблицы — price_per_m2 не может быть null", async () => {
  // Живой случай: колонка price_per_m2 в базе NOT NULL. Раньше сюда
  // писался null, когда цена ещё не проставлена, — и Postgres
  // отказывал всей пачке листов. База уезжала в settings, а человек
  // видел «таблицы калькулятора недоступны».
  readyTables();

  const res = await PUT(
    putRequest({
      version: 1,
      dies: [],
      formats: [
        {
          id: "f-1",
          name: "2050×1200",
          boardName: "",
          w: 2050,
          l: 1200,
          price: 0,
        },
      ],
    }),
  );
  const body = await res.json();

  assert.equal(res.status, 200);
  assert.equal(body.storage, "tables", "база записана в таблицы");
  assert.equal(STUB_DB.carton_calc_sheets.rows.length, 1, "лист записан");
  assert.equal(
    Number(STUB_DB.carton_calc_sheets.rows[0].price_per_m2),
    0,
    "цены за м² нет — ноль, а не null",
  );
  assert.notEqual(STUB_DB.carton_calc_sheets.rows[0].price, null);
});

test("лист с ценой по-прежнему пишет цену за м²", async () => {
  readyTables();

  await PUT(putRequest(BASE));

  const sheet = STUB_DB.carton_calc_sheets.rows.find((r) => r.client_id === "f-1");
  assert.ok(sheet, "лист записан");
  assert.equal(Number(sheet.price), 420);
  assert.equal(Number(sheet.price_per_m2), 420 / (2050 * 1200 / 1e6));
});

/* ── Незаполненные строки ────────────────────────────────────────── */

test("незаполненная штанцформа не исчезает и не пишется в таблицы", async () => {
  readyTables();

  const res = await PUT(
    putRequest({
      version: 1,
      dies: [{ id: "d-1", name: "Новая штанцформа", a: 0, b: 0, note: "" }],
      formats: [
        {
          id: "f-1",
          name: "2050×1200",
          boardName: "",
          w: 2050,
          l: 1200,
          price: 100,
        },
      ],
    }),
  );
  const body = await res.json();

  assert.equal(body.storage, "tables", "остальная база записана");
  assert.equal(body.database.dies.length, 1, "строка осталась у человека");
  assert.equal(body.database.dies[0].a, 0, "размеры не выдуманы");
  assert.equal(
    STUB_DB.carton_calc_dies.rows.length,
    0,
    "в таблицы строка без габарита не пишется",
  );
  assert.ok(Array.isArray(body.skipped), "человеку сказано, что не записано");
  assert.equal(body.skipped.length, 1);
  assert.equal(body.skipped[0].kind, "die");
  assert.equal(body.skipped[0].name, "Новая штанцформа");
});

test("незаполненный лист остаётся в интерфейсе и попадает в резервную копию", async () => {
  readyTables();

  const res = await PUT(
    putRequest({
      version: 1,
      dies: [],
      formats: [
        { id: "f-1", name: "Новый лист", boardName: "", w: 0, l: 0, price: 0 },
      ],
    }),
  );
  const body = await res.json();

  assert.equal(body.database.formats.length, 1, "строка не исчезла");
  assert.equal(STUB_DB.carton_calc_sheets.rows.length, 0);
  assert.equal(body.skipped[0].kind, "sheet");

  // В резервной копии (settings) строка остаётся: данные не теряются.
  const saved = STUB_DB.settings.rows.find((r) => r.key === "carton_calc_database");
  const parsed = JSON.parse(String(saved.value));
  assert.equal(parsed.formats.length, 1, "в настройках строка есть");
});

test("строка без габарита не удаляет из базы ранее записанную", async () => {
  // В таблице уже есть штанцформа. Человек добавил новую, но габарит
  // не заполнил. Прежняя запись обязана остаться на месте.
  readyTables();
  await PUT(putRequest(BASE));
  assert.equal(STUB_DB.carton_calc_dies.rows.length, 2);

  await PUT(
    putRequest({
      version: 1,
      dies: [
        { id: "d-1", name: "Коробка 300×200", a: 300, b: 200, note: "" },
        { id: "d-2", name: "Крышка", a: 500, b: 300, note: "" },
        { id: "d-3", name: "Новая штанцформа", a: 0, b: 0, note: "" },
      ],
      formats: BASE.formats,
    }),
  );

  assert.equal(
    STUB_DB.carton_calc_dies.rows.length,
    2,
    "прежние штанцформы на месте",
  );
});

/* ── Честная причина отказа ──────────────────────────────────────── */

test("причина отказа базы возвращается, а не «таблицы недоступны»", async () => {
  readyTables();
  STUB_FAIL_WRITES.push("carton_calc_sheets");

  const res = await PUT(putRequest(BASE));
  const body = await res.json();

  assert.equal(res.status, 200, "сохранение не должно падать");
  assert.equal(body.storage, "settings", "база уехала в настройки");
  assert.equal(body.storageReason, "write-error", "причина — отказ базы");
  assert.match(String(body.storageError), /permission denied/);
  assert.equal(
    STUB_DB.settings.rows.find((r) => r.key === "carton_calc_database")
      ? 1
      : 0,
    1,
    "данные записаны в настройки",
  );
});

test("неприменённая миграция объясняется миграцией, а не ошибкой базы", async () => {
  resetStubDb({ settings: [] });
  STUB_MISSING_TABLES.push("carton_calc_sheets", "carton_calc_dies");

  const res = await PUT(putRequest(BASE));
  const body = await res.json();

  assert.equal(body.storage, "settings");
  assert.equal(body.storageReason, "missing-tables");
  assert.equal(body.storageError, undefined, "ошибки базы нет — нужна миграция");
  assert.ok(body.notice, "есть подсказка про миграцию");
});
