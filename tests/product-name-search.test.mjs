// =========================================================
// FILE: tests/product-name-search.test.mjs
// Поиск позиции по названию и артикулу для поля «наименование».
//
// Проверяется то, от чего зависит подсказка в комплектации и в плане
// на изготовление:
//   • поиск идёт и по названию, и по артикулу;
//   • регистр, лишние пробелы и «ё»/«е» не важны;
//   • написанное руками название не превращается в «точное совпадение».
//
// Запуск: npm run test:product-name-search
// =========================================================

import assert from "node:assert/strict";
import test from "node:test";

const { matchByQuery, findExactByName } = await import(
  "../src/lib/product-name-search.ts"
);

const ITEMS = [
  { name: "Гофролист Т-24 2000×1200", sku: "GL-2000-1200" },
  { name: "Коробка 600×400×400", sku: "KB-600" },
  { name: "Ёлка новогодняя", sku: "EL-01" },
  { name: "Плёнка стрейч 500мм", sku: null },
];

test("matchByQuery: пустой запрос — первые позиции списка", () => {
  const found = matchByQuery(ITEMS, "");
  assert.equal(found.length, ITEMS.length);
});

test("matchByQuery: ищет по названию", () => {
  const found = matchByQuery(ITEMS, "коробка");
  assert.equal(found.length, 1);
  assert.equal(found[0].sku, "KB-600");
});

test("matchByQuery: ищет по артикулу", () => {
  const found = matchByQuery(ITEMS, "kb-600");
  assert.equal(found.length, 1);
  assert.equal(found[0].name, "Коробка 600×400×400");
});

test("matchByQuery: регистр и «ё»/«е» не важны", () => {
  assert.equal(matchByQuery(ITEMS, "ЁЛКА").length, 1);
  assert.equal(matchByQuery(ITEMS, "елка").length, 1);
  assert.equal(matchByQuery(ITEMS, "  Коробка  ").length, 1);
});

test("matchByQuery: лишние пробелы внутри названия не мешают", () => {
  assert.equal(matchByQuery(ITEMS, "гофролист т-24").length, 1);
});

test("matchByQuery: позиция без артикула находится по названию", () => {
  const found = matchByQuery(ITEMS, "плёнка");
  assert.equal(found.length, 1);
  assert.equal(found[0].name, "Плёнка стрейч 500мм");
});

test("matchByQuery: лимит списка подсказок соблюдается", () => {
  const many = Array.from({ length: 100 }, (_, i) => ({
    name: `Товар ${i}`,
    sku: `T-${i}`,
  }));
  assert.equal(matchByQuery(many, "товар").length, 50);
});

test("findExactByName: узнаёт точное совпадение по названию", () => {
  assert.equal(
    findExactByName(ITEMS, "  коробка 600×400×400 ")?.sku,
    "KB-600"
  );
  assert.equal(findExactByName(ITEMS, "коробка"), null);
  assert.equal(findExactByName(ITEMS, ""), null);
});

test("findExactByName: «ё» и «е» считаются одной буквой", () => {
  assert.equal(findExactByName(ITEMS, "Ёлка новогодняя")?.sku, "EL-01");
  assert.equal(findExactByName(ITEMS, "елка новогодняя")?.sku, "EL-01");
});
