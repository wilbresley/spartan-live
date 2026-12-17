import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { DEFAULT_SETTINGS, loadSettings, normalizeSettings, saveSettings } from "./settings.mjs";

test("settings: padrões quando falta arquivo e normalização ignora lixo", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spartan-settings-unit-"));
  const file = path.join(dir, "settings.json");
  const missing = loadSettings(file);
  assert.equal(missing.created, true);
  assert.deepEqual(missing.store, DEFAULT_SETTINGS);

  const normalized = normalizeSettings({ gifs: false, chimes: "off", extra: true });
  assert.equal(normalized.gifs, false);
  assert.equal(normalized.chimes, true);
  assert.equal("extra" in normalized, false);

  saveSettings(file, { ...normalized, viewerCounts: false });
  const loaded = loadSettings(file);
  assert.equal(loaded.created, false);
  assert.equal(loaded.store.viewerCounts, false);
  assert.equal(loaded.store.gifs, false);
});

test("settings HTTP: público, admin salva e usuário/guest não alteram", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "spartan-settings-http-"));
  process.env.VIEWER_USER = "spartan";
  process.env.SESSION_SECRET = "teste-sessao";
  process.env.MTX_USER = "site";
  process.env.MTX_PASSWORD = "leitura";
  process.env.MTX_AUTH_SECRET = "segredo-do-motor";
  process.env.MTX_API_URL = "http://127.0.0.1:1";
  process.env.MTX_HLS_URL = "http://127.0.0.1:1";
  process.env.DATA_DIR = dataDir;

  const { ROLE_ADMIN, createUser, emptyStore, saveUsers, setUserPassword } = await import("./users.mjs");
  const { emptyRoomStore, saveRooms } = await import("./rooms.mjs");
  const store = emptyStore();
  createUser(store, "spartan", { role: ROLE_ADMIN, now: 1 });
  setUserPassword(store, "spartan", "senha-do-admin", 2);
  createUser(store, "ana", { now: 1 });
  setUserPassword(store, "ana", "senha-da-ana", 2);
  saveUsers(path.join(dataDir, "users.json"), store);
  saveRooms(path.join(dataDir, "rooms.json"), emptyRoomStore());

  const { onRequest } = await import("./server.mjs");
  const server = http.createServer(onRequest);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

  function ask({ method = "GET", target = "/", cookie = "", body = "" } = {}) {
    const { port } = server.address();
    return new Promise((resolve, reject) => {
      const req = http.request({
        hostname: "127.0.0.1", port, method, path: target,
        headers: { cookie, "content-type": "application/json", "content-length": Buffer.byteLength(body) },
      }, (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          let json = null;
          try { json = JSON.parse(raw); } catch { /* vazio */ }
          resolve({ status: res.statusCode, headers: res.headers, raw, json });
        });
      });
      req.on("error", reject);
      req.end(body);
    });
  }
  function cookieOf(headers) {
    const raw = headers["set-cookie"];
    return String(Array.isArray(raw) ? raw[0] : raw || "").split(";")[0];
  }
  async function login(user, password) {
    const res = await ask({ method: "POST", target: "/api/login", body: JSON.stringify({ user, password }) });
    return { cookie: cookieOf(res.headers), status: res.status };
  }

  try {
    const open = await ask({ target: "/api/settings" });
    assert.equal(open.status, 200);
    assert.deepEqual(open.json, DEFAULT_SETTINGS);

    const admin = await login("spartan", "senha-do-admin");
    assert.equal(admin.status, 200);
    const saved = await ask({
      method: "POST", target: "/api/admin/settings", cookie: admin.cookie,
      body: JSON.stringify({ gifs: false, viewerCounts: false }),
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.json.gifs, false);
    assert.equal(saved.json.viewerCounts, false);
    assert.equal(saved.json.chimes, true);

    const again = await ask({ target: "/api/settings" });
    assert.equal(again.json.gifs, false);
    assert.equal(again.json.viewerCounts, false);

    const ana = await login("ana", "senha-da-ana");
    const denied = await ask({
      method: "POST", target: "/api/admin/settings", cookie: ana.cookie,
      body: JSON.stringify({ gifs: true }),
    });
    assert.equal(denied.status, 403);

    const guestDenied = await ask({ method: "POST", target: "/api/admin/settings", body: JSON.stringify({ gifs: true }) });
    assert.equal(guestDenied.status, 401);

    const unknown = await ask({
      method: "POST", target: "/api/admin/settings", cookie: admin.cookie,
      body: JSON.stringify({ hacked: true }),
    });
    assert.equal(unknown.status, 400);

    const badType = await ask({
      method: "POST", target: "/api/admin/settings", cookie: admin.cookie,
      body: JSON.stringify({ gifs: "off" }),
    });
    assert.equal(badType.status, 400);
  } finally {
    server.close();
  }
});
