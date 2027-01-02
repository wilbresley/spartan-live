const MAX_CHARS = 5000;
const MAX_IMAGES = 3;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const ALLOWED_MIME = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const ALLOWED_TAGS = [
  "p", "br", "strong", "b", "em", "i", "del", "s", "code", "pre", "blockquote",
  "ul", "ol", "li", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "a",
  "table", "thead", "tbody", "tr", "th", "td", "span", "div",
];
const ALLOWED_ATTR = ["href", "title", "class", "start", "align", "colspan", "rowspan"];

let purifyHook = false;
function escapeText(text) {
  return String(text || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function sanitizeMarkdown(text) {
  if (!window.marked || !window.DOMPurify) return escapeText(text).replaceAll("\n", "<br>");
  if (!purifyHook) {
    window.DOMPurify.addHook("afterSanitizeAttributes", (node) => {
      if (node.tagName === "A") {
        const href = node.getAttribute("href") || "";
        if (!/^(https?:|mailto:)/i.test(href)) node.removeAttribute("href");
        else {
          node.setAttribute("target", "_blank");
          node.setAttribute("rel", "noopener noreferrer");
        }
      }
    });
    purifyHook = true;
  }
  try {
    const raw = window.marked.parse(String(text || ""), { gfm: true, breaks: true, async: false });
    return window.DOMPurify.sanitize(raw, {
      ALLOWED_TAGS,
      ALLOWED_ATTR,
      ALLOW_DATA_ATTR: false,
      FORBID_TAGS: ["img", "svg", "style", "script", "iframe", "form", "input", "button", "video", "audio", "source", "object", "embed"],
    });
  } catch {
    return escapeText(text).replaceAll("\n", "<br>");
  }
}

export function createChatUI({ roomApi, roomKey, askConfirm, getState, openImage, closeMobileDrawer }) {
  const modal = document.querySelector("#chat-modal");
  const messagesEl = document.querySelector("#chat-messages");
  const emptyEl = document.querySelector("#chat-empty");
  const input = document.querySelector("#chat-input");
  const sendButton = document.querySelector("#chat-send");
  const attachButton = document.querySelector("#chat-attach");
  const fileInput = document.querySelector("#chat-file");
  const attachmentsEl = document.querySelector("#chat-attachments");
  const statusEl = document.querySelector("#chat-status");
  const closeButton = document.querySelector("#chat-close");
  const openButtons = [document.querySelector("#chat-open"), document.querySelector("#chat-open-m")].filter(Boolean);
  const dots = [document.querySelector("#chat-dot"), document.querySelector("#chat-dot-m")].filter(Boolean);
  const clearAdminButton = document.querySelector("#m-set-clear-chats");

  let messages = [];
  let epoch = "";
  let initialized = false;
  let lastId = 0;
  let refreshing = false;
  let isOpen = false;
  let pending = [];
  let sending = false;
  let lastReadId = 0;
  let readKey = "";
  let pollTimer = 0;
  let pruneTimer = 0;

  function state() {
    return getState ? getState() : {};
  }

  function identityKey() {
    const current = state();
    if (current.role === "guest") return `guest:${current.nick || ""}`;
    return `user:${current.user || ""}`;
  }

  function ownMessage(message) {
    const current = state();
    if (!message?.author) return false;
    if (current.role === "guest") return message.author.kind === "guest" && message.author.name === current.nick;
    return message.author.kind === "user" && message.author.name === current.user;
  }

  function syncReadKey() {
    const key = `spartan-chat-read-v1:${roomKey}:${identityKey()}`;
    if (key === readKey) return;
    readKey = key;
    try { lastReadId = Number(localStorage.getItem(key)) || 0; } catch { lastReadId = 0; }
  }

  function markRead() {
    syncReadKey();
    const top = messages.reduce((max, message) => Math.max(max, Number(message.id) || 0), 0);
    if (top > lastReadId) {
      lastReadId = top;
      try { localStorage.setItem(readKey, String(lastReadId)); } catch { /* sem armazenamento */ }
    }
    paintUnread();
  }

  function paintUnread() {
    syncReadKey();
    const latest = messages[messages.length - 1];
    const unread = Boolean(latest && latest.id > lastReadId && !ownMessage(latest)) && !isOpen;
    for (const dot of dots) dot.classList.toggle("hidden", !unread);
  }

  function setStatus(text) {
    if (statusEl) statusEl.textContent = text || "";
  }

  function pruneExpired() {
    const now = Date.now();
    const before = messages.length;
    messages = messages.filter((message) => Number(message.expiresAt) > now);
    return messages.length !== before;
  }

  function scrollNearBottom() {
    if (!messagesEl) return false;
    return messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 80;
  }

  function messageNode(message) {
    const article = document.createElement("article");
    article.className = "chat-msg";
    const head = document.createElement("div");
    head.className = "chat-msg-head";
    const who = document.createElement("strong");
    who.textContent = message.author?.name || "Convidado";
    const when = document.createElement("span");
    const date = new Date(Number(message.createdAt) || Date.now());
    when.textContent = date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
    head.append(who, when);
    article.append(head);

    if (showText(message.text)) {
      const body = document.createElement("div");
      body.className = "chat-text";
      body.innerHTML = sanitizeMarkdown(message.text);
      article.append(body);
    }

    for (const attachment of message.attachments || []) {
      const url = roomApi(`/api/chat/image/${encodeURIComponent(attachment.id)}`);
      const figure = document.createElement("figure");
      figure.className = "chat-image";
      const thumb = document.createElement("button");
      thumb.type = "button";
      thumb.className = "chat-thumb";
      thumb.setAttribute("aria-label", `Abrir imagem ${attachment.name || ""}`);
      const img = document.createElement("img");
      img.src = url;
      img.alt = attachment.name || "Imagem do chat";
      img.loading = "lazy";
      thumb.append(img);
      thumb.addEventListener("click", () => openImage?.(url, attachment.name || "Imagem do chat"));
      const download = document.createElement("a");
      download.className = "chat-download";
      download.href = `${url}?download=1`;
      download.download = attachment.name || "imagem";
      download.textContent = "Baixar";
      figure.append(thumb, download);
      article.append(figure);
    }
    return article;
  }

  function showText(text) {
    return typeof text === "string" && text.trim().length > 0;
  }

  function render(forceBottom = false) {
    if (!messagesEl) return;
    const near = scrollNearBottom();
    messagesEl.replaceChildren();
    for (const message of messages) messagesEl.append(messageNode(message));
    if (emptyEl) emptyEl.classList.toggle("hidden", messages.length > 0);
    if (isOpen && (forceBottom || near)) {
      requestAnimationFrame(() => {
        if (messagesEl) messagesEl.scrollTop = messagesEl.scrollHeight;
      });
    }
    paintUnread();
  }

  async function refresh() {
    const current = state();
    if (refreshing || !current.visible || !current.sessionReady) return;
    refreshing = true;
    try {
      const after = initialized && epoch ? lastId : 0;
      const response = await fetch(roomApi(`/api/chat?after=${after}`), { credentials: "same-origin" });
      if (!response.ok) return;
      const data = await response.json();
      if (initialized && epoch && data.epoch !== epoch) {
        initialized = false;
        epoch = "";
        lastId = 0;
        messages = [];
        render(true);
        refreshing = false;
        return await refresh();
      }
      epoch = String(data.epoch || "");
      if (!initialized) {
        messages = [];
        initialized = true;
      }
      const known = new Set(messages.map((message) => message.id));
      let changed = false;
      for (const message of data.messages || []) {
        if (!known.has(message.id)) {
          messages.push(message);
          changed = true;
        }
      }
      if (changed) {
        messages.sort((a, b) => Number(a.id) - Number(b.id));
        lastId = Math.max(lastId, ...messages.map((message) => Number(message.id) || 0));
      }
      if (pruneExpired()) changed = true;
      if (changed || isOpen) render(isOpen && changed);
      if (isOpen) markRead(); else paintUnread();
    } catch {
      /* sem rede: tenta de novo no próximo ciclo */
    } finally {
      refreshing = false;
    }
  }

  function insertAtCursor(text) {
    if (!input) return;
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? input.value.length;
    const next = `${input.value.slice(0, start)}${text}${input.value.slice(end)}`;
    input.value = next.slice(0, MAX_CHARS);
    const pos = Math.min(start + text.length, MAX_CHARS);
    input.selectionStart = pos;
    input.selectionEnd = pos;
    input.focus();
  }

  function revokePending() {
    for (const item of pending) {
      try { URL.revokeObjectURL(item.url); } catch { /* nada */ }
    }
  }

  function renderPending() {
    if (!attachmentsEl) return;
    attachmentsEl.replaceChildren();
    if (!pending.length) {
      attachmentsEl.classList.add("hidden");
      return;
    }
    attachmentsEl.classList.remove("hidden");
    for (const [index, item] of pending.entries()) {
      const chip = document.createElement("div");
      chip.className = "chat-chip";
      const img = document.createElement("img");
      img.src = item.url;
      img.alt = item.file.name || "Anexo";
      const name = document.createElement("span");
      name.textContent = item.file.name || "imagem";
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "chat-chip-remove";
      remove.setAttribute("aria-label", `Remover ${item.file.name || "anexo"}`);
      remove.textContent = "✕";
      remove.addEventListener("click", () => {
        const [removed] = pending.splice(index, 1);
        if (removed) {
          try { URL.revokeObjectURL(removed.url); } catch { /* nada */ }
        }
        renderPending();
      });
      chip.append(img, name, remove);
      attachmentsEl.append(chip);
    }
  }

  function addFiles(files) {
    setStatus("");
    for (const file of Array.from(files || [])) {
      if (pending.length >= MAX_IMAGES) {
        setStatus(`Máximo de ${MAX_IMAGES} imagens por mensagem.`);
        break;
      }
      if (!ALLOWED_MIME.has(file.type)) {
        setStatus("Use apenas JPEG, PNG, WebP ou GIF.");
        continue;
      }
      if (file.size > MAX_IMAGE_BYTES) {
        setStatus("Cada imagem pode ter no máximo 15 MB.");
        continue;
      }
      if (!file.size) continue;
      pending.push({ file, url: URL.createObjectURL(file) });
    }
    renderPending();
  }

  function clearPending() {
    revokePending();
    pending = [];
    renderPending();
  }

  async function uploadOne(item) {
    const response = await fetch(roomApi("/api/chat/upload"), {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "content-type": item.file.type || "application/octet-stream",
        "x-chat-filename": encodeURIComponent(item.file.name || "imagem.png"),
      },
      body: item.file,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "não consegui enviar a imagem");
    return data.id;
  }

  async function sendMessage() {
    if (sending) return;
    const text = String(input?.value || "").slice(0, MAX_CHARS);
    if (!text.trim() && pending.length === 0) return;
    sending = true;
    if (sendButton) sendButton.disabled = true;
    setStatus("Enviando...");
    try {
      const ids = [];
      for (const item of pending) ids.push(await uploadOne(item));
      const response = await fetch(roomApi("/api/chat"), {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text, attachments: ids, nick: state().nick || "" }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "não consegui enviar a mensagem");
      if (input) input.value = "";
      clearPending();
      setStatus("");
      await refresh();
      markRead();
      render(true);
      input?.focus();
    } catch (error) {
      setStatus(error.message || "não consegui enviar");
    } finally {
      sending = false;
      if (sendButton) sendButton.disabled = false;
    }
  }

  function openChat() {
    syncReadKey();
    isOpen = true;
    modal?.classList.remove("hidden");
    render(true);
    markRead();
    input?.focus();
    setStatus("");
    refresh();
  }

  function closeChat() {
    isOpen = false;
    modal?.classList.add("hidden");
    paintUnread();
  }

  for (const button of openButtons) {
    button.addEventListener("click", () => {
      if (button.id === "chat-open-m" && closeMobileDrawer) closeMobileDrawer();
      openChat();
    });
  }
  closeButton?.addEventListener("click", closeChat);
  modal?.addEventListener("click", (event) => {
    if (event.target === modal) closeChat();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && isOpen) {
      event.stopPropagation();
      event.preventDefault();
      closeChat();
    }
  }, true);

  sendButton?.addEventListener("click", () => { void sendMessage(); });
  attachButton?.addEventListener("click", () => fileInput?.click());
  fileInput?.addEventListener("change", () => {
    addFiles(fileInput.files || []);
    fileInput.value = "";
  });

  input?.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    void sendMessage();
  });

  input?.addEventListener("paste", (event) => {
    const clipboard = event.clipboardData;
    if (!clipboard) return;
    const images = [];
    for (const item of clipboard.items || []) {
      if (item.kind !== "file" || !String(item.type || "").startsWith("image/")) continue;
      const file = item.getAsFile();
      if (file) images.push(file);
    }
    if (images.length) {
      event.preventDefault();
      addFiles(images);
      return;
    }
    const html = clipboard.getData("text/html");
    const plain = clipboard.getData("text/plain");
    if (html && window.TurndownService && window.turndownPluginGfm
      && /<(strong|b|em|i|ul|ol|li|h[1-6]|pre|code|table|blockquote|a)\b/i.test(html)) {
      try {
        const service = new window.TurndownService({
          headingStyle: "atx",
          codeBlockStyle: "fenced",
          bulletListMarker: "-",
          emDelimiter: "*",
        });
        service.use(window.turndownPluginGfm.gfm);
        const markdown = service.turndown(html).trim();
        if (markdown) {
          event.preventDefault();
          insertAtCursor(markdown);
          return;
        }
      } catch { /* cai no texto puro */ }
    }
    if (html && plain) {
      // Alguns apps mandam HTML simples demais; preserva o texto puro quando não há formatação.
      void plain;
    }
  });

  clearAdminButton?.addEventListener("click", async () => {
    if (!askConfirm) return;
    const ok = await askConfirm({
      title: "Limpar todos os chats?",
      message: "Isso apaga na hora todas as mensagens e imagens de todas as salas. Não dá para recuperar.",
      confirmLabel: "Limpar tudo",
      danger: true,
    });
    if (!ok) return;
    try {
      const response = await fetch("/api/admin/chat/clear", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      if (!response.ok) throw new Error("não consegui limpar");
      initialized = false;
      epoch = "";
      lastId = 0;
      messages = [];
      render(true);
      await refresh();
    } catch {
      /* sem permissão ou rede: não muda a tela */
    }
  });

  pollTimer = window.setInterval(() => {
    const current = state();
    if (!current.visible || !current.sessionReady) return;
    if (isOpen || !document.hidden) void refresh();
  }, 3000);

  pruneTimer = window.setInterval(() => {
    if (pruneExpired()) render(false);
  }, 1000);

  window.addEventListener("pagehide", () => {
    window.clearInterval(pollTimer);
    window.clearInterval(pruneTimer);
  });

  return {
    refresh: () => void refresh(),
    open: openChat,
    close: closeChat,
    reset() {
      isOpen = false;
      modal?.classList.add("hidden");
      messages = [];
      epoch = "";
      initialized = false;
      lastId = 0;
      clearPending();
      setStatus("");
      render(true);
    },
  };
}
