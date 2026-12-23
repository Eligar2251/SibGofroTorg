// =========================================================
// FILE: src/lib/carton-calc/nesting.ts
// Раскладка НЕСКОЛЬКИХ разных штанцформ на одном листе гофрокартона.
//
// Задача: на листе лежат заготовки разных коробок. Программа сама решает,
// как их повернуть и куда положить, чтобы коробок получилось больше,
// а отхода осталось меньше.
//
// Метод — жадная упаковка «best fit» с гильотинным резанием:
//   • свободная область листа режется только прямыми резами (как режет
//     штанцформа), поэтому результат пригоден для высечки;
//   • зазор между заготовками и отступ от края листа соблюдаются;
//   • заготовка кладётся туда, где остаток свободного прямоугольника
//     минимален (best area fit);
//   • каждую заготовку пробуем и как есть, и повёрнутой на 90° —
//     поворот выбирается независимо для каждой заготовки; для отдельных
//     форм поворот можно запретить или зафиксировать;
//   • раскладка считается несколько раз (разные порядки заготовок и
//     варианты разреза) — берётся лучшая: сначала по числу коробок,
//     потом по использованной площади.
//
// Алгоритм детерминированный: одинаковые входные данные дают одинаковый
// результат (важно для тестов и для повторяемости расчёта).
// =========================================================

import type { NestResult, Placement, Rect } from "./types";
import {
  relaxSteps,
  withUnplaced,
  type CountLayout,
} from "../sheet-manual-layout";

/** Штанцформа для раскладки: габарит заготовки и сколько её класть. */
export interface NestDie {
  id: string;
  name: string;
  /** Сторона A, мм. */
  a: number;
  /** Сторона B, мм. */
  b: number;
  /** Сколько заготовок класть на лист. */
  qty: number;
  /** Можно ли поворачивать заготовку на 90°. */
  allowRotate?: boolean;
  /** Зафиксировать поворот (true — только повёрнутая). */
  forceRotate?: boolean;
}

type Split = "horizontal" | "vertical";

type Blank = {
  dieId: string;
  dieName: string;
  w: number;
  h: number;
  allowRotate: boolean;
  forceRotate: boolean;
};

/** Порядок укладки заготовок. */
export type OrderStrategy =
  | "area-desc"
  | "area-asc"
  | "side-desc"
  | "width-desc"
  | "height-desc"
  | "user";

export const ORDER_STRATEGIES: readonly OrderStrategy[] = [
  "area-desc",
  "area-asc",
  "side-desc",
  "width-desc",
  "height-desc",
  "user",
];

export const ORDER_STRATEGY_LABELS: Record<OrderStrategy, string> = {
  "area-desc": "Сначала крупные",
  "area-asc": "Сначала мелкие",
  "side-desc": "Сначала длинные",
  "width-desc": "Сначала широкие",
  "height-desc": "Сначала высокие",
  user: "Как в списке",
};

const SPLITS: Split[] = ["horizontal", "vertical"];

function area(r: Rect): number {
  return r.w * r.h;
}

/** Сортировка заготовок по выбранной стратегии. */
function sortBlanks(blanks: Blank[], strategy: OrderStrategy): Blank[] {
  const copy = blanks.slice();
  switch (strategy) {
    case "area-desc":
      copy.sort(
        (x, y) => y.w * y.h - x.w * x.h || Math.max(y.w, y.h) - Math.max(x.w, y.h),
      );
      break;
    case "area-asc":
      copy.sort((x, y) => x.w * x.h - y.w * y.h);
      break;
    case "side-desc":
      copy.sort(
        (x, y) => Math.max(y.w, y.h) - Math.max(x.w, x.h) || y.w * y.h - x.w * x.h,
      );
      break;
    case "width-desc":
      copy.sort((x, y) => y.w - x.w || y.h - x.h);
      break;
    case "height-desc":
      copy.sort((x, y) => y.h - x.h || y.w - x.w);
      break;
    case "user":
    default:
      break;
  }
  return copy;
}

type Candidate = {
  rectIndex: number;
  rot: boolean;
  bw: number;
  bh: number;
  /** Остаток площади свободного прямоугольника — чем меньше, тем лучше. */
  leftover: number;
};

/**
 * Одна попытка упаковки: жадно кладём заготовки в свободные прямоугольники.
 * Заготовка, которая не влезает ни в один прямоугольник, пропускается —
 * её место могут занять мелкие.
 */
function packOnce(params: {
  blanks: Blank[];
  sheetW: number;
  sheetL: number;
  gap: number;
  edge: number;
  allowRotation: boolean;
  split: Split;
}): Placement[] {
  const { blanks, sheetW, sheetL, gap, edge, allowRotation, split } = params;

  const usableW = sheetW - 2 * edge;
  const usableH = sheetL - 2 * edge;
  if (!(usableW > 0 && usableH > 0)) return [];

  const free: Rect[] = [{ x: edge, y: edge, w: usableW, h: usableH }];
  const placements: Placement[] = [];

  for (const blank of blanks) {
    let best: Candidate | null = null;

    for (let i = 0; i < free.length; i += 1) {
      const rect = free[i];
      const orientations: Array<{ rot: boolean; w: number; h: number }> = [];
      if (blank.forceRotate) {
        orientations.push({ rot: true, w: blank.h, h: blank.w });
      } else {
        orientations.push({ rot: false, w: blank.w, h: blank.h });
        const canRotate = allowRotation && blank.allowRotate !== false;
        if (canRotate && Math.abs(blank.w - blank.h) > 1e-9) {
          orientations.push({ rot: true, w: blank.h, h: blank.w });
        }
      }

      for (const orient of orientations) {
        if (orient.w > rect.w + 1e-9 || orient.h > rect.h + 1e-9) continue;
        const leftover = area(rect) - orient.w * orient.h;
        const better =
          !best ||
          leftover < best.leftover - 1e-9 ||
          // при равном остатке предпочитаем исходную ориентацию
          (Math.abs(leftover - best.leftover) <= 1e-9 && !orient.rot && best.rot);
        if (better) {
          best = {
            rectIndex: i,
            rot: orient.rot,
            bw: orient.w,
            bh: orient.h,
            leftover,
          };
        }
      }
    }

    if (!best) continue;

    const rect = free[best.rectIndex];
    placements.push({
      x: rect.x,
      y: rect.y,
      w: best.bw,
      h: best.bh,
      rot: best.rot,
      dieId: blank.dieId,
      dieName: blank.dieName,
    });

    // Гильотинный разрез свободного прямоугольника на два.
    const restW = rect.w - best.bw - gap;
    const restH = rect.h - best.bh - gap;

    const pieces: Rect[] = [];
    if (split === "horizontal") {
      // рез поперёк: снизу полоса во всю ширину, справа — полоса высотой в заготовку
      if (restH > 1e-9) {
        pieces.push({ x: rect.x, y: rect.y + best.bh + gap, w: rect.w, h: restH });
      }
      if (restW > 1e-9) {
        pieces.push({ x: rect.x + best.bw + gap, y: rect.y, w: restW, h: best.bh });
      }
    } else {
      // рез вдоль: справа полоса во всю высоту, снизу — полоса шириной в заготовку
      if (restW > 1e-9) {
        pieces.push({ x: rect.x + best.bw + gap, y: rect.y, w: restW, h: rect.h });
      }
      if (restH > 1e-9) {
        pieces.push({ x: rect.x, y: rect.y + best.bh + gap, w: best.bw, h: restH });
      }
    }

    free.splice(best.rectIndex, 1, ...pieces);
  }

  return placements;
}

/** Сравнение двух раскладок: больше коробок — лучше, при равенстве меньше отход. */
function betterThan(
  candidate: { count: number; used: number },
  current: { count: number; used: number },
): boolean {
  if (candidate.count !== current.count) return candidate.count > current.count;
  return candidate.used > current.used + 1e-9;
}

/** Итоги по готовым заготовкам: сколько легло, сколько площади ушло. */
export function summarizePlacements(
  placements: Placement[],
  sheetW: number,
  sheetL: number,
): NestResult {
  const sheetAreaM2 = (sheetW * sheetL) / 1e6;
  const counts: Record<string, number> = {};
  let used = 0;
  for (const placement of placements) {
    counts[placement.dieId] = (counts[placement.dieId] ?? 0) + 1;
    used += placement.w * placement.h;
  }
  const usedAreaM2 = used / 1e6;
  return {
    placements,
    counts,
    total: placements.length,
    usedAreaM2,
    sheetAreaM2,
    wasteAreaM2: Math.max(0, sheetAreaM2 - usedAreaM2),
    utilization: sheetAreaM2 > 0 ? (usedAreaM2 / sheetAreaM2) * 100 : 0,
    cuts: placements.length,
  };
}

function toBlanks(dies: NestDie[]): Blank[] {
  const blanks: Blank[] = [];
  for (const die of dies) {
    if (!(die.a > 0 && die.b > 0)) continue;
    const count = Math.max(0, Math.floor(die.qty));
    for (let i = 0; i < count; i += 1) {
      blanks.push({
        dieId: die.id,
        dieName: die.name,
        w: die.a,
        h: die.b,
        allowRotate: die.allowRotate !== false,
        forceRotate: Boolean(die.forceRotate),
      });
    }
  }
  return blanks;
}

/**
 * Раскладка заданного набора заготовок на листе.
 * Возвращает лучшую найденную раскладку: сначала по числу коробок,
 * потом по использованной площади (меньше отход).
 */
export function nestDies(params: {
  sheetW: number;
  sheetL: number;
  /** Зазор между заготовками, мм. */
  gap: number;
  /** Отступ от края листа, мм. */
  edge: number;
  /** Штанцформы: габарит заготовки и сколько её класть на лист. */
  dies: NestDie[];
  /** Разрешено ли поворачивать заготовки на 90° (общий выключатель). */
  allowRotation?: boolean;
  /** Какие порядки укладки перебирать (по умолчанию — все). */
  orders?: readonly OrderStrategy[];
}): NestResult {
  const { sheetW, sheetL, gap, edge, dies, allowRotation = true } = params;
  const sheetArea = (sheetW * sheetL) / 1e6;

  const blanks = toBlanks(dies);

  if (!blanks.length) {
    return {
      placements: [],
      counts: {},
      total: 0,
      usedAreaM2: 0,
      sheetAreaM2: sheetArea,
      wasteAreaM2: sheetArea,
      utilization: 0,
      cuts: 0,
    };
  }

  const orders = params.orders ?? ORDER_STRATEGIES;
  let bestPlacements: Placement[] = [];
  let bestUsed = 0;

  for (const strategy of orders) {
    const ordered = sortBlanks(blanks, strategy);
    for (const split of SPLITS) {
      const placements = packOnce({
        blanks: ordered,
        sheetW,
        sheetL,
        gap,
        edge,
        allowRotation,
        split,
      });
      const used = placements.reduce((sum, p) => sum + p.w * p.h, 0);
      if (
        betterThan(
          { count: placements.length, used },
          { count: bestPlacements.length, used: bestUsed },
        )
      ) {
        bestPlacements = placements;
        bestUsed = used;
      }
    }
  }

  return summarizePlacements(bestPlacements, sheetW, sheetL);
}

/** Форма для подбора микса: габарит заготовки и доля в заказе. */
export interface MixForm {
  id: string;
  name: string;
  a: number;
  b: number;
  /**
   * Сколько коробок этой формы нужно всего (по заказу). Используется
   * для подбора пропорции на листе. Ноль — форму в микс не берём.
   */
  demand: number;
  /** Можно ли поворачивать заготовку на 90°. */
  allowRotate?: boolean;
  /** Зафиксировать поворот. */
  forceRotate?: boolean;
}

/** Результат подбора микса: раскладка листа и покрытие заказа. */
export interface MixResult extends NestResult {
  /** Сколько коробок каждой формы помещается на один лист. */
  perSheet: Record<string, number>;
  /** Сколько коробок каждой формы нужно всего. */
  demand: Record<string, number>;
  /** Сколько листов нужно на заказ. */
  sheets: number;
  /** Сколько коробок будет сделано (с запасом до целых листов). */
  produced: number;
  /** Хватает ли одного состава на заказ. */
  coversDemand: boolean;
}

/**
 * Сколько листов нужно на заказ при таком составе листа — по самой
 * «требовательной» форме. Отдельно от подбора: тем же правилом
 * считается раскладка, которую человек поправил руками.
 */
export function mixCoverage(
  demand: Record<string, number>,
  perSheet: Record<string, number>,
): { sheets: number; produced: number; coversDemand: boolean } {
  let sheets = 0;
  for (const [id, need] of Object.entries(demand)) {
    const per = perSheet[id] ?? 0;
    if (per > 0) sheets = Math.max(sheets, Math.ceil(need / per));
  }
  return {
    sheets,
    produced: sheets * Object.values(perSheet).reduce((a, b) => a + b, 0),
    coversDemand: Object.entries(demand).every(
      ([id, need]) => sheets * (perSheet[id] ?? 0) >= need,
    ),
  };
}

/**
 * Раскладка микса, где число коробок каждой формы задал человек.
 *
 * Не легло с отступом и зазором — пробуем без них. Что не поместилось и
 * так, показываем рядом с листом: число коробок остаётся заданным.
 */
export function nestExactCounts(params: {
  sheetW: number;
  sheetL: number;
  gap: number;
  edge: number;
  dies: NestDie[];
  allowRotation?: boolean;
}): CountLayout<Placement> {
  const { sheetW, sheetL, gap, edge, dies, allowRotation } = params;
  const wanted = dies.reduce((sum, die) => sum + Math.floor(die.qty), 0);
  // Много заготовок — перебираем меньше порядков, иначе ввод подвисает.
  const orders: readonly OrderStrategy[] =
    wanted > 60 ? ["area-desc", "user"] : ORDER_STRATEGIES;
  let best: Placement[] = [];
  let relaxed = false;
  const steps = relaxSteps({ gap, edge });
  for (let i = 0; i < steps.length; i += 1) {
    const { placements } = nestDies({
      sheetW,
      sheetL,
      ...steps[i],
      dies,
      allowRotation,
      orders,
    });
    if (i === 0 || placements.length > best.length) {
      best = placements;
      relaxed = i > 0;
    }
    if (best.length >= wanted) break;
  }

  const missing: Placement[] = [];
  for (const die of dies) {
    const placed = best.filter((p) => p.dieId === die.id).length;
    const turned = Boolean(die.forceRotate);
    for (let i = placed; i < Math.floor(die.qty); i += 1) {
      missing.push({
        x: 0,
        y: 0,
        w: turned ? die.b : die.a,
        h: turned ? die.a : die.b,
        rot: turned,
        dieId: die.id,
        dieName: die.name,
      });
    }
  }
  return {
    blanks: withUnplaced(best, missing, { w: sheetW, h: sheetL, gap, edge }),
    relaxed,
  };
}

/**
 * Подбор микса: сколько коробок каждой формы класть на один лист.
 *
 * Пропорция берётся из заказа: формы делят лист в той же доле, в какой
 * они нужны. Перебираем общее число заготовок на листе (от максимума
 * вниз) и берём первый вариант, который реально влезает. Дальше считаем
 * листы на весь заказ.
 */
export function optimizeMix(params: {
  sheetW: number;
  sheetL: number;
  gap: number;
  edge: number;
  forms: MixForm[];
  /** Максимум заготовок одной формы на листе (считается сверху). */
  caps: Record<string, number>;
  allowRotation?: boolean;
}): MixResult {
  const { sheetW, sheetL, gap, edge, forms, caps, allowRotation = true } = params;
  const active = forms.filter(
    (form) => form.demand > 0 && form.a > 0 && form.b > 0,
  );
  const demand: Record<string, number> = {};
  for (const form of active) demand[form.id] = Math.floor(form.demand);

  const empty = summarizePlacements([], sheetW, sheetL);
  if (!active.length) {
    return {
      ...empty,
      perSheet: {},
      demand: {},
      sheets: 0,
      produced: 0,
      coversDemand: false,
    };
  }

  const totalDemand = active.reduce((sum, form) => sum + demand[form.id], 0);
  const share = (id: string): number => demand[id] / totalDemand;

  // Максимум заготовок на листе для каждой формы.
  let maxTotal = 0;
  for (const form of active) {
    const cap = Math.max(0, Math.floor(caps[form.id] ?? 0));
    if (cap <= 0) {
      return { ...empty, perSheet: {}, demand, sheets: 0, produced: 0, coversDemand: false };
    }
    // Столько заготовок этой формы влезет, если её доля = 100 %.
    maxTotal = Math.max(maxTotal, Math.floor(cap / share(form.id)));
  }

  /** Набор заготовок на лист при общем количестве total. */
  const picksFor = (total: number): NestDie[] => {
    const picks: NestDie[] = [];
    let assigned = 0;
    for (const form of active) {
      const cap = Math.max(0, Math.floor(caps[form.id] ?? 0));
      const qty = Math.max(1, Math.min(cap, Math.round(share(form.id) * total)));
      picks.push({
        id: form.id,
        name: form.name,
        a: form.a,
        b: form.b,
        qty,
        allowRotate: form.allowRotate,
        forceRotate: form.forceRotate,
      });
      assigned += qty;
    }
    return assigned > 0 ? picks : [];
  };

  // Поиск: от максимума вниз, пока набор не ляжет на лист.
  const quickOrders: readonly OrderStrategy[] = ["area-desc", "user"];
  let bestPicks: NestDie[] = [];
  // Считаем «лучшим» результатом пустую раскладку и заменяем её первой
  // удачной: так сравнение всегда идёт с числами, а не с null.
  let bestResult: NestResult = summarizePlacements([], sheetW, sheetL);

  for (let total = maxTotal; total >= active.length; total -= 1) {
    const picks = picksFor(total);
    if (!picks.length) continue;
    const result = nestDies({
      sheetW,
      sheetL,
      gap,
      edge,
      dies: picks,
      allowRotation,
      orders: quickOrders,
    });
    const fits = picks.every((pick) => (result.counts[pick.id] ?? 0) >= pick.qty);
    if (!fits) continue;

    // Финальный проход со всеми порядками — ищем лучшую раскладку.
    const refined = nestDies({
      sheetW,
      sheetL,
      gap,
      edge,
      dies: picks,
      allowRotation,
    });
    const refinedFits = picks.every(
      (pick) => (refined.counts[pick.id] ?? 0) >= pick.qty,
    );
    const chosen = refinedFits ? refined : result;
    if (
      chosen.total > bestResult.total ||
      (chosen.total === bestResult.total &&
        chosen.usedAreaM2 > bestResult.usedAreaM2 + 1e-9)
    ) {
      bestResult = chosen;
      bestPicks = picks;
    }
    // Нашли максимум, который лёг: меньше брать смысла нет.
    break;
  }

  if (bestResult.total === 0) {
    // Ни один набор не лёг — пробуем по одной заготовке каждой формы.
    const picks = picksFor(active.length);
    bestResult = nestDies({
      sheetW,
      sheetL,
      gap,
      edge,
      dies: picks,
      allowRotation,
    });
    bestPicks = picks;
  }

  const perSheet: Record<string, number> = { ...bestResult.counts };

  const { sheets, produced, coversDemand } = mixCoverage(demand, perSheet);

  return {
    ...bestResult,
    perSheet,
    demand,
    sheets,
    produced,
    coversDemand,
  };
}

/**
 * Сколько заготовок одной штанцформы помещается на лист (без учёта
 * остальных форм) — потолок для микса.
 */
export function maxOnSheet(params: {
  sheetW: number;
  sheetL: number;
  gap: number;
  edge: number;
  die: { id: string; name: string; a: number; b: number };
  allowRotation?: boolean;
}): number {
  const { sheetW, sheetL, gap, edge, die } = params;
  if (!(die.a > 0 && die.b > 0)) return 0;
  const usableW = sheetW - 2 * edge;
  const usableH = sheetL - 2 * edge;
  if (!(usableW > 0 && usableH > 0)) return 0;

  const allowRotation = params.allowRotation ?? true;
  const orientations: Array<{ w: number; h: number }> = [{ w: die.a, h: die.b }];
  if (allowRotation && Math.abs(die.a - die.b) > 1e-9) {
    orientations.push({ w: die.b, h: die.a });
  }

  let best = 0;
  for (const orient of orientations) {
    const cols = Math.floor((usableW + gap + 1e-9) / (orient.w + gap));
    const rows = Math.floor((usableH + gap + 1e-9) / (orient.h + gap));
    if (cols < 1 || rows < 1) continue;
    best = Math.max(best, cols * rows);
  }
  return best;
}
