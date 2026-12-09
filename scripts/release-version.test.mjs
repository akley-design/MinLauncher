import assert from "node:assert/strict";
import { test } from "node:test";

import { normalizeReleaseTag } from "./release-version.mjs";

test("release version is normalized to a v-prefixed tag", () => {
  assert.deepEqual(normalizeReleaseTag("0.2.0-beta"), {
    version: "0.2.0-beta",
    tag: "v0.2.0-beta",
  });
  assert.deepEqual(normalizeReleaseTag("v0.2.0-beta"), {
    version: "0.2.0-beta",
    tag: "v0.2.0-beta",
  });
});

test("release tag input rejects shell syntax, newlines, and invalid versions", () => {
  for (const value of [
    "0.2.0-beta$(echo injected)",
    "0.2.0-beta\nGITHUB_OUTPUT=attacker",
    "../0.2.0-beta",
    "0.2.0-beta+build.1",
    "",
  ]) {
    assert.throws(() => normalizeReleaseTag(value), /invalid release version/i);
  }
});
