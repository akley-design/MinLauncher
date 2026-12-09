#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { basename } from "node:path";

/** Check required signing inputs and release notes before the expensive build. */
export function validateReleaseInputs({ privateKey, releaseNotes }) {
  if (typeof privateKey !== "string" || privateKey.trim() === "") {
    throw new Error("TAURI_SIGNING_PRIVATE_KEY is required.");
  }
  if (typeof releaseNotes !== "string" || releaseNotes.trim() === "") {
    throw new Error("Release notes are missing or empty.");
  }
  return true;
}

if (process.argv[1] && import.meta.url.endsWith(basename(process.argv[1]))) {
  try {
    if (process.argv.length !== 3) {
      throw new Error(
        "Usage: node scripts/release-preflight.mjs <release-notes-file>",
      );
    }
    const releaseNotes = readFileSync(process.argv[2], "utf8");
    validateReleaseInputs({
      privateKey: process.env.TAURI_SIGNING_PRIVATE_KEY,
      releaseNotes,
    });
    process.stdout.write("Release signing key and notes are present.\n");
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
