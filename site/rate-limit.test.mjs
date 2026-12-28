import assert from "node:assert/strict";
import test from "node:test";
import { createFailureLimiter, createTokenBucketLimiter } from "./rate-limit.mjs";

test("falhas bloqueiam a chave e não afetam outra", () => {
  const limiter = createFailureLimiter({ limit: 2, windowMs: 10_000, blockMs: 5_000 });
  assert.equal(limiter.fail("a", 1_000).allowed, true);
  assert.equal(limiter.fail("a", 2_000).allowed, false);
  assert.equal(limiter.check("a", 3_000).allowed, false);
  assert.equal(limiter.check("a", 3_000).retryAfter, 4);
  assert.equal(limiter.check("b", 3_000).allowed, true);
  assert.equal(limiter.check("a", 7_001).allowed, true);
});

test("janela deslizante expira falhas antigas", () => {
  const limiter = createFailureLimiter({ limit: 2, windowMs: 1_000, blockMs: 5_000 });
  limiter.fail("a", 1_000);
  limiter.fail("a", 5_000);
  assert.equal(limiter.check("a", 5_000).allowed, true);
  limiter.fail("a", 5_500);
  assert.equal(limiter.check("a", 5_500).allowed, false);
});

test("sucesso pode limpar apenas a conta desejada", () => {
  const limiter = createFailureLimiter({ limit: 2, windowMs: 1_000, blockMs: 5_000 });
  limiter.fail("conta:ana", 1_000);
  limiter.fail("ip:1", 1_000);
  limiter.clear("conta:ana");
  limiter.fail("ip:1", 1_500);
  assert.equal(limiter.check("conta:ana", 1_500).allowed, true);
  assert.equal(limiter.check("ip:1", 1_500).allowed, false);
});

test("token bucket repõe tokens com o tempo e separa chaves", () => {
  const limiter = createTokenBucketLimiter({ capacity: 2, refillPerSecond: 1 });
  assert.equal(limiter.take("a", 0).allowed, true);
  assert.equal(limiter.take("a", 0).allowed, true);
  const blocked = limiter.take("a", 0);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfter, 1);
  assert.equal(limiter.take("b", 0).allowed, true);
  assert.equal(limiter.take("a", 1_000).allowed, true);
});
