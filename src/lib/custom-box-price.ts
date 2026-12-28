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

/** «от 30 до 45 ₽» / «30 ₽». Для after-quote возвращает пустую строку. */
export function formatCustomBoxPriceRange(
  estimate: CustomBoxPriceEstimate
): string {
  if (estimate.kind !== "range") return "";
  if (estimate.min >= estimate.max) return `${estimate.min.toLocaleString("ru-RU")} ₽`;
  return `от ${estimate.min.toLocaleString("ru-RU")} до ${estimate.max.toLocaleString("ru-RU")} ₽`;
}
