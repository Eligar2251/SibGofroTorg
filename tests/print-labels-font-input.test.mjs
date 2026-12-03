// =========================================================
// FILE: tests/print-labels-font-input.test.mjs
// Регрессия: «Раздел не загрузился» при смене общего кегля этикетки.
//
// ЧТО БЫЛО
// Общие кегли текстовой этикетки 40×60 («Название» и «Размер») менялись
// так:
//
//   onChange={(e) => setTapeText((prev) => ({
//     ...prev,
//     nameFontPt: clampTapeFont(e.currentTarget.valueAsNumber, ...),
//   }))}
//
// React обнуляет currentTarget СРАЗУ после обработчика, а функцию
// обновления состояния выполняет позже — в фазе рендера. Поэтому внутри
// updater currentTarget уже null, и React падал с
//   TypeError: Cannot read properties of null (reading 'valueAsNumber')
// Ошибка приходилась на фазу рендера → её ловила граница ошибок админки,
// и человек видел «Раздел не загрузился».
//
// ЧТО ПРОВЕРЯЕМ
// 1) Обработчики общих кеглей читают значение поля ДО обновления
//    состояния: реальный код обработчика выполняется с событием, у
//    которого currentTarget уже обнулён (как это делает React), и
//    updater не падает.
// 2) Во всём src/ нет ни одного setX((prev) => …), который читает
//    currentTarget: такой шаблон ломает страницу.
//
// Запуск: npm run test:print-labels
// =========================================================

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

import { clampTapeFont } from "../src/lib/print-label-text.ts";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PRINT_LABELS = path.join(
  repoRoot,
  "src/components/admin/PrintLabelsClient.tsx"
);

/** Разбор исходника компонента печати этикеток. */
function parsePrintLabels() {
  const source = fs.readFileSync(PRINT_LABELS, "utf8");
  const sf = ts.createSourceFile(
    PRINT_LABELS,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  );
  return { source, sf };
}

/**
 * Обработчик onChange поля ввода, у которого value={<выражение>}.
 * Возвращает текст стрелочной функции-обработчика.
 */
function findOnChangeByValue(sf, valueText) {
  let found = null;
  const visit = (node) => {
    if (found) return;
    if (
      ts.isJsxSelfClosingElement(node) ||
      ts.isJsxOpeningElement(node)
    ) {
      const tag = node.tagName?.getText?.(sf) ?? "";
      if (tag === "input") {
        const valueAttr = node.attributes.properties.find(
          (attr) =>
            ts.isJsxAttribute(attr) &&
            attr.name.getText(sf) === "value" &&
            attr.initializer &&
            ts.isJsxExpression(attr.initializer) &&
            attr.initializer.expression?.getText(sf) === valueText
        );
        if (valueAttr) {
          const onChange = node.attributes.properties.find(
            (attr) =>
              ts.isJsxAttribute(attr) && attr.name.getText(sf) === "onChange"
          );
          if (onChange && onChange.initializer) {
            found = onChange.initializer.expression?.getText(sf) ?? "";
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

/**
 * Выполняет реальный обработчик компонента: React обнуляет currentTarget
 * после вызова, updener состояния запускается позже.
 */
function runHandler(handlerText, valueAsNumber) {
  const js = ts.transpileModule(`(${handlerText})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText.trim();
  let updater = null;
  const setTapeText = (next) => {
    updater = next;
  };
  const handler = new Function(
    "clampTapeFont",
    "setTapeText",
    `return ${js};`
  )(clampTapeFont, setTapeText);

  const input = { valueAsNumber };
  const event = { currentTarget: input };
  handler(event);
  // React обнуляет currentTarget после обработчика.
  event.currentTarget = null;
  return () => updater({ nameFontPt: 12, sizesFontPt: 10 });
}

/* ── общие кегли ─────────────────────────────────────────────────── */

test("общий кегль названия: значение читается до обновления состояния", () => {
  const { sf } = parsePrintLabels();
  const handler = findOnChangeByValue(sf, "tapeText.nameFontPt");
  assert.ok(handler, "не найден обработчик общего кегля названия");

  const apply = runHandler(handler, 24);
  const next = apply();
  assert.equal(next.nameFontPt, 24, "новый общий кегль применился");
});

test("общий кегль размера: значение читается до обновления состояния", () => {
  const { sf } = parsePrintLabels();
  const handler = findOnChangeByValue(sf, "tapeText.sizesFontPt");
  assert.ok(handler, "не найден обработчик общего кегля размера");

  const apply = runHandler(handler, 18);
  const next = apply();
  assert.equal(next.sizesFontPt, 18, "новый общий кегль применился");
});

test("пустое поле оставляет прошлый общий кегль", () => {
  const { sf } = parsePrintLabels();
  const handler = findOnChangeByValue(sf, "tapeText.nameFontPt");
  const apply = runHandler(handler, Number.NaN);
  const next = apply();
  assert.equal(next.nameFontPt, 12, "остался прежний общий кегль");
});

/* ── общий аудит ────────────────────────────────────────────────── */

function collectSourceFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectSourceFiles(full, out);
    } else if (/\.(tsx?|jsx?)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

test("currentTarget не читается внутри функции-обновления состояния", () => {
  const srcDir = path.join(repoRoot, "src");
  const offenders = [];

  for (const file of collectSourceFiles(srcDir)) {
    const source = fs.readFileSync(file, "utf8");
    const sf = ts.createSourceFile(
      file,
      source,
      ts.ScriptTarget.Latest,
      true,
      file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    );
    const visit = (node) => {
      if (
        ts.isCallExpression(node) &&
        node.arguments.length > 0 &&
        ts.isArrowFunction(node.arguments[0]) &&
        ts.isIdentifier(node.expression) &&
        /^set[A-Z]/.test(node.expression.text) &&
        /currentTarget/.test(node.arguments[0].getText(sf))
      ) {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        offenders.push(
          `${path.relative(repoRoot, file)}:${line + 1} (${node.expression.text})`
        );
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }

  assert.deepEqual(
    offenders,
    [],
    "currentTarget внутри setX((prev) => …) падает: React обнуляет его " +
      "после обработчика, а updater выполняется позже"
  );
});
