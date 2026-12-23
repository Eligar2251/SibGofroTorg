// =========================================================
// FILE: tests/sheet-manual-layout.test.mjs
// Поворот и перенос заготовок на листе.
// Запуск: npm run test:sheet-layout
// =========================================================

import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_BLANKS_ON_SHEET,
  isOutsideSheet,
  layoutForCount,
  moveBlank,
  parseSheetCount,
  resizeBlanks,
  rotateBlank,
  touchesSheet,
  usableBlanks,
  withUnplaced,
} from "../src/lib/sheet-manual-layout.ts";
import { mixCoverage, nestExactCounts } from "../src/lib/carton-calc/nesting.ts";
import { packOnce } from "../src/lib/die-calc/nesting.ts";

const blank = (x, y, w, h) => ({ x, y, w, h, rot: false });

test("поворот меняет стороны местами и обратим", () => {
  const start = blank(10, 20, 900, 300);
  const turned = rotateBlank(start);
  assert.deepEqual(turned, { x: 10, y: 20, w: 300, h: 900, rot: true });
  assert.deepEqual(rotateBlank(turned), start);
});

test("поворот разрешён, даже если заготовка выходит за лист", () => {
  const turned = rotateBlank(blank(0, 0, 900, 300));
  assert.equal(turned.h, 900);
  assert.equal(isOutsideSheet(turned, 1000, 500), true);
  assert.deepEqual(usableBlanks([turned], 1000, 500), [false]);
});

test("наложенная заготовка не считается, стык встык — считается", () => {
  const list = [blank(0, 0, 100, 100), blank(50, 0, 100, 100), blank(100, 0, 100, 100)];
  assert.deepEqual(usableBlanks(list, 500, 500), [true, false, true]);
});

test("перенос прилипает к краю и соседу, за край выйти можно", () => {
  const sheet = { w: 1000, h: 1000, gap: 5, edge: 10 };
  const list = [blank(10, 10, 200, 200), blank(500, 500, 100, 100)];
  assert.deepEqual(
    [moveBlank(list, 1, { x: 219, y: 6 }, sheet)[1]].map((b) => [b.x, b.y]),
    [[215, 10]],
  );
  const out = moveBlank(list, 1, { x: 950, y: 500 }, sheet)[1];
  assert.equal(out.x, 950);
  assert.equal(isOutsideSheet(out, 1000, 1000), true);
});

test("непоместившаяся форма всё равно видна на схеме", () => {
  const all = withUnplaced([blank(0, 0, 400, 300)], [blank(0, 0, 900, 700)], { w: 1000, h: 800, gap: 5, edge: 0 });
  assert.equal(all.length, 2);
  assert.equal(all[1].x, 1005, "рядом с листом, а не на нём");
});

test("листы на заказ считаются по самой требовательной форме", () => {
  assert.deepEqual(mixCoverage({ a: 100, b: 30 }, { a: 4, b: 1 }), {
    sheets: 30,
    produced: 150,
    coversDemand: true,
  });
  assert.equal(mixCoverage({ a: 100, b: 30 }, { a: 4 }).coversDemand, false);
});

/* ── сколько коробок на листе, решает человек ────────────────── */

const SHEET = { w: 1200, h: 800, gap: 4, edge: 12 };
const packDie = (w, h) => (s) =>
  packOnce({ w, h, areaMm2: w * h }, SHEET.w, SHEET.h, {
    edgeMargin: s.edge, gapX: s.gap, gapY: s.gap, allowRotate: true, trimWaste: false,
  }).placements;
const forCount = (count, w = 513, h = 400) =>
  layoutForCount({ count, sheet: SHEET, blank: blank(0, 0, w, h), canTurn: true, pack: packDie(w, h) });
const clean = (list) => usableBlanks(list, SHEET.w, SHEET.h).filter(Boolean).length;

test("на листе ровно столько коробок, сколько задали", () => {
  for (const count of [1, 2, 3, 4, 5, 9, 40, MAX_BLANKS_ON_SHEET]) {
    assert.equal(forCount(count).blanks.length, count);
  }
});

test("заготовка 513×400 на листе 1200×800: с отступами 2, встык ложатся 4", () => {
  assert.equal(packDie(513, 400)(SHEET).length, 2);
  assert.equal(forCount(2).relaxed, false);
  const four = forCount(4);
  assert.equal(four.relaxed, true);
  assert.equal(clean(four.blanks), 4);
});

test("лишние коробки не пропадают, а выступают за лист", () => {
  const six = forCount(6).blanks;
  assert.equal(six.length, 6);
  assert.ok(clean(six) < 6);
});

test("число меняется, а разложенное руками остаётся на месте", () => {
  const mine = [blank(12, 12, 400, 300), blank(700, 400, 400, 300)];
  const resize = (blanks, count) =>
    resizeBlanks({ blanks, isOwn: () => true, count, blank: blank(0, 0, 400, 300), canTurn: true, sheet: SHEET });
  const more = resize(mine, 4);
  assert.deepEqual(more.slice(0, 2), mine);
  assert.equal(clean(more), 4, "для новых нашлось свободное место");
  assert.deepEqual(resize(more, 2), mine);

  const crowded = resize(mine, 30);
  assert.equal(crowded.length, 30);
  assert.ok(crowded.some((b) => !touchesSheet(b, SHEET.w, SHEET.h)), "кому нет места — рядом с листом");
});

test("меняем число одной формы — чужие заготовки не трогаем", () => {
  const list = [{ ...blank(0, 0, 100, 100), id: "a" }, { ...blank(200, 0, 100, 100), id: "b" }];
  const next = resizeBlanks({
    blanks: list, isOwn: (b) => b.id === "a", count: 3,
    blank: { ...blank(0, 0, 100, 100), id: "a" }, canTurn: true, sheet: SHEET,
  });
  assert.equal(next.filter((b) => b.id === "a").length, 3);
  assert.deepEqual(next.filter((b) => b.id === "b"), [list[1]]);
});

test("несколько форм: у каждой ровно заданное число коробок", () => {
  const dies = [
    { id: "a", name: "A", a: 600, b: 400, qty: 2 },
    { id: "b", name: "Б", a: 200, b: 200, qty: 7 },
    { id: "c", name: "Больше листа", a: 1500, b: 900, qty: 1 },
  ];
  const { blanks } = nestExactCounts({ sheetW: 1200, sheetL: 800, gap: 4, edge: 12, dies });
  for (const die of dies) {
    assert.equal(blanks.filter((b) => b.dieId === die.id).length, die.qty, die.name);
  }
});

test("поле числа коробок: пусто и мусор — считает программа", () => {
  assert.equal(parseSheetCount("6"), 6);
  for (const value of ["", " ", "0", "-3", "abc"]) assert.equal(parseSheetCount(value), null);
  assert.equal(parseSheetCount("99999"), MAX_BLANKS_ON_SHEET);
});
