import { describe, expect, it } from "vitest";

import { recentSnapshotForFailedLaunch } from "./mod-recovery";
import type { InstanceSnapshot } from "../ipc/types";

const startedAt = Date.parse("2026-11-06T12:00:00.000Z");
const snapshot = (id: string, createdAt: string): InstanceSnapshot => ({
  id,
  instance_id: "instance-a",
  created_at: createdAt,
  files: 2,
  size_bytes: 100,
});

describe("recentSnapshotForFailedLaunch", () => {
  it("chooses the newest snapshot from the 30 minutes before launch", () => {
    const result = recentSnapshotForFailedLaunch(
      [
        snapshot("old", "2026-11-06T11:00:00.000Z"),
        snapshot("newest", "2026-11-06T11:58:00.000Z"),
        snapshot("older", "2026-11-06T11:50:00.000Z"),
        snapshot("after", "2026-11-06T12:01:00.000Z"),
      ],
      startedAt,
    );
    expect(result?.id).toBe("newest");
  });

  it("does not offer a snapshot older than 30 minutes", () => {
    expect(
      recentSnapshotForFailedLaunch([snapshot("old", "2026-11-06T11:29:59.999Z")], startedAt),
    ).toBeUndefined();
  });
});
