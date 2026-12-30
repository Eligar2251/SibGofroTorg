// =========================================================
// FILE: tests/carton-cad.test.mjs
// Объединённый раздел «Штанцы и CAD» и интеграция мини-CAD
// (cad.zip) с базой сайта:
//   • сущности CAD → DieDrawing → контур measureDie;
//   • DieDrawing → сущности CAD (обратная загрузка в редактор);
//   • габарит, FEFCO из шаблона/названия, штанцформа калькулятора;
//   • запись в реестр «товар → FEFCO + габарит»;
//   • файлы CAD в public/carton-cad — тёмная тема и мост postMessage;
//   • старые адреса разделов редиректят в CAD; штанцы/листы/цены/сохранение — внутри редактора.
//
// Запуск: npm run test:cad-hub
// =========================================================

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import {
  cadEntsToDrawing,
  cadDesignFefco,
  cadSolidBox,
  cartonDieFromEpsDie,
  cadCartonDieId,
  drawingToCadEnts,
  upsertRegistryEntriesForDie,
} from "../src/lib/carton-cad/cad-adapter.ts";
import { measureDie } from "../src/lib/eps-die/die-geometry.ts";
import { parseDieDrawing } from "../src/lib/eps-die/die.ts";
import { parseDie } from "../src/lib/carton-calc/database.ts";
import { emptyBoxDieRegistry } from "../src/lib/box-die-registry.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

// ─── Адаптер CAD → база ─────────────────────────────────────

const SQUARE_ENTS = [
  { id: "1", k: "l", t: "cut", p: [0, 0, 400, 0] },
  { id: "2", k: "l", t: "cut", p: [400, 0, 400, 300] },
  { id: "3", k: "l", t: "cut", p: [400, 300, 0, 300] },
  { id: "4", k: "l", t: "cut", p: [0, 300, 0, 0] },
  { id: "5", k: "l", t: "crease", p: [200, 0, 200, 300] },
  { id: "6", k: "c", t: "cut", p: [0, 150, 60, 170, 140, 130, 200, 150] },
  { id: "7", k: "l", t: "guide", p: [-50, -50, 500, 400] },
  { id: "8", k: "m", t: "guide", p: [200, 150], role: "base" },
];

test("сущности CAD переводятся в чертёж базы, контур считается", () => {
  const drawing = cadEntsToDrawing(SQUARE_ENTS);
  assert.deepEqual(
    drawing.styles.map((s) => s.role),
    ["cut", "crease"],
    "только рез и биговка: guide и метка отброшены",
  );
  assert.equal(drawing.lines.length, 6);
  assert.match(drawing.lines[0].d, /^M0 0L400 0$/, "пути без пробела перед L/C — формат базы");
  assert.ok(parseDieDrawing(drawing), "чертёж проходит серверную валидацию parseDieDrawing");
  assert.match(drawing.lines[5].d, /C60 170/, "кривая уехала кривой Безье");

  const geometry = measureDie(drawing);
  assert.equal(geometry.blanks.length, 1);
  assert.deepEqual(
    [Math.round(geometry.blanks[0].w), Math.round(geometry.blanks[0].h)],
    [400, 300],
  );
  assert.ok(geometry.blanks[0].area > 100_000, "площадь внутри контура");
});

test("габарит CAD не учитывает вспомогательные линии и метки", () => {
  const box = cadSolidBox(SQUARE_ENTS);
  assert.equal(box.empty, false);
  assert.deepEqual([Math.round(box.w), Math.round(box.h)], [400, 300]);
  assert.deepEqual(cadSolidBox([]).empty, true);
});

test("чертёж базы открывается обратно в CAD сущностями", () => {
  const drawing = cadEntsToDrawing(SQUARE_ENTS);
  const ents = drawingToCadEnts(drawing);
  assert.ok(ents.length >= 6, "сегменты перенесены");
  assert.ok(ents.some((e) => e.k === "c"), "кривая Безье сохранена кривой, а не ломаной");
  assert.ok(ents.every((e) => (e.k === "l" || e.k === "c") && (e.t === "cut" || e.t === "crease")));
  const box = cadSolidBox(ents);
  assert.deepEqual([Math.round(box.w), Math.round(box.h)], [400, 300]);
});

test("номер FEFCO берётся из шаблона, потом из названия", () => {
  assert.equal(cadDesignFefco({ P: { style: "0427" }, name: "Коробка" }), "0427");
  assert.equal(cadDesignFefco({ P: null, name: "FEFCO 0201 новая" }), "0201");
  assert.equal(cadDesignFefco({ P: null, name: "Лоток 300×200" }), "");
  assert.equal(cadDesignFefco({}), "");
});

// ─── Калькулятор картона и реестр FEFCO ────────────────────

test("штанцформа калькулятора из штанца CAD/EPS", () => {
  const die = cartonDieFromEpsDie({
    id: "epsdie_abc",
    name: "0427 400×350×140",
    w: 1130.4,
    h: 993.2,
    fefco: "0427",
  });
  assert.equal(die.id, cadCartonDieId("epsdie_abc"));
  assert.equal(die.id, "cad-epsdie_abc");
  assert.deepEqual([die.a, die.b], [1130, 993]);
  assert.match(die.name, /^FEFCO 0427 · /);
  assert.equal(die.fefco, "0427");
  assert.equal(die.epsDieId, "epsdie_abc");
  assert.match(die.note, /FEFCO 0427/);
  assert.match(die.note, /eps:epsdie_abc/, "в примечании связь переживёт табличную базу");

  const parsed = parseDie({ ...die, fefco: " 0427 ", epsDieId: " epsdie_abc " });
  assert.equal(parsed.fefco, "0427");
  assert.equal(parsed.epsDieId, "epsdie_abc");
});

test("развёртка и FEFCO вписываются в реестр по товарам", () => {
  const registry = {
    ...emptyBoxDieRegistry(),
    entries: [
      {
        id: "reg-kept",
        target: "product",
        targetId: "p1",
        title: "Коробка 1",
        lengthMm: 400,
        widthMm: 350,
        heightMm: 140,
        fefco: "",
        dieA: 0,
        dieB: 0,
        note: "своя пометка",
      },
    ],
  };
  const next = upsertRegistryEntriesForDie(registry, {
    name: "0427 400×350×140",
    w: 1130,
    h: 993,
    fefco: "0427",
    productIds: ["p1", "p2", "p1", ""],
    products: new Map([
      ["p1", { id: "p1", name: "Коробка 1", lengthMm: 400, widthMm: 350, heightMm: 140 }],
    ]),
  });
  assert.equal(next.entries.length, 2);
  const p1 = next.entries.find((e) => e.targetId === "p1");
  assert.equal(p1.id, "reg-kept", "id существующей записи сохранён");
  assert.equal(p1.fefco, "0427");
  assert.deepEqual([p1.dieA, p1.dieB], [1130, 993]);
  assert.match(p1.note, /своя пометка/);
  assert.match(p1.note, /Развёртка: 0427/);
  const p2 = next.entries.find((e) => e.targetId === "p2");
  assert.equal(p2.fefco, "0427");
  assert.deepEqual([p2.dieA, p2.dieB], [1130, 993]);
});

// ─── Файлы CAD и мост с сайтом ─────────────────────────────

test("мини-CAD лежит в public/carton-cad в тёмной теме", () => {
  for (const rel of [
    "public/carton-cad/index.html",
    "public/carton-cad/styles.css",
    "public/carton-cad/src/app.js",
    "public/carton-cad/src/templates.js",
    "public/carton-cad/src/draft.js",
    "public/carton-cad/src/sheet.js",
    "public/carton-cad/src/view3d.js",
    "public/carton-cad/src/fold.js",
    "public/carton-cad/src/io.js",
  ]) {
    assert.ok(existsSync(join(ROOT, rel)), `нет файла ${rel}`);
  }
  const css = read("public/carton-cad/styles.css");
  assert.match(css, /--bg:\s*#0f1115/, "фон — тёмная палитра админки");
  assert.match(css, /color-scheme:\s*dark/);
  assert.ok(!css.includes("#f3f5f8"), "светлого фона архива не осталось");
  assert.match(read("public/carton-cad/src/canvasview.js"), /'#0f1115'/, "поле чертежа тёмное");
  assert.match(read("public/carton-cad/src/view3d.js"), /clearColor\(0\.059/, "3D-сцена тёмная");

  const appJs = read("public/carton-cad/src/app.js");
  assert.ok(appJs.includes("make('blank')"), "редактор стартует пустым чертежом");
  assert.ok(!appJs.includes("make('0427')"), "стандартных FEFCO-шаблонов в старте больше нет");
  assert.ok(!appJs.includes("Справочник FEFCO"), "справочника стандартных FEFCO больше нет");
  assert.ok(appJs.includes("siteFefco"), "FEFCO выбирается из существующих EPS-штанцев");
  const index = read("public/carton-cad/index.html");
  assert.match(index, /Импорт EPS/);
  assert.match(index, /data-act="svg"/);
  assert.match(index, /data-act="dxf"/);
});

test("мост postMessage: сайт берёт и загружает чертёж, логика CAD не тронута", () => {
  const app = read("public/carton-cad/src/app.js");
  assert.match(app, /carton-cad:get-design/);
  assert.match(app, /carton-cad:load-design/);
  assert.match(app, /e\.origin !== location\.origin/, "только свой origin");
  // Исходные функции архива на месте:
  for (const marker of ["function importEps", "function openProject", "function exportAs", "const ACT ="]) {
    assert.ok(app.includes(marker), `в app.js сохранилась: ${marker}`);
  }
});

test("старые адреса разделов редиректят в раздел CAD", () => {
  const cases = [
    ["src/app/[adminPath]/eps-dies/page.tsx", "tab=dies"],
    ["src/app/[adminPath]/eps-layout/page.tsx", "mode=sheet"],
    ["src/app/[adminPath]/carton-calc/page.tsx", "mode=sheet"],
    ["src/app/[adminPath]/box-die-registry/page.tsx", "/cad"],
  ];
  for (const [rel, marker] of cases) {
    const src = read(rel);
    assert.ok(src.includes("redirect("), `${rel}: нужен redirect`);
    assert.ok(src.includes("/cad"), `${rel}: редирект в /cad`);
    assert.ok(src.includes(marker), `${rel}: ждём ${marker}`);
  }
  assert.ok(!read("src/app/[adminPath]/box-die-registry/page.tsx").includes("tab="), "реестр — просто в CAD");
  const layout = read("src/app/[adminPath]/eps-layout/page.tsx");
  assert.match(layout, /product=/, "раскладка прокидывает ?product=");
  assert.match(layout, /mode=sheet/, "раскладка открывает CAD в режиме листа");
});

test("раздел «Штанцы и CAD»: вкладки CAD и Штанцы (база EPS)", () => {
  const page = read("src/app/[adminPath]/cad/page.tsx");
  assert.match(page, /<CadHubClient/, "страница рендерит хаб вкладок");
  const hub = read("src/components/admin/carton-cad/CadHubClient.tsx");
  assert.ok(hub.includes("CartonCadPanel"), "вкладка CAD на месте");
  assert.ok(hub.includes("EpsDiesClient"), "вкладка «Штанцы» — существующий менеджер EPS");
  assert.ok(existsSync(join(ROOT, "src/components/admin/carton-cad/CadHubClient.tsx")), "CadHubClient существует");
  const details = read("src/components/admin/eps-dies/EpsDieDetails.tsx");
  assert.ok(details.includes("Открыть в CAD"), "из карточки штанца можно открыть CAD");
  assert.ok(details.includes("На лист в CAD"), "можно сразу положить на лист");
  const panel = read("src/components/admin/carton-cad/CartonCadPanel.tsx");
  assert.match(panel, /\/carton-cad\/index\.html/, "CAD встраивается iframe");
  // Штанцы, листы, товары, цены и сохранение — внутри самого CAD:
  const app = read("public/carton-cad/src/app.js");
  for (const marker of [
    "function siteSectionHtml",
    "function sitePriceHtml",
    "function siteSave",
    "/api/admin/eps-dies",
    "/api/admin/carton-calc",
    "/api/admin/box-die-registry",
    "/api/admin/products",
    "Сохранить на сайт",
    'data-d="siteDies"',
    'data-d="siteSheets"',
    "siteAddSheet",
    "Добавить лист в базу",
    "siteSheetName",
    'data-d="siteProducts"',
  ]) {
    assert.ok(app.includes(marker), `в CAD нет: ${marker}`);
  }
});

test("CAD: лист картона можно добавить в базу прямо из панели «Сайт»", () => {
  const app = read("public/carton-cad/src/app.js");
  for (const marker of [
    "siteAddSheet",
    "Новый лист в базу",
    "Марка картона",
    "Цена за лист, ₽",
    "data-key=\"siteSheetName\"",
    "'siteSheetW'",
    "'siteSheetL'",
    "'siteSheetPrice'",
    "data-key=\"siteSheetBoard\"",
    "/api/admin/carton-calc",
  ]) {
    assert.ok(app.includes(marker), `в CAD нет: ${marker}`);
  }
  // Запись идёт полной базой со свежих данных (dies калькулятора не теряем):
  assert.ok(app.includes("database: { ...db, formats }"), "добавление листа пишет базу целиком с сохранением dies");
  assert.ok(app.includes("Лист добавлен в базу"), "есть подтверждение добавления");
});

test("шапка админки: без надписи «живые данные», заявки и уведомления уезжают за край экрана", () => {
  for (const rel of [
    "src/components/admin/AdminShell.tsx",
    "src/components/admin/mobile/MobileAdminShell.tsx",
  ]) {
    const src = read(rel);
    assert.ok(!src.includes("RealtimeStatusIndicator"), `${rel}: индикатор убран`);
    assert.ok(!src.includes("живые данные"), `${rel}: надписи «живые данные» нет`);
    assert.ok(src.includes("AdminEdgeTools"), `${rel}: кружки в уезжающей панели`);
  }
  assert.ok(
    !existsSync(join(ROOT, "src/components/admin/RealtimeStatusIndicator.tsx")),
    "компонент индикатора удалён",
  );
  const css = read("src/app/admin.css");
  assert.ok(css.includes(".adm-edge-tools"), "стили уезжающей панели на месте");
  assert.ok(css.includes("translateX(calc(100% - 34px))"), "панель уезжает за экран, видна ручка");
});

test("ручные углы сгибов и угол крышки переживают сохранение в базу и обратно", () => {
  const ents = [
    ...SQUARE_ENTS,
    { id: "9", k: "l", t: "crease", p: [0, 150, 400, 150], angle: -45, stage: 3, lid: true },
    { id: "10", k: "l", t: "crease", p: [100, 0, 100, 300], angle: 120 },
  ];
  const drawing = cadEntsToDrawing(ents, { viewOpen: 80 });
  assert.equal(drawing.viewOpen, 80);
  assert.equal(drawing.creaseMeta.length, 2);
  const parsed = parseDieDrawing(drawing);
  assert.ok(parsed, "чертёж с метаданными сгибов проходит валидацию");
  assert.equal(parsed.viewOpen, 80);

  const back = drawingToCadEnts(parsed);
  const bySeg = (x1, y1, x2, y2) =>
    back.find(
      (e) =>
        e.t === "crease" &&
        e.k === "l" &&
        ((e.p[0] === x1 && e.p[1] === y1 && e.p[2] === x2 && e.p[3] === y2) ||
          (e.p[0] === x2 && e.p[1] === y2 && e.p[2] === x1 && e.p[3] === y1)),
    );
  const fold = bySeg(0, 150, 400, 150);
  assert.ok(fold, "биговка найдена после загрузки");
  assert.equal(fold.angle, -45);
  assert.equal(fold.stage, 3);
  assert.equal(fold.lid, true);
  const other = bySeg(100, 0, 100, 300);
  assert.ok(other);
  assert.equal(other.angle, 120);
  assert.equal(other.stage, undefined);
  // Биговка без ручных настроек метаданных не получает.
  const plain = bySeg(200, 0, 200, 300);
  assert.ok(plain);
  assert.equal(plain.angle, undefined);
});

test("parseDieDrawing клампит метаданные сгибов и угол крышки, мусор отбрасывает", () => {
  const drawing = cadEntsToDrawing(SQUARE_ENTS);
  const parsed = parseDieDrawing({
    ...drawing,
    viewOpen: 500,
    creaseMeta: [
      { x1: 0, y1: 150, x2: 400, y2: 150, angle: 999, stage: 99, lid: "да" },
      { x1: "мусор", y1: 0, x2: 1, y2: 1, angle: 45 },
      { x1: 1, y1: 1, x2: 2, y2: 2 },
    ],
  });
  assert.ok(parsed);
  assert.equal(parsed.viewOpen, 120);
  assert.equal(parsed.creaseMeta.length, 1);
  assert.equal(parsed.creaseMeta[0].angle, 180);
  assert.equal(parsed.creaseMeta[0].stage, 20);
  assert.equal(parsed.creaseMeta[0].lid, undefined);
});
