import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "spartan-chat-test-"));
process.env.CHAT_TMP_DIR = tempDir;
process.env.CHAT_TTL_HOURS = "6";
process.env.CHAT_MAX_IMAGES = "3";
process.env.CHAT_MAX_IMAGE_MB = "15";

const chat = await import("./chat.mjs");

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(32, 1),
]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 2)]);

test.beforeEach(() => {
  chat.clearAll();
});

test.after(() => {
  chat.clearAll();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test("mensagem expira individualmente após o TTL de 6h e imagens somem junto", async () => {
  const ttl = chat.CHAT_CONFIG.ttlMs;
  assert.equal(ttl, 6 * 60 * 60 * 1000);
  const upload = await chat.addUpload({ roomId: "principal", ownerKey: "u:ana", bytes: PNG, filename: "foto.png", now: 1_000 });
  const oldMessage = chat.createMessage({
    roomId: "principal",
    ownerKey: "u:ana",
    author: { name: "ana", kind: "user" },
    text: "antiga",
    attachmentIds: [upload.id],
    now: 2_000,
  });
  const newMessage = chat.createMessage({
    roomId: "principal",
    ownerKey: "u:ana",
    author: { name: "ana", kind: "user" },
    text: "nova",
    now: 3_000,
  });
  assert.equal(chat.listMessages("principal", { now: 2_000 }).messages.length, 2);
  const before = chat.getAttachment(upload.id, { roomId: "principal", now: 2_000 });
  assert.ok(before && fs.existsSync(before.path));
  assert.equal(chat.listMessages("principal", { now: 2_000 + ttl }).messages.length, 1);
  assert.equal(chat.listMessages("principal", { now: 2_000 + ttl }).messages[0].id, newMessage.id);
  assert.equal(chat.getAttachment(upload.id, { roomId: "principal", now: 2_000 + ttl }), null);
  assert.equal(fs.existsSync(before.path), false);
  assert.equal(chat.listMessages("principal", { now: 3_000 + ttl - 1 }).messages.length, 1);
  assert.equal(chat.listMessages("principal", { now: 3_000 + ttl }).messages.length, 0);
});

test("chat é isolado por sala e só entrega anexo para a sala certa", async () => {
  const upload = await chat.addUpload({ roomId: "rpg", ownerKey: "g:g1", bytes: JPEG, filename: "mapa.jpg", now: 10 });
  const message = chat.createMessage({
    roomId: "rpg",
    ownerKey: "g:g1",
    author: { name: "ana", kind: "guest" },
    text: "**oi**",
    attachmentIds: [upload.id],
    now: 20,
  });
  assert.equal(chat.listMessages("principal", { now: 20 }).messages.length, 0);
  assert.equal(chat.listMessages("rpg", { now: 20 }).messages[0].id, message.id);
  assert.equal(chat.getAttachment(upload.id, { roomId: "principal", now: 20 }), null);
  assert.ok(chat.getAttachment(upload.id, { roomId: "rpg", now: 20 }));
});

test("limites: texto 5000, no máximo 3 imagens, magic bytes e anexo de outra sessão", async () => {
  assert.throws(() => chat.createMessage({
    roomId: "principal",
    ownerKey: "u:ana",
    author: { name: "ana", kind: "user" },
    text: "x".repeat(5001),
    now: 1,
  }), /5000/);
  assert.equal(chat.createMessage({
    roomId: "principal",
    ownerKey: "u:ana",
    author: { name: "ana", kind: "user" },
    text: "x".repeat(5000),
    now: 1,
  }).text.length, 5000);
  await assert.rejects(
    () => chat.addUpload({ roomId: "principal", ownerKey: "u:ana", bytes: Buffer.from("not an image at all"), filename: "x.svg", now: 1 }),
    /jpeg, png, webp ou gif/,
  );
  const uploads = [];
  for (let i = 0; i < 4; i += 1) {
    uploads.push(await chat.addUpload({ roomId: "principal", ownerKey: "u:ana", bytes: PNG, filename: `f${i}.png`, now: 1 }));
  }
  assert.throws(() => chat.createMessage({
    roomId: "principal",
    ownerKey: "u:ana",
    author: { name: "ana", kind: "user" },
    text: "",
    attachmentIds: uploads.map((item) => item.id),
    now: 2,
  }), /no maximo 3/);
  assert.throws(() => chat.createMessage({
    roomId: "principal",
    ownerKey: "u:beto",
    author: { name: "beto", kind: "user" },
    text: "",
    attachmentIds: [uploads[0].id],
    now: 2,
  }), /anexo expirado/);
});

test("clearAll muda epoch e apaga mensagens e arquivos", async () => {
  const upload = await chat.addUpload({ roomId: "principal", ownerKey: "u:ana", bytes: PNG, filename: "a.png", now: 1 });
  chat.createMessage({ roomId: "principal", ownerKey: "u:ana", author: { name: "ana", kind: "user" }, text: "oi", attachmentIds: [upload.id], now: 2 });
  const before = chat.listMessages("principal", { now: 2 });
  const file = chat.getAttachment(upload.id, { roomId: "principal", now: 2 });
  assert.equal(before.messages.length, 1);
  chat.clearAll();
  const after = chat.listMessages("principal", { now: 3 });
  assert.notEqual(after.epoch, before.epoch);
  assert.equal(after.messages.length, 0);
  assert.equal(fs.existsSync(file.path), false);
});
