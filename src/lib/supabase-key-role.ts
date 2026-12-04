// =========================================================
// FILE: src/lib/supabase-key-role.ts
// Какой ключ указан: секретный (service_role) или публичный.
//
// ЗАЧЕМ
// PostgREST показывает в OpenAPI-описании только те RPC-функции,
// которые доступны роли запроса. Служебные функции переноса
// (sgt_export_app_data / sgt_restore_app_data) отозваны у anon и
// authenticated и выданы только service_role.
//
// Поэтому, если в настройках базы указан ПУБЛИЧНЫЙ ключ, база
// выглядит «пустой»: таблицы в списке есть (RLS скрывает только
// строки), а служебных функций — нет. И приложение сообщает
// «примените миграцию», хотя миграция применена, и человек
// бессмысленно переустанавливает её снова и снова.
//
// Разбираем ключ и говорим прямо: нужен секретный.
// =========================================================

/** Роль, которая указанным ключом реально получится. */
export type SupabaseKeyRole =
  | "service" // секретный ключ: service_role / sb_secret_…
  | "public" // публичный ключ: anon / sb_publishable_…
  | "unknown"; // не разобрали

/** Роль из JWT-полезной нагрузки (legacy-ключи Supabase). */
function roleFromJwt(key: string): string | null {
  const parts = key.split(".");
  if (parts.length !== 3) return null;
  try {
    const payload = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = payload + "=".repeat((4 - (payload.length % 4)) % 4);
    const json = JSON.parse(
      Buffer.from(padded, "base64").toString("utf8"),
    ) as { role?: unknown };
    return typeof json.role === "string" ? json.role : null;
  } catch {
    return null;
  }
}

/**
 * Роль ключа.
 *
 * • `sb_secret_…`   — новый секретный ключ (service_role);
 * • `sb_publishable_…` — новый публичный ключ (anon);
 * • JWT с ролью `service_role` — старый секретный ключ;
 * • JWT с ролью `anon`/`authenticated` — публичный ключ;
 * • остальное — не разобрали.
 */
export function detectSupabaseKeyRole(key: string | null | undefined): SupabaseKeyRole {
  const raw = String(key ?? "").trim();
  if (!raw) return "unknown";
  if (raw.startsWith("sb_secret_")) return "service";
  if (raw.startsWith("sb_publishable_")) return "public";
  const role = roleFromJwt(raw);
  if (role === "service_role" || role === "supabase_admin") return "service";
  if (role === "anon" || role === "authenticated") return "public";
  return "unknown";
}

/**
 * Похоже, что указан публичный ключ, а не секретный.
 *
 * Публичный ключ не даёт приложению видеть служебные функции базы —
 * поэтому перенос выглядит как «миграция не применена».
 */
export function looksLikePublicKey(key: string | null | undefined): boolean {
  return detectSupabaseKeyRole(key) === "public";
}
