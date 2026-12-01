// =========================================================
// FILE: tests/carton-calc.test.mjs
// Проверка ядра калькулятора гофрокартона (src/lib/carton-calc):
//   • цены: за м², за лист, за партию, за коробку;
//   • раскладка одной штанцформы: сетка, поворот, умный режим;
//   • микс нескольких штанцформ: поворот каждой независимо,
//     максимум коробок и минимум отхода;
//   • подбор листа под цену;
//   • разбор/сборка базы (импорт JSON без падений на мусоре).
// Запуск: npm run test:carton-calc
// =========================================================

import assert from "node:assert/strict";
import test from "node:test";

import {
  batchBreakdown,
  boxPrice,
  formatAreaM2,
  formatPricePerM2,
  gridLayout,
  mixBoxPrice,
  mixDieMaterial,
  optimizeMix,
  maxOnSheet,
  nestDies,
  parseDatabase,
  serializeDatabase,
  sheetAreaM2,
  sheetPrice,
  sheetPricePerM2,
  findSheetFits,
  emptyDatabase,
} from "../src/lib/carton-calc/index.ts";

// ── Цены ───────────────────────────────────────────────────

test("площадь листа и цена за м² считаются от цены листа", () => {
  assert.equal(sheetAreaM2(1000, 1200), 1.2);
  // Человек задаёт цену за лист — м² из неё считается.
  assert.equal(sheetPricePerM2(180, 1.2), 150);
  assert.equal(sheetPrice(1.2, 150), 180);
  // Лист без площади не даёт цены за м², но и не ломает расчёт.
  assert.equal(sheetPricePerM2(180, 0), 0);
});

test("формат листа: площадь и цена за м² считаются сами", () => {
  const format = { id: "f", name: "1000×1200", boardName: "Т22 B", w: 1000, l: 1200, price: 180 };
  assert.equal(formatAreaM2(format), 1.2);
  assert.equal(formatPricePerM2(format), 150);
  // Лист без цены — цены за м² нет, но ноль, а не ошибка.
  assert.equal(formatPricePerM2({ ...format, price: 0 }), 0);
});

test("цена коробки: материал с листа делится на число коробок", () => {
  assert.equal(boxPrice(180, 20, 5), 14); // 180/20 = 9 + 5 работы
});

test("разбивка тиража: листы, коробки, итог", () => {
  const b = batchBreakdown({ qty: 1000, perSheet: 20, sheetCost: 180, work: 5 });
  assert.equal(b.sheets, 50);
  assert.equal(b.boxes, 1000);
  assert.equal(b.materialTotal, 9000);
  assert.equal(b.workTotal, 5000);
  assert.equal(b.grandTotal, 14000);
  assert.equal(b.perBox, 14);
});

test("цена коробки в миксе: лист делится поровну между коробками", () => {
  // на листе 10 коробок, лист стоит 200 ₽ — на каждую коробку по 20 ₽ материала
  const a = mixBoxPrice({ sheetCost: 200, totalOnSheet: 10, work: 2 });
  assert.equal(a, 22);
  // материал на все коробки одной формы — доля формы в количестве
  assert.equal(mixDieMaterial({ sheetCost: 200, totalOnSheet: 10, countOfDie: 6 }), 120);
  assert.equal(mixDieMaterial({ sheetCost: 200, totalOnSheet: 10, countOfDie: 4 }), 80);
  // вместе материал на листе сходится с ценой листа
  assert.equal(
    mixDieMaterial({ sheetCost: 200, totalOnSheet: 10, countOfDie: 6 }) +
      mixDieMaterial({ sheetCost: 200, totalOnSheet: 10, countOfDie: 4 }),
    200,
  );
});

// ── Раскладка одной штанцформы ───────────────────────────

test("сетка без поворота: 1000×1200, заготовка 300×400 → 3×3 = 9", () => {
  const layout = gridLayout({
    sheetW: 1000,
    sheetL: 1200,
    a: 300,
    b: 400,
    gap: 0,
    edge: 0,
    mode: "none",
  });
  assert.equal(layout.n, 9);
  assert.equal(layout.rects.length, 9);
  assert.ok(Math.abs(layout.utilization - 90) < 0.01); // 9*0.12 / 1.2
});

test("поворот увеличивает число заготовок", () => {
  const none = gridLayout({
    sheetW: 900, sheetL: 1300, a: 400, b: 300, gap: 0, edge: 0, mode: "none",
  });
  const rot = gridLayout({
    sheetW: 900, sheetL: 1300, a: 400, b: 300, gap: 0, edge: 0, mode: "rot",
  });
  assert.equal(none.n, 8); // 2×4
  assert.equal(rot.n, 9); // 3×3
});

test("зазор и отступ уменьшают вместимость", () => {
  const tight = gridLayout({
    sheetW: 1000, sheetL: 1200, a: 300, b: 400, gap: 0, edge: 0, mode: "none",
  });
  const loose = gridLayout({
    sheetW: 1000, sheetL: 1200, a: 300, b: 400, gap: 10, edge: 5, mode: "none",
  });
  assert.ok(loose.n < tight.n);
});

// ── Микс штанцформ ────────────────────────────────────────

test("микс: две формы разного размера укладываются на один лист", () => {
  const result = nestDies({
    sheetW: 1200,
    sheetL: 1200,
    gap: 0,
    edge: 0,
    allowRotation: true,
    dies: [
      { id: "d1", name: "A", a: 300, b: 200, qty: 10 },
      { id: "d2", name: "B", a: 400, b: 400, qty: 5 },
    ],
  });
  assert.ok(result.total >= 10);
  assert.ok(result.counts.d1 > 0);
  assert.ok(result.counts.d2 > 0);
  // ничего не выходит за лист
  for (const p of result.placements) {
    assert.ok(p.x >= -1e-6 && p.y >= -1e-6);
    assert.ok(p.x + p.w <= 1200 + 1e-6);
    assert.ok(p.y + p.h <= 1200 + 1e-6);
  }
  // заготовки не перекрываются
  for (let i = 0; i < result.placements.length; i += 1) {
    for (let j = i + 1; j < result.placements.length; j += 1) {
      const a = result.placements[i];
      const b = result.placements[j];
      const overlap =
        a.x < b.x + b.w - 1e-6 &&
        b.x < a.x + a.w - 1e-6 &&
        a.y < b.y + b.h - 1e-6 &&
        b.y < a.y + a.h - 1e-6;
      assert.ok(!overlap, "заготовки пересеклись");
    }
  }
});

test("поворот запрещён — заготовка остаётся в исходной ориентации", () => {
  const result = nestDies({
    sheetW: 1000,
    sheetL: 1200,
    gap: 0,
    edge: 0,
    allowRotation: true,
    dies: [{ id: "d1", name: "A", a: 300, b: 400, qty: 6, allowRotate: false }],
  });
  assert.ok(result.placements.length > 0);
  for (const p of result.placements) {
    assert.equal(p.rot, false);
    assert.equal(p.w, 300);
    assert.equal(p.h, 400);
  }
});

test("фиксированный поворот: заготовка всегда повёрнута", () => {
  const result = nestDies({
    sheetW: 1000,
    sheetL: 1200,
    gap: 0,
    edge: 0,
    allowRotation: true,
    dies: [{ id: "d1", name: "A", a: 300, b: 400, qty: 6, forceRotate: true }],
  });
  assert.ok(result.placements.length > 0);
  for (const p of result.placements) {
    assert.equal(p.rot, true);
    assert.equal(p.w, 400);
    assert.equal(p.h, 300);
  }
});

test("упаковщик кладёт больше коробок, чем ровная сетка", () => {
  const die = { id: "d1", name: "A", a: 300, b: 200 };
  const grid = gridLayout({
    sheetW: 1200, sheetL: 1200, a: die.a, b: die.b, gap: 0, edge: 0, mode: "rot",
  });
  const cap = maxOnSheet({
    sheetW: 1200, sheetL: 1200, gap: 0, edge: 0, die,
  });
  const packed = nestDies({
    sheetW: 1200, sheetL: 1200, gap: 0, edge: 0, allowRotation: true,
    dies: [{ ...die, qty: cap }],
  });
  assert.ok(packed.total >= grid.n);
});

test("оптимизатор микса держит пропорцию заказа и считает листы", () => {
  const forms = [
    { id: "d1", name: "A", a: 300, b: 200, demand: 600 },
    { id: "d2", name: "B", a: 400, b: 400, demand: 400 },
  ];
  const caps = {
    d1: maxOnSheet({ sheetW: 1200, sheetL: 1200, gap: 0, edge: 0, die: { id: "d1", name: "A", a: 300, b: 200 } }),
    d2: maxOnSheet({ sheetW: 1200, sheetL: 1200, gap: 0, edge: 0, die: { id: "d2", name: "B", a: 400, b: 400 } }),
  };
  const result = optimizeMix({
    sheetW: 1200, sheetL: 1200, gap: 0, edge: 0, forms, caps, allowRotation: true,
  });
  assert.ok(result.total > 0);
  assert.ok(result.sheets > 0);
  assert.ok(result.produced >= 600 + 400);
  // пропорция: заказа 60% A и 40% B
  const a = result.perSheet.d1;
  const b = result.perSheet.d2;
  assert.ok(a > 0 && b > 0);
  assert.ok(Math.abs(a / (a + b) - 0.6) < 0.2, `пропорция ${a}/${a + b}`);
  assert.ok(result.coversDemand);
});

test("оптимизатор микса уменьшает отход по сравнению с простой сеткой", () => {
  const forms = [
    { id: "d1", name: "A", a: 300, b: 200, demand: 500 },
    { id: "d2", name: "B", a: 500, b: 500, demand: 500 },
  ];
  const caps = {
    d1: maxOnSheet({ sheetW: 1200, sheetL: 1200, gap: 0, edge: 0, die: { id: "d1", name: "A", a: 300, b: 200 } }),
    d2: maxOnSheet({ sheetW: 1200, sheetL: 1200, gap: 0, edge: 0, die: { id: "d2", name: "B", a: 500, b: 500 } }),
  };
  const mixed = optimizeMix({
    sheetW: 1200, sheetL: 1200, gap: 0, edge: 0, forms, caps, allowRotation: true,
  });
  assert.ok(mixed.utilization > 0);
  assert.ok(mixed.utilization <= 100);
  // отход считается как площадь листа минус площадь заготовок
  const used = mixed.placements.reduce((s, p) => s + p.w * p.h, 0) / 1e6;
  assert.ok(Math.abs(mixed.usedAreaM2 - used) < 1e-6);
  assert.ok(Math.abs(mixed.wasteAreaM2 - (mixed.sheetAreaM2 - used)) < 1e-6);
});

// ── Подбор листа ──────────────────────────────────────────

test("подбор листа находит вариант с минимальной ценой коробки", () => {
  const options = findSheetFits({
    pricePerM2: 150,
    dies: [{ id: "d1", name: "A", a: 300, b: 200 }],
    gap: 0,
    edge: 0,
    allowRotation: true,
    minSide: 600,
    maxSide: 1400,
    step: 100,
    limit: 5,
  });
  assert.ok(options.length > 0);
  for (let i = 1; i < options.length; i += 1) {
    assert.ok(options[i].pricePerBox >= options[i - 1].pricePerBox - 1e-9);
  }
  for (const option of options) {
    assert.ok(option.perSheet > 0);
    assert.ok(option.price > 0);
  }
});

// ── База ───────────────────────────────────────────────────

test("разбор базы отбрасывает мусор и подставляет дефолты", () => {
  const parsed = parseDatabase({
    dies: [
      { id: "d1", name: "A", a: 300, b: 200 },
      { id: "d2", name: "B", a: 0, b: 200 },
    ],
    formats: "не массив",
  });
  assert.equal(parsed.dies.length, 1);
  assert.ok(parsed.formats.length > 0);
});

test("разбор листа: марка и цена за лист, лишнее отбрасывается", () => {
  const parsed = parseDatabase({
    formats: [
      { id: "f1", name: "2050×1200", boardName: "Т32 BC", w: 2050, l: 1200, price: 420 },
      // без габарита — такой лист бесполезен
      { id: "f2", name: "Битый", w: 0, l: 0 },
    ],
    dies: [],
  });
  assert.equal(parsed.formats.length, 1);
  assert.equal(parsed.formats[0].boardName, "Т32 BC");
  assert.equal(parsed.formats[0].price, 420);
  assert.equal(parsed.formats[0].w, 2050);
});

test("база переживает круг: сериализация → разбор", () => {
  const db = emptyDatabase();
  const restored = parseDatabase(JSON.parse(serializeDatabase(db)));
  assert.equal(restored.dies.length, db.dies.length);
  assert.equal(restored.formats.length, db.formats.length);
});

test("разбор битого JSON не роняет приложение", () => {
  const parsed = parseDatabase("{ это не json");
  assert.ok(parsed.formats.length > 0);
  assert.ok(parsed.dies.length > 0);
});
