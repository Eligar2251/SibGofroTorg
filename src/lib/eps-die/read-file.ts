// =========================================================
// FILE: src/lib/eps-die/read-file.ts
// Штанц из файла EPS — с учётом слоёв Illustrator.
//
// Штанцы приходят из Illustrator: линии лежат в слоях R (рез), B (биговка)
// и RAM (рамка штанцформы). Такие файлы читаем по слоям: каждый слой —
// отдельный вид линий с понятным назначением. Если слоя реза по имени не
// видно, файл разбирает общий читатель EPS — по цвету и форме линий.
// =========================================================

import { MAX_DIE_LINES, MAX_DIE_STYLES, readEpsDie, type DieDrawing, type LineRole } from "./die";
import { EpsReadError } from "./ps-core";

/** Линии в записи SVG, миллиметры, ось Y вниз. Одна строка — один контур. */
interface EpsLayer {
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

const CUT = [/^R$/i, /cut|knife|rez|рез|нож|контур/i];
const CREASE = [/^B$/i, /crease|fold|biga|биг|сгиб/i];
const PERF = /perf|перф/i;
const COLORS: Record<LineRole, string> = {
  cut: "#c62828",
  crease: "#1565c0",
  perf: "#2e7d32",
  skip: "#9e9e9e",
};

const findLayer = (layers: readonly EpsLayer[], names: readonly RegExp[]) => {
  for (const name of names) {
    const found = layers.find((l) => name.test(l.name));
    if (found) return found;
  }
  return undefined;
};

function drawingOf(layers: readonly EpsLayer[], cut: EpsLayer): DieDrawing {
  const total = layers.reduce((sum, l) => sum + l.lines.length, 0);
  if (total > MAX_DIE_LINES || layers.length > MAX_DIE_STYLES) {
    throw new EpsReadError("В файле слишком много линий или слоёв — оставьте только линии штанца");
  }
  const crease = findLayer(layers, CREASE);
  const roleOfLayer = (layer: EpsLayer): LineRole => {
    if (layer === cut) return "cut";
    if (layer === crease) return "crease";
    return PERF.test(layer.name) ? "perf" : "skip";
  };
  return {
    version: 1,
    styles: layers.map((layer) => {
      const role = roleOfLayer(layer);
      return { color: COLORS[role], spot: layer.name.slice(0, 80), width: 0.2, dash: [], fill: false, role };
    }),
    lines: layers.flatMap((layer, s) => layer.lines.map((d) => ({ s, d }))),
  };
}

/** Читает EPS: линии в миллиметрах и их назначение. */
export function readEpsFile(bytes: Uint8Array): { drawing: DieDrawing; notes: string[] } {
  const layers = readNamedLayers(decode(bytes));
  const cut = findLayer(layers, CUT);
  if (cut) return { drawing: drawingOf(layers, cut), notes: [] };
  try {
    return readEpsDie(bytes);
  } catch (e) {
    const first = layers.find((l) => !/^RAM/i.test(l.name)) ?? layers[0];
    if (!first) throw e;
    return {
      drawing: drawingOf(layers, first),
      notes: [`Слоя «R» в файле нет: за рез взят слой «${first.name}». Проверьте назначение линий.`],
    };
  }
}
