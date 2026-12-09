/**
 * Compare two measurement series by the rules of docs/PROTOCOL.md.
 *
 * A series is comparable only with at least 30 samples and an
 * interquartile spread of at most 5% of its median. Smaller series are
 * useful as a direction, but never as a verdict.
 */

export const MIN_SAMPLES = 30;
export const MAX_SPREAD_PERCENT = 5;

function quantile(sorted, fraction) {
  if (sorted.length === 0) return Number.NaN;
  const index = (sorted.length - 1) * fraction;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (index - lower);
}

export function summarize(samples) {
  const sorted = [...samples].sort((left, right) => left - right);
  const median = quantile(sorted, 0.5);
  const p25 = quantile(sorted, 0.25);
  const p75 = quantile(sorted, 0.75);
  const spreadPercent = Number.isFinite(median) && median > 0 ? ((p75 - p25) / median) * 100 : Number.POSITIVE_INFINITY;
  return {
    samples: sorted.length,
    median,
    p25,
    p75,
    spreadPercent,
    stable: sorted.length >= MIN_SAMPLES && spreadPercent <= MAX_SPREAD_PERCENT,
  };
}

/**
 * Compare a baseline and a candidate where smaller is better.
 * `speedup` is baseline median divided by candidate median.
 */
export function compareSeries(baselineSamples, candidateSamples, targetFactor = 1) {
  const baseline = summarize(baselineSamples);
  const candidate = summarize(candidateSamples);
  const speedup = candidate.median > 0 ? baseline.median / candidate.median : Number.NaN;
  const comparable = baseline.stable && candidate.stable;
  return {
    baseline,
    candidate,
    speedup,
    targetFactor,
    verdict: !comparable ? "n/a" : speedup >= targetFactor ? "met" : "missed",
  };
}

async function main() {
  const [baselinePath, candidatePath, metric = "launcher_warm_page_ready", target = "1"] =
    process.argv.slice(2);
  if (!baselinePath || !candidatePath) {
    console.error("usage: node compare-ui-series.mjs <baseline.json> <candidate.json> [metric] [targetFactor]");
    process.exitCode = 2;
    return;
  }

  const read = async (path) => JSON.parse(await (await import("node:fs/promises")).readFile(path, "utf8"));
  const [baselineFile, candidateFile] = await Promise.all([read(baselinePath), read(candidatePath)]);
  const samples = (file) => file.samples?.[metric];
  if (!Array.isArray(samples(baselineFile)) || !Array.isArray(samples(candidateFile))) {
    console.error(`metric ${metric} is missing from one of the files`);
    process.exitCode = 2;
    return;
  }

  const result = compareSeries(samples(baselineFile), samples(candidateFile), Number(target));
  console.log(JSON.stringify(result, null, 2));
  if (result.verdict === "missed") process.exitCode = 1;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replaceAll("\\", "/").split("/").pop())) {
  await main();
}
