// =========================================================
// FILE: tests/sheet-manual-layout.test.mjs
// Поворот и перенос заготовок на листе.
// Запуск: npm run test:sheet-layout
// =========================================================

import assert from "node:assert/strict";
import test from "node:test";

import {
  isOutsideSheet,
  moveBlank,
  rotateBlank,
  usableBlanks,
  withUnplaced,
} from "../src/lib/sheet-manual-layout.ts";
import { mixCoverage } from "../src/lib/carton-calc/nesting.ts";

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
  const all = withUnplaced([blank(0, 0, 400, 300)], [blank(0, 0, 900, 700)], { gap: 5, edge: 0 });
  assert.equal(all.length, 2);
  assert.equal(all[1].x, 405);
});

test("листы на заказ считаются по самой требовательной форме", () => {
  assert.deepEqual(mixCoverage({ a: 100, b: 30 }, { a: 4, b: 1 }), {
    sheets: 30,
    produced: 150,
    coversDemand: true,
  });
  assert.equal(mixCoverage({ a: 100, b: 30 }, { a: 4 }).coversDemand, false);
});
