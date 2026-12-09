import { describe, expect, it } from "vitest";
import { formatUtcDay, normalizeGameStats } from "./statistics";

describe("public player statistics", () => {
  it("accepts a complete aggregate row and derives whether data exists", () => {
    const days = Array.from({ length: 30 }, (_, index) => ({
      date: `2026-10-${String(index + 1).padStart(2, "0")}`,
      unique_installs: index === 29 ? 4 : 0,
    }));
    expect(normalizeGameStats({ days, has_data: false }).has_data).toBe(true);
  });

  it("rejects incomplete or unsafe aggregate data", () => {
    expect(() => normalizeGameStats({ days: [] })).toThrow("неполный ряд");
    expect(() =>
      normalizeGameStats({
        days: Array.from({ length: 30 }, () => ({
          date: "2026-01-01",
          unique_installs: -1,
        })),
      }),
    ).toThrow("неполный ряд");
  });

  it("formats a UTC calendar date consistently", () => {
    expect(formatUtcDay("2026-10-29")).toMatch(/29/);
  });
});
