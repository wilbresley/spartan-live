import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "spartan-rooms-"));
process.env.VIEWER_USER = "spartan";
process.env.SESSION_SECRET = "teste-sessao-salas";
process.env.MTX_USER = "site";
process.env.MTX_PASSWORD = "leitura";
process.env.MTX_AUTH_SECRET = "teste-motor";
process.env.DATA_DIR = dataDir;
process.env.MTX_API_URL = "http://127.0.0.1:1";
process.env.MTX_HLS_URL = "http://127.0.0.1:1";

const { ROLE_ADMIN, createUser, emptyStore, saveUsers, setUserPassword } = await import("./users.mjs");
const USERS_FILE = path.join(dataDir, "users.json");
const store = emptyStore();
createUser(store, "spartan", { role: ROLE_ADMIN, now: 1 });
setUserPassword(store, "spartan", "senha-admin-123", 2);
createUser(store, "ana", { rooms: [], now: 3 });
setUserPassword(store, "ana", "senha-ana-123", 4);
saveUsers(USERS_FILE, store);

const { onRequest } = await import("./server.mjs");

function listen() {
  const server = http.createServer(onRequest);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function ask(server, { method = "GET", path: target = "/", cookie = "", body = "" } = {}) {
  const { port } = server.address();
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: "127.0.0.1",
      port,
      method,
      path: target,
      headers: {
        cookie,
        "content-type": "application/json",
        "content-length": Buffer.byteLength(body),
      },
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = JSON.parse(raw); } catch { /* html */ }
        resolve({ status: res.statusCode, headers: res.headers, raw, json });
      });
    });
    req.on("error", reject);
    req.end(body);
  });
}

function cookieOf(headers) {
  const raw = headers["set-cookie"];
  const line = Array.isArray(raw) ? raw[0] : raw;
  return String(line || "").split(";")[0];
}

async function login(server, user, password) {
  const reply = await ask(server, {
    method: "POST",
    path: "/api/login",
    body: JSON.stringify({ user, password }),
  });
  assert.equal(reply.status, 200, reply.raw);
  return cookieOf(reply.headers);
}

test("salas: admin cria, membro entra, convite da sala, arquiva e restaura", async () => {
  const server = await listen();
  try {
    const admin = await login(server, "spartan", "senha-admin-123");

    const made = await ask(server, {
      method: "POST",
      path: "/api/admin/rooms",
      cookie: admin,
      body: JSON.stringify({ slug: "rpg", name: "RPG" }),
    });
    assert.equal(made.status, 200, made.raw);
    assert.equal(made.json.room.id, "rpg");

    const listed = await ask(server, { path: "/api/admin/rooms", cookie: admin });
    assert.equal(listed.status, 200);
    assert.deepEqual(listed.json.rooms.map((room) => room.slug).sort(), ["", "rpg"]);

    const member = await ask(server, {
      method: "POST",
      path: "/api/admin/users/rooms",
      cookie: admin,
      body: JSON.stringify({ user: "ana", rooms: ["rpg"] }),
    });
    assert.equal(member.status, 200, member.raw);
    assert.deepEqual(member.json.user.rooms, ["rpg"]);

    const ana = await login(server, "ana", "senha-ana-123");
    const me = await ask(server, { path: "/rpg/api/me", cookie: ana });
    assert.equal(me.status, 200, me.raw);
    assert.equal(me.json.room.id, "rpg");
    assert.equal(me.json.roomAllowed, true);
    assert.deepEqual(me.json.rooms.map((room) => room.id), ["rpg"]);

    const tokenReply = await ask(server, {
      method: "POST",
      path: "/api/publisher/publish-token",
      body: JSON.stringify({ user: "ana", password: "senha-ana-123", room: "rpg" }),
    });
    assert.equal(tokenReply.status, 200, tokenReply.raw);
    const publishToken = tokenReply.json.token;
    assert.match(publishToken, /^p1\./);

    const mtxOk = await ask(server, {
      method: "POST",
      path: "/api/mtx-auth?secret=teste-motor",
      body: JSON.stringify({ action: "publish", path: "rpg/ana", user: "ana", password: publishToken }),
    });
    assert.equal(mtxOk.status, 200, mtxOk.raw);

    const mtxWrongRoom = await ask(server, {
      method: "POST",
      path: "/api/mtx-auth?secret=teste-motor",
      body: JSON.stringify({ action: "publish", path: "principal/ana", user: "ana", password: publishToken }),
    });
    assert.equal(mtxWrongRoom.status, 401);

    const mtxLegacy = await ask(server, {
      method: "POST",
      path: "/api/mtx-auth?secret=teste-motor",
      body: JSON.stringify({ action: "publish", path: "rpg/ana", user: "ana", password: "senha-ana-123" }),
    });
    assert.equal(mtxLegacy.status, 200, mtxLegacy.raw);

    const viewers = await ask(server, {
      method: "POST",
      path: "/api/viewers",
      body: JSON.stringify({ name: "ana", user: "ana", password: "senha-ana-123", room: "rpg" }),
    });
    assert.equal(viewers.status, 200, viewers.raw);

    assert.equal((await ask(server, { path: "/", cookie: ana })).status, 200);
    assert.equal((await ask(server, { path: "/rpg", cookie: ana })).status, 200);
    assert.equal((await ask(server, { path: "/nao-existe", cookie: ana })).status, 404);
    assert.equal((await ask(server, { path: "/rpg/api/guest", cookie: ana })).status, 200);

    // Ana não é membro da principal: guest/streams da principal negam.
    assert.equal((await ask(server, { path: "/api/guest", cookie: ana })).status, 403);
    assert.equal((await ask(server, { path: "/api/streams", cookie: ana })).status, 403);

    const invite = await ask(server, {
      method: "POST",
      path: "/rpg/api/guest",
      cookie: ana,
      body: JSON.stringify({ hours: 24 }),
    });
    assert.equal(invite.status, 200, invite.raw);
    const guestPath = invite.json.temporary.path;
    assert.match(guestPath, /^\/v\//);

    const opened = await ask(server, { path: guestPath });
    assert.equal(opened.status, 302);
    assert.equal(opened.headers.location, "/rpg");
    const guest = cookieOf(opened.headers);
    const guestMe = await ask(server, { path: "/rpg/api/me", cookie: guest });
    assert.equal(guestMe.status, 200, guestMe.raw);
    assert.equal(guestMe.json.role, "guest");
    assert.equal(guestMe.json.room.id, "rpg");

    const archived = await ask(server, {
      method: "POST",
      path: "/api/admin/rooms/archive",
      cookie: admin,
      body: JSON.stringify({ id: "rpg" }),
    });
    assert.equal(archived.status, 200, archived.raw);
    assert.equal((await ask(server, { path: "/rpg", cookie: ana })).status, 404);
    assert.equal((await ask(server, { path: "/rpg/api/me", cookie: ana })).status, 404);
    assert.equal((await ask(server, { path: guestPath })).status, 200);

    const restored = await ask(server, {
      method: "POST",
      path: "/api/admin/rooms/restore",
      cookie: admin,
      body: JSON.stringify({ id: "rpg" }),
    });
    assert.equal(restored.status, 200, restored.raw);
    assert.equal((await ask(server, { path: "/rpg/api/me", cookie: ana })).status, 200);
  } finally {
    server.close();
  }
});
