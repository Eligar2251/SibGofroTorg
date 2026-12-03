// =========================================================
// FILE: tests/print-labels-thermal-layout.test.mjs
// Регрессия: печать этикеток 4×6 (60×40 мм) на маленьком термопринтере.
//
// ЧТО БЫЛО
// Печать выдавала «надпись, пустой лист, надпись»: между этикетками
// вставлялись пустые страницы, и печать была «ориентирована на A4».
//
// ПРИЧИНА (в print-CSS)
//   1. Область печати стояла position: absolute. Chromium разрывает
//      такой блок по страницам как попало: часть этикеток терялась,
//      а между ними появлялись пустые листы.
//   2. Остальное содержимое страницы пряталось через
//      visibility: hidden. Скрытый блок остаётся в потоке и занимает
//      высоту — лента начиналась ниже края страницы, и этикетка
//      (ровно 40 мм, то есть ровно страница) не влезала в остаток:
//      Chromium переносил её дальше, а принудительный разрыв
//      добавлял ещё одну страницу.
//
// ЧТО ПРОВЕРЯЕМ
//   • @page для термоэтикетки = 60×40 мм без полей;
//   • в print-CSS области печати НЕТ position: absolute;
//   • из потока печати убирается всё, кроме области печати
//     (display: none, а не только visibility: hidden);
//   • каждая этикетка — отдельная страница (break-after: page),
//     у последней разрыва нет;
//   • этикетка ровно 60×40 мм, содержимое — по центру.
//
// Запуск: npm run test:print-labels
// =========================================================

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CSS = path.join(repoRoot, "src/app/admin.css");
const COMPONENT = path.join(repoRoot, "src/components/admin/PrintLabelsClient.tsx");

const css = fs.readFileSync(CSS, "utf8");

/** Все блоки @media print, в которых упоминается qrprint-mode. */
function qrprintPrintBlocks() {
  const blocks = [];
  const re = /@media\s+print\s*\{/g;
  let match;
  while ((match = re.exec(css)) !== null) {
    const start = match.index + match[0].length - 1;
    let depth = 0;
    let i = start;
    for (; i < css.length; i += 1) {
      if (css[i] === "{") depth += 1;
      else if (css[i] === "}") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    const text = css.slice(match.index, i + 1);
    if (text.includes("qrprint-mode")) blocks.push(text);
  }
  return blocks;
}

const printBlocks = qrprintPrintBlocks();

/** Правила print-CSS, относящиеся к области печати (без «:last-child»). */
function printRules(selectorPart) {
  return printBlocks
    .join("\n")
    .split("}")
    .filter((rule) => rule.includes(selectorPart))
    .join("}\n");
}

/* ── @page термоэтикетки ─────────────────────────────────────────── */

test("размер страницы термоэтикетки — 60×40 мм без полей", () => {
  // Достаём чистую функцию pageCss из компонента и зовём её напрямую.
  const source = fs.readFileSync(COMPONENT, "utf8");
  const start = source.indexOf("function pageCss(");
  assert.ok(start > 0, "в компоненте должна быть функция pageCss");
  const end = source.indexOf("\n}\n", start);
  assert.ok(end > start, "не удалось найти конец функции pageCss");
  const snippet = source.slice(start, end + 3);
  const js = ts.transpileModule(snippet, {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const pageCss = new Function(`${js}; return pageCss;`)();

  const tape = pageCss("tape");
  assert.match(tape, /@page\s*\{[^}]*size:\s*60mm\s+40mm/, "страница 60×40 мм");
  assert.match(tape, /@page\s*\{[^}]*margin:\s*0/, "поля страницы — ноль");
  assert.match(tape, /@media\s+print/, "правило действует только при печати");

  // Фирменная этикетка — тот же физический размер.
  assert.match(pageCss("brand"), /@page\s*\{[^}]*size:\s*60mm\s+40mm/);
  // Лист A4 — отдельный размер.
  assert.match(pageCss("sheet"), /@page\s*\{[^}]*size:\s*A4/);
});

/* ── разбиение на страницы ───────────────────────────────────────── */

test("область печати не стоит position: absolute", () => {
  // Именно absolute ломал разбиение на страницы: часть этикеток
  // терялась, между ними появлялись пустые листы.
  const areas = [
    ".qrprint__tape",
    ".qrprint__brand",
    ".qrprint__single",
    ".qrprint__sheet",
  ];
  for (const area of areas) {
    for (const rule of printRules(area).split("}")) {
      if (!rule.includes("qrprint-mode")) continue;
      assert.ok(
        !/position:\s*absolute/.test(rule),
        `в print-CSS не должно быть position: absolute (${area}): ${rule.trim().slice(0, 120)}`,
      );
    }
  }
});

test("каждая этикетка — отдельная страница, у последней разрыва нет", () => {
  const label = printRules(".qrprint__tape-label");
  assert.match(label, /break-after:\s*page/, "после этикетки — новая страница");
  assert.match(label, /break-inside:\s*avoid/, "этикетку нельзя рвать пополам");

  const last = printRules(".qrprint__tape-label:last-child");
  assert.match(
    last,
    /break-after:\s*auto/,
    "у последней этикетки разрыва быть не должно — иначе пустая этикетка в конце",
  );
});

/* ── изоляция области печати ─────────────────────────────────────── */

test("из потока печати убирается всё, кроме области печати", () => {
  const all = printBlocks.join("\n");
  assert.ok(
    /body\.qrprint-mode[^{]*\.no-print[^{]*\{[^}]*display:\s*none\s*!important/.test(
      all,
    ),
    "служебные блоки (фильтры, список товаров) должны убираться из печати",
  );
  assert.ok(
    /body\.qrprint-mode[^{]*\.qrprint\s*>\s*\*:not\(/.test(all),
    "внутри блока печати должен остаться только блок с этикетками",
  );
  assert.ok(
    !/body\.qrprint-mode\s+\*\s*\{[^}]*visibility:\s*hidden/.test(all),
    "скрывать через visibility:hidden нельзя: скрытое занимает высоту " +
      "и сдвигает этикетки — появляются пустые листы",
  );
});

/* ── размер и центрирование этикетки ─────────────────────────────── */

test("этикетка — ровно 60×40 мм, содержимое по центру", () => {
  const label = css.match(/\.qrprint__tape-label\s*\{[^}]*\}/);
  assert.ok(label, "нужно правило .qrprint__tape-label");
  const text = label[0];
  assert.match(text, /width:\s*var\(--tape-w\)/, "ширина — из --tape-w (60 мм)");
  assert.match(text, /height:\s*var\(--tape-h\)/, "высота — из --tape-h (40 мм)");
  assert.match(text, /box-sizing:\s*border-box/, "размеры — с учётом полей");
  assert.match(
    text,
    /justify-content:\s*center/,
    "содержимое этикетки — по вертикали по центру",
  );
  assert.match(
    text,
    /align-items:\s*center/,
    "содержимое этикетки — по горизонтали по центру",
  );
  assert.match(text, /overflow:\s*hidden/, "содержимое не вылезает за этикетку");

  // Размеры задаёт компонент: 60×40 мм.
  const source = fs.readFileSync(COMPONENT, "utf8");
  assert.match(source, /widthMm:\s*60/, "ширина термоэтикетки — 60 мм");
  assert.match(source, /heightMm:\s*40/, "высота термоэтикетки — 40 мм");
});
