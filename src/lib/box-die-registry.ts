// =========================================================
// FILE: src/lib/box-die-registry.ts
// Реестр «коробка → FEFCO + штанцформа».
//
// Задача: чтобы не заводить штанцформы по одной вручную, в админке
// есть страница, где каждой коробке (товару каталога или пресету
// размера самосборных коробок) присваивается номер FEFCO и габарит
// штанцформы (заготовки A×B). Из реестра штанцформы АВТОМАТИЧЕСКИ
// попадают в базу калькулятора листа картона (carton-calc), а номер
// FEFCO показывается на сайте у товаров и у пресетов самосборных.
//
// Хранится одним JSON-ключом в settings (как конфиг самосборных
// коробок — без отдельной миграции БД). Модуль без React и без базы:
// санацию проверяют тесты (tests/box-die-registry.test.mjs).
// =========================================================

/** Ключ в settings, где лежит реестр. */
export const BOX_DIE_REGISTRY_SETTING_KEY = "box_die_registry";

export const BOX_DIE_REGISTRY_VERSION = 1 as const;
export const BOX_DIE_REGISTRY_MAX_ENTRIES = 500;

/**
 * Префикс id штанцформ, сгенерированных из реестра, в базе
 * калькулятора картона. Такие штанцформы при сохранении реестра
 * пересоздаются, а ручные штанцформы не трогаются.
 */
export const BOX_DIE_ID_PREFIX = "regdie-";

/** Кому присваивается штанцформа: товар каталога или пресет самосборных. */
export type BoxDieTarget = "product" | "custom-size";

export interface BoxDieRegistryEntry {
  /** Стабильный id записи (reg-...), он же основа id штанцформы в калькуляторе. */
  id: string;
  target: BoxDieTarget;
  /** id товара или id пресета размера самосборных коробок. */
  targetId: string;
  /** Название коробки на момент привязки (для списков и штанцформы). */
  title: string;
  /** Габариты коробки Д×Ш×В, мм (0 — неизвестны). */
  lengthMm: number;
  widthMm: number;
  heightMm: number;
  /** Номер FEFCO, например «0427». */
  fefco: string;
  /** Сторона A заготовки (штанцформы), мм (0 — не задано). */
  dieA: number;
  /** Сторона B заготовки (штанцформы), мм (0 — не задано). */
  dieB: number;
  note: string;
}

export interface BoxDieRegistry {
  version: typeof BOX_DIE_REGISTRY_VERSION;
  entries: BoxDieRegistryEntry[];
}

/** Готовый вид штанцформы для базы калькулятора картона. */
export interface GeneratedCartonDie {
  id: string;
  name: string;
  a: number;
  b: number;
  note: string;
}

export function emptyBoxDieRegistry(): BoxDieRegistry {
  return { version: BOX_DIE_REGISTRY_VERSION, entries: [] };
}

function clipText(value: unknown, max: number, fallback = ""): string {
  const s = typeof value === "string" ? value.replace(/\r\n/g, "\n").trim() : "";
  return (s || fallback).slice(0, max);
}

function mm(value: unknown, max: number): number {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(max, n);
}

function cleanId(value: unknown, prefix: string, index: number): string {
  const raw = typeof value === "string" ? value.trim() : "";
  const safe = raw
    .replace(/[^a-zA-Z0-9_-]/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 60);
  return safe || `${prefix}-${index + 1}`;
}

export function createBoxDieEntryId(): string {
  const rand = Math.random().toString(36).slice(2, 7);
  return `reg-${Date.now().toString(36)}-${rand}`;
}

/** У записи есть смысл (назначен FEFCO или задан габарит штанцформы). */
export function boxDieEntryIsFilled(
  entry: Pick<BoxDieRegistryEntry, "fefco" | "dieA" | "dieB">
): boolean {
  return Boolean(entry.fefco.trim()) || (entry.dieA > 0 && entry.dieB > 0);
}

/**
 * Штанцформа для базы калькулятора картона: только у записей с заданным
 * габаритом A×B (минимум 10 мм). id стабильный — при повторном
 * сохранении реестра штанцформа обновляется, а не дублируется.
 */
export function boxDieEntryToCartonDie(
  entry: BoxDieRegistryEntry
): GeneratedCartonDie | null {
  if (entry.dieA < 10 || entry.dieB < 10) return null;
  const dims =
    entry.lengthMm > 0 && entry.widthMm > 0 && entry.heightMm > 0
      ? `${entry.lengthMm}×${entry.widthMm}×${entry.heightMm}`
      : "";
  const title = entry.title || (dims ? `Коробка ${dims}` : `Запись ${entry.id}`);
  const name = clipText(
    `FEFCO ${entry.fefco || "?"} · ${title}`,
    120
  );
  const noteParts = [dims ? `Коробка ${dims} мм` : "", entry.note.trim()].filter(Boolean);
  return {
    id: `${BOX_DIE_ID_PREFIX}${entry.id}`,
    name,
    a: entry.dieA,
    b: entry.dieB,
    note: noteParts.join(" · ").slice(0, 240),
  };
}

/** Все штанцформы реестра для базы калькулятора картона. */
export function boxDieRegistryToCartonDies(
  registry: BoxDieRegistry
): GeneratedCartonDie[] {
  const out: GeneratedCartonDie[] = [];
  const seen = new Set<string>();
  for (const entry of registry.entries) {
    const die = boxDieEntryToCartonDie(entry);
    if (die && !seen.has(die.id)) {
      seen.add(die.id);
      out.push(die);
    }
  }
  return out;
}

/** Запись реестра по цели (товар или пресет размера). */
export function findBoxDieEntry(
  registry: BoxDieRegistry,
  target: BoxDieTarget,
  targetId: string
): BoxDieRegistryEntry | null {
  return (
    registry.entries.find((e) => e.target === target && e.targetId === targetId) ??
    null
  );
}

/** Номера FEFCO по id товара — для карточек товаров на сайте. */
export function productFefcoMap(
  registry: BoxDieRegistry
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of registry.entries) {
    if (entry.target === "product" && entry.fefco) {
      out[entry.targetId] = entry.fefco;
    }
  }
  return out;
}

/** Номера FEFCO по id пресета размера самосборных коробок. */
export function customSizeFefcoMap(
  registry: BoxDieRegistry
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of registry.entries) {
    if (entry.target === "custom-size" && entry.fefco) {
      out[entry.targetId] = entry.fefco;
    }
  }
  return out;
}

function sanitizeEntries(raw: unknown): BoxDieRegistryEntry[] {
  if (!Array.isArray(raw)) return [];
  const items: BoxDieRegistryEntry[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < raw.length && items.length < BOX_DIE_REGISTRY_MAX_ENTRIES; i += 1) {
    const record = raw[i];
    if (!record || typeof record !== "object") continue;
    const obj = record as Record<string, unknown>;
    const target = obj.target === "product" ? "product" : obj.target === "custom-size" ? "custom-size" : null;
    if (!target) continue;
    const targetId = clipText(obj.targetId, 120);
    if (!targetId) continue;
    const fefco = clipText(obj.fefco, 24);
    const dieA = mm(obj.dieA, 3000);
    const dieB = mm(obj.dieB, 3000);
    // Полностью пустые записи не храним: незаполненная строка — это
    // просто коробка без привязки.
    if (!fefco && !(dieA > 0 && dieB > 0)) continue;
    const key = `${target}:${targetId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({
      id: cleanId(obj.id, "reg", i),
      target,
      targetId,
      title: clipText(obj.title, 160),
      lengthMm: mm(obj.lengthMm, 5000),
      widthMm: mm(obj.widthMm, 5000),
      heightMm: mm(obj.heightMm, 5000),
      fefco,
      dieA,
      dieB,
      note: clipText(obj.note, 200),
    });
  }
  return items;
}

export function sanitizeBoxDieRegistry(raw: unknown): BoxDieRegistry {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return emptyBoxDieRegistry();
  }
  const obj = raw as Record<string, unknown>;
  return {
    version: BOX_DIE_REGISTRY_VERSION,
    entries: sanitizeEntries(obj.entries),
  };
}

export function parseBoxDieRegistry(raw: string | null | undefined): BoxDieRegistry {
  if (!raw || typeof raw !== "string") return emptyBoxDieRegistry();
  try {
    return sanitizeBoxDieRegistry(JSON.parse(raw));
  } catch {
    return emptyBoxDieRegistry();
  }
}

// ─── Фильтрация и сортировка списка реестра ─────────────────
// Реестр показывает все товары каталога, но пользователю обычно нужны
// только лотки и самосборные. Классификация — по названию товара
// («Лоток …», «Коробка самосборная …») плюс номеру FEFCO: серия 4xx —
// это самосборные конструкции (FEFCO 400, folder type).

export type BoxDieProductKind = "tray" | "self-assembly" | "other";

/** К какому типу относится товар: лоток, самосборная коробка или прочее. */
export function classifyBoxDieProductKind(
  name: string,
  fefco?: string | null
): BoxDieProductKind {
  const text = String(name || "").toLowerCase();
  // «Лоток», «лотки», «лотков», «гофролотки» и т.п.
  if (/лоток|лотк/.test(text)) return "tray";
  const code = String(fefco || "").trim();
  // «Самосборная» в названии либо FEFCO серии 4xx (0427, 430 и т.д.).
  if (/самосбор/.test(text) || /^0?4\d\d$/.test(code)) return "self-assembly";
  return "other";
}

export type BoxDieProductSort =
  | "name-asc"
  | "name-desc"
  | "fefco"
  | "unbound-first";

/** Сортировка строк списка штанцформ. */
export function compareBoxDieProducts(
  sort: BoxDieProductSort,
  a: { name: string; fefco: string; bound: boolean },
  b: { name: string; fefco: string; bound: boolean }
): number {
  const byName = a.name.localeCompare(b.name, "ru");
  switch (sort) {
    case "name-desc":
      return -byName;
    case "fefco": {
      const af = a.fefco.trim();
      const bf = b.fefco.trim();
      if (af && bf && af !== bf) return af.localeCompare(bf, "ru");
      if (af !== bf) return af ? -1 : 1; // пустой FEFCO — в конец
      return byName;
    }
    case "unbound-first":
      if (a.bound !== b.bound) return a.bound ? 1 : -1;
      return byName;
    case "name-asc":
    default:
      return byName;
  }
}
