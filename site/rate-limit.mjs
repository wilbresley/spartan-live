function positive(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function retrySeconds(ms) {
  return Math.max(1, Math.ceil(ms / 1000));
}

// Janela deslizante de falhas: conta erros recentes e, ao atingir o limite,
// bloqueia a chave por um tempo. Não oferece fallback para IP de container:
// quem chama precisa passar uma chave já resolvida (IP real, body.ip etc.).
export function createFailureLimiter({
  limit = 8,
  windowMs = 5 * 60 * 1000,
  blockMs = 5 * 60 * 1000,
  maxKeys = 5000,
} = {}) {
  const max = Math.max(1, Math.floor(Number(limit) || 1));
  const window = positive(windowMs, 5 * 60 * 1000);
  const block = positive(blockMs, 5 * 60 * 1000);
  const cap = Math.max(1, Math.floor(Number(maxKeys) || 5000));
  const buckets = new Map();
  let lastSweep = 0;

  function prune(now) {
    for (const [key, state] of buckets) {
      if (state.until <= now && now - state.last > window) buckets.delete(key);
    }
    while (buckets.size > cap) {
      const oldest = buckets.keys().next().value;
      if (oldest === undefined) break;
      buckets.delete(oldest);
    }
  }

  function stateFor(key, now) {
    let state = buckets.get(key);
    if (!state) return null;
    if (state.until > now) return state;
    if (state.until > 0 && state.until <= now) {
      // O bloqueio acabou: começa uma janela limpa.
      state.until = 0;
      state.times = [];
    }
    state.times = state.times.filter((stamp) => now - stamp < window);
    state.last = now;
    if (state.times.length === 0) {
      buckets.delete(key);
      return null;
    }
    return state;
  }

  return {
    check(key, now = Date.now()) {
      const state = stateFor(key, now);
      if (state && state.until > now) {
        return { allowed: false, retryAfter: retrySeconds(state.until - now) };
      }
      return { allowed: true, retryAfter: 0 };
    },
    fail(key, now = Date.now()) {
      if (now - lastSweep > 1000) {
        lastSweep = now;
        prune(now);
      }
      let state = stateFor(key, now);
      if (!state) {
        state = { times: [], until: 0, last: now };
        buckets.set(key, state);
      }
      if (state.until > now) {
        return { allowed: false, retryAfter: retrySeconds(state.until - now) };
      }
      state.times.push(now);
      state.last = now;
      if (state.times.length >= max) {
        state.until = now + block;
        state.times = [];
        return { allowed: false, retryAfter: retrySeconds(block) };
      }
      return { allowed: true, retryAfter: 0 };
    },
    clear(key) {
      buckets.delete(key);
    },
    get size() {
      return buckets.size;
    },
  };
}

// Token bucket por chave para limitar volume de requisições sem o efeito de
// "bloquear por 5 minutos por causa de um erro".
export function createTokenBucketLimiter({
  capacity = 120,
  refillPerSecond = 2,
  maxKeys = 5000,
} = {}) {
  const cap = positive(capacity, 120);
  const rate = positive(refillPerSecond, 2);
  const keyCap = Math.max(1, Math.floor(Number(maxKeys) || 5000));
  const buckets = new Map();

  return {
    take(key, now = Date.now()) {
      let state = buckets.get(key);
      if (!state) {
        while (buckets.size >= keyCap) {
          const oldest = buckets.keys().next().value;
          if (oldest === undefined) break;
          buckets.delete(oldest);
        }
        state = { tokens: cap, at: now };
        buckets.set(key, state);
      } else {
        const elapsed = Math.max(0, now - state.at);
        state.tokens = Math.min(cap, state.tokens + (elapsed / 1000) * rate);
        state.at = now;
      }
      if (state.tokens >= 1) {
        state.tokens -= 1;
        return { allowed: true, retryAfter: 0 };
      }
      const missing = 1 - state.tokens;
      return { allowed: false, retryAfter: retrySeconds((missing / rate) * 1000) };
    },
    get size() {
      return buckets.size;
    },
  };
}
