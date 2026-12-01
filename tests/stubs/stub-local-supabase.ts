// =========================================================
// FILE: tests/stubs/stub-local-supabase.ts
// Тестовый двойник @/lib/supabase, который смотрит в локальную
// JSON-БД (режим «сервер недоступен»). Нужен, чтобы проверить,
// что база калькулятора сохраняется и в автономном режиме.
// =========================================================

import { getLocalJsonDbClient } from "../../src/lib/local-json-db";

export function getAdminDb() {
  return getLocalJsonDbClient();
}

export function getPublicDb() {
  return getLocalJsonDbClient();
}
