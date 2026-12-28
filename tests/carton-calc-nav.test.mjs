// =========================================================
// FILE: tests/carton-calc-nav.test.mjs
// Проверки меню админки для объединённого раздела «Штанцы и CAD»
// (раньше здесь проверлся отдельный пункт «Калькулятор картона»):
//   • один пункт cad-dies вместо четырёх прежних, в группе
//     «Инструменты»;
//   • новая вкладка попадает в «Инструменты» в сохранённой
//     раскладке, которой её ещё не было (в т.ч. со старыми id);
//   • раскладка, где человек сам поставил вкладку в корень или в
//     другую группу, не переписывается.
//
// Запуск: npm run test:carton-calc-nav
// =========================================================

import test from "node:test";
import assert from "node:assert/strict";

import {
  ADMIN_NAV_CATALOG,
  ADMIN_NAV_DEFAULT_GROUP,
  ADMIN_NAV_LAYOUT_VERSION,
  presetNavLayout,
  sanitizeNavLayout,
} from "../src/lib/admin-nav.ts";

const ALL_IDS = ADMIN_NAV_CATALOG.map((item) => item.id);

function findCatalogItem(id) {
  return ADMIN_NAV_CATALOG.find((item) => item.id === id);
}

test("объединённый раздел «Штанцы и CAD» есть в каталоге меню", () => {
  const item = findCatalogItem("cad-dies");
  assert.ok(item, "пункт cad-dies должен быть в каталоге");
  assert.ok(item.label.length > 0, "у пункта должна быть подпись");
  assert.equal(item.suffix, "/cad", "адрес пункта");
  assert.equal(item.icon, "scissors", "иконка пункта");
  for (const oldId of ["carton-calc", "eps-dies", "eps-layout", "box-die-registry"]) {
    assert.equal(findCatalogItem(oldId), undefined, `старого пункта ${oldId} нет`);
  }
});

test("в группе по умолчанию для cad-dies указана g_tools", () => {
  assert.equal(ADMIN_NAV_DEFAULT_GROUP["cad-dies"], "g_tools");
});

test("пресет-раскладка кладёт «Штанцы и CAD» в «Инструменты» и не дублирует старые пункты", () => {
  const preset = presetNavLayout(ALL_IDS);
  const tools = preset.groups.find((group) => group.id === "g_tools");
  assert.ok(tools, "должна быть группа g_tools");
  assert.equal(tools.label, "Инструменты");
  assert.ok(
    tools.itemIds.includes("cad-dies"),
    "«Штанцы и CAD» должен быть в группе «Инструменты»",
  );
  for (const oldId of ["carton-calc", "eps-dies", "eps-layout", "box-die-registry"]) {
    assert.ok(!tools.itemIds.includes(oldId), `старого пункта ${oldId} в пресете нет`);
  }
});

test("новая вкладка добавляется в «Инструменты» к сохранённой раскладке", () => {
  // Раскладка, сохранённая до объединения разделов: в группе лежат
  // уже несуществующие пункты eps-dies/carton-calc.
  const stored = {
    version: ADMIN_NAV_LAYOUT_VERSION,
    order: [
      { type: "group", id: "g_sales" },
      { type: "group", id: "g_tools" },
    ],
    groups: [
      {
        id: "g_sales",
        label: "Продажи",
        icon: "shopping-cart",
        itemIds: ["products", "orders"],
      },
      {
        id: "g_tools",
        label: "Инструменты",
        icon: "wrench",
        itemIds: ["scan", "box-finder", "carton-calc", "eps-dies"],
      },
    ],
    icons: {},
    labels: {},
  };

  const result = sanitizeNavLayout(stored, ALL_IDS);
  assert.ok(result, "раскладка должна сохраниться");
  const tools = result.groups.find((group) => group.id === "g_tools");
  assert.ok(tools, "группа «Инструменты» должна остаться");
  assert.ok(
    tools.itemIds.includes("cad-dies"),
    "объединённый раздел должен добавиться в «Инструменты»",
  );
  assert.ok(
    tools.itemIds.includes("scan") && tools.itemIds.includes("box-finder"),
    "прежние пункты «Инструментов» должны остаться",
  );
  assert.ok(!tools.itemIds.includes("carton-calc"), "старый пункт выпал из раскладки");
  assert.ok(!tools.itemIds.includes("eps-dies"), "старый пункт выпал из раскладки");
});

test("вкладка, поставленная человеком в корень, не переносится в группу", () => {
  const stored = {
    version: ADMIN_NAV_LAYOUT_VERSION,
    order: [
      { type: "group", id: "g_tools" },
      { type: "item", id: "cad-dies" },
    ],
    groups: [
      {
        id: "g_tools",
        label: "Инструменты",
        icon: "wrench",
        itemIds: ["scan"],
      },
    ],
    icons: {},
    labels: {},
  };

  const result = sanitizeNavLayout(stored, ALL_IDS);
  assert.ok(result);
  const tools = result.groups.find((group) => group.id === "g_tools");
  assert.ok(tools);
  assert.ok(
    !tools.itemIds.includes("cad-dies"),
    "вкладка в корне не должна дублироваться в группе",
  );
  const rootItem = result.order.find(
    (node) => node.type === "item" && node.id === "cad-dies",
  );
  assert.ok(rootItem, "вкладка должна остаться в корне меню");
});

test("вкладка, помещённая в другую группу, не переносится", () => {
  const stored = {
    version: ADMIN_NAV_LAYOUT_VERSION,
    order: [
      { type: "group", id: "g_sales" },
      { type: "group", id: "g_tools" },
    ],
    groups: [
      {
        id: "g_sales",
        label: "Продажи",
        icon: "shopping-cart",
        itemIds: ["products", "cad-dies"],
      },
      {
        id: "g_tools",
        label: "Инструменты",
        icon: "wrench",
        itemIds: ["scan"],
      },
    ],
    icons: {},
    labels: {},
  };

  const result = sanitizeNavLayout(stored, ALL_IDS);
  assert.ok(result);
  const tools = result.groups.find((group) => group.id === "g_tools");
  const sales = result.groups.find((group) => group.id === "g_sales");
  assert.ok(tools && sales);
  assert.ok(
    !tools.itemIds.includes("cad-dies"),
    "вкладка не должна переезжать из «Продаж» в «Инструменты»",
  );
  assert.ok(
    sales.itemIds.includes("cad-dies"),
    "вкладка должна остаться в «Продажах»",
  );
});

test("вкладка не попадает в группу, которой нет в раскладке", () => {
  const stored = {
    version: ADMIN_NAV_LAYOUT_VERSION,
    order: [{ type: "item", id: "products" }],
    groups: [],
    icons: {},
    labels: {},
  };

  const result = sanitizeNavLayout(stored, ALL_IDS);
  assert.ok(result);
  const tools = result.groups.find((group) => group.id === "g_tools");
  if (tools) {
    assert.ok(
      !tools.itemIds.includes("cad-dies"),
      "без группы «Инструменты» вкладка не должна появляться в ней",
    );
  }
  // В любом случае пункт должен остаться доступным в меню.
  const inOrder = result.order.some(
    (node) => node.type === "item" && node.id === "cad-dies",
  );
  assert.ok(inOrder, "пункт должен остаться в меню");
});
