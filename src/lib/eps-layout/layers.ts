// =========================================================
// FILE: src/lib/eps-layout/layers.ts
// Слои линий из EPS для раскладки заготовок на листе.
//
// Штанцы приходят из Illustrator: линии лежат в слоях R (рез), B (биговка)
// и RAM (рамка штанцформы). Такие файлы читаем по слоям. Если слоёв нет,
// файл разбирает общий читатель EPS, а «слоями» становятся рез и биговка,
// которые он определил сам.
// =========================================================

import { LINE_ROLES, readEpsDie, roleOf } from "@/lib/eps-die/die";
import { EpsReadError } from "@/lib/eps-die/ps-core";

/** Линии в записи SVG, миллиметры, ось Y вниз. Одна строка — один контур. */
export interface EpsLayer {
  name: string;
  lines: string[];
}

const MM_PER_POINT = 25.4 / 72;
const NUMBER = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;
const TOKEN = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?|[A-Za-z*][A-Za-z0-9_*]*|[[\]/]/g;

const mm = (v: number) => String(Math.round(v * MM_PER_POINT * 1000) / 1000 || 0);
const point = (x: number, y: number) => `${mm(x)} ${mm(-y)}`;

/** Названия слоёв бывают русскими и в UTF-8, и в кодировке Windows. */
function decode(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1251").decode(bytes);
  }
}

/** Команды Illustrator: все координаты абсолютные, заглавная буква — угол,
 *  строчная — гладкая точка; на форму линии это не влияет. */
function readLines(source: string): string[] {
  const tokens =
    source
      .replace(/%[^\r\n]*/g, " ")
      .replace(/\((?:\\[\s\S]|[^\\)])*\)/g, " ")
      .match(TOKEN) ?? [];
  const out: string[] = [];
  let path: string[] = [];
  let numbers: number[] = [];
  let current: [number, number] | null = null;

  const add = (text: string, x: number, y: number) => {
    path[path.length - 1] += text;
    current = [x, y];
  };
  const close = () => {
    const last = path.length - 1;
    if (last >= 0 && /[LC]/.test(path[last]) && !path[last].endsWith("Z")) path[last] += "Z";
  };
  const paint = (visible: boolean) => {
    if (visible) out.push(...path.filter((d) => /[LC]/.test(d)));
    path = [];
    current = null;
  };

  for (const token of tokens) {
    if (NUMBER.test(token)) {
      numbers.push(Number(token));
      continue;
    }
    const n = numbers;
    numbers = [];
    const take = (count: number) => (n.length >= count ? n.slice(-count) : null);
    switch (token) {
      case "m":
      case "moveto": {
        const v = take(2);
        if (!v) break;
        path.push(`M${point(v[0], v[1])}`);
        current = [v[0], v[1]];
        break;
      }
      case "l":
      case "L":
      case "lineto": {
        const v = take(2);
        if (v && current) add(`L${point(v[0], v[1])}`, v[0], v[1]);
        break;
      }
      case "c":
      case "C":
      case "curveto": {
        const v = take(6);
        if (!v || !current) break;
        add(`C${point(v[0], v[1])} ${point(v[2], v[3])} ${point(v[4], v[5])}`, v[4], v[5]);
        break;
      }
      case "v":
      case "V": {
        const v = take(4);
        if (!v || !current) break;
        add(`C${point(...(current as [number, number]))} ${point(v[0], v[1])} ${point(v[2], v[3])}`, v[2], v[3]);
        break;
      }
      case "y":
      case "Y": {
        const v = take(4);
        if (!v || !current) break;
        add(`C${point(v[0], v[1])} ${point(v[2], v[3])} ${point(v[2], v[3])}`, v[2], v[3]);
        break;
      }
      case "h":
      case "closepath":
        close();
        break;
      case "s":
      case "b":
      case "f":
      case "fill":
        close();
        paint(true);
        break;
      case "S":
      case "B":
      case "F":
      case "stroke":
        paint(true);
        break;
      // Не линии заготовки: направляющие, обтравка и контуры без обводки.
      case "*":
      case "n":
      case "N":
      case "newpath":
        paint(false);
        break;
    }
  }
  return out;
}

function readNamedLayers(text: string): EpsLayer[] {
  const layers: EpsLayer[] = [];
  // Только с начала строки: в служебной части файла метка бывает в кавычках.
  for (const [, block] of text.matchAll(/^%AI5_BeginLayer([\s\S]*?)^%AI5_EndLayer/gm)) {
    const title = block.match(/\(((?:\\[\s\S]|[^\\)])*)\)\s*Ln\b/);
    const lines = readLines(title ? block.slice((title.index ?? 0) + title[0].length) : block);
    if (!lines.length) continue;
    const base = title?.[1].trim() || `Слой ${layers.length + 1}`;
    let name = base;
    for (let i = 2; layers.some((l) => l.name === name); i += 1) name = `${base} (${i})`;
    layers.push({ name, lines });
  }
  return layers;
}

export function readEpsLayers(bytes: Uint8Array): EpsLayer[] {
  const named = readNamedLayers(decode(bytes));
  if (named.length) return named;

  const { drawing } = readEpsDie(bytes);
  const layers = LINE_ROLES.map((role) => ({
    name: role.id === "skip" ? "Прочие линии" : role.label,
    lines: drawing.lines.filter((line) => roleOf(drawing, line) === role.id).map((line) => line.d),
  })).filter((layer) => layer.lines.length);
  if (!layers.length) throw new EpsReadError("В файле нет линий");
  return layers;
}

/** Какие слои взять за рез и биговку. Пустая биговка — не нашлась. */
export function guessLayers(layers: readonly EpsLayer[]): { cut: string; crease: string } {
  const find = (exact: RegExp, similar: RegExp) =>
    (layers.find((l) => exact.test(l.name)) ?? layers.find((l) => similar.test(l.name)))?.name;
  const crease = find(/^B$/i, /crease|fold|biga|биг|сгиб/i) ?? "";
  const cut =
    find(/^R$/i, /cut|knife|rez|рез|нож|контур/i) ??
    layers.find((l) => l.name !== crease && !/^RAM/i.test(l.name))?.name ??
    layers[0]?.name ??
    "";
  return { cut, crease };
}
