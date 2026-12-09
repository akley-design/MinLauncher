/**
 * The screen the launcher opens on.
 *
 * The screen answers one question — "what do I play, and how do I start
 * it" — and the answer has to be the version the player picked, not the
 * one the launcher would have chosen on its own. These tests hold that
 * line: the list of the installed versions is a list, and the button
 * starts the version that is picked in it.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  AccountList,
  HomeBootstrap,
  Instance,
  InstanceList,
  InstallResult,
  LaunchResult,
  VersionList,
} from "../ipc/types";
import { useGameStore } from "../stores/game";
import { HomeRoute } from "./home";

// The backend is replaced by a mock, so that the test does not need a
// running desktop application.
const listVersions = vi.fn<() => Promise<VersionList>>();
const homeBootstrap = vi.fn<() => Promise<HomeBootstrap>>();
const listAccounts = vi.fn<() => Promise<AccountList>>();
const listInstances = vi.fn<() => Promise<InstanceList>>();
const launchGame =
  vi.fn<(options: { version_id: string; instance_id?: string }) => Promise<LaunchResult>>();
const installVersion = vi.fn<(options: { version_id: string }) => Promise<InstallResult>>();

vi.mock("../ipc/client", async () => {
  const actual = await vi.importActual<typeof import("../ipc/client")>("../ipc/client");
  return {
    ...actual,
    listVersions: () => listVersions(),
    homeBootstrap: () => homeBootstrap(),
    listAccounts: () => listAccounts(),
    listInstances: () => listInstances(),
    launchGame: (options: { version_id: string; instance_id?: string }) => launchGame(options),
    installVersion: (options: { version_id: string }) => installVersion(options),
  };
});

/** The list of the versions, with two of them installed. */
function versions(): VersionList {
  return {
    versions: [
      { id: "26.3", kind: "release", installed: true, java_major: 25 },
      { id: "1.12.2", kind: "release", installed: true, java_major: 8 },
      { id: "26.4-snapshot-5", kind: "snapshot", installed: false },
    ],
    latest_release: "26.3",
    latest_snapshot: "26.4-snapshot-5",
    installed_count: 2,
  };
}

/** One account, and it is the selected one. */
function accounts(): AccountList {
  return {
    accounts: [
      {
        id: "acc-1",
        uuid: "1234",
        username: "Steve",
        kind: "offline",
        uuid_prefix: "1234",
        selected: true,
        created_at: "2026-10-20T10:00:00Z",
      },
    ],
    selected_id: "acc-1",
    nickname_claims: [],
  };
}

/** The screen, with a fresh query cache around it. */
function renderScreen() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });

  return render(
    <QueryClientProvider client={client}>
      <HomeRoute />
    </QueryClientProvider>,
  );
}

describe("the screen of the launch", () => {
  beforeEach(() => {
    listVersions.mockReset();
    homeBootstrap.mockReset();
    listAccounts.mockReset();
    listInstances.mockReset();
    launchGame.mockReset();
    installVersion.mockReset();
    listVersions.mockResolvedValue(versions());
    homeBootstrap.mockResolvedValue({
      versions: versions(),
      selected_account: accounts().accounts[0]!,
    });
    listAccounts.mockResolvedValue(accounts());
    listInstances.mockResolvedValue({ instances: [] } as InstanceList);
    installVersion.mockResolvedValue({
      version_id: "26.3",
      files: 10,
      bytes: 10,
      elapsed_ms: 10,
    });
    // The backend answers with the version it was asked for, the way
    // the real one does.
    launchGame.mockImplementation(async (options) => ({
      game: { pid: 1, version_id: options.version_id, command: "java", started_at: 0 },
      prepare_ms: 700,
    }));
    // The store is shared by the whole tab, so it has to be emptied
    // between the tests.
    useGameStore.setState({ launches: [] });
  });

  it("offers every installed version and starts the one that is picked", async () => {
    renderScreen();

    const picker = await screen.findByLabelText("Версия");
    expect(picker).toHaveValue("26.3");

    await userEvent.selectOptions(picker, "1.12.2");
    expect(picker).toHaveValue("1.12.2");

    await userEvent.click(screen.getByRole("button", { name: "Играть" }));

    await waitFor(() => expect(launchGame).toHaveBeenCalledTimes(1));
    expect(launchGame.mock.calls[0]?.[0]).toEqual({ version_id: "1.12.2" });
  });

  it("switches between the three scenes shared with the website", async () => {
    renderScreen();

    const island = await screen.findByRole("button", { name: "Остров" });
    const cave = screen.getByRole("button", { name: "Пещера" });
    const portal = screen.getByRole("button", { name: "Портал" });
    expect(island).toHaveAttribute("aria-pressed", "true");
    expect(cave).toHaveAttribute("aria-pressed", "false");
    expect(portal).toHaveAttribute("aria-pressed", "false");

    await userEvent.click(cave);
    expect(cave).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Глубины мира")).toBeInTheDocument();
  });

  it("shows the compact world-atlas progress beside the shared scene", async () => {
    renderScreen();

    const progress = await screen.findByLabelText("Прогресс Атласа миров");
    expect(progress).toHaveClass("activity-progress--compact");
    expect(progress).toHaveAttribute("data-state", "unavailable");
  });

  it("enables the selected account's launch while the account list loads", async () => {
    let finishAccounts!: (value: AccountList) => void;
    listAccounts.mockReturnValue(
      new Promise((resolve) => {
        finishAccounts = resolve;
      }),
    );

    renderScreen();

    const play = await screen.findByRole("button", { name: "Играть" });
    expect(play).toBeEnabled();

    finishAccounts(accounts());
    await waitFor(() => expect(screen.getByText("Steve")).toBeInTheDocument());
  });

  it("does not offer a version that is not installed", async () => {
    renderScreen();

    const picker = await screen.findByLabelText("Версия");
    const options = Array.from(picker.querySelectorAll("option")).map((option) => option.value);

    expect(options).toEqual(["26.3", "1.12.2"]);
  });

  it("keeps a large installed-version library searchable without mounting every option", async () => {
    const installedVersions = Array.from({ length: 920 }, (_, index) => ({
      id: `old-${index}`,
      kind: "release" as const,
      installed: true,
      java_major: 8,
    }));
    installedVersions[919] = {
      id: "1.0.0",
      kind: "release",
      installed: true,
      java_major: 8,
    };
    homeBootstrap.mockResolvedValue({
      versions: {
        versions: installedVersions,
        latest_release: "old-0",
        latest_snapshot: "old-0",
        installed_count: installedVersions.length,
      },
      selected_account: accounts().accounts[0]!,
    });

    renderScreen();

    const picker = await screen.findByLabelText("Версия");
    expect(picker.querySelectorAll("option")).toHaveLength(80);

    await userEvent.type(screen.getByLabelText("Поиск установленной версии"), "1.0.0");
    expect(picker.querySelectorAll("option")).toHaveLength(2);
    expect(picker.querySelector('option[value="1.0.0"]')).toBeInTheDocument();

    await userEvent.selectOptions(picker, "1.0.0");
    await userEvent.click(screen.getByRole("button", { name: "Играть" }));

    await waitFor(() => expect(launchGame).toHaveBeenCalledTimes(1));
    expect(launchGame.mock.calls[0]?.[0]).toEqual({ version_id: "1.0.0" });
  });

  it("starts the selected isolated instance", async () => {
    const instance: Instance = {
      id: "forge-1201",
      version_id: "1.20.1-forge-47.4.20",
      name: "Forge 1.20.1 · MinLauncher",
      game_dir: "C:/MinLauncher/instances/forge-1201",
      java_path: null,
      jvm_args: null,
      created_at: "2026-10-22T10:00:00Z",
    };
    listInstances.mockResolvedValue({ instances: [instance] });

    renderScreen();
    const picker = await screen.findByLabelText("Версия");
    // Instances are loaded after the home screen is ready.
    await waitFor(() => expect(picker).toHaveValue("instance:forge-1201"));
    await userEvent.click(screen.getByRole("button", { name: "Играть" }));

    await waitFor(() => expect(launchGame).toHaveBeenCalledTimes(1));
    expect(launchGame.mock.calls[0]?.[0]).toEqual({
      version_id: "1.20.1-forge-47.4.20",
      instance_id: "forge-1201",
    });
  });

  it("offers to install a version when none is installed", async () => {
    homeBootstrap.mockResolvedValue({
      versions: {
        versions: [{ id: "26.3", kind: "release", installed: false, java_major: 25 }],
        latest_release: "26.3",
        latest_snapshot: "26.3",
        installed_count: 0,
      },
      selected_account: accounts().accounts[0]!,
    });
    renderScreen();

    // Nothing is installed, and the player must not have to hunt for
    // the screen that installs one.
    const button = await screen.findByRole("button", { name: "Установить 26.3" });
    await userEvent.click(button);

    await waitFor(() => expect(installVersion).toHaveBeenCalledTimes(1));
    expect(installVersion.mock.calls[0]?.[0]).toEqual({ version_id: "26.3" });
  });

  it("keeps the preparation of the launch when the screen comes back", async () => {
    const { unmount } = renderScreen();
    await screen.findByLabelText("Версия");

    await userEvent.click(screen.getByRole("button", { name: "Играть" }));
    await waitFor(() => expect(launchGame).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("Подготовка 26.3 заняла 700 мс")).toBeInTheDocument();

    // The player goes to another screen and comes back: the number of
    // the preparation is still there.
    unmount();
    renderScreen();

    expect(await screen.findByText("Подготовка 26.3 заняла 700 мс")).toBeInTheDocument();
  });
});
