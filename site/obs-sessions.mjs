import fs from "node:fs";
import path from "node:path";

export const MAX_OBS_SESSIONS = 512;
export const MAX_OBS_SESSIONS_BYTES = 64 * 1024;

const PATH_RE = /^[a-z0-9_-]{2,32}(?:\/[a-z0-9_-]{2,32})?$/;
const USER_RE = /^[a-z0-9_-]{2,24}$/;

function validEntry(pathKey, row) {
  if (typeof pathKey !== "string" || !PATH_RE.test(pathKey)) return null;
  if (!row || typeof row !== "object") return null;
  const user = typeof row.user === "string" ? row.user.toLowerCase() : "";
  if (!USER_RE.test(user)) return null;
  const expAt = Number(row.expAt);
  if (!Number.isFinite(expAt) || expAt <= 0) return null;
  return { user, expAt: Math.round(expAt) };
}

export function normalizeObsSessions(raw) {
  const out = new Map();
  if (raw instanceof Map) {
    for (const [pathKey, row] of raw) {
      const entry = validEntry(pathKey, row);
      if (!entry) continue;
      out.set(pathKey, entry);
      if (out.size >= MAX_OBS_SESSIONS) break;
    }
    return out;
  }
  const source = raw && typeof raw === "object" && raw.sessions && typeof raw.sessions === "object"
    ? raw.sessions
    : raw;
  if (!source || typeof source !== "object" || Array.isArray(source)) return out;
  for (const [pathKey, row] of Object.entries(source)) {
    const entry = validEntry(pathKey, row);
    if (!entry) continue;
    out.set(pathKey, entry);
    if (out.size >= MAX_OBS_SESSIONS) break;
  }
  return out;
}

function corruptFile(file) {
  const target = `${file}.corrupt`;
  try {
    fs.rmSync(target, { force: true });
    fs.renameSync(file, target);
  } catch {
    try { fs.rmSync(file, { force: true }); } catch { /* nada a fazer */ }
  }
}

export function loadObsSessions(file) {
  let raw = "";
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > MAX_OBS_SESSIONS_BYTES) {
      corruptFile(file);
      return { store: new Map(), corrupt: true };
    }
    raw = fs.readFileSync(file, "utf8");
    const data = JSON.parse(raw);
    return { store: normalizeObsSessions(data), corrupt: false };
  } catch (error) {
    if (error?.code === "ENOENT") return { store: new Map(), corrupt: false };
    if (raw || fs.existsSync(file)) corruptFile(file);
    return { store: new Map(), corrupt: true };
  }
}

export function saveObsSessions(file, store) {
  const clean = normalizeObsSessions(store);
  if (clean.size > MAX_OBS_SESSIONS) {
    const trimmed = new Map([...clean.entries()].slice(0, MAX_OBS_SESSIONS));
    clean.clear();
    for (const pair of trimmed) clean.set(pair[0], pair[1]);
  }
  let body = JSON.stringify({ version: 1, sessions: Object.fromEntries(clean) });
  if (Buffer.byteLength(body, "utf8") > MAX_OBS_SESSIONS_BYTES) {
    const trimmed = new Map();
    for (const pair of clean) {
      const next = JSON.stringify({ version: 1, sessions: Object.fromEntries([...trimmed, pair]) });
      if (Buffer.byteLength(next, "utf8") > MAX_OBS_SESSIONS_BYTES) break;
      trimmed.set(pair[0], pair[1]);
    }
    clean.clear();
    for (const pair of trimmed) clean.set(pair[0], pair[1]);
    body = JSON.stringify({ version: 1, sessions: Object.fromEntries(clean) });
  }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.tmp`;
    fs.writeFileSync(temp, body, { mode: 0o600 });
    fs.renameSync(temp, file);
    try { fs.chmodSync(file, 0o600); } catch { /* volume sem POSIX */ }
    return true;
  } catch {
    return false;
  }
}
