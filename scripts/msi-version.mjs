#!/usr/bin/env node

import { basename } from "node:path";

const VERSION_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/;
const PRERELEASE_BASE = { alpha: 999, beta: 1999, rc: 2999 };
const MAX_MSI_BUILD = 65535;

/** Map the app SemVer to a Windows Installer numeric ProductVersion. */
export function toMsiVersion(version) {
  const match = VERSION_PATTERN.exec(version);
  if (!match) {
    throw new Error(`Expected a SemVer release version, got: ${version}`);
  }
  const [, majorText, minorText, patchText, prerelease, buildMetadata] = match;
  if (buildMetadata) {
    throw new Error(
      "Build metadata is not supported for MSI version ordering.",
    );
  }

  const [major, minor, patch] = [majorText, minorText, patchText].map(Number);
  if (
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch) ||
    major > 255 ||
    minor > 255 ||
    patch > MAX_MSI_BUILD
  ) {
    throw new Error(`Version components are outside the MSI range: ${version}`);
  }

  let build = MAX_MSI_BUILD;
  if (prerelease) {
    if (/^(0|[1-9]\d*)$/.test(prerelease)) {
      build = Number(prerelease);
      if (build > 998) {
        throw new Error(
          `Numeric prerelease is outside the MSI range: ${version}`,
        );
      }
    } else {
      const named = /^(alpha|beta|rc)(?:\.(0|[1-9]\d*))?$/.exec(prerelease);
      if (!named) {
        throw new Error(`Unsupported MSI prerelease identifier: ${prerelease}`);
      }
      const sequence = named[2] === undefined ? 0 : Number(named[2]);
      if (sequence > 999) {
        throw new Error(
          `Prerelease sequence is outside the MSI range: ${version}`,
        );
      }
      build = PRERELEASE_BASE[named[1]] + sequence;
    }
  }

  return `${major}.${minor}.${patch}.${build}`;
}

if (process.argv[1] && import.meta.url.endsWith(basename(process.argv[1]))) {
  try {
    if (process.argv.length !== 3) {
      throw new Error("Usage: node scripts/msi-version.mjs <semver>");
    }
    process.stdout.write(`${toMsiVersion(process.argv[2])}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
