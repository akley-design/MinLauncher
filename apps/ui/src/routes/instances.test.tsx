/**
 * The modloader form of the instances screen.
 *
 * The catalog carries every published build per loader; the form must
 * hand the exact build the player picked to the backend, and the
 * catalog default when they did not pick one.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { InstanceList, ModloaderCatalog, VersionList } from "../ipc/types";
import { InstancesRoute } from "./instances";

const listInstances = vi.fn<() => Promise<InstanceList>>();
const listVersions = vi.fn<() => Promise<VersionList>>();
const listModloaderVersions = vi.fn<() => Promise<ModloaderCatalog>>();
const createModloaderInstance =
  vi.fn<
    (options: {
      name: string;
      minecraft_version: string;
      loader: string;
      loader_version?: string;
    }) => Promise<InstanceList>
  >();

vi.mock("../ipc/client", async () => {
  const actual = await vi.importActual<typeof import("../ipc/client")>("../ipc/client");
  return {
    ...actual,
    listInstances: () => listInstances(),
    listVersions: () => listVersions(),
    listModloaderVersions: () => listModloaderVersions(),
    createModloaderInstance: (options: {
      name: string;
      minecraft_version: string;
      loader: string;
      loader_version?: string;
    }) => createModloaderInstance(options),
  };
});

function catalog(): ModloaderCatalog {
  return {
    versions: [
      {
        minecraft_version: "1.21.1",
        forge_version: "52.1.21",
        forge_maven_version: "1.21.1-52.1.21",
        forge_versions: ["1.21.1-52.1.21", "1.21.1-52.1.10"],
        fabric_loader: "0.17.3",
        fabric_loaders: ["0.17.3", "0.16.14"],
        fabric_api_version: null,
        neoforge_version: "21.1.200",
        neoforge_versions: ["21.1.200", "21.1.10"],
        quilt_loader: "0.24.0",
        quilt_loaders: ["0.24.0", "0.23.1"],
        legacy_fabric_loader: null,
        legacy_fabric_loaders: [],
      },
    ],
  };
}

function renderScreen() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <InstancesRoute />
    </QueryClientProvider>,
  );
}

describe("the modloader form", () => {
  beforeEach(() => {
    listInstances.mockReset();
    listVersions.mockReset();
    listModloaderVersions.mockReset();
    createModloaderInstance.mockReset();
    listInstances.mockResolvedValue({ instances: [] });
    listVersions.mockResolvedValue({
      versions: [],
      latest_release: "26.3",
      latest_snapshot: "",
      installed_count: 0,
    });
    listModloaderVersions.mockResolvedValue(catalog());
    createModloaderInstance.mockResolvedValue({ instances: [] });
  });

  it("installs the exact quilt build the player picked", async () => {
    renderScreen();

    await userEvent.type(await screen.findByLabelText("Название инстанса"), "Quilt test");
    await userEvent.selectOptions(screen.getByLabelText("Загрузчик"), "quilt");
    await userEvent.selectOptions(screen.getByLabelText("Билд загрузчика"), "0.23.1");
    await userEvent.click(screen.getByRole("button", { name: "Установить" }));

    await waitFor(() => expect(createModloaderInstance).toHaveBeenCalledTimes(1));
    expect(createModloaderInstance.mock.calls[0]?.[0]).toEqual({
      name: "Quilt test",
      minecraft_version: "1.21.1",
      loader: "quilt",
      loader_version: "0.23.1",
    });
  });

  it("installs the catalog default build when none was picked", async () => {
    renderScreen();

    await userEvent.type(await screen.findByLabelText("Название инстанса"), "Forge test");
    await userEvent.selectOptions(screen.getByLabelText("Загрузчик"), "forge");
    await userEvent.click(screen.getByRole("button", { name: "Установить" }));

    await waitFor(() => expect(createModloaderInstance).toHaveBeenCalledTimes(1));
    expect(createModloaderInstance.mock.calls[0]?.[0]).toEqual({
      name: "Forge test",
      minecraft_version: "1.21.1",
      loader: "forge",
      loader_version: "1.21.1-52.1.21",
    });
  });
});
