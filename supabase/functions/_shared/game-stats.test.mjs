import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import test from "node:test";

globalThis.crypto ??= webcrypto;

import {
  installationDayHash,
  normalizeInstallationId,
  parseLaunchBody,
  recentUtcDates,
  utcDate,
} from "./game-stats.mjs";

test("accepts only UUID v4 installation identifiers", () => {
  const id = "2f1b2be6-6c32-4c42-8f14-01593c4eb345";
  assert.equal(normalizeInstallationId(id.toUpperCase()), id);
  assert.equal(normalizeInstallationId("not-an-id"), null);
  assert.equal(normalizeInstallationId(42), null);
});

test("launch requests contain only the installation identifier", () => {
  const id = "2f1b2be6-6c32-4c42-8f14-01593c4eb345";
  assert.equal(parseLaunchBody({ installation_id: id }), id);
  assert.equal(
    parseLaunchBody({ installation_id: id, nickname: "player" }),
    null,
  );
  assert.equal(parseLaunchBody({ installation_id: id, version: "26.3" }), null);
  assert.equal(parseLaunchBody(null), null);
});

test("uses UTC dates around midnight", () => {
  assert.equal(utcDate(new Date("2026-10-28T23:59:59.000Z")), "2026-10-28");
  assert.equal(utcDate(new Date("2026-10-29T00:00:00.000Z")), "2026-10-29");
});

test("returns 30 ordered UTC dates, including leap-day boundaries", () => {
  const dates = recentUtcDates(new Date("2024-03-01T12:00:00.000Z"));
  assert.equal(dates.length, 30);
  assert.equal(dates[0], "2024-02-01");
  assert.equal(dates.at(-1), "2024-03-01");
  assert.ok(dates.includes("2024-02-29"));
});

test("installation hashes are daily and unlinkable across UTC days", async () => {
  const id = "2f1b2be6-6c32-4c42-8f14-01593c4eb345";
  const first = await installationDayHash(id, new Date("2026-10-29T01:00:00Z"));
  const duplicate = await installationDayHash(
    id,
    new Date("2026-10-29T23:00:00Z"),
  );
  const nextDay = await installationDayHash(
    id,
    new Date("2026-10-30T00:00:00Z"),
  );
  assert.equal(first, duplicate);
  assert.notEqual(first, nextDay);
  assert.equal(first.length, 64);
});
