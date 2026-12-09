import { describe, expect, it } from "vitest";

import type { BenchmarkRun } from "../ipc/types";
import { summarizeBenchmarkCampaign } from "./benchmark-campaign";

function run(pair: number, profile: "default" | "measured", fps: number): BenchmarkRun {
  return {
    id: `${pair}-${profile}`,
    instance_id: "instance",
    game_version: "1.21.1",
    scene: "world / fixed camera",
    loader: "fabric",
    java_version: "21",
    resolution_width: 1280,
    resolution_height: 720,
    graphics_profile: "original",
    mods_fingerprint: "mods",
    options_fingerprint: "options",
    compatibility_key: "compatibility",
    flags_profile: profile,
    comparison_key: "comparison",
    campaign_id: "campaign",
    campaign_pair_index: pair,
    is_valid: true,
    invalid_reason: null,
    average_fps: fps,
    one_percent_low_fps: fps / 2,
    peak_rss_mib: 3000,
    peak_heap_mib: 2000,
    startup_ms: 10000,
    frames: fps * 30,
    hardware_json: "{}",
    created_at: "2026-11-09T12:00:00Z",
  };
}

describe("summarizeBenchmarkCampaign", () => {
  it("waits for 30 complete accepted pairs and reports median paired gains", () => {
    const runs = Array.from({ length: 30 }, (_, pair) => [
      run(pair, "default", 100),
      run(pair, "measured", 110),
    ]).flat();

    const report = summarizeBenchmarkCampaign(runs);

    expect(report).not.toBeNull();
    expect(report?.pairCount).toBe(30);
    expect(report?.default.averageFps).toBe(100);
    expect(report?.measured.averageFps).toBe(110);
    expect(report?.medianAverageFpsGainPercent).toBeCloseTo(10);
    expect(report?.medianOnePercentLowGainPercent).toBeCloseTo(10);
  });

  it("does not include excluded attempts in a campaign report", () => {
    const runs = Array.from({ length: 30 }, (_, pair) => [
      run(pair, "default", 100),
      run(pair, "measured", 110),
    ]).flat();
    runs[0]!.is_valid = false;

    expect(summarizeBenchmarkCampaign(runs)).toBeNull();
  });
});
