import fs from "node:fs";
import path from "node:path";

export const PRINCIPAL_ID = "principal";
export const PRINCIPAL_SLUG = "";
export const ROOM_SLUG_RE = /^[a-z0-9_-]{2,32}$/;
export const ROOM_NAME_MAX = 48;
export const NICK_RE = /^[A-Za-z0-9_-]{1,32}$/;

// Nomes que nunca podem virar slug de sala: já são rotas do site/estáticas.
export const RESERVED_SLUGS = new Set([
  "api",
  "hls",
  "v",
  "p",
  "download",
  "gifs",
  "health",
  "principal",
  "index",
  "app",
  "style",
  "mobile",
]);

export function emptyRoomStore() {
  return {
    version: 1,
    rooms: [
      {
        id: PRINCIPAL_ID,
        slug: PRINCIPAL_SLUG,
        name: "Sala principal",
        createdAt: 0,
        archivedAt: 0,
      },
    ],
  };
}

export function cleanRoomName(raw, fallback = "Sala") {
  const text = String(raw || "").trim().replace(/\s+/g, " ");
  if (!text) return String(fallback || "Sala").slice(0, ROOM_NAME_MAX);
  return text.slice(0, ROOM_NAME_MAX);
}

export function normalizeSlug(raw) {
  return String(raw || "").trim().toLowerCase();
}

export function validRoomSlug(raw) {
  const slug = normalizeSlug(raw);
  return ROOM_SLUG_RE.test(slug) && !RESERVED_SLUGS.has(slug);
}

export function isPrincipal(room) {
  return Boolean(room && room.id === PRINCIPAL_ID && room.slug === PRINCIPAL_SLUG);
}

export function normalizedRoom(raw, now = Date.now(), used = new Set()) {
  if (!raw || typeof raw !== "object") return null;
  const slug = normalizeSlug(raw.slug);
  const id = normalizeSlug(raw.id);
  if (!slug) return null;
  if (!ROOM_SLUG_RE.test(slug) || RESERVED_SLUGS.has(slug)) return null;
  // Sala nomeada usa o slug como id estável. id diferente é só lixo antigo.
  if (id && id !== slug) return null;
  if (used.has(slug)) return null;
  used.add(slug);
  return {
    id: slug,
    slug,
    name: cleanRoomName(raw.name, slug),
    createdAt: Number(raw.createdAt) || now,
    archivedAt: Number(raw.archivedAt) || 0,
  };
}

export function normalizeRoomStore(raw, now = Date.now()) {
  const rooms = [];
  const used = new Set();
  const source = Array.isArray(raw?.rooms) ? raw.rooms : [];
  const principalRaw = source.find((room) => room && (room.id === PRINCIPAL_ID || room.slug === "" || room.slug === undefined));
  rooms.push({
    id: PRINCIPAL_ID,
    slug: PRINCIPAL_SLUG,
    name: cleanRoomName(principalRaw?.name, "Sala principal"),
    createdAt: Number(principalRaw?.createdAt) || 0,
    archivedAt: 0,
  });
  for (const item of source) {
    const room = normalizedRoom(item, now, used);
    if (room) rooms.push(room);
  }
  return { version: 1, rooms };
}

function quarantine(file) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backup = `${file}.corrupt-${stamp}`;
  try {
    fs.renameSync(file, backup);
    return backup;
  } catch {
    return "";
  }
}

export function saveRooms(file, store) {
  const clean = {
    version: 1,
    rooms: (store?.rooms || []).map((room) => ({ ...room })),
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(clean), { mode: 0o600 });
  fs.renameSync(temp, file);
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* volume sem permissão POSIX */
  }
  return { ...store, ...clean };
}

export function loadRooms(file, now = Date.now()) {
  let raw = null;
  let created = false;
  if (fs.existsSync(file)) {
    try {
      raw = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      const backup = quarantine(file);
      console.warn(`rooms.json invalido${backup ? ` (guardado em ${path.basename(backup)})` : ""}; recriando.`);
      raw = null;
    }
  }
  if (!raw || !Array.isArray(raw?.rooms)) {
    raw = emptyRoomStore();
    created = true;
  }
  const store = normalizeRoomStore(raw, now);
  if (created) saveRooms(file, store);
  return { store, created };
}

export function activeRooms(store) {
  return (store?.rooms || []).filter((room) => !room?.archivedAt);
}

export function findRoomById(store, id) {
  const wanted = String(id || "").trim().toLowerCase();
  if (!wanted) return null;
  return (store?.rooms || []).find((room) => room?.id === wanted) || null;
}

export function findRoomBySlug(store, slug) {
  const wanted = normalizeSlug(slug);
  return (store?.rooms || []).find((room) => room?.slug === wanted) || null;
}

export function findActiveRoomBySlug(store, slug) {
  const room = findRoomBySlug(store, slug);
  return room && !room.archivedAt ? room : null;
}

export function findActiveRoomById(store, id) {
  const room = findRoomById(store, id);
  return room && !room.archivedAt ? room : null;
}

export function roomUrl(room) {
  return room && room.slug ? `/${room.slug}` : "/";
}

export function roomPrefix(room) {
  return room?.slug || "";
}

export function streamPath(room, nick) {
  return room?.slug ? `${room.slug}/${nick}` : String(nick || "");
}

export function publicRoom(room) {
  if (!room) return null;
  return {
    id: room.id,
    slug: room.slug,
    name: room.name,
    url: roomUrl(room),
  };
}

export function safeStreamPath(raw) {
  const text = String(raw || "");
  if (!text || text.includes("..")) return false;
  const pieces = text.split("/");
  if (pieces.length < 1 || pieces.length > 2) return false;
  return pieces.every((piece) => NICK_RE.test(piece));
}

export function encodeStreamPath(raw) {
  return String(raw || "").split("/").map((piece) => encodeURIComponent(piece)).join("/");
}

/**
 * Caminho do MediaMTX -> sala + apelido.
 * 1 segmento = sala principal; 2 = slug de sala ativa + apelido.
 */
export function splitStreamPath(raw, store, { activeOnly = true } = {}) {
  let text = String(raw || "").trim();
  while (text.startsWith("/")) text = text.slice(1);
  while (text.endsWith("/")) text = text.slice(0, -1);
  if (!text || text.includes("..")) return null;
  const pieces = text.split("/");
  if (pieces.length === 1) {
    if (!NICK_RE.test(pieces[0])) return null;
    const room = findRoomById(store, PRINCIPAL_ID);
    if (!room || (activeOnly && room.archivedAt)) return null;
    return { room, nick: pieces[0], fullPath: pieces[0] };
  }
  if (pieces.length !== 2) return null;
  if (!NICK_RE.test(pieces[0]) || !NICK_RE.test(pieces[1])) return null;
  const room = activeOnly ? findActiveRoomBySlug(store, pieces[0]) : findRoomBySlug(store, pieces[0]);
  if (!room || !room.slug) return null;
  return { room, nick: pieces[1], fullPath: `${room.slug}/${pieces[1]}` };
}
