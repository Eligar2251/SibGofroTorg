// =========================================================
// FILE: src/lib/eps-die/die-geometry.ts
// Геометрия штанцформы: внешний контур заготовки, площадь, биговки.
//
// Линии реза в файле обычно лежат кусками. Соединяем их в сеть (узлы —
// стыки и пересечения) и обходим её снаружи: так получается настоящий
// контур заготовки, а не прямоугольник вокруг неё. Кривые заменяем
// короткими отрезками с точностью 0,02 мм; крайние точки дуг берём точно,
// поэтому габарит не «съедается».
// =========================================================

import { roleOf, type DieDrawing, type LineRole } from "./die-types";

/** Точность замены кривой отрезками, мм. */
const CURVE_TOLERANCE = 0.02;
/** Концы линий ближе этого — один и тот же узел, мм. */
const NODE_TOLERANCE = 0.05;
/** Линия, не дошедшая до другой меньше чем на это, к ней примыкает, мм. */
const TOUCH_TOLERANCE = 0.15;
/** Разрыв контура, который закрываем сами, мм. */
const MAX_GAP = 2;
/** Меньше этого заготовкой не считаем, мм². */
const MIN_BLANK_AREA = 100;

// ─── Путь → точки ──────────────────────────────────────────

export function closedSubpath(d: string): boolean {
  if (d.endsWith("Z")) return true;
  const n = d.match(/-?\d+(\.\d+)?/g) ?? [];
  return n.length > 4 && n[0] === n[n.length - 2] && n[1] === n[n.length - 1];
}

/** Параметры кривой, где она меняет направление по x или по y. */
function turningPoints(p0: number, p1: number, p2: number, p3: number): number[] {
  const a = -p0 + 3 * p1 - 3 * p2 + p3;
  const b = 2 * (p0 - 2 * p1 + p2);
  const c = p1 - p0;
  if (Math.abs(a) < 1e-9) return Math.abs(b) < 1e-9 ? [] : [-c / b];
  const root = b * b - 4 * a * c;
  if (root < 0) return [];
  return [(-b + Math.sqrt(root)) / (2 * a), (-b - Math.sqrt(root)) / (2 * a)];
}

/** Линия как ломаная: [x, y, x, y, …], мм. */
export function flattenLine(d: string): number[] {
  const out: number[] = [];
  let x = 0;
  let y = 0;
  for (const [, command, text] of d.matchAll(/([MLCZ])([^MLCZ]*)/g)) {
    const n = text ? text.split(" ").map(Number) : [];
    if (command === "Z") {
      if (out[0] !== x || out[1] !== y) out.push(out[0], out[1]);
    } else if (command === "C") {
      const [x1, y1, x2, y2, x3, y3] = n;
      const bend = 6 * Math.max(
        Math.hypot(x - 2 * x1 + x2, y - 2 * y1 + y2),
        Math.hypot(x1 - 2 * x2 + x3, y1 - 2 * y2 + y3),
      );
      const parts = Math.min(200, Math.max(1, Math.ceil(Math.sqrt(bend / (8 * CURVE_TOLERANCE)))));
      const stops = new Set<number>();
      for (let i = 1; i <= parts; i += 1) stops.add(i / parts);
      for (const t of [...turningPoints(x, x1, x2, x3), ...turningPoints(y, y1, y2, y3)]) {
        if (t > 0.001 && t < 0.999) stops.add(t);
      }
      for (const t of [...stops].sort((a, b) => a - b)) {
        const u = 1 - t;
        const [k0, k1, k2, k3] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
        out.push(k0 * x + k1 * x1 + k2 * x2 + k3 * x3, k0 * y + k1 * y1 + k2 * y2 + k3 * y3);
      }
      [x, y] = [x3, y3];
    } else {
      [x, y] = n;
      out.push(x, y);
    }
  }
  return out;
}

export function polylineLength(points: readonly number[]): number {
  let sum = 0;
  for (let i = 2; i < points.length; i += 2) {
    sum += Math.hypot(points[i] - points[i - 2], points[i + 1] - points[i - 1]);
  }
  return sum;
}

// ─── Сеть линий и внешний контур ───────────────────────────

export interface LineSegments {
  line: number;
  points: number[];
}

export interface Outline {
  /** Площадь внутри внешнего контура, мм². */
  area: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
  /** Точки внешнего контура по порядку. */
  polygon: Array<[number, number]>;
  /** Все линии этой связной фигуры. */
  lines: Set<number>;
  /** Линии, которые идут по внешнему краю, и сколько миллиметров. */
  boundary: Map<number, number>;
  contains(x: number, y: number): boolean;
}

export interface Trace {
  outlines: Outline[];
  /** Закрытые разрывы контура, мм. */
  gaps: number[];
}

interface Segment {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  line: number;
  /** Точки, в которых отрезок делят другие линии. */
  cuts: Array<{ t: number; x: number; y: number }>;
}

interface Edge {
  a: number;
  b: number;
  lines: Set<number>;
}

/** Пары отрезков, которые могут касаться: сетка вместо полного перебора. */
function nearbyPairs(segments: readonly Segment[], visit: (a: Segment, b: Segment) => void): void {
  let size = 0;
  for (const s of segments) size = Math.max(size, s.ax, s.ay, s.bx, s.by);
  const cell = Math.max(2, size / 150);
  const cells = new Map<number, number[]>();
  const pad = TOUCH_TOLERANCE;
  segments.forEach((s, i) => {
    const x0 = Math.min(s.ax, s.bx) - pad;
    const x1 = Math.max(s.ax, s.bx) + pad;
    const slope = s.bx === s.ax ? 0 : (s.by - s.ay) / (s.bx - s.ax);
    for (let cx = Math.floor(x0 / cell); cx <= Math.floor(x1 / cell); cx += 1) {
      // В каждой колонке берём только ту высоту, где проходит отрезок.
      let y0 = Math.min(s.ay, s.by);
      let y1 = Math.max(s.ay, s.by);
      if (slope) {
        const ya = s.ay + slope * (cx * cell - s.ax);
        const yb = s.ay + slope * ((cx + 1) * cell - s.ax);
        const extra = Math.abs(slope) * pad;
        y0 = Math.max(y0, Math.min(ya, yb) - extra);
        y1 = Math.min(y1, Math.max(ya, yb) + extra);
      }
      for (let cy = Math.floor((y0 - pad) / cell); cy <= Math.floor((y1 + pad) / cell); cy += 1) {
        const key = cx * 100_003 + cy;
        const list = cells.get(key);
        if (list) list.push(i);
        else cells.set(key, [i]);
      }
    }
  });
  const met = new Set<number>();
  for (const list of cells.values()) {
    for (let i = 1; i < list.length; i += 1) {
      for (let j = 0; j < i; j += 1) {
        const key = list[j] * segments.length + list[i];
        if (met.has(key)) continue;
        met.add(key);
        visit(segments[list[j]], segments[list[i]]);
      }
    }
  }
}

/** Конец одной линии лежит на другой — там узел. */
function touch(s: Segment, x: number, y: number): boolean {
  const dx = s.bx - s.ax;
  const dy = s.by - s.ay;
  const length = Math.hypot(dx, dy);
  const t = ((x - s.ax) * dx + (y - s.ay) * dy) / (length * length);
  const margin = NODE_TOLERANCE / length;
  if (t <= margin || t >= 1 - margin) return false;
  if (Math.abs((x - s.ax) * dy - (y - s.ay) * dx) / length > TOUCH_TOLERANCE) return false;
  s.cuts.push({ t, x, y });
  return true;
}

function split(a: Segment, b: Segment): void {
  const touched = [
    touch(a, b.ax, b.ay),
    touch(a, b.bx, b.by),
    touch(b, a.ax, a.ay),
    touch(b, a.bx, a.by),
  ].some(Boolean);
  if (touched) return;
  const [rx, ry, sx, sy] = [a.bx - a.ax, a.by - a.ay, b.bx - b.ax, b.by - b.ay];
  const cross = rx * sy - ry * sx;
  if (Math.abs(cross) < 1e-9) return;
  const t = ((b.ax - a.ax) * sy - (b.ay - a.ay) * sx) / cross;
  const u = ((b.ax - a.ax) * ry - (b.ay - a.ay) * rx) / cross;
  if (t <= 0 || t >= 1 || u <= 0 || u >= 1) return;
  const x = a.ax + t * rx;
  const y = a.ay + t * ry;
  a.cuts.push({ t, x, y });
  b.cuts.push({ t: u, x, y });
}

class Network {
  readonly xs: number[] = [];
  readonly ys: number[] = [];
  readonly edges = new Map<string, Edge>();
  private readonly grid = new Map<string, number[]>();

  /** Узел в этой точке: рядом стоящие концы линий сливаются. */
  node(x: number, y: number): number {
    const cx = Math.round(x / NODE_TOLERANCE);
    const cy = Math.round(y / NODE_TOLERANCE);
    for (let i = -1; i <= 1; i += 1) {
      for (let j = -1; j <= 1; j += 1) {
        for (const n of this.grid.get(`${cx + i},${cy + j}`) ?? []) {
          if (Math.hypot(this.xs[n] - x, this.ys[n] - y) <= NODE_TOLERANCE) return n;
        }
      }
    }
    const n = this.xs.push(x) - 1;
    this.ys.push(y);
    const key = `${cx},${cy}`;
    this.grid.set(key, [...(this.grid.get(key) ?? []), n]);
    return n;
  }

  connect(a: number, b: number, line?: number): void {
    if (a === b) return;
    const key = a < b ? `${a}-${b}` : `${b}-${a}`;
    let edge = this.edges.get(key);
    if (!edge) {
      edge = { a, b, lines: new Set() };
      this.edges.set(key, edge);
    }
    if (line !== undefined) edge.lines.add(line);
  }

  neighbours(): Array<Array<{ to: number; edge: Edge }>> {
    const out = this.xs.map((): Array<{ to: number; edge: Edge }> => []);
    for (const edge of this.edges.values()) {
      out[edge.a].push({ to: edge.b, edge });
      out[edge.b].push({ to: edge.a, edge });
    }
    return out;
  }
}

/** Соединяет свободные концы, между которыми маленький разрыв. */
function closeGaps(net: Network): number[] {
  const links = net.neighbours();
  const loose = links.flatMap((list, n) => (list.length === 1 ? [n] : []));
  const pairs: Array<{ a: number; b: number; gap: number }> = [];
  const cells = new Map<string, number[]>();
  for (const n of loose) {
    const cx = Math.floor(net.xs[n] / MAX_GAP);
    const cy = Math.floor(net.ys[n] / MAX_GAP);
    for (let i = -1; i <= 1; i += 1) {
      for (let j = -1; j <= 1; j += 1) {
        for (const m of cells.get(`${cx + i},${cy + j}`) ?? []) {
          const gap = Math.hypot(net.xs[n] - net.xs[m], net.ys[n] - net.ys[m]);
          if (gap <= MAX_GAP && links[n][0].to !== m) pairs.push({ a: n, b: m, gap });
        }
      }
    }
    const key = `${cx},${cy}`;
    cells.set(key, [...(cells.get(key) ?? []), n]);
  }
  const used = new Set<number>();
  const gaps: number[] = [];
  for (const { a, b, gap } of pairs.sort((p, q) => p.gap - q.gap)) {
    if (used.has(a) || used.has(b)) continue;
    used.add(a).add(b);
    net.connect(a, b);
    gaps.push(gap);
  }
  return gaps;
}

/** Внешние контуры всех связных фигур из этих линий. */
export function traceOutlines(input: readonly LineSegments[]): Trace {
  const segments: Segment[] = [];
  for (const { line, points } of input) {
    for (let i = 2; i < points.length; i += 2) {
      const [ax, ay, bx, by] = [points[i - 2], points[i - 1], points[i], points[i + 1]];
      if (Math.hypot(bx - ax, by - ay) > 1e-6) {
        segments.push({ ax, ay, bx, by, line, cuts: [] });
      }
    }
  }
  nearbyPairs(segments, split);

  const net = new Network();
  for (const s of segments) {
    let from = net.node(s.ax, s.ay);
    for (const cut of s.cuts.sort((a, b) => a.t - b.t)) {
      const at = net.node(cut.x, cut.y);
      net.connect(from, at, s.line);
      from = at;
    }
    net.connect(from, net.node(s.bx, s.by), s.line);
  }
  const gaps = closeGaps(net);

  const links = net.neighbours();
  links.forEach((list, n) => {
    const angle = (to: number) => Math.atan2(net.ys[to] - net.ys[n], net.xs[to] - net.xs[n]);
    list.sort((a, b) => angle(a.to) - angle(b.to));
  });

  const outlines: Outline[] = [];
  const done = new Uint8Array(net.xs.length);
  for (let seed = 0; seed < net.xs.length; seed += 1) {
    if (done[seed] || !links[seed].length) continue;
    const members = [seed];
    done[seed] = 1;
    for (let i = 0; i < members.length; i += 1) {
      for (const { to } of links[members[i]]) {
        if (!done[to]) {
          done[to] = 1;
          members.push(to);
        }
      }
    }
    outlines.push(walkAround(net, links, members));
  }
  return { outlines, gaps };
}

/** Обход фигуры снаружи, начиная с самой левой точки. */
function walkAround(
  net: Network,
  links: ReadonlyArray<ReadonlyArray<{ to: number; edge: Edge }>>,
  members: readonly number[],
): Outline {
  const lines = new Set<number>();
  let start = members[0];
  for (const n of members) {
    if (net.xs[n] < net.xs[start]) start = n;
    for (const { edge } of links[n]) for (const line of edge.lines) lines.add(line);
  }
  const first = links[start][0];
  const passes = new Map<Edge, number>();
  const polygon: Array<[number, number]> = [];
  let twice = 0;
  let from = start;
  let step = first;
  do {
    polygon.push([net.xs[from], net.ys[from]]);
    passes.set(step.edge, (passes.get(step.edge) ?? 0) + 1);
    twice += net.xs[from] * net.ys[step.to] - net.xs[step.to] * net.ys[from];
    const at = step.to;
    const list = links[at];
    const back = list.findIndex((l) => l.edge === step.edge);
    step = list[(back + 1) % list.length];
    from = at;
  } while (from !== start || step !== first);

  // Край проходится один раз; торчащий хвостик — туда и обратно.
  const boundary = new Map<number, number>();
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  const grow = (n: number) => {
    left = Math.min(left, net.xs[n]);
    right = Math.max(right, net.xs[n]);
    top = Math.min(top, net.ys[n]);
    bottom = Math.max(bottom, net.ys[n]);
  };
  for (const [edge, count] of passes) {
    if (count !== 1) continue;
    const length = Math.hypot(net.xs[edge.a] - net.xs[edge.b], net.ys[edge.a] - net.ys[edge.b]);
    for (const line of edge.lines) boundary.set(line, (boundary.get(line) ?? 0) + length);
    grow(edge.a);
    grow(edge.b);
  }
  if (!boundary.size) members.forEach(grow);

  return {
    area: Math.abs(twice) / 2,
    left,
    top,
    right,
    bottom,
    polygon,
    lines,
    boundary,
    contains: (x, y) =>
      x >= left && x <= right && y >= top && y <= bottom && isInside(polygon, x, y),
  };
}

function isInside(polygon: ReadonlyArray<readonly [number, number]>, x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// ─── Заготовка: размеры, площадь, биговки ──────────────────

export interface DieBlank {
  x: number;
  y: number;
  /** Габарит по линиям реза, мм. */
  w: number;
  h: number;
  /** Площадь без вырубленных окон, мм². 0 — контур не замкнут. */
  area: number;
  holes: number;
  /** Внешний контур, запись SVG. */
  outline: string;
  /** Вертикальные биговки: отступы от левого края, мм. */
  across: number[];
  /** Горизонтальные биговки: отступы от верхнего края, мм. */
  down: number[];
}

export interface DieGeometry {
  blanks: DieBlank[];
  /** Длина линий на всей штанцформе, мм. */
  cut: number;
  crease: number;
  perf: number;
  /** Линии, помеченные резом, но не вошедшие в заготовку. */
  outside: number[];
  notes: string[];
}

const tidy = (v: number) => Math.round(v * 100) / 100;

/** Отступы прямых биговок одного направления: короткие отбрасываем. */
function creasePositions(
  segments: ReadonlyArray<{ at: number; length: number }>,
  origin: number,
  size: number,
  across: number,
): number[] {
  const groups: Array<{ at: number; length: number }> = [];
  for (const s of [...segments].sort((a, b) => a.at - b.at)) {
    const last = groups[groups.length - 1];
    if (last && s.at - last.at < 0.3) last.length += s.length;
    else groups.push({ ...s });
  }
  return groups
    .filter((g) => g.length >= across * 0.15)
    .map((g) => tidy(g.at - origin))
    .filter((at) => at > 0.5 && at < size - 0.5);
}

export function measureDie(drawing: DieDrawing): DieGeometry {
  const lines = drawing.lines.map((line, i) => ({
    line: i,
    role: roleOf(drawing, line),
    points: roleOf(drawing, line) === "skip" ? [] : flattenLine(line.d),
  }));
  const total = (role: LineRole) =>
    tidy(lines.reduce((sum, l) => (l.role === role ? sum + polylineLength(l.points) : sum), 0));
  const notes: string[] = [];
  const cutLines = lines.filter((l) => l.role === "cut");
  const result: DieGeometry = {
    blanks: [],
    cut: total("cut"),
    crease: total("crease"),
    perf: total("perf"),
    outside: [],
    notes,
  };
  if (!cutLines.length) {
    notes.push("Не выбраны линии реза — укажите, каким цветом проведён контур.");
    return result;
  }

  const { outlines, gaps } = traceOutlines(cutLines);
  const sorted = [...outlines].sort((a, b) => b.area - a.area);
  const parents = new Map<Outline, Outline | null>();
  sorted.forEach((outline, i) => {
    // Точка обязана лежать внутри: берём её с самой фигуры.
    const [x, y] = outline.polygon[0];
    let parent: Outline | null = null;
    for (let j = i - 1; j >= 0 && !parent; j -= 1) {
      if (sorted[j].contains(x, y)) parent = sorted[j];
    }
    parents.set(outline, parent);
  });

  // Биговки лежат на коробке, а не в вырубленном окне. Значит, фигура с
  // биговками внутри другой фигуры — это коробка, а снаружи — рамка.
  const creases = lines.filter((l) => l.role === "crease" && l.points.length >= 4);
  const hasCrease = (outline: Outline) =>
    creases.some(({ points: p }) => outline.contains((p[0] + p[2]) / 2, (p[1] + p[3]) / 2));
  const frames = new Set<Outline>();
  for (const outline of sorted) {
    const parent = parents.get(outline);
    if (parent && !frames.has(parent) && outline.area > MIN_BLANK_AREA && hasCrease(outline)) {
      const top = parents.get(parent);
      if (!top || frames.has(top)) frames.add(parent);
    }
  }
  const isRoot = (o: Outline) => {
    const parent = parents.get(o);
    return !frames.has(o) && (!parent || frames.has(parent));
  };
  const roots = sorted.filter(isRoot);
  const minimum = Math.max(MIN_BLANK_AREA, (roots[0]?.area ?? 0) * 0.02);
  const blanks = roots.filter((o) => o.area >= minimum);

  for (const outline of blanks) {
    const holes = sorted.filter((o) => parents.get(o) === outline && o.area > 1);
    const w = outline.right - outline.left;
    const h = outline.bottom - outline.top;
    const vertical: Array<{ at: number; length: number }> = [];
    const horizontal: Array<{ at: number; length: number }> = [];
    for (const { points: p } of creases) {
      for (let i = 2; i < p.length; i += 2) {
        const [ax, ay, bx, by] = [p[i - 2], p[i - 1], p[i], p[i + 1]];
        const [mx, my] = [(ax + bx) / 2, (ay + by) / 2];
        if (mx < outline.left || mx > outline.right || my < outline.top || my > outline.bottom) continue;
        const length = Math.hypot(bx - ax, by - ay);
        if (Math.abs(bx - ax) < 0.1) vertical.push({ at: mx, length });
        else if (Math.abs(by - ay) < 0.1) horizontal.push({ at: my, length });
      }
    }
    result.blanks.push({
      x: tidy(outline.left),
      y: tidy(outline.top),
      w: tidy(w),
      h: tidy(h),
      area: Math.round(outline.area - holes.reduce((sum, o) => sum + o.area, 0)),
      holes: holes.length,
      outline: `M${outline.polygon.map(([x, y]) => `${tidy(x)} ${tidy(y)}`).join("L")}Z`,
      across: creasePositions(vertical, outline.left, w, h),
      down: creasePositions(horizontal, outline.top, h, w),
    });
  }

  if (!blanks.length) {
    // Контур открыт: габарит показать можно, площадь — нет.
    const box = sorted.reduce((a, b) => ({
      ...a,
      left: Math.min(a.left, b.left),
      top: Math.min(a.top, b.top),
      right: Math.max(a.right, b.right),
      bottom: Math.max(a.bottom, b.bottom),
    }));
    result.blanks.push({
      x: tidy(box.left),
      y: tidy(box.top),
      w: tidy(box.right - box.left),
      h: tidy(box.bottom - box.top),
      area: 0,
      holes: 0,
      outline: "",
      across: [],
      down: [],
    });
    notes.push(
      "Контур реза не замкнут: показан только габарит по крайним линиям. Проверьте, все ли линии контура отмечены как рез.",
    );
  } else {
    result.outside = [
      ...new Set([...roots.filter((o) => o.area < minimum), ...frames].flatMap((o) => [...o.lines])),
    ];
    const extra = new Set(result.outside);
    result.cut = tidy(
      cutLines.reduce((sum, l) => (extra.has(l.line) ? sum : sum + polylineLength(l.points)), 0),
    );
  }
  for (const frame of frames) {
    notes.push(
      `Рамка ${tidy(frame.right - frame.left)}×${tidy(frame.bottom - frame.top)} мм вокруг развёртки в размер не вошла.`,
    );
  }
  const stray = result.outside.length - [...frames].reduce((sum, o) => sum + o.lines.size, 0);
  if (stray > 0) {
    notes.push(`Линий реза вне заготовки: ${stray}. В размер они не вошли.`);
  }
  if (gaps.length) {
    notes.push(
      `В контуре есть разрывы: ${gaps.length}, самый большой ${tidy(Math.max(...gaps))} мм. Для расчёта площади они закрыты.`,
    );
  }
  return result;
}
