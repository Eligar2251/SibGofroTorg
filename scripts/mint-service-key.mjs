#!/usr/bin/env node
// =========================================================
// FILE: scripts/mint-service-key.mjs
// Создание секретного ключа для базы, где есть только публичный.
//
// ЗАЧЕМ
// Приложению нужен ключ с ролью service_role: он читает и пишет все
// таблицы (RLS обходится) и вызывает служебные функции переноса.
// На Supabase такой ключ выдаёт сама платформа. На своём PostgreSQL
// (например, на Beget) PostgREST проверяет JWT своим секретом
// (PGRST_JWT_SECRET) и берёт роль из клейма `role`. Значит, секретный
// ключ можно получить самому: подписать тем же секретом свой токен
// с ролью service_role.
//
// ИСПОЛЬЗОВАНИЕ
//   node scripts/mint-service-key.mjs --anon <публичный ключ> --secret <PGRST_JWT_SECRET>
//   node scripts/mint-service-key.mjs --anon <ключ>            (секрет из переменной PGRST_JWT_SECRET)
//   node scripts/mint-service-key.mjs --anon <ключ> --secret-file путь/к/секрету
//
// Секрет не должен попасть в историю командной строки: предпочтительнее
// переменная окружения PGRST_JWT_SECRET или --secret-file.
//
// ЧТО ДЕЛАЕТ СКРИПТ
//   1. Разбирает публичный ключ (JWT) и берёт из него клеймы,
//      которые PostgREST ждёт: iss, aud, ref.
//   2. Подписывает новый токен тем же секретом (HS256) с ролью
//      service_role и сроком жизни 10 лет.
//   3. Печатает готовый ключ — его и надо положить в
//      SUPABASE_SECONDARY_SECRET_KEY (или SUPABASE_SERVICE_ROLE_KEY).
//
// ВАЖНО
//   Скрипт ничего не отправляет в сеть: ключ получается локально.
//   Секрет, которым подписан публичный ключ, — это PGRST_JWT_SECRET
//   из настроек PostgREST на сервере базы.
// =========================================================

import crypto from "node:crypto";
import fs from "node:fs";

function fail(message) {
  console.error(`Ошибка: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (!item.startsWith("--")) continue;
    const name = item.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      args[name] = "true";
    } else {
      args[name] = next;
      i += 1;
    }
  }
  return args;
}

/** JWT → полезная нагрузка (base64url). */
function decodePayload(token) {
  const parts = String(token).split(".");
  if (parts.length !== 3) {
    fail(
      "ключ не похож на JWT (ожидалось три части через точку). " +
        "На Supabase новые ключи начинаются с sb_ — их так подписать нельзя, " +
        "понадобится ключ из панели Supabase.",
    );
  }
  try {
    const json = Buffer.from(
      parts[1].replace(/-/g, "+").replace(/_/g, "/"),
      "base64",
    ).toString("utf8");
    return JSON.parse(json);
  } catch {
    fail("не удалось разобрать полезную нагрузку ключа");
    return {};
  }
}

function base64url(input) {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function signJwt(payload, secret) {
  const header = { alg: "HS256", typ: "JWT" };
  const encodedHeader = base64url(JSON.stringify(header));
  const encodedPayload = base64url(JSON.stringify(payload));
  const signature = crypto
    .createHmac("sha256", secret)
    .update(`${encodedHeader}.${encodedPayload}`)
    .digest();
  return `${encodedHeader}.${encodedPayload}.${base64url(signature)}`;
}

const args = parseArgs(process.argv.slice(2));

const anonKey = String(args.anon || process.env.ANON_KEY || "").trim();
if (!anonKey) fail("укажите публичный ключ: --anon <ключ>");

const secret = String(
  args.secret || process.env.PGRST_JWT_SECRET || "",
).trim();
if (!secret && !args["secret-file"]) {
  fail(
    "укажите секрет подписи: --secret <PGRST_JWT_SECRET>, " +
      "--secret-file <путь> или переменная окружения PGRST_JWT_SECRET",
  );
}
const secretValue = args["secret-file"]
  ? fs.readFileSync(String(args["secret-file"]), "utf8").trim()
  : secret;

const original = decodePayload(anonKey);
const now = Math.floor(Date.now() / 1000);
const tenYears = 10 * 365 * 24 * 60 * 60;

// Клеймы, которые PostgREST проверяет, берём из исходного ключа:
// iss и aud должны совпадать, иначе PostgREST отвергнет токен.
const payload = {
  ...original,
  role: "service_role",
  iat: original.iat || now,
  exp: tenYears,
};

const minted = signJwt(payload, secretValue);

console.log("Готовый секретный ключ (роль service_role):");
console.log(minted);
console.log("");
console.log("Куда положить:");
console.log("  • вторая база (Beget): SUPABASE_SECONDARY_SECRET_KEY");
console.log("  • основная база:       SUPABASE_SERVICE_ROLE_KEY");
console.log("");
console.log("После этого — перезапуск приложения (на Vercel: Redeploy) и");
console.log("в панели «Перенос данных между базами» — «Обновить».");
console.log("");
console.log("Проверить, что ключ рабочий, можно так:");
console.log(`  curl -s -H "apikey: ${minted}" -H "Authorization: Bearer ${minted}" \\`);
console.log("    -H 'Accept: application/openapi+json' <адрес базы>/rest/v1/ | head -c 200");
