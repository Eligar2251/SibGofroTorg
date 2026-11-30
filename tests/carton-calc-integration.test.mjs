// =========================================================
// FILE: tests/carton-calc-integration.test.mjs
// Сквозная проверка пути, который реально проходит клиент
// калькулятора (src/components/admin/CartonCalc/CartonCalcClient.tsx):
//
//   1) одиночная раскладка → цена коробки → итог по тиражу;
//   2) микс нескольких штанцформ → оптимизация → деньги по миксу;
//   3) подбор листа → лучший вариант по цене коробки;
//   4) полный цикл: база из JSON → расчёт → сериализация обратно.
//
// Здесь ловится рассинхрон между клиентом и ядром: если у ядра поменяется
// подпись функции или формула — тест упадёт, а страница в браузере — нет.
//
// Запуск: npm run test:carton-calc
// =========================================================

import test from "node:test";
import assert from "node:assert/strict";

import {
  // База
  emptyDatabase,
  parseDatabase,
  serializeDatabase,
  // Цены
  boardSheetPrice,
  boxPrice,
  batchBreakdown,
  mixBatchBreakdown,
  mixBoxPrice,
  mixDieMaterial,
  // Раскладка
  gridLayout,
  maxOnSheet,
  nestDies,
  optimizeMix,
  // Подбор листа
  findSheetFits,
  gridPerSheet,
} from "../src/lib/carton-calc/index.ts";

const TOL = 1e-6;

/** Одна штанцформа на листе 1000×1200, зазор 5 мм, поле 10 мм. */
const SINGLE = {
  sheetW: 1000,
  sheetL: 1200,
  a: 400,
  b: 300,
  gap: 5,
  edge: 10,
  mode: "smart",
};

test("одиночная раскладка → цена коробки → итог по тиражу", () => {
  const layout = gridLayout(SINGLE);
  assert.ok(layout.rects.length > 0, "раскладка должна что-то разместить");

  const perSheet = layout.rects.length;
  const board = { pricePerM2: 145 };
  const sheetCost = boardSheetPrice(board, SINGLE.sheetW, SINGLE.sheetL);
  assert.ok(sheetCost > 0, "цена листа должна быть больше нуля");

  const price = boxPrice(sheetCost, perSheet, 5);
  assert.ok(price > 0);

  const batch = batchBreakdown({
    qty: 1000,
    perSheet,
    sheetCost,
    work: 5,
  });
  assert.equal(batch.sheets, Math.ceil(1000 / perSheet));
  assert.ok(batch.materialTotal > 0);
  assert.ok(Math.abs(batch.grandTotal - (batch.materialTotal + batch.workTotal)) < TOL);
});

test("поле и зазор уменьшают число заготовок на листе", () => {
  const tight = gridLayout({ ...SINGLE, edge: 0, gap: 0 });
  const loose = gridLayout({ ...SINGLE, edge: 25, gap: 20 });
  assert.ok(
    tight.rects.length > loose.rects.length,
    "без полей и зазоров должно помещаться больше заготовок",
  );
  assert.ok(loose.utilization < tight.utilization);
});

test("поворот: в раскладке помечаются именно повёрнутые заготовки", () => {
  // Форма 700×200 на листе 1000×1200: без поворота ложится сеткой
  // 1×5, с поворотом — 4×1. Оба варианта допустимы, но «повёрнутые»
  // прямоугольники должны быть помечены rot.
  const without = gridLayout({ ...SINGLE, a: 700, b: 200, mode: "none" });
  assert.ok(
    without.rects.every((rect) => rect.rot === false),
    "в режиме none поворотов быть не должно",
  );

  const withRot = gridLayout({ ...SINGLE, a: 700, b: 200, mode: "rot" });
  assert.ok(withRot.rects.length > 0);
  // Поворот не должен ухудшать раскладку.
  assert.ok(
    withRot.rects.length >= without.rects.length,
    "поворот не должен уменьшать число заготовок",
  );
  // Если выбран повёрнутый вариант — он помечен.
  const rotated = withRot.rects.filter((rect) => rect.rot);
  if (rotated.length > 0) {
    for (const rect of rotated) {
      assert.equal(rect.w, 200, "повёрнутая заготовка: ширина = B");
      assert.equal(rect.h, 700, "повёрнутая заготовка: высота = A");
    }
  }
  // Ни одна заготовка не выходит за лист.
  for (const rect of withRot.rects) {
    assert.ok(rect.x >= SINGLE.edge - 1e-6);
    assert.ok(rect.y >= SINGLE.edge - 1e-6);
    assert.ok(rect.x + rect.w <= SINGLE.sheetW - SINGLE.edge + 1e-6);
    assert.ok(rect.y + rect.h <= SINGLE.sheetL - SINGLE.edge + 1e-6);
  }
});

test("микс: две формы на одном листе, каждая — своей пропорцией", () => {
  const forms = [
    { id: "d-small", name: "Малая", a: 300, b: 200, demand: 300, allowRotate: true },
    { id: "d-big", name: "Большая", a: 600, b: 400, demand: 100, allowRotate: true },
  ];
  const caps = {};
  for (const form of forms) {
    caps[form.id] = maxOnSheet({
      sheetW: 1200,
      sheetL: 1200,
      gap: 5,
      edge: 10,
      die: { id: form.id, name: form.name, a: form.a, b: form.b },
      allowRotation: true,
    });
    assert.ok(caps[form.id] > 0, "каждая форма должна влезать на лист");
  }

  const mix = optimizeMix({
    sheetW: 1200,
    sheetL: 1200,
    gap: 5,
    edge: 10,
    forms,
    caps,
    allowRotation: true,
  });

  const totalOnSheet = Object.values(mix.perSheet).reduce((a, b) => a + b, 0);
  assert.ok(totalOnSheet > 0, "микс должен что-то разместить");
  assert.ok(mix.sheets > 0, "число листов должно быть посчитано");
  assert.ok(mix.total === totalOnSheet, "всего заготовок = сумма по формам");
  assert.ok(
    mix.utilization > 0 && mix.utilization <= 100,
    "заполнение листа в процентах (0..100)",
  );
  assert.ok(mix.wasteAreaM2 >= 0, "отход не может быть отрицательным");
  assert.ok(
    Math.abs(mix.usedAreaM2 + mix.wasteAreaM2 - mix.sheetAreaM2) < 1e-6,
    "использованная площадь + отход = площадь листа",
  );

  // Пропорция: на листе должно быть больше малых форм, чем больших.
  const small = mix.counts["d-small"] ?? 0;
  const big = mix.counts["d-big"] ?? 0;
  assert.ok(small > 0, "малые формы должны быть на листе");
  assert.ok(big > 0, "большие формы должны быть на листе");
  assert.ok(small > big, "пропорция заказа 3:1 должна давать больше малых форм");

  // Деньги по миксу.
  const board = { pricePerM2: 145 };
  const sheetCost = boardSheetPrice(board, 1200, 1200);
  const workPerDie = { "d-small": 5, "d-big": 8 };
  const batch = mixBatchBreakdown({
    sheets: mix.sheets,
    perSheet: mix.perSheet,
    demand: mix.demand,
    sheetCost,
    workPerDie,
  });
  assert.ok(batch.materialTotal > 0);
  assert.ok(batch.grandTotal > batch.materialTotal, "работа добавляется к материалу");
  assert.equal(batch.boxes, mix.sheets * totalOnSheet, "коробок = листы × на листе");
  assert.ok(
    Math.abs(batch.materialPerBox - sheetCost / totalOnSheet) < TOL,
    "материал на коробку одинаков для всех форм микса",
  );
  assert.ok(batch.pricePerBox["d-small"] > batch.materialPerBox, "работа учтена в цене");

  // Цена коробки по миксу — доля листа на коробку плюс работа.
  const box = mixBoxPrice({
    sheetCost,
    totalOnSheet,
    work: 5,
  });
  assert.ok(Math.abs(box - (sheetCost / totalOnSheet + 5)) < TOL);

  // Материальная доля одной формы — сумма по всем её коробкам.
  const material = mixDieMaterial({
    sheetCost,
    totalOnSheet,
    countOfDie: small,
  });
  assert.ok(Math.abs(material - (sheetCost / totalOnSheet) * small) < TOL);
});

test("микс с запрещённым поворотом укладывается не хуже, а принудительный поворот работает", () => {
  const base = {
    sheetW: 1200,
    sheetL: 1200,
    gap: 5,
    edge: 10,
    die: { id: "d-x", name: "Форма", a: 900, b: 250 },
  };
  const free = maxOnSheet({ ...base, allowRotation: true });
  const fixed = maxOnSheet({ ...base, allowRotation: false });
  assert.ok(free >= fixed, "с поворотом должно помещаться не меньше");

  // Принудительный поворот: заготовка кладётся боком.
  const res = nestDies({
    sheetW: 1200,
    sheetL: 1200,
    gap: 5,
    edge: 10,
    dies: [{ ...base.die, qty: 4, allowRotate: true, forceRotate: true }],
    allowRotation: true,
  });
  assert.ok(res.total > 0);
  assert.ok(
    res.placements.every((p) => p.rot === true),
    "при принудительном повороте все заготовки повёрнуты",
  );
  // Запрещённый поворот: заготовка остаётся в исходной ориентации.
  const locked = nestDies({
    sheetW: 1200,
    sheetL: 1200,
    gap: 5,
    edge: 10,
    dies: [{ ...base.die, qty: 4, allowRotate: false }],
    allowRotation: true,
  });
  assert.ok(locked.total > 0);
  assert.ok(
    locked.placements.every((p) => p.rot === false),
    "при запрещённом повороте заготовки не поворачиваются",
  );
});

test("подбор листа находит лучший вариант по цене коробки", () => {
  const fits = findSheetFits({
    board: { pricePerM2: 145 },
    dies: [{ id: "d-1", name: "Коробка", a: 400, b: 300 }],
    gap: 5,
    edge: 10,
    allowRotation: true,
    minSide: 200,
    maxSide: 1400,
    step: 100,
    limit: 12,
  });
  assert.ok(fits.length > 0, "должен быть хотя бы один вариант листа");
  for (const fit of fits) {
    assert.ok(fit.perSheet > 0, "на листе должно что-то помещаться");
    assert.ok(fit.pricePerBox > 0, "цена коробки должна считаться");
    assert.ok(fit.utilization > 0 && fit.utilization <= 100);
    assert.ok(Math.abs(fit.price - fit.areaM2 * 145) < TOL, "цена листа = площадь × цена за м²");
  }
  // Варианты отсортированы: сначала самые дешёвые коробки.
  for (let i = 1; i < fits.length; i++) {
    assert.ok(
      fits[i].pricePerBox >= fits[i - 1].pricePerBox - TOL,
      "варианты должны идти по возрастанию цены коробки",
    );
  }
  assert.equal(fits[0].pricePerBox, Math.min(...fits.map((f) => f.pricePerBox)));
});

test("gridPerSheet совпадает с числом заготовок в раскладке", () => {
  const count = gridPerSheet({
    sheetW: SINGLE.sheetW,
    sheetL: SINGLE.sheetL,
    die: { id: "d-1", name: "Коробка", a: SINGLE.a, b: SINGLE.b },
    gap: SINGLE.gap,
    edge: SINGLE.edge,
    mode: "smart",
  });
  const layout = gridLayout(SINGLE);
  assert.equal(count, layout.rects.length);
});

test("полный цикл: база → расчёт → JSON → база", () => {
  const db = emptyDatabase();
  assert.ok(db.boards.length > 0, "в базе должны быть марки картона");
  assert.ok(db.dies.length > 0, "в базе должны быть штанцформы");
  assert.ok(db.formats.length > 0, "в базе должны быть форматы листа");

  const json = serializeDatabase(db);
  assert.equal(typeof json, "string");

  const restored = parseDatabase(json);
  assert.deepEqual(restored, db, "база должна восстановиться один в один");

  // Битая база не ломает приложение — возвращаются дефолты.
  const fallback = parseDatabase("{ сломанный json");
  assert.ok(fallback.boards.length > 0);
  assert.ok(fallback.dies.length > 0);
  assert.ok(fallback.formats.length > 0);
});
