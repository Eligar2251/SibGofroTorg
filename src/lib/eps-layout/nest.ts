// =========================================================
// FILE: src/lib/eps-layout/nest.ts
// Авторазмещение: как положить несколько разных заготовок на один лист.
//
// Два способа, из них берётся лучший:
//   • по габаритам — ровными рядами, тем же подбором, что и в калькуляторе
//     гофрокартона;
//   • по контуру — клапаны заходят в вырезы соседей. Лист делится на мелкие
//     клетки, по ним быстро ищется свободное место, а точный зазор
//     проверяется по самим линиям реза.
// Модуль чистый, его проверяют тесты.
// =========================================================

import { nestDies } from "@/lib/carton-calc/nesting";
import {
  ROTATIONS,
  isOnSheet,
  overlaps,
  shapeOf,
  type Blanks,
  type Piece,
  type Rotation,
  type Shape,
  type Sheet,
} from "./layout";

/** Больше на лист не кладём: дальше это опечатка, а браузеру тяжело. */
export const MAX_PIECES = 300;

export interface NestItem {
  blankId: string;
  count: number;
  /** Добавить ещё столько, сколько войдёт. */
  fill?: boolean;
}

export type Spot = Omit<Piece, "id">;

export interface NestOutcome {
  spots: Spot[];
  /** Сколько не поместилось, по образцам. */
  missing: Map<string, number>;
}

/** Клеток на лист: мельче — точнее, но дольше. */
const CELLS = 260_000;
/** Точность зазора между соседями, мм. */
const EXACT = 0.001;

/** Полоса клеток: строка, первая и последняя. */
type Span = [row: number, from: number, to: number];

// ─── Поле из клеток ────────────────────────────────────────

/**
 * Лист, разбитый на клетки. При swap строки идут поперёк: заготовки
 * заполняют лист не сверху вниз, а слева направо.
 */
class Field {
  readonly pieces: Piece[] = [];
  private readonly cell: number;
  private readonly cols: number;
  private readonly rows: number;
  private readonly width: number;
  private readonly height: number;
  private readonly busy: Uint8Array;
  /** Сколько свободных клеток подряд, начиная с этой. */
  private readonly run: Uint16Array;
  private readonly masks = new Map<string, Span[]>();
  /** Откуда продолжать поиск: занятое место уже не освободится. */
  private readonly from = new Map<string, [number, number]>();

  private readonly blanks: Blanks;
  private readonly sheet: Sheet;
  private readonly swap: boolean;

  constructor(blanks: Blanks, sheet: Sheet, swap: boolean, fixed: readonly Piece[] = []) {
    this.blanks = blanks;
    this.sheet = sheet;
    this.swap = swap;
    const [w, h] = [sheet.w - 2 * sheet.edge, sheet.h - 2 * sheet.edge];
    [this.width, this.height] = swap ? [h, w] : [w, h];
    this.cell = Math.max(1, Math.sqrt((Math.max(0, w) * Math.max(0, h)) / CELLS));
    this.cols = Math.max(0, Math.ceil(this.width / this.cell)) + 2;
    this.rows = Math.max(0, Math.ceil(this.height / this.cell)) + 2;
    this.busy = new Uint8Array(this.cols * this.rows);
    this.run = new Uint16Array(this.cols * this.rows);
    for (let row = 0; row < this.rows; row += 1) this.recount(row);
    for (const piece of fixed) this.add(piece);
  }

  private recount(row: number): void {
    let free = 0;
    for (let i = (row + 1) * this.cols - 1; i >= row * this.cols; i -= 1) {
      free = this.busy[i] ? 0 : free + 1;
      this.run[i] = free;
    }
  }

  /** Отрезки контура в координатах поля. */
  private edges(shape: Shape, x: number, y: number): number[][] {
    return shape.segments.map((s) =>
      this.swap
        ? [s.ay + y, s.ax + x, s.by + y, s.bx + x]
        : [s.ax + x, s.ay + y, s.bx + x, s.by + y],
    );
  }

  /** Клетки, середина которых попала внутрь заготовки. */
  private *inside(shape: Shape, x: number, y: number): Generator<Span> {
    const { cell, swap } = this;
    for (const { polygon } of shape.outlines) {
      const points = polygon.map(([px, py]) => (swap ? [py + y, px + x] : [px + x, py + y]));
      let [top, bottom] = [Infinity, -Infinity];
      for (const [, py] of points) {
        top = Math.min(top, py);
        bottom = Math.max(bottom, py);
      }
      for (let row = Math.floor(top / cell); row <= Math.floor(bottom / cell); row += 1) {
        const level = (row + 0.5) * cell;
        const cross: number[] = [];
        points.forEach(([ax, ay], i) => {
          const [bx, by] = points[(i + 1) % points.length];
          if (ay > level !== by > level) cross.push(ax + ((level - ay) / (by - ay)) * (bx - ax));
        });
        cross.sort((a, b) => a - b);
        for (let i = 1; i < cross.length; i += 2) {
          const from = Math.ceil(cross[i - 1] / cell - 0.5);
          const to = Math.floor(cross[i] / cell - 0.5);
          if (from <= to) yield [row, from, to];
        }
      }
    }
  }

  /** Все клетки, которых касается заготовка, лежащая в углу листа. */
  private mask(blankId: string, rotation: Rotation): Span[] {
    const key = `${blankId}|${rotation}`;
    const known = this.masks.get(key);
    if (known) return known;
    const { cell } = this;
    const shape = shapeOf({ blankId, rotation }, this.blanks);
    const spans: Span[] = [...this.inside(shape, 0, 0)];
    for (const [ax, ay, bx, by] of this.edges(shape, 0, 0)) {
      const [y0, y1] = [Math.min(ay, by), Math.max(ay, by)];
      for (let row = Math.floor((y0 + EXACT) / cell); row <= Math.floor((y1 - EXACT) / cell); row += 1) {
        const at = (level: number) =>
          by === ay ? null : ax + ((Math.min(y1, Math.max(y0, level)) - ay) / (by - ay)) * (bx - ax);
        const [p, q] = [at(row * cell) ?? ax, at((row + 1) * cell) ?? bx];
        const from = Math.floor((Math.min(p, q) + EXACT) / cell);
        const to = Math.floor((Math.max(p, q) - EXACT) / cell);
        spans.push([row, Math.max(0, Math.min(from, to)), Math.max(from, to)]);
      }
    }
    // Склеиваем перекрывшиеся полосы: проверять останется меньше.
    spans.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const merged: Span[] = [];
    for (const span of spans) {
      const last = merged[merged.length - 1];
      if (last && last[0] === span[0] && span[1] <= last[2] + 1) last[2] = Math.max(last[2], span[2]);
      else merged.push([...span]);
    }
    this.masks.set(key, merged);
    return merged;
  }

  add(piece: Piece): void {
    this.pieces.push(piece);
    const { cell, cols, rows, busy } = this;
    const { gap, edge } = this.sheet;
    const shape = shapeOf(piece, this.blanks);
    const [x, y] = [piece.x - edge, piece.y - edge];
    const touched = new Set<number>();
    const mark = (row: number, from: number, to: number) => {
      if (row < 0 || row >= rows) return;
      busy.fill(1, row * cols + Math.max(0, from), row * cols + Math.max(0, Math.min(cols, to + 1)));
      touched.add(row);
    };
    for (const span of this.inside(shape, x, y)) mark(...span);
    for (const [ax, ay, bx, by] of this.edges(shape, x, y)) {
      const [dx, dy] = [bx - ax, by - ay];
      const length = dx * dx + dy * dy;
      const lastRow = Math.min(rows - 1, Math.floor((Math.max(ay, by) + gap) / cell));
      for (let row = Math.max(0, Math.floor((Math.min(ay, by) - gap) / cell)); row <= lastRow; row += 1) {
        const cy = (row + 0.5) * cell;
        const lastCol = Math.min(cols - 1, Math.floor((Math.max(ax, bx) + gap) / cell));
        for (let col = Math.max(0, Math.floor((Math.min(ax, bx) - gap) / cell)); col <= lastCol; col += 1) {
          if (busy[row * cols + col]) continue;
          const cx = (col + 0.5) * cell;
          const t = Math.min(1, Math.max(0, ((cx - ax) * dx + (cy - ay) * dy) / length));
          if (Math.hypot(cx - ax - t * dx, cy - ay - t * dy) < gap - EXACT) mark(row, col, col);
        }
      }
    }
    for (const row of touched) this.recount(row);
  }

  private isFree(piece: Piece): boolean {
    return (
      isOnSheet(piece, this.blanks, this.sheet) &&
      !this.pieces.some((other) => overlaps(piece, other, this.blanks, this.sheet.gap, EXACT))
    );
  }

  /** Первое свободное место: по строкам поля, в строке — слева направо. */
  find(blankId: string, rotation: Rotation): { piece: Piece; row: number; col: number } | null {
    const { cell, cols, run, swap } = this;
    const { edge } = this.sheet;
    const shape = shapeOf({ blankId, rotation }, this.blanks);
    const [w, h] = swap ? [shape.h, shape.w] : [shape.w, shape.h];
    const [spareX, spareY] = [this.width - w, this.height - h];
    if (spareX < -EXACT || spareY < -EXACT) return null;
    const mask = this.mask(blankId, rotation);
    const lastRow = Math.ceil(Math.max(0, spareY) / cell - 1e-6);
    const lastCol = Math.ceil(Math.max(0, spareX) / cell - 1e-6);
    const key = `${blankId}|${rotation}`;
    let [row, col] = this.from.get(key) ?? [0, 0];
    // С полосы, которая помешала в прошлый раз, проверка начинается снова.
    let hint = 0;
    for (; row <= lastRow; row += 1, col = 0) {
      const y = Math.max(0, Math.min(spareY, row * cell));
      const base = Math.min(row, Math.floor(y / cell + 1e-6));
      scan: while (col <= lastCol) {
        const x = Math.max(0, Math.min(spareX, col * cell));
        const start = Math.min(col, Math.floor(x / cell + 1e-6));
        for (let i = 0; i < mask.length; i += 1) {
          const n = (i + hint) % mask.length;
          const [r, from, to] = mask[n];
          const free = run[(base + r) * cols + start + from];
          if (free < to - from + 1 && start + to < cols) {
            hint = n;
            col += Math.max(1, free + 1);
            continue scan;
          }
        }
        const piece: Piece = {
          id: "",
          blankId,
          rotation,
          x: edge + (swap ? y : x),
          y: edge + (swap ? x : y),
        };
        if (this.isFree(piece)) {
          this.from.set(key, [row, col]);
          return { piece, row, col };
        }
        col += 1;
      }
    }
    this.from.set(key, [lastRow + 1, 0]);
    return null;
  }

  /** Придвигает заготовку вплотную: клетки грубее настоящего зазора. */
  tighten(piece: Piece): Piece {
    const { edge } = this.sheet;
    let out = piece;
    const axes = this.swap ? (["x", "y"] as const) : (["y", "x"] as const);
    for (let pass = 0; pass < 2; pass += 1) {
      for (const axis of axes) {
        let step = this.cell * 2;
        while (step > 0.01) {
          const next = { ...out, [axis]: Math.max(edge, out[axis] - step) };
          if (next[axis] < out[axis] && this.isFree(next)) out = next;
          else step /= 2;
        }
      }
    }
    return out;
  }
}

// ─── Варианты раскладки ────────────────────────────────────

interface Way {
  swap: boolean;
  /** Повороты по очереди: в каждом шаге — из чего выбирать. */
  turns: ReadonlyArray<readonly Rotation[]>;
  /** Что важнее: начать выше или закончить выше. */
  key: "start" | "end";
  order: "size" | "side" | "given";
}

function ways(several: boolean): Way[] {
  const turns: Way["turns"][] = [
    [ROTATIONS],
    [[0], [180]],
    [[90], [270]],
    [[0, 180]],
    [[90, 270]],
  ];
  const out: Way[] = [];
  for (const order of several ? (["size", "side", "given"] as const) : (["size"] as const)) {
    for (const key of ["end", "start"] as const) {
      for (const turn of turns) {
        // Один поворот на выбор — сравнивать начало и конец не из чего.
        if (key === "start" && turn[0].length === 1) continue;
        for (const swap of [false, true]) out.push({ swap, turns: turn, key, order });
      }
    }
  }
  return out;
}

function packByOutline(items: readonly NestItem[], blanks: Blanks, sheet: Sheet, way: Way): Spot[] {
  const field = new Field(blanks, sheet, way.swap);
  const put = (blankId: string, turn: readonly Rotation[]): boolean => {
    let best: { piece: Piece; score: number } | null = null;
    for (const rotation of turn) {
      const found = field.find(blankId, rotation);
      if (!found) continue;
      const { piece } = found;
      const shape = shapeOf(piece, blanks);
      const [major, length, minor] = way.swap
        ? [piece.x, shape.w, piece.y]
        : [piece.y, shape.h, piece.x];
      const score = (way.key === "end" ? major + length : major) + minor * 1e-4;
      if (!best || score < best.score - 1e-9) best = { piece, score };
    }
    if (best) field.add(field.tighten(best.piece));
    return Boolean(best);
  };
  const putMany = (blankId: string, count: number) => {
    for (let i = 0; i < count && field.pieces.length < MAX_PIECES; i += 1) {
      // Если по очереди не вышло — берём любой поворот, который войдёт.
      if (!put(blankId, way.turns[i % way.turns.length]) && !put(blankId, ROTATIONS)) return;
    }
  };

  const size = (item: NestItem) => {
    const blank = blanks.get(item.blankId)!;
    return way.order === "side" ? Math.max(blank.w, blank.h) : blank.w * blank.h;
  };
  const sorted = way.order === "given" ? items : [...items].sort((a, b) => size(b) - size(a));
  for (const item of sorted) putMany(item.blankId, item.count);
  for (const item of sorted) if (item.fill) putMany(item.blankId, MAX_PIECES);
  return field.pieces;
}

/** Ровными рядами: каждая заготовка — прямоугольник по габариту. */
function packByBox(items: readonly NestItem[], blanks: Blanks, sheet: Sheet): Spot[] {
  const area = sheet.w * sheet.h;
  const die = (item: NestItem, id: string, qty: number) => {
    const { w, h } = blanks.get(item.blankId)!;
    return { id, name: "", a: w, b: h, qty };
  };
  const wanted = items.map((item, i) => die(item, String(i), item.count));
  const extra = items.flatMap((item, i) => {
    if (!item.fill) return [];
    const { w, h } = blanks.get(item.blankId)!;
    return [die(item, `${i}+`, Math.min(MAX_PIECES, Math.floor(area / (w * h))))];
  });
  const { placements } = nestDies({
    sheetW: sheet.w,
    sheetL: sheet.h,
    gap: sheet.gap,
    edge: sheet.edge,
    dies: [...wanted, ...extra],
    allowRotation: true,
    ...(extra.length ? { orders: ["user"] as const } : {}),
  });
  return placements
    .slice(0, MAX_PIECES)
    .map((p) => ({ blankId: items[parseInt(p.dieId, 10)].blankId, x: p.x, y: p.y, rotation: p.rot ? 90 : 0 }));
}

function countMissing(items: readonly NestItem[], spots: readonly Spot[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const { blankId, count } of items) {
    const left = count - spots.filter((s) => s.blankId === blankId).length;
    if (left > 0) out.set(blankId, left);
  }
  return out;
}

/** Больше — лучше: сперва заказанное, потом всего, потом меньше занятый угол. */
function rate(items: readonly NestItem[], spots: readonly Spot[], blanks: Blanks, sheet: Sheet): number {
  const left = new Map(items.map((i) => [i.blankId, i.count]));
  let [wanted, total, right, bottom] = [0, 0, 0, 0];
  for (const spot of spots) {
    const { area } = blanks.get(spot.blankId)!;
    const { w, h } = shapeOf(spot, blanks);
    total += area;
    const need = left.get(spot.blankId) ?? 0;
    if (need > 0) wanted += area;
    left.set(spot.blankId, need - 1);
    right = Math.max(right, spot.x + w);
    bottom = Math.max(bottom, spot.y + h);
  }
  const whole = sheet.w * sheet.h;
  return (wanted * 1000 + total) / whole - ((right * bottom) / whole) * 0.001;
}

/** Перебирает варианты по одному: между ними можно перерисовать страницу. */
export function* nestSteps(
  items: readonly NestItem[],
  blanks: Blanks,
  sheet: Sheet,
): Generator<NestOutcome, void> {
  const real = items.filter((i) => blanks.has(i.blankId) && (i.count > 0 || i.fill));
  let best: Spot[] = [];
  let score = -Infinity;
  const consider = (spots: Spot[]) => {
    const next = rate(real, spots, blanks, sheet);
    // Ровные ряды резать проще: контур должен дать ощутимый выигрыш.
    if (next > score + 1e-6) [best, score] = [spots, next];
    return { spots: best, missing: countMissing(real, best) };
  };
  if (!real.length) {
    yield { spots: [], missing: new Map() };
    return;
  }
  const boxes = consider(packByBox(real, blanks, sheet));
  yield boxes;
  const complete = () =>
    best.length >= MAX_PIECES || (!real.some((i) => i.fill) && !countMissing(real, best).size);
  if (complete()) return;
  for (const way of ways(real.length > 1)) {
    yield consider(packByOutline(real, blanks, sheet, way));
    if (complete()) return;
  }
}

/** Лучшая раскладка за отведённое время; null — подбор отменили. */
export async function nest(
  items: readonly NestItem[],
  blanks: Blanks,
  sheet: Sheet,
  { budgetMs = 5000, isCancelled }: { budgetMs?: number; isCancelled?: () => boolean } = {},
): Promise<NestOutcome | null> {
  const until = Date.now() + budgetMs;
  let last: NestOutcome = { spots: [], missing: new Map() };
  for (const step of nestSteps(items, blanks, sheet)) {
    last = step;
    if (Date.now() > until) break;
    // Даём странице перерисоваться и принять нажатия.
    await new Promise<void>((done) => setTimeout(done, 0));
    if (isCancelled?.()) return null;
  }
  return last;
}

/** Докладывает заготовки, не трогая те, что уже лежат. */
export function addToSheet(
  pieces: readonly Piece[],
  blankId: string,
  count: number,
  blanks: Blanks,
  sheet: Sheet,
): Spot[] {
  const field = new Field(blanks, sheet, false, pieces);
  const out: Spot[] = [];
  while (out.length < count && field.pieces.length < MAX_PIECES) {
    // Соседям по листу удобнее один поворот: другой — если этот не вошёл.
    const [found] = ROTATIONS.map((rotation) => field.find(blankId, rotation))
      .filter((f) => f !== null)
      .sort((a, b) => (a.piece.rotation % 180) - (b.piece.rotation % 180) || a.piece.rotation - b.piece.rotation);
    if (!found) break;
    const piece = field.tighten(found.piece);
    field.add(piece);
    out.push(piece);
  }
  return out;
}
