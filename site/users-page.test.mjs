import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "spartan-users-page-"));
process.env.VIEWER_USER = "spartan";
process.env.SESSION_SECRET = "teste-sessao";
process.env.DATA_DIR = dataDir;

const { ROLE_ADMIN, createUser, emptyStore, saveUsers, setUserPassword } = await import("./users.mjs");
const store = emptyStore();
createUser(store, "spartan", { role: ROLE_ADMIN, now: 1 });
setUserPassword(store, "spartan", "senha-admin-123", 2);
saveUsers(path.join(dataDir, "users.json"), store);

const { onRequest } = await import("./server.mjs");

function listen() {
  const server = http.createServer(onRequest);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function get(server, target) {
  const { port } = server.address();
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, method: "GET", path: target }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({
        status: res.statusCode,
        type: String(res.headers["content-type"] || ""),
        body: Buffer.concat(chunks).toString("utf8"),
      }));
    });
    req.on("error", reject);
    req.end();
  });
}

test("a página do site entrega o diálogo de contas e o módulo users-ui.mjs", async () => {
  const server = await listen();
  try {
    const page = await get(server, "/");
    assert.equal(page.status, 200);
    for (const id of ["users-pop", "users-list", "users-create", "users-name", "users-link-url", "m-set-people", "m-set-users", "obs-pop", "obs-room", "obs-presets", "obs-reveal", "obs-expiry-preset", "obs-guide", "obs-admin", "obs-admin-list", "m-set-obs", "defaults-pop", "m-set-defaults", "m-set-gifs", "m-set-theater-auto", "m-set-viewer-counts", "m-set-restore-prefs", "confirm-pop", "confirm-ok", "confirm-cancel"]) {
      assert.match(page.body, new RegExp(`id="${id}"`), `#${id} precisa existir na index.html`);
    }
    assert.match(page.body, /github\.com\/wilbresley\/spartan-live\/blob\/main\/docs\/tecnico\.md#obs-studio/);

    const module = await get(server, "/users-ui.mjs");
    assert.equal(module.status, 200, "sem o módulo o app.js não carrega no navegador");
    assert.match(module.type, /javascript/);
    assert.match(module.body, /export function deleteBlocked/);

    const app = await get(server, "/app.js");
    assert.equal(app.status, 200);
    assert.match(app.body, /from "\.\/users-ui\.mjs"/);
    assert.match(app.body, /openObs/);
    assert.match(app.body, /\/api\/obs\/key/);
    assert.match(app.body, /\/api\/obs\/reveal/);
    assert.match(app.body, /\/api\/admin\/settings/);
    assert.match(app.body, /openDefaults/);
    assert.match(app.body, /flashCopyButton/);
    assert.match(app.body, /loadSiteSettings/);
    assert.match(app.body, /grid-order\.mjs/);
    assert.match(app.body, /beginGridDrag/);
    assert.match(app.body, /Você \(transmitindo\)/);
    assert.match(app.body, /Só você está ao vivo/);
    assert.match(app.body, /askConfirm/);
    assert.match(app.body, /openAdminObs/);
    assert.match(app.body, /\/api\/admin\/obs\/revoke-all/);
    assert.equal(/(?<![A-Za-z])confirm\(/.test(app.body), false, "sem window.confirm nativo");
    const gridOrder = await get(server, "/grid-order.mjs");
    assert.equal(gridOrder.status, 200);
    assert.match(gridOrder.type, /javascript/);
  } finally {
    server.close();
  }
});
