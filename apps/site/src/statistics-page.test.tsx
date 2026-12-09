// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StatisticsPage } from "./site";

function makeStats(values: number[]) {
  const today = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
  return {
    days: Array.from({ length: 30 }, (_, index) => {
      const date = new Date(today);
      date.setUTCDate(date.getUTCDate() - (29 - index));
      return {
        date: date.toISOString().slice(0, 10),
        unique_installs: values[index] ?? 0,
      };
    }),
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("public statistics page", () => {
  it("shows an empty state when there has not been an opted-in launch", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "public-anon-key");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ ...makeStats([]), has_data: false }),
      }),
    );

    render(<StatisticsPage />);

    expect(await screen.findByText("Пока нет данных")).toBeTruthy();
    expect(
      screen.getByText(/График появится, когда игроки разрешат/),
    ).toBeTruthy();
  });

  it("renders the 30-day chart and exposes exact values to keyboard focus", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "public-anon-key");
    const data = makeStats(
      Array.from({ length: 30 }, (_, index) => (index === 10 ? 7 : 0)),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ ...data, has_data: true }),
      }),
    );

    const { container } = render(<StatisticsPage />);

    await waitFor(() =>
      expect(
        screen.getByRole("group", { name: /Количество уникальных установок/ }),
      ).toBeTruthy(),
    );
    expect(container.querySelectorAll(".statistics-chart__hit")).toHaveLength(
      30,
    );
    expect(
      container.querySelector(".statistics-summary")?.textContent,
    ).toContain("7");
    const bar = container.querySelectorAll<SVGRectElement>(
      ".statistics-chart__hit",
    )[10]!;
    bar.focus();
    expect(await screen.findByText("7 уникальных установок")).toBeTruthy();
  });

  it("shows a retry action when the statistics endpoint is unavailable", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "public-anon-key");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));

    render(<StatisticsPage />);

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Не удалось загрузить статистику",
    );
    expect(screen.getByRole("button", { name: "Повторить" })).toBeTruthy();
  });
});
