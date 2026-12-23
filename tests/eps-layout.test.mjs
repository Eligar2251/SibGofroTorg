// =========================================================
// FILE: tests/eps-layout.test.mjs
// Раскладка из EPS: слои Illustrator, зазор, прилипание, сетка.
// Запуск: npm run test:eps-layout
// =========================================================

import assert from "node:assert/strict";
import test from "node:test";
import { guessLayers, readEpsLayers } from "../src/lib/eps-layout/layers.ts";
import {
  arrange,
  bestGrid,
  buildBlank,
  findCollisions,
  freeSpot,
  isOnSheet,
  layoutToSvg,
  snapPiece,
} from "../src/lib/eps-layout/layout.ts";
import { ADMIN_NAV_CATALOG, ADMIN_NAV_DEFAULT_GROUP } from "../src/lib/admin-nav.ts";
import { canAccessAdminPage } from "../src/lib/admin-rbac.ts";

const PT = 72 / 25.4;
const pt = (...values) => values.map((v) => (v * PT).toFixed(5)).join(" ");
const bytes = (text) => new TextEncoder().encode(text);

const layer = (name, body) => `%AI5_BeginLayer\r1 1 1 1 0 0 1 0 0 0 Lb\r(${name}) Ln\r${body}\rLB\r%AI5_EndLayer--\r`;
const file = (...layers) =>
  `%!PS-Adobe-3.0 EPSF-3.0\r%%BoundingBox: 0 0 900 900\r%%BeginProlog\r\t(%AI5_BeginLayer) 1 (%AI5_EndLayer--) discard\r%%EndProlog\r%%EndSetup\r${layers.join("")}%%Trailer\r%%EOF`;
const polygon = (points, end = "s") =>
  points.map(([x, y], i) => `${pt(x, y)} ${i ? "L" : "m"}`).join("\r") + `\r${end}`;

const frame = polygon([[0, 0], [300, 0], [300, 300], [0, 300]]);
const rect = polygon([[50, 50], [150, 50], [150, 110], [50, 110]]);
const blankOf = (body) => buildBlank(readEpsLayers(bytes(file(layer("R", body))))[0]);
const piece = (id, x, y, rotation = 0) => ({ id, x, y, rotation });

test("слои R, B и RAM: размер по резу, рамка не участвует", () => {
  const layers = readEpsLayers(
    bytes(file(layer("RAM", frame), layer("B", `${pt(100, 50)} m ${pt(100, 110)} L S`), layer("R", rect))),
  );
  assert.deepEqual(layers.map((l) => l.name), ["RAM", "B", "R"]);
  assert.deepEqual(guessLayers(layers), { cut: "R", crease: "B" });
  const blank = buildBlank(layers[2]);
  assert.deepEqual([blank.w, blank.h], [100, 60]);
  assert.deepEqual([blank.shapes[90].w, blank.shapes[90].h], [60, 100]);
});

test("строчная l — абсолютная линия, кривые C, V, Y не теряются", () => {
  // Прямоугольник 100×60 с кривыми, выпуклыми вправо, вверх и влево.
  const blank = blankOf(
    [
      `${pt(50, 50)} m ${pt(150, 50)} l`,
      `${pt(170, 50, 170, 110, 150, 110)} C`, // вправо на 15
      `${pt(100, 150, 50, 110)} V`, // вверх на 40·4/9
      `${pt(30, 80, 50, 50)} Y`, // влево на 20·4/9
      "s",
    ].join("\r"),
  );
  assert.ok(Math.abs(blank.w - (100 + 15 + 80 / 9)) < 0.01, String(blank.w));
  assert.ok(Math.abs(blank.h - (60 + 160 / 9)) < 0.01, String(blank.h));
});

test("направляющие Illustrator не увеличивают заготовку", () => {
  const guide = `${pt(80, -900)} m\r${pt(80, 2000)} L\r(N) *\r`;
  const blank = blankOf(guide + rect);
  assert.deepEqual([blank.w, blank.h], [100, 60]);
});

test("невидимые контуры не считаются, русское имя слоя читается", () => {
  const text = file(layer("Рез", `${frame.slice(0, -1)}n\r${rect}`));
  assert.equal(readEpsLayers(bytes(text))[0].lines.length, 1);
  // Тот же файл в кодировке Windows.
  const windows = Uint8Array.from(text, (c) => {
    const code = c.charCodeAt(0);
    return code < 128 ? code : code - 0x410 + 0xc0;
  });
  const [only] = readEpsLayers(windows);
  assert.equal(only.name, "Рез");
  assert.equal(guessLayers([only]).cut, "Рез");
});

test("файл без слоёв: рез и биговку находит общий читатель EPS", () => {
  const body = `%!PS-Adobe-3.0 EPSF-3.0\n%%EndSetup\n0.5 0.5 scale
    1 0 0 setrgbcolor newpath ${pt(0, 0)} moveto ${pt(200, 0)} lineto ${pt(200, 120)} lineto ${pt(0, 120)} lineto closepath stroke
    0 0 1 setrgbcolor newpath ${pt(100, 0)} moveto ${pt(100, 120)} lineto stroke`;
  const layers = readEpsLayers(bytes(body));
  assert.deepEqual(guessLayers(layers), { cut: "Рез", crease: "Биговка" });
  assert.deepEqual([buildBlank(layers[0]).w, buildBlank(layers[0]).h], [100, 60]);
});

test("посторонний файл и пустой слой: понятная ошибка", () => {
  assert.throws(() => readEpsLayers(bytes("GIF89a")), /Это не EPS/);
  assert.throws(() => blankOf(`${pt(0, 0)} m ${pt(50, 0)} L S`), /нет контура/);
});

test("зазор: ближе заданного — ошибка, ровно на зазоре — годится", () => {
  const blank = blankOf(rect);
  const hit = (x, y, gap, rotation) =>
    findCollisions([piece("a", 0, 0), piece("b", x, y, rotation)], blank, gap).size;
  assert.equal(hit(105, 0, 5), 0);
  assert.equal(hit(104, 0, 5), 2);
  assert.equal(hit(65, 65, 5, 90), 0);
  assert.equal(hit(100, 0, 0), 0, "вплотную без зазора можно");
});

test("без зазора видно и наложение вдоль общей линии, и полное совпадение", () => {
  const blank = blankOf(rect);
  const hit = (x, y) => findCollisions([piece("a", 0, 0), piece("b", x, y)], blank, 0).size;
  assert.equal(hit(10, 0), 2);
  assert.equal(hit(0, 0), 2);
  assert.equal(hit(50, 30), 2);
});

test("фигурные заготовки вкладываются друг в друга", () => {
  // Уголок: габариты пересекаются, линии реза — нет.
  const corner = blankOf(polygon([[0, 0], [100, 0], [100, 30], [30, 30], [30, 100], [0, 100]]));
  const pair = [piece("a", 0, 0), piece("b", -35, -35, 180)];
  assert.equal(findCollisions(pair, corner, 5).size, 0);
  assert.equal(findCollisions([pair[0], { ...pair[1], x: -37 }], corner, 5).size, 2);
});

test("прилипание ставит ровно на зазор и не тянет издалека", () => {
  const blank = blankOf(rect);
  const near = piece("b", 112, 0);
  const snapped = snapPiece(near, [piece("a", 0, 0), near], blank, 5);
  assert.ok(Math.abs(snapped.x - 105) < 1e-6 && Math.abs(snapped.y) < 1e-6);
  const far = piece("b", 160, 0);
  assert.equal(snapPiece(far, [piece("a", 0, 0), far], blank, 5), far);
});

test("сетка: столько же, сколько обещано, и все на листе", () => {
  const blank = blankOf(rect);
  // Две по 100 и зазор 5 занимают лист 205 целиком: отступа от края нет.
  for (const sheet of [{ w: 205, h: 125, gap: 5 }, { w: 1000, h: 700, gap: 5 }, { w: 130, h: 210, gap: 0 }]) {
    const { cols, rows } = bestGrid(blank, sheet);
    const count = cols * rows;
    const placed = arrange(Array.from({ length: count }, (_, i) => piece(String(i), 0, 0)), blank, sheet);
    assert.ok(placed.every((p) => isOnSheet(p, blank, sheet)));
    assert.equal(findCollisions(placed, blank, sheet.gap).size, 0);

    // Копии по одной заполняют лист не хуже сетки.
    const added = [];
    for (;;) {
      const spot = freeSpot(added, blank, sheet);
      if (!spot) break;
      added.push({ id: String(added.length), ...spot });
    }
    assert.ok(added.length >= count, `${added.length} < ${count}`);
    assert.equal(findCollisions(added, blank, sheet.gap).size, 0);
  }
  const extra = arrange([piece("a", 0, 0), piece("b", 0, 0)], blank, { w: 110, h: 65, gap: 5 });
  assert.equal(isOnSheet(extra[1], blank, { w: 110, h: 65, gap: 5 }), false, "лишняя — под листом");
});

test("SVG в натуральную величину", () => {
  const blank = blankOf(rect);
  const svg = layoutToSvg([piece("a", 5, 5, 90)], blank, ["M0 0L10 0"], { w: 300, h: 200, gap: 5 });
  assert.match(svg, /width="300mm" height="200mm" viewBox="0 0 300 200"/);
  assert.match(svg, /translate\(5 5\).*rotate\(90\)/);
  assert.equal(svg.match(/<path/g).length, 2);
});

test("вкладка в «Инструментах», макулатурщику закрыта", () => {
  assert.equal(ADMIN_NAV_CATALOG.find((i) => i.id === "eps-layout")?.suffix, "/eps-layout");
  assert.equal(ADMIN_NAV_DEFAULT_GROUP["eps-layout"], "g_tools");
  assert.equal(canAccessAdminPage("manager", "/secret/eps-layout", "secret"), true);
  assert.equal(canAccessAdminPage("wastepaper", "/secret/eps-layout", "secret"), false);
});
