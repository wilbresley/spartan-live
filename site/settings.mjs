import fs from "node:fs";
import path from "node:path";

export const SETTING_KEYS = Object.freeze([
  "gridNames",
  "chimes",
  "gifs",
  "theaterAuto",
  "viewerCounts",
]);

export const DEFAULT_SETTINGS = Object.freeze({
  gridNames: true,
  chimes: true,
  gifs: true,
  theaterAuto: true,
  viewerCounts: true,
});

export function normalizeSettings(raw) {
  const out = { ...DEFAULT_SETTINGS };
  if (!raw || typeof raw !== "object") return out;
  for (const key of SETTING_KEYS) {
    if (typeof raw[key] === "boolean") out[key] = raw[key];
  }
  return out;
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

export function loadSettings(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    return { store: normalizeSettings(raw), created: false };
  } catch (error) {
    if (error?.code === "ENOENT") return { store: { ...DEFAULT_SETTINGS }, created: true };
    quarantine(file);
    return { store: { ...DEFAULT_SETTINGS }, created: true };
  }
}

export function saveSettings(file, store) {
  const clean = normalizeSettings(store);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(clean, null, 2), { mode: 0o600 });
  fs.renameSync(temp, file);
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* volume sem POSIX */
  }
  return clean;
}
