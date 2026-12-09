import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useGameStore } from "../stores/game";
import { ModsRoute } from "./mods";

const mocks = vi.hoisted(() => ({
  listInstances: vi.fn(),
  search: vi.fn(),
  versions: vi.fn(),
  preview: vi.fn(),
  install: vi.fn(),
  snapshots: vi.fn(),
  performanceMods: vi.fn(),
  restoreSnapshot: vi.fn(),
  installedMods: vi.fn(),
  toggleMod: vi.fn(),
  removeMod: vi.fn(),
}));

vi.mock("../ipc/client", async () => {
  const actual = await vi.importActual<typeof import("../ipc/client")>("../ipc/client");
  return {
    ...actual,
    listInstances: mocks.listInstances,
    listInstanceSnapshots: mocks.snapshots,
    installPerformanceMods: mocks.performanceMods,
    searchModrinthProjects: mocks.search,
    listModrinthProjectVersions: mocks.versions,
    previewModrinthInstall: mocks.preview,
    installModrinthVersion: mocks.install,
    restoreInstanceSnapshot: mocks.restoreSnapshot,
    listInstanceMods: mocks.installedMods,
    setInstanceModEnabled: mocks.toggleMod,
    removeInstanceMod: mocks.removeMod,
  };
});

function renderScreen() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ModsRoute />
    </QueryClientProvider>,
  );
}

describe("Modrinth catalog", () => {
  beforeEach(() => {
    mocks.listInstances.mockReset();
    mocks.search.mockReset();
    mocks.versions.mockReset();
    mocks.preview.mockReset();
    mocks.install.mockReset();
    mocks.snapshots.mockReset();
    mocks.performanceMods.mockReset();
    mocks.restoreSnapshot.mockReset();
    mocks.installedMods.mockReset();
    mocks.toggleMod.mockReset();
    mocks.removeMod.mockReset();
    mocks.installedMods.mockResolvedValue([]);
    mocks.snapshots.mockResolvedValue([]);
    mocks.restoreSnapshot.mockResolvedValue({
      id: "snapshot-new",
      instance_id: "fabric-one",
      created_at: "2026-11-06T00:00:00Z",
      files: 2,
      size_bytes: 20,
    });
    mocks.performanceMods.mockResolvedValue({
      instance_id: "forge-one",
      installed: ["embeddium"],
      already_present: [],
    });
    mocks.listInstances.mockResolvedValue({
      instances: [
        {
          id: "fabric-one",
          version_id: "fabric-loader-0.17.2-1.21.1",
          name: "Fabric test",
          game_dir: "",
          java_path: null,
          jvm_args: null,
          created_at: "",
        },
      ],
    });
    mocks.listInstances.mockResolvedValue({
      instances: [
        {
          id: "fabric-one",
          version_id: "fabric-loader-0.17.2-1.21.1",
          name: "Fabric test",
          game_dir: "",
          java_path: null,
          jvm_args: null,
          created_at: "",
        },
        {
          id: "forge-one",
          version_id: "1.20.1-forge-47.3.0",
          name: "Forge test",
          game_dir: "",
          java_path: null,
          jvm_args: null,
          created_at: "",
        },
      ],
    });
    mocks.search.mockResolvedValue({
      hits: [
        {
          project_id: "AABBCCDD",
          slug: "sodium",
          title: "Sodium",
          description: "Renderer",
          icon_url: "https://cdn.modrinth.com/data/AABBCCDD/icon.png",
          project_type: "mod",
          downloads: 100,
          categories: ["optimization"],
        },
      ],
      offset: 0,
      limit: 20,
      total_hits: 1,
    });
    mocks.versions.mockResolvedValue([
      {
        id: "VVVVVVVV",
        project_id: "AABBCCDD",
        name: "Sodium 1",
        version_number: "1.0.0",
        version_type: "release",
        game_versions: ["1.21.1"],
        loaders: ["fabric"],
        dependencies: [
          {
            version_id: "DDDDDDDD",
            project_id: "CCCCCCCC",
            file_name: null,
            dependency_type: "required",
          },
        ],
        files: [],
        date_published: "2026-11-01T00:00:00Z",
      },
    ]);
    mocks.preview.mockResolvedValue({
      files: [
        {
          project_name: "Sodium",
          version_id: "VVVVVVVV",
          version_number: "1.0.0",
          filename: "sodium.jar",
          size: 30,
          sha512: "a".repeat(128),
          required_dependency: false,
          optional_dependency: false,
        },
        {
          project_name: "Fabric API",
          version_id: "DDDDDDDD",
          version_number: "2.0.0",
          filename: "fabric-api.jar",
          size: 20,
          sha512: "b".repeat(128),
          required_dependency: true,
          optional_dependency: false,
        },
      ],
      optional_dependencies: [],
      total_bytes: 50,
      fingerprint: "c".repeat(64),
    });
    mocks.install.mockResolvedValue({
      instance_id: "fabric-one",
      destination: "mods",
      installed: ["Sodium 1.0.0"],
      already_installed: [],
    });
    useGameStore.setState({ running: null });
  });

  it("shows stable exact-compatible versions, dependencies and the private target before installing", async () => {
    renderScreen();
    fireEvent.change(await screen.findByLabelText("Инстанс"), { target: { value: "fabric-one" } });
    expect(await screen.findByRole("button", { name: "Версии" })).toBeInTheDocument();
    expect(
      document.querySelector('img[src="https://cdn.modrinth.com/data/AABBCCDD/icon.png"]'),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Версии" }));
    fireEvent.change(await screen.findByLabelText("Версия"), { target: { value: "VVVVVVVV" } });
    expect(await screen.findByText(/Требуются проекты: CCCCCCCC/)).toBeInTheDocument();
    expect(
      screen.getByText(/Перед загрузкой можно проверить состав и выбрать, ставить ли зависимости/),
    ).toBeInTheDocument();
    expect(await screen.findByText(/Fabric API · 2\.0\.0/)).toBeInTheDocument();
    expect(screen.getByText(/fabric-api\.jar/)).toBeInTheDocument();
    expect(screen.getByText(/Общий размер: 50 Б/)).toBeInTheDocument();
    expect(screen.getByText(/Совместимость: Minecraft 1\.21\.1 · fabric/)).toBeInTheDocument();
    expect(mocks.preview).toHaveBeenCalledWith({
      instanceId: "fabric-one",
      projectType: "mod",
      versionId: "VVVVVVVV",
      loader: "fabric",
      selectedOptionalDependencies: [],
      includeDependencies: true,
    });
    fireEvent.click(screen.getByRole("button", { name: /Установить в Fabric test · mods/ }));
    expect(await screen.findByText("Для этой версии дополнений нет.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Установить выбранное" }));
    expect(await screen.findByText(/Установлено: Sodium 1\.0\.0/)).toBeInTheDocument();
    expect(mocks.install).toHaveBeenCalledWith({
      instanceId: "fabric-one",
      projectType: "mod",
      versionId: "VVVVVVVV",
      expectedPlanFingerprint: "c".repeat(64),
      loader: "fabric",
      selectedOptionalDependencies: null,
      includeDependencies: true,
    });
  });

  it("plans and installs only the selected project when dependencies are declined", async () => {
    const sodium = {
      project_name: "Sodium",
      version_id: "VVVVVVVV",
      version_number: "1.0.0",
      filename: "sodium.jar",
      size: 30,
      sha512: "a".repeat(128),
      required_dependency: false,
      optional_dependency: false,
    };
    const fabricApi = {
      project_name: "Fabric API",
      version_id: "DDDDDDDD",
      version_number: "2.0.0",
      filename: "fabric-api.jar",
      size: 20,
      sha512: "b".repeat(128),
      required_dependency: true,
      optional_dependency: false,
    };
    mocks.preview.mockImplementation(({ includeDependencies }: { includeDependencies: boolean }) =>
      Promise.resolve(
        includeDependencies
          ? {
              files: [sodium, fabricApi],
              optional_dependencies: [],
              total_bytes: 50,
              fingerprint: "c".repeat(64),
            }
          : {
              files: [sodium],
              optional_dependencies: [],
              total_bytes: 30,
              fingerprint: "d".repeat(64),
            },
      ),
    );

    renderScreen();
    fireEvent.change(await screen.findByLabelText("Инстанс"), { target: { value: "fabric-one" } });
    fireEvent.click(await screen.findByRole("button", { name: "Версии" }));
    fireEvent.change(await screen.findByLabelText("Версия"), { target: { value: "VVVVVVVV" } });
    expect(await screen.findByText(/Общий размер: 50 Б/)).toBeInTheDocument();
    expect(screen.getByText(/fabric-api\.jar/)).toBeInTheDocument();

    fireEvent.click(await screen.findByRole("radio", { name: /Только выбранный проект/ }));
    expect(await screen.findByText(/Общий размер: 30 Б/)).toBeInTheDocument();
    expect(screen.queryByText(/fabric-api\.jar/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Установить в Fabric test · mods/ }));
    expect(await screen.findByText(/Зависимости не будут установлены/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Установить только проект" }));

    expect(await screen.findByText(/Установлено: Sodium 1\.0\.0/)).toBeInTheDocument();
    expect(mocks.preview).toHaveBeenLastCalledWith({
      instanceId: "fabric-one",
      projectType: "mod",
      versionId: "VVVVVVVV",
      loader: "fabric",
      selectedOptionalDependencies: [],
      includeDependencies: false,
    });
    expect(mocks.install).toHaveBeenCalledWith({
      instanceId: "fabric-one",
      projectType: "mod",
      versionId: "VVVVVVVV",
      expectedPlanFingerprint: "d".repeat(64),
      loader: "fabric",
      selectedOptionalDependencies: null,
      includeDependencies: false,
    });
  });

  it("offers compatible optional add-ons selected by default and installs only the reviewed selection", async () => {
    const optionalDependencies = [
      {
        id: "OPTADD01",
        project_name: "JourneyMap",
        version_id: "OPTVER01",
        version_number: "1.2.0",
        available: true,
        unavailable_reason: null,
      },
      {
        id: "OPTADD02",
        project_name: "Map Extras",
        version_id: "OPTVER02",
        version_number: "2.1.0",
        available: true,
        unavailable_reason: null,
      },
      {
        id: "OPTADD03",
        project_name: "Old Add-on",
        version_id: null,
        version_number: null,
        available: false,
        unavailable_reason: "Нет стабильной версии для этой игры и загрузчика.",
      },
    ];
    const makePlan = (selected: string[] | null) => {
      const included = selected ?? ["OPTADD01", "OPTADD02"];
      const files = [
        {
          project_name: "Sodium",
          version_id: "VVVVVVVV",
          version_number: "1.0.0",
          filename: "sodium.jar",
          size: 30,
          sha512: "a".repeat(128),
          required_dependency: false,
          optional_dependency: false,
        },
        {
          project_name: "Fabric API",
          version_id: "DDDDDDDD",
          version_number: "2.0.0",
          filename: "fabric-api.jar",
          size: 20,
          sha512: "b".repeat(128),
          required_dependency: true,
          optional_dependency: false,
        },
        ...(included.includes("OPTADD01")
          ? [
              {
                project_name: "JourneyMap",
                version_id: "OPTVER01",
                version_number: "1.2.0",
                filename: "journeymap.jar",
                size: 40,
                sha512: "c".repeat(128),
                required_dependency: false,
                optional_dependency: true,
              },
            ]
          : []),
        ...(included.includes("OPTADD02")
          ? [
              {
                project_name: "Map Extras",
                version_id: "OPTVER02",
                version_number: "2.1.0",
                filename: "map-extras.jar",
                size: 10,
                sha512: "d".repeat(128),
                required_dependency: true,
                optional_dependency: false,
              },
            ]
          : []),
      ];
      return {
        files,
        optional_dependencies: optionalDependencies,
        total_bytes: files.reduce((total, file) => total + file.size, 0),
        fingerprint: included.includes("OPTADD01") ? "e".repeat(64) : "f".repeat(64),
      };
    };
    mocks.preview.mockImplementation(
      ({ selectedOptionalDependencies }: { selectedOptionalDependencies: string[] | null }) =>
        Promise.resolve(makePlan(selectedOptionalDependencies)),
    );

    renderScreen();
    fireEvent.change(await screen.findByLabelText("Инстанс"), { target: { value: "fabric-one" } });
    fireEvent.click(await screen.findByRole("button", { name: "Версии" }));
    fireEvent.change(await screen.findByLabelText("Версия"), { target: { value: "VVVVVVVV" } });
    expect(await screen.findByText(/Общий размер: 50 Б/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Установить в Fabric test · mods/ }));
    const journeyMap = await screen.findByRole("checkbox", { name: /JourneyMap · 1\.2\.0/ });
    const mapExtras = screen.getByRole("checkbox", { name: /Map Extras · 2\.1\.0/ });
    const unavailable = screen.getByRole("checkbox", { name: /Old Add-on/ });
    expect(journeyMap).toBeChecked();
    expect(mapExtras).toBeChecked();
    expect(unavailable).toBeDisabled();

    fireEvent.click(journeyMap);
    await waitFor(() =>
      expect(mocks.preview).toHaveBeenLastCalledWith(
        expect.objectContaining({
          selectedOptionalDependencies: ["OPTADD02"],
        }),
      ),
    );
    expect(await screen.findByText(/Общий размер: 60 Б/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Установить выбранное" }));

    expect(await screen.findByText(/Установлено: Sodium 1\.0\.0/)).toBeInTheDocument();
    expect(mocks.install).toHaveBeenCalledWith(
      expect.objectContaining({
        selectedOptionalDependencies: ["OPTADD02"],
        expectedPlanFingerprint: "f".repeat(64),
      }),
    );
  });

  it("keeps add-on choices available when a selected add-on has an unresolvable required dependency", async () => {
    const optionalDependencies = [
      {
        id: "OPTADD01",
        project_name: "JourneyMap",
        version_id: "OPTVER01",
        version_number: "1.2.0",
        available: true,
        unavailable_reason: null,
      },
      {
        id: "OPTADD02",
        project_name: "Map Extras",
        version_id: "OPTVER02",
        version_number: "2.1.0",
        available: true,
        unavailable_reason: null,
      },
    ];
    const makePlan = (selected: string[]) => {
      const files = [
        {
          project_name: "Sodium",
          version_id: "VVVVVVVV",
          version_number: "1.0.0",
          filename: "sodium.jar",
          size: 30,
          sha512: "a".repeat(128),
          required_dependency: false,
          optional_dependency: false,
        },
        ...(selected.includes("OPTADD02")
          ? [
              {
                project_name: "Map Extras",
                version_id: "OPTVER02",
                version_number: "2.1.0",
                filename: "map-extras.jar",
                size: 10,
                sha512: "d".repeat(128),
                required_dependency: false,
                optional_dependency: true,
              },
            ]
          : []),
      ];
      return {
        files,
        optional_dependencies: optionalDependencies,
        total_bytes: files.reduce((total, file) => total + file.size, 0),
        fingerprint: "f".repeat(64),
      };
    };
    mocks.preview.mockImplementation(
      ({ selectedOptionalDependencies }: { selectedOptionalDependencies: string[] | null }) => {
        if (selectedOptionalDependencies?.includes("OPTADD01")) {
          return Promise.reject(new Error("required dependency has no compatible release"));
        }
        return Promise.resolve(makePlan(selectedOptionalDependencies ?? []));
      },
    );

    renderScreen();
    fireEvent.change(await screen.findByLabelText("Инстанс"), { target: { value: "fabric-one" } });
    fireEvent.click(await screen.findByRole("button", { name: "Версии" }));
    fireEvent.change(await screen.findByLabelText("Версия"), { target: { value: "VVVVVVVV" } });
    expect(await screen.findByText(/Общий размер: 30 Б/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Установить в Fabric test · mods/ }));

    const journeyMap = await screen.findByRole("checkbox", { name: /JourneyMap · 1\.2\.0/ });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "required dependency has no compatible release",
    );
    expect(journeyMap).toBeChecked();
    fireEvent.click(journeyMap);
    await waitFor(() =>
      expect(mocks.preview).toHaveBeenLastCalledWith(
        expect.objectContaining({
          selectedOptionalDependencies: ["OPTADD02"],
        }),
      ),
    );
    expect(await screen.findByText(/Общий размер: 40 Б/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Установить выбранное" }));
    expect(await screen.findByText(/Установлено: Sodium 1\.0\.0/)).toBeInTheDocument();
    expect(mocks.install).toHaveBeenCalledWith(
      expect.objectContaining({
        selectedOptionalDependencies: ["OPTADD02"],
        expectedPlanFingerprint: "f".repeat(64),
      }),
    );
  });

  it("shows the total storage used by the selected instance snapshots", async () => {
    mocks.snapshots.mockResolvedValue([
      {
        id: "snapshot-a",
        instance_id: "fabric-one",
        created_at: "2026-11-06T00:00:00Z",
        files: 1,
        size_bytes: 2 * 1024 * 1024,
      },
      {
        id: "snapshot-b",
        instance_id: "fabric-one",
        created_at: "2026-11-05T00:00:00Z",
        files: 1,
        size_bytes: 1024 * 1024,
      },
    ]);

    renderScreen();
    fireEvent.change(await screen.findByLabelText("Инстанс"), { target: { value: "fabric-one" } });

    expect(await screen.findByText("История снимков: 2 · 3.0 МиБ")).toBeInTheDocument();
  });

  it("installs the pinned FPS bundle through the catalog into a compatible Forge instance", async () => {
    renderScreen();
    fireEvent.change(await screen.findByLabelText("Инстанс"), { target: { value: "forge-one" } });

    fireEvent.click(screen.getByRole("button", { name: "Установить FPS-набор · Forge 1.20.1" }));

    expect(await screen.findByText(/FPS-набор готов/)).toBeInTheDocument();
    expect(mocks.performanceMods).toHaveBeenCalledWith("forge-one");
  });

  it("blocks installs while Minecraft is running", async () => {
    useGameStore.setState({
      running: {
        pid: 1,
        version_id: "1.21.1",
        command: "java",
        started_at: 1,
      },
    });
    renderScreen();
    expect(
      await screen.findByText("Установка станет доступна после закрытия игры."),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Поиск доступен для отдельного инстанса; перед установкой показываются версия, зависимости и размер загрузки.",
      ),
    ).toBeInTheDocument();
  });

  it("lists installed mods, turns one off and removes another after a snapshot", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    mocks.installedMods.mockResolvedValue([
      {
        file_name: "sodium.jar",
        display_name: "Sodium",
        version: "0.6.0",
        enabled: true,
        size_bytes: 2048,
      },
      {
        file_name: "old.jar.disabled",
        display_name: "Old mod",
        version: null,
        enabled: false,
        size_bytes: 100,
      },
    ]);
    mocks.toggleMod.mockResolvedValue(undefined);
    mocks.removeMod.mockResolvedValue(undefined);

    renderScreen();
    fireEvent.change(await screen.findByLabelText("Инстанс"), { target: { value: "fabric-one" } });

    const sodium = await screen.findByRole("checkbox", { name: /Sodium/ });
    expect(sodium).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Old mod/ })).not.toBeChecked();

    fireEvent.click(sodium);
    await waitFor(() =>
      expect(mocks.toggleMod).toHaveBeenCalledWith("fabric-one", "sodium.jar", false),
    );

    const removeButton = screen.getAllByRole("button", { name: "Удалить" }).at(0);
    expect(removeButton).toBeDefined();
    if (removeButton) fireEvent.click(removeButton);
    await waitFor(() => expect(mocks.removeMod).toHaveBeenCalledWith("fabric-one", "sodium.jar"));
  });

  it("offers the snapshot created by a failed install for verified restoration", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    mocks.install.mockImplementation(async () => {
      mocks.snapshots.mockResolvedValue([
        {
          id: "snapshot-new",
          instance_id: "fabric-one",
          created_at: "2026-11-06T00:00:00Z",
          files: 2,
          size_bytes: 20,
        },
      ]);
      throw new Error("network interrupted");
    });

    renderScreen();
    fireEvent.change(await screen.findByLabelText("Инстанс"), { target: { value: "fabric-one" } });
    fireEvent.click(await screen.findByRole("button", { name: "Версии" }));
    fireEvent.change(await screen.findByLabelText("Версия"), { target: { value: "VVVVVVVV" } });
    expect(await screen.findByRole("region", { name: "План установки" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Установить в Fabric test · mods/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Установить выбранное" }));

    const rollback = await screen.findByRole("button", {
      name: "Восстановить снимок до неудачной установки",
    });
    fireEvent.click(rollback);
    expect(window.confirm).toHaveBeenCalledOnce();
    await waitFor(() =>
      expect(mocks.restoreSnapshot).toHaveBeenCalledWith("fabric-one", "snapshot-new"),
    );
  });
});
