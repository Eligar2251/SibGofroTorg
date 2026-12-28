// =========================================================
// FILE: src/lib/custom-box-price.ts
// Примерная цена самосборной коробки на закрытой странице заказа.
//
// Идея из ТЗ: смотрим размеры клиента и размеры коробок нашего прайса
// (каталог товаров с габаритами и ценами) и выдаём диапазон похожих
// цен, например «от 30 до 45 ₽». Если коробка ни на что не похожа
// (например, очень большая) — говорим «цена после расчёта».
//
// Модуль без React и без базы: формулу проверяют тесты
// (tests/box-die-registry.test.mjs).
// =========================================================

/** Коробка из прайса (каталога) для сравнения размеров. */
export interface CatalogBoxPriceInput {
  id: string;
  name: string;
  lengthMm: number;
  widthMm: number;
  heightMm: number;
  /** Цена за штуку, ₽. */
  price: number;
}

export type CustomBoxPriceEstimate =
  | {
      kind: "range";
      /** Нижняя граница диапазона, ₽/шт (целое). */
      min: number;
      /** Верхняя граница диапазона, ₽/шт (целое). */
      max: number;
      /** Сколько ближайших коробок прайса вошло в оценку. */
      matchCount: number;
      /** Применённая наценка за марку картона, %. */
      markupPct?: number;
      /** Применённая наценка за размер, ₽/шт. */
      deltaRub?: number;
    }
  | { kind: "after-quote" };

/** Настройки наценок из админки самосборных: марка картона (%) и размер (₽/шт). */
export interface CustomBoxPriceAdjustments {
  /** Наценка за марку картона, % к ориентиру цены. */
  markupPct?: number;
  /** Наценка за размер коробки, ₽/шт сверху. */
  deltaRub?: number;
}

/**
 * Цена строится по БЛИЖАЙШЕМУ размеру коробки с сайта — точное
 * сравнение габаритов, а не разброс цен по всем похожим (иначе
 * получается «от 19 до 60»). С коробкой, сопоставимой по точности
 * совпадения (в пределах 3%), усредняем — это случай «тот же размер,
 * другая цена».
 */
const TIE_EPS = 1.03;
/** Дальше этого не гадаем: ближайшая сторона в SIMILAR_LIMIT раз — «после расчёта». */
const SIMILAR_LIMIT = 1.5;
/** Сколько ближайших коробок максимум усредняем в ориентир цены. */
const MAX_NEAR = 3;
/**
 * Поправка цены на объём: материал растёт примерно как площадь (линейный
 * масштаб в квадрате), но зажимаем туго, чтобы цена цеплялась за прайс.
 */
const ADJUST_MIN = 0.85;
const ADJUST_MAX = 1.2;
/** Диапазон — коридор ±5 ₽ вокруг ориентира: не шире 10 ₽ («максимум 10р»). */
const RANGE_HALF = 5;
/** Минимальный габарит коробки, мм — мельче не считаем. */
const MIN_DIM_MM = 10;

function sortedDims(
  lengthMm: number,
  widthMm: number,
  heightMm: number
): number[] | null {
  const dims = [lengthMm, widthMm, heightMm]
    .map((v) => Math.round(Number(v)))
    .sort((a, b) => b - a);
  if (dims.some((v) => !Number.isFinite(v) || v < MIN_DIM_MM)) return null;
  return dims;
}

/**
 * Оценивает примерную цену коробки по прайсу (каталогу) с размерами.
 *
 * Точно определяем размер коробки и сравниваем его с коробками сайта:
 * три габарита сопоставляются без привязки к Д/Ш/В (коробку можно
 * повернуть). Ориентир цены — БЛИЖАЙШАЯ коробка прайса (равнозначные
 * по точности совпадения усредняются), с тугой поправкой на объём.
 * Итоговый диапазон — коридор ±5 ₽ вокруг ориентира, то есть никогда
 * не шире 10 ₽. Если даже ближайшая коробка отличается любой стороной
 * более чем в SIMILAR_LIMIT раз (например, заказ очень большой) —
 * «цена после расчёта».
 */
export function estimateCustomBoxPrice(
  lengthMm: number,
  widthMm: number,
  heightMm: number,
  boxes: readonly CatalogBoxPriceInput[],
  adjustments?: CustomBoxPriceAdjustments
): CustomBoxPriceEstimate {
  const customer = sortedDims(lengthMm, widthMm, heightMm);
  if (!customer) return { kind: "after-quote" };
  const customerVolume = customer[0] * customer[1] * customer[2];

  const scored: {
    price: number;
    worstRatio: number;
    volume: number;
  }[] = [];
  for (const box of boxes) {
    const price = Number(box.price);
    if (!Number.isFinite(price) || price <= 0) continue;
    const dims = sortedDims(box.lengthMm, box.widthMm, box.heightMm);
    if (!dims) continue;
    let worst = 0;
    for (let i = 0; i < 3; i += 1) {
      const ratio = dims[i] / customer[i];
      worst = Math.max(worst, Math.abs(Math.log(ratio)));
    }
    scored.push({ price, worstRatio: worst, volume: dims[0] * dims[1] * dims[2] });
  }
  if (scored.length === 0) return { kind: "after-quote" };

  scored.sort((a, b) => a.worstRatio - b.worstRatio);

  // Ни одна коробка прайса не близка по размеру — не гадаем.
  const closest = scored[0];
  if (closest.worstRatio > Math.log(SIMILAR_LIMIT)) {
    return { kind: "after-quote" };
  }

  // Ориентир цены — ближайшая коробка прайса по размеру. Считаем
  // равнозначными те, что совпадают с ней по точности в пределах 3%
  // (тот же размер — другая цена/картон).
  const matches = scored
    .filter((m) => m.worstRatio <= closest.worstRatio + Math.log(TIE_EPS))
    .slice(0, MAX_NEAR);

  let sum = 0;
  for (const match of matches) {
    const areaScale = Math.pow(customerVolume / match.volume, 2 / 3);
    const adjustment = Math.min(ADJUST_MAX, Math.max(ADJUST_MIN, areaScale));
    sum += match.price * adjustment;
  }
  const anchor = sum / matches.length;
  // Наценки из админки: за марку картона (процент) и за размер (рубли сверху).
  const markupPct =
    adjustments?.markupPct && Number.isFinite(adjustments.markupPct)
      ? Math.min(1000, Math.max(-90, adjustments.markupPct))
      : 0;
  const deltaRub =
    adjustments?.deltaRub && Number.isFinite(adjustments.deltaRub)
      ? Math.min(100_000, Math.max(-100_000, adjustments.deltaRub))
      : 0;
  const adjusted = Math.max(1, anchor * (1 + markupPct / 100) + deltaRub);
  const center = Math.round(adjusted);

  return {
    kind: "range",
    min: Math.max(1, center - RANGE_HALF),
    max: center + RANGE_HALF,
    matchCount: matches.length,
    ...(markupPct ? { markupPct } : {}),
    ...(deltaRub ? { deltaRub } : {}),
  };
}

import { gridLayout } from "./carton-calc/layout";

/** Вход расчёта чистой стоимости коробки (бета: админка, на сайте — когда задана цена м²). */
export interface CustomBoxCostInput {
  /** Габарит развёртки, мм. */
  blankW: number;
  blankH: number;
  /** Лист картона, мм (стандарт для Т-23 Е — 1440×1150). */
  sheetWidthMm: number;
  sheetLengthMm: number;
  /** Цена материала за м² листа, ₽. */
  pricePerM2Rub: number;
  /** Габариты коробки клиента, мм (для порога большой коробки). */
  lengthMm: number;
  widthMm: number;
  heightMm: number;
  /** Работа за обычную коробку, ₽. */
  workFeeRub: number;
  /** Работа за большую коробку, ₽. */
  bigWorkFeeRub: number;
  /** Большая коробка: наибольшая сторона не меньше порога, мм. */
  bigBoxThresholdMm: number;
  /**
   * Наценка за марку картона, % к себестоимости (авто — по цене за м²
   * относительно самой дешёвой марки, см. autoCustomBoxCardboardMarkupPct).
   */
  markupPct?: number;
  /** Наценка к себестоимости сверху, % (по умолчанию 60). */
  marginPct?: number;
  /** Наценка за размер, ₽/шт. */
  sizeMarkupRub?: number;
  gapMm?: number;
  edgeMm?: number;
}

export interface CustomBoxCostResult {
  blankW: number;
  blankH: number;
  /** Заготовок на листе. */
  perSheet: number;
  sheetAreaM2: number;
  usedAreaM2: number;
  utilization: number;
  /** Цена листа целиком, ₽. */
  sheetPriceRub: number;
  /** Материал на одну коробку (лист / заготовок на нём), ₽. */
  materialRub: number;
  /** Применённая работа за коробку, ₽. */
  workRub: number;
  isBigBox: boolean;
  /** Себестоимость коробки: материал + работа, ₽. */
  costRub: number;
  /** Применённая наценка за марку картона, %. */
  cardboardMarkupPct: number;
  /** Наценка за марку картона в рублях, ₽. */
  cardboardMarkupRub: number;
  /** Применённая наценка к себестоимости сверху, %. */
  marginPct: number;
  /** Наценка к себестоимости в рублях, ₽. */
  marginRub: number;
  /** Сумма всех наценок одной коробки, ₽. */
  markupRub: number;
  /** Чистая итоговая цена, ₽/шт. */
  totalRub: number;
  /** Клиентский диапазон: чистая цена округляется вверх, далее +5 ₽. */
  clientMinRub: number;
  clientMaxRub: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Чистая стоимость по листу: развёртка автоматически прикладывается
 * к стандартному листу марки, материал считается за м² (цена листа
 * делится на число заготовок), сверху работа (2 ₽ обычная / большая
 * ставка для больших коробок) и админские наценки.
 * Возвращает null, если заготовка не помещается на лист.
 */
export function calculateCustomBoxCost(input: CustomBoxCostInput): CustomBoxCostResult | null {
  const { blankW, blankH, sheetWidthMm, sheetLengthMm } = input;
  if (!(blankW > 0 && blankH > 0 && sheetWidthMm > 0 && sheetLengthMm > 0)) return null;
  if (!(input.pricePerM2Rub > 0)) return null;
  const layout = gridLayout({
    sheetW: sheetWidthMm,
    sheetL: sheetLengthMm,
    a: blankW,
    b: blankH,
    gap: Math.max(0, input.gapMm ?? 5),
    edge: Math.max(0, input.edgeMm ?? 10),
    mode: "smart",
  });
  if (layout.n <= 0) return null;
  const sheetPriceRub = input.pricePerM2Rub * layout.sheetAreaM2;
  const materialRub = sheetPriceRub / layout.n;
  const maxSide = Math.max(input.lengthMm || 0, input.widthMm || 0, input.heightMm || 0);
  const isBigBox = input.bigBoxThresholdMm > 0 && maxSide >= input.bigBoxThresholdMm;
  const workRub = isBigBox ? input.bigWorkFeeRub : input.workFeeRub;
  const subtotal = materialRub + workRub;
  const pct = Math.min(1000, Math.max(-90, input.markupPct || 0));
  const marginPct = Math.min(1000, Math.max(-90, input.marginPct ?? 60));
  const withPct = subtotal * (1 + pct / 100);
  const withMargin = withPct * (1 + marginPct / 100);
  const totalRub = Math.max(0, withMargin + (input.sizeMarkupRub || 0));
  const clientMinRub = Math.ceil(totalRub);
  return {
    blankW,
    blankH,
    perSheet: layout.n,
    sheetAreaM2: layout.sheetAreaM2,
    usedAreaM2: layout.usedAreaM2,
    utilization: layout.utilization,
    sheetPriceRub: round2(sheetPriceRub),
    materialRub: round2(materialRub),
    workRub: round2(workRub),
    isBigBox,
    costRub: round2(subtotal),
    cardboardMarkupPct: pct,
    cardboardMarkupRub: round2(withPct - subtotal),
    marginPct,
    marginRub: round2(withMargin - withPct),
    markupRub: round2(totalRub - subtotal),
    totalRub: round2(totalRub),
    clientMinRub,
    clientMaxRub: clientMinRub + 5,
  };
}

/** Минимум картона для расчётов цены по листу (структурная копия полей марки). */
export interface CustomBoxCardboardPricing {
  sheetWidthMm: number;
  sheetLengthMm: number;
  /** Цена стандартного листа целиком, ₽ (основной ввод в админке). */
  sheetPriceRub?: number;
  /** Цена за м² напрямую (старые конфиги), ₽. */
  pricePerM2Rub: number;
  enabled?: boolean;
}

/**
 * Действующая цена за м² этой марки: если задана цена стандартного
 * листа — делится на площадь листа (цена за м² считается сама),
 * иначе берётся напрямую заданная цена за м².
 */
export function effectiveCustomBoxPricePerM2Rub(cb: CustomBoxCardboardPricing): number {
  const sheetPrice = Number(cb.sheetPriceRub) || 0;
  const w = Number(cb.sheetWidthMm) || 0;
  const l = Number(cb.sheetLengthMm) || 0;
  if (sheetPrice > 0 && w > 0 && l > 0) {
    return sheetPrice / ((w * l) / 1_000_000);
  }
  return Number(cb.pricePerM2Rub) || 0;
}

/** Базовая цена за м² — самая дешёвая включённая марка с заданной ценой. */
export function baseCustomBoxPricePerM2Rub(
  cardboards: readonly CustomBoxCardboardPricing[]
): number {
  let base = 0;
  for (const cb of cardboards) {
    if (cb.enabled === false) continue;
    const price = effectiveCustomBoxPricePerM2Rub(cb);
    if (price > 0 && (base === 0 || price < base)) base = price;
  }
  return base;
}

/**
 * Автоматическая наценка за марку картона: насколько цена за м² этой
 * марки дороже самой дешёвой марки, в %. Если картон не дороже базы —
 * наценки нет.
 */
export function autoCustomBoxCardboardMarkupPct(
  cb: CustomBoxCardboardPricing,
  cardboards: readonly CustomBoxCardboardPricing[]
): number {
  const own = effectiveCustomBoxPricePerM2Rub(cb);
  const base = baseCustomBoxPricePerM2Rub(cardboards);
  if (!(own > 0) || !(base > 0) || own <= base) return 0;
  return Math.round(((own / base - 1) * 100) * 10) / 10;
}

/** «от 30 до 45 ₽» / «30 ₽». Для after-quote возвращает пустую строку. */
export function formatCustomBoxPriceRange(
  estimate: CustomBoxPriceEstimate
): string {
  if (estimate.kind !== "range") return "";
  if (estimate.min >= estimate.max) return `${estimate.min.toLocaleString("ru-RU")} ₽`;
  return `от ${estimate.min.toLocaleString("ru-RU")} до ${estimate.max.toLocaleString("ru-RU")} ₽`;
}
