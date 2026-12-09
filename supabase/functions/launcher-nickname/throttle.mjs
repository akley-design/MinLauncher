/**
 * A small in-memory throttle for the operations of this function.
 *
 * Supabase runs one isolate per burst of requests, so the map covers that
 * isolate rather than the whole deployment. It will not stop a distributed
 * flood by itself — the durable protection for passwords stays the per-IP
 * and per-account throttling of GoTrue behind this function. What it does
 * stop is the cheap scripted flood: one machine hammering one nickname, or
 * one machine enumerating the nickname space, pays a hard local price
 * instead of free retries.
 */

/** The window one bucket of attempts covers. */
const WINDOW_MS = 5 * 60_000;

/** The map never grows without bound: an attacker who spawns keys pays
 * with the oldest keys, not with the memory of the isolate. */
const MAX_KEYS = 10_000;

/** Attempt timestamps, keyed by `operation:dimension:value`. */
const buckets = new Map();

/**
 * Whether one more attempt of `key` is allowed within the window.
 *
 * @param {string} key the bucket the attempt belongs to
 * @param {number} limit the attempts the window allows
 * @param {number} [now] the clock, overridable in tests
 * @returns {boolean} false when the bucket is full
 */
export function allowAttempt(key, limit, now = Date.now()) {
  const cutoff = now - WINDOW_MS;
  let attempts = buckets.get(key);
  if (attempts) {
    attempts = attempts.filter((stamp) => stamp > cutoff);
  } else {
    if (buckets.size >= MAX_KEYS) {
      const oldest = buckets.keys().next();
      if (!oldest.done) buckets.delete(oldest.value);
    }
    attempts = [];
  }
  // The pruned array goes back before anything is counted on it: the
  // attempt below is appended to the bucket the map owns.
  buckets.set(key, attempts);
  if (attempts.length >= limit) return false;
  attempts.push(now);
  return true;
}

/** Forget every attempt; used by the tests. */
export function resetThrottle() {
  buckets.clear();
}
