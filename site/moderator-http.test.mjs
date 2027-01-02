import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "spartan-mod-http-"));
const chatDir = fs.mkdtempSync(path.join(os.tmpdir(), "spartan-mod-chat-"));
process.env.VIEWER_USER = "spartan";
process.env.SESSION_SECRET = "teste-sessao-moderador";
process.env.MTX_USER = "site";
process.env.MTX_PASSWORD = "leitura";
process.env.MTX_AUTH_SECRET = "teste-motor-moderador";
process.env.DATA_DIR = dataDir;
process.env.MTX_API_URL = "http://127.0.0.1:1";
process.env.MTX_HLS_URL = "http://127.0.0.1:1";
process.env.CHAT_TMP_DIR = chatDir;

const { ROLE_ADMIN, createUser, emptyStore, saveUsers, setUserPassword } = await import("./users.mjs");
const store = emptyStore();
createUser(store, "spartan", { role: ROLE_ADMIN, now: 1 });
setUserPassword(store, "spartan", "senha-admin-forte-1", 2);
for (const [name, password, offset] of [["ana", "segredo-forte-12345", 3], ["bia", "segredo-forte-23456", 5], ["caio", "segredo-forte-34567", 7]]) {
  createUser(store, name, { rooms: ["principal"], now: offset });
  setUserPassword(store, name, password, offset + 1);
}
saveUsers(path.join(dataDir, "users.json"), store);

const { onRequest } = await import("./server.mjs");

function listen() {
  const server = http.createServer(onRequest);
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

function ask(server, { method = "GET", path: target = "/", cookie = "", body = "" } = {}) {
  const { port } = server.address();
  const payload = Buffer.from(body);
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: "127.0.0.1",
      port,
      method,
      path: target,
      headers: {
        cookie,
        "content-type": "application/json",
        "content-length": payload.length,
      },
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = JSON.parse(text); } catch { /* html */ }
        resolve({ status: res.statusCode, headers: res.headers, raw: text, json });
      });
    });
    req.on("error", reject);
    req.end(payload);
  });
}

function cookieOf(headers) {
  const raw = headers["set-cookie"];
  return String(Array.isArray(raw) ? raw[0] : raw || "").split(";")[0];
}

async function login(server, user, password) {
  const reply = await ask(server, {
    method: "POST",
    path: "/api/login",
    body: JSON.stringify({ user, password }),
  });
  assert.equal(reply.status, 200, reply.raw);
  return { cookie: cookieOf(reply.headers), json: reply.json };
}

async function post(server, target, cookie, data = {}) {
  return ask(server, { method: "POST", path: target, cookie, body: JSON.stringify(data) });
}

test("moderador lista, gera nova senha e limpa chat; não cria/apaga/gerencia", async () => {
  const server = await listen();
  try {
    const admin = await login(server, "spartan", "senha-admin-forte-1");
    const ana = await login(server, "ana", "segredo-forte-12345");
    const bia = await login(server, "bia", "segredo-forte-23456");
    const caio = await login(server, "caio", "segredo-forte-34567");

    assert.equal(ana.json.moderator, false);
    assert.equal((await ask(server, { path: "/api/admin/users", cookie: ana.cookie })).status, 403);

    const promoted = await post(server, "/api/admin/users/moderator", admin.cookie, { user: "ana", moderator: true });
    assert.equal(promoted.status, 200, promoted.raw);
    assert.equal(promoted.json.user.moderator, true);

    const me = await ask(server, { path: "/api/me", cookie: ana.cookie });
    assert.equal(me.json.moderator, true);
    assert.equal(me.json.canDownload, true);

    const list = await ask(server, { path: "/api/admin/users", cookie: ana.cookie });
    assert.equal(list.status, 200, list.raw);
    assert.equal(list.json.moderator, true);
    assert.equal(list.json.users.find((row) => row.user === "ana").moderator, true);

    const reset = await post(server, "/api/admin/users/reset", ana.cookie, { user: "bia" });
    assert.equal(reset.status, 200, reset.raw);
    assert.match(reset.json.path, /^\/p\//);
    assert.equal(bia.json.moderator, false);
    assert.equal((await ask(server, { path: "/api/me", cookie: bia.cookie })).status, 401);

    const resetAdmin = await post(server, "/api/admin/users/reset", ana.cookie, { user: "spartan" });
    assert.equal(resetAdmin.status, 403);
    const resetSelf = await post(server, "/api/admin/users/reset", ana.cookie, { user: "ana" });
    assert.equal(resetSelf.status, 403);
    const promoteOther = await post(server, "/api/admin/users/moderator", admin.cookie, { user: "caio", moderator: true });
    assert.equal(promoteOther.status, 200, promoteOther.raw);
    const resetOtherMod = await post(server, "/api/admin/users/reset", ana.cookie, { user: "caio" });
    assert.equal(resetOtherMod.status, 403);

    assert.equal((await post(server, "/api/admin/users", ana.cookie, { user: "novo" })).status, 403);
    assert.equal((await post(server, "/api/admin/users/delete", ana.cookie, { user: "bia" })).status, 403);
    assert.equal((await post(server, "/api/admin/users/moderator", ana.cookie, { user: "bia", moderator: true })).status, 403);
    assert.equal((await post(server, "/api/admin/rooms", ana.cookie, { name: "Sala X" })).status, 403);
    assert.equal((await post(server, "/api/admin/settings", ana.cookie, { gridNames: false })).status, 403);

    const msg = await post(server, "/api/chat", caio.cookie, { text: "oi", attachments: [] });
    assert.equal(msg.status, 200, msg.raw);
    const clear = await post(server, "/api/admin/chat/clear", ana.cookie, {});
    assert.equal(clear.status, 200, clear.raw);
    assert.deepEqual(clear.json.rooms, ["principal"]);
    const chat = await ask(server, { path: "/api/chat?after=0", cookie: caio.cookie });
    assert.equal(chat.json.messages.length, 0);

    const revoked = await post(server, "/api/admin/users/moderator", admin.cookie, { user: "ana", moderator: false });
    assert.equal(revoked.status, 200, revoked.raw);
    assert.equal((await ask(server, { path: "/api/admin/users", cookie: ana.cookie })).status, 403);
    assert.equal((await post(server, "/api/admin/chat/clear", ana.cookie, {})).status, 403);

    const adminReset = await post(server, "/api/admin/users/reset", admin.cookie, { user: "caio" });
    assert.equal(adminReset.status, 200, adminReset.raw);
    const adminAsMod = await post(server, "/api/admin/users/moderator", admin.cookie, { user: "spartan", moderator: true });
    assert.equal(adminAsMod.status, 409);

    const guest = await post(server, "/api/guest", admin.cookie, { hours: 12 });
    assert.equal(guest.status, 200, guest.raw);
    const guestEnter = await ask(server, { path: guest.json.temporary.path });
    assert.equal(guestEnter.status, 302, guestEnter.raw);
    const guestCookie = cookieOf(guestEnter.headers);
    assert.equal((await ask(server, { path: "/api/admin/users", cookie: guestCookie })).status, 403);
  } finally {
    server.close();
  }
});
