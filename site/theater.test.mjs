import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import {
  HAPPY_GIFS,
  HEADER_COMPACT_PX,
  MAX_SAVED_VOLUME_STEP,
  MAX_VOLUME_STEP,
  SAD_GIFS,
  TOAST_DURATION_MS,
  capPlayStartVolume,
  clampVolumeStep,
  audienceMarks,
  countViewers,
  createTheaterState,
  createToastQueue,
  dismissActiveToast,
  holdToast,
  dropViewer,
  enqueueArrivalToasts,
  fullscreenExitLingerMs,
  headerShouldCompact,
  listRoster,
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
  touchRoster,
  touchViewer,
  volumeTapAction,
} from "./public/theater.mjs";

test("modo teatro automático entra após 30 segundos com live tocando e sai ao mexer o mouse", () => {
  let state = createTheaterState();
  state = theaterAfterTick(state, true, 1000, 30000);
  assert.equal(theaterActive(state), false);
  state = theaterAfterTick(state, true, 31000, 30000);
  assert.equal(theaterActive(state), true);
  assert.equal(theaterHeaderVisible(state), false);

  state = theaterAfterMove(state, 300, 32000, 56);
  assert.equal(theaterActive(state), false);
  assert.equal(theaterHeaderVisible(state), true);
});

test("modo teatro manual ativa na hora, mostra topo ao encostar em cima e sai com Esc", () => {
  let state = createTheaterState();
  state = theaterAfterToggle(state, 5000);
  assert.equal(state.manual, true);
  assert.equal(theaterActive(state), true);
  assert.equal(theaterHeaderVisible(state), false);

  state = theaterAfterMove(state, 200, 6000, 56);
  assert.equal(theaterActive(state), true);
  assert.equal(theaterHeaderVisible(state), false);

  state = theaterAfterMove(state, 12, 7000, 56);
  assert.equal(theaterActive(state), true);
  assert.equal(theaterHeaderVisible(state), true);

  state = theaterAfterEscape(state, 8000);
  assert.equal(theaterActive(state), false);
  assert.equal(theaterHeaderVisible(state), true);
});

test("menu da engrenagem aberto segura o topo do teatro para o botão vermelho receber o clique", () => {
  let state = theaterAfterToggle(createTheaterState(), 1000);
  state = theaterAfterMove(state, 12, 2000, 56);
  assert.equal(theaterHeaderVisible(state), true);
  state = theaterAfterMove(state, 240, 3000, 56);
  assert.equal(theaterHeaderVisible(state), false);
  state = theaterHoldPeek(state, true);
  assert.equal(theaterHeaderVisible(state), true);
  state = theaterHoldPeek(theaterAfterMove(state, 240, 4000, 56), true);
  assert.equal(theaterActive(state), true);
  assert.equal(theaterHeaderVisible(state), true);
});

test("volume salvo por amigo lembra o nível de cada apelido separadamente", () => {
  let memory = {};
  memory = savePeerVolume(memory, "Bresley", 80, false);
  memory = savePeerVolume(memory, "Joao", 35, false);
  assert.deepEqual(readPeerVolume(memory, "Bresley"), { step: 80, muted: false });
  assert.deepEqual(readPeerVolume(memory, "Joao"), { step: 35, muted: false });
  assert.deepEqual(readPeerVolume(memory, "Outro"), { step: 100, muted: true });

  memory = savePeerVolume(memory, "Joao", 0, true);
  assert.deepEqual(readPeerVolume(memory, "Joao"), { step: 35, muted: true });
});

test("volume permite boost até 200% mas salva no máximo 100% e inicia live em até 100%", () => {
  assert.equal(MAX_VOLUME_STEP, 200);
  assert.equal(MAX_SAVED_VOLUME_STEP, 100);
  assert.equal(clampVolumeStep(175), 175);
  assert.equal(clampVolumeStep(250), 200);
  assert.equal(capPlayStartVolume(180), 100);
  assert.equal(capPlayStartVolume(65), 65);

  let memory = {};
  memory = savePeerVolume(memory, "Bresley", 185, false);
  assert.deepEqual(readPeerVolume(memory, "Bresley"), { step: 100, muted: false });

  const tampered = { Bresley: { step: 200, muted: false } };
  assert.deepEqual(readPeerVolume(tampered, "Bresley"), { step: 100, muted: false });
});

test("balão de chegada entra em fila de 5s sem encavalar e pausa com o mouse em cima", () => {
  assert.equal(TOAST_DURATION_MS, 5000);
  assert.equal(shouldUseArrivalToast({ theaterOn: true, fullscreenActive: false, railVisible: false }), true);
  assert.equal(shouldUseArrivalToast({ theaterOn: false, fullscreenActive: true, railVisible: false }), true);
  assert.equal(shouldUseArrivalToast({ theaterOn: false, fullscreenActive: false, railVisible: false }), true);
  assert.equal(shouldUseArrivalToast({ theaterOn: false, fullscreenActive: false, railVisible: true }), false);

  let queue = createToastQueue();
  queue = enqueueArrivalToasts(queue, ["Bresley", "Joao", "Pedro"], 1000, 5000);
  assert.deepEqual(queue.active, { name: "Bresley", until: 6000 });
  assert.deepEqual(queue.queue, ["Joao", "Pedro"]);

  queue = tickToastQueue(queue, 2500, 5000);
  assert.equal(queue.active.name, "Bresley");

  queue = holdToast(queue, true, 2000);
  assert.equal(queue.active.paused, true);
  assert.equal(queue.active.remaining, 4000);
  queue = tickToastQueue(queue, 20000, 5000);
  assert.equal(queue.active.name, "Bresley");
  queue = holdToast(queue, false, 9000);
  assert.equal(queue.active.until, 13000);

  queue = tickToastQueue(queue, 13000, 5000);
  assert.deepEqual(queue.active, { name: "Joao", until: 18000 });
  assert.deepEqual(queue.queue, ["Pedro"]);

  queue = dismissActiveToast(queue, 14000, 5000);
  assert.deepEqual(queue.active, { name: "Pedro", until: 19000 });
  assert.deepEqual(queue.queue, []);

  queue = tickToastQueue(queue, 19000, 5000);
  assert.equal(queue.active, null);
  assert.deepEqual(queue.queue, []);
});

test("olho conta a conta logada, ampulheta o temporário e infinito o permanente", () => {
  assert.equal(audienceMarks(2, 0), "👁 2");
  assert.equal(audienceMarks(0, 3), "⏳ 3");
  assert.equal(audienceMarks(1, 4), "👁 1  ⏳ 4");
  assert.equal(audienceMarks(1, 2, 3), "👁 1  ⏳ 2  ∞ 3");
  assert.equal(audienceMarks(0, 0, 2), "∞ 2");
  assert.equal(audienceMarks(0, 0), "");
});

test("contador de espectadores soma quem está assistindo, remove na hora ao pausar/sair e expira quem saiu", () => {
  const book = new Map();
  touchViewer(book, "Bresley", "v1", 1000);
  touchViewer(book, "Bresley", "v2", 2000);
  assert.equal(countViewers(book, "Bresley", 3000, 4500), 2);
  dropViewer(book, "Bresley", "v1");
  assert.equal(countViewers(book, "Bresley", 3000, 4500), 1);
  assert.equal(countViewers(book, "Bresley", 7000, 4500), 0);
});

test("lista nomeada de espectadores ordena pelo apelido e expira no mesmo prazo do contador", () => {
  const book = new Map();
  touchRoster(book, "Bresley", "v2", "Renato", "temporary", 1000);
  touchRoster(book, "Bresley", "v1", "Adi", "owner", 1000);
  assert.deepEqual(listRoster(book, "Bresley", 2000, 4500).map((row) => row.nick), ["Adi", "Renato"]);
  dropViewer(book, "Bresley", "v1");
  assert.deepEqual(listRoster(book, "Bresley", 2000, 4500), [{ nick: "Renato", kind: "temporary" }]);
  assert.deepEqual(listRoster(book, "Bresley", 6000, 4500), []);
});

test("roleta de gifs de triste e feliz percorre todos os itens sem repetir até fechar o ciclo", () => {
  assert.equal(SAD_GIFS.length, 12);
  assert.equal(HAPPY_GIFS.length, 12);
  assert.ok(SAD_GIFS.every((src) => /^\/gifs\/sad-\d+\.webp\?v8$/.test(src)));
  assert.ok(HAPPY_GIFS.every((src) => /^\/gifs\/happy-\d+\.webp\?v8$/.test(src)));
  assert.ok(!SAD_GIFS.some((src) => src.includes("empty-sad")));

  let idx = -1;
  const seenSad = [];
  for (let i = 0; i < SAD_GIFS.length; i += 1) {
    const res = pickNextGif(SAD_GIFS, idx);
    idx = res.index;
    seenSad.push(res.src);
  }
  assert.equal(new Set(seenSad).size, SAD_GIFS.length);
  assert.equal(pickNextGif(SAD_GIFS, idx).src, SAD_GIFS[0]);

  const ascii = (text) => [...text].map((ch) => ch.charCodeAt(0));
  const le32 = (value) => [value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, (value >>> 24) & 0xff];
  const chunk = (id, payload) => ascii(id).concat(le32(payload.length), payload, payload.length % 2 ? [0] : []);
  const anmf = (ms) => chunk("ANMF", [
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ms & 0xff, (ms >> 8) & 0xff, (ms >> 16) & 0xff,
    0, 7, 8, 9, 10,
  ]);
  const body = chunk("VP8X", [0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0])
    .concat(chunk("ANIM", [0, 0, 0, 0, 0, 0]), anmf(250), anmf(250));
  const animWebp = Uint8Array.from(ascii("RIFF").concat(le32(4 + body.length), ascii("WEBP"), body));
  assert.equal(webpLoopMs(animWebp), 500);
  assert.equal(webpLoopMs(Uint8Array.from(ascii("RIFF").concat(le32(4), ascii("WEBP")))), 0);
  assert.equal(webpLoopMs(Uint8Array.from([])), 0);
  assert.equal(gifCarouselWaitMs(500), 2500);
  assert.equal(gifCarouselWaitMs(0), 5000);

  let hIdx = -1;
  const seenHappy = [];
  for (let i = 0; i < HAPPY_GIFS.length; i += 1) {
    const res = pickNextGif(HAPPY_GIFS, hIdx);
    hIdx = res.index;
    seenHappy.push(res.src);
  }
  assert.equal(new Set(seenHappy).size, HAPPY_GIFS.length);
  assert.equal(pickNextGif(HAPPY_GIFS, hIdx).src, HAPPY_GIFS[0]);
});

test("topo compacto e toque sem hover: volume abre no tap, teatro não entra sozinho, ✕ da tela cheia permanece", () => {
  assert.equal(HEADER_COMPACT_PX, 720);
  assert.equal(headerShouldCompact(720), true);
  assert.equal(headerShouldCompact(721), false);
  assert.equal(headerShouldCompact(390), true);
  assert.equal(headerShouldCompact(1280), false);

  assert.equal(pointerHasHover("hover", "fine"), true);
  assert.equal(pointerHasHover("none", "coarse"), false);
  assert.equal(pointerHasHover("hover", "coarse"), false);
  assert.equal(pointerHasHover("none", "fine"), false);

  assert.equal(theaterAutoIdleMs(true), 30000);
  assert.equal(theaterAutoIdleMs(false), Number.POSITIVE_INFINITY);
  assert.equal(theaterAutoIdleMs(true, true), Number.POSITIVE_INFINITY);
  assert.equal(theaterAutoIdleMs(true, false), 30000);
  let state = createTheaterState();
  state = theaterAfterTick(state, true, 1000, theaterAutoIdleMs(false));
  state = theaterAfterTick(state, true, 40000, theaterAutoIdleMs(false));
  assert.equal(theaterActive(state), false);

  assert.equal(fullscreenExitLingerMs(true), 1400);
  assert.equal(fullscreenExitLingerMs(false), 0);

  assert.deepEqual(volumeTapAction(true, true), { open: true, mute: true });
  assert.deepEqual(volumeTapAction(false, false), { open: true, mute: false });
  assert.deepEqual(volumeTapAction(false, true), { open: false, mute: false });
});

test("menu Lives fixado não entra no teatro automático; T ainda entra na hora", () => {
  let state = createTheaterState();
  state = theaterAfterTick(state, true, 1000, theaterAutoIdleMs(true, true));
  state = theaterAfterTick(state, true, 40000, theaterAutoIdleMs(true, true));
  assert.equal(state.auto, false);
  assert.equal(theaterActive(state), false);

  state = theaterAfterTick(createTheaterState(), true, 1000, 30000);
  state = theaterAfterTick(state, true, 31000, 30000);
  assert.equal(state.auto, true);
  state = theaterAfterTick(state, true, 32000, theaterAutoIdleMs(true, true));
  assert.equal(state.auto, false);
  assert.equal(theaterActive(state), false);

  state = theaterAfterToggle(state, 32000);
  assert.equal(state.manual, true);
  assert.equal(theaterActive(state), true);
});

test("duas lives ficam uma sobre a outra só abaixo da metade do monitor", () => {
  assert.equal(pairStacks(2, 900, 1920), true);
  assert.equal(pairStacks(2, 960, 1920), false);
  assert.equal(pairStacks(2, 1600, 1920), false);
  assert.equal(pairStacks(1, 400, 1920), false);
  assert.equal(pairStacks(3, 400, 1920), false);
  assert.equal(pairStacks(2, 400, 0), false);
});
test("as 24 figurinhas da tela vazia são WebP animado com duração legível", () => {
  const dir = new URL("./public/gifs/", import.meta.url);
  for (const kind of ["sad", "happy"]) {
    for (let i = 1; i <= 12; i += 1) {
      const bytes = new Uint8Array(fs.readFileSync(new URL(`${kind}-${i}.webp`, dir)));
      const ms = webpLoopMs(bytes);
      assert.ok(ms > 0 && ms < 60000, `${kind}-${i}.webp: ${ms} ms`);
      assert.equal(fs.existsSync(new URL(`${kind}-${i}.gif`, dir)), false, `${kind}-${i}.gif ainda existe`);
    }
  }
});

