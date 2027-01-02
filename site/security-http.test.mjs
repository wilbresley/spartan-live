import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "spartan-security-"));
process.env.VIEWER_USER = "spartan";
process.env.SESSION_SECRET = "teste-sessao-seguranca";
process.env.MTX_USER = "site";
process.env.MTX_PASSWORD = "leitura";
process.env.MTX_AUTH_SECRET = "teste-motor-seguranca";
process.env.DATA_DIR = dataDir;
process.env.MTX_API_URL = "http://127.0.0.1:1";
process.env.MTX_HLS_URL = "http://127.0.0.1:1";
process.env.HLS_BURST = "2";
process.env.HLS_RATE_PER_SECOND = "0.001";
process.env.HLS_IP_BURST = "100";
process.env.HLS_IP_RATE_PER_SECOND = "100";

const { ROLE_ADMIN, createUser, emptyStore, saveUsers, setUserPassword } = await import("./users.mjs");
const store = emptyStore();
createUser(store, "spartan", { role: ROLE_ADMIN, now: 1 });
setUserPassword(store, "spartan", "senha-admin-123", 2);
createUser(store, "ana", { rooms: ["principal"], now: 3 });
setUserPassword(store, "ana", "senha-ana-123", 4);
saveUsers(path.join(dataDir, "users.json"), store);

const { onRequest } = await import("./server.mjs");

function listen() {
  const server = http.createServer(onRequest);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function ask(server, { method = "GET", path: target = "/", cookie = "", body = "", headers = {} } = {}) {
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
        ...headers,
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

test("mtx-auth: XFF é recusado e falha de publicação não bloqueia read/api nem outro IP", async () => {
  const server = await listen();
  try {
    const withXff = await ask(server, {
      method: "POST",
      path: "/api/mtx-auth?secret=teste-motor-seguranca",
      headers: { "x-forwarded-for": "203.0.113.50" },
      body: JSON.stringify({ action: "publish", ip: "198.51.100.10", path: "ana", user: "ana", password: "x" }),
    });
    assert.equal(withXff.status, 403);

    for (let i = 0; i < 20; i += 1) {
      const fail = await ask(server, {
        method: "POST",
        path: "/api/mtx-auth?secret=teste-motor-seguranca",
        body: JSON.stringify({ action: "publish", ip: "198.51.100.10", path: "ana", user: "naoexiste", password: "x" }),
      });
      assert.equal(fail.status, 401, `falha ${i + 1}`);
    }
    const blocked = await ask(server, {
      method: "POST",
      path: "/api/mtx-auth?secret=teste-motor-seguranca",
      body: JSON.stringify({ action: "publish", ip: "198.51.100.10", path: "ana", user: "ana", password: "senha-ana-123" }),
    });
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers["retry-after"]) >= 1);

    const otherIp = await ask(server, {
      method: "POST",
      path: "/api/mtx-auth?secret=teste-motor-seguranca",
      body: JSON.stringify({ action: "publish", ip: "198.51.100.11", path: "ana", user: "naoexiste", password: "x" }),
    });
    assert.equal(otherIp.status, 401, "outro IP não herda o bloqueio");

    const read = await ask(server, {
      method: "POST",
      path: "/api/mtx-auth?secret=teste-motor-seguranca",
      body: JSON.stringify({ action: "read", user: "site", password: "leitura" }),
    });
    assert.equal(read.status, 200, "read/api continuam liberados para o motor");

    const validPublish = await ask(server, {
      method: "POST",
      path: "/api/mtx-auth?secret=teste-motor-seguranca",
      body: JSON.stringify({ action: "publish", ip: "198.51.100.11", path: "ana", user: "ana", password: "senha-ana-123" }),
    });
    assert.equal(validPublish.status, 200);
  } finally {
    server.close();
  }
});

test("rotas do publicador tienen rate limit por IP e o sucesso não zera falhas alheias", async () => {
  const server = await listen();
  try {
    const attacker = { "x-forwarded-for": "203.0.113.70" };
    for (let i = 0; i < 8; i += 1) {
      const res = await ask(server, {
        method: "POST",
        path: "/api/viewers",
        headers: attacker,
        body: JSON.stringify({ user: "ana", password: "errada", name: "ana", room: "principal" }),
      });
      assert.equal(res.status, 401, `tentativa ${i + 1}`);
    }
    const blocked = await ask(server, {
      method: "POST",
      path: "/api/viewers",
      headers: attacker,
      body: JSON.stringify({ user: "ana", password: "senha-ana-123", name: "ana", room: "principal" }),
    });
    assert.equal(blocked.status, 429);
    assert.ok(blocked.headers["retry-after"]);

    const other = await ask(server, {
      method: "POST",
      path: "/api/viewers",
      headers: { "x-forwarded-for": "203.0.113.71" },
      body: JSON.stringify({ user: "ana", password: "senha-ana-123", name: "ana", room: "principal" }),
    });
    assert.equal(other.status, 200, "outro IP não herda o bloqueio");
  } finally {
    server.close();
  }
});

test("HLS tem limite próprio por sessão e devolve 429 sem chamar o motor", async () => {
  const server = await listen();
  try {
    const cookie = await login(server, "ana", "senha-ana-123");
    const headers = { "x-forwarded-for": "203.0.113.80" };
    const first = await ask(server, { path: "/hls/ana/index.m3u8", cookie, headers });
    assert.equal(first.status, 502, "motor fora do teste gera 502 na primeira chamada");
    const second = await ask(server, { path: "/hls/ana/index.m3u8", cookie, headers });
    assert.equal(second.status, 502);
    const third = await ask(server, { path: "/hls/ana/index.m3u8", cookie, headers });
    assert.equal(third.status, 429);
    assert.ok(Number(third.headers["retry-after"]) >= 1);

    const otherIp = await ask(server, {
      path: "/hls/ana/index.m3u8",
      cookie,
      headers: { "x-forwarded-for": "203.0.113.81" },
    });
    assert.equal(otherIp.status, 502, "outro IP continua com seu próprio bucket");
  } finally {
    server.close();
  }
});

test("POST com Origin cruzado é recusado, sem Origin passa e mtx-auth é isento", async () => {
  const server = await listen();
  try {
    const { port } = server.address();
    const same = await ask(server, {
      method: "POST",
      path: "/api/login",
      headers: { origin: `http://127.0.0.1:${port}` },
      body: "{}",
    });
    assert.equal(same.status, 401, "Origin do próprio host chega ao login");

    const cross = await ask(server, {
      method: "POST",
      path: "/api/login",
      headers: { origin: "https://evil.example" },
      body: "{}",
    });
    assert.equal(cross.status, 403);
    assert.equal(cross.json?.error, "origem nao permitida");

    const noOrigin = await ask(server, { method: "POST", path: "/api/login", body: "{}" });
    assert.equal(noOrigin.status, 401, "cliente nativo sem Origin continua passando");

    const mtx = await ask(server, {
      method: "POST",
      path: "/api/mtx-auth?secret=teste-motor-seguranca",
      headers: { origin: "https://evil.example" },
      body: JSON.stringify({ action: "read", user: "site", password: "leitura" }),
    });
    assert.equal(mtx.status, 200, "mtx-auth interno não é bloqueado por Origin");
  } finally {
    server.close();
  }
});

test("JSON nulo/array é recusado com 400 e página HTML recebe CSP completa", async () => {
  const server = await listen();
  try {
    const nul = await ask(server, { method: "POST", path: "/api/login", body: "null" });
    assert.equal(nul.status, 400);
    const arr = await ask(server, { method: "POST", path: "/api/login", body: "[]" });
    assert.equal(arr.status, 400);

    const page = await ask(server, { path: "/" });
    assert.equal(page.status, 200);
    const csp = String(page.headers["content-security-policy"] || "");
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /script-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /object-src 'none'/);
    assert.equal(page.headers["x-content-type-options"], "nosniff");
  } finally {
    server.close();
  }
});
