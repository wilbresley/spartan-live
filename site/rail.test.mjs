import assert from "node:assert/strict";
import test from "node:test";
import {
  createRailState,
  railAfterEmpty,
  railAfterHover,
  railAfterPinToggle,
  visualRailOpen,
} from "./public/rail-peek.mjs";

const closed = createRailState(false);

test("aproximação do mouse abre a lista e ao sair fecha se não estiver fixada", () => {
  const open = railAfterHover(closed, true);
  assert.equal(visualRailOpen(open), true);
  const closedAgain = railAfterHover(open, false);
  assert.equal(visualRailOpen(closedAgain), false);
});

test("fixar mantém a lista aberta sem o mouse e desafixar volta ao automático", () => {
  const hovered = railAfterHover(closed, true);
  const pinned = railAfterPinToggle(hovered);
  assert.equal(pinned.pinned, true);
  assert.equal(visualRailOpen(railAfterHover(pinned, false)), true);
  const unpinned = railAfterPinToggle(pinned);
  assert.equal(unpinned.pinned, false);
  assert.equal(visualRailOpen(railAfterHover(unpinned, false)), false);
});

test("grid vazio com gente online força a lista aberta mesmo sem mouse", () => {
  assert.equal(visualRailOpen(closed, { forceOpen: true }), true);
  assert.equal(visualRailOpen(closed, { forceOpen: false }), false);
});

test("sem ninguém o hover fecha, mas o fixar continua ligado", () => {
  const hovered = railAfterHover(closed, true);
  const hidden = railAfterEmpty(hovered);
  assert.deepEqual(hidden, closed);
  assert.equal(railAfterEmpty(closed), closed);

  const pinned = railAfterPinToggle(closed);
  const stillPinned = railAfterEmpty(pinned);
  assert.equal(stillPinned.pinned, true);
  assert.equal(visualRailOpen(stillPinned), true);
  assert.equal(stillPinned.hovering, false);
});
