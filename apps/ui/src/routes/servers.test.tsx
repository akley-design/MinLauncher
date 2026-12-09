/**
 * The screen of the servers.
 *
 * The screen asks the servers themselves; these tests replace the
 * backend with a mock and hold the contract: the list comes from the
 * database, the status comes from the ping, and the button starts the
 * version that is picked on the screen.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ReactNode } from "react";

// The screen links to the other screens; the test has no router around
// it, so the link is a plain anchor here.
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => (
    <a href={`#${to}`}>{children}</a>
  ),
}));

import type {
  AccountList,
  InstanceList,
  LaunchResult,
  ServerEntry,
  ServerStatus,
  VersionList,
} from "../ipc/types";
import { useGameStore } from "../stores/game";
import { ServersRoute } from "./servers";

const listServers = vi.fn<() => Promise<ServerEntry[]>>();
const addServer = vi.fn<(name: string, address: string) => Promise<ServerEntry>>();
const removeServer = vi.fn<(id: string) => Promise<void>>();
const setServerFavorite = vi.fn<(id: string, favorite: boolean) => Promise<void>>();
const pingServer = vi.fn<(address: string) => Promise<ServerStatus>>();
const versionSupportsQuickPlay = vi.fn<(versionId: string) => Promise<boolean>>();
const listHomeVersions = vi.fn<() => Promise<VersionList>>();
const listInstances = vi.fn<() => Promise<InstanceList>>();
const listAccounts = vi.fn<() => Promise<AccountList>>();
const launchGame = vi.fn<(options: unknown) => Promise<LaunchResult>>();

vi.mock("../ipc/client", async () => {
  const actual = await vi.importActual<typeof import("../ipc/client")>("../ipc/client");
  return {
    ...actual,
    listServers: () => listServers(),
    addServer: (name: string, address: string) => addServer(name, address),
    removeServer: (id: string) => removeServer(id),
    setServerFavorite: (id: string, favorite: boolean) => setServerFavorite(id, favorite),
    pingServer: (address: string) => pingServer(address),
    versionSupportsQuickPlay: (versionId: string) => versionSupportsQuickPlay(versionId),
    listHomeVersions: () => listHomeVersions(),
    listInstances: () => listInstances(),
    listAccounts: () => listAccounts(),
    launchGame: (options: unknown) => launchGame(options),
  };
});

function server(overrides: Partial<ServerEntry> = {}): ServerEntry {
  return {
    id: "srv-1",
    name: "Hypixel",
    address: "mc.hypixel.net:25565",
    favorite: false,
    created_at: "2026-11-25T00:00:00Z",
    ...overrides,
  };
}

function status(overrides: Partial<ServerStatus> = {}): ServerStatus {
  return {
    host: "mc.hypixel.net",
    port: 25565,
    latency_ms: 42,
    version_name: "1.21.4",
    protocol: 769,
    players_online: 3,
    players_max: 20,
    description: "§aHello",
    favicon: null,
    ...overrides,
  };
}

function versions(): VersionList {
  return {
    versions: [{ id: "1.21.4", kind: "release", installed: true, java_major: 21 }],
    latest_release: "1.21.4",
    latest_snapshot: "1.22-snapshot",
    installed_count: 1,
  };
}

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
        created_at: "2026-11-25T00:00:00Z",
      },
    ],
    selected_id: "acc-1",
    nickname_claims: [],
  };
}

function renderScreen() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ServersRoute />
    </QueryClientProvider>,
  );
}

describe("the screen of the servers", () => {
  beforeEach(() => {
    listServers.mockReset();
    addServer.mockReset();
    removeServer.mockReset();
    setServerFavorite.mockReset();
    pingServer.mockReset();
    versionSupportsQuickPlay.mockReset();
    listHomeVersions.mockReset();
    listInstances.mockReset();
    listAccounts.mockReset();
    launchGame.mockReset();
    useGameStore.setState({ running: null, starting: false, error: null });

    listServers.mockResolvedValue([server()]);
    pingServer.mockResolvedValue(status());
    versionSupportsQuickPlay.mockResolvedValue(true);
    listHomeVersions.mockResolvedValue(versions());
    listInstances.mockResolvedValue({ instances: [] });
    listAccounts.mockResolvedValue(accounts());
    addServer.mockResolvedValue(server({ id: "srv-2", name: "New" }));
    removeServer.mockResolvedValue(undefined);
    setServerFavorite.mockResolvedValue(undefined);
    launchGame.mockResolvedValue({
      game: {
        pid: 1,
        version_id: "1.21.4",
        instance_id: null,
        instance_name: null,
        command: "java",
        started_at: 0,
      },
      prepare_ms: 10,
    });
  });

  it("shows the server, its motd and its answer", async () => {
    renderScreen();

    expect(await screen.findByText("Hypixel")).toBeInTheDocument();
    expect(screen.getByText("mc.hypixel.net:25565")).toBeInTheDocument();
    expect(await screen.findByText("3 / 20")).toBeInTheDocument();
    expect(screen.getByText("42 мс")).toBeInTheDocument();
    expect(screen.getByText("Hello")).toBeInTheDocument();
    expect(pingServer).toHaveBeenCalledWith("mc.hypixel.net:25565");
  });

  it("shows the empty state when there is no server", async () => {
    listServers.mockResolvedValue([]);
    renderScreen();

    expect(await screen.findByText("Список пуст")).toBeInTheDocument();
  });

  it("adds a server from the form", async () => {
    listServers.mockResolvedValue([]);
    const user = userEvent.setup();
    renderScreen();

    await user.type(await screen.findByLabelText("Название"), "New Server");
    await user.type(screen.getByLabelText("Адрес"), "play.example.com");
    await user.click(screen.getByRole("button", { name: "Добавить" }));

    await waitFor(() => expect(addServer).toHaveBeenCalledWith("New Server", "play.example.com"));
  });

  it("pins a server and removes it", async () => {
    const user = userEvent.setup();
    renderScreen();

    await user.click(await screen.findByRole("button", { name: "В избранное" }));
    await waitFor(() => expect(setServerFavorite).toHaveBeenCalledWith("srv-1", true));

    await user.click(screen.getByRole("button", { name: "Удалить сервер" }));
    await waitFor(() => expect(removeServer).toHaveBeenCalledWith("srv-1"));
  });

  it("starts the picked version on the server", async () => {
    const user = userEvent.setup();
    renderScreen();

    const play = await screen.findByRole("button", { name: "Играть" });
    await waitFor(() => expect(play).toBeEnabled());
    await user.click(play);

    await waitFor(() =>
      expect(launchGame).toHaveBeenCalledWith({
        version_id: "1.21.4",
        quick_play_multiplayer: "mc.hypixel.net:25565",
      }),
    );
  });

  it("does not offer a one-step join to a version that cannot do it", async () => {
    versionSupportsQuickPlay.mockResolvedValue(false);
    renderScreen();

    const play = await screen.findByRole("button", { name: "Играть" });
    await waitFor(() => expect(versionSupportsQuickPlay).toHaveBeenCalledWith("1.21.4"));
    expect(play).toBeDisabled();
  });

  it("shows the reason an answer did not come", async () => {
    pingServer.mockRejectedValue(new Error("the server did not answer"));
    renderScreen();

    expect(await screen.findByText("the server did not answer")).toBeInTheDocument();
  });
});
