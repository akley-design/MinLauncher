// The installed-size gate.
//
// The installed application must stay within the budget below. For the
// Tauri installers the installed payload is the application binary
// itself (the bundle ships no extra resources and WebView2 is a system
// component), so the gate measures the release exe. A payload zip from
// the custom Setup is measured by its uncompressed entry sizes ? what
// installation actually writes to disk.
//
// Usage: node scripts/check-size.mjs <file-or-dir>... [--limit-mb N]

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_LIMIT_BYTES = 50 * 1024 * 1024;

/** Sum the file sizes under a path (a file counts itself). */
export function diskSize(path) {
  const stat = statSync(path);
  if (!stat.isDirectory()) return stat.size;
  let total = 0;
  for (const entry of readdirSync(path)) {
    total += diskSize(join(path, entry));
  }
  return total;
}

/** Parse a zip central directory and return its entries. */
export function zipEntries(buffer) {
  let eocd = -1;
  for (let i = buffer.length - 22; i >= 0 && i >= buffer.length - 22 - 65536; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("not a zip file: end of central directory not found");
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const entries = [];
  for (let n = 0; n < count; n++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error("not a zip file: bad central directory entry");
    }
    let uncompressed = buffer.readUInt32LE(offset + 24);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    if (uncompressed === 0xffffffff) {
      let extra = offset + 46 + nameLen;
      const extraEnd = extra + extraLen;
      while (extra + 4 <= extraEnd) {
        const tag = buffer.readUInt16LE(extra);
        const size = buffer.readUInt16LE(extra + 2);
        if (tag === 0x0001) {
          let cursor = extra + 4;
          if (buffer.readUInt32LE(offset + 20) === 0xffffffff) cursor += 8;
          uncompressed = Number(buffer.readBigUInt64LE(cursor));
          break;
        }
        extra += 4 + size;
      }
    }
    const name = buffer.toString("utf8", offset + 46, offset + 46 + nameLen);
    entries.push({ name, size: uncompressed });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** The installed size of the given paths: files and dirs by disk size,
 *  zip files by their uncompressed entry sizes. */
export function installedSize(paths) {
  const breakdown = [];
  let total = 0;
  for (const path of paths) {
    if (path.toLowerCase().endsWith(".zip")) {
      for (const entry of zipEntries(readFileSync(path))) {
        breakdown.push({ name: `${path}!/${entry.name}`, bytes: entry.size });
        total += entry.size;
      }
    } else {
      const bytes = diskSize(path);
      breakdown.push({ name: path, bytes });
      total += bytes;
    }
  }
  breakdown.sort((a, b) => b.bytes - a.bytes);
  return { total, breakdown };
}

export function checkInstalledSize(paths, limitBytes = DEFAULT_LIMIT_BYTES) {
  const { total, breakdown } = installedSize(paths);
  return { total, breakdown, ok: total <= limitBytes, limitBytes };
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  let limitBytes = DEFAULT_LIMIT_BYTES;
  const paths = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--limit-mb") {
      limitBytes = Math.round(Number(args[++i]) * 1024 * 1024);
    } else {
      paths.push(args[i]);
    }
  }
  if (paths.length === 0) {
    console.error("usage: node scripts/check-size.mjs <file-or-dir>... [--limit-mb N]");
    process.exit(2);
  }
  const { total, breakdown, ok } = checkInstalledSize(paths, limitBytes);
  for (const entry of breakdown.slice(0, 10)) {
    console.log(`${(entry.bytes / 1024 / 1024).toFixed(2)} MiB  ${entry.name}`);
  }
  const totalMiB = (total / 1024 / 1024).toFixed(2);
  const limitMiB = (limitBytes / 1024 / 1024).toFixed(2);
  if (!ok) {
    console.error(`installed size ${totalMiB} MiB exceeds the ${limitMiB} MiB budget`);
    process.exit(1);
  }
  console.log(`installed size ${totalMiB} MiB within the ${limitMiB} MiB budget`);
}
