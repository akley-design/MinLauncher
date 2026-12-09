import type { BenchmarkRun } from "../ipc/types";

/** The campaign alternates which profile starts each adjacent A/B pair. */
export function campaignProfileForStep(step: number): "default" | "measured" | null {
  if (!Number.isInteger(step) || step < 0 || step >= 60) return null;
  return ["default", "measured", "measured", "default"][step % 4] as "default" | "measured";
}

export interface CampaignProfileMetrics {
  averageFps: number;
  onePercentLowFps: number;
  peakRssMib: number;
  peakHeapMib: number;
  startupMs: number;
}

export interface BenchmarkCampaignReport {
  pairCount: number;
  default: CampaignProfileMetrics;
  measured: CampaignProfileMetrics;
  medianAverageFpsGainPercent: number;
  medianOnePercentLowGainPercent: number;
}

/** Summarize only a complete set of 30 accepted, matching A/B pairs. */
export function summarizeBenchmarkCampaign(
  runs: readonly BenchmarkRun[],
): BenchmarkCampaignReport | null {
  const accepted = runs.filter((run) => run.is_valid && run.campaign_pair_index !== null);
  const slots = new Map<number, { default?: BenchmarkRun; measured?: BenchmarkRun }>();
  for (const run of accepted) {
    const index = run.campaign_pair_index;
    if (index === null || index < 0 || index >= 30) continue;
    const slot = slots.get(index) ?? {};
    if (run.flags_profile === "default" && !slot.default) slot.default = run;
    if (run.flags_profile === "measured" && !slot.measured) slot.measured = run;
    slots.set(index, slot);
  }

  const pairs = Array.from({ length: 30 }, (_, index) => slots.get(index)).filter(
    (pair): pair is { default: BenchmarkRun; measured: BenchmarkRun } =>
      pair !== undefined && pair.default !== undefined && pair.measured !== undefined,
  );
  if (pairs.length !== 30) return null;

  const metrics = (profile: "default" | "measured"): CampaignProfileMetrics => {
    const values = pairs.map((pair) => pair[profile]);
    return {
      averageFps: mean(values.map((run) => run.average_fps)),
      onePercentLowFps: mean(values.map((run) => run.one_percent_low_fps)),
      peakRssMib: mean(values.map((run) => run.peak_rss_mib)),
      peakHeapMib: mean(values.map((run) => run.peak_heap_mib)),
      startupMs: mean(values.map((run) => run.startup_ms)),
    };
  };

  return {
    pairCount: pairs.length,
    default: metrics("default"),
    measured: metrics("measured"),
    medianAverageFpsGainPercent: median(
      pairs.map(({ default: baseline, measured }) =>
        percentChange(baseline.average_fps, measured.average_fps),
      ),
    ),
    medianOnePercentLowGainPercent: median(
      pairs.map(({ default: baseline, measured }) =>
        percentChange(baseline.one_percent_low_fps, measured.one_percent_low_fps),
      ),
    ),
  };
}

function mean(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
}

function percentChange(baseline: number, measured: number): number {
  return ((measured - baseline) / baseline) * 100;
}
