// =========================================================
// FILE: tests/product-picker-nested-form.test.mjs
// Страховка от «страница перезагружается» при создании позиции.
//
// ЧТО БЫЛО
// В окне заказа и поставки пикер позиций («Новая позиция (товар или
// услуга)») лежит ВНУТРИ формы документа. Форма быстрого создания была
// вложенной <form>, поэтому событие submit всплывало до формы
// документа: React отдавал его наружу, документ сохранялся (страница
// «перезагружалась»), а только что созданная позиция терялась —
// запрос на создание карточки даже не успевал уйти.
//
// ЧТО ДОЛЖНО БЫТЬ
//  • внутри пикера нет ни одной <form> (вложенная форма в форме —
//    невалидный HTML, из-за него React ругается «cannot be a
//    descendant of <form>»);
//  • корень пикера гасит submit: onSubmit → preventDefault +
//    stopPropagation, документ не сохранится;
//  • кнопка «Создать и добавить» — type="button", а не submit;
//  • Enter в поле поиска не отправляет форму документа;
//  • внутри формы документа (заказ, поставка) нет вложенных форм.
//
// Тест — разбор исходника (как media-csp-audit): проверяем структуру
// компонента, чтобы регрессия не вернулась молча.
// =========================================================

import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

const ROOT = process.cwd();
const PICKER = path.join(ROOT, "src/components/admin/ProductPicker.tsx");
const DEALS = path.join(ROOT, "src/components/admin/WarehouseDeals.tsx");
const RECEIPTS = path.join(ROOT, "src/components/admin/WarehouseReceipts.tsx");

function read(file) {
  return fs.readFileSync(file, "utf8");
}

/** Код без комментариев — иначе «<form» в комментарии считается тегом. */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

/** Количество открывающих тегов <form ...> в коде. */
function countForms(source) {
  return (stripComments(source).match(/<form\b/g) || []).length;
}

/**
 * Есть ли внутри формы документа вложенная <form>.
 * Возвращает число открывающих тегов <form> внутри (1 — вложенных нет).
 */
function formsInsideDocumentForm(source) {
  const code = stripComments(source);
  const start = code.indexOf("<form onSubmit={handleSubmit}");
  assert.notEqual(start, -1, "не найдена форма документа");
  let depth = 0;
  let inside = 0;
  const tags = code.slice(start).match(/<\/?form\b/g) || [];
  for (const tag of tags) {
    if (tag.startsWith("</")) {
      depth -= 1;
      if (depth === 0) break;
      continue;
    }
    depth += 1;
    if (depth > 1) inside += 1;
  }
  return inside;
}

const picker = read(PICKER);

test("в пикере позиций нет вложенной формы", () => {
  assert.equal(
    countForms(picker),
    0,
    "ProductPicker не должен рендерить <form>: пикер стоит внутри формы " +
      "документа (заказ/поставка), и submit из вложенной формы сохранял " +
      "документ — страница «перезагружалась», позиция терялась",
  );
});

test("корень пикера гасит submit (не отправляет форму документа)", () => {
  assert.match(
    picker,
    /<div className="wh-picker" ref=\{wrapRef\} onSubmit=\{swallowSubmit\}>/,
    "у корня пикера должен быть onSubmit={swallowSubmit}",
  );
  const guard = picker.match(/function swallowSubmit\([^)]*\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(guard, "не найдена функция swallowSubmit");
  assert.match(guard[1], /\.preventDefault\(\)/, "swallowSubmit должен гасить отправку");
  assert.match(
    guard[1],
    /\.stopPropagation\(\)/,
    "swallowSubmit должен останавливать всплытие submit к форме документа",
  );
});

test("кнопка «Создать и добавить» не отправляет форму", () => {
  const button = picker.match(
    /<button\s+type="button"\s+className="admin-btn admin-btn--sm admin-btn--primary"[\s\S]*?<\/button>/,
  );
  assert.ok(button, "не найдена кнопка создания позиции");
  assert.match(
    button[0],
    /onClick=\{\(\) => void submitCreate\(\)\}/,
    "создание позиции должно идти по клику, а не по submit формы",
  );
  assert.doesNotMatch(button[0], /type="submit"/, "кнопка создания не должна быть submit");
});

test("Enter в поле поиска не отправляет форму документа", () => {
  const input = picker.match(
    /<input\s+type="text"\s+className="admin-input wh-picker__input"[\s\S]*?\/>/,
  );
  assert.ok(input, "не найдено поле поиска пикера");
  assert.match(
    input[0],
    /onKeyDown=\{\(e\) => \{[\s\S]*?e\.preventDefault\(\);/,
    "Enter в поле поиска должен гаситься, иначе сохранится документ",
  );
  assert.doesNotMatch(
    input[0],
    /onCreateItem\s*&&/,
    "Enter гасится безусловно: иначе в форме без onCreateItem Enter " +
      "отправлял форму документа (страница «перезагружалась»)",
  );
});

test("в форме заказа и поставки нет вложенных форм", () => {
  for (const file of [DEALS, RECEIPTS]) {
    assert.equal(
      formsInsideDocumentForm(read(file)),
      0,
      `${path.basename(file)}: внутри формы документа не должно быть вложенных ` +
        "<form> — их submit сохраняет документ (страница «перезагружается»)",
    );
  }
});
