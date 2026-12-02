// =========================================================
// FILE: src/lib/print-label-text.ts
// Текстовая этикетка 40×60 (термопринтер) без кода.
//
// На такой этикетке остаётся только название (сверху) и размер
// (снизу), а блок текста стоит ровно посередине этикетки. Текст и
// кегль правятся руками — как у этикеток ящиков на листе A4: свой
// текст у каждой этикетки и свой кегль.
//
// Модуль чистый (без React): разбор, слияние правок и хранение
// настроек в браузере. Компонент только рисует то, что тут посчитано.
// =========================================================

/** Общие кегли текста этикетки. */
export interface TapeTextSettings {
  /** Кегль названия, pt. */
  nameFontPt: number;
  /** Кегль размера, pt. */
  sizesFontPt: number;
}

/** Правки текста одной этикетки. */
export interface TapeTextOverride {
  /** Своё название. null — взять из карточки товара. */
  title: string | null;
  /** Свой размер. null — взять из карточки товара. */
  sizes: string | null;
  /** Свой кегль названия для этой этикетки. */
  nameFontPt?: number;
  /** Свой кегль размера для этой этикетки. */
  sizesFontPt?: number;
}

/** Ключ настроек текста в браузере. */
export const TAPE_TEXT_KEY = "sgt-print-labels-tape-text-v1";

/** Стартовые кегли: на пустой этикетке места много — текст крупный. */
export const DEFAULT_TAPE_TEXT: TapeTextSettings = {
  nameFontPt: 12,
  sizesFontPt: 10,
};

/** Допустимый кегль, pt. */
export const TAPE_FONT_LIMITS: Record<keyof TapeTextSettings, [number, number]> = {
  nameFontPt: [4, 48],
  sizesFontPt: [4, 48],
};

/** Число в допустимых границах; мусор → запасное значение. */
export function clampTapeFont(
  value: unknown,
  key: keyof TapeTextSettings,
  fallback: number,
): number {
  const n = Number(value);
  const [min, max] = TAPE_FONT_LIMITS[key];
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n * 100) / 100));
}

/** Настройки из недоверенного источника: мусор → значения по умолчанию. */
export function normalizeTapeTextSettings(raw: unknown): TapeTextSettings {
  const base = DEFAULT_TAPE_TEXT;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...base };
  const obj = raw as Record<string, unknown>;
  return {
    nameFontPt: clampTapeFont(obj.nameFontPt, "nameFontPt", base.nameFontPt),
    sizesFontPt: clampTapeFont(obj.sizesFontPt, "sizesFontPt", base.sizesFontPt),
  };
}

/** Читает настройки из браузера. На сервере — значения по умолчанию. */
export function loadTapeTextSettings(): TapeTextSettings {
  if (typeof window === "undefined") return { ...DEFAULT_TAPE_TEXT };
  try {
    const raw = window.localStorage.getItem(TAPE_TEXT_KEY);
    if (!raw) return { ...DEFAULT_TAPE_TEXT };
    return normalizeTapeTextSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_TAPE_TEXT };
  }
}

/** Сохраняет настройки в браузере. Ошибка (приватный режим) — не помеха. */
export function saveTapeTextSettings(settings: TapeTextSettings): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      TAPE_TEXT_KEY,
      JSON.stringify(normalizeTapeTextSettings(settings)),
    );
  } catch {
    /* приватный режим — просто не сохраняем */
  }
}

/** Название этикетки: правка человека, иначе — карточка товара. */
export function resolveTapeTitle(
  override: TapeTextOverride | undefined,
  productName: string,
): string {
  const own = override?.title;
  if (typeof own === "string" && own.trim()) return own;
  return productName;
}

/** Размер этикетки: правка человека, иначе — карточка товара. */
export function resolveTapeSizes(
  override: TapeTextOverride | undefined,
  productSizes: string,
): string {
  const own = override?.sizes;
  if (typeof own === "string" && own.trim()) return own;
  return productSizes;
}

/** Кегли этикетки: свои у этикетки, иначе общие. */
export function resolveTapeFonts(
  override: TapeTextOverride | undefined,
  settings: TapeTextSettings,
): { name: number; sizes: number } {
  return {
    name: override?.nameFontPt ?? settings.nameFontPt,
    sizes: override?.sizesFontPt ?? settings.sizesFontPt,
  };
}

/**
 * Текст правки: пустая строка (или одни пробелы) означает «вернуть
 * значение из карточки товара», поэтому хранится как null.
 */
export function normalizeTapeText(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  return value.trim() ? value : null;
}

/**
 * Новая правка этикетки поверх текущей.
 *
 * Пустая строка в поле означает «вернуть значение из карточки»,
 * поэтому пустое сохраняется как null, а не как пустой текст.
 */
export function mergeTapeOverride(
  current: TapeTextOverride | undefined,
  patch: Partial<TapeTextOverride>,
): TapeTextOverride {
  const base: TapeTextOverride = {
    title: current?.title ?? null,
    sizes: current?.sizes ?? null,
    nameFontPt: current?.nameFontPt,
    sizesFontPt: current?.sizesFontPt,
  };
  const next: TapeTextOverride = { ...base, ...patch };
  next.title = normalizeTapeText(next.title);
  next.sizes = normalizeTapeText(next.sizes);
  return next;
}

/** Снимает персональные кегли этикетки — остаются общие. */
export function resetTapeOverrideFonts(
  current: TapeTextOverride | undefined,
): TapeTextOverride {
  return {
    title: current?.title ?? null,
    sizes: current?.sizes ?? null,
  };
}
