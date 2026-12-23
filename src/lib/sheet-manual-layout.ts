// =========================================================
// FILE: src/lib/sheet-manual-layout.ts
// Ручная правка раскладки: повернуть и подвинуть заготовку на листе.
//
// Общая геометрия для двух калькуляторов — «Калькулятор картона» и
// «Штанцформа». Главное правило: поворот НИКОГДА не запрещается. Если
// заготовка не помещается, она остаётся на схеме и выходит за край
// листа, а в счёт «коробок с листа» просто не идёт.
//
// Модуль чистый (без React) — покрыт тестами.
// =========================================================

/** Заготовка на листе. Координаты — левый верхний угол, мм. */
export interface SheetBlank {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Повёрнута на 90° относительно исходного габарита. */
  rot: boolean;
}

/** Как класть заготовку: программа решает сама или положение задано. */
export type BlankOrientation = "auto" | "straight" | "rotated";

const EPS = 1e-6;

/**
 * Поворот на 90° на месте: левый верхний угол не двигается, поэтому
 * два поворота подряд возвращают заготовку ровно туда, где она была.
 */
export function rotateBlank<T extends SheetBlank>(blank: T): T {
  return { ...blank, w: blank.h, h: blank.w, rot: !blank.rot };
}

/** Выходит ли заготовка за край листа. */
export function isOutsideSheet(
  blank: SheetBlank,
  sheetW: number,
  sheetH: number,
): boolean {
  return (
    blank.x < -EPS ||
    blank.y < -EPS ||
    blank.x + blank.w > sheetW + EPS ||
    blank.y + blank.h > sheetH + EPS
  );
}

function overlaps(a: SheetBlank, b: SheetBlank): boolean {
  return (
    a.x + a.w > b.x + EPS &&
    b.x + b.w > a.x + EPS &&
    a.y + a.h > b.y + EPS &&
    b.y + b.h > a.y + EPS
  );
}

/**
 * Какие заготовки можно вырубить: целиком на листе и не лежат поверх
 * уже засчитанной. Порядок ответа совпадает с порядком заготовок.
 */
export function usableBlanks(
  blanks: readonly SheetBlank[],
  sheetW: number,
  sheetH: number,
): boolean[] {
  const accepted: SheetBlank[] = [];
  return blanks.map((blank) => {
    if (isOutsideSheet(blank, sheetW, sheetH)) return false;
    if (accepted.some((other) => overlaps(blank, other))) return false;
    accepted.push(blank);
    return true;
  });
}

/** Ближайшая к value точка из списка, если она не дальше limit. */
function snap(value: number, points: number[], limit: number): number {
  let best = value;
  let bestDistance = limit;
  for (const point of points) {
    const distance = Math.abs(point - value);
    if (distance <= bestDistance) {
      best = point;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * Новое место заготовки при перетаскивании: до целых миллиметров, с
 * «прилипанием» к краю листа и к соседям (с учётом отступа и зазора).
 * За край выйти можно, но не дальше собственного размера — иначе
 * заготовку было бы не найти на схеме.
 */
export function moveBlank<T extends SheetBlank>(
  blanks: readonly T[],
  index: number,
  to: { x: number; y: number },
  sheet: { w: number; h: number; gap: number; edge: number },
): T[] {
  const target = blanks[index];
  if (!target) return blanks.slice();
  const limit = Math.max(sheet.w, sheet.h) * 0.012;
  const xs = [sheet.edge, sheet.w - sheet.edge - target.w];
  const ys = [sheet.edge, sheet.h - sheet.edge - target.h];
  blanks.forEach((other, i) => {
    if (i === index) return;
    xs.push(other.x, other.x + other.w + sheet.gap, other.x - sheet.gap - target.w);
    ys.push(other.y, other.y + other.h + sheet.gap, other.y - sheet.gap - target.h);
  });
  const clamp = (v: number, min: number, max: number) =>
    Math.min(max, Math.max(min, v));
  const x = clamp(snap(Math.round(to.x), xs, limit), -target.w, sheet.w);
  const y = clamp(snap(Math.round(to.y), ys, limit), -target.h, sheet.h);
  return blanks.map((blank, i) => (i === index ? { ...blank, x, y } : blank));
}

/**
 * Дописывает на схему формы, которые на лист не легли: по одной
 * заготовке, справа от уложенных. Так человек видит, что и насколько
 * не помещается, и может повернуть или подвинуть её сам.
 */
export function withUnplaced<T extends SheetBlank>(
  placed: readonly T[],
  missing: readonly T[],
  sheet: { gap: number; edge: number },
): T[] {
  const out = placed.slice();
  let x = placed.reduce(
    (right, blank) => Math.max(right, blank.x + blank.w + sheet.gap),
    sheet.edge,
  );
  for (const blank of missing) {
    out.push({ ...blank, x, y: sheet.edge });
    x += blank.w + sheet.gap;
  }
  return out;
}
