// =========================================================
// FILE: src/lib/supabase-browser-stub.ts
// Безопасная клиентская заглушка без модулей Node.js (node:fs / node:path).
// Используется бандлером браузера только если клиентский компонент
// импортирует общие типы/утилиты из модуля, где также импортирован supabase.ts.
// =========================================================

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { DbBackendMode } from "./db-runtime-config-types";

export function createDirectSupabaseClient(
  url: string,
  key: string
): SupabaseClient {
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

export function isRemoteServerFailure(): boolean {
  return false;
}

export function getAdminDb(): SupabaseClient {
  throw new Error("getAdminDb() доступен только на сервере");
}

export function getPublicDb(): SupabaseClient {
  const url = String(process.env.NEXT_PUBLIC_SUPABASE_URL || "");
  const key = String(
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
      ""
  );
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

export function getSupabaseUrl_pub(): string {
  return String(process.env.NEXT_PUBLIC_SUPABASE_URL || "");
}

export function getSupabaseAnonKey_pub(): string {
  return String(
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
      ""
  );
}

export function getActiveDatabaseConnectionInfo(): {
  configuredMode: DbBackendMode;
  effectiveMode: DbBackendMode;
  label: string;
  url: string;
  serviceRoleKey: string;
  readKey: string;
} {
  return {
    configuredMode: "primary",
    effectiveMode: "primary",
    label: "Supabase",
    url: "",
    serviceRoleKey: "",
    readKey: "",
  };
}

/** Состояние зеркала записи доступно только на сервере. */
export interface MirrorWriteState {
  enabled: boolean;
  lastAt: string | null;
  lastTarget: string | null;
  lastError: string | null;
  lastOk: boolean | null;
}

export function getMirrorWriteState(): MirrorWriteState {
  return {
    enabled: false,
    lastAt: null,
    lastTarget: null,
    lastError: null,
    lastOk: null,
  };
}

/** Здоровье базы известно только на сервере. */
export function getBackendHealth(): { reachable: boolean; reason: string | null } {
  return { reachable: true, reason: null };
}

export async function probeDatabaseBackend(target: DbBackendMode) {
  return {
    target,
    label: String(target),
    configured: false,
    reachable: false,
    latencyMs: null,
    productsCount: null,
    error: "Client environment",
  };
}
