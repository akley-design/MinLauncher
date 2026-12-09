// Tests of the installed-size gate.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  checkInstalledSize,
  diskSize,
  installedSize,
  zipEntries,
} from "./check-size.mjs";

const MiB = 1024 * 1024;

/** A stored-entry zip whose headers claim the given uncompressed sizes. */
function makeZip(entries) {
  const parts = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const data = Buffer.from(entry.data ?? "");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt32LE(entry.claimed, 18);
    local.writeUInt32LE(entry.claimed, 22);
    local.writeUInt16LE(name.length, 26);
    parts.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt32LE(entry.claimed, 20);
    central.writeUInt32LE(entry.claimed, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([central, name]));
    offset += 30 + name.length + data.length;
  }
  const centralDir = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, centralDir, eocd]);
}

test("zip entries carry their uncompressed sizes", () => {
  const zip = makeZip([
    { name: "minlaucher.exe", claimed: 16 * MiB, data: "x" },
    { name: "readme.txt", claimed: 100, data: "hi" },
  ]);
  assert.deepEqual(zipEntries(zip), [
    { name: "minlaucher.exe", size: 16 * MiB },
    { name: "readme.txt", size: 100 },
  ]);
});

test("the gate rejects a payload over the budget and accepts one under it", () => {
  const dir = mkdtempSync(join(tmpdir(), "minlaucher-size-"));
  try {
    const big = join(dir, "payload.zip");
    writeFileSync(big, makeZip([{ name: "minlaucher.exe", claimed: 51 * MiB, data: "x" }]));
    assert.equal(checkInstalledSize([big]).ok, false);
    const small = join(dir, "small.zip");
    writeFileSync(small, makeZip([{ name: "minlaucher.exe", claimed: 16 * MiB, data: "x" }]));
    const result = checkInstalledSize([small]);
    assert.equal(result.ok, true);
    assert.equal(result.total, 16 * MiB);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("disk size sums files under a directory", () => {
  const dir = mkdtempSync(join(tmpdir(), "minlaucher-size-"));
  try {
    writeFileSync(join(dir, "a.bin"), Buffer.alloc(1000));
    writeFileSync(join(dir, "b.bin"), Buffer.alloc(2000));
    assert.equal(diskSize(dir), 3000);
    assert.equal(installedSize([dir]).total, 3000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the CLI exits nonzero over the budget and zero under it", () => {
  const dir = mkdtempSync(join(tmpdir(), "minlaucher-size-"));
  try {
    const script = fileURLToPath(new URL("./check-size.mjs", import.meta.url));
    const big = join(dir, "payload.zip");
    writeFileSync(big, makeZip([{ name: "minlaucher.exe", claimed: 51 * MiB, data: "x" }]));
    const over = spawnSync(process.execPath, [script, big], { encoding: "utf8" });
    assert.equal(over.status, 1);
    assert.match(over.stderr, /exceeds the 50\.00 MiB budget/);
    const small = join(dir, "small.bin");
    writeFileSync(small, Buffer.alloc(1024));
    const under = spawnSync(process.execPath, [script, small], { encoding: "utf8" });
    assert.equal(under.status, 0);
    assert.match(under.stdout, /within the 50\.00 MiB budget/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
