import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function envNumber(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export const CHAT_CONFIG = {
  ttlMs: Math.round(envNumber("CHAT_TTL_HOURS", 6) * 60 * 60 * 1000),
  maxChars: Math.floor(envNumber("CHAT_MAX_CHARS", 5000)),
  maxImages: Math.floor(envNumber("CHAT_MAX_IMAGES", 3)),
  maxImageBytes: Math.floor(envNumber("CHAT_MAX_IMAGE_MB", 15) * 1024 * 1024),
  maxMessagesPerRoom: Math.floor(envNumber("CHAT_MAX_MESSAGES", 1000)),
  maxRoomBytes: Math.floor(envNumber("CHAT_MAX_ROOM_MB", 300) * 1024 * 1024),
  uploadTtlMs: Math.round(envNumber("CHAT_UPLOAD_TTL_MINUTES", 15) * 60 * 1000),
  tempDir: process.env.CHAT_TMP_DIR || path.join(os.tmpdir(), "spartan-live-chat"),
};

let epoch = crypto.randomBytes(6).toString("hex");
let nextMessageId = 1;
const rooms = new Map();
const pending = new Map();
const attachments = new Map();

function publicError(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function ensureDir() {
  fs.mkdirSync(CHAT_CONFIG.tempDir, { recursive: true, mode: 0o700 });
}

function removeFile(filePath) {
  try { fs.rmSync(filePath, { force: true }); } catch { /* já sumiu */ }
}

function detectImage(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mime: "image/jpeg", ext: "jpg" };
  }
  if (
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    return { mime: "image/png", ext: "png" };
  }
  if (bytes.subarray(0, 6).toString("ascii") === "GIF87a" || bytes.subarray(0, 6).toString("ascii") === "GIF89a") {
    return { mime: "image/gif", ext: "gif" };
  }
  if (bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") {
    return { mime: "image/webp", ext: "webp" };
  }
  return null;
}

function cleanFilename(name, ext) {
  const base = path.basename(String(name || "")).replace(/[^\w.\- ()]/g, "_").trim().slice(0, 80);
  if (base && base.includes(".")) return base;
  return `imagem-${Date.now()}.${ext}`;
}

function messageBytes(message) {
  return message.attachments.reduce((sum, item) => sum + (Number(item.size) || 0), 0);
}

function removeMessage(roomId, message) {
  for (const item of message.attachments) {
    const meta = attachments.get(item.id);
    if (meta) {
      removeFile(meta.path);
      attachments.delete(item.id);
    }
  }
  const list = rooms.get(roomId);
  if (!list) return;
  const left = list.filter((entry) => entry.id !== message.id);
  if (left.length) rooms.set(roomId, left);
  else rooms.delete(roomId);
}

function cleanupExpired(now = Date.now()) {
  for (const [roomId, list] of [...rooms]) {
    for (const message of [...list]) {
      if (message.expiresAt <= now) removeMessage(roomId, message);
    }
  }
  for (const [id, upload] of [...pending]) {
    if (upload.expiresAt <= now) {
      removeFile(upload.path);
      pending.delete(id);
    }
  }
}

export function publicMessage(message) {
  return {
    id: message.id,
    roomId: message.roomId,
    author: message.author,
    text: message.text,
    attachments: message.attachments.map((item) => ({
      id: item.id,
      mime: item.mime,
      name: item.name,
      size: item.size,
    })),
    createdAt: message.createdAt,
    expiresAt: message.expiresAt,
  };
}

export function chatInfo() {
  return {
    ttlMs: CHAT_CONFIG.ttlMs,
    maxChars: CHAT_CONFIG.maxChars,
    maxImages: CHAT_CONFIG.maxImages,
    maxImageBytes: CHAT_CONFIG.maxImageBytes,
  };
}

export async function addUpload({ roomId, ownerKey, bytes, filename, now = Date.now() }) {
  cleanupExpired(now);
  if (!roomId || !ownerKey) throw publicError("sessao invalida", 401);
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) throw publicError("imagem vazia", 400);
  if (bytes.length > CHAT_CONFIG.maxImageBytes) throw publicError("imagem grande demais", 413);
  const type = detectImage(bytes);
  if (!type) throw publicError("use apenas jpeg, png, webp ou gif", 415);
  if (pending.size >= 100) throw publicError("muitas imagens pendentes", 429);
  ensureDir();
  const id = crypto.randomBytes(18).toString("base64url");
  const name = cleanFilename(filename, type.ext);
  const filePath = path.join(CHAT_CONFIG.tempDir, `${id}.${type.ext}`);
  await fs.promises.writeFile(filePath, bytes, { mode: 0o600 });
  pending.set(id, {
    id,
    roomId,
    ownerKey,
    mime: type.mime,
    ext: type.ext,
    name,
    size: bytes.length,
    path: filePath,
    at: now,
    expiresAt: now + CHAT_CONFIG.uploadTtlMs,
  });
  return { id, mime: type.mime, name, size: bytes.length };
}

export function createMessage({ roomId, ownerKey, author, text, attachmentIds = [], now = Date.now() }) {
  cleanupExpired(now);
  if (!roomId || !ownerKey) throw publicError("sessao invalida", 401);
  let body = String(text ?? "").replace(/\r\n?/g, "\n").replace(/\0/g, "");
  if (Array.from(body).length > CHAT_CONFIG.maxChars) {
    throw publicError(`mensagem passa de ${CHAT_CONFIG.maxChars} caracteres`, 400);
  }
  const ids = [...new Set((Array.isArray(attachmentIds) ? attachmentIds : []).map(String))];
  if (ids.length > CHAT_CONFIG.maxImages) {
    throw publicError(`no maximo ${CHAT_CONFIG.maxImages} imagens por mensagem`, 400);
  }
  if (!body.trim() && ids.length === 0) throw publicError("mensagem vazia", 400);
  const uploads = [];
  for (const id of ids) {
    const upload = pending.get(id);
    if (!upload || upload.expiresAt <= now || upload.roomId !== roomId || upload.ownerKey !== ownerKey) {
      throw publicError("anexo expirado ou invalido", 400);
    }
    uploads.push(upload);
  }
  const list = rooms.get(roomId) || [];
  const roomBytes = list.reduce((sum, item) => sum + messageBytes(item), 0);
  const incomingBytes = uploads.reduce((sum, item) => sum + item.size, 0);
  if (list.length + 1 > CHAT_CONFIG.maxMessagesPerRoom) {
    throw publicError("chat desta sala atingiu o limite de mensagens", 429);
  }
  if (roomBytes + incomingBytes > CHAT_CONFIG.maxRoomBytes) {
    throw publicError("chat desta sala atingiu o limite de imagens", 429);
  }
  const expiresAt = now + CHAT_CONFIG.ttlMs;
  const message = {
    id: nextMessageId++,
    roomId,
    author: {
      name: String(author?.name || "").slice(0, 40),
      kind: author?.kind === "guest" ? "guest" : "user",
    },
    text: body,
    attachments: [],
    createdAt: now,
    expiresAt,
  };
  for (const upload of uploads) {
    pending.delete(upload.id);
    attachments.set(upload.id, {
      ...upload,
      messageId: message.id,
      expiresAt,
    });
    message.attachments.push({
      id: upload.id,
      mime: upload.mime,
      name: upload.name,
      size: upload.size,
    });
  }
  if (!rooms.has(roomId)) rooms.set(roomId, []);
  rooms.get(roomId).push(message);
  return publicMessage(message);
}

export function listMessages(roomId, { after = 0, now = Date.now() } = {}) {
  cleanupExpired(now);
  const floor = Number.isFinite(Number(after)) ? Math.max(0, Math.floor(Number(after))) : 0;
  const list = rooms.get(roomId) || [];
  return {
    epoch,
    messages: list.filter((message) => message.id > floor).map(publicMessage),
    ...chatInfo(),
  };
}

export function getAttachment(id, { roomId, now = Date.now() } = {}) {
  cleanupExpired(now);
  const meta = attachments.get(String(id || ""));
  if (!meta || meta.roomId !== roomId || meta.expiresAt <= now) return null;
  if (!fs.existsSync(meta.path)) return null;
  return meta;
}

export function clearAll(now = Date.now()) {
  for (const list of rooms.values()) {
    for (const message of list) {
      for (const item of message.attachments) {
        const meta = attachments.get(item.id);
        if (meta) removeFile(meta.path);
      }
    }
  }
  for (const upload of pending.values()) removeFile(upload.path);
  rooms.clear();
  pending.clear();
  attachments.clear();
  try { fs.rmSync(CHAT_CONFIG.tempDir, { recursive: true, force: true }); } catch { /* sem pasta */ }
  epoch = crypto.randomBytes(6).toString("hex");
  nextMessageId = 1;
  cleanupExpired(now);
}

export function clearRooms(roomIds, now = Date.now()) {
  const wanted = new Set((Array.isArray(roomIds) ? roomIds : []).map(String));
  for (const roomId of wanted) {
    const list = rooms.get(roomId) || [];
    for (const message of list) {
      for (const item of message.attachments || []) {
        const meta = attachments.get(item.id);
        if (meta) {
          removeFile(meta.path);
          attachments.delete(item.id);
        }
      }
    }
    for (const [id, upload] of [...pending.entries()]) {
      if (upload.roomId !== roomId) continue;
      removeFile(upload.path);
      pending.delete(id);
    }
    rooms.delete(roomId);
  }
  if (wanted.size > 0) epoch = crypto.randomBytes(6).toString("hex");
  cleanupExpired(now);
}

export function sweep(now = Date.now()) {
  cleanupExpired(now);
}
