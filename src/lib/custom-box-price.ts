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
      /** Сколько похожих коробок вошло в диапазон. */
      matchCount: number;
    }
  | { kind: "after-quote" };

/** Габариты похожей коробки могут отличаться не более чем в 1.75 раза. */
const SHAPE_RADIUS = 1.75;
/** Если нашёлся почти точный двойник (±10%), диапазон сужаем до 1.3 раза. */
const EXACT_RADIUS = 1.1;
const TIGHT_RADIUS = 1.3;
/** Сколько самых похожих коробок берём в диапазон. */
const MAX_MATCHES = 5;
/**
 * Поправка цены на объём: материал растёт примерно как площадь (линейный
 * масштаб в квадрате), но зажимаем, чтобы дальше похожих коробок не гадать.
 */
const ADJUST_MIN = 0.75;
const ADJUST_MAX = 1.35;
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
 * Сравниваем три габарита (без привязки к Д/Ш/В — коробку можно
 * повернуть): похожей считаем коробку, у которой каждая сторона
 * отличается не более чем в SHAPE_RADIUS раз. Цены похожих коробок
 * слегка поправляем на отношение объёмов и выдаём диапазон «от…до».
 * Похожих нет — «цена после расчёта».
 */
export function estimateCustomBoxPrice(
  lengthMm: number,
  widthMm: number,
  heightMm: number,
  boxes: readonly CatalogBoxPriceInput[]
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

  // Почти точный двойник — сужаем радиус, чтобы диапазон был «чуть точнее».
  const radius =
    scored[0].worstRatio <= Math.log(EXACT_RADIUS)
      ? Math.log(TIGHT_RADIUS)
      : Math.log(SHAPE_RADIUS);
  const similar = scored.filter((m) => m.worstRatio <= radius).slice(0, MAX_MATCHES);
  if (similar.length === 0) return { kind: "after-quote" };

  let min = Infinity;
  let max = -Infinity;
  for (const match of similar) {
    const areaScale = Math.pow(customerVolume / match.volume, 2 / 3);
    const adjustment = Math.min(ADJUST_MAX, Math.max(ADJUST_MIN, areaScale));
    const adjusted = match.price * adjustment;
    min = Math.min(min, adjusted);
    max = Math.max(max, adjusted);
  }

  return {
    kind: "range",
    min: Math.max(1, Math.floor(min)),
    max: Math.max(1, Math.ceil(max)),
    matchCount: similar.length,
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
