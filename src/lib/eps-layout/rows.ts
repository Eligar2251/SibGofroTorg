// =========================================================
// FILE: src/lib/eps-layout/rows.ts
// Повторяющийся узор из одинаковых заготовок — так раскладывают штанцформы
// на производстве. В ряду заготовки стоят одинаково либо через одну
// перевёрнуты, чтобы клапаны заходили друг другу в вырезы. Соседние ряды
// сдвинуты так, чтобы встать теснее.
//
// Шаг узора считается точно, по самим линиям, а не подбором по клеткам.
// =========================================================

import type { Blank, Piece, Rotation, Sheet } from "./layout";

/** Отрезки подряд: x1, y1, x2, y2. */
type Lines = Float64Array;

/** Заготовка в одном повороте. */
interface Side {
  rotation: Rotation;
  w: number;
  h: number;
  lines: Lines;
  /** Те же отрезки с переставленными осями: сдвиг вниз вместо сдвига вправо. */
  turned: Lines;
  xs: number[];
  ys: number[];
}

/** Место заготовки в ряду за один шаг. */
interface Cell {
  side: Side;
  x: number;
  y: number;
}

interface Row {
  cells: Cell[];
  /** Через сколько миллиметров ряд повторяется. */
  pitch: number;
  height: number;
}

type Spot = Omit<Piece, "id">;

function sideOf(blank: Blank, rotation: Rotation): Side {
  const { w, h, segments } = blank.shapes[rotation];
  const unique = (values: number[]) => [...new Set(values.map((v) => Math.round(v * 100) / 100))];
  return {
    rotation,
    w,
    h,
    lines: Float64Array.from(segments.flatMap((s) => [s.ax, s.ay, s.bx, s.by])),
    turned: Float64Array.from(segments.flatMap((s) => [s.ay, s.ax, s.by, s.bx])),
    xs: unique(segments.flatMap((s) => [s.ax, s.bx])),
    ys: unique(segments.flatMap((s) => [s.ay, s.by])),
  };
}

/**
 * На сколько вправо от заготовки a поставить b, сдвинутую вниз на shift,
 * чтобы между линиями остался зазор. -Infinity — они друг другу не мешают.
 *
 * Для пары отрезков запретные сдвиги — параллелограмм, расширенный на зазор.
 * Нужна его самая правая точка на высоте shift.
 */
function reach(a: Lines, b: Lines, shift: number, gap: number): number {
  const g = Math.max(0, gap - 1e-6);
  let best = -Infinity;
  const corner = (ux: number, uy: number, vx: number, vy: number) => {
    const d = Math.abs(shift - uy);
    if (d < g) best = Math.max(best, ux + Math.sqrt(g * g - d * d));
    const [ex, ey] = [vx - ux, vy - uy];
    if (Math.abs(ey) < 1e-9) return;
    // Сторона, отодвинутая вправо на зазор.
    const length = Math.hypot(ex, ey);
    const sign = ey > 0 ? 1 : -1;
    const [nx, ny] = [(ey / length) * sign * g, (-ex / length) * sign * g];
    const t = (shift - uy - ny) / ey;
    if (t > 1e-9 && t < 1 - 1e-9) best = Math.max(best, ux + nx + t * ex);
  };
  for (let i = 0; i < a.length; i += 4) {
    const [ax, ay, bx, by] = [a[i], a[i + 1], a[i + 2], a[i + 3]];
    const right = Math.max(ax, bx) + g;
    const [top, bottom] = [Math.min(ay, by) - g, Math.max(ay, by) + g];
    for (let j = 0; j < b.length; j += 4) {
      const cx = b[j];
      const cy = b[j + 1];
      const dx = b[j + 2];
      const dy = b[j + 3];
      if (right - (cx < dx ? cx : dx) <= best) continue;
      if (top - (cy > dy ? cy : dy) >= shift || bottom - (cy < dy ? cy : dy) <= shift) continue;
      corner(ax - cx, ay - cy, bx - cx, by - cy);
      corner(bx - cx, by - cy, bx - dx, by - dy);
      corner(bx - dx, by - dy, ax - dx, ay - dy);
      corner(ax - dx, ay - dy, ax - cx, ay - cy);
    }
  }
  return best;
}

/** Не больше limit значений, поровну со всего промежутка. */
function thin(values: number[], limit: number): number[] {
  const sorted = [...new Set(values.map((v) => Math.round(v * 2) / 2))].sort((a, b) => a - b);
  if (sorted.length <= limit) return sorted;
  return Array.from({ length: limit }, (_, i) => sorted[Math.round((i * (sorted.length - 1)) / (limit - 1))]);
}

const even = (from: number, to: number, count: number) =>
  Array.from({ length: count }, (_, i) => from + ((to - from) * i) / (count - 1));

/** Ряды: заготовки одинаково и через одну перевёрнутые, с разным сдвигом. */
function* rowsOf(blank: Blank, base: Rotation, gap: number): Generator<Row> {
  const a = sideOf(blank, base);
  const b = sideOf(blank, ((base + 180) % 360) as Rotation);
  const alone = reach(a.lines, a.lines, 0, gap);
  yield { cells: [{ side: a, x: 0, y: 0 }], pitch: alone, height: a.h };

  const pairs: Row[] = [];
  const limit = a.h * 0.6;
  // Выгодные сдвиги — там, где углы одной заготовки встают против углов другой.
  const meets = a.ys.flatMap((p) => b.ys.flatMap((q) => [p - q, p - q + gap, p - q - gap]));
  const shifts = [
    0,
    ...even(-limit, limit, 25),
    ...thin(meets.filter((v) => Math.abs(v) <= limit), 48),
  ];
  for (const shift of shifts) {
    const next = reach(a.lines, b.lines, shift, gap);
    const back = reach(b.lines, a.lines, -shift, gap);
    const pitch = Math.max(next + back, alone);
    if (!(next > 0) || !Number.isFinite(pitch)) continue;
    const top = Math.max(0, -shift);
    pairs.push({
      cells: [
        { side: a, x: 0, y: top },
        { side: b, x: next, y: top + shift },
      ],
      pitch,
      height: a.h + Math.abs(shift),
    });
  }
  // Тесные в ряду и тесные вместе с высотой ряда: заранее не видно, что лучше.
  const chosen = new Set<Row>();
  const take = (value: (row: Row) => number, count: number) =>
    [...pairs]
      .sort((p, q) => value(p) - value(q))
      .slice(0, count)
      .forEach((row) => chosen.add(row));
  take((row) => row.pitch * row.height, 5);
  take((row) => row.pitch, 4);
  yield* chosen;
}

/** На сколько ниже ряда стоит такой же ряд, сдвинутый вправо на shift. */
function drop(row: Row, shift: number, gap: number): number {
  let best = 0;
  for (const p of row.cells) {
    for (const q of row.cells) {
      const from = q.x + shift - p.x;
      const first = Math.ceil((-q.side.w - gap - from) / row.pitch);
      const last = Math.floor((p.side.w + gap - from) / row.pitch);
      for (let k = first; k <= last; k += 1) {
        const v = reach(p.side.turned, q.side.turned, from + k * row.pitch, gap);
        best = Math.max(best, v + p.y - q.y);
      }
    }
  }
  return best;
}

/** Узор на листе w × h, начиная с левого верхнего угла. */
function fill(row: Row, shift: number, down: number, up: number, w: number, h: number, limit: number): Cell[] {
  const out: Cell[] = [];
  let y = 0;
  for (let n = 0; y < h && out.length < limit; n += 1) {
    const start = n % 2 ? shift : 0;
    const line: Cell[] = [];
    for (const cell of row.cells) {
      const from = cell.x + start;
      for (let k = Math.ceil(-from / row.pitch - 1e-9); ; k += 1) {
        const x = Math.max(0, from + k * row.pitch);
        if (x + cell.side.w > w + 1e-6) break;
        if (y + cell.y + cell.side.h <= h + 1e-6) line.push({ side: cell.side, x, y: y + cell.y });
      }
    }
    out.push(...line.sort((p, q) => p.x - q.x));
    y += n % 2 ? up : down;
  }
  return out.slice(0, limit);
}

/**
 * Раскладки одинаковых заготовок узором, лучшие первыми. Между шагами отдаёт
 * управление: подбор можно прервать.
 */
export function* rowPatterns(
  blankId: string,
  blank: Blank,
  sheet: Sheet,
  limit: number,
): Generator<void, Spot[][]> {
  const { gap, edge } = sheet;
  const [width, height] = [sheet.w - 2 * edge, sheet.h - 2 * edge];
  const found: Array<{ spots: Spot[]; score: number }> = [];
  for (const base of [0, 90] as const) {
    for (const row of rowsOf(blank, base, gap)) {
      if (!(row.pitch > 1)) continue;
      const straight = drop(row, 0, gap);
      const own = row.cells.flatMap((p) => row.cells.flatMap((q) => p.side.xs.flatMap((x) => q.side.xs.map((z) => p.x + x - q.x - z + gap))));
      const shifts = [
        0,
        ...even(0, row.pitch, 13).slice(1, -1),
        ...thin(own.map((v) => ((v % row.pitch) + row.pitch) % row.pitch), 14),
      ];
      const steps: Array<{ shift: number; down: number; up: number }> = [];
      for (const shift of shifts) {
        const down = Math.max(drop(row, shift, gap), 1);
        // Через ряд узор повторяется: и такие ряды не должны задеть друг друга.
        const up = Math.max(drop(row, -shift, gap), straight - down, 1);
        steps.push({ shift, down, up });
      }
      yield;
      steps.sort((p, q) => p.down + p.up - q.down - q.up);
      const chosen = new Set([...steps.slice(0, 4), steps.find((s) => s.shift === 0)!]);
      for (const { shift, down, up } of chosen) {
        for (const turned of [false, true]) {
          const cells = turned
            ? fill(row, shift, down, up, height, width, limit)
            : fill(row, shift, down, up, width, height, limit);
          let [right, bottom] = [0, 0];
          const spots = cells.map(({ side, x, y }): Spot => {
            right = Math.max(right, x + side.w);
            bottom = Math.max(bottom, y + side.h);
            if (!turned) return { blankId, rotation: side.rotation, x: edge + x, y: edge + y };
            // Весь узор повёрнут на 90°; сдвигаем его к левому краю ниже.
            const rotation = ((side.rotation + 90) % 360) as Rotation;
            return { blankId, rotation, x: -(y + side.h), y: edge + x };
          });
          if (turned) for (const spot of spots) spot.x += edge + bottom;
          if (spots.length) found.push({ spots, score: spots.length * 1e6 - (right * bottom) / 1e3 });
        }
      }
    }
  }
  return found.sort((p, q) => q.score - p.score).map((f) => f.spots);
}
