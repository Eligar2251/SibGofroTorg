// =========================================================
// FILE: tests/eps-layout.test.mjs
// Раскладка из EPS: слои Illustrator, зазор, край листа, авторазмещение.
// Запуск: npm run test:eps-layout
// =========================================================

import assert from "node:assert/strict";
import test from "node:test";
import { readEpsFile } from "../src/lib/eps-die/read-file.ts";
import {
  buildBlank,
  dragPiece,
  findCollisions,
  isOnSheet,
  keepOnSheet,
  layoutToSvg,
  settlePiece,
} from "../src/lib/eps-layout/layout.ts";
import { addToSheet, nest } from "../src/lib/eps-layout/nest.ts";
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
const read = (...layers) => readEpsFile(bytes(file(...layers)));
const blankOf = (body) => buildBlank(read(layer("R", body)).drawing);
const mapOf = (blanks) => new Map(Object.entries(blanks));
const piece = (id, x, y, rotation = 0, blankId = "box") => ({ id, blankId, x, y, rotation });
const box = blankOf(rect);
const only = mapOf({ box });

test("слои R, B и RAM: размер по резу, рамка не участвует", () => {
  const { drawing } = read(
    layer("RAM", frame),
    layer("B", `${pt(100, 50)} m ${pt(100, 110)} L S`),
    layer("R", rect),
  );
  const roles = Object.fromEntries(drawing.styles.map((style) => [style.spot, style.role]));
  assert.deepEqual(roles, { RAM: "skip", B: "crease", R: "cut" });
  const blank = buildBlank(drawing);
  assert.deepEqual([blank.w, blank.h], [100, 60]);
  assert.equal(blank.crease.length, 1);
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
  const blank = blankOf(`${pt(80, -900)} m\r${pt(80, 2000)} L\r(N) *\r${rect}`);
  assert.deepEqual([blank.w, blank.h], [100, 60]);
});

test("невидимые контуры не считаются, русское имя слоя читается", () => {
  const text = file(layer("Рез", `${frame.slice(0, -1)}n\r${rect}`));
  assert.equal(readEpsFile(bytes(text)).drawing.lines.length, 1);
  // Тот же файл в кодировке Windows.
  const windows = Uint8Array.from(text, (c) => {
    const code = c.charCodeAt(0);
    return code < 128 ? code : code - 0x410 + 0xc0;
  });
  const [style] = readEpsFile(windows).drawing.styles;
  assert.deepEqual([style.spot, style.role], ["Рез", "cut"]);
});

test("файл без слоёв: рез и биговку находит общий читатель EPS", () => {
  const body = `%!PS-Adobe-3.0 EPSF-3.0\n%%EndSetup\n0.5 0.5 scale
    1 0 0 setrgbcolor newpath ${pt(0, 0)} moveto ${pt(200, 0)} lineto ${pt(200, 120)} lineto ${pt(0, 120)} lineto closepath stroke
    0 0 1 setrgbcolor newpath ${pt(100, 0)} moveto ${pt(100, 120)} lineto stroke`;
  const blank = buildBlank(readEpsFile(bytes(body)).drawing);
  assert.deepEqual([blank.w, blank.h, blank.crease.length], [100, 60, 1]);
});

test("посторонний файл и рез без контура: понятная ошибка", () => {
  assert.throws(() => readEpsFile(bytes("GIF89a")), /Это не EPS/);
  assert.throws(() => blankOf(`${pt(0, 0)} m ${pt(50, 0)} L S`), /нет контура/);
});

test("зазор: ближе заданного — ошибка, ровно на зазоре — годится", () => {
  const hit = (x, y, gap, rotation) =>
    findCollisions([piece("a", 0, 0), piece("b", x, y, rotation)], only, gap).size;
  assert.equal(hit(105, 0, 5), 0);
  assert.equal(hit(104, 0, 5), 2);
  assert.equal(hit(65, 65, 5, 90), 0);
  assert.equal(hit(100, 0, 0), 0, "вплотную без зазора можно");
  assert.equal(hit(10, 0, 0), 2, "наложились вдоль общей линии");
  assert.equal(hit(0, 0, 0), 2, "полное совпадение");
  assert.equal(hit(50, 30, 0), 2);
});

test("край листа: дальше отступа не выйти, рядом с ним — прилипает", () => {
  const sheet = { w: 400, h: 300, gap: 5, edge: 12 };
  const at = (x, y, rotation) => {
    const p = dragPiece(piece("a", x, y, rotation), only, sheet);
    assert.ok(isOnSheet(p, only, sheet));
    return [p.x, p.y];
  };
  assert.deepEqual(at(-500, -500), [12, 12]);
  assert.deepEqual(at(900, 900), [288, 228]);
  assert.deepEqual(at(900, 900, 90), [328, 188]);
  assert.deepEqual(at(18, 222), [12, 228], "ближе 10 мм — прилипает");
  assert.deepEqual(at(60, 100), [60, 100], "в середине листа не дёргается");
  // Стрелками можно встать и рядом с отступом, но не за него.
  assert.equal(keepOnSheet(piece("a", 13, 50), only, sheet).x, 13);
  assert.equal(keepOnSheet(piece("a", 11, 50), only, sheet).x, 12);

  const small = { w: 90, h: 300, gap: 5, edge: 12 };
  const big = dragPiece(piece("a", 40, 50), only, small);
  assert.equal(big.x, -5, "больше листа — посередине");
  assert.equal(isOnSheet(big, only, small), false);
});

test("отпустили рядом с соседями — встала ровно на зазор с двух сторон", () => {
  const sheet = { w: 400, h: 300, gap: 5, edge: 5 };
  const others = [piece("a", 5, 5), piece("c", 110, 70)];
  const near = piece("b", 114, 3);
  const settled = settlePiece(near, [...others, near], only, sheet);
  assert.ok(Math.abs(settled.x - 110) < 1e-6 && Math.abs(settled.y - 5) < 1e-6);
  const far = piece("b", 200, 180);
  assert.deepEqual(settlePiece(far, [others[0], far], only, sheet), far);
});

// ─── Авторазмещение ────────────────────────────────────────

const corner = blankOf(
  polygon([[0, 0], [100, 0], [100, 30], [30, 30], [30, 100], [0, 100]]),
);
const tee = blankOf(
  polygon([[0, 0], [120, 0], [120, 30], [80, 30], [80, 110], [40, 110], [40, 30], [0, 30]]),
);
const several = mapOf({ box, corner, tee });
const ids = (spots) => spots.map((spot, i) => ({ ...spot, id: String(i) }));
const countOf = (spots, id) => spots.filter((s) => s.blankId === id).length;

function good(spots, blanks, sheet) {
  const pieces = ids(spots);
  assert.ok(pieces.every((p) => isOnSheet(p, blanks, sheet)), "все на листе и не ближе отступа");
  assert.equal(findCollisions(pieces, blanks, sheet.gap).size, 0, "зазоры выдержаны");
}

test("авторазмещение: несколько разных образцов на одном листе", async () => {
  const sheet = { w: 400, h: 300, gap: 5, edge: 10 };
  const { spots, missing } = await nest(
    [
      { blankId: "box", count: 3 },
      { blankId: "corner", count: 3 },
      { blankId: "tee", count: 2 },
    ],
    several,
    sheet,
    { budgetMs: 3000 },
  );
  good(spots, several, sheet);
  assert.equal(missing.size, 0);
  assert.deepEqual(["box", "corner", "tee"].map((id) => countOf(spots, id)), [3, 3, 2]);
});

test("авторазмещение: фигурные вкладываются, по габаритам столько не войдёт", async () => {
  // Габарит уголка 100×100: на лист 150×150 по габаритам входит один.
  const sheet = { w: 150, h: 150, gap: 5, edge: 5 };
  const { spots } = await nest([{ blankId: "corner", count: 2 }], several, sheet, { budgetMs: 2000 });
  good(spots, several, sheet);
  assert.equal(spots.length, 2);
});

test("авторазмещение: лист впритык, лишнее и слишком большое — в остатке", async () => {
  // Две по 100, зазор 5 и отступы по 10 занимают 225 целиком.
  const tight = { w: 225, h: 145, gap: 5, edge: 10 };
  const { spots, missing } = await nest([{ blankId: "box", count: 6 }], only, tight, { budgetMs: 500 });
  good(spots, only, tight);
  assert.deepEqual([spots.length, missing.get("box")], [4, 2]);

  const tiny = { w: 50, h: 50, gap: 5, edge: 5 };
  const none = await nest([{ blankId: "box", count: 1 }], only, tiny, { budgetMs: 200 });
  assert.deepEqual([none.spots.length, none.missing.get("box")], [0, 1]);
});

test("авторазмещение: «сколько войдёт» не вытесняет остальные", async () => {
  const sheet = { w: 400, h: 300, gap: 5, edge: 5 };
  const { spots, missing } = await nest(
    [{ blankId: "box", count: 1, fill: true }, { blankId: "tee", count: 2 }],
    several,
    sheet,
    { budgetMs: 1500 },
  );
  good(spots, several, sheet);
  assert.equal(missing.size, 0);
  assert.equal(countOf(spots, "tee"), 2);
  assert.ok(countOf(spots, "box") >= 8, String(countOf(spots, "box")));
});

test("подбор можно бросить, добавление не двигает лежащие", async () => {
  const sheet = { w: 400, h: 300, gap: 5, edge: 5 };
  const items = [{ blankId: "box", count: 3 }];
  assert.equal(await nest(items, only, sheet, { isCancelled: () => true }), null);

  const lying = [piece("a", 150, 120)];
  const added = addToSheet(lying, "box", 3, only, sheet);
  assert.equal(added.length, 3);
  good([...lying, ...added], only, sheet);
});

test("SVG в натуральную величину, биговка по желанию", () => {
  const { drawing } = read(layer("B", `${pt(100, 50)} m ${pt(100, 110)} L S`), layer("R", rect));
  const blanks = mapOf({ box: buildBlank(drawing) });
  const sheet = { w: 300, h: 200, gap: 5, edge: 5 };
  const svg = layoutToSvg([piece("a", 5, 5, 90)], blanks, sheet);
  assert.match(svg, /width="300mm" height="200mm" viewBox="0 0 300 200"/);
  assert.match(svg, /translate\(5 5\).*rotate\(90\)/);
  assert.equal(svg.match(/<path/g).length, 2);
  assert.equal(layoutToSvg([piece("a", 5, 5)], blanks, sheet, false).match(/<path/g).length, 1);
});

test("вкладка в «Инструментах», макулатурщику закрыта", () => {
  assert.equal(ADMIN_NAV_CATALOG.find((i) => i.id === "eps-layout")?.suffix, "/eps-layout");
  assert.equal(ADMIN_NAV_DEFAULT_GROUP["eps-layout"], "g_tools");
  assert.equal(canAccessAdminPage("manager", "/secret/eps-layout", "secret"), true);
  assert.equal(canAccessAdminPage("wastepaper", "/secret/eps-layout", "secret"), false);
});
