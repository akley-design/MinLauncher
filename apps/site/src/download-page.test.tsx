// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DownloadPage } from "./site";
import { getReleaseClock, getWindowsRelease } from "./downloads";

vi.mock("./downloads", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./downloads")>();
  return {
    ...actual,
    getReleaseClock: vi.fn(),
    getWindowsRelease: vi.fn(),
  };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("download page", () => {
  it("shows the single unified 0.2 beta installer", async () => {
    vi.mocked(getWindowsRelease).mockResolvedValue({
      url: "https://github.com/akley-design/MinLauncher/releases/download/v0.2.0-beta/setup.exe",
      version: "0.2-beta",
      beta: true,
    });
    vi.mocked(getReleaseClock).mockResolvedValue({
      now: Date.now(),
      releaseAt: Date.now() - 1,
    });

    const { container } = render(<DownloadPage />);

    expect(await screen.findByText("0.2-beta")).toBeTruthy();
    expect(
      screen.queryByText(/0\.1\.1-beta|0\.1\.2\.0-alpha\.beta/),
    ).toBeNull();
    expect(container.querySelectorAll(".pkg-tab")).toHaveLength(2);
    expect(
      screen.getByRole("button", { name: /Скачать бета-версию/ }),
    ).toBeTruthy();
  });
});
