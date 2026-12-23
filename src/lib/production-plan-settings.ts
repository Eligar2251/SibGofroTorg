// =========================================================
// FILE: src/lib/production-plan-settings.ts
// Настройки печатного бланка «План на изготовление».
//
// Настройки живут в браузере: человек настроил бланк один раз —
// дальше он всегда такой (размер шрифта, что показывать в шапке).
// Ключ версионирован, поэтому старые записи не ломают бланк, а
// битые данные просто заменяются значениями по умолчанию.
//
// Модуль без React: настройки читаются и пишутся в localStorage,
// а компонент бланка сам решает, когда их показать.
// =========================================================

/** Настройки бланка. */
export interface ProductionPlanSettings {
  /** Масштаб шрифта бланка: 0.9 / 1 / 1.15. */
  fontScale: number;
  /** Показывать под шапкой, из каких листов делать (без количества). */
  showSpent: boolean;
  /** Показывать подсказку про последнюю колонку (галочка и факт). */
  showHint: boolean;
  /** Показывать строки подписей внизу листа. */
  showSignatures: boolean;
  /** Показывать реквизиты (адрес и телефон) в шапке и в подвале. */
  showCompany: boolean;
  /** Заголовок бланка. */
  title: string;
}

/** Ключ в localStorage. */
export const PLAN_SETTINGS_KEY = "sgt:production-plan-settings:v1";

/** Значения по умолчанию: то, что бланк выглядит нормально. */
export const DEFAULT_PRODUCTION_PLAN_SETTINGS: ProductionPlanSettings = {
  fontScale: 1,
  showSpent: true,
  showHint: true,
  showSignatures: true,
  showCompany: true,
  title: "План на изготовление",
};

/** Доступные размеры шрифта (кнопки A− / A / A+). */
export const PLAN_FONT_SCALES = [0.9, 1, 1.15] as const;

function clampScale(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_PRODUCTION_PLAN_SETTINGS.fontScale;
  // Только те размеры, которые есть в кнопках: иначе бланк может
  // уехать за пределы листа.
  return (PLAN_FONT_SCALES as readonly number[]).reduce((best, scale) =>
    Math.abs(scale - n) < Math.abs(best - n) ? scale : best,
  );
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/**
 * Приводит что угодно к настройкам: мусор и старые версии не должны
 * ломать бланк — просто заменяются значениями по умолчанию.
 */
export function normalizeProductionPlanSettings(
  raw: unknown,
): ProductionPlanSettings {
  const base = DEFAULT_PRODUCTION_PLAN_SETTINGS;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...base };
  const obj = raw as Record<string, unknown>;
  const title = typeof obj.title === "string" ? obj.title.trim() : "";
  return {
    fontScale: clampScale(obj.fontScale),
    showSpent: bool(obj.showSpent, base.showSpent),
    showHint: bool(obj.showHint, base.showHint),
    showSignatures: bool(obj.showSignatures, base.showSignatures),
    showCompany: bool(obj.showCompany, base.showCompany),
    title: title || base.title,
  };
}

/** Читает настройки из браузера. На сервере — значения по умолчанию. */
export function loadProductionPlanSettings(): ProductionPlanSettings {
  if (typeof window === "undefined") {
    return { ...DEFAULT_PRODUCTION_PLAN_SETTINGS };
  }
  try {
    const raw = window.localStorage.getItem(PLAN_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_PRODUCTION_PLAN_SETTINGS };
    return normalizeProductionPlanSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_PRODUCTION_PLAN_SETTINGS };
  }
}

/** Сохраняет настройки в браузере. Ошибка (приватный режим) — не помеха. */
export function saveProductionPlanSettings(
  settings: ProductionPlanSettings,
): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      PLAN_SETTINGS_KEY,
      JSON.stringify(normalizeProductionPlanSettings(settings)),
    );
  } catch {
    /* приватный режим — работаем без сохранения настроек */
  }
}
