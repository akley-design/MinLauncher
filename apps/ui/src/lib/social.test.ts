import { describe, expect, it } from "vitest";

import { isSocialPresenceFresh, PRESENCE_STALE_AFTER_MS, type SocialPresence } from "./social";

const presence: SocialPresence = {
  user_id: "player",
  instance_id: "instance",
  instance_name: "Survival",
  game_version: "1.21.1",
  updated_at: "2026-10-30T12:00:00.000Z",
};

describe("статус присутствия", () => {
  it("считает свежий heartbeat активной игрой", () => {
    const updatedAt = Date.parse(presence.updated_at);
    expect(isSocialPresenceFresh(presence, updatedAt + PRESENCE_STALE_AFTER_MS - 1)).toBe(true);
  });

  it("считает статус устаревшим после потери heartbeat", () => {
    const updatedAt = Date.parse(presence.updated_at);
    expect(isSocialPresenceFresh(presence, updatedAt + PRESENCE_STALE_AFTER_MS)).toBe(false);
  });

  it("не показывает присутствие с некорректной датой", () => {
    expect(isSocialPresenceFresh({ ...presence, updated_at: "invalid" })).toBe(false);
  });
});
