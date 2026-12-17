import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  MAX_OBS_SESSIONS,
  MAX_OBS_SESSIONS_BYTES,
  loadObsSessions,
  normalizeObsSessions,
  saveObsSessions,
} from "./obs-sessions.mjs";

function tempFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spartan-obs-sessions-"));
  return { dir, file: path.join(dir, "obs-sessions.json") };
}

test("obs-sessions: salva, carrega e descarta entradas inválidas", () => {
  const { file } = tempFile();
  const map = new Map([
    ["ana", { user: "ana", expAt: 5_000 }],
    ["rpg/beto", { user: "beto", expAt: 9_000 }],
    ["../fora", { user: "carla", expAt: 9_000 }],
    ["ruim", { user: "ana", expAt: 0 }],
  ]);
  assert.equal(saveObsSessions(file, map), true);
  const raw = fs.readFileSync(file, "utf8");
  assert.equal(raw.includes("chave"), false);
  assert.equal(raw.includes("token"), false);
  const loaded = loadObsSessions(file);
  assert.equal(loaded.corrupt, false);
  assert.deepEqual([...loaded.store.entries()].sort(), [
    ["ana", { user: "ana", expAt: 5_000 }],
    ["rpg/beto", { user: "beto", expAt: 9_000 }],
  ]);
});

test("obs-sessions: arquivo corrompido vira um único .corrupt e volta vazio", () => {
  const { dir, file } = tempFile();
  fs.writeFileSync(file, "{quebrado");
  const first = loadObsSessions(file);
  assert.equal(first.corrupt, true);
  assert.equal(first.store.size, 0);
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.existsSync(`${file}.corrupt`), true);

  // Segunda leitura não cria outro corrupt nem cresce a pasta.
  fs.writeFileSync(file, "outro lixo");
  const second = loadObsSessions(file);
  assert.equal(second.corrupt, true);
  const corrupts = fs.readdirSync(dir).filter((name) => name.includes(".corrupt"));
  assert.deepEqual(corrupts, ["obs-sessions.json.corrupt"]);
});

test("obs-sessions: arquivo gigante é descartado e não é lido como JSON", () => {
  const { file } = tempFile();
  fs.writeFileSync(file, "x".repeat(MAX_OBS_SESSIONS_BYTES + 10));
  const loaded = loadObsSessions(file);
  assert.equal(loaded.corrupt, true);
  assert.equal(loaded.store.size, 0);
  assert.equal(fs.existsSync(file), false);
});

test("obs-sessions: limite de entradas e normalização de objeto/Map", () => {
  const map = new Map();
  for (let i = 0; i < MAX_OBS_SESSIONS + 25; i += 1) {
    map.set(`conta${i}`, { user: `conta${i}`, expAt: 1_000 + i });
  }
  const normalized = normalizeObsSessions(map);
  assert.equal(normalized.size, MAX_OBS_SESSIONS);
  const fromObject = normalizeObsSessions({
    version: 1,
    sessions: { ana: { user: "ANA", expAt: 123.9 }, ruim: { user: "x", expAt: 1 } },
  });
  assert.deepEqual([...fromObject.entries()], [["ana", { user: "ana", expAt: 124 }]]);
});
