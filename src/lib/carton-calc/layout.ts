// =========================================================
// FILE: src/lib/carton-calc/layout.ts
// Раскладка ОДНОЙ штанцформы по листу (сетка) — как в исходном
// калькуляторе гофрокартона.
//
// Режимы:
//   none  — без поворота, ровная сетка;
//   rot   — сетка, заготовки можно повернуть на 90°;
//   smart — смешанная: сетка + повороты + остатки листа (поиск лучшего
//           заполнения полосы и угла).
//
// Для нескольких разных штанцформ на одном листе — src/lib/carton-calc/nesting.ts.
// =========================================================

import type { GridLayout, GridRect, LayoutMode } from "./types";

/** Сетка прямоугольников: cols по X, rows по Y. */
function gridRects(
  cols: number,
  rows: number,
  pw: number,
  ph: number,
  gap: number,
  ox: number,
  oy: number,
  rot: boolean,
): GridRect[] {
  const rects: GridRect[] = [];
  for (let i = 0; i < cols; i += 1) {
    for (let j = 0; j < rows; j += 1) {
      rects.push({
        x: ox + i * (pw + gap),
        y: oy + j * (ph + gap),
        w: pw,
        h: ph,
        rot,
      });
    }
  }
  return rects;
}

type Fill = { n: number; gen: (ox: number, oy: number) => GridRect[] };

/**
 * Лучшее заполнение области aw×al заготовками bw×bh.
 * В режиме smart ищет смешанную раскладку: полоса из k колонок + остаток.
 */
function bestFill(
  aw: number,
  al: number,
  bw: number,
  bh: number,
  gap: number,
  mode: LayoutMode,
  depth: number,
): Fill {
  let best: Fill = { n: 0, gen: () => [] };

  const orients: Array<{ w: number; h: number; rot: boolean }> = [
    { w: bw, h: bh, rot: false },
  ];
  if (mode !== "none" && Math.abs(bw - bh) > 1e-9) {
    orients.push({ w: bh, h: bw, rot: true });
  }

  const minSide = Math.min(bw, bh);

  for (const orient of orients) {
    const pw = orient.w;
    const ph = orient.h;
    if (pw > aw + 1e-9 || ph > al + 1e-9) continue;

    const cols = Math.floor((aw + gap + 1e-9) / (pw + gap));
    const rows = Math.floor((al + gap + 1e-9) / (ph + gap));
    if (cols < 1 || rows < 1) continue;

    if (cols * rows > best.n) {
      best = {
        n: cols * rows,
        gen: (ox, oy) =>
          gridRects(cols, rows, pw, ph, gap, ox, oy, orient.rot),
      };
    }

    if (mode === "smart" && depth > 0) {
      // Полоса из k колонок + раскладка в оставшейся полосе справа.
      for (let k = 1; k <= cols; k += 1) {
        const blockW = k * pw + (k - 1) * gap;
        const restW = aw - blockW - gap;
        if (restW < minSide - 1e-9) continue;
        const sub = bestFill(restW, al, bw, bh, gap, mode, depth - 1);
        const n = k * rows + sub.n;
        if (n > best.n) {
          best = {
            n,
            gen: (ox, oy) =>
              gridRects(k, rows, pw, ph, gap, ox, oy, orient.rot).concat(
                sub.gen(ox + blockW + gap, oy),
              ),
          };
        }
      }
      // Полоса из k рядов + раскладка в оставшейся полосе снизу.
      for (let k = 1; k <= rows; k += 1) {
        const blockH = k * ph + (k - 1) * gap;
        const restH = al - blockH - gap;
        if (restH < minSide - 1e-9) continue;
        const sub = bestFill(aw, restH, bw, bh, gap, mode, depth - 1);
        const n = k * cols + sub.n;
        if (n > best.n) {
          best = {
            n,
            gen: (ox, oy) =>
              gridRects(cols, k, pw, ph, gap, ox, oy, orient.rot).concat(
                sub.gen(ox, oy + blockH + gap),
              ),
          };
        }
      }
    }
  }

  return best;
}

/**
 * Раскладка одной штанцформы на листе.
 * Лист: W×L мм, отступ от края edge мм, зазор между заготовками gap мм.
 */
export function gridLayout(params: {
  sheetW: number;
  sheetL: number;
  /** Сторона A заготовки, мм. */
  a: number;
  /** Сторона B заготовки, мм. */
  b: number;
  /** Зазор между заготовками, мм. */
  gap: number;
  /** Отступ от края листа, мм. */
  edge: number;
  mode: LayoutMode;
}): GridLayout {
  const { sheetW, sheetL, a, b, gap, edge, mode } = params;
  const aw = sheetW - 2 * edge;
  const al = sheetL - 2 * edge;
  const sheetArea = (sheetW * sheetL) / 1e6;

  if (!(aw > 0 && al > 0 && a > 0 && b > 0)) {
    return { n: 0, rects: [], usedAreaM2: 0, sheetAreaM2: sheetArea, utilization: 0 };
  }

  // Чем больше заготовок влезает, тем меньше глубина перебора:
  // на больших листах полный поиск не нужен (иначе он очень долгий).
  const est = aw / (Math.min(a, b) + gap) + al / (Math.min(a, b) + gap);
  const depth = mode === "smart" ? (est > 400 ? 0 : est > 120 ? 1 : 2) : 0;

  const fill = bestFill(aw, al, a, b, gap, mode, depth);
  const rects = fill.gen(edge, edge);
  const usedAreaM2 = (fill.n * a * b) / 1e6;

  return {
    n: fill.n,
    rects,
    usedAreaM2,
    sheetAreaM2: sheetArea,
    utilization: sheetArea > 0 ? (usedAreaM2 / sheetArea) * 100 : 0,
  };
}
