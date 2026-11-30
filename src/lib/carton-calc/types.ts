// =========================================================
// FILE: src/lib/carton-calc/types.ts
// Типы калькулятора гофрокартона: база картона, база штанцформ,
// форматы листа, геометрия раскладки.
//
// Ничего React и ничего Supabase: только данные и геометрия, чтобы
// расчёты можно было проверять тестами и звать с сервера.
// =========================================================

/** Марка картона: цена материала за м². */
export interface CartonBoard {
  id: string;
  /** Марка: «Т22 B», «Т23 C» … */
  name: string;
  /** Цена за 1 м², ₽. */
  pricePerM2: number;
  /** Тип гофры: B, C, E, BC … */
  wave: string;
  /** Число слоёв: 3, 5 … */
  layers: number;
}

/** Штанцформа (заготовка): габарит высечки под коробку. */
export interface CartonDie {
  id: string;
  /** Название: «Коробка 300×200» … */
  name: string;
  /** Сторона A заготовки, мм. */
  a: number;
  /** Сторона B заготовки, мм. */
  b: number;
  note?: string;
}

/** Формат листа гофрокартона. */
export interface SheetFormat {
  id: string;
  /** Подпись: «1200×800». */
  name: string;
  /** Ширина листа, мм. */
  w: number;
  /** Длина листа, мм. */
  l: number;
}

/** Прямоугольник на листе. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Прямоугольник заготовки в сетке (с признаком поворота). */
export interface GridRect extends Rect {
  /** Заготовка повёрнута на 90°. */
  rot: boolean;
}

/** Одна заготовка, положенная на лист. */
export interface Placement extends Rect {
  /** Повёрнута на 90°. */
  rot: boolean;
  /** id штанцформы из базы. */
  dieId: string;
  /** Название штанцформы (для подписи на схеме). */
  dieName: string;
}

/** Режим раскладки одной штанцформы (сетка). */
export type LayoutMode = "none" | "rot" | "smart";

/** Раскладка одной штанцформы сеткой. */
export interface GridLayout {
  /** Сколько заготовок помещается на лист. */
  n: number;
  /** Прямоугольники заготовок на листе. */
  rects: GridRect[];
  /** Использованная площадь заготовок, м². */
  usedAreaM2: number;
  /** Площадь листа, м². */
  sheetAreaM2: number;
  /** Доля использования листа, %. */
  utilization: number;
}

/** Итог раскладки нескольких штанцформ (микс). */
export interface NestResult {
  /** Положения заготовок на листе. */
  placements: Placement[];
  /** Сколько заготовок каждой штанцформы поместилось. */
  counts: Record<string, number>;
  /** Всего заготовок на листе. */
  total: number;
  /** Площадь заготовок, м². */
  usedAreaM2: number;
  /** Площадь листа, м². */
  sheetAreaM2: number;
  /** Отход (свободная площадь), м². */
  wasteAreaM2: number;
  /** Доля использования листа, %. */
  utilization: number;
  /** Примерное число резов (гильотинных). */
  cuts: number;
}
