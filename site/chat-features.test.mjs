import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { formatMessageTime, chatDayKey } from "./public/chat-time.mjs";
import {
  CHAT_COOLDOWN_MS,
  CHAT_MUTE_MS,
  CHAT_TOAST_MS,
  chatNotificationAllowed,
  createChatNotifyState,
  isChatMuted,
  loadMuteUntil,
  muteChat,
  notifyChatMessage,
  refreshMute,
  unmuteChat,
} from "./public/chat-notify.mjs";
import { createOverlayStack } from "./public/overlay-stack.mjs";
import { clampZoom, fitScale, zoomAfterWheel } from "./public/image-viewer.mjs";
import { accountRoleLabel, moderatorResetBlocked, sortUsers } from "./public/users-ui.mjs";

const indexHtml = fs.readFileSync(new URL("./public/index.html", import.meta.url), "utf8");
const appJs = fs.readFileSync(new URL("./public/app.js", import.meta.url), "utf8");
const styleCss = fs.readFileSync(new URL("./public/style.css", import.meta.url), "utf8");

function fakeStorage() {
  const values = new Map();
  return {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
}

test("data do chat: hoje só hora, dia anterior com data completa", () => {
  const today = new Date(2027, 0, 2, 15, 30);
  const earlyToday = new Date(2027, 0, 2, 9, 5).getTime();
  const yesterday = new Date(2027, 0, 1, 23, 34).getTime();
  const oldYear = new Date(2026, 11, 31, 8, 7).getTime();
  assert.equal(formatMessageTime(earlyToday, today.getTime()), "09:05");
  assert.equal(formatMessageTime(yesterday, today.getTime()), "01/01/2027 - 23:34");
  assert.equal(formatMessageTime(oldYear, today.getTime()), "31/12/2026 - 08:07");
  assert.equal(chatDayKey(yesterday) === chatDayKey(today.getTime()), false);
  assert.equal(formatMessageTime("inválido", today.getTime()), "");
});

test("aviso do chat: 10s na tela, cooldown de 15s sem fila nem extensão", () => {
  const t0 = 1_000_000;
  let state = createChatNotifyState();
  assert.equal(chatNotificationAllowed(state, { now: t0 }), true);
  assert.equal(chatNotificationAllowed(state, { now: t0, baseline: true }), false);
  assert.equal(chatNotificationAllowed(state, { now: t0, own: true }), false);
  assert.equal(chatNotificationAllowed(state, { now: t0, chatOpen: true }), false);

  state = notifyChatMessage(state, t0);
  assert.equal(state.cooldownUntil, t0 + CHAT_COOLDOWN_MS);
  assert.equal(state.toastUntil, t0 + CHAT_TOAST_MS);
  assert.equal(chatNotificationAllowed(state, { now: t0 + 5_000 }), false);
  assert.equal(chatNotificationAllowed(state, { now: t0 + 14_999 }), false);
  assert.equal(state.cooldownUntil, t0 + 15_000);
  assert.equal(chatNotificationAllowed(state, { now: t0 + 15_000 }), true);
  assert.equal(chatNotificationAllowed(state, { now: t0 + 30_000 }), true);
});

test("silenciar avisos por 12h expira sozinho e não recupera mensagens antigas", () => {
  const storage = fakeStorage();
  const t0 = 2_000_000;
  let state = createChatNotifyState();
  state = muteChat(state, t0, storage);
  assert.equal(state.mutedUntil, t0 + CHAT_MUTE_MS);
  assert.equal(loadMuteUntil(storage, t0 + 1000), state.mutedUntil);
  assert.equal(isChatMuted(state, t0 + CHAT_MUTE_MS - 1), true);
  assert.equal(chatNotificationAllowed(state, { now: t0 + CHAT_MUTE_MS - 1 }), false);

  const expired = refreshMute(state, t0 + CHAT_MUTE_MS, storage);
  assert.notEqual(expired, state);
  assert.equal(expired.mutedUntil, 0);
  assert.equal(loadMuteUntil(storage, t0 + CHAT_MUTE_MS), 0);
  assert.equal(chatNotificationAllowed(expired, { now: t0 + CHAT_MUTE_MS }), true);

  const mutedAgain = muteChat(expired, t0 + CHAT_MUTE_MS + 10, storage);
  const unmuted = unmuteChat(mutedAgain, t0 + CHAT_MUTE_MS + 20, storage);
  assert.equal(unmuted.mutedUntil, 0);
  assert.equal(chatNotificationAllowed(unmuted, { now: t0 + CHAT_MUTE_MS + 20 }), true);
});

test("Escape fecha a camada do topo primeiro: imagem, depois chat", () => {
  const stack = createOverlayStack();
  const closed = [];
  stack.push("chat", () => closed.push("chat"));
  stack.push("image-lightbox", () => closed.push("image"));
  assert.equal(stack.top(), "image-lightbox");
  assert.equal(stack.closeTop(), "image-lightbox");
  assert.deepEqual(closed, ["image"]);
  assert.equal(stack.top(), "chat");
  assert.equal(stack.closeTop(), "chat");
  assert.deepEqual(closed, ["image", "chat"]);
  assert.equal(stack.closeTop(), "");
});

test("visualizador: ajusta sem esticar, zoom pela roda e limites", () => {
  assert.equal(fitScale(400, 300, 1000, 800), 1);
  assert.equal(fitScale(4000, 2000, 1000, 800), 0.25);
  assert.equal(fitScale(2000, 4000, 1000, 800), 0.2);
  assert.equal(clampZoom(0.2), 1);
  assert.equal(clampZoom(99), 5);
  const zoomed = zoomAfterWheel(1, -120);
  assert.ok(zoomed > 1);
  assert.ok(zoomAfterWheel(zoomed, 120) < zoomed);
  assert.equal(zoomAfterWheel(5, -120), 5);
  assert.equal(zoomAfterWheel(1, 120), 1);
});

test("contas: Admin/Moderador/Usuário, ordem e trava de senha", () => {
  assert.equal(accountRoleLabel({ role: "admin", moderator: false }), "Admin");
  assert.equal(accountRoleLabel({ role: "user", moderator: true }), "Moderador");
  assert.equal(accountRoleLabel({ role: "user", moderator: false }), "Usuário");
  const sorted = sortUsers([
    { user: "zeca", role: "user", moderator: false },
    { user: "bia", role: "user", moderator: true },
    { user: "spartan", role: "admin" },
    { user: "ana", role: "user", moderator: false },
  ]);
  assert.deepEqual(sorted.map((row) => row.user), ["spartan", "bia", "ana", "zeca"]);
  assert.equal(moderatorResetBlocked({ role: "admin" }, false), "Moderador não pode gerar senha de admin.");
  assert.match(moderatorResetBlocked({ role: "user", moderator: true }, false), /outro moderador/);
  assert.equal(moderatorResetBlocked({ role: "user", moderator: false }, false), "");
  assert.equal(moderatorResetBlocked({ role: "user", moderator: false }, true), "");
  assert.equal(moderatorResetBlocked({ role: "admin" }, true), "");
});

test("app.js: estado do GIF da tela de convidado é declarado antes do init com GIFs desligados", () => {
  const firstTopLevelUse = appJs.indexOf("paintGifPreference();");
  assert.ok(firstTopLevelUse > 0);
  for (const declaration of ["let guestGoneTimer", "let guestGifIndex"]) {
    const pos = appJs.indexOf(declaration);
    assert.ok(pos > 0, declaration);
    assert.ok(pos < firstTopLevelUse, `${declaration} precisa vir antes da primeira chamada de paintGifPreference()`);
  }
});

test("HTML/CSS: cabeçalho do chat, Sobre, aviso e versão estilizada", () => {
  for (const marker of [
    "chat-notify-toggle",
    "chat-about-open",
    "chat-about",
    "chat-about-close",
    "chat-toast",
    "image-lightbox-stage",
    "image-lightbox-reset",
    "100%",
  ]) {
    assert.match(indexHtml, new RegExp(marker));
  }
  assert.match(indexHtml, /placeholder="Escreva uma mensagem\.\.\."/);
  assert.doesNotMatch(indexHtml, /Enter envia, Shift\+Enter/);
  assert.match(styleCss, /\.chat-note\s*\{[^}]*font-size:\s*13px/s);
  assert.match(styleCss, /#version-download\s*\{[^}]*background:\s*#2563b8/s);
  assert.match(styleCss, /#version-confirm\s*\{[^}]*background:\s*#23834e/s);
  assert.match(styleCss, /\.defaults-list input\[type="checkbox"\]\s*\{[^}]*width:\s*18px/s);
  assert.doesNotMatch(appJs, /Novo link/);
  assert.match(appJs, /viewerCanDownload/);
});
