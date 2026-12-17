import assert from "node:assert/strict";
import test from "node:test";

import { MAX_GRID_ORDER, moveName, normalizeGridOrder, orderNames } from "./public/grid-order.mjs";

test("grid-order: normaliza lista salva, descarta inválidos e respeita o limite", () => {
  assert.deepEqual(normalizeGridOrder(["ana", "ana", "../x", "beto", 3, "carla"]), ["ana", "beto", "carla"]);
  const many = Array.from({ length: MAX_GRID_ORDER + 10 }, (_, idx) => `conta${idx}`);
  assert.equal(normalizeGridOrder(many).length, MAX_GRID_ORDER);
});

test("grid-order: lista salva manda e nomes novos entram no fim", () => {
  assert.deepEqual(orderNames(["ana", "beto", "carla", "diego"], ["carla", "ana"]), ["carla", "ana", "beto", "diego"]);
  assert.deepEqual(orderNames(["ana", "beto"], ["antigo", "beto"]), ["beto", "ana"]);
});

test("grid-order: mover aplica o destino nos dois sentidos", () => {
  const base = ["ana", "beto", "carla", "diego"];
  assert.deepEqual(moveName(base, "ana", "carla"), ["beto", "carla", "ana", "diego"]);
  assert.deepEqual(moveName(base, "diego", "beto"), ["ana", "diego", "beto", "carla"]);
  assert.deepEqual(moveName(base, "ana", "ana"), base);
});
