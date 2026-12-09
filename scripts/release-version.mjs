#!/usr/bin/env node

import { basename } from "node:path";

import { toMsiVersion } from "./msi-version.mjs";

/** Normalize an input version to the single canonical Git release tag. */
export function normalizeReleaseTag(input) {
  if (typeof input !== "string") {
    throw new Error("Invalid release version.");
  }

  const version = input.startsWith("v") ? input.slice(1) : input;
  try {
    toMsiVersion(version);
  } catch {
    throw new Error("Invalid release version.");
  }

  return { version, tag: `v${version}` };
}

if (process.argv[1] && import.meta.url.endsWith(basename(process.argv[1]))) {
  try {
    if (process.argv.length !== 3) {
      throw new Error("Usage: node scripts/release-version.mjs <semver>");
    }
    process.stdout.write(`${normalizeReleaseTag(process.argv[2]).tag}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
