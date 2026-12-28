// =========================================================
// FILE: tests/eps-die.test.mjs
// Чтение развёртки из EPS: размеры в миллиметрах, рез и биговка.
// Запуск: npm run test:eps-die
// =========================================================

import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { parseDieDrawing, readEpsDie, scaleDrawing } from "../src/lib/eps-die/die.ts";
import { flattenLine, measureDie } from "../src/lib/eps-die/die-geometry.ts";
import { ADMIN_NAV_CATALOG, ADMIN_NAV_DEFAULT_GROUP } from "../src/lib/admin-nav.ts";
import { canAccessAdminApi, canAccessAdminPage } from "../src/lib/admin-rbac.ts";

const PT = 72 / 25.4;
const bytes = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const at = ([x, y]) => `${((x + 20) * PT).toFixed(5)} ${((400 - y) * PT).toFixed(5)}`;

// Четырёхклапанный короб 300×200×150: клапан 35, панели 300/200/300/198.
const X = [35, 335, 535, 835, 1033];
const contour = [[0, 110], [35, 100], [35, 0]];
for (const x of X.slice(1, 4)) contour.push([x - 3, 0], [x - 3, 100], [x + 3, 100], [x + 3, 0]);
contour.push([1033, 0], [1033, 350]);
for (const x of X.slice(1, 4).reverse()) contour.push([x + 3, 350], [x + 3, 250], [x - 3, 250], [x - 3, 350]);
contour.push([35, 350], [35, 250], [0, 240]);
const creases = [
  ...X.slice(0, 4).map((x) => [[x, 100], [x, 250]]),
  [[35, 100], [1033, 100]],
  [[35, 250], [1033, 250]],
];
const sides = contour.map((p, i) => [p, contour[(i + 1) % contour.length]]);

/** EPS старого Illustrator: команды m/L/S без пролога, каждая линия отдельно. */
function illustrator(lines, colour = "0 0 0 1 K") {
  return [
    "%!PS-Adobe-3.0 EPSF-3.0", "%%BoundingBox: 0 0 3100 1200", "%%EndProlog",
    "0 A 0 R", colour, "0 i 0 J 0 j 0.5 w 4 M []0 d",
    ...lines.flatMap(([a, b]) => [`${at(a)} m`, `${at(b)} L`, "S"]),
    "%%Trailer", "%%EOF",
  ].join("\r");
}

/** EPS со своими короткими командами в прологе, как у CorelDRAW. */
function withProlog(body) {
  return `%!PS-Adobe-3.0 EPSF-3.0
%%BoundingBox: 0 0 3100 1200
%%BeginProlog
/Dict 40 dict def Dict begin
/bd{bind def}bind def /ld{load def}bd
/M/moveto ld /L/lineto ld /C/curveto ld /Z/closepath ld
/w{setlinewidth}bd
/K{setcmykcolor}bd
/ink{/Ink exch def 4 array astore /Alt exch def
  [/Separation Ink /DeviceCMYK {pop Alt aload pop}] setcolorspace 1 setcolor}bd
/S/stroke ld end
%%EndProlog
Dict begin
${body}
end
%%EOF`;
}
const path = (points, close = true) =>
  points.map((p, i) => `${at(p)} ${i ? "L" : "M"}`).join("\n") + (close ? " Z S\n" : " S\n");

function open(text) {
  const { drawing, notes } = readEpsDie(typeof text === "string" ? bytes(text) : text);
  return { drawing, notes, die: measureDie(drawing) };
}

function assertBox(die) {
  assert.equal(die.blanks.length, 1);
  const [blank] = die.blanks;
  assert.deepEqual([blank.w, blank.h], [1033, 350]);
  assert.deepEqual(blank.across, [35, 335, 535, 835]);
  assert.deepEqual(blank.down, [100, 250]);
  return blank;
}

test("Illustrator: весь штанц одним цветом — размер точный, биговка найдена", () => {
  const { die, notes } = open(illustrator([...sides, ...creases]));
  const blank = assertBox(die);
  assert.equal(blank.area, 350600);
  assert.ok(notes.some((n) => /одного цвета/.test(n)));
});

test("свои команды в прологе и названия красок CutContour / Crease", () => {
  const { die, drawing } = open(
    withProlog(
      "0.5 w 0 1 0 0 /CutContour ink\n" +
        path(contour) +
        "1 0 0 0 /Crease ink\n" +
        creases.map((c) => path(c, false)).join(""),
    ),
  );
  assertBox(die);
  assert.deepEqual(
    drawing.styles.map((s) => [s.spot, s.role]),
    [["CutContour", "cut"], ["Crease", "crease"]],
  );
});

test("скруглённое окно вычитается, размерные линии другого цвета не мешают", () => {
  // Окно 80×25 со скруглением 12,5: площадь 55·25 + π·12,5².
  const k = 0.5522847 * 12.5;
  const [x, y] = [150, 160];
  const curve = (a, b, c) => `${at(a)} ${at(b)} ${at(c)} C`;
  const hole = [
    `${at([x + 12.5, y])} M ${at([x + 67.5, y])} L`,
    curve([x + 67.5 + k, y], [x + 80, y + 12.5 - k], [x + 80, y + 12.5]),
    curve([x + 80, y + 12.5 + k], [x + 67.5 + k, y + 25], [x + 67.5, y + 25]),
    `${at([x + 12.5, y + 25])} L`,
    curve([x + 12.5 - k, y + 25], [x, y + 12.5 + k], [x, y + 12.5]),
    curve([x, y + 12.5 - k], [x + 12.5 - k, y], [x + 12.5, y]),
    "Z S",
  ].join("\n");
  const { die } = open(
    withProlog(
      `0.5 w 0 1 1 0 K ${path(contour)} ${hole}
       1 0 0 0 K ${creases.map((c) => path(c, false)).join("")}
       0 0 0 1 K ${path([[0, -20], [1033, -20]], false)} ${path([[0, -30], [0, -12]], false)}`,
    ),
  );
  const blank = assertBox(die);
  assert.equal(blank.holes, 1);
  assert.ok(Math.abs(blank.area - (350600 - 55 * 25 - Math.PI * 12.5 ** 2)) < 2, String(blank.area));
});

test("рамка листа вокруг развёртки в размер не входит", () => {
  const frame = [[-15, -15], [1050, -15], [1050, 365], [-15, 365]];
  const { die } = open(
    withProlog(
      `0.5 w 0 1 1 0 K ${path(frame)} ${path(contour)}
       1 0 0 0 K ${creases.map((c) => path(c, false)).join("")}`,
    ),
  );
  assertBox(die);
  assert.ok(die.notes.some((n) => /Рамка 1065×380 мм/.test(n)));
});

test("маленький разрыв контура закрывается, большой — нет", () => {
  const gapped = (gap) => {
    const box = [[0, 0], [200, 0], [200, 100], [0, 100]];
    return open(illustrator([[box[0], box[1]], [box[1], box[2]], [box[2], box[3]], [box[3], [0, gap]]])).die;
  };
  const small = gapped(1);
  assert.equal(small.blanks[0].area, 20000);
  assert.ok(small.notes.some((n) => /разрывы: 1, самый большой 1 мм/.test(n)));
  const big = gapped(10);
  assert.deepEqual([big.blanks[0].w, big.blanks[0].h, big.blanks[0].area], [200, 100, 0]);
  assert.ok(big.notes.some((n) => /не замкнут/.test(n)));
});

test("крайние точки дуги входят в габарит", () => {
  const { die } = open(
    withProlog("0.5 w 0 1 1 0 K 300 300 141.7322835 0 360 arc closepath S"),
  );
  assert.deepEqual([die.blanks[0].w, die.blanks[0].h], [100, 100]);
});

test("файл Windows с картинкой предпросмотра", () => {
  const program = bytes(illustrator([...sides, ...creases]));
  const file = new Uint8Array(30 + program.length + 50).fill(65);
  file.set([0xc5, 0xd0, 0xd3, 0xc6]);
  const view = new DataView(file.buffer);
  view.setUint32(4, 30, true);
  view.setUint32(8, program.length, true);
  file.set(program, 30);
  assertBox(open(file).die);
});

test("масштаб: чертёж 1:2 пересчитывается в натуральный размер", () => {
  const { drawing } = open(illustrator([...sides, ...creases]).replace("%%EndProlog", "%%EndProlog\r0.5 0.5 scale"));
  const half = measureDie(drawing);
  assert.equal(half.blanks[0].w, 516.5);
  assertBox(measureDie(scaleDrawing(drawing, 1033 / half.blanks[0].w)));
});

test("понятные отказы: PDF, картинка, посторонний файл", () => {
  assert.throws(() => open("%PDF-1.5\n1 0 obj"), /PDF, а не EPS/);
  assert.throws(() => open("GIF89a......"), /Это не EPS/);
  assert.throws(() => open("%!PS-Adobe-3.0 EPSF-3.0\n%%EOF"), /нет линий/);
});

test("бесконечная программа не вешает вкладку", { timeout: 60_000 }, () => {
  assert.throws(() => open("%!PS-Adobe-3.0 EPSF-3.0\n{ 1 pop } loop"), /слишком сложный/);
});

test("проверка чертежа: чужие данные в путь не проходят", () => {
  const { drawing } = open(illustrator(sides));
  assert.deepEqual(parseDieDrawing(JSON.parse(JSON.stringify(drawing))), drawing);
  const bad = (d) => parseDieDrawing({ ...drawing, lines: [{ s: 0, d }] });
  assert.equal(bad('M0 0L1 1"/><script>'), null);
  assert.equal(bad("M0 0"), null);
  assert.equal(parseDieDrawing({ ...drawing, lines: [{ s: 9, d: "M0 0L1 1" }] }), null);
  assert.equal(parseDieDrawing(null), null);
  assert.deepEqual(flattenLine("M0 0L10 0L10 5Z"), [0, 0, 10, 0, 10, 5, 0, 0]);
});

test("штанцы EPS — вкладка объединённого раздела в «Инструментах»", () => {
  assert.equal(ADMIN_NAV_CATALOG.find((i) => i.id === "eps-dies"), undefined);
  assert.equal(ADMIN_NAV_CATALOG.find((i) => i.id === "cad-dies")?.suffix, "/cad");
  assert.equal(ADMIN_NAV_DEFAULT_GROUP["cad-dies"], "g_tools");
  for (const role of ["owner", "admin", "manager"]) {
    assert.equal(canAccessAdminPage(role, "/secret/cad", "secret"), true);
    assert.equal(canAccessAdminPage(role, "/secret/eps-dies", "secret"), true, "старый адрес редиректит в раздел");
    assert.equal(canAccessAdminApi(role, "/api/admin/eps-dies", "POST"), true);
  }
  assert.equal(canAccessAdminPage("wastepaper", "/secret/cad", "secret"), false);
  assert.equal(canAccessAdminPage("wastepaper", "/secret/eps-dies", "secret"), false);
  assert.equal(canAccessAdminApi("wastepaper", "/api/admin/eps-dies", "POST"), false);
});

test("миграция: доступ к таблице на публичном и на секретном ключе", async () => {
  const migration = fs.readFileSync("supabase/migration_eps_dies.sql", "utf8");
  const insert = "INSERT INTO eps_dies (id, name, drawing) VALUES ('d1', 'К', '{}')";
  for (const anonBase of [true, false]) {
    const db = new PGlite();
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      GRANT USAGE ON SCHEMA public TO anon, service_role;
      CREATE FUNCTION update_updated_at_column() RETURNS trigger LANGUAGE plpgsql
        AS $$ BEGIN NEW.updated_at = NOW(); RETURN NEW; END $$;
      CREATE TABLE products (id TEXT PRIMARY KEY);
      ALTER TABLE products ENABLE ROW LEVEL SECURITY;`);
    if (anonBase) await db.exec(fs.readFileSync("supabase/enable_anon_access.sql", "utf8"));
    await db.exec(migration);
    await db.exec(migration);
    await db.exec(`SET ROLE ${anonBase ? "anon" : "service_role"}`);
    await db.exec(insert);
    await db.exec("RESET ROLE");
    if (!anonBase) {
      await db.exec("SET ROLE anon");
      await assert.rejects(db.exec(insert), /permission denied/);
    }
    await db.close();
  }
});
