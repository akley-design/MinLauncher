import type { InstanceSnapshot } from "../ipc/types";

const MAX_SNAPSHOT_AGE_MS = 30 * 60 * 1000;

/** Choose the newest pre-launch snapshot that is recent enough to plausibly explain a bad update. */
export function recentSnapshotForFailedLaunch(
  snapshots: InstanceSnapshot[],
  startedAt: number,
): InstanceSnapshot | undefined {
  return snapshots
    .filter((snapshot) => {
      const createdAt = Date.parse(snapshot.created_at);
      return (
        Number.isFinite(createdAt) &&
        createdAt <= startedAt &&
        startedAt - createdAt <= MAX_SNAPSHOT_AGE_MS
      );
    })
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
}
