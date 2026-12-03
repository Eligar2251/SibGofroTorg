// =========================================================
// FILE: src/lib/product-name-search.ts
// Поиск позиции по названию и артикулу.
//
// Нужен полю «наименование», где человек может либо выбрать товар из
// базы, либо вписать своё: подсказки не должны мешать вписывать.
//
// Модуль чистый (без React) — его можно покрыть тестом.
// =========================================================

/** Всё, что нужно для подсказки: название и артикул. */
export interface NameSuggestItem {
  name: string;
  sku?: string | null;
}

/** Нормализация: регистр, лишние пробелы, «ё» = «е». */
function norm(text: unknown): string {
  return String(text ?? "")
    .trim()
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/\s+/g, " ");
}

/**
 * Позиции, подходящие под запрос.
 *
 * Пустой запрос — первые позиции списка (подсказки видны сразу).
 * Иначе ищем по названию и по артикулу.
 */
export function matchByQuery<T extends NameSuggestItem>(
  items: T[],
  query: string,
  limit = 50,
): T[] {
  const source = Array.isArray(items) ? items : [];
  const q = norm(query);
  if (!q) return source.slice(0, limit);
  const found = source.filter((item) => {
    if (norm(item.name).includes(q)) return true;
    return item.sku ? norm(item.sku).includes(q) : false;
  });
  return found.slice(0, limit);
}

/**
 * Позиция, у которой название совпадает с введённым (регистр и лишние
 * пробелы не важны). Нужна, чтобы не предлагать «создать позицию»,
 * когда человек написал название уже существующего товара.
 */
export function findExactByName<T extends NameSuggestItem>(
  items: T[],
  name: string,
): T | null {
  const q = norm(name);
  if (!q) return null;
  const source = Array.isArray(items) ? items : [];
  for (const item of source) {
    if (norm(item.name) === q) return item;
  }
  return null;
}
