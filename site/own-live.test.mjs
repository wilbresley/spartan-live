import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "spartan-own-live-"));
const fakeMotor = http.createServer((req, res) => {
  if (req.url?.startsWith("/v3/paths/list")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      items: [
        { name: "ana", ready: true, readyTime: "2026-12-17T00:00:00Z" },
        { name: "spartan", ready: true, readyTime: "2026-12-17T00:00:00Z" },
      ],
    }));
    return;
  }
  res.writeHead(404);
  res.end();
});
await new Promise((resolve) => fakeMotor.listen(0, "127.0.0.1", resolve));
const motorPort = fakeMotor.address().port;

process.env.VIEWER_USER = "spartan";
process.env.SESSION_SECRET = "teste-sessao";
process.env.MTX_USER = "site";
process.env.MTX_PASSWORD = "leitura";
process.env.MTX_AUTH_SECRET = "segredo-do-motor";
process.env.MTX_API_URL = `http://127.0.0.1:${motorPort}`;
process.env.MTX_HLS_URL = "http://127.0.0.1:1";
process.env.DATA_DIR = dataDir;

const { ROLE_ADMIN, createUser, emptyStore, saveUsers, setUserPassword } = await import("./users.mjs");
const { emptyRoomStore, saveRooms } = await import("./rooms.mjs");
const store = emptyStore();
createUser(store, "spartan", { role: ROLE_ADMIN, now: 1 });
setUserPassword(store, "spartan", "senha-do-admin", 2);
createUser(store, "ana", { now: 1 });
setUserPassword(store, "ana", "senha-da-ana", 2);
createUser(store, "beto", { now: 1 });
setUserPassword(store, "beto", "senha-firme-123", 2);
saveUsers(path.join(dataDir, "users.json"), store);
saveRooms(path.join(dataDir, "rooms.json"), emptyRoomStore());

const { onRequest } = await import("./server.mjs");
const site = http.createServer(onRequest);
await new Promise((resolve) => site.listen(0, "127.0.0.1", resolve));

function ask({ method = "GET", target = "/", cookie = "", body = "" } = {}) {
  const { port } = site.address();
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
  return String(Array.isArray(raw) ? raw[0] : raw || "").split(";")[0];
}

async function login(user, password) {
  const res = await ask({ method: "POST", target: "/api/login", body: JSON.stringify({ user, password }) });
  assert.equal(res.status, 200);
  return cookieOf(res.headers);
}

test("própria live recebe you e a pessoa se identifica como Você na audiência", async () => {
  try {
    const ana = await login("ana", "senha-da-ana");
    const spartan = await login("spartan", "senha-do-admin");
    const beto = await login("beto", "senha-firme-123");

    const anaStreams = await ask({ target: "/api/streams", cookie: ana });
    assert.equal(anaStreams.status, 200);
    assert.equal(anaStreams.json.streams.find((row) => row.name === "ana").you, true);
    assert.equal(anaStreams.json.streams.find((row) => row.name === "spartan").you, false);

    const spartanStreams = await ask({ target: "/api/streams", cookie: spartan });
    assert.equal(spartanStreams.json.streams.find((row) => row.name === "spartan").you, true);
    assert.equal(spartanStreams.json.streams.find((row) => row.name === "ana").you, false);

    await ask({ method: "POST", target: "/api/watch", cookie: ana, body: JSON.stringify({ names: ["ana"], nick: "Ana" }) });
    await ask({ method: "POST", target: "/api/watch", cookie: spartan, body: JSON.stringify({ names: ["ana"], nick: "spartan" }) });

    const audAna = await ask({ target: "/api/audience", cookie: ana });
    assert.equal(audAna.status, 200);
    const liveAna = audAna.json.lives.find((row) => row.name === "ana");
    assert.equal(liveAna.you, true);
    assert.equal(liveAna.people.find((row) => row.nick === "Ana").you, true);
    assert.equal(liveAna.people.find((row) => row.nick === "spartan").you, false);

    const audSpartan = await ask({ target: "/api/audience", cookie: spartan });
    const liveAnaForSpartan = audSpartan.json.lives.find((row) => row.name === "ana");
    assert.equal(liveAnaForSpartan.you, false);
    assert.equal(liveAnaForSpartan.people.find((row) => row.nick === "spartan").you, true);
    assert.equal(liveAnaForSpartan.people.find((row) => row.nick === "Ana").you, false);

    const audBeto = await ask({ target: "/api/audience", cookie: beto });
    assert.equal(audBeto.json.lives.find((row) => row.name === "ana").you, false);
  } finally {
    site.close();
    fakeMotor.close();
  }
});
