// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { reportGameLaunch, shouldReportGameLaunch } from "./usage-analytics";

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("anonymous player activity reporting", () => {
  it("requires an explicit opt-in in the desktop launcher", () => {
    expect(shouldReportGameLaunch(null, true)).toBe(false);
    expect(shouldReportGameLaunch(false, true)).toBe(false);
    expect(shouldReportGameLaunch(true, false)).toBe(false);
    expect(shouldReportGameLaunch(true, true)).toBe(true);
  });

  it("sends only a random installation id to the public function", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "public-anon-key");
    const fetch = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetch);

    await reportGameLaunch();

    const [url, request] = fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://example.supabase.co/functions/v1/minlauncher-game-launch");
    expect(request.method).toBe("POST");
    expect(request.headers).toEqual({
      apikey: "public-anon-key",
      "Content-Type": "application/json",
    });
    expect(JSON.parse(String(request.body))).toEqual({ installation_id: expect.any(String) });
    expect(request.headers).not.toHaveProperty("Authorization");
  });

  it("reuses the anonymous installation id and reports endpoint errors", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", "https://example.supabase.co/");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "public-anon-key");
    const fetch = vi.fn().mockResolvedValue({ ok: false, status: 503 });
    vi.stubGlobal("fetch", fetch);

    await expect(reportGameLaunch()).rejects.toThrow("HTTP 503");
    const firstId = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)).installation_id;
    await expect(reportGameLaunch()).rejects.toThrow("HTTP 503");
    const secondId = JSON.parse(String(fetch.mock.calls[1]?.[1]?.body)).installation_id;
    expect(secondId).toBe(firstId);
    expect(localStorage.getItem("minlauncher:anonymous-install-id")).toBe(firstId);
  });
});
