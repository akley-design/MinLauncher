import assert from "node:assert/strict";
import { test } from "node:test";

import {
  isSensitivePath,
  nextPatchVersion,
  updateCargoVersions,
} from "./publish-release-utils.mjs";

test("the next release increments only the patch number", () => {
  assert.equal(nextPatchVersion("0.1.9"), "0.1.10");
  assert.equal(nextPatchVersion("1.4.2"), "1.4.3");
});

test("release versions must be plain three-part semantic versions", () => {
  assert.throws(() => nextPatchVersion("v1.2.3"), /X.Y.Z/);
  assert.throws(() => nextPatchVersion("1.2"), /X.Y.Z/);
});

test("the publisher rejects common local secret files", () => {
  assert.equal(isSensitivePath(".env.local"), true);
  assert.equal(isSensitivePath("crates/ml-desktop/signing.key"), true);
  assert.equal(isSensitivePath("apps/site/.env.example"), false);
  assert.equal(isSensitivePath("README.md"), false);
});

test("the version rewrite touches the workspace and its members only", () => {
  const cargo = [
    "[workspace]",
    'members = ["crates/ml-core"]',
    "",
    "[workspace.package]",
    'version = "0.1.1-beta"',
    "",
    "[workspace.dependencies]",
    'ml-core = { path = "crates/ml-core", version = "0.1.1-beta" }',
    'serde = { version = "0.1.1-beta", features = ["derive"] }',
    "",
  ].join("\n");

  const updated = updateCargoVersions(cargo, "0.1.1-beta", "0.1.2", [
    "ml-core",
  ]);

  assert.ok(
    updated.includes(
      'ml-core = { path = "crates/ml-core", version = "0.1.2" }',
    ),
  );
  // An external dependency pinned to the same version stays as it is.
  assert.ok(
    updated.includes(
      'serde = { version = "0.1.1-beta", features = ["derive"] }',
    ),
    "an external dependency must not be rewritten",
  );
  const workspacePackage = updated.slice(
    updated.indexOf("[workspace.package]"),
  );
  assert.ok(
    workspacePackage.startsWith('[workspace.package]\nversion = "0.1.2"'),
  );
});

test("the version rewrite refuses a member it cannot find", () => {
  const cargo = '[workspace.package]\nversion = "0.1.1-beta"\n';
  assert.throws(
    () => updateCargoVersions(cargo, "0.1.1-beta", "0.1.2", ["ml-core"]),
    /workspace member versions/,
  );
});
