// =========================================================
// FILE: src/lib/eps-layout/nest.ts
// Авторазмещение: как положить несколько разных заготовок на один лист.
//
// Способы, из которых берётся лучший:
//   • по габаритам — ровными рядами, тем же подбором, что и в калькуляторе
//     гофрокартона;
//   • узором — одинаковые заготовки рядами, через одну перевёрнутые (rows.ts);
//   • по контуру — каждая на первое свободное место, с любым поворотом;
//   • перестановками — программа меняет порядок и повороты в лучшей раскладке
//     и оставляет то, что стало плотнее, пока не выйдет время.
// Лучше та раскладка, куда вошло больше, а при равенстве — которая занимает
// меньший угол листа: остаток целым куском ещё пригодится.
// Модуль чистый, его проверяют тесты.
// =========================================================

import { nestDies } from "@/lib/carton-calc/nesting";
import { FINE, Field } from "./field";
import {
  ROTATIONS,
  shapeOf,
  type Blanks,
  type Piece,
  type Rotation,
  type Sheet,
} from "./layout";
import { rowPatterns } from "./rows";
import { forPacking } from "./simplify";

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

/** Сколько узоров каждой заготовки пробовать целиком, с заполнением остатка. */
const PATTERNS = 6;
/** Крупные клетки: каждая попытка в несколько раз быстрее. */
const COARSE = 40_000;
/** Перестановки пробуют разные клетки: удачные места у них не совпадают. */
const MIXED = [30_000, COARSE, 70_000, 180_000];
/** Столько перестановок подряд без улучшения — дальше искать нечего. */
const PATIENCE = 400;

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

function packByOutline(items: readonly NestItem[], blanks: Blanks, sheet: Sheet, way: Way, cells: number): Spot[] {
  const field = new Field(blanks, sheet, way.swap, cells);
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
  let [wanted, total, right, bottom, x, y] = [0, 0, 0, 0, 0, 0];
  for (const spot of spots) {
    const { area } = blanks.get(spot.blankId)!;
    const { w, h } = shapeOf(spot, blanks);
    total += area;
    const need = left.get(spot.blankId) ?? 0;
    if (need > 0) wanted += area;
    left.set(spot.blankId, need - 1);
    right = Math.max(right, spot.x + w);
    bottom = Math.max(bottom, spot.y + h);
    x += (spot.x + w / 2) / sheet.w;
    y += (spot.y + h / 2) / sheet.h;
  }
  const whole = sheet.w * sheet.h;
  const spread = spots.length ? Math.min(x, y) / spots.length : 0;
  return (wanted * 1000 + total) / whole - ((right * bottom) / whole) * 0.001 - spread * 1e-5;
}

/** Докладывает то, что просили положить «сколько войдёт». */
function topUp(field: Field, items: readonly NestItem[], blanks: Blanks): void {
  const extra = items
    .filter((item) => item.fill)
    .sort((a, b) => blanks.get(b.blankId)!.area - blanks.get(a.blankId)!.area);
  for (const { blankId } of extra) {
    while (field.pieces.length < MAX_PIECES) {
      const spot = nextSpot(field, blankId, ROTATIONS, blanks);
      if (!spot) break;
      field.add(spot);
    }
  }
}

/** Первое свободное место, где заготовка закончится раньше всего. */
function nextSpot(field: Field, blankId: string, turns: readonly Rotation[], blanks: Blanks): Piece | null {
  let best: { piece: Piece; score: number } | null = null;
  for (const rotation of turns) {
    const found = field.find(blankId, rotation);
    if (!found) continue;
    const { piece } = found;
    const { w, h } = shapeOf(piece, blanks);
    const score = field.swap ? piece.x + w + piece.y * 1e-4 : piece.y + h + piece.x * 1e-4;
    if (!best || score < best.score - 1e-9) best = { piece, score };
  }
  return best && field.tighten(best.piece);
}

/** Готовые места — узор или прежняя раскладка, на свободное — остальное. */
function packPattern(
  pattern: readonly Spot[],
  items: readonly NestItem[],
  blanks: Blanks,
  sheet: Sheet,
  swap: boolean,
): Spot[] {
  const field = new Field(blanks, sheet, swap, COARSE);
  const left = new Map(items.map((i) => [i.blankId, i.count]));
  const filled = new Set(items.filter((i) => i.fill).map((i) => i.blankId));
  for (const spot of pattern) {
    const n = left.get(spot.blankId) ?? 0;
    if ((n > 0 || filled.has(spot.blankId)) && field.tryAdd({ ...spot, id: "" })) left.set(spot.blankId, n - 1);
  }
  const rest = [...items].sort((a, b) => blanks.get(b.blankId)!.area - blanks.get(a.blankId)!.area);
  for (const { blankId } of rest) {
    for (let n = left.get(blankId)!; n > 0 && field.pieces.length < MAX_PIECES; n -= 1) {
      const spot = nextSpot(field, blankId, ROTATIONS, blanks);
      if (!spot) break;
      field.add(spot);
    }
  }
  topUp(field, items, blanks);
  return field.pieces;
}

// ─── Перестановки ──────────────────────────────────────────

interface Turn {
  blankId: string;
  rotation: Rotation;
}

/** Предсказуемая случайность: на тех же данных — та же раскладка. */
function randomFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Кладёт заготовки по очереди, каждую в её повороте. */
function packInOrder(
  order: readonly Turn[],
  items: readonly NestItem[],
  blanks: Blanks,
  sheet: Sheet,
  swap: boolean,
  cells: number,
): Spot[] {
  const field = new Field(blanks, sheet, swap, cells);
  for (const { blankId, rotation } of order) {
    const spot =
      nextSpot(field, blankId, [rotation], blanks) ?? nextSpot(field, blankId, ROTATIONS, blanks);
    if (spot) field.add(spot);
  }
  topUp(field, items, blanks);
  return field.pieces;
}

function changed(order: readonly Turn[], random: () => number): Turn[] {
  const next = [...order];
  const at = () => Math.floor(random() * next.length);
  for (let n = random() < 0.3 ? 2 : 1; n > 0; n -= 1) {
    const [i, j, what] = [at(), at(), random()];
    if (what < 0.5) {
      next[i] = { ...next[i], rotation: ROTATIONS[Math.floor(random() * 4)] };
    } else if (what < 0.75) {
      [next[i], next[j]] = [next[j], next[i]];
    } else {
      next.splice(j, 0, ...next.splice(i, 1));
    }
  }
  return next;
}

// ─── Подбор ────────────────────────────────────────────────

/** Перебирает варианты по одному: между ними можно перерисовать страницу. */
export function* nestSteps(
  items: readonly NestItem[],
  blanks: Blanks,
  sheet: Sheet,
  start: readonly Spot[] = [],
): Generator<NestOutcome, void> {
  const real = items.filter((i) => blanks.has(i.blankId) && (i.count > 0 || i.fill));
  if (!real.length) {
    yield { spots: [], missing: new Map() };
    return;
  }
  const simple = forPacking(blanks, real.map((i) => i.blankId), sheet);
  let best: Spot[] = [];
  let score = -Infinity;
  let [ordered, orderedScore, swap]: [Spot[], number, boolean] = [[], -Infinity, false];
  const outcome = () => ({ spots: best, missing: countMissing(real, best) });
  const consider = (spots: Spot[], swapped?: boolean) => {
    const next = rate(real, spots, blanks, sheet);
    if (next > score + 1e-7) [best, score] = [spots, next];
    if (swapped !== undefined && next > orderedScore) [ordered, orderedScore, swap] = [spots, next, swapped];
    return next;
  };

  // Прежняя раскладка — тоже вариант: подбор её не ухудшит.
  if (start.length) consider(packPattern(start, real, blanks, sheet, false), false);
  consider(packByBox(real, blanks, sheet));
  yield outcome();

  const several = real.length > 1;
  const variants = ways(several);
  for (const way of variants) {
    consider(packByOutline(real, simple.blanks, simple.sheet, way, COARSE), way.swap);
    yield outcome();
  }

  for (const item of real) {
    if (item.count < 2 && !item.fill) continue;
    const patterns = rowPatterns(
      item.blankId,
      simple.blanks.get(item.blankId)!,
      simple.sheet,
      item.fill && !several ? MAX_PIECES : Math.max(item.count, 1),
    );
    let step = patterns.next();
    for (; !step.done; step = patterns.next()) yield outcome();
    for (const pattern of step.value.slice(0, PATTERNS)) {
      for (const swapped of [false, true]) {
        consider(packPattern(pattern, real, simple.blanks, simple.sheet, swapped), swapped);
        yield outcome();
      }
    }
  }

  // Порядок — как заготовки лежат в лучшей раскладке, не вошедшие в конце.
  const along = (s: Spot) => (swap ? [s.x, s.y] : [s.y, s.x]);
  const seen = new Map<string, number>();
  let order: Turn[] = [...ordered]
    .sort((a, b) => along(a)[0] - along(b)[0] || along(a)[1] - along(b)[1])
    .filter(({ blankId }) => {
      const n = (seen.get(blankId) ?? 0) + 1;
      seen.set(blankId, n);
      const item = real.find((i) => i.blankId === blankId)!;
      return n <= item.count || item.fill;
    })
    .map(({ blankId, rotation }) => ({ blankId, rotation }));
  for (const [blankId, count] of countMissing(real, ordered)) {
    for (let n = 0; n < Math.min(count, 3); n += 1) order.push({ blankId, rotation: 0 });
  }
  const random = randomFrom(order.length + 1);
  let current = -Infinity;
  for (let idle = 0; idle < PATIENCE && order.length; idle += 1) {
    // Между перестановками проходим те же способы на мелких клетках.
    const fine = idle % 4 === 3 ? variants.shift() : undefined;
    if (fine) {
      consider(packByOutline(real, simple.blanks, simple.sheet, fine, FINE));
      yield outcome();
    }
    const next = current === -Infinity ? order : changed(order, random);
    const swapped: boolean = random() < 0.15 ? !swap : swap;
    const cells = MIXED[Math.floor(random() * MIXED.length)];
    const before = score;
    const value = consider(packInOrder(next, real, simple.blanks, simple.sheet, swapped, cells));
    // Чуть худшее тоже берём: иначе поиск застрянет на первом же варианте.
    if (value >= current - 2e-6) [order, current, swap] = [next, value, swapped];
    if (score > before) idle = 0;
    yield outcome();
  }
}

/**
 * Лучшая раскладка за отведённое время; null — подбор отменили. onBetter
 * получает каждую следующую раскладку, которая оказалась плотнее.
 */
export async function nest(
  items: readonly NestItem[],
  blanks: Blanks,
  sheet: Sheet,
  {
    budgetMs = 5000,
    start,
    isCancelled,
    onBetter,
  }: {
    budgetMs?: number;
    /** Что лежит на листе сейчас. */
    start?: readonly Spot[];
    isCancelled?: () => boolean;
    onBetter?: (outcome: NestOutcome) => void;
  } = {},
): Promise<NestOutcome | null> {
  const until = Date.now() + budgetMs;
  let last: NestOutcome = { spots: [], missing: new Map() };
  let shown = 0;
  for (const step of nestSteps(items, blanks, sheet, start)) {
    if (step.spots !== last.spots) onBetter?.(step);
    last = step;
    const now = Date.now();
    if (now > until) break;
    // Раз в кадр даём странице перерисоваться и принять нажатия.
    if (now - shown < 16) continue;
    await new Promise<void>((done) => setTimeout(done, 0));
    shown = Date.now();
    if (isCancelled?.()) return null;
  }
  return last;
}

// ─── Свободное место ───────────────────────────────────────

/** Лист с заготовками, на который примеряют другие. */
function restOf(pieces: readonly Piece[], blanks: Blanks, sheet: Sheet) {
  return [false, true].map((swap) => {
    const field = new Field(blanks, sheet, swap, COARSE, pieces);
    return { field, restore: field.snapshot() };
  });
}

/**
 * Самое большое число заготовок на свободном месте, не больше limit.
 * quick — один способ вместо шести: число может оказаться чуть меньше.
 */
function putMost(
  rest: ReturnType<typeof restOf>,
  blankId: string,
  limit: number,
  blanks: Blanks,
  quick = false,
): Spot[] {
  let best: Spot[] = [];
  for (const { field, restore } of rest) {
    // Сначала все одним боком, и только потом — как войдёт.
    for (const turns of [ROTATIONS, [0, 180], [90, 270]] as const) {
      if (best.length >= limit) return best;
      const out: Spot[] = [];
      while (out.length < limit) {
        const spot =
          nextSpot(field, blankId, turns, blanks) ??
          (turns === ROTATIONS ? null : nextSpot(field, blankId, ROTATIONS, blanks));
        if (!spot) break;
        field.add(spot);
        out.push(spot);
      }
      // Не вошла ни одна — другим порядком не войдёт тоже.
      if (!out.length) break;
      restore();
      if (out.length > best.length) best = out;
      if (quick) return best;
    }
  }
  return best;
}

/** Докладывает заготовки, не трогая те, что уже лежат. */
export function addToSheet(
  pieces: readonly Piece[],
  blankId: string,
  count: number,
  blanks: Blanks,
  sheet: Sheet,
): Spot[] {
  const simple = forPacking(blanks, [...pieces.map((p) => p.blankId), blankId], sheet);
  const rest = restOf(pieces, simple.blanks, simple.sheet);
  return putMost(rest, blankId, Math.min(count, MAX_PIECES - pieces.length), simple.blanks);
}

/** Больше одной формы в подсказке не показываем: дальше просто «много». */
const MANY = 50;

/** Сколько каждой из этих форм войдёт на свободное место. По одной за шаг. */
export function* fitsIntoRest(
  pieces: readonly Piece[],
  blanks: Blanks,
  candidates: readonly string[],
  sheet: Sheet,
  quick = false,
): Generator<{ blankId: string; count: number }> {
  const used = pieces.reduce((sum, p) => sum + blanks.get(p.blankId)!.area, 0);
  const free = (sheet.w - 2 * sheet.edge) * (sheet.h - 2 * sheet.edge) - used;
  // Лист с заготовками готовим один раз на каждый зазор.
  const ready = new Map<number, ReturnType<typeof restOf>>();
  for (const blankId of candidates) {
    const limit = Math.min(MANY, MAX_PIECES - pieces.length, Math.floor(free / blanks.get(blankId)!.area));
    if (limit < 1) {
      yield { blankId, count: 0 };
      continue;
    }
    const simple = forPacking(blanks, [...pieces.map((p) => p.blankId), blankId], sheet);
    const rest = ready.get(simple.sheet.gap) ?? restOf(pieces, simple.blanks, simple.sheet);
    ready.set(simple.sheet.gap, rest);
    yield { blankId, count: putMost(rest, blankId, limit, simple.blanks, quick).length };
  }
}
