export const MAX_GRID_ORDER = 64;
const NAME_RE = /^[a-zA-Z0-9_-]{1,32}$/;

export function normalizeGridOrder(raw) {
  const source = Array.isArray(raw) ? raw : [];
  const out = [];
  const seen = new Set();
  for (const item of source) {
    const name = typeof item === "string" ? item.trim() : "";
    if (!NAME_RE.test(name) || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
    if (out.length >= MAX_GRID_ORDER) break;
  }
  return out;
}

export function orderNames(current, saved) {
  const wanted = normalizeGridOrder(saved);
  const present = [];
  const seen = new Set();
  for (const item of Array.isArray(current) ? current : []) {
    const name = typeof item === "string" ? item.trim() : "";
    if (!NAME_RE.test(name) || seen.has(name)) continue;
    seen.add(name);
    present.push(name);
  }
  const presentSet = new Set(present);
  const ordered = wanted.filter((name) => presentSet.has(name));
  for (const name of present) {
    if (!ordered.includes(name)) ordered.push(name);
  }
  return ordered;
}

export function moveName(list, moving, target) {
  const arr = normalizeGridOrder(list);
  const from = arr.indexOf(moving);
  const to = arr.indexOf(target);
  if (from < 0 || to < 0 || from === to) return arr;
  arr.splice(from, 1);
  arr.splice(to, 0, moving);
  return arr;
}
