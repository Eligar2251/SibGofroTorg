// =========================================================
// FILE: src/lib/carton-calc/fit.ts
// Подбор листа под заданную цену.
//
// Задача: «коробка стоит столько-то — какой размер листа выгоднее?».
// Перебираем размеры листа (кратные стороне заготовки), считаем, сколько
// коробок помещается и сколько стоит одна, и возвращаем лучшие варианты.
//
// В отличие от исходного калькулятора, где перебор смотрел только на
// равномерную сетку, здесь раскладка считается настоящим упаковщиком:
// с поворотами, добором места и несколькими формами сразу.
// =========================================================

import { gridLayout } from "./layout";
import { maxOnSheet, nestDies, type NestDie } from "./nesting";
import { sheetPrice } from "./pricing";
import type { CartonDie } from "./types";

/** Штанцформа для перебора: габарит и сколько её класть. */
export type FitDie = CartonDie;

/** Вариант листа, найденный перебором. */
export interface SheetFitOption {
  /** Ширина листа, мм. */
  w: number;
  /** Длина листа, мм. */
  l: number;
  /** Площадь листа, м². */
  areaM2: number;
  /** Цена листа, ₽. */
  price: number;
  /** Сколько коробок помещается на лист. */
  perSheet: number;
  /** Цена одной коробки по материалу, ₽. */
  pricePerBox: number;
  /** Доля использования листа, %. */
  utilization: number;
}

/** Параметры перебора. */
export interface SheetFitParams {
  /**
   * Цена за 1 м², ₽.
   *
   * Берётся из выбранного листа: человек задаёт цену за лист, а цена
   * за м² считается (цена листа ÷ площадь). Дальше перебор размеров
   * считает цену каждого варианта от неё.
   */
  pricePerM2: number;
  /** Штанцформы, которые кладутся на лист (одна или несколько). */
  dies: FitDie[];
  /** Зазор между заготовками, мм. */
  gap: number;
  /** Отступ от края листа, мм. */
  edge: number;
  /** Разрешено ли поворачивать заготовки. */
  allowRotation: boolean;
  /** Минимальный размер стороны листа, мм. */
  minSide: number;
  /** Максимальный размер стороны листа, мм. */
  maxSide: number;
  /** Шаг перебора, мм. */
  step: number;
  /** Сколько вариантов вернуть. */
  limit: number;
}

/**
 * Перебор размеров листа.
 *
 * Шаг — общий делитель сторон заготовок: тогда заготовки ложатся ровно,
 * без «хвостов» по краю. Дополнительно проверяем несколько шагов вокруг,
 * чтобы найти варианты, где лист чуть меньше, а коробок столько же.
 */
export function findSheetFits(params: SheetFitParams): SheetFitOption[] {
  const {
    pricePerM2: perM2,
    dies,
    gap,
    edge,
    allowRotation,
    minSide,
    maxSide,
    step,
    limit,
  } = params;

  const active = dies.filter((die) => die.a > 0 && die.b > 0);
  if (!active.length) return [];

  const sides = new Set<number>();
  for (const die of active) {
    sides.add(Math.round(die.a));
    sides.add(Math.round(die.b));
  }
  const baseStep = Math.max(10, Math.min(...sides));

  const steps = new Set<number>([baseStep]);
  for (const delta of [0, 5, 10, 20, 25]) {
    if (baseStep + delta <= maxSide) steps.add(baseStep + delta);
    if (baseStep - delta >= 10) steps.add(baseStep - delta);
  }

  const options: SheetFitOption[] = [];
  const seen = new Set<string>();

  for (const st of steps) {
    if (st <= 0) continue;
    for (let w = minSide; w <= maxSide; w += st) {
      for (let l = minSide; l <= maxSide; l += st) {
        const key = `${w}x${l}`;
        if (seen.has(key)) continue;
        seen.add(key);

        const nestDiesParams: NestDie[] = active.map((die) => ({
          id: die.id,
          name: die.name,
          a: die.a,
          b: die.b,
          qty: maxOnSheet({
            sheetW: w,
            sheetL: l,
            gap,
            edge,
            die,
            allowRotation,
          }),
        }));

        const result = nestDies({
          sheetW: w,
          sheetL: l,
          gap,
          edge,
          dies: nestDiesParams,
          allowRotation,
        });

        if (result.total <= 0) continue;

        const area = (w * l) / 1e6;
        const price = sheetPrice(area, perM2);
        options.push({
          w,
          l,
          areaM2: area,
          price,
          perSheet: result.total,
          pricePerBox: price / result.total,
          utilization: result.utilization,
        });
      }
    }
  }

  options.sort((a, b) => {
    if (Math.abs(a.pricePerBox - b.pricePerBox) > 1e-9) {
      return a.pricePerBox - b.pricePerBox;
    }
    return b.utilization - a.utilization;
  });

  return options.slice(0, Math.max(1, limit));
}

/**
 * Быстрая оценка: сколько коробок помещается на лист при равномерной
 * сетке (как в исходном калькуляторе) — для сравнения с упаковщиком.
 */
export function gridPerSheet(params: {
  sheetW: number;
  sheetL: number;
  die: CartonDie;
  gap: number;
  edge: number;
  mode: "none" | "rot" | "smart";
}): number {
  return gridLayout({
    sheetW: params.sheetW,
    sheetL: params.sheetL,
    a: params.die.a,
    b: params.die.b,
    gap: params.gap,
    edge: params.edge,
    mode: params.mode,
  }).n;
}
