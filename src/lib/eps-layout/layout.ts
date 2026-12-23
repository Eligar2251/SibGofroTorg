// =========================================================
// FILE: src/lib/eps-layout/layout.ts
// Раскладка заготовок на листе: повороты, зазор, прилипание, сетка.
// Модуль чистый, его проверяют тесты.
// =========================================================

import { flattenLine, traceOutlines, type Outline } from "@/lib/eps-die/die-geometry";
import type { EpsLayer } from "./layers";

export type Rotation = 0 | 90 | 180 | 270;
export const ROTATIONS: readonly Rotation[] = [0, 90, 180, 270];

export interface Piece {
  id: string;
  /** Левый верхний угол габарита на листе, мм. */
  x: number;
  y: number;
  rotation: Rotation;
}

export interface Sheet {
  w: number;
  h: number;
  /** Наименьшее расстояние между линиями реза соседних заготовок, мм. */
  gap: number;
}

interface Segment {
  ax: number;
  ay: number;
  bx: number;
  by: number;
}

/** Заготовка в одном из поворотов, левый верхний угол в нуле. */
export interface Shape {
  w: number;
  h: number;
  /** Преобразование исходных линий в это положение. */
  transform: string;
  segments: Segment[];
  outlines: Outline[];
  /** Закрашиваемая область: по ней заготовку берут мышью. */
  area: string;
  /** Точки чуть внутри контура — по ним видно наложение. */
  inner: Array<[number, number]>;
}

export interface Blank {
  cut: string[];
  w: number;
  h: number;
  shapes: Record<Rotation, Shape>;
}

/** Линии ближе этого к пересечению считаем касанием, мм. */
const TOLERANCE = 0.05;
/** С какого расстояния заготовка прилипает к соседней, мм. */
const SNAP_RADIUS = 16;
const INSET = 0.2;

const num = (v: number) => String(Math.round(v * 1000) / 1000 || 0);

export function buildBlank(layer: EpsLayer): Blank {
  const flat = layer.lines.map(flattenLine);
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const points of flat) {
    for (let i = 0; i < points.length; i += 2) {
      left = Math.min(left, points[i]);
      right = Math.max(right, points[i]);
      top = Math.min(top, points[i + 1]);
      bottom = Math.max(bottom, points[i + 1]);
    }
  }
  const w = right - left;
  const h = bottom - top;
  if (!(w > 1 && h > 1)) {
    throw new Error(`В слое «${layer.name}» нет контура заготовки`);
  }

  const shape = (rotation: Rotation): Shape => {
    const turn = (x: number, y: number): [number, number] => {
      if (rotation === 90) return [h - y, x];
      if (rotation === 180) return [w - x, h - y];
      if (rotation === 270) return [y, w - x];
      return [x, y];
    };
    const shift = { 0: [0, 0], 90: [h, 0], 180: [w, h], 270: [0, w] }[rotation];
    const lines = flat.map((points) => {
      const out: number[] = [];
      for (let i = 0; i < points.length; i += 2) out.push(...turn(points[i] - left, points[i + 1] - top));
      return out;
    });
    const segments: Segment[] = [];
    for (const p of lines) {
      for (let i = 2; i < p.length; i += 2) {
        const s = { ax: p[i - 2], ay: p[i - 1], bx: p[i], by: p[i + 1] };
        if (Math.hypot(s.bx - s.ax, s.by - s.ay) > 0.001) segments.push(s);
      }
    }
    const outlines = traceOutlines(lines.map((points, line) => ({ line, points }))).outlines.filter(
      (o) => o.area > 100,
    );
    return {
      w: rotation % 180 ? h : w,
      h: rotation % 180 ? w : h,
      transform: `translate(${num(shift[0])} ${num(shift[1])}) rotate(${rotation}) translate(${num(-left)} ${num(-top)})`,
      segments,
      outlines,
      area: outlines
        .map((o) => `M${o.polygon.map(([x, y]) => `${num(x)} ${num(y)}`).join("L")}Z`)
        .join(""),
      inner: outlines.flatMap(innerPoints),
    };
  };
  return {
    cut: layer.lines,
    w,
    h,
    shapes: { 0: shape(0), 90: shape(90), 180: shape(180), 270: shape(270) },
  };
}

function innerPoints(outline: Outline): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  outline.polygon.forEach(([ax, ay], i) => {
    const [bx, by] = outline.polygon[(i + 1) % outline.polygon.length];
    const length = Math.hypot(bx - ax, by - ay);
    if (length < INSET) return;
    const [nx, ny] = [(-(by - ay) / length) * INSET, ((bx - ax) / length) * INSET];
    for (const t of [0.15, 0.5, 0.85]) {
      for (const side of [1, -1]) {
        const x = ax + (bx - ax) * t + nx * side;
        const y = ay + (by - ay) * t + ny * side;
        if (outline.contains(x, y)) out.push([x, y]);
      }
    }
  });
  return out;
}

// ─── Расстояния ────────────────────────────────────────────

const clamp = (v: number) => Math.min(1, Math.max(0, v));

/** Ближайшие точки двух отрезков. */
function closest(p: Segment, q: Segment): { dx: number; dy: number; distance: number } {
  const [ux, uy, vx, vy] = [p.bx - p.ax, p.by - p.ay, q.bx - q.ax, q.by - q.ay];
  const [rx, ry] = [p.ax - q.ax, p.ay - q.ay];
  const a = ux * ux + uy * uy;
  const e = vx * vx + vy * vy;
  const b = ux * vx + uy * vy;
  const c = ux * rx + uy * ry;
  const f = vx * rx + vy * ry;
  const det = a * e - b * b;
  let s = det > 1e-10 ? clamp((b * f - c * e) / det) : 0;
  let t = (b * s + f) / e;
  if (t < 0) {
    t = 0;
    s = clamp(-c / a);
  } else if (t > 1) {
    t = 1;
    s = clamp((b - c) / a);
  }
  const dx = p.ax + ux * s - q.ax - vx * t;
  const dy = p.ay + uy * s - q.ay - vy * t;
  return { dx, dy, distance: Math.hypot(dx, dy) };
}

/** Насколько концы отрезка p расходятся по разные стороны линии q. */
function depth(p: Segment, q: Segment): number {
  const [vx, vy] = [q.bx - q.ax, q.by - q.ay];
  const length = Math.hypot(vx, vy);
  const d1 = (vx * (p.ay - q.ay) - vy * (p.ax - q.ax)) / length;
  const d2 = (vx * (p.by - q.ay) - vy * (p.bx - q.ax)) / length;
  return d1 * d2 < 0 ? Math.min(Math.abs(d1), Math.abs(d2)) : 0;
}

/** Отрезки заготовки на листе, которые попадают в эту область. */
function placed(
  piece: Piece,
  shape: Shape,
  area: { x: number; y: number; w: number; h: number },
  reach: number,
): Segment[] {
  const out: Segment[] = [];
  for (const s of shape.segments) {
    const [ax, ay, bx, by] = [s.ax + piece.x, s.ay + piece.y, s.bx + piece.x, s.by + piece.y];
    if (Math.max(ax, bx) < area.x - reach || Math.min(ax, bx) > area.x + area.w + reach) continue;
    if (Math.max(ay, by) < area.y - reach || Math.min(ay, by) > area.y + area.h + reach) continue;
    out.push({ ax, ay, bx, by });
  }
  return out;
}

const boxOf = (piece: Piece, shape: Shape) => ({ x: piece.x, y: piece.y, w: shape.w, h: shape.h });

function boxesMeet(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
  gap: number,
): boolean {
  const reach = gap - 0.001;
  return (
    a.x + a.w + reach > b.x && b.x + b.w + reach > a.x && a.y + a.h + reach > b.y && b.y + b.h + reach > a.y
  );
}

function overlaps(a: Piece, b: Piece, blank: Blank, gap: number): boolean {
  const [sa, sb] = [blank.shapes[a.rotation], blank.shapes[b.rotation]];
  const [boxA, boxB] = [boxOf(a, sa), boxOf(b, sb)];
  if (!boxesMeet(boxA, boxB, gap)) return false;
  const near = placed(b, sb, boxA, gap);
  for (const p of placed(a, sa, boxB, gap)) {
    for (const q of near) {
      if (Math.max(p.ax, p.bx) + gap < Math.min(q.ax, q.bx)) continue;
      if (Math.max(q.ax, q.bx) + gap < Math.min(p.ax, p.bx)) continue;
      if (Math.max(p.ay, p.by) + gap < Math.min(q.ay, q.by)) continue;
      if (Math.max(q.ay, q.by) + gap < Math.min(p.ay, p.by)) continue;
      if (gap > TOLERANCE) {
        if (closest(p, q).distance < gap - TOLERANCE) return true;
      } else if (depth(p, q) > TOLERANCE && depth(q, p) > TOLERANCE) return true;
    }
  }
  // Без зазора линии могут лечь одна на другую и не пересечься:
  // тогда смотрим, не попала ли одна заготовка внутрь другой.
  const inside = (p: Piece, from: Shape, o: Piece, to: Shape) =>
    from.inner.some(([x, y]) =>
      to.outlines.some((outline) => outline.contains(x + p.x - o.x, y + p.y - o.y)),
    );
  return inside(a, sa, b, sb) || inside(b, sb, a, sa);
}

/** Заготовки, которые наложились или стоят ближе зазора. */
export function findCollisions(pieces: readonly Piece[], blank: Blank, gap: number): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i < pieces.length; i += 1) {
    for (let j = 0; j < i; j += 1) {
      if (out.has(pieces[i].id) && out.has(pieces[j].id)) continue;
      if (overlaps(pieces[i], pieces[j], blank, gap)) out.add(pieces[i].id).add(pieces[j].id);
    }
  }
  return out;
}

export function isOnSheet(piece: Piece, blank: Blank, sheet: Sheet): boolean {
  const { w, h } = blank.shapes[piece.rotation];
  return (
    piece.x >= -TOLERANCE &&
    piece.y >= -TOLERANCE &&
    piece.x + w <= sheet.w + TOLERANCE &&
    piece.y + h <= sheet.h + TOLERANCE
  );
}

/** Подводит заготовку к соседней: параллельные линии реза — ровно на зазор. */
export function snapPiece(moving: Piece, all: readonly Piece[], blank: Blank, gap: number): Piece {
  const shape = blank.shapes[moving.rotation];
  const reach = gap + SNAP_RADIUS;
  let best: { dx: number; dy: number; score: number } | null = null;
  for (const other of all) {
    if (other.id === moving.id) continue;
    const target = blank.shapes[other.rotation];
    if (!boxesMeet(boxOf(moving, shape), boxOf(other, target), reach)) continue;
    const near = placed(other, target, boxOf(moving, shape), reach);
    for (const p of placed(moving, shape, boxOf(other, target), reach)) {
      const [ux, uy] = [p.bx - p.ax, p.by - p.ay];
      for (const q of near) {
        const [vx, vy] = [q.bx - q.ax, q.by - q.ay];
        const cos = (ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy));
        if (Math.abs(cos) < 0.985) continue;
        const { dx, dy, distance } = closest(p, q);
        if (distance < 0.03 || distance > reach) continue;
        const score = Math.abs(distance - gap);
        if (best && score >= best.score) continue;
        const k = (gap - distance) / distance;
        best = { dx: dx * k, dy: dy * k, score };
      }
    }
  }
  return best ? { ...moving, x: moving.x + best.dx, y: moving.y + best.dy } : moving;
}

// ─── Расстановка по габаритам ──────────────────────────────

export interface Grid {
  rotation: Rotation;
  cols: number;
  rows: number;
}

/** Лучшая сетка из прямоугольников: все заготовки в одном повороте. */
export function bestGrid(blank: Blank, sheet: Sheet): Grid {
  const [straight, turned] = ([0, 90] as const).map((rotation) => {
    const { w, h } = blank.shapes[rotation];
    return {
      rotation,
      cols: Math.floor((sheet.w + sheet.gap) / (w + sheet.gap) + 1e-6),
      rows: Math.floor((sheet.h + sheet.gap) / (h + sheet.gap) + 1e-6),
    };
  });
  return turned.cols * turned.rows > straight.cols * straight.rows ? turned : straight;
}

/** Отступ от края: как зазор, но не в ущерб числу заготовок. */
const margin = (size: number, count: number, length: number, gap: number) =>
  Math.max(0, Math.min(gap, size - count * length - (count - 1) * gap));

/** Ставит заготовки сеткой; лишние — рядами под листом. */
export function arrange(pieces: readonly Piece[], blank: Blank, sheet: Sheet): Piece[] {
  const { rotation, cols, rows } = bestGrid(blank, sheet);
  const { w, h } = blank.shapes[rotation];
  const perRow = Math.max(1, cols);
  const left = margin(sheet.w, perRow, w, sheet.gap);
  const top = margin(sheet.h, Math.max(1, rows), h, sheet.gap);
  return pieces.map((piece, i) => {
    const fits = i < cols * rows;
    const row = Math.floor(i / perRow);
    const below = fits ? 0 : Math.max(0, sheet.h + sheet.gap - (top + rows * (h + sheet.gap)));
    return {
      ...piece,
      rotation,
      x: left + (i % perRow) * (w + sheet.gap),
      y: top + row * (h + sheet.gap) + below,
    };
  });
}

/** Свободное место для ещё одной заготовки по габаритам. */
export function freeSpot(
  pieces: readonly Piece[],
  blank: Blank,
  sheet: Sheet,
): Omit<Piece, "id"> | null {
  const boxes = pieces.map((p) => boxOf(p, blank.shapes[p.rotation]));
  const preferred = bestGrid(blank, sheet).rotation;
  for (const rotation of [preferred, preferred === 0 ? 90 : 0] as const) {
    const { w, h } = blank.shapes[rotation];
    const start = (size: number, length: number) => {
      const count = Math.floor((size + sheet.gap) / (length + sheet.gap) + 1e-6);
      return count > 0 ? margin(size, count, length, sheet.gap) : null;
    };
    const [left, top] = [start(sheet.w, w), start(sheet.h, h)];
    if (left === null || top === null) continue;
    const xs = [left, ...boxes.map((b) => b.x + b.w + sheet.gap)].sort((a, b) => a - b);
    const ys = [top, ...boxes.map((b) => b.y + b.h + sheet.gap)].sort((a, b) => a - b);
    for (const y of ys) {
      for (const x of xs) {
        const spot = { x, y, rotation };
        if (!isOnSheet({ id: "", ...spot }, blank, sheet)) continue;
        if (!boxes.some((b) => boxesMeet({ x, y, w, h }, b, sheet.gap))) return spot;
      }
    }
  }
  return null;
}

/** Лист в натуральную величину: 1 единица SVG = 1 мм. */
export function layoutToSvg(
  pieces: readonly Piece[],
  blank: Blank,
  crease: readonly string[],
  sheet: Sheet,
): string {
  const items = pieces.map((piece, i) => {
    const { transform } = blank.shapes[piece.rotation];
    return [
      `<g transform="translate(${num(piece.x)} ${num(piece.y)})">`,
      `<g transform="${transform}" fill="none">`,
      `<path d="${blank.cut.join("")}" stroke="#e11d48" stroke-width="0.35"/>`,
      crease.length
        ? `<path d="${crease.join("")}" stroke="#2563eb" stroke-width="0.25" stroke-dasharray="2 2"/>`
        : "",
      `</g><text x="3" y="8" font-size="5" fill="#475569">${i + 1}</text></g>`,
    ].join("");
  });
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${sheet.w}mm" height="${sheet.h}mm" viewBox="0 0 ${sheet.w} ${sheet.h}">`,
    `<rect width="${sheet.w}" height="${sheet.h}" fill="#fff" stroke="#111827" stroke-width="0.35"/>`,
    ...items,
    "</svg>",
  ].join("\n");
}
