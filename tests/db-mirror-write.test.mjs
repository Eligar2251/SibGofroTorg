// =========================================================
// FILE: tests/db-mirror-write.test.mjs
// Две базы работают как одно целое: запись уходит в обе.
//
// ЗАЧЕМ ФАЙЛ
// Пользователь просит, чтобы Supabase #1 (Beget) и Supabase #2
// (облачный) работали параллельно: запись из админки попадает и туда,
// и туда; если одна база не отвечает, в неё ничего не уходит, но
// рабочая база продолжает принимать записи.
//
// Тест поднимает два фальшивых PostgREST-сервера и проверяет:
//   • запись уходит в обе базы;
//   • упавшая вторая база не ломает запись в первой;
//   • после падения следующий запрос падает мгновенно, а не после
//     полного таймаута (сайт открывался «очень долго»).
//
// Запуск: npm run test:db-mirror-write
// =========================================================

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import {
  getDbRuntimeConfig,
  resetDbRuntimeConfigCache,
} from "../src/lib/db-runtime-config.ts";

const ROOT = process.cwd();

/** Фальшивый PostgREST: запоминает запросы и отвечает как база. */
function startFakeDb(name, options = {}) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      requests.push({ method: req.method, url: req.url, body });
      if (options.destroy) {
        req.socket.destroy();
        return;
      }
      if (options.failStatus) {
        res.writeHead(options.failStatus, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: "db is down" }));
        return;
      }
      res.setHeader("Content-Type", "application/json");
      if (req.method === "GET" && req.url.startsWith("/rest/v1/")) {
        res.writeHead(200, { "Content-Range": "0-0/0" });
        res.end("[]");
        return;
      }
      if (req.method === "POST") {
        let parsed = [];
        try {
          parsed = body ? JSON.parse(body) : [];
        } catch {
          parsed = [];
        }
        const rows = Array.isArray(parsed) ? parsed : [parsed];
        res.writeHead(201);
        res.end(JSON.stringify(rows.map((row) => ({ id: `${name}-id`, ...row }))));
        return;
      }
      res.writeHead(200);
      res.end("[]");
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      resolve({
        name,
        requests,
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

/** Конфигурация двух баз в временной папке. */
function useTwoDatabases(primaryUrl, secondaryUrl, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sgt-mirror-"));
  process.env.SGT_DATA_DIR = dir;
  fs.writeFileSync(
    path.join(dir, "db-runtime-config.json"),
    JSON.stringify(
      {
        activeBackend: "primary",
        autoFailover: false,
        mirrorWritesToPeer: true,
        primary: {
          label: "Supabase #1 (Beget)",
          url: primaryUrl,
          anonKey: "anon-key-one",
          serviceRoleKey: "",
        },
        secondary: {
          label: "Supabase #2 (облачный)",
          url: secondaryUrl,
          anonKey: "anon-key-two",
          serviceRoleKey: "",
        },
        ...extra,
      },
      null,
      2
    ),
    "utf8"
  );
  resetDbRuntimeConfigCache();
}

function loadEngine() {
  return import("../src/lib/supabase-server-engine.ts");
}

test("запись уходит в обе базы: они работают как одно целое", async () => {
  const first = await startFakeDb("one");
  const second = await startFakeDb("two");
  try {
    useTwoDatabases(first.url, second.url);
    const { getAdminDb, getMirrorWriteState } = await loadEngine();

    const res = await getAdminDb()
      .from("products")
      .insert({ name: "Коробка" })
      .select();

    assert.ok(!res.error, `запись не выполнена: ${res.error?.message || ""}`);
    assert.equal(
      first.requests.filter((r) => r.method === "POST").length,
      1,
      "запись ушла в первую базу"
    );
    assert.equal(
      second.requests.filter((r) => r.method === "POST").length,
      1,
      "запись продублирована во вторую базу"
    );

    const state = getMirrorWriteState();
    assert.equal(state.lastOk, true, `зеркало сообщило об ошибке: ${state.lastError}`);
    assert.equal(state.enabled, true);
  } finally {
    await first.close();
    await second.close();
  }
});

test("упавшая вторая база не ломает запись в первой", async () => {
  const first = await startFakeDb("one");
  const second = await startFakeDb("two", { failStatus: 500 });
  try {
    useTwoDatabases(first.url, second.url);
    const { getAdminDb, getMirrorWriteState } = await loadEngine();

    const res = await getAdminDb()
      .from("products")
      .insert({ name: "Коробка" })
      .select();

    assert.ok(!res.error, "запись в рабочую базу должна состояться");
    assert.equal(first.requests.filter((r) => r.method === "POST").length, 1);
    assert.equal(
      second.requests.filter((r) => r.method === "POST").length,
      1,
      "во вторую базу запись тоже уходила, но её отказ не сломал основную"
    );

    const state = getMirrorWriteState();
    assert.equal(state.lastOk, false, "панель показывает, что зеркало не прошло");
    assert.ok(state.lastError, "причина указана");
  } finally {
    await first.close();
    await second.close();
  }
});

test("после падения базы следующий запрос падает сразу, а не после таймаута", async () => {
  const first = await startFakeDb("one", { destroy: true });
  const second = await startFakeDb("two");
  try {
    useTwoDatabases(first.url, second.url);
    const { getAdminDb, getBackendHealth } = await loadEngine();

    const started = Date.now();
    const failed = await getAdminDb().from("products").select("*");
    const firstCallMs = Date.now() - started;
    assert.ok(failed.error, "база недоступна — это ожидаемая ошибка");

    const health = getBackendHealth(first.url);
    assert.equal(health.reachable, false, "база помечена недоступной");

    // Второй запрос не должен ждать полный таймаут.
    const secondStarted = Date.now();
    const again = await getAdminDb().from("products").select("*");
    const secondCallMs = Date.now() - secondStarted;
    assert.ok(again.error, "и второй запрос должен быстро вернуть ошибку");
    assert.ok(
      secondCallMs < 1_000,
      `второй запрос шёл слишком долго: ${secondCallMs} мс (первый — ${firstCallMs} мс)`
    );
  } finally {
    await first.close();
    await second.close();
  }
});

test("ключ не-JWT: сервер отвергает Bearer, но принимает apikey", async () => {
  // Свой PostgREST с ключом-строкой отвечает «invalid JWT» на
  // Authorization. Приложение повторяет запрос только с apikey — и база
  // работает, как и раньше (URL + anon-ключ).
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      const auth = req.headers.authorization || "";
      requests.push({ method: req.method, url: req.url, auth, body });
      res.setHeader("Content-Type", "application/json");
      if (auth) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: "invalid JWT" }));
        return;
      }
      if (req.method === "GET") {
        res.writeHead(200, { "Content-Range": "0-0/0" });
        res.end("[]");
        return;
      }
      res.writeHead(201);
      res.end(JSON.stringify([{ id: "row-1", ...(body ? JSON.parse(body) : {}) }]));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const url = `http://127.0.0.1:${port}`;
  try {
    useTwoDatabases(url, url);
    const { getAdminDb } = await loadEngine();
    const res = await getAdminDb().from("products").insert({ name: "Коробка" }).select();
    assert.ok(!res.error, `запись не выполнена: ${res.error?.message || ""}`);
    assert.ok(
      requests.some((r) => r.method === "POST" && !r.auth),
      "запрос без Bearer-токена выполнен"
    );
  } finally {
    await new Promise((done) => server.close(done));
  }
});

test("зеркало можно выключить: тогда запись идёт только в рабочую базу", async () => {
  const first = await startFakeDb("one");
  const second = await startFakeDb("two");
  try {
    useTwoDatabases(first.url, second.url, { mirrorWritesToPeer: false });
    const { getAdminDb } = await loadEngine();
    assert.equal(getDbRuntimeConfig().mirrorWritesToPeer, false);

    const res = await getAdminDb()
      .from("products")
      .insert({ name: "Коробка" })
      .select();

    assert.ok(!res.error);
    assert.equal(first.requests.filter((r) => r.method === "POST").length, 1);
    assert.equal(
      second.requests.filter((r) => r.method === "POST").length,
      0,
      "во вторую базу запись не уходит, если зеркало выключено"
    );
  } finally {
    await first.close();
    await second.close();
  }
});
