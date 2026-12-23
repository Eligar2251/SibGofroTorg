// =========================================================
// FILE: src/lib/eps-layout/simplify.ts
// Упрощённые заготовки для подбора раскладки: только внешний контур, без
// внутренних резов, а скругления — немногими отрезками. Перебор ускоряется
// в десятки раз. Зазор на время подбора увеличивается на SLACK, поэтому
// настоящие линии ближе заданного не встанут.
// =========================================================

import { buildBlank, topOutlines, type Blank, type Blanks, type Sheet } from "./layout";

type Point = readonly [number, number];

/** Насколько упрощённый контур может отойти от настоящего, мм. */
const DEVIATION = 0.1;
/** Контур с меньшим числом точек не упрощаем: он и так быстрый. */
const FEW_POINTS = 60;

function distance([x, y]: Point, [ax, ay]: Point, [bx, by]: Point): number {
  const [dx, dy] = [bx - ax, by - ay];
  const length = dx * dx + dy * dy;
  const t = length ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / length)) : 0;
  return Math.hypot(ax + t * dx - x, ay + t * dy - y);
}

/** Дуглас — Пекер без рекурсии: точки, без которых отклонение больше limit. */
function reduce(points: readonly Point[], limit: number): Point[] {
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, points.length - 1]];
  for (let range = stack.pop(); range; range = stack.pop()) {
    const [from, to] = range;
    let [worst, at] = [limit, -1];
    for (let i = from + 1; i < to; i += 1) {
      const d = distance(points[i], points[from], points[to]);
      if (d > worst) [worst, at] = [d, i];
    }
    if (at < 0) continue;
    keep[at] = 1;
    stack.push([from, at], [at, to]);
  }
  return points.filter((_, i) => keep[i]);
}

/** Крайние точки остаются на месте: габарит не меняется. */
function reduceOutline(polygon: readonly Point[], limit: number): Point[] {
  const extreme = (value: (p: Point) => number) =>
    polygon.reduce((best, p, i) => (value(p) < value(polygon[best]) ? i : best), 0);
  const corners = [
    ...new Set([
      extreme(([x]) => x),
      extreme(([x]) => -x),
      extreme(([, y]) => y),
      extreme(([, y]) => -y),
    ]),
  ].sort((a, b) => a - b);
  const around = [...polygon.slice(corners[0]), ...polygon.slice(0, corners[0] + 1)];
  const stops = [...corners.map((c) => c - corners[0]), polygon.length];
  return stops.slice(1).flatMap((to, i) => reduce(around.slice(stops[i], to + 1), limit).slice(1));
}

const isExact = (blank: Blank) =>
  topOutlines(blank.shapes[0].outlines).every((o) => o.polygon.length <= FEW_POINTS);

const ready = new WeakMap<Blank, Blank>();

function simplify(blank: Blank): Blank {
  const known = ready.get(blank);
  if (known) return known;
  const { segments, outlines } = blank.shapes[0];
  const top = topOutlines(outlines);
  let result = blank;
  if (top.length) {
    const path = (points: readonly Point[]) =>
      points.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(4)} ${y.toFixed(4)}`).join("");
    const lines = top.map((o) => `${path(reduceOutline(o.polygon, isExact(blank) ? 1e-4 : DEVIATION))}Z`);
    // Линии, которые торчат наружу из контура, тоже занимают место.
    for (const s of segments) {
      const middle: Point = [(s.ax + s.bx) / 2, (s.ay + s.by) / 2];
      const inside = top.some(
        (o) =>
          o.contains(...middle) ||
          o.polygon.some((p, i) => distance(middle, p, o.polygon[(i + 1) % o.polygon.length]) < 0.05),
      );
      if (!inside) lines.push(path([[s.ax, s.ay], [s.bx, s.by]]));
    }
    try {
      const simple = buildBlank({
        version: 1,
        styles: [{ role: "cut", color: "#000000", spot: "", width: 0.2, dash: [], fill: false }],
        lines: lines.map((d) => ({ s: 0, d })),
      });
      if (Math.abs(simple.w - blank.w) < 0.01 && Math.abs(simple.h - blank.h) < 0.01) {
        result = simple;
      }
    } catch {
      // Контур выродился — считаем по настоящему.
    }
  }
  ready.set(blank, result);
  return result;
}

/** Заготовки ids и лист для подбора. */
export function forPacking(
  blanks: Blanks,
  ids: Iterable<string>,
  sheet: Sheet,
): { blanks: Blanks; sheet: Sheet } {
  const exact = [...new Set(ids)].every((id) => isExact(blanks.get(id)!));
  return {
    blanks: {
      has: (id) => blanks.has(id),
      get: (id) => {
        const blank = blanks.get(id);
        return blank && simplify(blank);
      },
    },
    sheet: exact ? sheet : { ...sheet, gap: sheet.gap + 2 * DEVIATION },
  };
}
