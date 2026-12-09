import assert from "node:assert/strict";
import { test } from "node:test";

import { toMsiVersion } from "./msi-version.mjs";

test("MSI version preserves the order of supported prerelease channels", () => {
  assert.equal(toMsiVersion("0.2.0-alpha"), "0.2.0.999");
  assert.equal(toMsiVersion("0.2.0-alpha.1"), "0.2.0.1000");
  assert.equal(toMsiVersion("0.2.0-beta"), "0.2.0.1999");
  assert.equal(toMsiVersion("0.2.0-beta.1"), "0.2.0.2000");
  assert.equal(toMsiVersion("0.2.0-rc"), "0.2.0.2999");
  assert.equal(toMsiVersion("0.2.0"), "0.2.0.65535");
});

test("numeric prereleases remain below named prerelease channels", () => {
  assert.equal(toMsiVersion("0.2.0-1"), "0.2.0.1");
  assert.equal(toMsiVersion("0.2.0-998"), "0.2.0.998");
});

test("unsupported or out-of-range versions fail instead of colliding", () => {
  assert.throws(
    () => toMsiVersion("0.2.0-preview"),
    /unsupported.*prerelease/i,
  );
  assert.throws(() => toMsiVersion("0.2.0-beta.1000"), /range/i);
  assert.throws(() => toMsiVersion("256.0.0"), /range/i);
  assert.throws(() => toMsiVersion("0.2.0-999"), /range/i);
  assert.throws(() => toMsiVersion("0.2.0-beta+build.1"), /build metadata/i);
});
