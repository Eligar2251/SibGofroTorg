// =========================================================
// FILE: tests/hidden-money-accounts.test.mjs
// СКРЫТЫЕ СЧЕТА (КАРТА ЮМ / В.М.) — НАСТРОЙКА ВЛАДЕЛЬЦА
//
// Проверяем чистую логику src/lib/money-accounts-shared.ts:
//   • parseHiddenMoneyAccounts — чтение JSON из настроек без сюрпризов;
//   • serializeHiddenMoneyAccounts — обратная запись;
//   • isMoneyAccountHidden / visibleMoneyAccounts — фильтрация счетов.
//
// Запуск: node --experimental-strip-types --import ./tests/ts-register.mjs \
//         --test tests/hidden-money-accounts.test.mjs
// =========================================================

import assert from "node:assert/strict";
import test from "node:test";

const {
  HIDDEN_MONEY_ACCOUNTS_KEY,
  HIDEABLE_MONEY_ACCOUNTS,
  parseHiddenMoneyAccounts,
  serializeHiddenMoneyAccounts,
  isMoneyAccountHidden,
  visibleMoneyAccounts,
} = await import("../src/lib/money-accounts-shared.ts");

// ─── Константы ────────────────────────────────────────────

test("ключ настройки и список скрываемых счетов зафиксированы", () => {
  assert.equal(HIDDEN_MONEY_ACCOUNTS_KEY, "hidden_money_accounts");
  assert.deepEqual([...HIDEABLE_MONEY_ACCOUNTS], ["ym_card", "vm_card"]);
});

// ─── parseHiddenMoneyAccounts ─────────────────────────────

test("parse: корректный JSON-массив возвращает id счетов", () => {
  assert.deepEqual(parseHiddenMoneyAccounts('["ym_card"]'), ["ym_card"]);
  assert.deepEqual(parseHiddenMoneyAccounts('["ym_card","vm_card"]'), [
    "ym_card",
    "vm_card",
  ]);
});

test("parse: мусор не должен ронять настройки", () => {
  assert.deepEqual(parseHiddenMoneyAccounts(undefined), []);
  assert.deepEqual(parseHiddenMoneyAccounts(null), []);
  assert.deepEqual(parseHiddenMoneyAccounts(""), []);
  assert.deepEqual(parseHiddenMoneyAccounts("не json"), []);
  assert.deepEqual(parseHiddenMoneyAccounts('{"a":1}'), []);
  assert.deepEqual(parseHiddenMoneyAccounts("[1, true]"), []);
});

test("parse: неизвестные счета и дубли отбрасываются", () => {
  assert.deepEqual(
    parseHiddenMoneyAccounts('["cash","bank","ym_card","ym_card","vm_card","nope"]'),
    ["ym_card", "vm_card"]
  );
});

test("parse: готовый массив тоже принимается", () => {
  assert.deepEqual(parseHiddenMoneyAccounts(["vm_card", "cash"]), ["vm_card"]);
});

// ─── serializeHiddenMoneyAccounts ─────────────────────────

test("serialize: круговой перевод не теряет данные", () => {
  const raw = '["vm_card","ym_card"]';
  const parsed = parseHiddenMoneyAccounts(raw);
  const roundTrip = parseHiddenMoneyAccounts(serializeHiddenMoneyAccounts(parsed));
  assert.deepEqual(roundTrip.sort(), ["vm_card", "ym_card"].sort());
});

test("serialize: пустой список — это пустой JSON-массив", () => {
  assert.equal(serializeHiddenMoneyAccounts([]), "[]");
});

// ─── isMoneyAccountHidden / visibleMoneyAccounts ──────────

test("isMoneyAccountHidden: скрытый счёт находится, обычный — нет", () => {
  const hidden = parseHiddenMoneyAccounts('["ym_card"]');
  assert.equal(isMoneyAccountHidden(hidden, "ym_card"), true);
  assert.equal(isMoneyAccountHidden(hidden, "vm_card"), false);
  assert.equal(isMoneyAccountHidden(hidden, "cash"), false);
  assert.equal(isMoneyAccountHidden(hidden, "bank"), false);
});

test("isMoneyAccountHidden: пустой список ничего не прячет", () => {
  for (const account of ["cash", "bank", "ym_card", "vm_card"]) {
    assert.equal(isMoneyAccountHidden([], account), false);
  }
});

test("visibleMoneyAccounts: скрытые счета исчезают, порядок сохраняется", () => {
  const hidden = parseHiddenMoneyAccounts('["ym_card"]');
  assert.deepEqual(visibleMoneyAccounts(hidden), ["cash", "bank", "vm_card"]);
  assert.deepEqual(visibleMoneyAccounts([]), ["cash", "bank", "ym_card", "vm_card"]);
  assert.deepEqual(
    visibleMoneyAccounts(parseHiddenMoneyAccounts('["ym_card","vm_card"]')),
    ["cash", "bank"]
  );
});
