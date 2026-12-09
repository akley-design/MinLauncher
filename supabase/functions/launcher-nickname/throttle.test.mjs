import test from "node:test";
import assert from "node:assert/strict";
import { allowAttempt, resetThrottle } from "./throttle.mjs";

test("a bucket allows the limit and refuses the next attempt", () => {
  resetThrottle();
  for (let attempt = 0; attempt < 10; attempt += 1) {
    assert.equal(allowAttempt("sign_in:nick:player", 10, 1_000), true);
  }
  assert.equal(allowAttempt("sign_in:nick:player", 10, 1_001), false);
});

test("attempts outside the window do not count", () => {
  resetThrottle();
  for (let attempt = 0; attempt < 10; attempt += 1) {
    assert.equal(allowAttempt("sign_in:nick:player", 10, 1_000), true);
  }
  assert.equal(
    allowAttempt("sign_in:nick:player", 10, 1_000 + 5 * 60_000),
    true,
  );
});

test("buckets are independent", () => {
  resetThrottle();
  assert.equal(allowAttempt("sign_in:nick:player", 1, 1_000), true);
  assert.equal(allowAttempt("sign_in:nick:other", 1, 1_000), true);
  assert.equal(allowAttempt("check:ip:203.0.113.9", 1, 1_000), true);
  assert.equal(allowAttempt("sign_in:nick:player", 1, 1_001), false);
});

test("a full map evicts the oldest bucket instead of growing", () => {
  resetThrottle();
  // The map holds the production constant of keys at most; fill it with
  // buckets that are never used again.
  for (let key = 0; key < 10_000; key += 1) {
    allowAttempt(`check:ip:${key}`, 1, 1_000);
  }
  // One more key must be accepted (an eviction happened) and the oldest
  // key must be the one that went away.
  assert.equal(allowAttempt("check:ip:new", 1, 1_000), true);
  assert.equal(allowAttempt("check:ip:0", 1, 1_001), true);
});
