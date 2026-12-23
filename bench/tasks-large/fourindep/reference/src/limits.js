// An LRU cache with expiry and a token-bucket rate limiter. Both read time from an injectable clock. Imports nothing.

function checkClock(now) {
  if (typeof now !== "function") throw new TypeError("now must be a function that returns milliseconds");
  return now;
}

function checkTtl(ttlMs) {
  if (typeof ttlMs !== "number" || Number.isNaN(ttlMs) || ttlMs <= 0) throw new RangeError("ttlMs must be a number above 0 (Infinity means never)");
  return ttlMs;
}

export class LruCache {
  #capacity;
  #ttlMs;
  #now;
  #map = new Map(); // key -> { value, expiresAt }; insertion order is recency order, oldest first

  constructor({ capacity, ttlMs = Infinity, now = Date.now } = {}) {
    if (!Number.isInteger(capacity) || capacity < 1) throw new RangeError("capacity must be a positive whole number");
    this.#capacity = capacity;
    this.#ttlMs = checkTtl(ttlMs);
    this.#now = checkClock(now);
  }

  #live(key) {
    const entry = this.#map.get(key);
    if (entry === undefined) return undefined;
    if (this.#now() >= entry.expiresAt) {
      this.#map.delete(key);
      return undefined;
    }
    return entry;
  }

  #purge() {
    const t = this.#now();
    for (const [key, entry] of this.#map) if (t >= entry.expiresAt) this.#map.delete(key);
  }

  get(key) {
    const entry = this.#live(key);
    if (entry === undefined) return undefined;
    this.#map.delete(key);
    this.#map.set(key, entry);
    return entry.value;
  }

  peek(key) {
    return this.#live(key)?.value;
  }

  has(key) {
    return this.#live(key) !== undefined;
  }

  set(key, value, ttlMs) {
    const ttl = ttlMs === undefined ? this.#ttlMs : checkTtl(ttlMs);
    this.#map.delete(key);
    this.#map.set(key, { value, expiresAt: this.#now() + ttl });
    if (this.#map.size > this.#capacity) {
      this.#purge();
      while (this.#map.size > this.#capacity) this.#map.delete(this.#map.keys().next().value);
    }
    return this;
  }

  delete(key) {
    return this.#live(key) !== undefined && this.#map.delete(key);
  }

  clear() {
    this.#map.clear();
  }

  get size() {
    this.#purge();
    return this.#map.size;
  }

  keys() {
    this.#purge();
    return [...this.#map.keys()];
  }
}

export class TokenBucket {
  #capacity;
  #rate;
  #now;
  #tokens;
  #last;

  constructor({ capacity, refillPerSecond, now = Date.now, initial = capacity } = {}) {
    if (!Number.isInteger(capacity) || capacity < 1) throw new RangeError("capacity must be a positive whole number");
    if (typeof refillPerSecond !== "number" || !Number.isFinite(refillPerSecond) || refillPerSecond <= 0) throw new RangeError("refillPerSecond must be a number above 0");
    if (typeof initial !== "number" || !(initial >= 0 && initial <= capacity)) throw new RangeError("initial must be a number from 0 to capacity");
    this.#capacity = capacity;
    this.#rate = refillPerSecond;
    this.#now = checkClock(now);
    this.#tokens = initial;
    this.#last = this.#now();
  }

  #refill() {
    const t = this.#now();
    const elapsed = Math.max(0, t - this.#last);
    this.#tokens = Math.min(this.#capacity, this.#tokens + (elapsed * this.#rate) / 1000);
    this.#last = t;
  }

  #count(n) {
    if (!Number.isInteger(n) || n < 1) throw new RangeError("n must be a positive whole number");
    return n;
  }

  tryTake(n = 1) {
    this.#count(n);
    this.#refill();
    if (this.#tokens < n) return false;
    this.#tokens -= n;
    return true;
  }

  available() {
    this.#refill();
    return this.#tokens;
  }

  waitTimeMs(n = 1) {
    this.#count(n);
    this.#refill();
    if (n > this.#capacity) return Infinity;
    if (this.#tokens >= n) return 0;
    return Math.ceil(((n - this.#tokens) * 1000) / this.#rate);
  }
}
