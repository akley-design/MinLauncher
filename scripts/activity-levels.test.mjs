import assert from "node:assert/strict";
import test from "node:test";

import {
  ACTIVITY_CURVE_VERSION,
  ACTIVITY_CURVES,
  getActivityProgress,
} from "../supabase/functions/_shared/activity-levels.mjs";

const curve = ACTIVITY_CURVES[ACTIVITY_CURVE_VERSION];

test("activity curve has 50 unique, increasing reward thresholds", () => {
  assert.equal(curve.length, 50);
  assert.equal(new Set(curve.map((entry) => entry.rewardId)).size, 50);
  assert.equal(new Set(curve.map((entry) => entry.rewardLabel)).size, 50);
  assert.ok(curve.every((entry, index) => entry.level === index + 1));
  assert.ok(
    curve.every(
      (entry, index) =>
        index === 0 || entry.stepSeconds > curve[index - 1].stepSeconds,
    ),
  );
  assert.ok(
    curve.slice(10).every((entry) => entry.stepSeconds >= 24 * 60 * 60),
  );
});

test("curve preserves the requested first, tenth, eleventh, and fiftieth thresholds", () => {
  assert.equal(curve[0].totalSeconds, 20 * 60);
  assert.equal(curve[9].totalSeconds, (31 * 60 + 5) * 60);
  assert.equal(curve[10].stepSeconds, 24 * 60 * 60);
  assert.equal(curve[49].stepSeconds, (43 * 60 + 30) * 60);
  assert.equal(curve[49].totalSeconds, (1381 * 60 + 5) * 60);
});

test("progress changes level exactly at the server-time threshold", () => {
  assert.equal(getActivityProgress(0).level, 0);
  assert.equal(getActivityProgress(curve[0].totalSeconds - 1).level, 0);
  assert.equal(getActivityProgress(curve[0].totalSeconds).level, 1);
  assert.equal(getActivityProgress(curve[9].totalSeconds).level, 10);
  assert.equal(getActivityProgress(curve[49].totalSeconds).level, 50);
  assert.equal(getActivityProgress(curve[49].totalSeconds + 1000).level, 50);
});

test("progress exposes only unlocked reward IDs and the next threshold", () => {
  const seconds = curve[3].totalSeconds + 7;
  const progress = getActivityProgress(seconds);

  assert.equal(progress.level, 4);
  assert.deepEqual(
    progress.unlockedRewardIds,
    curve.slice(0, 4).map((entry) => entry.rewardId),
  );
  assert.equal(progress.nextLevel, 5);
  assert.equal(progress.secondsIntoLevel, 7);
  assert.equal(progress.secondsRemaining, curve[4].totalSeconds - seconds);
});

test("progress rejects invalid totals and unknown curve versions", () => {
  for (const value of [
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    assert.throws(() => getActivityProgress(value), RangeError);
  }
  assert.throws(
    () => getActivityProgress(0, 2),
    /Unknown activity curve version/,
  );
});
