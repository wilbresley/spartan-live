import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  hashPassword,
  passwordStamp,
  verifyDummyPasswordAsync,
  verifyPassword,
  verifyPasswordAsync,
} from "./password.mjs";

// Apelido de tela e nome de usuário são a mesma coisa: quem transmite entra com o
// próprio nome e a grade mostra esse nome. Por isso o formato é o mesmo do antigo
// apelido ASCII que o programa e o site já exigem.
export const USER_RE = /^[a-z0-9_-]{2,24}$/;
export const ROOM_ID_RE = /^[a-z0-9_-]{2,32}$/;
export const PRINCIPAL_ROOM_ID = "principal";
export const ROLE_ADMIN = "admin";
export const ROLE_USER = "user";
export const FIRST_ACCESS_TTL_MS = 24 * 60 * 60 * 1000;
export const FIRST_ACCESS_PAGE = "/p/";
export const OBS_KEY_DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const OBS_KEY_MIN_TTL_MS = 60 * 60 * 1000;
export const OBS_KEY_MAX_TTL_MS = 366 * 24 * 60 * 60 * 1000;
export const MIN_PASSWORD = 12;
export const MAX_PASSWORD = 128;
// Senhas que qualquer um tenta primeiro. A lista pega o óbvio e padrões comuns;
// comprimento + blocklist protege mais que exigir símbolo/maiúscula.
const BLOCKED = new Set([
  "spartanadmin",
  "mudar@123",
  "mudar123",
  "mudar1234",
  "senha123",
  "senha1234",
  "password",
  "password123",
  "12345678",
  "123456789",
  "1234567890",
  "123456789012",
  "admin123",
  "admin1234",
  "spartan123",
  "qwerty123",
  "qwertyuiop",
  "senha1234567",
]);

export function normalizeUserName(raw) {
  return String(raw || "").trim().toLowerCase();
}

export function sanitizeRoomIds(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const id = String(item || "").trim().toLowerCase();
    if (id !== PRINCIPAL_ROOM_ID && !ROOM_ID_RE.test(id)) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export function userInRoom(user, roomId) {
  const id = String(roomId || "");
  if (!id || !user) return false;
  if (user.role === ROLE_ADMIN) return true;
  return sanitizeRoomIds(user.rooms).includes(id);
}

export function validUserName(name) {
  return USER_RE.test(normalizeUserName(name));
}

export function emptyStore() {
  return { version: 1, users: [] };
}

function looksLikeHash(record) {
  if (!record || typeof record !== "object") return false;
  if (typeof record.salt !== "string" || typeof record.hash !== "string") return false;
  return Buffer.from(record.salt, "base64url").length >= 8
    && Buffer.from(record.hash, "base64url").length >= 16;
}

export function hashToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("base64url");
}

export function newToken() {
  return crypto.randomBytes(32).toString("base64url");
}

// Chave de ingestão do OBS: mesmo tamanho do token de primeiro acesso, mas com
// ciclo de vida próprio. O servidor guarda só o SHA-256; a chave aparece uma vez.
export function newObsKey() {
  return newToken();
}

export function hashObsKey(key) {
  return hashToken(key);
}

function obsCipherKey(secret) {
  return crypto.createHash("sha256").update("spartan-obs-key:" + String(secret || "")).digest();
}

export function encryptObsKey(key, secret = process.env.SESSION_SECRET || "") {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", obsCipherKey(secret), iv);
  const body = Buffer.concat([cipher.update(String(key), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv.toString("base64url"), tag.toString("base64url"), body.toString("base64url")].join(".");
}

export function decryptObsKey(ciphertext, secret = process.env.SESSION_SECRET || "") {
  const parts = String(ciphertext || "").split(".");
  if (parts.length !== 3) return "";
  try {
    const iv = Buffer.from(parts[0], "base64url");
    const tag = Buffer.from(parts[1], "base64url");
    const body = Buffer.from(parts[2], "base64url");
    const decipher = crypto.createDecipheriv("aes-256-gcm", obsCipherKey(secret), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
  } catch {
    return "";
  }
}

function looksLikeObsHash(value) {
  return typeof value === "string" && Buffer.from(value, "base64url").length === 32;
}

function normalizeObsRecord(raw, now = Date.now()) {
  if (!looksLikeObsHash(raw?.hash)) return null;
  const expAt = Number(raw?.expAt) || 0;
  return {
    hash: raw.hash,
    at: Number(raw?.at) || 0,
    expAt: expAt > 0 ? expAt : 0,
    ...(typeof raw?.cipher === "string" && raw.cipher ? { cipher: raw.cipher } : {}),
  };
}

export function setUserObsKey(store, name, options = {}) {
  let now = Date.now();
  let ttlMs = OBS_KEY_DEFAULT_TTL_MS;
  let expAt = null;
  let secret = process.env.SESSION_SECRET || "";
  if (typeof options === "number") {
    now = options;
  } else if (options && typeof options === "object") {
    if (Number.isFinite(Number(options.now))) now = Number(options.now);
    if (options.expAt !== undefined) expAt = Number(options.expAt) || 0;
    if (options.ttlMs !== undefined) ttlMs = Number(options.ttlMs);
    if (typeof options.secret === "string") secret = options.secret;
  }
  const user = findUser(store, name);
  if (!user) return { store, error: "usuário não encontrado", status: 404 };
  if (user.role === ROLE_ADMIN) {
    return { store, error: "A conta admin não pode gerar nem publicar com chave OBS.", status: 409 };
  }
  if (!looksLikeHash(user) || user.mustChange) {
    return { store, error: "Defina a senha da conta antes de gerar a chave do OBS.", status: 409 };
  }
  let expires = expAt;
  if (expires === null) {
    if (!Number.isFinite(ttlMs) || ttlMs < OBS_KEY_MIN_TTL_MS || ttlMs > OBS_KEY_MAX_TTL_MS) {
      return { store, error: "Validade inválida. Use de 1 hora a 1 ano, ou permanente.", status: 400 };
    }
    expires = now + Math.round(ttlMs);
  } else if (expires !== 0 && (expires <= now || expires - now > OBS_KEY_MAX_TTL_MS)) {
    return { store, error: "Validade inválida. Use de 1 hora a 1 ano, ou permanente.", status: 400 };
  }
  const key = newObsKey();
  user.obs = {
    hash: hashObsKey(key),
    cipher: encryptObsKey(key, secret),
    at: now,
    expAt: expires,
  };
  return { store, user, key, expAt: expires };
}

export function revealUserObsKey(store, name, options = {}) {
  const now = Number(options?.now) || Date.now();
  const secret = typeof options?.secret === "string" ? options.secret : (process.env.SESSION_SECRET || "");
  const user = findUser(store, name);
  if (!user) return { store, error: "usuário não encontrado", status: 404 };
  if (!user.obs?.hash) return { store, error: "Essa conta não tem chave do OBS.", status: 404 };
  if (user.obs.expAt > 0 && now >= user.obs.expAt) {
    return { store, error: "A chave do OBS expirou. Gere uma nova.", status: 410 };
  }
  const key = decryptObsKey(user.obs.cipher, secret);
  if (!key) {
    return {
      store,
      error: "Essa chave foi criada antes do Visualizar e não pode ser mostrada. Gere uma nova.",
      status: 409,
    };
  }
  return { store, user, key, expAt: Number(user.obs.expAt) || 0 };
}

export function revokeUserObsKey(store, name) {
  const user = findUser(store, name);
  if (!user) return { store, error: "usuário não encontrado", status: 404 };
  delete user.obs;
  return { store, user };
}

// Procura a conta pela chave em tempo constante. A conta só vale para publicar se
// ainda tiver senha, não estiver no primeiro acesso e a chave não tiver expirado.
export function findUserByObsKey(store, key, now = Date.now()) {
  const given = String(key || "");
  if (given.length < 20 || !Array.isArray(store?.users)) return null;
  const wanted = Buffer.from(hashObsKey(given), "base64url");
  let found = null;
  for (const user of store.users) {
    const stored = user?.obs?.hash;
    if (!looksLikeObsHash(stored)) continue;
    const expected = Buffer.from(stored, "base64url");
    if (expected.length !== wanted.length) continue;
    if (crypto.timingSafeEqual(expected, wanted)) found = user;
  }
  if (!found || !looksLikeHash(found) || found.mustChange) return null;
  const expAt = Number(found.obs?.expAt) || 0;
  if (expAt > 0 && now >= expAt) return null;
  return found;
}

export function firstAccessPath(token) {
  return `${FIRST_ACCESS_PAGE}${token}`;
}

function tokenMatches(user, token) {
  const stored = user?.first?.hash;
  const given = String(token || "");
  if (typeof stored !== "string" || !stored || given.length < 16) return false;
  const a = Buffer.from(stored);
  const b = Buffer.from(hashToken(given));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function findUser(store, name) {
  const wanted = normalizeUserName(name);
  if (!wanted || !Array.isArray(store?.users)) return null;
  return store.users.find((item) => item?.user === wanted) || null;
}

export function adminCount(store) {
  return (store?.users || []).filter((item) => item?.role === ROLE_ADMIN).length;
}

// O que pode sair para a tela: nunca salt, hash ou hash do token.
export function publicUser(user, now = Date.now()) {
  const first = user?.first;
  const usable = Boolean(first && typeof first.exp === "number" && first.exp > now && !user?.hash);
  return {
    user: user?.user || "",
    role: user?.role === ROLE_ADMIN ? ROLE_ADMIN : ROLE_USER,
    moderator: user?.role !== ROLE_ADMIN && Boolean(user?.moderator),
    hasPassword: Boolean(user?.hash),
    mustChange: Boolean(user?.mustChange),
    createdAt: Number(user?.createdAt || 0),
    lastLoginAt: Number(user?.lastLoginAt || 0),
    firstAccessExp: usable ? Number(first.exp) : 0,
    firstAccessUsable: usable,
    hasObsKey: Boolean(user?.obs?.hash),
    obsKeyAt: Number(user?.obs?.at) || 0,
    obsKeyExp: Number(user?.obs?.expAt) || 0,
    obsCanReveal: Boolean(user?.obs?.cipher),
    rooms: sanitizeRoomIds(user?.rooms),
  };
}

export function checkPassword(userName, plain) {
  const text = String(plain || "");
  if (text.length < MIN_PASSWORD) return `A senha precisa ter pelo menos ${MIN_PASSWORD} caracteres.`;
  if (text.length > MAX_PASSWORD) return `A senha não pode passar de ${MAX_PASSWORD} caracteres.`;
  const name = normalizeUserName(userName);
  const lower = text.toLowerCase();
  if (lower === name || (name.length >= 4 && lower.includes(name))) {
    return "A senha não pode ser ou conter o seu nome de usuário.";
  }
  if (BLOCKED.has(lower)) return "Essa senha é fácil de adivinhar. Escolha outra.";
  return "";
}

export function setUserPassword(store, name, plain, now = Date.now()) {
  const user = findUser(store, name);
  if (!user) return { store, error: "usuário não encontrado", status: 404 };
  const problem = checkPassword(user.user, plain);
  if (problem) return { store, error: problem, status: 400 };
  Object.assign(user, hashPassword(plain), {
    mustChange: false,
    passwordAt: now,
    first: null,
  });
  return { store, user };
}

export function verifyUserLogin(store, name, plain, now = Date.now()) {
  const user = findUser(store, name);
  if (!user) return { ok: false, reason: "user" };
  // Conta criada e link não usado: não existe senha para conferir. A resposta para
  // quem tenta entrar continua sendo a mesma de senha errada.
  if (!looksLikeHash(user)) return { ok: false, reason: "nopass" };
  if (!verifyPassword(String(plain || ""), user)) return { ok: false, reason: "pass" };
  user.lastLoginAt = now;
  return { ok: true, user };
}

export async function verifyUserLoginAsync(store, name, plain, now = Date.now()) {
  const user = findUser(store, name);
  if (!user) {
    await verifyDummyPasswordAsync(plain);
    return { ok: false, reason: "user" };
  }
  if (!looksLikeHash(user)) {
    await verifyDummyPasswordAsync(plain);
    return { ok: false, reason: "nopass" };
  }
  if (!(await verifyPasswordAsync(String(plain || ""), user))) return { ok: false, reason: "pass" };
  user.lastLoginAt = now;
  return { ok: true, user };
}

// Credencial de transmissão: é o mesmo usuário e a mesma senha do site.
export function publishAllowed(store, name, plain) {
  const user = findUser(store, name);
  if (!user || !looksLikeHash(user) || user.mustChange) return false;
  return verifyPassword(String(plain || ""), user);
}

export async function publishAllowedAsync(store, name, plain) {
  const user = findUser(store, name);
  if (!user || !looksLikeHash(user) || user.mustChange) {
    await verifyDummyPasswordAsync(plain);
    return false;
  }
  return verifyPasswordAsync(String(plain || ""), user);
}

export function userStamp(user) {
  return passwordStamp(user);
}

function issueToken(user, now, ttl) {
  const token = newToken();
  user.first = { hash: hashToken(token), exp: now + ttl, at: now };
  return token;
}

export function createUser(store, name, {
  role = ROLE_USER,
  now = Date.now(),
  ttl = FIRST_ACCESS_TTL_MS,
  rooms = [PRINCIPAL_ROOM_ID],
} = {}) {
  const user = normalizeUserName(name);
  if (!validUserName(user)) {
    return { store, error: "O nome precisa ter de 2 a 24 letras, números, _ ou -", status: 400 };
  }
  if (findUser(store, user)) return { store, error: "Já existe um usuário com esse nome.", status: 409 };
  if (!Array.isArray(rooms)) return { store, error: "Lista de salas inválida.", status: 400 };
  const record = {
    user,
    role: role === ROLE_ADMIN ? ROLE_ADMIN : ROLE_USER,
    moderator: false,
    mustChange: false,
    createdAt: now,
    passwordAt: 0,
    lastLoginAt: 0,
    rooms: sanitizeRoomIds(rooms),
    appNoticeVersion: "",
  };
  const token = issueToken(record, now, ttl);
  store.users.push(record);
  return { store, user: record, token };
}

// Redefinir = apagar a senha e emitir um link novo. A senha antiga para de valer na
// hora (sessões caem pela marca e o publish é recusado no próximo pedido).
export function resetUserPassword(store, name, { now = Date.now(), ttl = FIRST_ACCESS_TTL_MS } = {}) {
  const user = findUser(store, name);
  if (!user) return { store, error: "usuário não encontrado", status: 404 };
  delete user.salt;
  delete user.hash;
  delete user.n;
  delete user.r;
  delete user.p;
  delete user.obs;
  user.mustChange = false;
  user.passwordAt = 0;
  const token = issueToken(user, now, ttl);
  return { store, user, token };
}

export function setUserRooms(store, name, rooms, now = Date.now()) {
  const user = findUser(store, name);
  if (!user) return { store, error: "usuário não encontrado", status: 404 };
  if (!Array.isArray(rooms)) return { store, error: "Lista de salas inválida.", status: 400 };
  user.rooms = sanitizeRoomIds(rooms);
  user.roomsAt = now;
  return { store, user };
}

export function setUserModerator(store, name, moderator) {
  const user = findUser(store, name);
  if (!user) return { store, error: "usuário não encontrado", status: 404 };
  if (user.role === ROLE_ADMIN) {
    return { store, error: "O admin já tem todas as permissões.", status: 409 };
  }
  user.moderator = Boolean(moderator);
  return { store, user };
}

export function deleteUser(store, name) {
  const user = findUser(store, name);
  if (!user) return { store, error: "usuário não encontrado", status: 404 };
  if (user.role === ROLE_ADMIN && adminCount(store) <= 1) {
    return { store, error: "O último admin não pode ser excluído.", status: 409 };
  }
  store.users = store.users.filter((item) => item !== user);
  return { store, removed: user };
}

export function findFirstAccess(store, token, now = Date.now()) {
  if (!Array.isArray(store?.users)) return null;
  for (const user of store.users) {
    if (!tokenMatches(user, token)) continue;
    if (!user.first || typeof user.first.exp !== "number" || user.first.exp <= now) return null;
    return user;
  }
  return null;
}

export function redeemFirstAccess(store, token, plain, now = Date.now()) {
  const user = findFirstAccess(store, token, now);
  if (!user) return { store, error: "Esse link já foi usado ou venceu.", status: 410 };
  const problem = checkPassword(user.user, plain);
  if (problem) return { store, error: problem, status: 400 };
  Object.assign(user, hashPassword(plain), {
    mustChange: false,
    passwordAt: now,
    first: null,
    lastLoginAt: now,
  });
  return { store, user };
}

function normalizeRecord(raw, fallbackNow) {
  if (!raw || typeof raw !== "object") return null;
  const user = normalizeUserName(raw.user);
  if (!validUserName(user)) return null;
  const role = raw.role === ROLE_ADMIN ? ROLE_ADMIN : ROLE_USER;
  const record = {
    user,
    role,
    moderator: role !== ROLE_ADMIN && raw.moderator === true,
    mustChange: Boolean(raw.mustChange),
    createdAt: Number(raw.createdAt) || fallbackNow,
    passwordAt: Number(raw.passwordAt) || 0,
    lastLoginAt: Number(raw.lastLoginAt) || 0,
    rooms: Array.isArray(raw.rooms) ? sanitizeRoomIds(raw.rooms) : [PRINCIPAL_ROOM_ID],
    appNoticeVersion: typeof raw.appNoticeVersion === "string" ? raw.appNoticeVersion.slice(0, 32) : "",
  };
  if (looksLikeHash(raw)) {
    record.salt = raw.salt;
    record.hash = raw.hash;
    record.n = Number(raw.n) || 16384;
    record.r = Number(raw.r) || 8;
    record.p = Number(raw.p) || 1;
  }
  if (raw.first && typeof raw.first.hash === "string" && typeof raw.first.exp === "number") {
    record.first = { hash: raw.first.hash, exp: raw.first.exp, at: Number(raw.first.at) || 0 };
  }
  const obs = normalizeObsRecord(raw.obs);
  if (obs) record.obs = obs;
  return record;
}

export function normalizeStore(raw, now = Date.now()) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.users)) return null;
  const users = [];
  const seen = new Set();
  for (const item of raw.users) {
    const record = normalizeRecord(item, now);
    if (!record || seen.has(record.user)) continue;
    seen.add(record.user);
    users.push(record);
  }
  if (users.length === 0) return null;
  return { version: 1, users };
}

function writeStore(file, store) {
  const clean = {
    version: 1,
    users: store.users.map((user) => ({ ...user })),
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(clean), { mode: 0o600 });
  fs.renameSync(temp, file);
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* o volume do Windows não aceita esse modo */
  }
  return clean;
}

export function saveUsers(file, store) {
  const clean = writeStore(file, store);
  store.users = clean.users;
  return store;
}

// Guarda o arquivo ruim de lado antes de recriar, igual ao password.json.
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

function readLegacy(legacyFile, now) {
  if (!legacyFile) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(legacyFile, "utf8"));
    if (!looksLikeHash(raw)) return null;
    return {
      user: normalizeUserName(raw.user) || "",
      salt: raw.salt,
      hash: raw.hash,
      n: Number(raw.n) || 16384,
      r: Number(raw.r) || 8,
      p: Number(raw.p) || 1,
      mustChange: Boolean(raw.mustChange),
      now,
    };
  } catch {
    return null;
  }
}

// Primeiro admin do servidor. Se já existe um password.json (instalação antiga), ele
// herda a senha atual para ninguém ficar trancado para fora no deploy. Se é instalação
// nova, nasce com senha aleatória que aparece uma vez e a troca obrigatória.
function bootstrapAdmin(adminUser, legacy) {
  const user = {
    user: adminUser,
    role: ROLE_ADMIN,
    mustChange: true,
    createdAt: legacy?.now || Date.now(),
    passwordAt: legacy?.now || 0,
    lastLoginAt: 0,
    rooms: [PRINCIPAL_ROOM_ID],
  };
  if (legacy) {
    user.salt = legacy.salt;
    user.hash = legacy.hash;
    user.n = legacy.n;
    user.r = legacy.r;
    user.p = legacy.p;
    user.mustChange = legacy.mustChange;
    return { user, initialPassword: "" };
  }
  const initialPassword = crypto.randomBytes(9).toString("hex");
  Object.assign(user, hashPassword(initialPassword));
  return { user, initialPassword };
}

/**
 * Lê (ou cria) o users.json. Devolve também a senha inicial do admin quando ela
 * acabou de ser gerada — quem chama deve mostrar uma vez e não guardar.
 */
export function loadUsers(file, { adminUser = "spartan", legacyFile = "", now = Date.now() } = {}) {
  const admin = validUserName(adminUser) ? normalizeUserName(adminUser) : "spartan";
  if (fs.existsSync(file)) {
    let raw = null;
    try {
      raw = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      raw = null;
    }
    const store = normalizeStore(raw, now);
    if (store) {
      // Sem admin ninguém administra: promove o mais antigo em vez de apagar a lista.
      if (adminCount(store) === 0) {
        const first = [...store.users].sort((a, b) => a.createdAt - b.createdAt)[0];
        if (first) first.role = ROLE_ADMIN;
      }
      return { store, initialPassword: "" };
    }
    const backup = quarantine(file);
    console.warn(
      `users.json invalido${backup ? ` (guardado em ${path.basename(backup)})` : ""}; recriando.`,
    );
  }
  const legacy = readLegacy(legacyFile, now);
  const { user, initialPassword } = bootstrapAdmin(admin, legacy);
  const store = { version: 1, users: [user] };
  saveUsers(file, store);
  return { store, initialPassword };
}

