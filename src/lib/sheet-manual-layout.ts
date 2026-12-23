// =========================================================
// FILE: src/lib/sheet-manual-layout.ts
// Ручная правка раскладки: повернуть и подвинуть заготовку на листе.
//
// Общая геометрия для двух калькуляторов — «Калькулятор картона» и
// «Штанцформа». Главное правило: поворот НИКОГДА не запрещается. Если
// заготовка не помещается, она остаётся на схеме и выходит за край
// листа. Второе правило: сколько коробок на листе — решает человек.
// Программа только предлагает число, а заданное руками не меняет.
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
 * Какие заготовки лежат чисто: целиком на листе и не поверх другой.
 * Порядок ответа совпадает с порядком заготовок.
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

/** Лежит ли заготовка на листе хотя бы краем. */
export function touchesSheet(
  blank: SheetBlank,
  sheetW: number,
  sheetH: number,
): boolean {
  return overlaps(blank, { x: 0, y: 0, w: sheetW, h: sheetH, rot: false });
}

/** Больше на лист не кладём: дальше это опечатка, а браузеру тяжело. */
export const MAX_BLANKS_ON_SHEET = 300;

/** Число коробок из поля ввода: пусто или мусор — null («считай сама»). */
export function parseSheetCount(value: string): number | null {
  const n = Math.floor(Number(value));
  if (!value.trim() || !Number.isFinite(n) || n < 1) return null;
  return Math.min(n, MAX_BLANKS_ON_SHEET);
}

export interface SheetSpec {
  w: number;
  h: number;
  gap: number;
  edge: number;
}

/**
 * Чем можно пожертвовать, чтобы легло заданное число коробок: сначала
 * отступом от края, потом и зазором.
 */
export function relaxSteps(sheet: {
  gap: number;
  edge: number;
}): Array<{ gap: number; edge: number }> {
  const steps = [{ gap: sheet.gap, edge: sheet.edge }];
  if (sheet.edge > 0) steps.push({ gap: sheet.gap, edge: 0 });
  if (sheet.gap > 0) steps.push({ gap: 0, edge: 0 });
  return steps;
}

/**
 * Дописывает на схему заготовки, которым не нашлось места: столбиками
 * справа от листа. Так человек видит, что не помещается, и может
 * повернуть или подвинуть их сам. Если лист пуст — кладём прямо на него.
 */
export function withUnplaced<T extends SheetBlank>(
  placed: readonly T[],
  missing: readonly T[],
  sheet: SheetSpec,
): T[] {
  const out = placed.slice();
  const right = placed.reduce((max, b) => Math.max(max, b.x + b.w), sheet.w);
  let x = placed.length ? right + sheet.gap : sheet.edge;
  let y = sheet.edge;
  let columnWidth = 0;
  for (const blank of missing) {
    if (columnWidth > 0 && y + blank.h > sheet.h + EPS) {
      x += columnWidth + sheet.gap;
      y = sheet.edge;
      columnWidth = 0;
    }
    out.push({ ...blank, x, y });
    y += blank.h + sheet.gap;
    columnWidth = Math.max(columnWidth, blank.w);
  }
  return out;
}

/** Раскладка под заданное число коробок. */
export interface CountLayout<T> {
  blanks: T[];
  /** Пришлось убрать отступ от края или зазор между коробками. */
  relaxed: boolean;
}

/**
 * Ровно count одинаковых заготовок на листе.
 *
 * `pack` — раскладка калькулятора для данных зазора и отступа. Если
 * столько не легло, пробуем без отступа и без зазора. Не легло и так —
 * кладём ровной сеткой, которая меньше всего выступает за лист: число
 * задал человек, и спорить с ним программа не должна.
 */
export function layoutForCount<T extends SheetBlank>(params: {
  count: number;
  sheet: SheetSpec;
  /** Одна заготовка: стороны и подпись. */
  blank: T;
  /** Можно ли повернуть всю сетку. */
  canTurn: boolean;
  pack: (sheet: { gap: number; edge: number }) => T[];
}): CountLayout<T> {
  const { count, sheet, blank, canTurn, pack } = params;
  const steps = relaxSteps(sheet);
  for (let i = 0; i < steps.length; i += 1) {
    const blanks = pack(steps[i]);
    if (blanks.length >= count) {
      return { blanks: blanks.slice(0, count), relaxed: i > 0 };
    }
  }

  let best: T[] = [];
  let bestOverhang = Infinity;
  for (const one of canTurn ? [blank, rotateBlank(blank)] : [blank]) {
    for (let cols = 1; cols <= count; cols += 1) {
      const width = cols * one.w;
      const height = Math.ceil(count / cols) * one.h;
      const overhang =
        width * height - Math.min(width, sheet.w) * Math.min(height, sheet.h);
      if (overhang >= bestOverhang - EPS) continue;
      bestOverhang = overhang;
      best = Array.from({ length: count }, (_, i) => ({
        ...one,
        x: (i % cols) * one.w,
        y: Math.floor(i / cols) * one.h,
      }));
    }
  }
  return { blanks: best, relaxed: true };
}

/** Свободное место под заготовку: в углах, которые дают край и соседи. */
function findFreeSpot<T extends SheetBlank>(
  blanks: readonly T[],
  blank: T,
  canTurn: boolean,
  sheet: SheetSpec,
): T | null {
  for (const { gap, edge } of relaxSteps(sheet)) {
    const xs = [...new Set([edge, ...blanks.map((b) => b.x + b.w + gap)])];
    const ys = [...new Set([edge, ...blanks.map((b) => b.y + b.h + gap)])];
    xs.sort((a, b) => a - b);
    ys.sort((a, b) => a - b);
    for (const one of canTurn ? [blank, rotateBlank(blank)] : [blank]) {
      for (const y of ys) {
        if (y < 0 || y + one.h > sheet.h - edge + EPS) continue;
        for (const x of xs) {
          if (x < 0 || x + one.w > sheet.w - edge + EPS) continue;
          const zone = {
            x: x - gap,
            y: y - gap,
            w: one.w + 2 * gap,
            h: one.h + 2 * gap,
            rot: false,
          };
          if (!blanks.some((other) => overlaps(zone, other))) {
            return { ...one, x, y };
          }
        }
      }
    }
  }
  return null;
}

/**
 * Меняет число заготовок одной формы, не трогая то, что человек уже
 * разложил: лишние снимаем с конца, новые кладём на свободное место, а
 * когда его нет — рядом с листом.
 */
export function resizeBlanks<T extends SheetBlank>(params: {
  blanks: readonly T[];
  isOwn: (blank: T) => boolean;
  count: number;
  blank: T;
  canTurn: boolean;
  sheet: SheetSpec;
}): T[] {
  const { blanks, isOwn, count, blank, canTurn, sheet } = params;
  let kept = 0;
  const out = blanks.filter((b) => !isOwn(b) || (kept += 1) <= count);
  const missing: T[] = [];
  for (let own = Math.min(kept, count); own < count; own += 1) {
    // Одной места не нашлось — следующим тоже не найдётся.
    const spot = missing.length
      ? null
      : findFreeSpot(out, blank, canTurn, sheet);
    if (spot) out.push(spot);
    else missing.push(blank);
  }
  return missing.length ? withUnplaced(out, missing, sheet) : out;
}
