export const GUEST_HOURS = [3, 6, 12, 24];
export const PERMANENT_HOLD_MS = 10_000;
export const PERMANENT_SESSION_MS = 10 * 365 * 24 * 60 * 60 * 1000;
export const PRINCIPAL_ROOM_ID = "principal";
/** 1 = conta com senha, 2 = convidado temporário, 3 = convidado permanente */
export const ACCESS_OWNER = 1;
export const ACCESS_TEMP = 2;
export const ACCESS_PERM = 3;

export function guestHours(value) {
  const hours = Number(value);
  return GUEST_HOURS.includes(hours) ? hours : 0;
}

export function createGuest(hours, now, id) {
  const span = guestHours(hours);
  const token = String(id || "");
  if (!span || !/^[\w-]{16,64}$/.test(token)) return null;
  return { id: token, hours: span, exp: Number(now) + span * 60 * 60 * 1000, kind: "temporary" };
}

export function createPermanentGuest(id, now = Date.now()) {
  const token = String(id || "");
  if (!/^[\w-]{16,64}$/.test(token)) return null;
  return { id: token, kind: "permanent", exp: Number(now) + PERMANENT_SESSION_MS };
}

export function guestActive(record, now = Date.now()) {
  if (!record || typeof record.id !== "string" || typeof record.exp !== "number") return null;
  if (record.kind === "permanent") return record;
  if (record.exp <= now) return null;
  return record;
}

function emptyRoomInvites() {
  return { temporary: null, permanent: null };
}

function normalizeRoomInvites(raw, now = Date.now()) {
  if (!raw || typeof raw !== "object") return emptyRoomInvites();
  if (raw.temporary !== undefined || raw.permanent !== undefined) {
    return {
      temporary: guestActive(raw.temporary, now),
      permanent: raw.permanent && typeof raw.permanent.id === "string"
        ? {
            id: raw.permanent.id,
            kind: "permanent",
            exp: Number(raw.permanent.exp) || (now + PERMANENT_SESSION_MS),
          }
        : null,
    };
  }
  // Formato antigo: um único convite na raiz.
  if (typeof raw.id === "string" && typeof raw.exp === "number") {
    return { temporary: guestActive(raw, now), permanent: null };
  }
  return emptyRoomInvites();
}

export function normalizeGuestStore(raw, now = Date.now()) {
  const rooms = {};
  if (raw && raw.rooms && typeof raw.rooms === "object") {
    for (const [id, value] of Object.entries(raw.rooms)) {
      if (!/^[a-z0-9_-]{1,32}$/.test(id)) continue;
      const invites = normalizeRoomInvites(value, now);
      if (invites.temporary || invites.permanent) rooms[id] = invites;
    }
  } else {
    const old = normalizeRoomInvites(raw, now);
    if (old.temporary || old.permanent) rooms[PRINCIPAL_ROOM_ID] = old;
  }
  if (!rooms[PRINCIPAL_ROOM_ID]) rooms[PRINCIPAL_ROOM_ID] = emptyRoomInvites();
  const store = { version: 2, rooms };
  // Aliases para leitores antigos/testes: sempre o espelho da sala principal.
  store.temporary = rooms[PRINCIPAL_ROOM_ID].temporary;
  store.permanent = rooms[PRINCIPAL_ROOM_ID].permanent;
  return store;
}

export function roomInvites(store, roomId = PRINCIPAL_ROOM_ID, now = Date.now()) {
  const id = String(roomId || PRINCIPAL_ROOM_ID);
  const source = store?.rooms?.[id]
    || (id === PRINCIPAL_ROOM_ID && store ? { temporary: store.temporary, permanent: store.permanent } : null);
  if (!source) return emptyRoomInvites();
  return {
    temporary: guestActive(source.temporary, now),
    permanent: source.permanent && typeof source.permanent.id === "string"
      ? {
          id: source.permanent.id,
          kind: "permanent",
          exp: Number(source.permanent.exp) || (now + PERMANENT_SESSION_MS),
        }
      : null,
  };
}

export function ensureRoomInvites(store, roomId = PRINCIPAL_ROOM_ID) {
  if (!store.rooms || typeof store.rooms !== "object") store.rooms = {};
  const id = String(roomId || PRINCIPAL_ROOM_ID);
  if (!store.rooms[id]) store.rooms[id] = emptyRoomInvites();
  if (id === PRINCIPAL_ROOM_ID) syncPrincipalAliases(store);
  return store.rooms[id];
}

export function syncPrincipalAliases(store) {
  if (!store?.rooms) return store;
  if (!store.rooms[PRINCIPAL_ROOM_ID]) store.rooms[PRINCIPAL_ROOM_ID] = emptyRoomInvites();
  store.temporary = store.rooms[PRINCIPAL_ROOM_ID].temporary;
  store.permanent = store.rooms[PRINCIPAL_ROOM_ID].permanent;
  return store;
}

/** Compara o gid direto com guest.json — permanente nunca vira temporário. */
export function detectGuestKind(store, gid, now = Date.now(), roomId = "") {
  const book = normalizeGuestStore(store, now);
  const id = String(gid || "");
  if (!id) return null;
  const wantedRoom = String(roomId || "");
  for (const [rid, invites] of Object.entries(book.rooms)) {
    if (wantedRoom && rid !== wantedRoom) continue;
    if (invites.permanent?.id === id) {
      return { kind: "permanent", invite: invites.permanent, accessId: ACCESS_PERM, roomId: rid };
    }
    if (invites.temporary?.id === id) {
      return { kind: "temporary", invite: invites.temporary, accessId: ACCESS_TEMP, roomId: rid };
    }
  }
  return null;
}

export function findGuestInvite(store, id, now = Date.now()) {
  const found = detectGuestKind(store, id, now);
  if (!found) return null;
  return { invite: found.invite, kind: found.kind, roomId: found.roomId };
}

export function guestRemainLabel(exp, now = Date.now()) {
  const left = Math.max(0, Math.ceil((Number(exp) - now) / 1000));
  const hours = Math.floor(left / 3600);
  const minutes = Math.floor((left % 3600) / 60);
  const seconds = left % 60;
  if (hours > 0) return `${hours}h ${minutes}min`;
  if (minutes > 0) return `${minutes}min ${seconds}s`;
  return `${seconds}s`;
}

export function guestEndMessage(reason) {
  if (reason === "revoked") return "Esse convite foi revogado. O link não está mais disponível.";
  if (reason === "expired") return "O tempo desse convite acabou. O link não está mais disponível.";
  return "Esse link não existe mais.";
}
