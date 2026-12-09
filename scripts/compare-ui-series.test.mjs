import assert from "node:assert/strict";
import test from "node:test";

import { compareSeries, summarize } from "./compare-ui-series.mjs";

function series(value, count = 30) {
  return Array.from({ length: count }, (_, index) => value + (index % 2));
}

test("a stable series needs thirty samples and at most five percent spread", () => {
  assert.equal(summarize(series(100, 30)).stable, true);
  assert.equal(summarize(series(100, 10)).stable, false);
  assert.equal(summarize([100, 200, 100, 200]).stable, false);
});

test("the verdict uses medians, not minimums", () => {
  const result = compareSeries(series(100), series(50));
  assert.equal(result.verdict, "met");
  assert.ok(result.speedup > 1.9 && result.speedup < 2.1);
});

test("a noisy series is not judged", () => {
  const result = compareSeries(series(100), [50, 150, 50, 150, 50, 150]);
  assert.equal(result.verdict, "n/a");
});

test("a three-times target is only met by a three-times speedup", () => {
  const constant = (value) => Array.from({ length: 30 }, () => value);
  assert.equal(compareSeries(constant(300), constant(100), 3).verdict, "met");
  assert.equal(compareSeries(constant(299), constant(100), 3).verdict, "missed");
});
