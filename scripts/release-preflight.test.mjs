import assert from "node:assert/strict";
import { test } from "node:test";

import { validateReleaseInputs } from "./release-preflight.mjs";

test("release preflight requires the Tauri updater key", () => {
  assert.throws(
    () =>
      validateReleaseInputs({ privateKey: "", releaseNotes: "Release notes" }),
    /TAURI_SIGNING_PRIVATE_KEY.*required/i,
  );
});

test("release preflight requires non-empty notes once the key is configured", () => {
  assert.throws(
    () => validateReleaseInputs({ privateKey: "key", releaseNotes: "  " }),
    /release notes.*missing/i,
  );
  assert.equal(
    validateReleaseInputs({ privateKey: "key", releaseNotes: "Release notes" }),
    true,
  );
});
