import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import {
  FIRST_ACCESS_PAGE,
  ROLE_ADMIN,
  ROLE_USER,
  checkPassword,
  createUser,
  deleteUser,
  findFirstAccess,
  findUser,
  findUserByObsKey,
  firstAccessPath,
  loadUsers,
  normalizeUserName,
  publicUser,
  publishAllowedAsync as userCanPublish,
  redeemFirstAccess,
  resetUserPassword,
  revealUserObsKey,
  revokeUserObsKey,
  sanitizeRoomIds,
  OBS_KEY_DEFAULT_TTL_MS,
  OBS_KEY_MAX_TTL_MS,
  OBS_KEY_MIN_TTL_MS,
  saveUsers,
  setUserModerator,
  setUserObsKey,
  setUserPassword,
  setUserRooms,
  userInRoom,
  userStamp,
  verifyUserLoginAsync,
} from "./users.mjs";
import {
  PRINCIPAL_ID,
  PRINCIPAL_SLUG,
  activeRooms,
  cleanRoomName,
  encodeStreamPath,
  findActiveRoomById,
  findActiveRoomBySlug,
  findRoomById,
  findRoomBySlug,
  loadRooms,
  normalizeSlug,
  publicRoom,
  roomUrl,
  safeStreamPath,
  saveRooms,
  splitStreamPath,
  streamPath,
  validRoomSlug,
} from "./rooms.mjs";
import { countViewers, dropViewer, listRoster, touchRoster, touchViewer, SAD_GIFS } from "./public/theater.mjs";
import { cleanNick } from "./public/nick-tag.mjs";
import { renderFirstAccessPage } from "./public/first-access.mjs";
import { SETTING_KEYS, loadSettings, saveSettings } from "./settings.mjs";
import { loadObsSessions, saveObsSessions } from "./obs-sessions.mjs";
import { createFailureLimiter, createTokenBucketLimiter } from "./rate-limit.mjs";
import {
  CHAT_CONFIG,
  addUpload as addChatUpload,
  clearAll as clearChatAll,
  clearRooms as clearChatRooms,
  createMessage as createChatMessage,
  getAttachment as getChatAttachment,
  listMessages as listChatMessages,
  sweep as sweepChat,
} from "./chat.mjs";
import {
  ACCESS_OWNER,
  ACCESS_PERM,
  ACCESS_TEMP,
  createGuest,
  createPermanentGuest,
  detectGuestKind,
  ensureRoomInvites,
  findGuestInvite,
  guestEndMessage,
  normalizeGuestStore,
  roomInvites,
  syncPrincipalAliases,
  PERMANENT_SESSION_MS,
} from "./public/guest-link.mjs";

const PORT = Number(process.env.PORT || 8080);
const VERSION_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "VERSION");
function loadAppVersion() {
  for (const candidate of [
    process.env.APP_VERSION,
    VERSION_FILE,
    path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "site", "VERSION"),
  ]) {
    if (!candidate) continue;
    try {
      const value = candidate === process.env.APP_VERSION ? candidate : fs.readFileSync(candidate, "utf8");
      const version = String(value || "").trim();
      if (/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) return version;
    } catch { /* tenta o próximo */ }
  }
  return "0.0.0";
}
const APP_VERSION = loadAppVersion();
const VIEWER_USER = process.env.VIEWER_USER || "";
const SESSION_SECRET = process.env.SESSION_SECRET || "";
const MTX_API_URL = (process.env.MTX_API_URL || "http://spartan-live-motor:9997").replace(/\/$/, "");
const MTX_HLS_URL = (process.env.MTX_HLS_URL || "http://spartan-live-motor:8888").replace(/\/$/, "");
const MTX_USER = process.env.MTX_USER || "";
const MTX_PASSWORD = process.env.MTX_PASSWORD || "";
// Segredo que o motor manda no authHTTPAddress. Sem ele, /api/mtx-auth responde 503.
const MTX_AUTH_SECRET = process.env.MTX_AUTH_SECRET || "";

const COOKIE = "spartan_live";
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "public");
const DOWNLOAD_DIR = process.env.DOWNLOAD_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), "download");
const DOWNLOAD_FILE = "SpartanLive.exe";
const CSP_BASE = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");
const GUARD = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "content-security-policy": CSP_BASE,
};

function guardWithNonce(nonce) {
  return {
    ...GUARD,
    "content-security-policy": CSP_BASE.replace(
      "script-src 'self'",
      `script-src 'self' 'nonce-${nonce}'`,
    ),
  };
}
const DATA_DIR = process.env.DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), "data");
const PASSWORD_FILE = path.join(DATA_DIR, "password.json");
const USERS_FILE = path.join(DATA_DIR, "users.json");
const ROOMS_FILE = path.join(DATA_DIR, "rooms.json");
const ADMIN_FILE = path.join(DATA_DIR, "admin-inicial.txt");
const GUEST_FILE = path.join(DATA_DIR, "guest.json");
const SETTINGS_FILE = path.join(DATA_DIR, "settings.json");
const OBS_SESSIONS_FILE = path.join(DATA_DIR, "obs-sessions.json");
const THUMB_DIR = path.join(DATA_DIR, "thumbs");
const THUMB_MAX = 1_500_000;

function ensureDataDir() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.chmodSync(DATA_DIR, 0o700);
  } catch {
    /* volume sem permissão POSIX: mantém como está */
  }
}
const thumbMiss = new Map();
const stoppedUntil = new Map();
const switchingUntil = new Map();
const viewersByStream = new Map();
const guestsByStream = new Map();
const permanentGuestsByStream = new Map();
const rosterByStream = new Map();
const shareByStream = new Map();
let obsSessions = new Map();
let obsSessionsLoaded = false;
// users.json é lido em quase todo pedido (sessão, publish, admin). Igual ao guest.json:
// guarda o último conteúdo e só relê quando o arquivo muda.
let usersCache = { key: "", store: null };
let roomsCache = { key: "", store: null };
let settingsCache = { key: "", store: null };

function envNumber(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

const loginIpLimiter = createFailureLimiter({ limit: 8, windowMs: 5 * 60_000, blockMs: 5 * 60_000 });
const loginAccountLimiter = createFailureLimiter({ limit: 20, windowMs: 15 * 60_000, blockMs: 15 * 60_000 });
const passwordIpLimiter = createFailureLimiter({ limit: 8, windowMs: 5 * 60_000, blockMs: 5 * 60_000 });
const firstAccessIpLimiter = createFailureLimiter({ limit: 8, windowMs: 5 * 60_000, blockMs: 5 * 60_000 });
const publisherIpLimiter = createFailureLimiter({ limit: 8, windowMs: 5 * 60_000, blockMs: 5 * 60_000 });
const mtxPublishLimiter = createFailureLimiter({ limit: 20, windowMs: 60_000, blockMs: 60_000 });
const abuseLimiter = createTokenBucketLimiter({
  capacity: envNumber("ABUSE_BURST", 120),
  refillPerSecond: envNumber("ABUSE_RATE_PER_SECOND", 2),
});
const hlsSessionLimiter = createTokenBucketLimiter({
  capacity: envNumber("HLS_BURST", 240),
  refillPerSecond: envNumber("HLS_RATE_PER_SECOND", 60),
});
const hlsIpLimiter = createTokenBucketLimiter({
  capacity: envNumber("HLS_IP_BURST", 600),
  refillPerSecond: envNumber("HLS_IP_RATE_PER_SECOND", 120),
});
const HLS_MAX_CONCURRENT = Math.floor(envNumber("HLS_MAX_CONCURRENT", 48));
const hlsActive = new Map();
const chatSendLimiter = createTokenBucketLimiter({
  capacity: envNumber("CHAT_SEND_BURST", 10),
  refillPerSecond: envNumber("CHAT_SEND_RATE_PER_SECOND", 0.5),
});
const chatUploadLimiter = createTokenBucketLimiter({
  capacity: envNumber("CHAT_UPLOAD_BURST", 6),
  refillPerSecond: envNumber("CHAT_UPLOAD_RATE_PER_SECOND", 0.2),
});
const chatPollLimiter = createTokenBucketLimiter({
  capacity: envNumber("CHAT_POLL_BURST", 180),
  refillPerSecond: envNumber("CHAT_POLL_RATE_PER_SECOND", 3),
});

function adminName() {
  return VIEWER_USER || "spartan";
}

function usersFileKey() {
  try {
    const stat = fs.statSync(USERS_FILE);
    return stat.mtimeMs + ":" + stat.size;
  } catch {
    return "";
  }
}

function readUsersStore() {
  const key = usersFileKey();
  if (key && usersCache.key === key && usersCache.store) return usersCache.store;
  const loaded = loadUsers(USERS_FILE, { adminUser: adminName(), legacyFile: PASSWORD_FILE });
  if (loaded.initialPassword) {
    // Só acontece na primeira subida de uma instalação nova. A senha fica apenas
    // no arquivo 0600 do volume, nunca no log do container.
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(ADMIN_FILE, loaded.initialPassword + "\n", { mode: 0o600 });
      console.warn("Admin " + adminName() + " criado. Senha inicial em " + ADMIN_FILE + ". Troque no primeiro acesso.");
    } catch {
      console.warn("Admin " + adminName() + " criado, mas não foi possível gravar " + ADMIN_FILE + ".");
    }
  } else {
    const admin = findUser(loaded.store, adminName());
    if (admin?.hash && !admin.mustChange) {
      try { fs.rmSync(ADMIN_FILE, { force: true }); } catch { /* sem arquivo ou sem permissão */ }
    }
  }
  usersCache = { key: usersFileKey(), store: loaded.store };
  return loaded.store;
}

function writeUsersStore(store) {
  saveUsers(USERS_FILE, store);
  usersCache = { key: usersFileKey(), store };
  return store;
}

// Relê o users.json do disco (testes e edição feita por fora, como o admin-reset.sh).
export function reloadUsers() {
  usersCache = { key: "", store: null };
  return readUsersStore();
}

function roomsFileKey() {
  try {
    const stat = fs.statSync(ROOMS_FILE);
    return stat.mtimeMs + ":" + stat.size;
  } catch {
    return "";
  }
}

function readRoomsStore() {
  const key = roomsFileKey();
  if (key && roomsCache.key === key && roomsCache.store) return roomsCache.store;
  const loaded = loadRooms(ROOMS_FILE);
  if (loaded.created) console.warn("rooms.json criado com a sala principal.");
  roomsCache = { key: roomsFileKey(), store: loaded.store };
  return loaded.store;
}

function writeRoomsStore(store) {
  saveRooms(ROOMS_FILE, store);
  roomsCache = { key: roomsFileKey(), store };
  return store;
}

function settingsFileKey() {
  try {
    const stat = fs.statSync(SETTINGS_FILE);
    return stat.mtimeMs + ":" + stat.size;
  } catch {
    return "";
  }
}

function readSettingsStore() {
  const key = settingsFileKey();
  if (key && settingsCache.key === key && settingsCache.store) return settingsCache.store;
  const loaded = loadSettings(SETTINGS_FILE);
  if (loaded.created) console.warn("settings.json ausente ou inválido: usando padrões.");
  settingsCache = { key: settingsFileKey(), store: loaded.store };
  return loaded.store;
}

function writeSettingsStore(store) {
  const clean = saveSettings(SETTINGS_FILE, store);
  settingsCache = { key: settingsFileKey(), store: clean };
  return clean;
}

async function handleAdminObs(req, res, pathname) {
  const session = requireAdmin(req, res);
  if (!session) return;
  const store = readUsersStore();
  if (pathname === "/api/admin/obs" && req.method === "GET") {
    let liveNames = new Set();
    try {
      liveNames = new Set((await listAllStreams()).map((stream) => stream.name));
    } catch {
      /* motor fora: mostra as chaves sem o indicador de live */
    }
    const now = Date.now();
    const keys = store.users
      .filter((user) => user.obs?.hash)
      .map((user) => {
        const expAt = Number(user.obs?.expAt) || 0;
        return {
          user: user.user,
          role: user.role,
          keyAt: Number(user.obs?.at) || 0,
          expAt,
          expired: expAt > 0 && now >= expAt,
          permanent: expAt === 0,
          live: liveNames.has(user.user),
        };
      })
      .sort((a, b) => a.user.localeCompare(b.user, "pt-BR"));
    sendJson(res, 200, { keys });
    return;
  }
  if (req.method !== "POST") {
    sendJson(res, 405, { error: "metodo invalido" });
    return;
  }
  const body = await readJson(req);
  if (pathname === "/api/admin/obs/revoke") {
    const name = normalizeUserName(body.user || "");
    if (!name) {
      sendJson(res, 400, { error: "Conta inválida." });
      return;
    }
    const revoked = revokeUserObsKey(store, name);
    if (revoked.error) {
      sendJson(res, revoked.status || 400, { error: revoked.error });
      return;
    }
    writeUsersStore(store);
    await kickAccountLives(name);
    sendJson(res, 200, { ok: true, user: name });
    return;
  }
  if (pathname === "/api/admin/obs/revoke-all") {
    const affected = store.users.filter((user) => user.obs?.hash).map((user) => user.user);
    for (const name of affected) revokeUserObsKey(store, name);
    if (affected.length) writeUsersStore(store);
    for (const name of affected) await kickAccountLives(name);
    sendJson(res, 200, { ok: true, revoked: affected.length });
    return;
  }
  sendJson(res, 404, { error: "nao encontrado" });
}

async function handleAdminSettings(req, res) {
  const session = requireAdmin(req, res);
  if (!session) return;
  if (req.method === "GET") {
    sendJson(res, 200, readSettingsStore());
    return;
  }
  if (req.method !== "POST") {
    sendJson(res, 405, { error: "metodo invalido" });
    return;
  }
  const body = await readJson(req);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    sendJson(res, 400, { error: "Configuração inválida." });
    return;
  }
  const unknown = Object.keys(body).filter((key) => !SETTING_KEYS.includes(key));
  if (unknown.length) {
    sendJson(res, 400, { error: "Configuração desconhecida." });
    return;
  }
  const next = { ...readSettingsStore() };
  for (const key of SETTING_KEYS) {
    if (body[key] === undefined) continue;
    if (typeof body[key] !== "boolean") {
      sendJson(res, 400, { error: `Valor inválido para ${key}.` });
      return;
    }
    next[key] = body[key];
  }
  sendJson(res, 200, writeSettingsStore(next));
}

export function reloadRooms() {
  roomsCache = { key: "", store: null };
  return readRoomsStore();
}

function sessionUser(name) {
  try {
    return findUser(readUsersStore(), name);
  } catch {
    return null;
  }
}

// Marca da senha atual de um usuário. Vai dentro do cookie: quando a senha troca (ou é
// redefinida), todo cookie emitido antes deixa de valer.
export function sessionPasswordStamp(user = adminName()) {
  const found = sessionUser(user);
  return found ? userStamp(found) : "";
}

// guest.json é lido em quase todo pedido. Guarda o último conteúdo e só relê quando o
// arquivo muda (mtime + tamanho) — antes era um readFileSync por requisição.
let guestFileCache = { key: "", raw: null };

function readGuestFile() {
  let stat;
  try {
    stat = fs.statSync(GUEST_FILE);
  } catch {
    return null;
  }
  const key = `${stat.mtimeMs}:${stat.size}`;
  if (guestFileCache.key === key) return guestFileCache.raw;
  let raw = null;
  try {
    raw = JSON.parse(fs.readFileSync(GUEST_FILE, "utf8"));
  } catch {
    raw = null;
  }
  guestFileCache = { key, raw };
  return raw;
}

function loadGuestStore(now = Date.now()) {
  return normalizeGuestStore(readGuestFile(), now);
}

function saveGuestStore(store) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const temp = `${GUEST_FILE}.tmp`;
  const clean = { version: 2, rooms: {} };
  for (const [roomId, invites] of Object.entries(store?.rooms || {})) {
    if (!/^[a-z0-9_-]{1,32}$/.test(roomId)) continue;
    const temporary = invites?.temporary || null;
    const permanent = invites?.permanent || null;
    if (!temporary && !permanent) continue;
    clean.rooms[roomId] = { temporary, permanent };
  }
  fs.writeFileSync(temp, JSON.stringify(clean), { mode: 0o600 });
  fs.renameSync(temp, GUEST_FILE);
  try { fs.chmodSync(GUEST_FILE, 0o600); } catch { /* volume sem POSIX */ }
  guestFileCache = { key: "", raw: clean };
  store.version = 2;
  store.rooms = clean.rooms;
  syncPrincipalAliases(store);
  return store;
}

function accessIdFromKind(kind) {
  if (kind === "permanent") return ACCESS_PERM;
  if (kind === "temporary") return ACCESS_TEMP;
  return 0;
}

function openSession(req, now = Date.now()) {
  const data = readSession(cookies(req)[COOKIE], now);
  if (!data) return { session: null, guestEnded: false, guestEnd: "" };
  if (data.role !== "guest") {
    return { session: { ...data, accessId: ACCESS_OWNER }, guestEnded: false, guestEnd: "" };
  }
  // Sempre resolve pelo guest.json atual — cookie antigo com kind errado não manda.
  const found = detectGuestKind(loadGuestStore(now), data.gid, now);
  const stillValid = found
    && (found.kind === "permanent" || (typeof data.exp === "number" && data.exp >= now));
  if (stillValid) {
    return {
      session: {
        ...data,
        kind: found.kind,
        accessId: found.accessId,
        roomId: found.roomId,
        exp: found.kind === "permanent" ? (found.invite.exp || data.exp) : data.exp,
      },
      guestEnded: false,
      guestEnd: "",
    };
  }
  return { session: null, guestEnded: true, guestEnd: data.exp < now ? "expired" : "revoked" };
}

function sessionFrom(req) {
  return openSession(req).session;
}

function programEligibleAccount(account) {
  if (!account || !account.hash || account.mustChange) return false;
  return account.role === ROLE_USER || account.role === ROLE_ADMIN;
}

function programAccountForSession(session) {
  if (!session || session.role === "guest") return null;
  const account = sessionUser(session.u);
  return programEligibleAccount(account) ? account : null;
}

function appUpdateForAccount(account) {
  if (!programEligibleAccount(account)) return null;
  return { version: APP_VERSION, show: account.appNoticeVersion !== APP_VERSION };
}

function appUpdateForSession(session) {
  const account = programAccountForSession(session);
  return account ? { version: APP_VERSION, show: account.appNoticeVersion !== APP_VERSION } : null;
}

function sendGuestGone(res, reason = "") {
  const line = guestEndMessage(reason);
  const nonce = crypto.randomBytes(16).toString("base64");
  const html = `<!DOCTYPE html>
<meta charset="utf-8">
<title>Spartan Live</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #3a3a3a; color: #ececec; font-family: "Segoe UI", sans-serif; text-align: center; }
  img { width: min(280px, 70vw); height: auto; }
  p { margin: 16px; font-size: 22px; }
</style>
<main>
  <div>
    <img id="gif" src="${SAD_GIFS[0]}" alt="">
    <p>${line}</p>
  </div>
</main>
<script nonce="${nonce}">
  const gifs = ${JSON.stringify(SAD_GIFS)};
  let i = 0;
  setInterval(() => {
    i = (i + 1) % gifs.length;
    document.querySelector("#gif").src = gifs[i];
  }, 4000);
</script>`;
  res.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    ...guardWithNonce(nonce),
  });
  res.end(html);
}

function guestTempPayload(invite) {
  if (!invite) return null;
  return { active: true, kind: "temporary", exp: invite.exp, hours: invite.hours, path: `/v/${invite.id}` };
}

function guestPermPayload(invite) {
  if (!invite) return null;
  return { active: true, kind: "permanent", path: `/v/${invite.id}` };
}

function guestBarPayload(store, roomId = PRINCIPAL_ID) {
  const invites = roomInvites(store, roomId);
  return {
    temporary: guestTempPayload(invites.temporary),
    permanent: guestPermPayload(invites.permanent),
  };
}

function asFlag(value) {
  return value === true || value === 1 || value === "true";
}

function shareFlags(name) {
  const mark = shareByStream.get(name);
  if (!mark) return { guestsTemp: false, guestsPerm: false };
  return {
    guestsTemp: Boolean(mark.guestsTemp),
    guestsPerm: Boolean(mark.guestsPerm),
  };
}

export function guestInviteKind(session, now = Date.now()) {
  if (!session || session.role !== "guest") return "";
  const found = detectGuestKind(loadGuestStore(now), session.gid, now);
  return found ? found.kind : "";
}

/** 1 senha, 2 temporário, 3 permanente — sempre pelo gid no guest.json. */
export function accessIdOf(session, now = Date.now()) {
  if (!session) return 0;
  if (session.role !== "guest") return ACCESS_OWNER;
  const found = detectGuestKind(loadGuestStore(now), session.gid, now);
  if (found) return found.accessId;
  return 0;
}

export function isLiveOwner(session, guest, name) {
  if (guest || !session || !name) return false;
  return normalizeUserName(session.u) === String(name).toLowerCase();
}

export function guestMaySee(session, name, now = Date.now()) {
  const id = accessIdOf(session, now);
  if (id === ACCESS_OWNER) return true;
  if (id === 0) return false;
  const flags = shareFlags(name);
  if (id === ACCESS_TEMP) return Boolean(flags.guestsTemp);
  if (id === ACCESS_PERM) return Boolean(flags.guestsPerm);
  return false;
}

function pickShareFlag(body, keys) {
  if (!body || typeof body !== "object") return undefined;
  for (const key of keys) {
    if (body[key] !== undefined) return asFlag(body[key]);
  }
  return undefined;
}

export function rememberShare(name, guestsTemp, guestsPerm) {
  if (!safeStreamPath(name)) return false;
  shareByStream.set(name, {
    guestsTemp: asFlag(guestsTemp),
    guestsPerm: asFlag(guestsPerm),
    at: Date.now(),
  });
  return true;
}

// Opção 1: o caminho da live é a própria conta. Sem isso, uma conta que soubesse a
// senha de outra (ou só o nome) derrubava a live dela. O programa já manda o apelido
// em minúscula, igual ao cadastro, então a comparação é direta.
export function publishTargetOk(user, path) {
  const account = normalizeUserName(user);
  const target = String(path || "").trim();
  return Boolean(account) && target === account;
}

function roomAllows(session, room, now = Date.now()) {
  if (!session || !room || room.archivedAt) return false;
  if (session.role !== "guest") {
    const account = sessionUser(session.u);
    return Boolean(account && (account.role === ROLE_ADMIN || userInRoom(account, room.id)));
  }
  return Boolean(detectGuestKind(loadGuestStore(now), session.gid, now, room.id));
}

function roomsForSession(session, store, now = Date.now()) {
  if (!session) return [];
  if (session.role === "guest") {
    const found = detectGuestKind(loadGuestStore(now), session.gid, now);
    const room = found ? findActiveRoomById(store, found.roomId) : null;
    return room ? [publicRoom(room)] : [];
  }
  const account = sessionUser(session.u);
  if (!account) return [];
  return activeRooms(store)
    .filter((room) => account.role === ROLE_ADMIN || userInRoom(account, room.id))
    .sort((a, b) => {
      if (a.id === PRINCIPAL_ID) return -1;
      if (b.id === PRINCIPAL_ID) return 1;
      return a.name.localeCompare(b.name, "pt-BR");
    })
    .map(publicRoom);
}

function resolveRoomInput(raw, store, fallbackPrincipal = true) {
  const text = normalizeSlug(raw);
  if (!text) return fallbackPrincipal ? findRoomById(store, PRINCIPAL_ID) : null;
  return findActiveRoomById(store, text) || findActiveRoomBySlug(store, text);
}

async function publisherContext(body, name = "") {
  const user = String(body.user || "");
  const password = String(body.password || "");
  if (!publishTargetOk(user, name) || !safeStreamName(name)) return null;
  const roomsStore = readRoomsStore();
  const room = resolveRoomInput(body.room, roomsStore);
  if (!room) return null;
  try {
    const users = readUsersStore();
    const account = findUser(users, normalizeUserName(user));
    if (!account || !(await userCanPublish(users, account.user, password))) return null;
    if (account.role === ROLE_ADMIN || !userInRoom(account, room.id)) return null;
    return { account, room, nick: normalizeUserName(user), fullPath: streamPath(room, name) };
  } catch {
    return null;
  }
}

// Porta única das rotas de controle do transmissor: o limite é verificado antes
// do scrypt e uma falha não derruba o bucket de outro IP.
async function publisherAuth(req, res, body, name = "") {
  const key = "pub:" + clientIp(req);
  if (!rateGate(res, publisherIpLimiter.check(key))) return null;
  const ctx = await publisherContext(body, name);
  if (!ctx) {
    publisherIpLimiter.fail(key);
    sendJson(res, 401, { error: "nao autorizado" });
    return null;
  }
  return ctx;
}

function requireRoom(session, room, res) {
  if (roomAllows(session, room)) return true;
  sendJson(res, 403, { error: "sem acesso a esta sala" });
  return false;
}

const STATIC = {
  "/": { file: "index.html", type: "text/html; charset=utf-8", cache: "no-cache" },
  "/index.html": { file: "index.html", type: "text/html; charset=utf-8", cache: "no-cache" },
  "/app.js": { file: "app.js", type: "text/javascript; charset=utf-8", cache: "no-cache" },
  "/chat-ui.mjs": { file: "chat-ui.mjs", type: "text/javascript; charset=utf-8", cache: "no-cache" },
  "/chat-notify.mjs": { file: "chat-notify.mjs", type: "text/javascript; charset=utf-8", cache: "no-cache" },
  "/chat-time.mjs": { file: "chat-time.mjs", type: "text/javascript; charset=utf-8", cache: "no-cache" },
  "/overlay-stack.mjs": { file: "overlay-stack.mjs", type: "text/javascript; charset=utf-8", cache: "no-cache" },
  "/image-viewer.mjs": { file: "image-viewer.mjs", type: "text/javascript; charset=utf-8", cache: "no-cache" },
  "/buffer-math.mjs": { file: "buffer-math.mjs", type: "text/javascript; charset=utf-8", cache: "no-cache" },
  "/presence.mjs": { file: "presence.mjs", type: "text/javascript; charset=utf-8", cache: "no-cache" },
  "/rail-peek.mjs": { file: "rail-peek.mjs", type: "text/javascript; charset=utf-8", cache: "no-cache" },
  "/screen-switch.mjs": { file: "screen-switch.mjs", type: "text/javascript; charset=utf-8", cache: "no-cache" },
  "/quick-return.mjs": { file: "quick-return.mjs", type: "text/javascript; charset=utf-8", cache: "no-cache" },
  "/theater.mjs": { file: "theater.mjs", type: "text/javascript; charset=utf-8", cache: "no-cache" },
  "/guest-link.mjs": { file: "guest-link.mjs", type: "text/javascript; charset=utf-8", cache: "no-cache" },
  "/nick-tag.mjs": { file: "nick-tag.mjs", type: "text/javascript; charset=utf-8", cache: "no-cache" },
  "/view-mode.mjs": { file: "view-mode.mjs", type: "text/javascript; charset=utf-8", cache: "no-cache" },
  "/users-ui.mjs": { file: "users-ui.mjs", type: "text/javascript; charset=utf-8", cache: "no-cache" },
  "/identity-label.mjs": { file: "identity-label.mjs", type: "text/javascript; charset=utf-8", cache: "no-cache" },
  "/grid-order.mjs": { file: "grid-order.mjs", type: "text/javascript; charset=utf-8", cache: "no-cache" },
  "/style.css": { file: "style.css", type: "text/css; charset=utf-8", cache: "no-cache" },
  "/mobile.css": { file: "mobile.css", type: "text/css; charset=utf-8", cache: "no-cache" },
  "/entrar.mp3": { file: "entrar.mp3", type: "audio/mpeg", cache: "public, max-age=86400" },
  "/sair.mp3": { file: "sair.mp3", type: "audio/mpeg", cache: "public, max-age=86400" },
  "/spartan-live.png": { file: "spartan-live.png", type: "image/png", cache: "public, max-age=86400" },
  "/spartan-taskbar.png": { file: "spartan-taskbar.png", type: "image/png", cache: "public, max-age=86400" },
  "/cade-a-live.jpeg": { file: "cade-a-live.jpeg", type: "image/jpeg", cache: "public, max-age=86400" },
  "/vendor/marked.js": { file: "vendor/marked.js", type: "text/javascript; charset=utf-8", cache: "public, max-age=86400" },
  "/vendor/purify.min.js": { file: "vendor/purify.min.js", type: "text/javascript; charset=utf-8", cache: "public, max-age=86400" },
  "/vendor/turndown.js": { file: "vendor/turndown.js", type: "text/javascript; charset=utf-8", cache: "public, max-age=86400" },
  "/vendor/turndown-plugin-gfm.js": { file: "vendor/turndown-plugin-gfm.js", type: "text/javascript; charset=utf-8", cache: "public, max-age=86400" },
  "/play.png": { file: "play.png", type: "image/png", cache: "no-cache" },
  "/pause.png": { file: "pause.png", type: "image/png", cache: "no-cache" },
  ...Object.fromEntries(
    Array.from({ length: 12 }, (_, idx) => [
      `/gifs/sad-${idx + 1}.webp`,
      { file: `gifs/sad-${idx + 1}.webp`, type: "image/webp", cache: "public, max-age=3600" },
    ])
  ),
  ...Object.fromEntries(
    Array.from({ length: 12 }, (_, idx) => [
      `/gifs/happy-${idx + 1}.webp`,
      { file: `gifs/happy-${idx + 1}.webp`, type: "image/webp", cache: "public, max-age=3600" },
    ])
  ),
  "/hls.min.js": { file: "hls.min.js", type: "text/javascript; charset=utf-8", cache: "public, max-age=86400" },
};

const COMPRESSIBLE = /^(?:text\/|application\/json|application\/javascript|image\/svg)/;

// Cada arquivo entra na memória uma vez (com ETag) e só é comprimido na primeira visita.
const staticCache = new Map();

function staticAsset(item) {
  let asset = staticCache.get(item.file);
  if (asset) return asset;
  const body = fs.readFileSync(path.join(PUBLIC_DIR, item.file));
  asset = {
    body,
    etag: `"${crypto.createHash("sha1").update(body).digest("base64url").slice(0, 16)}"`,
    compressible: COMPRESSIBLE.test(item.type),
    gzip: null,
    br: null,
  };
  staticCache.set(item.file, asset);
  return asset;
}

function compressed(asset, coding) {
  if (coding === "br") {
    if (!asset.br) {
      asset.br = zlib.brotliCompressSync(asset.body, {
        params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9 },
      });
    }
    return asset.br;
  }
  if (!asset.gzip) asset.gzip = zlib.gzipSync(asset.body, { level: 9 });
  return asset.gzip;
}

function acceptsCoding(header, coding) {
  for (const part of String(header || "").toLowerCase().split(",")) {
    const [token, ...params] = part.split(";").map((piece) => piece.trim());
    if (token !== coding && token !== "*") continue;
    const q = params.find((piece) => piece.startsWith("q="));
    if (q && Number(q.slice(2)) === 0) continue;
    return true;
  }
  return false;
}

export function pickEncoding(acceptHeader, compressible) {
  if (!compressible) return "identity";
  if (acceptsCoding(acceptHeader, "br")) return "br";
  if (acceptsCoding(acceptHeader, "gzip")) return "gzip";
  return "identity";
}

export function passwordsMatch(input, expected) {
  const a = crypto.createHash("sha256").update(String(input), "utf8").digest();
  const b = crypto.createHash("sha256").update(String(expected), "utf8").digest();
  return crypto.timingSafeEqual(a, b);
}

export function signSession(user, now = Date.now(), extra = null) {
  const payload = { u: user, exp: now + SESSION_MS };
  if (extra && typeof extra === "object") {
    if (extra.role) payload.role = extra.role;
    if (extra.gid) payload.gid = extra.gid;
    if (extra.kind) payload.kind = extra.kind;
    if (extra.accessId === ACCESS_OWNER || extra.accessId === ACCESS_TEMP || extra.accessId === ACCESS_PERM) {
      payload.accessId = extra.accessId;
    }
    if (typeof extra.exp === "number") payload.exp = extra.exp;
  }
  // Sem papel explícito, o cookie assume o papel que a conta tem no users.json. Assim o
  // cookie nunca fica sem role (o readSession recusa cookie sem papel).
  if (!payload.role) {
    const account = sessionUser(user);
    payload.role = account ? account.role : ROLE_USER;
  }
  // A sessão do dono carrega a marca da senha atual; a de convidado não depende dela
  // (o convite é revogado pelo guest.json, não pela senha do dono).
  if (payload.role !== "guest") {
    const stamp = typeof extra?.pv === "string" ? extra.pv : sessionPasswordStamp(user);
    if (stamp) payload.pv = stamp;
  }
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto.createHmac("sha256", SESSION_SECRET).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function readSession(token, now = Date.now()) {
  if (!token || !SESSION_SECRET || !VIEWER_USER) return null;
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = crypto.createHmac("sha256", SESSION_SECRET).update(body).digest("base64url");
  const left = Buffer.from(sig);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (!data || typeof data.exp !== "number") return null;
    // Convite de convidado continua preso ao nome dono que o emitiu.
    if (data.role === "guest") return data.u === (VIEWER_USER || "spartan") ? data : null;
    // Sessão de conta: o usuário precisa existir, manter o mesmo papel e a mesma senha.
    // Excluir alguém ou redefinir a senha derruba o cookie na hora, sem esperar vencer.
    const user = sessionUser(data.u);
    if (!user) return null;
    if (data.role !== user.role) return null;
    if (data.pv !== userStamp(user)) return null;
    if (data.exp < now) return null;
    return data;
  } catch {
    return null;
  }
}

export function safeStreamName(name) {
  return /^[a-zA-Z0-9_-]{1,32}$/.test(name);
}

export function requestPath(raw) {
  try {
    const pathname = decodeURIComponent(String(raw || "/"));
    if (!pathname.startsWith("/") || pathname.includes("\0")) return "";
    if (pathname.split("/").some((part) => part === "." || part === "..")) return "";
    return pathname;
  } catch {
    return "";
  }
}

export function safeHlsRest(rest) {
  if (!rest || rest.length > 180 || rest.includes("..")) return false;
  return /^[A-Za-z0-9._-]+$/.test(rest);
}

export function safeHlsSearch(search) {
  if (!search) return "";
  if (search.length > 200 || !/^\?[A-Za-z0-9._~%=&+-]*$/.test(search)) return "";
  return search;
}

export function publisherDownload() {
  const root = path.resolve(DOWNLOAD_DIR);
  const filePath = path.resolve(root, DOWNLOAD_FILE);
  const relative = path.relative(root, filePath);
  if (relative.startsWith("..") || path.isAbsolute(relative)) return null;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return null;
    return { path: filePath, size: stat.size };
  } catch {
    return null;
  }
}

function cookies(req) {
  const out = {};
  const raw = req.headers.cookie || "";
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const key = part.slice(0, i).trim();
    if (!key) continue;
    const value = part.slice(i + 1).trim();
    try {
      out[key] = decodeURIComponent(value);
    } catch {
      // Cookie com % solto não derruba o pedido: fica o valor cru, a assinatura não
      // confere e o visitante simplesmente cai na tela de login.
      out[key] = value;
    }
  }
  return out;
}

function clientIp(req) {
  const forwarded = req.headers["x-forwarded-for"];
  const chain = typeof forwarded === "string" && forwarded.length < 200 ? forwarded : "";
  return pickClientIp(req.socket.remoteAddress, chain).slice(0, 64);
}

function isPrivateClientAddress(value) {
  const text = String(value || "").toLowerCase();
  if (!text) return false;
  if (text === "local" || text === "::1" || text.startsWith("127.")) return true;
  if (text.startsWith("10.") || text.startsWith("192.168.")) return true;
  const m = text.match(/^172\.(\d+)\./);
  if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true;
  return text.startsWith("fc") || text.startsWith("fd") || text.startsWith("fe80");
}

function watcherKey(req, guest, kind = "", account = "") {
  const who = guest ? (kind === "permanent" ? "gp" : "g") : "o";
  const agent = String(req.headers["user-agent"] || "").slice(0, 64);
  if (!guest && account) return `${who}|${account}|${clientIp(req)}|${agent}`;
  return `${who}|${clientIp(req)}|${agent}`;
}

// Quem pode dizer o IP do visitante pelo X-Forwarded-For: só o gateway da própria
// rede do container (é por ele que o nginx-proxy-manager chega) e o loopback.
// Antes, qualquer 10/8 ou 172.16/12 valia — LAN, VPN e outros containers podiam
// forjar o header, escapar do bloqueio por IP e inventar espectador.
function normalizeIp(raw) {
  return String(raw || "").trim().replace(/^::ffff:/i, "");
}

export function makeTrustedProxies(spec = "", gateways = []) {
  const exact = new Set(["127.0.0.1", "::1"]);
  const block = new net.BlockList();
  const add = (text) => {
    const clean = normalizeIp(text);
    if (!clean) return;
    const slash = clean.indexOf("/");
    const base = normalizeIp(slash < 0 ? clean : clean.slice(0, slash));
    const family = net.isIP(base);
    if (!family) return;
    const type = family === 6 ? "ipv6" : "ipv4";
    if (slash < 0) {
      exact.add(base);
      try { block.addAddress(base, type); } catch { /* endereço inválido */ }
      return;
    }
    const bits = Number(clean.slice(slash + 1));
    const maxBits = family === 6 ? 128 : 32;
    if (!Number.isInteger(bits) || bits < 0 || bits > maxBits) return;
    try { block.addSubnet(base, bits, type); } catch { /* CIDR inválido */ }
  };
  const addHost = (gateway) => {
    const clean = normalizeIp(gateway);
    const family = net.isIP(clean);
    if (!family) return;
    add(`${clean}/${family === 6 ? 128 : 32}`);
  };
  for (const gateway of gateways || []) addHost(gateway);
  for (const part of String(spec).split(",")) add(part);
  return (ip) => {
    const clean = normalizeIp(ip);
    if (!clean) return false;
    if (exact.has(clean)) return true;
    const family = net.isIP(clean);
    if (!family) return false;
    try { return block.check(clean, family === 6 ? "ipv6" : "ipv4"); } catch { return false; }
  };
}

// Gateway padrão do próprio container: no Docker é o único caminho de entrada.
function gatewayIps() {
  try {
    const out = [];
    for (const line of fs.readFileSync("/proc/net/route", "utf8").split("\n").slice(1)) {
      const cols = line.trim().split(/\s+/);
      if (cols.length < 8 || cols[1] !== "00000000") continue;
      const hex = cols[2];
      if (!/^[0-9A-Fa-f]{8}$/.test(hex)) continue;
      out.push(hex.match(/../g).reverse().map((piece) => parseInt(piece, 16)).join("."));
    }
    return out;
  } catch {
    return [];
  }
}

const TRUSTED_PROXIES = makeTrustedProxies(process.env.TRUSTED_PROXIES || "", gatewayIps());

function trustedProxy(remote) {
  return TRUSTED_PROXIES(remote);
}

// O X-Forwarded-For é uma lista em que cada proxy anexa o IP de quem falou com ele.
// O começo da lista pode ter sido inventado pelo cliente, então a leitura é da
// direita para a esquerda: o primeiro IP que não é proxy confiável é o visitante.
export function pickClientIp(remote, forwarded, trusted = TRUSTED_PROXIES) {
  const direct = normalizeIp(remote) || "local";
  if (!trusted(direct)) return direct;
  const chain = String(forwarded || "")
    .split(",")
    .map(normalizeIp)
    .filter((ip) => ip.length > 0 && ip.length <= 45 && net.isIP(ip) > 0);
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    if (!trusted(chain[i])) return chain[i];
  }
  return chain[0] || direct;
}

function sendJson(res, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...GUARD,
    ...extraHeaders,
  });
  res.end(payload);
}

function rateGate(res, gate, message = "Muitas tentativas. Espera um pouco.") {
  if (gate.allowed) return true;
  sendJson(res, 429, { error: message }, { "retry-after": String(gate.retryAfter || 1) });
  return false;
}

function abuseGate(req, res, scope, message = "Muitas requisicoes. Espera um pouco.") {
  return rateGate(res, abuseLimiter.take(`abuse:${scope}:${clientIp(req)}`), message);
}

function isHttpsRequest(req) {
  if (req.socket.encrypted) return true;
  if (!trustedProxy(req.socket.remoteAddress)) return false;
  const proto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  return proto === "https";
}

function requestHostForOrigin(req) {
  const forwarded = String(req.headers["x-forwarded-host"] || "");
  const source = trustedProxy(req.socket.remoteAddress) && forwarded ? forwarded : String(req.headers.host || "");
  return source.split(",")[0].trim().toLowerCase().replace(/\.$/, "");
}

// CSRF em profundidade: navegador manda Origin nos POSTs; clientes nativos
// (.exe, OBS, curl) não mandam e continuam liberados. Só rejeita quando o
// Origin existe e não bate com o host/protocolo confiável da requisição.
function originAllowed(req) {
  const raw = req.headers.origin;
  if (raw === undefined || raw === "") return true;
  const origin = String(raw).trim().toLowerCase().replace(/\/+$/, "");
  if (!origin || origin === "null") return false;
  const host = requestHostForOrigin(req);
  if (!host) return false;
  const expected = `${isHttpsRequest(req) ? "https" : "http"}://${host}`;
  return origin === expected;
}

function cookieHeader(token, req, clear = false, maxAgeSeconds = SESSION_MS / 1000) {
  // x-forwarded-proto só vale quando quem falou é o proxy: um cliente direto
  // marcando "https" só conseguiria um cookie Secure que ele mesmo não devolve.
  const https = isHttpsRequest(req);
  const parts = [
    `${COOKIE}=${clear ? "" : encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${clear ? 0 : Math.max(0, Math.floor(maxAgeSeconds))}`,
  ];
  if (https) parts.push("Secure");
  return parts.join("; ");
}

function mtxAuthorization() {
  return `Basic ${Buffer.from(`${MTX_USER}:${MTX_PASSWORD}`).toString("base64")}`;
}

async function readJson(req, limit = 2048) {
  const max = Math.max(1, Number(limit) || 2048);
  const declared = Number(req.headers["content-length"]);
  if (Number.isFinite(declared) && declared > max) {
    const error = new Error("payload grande demais");
    error.status = 413;
    throw error;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) {
      const error = new Error("payload grande demais");
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  let parsed;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    const error = new Error("json invalido");
    error.status = 400;
    throw error;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    const error = new Error("json invalido");
    error.status = 400;
    throw error;
  }
  return parsed;
}

async function handleLogin(req, res) {
  const ip = clientIp(req);
  const ipKey = "login-ip:" + ip;
  if (!rateGate(res, loginIpLimiter.check(ipKey))) return;

  const body = await readJson(req);
  const store = readUsersStore();
  // O nome pode vir com maiúscula; a conta é sempre minúscula.
  const userName = normalizeUserName(body.user || "");
  const accountKey = "login-account:" + userName;
  if (userName && !rateGate(res, loginAccountLimiter.check(accountKey))) return;
  const attempt = await verifyUserLoginAsync(store, userName, body.password || "");
  if (!attempt.ok) {
    loginIpLimiter.fail(ipKey);
    if (userName) loginAccountLimiter.fail(accountKey);
    // A mesma resposta para nome inexistente, conta sem senha e senha errada.
    sendJson(res, 401, { error: "Nome ou senha não confere." });
    return;
  }

  writeUsersStore(store);
  if (userName) loginAccountLimiter.clear(accountKey);
  const roomsStore = readRoomsStore();
  const sessionLike = { u: attempt.user.user, role: attempt.user.role };
  const rooms = roomsForSession(sessionLike, roomsStore);
  const explicitRoom = body.room ? resolveRoomInput(body.room, roomsStore, false) : null;
  const roomAllowed = body.room ? Boolean(explicitRoom && roomAllows(sessionLike, explicitRoom)) : true;
  const rtmpsHost = resolvedRtmpsHost(req, ip);
  const rtmpsPort = Number(process.env.RTMPS_PORT) || 1936;
  sendJson(res, 200, {
    ok: true,
    user: attempt.user.user,
    role: attempt.user.role,
    mustChange: Boolean(attempt.user.mustChange),
    rooms,
    roomAllowed,
    roomName: explicitRoom?.name || "",
    rtmpsHost,
    rtmpsPort,
    appUpdate: appUpdateForAccount(attempt.user),
    canDownload: programEligibleAccount(attempt.user),
    moderator: Boolean(attempt.user.role === ROLE_USER && attempt.user.moderator),
  }, {
    "set-cookie": cookieHeader(
      signSession(attempt.user.user, Date.now(), { role: attempt.user.role, pv: userStamp(attempt.user) }),
      req,
    ),
  });
}

// Todo espectador pergunta de 3 em 3 segundos. O motor não precisa ser consultado por
// cada um: 900 ms de cache e um único pedido em voo para todos.
const STREAMS_CACHE_MS = 900;
let streamsCache = { at: 0, list: null };
let streamsInflight = null;

async function fetchStreams() {
  const response = await fetch(`${MTX_API_URL}/v3/paths/list?itemsPerPage=100`, {
    headers: { authorization: mtxAuthorization() },
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    const error = new Error(`mediamtx api ${response.status}`);
    error.status = 502;
    throw error;
  }
  const data = await response.json();
  const items = Array.isArray(data.items) ? data.items : [];
  const roomsStore = readRoomsStore();
  return items
    .filter((item) => item && item.ready)
    .map((item) => {
      const parsed = splitStreamPath(item.name, roomsStore);
      if (!parsed) return null;
      return {
        name: parsed.nick,
        fullPath: parsed.fullPath,
        roomId: parsed.room.id,
        readyTime: item.readyTime || null,
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
}

async function listAllStreams() {
  const now = Date.now();
  if (streamsCache.list && now - streamsCache.at < STREAMS_CACHE_MS) return streamsCache.list;
  if (streamsInflight) return streamsInflight;
  streamsInflight = fetchStreams()
    .then((list) => {
      streamsCache = { at: Date.now(), list };
      return list;
    })
    .finally(() => {
      streamsInflight = null;
    });
  return streamsInflight;
}

async function listStreams(room) {
  const all = await listAllStreams();
  return all.filter((stream) => stream.roomId === room.id);
}

async function proxyHls(req, res, fullPath, rest, search) {
  const target = `${MTX_HLS_URL}/${encodeStreamPath(fullPath)}/${rest}${search}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  // Fica no res (um por requisição), não no socket: o keep-alive reusa o socket e
  // acumulava um listener novo a cada segmento até o Node reclamar do vazamento.
  const abortUpstream = () => {
    if (!res.writableFinished) controller.abort();
  };
  res.on("close", abortUpstream);
  let upstream;
  try {
    upstream = await fetch(target, {
      headers: { authorization: mtxAuthorization() },
      signal: controller.signal,
    });
  } catch (error) {
    // Espectador saiu da página ou o segmento demorou: não é erro do site.
    if (controller.signal.aborted) return;
    throw error;
  } finally {
    clearTimeout(timer);
  }
  if (res.destroyed) {
    await upstream.body?.cancel();
    return;
  }
  const headers = {
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  };
  const type = upstream.headers.get("content-type");
  if (type) headers["content-type"] = type;
  res.writeHead(upstream.status, headers);
  if (!upstream.body) {
    res.end();
    return;
  }
  const stream = Readable.fromWeb(upstream.body);
  const stop = () => {
    stream.destroy();
  };
  res.on("close", stop);
  stream.pipe(res);
}

function currentStopped(streams) {
  const now = Date.now();
  const readyAt = new Map((streams || []).map((stream) => [stream.fullPath, Date.parse(stream.readyTime || "")]));
  const names = [];
  for (const [name, mark] of stoppedUntil) {
    const until = typeof mark === "number" ? mark : mark.until;
    const at = typeof mark === "number" ? until - 2 * 60 * 1000 : mark.at;
    const ready = readyAt.get(name);
    if (until <= now || (Number.isFinite(ready) && ready > at + 4000)) {
      stoppedUntil.delete(name);
      continue;
    }
    names.push(name);
  }
  return names;
}

async function kickPath(name) {
  try {
    await fetch(`${MTX_API_URL}/v3/paths/kick/${encodeStreamPath(name)}`, {
      method: "POST",
      headers: { authorization: mtxAuthorization() },
      signal: AbortSignal.timeout(3000),
    });
  } catch {
    /* a live some quando o caminho cair, ou quando a nova sessão ficar pronta */
  }
}

export function thumbFile(name, root = THUMB_DIR) {
  if (!safeStreamPath(name)) return null;
  const base = path.resolve(root);
  const pieces = String(name).split("/");
  const filePath = path.resolve(base, ...pieces) + ".jpg";
  const relative = path.relative(base, filePath);
  if (relative.startsWith("..") || path.isAbsolute(relative)) return null;
  return filePath;
}

function thumbStamp(name) {
  const filePath = thumbFile(name);
  if (!filePath) return 0;
  try {
    return Math.round(fs.statSync(filePath).mtimeMs);
  } catch {
    return 0;
  }
}

function deleteThumb(name) {
  const filePath = thumbFile(name);
  thumbMiss.delete(name);
  if (!filePath) return;
  fs.rmSync(filePath, { force: true });
}

function saveThumb(name, bytes) {
  const filePath = thumbFile(name);
  if (!filePath || !Buffer.isBuffer(bytes) || bytes.length < 32 || bytes.length > THUMB_MAX) return false;
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return false;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.tmp`;
  fs.writeFileSync(temp, bytes);
  fs.renameSync(temp, filePath);
  thumbMiss.delete(name);
  return true;
}

function sweepThumbs(liveNames, switchingNames, now = Date.now()) {
  const keep = new Set([...(liveNames || []), ...(switchingNames || [])]);
  let entries = [];
  try {
    entries = fs.readdirSync(THUMB_DIR, { withFileTypes: true });
  } catch {
    return;
  }
  const consider = (fullName) => {
    if (!safeStreamPath(fullName)) {
      const filePath = path.join(THUMB_DIR, ...fullName.split("/"));
      fs.rmSync(filePath, { force: true });
      return;
    }
    if (keep.has(fullName)) {
      thumbMiss.delete(fullName);
      return;
    }
    const since = thumbMiss.get(fullName) || now;
    if (!thumbMiss.has(fullName)) thumbMiss.set(fullName, since);
    if (now - since >= 90_000) deleteThumb(fullName);
  };
  for (const entry of entries) {
    if (entry.isFile()) {
      if (!entry.name.endsWith(".jpg")) continue;
      consider(entry.name.slice(0, -4));
      continue;
    }
    if (!entry.isDirectory()) continue;
    let inner = [];
    try {
      inner = fs.readdirSync(path.join(THUMB_DIR, entry.name), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const file of inner) {
      if (!file.isFile() || !file.name.endsWith(".jpg")) continue;
      consider(`${entry.name}/${file.name.slice(0, -4)}`);
    }
  }
}

// A varredura da pasta é síncrona e cara; 30 s bastam para limpar o que sumiu (o corte é 90 s).
let lastThumbSweep = 0;

function sweepThumbsThrottled(liveNames, switchingNames, now = Date.now()) {
  if (now - lastThumbSweep < 30_000) return;
  lastThumbSweep = now;
  sweepThumbs(liveNames, switchingNames, now);
}

async function readBytes(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      const error = new Error("payload grande demais");
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function handleThumb(req, res) {
  const user = String(req.headers["x-spartan-user"] || "");
  const password = String(req.headers["x-spartan-password"] || "");
  const name = String(req.headers["x-spartan-name"] || "");
  const room = String(req.headers["x-spartan-room"] || "");
  const ctx = await publisherAuth(req, res, { user, password, room }, name);
  if (!ctx) return;
  const mark = stoppedUntil.get(ctx.fullPath);
  const until = typeof mark === "number" ? mark : mark?.until;
  if (until && until > Date.now()) {
    sendJson(res, 409, { error: "live encerrada" });
    return;
  }
  const bytes = await readBytes(req, THUMB_MAX);
  if (!saveThumb(ctx.fullPath, bytes)) {
    sendJson(res, 400, { error: "imagem invalida" });
    return;
  }
  sendJson(res, 200, { ok: true });
}

async function handleStop(req, res) {
  const body = await readJson(req);
  const name = String(body.name || "");
  const ctx = await publisherAuth(req, res, body, name);
  if (!ctx) return;
  const at = Date.now();
  stoppedUntil.set(ctx.fullPath, { at, until: at + 2 * 60 * 1000 });
  deleteThumb(ctx.fullPath);
  await kickPath(ctx.fullPath);
  sendJson(res, 200, { ok: true });
}

export function collectSwitching(marks, streams, now = Date.now()) {
  const readyAt = new Map((streams || []).map((stream) => [stream.fullPath || stream.name, Date.parse(stream.readyTime || "")]));
  const names = [];
  for (const [name, mark] of marks) {
    const ready = readyAt.get(name);
    const back = Number.isFinite(ready) && ready > mark.at + 1500;
    if (mark.until <= now || back) {
      marks.delete(name);
      continue;
    }
    names.push(name);
  }
  return names;
}

export function collectSwitchKinds(marks) {
  const kinds = {};
  for (const [name, mark] of marks) {
    if (mark?.kind) kinds[name] = mark.kind;
  }
  return kinds;
}

async function handleSwitch(req, res) {
  const body = await readJson(req);
  const name = String(body.name || "");
  const ctx = await publisherAuth(req, res, body, name);
  if (!ctx) return;
  const at = Date.now();
  const kind = body.kind === "quality" ? "quality" : "screen";
  switchingUntil.set(ctx.fullPath, { at, until: at + 20000, kind });
  sendJson(res, 200, { ok: true });
}

async function handleClaim(req, res) {
  const body = await readJson(req);
  const name = String(body.name || "");
  const ctx = await publisherAuth(req, res, body, name);
  if (!ctx) return;
  stoppedUntil.delete(ctx.fullPath);
  await kickPath(ctx.fullPath);
  sendJson(res, 200, { ok: true });
}

async function handlePassword(req, res) {
  const session = sessionFrom(req);
  if (!session || session.role === "guest") {
    sendJson(res, 401, { error: "sem sessao" });
    return;
  }
  const ip = clientIp(req);
  const ipKey = "password-ip:" + ip;
  if (!rateGate(res, passwordIpLimiter.check(ipKey))) return;
  const body = await readJson(req);
  const current = String(body.current || "");
  const next = String(body.next || "");
  const again = String(body.again || "");
  const store = readUsersStore();
  const user = findUser(store, session.u);
  if (!user || !user.hash) {
    sendJson(res, 401, { error: "sem sessao" });
    return;
  }
  if (!(await verifyUserLoginAsync(store, user.user, current)).ok) {
    passwordIpLimiter.fail(ipKey);
    sendJson(res, 401, { error: "A senha atual não confere." });
    return;
  }
  const problem = checkPassword(user.user, next);
  if (problem) {
    sendJson(res, 400, { error: problem });
    return;
  }
  if (next !== again) {
    sendJson(res, 400, { error: "A senha nova não está igual nos dois campos." });
    return;
  }
  if (next === current) {
    sendJson(res, 400, { error: "Escolhe uma senha diferente da atual." });
    return;
  }
  const saved = setUserPassword(store, user.user, next);
  if (saved.error) {
    sendJson(res, saved.status || 400, { error: saved.error });
    return;
  }
  writeUsersStore(store);
  // A nova senha do admin já está persistida: a cópia inicial em texto puro não
  // precisa mais existir.
  if (saved.user.user === adminName()) {
    try { fs.rmSync(ADMIN_FILE, { force: true }); } catch { /* sem arquivo/permissão */ }
  }
  // A senha mudou: quem trocou recebe um cookie novo na hora e os outros aparelhos
  // caem no login (o cookie deles tem a marca da senha antiga).
  sendJson(res, 200, { ok: true }, {
    "set-cookie": cookieHeader(
      signSession(saved.user.user, Date.now(), { role: saved.user.role, pv: userStamp(saved.user) }),
      req,
    ),
  });
}

// --- contas e primeiro acesso ---------------------------------------------

function firstAccessToken(raw) {
  const token = String(raw || "").trim();
  return /^[A-Za-z0-9_-]{16,64}$/.test(token) ? token : "";
}

async function handleFirstAccessInfo(req, res, url) {
  const token = firstAccessToken(url.searchParams.get("t"));
  const user = token ? findFirstAccess(readUsersStore(), token) : null;
  if (!user) {
    sendJson(res, 410, { error: "Esse link já foi usado ou venceu." });
    return;
  }
  sendJson(res, 200, { user: user.user });
}

async function handleFirstAccessSet(req, res) {
  const ip = clientIp(req);
  const ipKey = "first-access-ip:" + ip;
  if (!rateGate(res, firstAccessIpLimiter.check(ipKey))) return;
  const body = await readJson(req);
  const token = firstAccessToken(body.t);
  const password = String(body.password || "");
  const again = String(body.again || "");
  if (password !== again) {
    sendJson(res, 400, { error: "As duas senhas não estão iguais." });
    return;
  }
  const store = readUsersStore();
  const redeemed = redeemFirstAccess(store, token, password);
  if (redeemed.error) {
    firstAccessIpLimiter.fail(ipKey);
    sendJson(res, redeemed.status || 400, { error: redeemed.error });
    return;
  }
  writeUsersStore(store);
  sendJson(res, 200, { ok: true, user: redeemed.user.user, role: redeemed.user.role }, {
    "set-cookie": cookieHeader(
      signSession(redeemed.user.user, Date.now(), { role: redeemed.user.role, pv: userStamp(redeemed.user) }),
      req,
    ),
  });
}

function requireAdmin(req, res) {
  const session = openSession(req).session;
  if (!session) {
    sendJson(res, 401, { error: "sem sessao" });
    return null;
  }
  if (session.role !== ROLE_ADMIN) {
    sendJson(res, 403, { error: "Só o admin pode fazer isso." });
    return null;
  }
  return session;
}

function requireStaff(req, res) {
  const session = openSession(req).session;
  if (!session) {
    sendJson(res, 401, { error: "sem sessao" });
    return null;
  }
  if (session.role === "guest") {
    sendJson(res, 403, { error: "Convidados não podem fazer isso." });
    return null;
  }
  const account = sessionUser(session.u);
  if (!account) {
    sendJson(res, 401, { error: "sem sessao" });
    return null;
  }
  const isAdmin = session.role === ROLE_ADMIN && account.role === ROLE_ADMIN;
  const isModerator = account.role === ROLE_USER && account.moderator === true;
  if (!isAdmin && !isModerator) {
    sendJson(res, 403, { error: "Só o admin ou um moderador pode fazer isso." });
    return null;
  }
  if (!account.hash || account.mustChange) {
    sendJson(res, 403, { error: "Troque a senha antes de usar esta área.", mustChange: true });
    return null;
  }
  return { session, account, isAdmin, isModerator };
}

function logStaffAction(account, action, detail = "") {
  const suffix = detail ? ` ${detail}` : "";
  console.log(`[staff] ${account?.user || "?"} ${action}${suffix}`);
}

function staffUserRank(user) {
  if (user.role === ROLE_ADMIN) return 0;
  return user.moderator ? 1 : 2;
}

async function handleAdminUsers(req, res, pathname) {
  const staff = requireStaff(req, res);
  if (!staff) return;
  const { session, account, isAdmin, isModerator } = staff;

  if (req.method === "GET") {
    const store = readUsersStore();
    const users = store.users
      .map((user) => publicUser(user))
      .sort((a, b) => {
        const rank = staffUserRank(a) - staffUserRank(b);
        if (rank !== 0) return rank;
        return a.user.localeCompare(b.user);
      });
    sendJson(res, 200, { admin: session.u, moderator: isModerator, users });
    return;
  }

  const body = await readJson(req);
  const name = normalizeUserName(body.user || "");
  const store = readUsersStore();

  if (pathname === "/api/admin/users/moderator") {
    if (!isAdmin) {
      sendJson(res, 403, { error: "Só o admin pode definir moderadores." });
      return;
    }
    if (typeof body.moderator !== "boolean") {
      sendJson(res, 400, { error: "Valor inválido para moderador." });
      return;
    }
    const changed = setUserModerator(store, name, body.moderator);
    if (changed.error) {
      sendJson(res, changed.status || 400, { error: changed.error });
      return;
    }
    writeUsersStore(store);
    logStaffAction(account, body.moderator ? "marcou moderador" : "removeu moderador", `conta=${name}`);
    sendJson(res, 200, { ok: true, user: publicUser(changed.user) });
    return;
  }

  if (pathname === "/api/admin/users/delete") {
    if (!isAdmin) {
      sendJson(res, 403, { error: "Só o admin pode excluir contas." });
      return;
    }
    if (name === normalizeUserName(session.u)) {
      sendJson(res, 409, { error: "Para excluir a própria conta, use outra conta admin." });
      return;
    }
    const removed = deleteUser(store, name);
    if (removed.error) {
      sendJson(res, removed.status || 400, { error: removed.error });
      return;
    }
    writeUsersStore(store);
    logStaffAction(account, "excluiu conta", `conta=${name}`);
    await kickAccountLives(name);
    sendJson(res, 200, { ok: true, user: name });
    return;
  }

  if (pathname === "/api/admin/users/reset") {
    const target = findUser(store, name);
    if (!target) {
      sendJson(res, 404, { error: "usuário não encontrado" });
      return;
    }
    if (!isAdmin) {
      if (target.role === ROLE_ADMIN || target.moderator === true) {
        sendJson(res, 403, { error: "Moderador não pode gerar senha de admin ou de outro moderador." });
        return;
      }
    }
    const reset = resetUserPassword(store, name);
    if (reset.error) {
      sendJson(res, reset.status || 400, { error: reset.error });
      return;
    }
    writeUsersStore(store);
    logStaffAction(account, "gerou nova senha", `conta=${name}`);
    await kickAccountLives(name);
    sendJson(res, 200, { ok: true, path: firstAccessPath(reset.token), user: publicUser(reset.user) });
    return;
  }

  if (!isAdmin) {
    sendJson(res, 403, { error: "Só o admin pode criar contas ou alterar salas." });
    return;
  }

  if (pathname === "/api/admin/users/rooms") {
    if (!Array.isArray(body.rooms)) {
      sendJson(res, 400, { error: "Lista de salas inválida." });
      return;
    }
    const roomsStore = readRoomsStore();
    const wanted = sanitizeRoomIds(body.rooms);
    // Salas arquivadas continuam válidas na membership (ficam dormentes até restaurar).
    if (wanted.some((id) => !findRoomById(roomsStore, id))) {
      sendJson(res, 400, { error: "Sala inválida." });
      return;
    }
    const changed = setUserRooms(store, name, wanted);
    if (changed.error) {
      sendJson(res, changed.status || 400, { error: changed.error });
      return;
    }
    writeUsersStore(store);
    sendJson(res, 200, { ok: true, user: publicUser(changed.user) });
    return;
  }

  const roomsWanted = body.rooms === undefined ? [PRINCIPAL_ID] : sanitizeRoomIds(body.rooms);
  if (body.rooms !== undefined && !Array.isArray(body.rooms)) {
    sendJson(res, 400, { error: "Lista de salas inválida." });
    return;
  }
  const roomsStore = readRoomsStore();
  if (roomsWanted.some((id) => {
    const room = findRoomById(roomsStore, id);
    return !room || Boolean(room.archivedAt);
  })) {
    sendJson(res, 400, { error: "Sala inválida ou arquivada." });
    return;
  }
  const made = createUser(store, name, { rooms: roomsWanted });
  if (made.error) {
    sendJson(res, made.status || 400, { error: made.error });
    return;
  }
  writeUsersStore(store);
  sendJson(res, 200, { ok: true, path: firstAccessPath(made.token), user: publicUser(made.user) });
}

function roomAdminView(room, users, guestStore) {
  const invites = roomInvites(guestStore, room.id);
  return {
    ...publicRoom(room),
    createdAt: Number(room.createdAt) || 0,
    archivedAt: Number(room.archivedAt) || 0,
    principal: room.id === PRINCIPAL_ID,
    members: users.filter((user) => sanitizeRoomIds(user.rooms).includes(room.id)).length,
    guests: {
      temporary: Boolean(invites.temporary),
      permanent: Boolean(invites.permanent),
    },
  };
}

async function handleAdminRooms(req, res, pathname) {
  const session = requireAdmin(req, res);
  if (!session) return;
  const store = readRoomsStore();

  if (req.method === "GET") {
    const users = readUsersStore().users;
    const guests = loadGuestStore();
    sendJson(res, 200, {
      rooms: store.rooms.map((room) => roomAdminView(room, users, guests)),
    });
    return;
  }

  const body = await readJson(req);

  if (pathname === "/api/admin/rooms") {
    const slug = normalizeSlug(body.slug);
    if (!validRoomSlug(slug)) {
      sendJson(res, 400, { error: "Slug inválido ou reservado." });
      return;
    }
    if (findRoomById(store, slug) || findRoomBySlug(store, slug)) {
      sendJson(res, 409, { error: "Já existe uma sala com esse slug." });
      return;
    }
    const room = {
      id: slug,
      slug,
      name: cleanRoomName(body.name, slug),
      createdAt: Date.now(),
      archivedAt: 0,
    };
    store.rooms.push(room);
    writeRoomsStore(store);
    sendJson(res, 200, { ok: true, room: roomAdminView(room, readUsersStore().users, loadGuestStore()) });
    return;
  }

  const room = findRoomById(store, normalizeSlug(body.id));
  if (!room) {
    sendJson(res, 404, { error: "Sala não encontrada." });
    return;
  }

  if (pathname === "/api/admin/rooms/update") {
    room.name = cleanRoomName(body.name, room.slug || room.id);
    writeRoomsStore(store);
    sendJson(res, 200, { ok: true, room: roomAdminView(room, readUsersStore().users, loadGuestStore()) });
    return;
  }

  if (pathname === "/api/admin/rooms/archive") {
    if (room.id === PRINCIPAL_ID) {
      sendJson(res, 400, { error: "A sala principal não pode ser arquivada." });
      return;
    }
    if (room.archivedAt) {
      sendJson(res, 409, { error: "Essa sala já está arquivada." });
      return;
    }
    // Captura as lives antes de marcar a sala como arquivada; depois disso o
    // parser de caminho não reconhece mais o prefixo dela.
    let livePaths = [];
    try {
      livePaths = (await listAllStreams())
        .filter((stream) => stream.roomId === room.id)
        .map((stream) => stream.fullPath);
    } catch { /* motor fora: só limpa o estado local */ }
    room.archivedAt = Date.now();
    writeRoomsStore(store);

    const guestStore = loadGuestStore();
    const book = ensureRoomInvites(guestStore, room.id);
    book.temporary = null;
    book.permanent = null;
    saveGuestStore(guestStore);

    const prefix = `${room.id}/`;
    for (const fullPath of livePaths) {
      deleteThumb(fullPath);
      await kickPath(fullPath);
    }
    for (const map of [stoppedUntil, switchingUntil, viewersByStream, guestsByStream, permanentGuestsByStream, rosterByStream, shareByStream]) {
      for (const key of [...map.keys()]) {
        if (key === room.id || key.startsWith(prefix)) map.delete(key);
      }
    }
    for (const key of [...thumbMiss.keys()]) {
      if (key === room.id || key.startsWith(prefix)) thumbMiss.delete(key);
    }
    try { fs.rmSync(path.join(THUMB_DIR, room.id), { recursive: true, force: true }); } catch { /* sem pasta */ }
    sendJson(res, 200, { ok: true, room: roomAdminView(room, readUsersStore().users, loadGuestStore()) });
    return;
  }

  if (pathname === "/api/admin/rooms/restore") {
    if (!room.archivedAt) {
      sendJson(res, 409, { error: "Essa sala já está ativa." });
      return;
    }
    room.archivedAt = 0;
    writeRoomsStore(store);
    sendJson(res, 200, { ok: true, room: roomAdminView(room, readUsersStore().users, loadGuestStore()) });
    return;
  }

  sendJson(res, 404, { error: "nao encontrado" });
}

// --- token curto de publicação (evita a senha no comando do ffmpeg) --------

const PUBLISH_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

function signPublishToken(user, room, now = Date.now()) {
  const payload = {
    u: user.user,
    pv: userStamp(user),
    rid: room.id,
    exp: now + PUBLISH_TOKEN_TTL_MS,
    scope: "publish",
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto.createHmac("sha256", SESSION_SECRET).update(`p1.${body}`).digest("base64url");
  return { token: `p1.${body}.${sig}`, exp: payload.exp };
}

function verifyPublishToken(raw, now = Date.now()) {
  const text = String(raw || "");
  const parts = text.split(".");
  if (parts.length !== 3 || parts[0] !== "p1") return null;
  const expected = crypto.createHmac("sha256", SESSION_SECRET).update(`p1.${parts[1]}`).digest();
  const given = Buffer.from(parts[2], "base64url");
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  let payload;
  try {
    payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!payload || payload.scope !== "publish" || !payload.u || !payload.rid) return null;
  if (Number(payload.exp) <= now) return null;
  const user = findUser(readUsersStore(), String(payload.u));
  if (!user || userStamp(user) !== payload.pv) return null;
  const room = findActiveRoomById(readRoomsStore(), String(payload.rid));
  if (!room) return null;
  if (user.role === ROLE_ADMIN || !userInRoom(user, room.id)) return null;
  return { user, room };
}

async function handlePublishToken(req, res) {
  const ip = clientIp(req);
  const body = await readJson(req);
  const name = normalizeUserName(body.user);
  const ctx = await publisherAuth(req, res, body, name);
  if (!ctx) return;
  const made = signPublishToken(ctx.account, ctx.room);
  // Quem está na LAN publica por RTMP local com o token; quem vem de fora
  // recebe o host RTMPS. Acesso pelo domínio público via Split DNS também
  // recebe RTMPS, para não cair no RTMP sem TLS.
  const rtmpsHost = resolvedRtmpsHost(req, ip);
  const rtmpsPort = Number(process.env.RTMPS_PORT) || 1936;
  sendJson(res, 200, {
    ok: true,
    token: made.token,
    exp: made.exp,
    room: publicRoom(ctx.room),
    rtmpsHost,
    rtmpsPort,
  });
}

// --- autorização do motor (authMethod: http) -------------------------------

function mtxSecretOk(given) {
  if (!MTX_AUTH_SECRET) return false;
  const a = crypto.createHash("sha256").update(String(given || "")).digest();
  const b = crypto.createHash("sha256").update(MTX_AUTH_SECRET).digest();
  return crypto.timingSafeEqual(a, b);
}

async function handleMtxAuth(req, res, url) {
  if (!MTX_AUTH_SECRET) {
    sendJson(res, 503, { error: "auth do motor não configurada" });
    return;
  }
  const directIp = normalizeIp(req.socket.remoteAddress) || "local";
  // O MediaMTX fala direto com o container do site, sem proxy HTTP. Se veio
  // X-Forwarded-For (ex.: alguém tentando usar o NPM) ou de endereço público,
  // não é o motor: recusa antes de qualquer trabalho ou contagem.
  if (req.headers["x-forwarded-for"] || !isPrivateClientAddress(directIp)) {
    sendJson(res, 403, { error: "origem nao permitida" });
    return;
  }
  if (!mtxSecretOk(url.searchParams.get("secret"))) {
    sendJson(res, 401, { error: "nao autorizado" });
    return;
  }

  const body = await readJson(req);
  const action = String(body.action || "");
  const user = String(body.user || "");
  const password = String(body.password || "");
  const ingestToken = String(body.token || "");
  let allowed = false;
  let publishedPath = "";
  let publishedObs = null;
  let authUser = user;
  const publishIpRaw = normalizeIp(body.ip);
  const publishIp = net.isIP(publishIpRaw) ? publishIpRaw : "unknown";
  const publishFailKey = "mtx-publish:" + publishIp;
  if (action === "publish" && !rateGate(res, mtxPublishLimiter.check(publishFailKey))) return;

  if (action === "publish") {
    // Primeiro tenta a chave de OBS (token na query) e, se não for, o token curto
    // do .exe novo; por último, a senha do .exe antigo. O caminho
    // <sala>/<apelido> manda na conta e na sala.
    try {
      const parsed = splitStreamPath(body.path, readRoomsStore());
      if (parsed) {
        publishedPath = streamPath(parsed.room, parsed.nick);
        const obsUser = ingestToken ? findUserByObsKey(readUsersStore(), ingestToken) : null;
        if (obsUser) {
          allowed = Boolean(
            obsUser.role !== ROLE_ADMIN
            && publishTargetOk(obsUser.user, parsed.nick)
            && userInRoom(obsUser, parsed.room.id),
          );
          if (allowed) {
            publishedObs = { user: obsUser.user, expAt: Number(obsUser.obs?.expAt) || 0 };
            authUser = obsUser.user;
          }
        } else {
          // O MediaMTX devolve o `pass` do RTMP também no campo `token`. Por isso a
          // chave OBS tem que ser só a primeira tentativa: se não casar, o fluxo do
          // .exe (token curto e depois senha) continua valendo.
          const token = verifyPublishToken(password);
          if (token) {
            allowed = Boolean(
              token.user.role !== ROLE_ADMIN
              && normalizeUserName(user) === token.user.user
              && token.room.id === parsed.room.id
              && publishTargetOk(user, parsed.nick)
              && userInRoom(token.user, parsed.room.id),
            );
            if (allowed) authUser = token.user.user;
          } else {
            const users = readUsersStore();
            const account = findUser(users, normalizeUserName(user));
            allowed = Boolean(
              account
              && account.role !== ROLE_ADMIN
              && publishTargetOk(user, parsed.nick)
              && userInRoom(account, parsed.room.id)
              && await userCanPublish(users, account.user, password),
            );
            if (allowed) authUser = account.user;
          }
        }
      }
    } catch {
      allowed = false;
    }
  } else if (action === "read" || action === "api" || action === "metrics" || action === "pprof" || action === "playback") {
    // Leitura e API só pela conta de serviço do site, dentro da rede do compose.
    allowed = Boolean(MTX_USER) && Boolean(MTX_PASSWORD)
      && passwordsMatch(user, MTX_USER) && passwordsMatch(password, MTX_PASSWORD);
  }

  if (!allowed) {
    // Só falha de PUBLICAÇÃO conta no limite, e a chave é o IP de quem tentou
    // publicar (body.ip), nunca o IP do container do motor. Falha de read/api
    // não pode derrubar HLS/streams de ninguém.
    if (action === "publish") mtxPublishLimiter.fail(publishFailKey);
    sendJson(res, 401, { error: "nao autorizado" });
    return;
  }
  if (action === "publish" && publishedPath) {
    ensureObsSessionsLoaded();
    const had = obsSessions.has(publishedPath);
    if (publishedObs && publishedObs.expAt > 0) {
      obsSessions.set(publishedPath, publishedObs);
      persistObsSessions();
    } else if (had) {
      obsSessions.delete(publishedPath);
      persistObsSessions();
    }
  }
  sendJson(res, 200, { ok: true, user: action === "publish" ? normalizeUserName(authUser) : user });
}

function obsRequestHost(req) {
  const forwarded = String(req.headers["x-forwarded-host"] || "");
  const source = trustedProxy(req.socket.remoteAddress) && forwarded ? forwarded : String(req.headers.host || "");
  const raw = source.split(",")[0].trim();
  return raw.replace(/:\d+$/, "");
}

function obsHostIsPrivate(host) {
  const text = String(host || "").toLowerCase().replace(/^\[|\]$/g, "");
  return !text || text === "localhost" || !text.includes(".") || isPrivateClientAddress(text);
}

function resolvedRtmpsHost(req, ip) {
  const configured = String(process.env.RTMPS_HOST || "").trim();
  if (!configured) return "";
  if (!isPrivateClientAddress(ip)) return configured;
  // Na LAN, acesso pelo IP privado usa RTMP local; acesso pelo domínio público
  // (hosts/split DNS) recebe RTMPS para não cair em texto puro.
  const host = obsRequestHost(req);
  return host && !obsHostIsPrivate(host) ? configured : "";
}

function obsPresetEntries(room, account, key, scheme, host, port) {
  const path = streamPath(room, account.user);
  const base = `${scheme}://${host}:${port}/${path}`;
  return [
    {
      roomId: room.id,
      name: room.name,
      scheme,
      label: "Servidor com token (recomendado)",
      server: `${base}?token=${key}`,
      streamKey: "",
    },
    {
      roomId: room.id,
      name: room.name,
      scheme,
      label: "Chave separada (compatibilidade)",
      server: `${base}?token=`,
      streamKey: key,
    },
  ];
}

function obsPresets(account, rooms, key, req) {
  const host = obsRequestHost(req);
  const rtmpsHost = String(process.env.RTMPS_HOST || "").trim();
  const rtmpsPort = Number(process.env.RTMPS_PORT) || 1936;
  const publicHost = rtmpsHost || (obsHostIsPrivate(host) ? "" : host);
  const out = [];
  for (const room of rooms) {
    if (publicHost) out.push(...obsPresetEntries(room, account, key, "rtmps", publicHost, rtmpsPort));
    if (host && obsHostIsPrivate(host)) out.push(...obsPresetEntries(room, account, key, "rtmp", host, 1935));
  }
  return out;
}

function addMonthsClamped(ms, months) {
  const date = new Date(ms);
  const day = date.getDate();
  date.setDate(1);
  date.setMonth(date.getMonth() + months);
  const last = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  date.setDate(Math.min(day, last));
  return date.getTime();
}

function addYearsClamped(ms, years) {
  const date = new Date(ms);
  const day = date.getDate();
  date.setDate(1);
  date.setFullYear(date.getFullYear() + years);
  const last = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  date.setDate(Math.min(day, last));
  return date.getTime();
}

function obsExpiryFromBody(body, now = Date.now()) {
  if (body?.permanent === true) return { expAt: 0 };
  let expAt;
  if (body?.amount !== undefined || body?.unit !== undefined) {
    const amount = Number(body?.amount);
    const unit = String(body?.unit || "d");
    if (!Number.isInteger(amount) || amount < 1) return { error: "Duração inválida." };
    if (unit === "h") {
      if (amount < 1 || amount * 3600000 > OBS_KEY_MAX_TTL_MS) return { error: "Validade máxima de 1 ano." };
      expAt = now + amount * 3600000;
    } else if (unit === "d") {
      if (amount * 86400000 > OBS_KEY_MAX_TTL_MS) return { error: "Validade máxima de 1 ano." };
      expAt = now + amount * 86400000;
    } else if (unit === "m") {
      if (amount > 12) return { error: "Validade máxima de 1 ano." };
      expAt = addMonthsClamped(now, amount);
    } else if (unit === "y") {
      if (amount > 1) return { error: "Validade máxima de 1 ano." };
      expAt = addYearsClamped(now, amount);
    } else {
      return { error: "Unidade inválida." };
    }
  } else {
    const ttl = Number(body?.ttlMs);
    const ttlMs = Number.isFinite(ttl) ? ttl : OBS_KEY_DEFAULT_TTL_MS;
    if (ttlMs < OBS_KEY_MIN_TTL_MS || ttlMs > OBS_KEY_MAX_TTL_MS) {
      return { error: "Validade inválida. Use de 1 hora a 1 ano, ou permanente." };
    }
    expAt = now + Math.round(ttlMs);
  }
  if (expAt - now < OBS_KEY_MIN_TTL_MS) return { error: "Validade mínima de 1 hora." };
  if (expAt - now > OBS_KEY_MAX_TTL_MS) return { error: "Validade máxima de 1 ano." };
  return { expAt };
}

function ensureObsSessionsLoaded() {
  if (obsSessionsLoaded) return;
  obsSessionsLoaded = true;
  const loaded = loadObsSessions(OBS_SESSIONS_FILE);
  if (loaded.corrupt) console.warn("obs-sessions.json invalido: ignorado.");
  const roomsStore = readRoomsStore();
  let users = null;
  try { users = readUsersStore(); } catch { /* sem users.json ainda */ }
  for (const [pathKey, row] of loaded.store) {
    const parsed = splitStreamPath(pathKey, roomsStore);
    if (!parsed || parsed.nick !== row.user) continue;
    if (users && !findUser(users, row.user)) continue;
    obsSessions.set(pathKey, { user: row.user, expAt: row.expAt });
  }
}

function persistObsSessions() {
  saveObsSessions(OBS_SESSIONS_FILE, obsSessions);
}

async function kickAccountLives(name) {
  ensureObsSessionsLoaded();
  let changed = false;
  for (const [path, session] of obsSessions) {
    if (session.user === name) {
      obsSessions.delete(path);
      changed = true;
    }
  }
  if (changed) persistObsSessions();
  try {
    const live = await listAllStreams();
    for (const stream of live) {
      if (stream.name === name) await kickPath(stream.fullPath);
    }
  } catch {
    /* motor fora: a chave já foi alterada */
  }
}

async function sweepExpiredObs() {
  ensureObsSessionsLoaded();
  if (!obsSessions.size) return;
  let live;
  try {
    live = await listAllStreams();
  } catch {
    return;
  }
  const active = new Map(live.map((stream) => [stream.fullPath, stream.name]));
  const now = Date.now();
  let changed = false;
  const expired = [];
  for (const [fullPath, session] of [...obsSessions]) {
    if (!active.has(fullPath) || active.get(fullPath) !== session.user) {
      obsSessions.delete(fullPath);
      changed = true;
      continue;
    }
    if (session.expAt > 0 && now >= session.expAt) {
      obsSessions.delete(fullPath);
      changed = true;
      expired.push(fullPath);
    }
  }
  if (changed) persistObsSessions();
  for (const fullPath of expired) await kickPath(fullPath);
}

const obsExpirySweep = setInterval(() => { void sweepExpiredObs(); }, 15_000);
obsExpirySweep.unref?.();
const chatSweepTimer = setInterval(() => { sweepChat(); }, 60_000);
chatSweepTimer.unref?.();

async function handleObs(req, res, pathname) {
  const session = openSession(req).session;
  if (!session || session.role === "guest") {
    sendJson(res, 401, { error: "sem sessao" });
    return;
  }
  const account = sessionUser(session.u);
  if (!account || !account.hash || account.mustChange) {
    sendJson(res, 403, { error: "Troque a senha antes de usar o OBS.", mustChange: true });
    return;
  }
  const roomsStore = readRoomsStore();
  const rooms = roomsForSession(session, roomsStore);
  const host = obsRequestHost(req);
  const rtmpsHost = String(process.env.RTMPS_HOST || "").trim() || (obsHostIsPrivate(host) ? "" : host);
  // O host efetivo vem de Host/X-Forwarded-Host confiável; o IP privado não
  // impede o domínio público via Split DNS de receber RTMPS.
  const rtmpsPort = Number(process.env.RTMPS_PORT) || 1936;

  if (req.method === "GET" && pathname === "/api/obs") {
    let live = new Set();
    try {
      live = new Set((await listAllStreams()).map((stream) => stream.fullPath));
    } catch {
      /* motor fora: o status de live fica falso */
    }
    sendJson(res, 200, {
      hasKey: Boolean(account.obs?.hash),
      keyAt: Number(account.obs?.at) || 0,
      expAt: Number(account.obs?.expAt) || 0,
      canReveal: Boolean(account.obs?.cipher),
      rooms: rooms.map((room) => {
        const fullPath = streamPath(room, account.user);
        const flags = shareFlags(fullPath);
        return {
          ...room,
          live: live.has(fullPath),
          guestsTemp: flags.guestsTemp,
          guestsPerm: flags.guestsPerm,
        };
      }),
      rtmpsHost,
      rtmpsPort,
      rtmpPort: 1935,
    });
    return;
  }

  if (req.method !== "POST") {
    sendJson(res, 405, { error: "metodo invalido" });
    return;
  }

  const body = await readJson(req);

  if (pathname === "/api/obs/key") {
    const now = Date.now();
    const expiry = obsExpiryFromBody(body, now);
    if (expiry.error) {
      sendJson(res, 400, { error: expiry.error });
      return;
    }
    const made = setUserObsKey(readUsersStore(), account.user, {
      now,
      expAt: expiry.expAt,
      secret: SESSION_SECRET,
    });
    if (made.error) {
      sendJson(res, made.status || 400, { error: made.error });
      return;
    }
    writeUsersStore(made.store);
    await kickAccountLives(account.user);
    const presets = obsPresets(made.user, roomsForSession(session, roomsStore), made.key, req);
    sendJson(res, 200, {
      key: made.key,
      keyAt: Number(made.user.obs?.at) || 0,
      expAt: Number(made.user.obs?.expAt) || 0,
      presets,
    });
    return;
  }

  if (pathname === "/api/obs/reveal") {
    const shown = revealUserObsKey(readUsersStore(), account.user, {
      now: Date.now(),
      secret: SESSION_SECRET,
    });
    if (shown.error) {
      sendJson(res, shown.status || 400, { error: shown.error });
      return;
    }
    sendJson(res, 200, {
      key: shown.key,
      expAt: Number(shown.expAt) || 0,
      presets: obsPresets(account, roomsForSession(session, roomsStore), shown.key, req),
    });
    return;
  }

  if (pathname === "/api/obs/revoke") {
    const revoked = revokeUserObsKey(readUsersStore(), account.user);
    if (revoked.error) {
      sendJson(res, revoked.status || 400, { error: revoked.error });
      return;
    }
    writeUsersStore(revoked.store);
    await kickAccountLives(account.user);
    sendJson(res, 200, { ok: true });
    return;
  }

  if (pathname === "/api/obs/share" || pathname === "/api/obs/stop") {
    const room = body.room ? resolveRoomInput(body.room, roomsStore, true) : findRoomById(roomsStore, PRINCIPAL_ID);
    if (!room || !roomAllows(session, room)) {
      sendJson(res, 403, { error: "sem acesso a esta sala" });
      return;
    }
    const fullPath = streamPath(room, account.user);
    if (pathname === "/api/obs/share") {
      rememberShare(fullPath, asFlag(body.guestsTemp), asFlag(body.guestsPerm));
      const flags = shareFlags(fullPath);
      sendJson(res, 200, {
        ok: true,
        guestsTemp: flags.guestsTemp,
        guestsPerm: flags.guestsPerm,
      });
      return;
    }
    const at = Date.now();
    stoppedUntil.set(fullPath, { at, until: at + 2 * 60 * 1000 });
    ensureObsSessionsLoaded();
    if (obsSessions.delete(fullPath)) persistObsSessions();
    deleteThumb(fullPath);
    await kickPath(fullPath);
    sendJson(res, 200, { ok: true });
    return;
  }

  sendJson(res, 404, { error: "nao encontrado" });
}

// Liveness usado pelo healthcheck do docker-compose: o código de status é do
// site. "motor" é só informativo, com cache curto porque /health é público.
let motorHealthAt = 0;
let motorHealthOk = false;

async function motorIsUp() {
  if (Date.now() - motorHealthAt < 3000) return motorHealthOk;
  let ok = false;
  try {
    const response = await fetch(`${MTX_API_URL}/v3/paths/list?itemsPerPage=1`, {
      headers: { authorization: mtxAuthorization() },
      signal: AbortSignal.timeout(1500),
    });
    ok = response.ok;
    try { await response.body?.cancel(); } catch { /* corpo descartado */ }
  } catch {
    ok = false;
  }
  motorHealthAt = Date.now();
  motorHealthOk = ok;
  return ok;
}

async function handle(req, res) {
  const url = new URL(req.url || "/", "http://localhost");
  const pathname = requestPath(url.pathname);
  if (!pathname) {
    sendJson(res, 400, { error: "caminho invalido" });
    return;
  }

  if (req.method === "POST" && pathname !== "/api/mtx-auth" && !originAllowed(req)) {
    sendJson(res, 403, { error: "origem nao permitida" });
    return;
  }

  if (req.method === "GET" && pathname === "/health") {
    if (!abuseGate(req, res, "health")) return;
    sendJson(res, 200, { ok: true, motor: await motorIsUp() });
    return;
  }

  if (req.method === "GET" && pathname === "/api/version") {
    sendJson(res, 200, { version: APP_VERSION }, { "cache-control": "no-store" });
    return;
  }

  if (req.method === "GET" && pathname === "/api/version/notice") {
    const session = sessionFrom(req);
    if (!session || session.role === "guest") {
      sendJson(res, 401, { error: "sem sessao" });
      return;
    }
    const account = programAccountForSession(session);
    if (!account) {
      sendJson(res, 403, { error: "sem permissao" });
      return;
    }
    const update = appUpdateForAccount(account);
    sendJson(res, 200, { version: APP_VERSION, show: Boolean(update?.show) });
    return;
  }

  if (req.method === "POST" && pathname === "/api/version/ack") {
    const session = sessionFrom(req);
    if (!session || session.role === "guest") {
      sendJson(res, 401, { error: "sem sessao" });
      return;
    }
    const body = await readJson(req);
    if (String(body.version || "") !== APP_VERSION) {
      sendJson(res, 400, { error: "versao invalida" });
      return;
    }
    const store = readUsersStore();
    const account = findUser(store, session.u);
    if (!programEligibleAccount(account)) {
      sendJson(res, 403, { error: "sem permissao" });
      return;
    }
    account.appNoticeVersion = APP_VERSION;
    writeUsersStore(store);
    sendJson(res, 200, { ok: true, version: APP_VERSION });
    return;
  }

  // Link de primeiro acesso: página própria, sem cookie e sem depender do app.js.
  if (req.method === "GET" && pathname.startsWith(FIRST_ACCESS_PAGE)) {
    if (!abuseGate(req, res, "first-access-page")) return;
    const token = firstAccessToken(pathname.slice(FIRST_ACCESS_PAGE.length));
    const account = token ? findFirstAccess(readUsersStore(), token) : null;
    if (!account) {
      res.writeHead(410, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        ...GUARD,
      });
      res.end(`<!DOCTYPE html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Spartan Live</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#3a3a3a;color:#ececec;font-family:"Segoe UI",sans-serif;text-align:center;padding:24px}p{font-size:18px;line-height:1.5;max-width:420px}</style>
<p>Esse link de primeiro acesso já foi usado ou venceu.<br>Peça um novo link ao admin.</p>`);
      return;
    }
    const nonce = crypto.randomBytes(16).toString("base64");
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      ...guardWithNonce(nonce),
    });
    res.end(renderFirstAccessPage(account.user, token, nonce));
    return;
  }

  if (req.method === "POST" && pathname === "/api/login") {
    await handleLogin(req, res);
    return;
  }

  if (req.method === "POST" && pathname === "/api/publisher/publish-token") {
    await handlePublishToken(req, res);
    return;
  }

  if (pathname === "/api/first-access") {
    if (req.method === "GET") {
      if (!abuseGate(req, res, "first-access-info")) return;
      await handleFirstAccessInfo(req, res, url);
      return;
    }
    if (req.method === "POST") {
      await handleFirstAccessSet(req, res);
      return;
    }
  }

  if (
    pathname === "/api/admin/users"
    || pathname === "/api/admin/users/reset"
    || pathname === "/api/admin/users/moderator"
    || pathname === "/api/admin/users/delete"
    || pathname === "/api/admin/users/rooms"
  ) {
    await handleAdminUsers(req, res, pathname);
    return;
  }

  if (
    pathname === "/api/admin/rooms"
    || pathname === "/api/admin/rooms/update"
    || pathname === "/api/admin/rooms/archive"
    || pathname === "/api/admin/rooms/restore"
  ) {
    await handleAdminRooms(req, res, pathname);
    return;
  }

  // O motor chama esta rota (authMethod: http). Fora do segredo não responde nada.
  if (req.method === "POST" && pathname === "/api/mtx-auth") {
    await handleMtxAuth(req, res, url);
    return;
  }

  if (pathname === "/api/obs" || pathname.startsWith("/api/obs/")) {
    await handleObs(req, res, pathname);
    return;
  }

  if (req.method === "GET" && pathname === "/api/settings") {
    sendJson(res, 200, readSettingsStore());
    return;
  }

  if (pathname === "/api/admin/settings") {
    await handleAdminSettings(req, res);
    return;
  }

  if (pathname === "/api/admin/obs" || pathname === "/api/admin/obs/revoke" || pathname === "/api/admin/obs/revoke-all") {
    await handleAdminObs(req, res, pathname);
    return;
  }

  if (pathname === "/api/admin/chat/clear") {
    const staff = requireStaff(req, res);
    if (!staff) return;
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "metodo invalido" });
      return;
    }
    if (staff.isAdmin) {
      clearChatAll();
      logStaffAction(staff.account, "limpou todos os chats");
      sendJson(res, 200, { ok: true });
      return;
    }
    const allowed = roomsForSession(
      { u: staff.account.user, role: staff.account.role },
      readRoomsStore(),
    ).map((room) => room.id);
    if (allowed.length === 0) {
      sendJson(res, 403, { error: "Nenhuma sala disponível para limpar." });
      return;
    }
    clearChatRooms(allowed);
    logStaffAction(staff.account, "limpou chats", `salas=${allowed.join(",")}`);
    sendJson(res, 200, { ok: true, rooms: allowed });
    return;
  }

  if (req.method === "POST" && pathname === "/api/stop") {
    await handleStop(req, res);
    return;
  }

  if (req.method === "POST" && pathname === "/api/thumb") {
    await handleThumb(req, res);
    return;
  }

  if (req.method === "POST" && pathname === "/api/claim") {
    await handleClaim(req, res);
    return;
  }

  if (req.method === "POST" && pathname === "/api/switch") {
    await handleSwitch(req, res);
    return;
  }

  if (req.method === "POST" && pathname === "/api/viewers") {
    const body = await readJson(req);
    const name = String(body.name || "");
    const ctx = await publisherAuth(req, res, body, name);
    if (!ctx) return;
    sendJson(res, 200, {
      ok: true,
      viewers: countViewers(viewersByStream, ctx.fullPath),
      guests: countViewers(guestsByStream, ctx.fullPath),
      permanent: countViewers(permanentGuestsByStream, ctx.fullPath),
      people: listRoster(rosterByStream, ctx.fullPath),
    });
    return;
  }

  if (req.method === "POST" && pathname === "/api/share") {
    const body = await readJson(req);
    const name = String(body.name || "");
    const ctx = await publisherAuth(req, res, body, name);
    if (!ctx) return;
    // accessId 2 = temporário; accessId 3 = permanente
    const allowTemp = pickShareFlag(body, ["allowTemp", "guestsTemp", "temporary", "temp", "guests"]);
    const allowPerm = pickShareFlag(body, ["allowPerm", "guestsPerm", "permanent", "perm"]);
    rememberShare(ctx.fullPath, allowTemp === undefined ? false : allowTemp, allowPerm === undefined ? false : allowPerm);
    const flags = shareFlags(ctx.fullPath);
    sendJson(res, 200, {
      ok: true,
      guestsTemp: flags.guestsTemp,
      guestsPerm: flags.guestsPerm,
      allowTemp: flags.guestsTemp,
      allowPerm: flags.guestsPerm,
    });
    return;
  }

  if (req.method === "POST" && pathname === "/api/logout") {
    sendJson(res, 200, { ok: true }, { "set-cookie": cookieHeader("", req, true) });
    return;
  }

  if (req.method === "GET" && pathname.startsWith("/v/")) {
    if (!abuseGate(req, res, "guest-link")) return;
    const id = pathname.slice("/v/".length);
    const found = /^[\w-]{16,64}$/.test(id) ? findGuestInvite(loadGuestStore(), id) : null;
    if (!found) {
      const data = readSession(cookies(req)[COOKIE]);
      const reason = data?.role === "guest" && data.gid === id
        ? (data.exp < Date.now() ? "expired" : "revoked")
        : "";
      sendGuestGone(res, reason);
      return;
    }
    const invite = found.invite;
    const inviteRoom = findActiveRoomById(readRoomsStore(), found.roomId);
    if (!inviteRoom) {
      sendGuestGone(res, "revoked");
      return;
    }
    const token = signSession(VIEWER_USER || "spartan", Date.now(), {
      role: "guest",
      gid: invite.id,
      kind: found.kind,
      accessId: accessIdFromKind(found.kind),
      exp: invite.exp,
    });
    const left = found.kind === "permanent"
      ? Math.floor(PERMANENT_SESSION_MS / 1000)
      : Math.max(1, Math.ceil((invite.exp - Date.now()) / 1000)) + 24 * 60 * 60;
    res.writeHead(302, {
      Location: roomUrl(inviteRoom),
      "set-cookie": cookieHeader(token, req, false, left),
      "cache-control": "no-store",
      ...GUARD,
    });
    res.end();
    return;
  }

  const roomsStore = readRoomsStore();
  let room = findRoomById(roomsStore, PRINCIPAL_ID);
  let scoped = false;
  let routePath = pathname;
  const firstSegment = pathname.split("/").filter(Boolean)[0] || "";
  if (firstSegment) {
    const candidate = findActiveRoomBySlug(roomsStore, firstSegment);
    if (candidate && candidate.slug) {
      const rest = pathname.slice(firstSegment.length + 1) || "/";
      if (rest === "" || rest === "/" || rest.startsWith("/api/") || rest.startsWith("/hls/")) {
        room = candidate;
        scoped = true;
        routePath = rest || "/";
      } else {
        sendJson(res, 404, { error: "nao encontrado" });
        return;
      }
    }
  }

  const opened = openSession(req);
  const session = opened.session;
  const guest = session?.role === "guest";

  function linkEnded() {
    if (!opened.guestEnded) return false;
    sendJson(res, 401, {
      error: "link acabou",
      guestEnded: true,
      guestEnd: opened.guestEnd || "revoked",
    });
    return true;
  }

  function needsLogin() {
    if (linkEnded()) return true;
    if (!session) {
      sendJson(res, 401, { error: "sem sessao" });
      return true;
    }
    return false;
  }

  function ownerLocked() {
    if (guest) return false;
    const account = sessionUser(session.u);
    if (account && account.hash && !account.mustChange) return false;
    sendJson(res, 403, { error: "Troque a senha antes de entrar.", mustChange: true });
    return true;
  }

  if (req.method === "GET" && ((scoped && routePath === "/api/me") || (!scoped && pathname === "/api/me"))) {
    if (needsLogin()) return;
    const accessId = accessIdOf(session);
    const account = guest ? null : sessionUser(session.u);
    const payload = {
      user: session.u,
      role: guest ? "guest" : (account ? account.role : ROLE_USER),
      kind: guest ? guestInviteKind(session) : "",
      accessId,
      mustChange: guest || !account ? false : Boolean(account.mustChange || !account.hash),
      exp: guest ? session.exp : 0,
      rooms: roomsForSession(session, roomsStore),
      appUpdate: guest ? null : appUpdateForAccount(account),
      canDownload: guest ? false : programEligibleAccount(account),
      moderator: Boolean(!guest && account?.role === ROLE_USER && account.moderator),
    };
    if (scoped) {
      payload.room = publicRoom(room);
      payload.roomAllowed = roomAllows(session, room);
    }
    sendJson(res, 200, payload);
    return;
  }

  if (routePath === "/api/chat" || routePath === "/api/chat/upload" || routePath.startsWith("/api/chat/image/")) {
    if (needsLogin() || ownerLocked()) return;
    if (!requireRoom(session, room, res)) return;
    const identity = guest ? `g:${session.gid}` : `u:${session.u}`;
    const ip = clientIp(req);

    if (req.method === "GET" && routePath === "/api/chat") {
      if (!rateGate(res, chatPollLimiter.take(`chat-poll:${identity}:${ip}`), "Muitas atualizacoes do chat. Espera um pouco.")) return;
      const after = Number(url.searchParams.get("after")) || 0;
      sendJson(res, 200, listChatMessages(room.id, { after }));
      return;
    }

    if (req.method === "POST" && routePath === "/api/chat/upload") {
      if (!rateGate(res, chatUploadLimiter.take(`chat-upload:${identity}:${ip}`), "Muitos anexos. Espera um pouco.")) return;
      const declared = Number(req.headers["content-length"]);
      if (Number.isFinite(declared) && declared > CHAT_CONFIG.maxImageBytes) {
        sendJson(res, 413, { error: "imagem grande demais" });
        return;
      }
      const bytes = await readBytes(req, CHAT_CONFIG.maxImageBytes);
      let filename = "";
      try { filename = decodeURIComponent(String(req.headers["x-chat-filename"] || "")); } catch { filename = ""; }
      try {
        const meta = await addChatUpload({ roomId: room.id, ownerKey: identity, bytes, filename });
        sendJson(res, 200, meta);
      } catch (error) {
        sendJson(res, error.status || 400, { error: error.message || "anexo invalido" });
      }
      return;
    }

    if (req.method === "POST" && routePath === "/api/chat") {
      if (!rateGate(res, chatSendLimiter.take(`chat-send:${identity}:${ip}`), "Muitas mensagens. Espera um pouco.")) return;
      const body = await readJson(req, 32 * 1024);
      const author = guest
        ? { name: cleanNick(body.nick || "") || "Convidado", kind: "guest" }
        : { name: normalizeUserName(session.u), kind: "user" };
      try {
        const message = createChatMessage({
          roomId: room.id,
          ownerKey: identity,
          author,
          text: body.text,
          attachmentIds: body.attachments,
        });
        sendJson(res, 200, { ok: true, message });
      } catch (error) {
        sendJson(res, error.status || 400, { error: error.message || "mensagem invalida" });
      }
      return;
    }

    if (req.method === "GET" && routePath.startsWith("/api/chat/image/")) {
      const id = routePath.slice("/api/chat/image/".length);
      if (!/^[A-Za-z0-9_-]{16,64}$/.test(id)) {
        sendJson(res, 404, { error: "imagem nao encontrada" });
        return;
      }
      const meta = getChatAttachment(id, { roomId: room.id });
      if (!meta) {
        sendJson(res, 404, { error: "imagem nao encontrada" });
        return;
      }
      let body;
      try { body = fs.readFileSync(meta.path); } catch {
        sendJson(res, 404, { error: "imagem nao encontrada" });
        return;
      }
      const download = url.searchParams.get("download") === "1";
      res.writeHead(200, {
        "content-type": meta.mime,
        "content-length": body.length,
        "content-disposition": `${download ? "attachment" : "inline"}; filename="${meta.name.replace(/["\\]/g, "_")}"`,
        "cache-control": "no-store",
        ...GUARD,
      });
      res.end(body);
      return;
    }
    sendJson(res, 405, { error: "metodo invalido" });
    return;
  }

  if (routePath === "/api/guest" || routePath === "/api/guest/revoke") {
    if (linkEnded()) return;
    if (!session || guest) {
      sendJson(res, 401, { error: "sem sessao" });
      return;
    }
    if (!requireRoom(session, room, res)) return;
    if (req.method === "GET" && routePath === "/api/guest") {
      sendJson(res, 200, guestBarPayload(loadGuestStore(), room.id));
      return;
    }
    if (req.method === "POST" && routePath === "/api/guest/revoke") {
      const body = await readJson(req);
      const kind = body.kind === "permanent" ? "permanent" : "temporary";
      const store = loadGuestStore();
      const book = ensureRoomInvites(store, room.id);
      book[kind] = null;
      saveGuestStore(store);
      sendJson(res, 200, guestBarPayload(store, room.id));
      return;
    }
    if (req.method === "POST" && routePath === "/api/guest") {
      const body = await readJson(req);
      const store = loadGuestStore();
      const book = ensureRoomInvites(store, room.id);
      const token = crypto.randomBytes(18).toString("base64url");
      if (body.permanent || body.kind === "permanent") {
        if (book.permanent) {
          sendJson(res, 409, { error: "ja existe um link permanente" });
          return;
        }
        const record = createPermanentGuest(token, Date.now());
        if (!record) {
          sendJson(res, 400, { error: "convite invalido" });
          return;
        }
        book.permanent = record;
        saveGuestStore(store);
        sendJson(res, 200, guestBarPayload(store, room.id));
        return;
      }
      if (book.temporary) {
        sendJson(res, 409, { error: "ja existe um link" });
        return;
      }
      const record = createGuest(body.hours, Date.now(), token);
      if (!record) {
        sendJson(res, 400, { error: "prazo invalido" });
        return;
      }
      book.temporary = record;
      saveGuestStore(store);
      sendJson(res, 200, guestBarPayload(store, room.id));
      return;
    }
    sendJson(res, 405, { error: "metodo invalido" });
    return;
  }

  if (req.method === "POST" && routePath === "/api/password") {
    await handlePassword(req, res);
    return;
  }

  if (req.method === "POST" && routePath === "/api/watch") {
    if (needsLogin()) return;
    if (!requireRoom(session, room, res)) return;
    const body = await readJson(req);
    const nick = cleanNick(body.nick);
    if (!nick) {
      sendJson(res, 400, { error: "apelido obrigatorio" });
      return;
    }
    const names = Array.isArray(body.names) ? body.names : [];
    const accessId = accessIdOf(session);
    const kind = accessId === ACCESS_PERM ? "permanent" : (accessId === ACCESS_TEMP ? "temporary" : (guest ? "temporary" : "owner"));
    const viewerKey = watcherKey(req, guest, kind, guest ? "" : session.u);
    const now = Date.now();
    const book = accessId === ACCESS_OWNER
      ? viewersByStream
      : (accessId === ACCESS_PERM ? permanentGuestsByStream : guestsByStream);
    for (const raw of names) {
      const name = String(raw || "");
      const fullPath = streamPath(room, name);
      if (safeStreamName(name) && guestMaySee(session, fullPath)) {
        touchViewer(book, fullPath, viewerKey, now);
        touchRoster(rosterByStream, fullPath, viewerKey, nick, kind, now);
      }
    }
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === "POST" && routePath === "/api/unwatch") {
    if (needsLogin()) return;
    if (!requireRoom(session, room, res)) return;
    const body = await readJson(req);
    const name = String(body.name || "");
    if (safeStreamName(name)) {
      const fullPath = streamPath(room, name);
      const accessId = accessIdOf(session);
      const kind = accessId === ACCESS_PERM ? "permanent" : (accessId === ACCESS_TEMP ? "temporary" : "");
      const viewerKey = watcherKey(req, guest, kind, guest ? "" : session.u);
      dropViewer(viewersByStream, fullPath, viewerKey);
      dropViewer(guestsByStream, fullPath, viewerKey);
      dropViewer(permanentGuestsByStream, fullPath, viewerKey);
      dropViewer(rosterByStream, fullPath, viewerKey);
    }
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === "GET" && routePath === "/api/audience") {
    if (needsLogin()) return;
    if (guest) {
      sendJson(res, 401, { error: "sem sessao" });
      return;
    }
    if (!requireRoom(session, room, res)) return;
    const now = Date.now();
    const accessId = accessIdOf(session);
    const kind = accessId === ACCESS_PERM ? "permanent" : (accessId === ACCESS_TEMP ? "temporary" : "owner");
    const viewerKey = watcherKey(req, guest, kind, guest ? "" : session.u);
    const names = new Set();
    try {
      for (const stream of await listStreams(room)) names.add(stream.name);
    } catch { /* motor fora: ainda lista quem está pingando */ }
    for (const book of [viewersByStream, guestsByStream, permanentGuestsByStream, rosterByStream]) {
      for (const fullPath of book.keys()) {
        const parsed = splitStreamPath(fullPath, roomsStore);
        if (parsed && parsed.room.id === room.id) names.add(parsed.nick);
      }
    }
    const lives = [...names]
      .filter((name) => safeStreamName(name))
      .sort((a, b) => a.localeCompare(b, "pt-BR"))
      .map((name) => {
        const fullPath = streamPath(room, name);
        const people = listRoster(rosterByStream, fullPath, now, undefined, true)
          .map((row) => ({ nick: row.nick, kind: row.kind, you: row.id === viewerKey }));
        return {
          name,
          you: isLiveOwner(session, guest, name),
          viewers: countViewers(viewersByStream, fullPath, now),
          guests: countViewers(guestsByStream, fullPath, now),
          permanent: countViewers(permanentGuestsByStream, fullPath, now),
          people,
        };
      });
    sendJson(res, 200, { lives });
    return;
  }

  if (req.method === "GET" && routePath === "/api/streams") {
    if (needsLogin() || ownerLocked()) return;
    if (!requireRoom(session, room, res)) return;
    const live = await listStreams(room);
    const stoppedAll = currentStopped(live);
    const stopped = stoppedAll
      .map((fullPath) => {
        const parsed = splitStreamPath(fullPath, roomsStore);
        return parsed && parsed.room.id === room.id ? parsed.nick : "";
      })
      .filter(Boolean);
    const gone = new Set(stoppedAll);
    const now = Date.now();
    // Lives ativas (sem filtro de convidado) — thumb não some se o convidado não pode ver.
    const visibleLive = live.filter((stream) => !gone.has(stream.fullPath));
    const streams = visibleLive
      .filter((stream) => guestMaySee(session, stream.fullPath))
      .map((stream) => ({
        name: stream.name,
        you: isLiveOwner(session, guest, stream.name),
        readyTime: stream.readyTime,
        thumbAt: thumbStamp(stream.fullPath),
        viewers: countViewers(viewersByStream, stream.fullPath, now),
        guests: countViewers(guestsByStream, stream.fullPath, now),
        permanent: countViewers(permanentGuestsByStream, stream.fullPath, now),
      }));
    const switchingAll = collectSwitching(switchingUntil, visibleLive);
    const switching = switchingAll
      .filter((fullPath) => guestMaySee(session, fullPath))
      .map((fullPath) => {
        const parsed = splitStreamPath(fullPath, roomsStore);
        return parsed && parsed.room.id === room.id ? parsed.nick : "";
      })
      .filter(Boolean);
    const switchingKinds = {};
    for (const fullPath of switchingAll) {
      const parsed = splitStreamPath(fullPath, roomsStore);
      if (!parsed || parsed.room.id !== room.id) continue;
      const kind = switchingUntil.get(fullPath)?.kind;
      if (kind) switchingKinds[parsed.nick] = kind;
    }
    sweepThumbsThrottled(visibleLive.map((stream) => stream.fullPath), switchingAll);
    sendJson(res, 200, { streams, stopped, switching, switchingKinds });
    return;
  }

  if (req.method === "GET" && routePath.startsWith("/hls/")) {
    const ip = clientIp(req);
    if (!session) {
      if (!abuseGate(req, res, "hls-anon")) return;
    } else {
      const identity = guest ? `g:${session.gid}` : `u:${session.u}`;
      const sessionKey = `hls:${identity}:${ip}`;
      if (!rateGate(res, hlsIpLimiter.take(`hls-ip:${ip}`), "Muitas requisicoes de video. Espera um pouco.")) return;
      if (!rateGate(res, hlsSessionLimiter.take(sessionKey), "Muitas requisicoes de video. Espera um pouco.")) return;
    }
    if (needsLogin() || ownerLocked()) return;
    if (!requireRoom(session, room, res)) return;
    const pieces = routePath.split("/").filter(Boolean);
    const name = pieces[1] || "";
    const rest = pieces.slice(2).join("/");
    if (!safeStreamName(name) || !safeHlsRest(rest)) {
      sendJson(res, 400, { error: "caminho invalido" });
      return;
    }
    const fullPath = streamPath(room, name);
    if (!guestMaySee(session, fullPath)) {
      sendJson(res, 404, { error: "live indisponivel" });
      return;
    }
    const identity = guest ? `g:${session.gid}` : `u:${session.u}`;
    const activeKey = `hls-active:${identity}:${ip}`;
    const active = hlsActive.get(activeKey) || 0;
    if (active >= HLS_MAX_CONCURRENT) {
      sendJson(res, 429, { error: "Muitas conexoes de video. Espera um pouco." }, { "retry-after": "1" });
      return;
    }
    hlsActive.set(activeKey, active + 1);
    res.once("close", () => {
      const left = (hlsActive.get(activeKey) || 1) - 1;
      if (left <= 0) hlsActive.delete(activeKey);
      else hlsActive.set(activeKey, left);
    });
    await proxyHls(req, res, fullPath, rest, safeHlsSearch(url.search));
    return;
  }

  if (req.method === "GET" && routePath.startsWith("/api/thumb/")) {
    if (needsLogin() || ownerLocked()) return;
    if (!requireRoom(session, room, res)) return;
    const name = routePath.slice("/api/thumb/".length);
    const fullPath = streamPath(room, name);
    if (!guestMaySee(session, fullPath)) {
      sendJson(res, 404, { error: "sem imagem" });
      return;
    }
    const filePath = thumbFile(fullPath);
    if (!filePath || !fs.existsSync(filePath)) {
      sendJson(res, 404, { error: "sem imagem" });
      return;
    }
    const body = fs.readFileSync(filePath);
    res.writeHead(200, {
      "content-type": "image/jpeg",
      "content-length": body.length,
      "cache-control": "no-store",
      ...GUARD,
    });
    res.end(body);
    return;
  }

  if ((req.method === "GET" || req.method === "HEAD") && pathname === "/download/SpartanLive.exe") {
    if (linkEnded()) return;
    if (!session || guest) {
      sendJson(res, 401, { error: "sem sessao" });
      return;
    }
    if (!programAccountForSession(session)) {
      sendJson(res, 403, { error: "sem permissao" });
      return;
    }
    const file = publisherDownload();
    if (!file) {
      sendJson(res, 404, { error: "programa indisponivel" });
      return;
    }
    res.writeHead(req.method === "HEAD" ? 200 : 200, {
      "content-type": "application/octet-stream",
      "content-length": file.size,
      "content-disposition": 'attachment; filename="SpartanLive.exe"',
      "cache-control": "no-store",
      ...GUARD,
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    fs.createReadStream(file.path).pipe(res);
    return;
  }

  if ((req.method === "GET" || req.method === "HEAD") && STATIC[routePath]) {
    const item = STATIC[routePath];
    const asset = staticAsset(item);
    const base = {
      "cache-control": item.cache,
      etag: asset.etag,
      vary: "Accept-Encoding",
      ...GUARD,
    };
    const tags = String(req.headers["if-none-match"] || "");
    const notModified = tags
      && (tags.trim() === "*" || tags.split(",").some((tag) => tag.trim() === asset.etag));
    if (notModified) {
      // Revalidar virou 304 de poucos bytes: o navegador não rebaixa 100 KB de app.js à toa.
      res.writeHead(304, base);
      res.end();
      return;
    }
    const coding = pickEncoding(req.headers["accept-encoding"], asset.compressible);
    const body = coding === "identity" ? asset.body : compressed(asset, coding);
    const headers = {
      ...base,
      "content-type": item.type,
      "content-length": body.length,
    };
    if (coding !== "identity") headers["content-encoding"] = coding;
    res.writeHead(200, headers);
    res.end(req.method === "HEAD" ? undefined : body);
    return;
  }

  sendJson(res, 404, { error: "nao encontrado" });
}

export function onRequest(req, res) {
  if (isHttpsRequest(req)) res.setHeader("strict-transport-security", "max-age=15552000");
  handle(req, res).catch((error) => {
    const offline = error?.cause?.code === "ECONNREFUSED" || error?.message === "fetch failed";
    const status = error.status || (offline ? 502 : 500);
    if (status >= 500) console.error(error.message || error);
    if (res.headersSent || res.writableEnded) return;
    sendJson(res, status, {
      error: status === 502 ? "O motor de vídeo não respondeu." : "Erro interno.",
    });
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  if (!VIEWER_USER || !SESSION_SECRET || !MTX_USER || !MTX_PASSWORD) {
    console.error("Faltam variaveis de ambiente do site.");
    process.exit(1);
  }
  if (SESSION_SECRET.length < 32 || (MTX_AUTH_SECRET && MTX_AUTH_SECRET.length < 32)) {
    console.error("SESSION_SECRET e MTX_AUTH_SECRET precisam ter ao menos 32 caracteres.");
    process.exit(1);
  }
  ensureDataDir();
  clearChatAll();
  const server = http.createServer(onRequest);
  server.requestTimeout = 120000;
  server.headersTimeout = 15000;
  server.keepAliveTimeout = 5000;
  server.maxHeadersCount = 100;
  server.listen(PORT, "0.0.0.0", () => {
    console.log(`spartan-live-site na porta ${PORT}`);
  });
}
