import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "spartan-chat-http-"));
const chatDir = fs.mkdtempSync(path.join(os.tmpdir(), "spartan-chat-files-"));
process.env.VIEWER_USER = "spartan";
process.env.SESSION_SECRET = "teste-sessao-seguranca";
process.env.MTX_USER = "site";
process.env.MTX_PASSWORD = "leitura";
process.env.MTX_AUTH_SECRET = "teste-motor-seguranca";
process.env.DATA_DIR = dataDir;
process.env.MTX_API_URL = "http://127.0.0.1:1";
process.env.MTX_HLS_URL = "http://127.0.0.1:1";
process.env.CHAT_TMP_DIR = chatDir;
process.env.CHAT_SEND_BURST = "50";
process.env.CHAT_SEND_RATE_PER_SECOND = "50";
process.env.CHAT_UPLOAD_BURST = "50";
process.env.CHAT_UPLOAD_RATE_PER_SECOND = "50";

const { ROLE_ADMIN, createUser, emptyStore, saveUsers, setUserPassword } = await import("./users.mjs");
const store = emptyStore();
createUser(store, "spartan", { role: ROLE_ADMIN, now: 1 });
setUserPassword(store, "spartan", "senha-admin-123", 2);
createUser(store, "ana", { rooms: ["principal"], now: 3 });
setUserPassword(store, "ana", "senha-boa-123", 4);
saveUsers(path.join(dataDir, "users.json"), store);

const { onRequest } = await import("./server.mjs");

function listen() {
  const server = http.createServer(onRequest);
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

function ask(server, { method = "GET", path: target = "/", cookie = "", body = "", headers = {}, raw = null } = {}) {
  const { port } = server.address();
  const payload = raw ?? Buffer.from(body);
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: "127.0.0.1",
      port,
      method,
      path: target,
      headers: {
        cookie,
        ...(raw ? {} : { "content-type": "application/json" }),
        "content-length": payload.length,
        ...headers,
      },
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const buffer = Buffer.concat(chunks);
        const text = buffer.toString("utf8");
        let json = null;
        try { json = JSON.parse(text); } catch { /* binário/html */ }
        resolve({ status: res.statusCode, headers: res.headers, raw: text, buffer, json });
      });
    });
    req.on("error", reject);
    req.end(payload);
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
  return { cookie: cookieOf(reply.headers), json: reply.json };
}

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(64, 3),
]);

test("chat HTTP: login, mensagem, upload, leitura de imagem e limpeza pelo admin", async () => {
  const server = await listen();
  try {
    const anon = await ask(server, { path: "/api/chat" });
    assert.equal(anon.status, 401);

    const { cookie } = await login(server, "ana", "senha-boa-123");
    const uploaded = await ask(server, {
      method: "POST",
      path: "/api/chat/upload",
      cookie,
      raw: PNG,
      headers: { "content-type": "image/png", "x-chat-filename": encodeURIComponent("print.png") },
    });
    assert.equal(uploaded.status, 200, uploaded.raw);
    const attachment = uploaded.json;
    assert.equal(attachment.mime, "image/png");

    const sent = await ask(server, {
      method: "POST",
      path: "/api/chat",
      cookie,
      body: JSON.stringify({ text: "**oi** 😀", attachments: [attachment.id] }),
    });
    assert.equal(sent.status, 200, sent.raw);
    assert.equal(sent.json.message.author.kind, "user");
    assert.equal(sent.json.message.attachments.length, 1);

    const list = await ask(server, { path: "/api/chat?after=0", cookie });
    assert.equal(list.status, 200);
    assert.equal(list.json.messages.length, 1);
    assert.equal(list.json.messages[0].text, "**oi** 😀");

    const image = await ask(server, {
      path: `/api/chat/image/${attachment.id}`,
      cookie,
    });
    assert.equal(image.status, 200);
    assert.equal(image.headers["content-type"], "image/png");
    assert.equal(image.headers["cache-control"], "no-store");
    assert.equal(image.buffer.equals(PNG), true);

    const bad = await ask(server, {
      method: "POST",
      path: "/api/chat/upload",
      cookie,
      raw: Buffer.from("<svg onload=alert(1)>"),
      headers: { "content-type": "image/svg+xml", "x-chat-filename": "x.svg" },
    });
    assert.equal(bad.status, 415);

    const admin = await login(server, "spartan", "senha-admin-123");
    const cleared = await ask(server, {
      method: "POST",
      path: "/api/admin/chat/clear",
      cookie: admin.cookie,
      body: "{}",
    });
    assert.equal(cleared.status, 200);
    const empty = await ask(server, { path: "/api/chat?after=0", cookie });
    assert.equal(empty.json.messages.length, 0);
    assert.notEqual(empty.json.epoch, list.json.epoch);
  } finally {
    server.close();
  }
});

test("frontend novo: HTML do chat/versão/lightbox e módulos/estáticos servidos", async () => {
  const server = await listen();
  try {
    const page = await ask(server, { path: "/" });
    assert.equal(page.status, 200);
    for (const marker of ["chat-modal", "chat-open", "version-pop", "image-lightbox", "m-set-clear-chats", "/vendor/marked.js"]) {
      assert.match(page.raw, new RegExp(marker));
    }
    for (const [target, type] of [
      ["/chat-ui.mjs", "text/javascript"],
      ["/chat-notify.mjs", "text/javascript"],
      ["/chat-time.mjs", "text/javascript"],
      ["/overlay-stack.mjs", "text/javascript"],
      ["/image-viewer.mjs", "text/javascript"],
      ["/spartan-taskbar.png", "image/png"],
      ["/vendor/marked.js", "text/javascript"],
      ["/vendor/purify.min.js", "text/javascript"],
      ["/vendor/turndown.js", "text/javascript"],
      ["/vendor/turndown-plugin-gfm.js", "text/javascript"],
    ]) {
      const res = await ask(server, { path: target });
      assert.equal(res.status, 200, target);
      assert.match(String(res.headers["content-type"] || ""), new RegExp(type));
    }
    const seen = new Set();
    async function checkImports(target) {
      if (seen.has(target)) return;
      seen.add(target);
      const res = await ask(server, { path: target });
      assert.equal(res.status, 200, target);
      assert.match(String(res.headers["content-type"] || ""), /text\/javascript/);
      for (const match of res.raw.matchAll(/\bfrom\s+["']\.\/([^"']+)["']/g)) {
        await checkImports(`/${match[1]}`);
      }
    }
    await checkImports("/app.js");
  } finally {
    server.close();
  }
});

test("versão: endpoint público sem link, aviso e download só para contas com senha", async () => {
  const server = await listen();
  try {
    const version = await ask(server, { path: "/api/version" });
    assert.equal(version.status, 200);
    assert.deepEqual(version.json, { version: "1.0.0" });

    const anonNotice = await ask(server, { path: "/api/version/notice" });
    assert.equal(anonNotice.status, 401);
    const anonAck = await ask(server, {
      method: "POST",
      path: "/api/version/ack",
      body: JSON.stringify({ version: "1.0.0" }),
    });
    assert.equal(anonAck.status, 401);
    const anonDownload = await ask(server, { path: "/download/SpartanLive.exe" });
    assert.equal(anonDownload.status, 401);

    const { cookie, json } = await login(server, "ana", "senha-boa-123");
    assert.equal(json.appUpdate.version, "1.0.0");
    assert.equal(json.appUpdate.show, true);
    assert.equal(json.canDownload, true);
    assert.equal(json.moderator, false);

    const me = await ask(server, { path: "/api/me", cookie });
    assert.equal(me.json.canDownload, true);
    assert.equal(me.json.moderator, false);

    const notice = await ask(server, { path: "/api/version/notice", cookie });
    assert.equal(notice.status, 200);
    assert.equal(notice.json.show, true);

    const ack = await ask(server, {
      method: "POST",
      path: "/api/version/ack",
      cookie,
      body: JSON.stringify({ version: "1.0.0" }),
    });
    assert.equal(ack.status, 200);

    const after = await ask(server, { path: "/api/version/notice", cookie });
    assert.equal(after.json.show, false);
    const again = await login(server, "ana", "senha-boa-123");
    assert.equal(again.json.appUpdate.show, false);

    const admin = await login(server, "spartan", "senha-admin-123");
    assert.equal(admin.json.appUpdate.version, "1.0.0");
    assert.equal(admin.json.appUpdate.show, true);
    assert.equal(admin.json.canDownload, true);
    const adminNotice = await ask(server, { path: "/api/version/notice", cookie: admin.cookie });
    assert.equal(adminNotice.status, 200);
    assert.equal(adminNotice.json.show, true);
    const adminAck = await ask(server, {
      method: "POST",
      path: "/api/version/ack",
      cookie: admin.cookie,
      body: JSON.stringify({ version: "1.0.0" }),
    });
    assert.equal(adminAck.status, 200);
    const adminAfter = await ask(server, { path: "/api/version/notice", cookie: admin.cookie });
    assert.equal(adminAfter.json.show, false);
  } finally {
    server.close();
  }
});
