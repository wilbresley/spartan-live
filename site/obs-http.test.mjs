import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "spartan-obs-"));
process.env.VIEWER_USER = "spartan";
process.env.SESSION_SECRET = "teste-sessao";
process.env.MTX_USER = "site";
process.env.MTX_PASSWORD = "leitura";
process.env.MTX_AUTH_SECRET = "segredo-do-motor";
process.env.MTX_API_URL = "http://127.0.0.1:1";
process.env.MTX_HLS_URL = "http://127.0.0.1:1";
process.env.RTMPS_HOST = "spartanlive.example.com";
process.env.RTMPS_PORT = "1936";
process.env.DATA_DIR = dataDir;

const {
  ROLE_ADMIN,
  createUser,
  emptyStore,
  saveUsers,
  setUserPassword,
  setUserRooms,
} = await import("./users.mjs");
const { emptyRoomStore, saveRooms } = await import("./rooms.mjs");
const USERS_FILE = path.join(dataDir, "users.json");
const ROOMS_FILE = path.join(dataDir, "rooms.json");

function seed() {
  const store = emptyStore();
  createUser(store, "spartan", { role: ROLE_ADMIN, now: 1 });
  setUserPassword(store, "spartan", "senha-do-admin", 2);
  createUser(store, "ana", { now: 1 });
  setUserPassword(store, "ana", "senha-da-ana", 2);
  setUserRooms(store, "ana", ["principal", "rpg"], 3);
  createUser(store, "beto", { now: 1 });
  setUserPassword(store, "beto", "senha-firme-123", 2);
  saveUsers(USERS_FILE, store);

  const rooms = emptyRoomStore();
  rooms.rooms.push({ id: "rpg", slug: "rpg", name: "RPG", createdAt: 1, archivedAt: 0 });
  saveRooms(ROOMS_FILE, rooms);
}

seed();

const { onRequest } = await import("./server.mjs");

function listen() {
  const server = http.createServer(onRequest);
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

function ask(server, { method = "GET", target = "/", cookie = "", body = "" } = {}) {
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
  const res = await ask(server, {
    method: "POST",
    target: "/api/login",
    body: JSON.stringify({ user, password }),
  });
  return { status: res.status, json: res.json, cookie: cookieOf(res.headers) };
}

async function mtxAuth(server, body) {
  return ask(server, {
    method: "POST",
    target: `/api/mtx-auth?secret=${encodeURIComponent("segredo-do-motor")}`,
    body: JSON.stringify(body),
  });
}

test("conta gera chave, recebe as duas opções e publica no próprio nome", async () => {
  const server = await listen();
  try {
    const ana = await login(server, "ana", "senha-da-ana");
    assert.equal(ana.status, 200);

    const before = await ask(server, { target: "/api/obs", cookie: ana.cookie });
    assert.equal(before.status, 200);
    assert.equal(before.json.hasKey, false);
    assert.ok(before.json.rooms.some((room) => room.id === "principal"));
    assert.ok(before.json.rooms.some((room) => room.id === "rpg"));

    const made = await ask(server, {
      method: "POST",
      target: "/api/obs/key",
      cookie: ana.cookie,
      body: "{}",
    });
    assert.equal(made.status, 200);
    assert.match(made.json.key, /^[\w-]{40,}$/);
    assert.ok(made.json.expAt > Date.now());
    assert.equal(made.json.presets.length, 8, "principal e rpg, RTMPS e RTMP local, duas opções cada");

    const shown = await ask(server, {
      method: "POST",
      target: "/api/obs/reveal",
      cookie: ana.cookie,
      body: "{}",
    });
    assert.equal(shown.status, 200);
    assert.equal(shown.json.key, made.json.key);
    assert.equal(shown.json.expAt, made.json.expAt);

    const statusAfter = await ask(server, { target: "/api/obs", cookie: ana.cookie });
    assert.equal(statusAfter.status, 200);
    assert.equal(statusAfter.json.hasKey, true);
    assert.equal(statusAfter.json.canReveal, true);
    assert.equal(statusAfter.json.expAt, made.json.expAt);

    const principal = made.json.presets.filter((item) => item.roomId === "principal");
    assert.equal(principal.length, 4);
    const rtmps = principal.filter((item) => item.scheme === "rtmps");
    assert.equal(rtmps.length, 2);
    assert.equal(rtmps[0].streamKey, "");
    assert.equal(
      rtmps[0].server,
      `rtmps://spartanlive.example.com:1936/ana?token=${made.json.key}`,
    );
    assert.equal(rtmps[1].server, "rtmps://spartanlive.example.com:1936/ana?token=");
    assert.equal(rtmps[1].streamKey, made.json.key);
    assert.ok(principal.some((item) => item.scheme === "rtmp" && item.server.includes("/ana?token=")));

    const named = made.json.presets.filter((item) => item.roomId === "rpg");
    assert.ok(named.some((item) => item.server.includes("/rpg/ana")));

    const ok = await mtxAuth(server, {
      action: "publish",
      path: "ana",
      protocol: "rtmp",
      token: made.json.key,
    });
    assert.equal(ok.status, 200);

    const sessionFile = path.join(dataDir, "obs-sessions.json");
    assert.equal(fs.existsSync(sessionFile), true);
    const savedRaw = fs.readFileSync(sessionFile, "utf8");
    assert.equal(savedRaw.includes(made.json.key), false, "a chave nunca vai para o arquivo de sessões");
    const saved = JSON.parse(savedRaw);
    assert.equal(saved.sessions.ana.user, "ana");
    assert.equal(saved.sessions.ana.expAt, made.json.expAt);

    // O MediaMTX manda o `pass` do RTMP também no campo `token`. O fluxo do .exe
    // (token curto) precisa continuar funcionando quando isso acontece.
    const publishToken = await ask(server, {
      method: "POST",
      target: "/api/publisher/publish-token",
      body: JSON.stringify({ user: "ana", password: "senha-da-ana", room: "principal" }),
    });
    assert.equal(publishToken.status, 200);
    assert.match(publishToken.json.token, /^p1\./);
    const duplicateToken = await mtxAuth(server, {
      action: "publish",
      path: "ana",
      user: "ana",
      password: publishToken.json.token,
      token: publishToken.json.token,
    });
    assert.equal(duplicateToken.status, 200, "token do .exe repetido no campo token");

    const namedOk = await mtxAuth(server, {
      action: "publish",
      path: "rpg/ana",
      protocol: "rtmp",
      token: made.json.key,
    });
    assert.equal(namedOk.status, 200);

    const wrongName = await mtxAuth(server, {
      action: "publish",
      path: "beto",
      protocol: "rtmp",
      token: made.json.key,
    });
    assert.equal(wrongName.status, 401);

    const wrongRoom = await mtxAuth(server, {
      action: "publish",
      path: "rpg/beto",
      protocol: "rtmp",
      token: made.json.key,
    });
    assert.equal(wrongRoom.status, 401);

    const beto = await login(server, "beto", "senha-firme-123");
    const betoKey = await ask(server, {
      method: "POST",
      target: "/api/obs/key",
      cookie: beto.cookie,
      body: "{}",
    });
    const betoRpg = await mtxAuth(server, {
      action: "publish",
      path: "rpg/beto",
      protocol: "rtmp",
      token: betoKey.json.key,
    });
    assert.equal(betoRpg.status, 401, "a conta sem a sala não publica nela");

    const betoPrincipal = await mtxAuth(server, {
      action: "publish",
      path: "beto",
      protocol: "rtmp",
      token: betoKey.json.key,
    });
    assert.equal(betoPrincipal.status, 200, "na sala principal a conta publica");

    const admin = await login(server, "spartan", "senha-do-admin");
    const list = await ask(server, { target: "/api/admin/users", cookie: admin.cookie });
    assert.equal(list.status, 200);
    assert.equal(list.raw.includes(made.json.key), false, "a chave não aparece na lista");
    assert.equal(list.json.users.every((user) => !("obs" in user)), true, "nem o hash interno");
  } finally {
    server.close();
  }
});

test("convidado não gera chave e revogar encerra a autorização", async () => {
  const server = await listen();
  try {
    const denied = await ask(server, { method: "POST", target: "/api/obs/key", body: "{}" });
    assert.equal(denied.status, 401);

    const ana = await login(server, "ana", "senha-da-ana");
    const made = await ask(server, {
      method: "POST",
      target: "/api/obs/key",
      cookie: ana.cookie,
      body: "{}",
    });
    assert.equal(made.status, 200);

    const revoke = await ask(server, {
      method: "POST",
      target: "/api/obs/revoke",
      cookie: ana.cookie,
      body: "{}",
    });
    assert.equal(revoke.status, 200);

    const sessionFile = path.join(dataDir, "obs-sessions.json");
    if (fs.existsSync(sessionFile)) {
      const saved = JSON.parse(fs.readFileSync(sessionFile, "utf8"));
      assert.equal(saved.sessions.ana, undefined, "revogar tira a sessão do arquivo");
    }

    const after = await mtxAuth(server, {
      action: "publish",
      path: "ana",
      protocol: "rtmp",
      token: made.json.key,
    });
    assert.equal(after.status, 401, "chave revogada não publica");
  } finally {
    server.close();
  }
});

test("validade personalizada, permanente e rotação invalidam a anterior", async () => {
  const server = await listen();
  try {
    const ana = await login(server, "ana", "senha-da-ana");
    const permanent = await ask(server, {
      method: "POST",
      target: "/api/obs/key",
      cookie: ana.cookie,
      body: JSON.stringify({ permanent: true }),
    });
    assert.equal(permanent.status, 200);
    assert.equal(permanent.json.expAt, 0);

    const custom = await ask(server, {
      method: "POST",
      target: "/api/obs/key",
      cookie: ana.cookie,
      body: JSON.stringify({ amount: 1, unit: "h" }),
    });
    assert.equal(custom.status, 200);
    assert.ok(custom.json.expAt > Date.now() + 59 * 60 * 1000);
    assert.ok(custom.json.expAt <= Date.now() + 61 * 60 * 1000);

    const oldKey = await mtxAuth(server, {
      action: "publish",
      path: "ana",
      protocol: "rtmp",
      token: permanent.json.key,
    });
    assert.equal(oldKey.status, 401, "a chave antiga perdeu validade na rotação");

    const newKey = await mtxAuth(server, {
      action: "publish",
      path: "ana",
      protocol: "rtmp",
      token: custom.json.key,
    });
    assert.equal(newKey.status, 200);

    for (const body of [
      { amount: 0, unit: "h" },
      { amount: 2, unit: "y" },
      { amount: 13, unit: "m" },
      { amount: 1, unit: "x" },
    ]) {
      const bad = await ask(server, {
        method: "POST",
        target: "/api/obs/key",
        cookie: ana.cookie,
        body: JSON.stringify(body),
      });
      assert.equal(bad.status, 400, `validade inválida deveria falhar: ${JSON.stringify(body)}`);
    }
  } finally {
    server.close();
  }
});

test("admin lista e revoga chaves sem ver o segredo e não publica", async () => {
  const server = await listen();
  try {
    const ana = await login(server, "ana", "senha-da-ana");
    const beto = await login(server, "beto", "senha-firme-123");
    const anaKey = await ask(server, { method: "POST", target: "/api/obs/key", cookie: ana.cookie, body: "{}" });
    const betoKey = await ask(server, { method: "POST", target: "/api/obs/key", cookie: beto.cookie, body: "{}" });
    assert.equal(anaKey.status, 200);
    assert.equal(betoKey.status, 200);

    const admin = await login(server, "spartan", "senha-do-admin");
    const ownKey = await ask(server, { method: "POST", target: "/api/obs/key", cookie: admin.cookie, body: "{}" });
    assert.equal(ownKey.status, 409, "admin não gera chave OBS");

    const adminToken = await ask(server, {
      method: "POST",
      target: "/api/publisher/publish-token",
      body: JSON.stringify({ user: "spartan", password: "senha-do-admin", room: "principal" }),
    });
    assert.equal(adminToken.status, 401, "admin não pega token de publicação");
    const adminPublish = await mtxAuth(server, {
      action: "publish",
      path: "spartan",
      user: "spartan",
      password: "senha-do-admin",
      protocol: "rtmp",
    });
    assert.equal(adminPublish.status, 401, "admin não publica por senha");

    const list = await ask(server, { target: "/api/admin/obs", cookie: admin.cookie });
    assert.equal(list.status, 200);
    const row = list.json.keys.find((item) => item.user === "ana");
    assert.ok(row);
    assert.equal(row.hasOwnProperty("hash"), false);
    assert.equal(row.hasOwnProperty("cipher"), false);
    assert.equal(list.raw.includes(anaKey.json.key), false, "a lista admin não mostra a chave");
    assert.equal(list.raw.includes(betoKey.json.key), false);

    const denied = await ask(server, { target: "/api/admin/obs", cookie: ana.cookie });
    assert.equal(denied.status, 403);

    const one = await ask(server, {
      method: "POST", target: "/api/admin/obs/revoke", cookie: admin.cookie,
      body: JSON.stringify({ user: "ana" }),
    });
    assert.equal(one.status, 200);
    const anaAfter = await mtxAuth(server, { action: "publish", path: "ana", protocol: "rtmp", token: anaKey.json.key });
    assert.equal(anaAfter.status, 401, "revogar pelo admin derruba a chave");
    const betoStill = await mtxAuth(server, { action: "publish", path: "beto", protocol: "rtmp", token: betoKey.json.key });
    assert.equal(betoStill.status, 200, "as outras chaves continuam");

    const all = await ask(server, { method: "POST", target: "/api/admin/obs/revoke-all", cookie: admin.cookie, body: "{}" });
    assert.equal(all.status, 200);
    assert.ok(all.json.revoked >= 1);
    const betoAfter = await mtxAuth(server, { action: "publish", path: "beto", protocol: "rtmp", token: betoKey.json.key });
    assert.equal(betoAfter.status, 401, "revogar todas derruba as restantes");
    const empty = await ask(server, { target: "/api/admin/obs", cookie: admin.cookie });
    assert.equal(empty.json.keys.length, 0);
  } finally {
    server.close();
  }
});

test("share e stop exigem sessão de conta e usam a sala escolhida", async () => {
  const server = await listen();
  try {
    const ana = await login(server, "ana", "senha-da-ana");
    const share = await ask(server, {
      method: "POST",
      target: "/api/obs/share",
      cookie: ana.cookie,
      body: JSON.stringify({ room: "rpg", guestsTemp: true, guestsPerm: false }),
    });
    assert.equal(share.status, 200);
    assert.equal(share.json.guestsTemp, true);
    assert.equal(share.json.guestsPerm, false);

    const stop = await ask(server, {
      method: "POST",
      target: "/api/obs/stop",
      cookie: ana.cookie,
      body: JSON.stringify({ room: "rpg" }),
    });
    assert.equal(stop.status, 200);

    const noSession = await ask(server, {
      method: "POST",
      target: "/api/obs/share",
      body: JSON.stringify({ room: "rpg", guestsTemp: true }),
    });
    assert.equal(noSession.status, 401);
  } finally {
    server.close();
  }
});
