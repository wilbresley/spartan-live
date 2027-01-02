export const CHAT_TOAST_MS = 10_000;
export const CHAT_COOLDOWN_MS = 15_000;
export const CHAT_MUTE_MS = 12 * 60 * 60 * 1000;
export const CHAT_MUTE_KEY = "spartan-live-chat-muted-until";

export function createChatNotifyState() {
  return {
    cooldownUntil: 0,
    toastUntil: 0,
    mutedUntil: 0,
  };
}

export function loadMuteUntil(storage, now = Date.now()) {
  try {
    const value = Number(storage?.getItem(CHAT_MUTE_KEY)) || 0;
    return value > now ? value : 0;
  } catch {
    return 0;
  }
}

export function storeMuteUntil(storage, until) {
  try {
    if (until > 0) storage?.setItem(CHAT_MUTE_KEY, String(until));
    else storage?.removeItem(CHAT_MUTE_KEY);
  } catch {
    /* sem armazenamento */
  }
}

export function isChatMuted(state, now = Date.now()) {
  const until = Number(state?.mutedUntil) || 0;
  return until > now;
}

export function muteChat(state, now = Date.now(), storage = null) {
  const until = now + CHAT_MUTE_MS;
  storeMuteUntil(storage, until);
  return {
    cooldownUntil: state?.cooldownUntil || 0,
    toastUntil: 0,
    mutedUntil: until,
  };
}

export function unmuteChat(state, now = Date.now(), storage = null) {
  storeMuteUntil(storage, 0);
  return {
    cooldownUntil: Math.max(Number(state?.cooldownUntil) || 0, now),
    toastUntil: 0,
    mutedUntil: 0,
  };
}

export function refreshMute(state, now = Date.now(), storage = null) {
  const current = state || createChatNotifyState();
  if (!current.mutedUntil) return current;
  if (current.mutedUntil > now) return current;
  storeMuteUntil(storage, 0);
  return { ...current, mutedUntil: 0, toastUntil: 0 };
}

export function chatNotificationAllowed(state, { now = Date.now(), chatOpen = false, own = false, baseline = false } = {}) {
  if (baseline || own || chatOpen) return false;
  if (isChatMuted(state, now)) return false;
  return now >= (Number(state?.cooldownUntil) || 0);
}

export function notifyChatMessage(state, now = Date.now()) {
  const current = state || createChatNotifyState();
  return {
    mutedUntil: current.mutedUntil || 0,
    cooldownUntil: now + CHAT_COOLDOWN_MS,
    toastUntil: now + CHAT_TOAST_MS,
  };
}
