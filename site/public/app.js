import { formatOnAir, isFollowingLive, liveLedSynced, playbackGlitch, rewindWindow, shouldSnapToLive } from "./buffer-math.mjs";
import { guestEndMessage, guestRemainLabel, PERMANENT_HOLD_MS } from "./guest-link.mjs";
import { cleanNick, kindMark, NICK_KEY, sortPeople } from "./nick-tag.mjs";
import { normalizeGridOrder, orderNames, moveName } from "./grid-order.mjs";
import { dueChimes, freshArrivals, nextPresence } from "./presence.mjs";
import { createRailState, railAfterEmpty } from "./rail-peek.mjs";
import { claimReturn, pruneReturns, rememberReturn } from "./quick-return.mjs";
import { screenPhase } from "./screen-switch.mjs";
import {
  HAPPY_GIFS,
  MAX_SAVED_VOLUME_STEP,
  MAX_VOLUME_STEP,
  SAD_GIFS,
  audienceMarks,
  capPlayStartVolume,
  clampVolumeStep,
  createTheaterState,
  createToastQueue,
  dismissActiveToast,
  holdToast,
  enqueueArrivalToasts,
  fullscreenExitLingerMs,
  HEADER_COMPACT_PX,
  headerShouldCompact,
  pickNextGif,
  webpLoopMs,
  gifCarouselWaitMs,
  pairStacks,
  pointerHasHover,
  readPeerVolume,
  savePeerVolume,
  shouldUseArrivalToast,
  theaterActive,
  theaterAfterEscape,
  theaterAfterMove,
  theaterAfterTick,
  theaterAfterToggle,
  theaterAutoIdleMs,
  theaterHeaderVisible,
  theaterHoldPeek,
  tickToastQueue,
  volumeTapAction,
} from "./theater.mjs";
import {
  VIEW_MOBILE,
  VIEW_PC,
  nextViewMode,
  readViewMode,
  rememberViewMode,
  viewModeLabel,
} from "./view-mode.mjs";
import {
  MESSAGE_INVITE,
  MESSAGE_RESET,
  ROLE_ADMIN,
  accountLink,
  accountMessage,
  accountRoleLabel,
  deleteBlocked,
  moderatorResetBlocked,
  nameProblem,
  normalizeName,
  sortUsers,
  userState,
} from "./users-ui.mjs";
import { identityLabel } from "./identity-label.mjs";
import { createChatUI } from "./chat-ui.mjs";
import { overlayStack } from "./overlay-stack.mjs";
import { fitScale, zoomAfterWheel } from "./image-viewer.mjs";

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !overlayStack.top()) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  overlayStack.closeTop();
}, true);

// A sala vem do primeiro segmento da URL. "/" é a principal; /rpg é a sala rpg.
const pathFirst = location.pathname.split("/").filter(Boolean)[0] || "";
const ROOM_SLUG = pathFirst && pathFirst !== "index.html" ? pathFirst : "";
const ROOM_BASE = ROOM_SLUG ? `/${ROOM_SLUG}` : "";
const roomApi = (path) => `${ROOM_BASE}${path}`;
let accessibleRooms = [];
let currentRoomId = ROOM_SLUG || "principal";
let chatUI = null;
let versionNoticeBusy = false;
let versionNoticeDone = false;
let versionNoticeToken = 0;
let versionNoticeValue = "";

const DEFAULT_SITE_SETTINGS = {
  gridNames: true,
  chimes: true,
  gifs: true,
  theaterAuto: true,
  viewerCounts: true,
};
let siteDefaults = { ...DEFAULT_SITE_SETTINGS };
const GIFS_KEY = "spartan-live-gifs";
const THEATER_AUTO_KEY = "spartan-live-theater-auto";
const VIEWER_COUNTS_KEY = "spartan-live-viewer-counts";
const PREF_STORAGE_KEYS = ["spartan-live-chimes", "spartan-live-grid-names", GIFS_KEY, THEATER_AUTO_KEY, VIEWER_COUNTS_KEY];

function prefEnabled(storageKey, defaultKey) {
  try {
    const raw = localStorage.getItem(storageKey);
    if (raw !== null) return raw !== "off";
  } catch { /* sem armazenamento */ }
  return siteDefaults[defaultKey] !== false;
}

function setPref(storageKey, on) {
  try { localStorage.setItem(storageKey, on ? "on" : "off"); } catch { /* sem armazenamento */ }
}

function gifsEnabled() {
  return prefEnabled(GIFS_KEY, "gifs");
}

function theaterAutoEnabled() {
  return prefEnabled(THEATER_AUTO_KEY, "theaterAuto");
}

function viewerCountsVisible() {
  return prefEnabled(VIEWER_COUNTS_KEY, "viewerCounts");
}

const loginView = document.querySelector("#login-view");
const passwordView = document.querySelector("#password-view");
const appView = document.querySelector("#app-view");
const loginForm = document.querySelector("#login-form");
const loginError = document.querySelector("#login-error");
const passwordForm = document.querySelector("#password-form");
const passwordError = document.querySelector("#password-error");
const settingsButton = document.querySelector("#settings");
const settingsPop = document.querySelector("#settings-pop");
const whoamiLabel = document.querySelector("#whoami");
const mWhoLabel = document.querySelector("#m-who");
const headerActions = document.querySelector(".header-actions");
const headerOverflow = document.querySelector("#header-overflow");
const guestTools = document.querySelector("#guest-tools");
const videoContainer = document.querySelector("#video-container");
const railWrap = document.querySelector("#rail-wrap");
const railToggle = document.querySelector("#rail-toggle");
const rail = document.querySelector("#live-rail");
const jokeBar = document.querySelector("#joke-bar");
const pcLivesShade = document.querySelector("#pc-lives-shade");
const pcLivesClose = document.querySelector("#pc-lives-close");
const pcLivesPin = document.querySelector("#pc-lives-pin");
const peersEl = document.querySelector("#peers");
const hiddenLives = document.querySelector("#hidden-lives");
const empty = document.querySelector("#empty");
const emptyGif = document.querySelector("#empty-gif");
const emptyText = document.querySelector("#empty-text");
const count = document.querySelector("#count");
const logoutButton = document.querySelector("#logout");
const theaterButton = document.querySelector("#theater-toggle");
const theaterExit = document.querySelector("#theater-exit");
const gridButton = document.querySelector("#grid-fullscreen");
const guestGenerate = document.querySelector("#guest-generate");
const audienceOpen = document.querySelector("#audience-open");
const audiencePop = document.querySelector("#audience-pop");
const audienceTitle = document.querySelector("#audience-title");
const audienceList = document.querySelector("#audience-list");
const audienceEmpty = document.querySelector("#audience-empty");
const audienceBack = document.querySelector("#audience-back");
const audienceClose = document.querySelector("#audience-close");
const guestWarn = document.querySelector("#guest-warn");
const nickAsk = document.querySelector("#nick-ask");
const nickForm = document.querySelector("#nick-form");
const nickInput = document.querySelector("#nick-input");
const nickError = document.querySelector("#nick-error");
const viewAsk = document.querySelector("#view-ask");
const viewPickPc = document.querySelector("#view-pick-pc");
const viewPickMobile = document.querySelector("#view-pick-mobile");
const viewModeToggle = document.querySelector("#view-mode-toggle");
const guestHours = document.querySelector("#guest-hours");
const guestPermSlot = document.querySelector("#guest-permanent");
const guestTempSlot = document.querySelector("#guest-temporary");
const guestClock = document.querySelector("#guest-clock");
const guestCopy = document.querySelector("#guest-copy");
const guestRevoke = document.querySelector("#guest-revoke");
const guestPermCopy = document.querySelector("#guest-perm-copy");
const guestPermRevoke = document.querySelector("#guest-perm-revoke");
const guestRevokeAsk = document.querySelector("#guest-revoke-ask");
const guestViewerStatus = document.querySelector("#guest-viewer-status");
const guestGone = document.querySelector("#guest-gone");
const guestGoneGif = document.querySelector("#guest-gone-gif");
const gridNamesButton = document.querySelector("#grid-names");
const mApp = document.querySelector("#m-app");
const mTitle = document.querySelector("#m-title");
const mSub = document.querySelector("#m-sub");
const mScreen = document.querySelector("#m-screen");
const mFilm = document.querySelector("#m-film");
const mShade = document.querySelector("#m-shade");
const mDrawer = document.querySelector("#m-drawer");
const mDrawerTitle = document.querySelector("#m-drawer-title");
const mLives = document.querySelector("#m-drawer-lives");
const mBurger = document.querySelector("#m-burger");
const mGearBtn = document.querySelector("#m-gear");
const mDrawerClose = document.querySelector("#m-drawer-close");
const mTheaterX = document.querySelector("#m-theater-x");
const mSettings = document.querySelector("#m-settings");
const roomPicker = document.querySelector("#room-picker");
const roomPickerList = document.querySelector("#room-picker-list");
const noRoomView = document.querySelector("#no-room-view");
const noRoomTitle = document.querySelector("#no-room-title");
const noRoomText = document.querySelector("#no-room-text");
const noRoomList = document.querySelector("#no-room-list");
const roomsSwitchPop = document.querySelector("#rooms-switch-pop");
const roomsSwitchList = document.querySelector("#rooms-switch-list");
const mobileHomes = new Map();

function pinMobileHome(node) {
  if (!node || mobileHomes.has(node)) return;
  mobileHomes.set(node, { parent: node.parentElement, next: node.nextSibling });
}

function restoreMobileHome(node) {
  const home = mobileHomes.get(node);
  if (!node || !home?.parent) return;
  if (home.next && home.next.parentElement === home.parent) home.parent.insertBefore(node, home.next);
  else home.parent.append(node);
}

pinMobileHome(hiddenLives);
pinMobileHome(empty);
pinMobileHome(videoContainer);
pinMobileHome(rail);

function pointerCanHover() {
  return pointerHasHover(
    window.matchMedia("(hover: hover)").matches ? "hover" : "none",
    window.matchMedia("(pointer: fine)").matches ? "fine" : "coarse",
  );
}

function storedViewMode() {
  return readViewMode(window.localStorage);
}

function isMobileView() {
  return storedViewMode() === VIEW_MOBILE || document.body.classList.contains("view-mobile");
}

function paintViewModeButton() {
  if (!viewModeToggle) return;
  const mode = storedViewMode() || VIEW_PC;
  viewModeToggle.textContent = viewModeLabel(mode);
}

function closeMobileDrawer() {
  mDrawer?.classList.remove("is-open");
  mDrawer?.setAttribute("aria-hidden", "true");
  mShade?.classList.add("hidden");
}

function openLivesSheet() {
  if (!isMobileView()) return;
  if (mDrawer?.classList.contains("is-open")) {
    closeMobileDrawer();
    return;
  }
  mSettings?.classList.add("hidden");
  mDrawer?.classList.add("is-open");
  mDrawer?.setAttribute("aria-hidden", "false");
  mShade?.classList.remove("hidden");
}

function openMobileSettings() {
  if (!isMobileView()) return;
  closeMobileDrawer();
  mSettings?.classList.remove("hidden");
  paintMobileSettings();
}

function closeMobileSettings() {
  mSettings?.classList.remove("is-open");
  mSettings?.classList.add("hidden");
  document.querySelector("#pc-shade")?.classList.add("hidden");
}

function openPcSettings() {
  setPcLives(false);
  settingsPop?.classList.add("hidden");
  document.querySelector("#pc-shade")?.classList.remove("hidden");
  mSettings?.classList.remove("hidden");
  requestAnimationFrame(() => mSettings?.classList.add("is-open"));
  paintMobileSettings();
}

function pinMobileFrame() {
  const vv = window.visualViewport;
  if (!mApp) return;
  if (!isMobileView() || !vv) {
    mApp.style.top = "";
    mApp.style.left = "";
    mApp.style.width = "";
    mApp.style.height = "";
    return;
  }
  mApp.style.top = `${vv.offsetTop}px`;
  mApp.style.left = `${vv.offsetLeft}px`;
  mApp.style.width = `${vv.width}px`;
  mApp.style.height = `${vv.height}px`;
}

function keepFieldVisible(target) {
  const el = target || document.activeElement;
  if (!el || (el.tagName !== "INPUT" && el.tagName !== "TEXTAREA")) return;
  window.setTimeout(() => {
    el.scrollIntoView({ block: "center", inline: "nearest" });
  }, 280);
}

function paintMobileChrome() {
  if (!mApp) return;
  const on = isMobileView();
  mApp.classList.toggle("hidden", !on);
  mApp.setAttribute("aria-hidden", on ? "false" : "true");
  if (!on) return;
  const watching = visiblePeers();
  const focused = watching.find((peer) => peer.el.classList.contains("peer-focus")) || watching[watching.length - 1];
  if (mTitle) mTitle.textContent = mobileGrid && watching.length > 1 ? "Spartan Live" : (focused ? peerLabel(focused) : "Spartan Live");
  if (mSub) {
    mSub.textContent = count?.textContent || "";
    mSub.className = count?.className || "";
  }
  const theaterOn = theaterActive(theaterState);
  mApp.classList.toggle("is-theater", theaterOn);
  mTheaterX?.classList.toggle("hidden", !theaterOn);
  pinMobileFrame();
  paintMobileSettings();
  if (!mFilm) return;
  mFilm.replaceChildren();
  mFilm.classList.toggle("hidden", watching.length < 2 || theaterOn);
  const gridButton = document.createElement("button");
  gridButton.type = "button";
  gridButton.textContent = "Grid";
  gridButton.classList.toggle("is-on", mobileGrid);
  gridButton.addEventListener("click", () => {
    mobileGrid = true;
    manualFocus = null;
    syncLiveFocus();
    resizePeers();
    paintMobileChrome();
  });
  mFilm.append(gridButton);
  for (const peer of watching) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = peerLabel(peer);
    button.title = peer.name;
    button.classList.toggle("is-on", !mobileGrid && peer === focused);
    button.addEventListener("click", () => {
      mobileGrid = false;
      manualFocus = peer.name;
      syncLiveFocus();
      resizePeers();
      paintMobileChrome();
    });
    mFilm.append(button);
  }
}

function paintMobileSettings() {
  if (!mSettings || mSettings.classList.contains("hidden")) return;
  const guestView = document.body.dataset.guest === "1";
  document.querySelector("#m-set-invites")?.classList.toggle("hidden", guestView);
  document.querySelector("#m-set-account")?.classList.toggle("m-guest", guestView);
  const obsLabel = document.querySelector("#m-set-obs-label");
  if (obsLabel) obsLabel.textContent = viewerIsAdmin ? "Chaves OBS" : "OBS Studio";
  const guestLine = document.querySelector("#m-set-guest");
  if (guestLine) {
    const status = guestViewerStatus && !guestViewerStatus.classList.contains("hidden") ? guestViewerStatus.textContent : "";
    guestLine.textContent = status ? `Convite ${status}` : "";
    guestLine.classList.toggle("hidden", !guestView || !status);
  }
  const theaterVal = document.querySelector("#m-set-theater-val");
  if (theaterVal) theaterVal.textContent = theaterActive(theaterState) ? "Ligado" : "Desligado";
  const chimeVal = document.querySelector("#m-set-chimes-val");
  if (chimeVal) chimeVal.textContent = chimesEnabled() ? "Ligados" : "Desligados";
  const namesVal = document.querySelector("#m-set-names-val");
  if (namesVal) namesVal.textContent = gridNamesVisible() ? "Visíveis" : "Ocultos";
  const gifsVal = document.querySelector("#m-set-gifs-val");
  if (gifsVal) gifsVal.textContent = gifsEnabled() ? "Ligados" : "Desligados";
  const theaterAutoVal = document.querySelector("#m-set-theater-auto-val");
  if (theaterAutoVal) theaterAutoVal.textContent = theaterAutoEnabled() ? "Ligado" : "Desligado";
  const viewerCountsVal = document.querySelector("#m-set-viewer-counts-val");
  if (viewerCountsVal) viewerCountsVal.textContent = viewerCountsVisible() ? "Visível" : "Oculta";
  const modeBtn = document.querySelector("#m-set-mode");
  if (modeBtn) {
    const onMobile = isMobileView();
    const span = modeBtn.querySelector("span");
    const em = modeBtn.querySelector("em");
    if (span) span.textContent = onMobile ? "Ver como no computador" : "Ver no celular";
    if (em) em.textContent = onMobile ? "Modo PC" : "Modo Mobile";
  }
  const picking = Boolean(guestPicking && !guestView && !guestTempInvite);
  const linkVal = document.querySelector("#m-set-link-val");
  if (linkVal) linkVal.textContent = picking ? "Fechar" : "Abrir";
  document.querySelector("#m-set-hours")?.classList.toggle("hidden", !picking);
  const tempOn = Boolean(guestTempSlot && !guestTempSlot.classList.contains("hidden"));
  document.querySelector("#m-set-temp")?.classList.toggle("hidden", !tempOn);
  const clock = document.querySelector("#m-set-clock");
  if (clock) clock.textContent = guestClock?.textContent || "";
  const permOn = Boolean(guestPermSlot && !guestPermSlot.classList.contains("hidden"));
  document.querySelector("#m-set-perm")?.classList.toggle("hidden", !permOn);
  const note = document.querySelector("#m-set-note");
  if (note) {
    const warn = document.querySelector("#guest-warn");
    note.textContent = warn && !warn.classList.contains("hidden") ? warn.textContent : "";
  }
}

function mountMobile() {
  if (!mScreen || !mLives) return;
  mScreen.append(empty, videoContainer);
  mLives.append(hiddenLives, rail);
  rail?.classList.remove("hidden");
  closeMobileDrawer();
  closeMobileSettings();
  pinMobileFrame();
}

function unmountMobile() {
  closeMobileDrawer();
  closeMobileSettings();
  restoreMobileHome(videoContainer);
  restoreMobileHome(empty);
  restoreMobileHome(hiddenLives);
  restoreMobileHome(rail);
  mApp?.classList.add("hidden");
  mApp?.classList.remove("is-theater");
  mTheaterX?.classList.add("hidden");
  pinMobileFrame();
}

function applyViewMode(mode) {
  const next = rememberViewMode(window.localStorage, mode) || VIEW_PC;
  const mobile = next === VIEW_MOBILE;
  document.body.classList.toggle("view-mobile", mobile);
  document.body.classList.toggle("view-pc", next === VIEW_PC);
  if (mobile) mountMobile();
  else unmountMobile();
  paintViewModeButton();
  packHeader();
  resizePeers();
  syncLiveFocus();
  paintRail();
  paintMobileChrome();
  if (!mobile && settingsPop && !settingsPop.classList.contains("hidden")) placeSettings();
}

function packHeader() {
  if (isMobileView()) return;
  const compact = headerShouldCompact(window.innerWidth, HEADER_COMPACT_PX);
  document.body.classList.toggle("header-compact", compact);
  if (!headerActions || !headerOverflow || !guestTools || !theaterButton || !gridButton || !logoutButton || !settingsButton) return;
  if (compact) {
    headerOverflow.append(guestTools, theaterButton, gridButton, logoutButton);
    return;
  }
  headerActions.insertBefore(guestTools, settingsButton);
  headerActions.insertBefore(theaterButton, settingsButton);
  headerActions.insertBefore(gridButton, settingsButton);
  headerActions.append(logoutButton);
}

const SAD_INDEX_KEY = "spartan-live-sad-gif-idx";
const HAPPY_INDEX_KEY = "spartan-live-happy-gif-idx";

function readStoredGifIndex(key, total) {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return Math.floor(Math.random() * total) - 1;
    const parsed = Number.parseInt(raw, 10);
    return Number.isInteger(parsed) ? parsed : -1;
  } catch {
    return -1;
  }
}

function saveStoredGifIndex(key, index) {
  try { localStorage.setItem(key, String(index)); } catch { /* sem armazenamento */ }
}

let sadGifIndex = readStoredGifIndex(SAD_INDEX_KEY, SAD_GIFS.length);
let happyGifIndex = readStoredGifIndex(HAPPY_INDEX_KEY, HAPPY_GIFS.length);
let currentEmptyMode = "";
let guestGoneTimer = 0;
let guestGifIndex = 0;

function advanceSadGif() {
  const picked = pickNextGif(SAD_GIFS, sadGifIndex);
  sadGifIndex = picked.index;
  saveStoredGifIndex(SAD_INDEX_KEY, sadGifIndex);
  currentEmptyMode = "sad";
  if (emptyGif) {
    emptyGif.classList.remove("is-broken");
    emptyGif.src = picked.src;
  }
}

function advanceHappyGif() {
  const picked = pickNextGif(HAPPY_GIFS, happyGifIndex);
  happyGifIndex = picked.index;
  saveStoredGifIndex(HAPPY_INDEX_KEY, happyGifIndex);
  currentEmptyMode = "happy";
  if (emptyGif) {
    emptyGif.classList.remove("is-broken");
    emptyGif.src = picked.src;
  }
}

const gifDurationCache = new Map();
let gifCarouselTimer = 0;
let gifCarouselToken = 0;
let gifCarouselMode = "";

async function gifDuration(src) {
  if (gifDurationCache.has(src)) return gifDurationCache.get(src);
  try {
    const response = await fetch(src, { credentials: "same-origin" });
    if (!response.ok) throw new Error("gif");
    const duration = webpLoopMs(new Uint8Array(await response.arrayBuffer()));
    const loop = duration > 0 ? duration : 1000;
    gifDurationCache.set(src, loop);
    return loop;
  } catch {
    return 1000;
  }
}

function stopEmptyRotate() {
  gifCarouselToken += 1;
  gifCarouselMode = "";
  window.clearTimeout(gifCarouselTimer);
  gifCarouselTimer = 0;
}

function armGifCarousel(mode) {
  if (!gifsEnabled()) {
    stopEmptyRotate();
    return;
  }
  if (gifCarouselMode === mode) return;
  gifCarouselMode = mode;
  const token = ++gifCarouselToken;
  window.clearTimeout(gifCarouselTimer);
  gifCarouselTimer = 0;
  const step = async () => {
    const list = mode === "happy" ? HAPPY_GIFS : SAD_GIFS;
    const index = mode === "happy" ? happyGifIndex : sadGifIndex;
    const src = list[index] || list[0];
    const loop = await gifDuration(src);
    if (token !== gifCarouselToken) return;
    gifCarouselTimer = window.setTimeout(() => {
      if (token !== gifCarouselToken) return;
      if (!empty || empty.classList.contains("hidden")) return;
      if (mode === "happy") advanceHappyGif();
      else advanceSadGif();
      step();
    }, gifCarouselWaitMs(loop));
  };
  step();
}

function startEmptyRotate() {
  if (!gifsEnabled()) {
    stopEmptyRotate();
    return;
  }
  armGifCarousel(currentEmptyMode === "happy" ? "happy" : "sad");
}

function paintGifPreference() {
  const on = gifsEnabled();
  empty?.classList.toggle("is-text-only", !on);
  guestGone?.classList.toggle("gifs-off", !on);
  if (!on) {
    stopEmptyRotate();
    window.clearInterval(guestGoneTimer);
    guestGoneTimer = 0;
    return;
  }
  if (empty && !empty.classList.contains("hidden")) startEmptyRotate();
  if (guestGone && !guestGone.classList.contains("hidden")) startGuestGoneGif();
}

function startGuestGoneGif() {
  window.clearInterval(guestGoneTimer);
  guestGoneTimer = 0;
  if (!guestGone || guestGone.classList.contains("hidden") || !gifsEnabled()) return;
  guestGoneGif.src = SAD_GIFS[guestGifIndex] || SAD_GIFS[0];
  guestGoneTimer = window.setInterval(() => {
    if (!gifsEnabled()) return;
    const next = pickNextGif(SAD_GIFS, guestGifIndex);
    guestGifIndex = next.index;
    guestGoneGif.src = next.src;
  }, 4000);
}

if (emptyGif) {
  emptyGif.addEventListener("error", () => emptyGif.classList.add("is-broken"));
  emptyGif.addEventListener("load", () => emptyGif.classList.remove("is-broken"));
  if (gifsEnabled()) advanceSadGif();
  paintGifPreference();
}

const VOLUME_MAP_KEY = "spartan-live-peer-volumes";
function loadVolumeMap() {
  try {
    const raw = JSON.parse(localStorage.getItem(VOLUME_MAP_KEY) || "{}");
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}
function persistVolumeMap(map) {
  try { localStorage.setItem(VOLUME_MAP_KEY, JSON.stringify(map)); } catch { /* sem armazenamento */ }
}
let peerVolumes = loadVolumeMap();
let hoveredPeer = null;
let theaterState = createTheaterState();
let toastState = createToastQueue();

const arrivalToast = document.createElement("div");
arrivalToast.className = "arrival-toast hidden";
arrivalToast.setAttribute("role", "status");
const arrivalToastOpen = document.createElement("button");
arrivalToastOpen.type = "button";
arrivalToastOpen.className = "arrival-toast-open";
const arrivalToastDot = document.createElement("span");
arrivalToastDot.className = "arrival-toast-dot";
const arrivalToastText = document.createElement("span");
arrivalToastText.className = "arrival-toast-text";
arrivalToastOpen.append(arrivalToastDot, arrivalToastText);
const arrivalToastClose = document.createElement("button");
arrivalToastClose.type = "button";
arrivalToastClose.className = "arrival-toast-close";
arrivalToastClose.setAttribute("aria-label", "Fechar aviso");
arrivalToastClose.textContent = "✕";
arrivalToast.append(arrivalToastOpen, arrivalToastClose);
if (appView) appView.append(arrivalToast);

function arrivalToastOpenNow() {
  return Boolean(toastState.active);
}

function syncToastHold() {
  if (!toastState.active) return;
  const next = holdToast(toastState, arrivalToast.matches(":hover"), Date.now());
  if (next !== toastState) toastState = next;
}

function syncToastMount() {
  const host = document.fullscreenElement || appView || document.body;
  if (host && arrivalToast.parentElement !== host) {
    host.append(arrivalToast);
  }
}

function paintArrivalToast() {
  syncToastMount();
  const active = toastState.active;
  if (!active || appView?.classList.contains("hidden")) {
    arrivalToast.classList.add("hidden");
    arrivalToast.dataset.peer = "";
    return;
  }
  arrivalToast.dataset.peer = active.name;
  arrivalToastText.textContent = `${active.name} entrou online — clique para assistir`;
  arrivalToast.classList.remove("hidden");
  syncToastHold();
}

function openToastStream(name) {
  if (!name || !catalog.has(name)) return;
  const existing = peers.get(name);
  if (existing) {
    if (existing.hidden) {
      existing.hidden = false;
      existing.el.classList.remove("peer-hidden");
    }
    refreshGrid();
    existing.resume?.();
    return;
  }
  addStream({ name });
  refreshGrid();
  const created = peers.get(name);
  created?.resume?.();
}

function dismissArrivalToast() {
  toastState = dismissActiveToast(toastState, Date.now());
  paintArrivalToast();
}

arrivalToastOpen.addEventListener("click", (event) => {
  event.stopPropagation();
  const targetName = arrivalToast.dataset.peer || toastState.active?.name || "";
  dismissArrivalToast();
  if (targetName) openToastStream(targetName);
});

arrivalToastClose.addEventListener("click", (event) => {
  event.stopPropagation();
  dismissArrivalToast();
});

arrivalToast.addEventListener("pointerenter", () => {
  toastState = holdToast(toastState, true, Date.now());
});

arrivalToast.addEventListener("pointerleave", () => {
  toastState = holdToast(toastState, false, Date.now());
});

document.addEventListener("fullscreenchange", () => {
  syncToastMount();
  resizePeers();
});

window.addEventListener("resize", () => {
  if (visibleCount() === 2) resizePeers();
});

window.setInterval(() => {
  if (!toastState.active && (!toastState.queue || toastState.queue.length === 0)) return;
  const next = tickToastQueue(toastState, Date.now());
  if (next !== toastState) {
    toastState = next;
    paintArrivalToast();
  }
}, 200);

const peers = new Map();
const catalog = new Map();
const GRID_ORDER_KEY = `spartan-live-grid-order-${ROOM_SLUG || "principal"}`;
let gridOrder = loadGridOrder();
let gridDrag = null;

function loadGridOrder() {
  try {
    const raw = localStorage.getItem(GRID_ORDER_KEY);
    return raw ? normalizeGridOrder(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

function rememberGridOrder() {
  try { localStorage.setItem(GRID_ORDER_KEY, JSON.stringify(normalizeGridOrder(gridOrder))); } catch { /* sem armazenamento */ }
}

function applyGridOrder() {
  const ordered = orderNames([...peers.keys()], gridOrder);
  const present = new Set(ordered);
  gridOrder = normalizeGridOrder([...ordered, ...gridOrder.filter((name) => !present.has(name))]);
  for (const [name, peer] of peers) {
    const index = ordered.indexOf(name);
    if (index >= 0) peer.el.style.order = String(index);
  }
}

let presence = { primed: false, people: {} };
let returns = {};
const CHIME_RECENT_KEY = "spartan-live-chime-recent";

function loadChimeRecent() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(CHIME_RECENT_KEY) || "{}");
    return saved && typeof saved === "object" ? saved : {};
  } catch {
    return {};
  }
}

function rememberChimes(recent) {
  chimeRecent = recent;
  try { sessionStorage.setItem(CHIME_RECENT_KEY, JSON.stringify(recent)); } catch { /* aba privada */ }
}

let chimeRecent = loadChimeRecent();
const CHIME_KEY = "spartan-live-chimes";
let soundCtx = null;
const soundBuffers = {};
let soundLoading = null;
let rawSoundBytes = null;
let rawSoundPromise = null;
let currentChimeSource = null;
const chimeAudioEls = {
  enter: typeof Audio !== "undefined" ? new Audio("/entrar.mp3") : null,
  exit: typeof Audio !== "undefined" ? new Audio("/sair.mp3") : null,
};
for (const el of Object.values(chimeAudioEls)) {
  if (el) el.preload = "auto";
}

function fetchRawSounds() {
  if (rawSoundBytes) return Promise.resolve(rawSoundBytes);
  if (rawSoundPromise) return rawSoundPromise;
  rawSoundPromise = (async () => {
    const out = {};
    for (const [kind, url] of [["enter", "/entrar.mp3"], ["exit", "/sair.mp3"]]) {
      const response = await fetch(url);
      if (response.ok) out[kind] = await response.arrayBuffer();
    }
    rawSoundBytes = out;
    return out;
  })().catch(() => {
    rawSoundPromise = null;
    return null;
  });
  return rawSoundPromise;
}

function ensureSound() {
  if (!soundCtx && typeof AudioContext !== "undefined") soundCtx = new AudioContext();
  return soundCtx;
}

function loadSounds() {
  const ctx = ensureSound();
  if (!ctx) return Promise.resolve();
  if (soundBuffers.enter && soundBuffers.exit) return Promise.resolve();
  if (soundLoading) return soundLoading;
  soundLoading = (async () => {
    const raw = await fetchRawSounds();
    if (!raw) {
      soundLoading = null;
      return;
    }
    for (const kind of ["enter", "exit"]) {
      if (raw[kind] && !soundBuffers[kind]) {
        soundBuffers[kind] = await ctx.decodeAudioData(raw[kind].slice(0));
      }
    }
  })().catch(() => {
    soundLoading = null;
  });
  return soundLoading;
}

function unlockSound() {
  const ctx = ensureSound();
  if (ctx && ctx.state === "suspended") {
    ctx.resume().catch(() => {});
  }
  loadSounds();
  if (pendingChime && !chimeBusy) {
    flushChime(Date.now());
  }
}

for (const ev of ["pointerdown", "mousedown", "keydown", "touchstart", "click"]) {
  document.addEventListener(ev, unlockSound, { passive: true });
}
window.addEventListener("focus", () => {
  if (pendingChime && !chimeBusy) flushChime(Date.now());
});

function chimesEnabled() {
  return prefEnabled(CHIME_KEY, "chimes");
}

function paintChimeButton() {
  const button = document.querySelector("#chimes");
  if (!button) return;
  const on = chimesEnabled();
  button.textContent = on ? "Sons de entrada: ligados" : "Sons de entrada: desligados";
  button.classList.toggle("is-off", !on);
}

const GRID_NAMES_KEY = "spartan-live-grid-names";

function gridNamesVisible() {
  return prefEnabled(GRID_NAMES_KEY, "gridNames");
}

function paintGridNamesButton() {
  if (!gridNamesButton) return;
  const on = gridNamesVisible();
  gridNamesButton.textContent = on ? "Ocultar nomes no grid" : "Ativar nomes no grid";
  gridNamesButton.classList.toggle("is-off", !on);
  appView.classList.toggle("hide-peer-names", !on);
}

function paintGifButton() {
  const button = document.querySelector("#gifs");
  if (!button) return;
  const on = gifsEnabled();
  button.textContent = on ? "GIFs: ligados" : "GIFs: desligados";
  button.classList.toggle("is-off", !on);
}

function paintViewerCountsButton() {
  const button = document.querySelector("#viewer-counts");
  const on = viewerCountsVisible();
  if (button) {
    button.textContent = on ? "Contagem no grid: visível" : "Contagem no grid: oculta";
    button.classList.toggle("is-off", !on);
  }
  appView.classList.toggle("hide-viewer-counts", !on);
}

function restoreSitePreferences() {
  for (const key of PREF_STORAGE_KEYS) {
    try { localStorage.removeItem(key); } catch { /* sem armazenamento */ }
  }
  applySitePreferences();
}

function applySitePreferences() {
  paintChimeButton();
  paintGridNamesButton();
  paintGifButton();
  paintViewerCountsButton();
  paintGifPreference();
  tickTheater();
  paintMobileSettings();
}

async function loadSiteSettings() {
  try {
    const response = await fetch("/api/settings", { credentials: "same-origin" });
    if (response.ok) {
      const data = await response.json();
      for (const key of Object.keys(DEFAULT_SITE_SETTINGS)) {
        if (typeof data?.[key] === "boolean") siteDefaults[key] = data[key];
      }
    }
  } catch {
    /* offline: mantém os padrões ligados */
  }
  applySitePreferences();
}

function stopActiveChime() {
  if (currentChimeSource) {
    try { currentChimeSource.stop(); } catch { /* já parou */ }
    currentChimeSource = null;
  }
  for (const other of Object.values(chimeAudioEls)) {
    if (other && !other.paused) {
      try {
        other.pause();
        other.currentTime = 0;
      } catch { /* já parado */ }
    }
  }
}

async function playChime(kind) {
  if (!chimesEnabled()) return false;
  const el = chimeAudioEls[kind];
  if (el) {
    try {
      stopActiveChime();
      el.currentTime = 0;
      await el.play();
      return true;
    } catch { /* fallback para AudioContext se bloqueado ou falhou */ }
  }
  const ctx = ensureSound();
  if (ctx) {
    if (ctx.state === "suspended") {
      try {
        await Promise.race([
          ctx.resume(),
          new Promise((_, reject) => setTimeout(reject, 120)),
        ]);
      } catch { /* ainda suspenso sem clique na página */ }
    }
    if (ctx.state === "running") {
      try {
        await Promise.race([
          loadSounds(),
          new Promise((_, reject) => setTimeout(reject, 400)),
        ]);
      } catch { /* segue */ }
      const buffer = soundBuffers[kind];
      if (buffer) {
        try {
          stopActiveChime();
          const source = ctx.createBufferSource();
          source.buffer = buffer;
          source.connect(ctx.destination);
          currentChimeSource = source;
          source.onended = () => {
            if (currentChimeSource === source) currentChimeSource = null;
          };
          source.start();
          return true;
        } catch {
          return false;
        }
      }
    }
  }
  return false;
}

let pendingChime = null;
let chimeBusy = false;

function queueChime(kind, names) {
  if (appView.classList.contains("hidden") || !names.length || !chimesEnabled()) return;
  pendingChime = { kind, names: names.slice(), queuedAt: Date.now() };
}

async function flushChime(now) {
  if (appView.classList.contains("hidden") || !chimesEnabled()) {
    pendingChime = null;
    return;
  }
  if (!pendingChime || chimeBusy) return;
  if (now - (pendingChime.queuedAt || now) > 15_000) {
    pendingChime = null;
    return;
  }
  const job = pendingChime;
  chimeBusy = true;
  try {
    if (appView.classList.contains("hidden")) {
      pendingChime = null;
      return;
    }
    const due = dueChimes(job.names.map((name) => `${job.kind}:${name}`), chimeRecent, now);
    if (!due.play.length) {
      if (pendingChime === job) pendingChime = null;
      return;
    }
    const played = await playChime(job.kind);
    if (played) {
      rememberChimes(due.recent);
      if (pendingChime === job) pendingChime = null;
    }
  } finally {
    chimeBusy = false;
  }
}
let viewerRole = "owner";
let viewerIsAdmin = false;
let viewerIsModerator = false;
let viewerCanDownload = false;
let viewerUser = "";
let viewerGuestKind = "";
let guestTempInvite = null;
let guestPermInvite = null;
let guestPicking = false;
let guestPickTimer = 0;
let guestHoldTimer = 0;
let guestHoldDone = false;
let guestCopyTimer = 0;
let guestRevokeKind = "temporary";
let guestWarnTimer = 0;
let audienceCache = [];
let audienceLive = "";
let manualFocus = null;
let autoFocus = false;
let mobileGrid = false;

function storedNick() {
  try { return cleanNick(localStorage.getItem(NICK_KEY) || ""); } catch { return ""; }
}

// Quem tem conta não escolhe apelido: o login já é o nome. O apelido guardado
// também registra de onde veio, para o convidado que abre um link num navegador
// que já teve conta ser perguntado de novo (e não herdar o nome do dono).
const NICK_SOURCE_KEY = "spartan-live-nick-source";

function storedNickSource() {
  try { return localStorage.getItem(NICK_SOURCE_KEY) || ""; } catch { return ""; }
}

function rememberNick(value, source = "guest") {
  try {
    localStorage.setItem(NICK_KEY, value);
    localStorage.setItem(NICK_SOURCE_KEY, source);
  } catch { /* sem armazenamento */ }
}

function guestNickReady() {
  return Boolean(storedNick()) && storedNickSource() === "guest";
}

function watchPayload(names) {
  return JSON.stringify({ names, nick: storedNick() });
}

function pingWatch(names) {
  if (!storedNick() || !names.length) return;
  fetch(roomApi("/api/watch"), {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: watchPayload(names),
  }).catch(() => {});
}

function showGuestWarn(text) {
  if (!guestWarn) return;
  guestWarn.textContent = text;
  guestWarn.classList.remove("hidden");
  paintMobileSettings();
  window.clearTimeout(guestWarnTimer);
  guestWarnTimer = window.setTimeout(() => {
    guestWarn.classList.add("hidden");
    guestWarn.textContent = "";
    paintMobileSettings();
  }, 4000);
}

function nickGateOpen() {
  return Boolean(nickAsk && !nickAsk.classList.contains("hidden"));
}

function viewGateOpen() {
  return Boolean(viewAsk && !viewAsk.classList.contains("hidden"));
}

function showNickGate() {
  if (!nickAsk) return;
  loginView.classList.add("hidden");
  passwordView.classList.add("hidden");
  appView.classList.add("hidden");
  viewAsk?.classList.add("hidden");
  nickAsk.classList.remove("hidden");
  if (nickInput) nickInput.value = storedNick();
  if (nickError) nickError.textContent = "";
  nickInput?.focus();
}

function hideNickGate() {
  nickAsk?.classList.add("hidden");
}

function showViewModeAsk() {
  if (!viewAsk) {
    applyViewMode(VIEW_PC);
    return finishEnterApp();
  }
  loginView.classList.add("hidden");
  passwordView.classList.add("hidden");
  appView.classList.add("hidden");
  hideNickGate();
  viewAsk.classList.remove("hidden");
}

function hideViewModeAsk() {
  viewAsk?.classList.add("hidden");
}

function finishEnterApp() {
  hideNickGate();
  hideViewModeAsk();
  showApp();
  paintGuest();
  if (viewerCanDownload) void checkVersionNotice();
  else closeVersionNotice();
  chatUI?.refresh();
  if (viewerRole !== "guest") return loadGuestBar().then(() => refresh());
  return refresh();
}

function enterApp() {
  hideGuestGone();
  if (viewerRole === "guest") {
    // O convidado escolhe o apelido do crachá; a conta já entra com o nome dela.
    if (!guestNickReady()) {
      showNickGate();
      return;
    }
  } else if (viewerUser) {
    rememberNick(viewerUser, "account");
  } else if (!storedNick()) {
    showNickGate();
    return;
  }
  hideNickGate();
  if (!storedViewMode()) {
    showViewModeAsk();
    return;
  }
  applyViewMode(storedViewMode());
  return finishEnterApp();
}

function chooseViewMode(mode) {
  applyViewMode(mode);
  hideViewModeAsk();
  return finishEnterApp();
}

function closeAudience() {
  audienceLive = "";
  audiencePop?.classList.add("hidden");
}

function paintAudienceList() {
  if (!audiencePop || !audienceList || !audienceTitle) return;
  audienceList.replaceChildren();
  if (!audienceLive) {
    audienceTitle.textContent = "Lives";
    audienceBack?.classList.add("hidden");
    if (!audienceCache.length) {
      if (audienceEmpty) {
        audienceEmpty.textContent = "Nenhuma live no ar.";
        audienceEmpty.classList.remove("hidden");
      }
      return;
    }
    audienceEmpty?.classList.add("hidden");
    for (const live of audienceCache) {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      const marks = audienceMarks(live.viewers, live.guests, live.permanent);
      const label = liveLabel(live.name, live.you);
      button.textContent = marks ? `${label}  ${marks}` : label;
      button.title = live.name;
      button.addEventListener("click", () => {
        audienceLive = live.name;
        paintAudienceList();
      });
      item.append(button);
      audienceList.append(item);
    }
    return;
  }
  const live = audienceCache.find((row) => row.name === audienceLive);
  audienceTitle.textContent = `Espectadores · ${liveLabel(audienceLive, Boolean(live?.you))}`;
  audienceBack?.classList.remove("hidden");
  const people = sortPeople(live?.people || []);
  if (!people.length) {
    if (audienceEmpty) {
      audienceEmpty.textContent = "Ninguém assistindo agora.";
      audienceEmpty.classList.remove("hidden");
    }
    return;
  }
  audienceEmpty?.classList.add("hidden");
  for (const person of people) {
    const item = document.createElement("li");
    const mark = kindMark(person.kind);
    const label = person.you
      ? (live?.you ? "Você (transmitindo)" : "Você")
      : person.nick;
    item.textContent = mark ? `${label}  ${mark}` : label;
    audienceList.append(item);
  }
}

async function openAudience(liveName = "") {
  if (viewerRole === "guest") return;
  try {
    const data = await api(roomApi("/api/audience"));
    audienceCache = sortLiveRows(Array.isArray(data.lives) ? data.lives : []);
    audienceLive = liveName && audienceCache.some((live) => live.name === liveName) ? liveName : "";
    audiencePop.classList.remove("hidden");
    paintAudienceList();
  } catch (error) {
    if (error.guestEnded) showGuestGone(error.guestEnd);
  }
}

function hideGuestGone() {
  window.clearInterval(guestGoneTimer);
  guestGone.classList.add("hidden");
}

function showGuestGone(reason) {
  const line = guestGone.querySelector("p");
  if (line) line.textContent = guestEndMessage(reason);
  if (!guestGone.classList.contains("hidden")) return;
  chatUI?.reset();
  window.clearInterval(guestGoneTimer);
  stopAll();
  loginView.classList.add("hidden");
  passwordView.classList.add("hidden");
  appView.classList.add("hidden");
  hideNickGate();
  closeAudience();
  closeUsers();
  guestGone.classList.remove("hidden");
  startGuestGoneGif();
}

function paintAdminTools() {
  const staff = viewerIsAdmin || viewerIsModerator;
  document.querySelector("#m-set-people")?.classList.toggle("hidden", !staff);
  document.querySelector("#m-set-rooms-admin")?.classList.toggle("hidden", !viewerIsAdmin);
  document.querySelector("#m-set-defaults")?.classList.toggle("hidden", !viewerIsAdmin);
  const obsLabel = document.querySelector("#m-set-obs-label");
  if (obsLabel) obsLabel.textContent = viewerIsAdmin ? "Chaves OBS" : "OBS Studio";
}

function paintProgramAccess() {
  const allowed = Boolean(viewerCanDownload);
  for (const id of ["#download", "#download-note", "#m-set-download", "#m-set-download-note"]) {
    const node = document.querySelector(id);
    if (node) node.classList.toggle("hidden", !allowed);
  }
  if (!allowed) {
    document.querySelector("#download-ask")?.classList.add("hidden");
    closeVersionNotice();
  }
}

// Nome no topo, à esquerda da engrenagem: a conta quando é conta, o crachá do
// convite quando é convidado. Fica vazio no login.
function paintWhoami() {
  const text = identityLabel({
    role: viewerRole === "guest" ? "guest" : viewerIsAdmin ? "admin" : viewerUser ? "user" : "",
    user: viewerUser,
    kind: viewerGuestKind,
    accessId: viewerGuestKind === "permanent" ? 3 : 2,
  }, storedNick());
  for (const label of [whoamiLabel, mWhoLabel]) {
    if (!label) continue;
    label.textContent = text;
    label.classList.toggle("hidden", !text);
  }
}

// Guarda quem está logado assim que a sessão abre (login ou /api/me). Sem isso o
// admin só via "Contas de acesso" depois de recarregar a página.
function applyViewer(me) {
  viewerUser = String(me?.user || "");
  viewerRole = me?.role === "guest" ? "guest" : me?.role === "admin" ? "owner" : "user";
  viewerIsAdmin = me?.role === ROLE_ADMIN;
  viewerIsModerator = Boolean(!viewerIsAdmin && me?.moderator);
  viewerCanDownload = typeof me?.canDownload === "boolean"
    ? me.canDownload
    : Boolean(me?.role && me.role !== "guest" && me?.user && !me?.mustChange);
  if (Number(me?.accessId) === 3) viewerGuestKind = "permanent";
  else if (Number(me?.accessId) === 2) viewerGuestKind = "temporary";
  else viewerGuestKind = me?.kind || "";
  document.body.dataset.guest = viewerRole === "guest" ? "1" : "";
  paintAdminTools();
  paintProgramAccess();
  paintWhoami();
  paintRoomControls();
}

function paintRoomControls() {
  const showSwitch = viewerRole !== "guest" && accessibleRooms.length > 1;
  document.querySelector("#m-set-rooms-group")?.classList.toggle("hidden", !showSwitch);
  const current = accessibleRooms.find((room) => room.id === currentRoomId);
  const label = document.querySelector("#m-set-rooms-val");
  if (label) label.textContent = current?.name || "Abrir";
}

function roomPickUrl(room) {
  return room?.id === "principal" ? "/?sala=principal" : (room?.url || "/");
}

function renderRoomChoices(container, rooms, { currentId = "", disabledCurrent = false } = {}) {
  if (!container) return;
  container.replaceChildren();
  for (const room of rooms || []) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "room-pick";
    const isCurrent = disabledCurrent && room.id === currentId;
    button.textContent = isCurrent ? `${room.name} · Atual` : room.name;
    if (isCurrent) {
      button.disabled = true;
      button.setAttribute("aria-current", "true");
    } else {
      button.addEventListener("click", () => {
        if (isCurrent) return;
        location.assign(roomPickUrl(room));
      });
    }
    container.append(button);
  }
}

function hideRoomViews() {
  roomPicker?.classList.add("hidden");
  noRoomView?.classList.add("hidden");
}

function showRoomPicker(rooms) {
  hideGuestGone();
  loginView.classList.add("hidden");
  passwordView.classList.add("hidden");
  appView.classList.add("hidden");
  hideNickGate();
  hideViewModeAsk();
  noRoomView?.classList.add("hidden");
  renderRoomChoices(roomPickerList, rooms);
  roomPicker?.classList.remove("hidden");
}

function showNoRoom(rooms, room = null) {
  hideGuestGone();
  loginView.classList.add("hidden");
  passwordView.classList.add("hidden");
  appView.classList.add("hidden");
  hideNickGate();
  hideViewModeAsk();
  roomPicker?.classList.add("hidden");
  if (room) {
    if (noRoomTitle) noRoomTitle.textContent = "Sem acesso a esta sala";
    if (noRoomText) noRoomText.textContent = `Sua conta não tem acesso à sala ${room.name}. Escolha uma das suas salas abaixo.`;
  } else {
    if (noRoomTitle) noRoomTitle.textContent = "Sem acesso";
    if (noRoomText) noRoomText.textContent = "Sua conta não tem acesso a nenhuma sala. Peça ao admin para liberar uma.";
  }
  renderRoomChoices(noRoomList, rooms || []);
  noRoomView?.classList.remove("hidden");
}

function openRoomsSwitch() {
  if (viewerRole === "guest") return;
  if (roomsSwitchPop && !roomsSwitchPop.classList.contains("hidden")) {
    closeRoomsSwitch();
    return;
  }
  api(roomApi("/api/me"))
    .then((me) => {
      accessibleRooms = Array.isArray(me.rooms) ? me.rooms : accessibleRooms;
      currentRoomId = me.room?.id || currentRoomId;
      renderRoomChoices(roomsSwitchList, accessibleRooms, { currentId: currentRoomId, disabledCurrent: true });
      roomsSwitchPop?.classList.remove("hidden");
    })
    .catch(() => {});
}

function closeRoomsSwitch() {
  roomsSwitchPop?.classList.add("hidden");
}

async function boot() {
  hideRoomViews();
  let me;
  try {
    me = await api(roomApi("/api/me"));
  } catch (error) {
    if (error.guestEnded) {
      showGuestGone(error.guestEnd);
      return;
    }
    showLogin();
    return;
  }
  applyViewer(me);
  accessibleRooms = Array.isArray(me.rooms) ? me.rooms : [];
  currentRoomId = me.room?.id || (ROOM_SLUG || "principal");
  paintRoomControls();
  if (me.mustChange) {
    showPasswordGate();
    return;
  }
  if (viewerRole === "guest") {
    const target = accessibleRooms[0] || null;
    const targetBase = target?.id === "principal" ? "" : (target?.url || "");
    if (target && targetBase !== ROOM_BASE) {
      location.replace(targetBase || "/");
      return;
    }
    if (Number(me.exp) > Date.now()) {
      if (viewerGuestKind === "permanent") guestPermInvite = { exp: me.exp };
      else guestTempInvite = { exp: me.exp };
    }
    return enterApp();
  }
  if (ROOM_BASE) {
    if (me.roomAllowed === false) {
      showNoRoom(accessibleRooms, me.room);
      return;
    }
    return enterApp();
  }
  const explicitPrincipal = new URLSearchParams(location.search).get("sala") === "principal";
  if (!accessibleRooms.length) {
    showNoRoom([], null);
    return;
  }
  if (accessibleRooms.length === 1) {
    const only = accessibleRooms[0];
    if (only.id === "principal") return enterApp();
    location.replace(only.url);
    return;
  }
  if (explicitPrincipal && accessibleRooms.some((room) => room.id === "principal")) {
    return enterApp();
  }
  showRoomPicker(accessibleRooms);
}

function paintGuest() {
  paintAdminTools();
  paintWhoami();
  if (viewerRole === "guest" && viewerGuestKind !== "permanent" && guestTempInvite && guestTempInvite.exp <= Date.now()) {
    guestTempInvite = null;
    showGuestGone("expired");
    return;
  }
  if (guestTempInvite && guestTempInvite.exp <= Date.now()) guestTempInvite = null;
  if (guestTempInvite) {
    guestPicking = false;
    window.clearTimeout(guestPickTimer);
  }
  const guestView = viewerRole === "guest";
  const hasTemp = Boolean(guestTempInvite);
  const hasPerm = Boolean(guestPermInvite);
  guestGenerate.classList.toggle("hidden", guestView || guestPicking);
  if (audienceOpen) audienceOpen.classList.toggle("hidden", guestView);
  guestHours.classList.toggle("hidden", !guestPicking || guestView);
  if (guestPermSlot) guestPermSlot.classList.toggle("hidden", !hasPerm || guestView);
  if (guestTempSlot) guestTempSlot.classList.toggle("hidden", !hasTemp || guestView);
  if (hasTemp && guestClock) guestClock.textContent = guestRemainLabel(guestTempInvite.exp);
  if (guestViewerStatus) {
    if (!guestView) {
      guestViewerStatus.classList.add("hidden");
      guestViewerStatus.textContent = "";
    } else if (viewerGuestKind === "permanent") {
      guestViewerStatus.textContent = "Permanente";
      guestViewerStatus.classList.remove("hidden");
    } else if (guestTempInvite) {
      guestViewerStatus.textContent = guestRemainLabel(guestTempInvite.exp);
      guestViewerStatus.classList.remove("hidden");
    } else {
      guestViewerStatus.classList.add("hidden");
      guestViewerStatus.textContent = "";
    }
  }
  paintMobileSettings();
}

async function loadGuestBar() {
  if (viewerRole === "guest") return;
  try {
    const data = await api(roomApi("/api/guest"));
    guestTempInvite = data.temporary?.active ? data.temporary : null;
    guestPermInvite = data.permanent?.active ? data.permanent : null;
  } catch (error) {
    if (error.guestEnded) showGuestGone(error.guestEnd);
    return;
  }
  paintGuest();
}

function showLogin() {
  pendingChime = null;
  stopAll();
  chatUI?.reset();
  versionNoticeToken += 1;
  versionNoticeBusy = false;
  versionNoticeDone = false;
  document.querySelector("#version-pop")?.classList.add("hidden");
  hideGuestGone();
  hideRoomViews();
  closeRoomsSwitch();
  accessibleRooms = [];
  currentRoomId = "principal";
  viewerRole = "owner";
  viewerIsAdmin = false;
  viewerIsModerator = false;
  viewerCanDownload = false;
  viewerUser = "";
  viewerGuestKind = "";
  versionNoticeValue = "";
  paintAdminTools();
  paintProgramAccess();
  paintRoomControls();
  paintWhoami();
  closeUsers();
  guestTempInvite = null;
  guestPermInvite = null;
  guestPicking = false;
  window.clearTimeout(guestPickTimer);
  window.clearTimeout(guestHoldTimer);
  window.clearTimeout(guestWarnTimer);
  hideNickGate();
  hideViewModeAsk();
  closeAudience();
  // Sair não pode deixar Ajustes, avisos nem o app do celular abertos por cima do login.
  settingsPop?.classList.add("hidden");
  closeMobileSettings();
  closeMobileDrawer();
  document.querySelector("#guest-revoke-ask")?.classList.add("hidden");
  document.querySelector("#download-ask")?.classList.add("hidden");
  document.querySelector("#password-ask")?.classList.add("hidden");
  unmountMobile();
  document.body.dataset.guest = "";
  appView.classList.add("hidden");
  passwordView.classList.add("hidden");
  loginView.classList.remove("hidden");
  const passwordField = loginForm?.querySelector('input[name="password"]');
  if (passwordField) passwordField.value = "";
  paintGuest();
}

function showPasswordGate() {
  pendingChime = null;
  stopAll();
  hideGuestGone();
  hideRoomViews();
  hideNickGate();
  closeAudience();
  loginView.classList.add("hidden");
  appView.classList.add("hidden");
  passwordView.classList.remove("hidden");
}

function showApp() {
  hideGuestGone();
  hideRoomViews();
  loginView.classList.add("hidden");
  passwordView.classList.add("hidden");
  appView.classList.remove("hidden");
  paintGridNamesButton();
  paintGifPreference();
  fetchRawSounds();
  unlockSound();
  chatUI?.refresh();
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: "same-origin",
    headers: { "content-type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const data = response.status === 204 ? null : await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || "falha");
    error.status = response.status;
    error.mustChange = Boolean(data.mustChange);
    error.guestEnded = Boolean(data.guestEnded);
    error.guestEnd = data.guestEnd || "";
    throw error;
  }
  return data;
}

function visiblePeers() {
  return [...peers.values()]
    .filter((peer) => !peer.hidden)
    .sort((a, b) => (Number(a.el?.style.order) || 0) - (Number(b.el?.style.order) || 0));
}

function liveLabel(name, you) {
  return you ? "Você" : name;
}

function peerLabel(peer) {
  return liveLabel(peer?.name || "", Boolean(peer?.you));
}

function sortLiveRows(rows, nameKey = "name") {
  return [...rows].sort((a, b) => {
    if (Boolean(a.you) !== Boolean(b.you)) return a.you ? -1 : 1;
    return String(a[nameKey] || "").localeCompare(String(b[nameKey] || ""), "pt-BR");
  });
}

function visibleCount() {
  return visiblePeers().length;
}

function clearFocusMarks() {
  for (const peer of peers.values()) peer.el.classList.remove("peer-focus");
}

function showVideo() {
  const watching = visibleCount() > 0;
  const anyoneOnline = [...catalog.values()].some((entry) => !entry.offline);
  empty.classList.toggle("hidden", watching);
  videoContainer.classList.toggle("hidden", !watching);
  if (!watching) {
    const showGifs = gifsEnabled();
    if (anyoneOnline) {
      if (emptyText) {
        emptyText.textContent = "Tem gente ao vivo. Abre o menu e escolhe uma live.";
      }
      if (showGifs && currentEmptyMode !== "happy") advanceHappyGif();
    } else {
      if (emptyText) emptyText.textContent = "Ninguém está transmitindo agora.";
      if (showGifs && currentEmptyMode !== "sad") advanceSadGif();
    }
    empty?.classList.toggle("is-text-only", !showGifs);
    if (showGifs) startEmptyRotate();
    else stopEmptyRotate();
  } else {
    stopEmptyRotate();
  }
}

function resizePeers() {
  if (videoContainer.classList.contains("peer-focus-mode")) return;
  peersEl.classList.remove("peers-split");
  const count = visibleCount();
  if (count <= 1) return;
  if (isMobileView() && count === 2) {
    peersEl.style.gridTemplateColumns = "1fr";
    peersEl.style.gridTemplateRows = "repeat(2, minmax(0, 1fr))";
    return;
  }
  const dock = document.body.classList.contains("pc-lives-pinned") ? 220 : 0;
  if (pairStacks(count, window.innerWidth - dock, window.screen?.width || 0)) {
    peersEl.style.gridTemplateColumns = "1fr";
    peersEl.style.gridTemplateRows = `repeat(${count}, minmax(0, 1fr))`;
    return;
  }
  const slots = Math.min(50, count + (count % 2));
  peersEl.style.gridTemplateColumns = "1fr 1fr";
  peersEl.style.gridTemplateRows = `repeat(${slots / 2}, minmax(0, 1fr))`;
}

function syncLiveFocus() {
  const count = visibleCount();
  if (count === 0) {
    mobileGrid = false;
    videoContainer.classList.remove("peer-focus-mode");
    delete videoContainer.dataset.spartanAutoFocus;
    autoFocus = false;
    manualFocus = null;
    clearFocusMarks();
    return;
  }
  if (isMobileView()) {
    if (count < 2) mobileGrid = false;
    if (mobileGrid) {
      videoContainer.classList.remove("peer-focus-mode");
      delete videoContainer.dataset.spartanAutoFocus;
      autoFocus = false;
      manualFocus = null;
      clearFocusMarks();
      return;
    }
    const chosen = manualFocus && peers.get(manualFocus) && !peers.get(manualFocus).hidden
      ? peers.get(manualFocus)
      : visiblePeers()[visiblePeers().length - 1];
    manualFocus = chosen?.name || null;
    autoFocus = false;
    delete videoContainer.dataset.spartanAutoFocus;
    videoContainer.classList.add("peer-focus-mode");
    clearFocusMarks();
    chosen?.el.classList.add("peer-focus");
    return;
  }
  if (count === 1) {
    const only = visiblePeers()[0];
    videoContainer.classList.add("peer-focus-mode");
    videoContainer.dataset.spartanAutoFocus = "1";
    autoFocus = true;
    manualFocus = null;
    clearFocusMarks();
    only.el.classList.add("peer-focus");
    return;
  }
  if (autoFocus || videoContainer.dataset.spartanAutoFocus === "1") {
    videoContainer.classList.remove("peer-focus-mode");
    delete videoContainer.dataset.spartanAutoFocus;
    autoFocus = false;
    clearFocusMarks();
  }
  const chosen = manualFocus ? peers.get(manualFocus) : null;
  if (!chosen || chosen.hidden) {
    manualFocus = null;
    if (!autoFocus) {
      videoContainer.classList.remove("peer-focus-mode");
      clearFocusMarks();
    }
    return;
  }
  videoContainer.classList.add("peer-focus-mode");
  delete videoContainer.dataset.spartanAutoFocus;
  autoFocus = false;
  clearFocusMarks();
  chosen.el.classList.add("peer-focus");
}

function renderHidden() {
  hiddenLives.replaceChildren();
  for (const [name, peer] of peers) {
    if (!peer.hidden) continue;
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = `Ver ${name}`;
    button.addEventListener("click", () => {
      peer.hidden = false;
      peer.el.classList.remove("peer-hidden");
      refreshGrid();
    });
    hiddenLives.append(button);
  }
}

function refreshGrid() {
  const total = catalog.size;
  const online = [...catalog.values()].filter((entry) => !entry.offline).length;
  if (total === 0) count.textContent = "ninguém ao vivo";
  else if (online === 0) count.textContent = "reconectando";
  else count.textContent = online === 1 ? "1 ao vivo" : `${online} ao vivo`;
  count.classList.toggle("is-live", online > 0);
  count.classList.toggle("is-off", online === 0);
  applyGridOrder();
  showVideo();
  syncLiveFocus();
  paintMoveHandles();
  resizePeers();
  renderHidden();
  renderRail();
  paintRail();
  paintMobileChrome();
}

function paintMoveHandles() {
  const canMove = visibleCount() > 1 && !videoContainer.classList.contains("peer-focus-mode");
  for (const peer of peers.values()) {
    if (peer.moveButton) peer.moveButton.hidden = !canMove;
  }
}

function peerLayoutRect(peer) {
  const el = peer.el;
  const parent = el.offsetParent || peersEl;
  const pr = parent.getBoundingClientRect();
  return {
    left: pr.left + parent.clientLeft + el.offsetLeft,
    top: pr.top + parent.clientTop + el.offsetTop,
    width: el.offsetWidth,
    height: el.offsetHeight,
  };
}

function positionDraggedPeer() {
  if (!gridDrag) return;
  const { peer, pointerX, pointerY, offsetX, offsetY } = gridDrag;
  const base = peerLayoutRect(peer);
  const dx = pointerX - offsetX - base.left;
  const dy = pointerY - offsetY - base.top;
  peer.el.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(1.02)`;
}

let suppressGridClickUntil = 0;

function beginGridDrag(event, name) {
  if (gridDrag) return;
  if (event.pointerType === "mouse" && event.button !== 0) return;
  if (event.isPrimary === false) return;
  const peer = peers.get(name);
  if (!peer || visibleCount() <= 1 || videoContainer.classList.contains("peer-focus-mode")) return;
  if (peer.el.matches(":fullscreen")) return;
  event.preventDefault();
  event.stopPropagation();
  const rect = peerLayoutRect(peer);
  const handle = event.currentTarget;
  try { handle?.setPointerCapture?.(event.pointerId); } catch { /* opcional */ }
  gridDrag = {
    peer,
    name,
    startX: event.clientX,
    startY: event.clientY,
    pointerId: event.pointerId,
    pointerX: event.clientX,
    pointerY: event.clientY,
    offsetX: event.clientX - rect.left,
    offsetY: event.clientY - rect.top,
    target: "",
    moved: false,
    initialOrder: orderNames([...peers.keys()], gridOrder),
  };
  peer.el.classList.add("peer-dragging");
  document.body.classList.add("grid-dragging");
  window.addEventListener("pointermove", onGridDragMove, { passive: false });
  window.addEventListener("pointerup", onGridDragEnd);
  window.addEventListener("pointercancel", onGridDragEnd);
}

function onGridDragMove(event) {
  if (!gridDrag || event.pointerId !== gridDrag.pointerId) return;
  event.preventDefault();
  const drag = gridDrag;
  drag.pointerX = event.clientX;
  drag.pointerY = event.clientY;
  if (!drag.moved) {
    if (Math.hypot(drag.pointerX - drag.startX, drag.pointerY - drag.startY) < 3) return;
    drag.moved = true;
  }
  positionDraggedPeer();
  let target = "";
  for (const other of visiblePeers()) {
    if (other === drag.peer) continue;
    const rect = peerLayoutRect(other);
    if (
      drag.pointerX >= rect.left && drag.pointerX <= rect.left + rect.width
      && drag.pointerY >= rect.top && drag.pointerY <= rect.top + rect.height
    ) {
      target = other.name;
      break;
    }
  }
  if (!target || target === drag.target) return;
  drag.target = target;
  const present = orderNames([...peers.keys()], gridOrder);
  const next = moveName(present, drag.name, target);
  if (next.join("\n") === present.join("\n")) return;
  const before = new Map();
  for (const peer of visiblePeers()) {
    if (peer !== drag.peer) before.set(peer.name, peerLayoutRect(peer));
  }
  gridOrder = normalizeGridOrder([...next, ...gridOrder.filter((item) => !next.includes(item))]);
  applyGridOrder();
  positionDraggedPeer();
  if (typeof Element !== "undefined" && typeof Element.prototype.animate === "function") {
    for (const peer of visiblePeers()) {
      if (peer === drag.peer) continue;
      const oldRect = before.get(peer.name);
      if (!oldRect) continue;
      const nowRect = peerLayoutRect(peer);
      const dx = oldRect.left - nowRect.left;
      const dy = oldRect.top - nowRect.top;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      peer.el.animate(
        [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0, 0)" }],
        { duration: 160, easing: "cubic-bezier(.2,.8,.2,1)" },
      );
    }
  }
}

function onGridDragEnd(event) {
  if (!gridDrag) return;
  if (event && event.pointerId !== undefined && event.pointerId !== gridDrag.pointerId) return;
  const drag = gridDrag;
  gridDrag = null;
  window.removeEventListener("pointermove", onGridDragMove);
  window.removeEventListener("pointerup", onGridDragEnd);
  window.removeEventListener("pointercancel", onGridDragEnd);
  document.body.classList.remove("grid-dragging");
  suppressGridClickUntil = Date.now() + 250;
  const peer = drag.peer;
  if (drag.moved) {
    if (typeof Element !== "undefined" && typeof Element.prototype.animate === "function") {
      peer.el.style.transition = "transform 180ms cubic-bezier(.2,.8,.2,1), box-shadow 180ms ease";
      peer.el.getBoundingClientRect();
      peer.el.style.transform = "none";
      window.setTimeout(() => {
        if (!gridDrag) peer.el.style.transition = "";
        peer.el.classList.remove("peer-dragging");
      }, 200);
    } else {
      peer.el.style.transform = "";
      peer.el.classList.remove("peer-dragging");
    }
    rememberGridOrder();
  } else {
    peer.el.style.transform = "";
    peer.el.style.transition = "";
    peer.el.classList.remove("peer-dragging");
  }
}

document.addEventListener("click", (event) => {
  if (Date.now() >= suppressGridClickUntil) return;
  suppressGridClickUntil = 0;
  event.preventDefault();
  event.stopPropagation();
}, true);

function paintAudience(holder, viewers, guests, permanent = 0, opts = {}) {
  const marks = audienceMarks(viewers, guests, permanent);
  holder.replaceChildren();
  if (!marks) {
    holder.classList.add("hidden");
    return;
  }
  holder.classList.remove("hidden");
  for (const text of marks.split("  ")) {
    const badge = opts.clickable ? document.createElement("button") : document.createElement("span");
    if (opts.clickable) {
      badge.type = "button";
      badge.className = "audience-badge";
      badge.setAttribute("aria-label", `Ver quem está assistindo ${opts.liveName || "esta live"}`);
      badge.title = "Ver quem está assistindo";
      badge.addEventListener("click", (event) => {
        event.stopPropagation();
        openAudience(opts.liveName || "");
      });
    }
    badge.textContent = text;
    holder.append(badge);
  }
}

function renderRail() {
  rail.replaceChildren();
  for (const entry of sortLiveRows([...catalog.values()])) {
    const button = document.createElement("button");
    button.type = "button";
    const nameSpan = document.createElement("span");
    nameSpan.className = "rail-name";
    nameSpan.textContent = liveLabel(entry.name, entry.you);
    button.title = entry.name;
    if (entry.you) button.classList.add("rail-you");
    const pair = document.createElement("span");
    pair.className = "audience-pair";
    paintAudience(pair, entry.viewers, entry.guests, entry.permanent);
    button.append(nameSpan, pair);
    if (peers.has(entry.name)) button.classList.add("on");
    if (entry.offline) button.classList.add("offline");
    button.addEventListener("click", () => toggleWatch(entry.name));
    rail.append(button);
  }
}

const RAIL_KEY = "spartan-live-rail-pin";

function storedRailPinned() {
  try { return localStorage.getItem(RAIL_KEY) === "pinned"; } catch { return false; }
}

let railState = createRailState(storedRailPinned());
let railHadNames = false;
let pcLivesPinned = Boolean(railState.pinned);
let pcLivesOpen = pcLivesPinned;

function setPcLives(open) {
  if (!open && pcLivesPinned) return;
  pcLivesOpen = Boolean(open);
  paintRail();
}

function paintRail() {
  jokeBar?.classList.toggle("hidden", visibleCount() > 0);
  const docked = pcLivesPinned && pcLivesOpen && !isMobileView();
  document.body.classList.toggle("pc-lives-pinned", docked);
  if (isMobileView()) {
    rail?.classList.remove("hidden");
    return;
  }
  railWrap?.classList.toggle("is-open", pcLivesOpen);
  railWrap?.classList.toggle("is-pinned", docked);
  railWrap?.setAttribute("aria-hidden", pcLivesOpen ? "false" : "true");
  rail?.classList.toggle("hidden", !pcLivesOpen);
  railToggle?.setAttribute("aria-expanded", pcLivesOpen ? "true" : "false");
  pcLivesShade?.classList.toggle("hidden", !pcLivesOpen || docked);
  pcLivesPin?.classList.toggle("is-on", docked);
  pcLivesPin?.setAttribute("aria-pressed", docked ? "true" : "false");
  pcLivesPin?.setAttribute("aria-label", docked ? "Desafixar menu" : "Fixar menu");
}

function togglePcLivesPin() {
  pcLivesPinned = !pcLivesPinned;
  railState = { ...railState, pinned: pcLivesPinned };
  rememberRail();
  if (pcLivesPinned) pcLivesOpen = true;
  paintRail();
  resizePeers();
}

function rememberRail() {
  try { localStorage.setItem(RAIL_KEY, railState.pinned ? "pinned" : "auto"); } catch { /* o navegador não guardou */ }
}

railToggle?.addEventListener("click", () => {
  if (isMobileView()) return;
  if (!pcLivesOpen) closeMobileSettings();
  setPcLives(!pcLivesOpen);
  tickTheater();
});
pcLivesShade?.addEventListener("click", () => setPcLives(false));
pcLivesClose?.addEventListener("click", () => setPcLives(false));
pcLivesPin?.addEventListener("click", () => togglePcLivesPin());

function noteRailEmpty() {
  const next = railAfterEmpty(railState);
  if (next === railState) return;
  railState = next;
  if (!railState.pinned) setPcLives(false);
  else paintRail();
}

paintRail();
packHeader();
window.addEventListener("resize", () => {
  packHeader();
  if (!settingsPop.classList.contains("hidden")) placeSettings();
});
window.matchMedia(`(max-width: ${HEADER_COMPACT_PX}px)`).addEventListener("change", () => {
  packHeader();
  if (!settingsPop.classList.contains("hidden")) placeSettings();
});

function toggleWatch(name) {
  if (peers.has(name)) removeStream(name);
  else {
    addStream({ name });
    if (isMobileView()) manualFocus = name;
  }
  refreshGrid();
  if (isMobileView()) closeMobileDrawer();
  else setPcLives(false);
}

function silenceVideo(video) {
  try { video.pause(); } catch { /* já estava parado */ }
  try { video.srcObject = null; } catch { /* sem fluxo */ }
  try {
    video.removeAttribute("src");
    video.load();
  } catch { /* o elemento já saiu da página */ }
}

function attachStream(video, name, feeder) {
  const source = `${ROOM_BASE}/hls/${encodeURIComponent(name)}/index.m3u8`;
  if (window.Hls && Hls.isSupported()) {
    const hls = new Hls({
      lowLatencyMode: true,
      // 30 s de rolagem para trás: 120 deixava cerca de 2 min de vídeo na memória.
      backBufferLength: 30,
      liveDurationInfinity: true,
      // 1,05 encosta na borda aos poucos; com 1 o atraso nunca caía.
      maxLiveSyncPlaybackRate: 1.05,
      maxAudioFramesDrift: 10,
      // A distância da borda vem do PART-HOLD-BACK do manifesto, não de liveSyncDurationCount.
    });
    hls.loadSource(source);
    hls.attachMedia(video);
    hls.on(Hls.Events.ERROR, (_, data) => {
      if (!data.fatal) return;
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
        hls.recoverMediaError();
        return;
      }
      hls.startLoad();
    });
    return {
      hls,
      feeder,
      stop() {
        try { hls.stopLoad(); } catch { /* a carga já tinha parado */ }
        try { hls.detachMedia(); } catch { /* o vídeo já soltou */ }
        try { hls.destroy(); } catch { /* já destruído */ }
        silenceVideo(video);
        if (feeder) silenceVideo(feeder);
      },
    };
  }
  video.src = source;
  return { hls: null, feeder, stop() { silenceVideo(video); if (feeder) silenceVideo(feeder); } };
}

function bindPeerUi(peer, name) {
  const video = peer.el.querySelector("video");
  video.addEventListener("loadedmetadata", () => {
    peer.el.classList.toggle("peer-portrait", video.videoHeight > video.videoWidth);
  });
  peer.el.addEventListener("click", (event) => {
    if (event.target.closest("button, .player-bar, .peer-actions")) return;
    if (document.fullscreenElement && document.fullscreenElement !== videoContainer) return;
    if (visibleCount() < 2) return;
    if (manualFocus === name) {
      manualFocus = null;
      autoFocus = false;
      videoContainer.classList.remove("peer-focus-mode");
      delete videoContainer.dataset.spartanAutoFocus;
      clearFocusMarks();
      resizePeers();
      return;
    }
    manualFocus = name;
    autoFocus = false;
    refreshGrid();
  });
}

function playerGlyph(kind) {
  const img = document.createElement("img");
  img.alt = "";
  img.draggable = false;
  img.src = kind === "pause" ? "/pause.png" : "/play.png";
  return img;
}

function addStream(stream) {
  if (peers.has(stream.name)) return;
  const catalogEntry = catalog.get(stream.name);
  const isYou = Boolean(stream.you || catalogEntry?.you);
  const el = document.createElement("article");
  el.className = "peer paused";
  const video = document.createElement("video");
  video.className = "media";
  video.controls = false;
  video.autoplay = false;
  video.muted = true;
  video.volume = 1;
  video.playsInline = true;
  const feeder = document.createElement("video");
  feeder.muted = true;
  feeder.autoplay = false;
  feeder.playsInline = true;
  feeder.className = "feeder";
  const nameplate = document.createElement("div");
  nameplate.className = "peer-name";
  nameplate.textContent = liveLabel(stream.name, isYou);
  nameplate.title = stream.name;
  nameplate.setAttribute("aria-label", stream.name);
  const actions = document.createElement("div");
  actions.className = "peer-actions";
  const viewersBadge = document.createElement("span");
  viewersBadge.className = "audience-pair hidden";
  const close = document.createElement("button");
  close.type = "button";
  close.setAttribute("aria-label", "Parar de assistir");
  close.textContent = "X";
  const moveButton = document.createElement("button");
  moveButton.type = "button";
  moveButton.className = "peer-move";
  moveButton.setAttribute("aria-label", `Mover ${stream.name}`);
  moveButton.title = "Segure e arraste para mover";
  moveButton.textContent = "⋮⋮";
  moveButton.addEventListener("click", (event) => event.stopPropagation());
  moveButton.addEventListener("pointerdown", (event) => beginGridDrag(event, stream.name));
  const bar = document.createElement("div");
  bar.className = "player-bar";
  const play = document.createElement("button");
  play.type = "button";
  play.className = "play";
  play.append(playerGlyph("play"));
  const liveButton = document.createElement("button");
  liveButton.type = "button";
  liveButton.className = "live-led";
  liveButton.innerHTML = '<span class="led"></span> ao vivo';
  const volume = document.createElement("div");
  volume.className = "vol";
  const volumeButton = document.createElement("button");
  volumeButton.type = "button";
  volumeButton.className = "icon-btn";
  volumeButton.textContent = "🔇";
  const pop = document.createElement("div");
  pop.className = "vol-pop";
  const readout = document.createElement("span");
  readout.className = "vol-readout";
  readout.textContent = "0%";
  const track = document.createElement("div");
  track.className = "vol-track";
  track.tabIndex = 0;
  track.setAttribute("role", "slider");
  track.setAttribute("aria-label", "Volume");
  track.setAttribute("aria-valuemin", "0");
  track.setAttribute("aria-valuemax", String(MAX_VOLUME_STEP));
  track.setAttribute("aria-valuenow", "0");
  const fill = document.createElement("div");
  fill.className = "vol-fill";
  const thumb = document.createElement("div");
  thumb.className = "vol-thumb";
  track.append(fill, thumb);
  pop.append(readout, track);
  volume.append(pop, volumeButton);
  let hideVolTimer = 0;
  volume.addEventListener("pointerenter", () => {
    if (!pointerCanHover()) return;
    window.clearTimeout(hideVolTimer);
    volume.classList.add("is-open");
  });
  volume.addEventListener("pointerleave", () => {
    if (!pointerCanHover()) return;
    window.clearTimeout(hideVolTimer);
    hideVolTimer = window.setTimeout(() => {
      if (volume.matches(":hover")) return;
      volume.classList.remove("is-open");
    }, 500);
  });
  const snap = document.createElement("button");
  snap.type = "button";
  snap.className = "icon-btn";
  snap.textContent = "📷";
  snap.title = "Tirar print da live";
  const pip = document.createElement("button");
  pip.type = "button";
  pip.className = "icon-btn";
  pip.textContent = "PIP";
  pip.title = "Janela flutuante";
  const fullscreen = document.createElement("button");
  fullscreen.type = "button";
  fullscreen.className = "icon-btn";
  fullscreen.textContent = "⛶";
  fullscreen.title = "Tela cheia";
  const onAir = document.createElement("span");
  onAir.className = "on-air";
  onAir.title = "Tempo no ar";
  onAir.textContent = "0:00";
  bar.append(play, onAir, liveButton, volume, snap, pip, fullscreen);
  const exitFs = document.createElement("button");
  exitFs.type = "button";
  exitFs.className = "fs-exit";
  exitFs.setAttribute("aria-label", "Sair da tela cheia");
  exitFs.textContent = "✕";
  let hideExit = 0;
  function showExit() {
    if (document.fullscreenElement !== el) return;
    el.classList.add("fs-hot");
    window.clearTimeout(hideExit);
    const linger = fullscreenExitLingerMs(pointerCanHover());
    if (!linger) return;
    hideExit = window.setTimeout(() => el.classList.remove("fs-hot"), linger);
  }
  const initialVol = readPeerVolume(peerVolumes, stream.name);
  let savedVolume = initialVol.step || 100;
  let currentVolumeStep = initialVol.muted ? 0 : savedVolume;
  let boostGraph = null;
  function ensureBoostGraph() {
    if (boostGraph) {
      if (boostGraph.ctx?.state === "suspended") {
        boostGraph.ctx.resume().catch(() => {});
      }
      return boostGraph;
    }
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    try {
      const ctx = ensureSound() || new Ctx();
      if (ctx.state === "suspended") ctx.resume().catch(() => {});
      const source = ctx.createMediaElementSource(video);
      const gain = ctx.createGain();
      gain.gain.value = 1;
      source.connect(gain);
      gain.connect(ctx.destination);
      boostGraph = { ctx, source, gain };
      return boostGraph;
    } catch {
      return null;
    }
  }
  function syncGainNode(step) {
    if (step > 100) {
      const graph = ensureBoostGraph();
      if (graph) graph.gain.gain.value = step / 100;
    } else if (boostGraph) {
      boostGraph.gain.gain.value = 1;
    }
  }
  function volumeStep() {
    if (video.muted || video.volume === 0 || currentVolumeStep === 0) return 0;
    return clampVolumeStep(currentVolumeStep, MAX_VOLUME_STEP);
  }
  function paintSound() {
    const step = volumeStep();
    const ratio = Math.max(0, Math.min(100, (step / MAX_VOLUME_STEP) * 100));
    fill.style.height = `${ratio}%`;
    fill.classList.toggle("is-boost", step > 100);
    thumb.style.bottom = `${ratio}%`;
    readout.textContent = `${step}%`;
    track.setAttribute("aria-valuenow", String(step));
    volumeButton.textContent = step === 0 ? "🔇" : "🔊";
  }
  function applyVolume(percent, remember = true) {
    const step = clampVolumeStep(percent, MAX_VOLUME_STEP);
    currentVolumeStep = step;
    if (step > 0) savedVolume = step;
    const activeStep = step > 0 ? step : savedVolume;
    video.volume = Math.min(1, activeStep / 100);
    video.muted = step === 0;
    syncGainNode(step);
    if (remember) {
      peerVolumes = savePeerVolume(peerVolumes, stream.name, activeStep, step === 0);
      persistVolumeMap(peerVolumes);
    }
    paintSound();
  }
  function enforceSafeStartVolume() {
    if (savedVolume > MAX_SAVED_VOLUME_STEP) {
      savedVolume = capPlayStartVolume(savedVolume, MAX_SAVED_VOLUME_STEP);
    }
    if (currentVolumeStep > MAX_SAVED_VOLUME_STEP) {
      applyVolume(MAX_SAVED_VOLUME_STEP, true);
    }
  }
  function volumeFromPointer(event) {
    const rect = track.getBoundingClientRect();
    if (!rect.height) return;
    applyVolume((1 - (event.clientY - rect.top) / rect.height) * MAX_VOLUME_STEP);
  }
  function paintPlay() {
    const paused = video.paused;
    play.replaceChildren(playerGlyph(paused ? "play" : "pause"));
    el.classList.toggle("paused", paused);
  }
  let pauseStarted = 0;
  let mediaLink = null;
  function liveRange() {
    const range = video.seekable;
    if (!range.length) return null;
    return rewindWindow(range.start(0), range.end(range.length - 1));
  }
  function liveEdge(box) {
    const sync = mediaLink?.hls?.liveSyncPosition;
    if (Number.isFinite(sync)) return sync;
    return box ? Math.max(box.start, box.end - 0.8) : null;
  }
  function paintLive() {
    const box = liveRange();
    const edge = liveEdge(box);
    const synced = Boolean(box) && Number.isFinite(edge) && liveLedSynced(video.currentTime, edge);
    liveButton.classList.toggle("synced", synced);
    liveButton.classList.toggle("late", !synced);
  }
  function paintOn() {
    const start = peer.readyAt || catalog.get(stream.name)?.readyAt;
    onAir.textContent = formatOnAir(start ? Date.now() - start : 0);
  }
  function paintTime() {
    paintLive();
    paintOn();
  }
  function ensureLink() {
    if (!link) openLink();
  }
  function goLive() {
    if (!peer.started) enforceSafeStartVolume();
    peer.started = true;
    peer.userPaused = false;
    peer.lastMove = Date.now();
    if (playbackGlitch(peer.highTime, video.currentTime)) {
      peer.glitchAt = Date.now();
      peer.highTime = 0;
      peer.lastMove = Date.now();
      peer.revive();
      return;
    }
    ensureLink();
    const edge = liveEdge(liveRange());
    if (Number.isFinite(edge)) {
      try { video.currentTime = edge; } catch { /* a live ainda está abrindo */ }
    }
    video.play().catch(() => {});
    pingWatch([stream.name]);
    paintTime();
  }
  function resumePlayback() {
    if (!peer.started) enforceSafeStartVolume();
    const held = pauseStarted ? (performance.now() - pauseStarted) / 1000 : 0;
    pauseStarted = 0;
    if (held >= 300) {
      goLive();
      return;
    }
    peer.userPaused = false;
    peer.started = true;
    peer.lastMove = Date.now();
    ensureLink();
    video.play().catch(() => {});
    pingWatch([stream.name]);
  }
  play.addEventListener("click", () => {
    if (!video.paused) {
      pauseStarted = performance.now();
      peer.userPaused = true;
      video.pause();
      fetch(roomApi("/api/unwatch"), {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: stream.name }),
      }).catch(() => {});
      return;
    }
    resumePlayback();
  });
  liveButton.addEventListener("click", goLive);
  volumeButton.addEventListener("click", (event) => {
    event.stopPropagation();
    const action = volumeTapAction(pointerCanHover(), volume.classList.contains("is-open"));
    volume.classList.toggle("is-open", action.open);
    if (!action.mute) return;
    if (video.muted || video.volume === 0) {
      applyVolume(savedVolume || 100);
      video.play().catch(() => {});
      return;
    }
    applyVolume(0);
  });
  track.addEventListener("pointerdown", (event) => {
    track.setPointerCapture(event.pointerId);
    volumeFromPointer(event);
  });
  track.addEventListener("pointermove", (event) => {
    if (!track.hasPointerCapture(event.pointerId)) return;
    volumeFromPointer(event);
  });
  track.addEventListener("keydown", (event) => {
    const current = volumeStep();
    if (event.key === "ArrowUp" || event.key === "ArrowRight") applyVolume(current + 5);
    else if (event.key === "ArrowDown" || event.key === "ArrowLeft") applyVolume(current - 5);
    else if (event.key === "Home") applyVolume(0);
    else if (event.key === "End") applyVolume(MAX_VOLUME_STEP);
    else return;
    event.preventDefault();
  });
  async function takeSnapshot() {
    if (!video.videoWidth || !video.videoHeight) return;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) return;
    try {
      if (navigator.clipboard?.write && window.ClipboardItem) {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      }
    } catch { /* também baixa o arquivo */ }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${stream.name}-${Date.now()}.png`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    snap.textContent = "✓";
    window.setTimeout(() => { snap.textContent = "📷"; }, 1200);
  }
  snap.addEventListener("click", takeSnapshot);
  pip.addEventListener("click", () => {
    if (document.pictureInPictureElement === video) {
      document.exitPictureInPicture().catch(() => {});
      return;
    }
    if (!peer.started) resumePlayback();
    video.requestPictureInPicture().catch(() => {});
  });
  fullscreen.addEventListener("click", () => {
    if (document.fullscreenElement === el) document.exitFullscreen();
    else el.requestFullscreen();
  });
  video.addEventListener("timeupdate", () => {
    paintTime();
    const box = liveRange();
    const edge = liveEdge(box);
    const behind = Number.isFinite(edge) ? edge - video.currentTime : 0;
    if (peer.started && !peer.userPaused && !video.paused && box && Number.isFinite(edge)) {
      const nearLive = isFollowingLive(video.currentTime, box.end, 10) && behind > 6;
      if (shouldSnapToLive(behind) || nearLive) {
        try { video.currentTime = edge; } catch { /* a janela ainda está abrindo */ }
      }
    }
    const current = mediaLink?.peer;
    if (!current) return;
  });
  video.addEventListener("progress", paintTime);
  video.addEventListener("play", () => {
    if (!peer.started) video.pause();
    else el.classList.add("has-frame");
    paintPlay();
  });
  video.addEventListener("pause", paintPlay);
  exitFs.addEventListener("click", () => {
    if (document.fullscreenElement) document.exitFullscreen();
  });
  el.addEventListener("mousemove", showExit);
  el.addEventListener("pointerdown", (event) => {
    el.classList.add("show-chrome");
    window.clearTimeout(el._hideChrome);
    el._hideChrome = window.setTimeout(() => el.classList.remove("show-chrome"), 2800);
    if (!volume.contains(event.target)) volume.classList.remove("is-open");
    if (document.fullscreenElement === el) showExit();
  });
  el.addEventListener("fullscreenchange", () => {
    if (document.fullscreenElement === el) showExit();
    else el.classList.remove("fs-hot");
  });
  const offlineNote = document.createElement("div");
  offlineNote.className = "offline-note";
  offlineNote.textContent = "Offline. Aguardando a reconexão.";
  const switchNote = document.createElement("div");
  switchNote.className = "switch-note";
  switchNote.textContent = "Trocando tela!";
  const bigPlay = document.createElement("button");
  bigPlay.type = "button";
  bigPlay.className = "big-play";
  bigPlay.append(playerGlyph("play"));
  bigPlay.title = "Dar play";
  bigPlay.addEventListener("click", () => resumePlayback());
  const poster = document.createElement("img");
  poster.className = "thumb is-empty";
  poster.alt = "";
  poster.draggable = false;
  const posterStamp = catalog.get(stream.name)?.thumbAt || 0;
  if (posterStamp) poster.src = `${ROOM_BASE}/api/thumb/${encodeURIComponent(stream.name)}?t=${posterStamp}`;
  poster.addEventListener("load", () => poster.classList.remove("is-empty"));
  poster.addEventListener("error", () => poster.classList.add("is-empty"));
  const peer = {
    el, hidden: false, mode: "live", sourceBuffer: null, pending: [], archiveUrl: "",
    offlineNote,
    queueAppend() {}, stop() {}, video, hls: null, feeder, userPaused: false,
    offline: false, offlineAt: 0, switching: false, lastTime: 0, lastMove: Date.now(), moves: 0,
    highTime: 0, glitchAt: 0,
    started: false, name: stream.name, you: isYou, nameplate, moveButton, readyAt: catalog.get(stream.name)?.readyAt || Date.now(),
    poster, posterStamp, viewersBadge, switchNote,
    toggleMute() {
      if (video.muted || video.volume === 0) applyVolume(savedVolume || 100);
      else applyVolume(0);
    },
    togglePlay() {
      if (!video.paused) {
        pauseStarted = performance.now();
        peer.userPaused = true;
        video.pause();
        fetch(roomApi("/api/unwatch"), {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: stream.name }),
        }).catch(() => {});
      } else {
        resumePlayback();
      }
    },
    toggleFullscreen() {
      if (document.fullscreenElement === el) document.exitFullscreen();
      else el.requestFullscreen();
    },
    goLive,
    takeSnapshot,
  };
  mediaLink = { peer, hls: null };
  el.addEventListener("pointerenter", () => { hoveredPeer = peer; });
  el.addEventListener("pointerleave", () => { if (hoveredPeer === peer) hoveredPeer = null; });
  close.addEventListener("click", () => {
    removeStream(stream.name);
    refreshGrid();
  });
  actions.append(moveButton, viewersBadge, close);
  el.append(video, poster, feeder, offlineNote, switchNote, bigPlay, nameplate, actions, bar, exitFs);
  peersEl.append(el);
  if (!gridOrder.includes(stream.name)) {
    gridOrder = normalizeGridOrder([...gridOrder, stream.name]);
    rememberGridOrder();
  }
  applyGridOrder();
  let link = null;
  function openLink() {
    if (link) {
      try { link.stop(); } catch { /* a carga anterior já tinha parado */ }
    }
    link = attachStream(video, stream.name, feeder);
    mediaLink.hls = link.hls;
    peer.hls = link.hls;
    peer.link = link;
  }
  peer.revive = () => {
    peer.highTime = 0;
    peer.lastMove = Date.now();
    clearOffline(peer);
    if (!peer.started || peer.userPaused) {
      if (link) {
        try { link.stop(); } catch { /* já estava parado */ }
        link = null;
        peer.hls = null;
        mediaLink.hls = null;
      }
      return;
    }
    openLink();
    video.play().catch(() => {});
  };
  function noteGlitch() {
    const now = Date.now();
    if (peer.glitchAt && now - peer.glitchAt < 8000) return;
    peer.glitchAt = now;
    peer.highTime = 0;
    peer.lastMove = now;
    peer.revive();
  }
  video.addEventListener("timeupdate", () => {
    if (!peer.started || peer.userPaused || video.paused || peer.switching || peer.offline) return;
    const time = video.currentTime;
    if (playbackGlitch(peer.highTime, time)) {
      noteGlitch();
      return;
    }
    if (time > (peer.highTime || 0)) peer.highTime = time;
    peer.lastTime = time;
    peer.lastMove = Date.now();
  });
  const clock = window.setInterval(paintOn, 1000);
  video.pause();
  peer.resume = resumePlayback;
  peer.applyVolume = applyVolume;
  peer.stop = () => {
    window.clearInterval(clock);
    window.clearInterval(peer.endTimer);
    peer.endTimer = 0;
    if (document.pictureInPictureElement === video) document.exitPictureInPicture().catch(() => {});
    if (document.fullscreenElement === el) document.exitFullscreen().catch(() => {});
    if (link) {
      try { link.stop(); } catch { /* a carga já tinha parado */ }
      link = null;
    }
    silenceVideo(video);
    silenceVideo(feeder);
    peer.hls = null;
    mediaLink.hls = null;
  };
  peers.set(stream.name, peer);
  applyGridOrder();
  bindPeerUi(peer, stream.name);
}

function watchSnapshot(peer) {
  const video = peer.video;
  return {
    playing: Boolean(peer.started && !peer.userPaused && video && !video.paused),
    volume: video ? video.volume : 0,
    muted: Boolean(video && (video.muted || video.volume === 0)),
  };
}

function dropWatched(name, now) {
  const peer = peers.get(name);
  if (peer) returns = rememberReturn(returns, name, watchSnapshot(peer), now);
  removeStream(name);
}

function removeStream(name) {
  const peer = peers.get(name);
  if (!peer) return;
  peer.stop();
  peer.el.remove();
  peers.delete(name);
  fetch(roomApi("/api/unwatch"), {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name }),
  }).catch(() => {});
  if (manualFocus === name) manualFocus = null;
  if (document.fullscreenElement === videoContainer && visibleCount() === 0) {
    document.exitFullscreen().catch(() => {});
  }
}

function stopAll() {
  returns = {};
  for (const name of [...peers.keys()]) removeStream(name);
  refreshGrid();
}

const OFFLINE_WAIT_MS = 90000;

function markSwitch(peer, kind = "screen") {
  if (!peer) return;
  if (peer.switchNote) {
    peer.switchNote.textContent = kind === "quality" ? "Trocando qualidade!" : "Trocando tela!";
  }
  if (peer.switching) return;
  peer.switching = true;
  peer.el.classList.remove("is-offline");
  peer.el.classList.add("is-switching");
  if (peer.mode !== "archive") {
    try { peer.hls?.stopLoad(); } catch { /* a imagem fica no último quadro */ }
  }
}

function clearSwitch(peer) {
  if (!peer) return;
  peer.switching = false;
  peer.el.classList.remove("is-switching");
}

function markOffline(peer) {
  if (!peer || peer.offline) return;
  peer.offline = true;
  peer.offlineAt = Date.now();
  peer.moves = 0;
  peer.el.classList.add("is-offline");
  if (peer.mode !== "archive") {
    try { peer.hls?.stopLoad(); } catch { /* a live já estava parada */ }
  }
}

function clearOffline(peer) {
  peer.offline = false;
  peer.offlineAt = 0;
  peer.moves = 0;
  peer.el.classList.remove("is-offline");
  peer.ended = false;
  if (peer.offlineNote) peer.offlineNote.textContent = "Offline. Aguardando a reconexão.";
}

function markEnded(peer, name) {
  if (!peer || peer.ended) return;
  peer.ended = true;
  peer.offline = true;
  peer.offlineAt = Date.now();
  peer.moves = 0;
  clearSwitch(peer);
  peer.el.classList.add("is-offline");
  try { peer.hls?.stopLoad(); } catch { /* já parou */ }
  try { peer.video?.pause(); } catch { /* já parou */ }
  const note = peer.offlineNote || peer.el.querySelector(".offline-note");
  if (!note) {
    removeStream(name);
    refreshGrid();
    return;
  }
  let left = 10;
  const paint = () => {
    note.textContent = `Live encerrada. Esta janela fecha em ${left}s.`;
  };
  paint();
  window.clearInterval(peer.endTimer);
  peer.endTimer = window.setInterval(() => {
    left -= 1;
    if (left <= 0) {
      window.clearInterval(peer.endTimer);
      peer.endTimer = 0;
      removeStream(name);
      refreshGrid();
      return;
    }
    paint();
  }, 1000);
}

function noteProgress(peer) {
  const video = peer.video;
  if (!video || peer.userPaused || peer.mode === "archive" || !peer.started || video.paused) return;
  if (peer.switching || peer.offline) return;
  const time = video.currentTime;
  const frozen = Date.now() - peer.lastMove > 4000;
  if (!playbackGlitch(peer.highTime, time) && !frozen) {
    if (Math.abs(time - peer.lastTime) > 0.05) {
      peer.lastTime = time;
      peer.lastMove = Date.now();
    }
    return;
  }
  const now = Date.now();
  if (peer.glitchAt && now - peer.glitchAt < 8000) return;
  peer.glitchAt = now;
  peer.highTime = 0;
  peer.lastMove = now;
  if (peer.revive) peer.revive();
}

async function refresh() {
  try {
    const data = await api(roomApi("/api/streams"));
    const known = new Set(catalog.keys());
    const stopped = new Set(data.stopped || []);
    const switching = new Set(data.switching || []);
    const switchingKinds = data.switchingKinds || {};
    const liveNames = data.streams.map((stream) => stream.name).filter((name) => !stopped.has(name));
    const presentNames = [...new Set([...liveNames, ...switching])];
    const now = Date.now();
    if (viewerRole === "guest") {
      for (const name of [...catalog.keys()]) {
        if (!presentNames.includes(name)) {
          catalog.delete(name);
          dropWatched(name, now);
        }
      }
    }
    const step = nextPresence(presence, presentNames, [...stopped], now);
    const arrived = freshArrivals(step.enter, known);
    presence = { primed: step.primed, people: step.people };
    const readyAt = new Map(data.streams.map((stream) => [stream.name, Date.parse(stream.readyTime || "")]));
    const thumbAt = new Map(data.streams.map((stream) => [stream.name, Number(stream.thumbAt) || 0]));
    const viewersMap = new Map(data.streams.map((stream) => [stream.name, Number(stream.viewers) || 0]));
    const guestsMap = new Map(data.streams.map((stream) => [stream.name, Number(stream.guests) || 0]));
    const permanentMap = new Map(data.streams.map((stream) => [stream.name, Number(stream.permanent) || 0]));
    const youMap = new Map(data.streams.map((stream) => [stream.name, Boolean(stream.you)]));
    for (const name of stopped) {
      catalog.delete(name);
      const endedPeer = peers.get(name);
      if (endedPeer) markEnded(endedPeer, name);
      if (returns && typeof returns === "object") delete returns[name];
    }
    const live = new Set(liveNames);
    const seen = new Set([...live, ...switching, ...catalog.keys()]);
    for (const name of seen) {
      if (stopped.has(name)) continue;
      const current = catalog.get(name) || { name, offline: false, offlineAt: 0, switching: false, viewers: 0, guests: 0, permanent: 0 };
      const previousReady = current.readyAt;
      if (Number.isFinite(readyAt.get(name))) current.readyAt = readyAt.get(name);
      if (thumbAt.get(name)) current.thumbAt = thumbAt.get(name);
      const viewers = viewersMap.get(name) || 0;
      const guests = guestsMap.get(name) || 0;
      const permanent = permanentMap.get(name) || 0;
      const phase = screenPhase(current, live.has(name), switching.has(name), now, OFFLINE_WAIT_MS, previousReady);
      if (phase.action === "drop") {
        catalog.delete(name);
        dropWatched(name, now);
        continue;
      }
      if (!catalog.has(name) && !live.has(name) && !switching.has(name)) continue;
      phase.entry.viewers = viewers;
      phase.entry.guests = guests;
      phase.entry.permanent = permanent;
      phase.entry.you = youMap.get(name) ?? Boolean(current.you);
      catalog.set(name, phase.entry);
      const peer = peers.get(name);
      if (Number.isFinite(phase.entry.readyAt) && peer) peer.readyAt = phase.entry.readyAt;
      if (peer && Boolean(peer.you) !== Boolean(phase.entry.you)) {
        peer.you = Boolean(phase.entry.you);
        if (peer.nameplate) peer.nameplate.textContent = liveLabel(name, peer.you);
      }
      if (peer?.viewersBadge) {
        paintAudience(peer.viewersBadge, viewers, guests, permanent, {
          clickable: viewerRole !== "guest" && viewerCountsVisible(),
          liveName: name,
        });
      }
      const posterStamp = Number(phase.entry.thumbAt) || 0;
      if (peer?.poster && posterStamp && peer.posterStamp !== posterStamp) {
        peer.posterStamp = posterStamp;
        peer.poster.src = `${ROOM_BASE}/api/thumb/${encodeURIComponent(name)}?t=${posterStamp}`;
      }
      if (phase.action === "switch") markSwitch(peer, switchingKinds[name]);
      else if (phase.action === "revive") {
        clearSwitch(peer);
        if (peer?.revive) peer.revive();
      } else if (phase.action === "offline") {
        clearSwitch(peer);
        markOffline(peer);
      } else if (peer) {
        clearSwitch(peer);
        noteProgress(peer);
      }
    }
    returns = pruneReturns(returns, now);
    const resumed = new Set();
    for (const name of liveNames) {
      if (stopped.has(name) || peers.has(name)) continue;
      const claim = claimReturn(returns, name, now);
      returns = claim.memory;
      if (!claim.back) continue;
      resumed.add(name);
      addStream({ name });
      const peer = peers.get(name);
      if (!peer?.applyVolume) continue;
      peer.applyVolume(claim.back.muted ? 0 : claim.back.volume * 100);
      if (claim.back.playing && peer.resume) peer.resume();
    }
    const newcomers = arrived.filter((name) => !resumed.has(name));
    if (newcomers.length) {
      const theaterOn = theaterActive(theaterState);
      const fullscreenActive = Boolean(document.fullscreenElement);
      const railRect = railWrap ? railWrap.getBoundingClientRect() : null;
      const railCurrentlyVisible = Boolean(
        !theaterOn &&
        !fullscreenActive &&
        pcLivesOpen &&
        (!railRect || railRect.width > 0)
      );
      if (shouldUseArrivalToast({ theaterOn, fullscreenActive, railVisible: railCurrentlyVisible })) {
        toastState = enqueueArrivalToasts(toastState, newcomers, now);
        paintArrivalToast();
      }
      if (visibleCount() === 0 && currentEmptyMode !== "happy" && gifsEnabled()) advanceHappyGif();
    }
    if (railHadNames && catalog.size === 0) noteRailEmpty();
    railHadNames = catalog.size > 0;
    refreshGrid();
    const watchingNames = [];
    for (const [name, peer] of peers) {
      if (!peer.hidden && peer.started && !peer.userPaused && peer.video && !peer.video.paused) {
        watchingNames.push(name);
      }
    }
    pingWatch(watchingNames);
    if (step.exit.length) queueChime("exit", step.exit);
    else queueChime("enter", newcomers);
    await flushChime(now);
  } catch (error) {
    if (error.guestEnded) {
      showGuestGone(error.guestEnd);
      return;
    }
    if (error.mustChange) {
      showPasswordGate();
      return;
    }
    if (error.status === 403) {
      const current = accessibleRooms.find((room) => room.id === currentRoomId) || null;
      showNoRoom(accessibleRooms.filter((room) => room.id !== currentRoomId), current);
      return;
    }
    if (error.status === 401) {
      showLogin();
      return;
    }
    count.textContent = error.message || "Não consegui falar com o motor.";
  }
}

async function playAllLives() {
  const note = document.querySelector("#m-set-play-note");
  const say = (text) => {
    if (!note) return;
    note.textContent = text || "";
    note.classList.toggle("hidden", !text);
  };
  if (!appView || appView.classList.contains("hidden")) return;
  say("");
  try {
    await refresh();
  } catch (error) {
    if (!error.guestEnded) say("Não consegui atualizar as lives.");
    return;
  }
  const all = [...catalog.values()].filter((entry) => !entry.offline);
  const own = all.filter((entry) => entry.you);
  const names = all.filter((entry) => !entry.you).map((entry) => entry.name);
  if (!names.length) {
    say(own.length ? "Só você está ao vivo. Para ver sua live, adicione manualmente." : "Ninguém ao vivo agora.");
    return;
  }
  if (isMobileView()) {
    mobileGrid = true;
    manualFocus = null;
  }
  for (const name of names) {
    let peer = peers.get(name);
    if (!peer) {
      addStream({ name });
      peer = peers.get(name);
    }
    if (!peer) continue;
    peer.hidden = false;
    peer.el.classList.remove("peer-hidden");
    peer.resume?.();
  }
  refreshGrid();
  // Fecha o painel e tambem a esmaecida (#pc-shade); sem isso a tela fica
  // escurecida ate um clique extra.
  closeMobileSettings();
}

async function changePassword(form, errorEl) {
  errorEl.textContent = "";
  const fields = new FormData(form);
  await api(roomApi("/api/password"), {
    method: "POST",
    body: JSON.stringify({
      current: fields.get("current"),
      next: fields.get("next"),
      again: fields.get("again"),
    }),
  });
  form.reset();
}

function anyPlayingPeer() {
  for (const peer of peers.values()) {
    if (!peer.hidden && peer.started && !peer.userPaused && peer.video && !peer.video.paused) return true;
  }
  return false;
}

function activeKeyboardPeer() {
  if (hoveredPeer && !hoveredPeer.hidden) return hoveredPeer;
  if (manualFocus && peers.get(manualFocus) && !peers.get(manualFocus).hidden) return peers.get(manualFocus);
  const list = visiblePeers();
  return list.length === 1 ? list[0] : list[0] || null;
}

function settingsMenuOpen() {
  return Boolean(settingsPop && !settingsPop.classList.contains("hidden"));
}

function paintTheater() {
  const on = theaterActive(theaterState);
  const peek = theaterHeaderVisible(theaterState) || (on && settingsMenuOpen());
  appView.classList.toggle("theater-mode", on);
  appView.classList.toggle("theater-peek", on && peek);
  if (theaterButton) {
    theaterButton.classList.toggle("is-on", on);
    theaterButton.setAttribute("aria-pressed", on ? "true" : "false");
  }
  paintMobileChrome();
}

if (theaterButton) {
  theaterButton.addEventListener("click", (event) => {
    event.stopPropagation();
    theaterState = theaterAfterToggle(theaterState, Date.now());
    paintTheater();
  });
}

if (theaterExit) {
  theaterExit.addEventListener("click", (event) => {
    event.stopPropagation();
    theaterState = theaterAfterEscape(theaterState, Date.now());
    paintTheater();
  });
}

function applyTheaterPointer(y) {
  let next = theaterAfterMove(theaterState, y, Date.now(), 58);
  next = theaterHoldPeek(next, settingsMenuOpen());
  if (
    next.manual !== theaterState.manual ||
    next.auto !== theaterState.auto ||
    next.peek !== theaterState.peek
  ) {
    theaterState = next;
    paintTheater();
  } else {
    theaterState = next;
  }
}

document.addEventListener("mousemove", (event) => {
  if (appView.classList.contains("hidden") || arrivalToastOpenNow()) return;
  applyTheaterPointer(event.clientY);
});

document.addEventListener("pointerdown", (event) => {
  if (!pointerCanHover()) {
    for (const peer of peers.values()) {
      const vol = peer.el?.querySelector(".vol");
      if (vol && !vol.contains(event.target)) vol.classList.remove("is-open");
    }
  }
  if (pointerCanHover()) return;
  if (appView.classList.contains("hidden") || arrivalToastOpenNow()) return;
  if (!theaterActive(theaterState)) return;
  if (theaterExit && (event.target === theaterExit || theaterExit.contains(event.target))) return;
  if (settingsMenuOpen() && settingsPop.contains(event.target)) return;
  applyTheaterPointer(event.clientY);
});

function tickTheater() {
  if (appView.classList.contains("hidden") || arrivalToastOpenNow()) return;
  const next = theaterAfterTick(
    theaterState,
    anyPlayingPeer(),
    Date.now(),
    theaterAutoEnabled() ? theaterAutoIdleMs(pointerCanHover(), Boolean(railState.pinned)) : Number.POSITIVE_INFINITY,
  );
  if (next.auto !== theaterState.auto || next.manual !== theaterState.manual) {
    theaterState = next;
    paintTheater();
  } else {
    theaterState = next;
  }
}

window.setInterval(() => {
  tickTheater();
}, 1000);

document.addEventListener("visibilitychange", () => {
  document.body.classList.toggle("tab-hidden", document.hidden);
});

document.addEventListener("keydown", (event) => {
  if (appView.classList.contains("hidden")) return;
  const tag = event.target instanceof Element ? event.target.tagName : "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
  if (event.ctrlKey || event.altKey || event.metaKey) return;

  if (event.key === "Escape") {
    if (audiencePop && !audiencePop.classList.contains("hidden")) {
      if (audienceLive) {
        audienceLive = "";
        paintAudienceList();
      } else {
        closeAudience();
      }
      return;
    }
    if (document.fullscreenElement) return;
    if (theaterActive(theaterState)) {
      theaterState = theaterAfterEscape(theaterState, Date.now());
      paintTheater();
      return;
    }
    if (visibleCount() <= 1 || !manualFocus) return;
    manualFocus = null;
    autoFocus = false;
    videoContainer.classList.remove("peer-focus-mode");
    delete videoContainer.dataset.spartanAutoFocus;
    clearFocusMarks();
    resizePeers();
    return;
  }

  if (event.key === "t" || event.key === "T") {
    event.preventDefault();
    theaterState = theaterAfterToggle(theaterState, Date.now());
    paintTheater();
    return;
  }

  const target = activeKeyboardPeer();
  if (!target) return;
  if (event.key === "m" || event.key === "M") {
    event.preventDefault();
    target.toggleMute?.();
  } else if (event.key === "f" || event.key === "F") {
    event.preventDefault();
    target.toggleFullscreen?.();
  } else if (event.key === " ") {
    if (event.target instanceof Element && event.target.closest("button")) return;
    event.preventDefault();
    target.togglePlay?.();
  } else if (event.key === "ArrowRight") {
    event.preventDefault();
    target.goLive?.();
  }
});

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  loginError.textContent = "";
  const form = new FormData(loginForm);
  try {
    await api("/api/login", {
      method: "POST",
      body: JSON.stringify({
        user: form.get("user"),
        password: form.get("password"),
      }),
    });
    await boot();
  } catch (error) {
    loginError.textContent = error.message;
  }
});

passwordForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await changePassword(passwordForm, passwordError);
    await boot();
  } catch (error) {
    passwordError.textContent = error.message;
  }
});

function placeSettings() {
  const rect = settingsButton.getBoundingClientRect();
  const compact = headerShouldCompact(window.innerWidth, HEADER_COMPACT_PX);
  const width = Math.min(compact ? 320 : 240, window.innerWidth - 16);
  const top = Math.min(rect.bottom + 8, window.innerHeight - 8);
  settingsPop.style.position = "fixed";
  settingsPop.style.width = `${width}px`;
  settingsPop.style.top = `${top}px`;
  settingsPop.style.right = `${Math.max(8, window.innerWidth - rect.right)}px`;
  settingsPop.style.left = "auto";
}

settingsButton.addEventListener("click", (event) => {
  event.stopPropagation();
  if (isMobileView()) return;
  settingsPop?.classList.add("hidden");
  if (mSettings && !mSettings.classList.contains("hidden")) closeMobileSettings();
  else openPcSettings();
});
document.querySelector("#pc-shade")?.addEventListener("click", closeMobileSettings);
if (settingsPop) {
  settingsPop.addEventListener("pointerdown", (event) => event.stopPropagation());
  settingsPop.addEventListener("click", (event) => event.stopPropagation());
}
viewModeToggle?.addEventListener("click", (event) => {
  event.stopPropagation();
  const next = nextViewMode(storedViewMode() || VIEW_PC);
  applyViewMode(next);
  paintTheater();
});
viewPickPc?.addEventListener("click", () => chooseViewMode(VIEW_PC));
viewPickMobile?.addEventListener("click", () => chooseViewMode(VIEW_MOBILE));
mBurger?.addEventListener("click", openLivesSheet);
mGearBtn?.addEventListener("click", openMobileSettings);
document.querySelector("#m-settings-back")?.addEventListener("click", closeMobileSettings);
mDrawerClose?.addEventListener("click", closeMobileDrawer);
mShade?.addEventListener("click", closeMobileDrawer);
mTheaterX?.addEventListener("click", () => theaterExit?.click());
document.querySelector("#m-set-theater")?.addEventListener("click", () => {
  theaterButton?.click();
  paintMobileSettings();
});
document.querySelector("#m-set-full")?.addEventListener("click", () => {
  closeMobileSettings();
  gridButton?.click();
});
document.querySelector("#m-set-audience")?.addEventListener("click", () => audienceOpen?.click());
const mSetLink = document.querySelector("#m-set-link");
let mLinkHold = 0;
let mLinkHeld = false;
let mLinkInside = false;
mSetLink?.addEventListener("pointerdown", (event) => {
  if (event.button !== 0) return;
  mLinkHeld = false;
  mLinkInside = true;
  window.clearTimeout(mLinkHold);
  mLinkHold = window.setTimeout(() => {
    mLinkHeld = true;
    mLinkHold = 0;
    createPermanentInvite();
  }, PERMANENT_HOLD_MS);
});
function finishMobileLinkHold(toggleHours) {
  window.clearTimeout(mLinkHold);
  mLinkHold = 0;
  if (mLinkHeld) {
    mLinkHeld = false;
    mLinkInside = false;
    return;
  }
  if (!toggleHours || !mLinkInside) {
    mLinkInside = false;
    return;
  }
  mLinkInside = false;
  if (guestTempInvite) {
    showGuestWarn("já tem temporário");
    guestPicking = false;
    paintGuest();
    return;
  }
  guestPicking = !guestPicking;
  window.clearTimeout(guestPickTimer);
  paintGuest();
}
mSetLink?.addEventListener("pointerup", () => finishMobileLinkHold(true));
mSetLink?.addEventListener("pointerleave", () => finishMobileLinkHold(false));
mSetLink?.addEventListener("pointercancel", () => finishMobileLinkHold(false));
mSetLink?.addEventListener("contextmenu", (event) => event.preventDefault());
document.querySelector("#m-set-hours")?.addEventListener("click", (event) => {
  const hours = event.target.closest("button")?.dataset.hours;
  guestHours?.querySelector(`[data-hours="${hours}"]`)?.click();
});
document.querySelector("#m-set-copy")?.addEventListener("click", () => guestCopy?.click());
document.querySelector("#m-set-revoke")?.addEventListener("click", () => guestRevoke?.click());
document.querySelector("#m-set-perm-copy")?.addEventListener("click", () => guestPermCopy?.click());
document.querySelector("#m-set-perm-revoke")?.addEventListener("click", () => guestPermRevoke?.click());
document.querySelector("#m-set-chimes")?.addEventListener("click", () => {
  document.querySelector("#chimes")?.click();
  paintMobileSettings();
});
document.querySelector("#m-set-names")?.addEventListener("click", () => {
  gridNamesButton?.click();
  paintMobileSettings();
});
document.querySelector("#m-set-gifs")?.addEventListener("click", () => {
  document.querySelector("#gifs")?.click();
  paintMobileSettings();
});
document.querySelector("#m-set-theater-auto")?.addEventListener("click", () => {
  setPref(THEATER_AUTO_KEY, !theaterAutoEnabled());
  tickTheater();
  paintMobileSettings();
});
document.querySelector("#m-set-viewer-counts")?.addEventListener("click", () => {
  document.querySelector("#viewer-counts")?.click();
  paintMobileSettings();
});
document.querySelector("#m-set-restore-prefs")?.addEventListener("click", () => {
  restoreSitePreferences();
});

document.querySelector("#m-set-play-all")?.addEventListener("click", () => {
  void playAllLives();
});
document.querySelector("#m-set-mode")?.addEventListener("click", () => {
  applyViewMode(isMobileView() ? VIEW_PC : VIEW_MOBILE);
});
function openPasswordModal() {
  const box = document.querySelector("#password-ask");
  const errorEl = document.querySelector("#password-modal-error");
  if (errorEl) errorEl.textContent = "";
  document.querySelector("#password-modal-form")?.reset();
  box?.classList.remove("hidden");
  box?.querySelector("input")?.focus();
}
function closePasswordModal() {
  document.querySelector("#password-ask")?.classList.add("hidden");
}
document.querySelector("#password-open")?.addEventListener("click", (event) => {
  event.stopPropagation();
  openPasswordModal();
});
document.querySelector("#m-set-password-open")?.addEventListener("click", openPasswordModal);
document.querySelector("#password-modal-cancel")?.addEventListener("click", closePasswordModal);
document.querySelector("#password-ask")?.addEventListener("click", (event) => {
  if (event.target === event.currentTarget) closePasswordModal();
});
document.querySelector("#password-modal-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const errorEl = document.querySelector("#password-modal-error");
  try {
    await changePassword(event.currentTarget, errorEl);
    errorEl.textContent = "Senha trocada.";
    window.setTimeout(closePasswordModal, 700);
  } catch (error) {
    errorEl.textContent = error.message;
  }
});
function closeDownloadAsk() {
  document.querySelector("#download-ask")?.classList.add("hidden");
}
function mirrorDownloadNote() {
  window.setTimeout(() => {
    const note = document.querySelector("#m-set-download-note");
    const source = document.querySelector("#download-note");
    if (note && source) note.textContent = source.textContent;
  }, 400);
}
document.querySelector("#m-set-download")?.addEventListener("click", () => {
  if (!viewerCanDownload) return;
  if (isMobileView()) {
    document.querySelector("#download-ask")?.classList.remove("hidden");
    return;
  }
  document.querySelector("#download")?.click();
  mirrorDownloadNote();
});
document.querySelector("#download-ask-no")?.addEventListener("click", closeDownloadAsk);
document.querySelector("#download-ask")?.addEventListener("click", (event) => {
  if (event.target === event.currentTarget) closeDownloadAsk();
});
document.querySelector("#download-ask-yes")?.addEventListener("click", () => {
  closeDownloadAsk();
  if (!viewerCanDownload) return;
  document.querySelector("#download")?.click();
  mirrorDownloadNote();
});
document.querySelector("#m-set-logout")?.addEventListener("click", () => logoutButton?.click());
document.addEventListener("focusin", (event) => keepFieldVisible(event.target));
window.visualViewport?.addEventListener("resize", () => {
  pinMobileFrame();
  keepFieldVisible();
});
window.visualViewport?.addEventListener("scroll", pinMobileFrame);
mLives?.addEventListener("click", (event) => {
  if (event.target.closest("button")) closeMobileDrawer();
});

const gridExit = document.querySelector("#grid-exit");
let hideGridExit = 0;
function showGridExit() {
  if (arrivalToastOpenNow()) return;
  if (document.fullscreenElement !== videoContainer) return;
  videoContainer.classList.add("grid-hot");
  window.clearTimeout(hideGridExit);
  const linger = fullscreenExitLingerMs(pointerCanHover());
  if (!linger) return;
  hideGridExit = window.setTimeout(() => videoContainer.classList.remove("grid-hot"), linger);
}
gridButton.addEventListener("click", () => {
  if (visibleCount() === 0) return;
  if (document.fullscreenElement === videoContainer) {
    document.exitFullscreen();
    return;
  }
  if (!isMobileView()) settingsPop.classList.add("hidden");
  videoContainer.requestFullscreen().catch(() => {});
});
gridExit.addEventListener("click", () => {
  if (document.fullscreenElement === videoContainer) document.exitFullscreen();
});
videoContainer.addEventListener("mousemove", showGridExit);
videoContainer.addEventListener("pointerdown", showGridExit);
videoContainer.addEventListener("fullscreenchange", () => {
  if (document.fullscreenElement === videoContainer) showGridExit();
  else videoContainer.classList.remove("grid-hot");
});

document.querySelector("#chimes")?.addEventListener("click", (event) => {
  event.stopPropagation();
  setPref(CHIME_KEY, !chimesEnabled());
  paintChimeButton();
  paintMobileSettings();
});

if (gridNamesButton) {
  gridNamesButton.addEventListener("click", (event) => {
    event.stopPropagation();
    setPref(GRID_NAMES_KEY, !gridNamesVisible());
    paintGridNamesButton();
    paintMobileSettings();
  });
}

document.querySelector("#gifs")?.addEventListener("click", (event) => {
  event.stopPropagation();
  setPref(GIFS_KEY, !gifsEnabled());
  paintGifButton();
  paintGifPreference();
  paintMobileSettings();
});

document.querySelector("#viewer-counts")?.addEventListener("click", (event) => {
  event.stopPropagation();
  setPref(VIEWER_COUNTS_KEY, !viewerCountsVisible());
  paintViewerCountsButton();
  paintMobileSettings();
});

document.querySelector("#restore-prefs")?.addEventListener("click", (event) => {
  event.stopPropagation();
  restoreSitePreferences();
});

document.addEventListener("click", (event) => {
  if (isMobileView()) return;
  if (settingsPop.classList.contains("hidden")) return;
  if (settingsPop.contains(event.target) || event.target === settingsButton) return;
  settingsPop.classList.add("hidden");
});

document.querySelector("#download").addEventListener("click", async () => {
  if (!viewerCanDownload) return;
  const note = document.querySelector("#download-note");
  note.textContent = "";
  try {
    const probe = await fetch("/download/SpartanLive.exe", { method: "HEAD", credentials: "same-origin" });
    if (!probe.ok) {
      note.textContent = "O programa de transmitir ainda não está disponível para baixar.";
      return;
    }
    const link = document.createElement("a");
    link.href = "/download/SpartanLive.exe";
    link.download = "SpartanLive.exe";
    document.body.append(link);
    link.click();
    link.remove();
    note.textContent = "O download do programa começou.";
  } catch {
    note.textContent = "Não consegui baixar o programa.";
  }
});

logoutButton.addEventListener("click", async () => {
  try {
    await api("/api/logout", { method: "POST", body: "{}" });
  } catch {
    /* sem rede: sai do mesmo jeito, o cookie vence sozinho */
  }
  showLogin();
});

async function copyGuestPath(path, button) {
  if (!path || !button) return;
  const url = new URL(path, location.origin).href;
  const ok = await copyText(url);
  flashCopyButton(button, ok, "Copiar");
}

function askRevoke(kind) {
  guestRevokeKind = kind === "permanent" ? "permanent" : "temporary";
  guestRevokeAsk.classList.remove("hidden");
}

function clearGuestHold() {
  window.clearTimeout(guestHoldTimer);
  guestHoldTimer = 0;
}

async function createPermanentInvite() {
  clearGuestHold();
  guestHoldDone = true;
  if (guestPermInvite) {
    showGuestWarn("já tem permanente");
    return;
  }
  try {
    const data = await api(roomApi("/api/guest"), { method: "POST", body: JSON.stringify({ permanent: true }) });
    guestTempInvite = data.temporary?.active ? data.temporary : guestTempInvite;
    guestPermInvite = data.permanent?.active ? data.permanent : null;
    guestPicking = false;
    window.clearTimeout(guestPickTimer);
    paintGuest();
  } catch (error) {
    if (error.status === 409) await loadGuestBar();
  }
}

guestGenerate.addEventListener("pointerdown", (event) => {
  if (event.button !== 0) return;
  guestHoldDone = false;
  clearGuestHold();
  guestHoldTimer = window.setTimeout(() => {
    createPermanentInvite();
  }, PERMANENT_HOLD_MS);
});

guestGenerate.addEventListener("pointerup", () => {
  if (guestHoldDone) {
    guestHoldDone = false;
    return;
  }
  if (!guestHoldTimer) return;
  clearGuestHold();
  if (guestTempInvite) {
    showGuestWarn("já tem temporário");
    return;
  }
  guestPicking = true;
  paintGuest();
  window.clearTimeout(guestPickTimer);
  guestPickTimer = window.setTimeout(() => {
    if (!guestPicking) return;
    guestPicking = false;
    paintGuest();
  }, 5000);
});

guestGenerate.addEventListener("pointerleave", () => {
  if (!guestHoldDone) clearGuestHold();
});
guestGenerate.addEventListener("pointercancel", clearGuestHold);

guestHours.addEventListener("click", async (event) => {
  const button = event.target.closest("button");
  const hours = Number(button?.dataset.hours);
  if (!hours) return;
  window.clearTimeout(guestPickTimer);
  try {
    const data = await api(roomApi("/api/guest"), { method: "POST", body: JSON.stringify({ hours }) });
    guestTempInvite = data.temporary?.active ? data.temporary : null;
    guestPermInvite = data.permanent?.active ? data.permanent : guestPermInvite;
    guestPicking = false;
    paintGuest();
  } catch (error) {
    if (error.status === 409) {
      guestPicking = false;
      await loadGuestBar();
    }
  }
});

guestCopy.addEventListener("click", () => copyGuestPath(guestTempInvite?.path, guestCopy));
guestPermCopy.addEventListener("click", () => copyGuestPath(guestPermInvite?.path, guestPermCopy));
guestRevoke.addEventListener("click", () => askRevoke("temporary"));
guestPermRevoke.addEventListener("click", () => askRevoke("permanent"));

document.querySelector("#guest-revoke-cancel").addEventListener("click", () => {
  guestRevokeAsk.classList.add("hidden");
});

guestRevokeAsk.addEventListener("click", (event) => {
  if (event.target === guestRevokeAsk) guestRevokeAsk.classList.add("hidden");
});

document.querySelector("#guest-revoke-confirm").addEventListener("click", async () => {
  guestRevokeAsk.classList.add("hidden");
  const kind = guestRevokeKind;
  const data = await api(roomApi("/api/guest/revoke"), {
    method: "POST",
    body: JSON.stringify({ kind }),
  });
  guestTempInvite = data.temporary?.active ? data.temporary : null;
  guestPermInvite = data.permanent?.active ? data.permanent : null;
  guestPicking = false;
  paintGuest();
});

if (audienceOpen) {
  audienceOpen.addEventListener("click", () => {
    if (viewerRole === "guest") return;
    openAudience();
  });
}
audienceBack?.addEventListener("click", () => {
  audienceLive = "";
  paintAudienceList();
});
audienceClose?.addEventListener("click", closeAudience);
audiencePop?.addEventListener("click", (event) => {
  if (event.target === audiencePop) closeAudience();
});

const usersPop = document.querySelector("#users-pop");
const usersList = document.querySelector("#users-list");
const usersEmpty = document.querySelector("#users-empty");
const usersForm = document.querySelector("#users-create");
const usersNameInput = document.querySelector("#users-name");
const usersMessage = document.querySelector("#users-message");
const usersLinkBox = document.querySelector("#users-link");
const usersLinkFor = document.querySelector("#users-link-for");
const usersLinkUrl = document.querySelector("#users-link-url");
const usersLinkCopy = document.querySelector("#users-link-copy");
const usersLinkMessage = document.querySelector("#users-link-message");
const usersClose = document.querySelector("#users-close");
let usersCache = [];
let usersMe = "";
let usersArmed = "";
let usersArmTimer = 0;
let usersCopyTimer = 0;
let usersLinkText = "";

function sayUsers(text) {
  if (!usersMessage) return;
  usersMessage.textContent = text || "";
  usersMessage.classList.toggle("hidden", !text);
}

function showUsersLink(name, path, kind = MESSAGE_INVITE) {
  const url = accountLink(location.origin, path);
  if (!usersLinkBox || !usersLinkUrl || !usersLinkFor || !url) {
    sayUsers("Não consegui montar o link dessa conta. Gere outro.");
    return;
  }
  usersLinkFor.textContent = kind === MESSAGE_RESET
    ? `Senha nova de ${name} (vale 24 horas e só abre uma vez)`
    : `Link de primeiro acesso de ${name} (vale 24 horas e só abre uma vez)`;
  usersLinkUrl.value = url;
  usersLinkText = accountMessage(kind, { name, link: url, site: location.origin });
  usersLinkMessage?.classList.toggle("hidden", !usersLinkText);
  usersLinkBox.classList.remove("hidden");
  if (usersLinkCopy) usersLinkCopy.textContent = "Copiar link";
  if (usersLinkMessage) usersLinkMessage.textContent = "Copiar mensagem";
  usersLinkUrl.select?.();
}

function paintUsers() {
  if (!usersList) return;
  usersList.replaceChildren();
  const rows = sortUsers(usersCache);
  usersEmpty?.classList.toggle("hidden", rows.length > 0);
  for (const user of rows) {
    const state = userState(user);
    const item = document.createElement("li");
    item.className = "users-row";
    item.dataset.user = user.user;
    const who = document.createElement("div");
    who.className = "users-who";
    const name = document.createElement("strong");
    name.textContent = user.user;
    const meta = document.createElement("em");
    meta.className = `users-meta users-meta-${state.kind}`;
    meta.textContent = `${accountRoleLabel(user)} · ${state.label}`;
    who.append(name, meta);
    const tools = document.createElement("div");
    tools.className = "users-tools";

    if (viewerIsAdmin && user.role !== ROLE_ADMIN) {
      const mod = document.createElement("button");
      mod.type = "button";
      mod.dataset.act = "moderator";
      mod.textContent = "Moderador";
      mod.classList.toggle("is-mod-on", Boolean(user.moderator));
      mod.setAttribute("aria-pressed", user.moderator ? "true" : "false");
      mod.title = user.moderator ? "Remover cargo de moderador" : "Dar cargo de moderador";
      tools.append(mod);
    }

    const reset = document.createElement("button");
    reset.type = "button";
    reset.dataset.act = "reset";
    reset.textContent = "Nova senha";
    const resetBlocked = moderatorResetBlocked(user, viewerIsAdmin);
    if (resetBlocked) {
      reset.disabled = true;
      reset.title = resetBlocked;
    }
    tools.append(reset);

    if (viewerIsAdmin) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.dataset.act = "delete";
      const blocked = deleteBlocked(user, usersMe, usersCache);
      const armed = usersArmed === user.user;
      remove.textContent = blocked ? "Excluir" : armed ? "Confirmar?" : "Excluir";
      remove.classList.toggle("is-armed", armed && !blocked);
      if (blocked) {
        remove.disabled = true;
        remove.title = blocked;
      }
      tools.append(remove);
    }

    item.append(who, tools);
    usersList.append(item);
  }
}

async function loadUsers() {
  const data = await api("/api/admin/users");
  usersCache = Array.isArray(data.users) ? data.users : [];
  usersMe = typeof data.admin === "string" ? data.admin : "";
  usersArmed = "";
  paintUsers();
}

async function openUsers() {
  if (!(viewerIsAdmin || viewerIsModerator) || !usersPop) return;
  usersArmed = "";
  window.clearTimeout(usersArmTimer);
  sayUsers("");
  usersLinkText = "";
  usersLinkBox?.classList.add("hidden");
  usersForm?.classList.toggle("hidden", !viewerIsAdmin);
  usersPop.classList.remove("hidden");
  try {
    await loadUsers();
  } catch (error) {
    sayUsers(error.message || "Não consegui carregar as contas.");
  }
}

function closeUsers() {
  usersArmed = "";
  window.clearTimeout(usersArmTimer);
  window.clearTimeout(usersCopyTimer);
  usersPop?.classList.add("hidden");
}

async function resetAccount(name) {
  try {
    const data = await api("/api/admin/users/reset", { method: "POST", body: JSON.stringify({ user: name }) });
    usersArmed = "";
    window.clearTimeout(usersArmTimer);
    await loadUsers();
    showUsersLink(name, data.path, MESSAGE_RESET);
    sayUsers(`Nova senha de ${name}. Vale 24 horas e só abre uma vez.`);
  } catch (error) {
    sayUsers(error.message || "Não consegui gerar a nova senha.");
  }
}

async function toggleModerator(name, next) {
  try {
    await api("/api/admin/users/moderator", {
      method: "POST",
      body: JSON.stringify({ user: name, moderator: Boolean(next) }),
    });
    await loadUsers();
    sayUsers(next ? `${name} agora é moderador.` : `${name} não é mais moderador.`);
  } catch (error) {
    sayUsers(error.message || "Não consegui alterar o cargo de moderador.");
  }
}

async function removeAccount(name) {
  try {
    await api("/api/admin/users/delete", { method: "POST", body: JSON.stringify({ user: name }) });
    usersArmed = "";
    usersLinkBox?.classList.add("hidden");
    await loadUsers();
    sayUsers(`Conta ${name} excluída. O acesso dela caiu na hora.`);
  } catch (error) {
    sayUsers(error.message || "Não consegui excluir a conta.");
  }
}

usersList?.addEventListener("click", async (event) => {
  const button = event.target?.closest?.("button[data-act]");
  if (!button || button.disabled) return;
  const name = button.closest(".users-row")?.dataset.user || "";
  if (!name) return;
  if (button.dataset.act === "reset") {
    await resetAccount(name);
    return;
  }
  if (button.dataset.act === "moderator") {
    const user = usersCache.find((row) => row.user === name);
    await toggleModerator(name, !user?.moderator);
    return;
  }
  if (button.dataset.act !== "delete") return;
  if (usersArmed !== name) {
    usersArmed = name;
    window.clearTimeout(usersArmTimer);
    usersArmTimer = window.setTimeout(() => {
      usersArmed = "";
      paintUsers();
    }, 4000);
    paintUsers();
    return;
  }
  await removeAccount(name);
});

usersForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!viewerIsAdmin) return;
  const problem = nameProblem(usersNameInput?.value || "");
  if (problem) {
    sayUsers(problem);
    return;
  }
  const name = normalizeName(usersNameInput.value);
  try {
    const data = await api("/api/admin/users", { method: "POST", body: JSON.stringify({ user: name }) });
    usersForm.reset();
    await loadUsers();
    showUsersLink(name, data.path);
    sayUsers(`Conta ${name} criada. Mande o link para a pessoa.`);
  } catch (error) {
    sayUsers(error.message || "Não consegui criar a conta.");
  }
});

// Copia texto com a área de transferência nova e, se ela não existir (HTTP, navegador
// antigo), com o textarea escondido. Devolve se deu certo.
async function copyText(text) {
  if (!text) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* cai no textarea */ }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

function flashCopyButton(button, ok, defaultLabel = "", okLabel = "Copiado!") {
  if (!button) return;
  const base = defaultLabel || button.dataset.copyDefault || button.textContent;
  button.dataset.copyDefault = base;
  button.textContent = ok ? okLabel : "Não copiou";
  button.classList.toggle("copy-ok", ok);
  button.classList.toggle("copy-fail", !ok);
  button.setAttribute("aria-live", "polite");
  window.clearTimeout(button._copyTimer);
  button._copyTimer = window.setTimeout(() => {
    button.textContent = base;
    button.classList.remove("copy-ok", "copy-fail");
  }, 2000);
}

usersLinkCopy?.addEventListener("click", async () => {
  const url = usersLinkUrl?.value || "";
  if (!url) return;
  if (await copyText(url)) flashCopyButton(usersLinkCopy, true, "Copiar link");
  else {
    flashCopyButton(usersLinkCopy, false, "Copiar link");
    sayUsers("Não consegui copiar o link. Selecione o campo e copie à mão.");
  }
});

usersLinkMessage?.addEventListener("click", async () => {
  if (!usersLinkText) return;
  if (await copyText(usersLinkText)) flashCopyButton(usersLinkMessage, true, "Copiar mensagem");
  else {
    flashCopyButton(usersLinkMessage, false, "Copiar mensagem");
    sayUsers("Não consegui copiar a mensagem. Copie o link e mande com suas palavras.");
  }
});

document.querySelector("#m-set-users")?.addEventListener("click", openUsers);
usersClose?.addEventListener("click", closeUsers);
usersPop?.addEventListener("click", (event) => {
  if (event.target === usersPop) closeUsers();
});
// Escape fecha o diálogo mesmo com o cursor dentro do campo de nome.
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (!usersPop || usersPop.classList.contains("hidden")) return;
  event.stopPropagation();
  closeUsers();
}, true);

// --- OBS Studio ------------------------------------------------------------
const obsPop = document.querySelector("#obs-pop");
const obsTitle = document.querySelector("#obs-title");
const obsSelf = document.querySelector("#obs-self");
const obsAdmin = document.querySelector("#obs-admin");
const obsAdminSummary = document.querySelector("#obs-admin-summary");
const obsAdminList = document.querySelector("#obs-admin-list");
const obsAdminEmpty = document.querySelector("#obs-admin-empty");
const obsAdminRefresh = document.querySelector("#obs-admin-refresh");
const obsAdminRevokeAll = document.querySelector("#obs-admin-revoke-all");
let obsAdminTimer = 0;
let obsAdminLoading = false;
let obsAdminCache = [];
const confirmPop = document.querySelector("#confirm-pop");
const confirmTitle = document.querySelector("#confirm-title");
const confirmMessage = document.querySelector("#confirm-message");
const confirmOk = document.querySelector("#confirm-ok");
const confirmCancel = document.querySelector("#confirm-cancel");
let confirmResolver = null;
let confirmReturnFocus = null;

function finishConfirm(result) {
  if (!confirmResolver) return;
  const resolve = confirmResolver;
  confirmResolver = null;
  confirmPop?.classList.add("hidden");
  try { confirmReturnFocus?.focus?.(); } catch { /* foco saiu da página */ }
  confirmReturnFocus = null;
  resolve(Boolean(result));
}

function askConfirm({
  title = "Confirmar",
  message = "",
  confirmLabel = "Confirmar",
  cancelLabel = "Cancelar",
  danger = false,
} = {}) {
  if (!confirmPop || !confirmOk || !confirmCancel) return Promise.resolve(false);
  if (confirmResolver) finishConfirm(false);
  confirmReturnFocus = document.activeElement;
  if (confirmTitle) confirmTitle.textContent = title;
  if (confirmMessage) confirmMessage.textContent = message;
  confirmOk.textContent = confirmLabel;
  confirmCancel.textContent = cancelLabel;
  confirmOk.classList.toggle("is-danger", Boolean(danger));
  confirmPop.classList.remove("hidden");
  (danger ? confirmCancel : confirmOk).focus();
  return new Promise((resolve) => {
    confirmResolver = resolve;
  });
}

confirmCancel?.addEventListener("click", () => finishConfirm(false));
confirmOk?.addEventListener("click", () => finishConfirm(true));
confirmPop?.addEventListener("click", (event) => {
  if (event.target === confirmPop) finishConfirm(false);
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !confirmPop || confirmPop.classList.contains("hidden")) return;
  event.stopPropagation();
  finishConfirm(false);
}, true);
const obsStatus = document.querySelector("#obs-status");
const obsRoomSelect = document.querySelector("#obs-room");
const obsPresetsBox = document.querySelector("#obs-presets");
const obsWarning = document.querySelector("#obs-warning");
const obsGenerate = document.querySelector("#obs-generate");
const obsReveal = document.querySelector("#obs-reveal");
const obsRevoke = document.querySelector("#obs-revoke");
const obsExpiryPreset = document.querySelector("#obs-expiry-preset");
const obsExpiryCustom = document.querySelector("#obs-expiry-custom");
const obsExpiryAmount = document.querySelector("#obs-expiry-amount");
const obsExpiryUnit = document.querySelector("#obs-expiry-unit");
const obsExpiryPreview = document.querySelector("#obs-expiry-preview");
const obsShare = document.querySelector("#obs-share");
const obsShareTemp = document.querySelector("#obs-share-temp");
const obsSharePerm = document.querySelector("#obs-share-perm");
const obsShareSave = document.querySelector("#obs-share-save");
const obsStop = document.querySelector("#obs-stop");
const obsMessage = document.querySelector("#obs-message");
const obsClose = document.querySelector("#obs-close");
let obsData = null;
let obsKey = "";
let obsPresets = [];
let obsRoom = "";

function sayObs(text) {
  if (!obsMessage) return;
  obsMessage.textContent = text || "";
  obsMessage.classList.toggle("hidden", !text);
}

function obsCurrentRoom() {
  return (obsData?.rooms || []).find((room) => room.id === obsRoom) || null;
}

function paintObsRooms() {
  if (!obsRoomSelect) return;
  const rooms = obsData?.rooms || [];
  obsRoomSelect.replaceChildren();
  for (const room of rooms) {
    const option = document.createElement("option");
    option.value = room.id;
    option.textContent = room.name || room.id;
    obsRoomSelect.append(option);
  }
  if (!rooms.some((room) => room.id === obsRoom)) {
    obsRoom = rooms.some((room) => room.id === currentRoomId) ? currentRoomId : (rooms[0]?.id || "");
  }
  obsRoomSelect.value = obsRoom;
}

function obsPresetRow(label, value, canCopy) {
  const row = document.createElement("div");
  row.className = "obs-preset-field";
  const name = document.createElement("span");
  name.textContent = label;
  const input = document.createElement("input");
  input.readOnly = true;
  input.value = value || "";
  input.placeholder = value ? "" : "Deixe em branco";
  const copy = document.createElement("button");
  copy.type = "button";
  copy.textContent = "Copiar";
  copy.disabled = !canCopy || !value;
  copy.addEventListener("click", async () => {
    const ok = await copyText(value);
    flashCopyButton(copy, ok, "Copiar");
    if (ok) sayObs(`${label} copiado.`);
    else sayObs("Não consegui copiar. Selecione o campo e copie à mão.");
  });
  row.append(name, input, copy);
  return row;
}

function paintObsPresets() {
  if (!obsPresetsBox) return;
  obsPresetsBox.replaceChildren();
  const presets = obsPresets.filter((item) => item.roomId === obsRoom);
  if (!presets.length) {
    if (obsKey) {
      const note = document.createElement("p");
      note.className = "muted";
      note.textContent = "Não consegui montar o endereço. Verifique se a conta tem sala liberada e se o site está aberto pelo domínio público (ou configure RTMPS_HOST).";
      obsPresetsBox.append(note);
    }
    return;
  }
  for (const preset of presets) {
    const card = document.createElement("div");
    card.className = "obs-preset";
    const title = document.createElement("span");
    title.className = "obs-preset-label";
    const scheme = preset.scheme === "rtmp" ? "RTMP (LAN)" : "RTMPS (internet)";
    title.textContent = `${scheme} · ${preset.label}`;
    card.append(title);
    card.append(obsPresetRow("Servidor", preset.server, true));
    card.append(obsPresetRow("Chave", preset.streamKey, Boolean(preset.streamKey)));
    if (!preset.streamKey) {
      const hint = document.createElement("span");
      hint.className = "muted";
      hint.textContent = "Deixe o campo Chave de transmissão do OBS vazio.";
      card.append(hint);
    }
    obsPresetsBox.append(card);
  }
}

function obsExpiryRequest() {
  const value = obsExpiryPreset?.value || "7d";
  if (value === "permanent") return { permanent: true };
  if (value === "custom") {
    return {
      amount: Number(obsExpiryAmount?.value || 0),
      unit: obsExpiryUnit?.value || "d",
    };
  }
  const presets = {
    "3h": [3, "h"],
    "6h": [6, "h"],
    "12h": [12, "h"],
    "24h": [24, "h"],
    "7d": [7, "d"],
    "30d": [30, "d"],
    "1y": [1, "y"],
  };
  const pair = presets[value] || [7, "d"];
  return { amount: pair[0], unit: pair[1] };
}

function obsAddMonths(ms, months) {
  const date = new Date(ms);
  const day = date.getDate();
  date.setDate(1);
  date.setMonth(date.getMonth() + months);
  const last = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  date.setDate(Math.min(day, last));
  return date.getTime();
}

function obsAddYears(ms, years) {
  const date = new Date(ms);
  const day = date.getDate();
  date.setDate(1);
  date.setFullYear(date.getFullYear() + years);
  const last = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  date.setDate(Math.min(day, last));
  return date.getTime();
}

function obsExpiryPreviewText(now = Date.now()) {
  const req = obsExpiryRequest();
  if (req.permanent) return "Não expira; vale até você revogar ou gerar outra.";
  const amount = Number(req.amount);
  const unit = req.unit;
  if (!Number.isInteger(amount) || amount < 1) return "Informe uma duração inteira maior que zero.";
  let exp;
  if (unit === "h") exp = now + amount * 3600000;
  else if (unit === "d") exp = now + amount * 86400000;
  else if (unit === "m") exp = obsAddMonths(now, amount);
  else if (unit === "y") exp = obsAddYears(now, amount);
  else return "Unidade inválida.";
  if (unit === "h" && amount * 3600000 > 366 * 86400000) return "Validade máxima de 1 ano.";
  if (unit === "d" && amount * 86400000 > 366 * 86400000) return "Validade máxima de 1 ano.";
  if (unit === "m" && amount > 12) return "Validade máxima de 12 meses.";
  if (unit === "y" && amount > 1) return "Validade máxima de 1 ano.";
  return `Expira em ${new Date(exp).toLocaleString("pt-BR")}.`;
}

function paintObsExpiry() {
  const custom = obsExpiryPreset?.value === "custom";
  obsExpiryCustom?.classList.toggle("hidden", !custom);
  if (obsExpiryPreview) obsExpiryPreview.textContent = obsExpiryPreviewText();
}

function paintObs() {
  if (!obsPop) return;
  const room = obsCurrentRoom();
  const keyAt = Number(obsData?.keyAt) || 0;
  const expAt = Number(obsData?.expAt) || 0;
  const expired = expAt > 0 && Date.now() >= expAt;
  if (obsStatus) {
    if (obsData?.hasKey) {
      const when = keyAt ? new Date(keyAt).toLocaleString("pt-BR") : "agora";
      const validity = expAt === 0
        ? "Chave permanente."
        : expired
          ? `Chave expirada em ${new Date(expAt).toLocaleString("pt-BR")}. Gere uma nova.`
          : `Chave ativa até ${new Date(expAt).toLocaleString("pt-BR")}.`;
      let hint = "";
      if (!expired) {
        if (obsKey) hint = " Copie abaixo; a chave atual pode ser vista de novo pelo botão Visualizar.";
        else if (obsData?.canReveal) hint = " Clique em Visualizar para ver a chave atual.";
        else hint = " Essa chave foi criada antes do Visualizar; gere uma nova para poder vê-la.";
      }
      obsStatus.textContent = `Criada em ${when}. ${validity}${hint}`;
    } else {
      obsStatus.textContent = "Nenhuma chave ativa. Escolha a validade e gere uma para configurar o OBS.";
    }
  }
  if (obsGenerate) obsGenerate.textContent = obsData?.hasKey ? "Gerar nova chave" : "Gerar chave";
  if (obsReveal) {
    obsReveal.classList.toggle("hidden", !obsData?.hasKey || expired);
    obsReveal.disabled = !obsData?.canReveal || expired;
    obsReveal.title = obsData?.canReveal ? "Mostrar a chave atual" : "Essa chave antiga não pode ser mostrada";
  }
  obsRevoke?.classList.toggle("hidden", !obsData?.hasKey);
  paintObsExpiry();
  paintObsRooms();
  paintObsPresets();
  const hasRtmps = Boolean(obsData?.rtmpsHost);
  const hasLan = (obsPresets || []).some((item) => item.scheme === "rtmp");
  if (obsWarning) {
    const text = !hasRtmps && !hasLan
      ? "Configure RTMPS_HOST no .env e abra o site pelo domínio para transmitir de fora. Na LAN, abra o site pelo IP do servidor."
      : (!hasRtmps ? "Sem RTMPS_HOST configurado: use a opção RTMP apenas na rede local." : "");
    obsWarning.textContent = text;
    obsWarning.classList.toggle("hidden", !text);
  }
  if (obsShare) obsShare.classList.toggle("hidden", !room);
  if (obsShareTemp) obsShareTemp.checked = Boolean(room?.guestsTemp);
  if (obsSharePerm) obsSharePerm.checked = Boolean(room?.guestsPerm);
  if (obsStop) obsStop.classList.toggle("hidden", !room?.live);
}

async function loadObs() {
  obsData = await api("/api/obs");
  const expAt = Number(obsData?.expAt) || 0;
  if (!obsData?.hasKey || (expAt > 0 && Date.now() >= expAt)) {
    obsKey = "";
    obsPresets = [];
  }
  if (!obsRoom || !(obsData.rooms || []).some((room) => room.id === obsRoom)) {
    obsRoom = (obsData.rooms || []).some((room) => room.id === currentRoomId)
      ? currentRoomId
      : (obsData.rooms?.[0]?.id || "");
  }
  paintObs();
}

function stopObsAdminTimer() {
  if (obsAdminTimer) {
    window.clearInterval(obsAdminTimer);
    obsAdminTimer = 0;
  }
}

function obsAdminDate(ms) {
  return ms ? new Date(ms).toLocaleString("pt-BR") : "";
}

function paintAdminObs() {
  if (!obsAdminList) return;
  obsAdminList.replaceChildren();
  const rows = obsAdminCache;
  const liveCount = rows.filter((row) => row.live).length;
  if (obsAdminSummary) {
    obsAdminSummary.textContent = rows.length
      ? `${rows.length} chave(s) OBS · ${liveCount} ao vivo agora`
      : "";
  }
  obsAdminEmpty?.classList.toggle("hidden", rows.length > 0);
  obsAdminRevokeAll?.classList.toggle("hidden", rows.length === 0);
  for (const row of rows) {
    const li = document.createElement("li");
    li.className = "obs-admin-row";
    const meta = document.createElement("div");
    meta.className = "obs-admin-meta";
    const name = document.createElement("span");
    name.className = "obs-admin-name";
    name.textContent = row.role === "admin" ? `${row.user} (admin)` : row.user;
    const detail = document.createElement("span");
    detail.className = "obs-admin-detail";
    const parts = [`Criada em ${obsAdminDate(row.keyAt) || "—"}`];
    if (row.permanent) parts.push("Permanente");
    else parts.push(row.expired ? `Expirada em ${obsAdminDate(row.expAt)}` : `Expira em ${obsAdminDate(row.expAt)}`);
    if (row.live) parts.unshift("Ao vivo agora");
    detail.textContent = parts.join(" · ");
    meta.append(name, detail);

    const status = document.createElement("span");
    status.className = "obs-admin-status";
    if (row.live) {
      status.textContent = "Ao vivo";
      status.classList.add("is-live");
    } else if (row.expired) {
      status.textContent = "Expirada";
      status.classList.add("is-expired");
    } else if (row.permanent) {
      status.textContent = "Permanente";
      status.classList.add("is-ok");
    } else {
      status.textContent = "Ativa";
      status.classList.add("is-ok");
    }

    const revoke = document.createElement("button");
    revoke.type = "button";
    revoke.className = "danger";
    revoke.textContent = "Revogar";
    revoke.setAttribute("aria-label", `Revogar chave OBS de ${row.user}`);
    revoke.addEventListener("click", async () => {
      if (!(await askConfirm({
        title: `Revogar a chave de ${row.user}?`,
        message: "A chave OBS dessa conta será apagada e a live atual será encerrada.",
        confirmLabel: "Revogar chave",
        danger: true,
      }))) return;
      try {
        await api("/api/admin/obs/revoke", {
          method: "POST",
          body: JSON.stringify({ user: row.user }),
        });
        await loadAdminObs(true);
        sayObs(`Chave de ${row.user} revogada.`);
      } catch (error) {
        sayObs(error.message || "Não consegui revogar a chave.");
      }
    });
    li.append(meta, status, revoke);
    obsAdminList.append(li);
  }
}

async function loadAdminObs(quiet = false) {
  if (obsAdminLoading) return;
  obsAdminLoading = true;
  try {
    const data = await api("/api/admin/obs");
    obsAdminCache = Array.isArray(data.keys) ? data.keys : [];
    paintAdminObs();
    if (!quiet) sayObs("");
  } catch (error) {
    if (!quiet) sayObs(error.message || "Não consegui carregar as chaves OBS.");
  } finally {
    obsAdminLoading = false;
  }
}

async function openAdminObs() {
  obsData = null;
  obsKey = "";
  obsPresets = [];
  if (obsTitle) obsTitle.textContent = "Chaves OBS";
  obsSelf?.classList.add("hidden");
  obsAdmin?.classList.remove("hidden");
  obsPop?.classList.remove("hidden");
  sayObs("");
  await loadAdminObs();
  stopObsAdminTimer();
  obsAdminTimer = window.setInterval(() => {
    if (viewerIsAdmin && obsPop && !obsPop.classList.contains("hidden")) void loadAdminObs(true);
  }, 4000);
}

async function openObs() {
  if (viewerRole === "guest" || !obsPop) return;
  sayObs("");
  if (viewerIsAdmin) {
    await openAdminObs();
    return;
  }
  stopObsAdminTimer();
  if (obsTitle) obsTitle.textContent = "OBS Studio";
  obsSelf?.classList.remove("hidden");
  obsAdmin?.classList.add("hidden");
  obsPop.classList.remove("hidden");
  try {
    await loadObs();
  } catch (error) {
    sayObs(error.message || "Não consegui carregar o OBS.");
  }
}

function closeObs() {
  stopObsAdminTimer();
  obsPop?.classList.add("hidden");
  sayObs("");
}

obsAdminRefresh?.addEventListener("click", () => { void loadAdminObs(); });
obsAdminRevokeAll?.addEventListener("click", async () => {
  if (!obsAdminCache.length) return;
  if (!(await askConfirm({
    title: "Revogar todas as chaves OBS?",
    message: `As ${obsAdminCache.length} chave(s) OBS serão apagadas e as lives OBS atuais serão encerradas. Essa ação não pode ser desfeita.`,
    confirmLabel: "Revogar todas",
    danger: true,
  }))) return;
  try {
    const data = await api("/api/admin/obs/revoke-all", { method: "POST", body: "{}" });
    await loadAdminObs(true);
    sayObs(`${Number(data.revoked) || 0} chave(s) revogada(s).`);
  } catch (error) {
    sayObs(error.message || "Não consegui revogar as chaves.");
  }
});

obsGenerate?.addEventListener("click", async () => {
  if (obsData?.hasKey && !(await askConfirm({
    title: "Gerar nova chave?",
    message: "Gerar nova chave substitui a atual e derruba a live que estiver usando ela.",
    confirmLabel: "Gerar nova chave",
    danger: true,
  }))) return;
  try {
    const data = await api("/api/obs/key", {
      method: "POST",
      body: JSON.stringify(obsExpiryRequest()),
    });
    obsKey = String(data.key || "");
    obsPresets = Array.isArray(data.presets) ? data.presets : [];
    obsData = {
      ...(obsData || {}),
      hasKey: true,
      keyAt: Number(data.keyAt) || Date.now(),
      expAt: Number(data.expAt) || 0,
      canReveal: true,
    };
    paintObs();
    sayObs("Chave gerada. Use Visualizar para ver de novo depois.");
  } catch (error) {
    sayObs(error.message || "Não consegui gerar a chave.");
  }
});

obsReveal?.addEventListener("click", async () => {
  try {
    const data = await api("/api/obs/reveal", { method: "POST", body: "{}" });
    obsKey = String(data.key || "");
    obsPresets = Array.isArray(data.presets) ? data.presets : [];
    obsData = { ...(obsData || {}), expAt: Number(data.expAt) || 0, canReveal: true };
    paintObs();
    sayObs("Chave atual mostrada.");
  } catch (error) {
    sayObs(error.message || "Não consegui mostrar a chave.");
  }
});

obsExpiryPreset?.addEventListener("change", paintObsExpiry);
obsExpiryAmount?.addEventListener("input", paintObsExpiry);
obsExpiryUnit?.addEventListener("change", paintObsExpiry);

obsRevoke?.addEventListener("click", async () => {
  if (!(await askConfirm({
    title: "Revogar a chave do OBS?",
    message: "A transmissão atual será encerrada. Para transmitir de novo, será preciso gerar outra chave.",
    confirmLabel: "Revogar chave",
    danger: true,
  }))) return;
  try {
    await api("/api/obs/revoke", { method: "POST", body: "{}" });
    obsKey = "";
    obsPresets = [];
    await loadObs();
    sayObs("Chave revogada.");
  } catch (error) {
    sayObs(error.message || "Não consegui revogar a chave.");
  }
});

obsRoomSelect?.addEventListener("change", () => {
  obsRoom = obsRoomSelect.value;
  paintObs();
});

obsShareSave?.addEventListener("click", async () => {
  if (!obsRoom) return;
  try {
    const data = await api("/api/obs/share", {
      method: "POST",
      body: JSON.stringify({
        room: obsRoom,
        guestsTemp: Boolean(obsShareTemp?.checked),
        guestsPerm: Boolean(obsSharePerm?.checked),
      }),
    });
    const room = obsCurrentRoom();
    if (room) {
      room.guestsTemp = Boolean(data.guestsTemp);
      room.guestsPerm = Boolean(data.guestsPerm);
    }
    paintObs();
    sayObs("Compartilhamento atualizado.");
  } catch (error) {
    sayObs(error.message || "Não consegui salvar o compartilhamento.");
  }
});

obsStop?.addEventListener("click", async () => {
  if (!obsRoom || !(await askConfirm({
    title: "Encerrar a live?",
    message: "A live desta conta nesta sala será encerrada agora.",
    confirmLabel: "Encerrar live",
    danger: true,
  }))) return;
  try {
    await api("/api/obs/stop", { method: "POST", body: JSON.stringify({ room: obsRoom }) });
    const room = obsCurrentRoom();
    if (room) room.live = false;
    paintObs();
    sayObs("Live encerrada.");
  } catch (error) {
    sayObs(error.message || "Não consegui encerrar a live.");
  }
});

document.querySelector("#m-set-obs")?.addEventListener("click", openObs);
obsClose?.addEventListener("click", closeObs);
obsPop?.addEventListener("click", (event) => {
  if (event.target === obsPop) closeObs();
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (!obsPop || obsPop.classList.contains("hidden")) return;
  event.stopPropagation();
  closeObs();
}, true);

const defaultsPop = document.querySelector("#defaults-pop");
const defaultsMessage = document.querySelector("#defaults-message");
const defaultsFields = [
  ["#defaults-grid-names", "gridNames"],
  ["#defaults-chimes", "chimes"],
  ["#defaults-gifs", "gifs"],
  ["#defaults-theater-auto", "theaterAuto"],
  ["#defaults-viewer-counts", "viewerCounts"],
];

function sayDefaults(text) {
  if (!defaultsMessage) return;
  defaultsMessage.textContent = text || "";
  defaultsMessage.classList.toggle("hidden", !text);
}

function fillDefaultsForm(data) {
  for (const [selector, key] of defaultsFields) {
    const input = document.querySelector(selector);
    if (input) input.checked = data?.[key] !== false;
  }
}

function readDefaultsForm() {
  const out = {};
  for (const [selector, key] of defaultsFields) {
    const input = document.querySelector(selector);
    out[key] = Boolean(input?.checked);
  }
  return out;
}

async function openDefaults() {
  if (!viewerIsAdmin || !defaultsPop) return;
  sayDefaults("");
  defaultsPop.classList.remove("hidden");
  try {
    const data = await api("/api/admin/settings");
    fillDefaultsForm(data);
  } catch (error) {
    fillDefaultsForm(siteDefaults);
    sayDefaults(error.message || "Não consegui carregar os padrões.");
  }
}

function closeDefaults() {
  defaultsPop?.classList.add("hidden");
  sayDefaults("");
}

async function saveDefaults(values, message) {
  try {
    const data = await api("/api/admin/settings", {
      method: "POST",
      body: JSON.stringify(values),
    });
    siteDefaults = { ...DEFAULT_SITE_SETTINGS };
    for (const [, key] of defaultsFields) {
      if (typeof data?.[key] === "boolean") siteDefaults[key] = data[key];
    }
    fillDefaultsForm(siteDefaults);
    applySitePreferences();
    sayDefaults(message || "Padrões salvos.");
  } catch (error) {
    sayDefaults(error.message || "Não consegui salvar os padrões.");
  }
}

document.querySelector("#defaults-save")?.addEventListener("click", () => saveDefaults(readDefaultsForm()));
document.querySelector("#defaults-reset")?.addEventListener("click", async () => {
  if (!(await askConfirm({
    title: "Restaurar padrões?",
    message: "Todos os padrões do site voltam para ligado. Quem já personalizou no navegador mantém a própria escolha.",
    confirmLabel: "Restaurar",
    danger: true,
  }))) return;
  const allOn = { gridNames: true, chimes: true, gifs: true, theaterAuto: true, viewerCounts: true };
  fillDefaultsForm(allOn);
  saveDefaults(allOn, "Padrões restaurados: tudo ligado.");
});
document.querySelector("#defaults-close")?.addEventListener("click", closeDefaults);
defaultsPop?.addEventListener("click", (event) => {
  if (event.target === defaultsPop) closeDefaults();
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !defaultsPop || defaultsPop.classList.contains("hidden")) return;
  event.stopPropagation();
  closeDefaults();
}, true);
document.querySelector("#m-set-defaults")?.addEventListener("click", openDefaults);

// --- administração de salas ------------------------------------------------
const roomsPop = document.querySelector("#rooms-pop");
const roomsAdminList = document.querySelector("#rooms-admin-list");
const roomsCreateForm = document.querySelector("#rooms-create");
const roomsNameInput = document.querySelector("#rooms-name");
const roomsSlugInput = document.querySelector("#rooms-slug");
const roomsMessage = document.querySelector("#rooms-message");
const roomsAdminMain = document.querySelector("#rooms-admin-main");
const roomsAdminActions = document.querySelector("#rooms-admin-actions");
const roomsMembers = document.querySelector("#rooms-members");
const roomsMembersList = document.querySelector("#rooms-members-list");
const roomsMembersTitle = document.querySelector("#rooms-members-title");
const roomsSlugHost = document.querySelector("#rooms-slug-host");
const roomsLinkPreview = document.querySelector("#rooms-link-preview");
let roomsAdminCache = [];
let roomsMemberRoom = null;
let roomsMemberDraft = new Map();
let roomsMembersSaving = false;

function sayRooms(text) {
  if (!roomsMessage) return;
  roomsMessage.textContent = text || "";
  roomsMessage.classList.toggle("hidden", !text);
}

function updateRoomsPreview() {
  if (roomsSlugHost) roomsSlugHost.textContent = `${location.host}/`;
  if (roomsLinkPreview) {
    const slug = roomsSlugInput?.value?.trim().toLowerCase() || "";
    roomsLinkPreview.textContent = `${location.origin}/${slug}`;
  }
}

roomsSlugInput?.addEventListener("input", () => {
  roomsSlugInput.value = roomsSlugInput.value.toLowerCase().replace(/\s+/g, "-");
  updateRoomsPreview();
});
updateRoomsPreview();

async function loadAdminRooms() {
  const data = await api("/api/admin/rooms");
  roomsAdminCache = Array.isArray(data.rooms) ? data.rooms : [];
  roomsAdminCache.sort((a, b) => {
    if (Boolean(a.principal) !== Boolean(b.principal)) return a.principal ? -1 : 1;
    if (Boolean(a.archivedAt) !== Boolean(b.archivedAt)) return a.archivedAt ? 1 : -1;
    return String(a.name || "").localeCompare(String(b.name || ""), "pt-BR");
  });
  paintAdminRooms();
}

function paintAdminRooms() {
  if (!roomsAdminList) return;
  roomsAdminList.replaceChildren();
  const head = document.createElement("li");
  head.className = "rooms-list-head";
  const headName = document.createElement("span");
  headName.textContent = "Sala";
  const headActions = document.createElement("span");
  headActions.textContent = "Ações";
  head.append(headName, headActions);
  roomsAdminList.append(head);
  for (const room of roomsAdminCache) {
    const item = document.createElement("li");
    item.className = "rooms-row";
    const who = document.createElement("div");
    who.className = "rooms-who";
    const title = document.createElement("strong");
    title.textContent = room.name;
    const meta = document.createElement("em");
    meta.textContent = room.principal
      ? `Principal · ${room.members} membro(s)`
      : `${room.members} membro(s)${room.archivedAt ? " · arquivada" : ""}`;
    who.append(title, meta);
    const tools = document.createElement("div");
    tools.className = "rooms-tools";
    const open = document.createElement("button");
    open.type = "button";
    open.textContent = "Abrir";
    open.addEventListener("click", () => location.assign(roomPickUrl(room)));
    const copy = document.createElement("button");
    copy.type = "button";
    copy.textContent = "Copiar link";
    copy.title = new URL(room.url, location.origin).href;
    copy.addEventListener("click", async () => {
      const ok = await copyText(new URL(room.url, location.origin).href);
      flashCopyButton(copy, ok, "Copiar link");
      if (ok) sayRooms("Link copiado.");
      else sayRooms("Não consegui copiar o link.");
    });
    const rename = document.createElement("button");
    rename.type = "button";
    rename.textContent = "Nome";
    rename.addEventListener("click", async () => {
      const name = prompt("Novo nome da sala", room.name);
      if (!name || name.trim() === room.name) return;
      try {
        await api("/api/admin/rooms/update", { method: "POST", body: JSON.stringify({ id: room.id, name }) });
        await loadAdminRooms();
        sayRooms("Nome atualizado.");
      } catch (error) {
        sayRooms(error.message || "Não consegui renomear.");
      }
    });
    const members = document.createElement("button");
    members.type = "button";
    members.textContent = "Membros";
    members.addEventListener("click", () => openRoomMembers(room));
    tools.append(open, copy, rename, members);
    const archive = document.createElement("button");
    archive.type = "button";
    archive.textContent = room.archivedAt ? "Restaurar" : "Arquivar";
    if (room.principal) {
      archive.disabled = true;
      archive.title = "A sala principal não pode ser arquivada";
    } else {
      archive.addEventListener("click", async () => {
        if (!room.archivedAt && !(await askConfirm({
          title: "Arquivar a sala?",
          message: `Arquivar a sala ${room.name}? As lives dela caem e os convites são revogados.`,
          confirmLabel: "Arquivar sala",
          danger: true,
        }))) return;
        try {
          await api(room.archivedAt ? "/api/admin/rooms/restore" : "/api/admin/rooms/archive", {
            method: "POST",
            body: JSON.stringify({ id: room.id }),
          });
          await loadAdminRooms();
          sayRooms(room.archivedAt ? "Sala restaurada." : "Sala arquivada.");
        } catch (error) {
          sayRooms(error.message || "Não consegui alterar a sala.");
        }
      });
    }
    tools.append(archive);
    item.append(who, tools);
    roomsAdminList.append(item);
  }
}

async function openRoomsAdmin() {
  if (!viewerIsAdmin || !roomsPop) return;
  closeUsers();
  closeRoomsSwitch();
  roomsPop.classList.remove("hidden");
  roomsAdminMain?.classList.remove("hidden");
  roomsMembers?.classList.add("hidden");
  roomsAdminActions?.classList.remove("hidden");
  roomsMemberRoom = null;
  sayRooms("");
  roomsCreateForm?.reset();
  updateRoomsPreview();
  try {
    await loadAdminRooms();
  } catch (error) {
    sayRooms(error.message || "Não consegui carregar as salas.");
  }
}

function closeRoomsAdmin() {
  roomsPop?.classList.add("hidden");
  roomsAdminMain?.classList.remove("hidden");
  roomsMembers?.classList.add("hidden");
  roomsAdminActions?.classList.remove("hidden");
  roomsMemberRoom = null;
  sayRooms("");
}

async function openRoomMembers(room) {
  roomsMemberRoom = room;
  roomsMembersSaving = false;
  try {
    await loadUsers();
  } catch (error) {
    sayRooms(error.message || "Não consegui carregar as contas.");
    return;
  }
  roomsMemberDraft = new Map();
  for (const user of usersCache) {
    roomsMemberDraft.set(user.user, new Set(Array.isArray(user.rooms) ? user.rooms : []));
  }
  roomsMembersList.replaceChildren();
  const head = document.createElement("li");
  head.className = "rooms-members-head";
  const headAccount = document.createElement("span");
  headAccount.textContent = "Conta";
  const headAccess = document.createElement("span");
  headAccess.textContent = "Acesso";
  head.append(headAccount, headAccess);
  roomsMembersList.append(head);
  for (const user of sortUsers(usersCache)) {
    const item = document.createElement("li");
    item.className = "rooms-member";
    const label = document.createElement("label");
    const name = document.createElement("span");
    name.className = "rooms-member-name";
    name.textContent = user.user;
    const role = document.createElement("em");
    role.className = "rooms-member-role";
    role.textContent = roleLabel(user.role);
    name.append(role);
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "rooms-member-check";
    box.setAttribute("aria-label", `${user.user} — ${roleLabel(user.role)}`);
    box.checked = roomsMemberDraft.get(user.user)?.has(room.id) || false;
    box.addEventListener("change", () => {
      const set = roomsMemberDraft.get(user.user) || new Set();
      if (box.checked) set.add(room.id);
      else set.delete(room.id);
      roomsMemberDraft.set(user.user, set);
    });
    label.append(name, box);
    item.append(label);
    roomsMembersList.append(item);
  }
  if (roomsMembersTitle) roomsMembersTitle.textContent = `Membros · ${room.name}`;
  roomsAdminMain?.classList.add("hidden");
  roomsAdminActions?.classList.add("hidden");
  roomsMembers?.classList.remove("hidden");
  sayRooms("");
}

async function saveRoomMembers() {
  if (!roomsMemberRoom || roomsMembersSaving) return;
  roomsMembersSaving = true;
  try {
    for (const [user, set] of roomsMemberDraft) {
      const before = usersCache.find((row) => row.user === user);
      const oldRooms = Array.isArray(before?.rooms) ? before.rooms : [];
      const next = [...set];
      if (oldRooms.length === next.length && oldRooms.every((id) => set.has(id))) continue;
      await api("/api/admin/users/rooms", {
        method: "POST",
        body: JSON.stringify({ user, rooms: next }),
      });
    }
    await loadAdminRooms();
    sayRooms("Membros salvos.");
    roomsMembers?.classList.add("hidden");
    roomsAdminMain?.classList.remove("hidden");
    roomsAdminActions?.classList.remove("hidden");
    roomsMemberRoom = null;
  } catch (error) {
    sayRooms(error.message || "Não consegui salvar os membros.");
  } finally {
    roomsMembersSaving = false;
  }
}

roomsCreateForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const name = roomsNameInput?.value?.trim() || "";
  const slug = roomsSlugInput?.value?.trim().toLowerCase() || "";
  if (!name || !slug) {
    sayRooms("Preencha o nome e o endereço no link.");
    return;
  }
  if (!/^[a-z0-9_-]{2,32}$/.test(slug)) {
    sayRooms("O endereço no link deve ter 2 a 32 caracteres: letras minúsculas, números, _ ou -. Ex.: rpg, jogos-sexta.");
    return;
  }
  try {
    await api("/api/admin/rooms", { method: "POST", body: JSON.stringify({ name, slug }) });
    roomsCreateForm.reset();
    updateRoomsPreview();
    await loadAdminRooms();
    sayRooms("Sala criada.");
  } catch (error) {
    sayRooms(error.message || "Não consegui criar a sala.");
  }
});

document.querySelector("#m-set-rooms")?.addEventListener("click", openRoomsSwitch);
document.querySelector("#m-set-rooms-admin")?.addEventListener("click", openRoomsAdmin);
document.querySelector("#room-picker-logout")?.addEventListener("click", () => logoutButton.click());
document.querySelector("#no-room-logout")?.addEventListener("click", () => logoutButton.click());
document.querySelector("#rooms-switch-close")?.addEventListener("click", closeRoomsSwitch);
document.querySelector("#rooms-close")?.addEventListener("click", closeRoomsAdmin);
document.querySelector("#rooms-members-back")?.addEventListener("click", () => {
  roomsMembers?.classList.add("hidden");
  roomsAdminMain?.classList.remove("hidden");
  roomsAdminActions?.classList.remove("hidden");
  roomsMemberRoom = null;
  sayRooms("");
});
document.querySelector("#rooms-members-save")?.addEventListener("click", saveRoomMembers);
roomsPop?.addEventListener("click", (event) => {
  if (event.target === roomsPop) closeRoomsAdmin();
});
roomsSwitchPop?.addEventListener("click", (event) => {
  if (event.target === roomsSwitchPop) closeRoomsSwitch();
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (roomsSwitchPop && !roomsSwitchPop.classList.contains("hidden")) closeRoomsSwitch();
  if (roomsPop && !roomsPop.classList.contains("hidden")) closeRoomsAdmin();
}, true);

nickForm?.addEventListener("submit", (event) => {
  event.preventDefault();
  const nick = cleanNick(nickInput?.value || "");
  if (!nick) {
    if (nickError) nickError.textContent = "O apelido precisa ter 2 a 24 letras sem acento, números, espaço, _ ou -.";
    return;
  }
  rememberNick(nick);
  enterApp();
});

const imageLightbox = document.querySelector("#image-lightbox");
const imageLightboxStage = document.querySelector("#image-lightbox-stage");
const imageLightboxImg = document.querySelector("#image-lightbox-img");
const imageLightboxClose = document.querySelector("#image-lightbox-close");
const imageLightboxReset = document.querySelector("#image-lightbox-reset");
let lightboxZoom = 1;
let lightboxPanX = 0;
let lightboxPanY = 0;
let lightboxBaseW = 0;
let lightboxBaseH = 0;
let lightboxDrag = null;
let lightboxReturnFocus = null;

function clampLightboxPan() {
  if (!imageLightboxStage) return;
  const maxX = Math.max(0, (lightboxBaseW * lightboxZoom - imageLightboxStage.clientWidth) / 2);
  const maxY = Math.max(0, (lightboxBaseH * lightboxZoom - imageLightboxStage.clientHeight) / 2);
  lightboxPanX = Math.max(-maxX, Math.min(maxX, lightboxPanX));
  lightboxPanY = Math.max(-maxY, Math.min(maxY, lightboxPanY));
}

function paintLightboxTransform() {
  if (!imageLightboxImg) return;
  clampLightboxPan();
  imageLightboxImg.style.transform = `translate(${lightboxPanX}px, ${lightboxPanY}px) scale(${lightboxZoom})`;
  const zoomed = lightboxZoom > 1.001;
  imageLightboxStage?.classList.toggle("is-zoomed", zoomed);
  if (imageLightboxReset) imageLightboxReset.hidden = !zoomed;
}

function layoutLightboxImage() {
  if (!imageLightboxImg || !imageLightboxStage || imageLightbox.classList.contains("hidden")) return;
  const naturalW = imageLightboxImg.naturalWidth;
  const naturalH = imageLightboxImg.naturalHeight;
  if (!naturalW || !naturalH) return;
  const fit = fitScale(naturalW, naturalH, imageLightboxStage.clientWidth, imageLightboxStage.clientHeight);
  lightboxBaseW = Math.max(1, naturalW * fit);
  lightboxBaseH = Math.max(1, naturalH * fit);
  imageLightboxImg.style.width = `${lightboxBaseW}px`;
  imageLightboxImg.style.height = `${lightboxBaseH}px`;
  paintLightboxTransform();
}

function resetLightboxZoom() {
  lightboxZoom = 1;
  lightboxPanX = 0;
  lightboxPanY = 0;
  paintLightboxTransform();
}

function openImageLightbox(src, alt = "Imagem") {
  if (!imageLightbox || !imageLightboxImg) return;
  lightboxReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  lightboxZoom = 1;
  lightboxPanX = 0;
  lightboxPanY = 0;
  imageLightbox.classList.remove("hidden");
  overlayStack.push("image-lightbox", closeImageLightbox);
  imageLightboxImg.alt = alt;
  imageLightboxImg.src = src;
  const paintNow = () => requestAnimationFrame(layoutLightboxImage);
  if (imageLightboxImg.complete && imageLightboxImg.naturalWidth) paintNow();
  imageLightboxClose?.focus();
}

function closeImageLightbox() {
  if (!imageLightbox || imageLightbox.classList.contains("hidden")) return;
  imageLightbox.classList.add("hidden");
  overlayStack.remove("image-lightbox");
  lightboxDrag = null;
  imageLightboxStage?.classList.remove("is-dragging");
  resetLightboxZoom();
  if (lightboxReturnFocus?.isConnected) lightboxReturnFocus.focus();
  lightboxReturnFocus = null;
}

imageLightboxImg?.addEventListener("load", () => {
  lightboxBaseW = 0;
  lightboxBaseH = 0;
  layoutLightboxImage();
});
imageLightboxClose?.addEventListener("click", closeImageLightbox);
imageLightboxReset?.addEventListener("click", resetLightboxZoom);
imageLightbox?.addEventListener("click", (event) => {
  if (event.target === imageLightbox) closeImageLightbox();
});
imageLightboxStage?.addEventListener("wheel", (event) => {
  if (imageLightbox.classList.contains("hidden")) return;
  event.preventDefault();
  event.stopPropagation();
  const next = zoomAfterWheel(lightboxZoom, event.deltaY);
  if (Math.abs(next - lightboxZoom) < 0.0001) return;
  const rect = imageLightboxStage.getBoundingClientRect();
  const cx = event.clientX - (rect.left + rect.width / 2);
  const cy = event.clientY - (rect.top + rect.height / 2);
  const ratio = next / lightboxZoom;
  lightboxPanX = cx - (cx - lightboxPanX) * ratio;
  lightboxPanY = cy - (cy - lightboxPanY) * ratio;
  lightboxZoom = next;
  paintLightboxTransform();
}, { passive: false });
imageLightboxStage?.addEventListener("pointerdown", (event) => {
  if (event.button !== 0 || lightboxZoom <= 1.001) return;
  event.preventDefault();
  lightboxDrag = {
    pointerId: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    panX: lightboxPanX,
    panY: lightboxPanY,
  };
  imageLightboxStage.setPointerCapture?.(event.pointerId);
  imageLightboxStage.classList.add("is-dragging");
});
imageLightboxStage?.addEventListener("pointermove", (event) => {
  if (!lightboxDrag || event.pointerId !== lightboxDrag.pointerId) return;
  lightboxPanX = lightboxDrag.panX + (event.clientX - lightboxDrag.x);
  lightboxPanY = lightboxDrag.panY + (event.clientY - lightboxDrag.y);
  paintLightboxTransform();
});
function endLightboxDrag(event) {
  if (!lightboxDrag || event.pointerId !== lightboxDrag.pointerId) return;
  imageLightboxStage.releasePointerCapture?.(event.pointerId);
  lightboxDrag = null;
  imageLightboxStage.classList.remove("is-dragging");
}
imageLightboxStage?.addEventListener("pointerup", endLightboxDrag);
imageLightboxStage?.addEventListener("pointercancel", endLightboxDrag);
window.addEventListener("resize", () => {
  if (!imageLightbox || imageLightbox.classList.contains("hidden")) return;
  layoutLightboxImage();
});
document.addEventListener("click", (event) => {
  const target = event.target instanceof Element ? event.target.closest(".brand-logo, .login-logo, .m-brand img") : null;
  if (!target) return;
  event.preventDefault();
  event.stopPropagation();
  openImageLightbox("/spartan-taskbar.png", "Spartan Live");
});

const versionPop = document.querySelector("#version-pop");
const versionText = document.querySelector("#version-text");
const versionConfirm = document.querySelector("#version-confirm");
const versionDownload = document.querySelector("#version-download");

function openVersionNotice(version) {
  if (!versionPop || !viewerCanDownload) return;
  versionNoticeValue = version;
  if (versionText) {
    versionText.textContent = `A versão ${version} do SpartanLive.exe está disponível. Baixe o programa novo para ficar atualizado.`;
  }
  if (versionDownload) versionDownload.href = "/download/SpartanLive.exe";
  versionPop.classList.remove("hidden");
}

function closeVersionNotice() {
  versionPop?.classList.add("hidden");
}

async function checkVersionNotice() {
  if (!viewerCanDownload || versionNoticeBusy || versionNoticeDone) return;
  const token = versionNoticeToken;
  versionNoticeBusy = true;
  try {
    const response = await fetch("/api/version/notice", { credentials: "same-origin" });
    if (token !== versionNoticeToken || !viewerCanDownload) return;
    if (!response.ok) {
      versionNoticeDone = true;
      return;
    }
    const data = await response.json().catch(() => ({}));
    if (token !== versionNoticeToken || !viewerCanDownload) return;
    if (data?.show && data.version) openVersionNotice(String(data.version));
    else versionNoticeDone = true;
  } catch {
    /* sem rede: tenta no próximo login */
  } finally {
    if (token === versionNoticeToken) versionNoticeBusy = false;
  }
}

versionConfirm?.addEventListener("click", async () => {
  if (!versionNoticeValue) return;
  versionConfirm.disabled = true;
  try {
    const response = await fetch("/api/version/ack", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ version: versionNoticeValue }),
    });
    if (response.ok) {
      versionNoticeDone = true;
      closeVersionNotice();
    }
  } catch {
    /* tenta de novo depois */
  } finally {
    versionConfirm.disabled = false;
  }
});
versionDownload?.addEventListener("click", (event) => {
  if (!viewerCanDownload) {
    event.preventDefault();
    closeVersionNotice();
  }
});
versionPop?.addEventListener("click", (event) => {
  if (event.target === versionPop) closeVersionNotice();
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !versionPop || versionPop.classList.contains("hidden")) return;
  event.stopPropagation();
  event.preventDefault();
  closeVersionNotice();
}, true);

chatUI = createChatUI({
  roomApi,
  roomKey: ROOM_BASE || "/",
  askConfirm,
  getState: () => ({
    role: viewerRole,
    user: viewerUser,
    nick: storedNick(),
    admin: viewerIsAdmin,
    moderator: viewerIsModerator,
    visible: !appView.classList.contains("hidden"),
    sessionReady: Boolean(viewerUser || viewerRole === "guest"),
  }),
  openImage: openImageLightbox,
  closeMobileDrawer,
});

const timer = window.setInterval(() => {
  if (!guestGone.classList.contains("hidden")) return;
  if (nickGateOpen() || viewGateOpen()) return;
  if (guestTempInvite || guestPermInvite) paintGuest();
  if (!appView.classList.contains("hidden")) {
    if (viewerRole !== "guest") loadGuestBar();
    refresh();
  }
}, 3000);

const guestClockTimer = window.setInterval(() => {
  if (guestTempInvite || guestPermInvite) paintGuest();
}, 1000);

window.addEventListener("pagehide", () => {
  window.clearInterval(timer);
  window.clearInterval(guestClockTimer);
  window.clearInterval(guestGoneTimer);
  window.clearTimeout(guestPickTimer);
  clearGuestHold();
});

void loadSiteSettings();
void boot();
