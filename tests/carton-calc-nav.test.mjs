// =========================================================
// FILE: tests/carton-calc-nav.test.mjs
// Проверки меню админки для «Калькулятора картона»:
//   • пункт есть в каталоге и в группе «Инструменты»;
//   • новая вкладка попадает в «Инструменты» в сохранённой
//     раскладке, которой её ещё не было;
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

test("«Калькулятор картона» есть в каталоге меню", () => {
  const item = findCatalogItem("carton-calc");
  assert.ok(item, "пункт carton-calc должен быть в каталоге");
  assert.ok(item.label.length > 0, "у пункта должна быть подпись");
  assert.equal(item.suffix, "/carton-calc", "адрес пункта");
  assert.equal(item.icon, "calculator", "иконка пункта");
});

test("в группе по умолчанию для carton-calc указана g_tools", () => {
  assert.equal(ADMIN_NAV_DEFAULT_GROUP["carton-calc"], "g_tools");
});

test("пресет-раскладка кладёт «Калькулятор картона» в «Инструменты»", () => {
  const preset = presetNavLayout(ALL_IDS);
  const tools = preset.groups.find((group) => group.id === "g_tools");
  assert.ok(tools, "должна быть группа g_tools");
  assert.equal(tools.label, "Инструменты");
  assert.ok(
    tools.itemIds.includes("carton-calc"),
    "«Калькулятор картона» должен быть в группе «Инструменты»",
  );
});

test("новая вкладка добавляется в «Инструменты» к сохранённой раскладке", () => {
  // Раскладка, сохранённая до появления калькулятора.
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
        itemIds: ["scan", "box-finder"],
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
    tools.itemIds.includes("carton-calc"),
    "«Калькулятор картона» должен добавиться в «Инструменты»",
  );
  assert.ok(
    tools.itemIds.includes("scan") && tools.itemIds.includes("box-finder"),
    "прежние пункты «Инструментов» должны остаться",
  );
});

test("вкладка, поставленная человеком в корень, не переносится в группу", () => {
  const stored = {
    version: ADMIN_NAV_LAYOUT_VERSION,
    order: [
      { type: "group", id: "g_tools" },
      { type: "item", id: "carton-calc" },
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
    !tools.itemIds.includes("carton-calc"),
    "вкладка в корне не должна дублироваться в группе",
  );
  const rootItem = result.order.find(
    (node) => node.type === "item" && node.id === "carton-calc",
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
        itemIds: ["products", "carton-calc"],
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
    !tools.itemIds.includes("carton-calc"),
    "вкладка не должна переезжать из «Продаж» в «Инструменты»",
  );
  assert.ok(
    sales.itemIds.includes("carton-calc"),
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
      !tools.itemIds.includes("carton-calc"),
      "без группы «Инструменты» вкладка не должна появляться в ней",
    );
  }
  // В любом случае пункт должен остаться доступным в меню.
  const inOrder = result.order.some(
    (node) => node.type === "item" && node.id === "carton-calc",
  );
  assert.ok(inOrder, "пункт должен остаться в меню");
});
