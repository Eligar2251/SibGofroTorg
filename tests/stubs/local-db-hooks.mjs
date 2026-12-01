// =========================================================
// FILE: tests/stubs/local-db-hooks.mjs
// Load-хуки для тестов в режиме локальной JSON-БД: подменяют
// «@/lib/auth» и «@/lib/supabase» на тестовые двойники, где база —
// локальный JSON-файл (как при упавшем сервере).
// =========================================================

const STUBS = {
  "@/lib/auth": new URL("./stub-auth.ts", import.meta.url).href,
  "@/lib/supabase": new URL("./stub-local-supabase.ts", import.meta.url).href,
  "next/cache": new URL("./next-cache-stub.ts", import.meta.url).href,
};

export async function resolve(specifier, context, nextResolve) {
  if (STUBS[specifier]) return nextResolve(STUBS[specifier], context);
  if (
    (specifier === "./supabase" || specifier === "./supabase.ts") &&
    context.parentURL?.includes("/src/lib/")
  ) {
    return nextResolve(STUBS["@/lib/supabase"], context);
  }
  return nextResolve(specifier, context);
}
