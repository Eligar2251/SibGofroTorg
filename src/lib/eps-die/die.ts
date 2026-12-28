// =========================================================
// FILE: src/lib/eps-die/die.ts
// Развёртка штанцформы из EPS: линии в миллиметрах и их назначение.
//
// Файл хранит только линии и цвета. Что из них рез, а что биговка,
// программа угадывает (по названию краски и по форме), а человек может
// поправить: для всего цвета сразу или для одной линии.
//
// Модуль чистый: чтение идёт в браузере, проверка — на сервере и в тестах.
// Размеры заготовки считает die-geometry.ts.
// =========================================================

import { EpsReadError } from "./ps-core";
import { readPostScript } from "./ps-operators";
import type { PsPaint } from "./ps-vm";
import { closedSubpath, flattenLine, polylineLength, traceOutlines, type LineSegments, type Outline } from "./die-geometry";
import { LINE_ROLES, styleKey, type DieDrawing, type DieLine, type DieStyle, type LineRole } from "./die-types";

export { EpsReadError };
export * from "./die-types";

export interface EpsReadResult {
  drawing: DieDrawing;
  /** На что обратить внимание при проверке. */
  notes: string[];
}

export const MAX_DIE_LINES = 20_000;
export const MAX_DIE_STYLES = 60;
/** Размер записи штанцформы: больше сервер не примет. */
export const MAX_DIE_BYTES = 3_500_000;

const MM_PER_POINT = 25.4 / 72;

const round = (v: number) => Math.round(v * 1000) / 1000 || 0;

// ─── EPS → линии в миллиметрах ─────────────────────────────

/** Все точки контура (для кривых — опорные тоже). */
function bounds(paints: readonly PsPaint[]): { left: number; top: number } {
  let left = Infinity;
  let top = -Infinity;
  for (const paint of paints) {
    for (const sub of paint.subpaths) {
      for (const points of [sub.start as number[], ...sub.segments]) {
        for (let i = 0; i < points.length; i += 2) {
          left = Math.min(left, points[i]);
          top = Math.max(top, points[i + 1]);
        }
      }
    }
  }
  return { left, top };
}

function toDrawing(paints: readonly PsPaint[]): DieDrawing {
  const { left, top } = bounds(paints);
  // Ось Y в EPS смотрит вверх, на экране — вниз.
  const x = (v: number) => round((v - left) * MM_PER_POINT);
  const y = (v: number) => round((top - v) * MM_PER_POINT);

  const styles: DieStyle[] = [];
  const styleIndex = new Map<string, number>();
  const lines: DieLine[] = [];
  const seen = new Set<string>();

  for (const paint of paints) {
    const style: DieStyle = {
      color: paint.color,
      spot: paint.spot.slice(0, 80),
      width: Math.round(paint.width * MM_PER_POINT * 100) / 100,
      dash: paint.dash.slice(0, 12).map((v) => Math.round(v * MM_PER_POINT * 100) / 100),
      fill: paint.kind === "fill",
      role: "skip",
    };
    const key = styleKey(style);
    let s = styleIndex.get(key);
    if (s === undefined) {
      s = styles.length;
      if (s >= MAX_DIE_STYLES) {
        throw new EpsReadError(
          "В файле слишком много разных цветов — это рисунок, а не штанцформа",
        );
      }
      styles.push(style);
      styleIndex.set(key, s);
    }
    for (const sub of paint.subpaths) {
      let last = `${x(sub.start[0])} ${y(sub.start[1])}`;
      const first = last;
      let d = `M${last}`;
      let drawn = 0;
      for (const p of sub.segments) {
        const end = `${x(p[p.length - 2])} ${y(p[p.length - 1])}`;
        if (p.length === 2) {
          // Точка поверх точки ничего не рисует.
          if (end === last) continue;
          d += `L${end}`;
        } else d += `C${x(p[0])} ${y(p[1])} ${x(p[2])} ${y(p[3])} ${end}`;
        drawn += 1;
        last = end;
      }
      if (!drawn) continue;
      if (sub.closed) d += "Z";
      // Одну и ту же линию часто кладут в файл дважды — длина бы удвоилась.
      const id = `${s}|${sub.closed || first === last ? "o" : ""}|${d.replace("Z", "")}`;
      if (seen.has(id)) continue;
      seen.add(id);
      lines.push({ s, d });
      if (lines.length > MAX_DIE_LINES) {
        throw new EpsReadError(
          "В файле слишком много линий — это рисунок, а не штанцформа",
        );
      }
    }
  }
  return { version: 1, styles, lines };
}

/** Читает EPS: линии в миллиметрах с предложенным назначением. */
export function readEpsDie(bytes: Uint8Array): EpsReadResult {
  const { paints, problems, textCount } = readPostScript(bytes);
  // Белое без названия краски — подложка: на чертеже её не видно.
  const visible = paints.filter((p) => p.spot || p.color !== "#ffffff");
  if (!visible.length) {
    throw new EpsReadError(
      problems.length
        ? `Не удалось прочитать линии. Файл использует незнакомые команды: ${problems.slice(0, 3).join("; ")}`
        : "В файле нет линий. Возможно, штанцформа вставлена картинкой — нужен векторный EPS",
    );
  }
  const drawing = toDrawing(visible);
  if (!drawing.lines.length) throw new EpsReadError("В файле нет линий");
  const notes = guessRoles(drawing);
  if (problems.length) {
    notes.push(
      `Часть команд файла не выполнена (${problems.slice(0, 3).join("; ")}). Сверьте чертёж с оригиналом: линий может не хватать.`,
    );
  }
  if (textCount) {
    notes.push("Надписи шрифтом не показаны — на размеры развёртки они не влияют.");
  }
  return { drawing, notes };
}

// ─── Назначение линий ──────────────────────────────────────

const NAMED: ReadonlyArray<[LineRole, RegExp]> = [
  ["perf", /perf|перф/i],
  ["crease", /crease|fold|scor|bend|rill|biga|биг|сгиб|фальц/i],
  ["skip", /dimension|\bdim\b|annot|text|bleed|print|glue|размер|текст|печат|клей/i],
  ["cut", /cut|die|knife|stanz|contour|thru|рез|нож|вырубк|контур|штан/i],
];

function namedRole(style: DieStyle): LineRole | null {
  if (!style.spot) return null;
  return NAMED.find(([, pattern]) => pattern.test(style.spot))?.[0] ?? null;
}

function segmentsOf(drawing: DieDrawing, use: (line: DieLine, i: number) => boolean): LineSegments[] {
  const out: LineSegments[] = [];
  drawing.lines.forEach((line, i) => {
    if (use(line, i)) out.push({ line: i, points: flattenLine(line.d) });
  });
  return out;
}

function largest(outlines: readonly Outline[]): Outline | null {
  return outlines.reduce<Outline | null>((best, o) => (!best || o.area > best.area ? o : best), null);
}

/** Меньше этого контуром заготовки не считаем, мм². */
const MIN_FIGURE = 100;

/** Предлагает назначение линий и пишет его в чертёж. */
function guessRoles(drawing: DieDrawing): string[] {
  const { styles, lines } = drawing;
  const notes: string[] = [];
  const open: number[] = [];
  styles.forEach((style, s) => {
    const named = namedRole(style);
    if (named) style.role = named;
    else if (!style.fill) open.push(s);
  });

  // Весь файл из заливок: контур обведён не был, берём края заливок.
  if (styles.every((style) => style.fill && style.role === "skip")) {
    for (const style of styles) style.role = "cut";
    notes.push("В файле только закрашенные фигуры без линий: их края приняты за рез.");
    return notes;
  }

  if (!styles.some((style) => style.role === "cut")) {
    // Рез — цвет, который сам по себе замыкает самую большую фигуру.
    const closed = open
      .flatMap((s) => {
        const { outlines } = traceOutlines(segmentsOf(drawing, (l) => l.s === s));
        const figures = outlines.filter((o) => o.area > MIN_FIGURE);
        const outline = largest(figures);
        return outline ? [{ s, outline, figures: figures.length }] : [];
      })
      .sort((a, b) => b.outline.area - a.outline.area);
    const [first, second] = closed;
    if (first) {
      // Простой прямоугольник вокруг всего остального — рамка листа.
      const isFrame =
        second &&
        first.figures === 1 &&
        second.outline.area > first.outline.area * 0.2 &&
        lines.filter((l) => l.s === first.s).length <= 4 &&
        first.outline.polygon.length <= 6 &&
        second.outline.lines.size + second.outline.polygon.length > 10;
      styles[(isFrame ? second : first).s].role = "cut";
      if (isFrame) open.splice(open.indexOf(first.s), 1);
    } else if (open.length) {
      // Ни один цвет не замкнут сам: рез — то, что идёт по внешнему краю.
      const all = traceOutlines(segmentsOf(drawing, (l) => open.includes(l.s)));
      const edge = new Set(all.outlines.flatMap((o) => [...o.boundary.keys()]));
      const share = open.map((s) => {
        const own = lines.map((l, i) => (l.s === s ? i : -1)).filter((i) => i >= 0);
        return own.filter((i) => edge.has(i)).length / own.length;
      });
      const best = Math.max(...share);
      open.forEach((s, i) => {
        if (share[i] >= Math.max(0.3, best / 2)) styles[s].role = "cut";
      });
      if (best < 0.3) styles[open[0]].role = "cut";
    }
  }

  const cuts = traceOutlines(
    segmentsOf(drawing, (l) => styles[l.s].role === "cut"),
  ).outlines.filter((o) => o.area > MIN_FIGURE);
  const inside = (i: number) => {
    if (!cuts.length) return true;
    // Три места: одно может попасть ровно в прорезь между клапанами.
    const points = flattenLine(lines[i].d);
    const hits = [0.23, 0.41, 0.73].filter((share) => {
      const [x, y] = pointAt(points, share);
      return cuts.some((o) => o.contains(x, y));
    });
    return hits.length >= 2;
  };

  for (const s of open) {
    const style = styles[s];
    if (style.role !== "skip") continue;
    const own = lines.map((l, i) => (l.s === s ? i : -1)).filter((i) => i >= 0);
    if (own.filter(inside).length < own.length / 2) continue;
    const loops = !style.dash.length && own.every((i) => closedSubpath(lines[i].d));
    style.role = loops ? "cut" : "crease";
  }

  // Всё одним цветом: внутренние прямые — скорее всего, биговка.
  const cutStyles = styles.filter((style) => style.role === "cut");
  if (cuts.length && cutStyles.length === 1 && !styles.some((s) => s.role === "crease" || s.role === "perf")) {
    const cut = styles.indexOf(cutStyles[0]);
    const { outlines } = traceOutlines(segmentsOf(drawing, (l) => l.s === cut));
    // Биговка может задевать край на дне прорези: такой край — короткий.
    const onEdge = (i: number, length: number) =>
      outlines.some((o) => (o.boundary.get(i) ?? 0) > length * 0.5);
    let changed = 0;
    lines.forEach((line, i) => {
      if (line.s !== cut || line.d.includes("C") || closedSubpath(line.d)) return;
      if (onEdge(i, polylineLength(flattenLine(line.d)))) return;
      if (!inside(i)) return;
      line.role = "crease";
      changed += 1;
    });
    if (changed) {
      notes.push(
        "Рез и биговка в файле одного цвета. Прямые линии внутри контура приняты за биговку — проверьте прорези и замки.",
      );
    }
  }
  return notes;
}

/** Точка линии на этой доле её длины. */
function pointAt(points: readonly number[], share: number): [number, number] {
  let left = polylineLength(points) * share;
  for (let i = 2; i < points.length; i += 2) {
    const [ax, ay, bx, by] = [points[i - 2], points[i - 1], points[i], points[i + 1]];
    const length = Math.hypot(bx - ax, by - ay);
    if (length > 0 && left <= length) {
      const t = left / length;
      return [ax + (bx - ax) * t, ay + (by - ay) * t];
    }
    left -= length;
  }
  return [points[0], points[1]];
}

// ─── Масштаб и проверка данных ─────────────────────────────

/** Чертёж бывает сохранён не в натуральную величину (1:2, 1:10…). */
export function scaleDrawing(drawing: DieDrawing, k: number): DieDrawing {
  if (k === 1) return drawing;
  return {
    ...drawing,
    lines: drawing.lines.map((line) => ({
      ...line,
      d: line.d.replace(/-?\d+(\.\d+)?/g, (v) => String(round(Number(v) * k))),
    })),
    ...(drawing.creaseMeta
      ? {
          creaseMeta: drawing.creaseMeta.map((m) => ({
            ...m,
            x1: round(m.x1 * k), y1: round(m.y1 * k),
            x2: round(m.x2 * k), y2: round(m.y2 * k),
          })),
        }
      : {}),
  };
}

const PATH = /^M-?[\d.]+ -?[\d.]+(L-?[\d.]+ -?[\d.]+|C-?[\d.]+( -?[\d.]+){5})+Z?$/;
const ROLE_IDS = new Set<unknown>(LINE_ROLES.map((r) => r.id));

/** Проверяет чертёж, пришедший из браузера или из базы. */
export function parseDieDrawing(raw: unknown): DieDrawing | null {
  const src = raw as Partial<DieDrawing> | null;
  if (!src || typeof src !== "object" || !Array.isArray(src.styles) || !Array.isArray(src.lines)) {
    return null;
  }
  if (!src.lines.length || src.lines.length > MAX_DIE_LINES || src.styles.length > MAX_DIE_STYLES) {
    return null;
  }
  const amount = (v: unknown) => Math.min(1000, Math.max(0, Number(v) || 0));
  const styles = src.styles.map((style): DieStyle => ({
    color: /^#[0-9a-f]{6}$/.test(String(style?.color)) ? style.color : "#000000",
    spot: String(style?.spot ?? "").slice(0, 80),
    width: amount(style?.width),
    dash: Array.isArray(style?.dash) ? style.dash.slice(0, 12).map(amount) : [],
    fill: style?.fill === true,
    role: ROLE_IDS.has(style?.role) ? style.role : "skip",
  }));
  const lines: DieLine[] = [];
  for (const line of src.lines) {
    const s = Number(line?.s);
    if (!styles[s] || typeof line.d !== "string" || !PATH.test(line.d)) return null;
    lines.push({ s, d: line.d, ...(ROLE_IDS.has(line.role) ? { role: line.role } : {}) });
  }
  // Ручные углы сгибов из CAD: отрезки с любыми из angle/stage/lid.
  const creaseMeta: DieDrawing["creaseMeta"] = [];
  if (Array.isArray(src.creaseMeta)) {
    for (const raw of src.creaseMeta.slice(0, 10000)) {
      if (!raw || typeof raw !== "object") continue;
      const m = raw as unknown as Record<string, unknown>;
      const x1 = Number(m.x1), y1 = Number(m.y1), x2 = Number(m.x2), y2 = Number(m.y2);
      if (![x1, y1, x2, y2].every(Number.isFinite)) continue;
      const entry: NonNullable<DieDrawing["creaseMeta"]>[number] = {
        x1: round(x1), y1: round(y1), x2: round(x2), y2: round(y2),
      };
      if (Number.isFinite(Number(m.angle))) {
        entry.angle = Math.min(180, Math.max(-180, Number(m.angle)));
      }
      if (Number.isFinite(Number(m.stage))) {
        entry.stage = Math.min(20, Math.max(1, Math.round(Number(m.stage))));
      }
      if (typeof m.lid === "boolean") entry.lid = m.lid;
      if (entry.angle !== undefined || entry.stage !== undefined || entry.lid !== undefined) {
        creaseMeta.push(entry);
      }
    }
  }
  const viewOpenRaw = Number(src.viewOpen);
  return {
    version: 1,
    styles,
    lines,
    ...(creaseMeta.length ? { creaseMeta } : {}),
    ...(Number.isFinite(viewOpenRaw) ? { viewOpen: Math.min(120, Math.max(0, viewOpenRaw)) } : {}),
  };
}

