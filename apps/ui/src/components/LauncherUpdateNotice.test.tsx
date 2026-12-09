import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { UpdateDownloadProgress, UpdateView } from "../ipc/types";
import { useGameStore } from "../stores/game";
import { LauncherUpdateNotice } from "./LauncherUpdateNotice";

const checkForUpdate = vi.fn<() => Promise<UpdateView>>();
const downloadUpdate = vi.fn<(rawJson: unknown) => Promise<{ version: string }>>();
const installUpdate = vi.fn<() => Promise<void>>();
const onUpdateDownloadEvent =
  vi.fn<(handler: (event: UpdateDownloadProgress) => void) => Promise<() => void>>();

vi.mock("../ipc/client", async () => {
  const actual = await vi.importActual<typeof import("../ipc/client")>("../ipc/client");
  return {
    ...actual,
    checkForUpdate: () => checkForUpdate(),
    downloadUpdate: (rawJson: unknown) => downloadUpdate(rawJson),
    installUpdate: () => installUpdate(),
  };
});

vi.mock("../ipc/events", () => ({
  onUpdateDownloadEvent: (handler: (event: UpdateDownloadProgress) => void) =>
    onUpdateDownloadEvent(handler),
}));

function answer(available: boolean): UpdateView {
  return {
    configured: true,
    available,
    current_version: "0.1.0",
    version: available ? "0.2.0" : null,
    notes: available ? "Исправления и улучшения" : null,
    raw_json: available ? { version: "0.2.0", signature: "signed" } : null,
  };
}

function renderNotice() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <LauncherUpdateNotice />
    </QueryClientProvider>,
  );
}

describe("launcher update notice", () => {
  beforeEach(() => {
    checkForUpdate.mockReset();
    downloadUpdate.mockReset();
    installUpdate.mockReset();
    onUpdateDownloadEvent.mockReset();
    downloadUpdate.mockResolvedValue({ version: "0.2.0" });
    installUpdate.mockResolvedValue(undefined);
    onUpdateDownloadEvent.mockResolvedValue(() => undefined);
    useGameStore.setState({ running: null });
  });

  it("downloads a signed update in the background after finding it", async () => {
    checkForUpdate.mockResolvedValue(answer(true));

    renderNotice();

    await waitFor(() => expect(downloadUpdate).toHaveBeenCalledWith(answer(true).raw_json));
    expect(installUpdate).not.toHaveBeenCalled();
  });

  it("checks for updates on mount and offers installation when one is available", async () => {
    checkForUpdate.mockResolvedValue(answer(true));

    renderNotice();

    expect(await screen.findByText("Обновление MinLauncher 0.2.0")).toBeInTheDocument();
    expect(checkForUpdate).toHaveBeenCalledTimes(1);
    expect(
      await screen.findByText("Подписанное обновление 0.2.0 загружено и готово к установке."),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Обновить" }));

    await waitFor(() => expect(installUpdate).toHaveBeenCalledWith());
  });

  it("shows transfer progress before the update is ready", async () => {
    checkForUpdate.mockResolvedValue(answer(true));
    let reportProgress: ((event: UpdateDownloadProgress) => void) | undefined;
    let finishDownload: ((result: { version: string }) => void) | undefined;
    onUpdateDownloadEvent.mockImplementation(async (handler) => {
      reportProgress = handler;
      return () => undefined;
    });
    downloadUpdate.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishDownload = resolve;
        }),
    );

    renderNotice();

    await waitFor(() => expect(downloadUpdate).toHaveBeenCalledWith(answer(true).raw_json));
    await waitFor(() => expect(reportProgress).toBeDefined());
    act(() => {
      reportProgress?.({
        version: "0.2.0",
        downloaded_bytes: 512,
        total_bytes: 1024,
        ready: false,
      });
    });
    expect(screen.getByRole("progressbar", { name: "Загрузка обновления" })).toHaveValue(512);
    expect(screen.getByRole("button", { name: "Загрузка…" })).toBeDisabled();

    act(() => finishDownload?.({ version: "0.2.0" }));
  });

  it("does not install the launcher update while Minecraft is running", async () => {
    useGameStore.setState({
      running: {
        pid: 123,
        version_id: "1.21.4",
        command: "java",
        started_at: 1,
      },
    });
    checkForUpdate.mockResolvedValue(answer(true));

    renderNotice();

    expect(
      await screen.findByText("Закройте Minecraft, чтобы установить обновление лаунчера."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Обновить" })).toBeDisabled();
  });

  it("reopens a dismissed update after Minecraft closes", async () => {
    useGameStore.setState({
      running: {
        pid: 123,
        version_id: "1.21.4",
        command: "java",
        started_at: 1,
      },
    });
    checkForUpdate.mockResolvedValue(answer(true));

    renderNotice();

    await screen.findByText("Подписанное обновление 0.2.0 загружено и готово к установке.");
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("open");
    await userEvent.click(screen.getByRole("button", { name: "Позже" }));
    expect(dialog).not.toHaveAttribute("open");

    act(() => useGameStore.setState({ running: null }));
    await waitFor(() => expect(dialog).toHaveAttribute("open"));

    await userEvent.click(screen.getByRole("button", { name: "Позже" }));
    expect(dialog).not.toHaveAttribute("open");
  });

  it("does not show a notice when the launcher is up to date", async () => {
    checkForUpdate.mockResolvedValue(answer(false));

    renderNotice();

    await waitFor(() => expect(checkForUpdate).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
