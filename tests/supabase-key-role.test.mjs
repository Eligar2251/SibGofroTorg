// =========================================================
// FILE: tests/supabase-key-role.test.mjs
// Какой ключ указан для базы: секретный или публичный.
//
// ЗАЧЕМ
// PostgREST показывает служебные функции (sgt_export_app_data,
// sgt_restore_app_data) только роли service_role. С публичным
// ключом их в описании схемы нет — и база выглядит «миграция не
// применена», хотя миграция выполнена. Разбор ключа позволяет
// сказать человеку прямо, что нужен секретный ключ.
//
// Запуск: npm run test:supabase-key-role
// =========================================================

import assert from "node:assert/strict";
import test from "node:test";

import {
  detectSupabaseKeyRole,
  looksLikePublicKey,
} from "../src/lib/supabase-key-role.ts";

/** JWT с указанной ролью (как legacy-ключи Supabase). */
function jwtWithRole(role) {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString(
    "base64url",
  );
  const payload = Buffer.from(JSON.stringify({ role, iss: "supabase" })).toString(
    "base64url",
  );
  return `${header}.${payload}.signature`;
}

test("новый секретный ключ распознаётся как служебный", () => {
  assert.equal(detectSupabaseKeyRole("sb_secret_abcdef"), "service");
  assert.equal(looksLikePublicKey("sb_secret_abcdef"), false);
});

test("новый публичный ключ распознаётся как публичный", () => {
  assert.equal(detectSupabaseKeyRole("sb_publishable_abcdef"), "public");
  assert.equal(looksLikePublicKey("sb_publishable_abcdef"), true);
});

test("старый JWT-ключ service_role — служебный", () => {
  assert.equal(detectSupabaseKeyRole(jwtWithRole("service_role")), "service");
  assert.equal(detectSupabaseKeyRole(jwtWithRole("supabase_admin")), "service");
});

test("старый JWT-ключ anon — публичный", () => {
  assert.equal(detectSupabaseKeyRole(jwtWithRole("anon")), "public");
  assert.equal(detectSupabaseKeyRole(jwtWithRole("authenticated")), "public");
  assert.equal(looksLikePublicKey(jwtWithRole("anon")), true);
});

test("непонятный ключ не выдаётся за публичный", () => {
  assert.equal(detectSupabaseKeyRole("просто-строка"), "unknown");
  assert.equal(looksLikePublicKey("просто-строка"), false);
  assert.equal(detectSupabaseKeyRole(""), "unknown");
  assert.equal(detectSupabaseKeyRole(null), "unknown");
  assert.equal(detectSupabaseKeyRole(undefined), "unknown");
});

test("битый JWT не роняет разбор", () => {
  assert.equal(detectSupabaseKeyRole("a.b.c"), "unknown");
  assert.equal(looksLikePublicKey("a.b.c"), false);
});
