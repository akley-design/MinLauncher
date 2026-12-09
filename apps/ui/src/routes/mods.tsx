/** The compatible Modrinth catalog for one managed instance. */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";

import { Button } from "../components/Button";
import { ErrorState, LoadingState } from "../components/States";
import {
  downloadOptifine,
  installFabricPerformanceMod,
  installModrinthVersion,
  installOptifine,
  installPerformanceMods,
  listInstances,
  listInstanceMods,
  listInstanceSnapshots,
  listModrinthProjectVersions,
  previewModrinthInstall,
  removeInstanceMod,
  searchModrinthProjects,
  restoreInstanceSnapshot,
  setInstanceModEnabled,
} from "../ipc/client";
import type { ModrinthOptionalDependency, ModrinthProjectType } from "../ipc/types";
import { queryKeys } from "../ipc/queries";
import { useGameStore } from "../stores/game";

export function ModsRoute() {
  const queryClient = useQueryClient();
  const gameRunning = useGameStore((store) => store.running !== null);
  const instances = useQuery({ queryKey: queryKeys.instances(), queryFn: listInstances });
  const [instanceId, setInstanceId] = useState("");
  const [projectType, setProjectType] = useState<ModrinthProjectType>("mod");
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [selectedProject, setSelectedProject] = useState<string | null>(null);
  const [selectedVersion, setSelectedVersion] = useState("");
  const [selectedOptionalDependencies, setSelectedOptionalDependencies] = useState<string[] | null>(
    null,
  );
  const [installMode, setInstallMode] = useState<"all" | "only">("all");
  const [knownOptionalDependencies, setKnownOptionalDependencies] = useState<{
    scope: string;
    values: ModrinthOptionalDependency[];
  } | null>(null);
  const [showInstallConfirmation, setShowInstallConfirmation] = useState(false);
  const [shaderLoader, setShaderLoader] = useState("iris");
  const [optifinePath, setOptifinePath] = useState("");
  const [failedInstallSnapshotId, setFailedInstallSnapshotId] = useState<string | null>(null);
  const [snapshotRecoveryError, setSnapshotRecoveryError] = useState<string | null>(null);
  const instance = instances.data?.instances.find((item) => item.id === instanceId);
  const profile = useMemo(() => parseVersion(instance?.version_id ?? ""), [instance?.version_id]);
  const loader =
    projectType === "shader"
      ? shaderLoader
      : projectType === "resourcepack"
        ? null
        : profile.loader;
  const includeDependencies = installMode === "all";
  // Without this, every keystroke is a request: the query key changes on each character.
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [query]);
  const search = useQuery({
    queryKey: ["modrinth", "search", projectType, profile.game, loader, debouncedQuery, offset],
    queryFn: () =>
      searchModrinthProjects({
        query: debouncedQuery,
        projectType,
        minecraftVersion: profile.game,
        loader,
        offset,
      }),
    enabled: Boolean(instance && profile.game),
    staleTime: 5 * 60_000,
  });
  const versions = useQuery({
    queryKey: ["modrinth", "versions", selectedProject, projectType, profile.game, loader],
    queryFn: () =>
      listModrinthProjectVersions({
        projectId: selectedProject!,
        projectType,
        minecraftVersion: profile.game,
        loader,
      }),
    enabled: selectedProject !== null && Boolean(instance),
    staleTime: 5 * 60_000,
  });
  const snapshots = useQuery({
    queryKey: ["instance-snapshots", instanceId],
    queryFn: () => listInstanceSnapshots(instanceId),
    enabled: Boolean(instanceId),
  });
  const installedMods = useQuery({
    queryKey: ["instance-mods", instanceId],
    queryFn: () => listInstanceMods(instanceId),
    enabled: Boolean(instanceId),
  });
  const toggleMod = useMutation({
    mutationFn: (input: { fileName: string; enabled: boolean }) =>
      setInstanceModEnabled(instanceId, input.fileName, input.enabled),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["instance-mods", instanceId] });
    },
  });
  const removeMod = useMutation({
    mutationFn: (fileName: string) => removeInstanceMod(instanceId, fileName),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["instance-mods", instanceId] }),
        queryClient.invalidateQueries({ queryKey: ["instance-snapshots", instanceId] }),
      ]);
    },
  });
  const installOptifineMut = useMutation({
    mutationFn: () => installOptifine(instanceId, optifinePath.trim()),
    onSuccess: async () => {
      setOptifinePath("");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["instance-mods", instanceId] }),
        queryClient.invalidateQueries({ queryKey: ["instance-snapshots", instanceId] }),
      ]);
    },
  });
  const downloadOptifineMut = useMutation({
    mutationFn: () => downloadOptifine(instanceId),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["instance-mods", instanceId] }),
        queryClient.invalidateQueries({ queryKey: ["instance-snapshots", instanceId] }),
      ]);
    },
  });
  const previewScope = JSON.stringify([instanceId, projectType, selectedVersion, loader]);
  const installPreview = useQuery({
    queryKey: [
      "modrinth",
      "install-preview",
      instanceId,
      projectType,
      selectedVersion,
      loader,
      selectedOptionalDependencies,
      includeDependencies,
    ],
    queryFn: async () => {
      const preview = await previewModrinthInstall({
        instanceId,
        projectType,
        versionId: selectedVersion,
        loader,
        selectedOptionalDependencies: includeDependencies
          ? (selectedOptionalDependencies ?? [])
          : [],
        includeDependencies,
      });
      if (includeDependencies) {
        setKnownOptionalDependencies({
          scope: previewScope,
          values: preview.optional_dependencies,
        });
      }
      return preview;
    },
    enabled: Boolean(instance && selectedVersion),
  });
  const restore = useMutation({
    mutationFn: (snapshotId: string) => restoreInstanceSnapshot(instanceId, snapshotId),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["instance-snapshots", instanceId] }),
        queryClient.invalidateQueries({ queryKey: queryKeys.instances() }),
      ]);
    },
  });
  const installFpsBundle = useMutation({
    mutationFn: () => installPerformanceMods(instanceId),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.instances() }),
        queryClient.invalidateQueries({ queryKey: ["instance-snapshots", instanceId] }),
      ]);
    },
  });
  const installFabricFps = useMutation({
    mutationFn: () => installFabricPerformanceMod(instanceId),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.instances() }),
        queryClient.invalidateQueries({ queryKey: ["instance-snapshots", instanceId] }),
        queryClient.invalidateQueries({ queryKey: ["instance-mods", instanceId] }),
      ]);
    },
  });
  const install = useMutation({
    mutationFn: () =>
      installModrinthVersion({
        instanceId,
        projectType,
        versionId: selectedVersion,
        expectedPlanFingerprint: installPreview.data?.fingerprint ?? "",
        loader,
        selectedOptionalDependencies,
        includeDependencies,
      }),
    onSuccess: async () => {
      setFailedInstallSnapshotId(null);
      setSnapshotRecoveryError(null);
      setShowInstallConfirmation(false);
      setSelectedOptionalDependencies(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.instances() }),
        queryClient.invalidateQueries({ queryKey: ["instance-snapshots", instanceId] }),
      ]);
      setSelectedVersion("");
    },
    onMutate: () => {
      setFailedInstallSnapshotId(null);
      setSnapshotRecoveryError(null);
      return projectType === "mod" ? (snapshots.data?.map((snapshot) => snapshot.id) ?? []) : null;
    },
    onError: async (_error, _variables, previousSnapshotIds) => {
      if (!previousSnapshotIds) return;
      const key = ["instance-snapshots", instanceId] as const;
      await queryClient.invalidateQueries({ queryKey: key });
      try {
        const refreshed = await queryClient.fetchQuery({
          queryKey: key,
          queryFn: () => listInstanceSnapshots(instanceId),
        });
        const previous = new Set(previousSnapshotIds);
        setFailedInstallSnapshotId(
          refreshed.find((snapshot) => !previous.has(snapshot.id))?.id ?? null,
        );
      } catch (error) {
        setSnapshotRecoveryError(
          error instanceof Error ? error.message : "Не удалось проверить историю снимков.",
        );
      }
    },
  });
  const pickedVersion = versions.data?.find((version) => version.id === selectedVersion);
  const selectedProjectData =
    search.data?.hits.find((project) => project.project_id === selectedProject) ?? null;
  const optionalDependencies =
    installPreview.data?.optional_dependencies ??
    (knownOptionalDependencies?.scope === previewScope ? knownOptionalDependencies.values : []);
  const flowStep = showInstallConfirmation ? 3 : selectedProject ? 2 : 1;

  if (instances.isPending) return <LoadingState label="Загружаем инстансы…" />;
  if (instances.isError) return <ErrorState error={instances.error} />;

  return (
    <div className="screen">
      <div className="screen__header">
        <div className="mods-hero">
          <div className="screen__eyebrow">MinMods · Modrinth</div>
          <h1 className="screen__title">Моды и наборы</h1>
          <p className="screen__subtitle">
            Поиск доступен для отдельного инстанса; перед установкой показываются версия,
            зависимости и размер загрузки.
          </p>
        </div>
      </div>
      <nav className="flow-steps" aria-label="Этапы установки">
        {["Каталог", "Проект", "Проверка"].map((label, index) => {
          const step = index + 1;
          const state = flowStep > step ? "done" : flowStep === step ? "current" : "next";
          return (
            <span className={`flow-step flow-step--${state}`} key={label}>
              <span className="flow-step__dot" aria-hidden="true">
                {flowStep > step ? "✓" : step}
              </span>
              <span className="flow-step__label">{label}</span>
              {step < 3 ? <span className="flow-step__line" aria-hidden="true" /> : null}
            </span>
          );
        })}
      </nav>
      {instance && !selectedProject ? (
        <section className="card" aria-label="Готовая FPS-подборка">
          <div className="card__title">Готовая FPS-подборка · Forge 1.20.1</div>
          <p className="field__hint">
            Установка проверенного набора идёт только в папку выбранного инстанса. Файлы сверяются
            по SHA-512.
          </p>
          {profile.game === "1.20.1" && profile.loader === "forge" ? (
            <Button
              variant="primary"
              busy={installFpsBundle.isPending}
              disabled={gameRunning || installFpsBundle.isPending}
              onClick={() => installFpsBundle.mutate()}
            >
              Установить FPS-набор · Forge 1.20.1
            </Button>
          ) : (
            <p className="field__hint">Выбранный инстанс не поддерживается этой подборкой.</p>
          )}
          {installFpsBundle.isError ? (
            <p role="alert" className="field__error">
              {installFpsBundle.error.message}
            </p>
          ) : null}
          {installFpsBundle.data?.instance_id === instanceId ? (
            <p className="field__hint">
              FPS-набор готов: {installFpsBundle.data.installed.length} установлено,{" "}
              {installFpsBundle.data.already_present.length} уже было. Только инстанс {instanceId}.
            </p>
          ) : null}
        </section>
      ) : null}
      {instance && !selectedProject ? (
        <section className="card" aria-label="Готовая FPS-подборка Fabric">
          <div className="card__title">Готовая FPS-подборка · Fabric 26.3</div>
          <p className="field__hint">
            Устанавливается один проверенный jar Sodium 0.9.3 с фиксированным SHA-512 только в
            выбранный инстанс. Перед изменением создаётся snapshot mods/config.
          </p>
          {profile.game === "26.3" && profile.loader === "fabric" ? (
            <Button
              variant="primary"
              busy={installFabricFps.isPending}
              disabled={gameRunning || installFabricFps.isPending}
              onClick={() => installFabricFps.mutate()}
            >
              Установить Sodium · Fabric 26.3
            </Button>
          ) : (
            <p className="field__hint">Выбранный инстанс не поддерживается этой подборкой.</p>
          )}
          {installFabricFps.isError ? (
            <p role="alert" className="field__error">
              {installFabricFps.error.message}
            </p>
          ) : null}
          {installFabricFps.data?.instance_id === instanceId ? (
            <p className="field__hint">
              {installFabricFps.data.installed
                ? `Установлен ${installFabricFps.data.filename}, snapshot ${installFabricFps.data.snapshot_id}`
                : `Проверенный jar уже был установлен, snapshot ${installFabricFps.data.snapshot_id}`}
              .
            </p>
          ) : null}
        </section>
      ) : null}
      {instance && !selectedProject ? (
        <section className="card" aria-label="Установленные моды">
          <div className="card__title">Установленные моды · {instance.name}</div>
          {installedMods.isPending ? <p className="field__hint">Читаем папку mods…</p> : null}
          {installedMods.isError ? (
            <p role="alert" className="field__error">
              {installedMods.error.message}
            </p>
          ) : null}
          {installedMods.data?.length === 0 ? (
            <p className="field__hint">В этом инстансе пока нет модов.</p>
          ) : null}
          {installedMods.data?.length ? (
            <ul className="installed-mods">
              {installedMods.data.map((mod) => (
                <li className="installed-mods__row" key={mod.file_name}>
                  <label className="installed-mods__toggle">
                    <input
                      type="checkbox"
                      checked={mod.enabled}
                      disabled={gameRunning || toggleMod.isPending}
                      onChange={(event) =>
                        toggleMod.mutate({
                          fileName: mod.file_name,
                          enabled: event.currentTarget.checked,
                        })
                      }
                    />
                    <span>
                      <strong>{mod.display_name}</strong>
                      {mod.version ? ` · ${mod.version}` : ""}
                      <small className="field__hint">
                        {" "}
                        {mod.file_name} · {formatBytes(mod.size_bytes)}
                      </small>
                    </span>
                  </label>
                  <Button
                    variant="danger"
                    disabled={gameRunning || removeMod.isPending}
                    onClick={() => {
                      if (
                        window.confirm(
                          `Удалить ${mod.display_name}? Перед удалением будет создан снимок.`,
                        )
                      ) {
                        removeMod.mutate(mod.file_name);
                      }
                    }}
                  >
                    Удалить
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
          {profile.loader === "forge" || profile.loader === "neoforge" ? (
            <>
              <div className="form-row" style={{ marginTop: "0.75rem" }}>
                <input
                  className="input"
                  style={{ flex: 1 }}
                  aria-label="Путь к jar файла OptiFine"
                  placeholder="Путь к скачанному OptiFine .jar (нужен Forge/NeoForge-инстанс)"
                  value={optifinePath}
                  onChange={(event) => setOptifinePath(event.target.value)}
                />
                <Button
                  variant="primary"
                  busy={installOptifineMut.isPending}
                  disabled={gameRunning || installOptifineMut.isPending || !optifinePath.trim()}
                  onClick={() => installOptifineMut.mutate()}
                >
                  Установить OptiFine
                </Button>
                <Button
                  busy={downloadOptifineMut.isPending}
                  disabled={gameRunning || downloadOptifineMut.isPending}
                  onClick={() => downloadOptifineMut.mutate()}
                >
                  Скачать OptiFine
                </Button>
              </div>
              {downloadOptifineMut.isError ? (
                <p role="alert" className="field__error">
                  {downloadOptifineMut.error.message}
                </p>
              ) : null}
              {downloadOptifineMut.data ? (
                <p className="field__hint">
                  OptiFine скачан и установлен: {downloadOptifineMut.data}
                </p>
              ) : null}
              {installOptifineMut.isError ? (
                <p role="alert" className="field__error">
                  {installOptifineMut.error.message}
                </p>
              ) : null}
              {installOptifineMut.data ? (
                <p className="field__hint">OptiFine установлен: {installOptifineMut.data}</p>
              ) : null}
            </>
          ) : (
            <p className="field__hint">
              OptiFine работает на Forge/NeoForge-инстансах; на Fabric ему нужен OptiFabric.
            </p>
          )}
          {toggleMod.isError ? (
            <p role="alert" className="field__error">
              {toggleMod.error.message}
            </p>
          ) : null}
          {removeMod.isError ? (
            <p role="alert" className="field__error">
              {removeMod.error.message}
            </p>
          ) : null}
          <p className="field__hint">
            Выключенный мод переименовывается в <code>.jar.disabled</code> и не загружается игрой.
          </p>
        </section>
      ) : null}
      <section className="card">
        {!selectedProject ? (
          <>
            <div className="form-row" style={{ alignItems: "end" }}>
              <label className="field">
                <span className="field__label">Инстанс</span>
                <select
                  value={instanceId}
                  onChange={(event) => {
                    setInstanceId(event.currentTarget.value);
                    setSelectedProject(null);
                    setSelectedVersion("");
                    setSelectedOptionalDependencies(null);
                    setShowInstallConfirmation(false);
                    setOffset(0);
                  }}
                >
                  <option value="">Выберите инстанс</option>
                  {instances.data.instances.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name} · {item.version_id}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="field__label">Тип проекта</span>
                <select
                  value={projectType}
                  onChange={(event) => {
                    setProjectType(event.currentTarget.value as ModrinthProjectType);
                    setSelectedProject(null);
                    setSelectedVersion("");
                    setSelectedOptionalDependencies(null);
                    setShowInstallConfirmation(false);
                    setOffset(0);
                  }}
                >
                  <option value="mod">Моды</option>
                  <option value="shader">Шейдеры</option>
                  <option value="resourcepack">Ресурспаки</option>
                </select>
              </label>
              {projectType === "shader" ? (
                <label className="field">
                  <span className="field__label">Загрузчик шейдеров</span>
                  <select
                    value={shaderLoader}
                    onChange={(event) => {
                      setShaderLoader(event.currentTarget.value);
                      setSelectedProject(null);
                      setSelectedVersion("");
                      setSelectedOptionalDependencies(null);
                      setShowInstallConfirmation(false);
                    }}
                  >
                    <option value="iris">Iris</option>
                    <option value="optifine">OptiFine</option>
                    <option value="oculus">Oculus</option>
                    <option value="canvas">Canvas</option>
                    <option value="vanilla">Vanilla</option>
                  </select>
                </label>
              ) : null}
              <label className="field" style={{ flex: 1, minWidth: 200 }}>
                <span className="field__label">Поиск</span>
                <input
                  value={query}
                  maxLength={120}
                  placeholder="Например, карта или Sodium"
                  onChange={(event) => {
                    setQuery(event.currentTarget.value);
                    setOffset(0);
                    setSelectedProject(null);
                    setSelectedVersion("");
                    setSelectedOptionalDependencies(null);
                    setShowInstallConfirmation(false);
                  }}
                />
              </label>
              <span className="badge">
                Minecraft {profile.game || "—"} · {loader ?? "без загрузчика"}
              </span>
            </div>
            {projectType === "mod" && profile.loader === "vanilla" ? (
              <p className="field__hint">
                Для модов сначала создайте Fabric, Forge или NeoForge инстанс.
              </p>
            ) : null}
            {gameRunning ? (
              <p className="field__hint">Установка станет доступна после закрытия игры.</p>
            ) : null}
            {search.isPending && instance ? (
              <p className="field__hint">Ищем совместимые проекты…</p>
            ) : null}
            {search.isError ? (
              <p className="field__error" role="alert">
                {search.error.message}
              </p>
            ) : null}
            {search.data ? (
              <>
                <div className="comparison-list" style={{ marginTop: "var(--space-4)" }}>
                  {search.data.hits.map((project) => (
                    <article
                      className="comparison-card"
                      key={project.project_id}
                      onPointerMove={(event) => {
                        const rect = event.currentTarget.getBoundingClientRect();
                        event.currentTarget.style.setProperty(
                          "--spot-x",
                          `${event.clientX - rect.left}px`,
                        );
                        event.currentTarget.style.setProperty(
                          "--spot-y",
                          `${event.clientY - rect.top}px`,
                        );
                      }}
                    >
                      <div className="comparison-card__heading">
                        {project.icon_url ? (
                          <img
                            className="comparison-card__icon"
                            src={project.icon_url}
                            alt=""
                            width={48}
                            height={48}
                            loading="lazy"
                          />
                        ) : null}
                        <div style={{ flex: 1 }}>
                          <h3 className="comparison-card__title">{project.title}</h3>
                          <p className="field__hint">{project.description}</p>
                          <small>{project.downloads.toLocaleString()} загрузок</small>
                          {project.categories.length ? (
                            <div className="project-chips">
                              {project.categories.slice(0, 3).map((category) => (
                                <span className="project-chip" key={category}>
                                  {category}
                                </span>
                              ))}
                            </div>
                          ) : null}
                        </div>
                        <Button
                          variant={selectedProject === project.project_id ? "primary" : "default"}
                          onClick={() => {
                            setSelectedProject(project.project_id);
                            setSelectedVersion("");
                            setSelectedOptionalDependencies(null);
                            setShowInstallConfirmation(false);
                          }}
                        >
                          Версии
                        </Button>
                      </div>
                    </article>
                  ))}
                </div>
                {search.data.hits.length === 0 ? (
                  <p className="field__hint">Подходящих проектов не найдено.</p>
                ) : null}
                <div className="form-row" style={{ marginTop: "var(--space-3)" }}>
                  <Button
                    disabled={offset === 0}
                    onClick={() => setOffset(Math.max(0, offset - search.data!.limit))}
                  >
                    Назад
                  </Button>
                  <span className="field__hint">
                    {Math.min(offset + 1, search.data.total_hits)}–
                    {Math.min(offset + search.data.limit, search.data.total_hits)} из{" "}
                    {search.data.total_hits}
                  </span>
                  <Button
                    disabled={offset + search.data.limit >= search.data.total_hits}
                    onClick={() => setOffset(offset + search.data!.limit)}
                  >
                    Ещё
                  </Button>
                </div>
              </>
            ) : null}
          </>
        ) : null}
        {selectedProject ? (
          <div style={{ marginTop: "var(--space-4)" }}>
            <div
              className="form-row"
              style={{ justifyContent: "space-between", alignItems: "center" }}
            >
              <Button
                disabled={install.isPending}
                onClick={() => {
                  setSelectedProject(null);
                  setSelectedVersion("");
                  setSelectedOptionalDependencies(null);
                  setShowInstallConfirmation(false);
                }}
              >
                ← К каталогу
              </Button>
              <span className="badge">
                Minecraft {profile.game} · {loader ?? "без загрузчика"}
              </span>
            </div>
            {selectedProjectData ? (
              <header className="project-header">
                {selectedProjectData.icon_url ? (
                  <img
                    className="project-header__icon"
                    src={selectedProjectData.icon_url}
                    alt=""
                    width={64}
                    height={64}
                    loading="lazy"
                  />
                ) : null}
                <div>
                  <h2 className="project-header__title">{selectedProjectData.title}</h2>
                  <p className="field__hint">{selectedProjectData.description}</p>
                  <small>
                    {selectedProjectData.downloads.toLocaleString()} загрузок ·{" "}
                    {selectedProjectData.categories.join(", ")}
                  </small>
                </div>
              </header>
            ) : null}
            <div className="card__title">Совместимые стабильные версии</div>
            {versions.isPending ? <p className="field__hint">Загружаем список версий…</p> : null}
            {versions.isError ? (
              <p className="field__error" role="alert">
                {versions.error.message}
              </p>
            ) : null}
            {versions.data?.length === 0 ? (
              <p className="field__hint">
                Нет стабильной версии для выбранной версии Minecraft и загрузчика.
              </p>
            ) : null}
            {versions.data?.length ? (
              <>
                {!showInstallConfirmation ? (
                  <label className="field" style={{ maxWidth: 560 }}>
                    <span className="field__label">Версия</span>
                    <select
                      value={selectedVersion}
                      onChange={(event) => {
                        setSelectedVersion(event.currentTarget.value);
                        setSelectedOptionalDependencies(null);
                        setInstallMode("all");
                        setShowInstallConfirmation(false);
                      }}
                    >
                      <option value="">Выберите совместимую версию</option>
                      {versions.data.map((version) => (
                        <option key={version.id} value={version.id}>
                          {version.name} · {version.version_number}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
                {pickedVersion ? (
                  <>
                    {installPreview.isError ? (
                      <p role="alert" className="field__error">
                        Не удалось подготовить план установки: {installPreview.error.message}
                      </p>
                    ) : null}
                    {!showInstallConfirmation ? (
                      <>
                        <p className="field__hint">
                          Перед загрузкой можно проверить состав и выбрать, ставить ли зависимости.
                        </p>
                        {pickedVersion.dependencies.filter(
                          (item) => item.dependency_type === "required",
                        ).length ? (
                          <p className="field__hint">
                            Требуются проекты:{" "}
                            {pickedVersion.dependencies
                              .filter((item) => item.dependency_type === "required")
                              .map(dependencyLabel)
                              .join(", ")}
                            .
                          </p>
                        ) : null}
                        {pickedVersion.dependencies.some(
                          (item) => item.dependency_type === "incompatible",
                        ) ? (
                          <p className="field__error">
                            Эта версия содержит несовместимость и не будет установлена.
                          </p>
                        ) : null}
                        {pickedVersion.dependencies.some(
                          (item) =>
                            item.dependency_type === "required" ||
                            item.dependency_type === "optional",
                        ) ? (
                          <fieldset className="field">
                            <legend className="field__label">Состав установки</legend>
                            <label className="form-row">
                              <input
                                type="radio"
                                name="modrinth-install-mode"
                                checked={installMode === "all"}
                                disabled={install.isPending}
                                onChange={() => {
                                  setInstallMode("all");
                                  setShowInstallConfirmation(false);
                                }}
                              />
                              <span>Со всеми зависимостями (рекомендуется)</span>
                            </label>
                            <label className="form-row">
                              <input
                                type="radio"
                                name="modrinth-install-mode"
                                checked={installMode === "only"}
                                disabled={install.isPending}
                                onChange={() => {
                                  setInstallMode("only");
                                  setShowInstallConfirmation(false);
                                }}
                              />
                              <span>
                                Только выбранный проект
                                <small className="field__hint">
                                  {" "}
                                  зависимости не установятся, проект может не заработать
                                </small>
                              </span>
                            </label>
                          </fieldset>
                        ) : null}
                      </>
                    ) : null}
                    {installPreview.isPending ? (
                      <p className="field__hint">Проверяем зависимости и размер загрузки…</p>
                    ) : null}
                    {installPreview.data ? (
                      <section className="modrinth-install-plan" aria-label="План установки">
                        <h3>Будут установлены файлы</h3>
                        <ul>
                          {installPreview.data.files.map((file) => (
                            <li key={`${file.filename}:${file.sha512}`}>
                              <strong>
                                {file.project_name} · {file.version_number}
                              </strong>
                              {file.optional_dependency
                                ? " · дополнительный мод"
                                : file.required_dependency
                                  ? " · обязательная зависимость"
                                  : " · выбранный проект"}
                              {file.prerelease ? " · beta" : ""}
                              <br />
                              <code>{file.filename}</code> · {formatBytes(file.size)}
                              <br />
                              <small title={file.sha512}>SHA-512: {file.sha512}</small>
                            </li>
                          ))}
                        </ul>
                        <p className="field__hint">
                          Совместимость: Minecraft {profile.game} · {loader ?? "без загрузчика"}.
                          Общий размер: {formatBytes(installPreview.data.total_bytes)}. Установка
                          пойдёт в{" "}
                          {projectType === "mod"
                            ? "mods"
                            : projectType === "shader"
                              ? "shaderpacks"
                              : "resourcepacks"}{" "}
                          инстанса «{instance?.name}».
                        </p>
                      </section>
                    ) : null}
                    {showInstallConfirmation ? (
                      <section
                        className="modrinth-install-plan"
                        aria-label="Дополнения к установке"
                      >
                        <h3>Проверьте состав установки</h3>
                        {installPreview.isPending ? (
                          <p className="field__hint">Обновляем проверенный список файлов…</p>
                        ) : null}
                        {!includeDependencies ? (
                          <p className="field__hint">
                            Зависимости не будут установлены. Проверьте состав и общий размер выше.
                          </p>
                        ) : !installPreview.isPending && optionalDependencies.length ? (
                          <fieldset className="field">
                            <legend className="field__label">
                              Совместимые дополнения, выбраны автоматически
                            </legend>
                            {optionalDependencies.map((dependency) => (
                              <label
                                className="form-row"
                                key={dependency.id}
                                style={{ alignItems: "start", marginTop: "var(--space-2)" }}
                              >
                                <input
                                  type="checkbox"
                                  checked={
                                    dependency.required ||
                                    (dependency.available &&
                                      (selectedOptionalDependencies === null ||
                                        selectedOptionalDependencies.includes(dependency.id)))
                                  }
                                  disabled={
                                    !dependency.available ||
                                    dependency.required ||
                                    install.isPending
                                  }
                                  onChange={(event) => {
                                    const selected =
                                      selectedOptionalDependencies ??
                                      optionalDependencies
                                        .filter((item) => item.available)
                                        .map((item) => item.id);
                                    setSelectedOptionalDependencies(
                                      event.currentTarget.checked
                                        ? [...selected, dependency.id]
                                        : selected.filter((id) => id !== dependency.id),
                                    );
                                  }}
                                />
                                <span>
                                  <strong>
                                    {dependency.project_name}
                                    {dependency.version_number
                                      ? ` · ${dependency.version_number}`
                                      : ""}
                                  </strong>
                                  {dependency.required ? (
                                    <small className="field__hint">
                                      {" "}
                                      Уже требуется другой выбранной зависимостью.
                                    </small>
                                  ) : null}
                                  {dependency.unavailable_reason ? (
                                    <small className="field__error">
                                      {" "}
                                      {dependency.unavailable_reason}
                                    </small>
                                  ) : null}
                                </span>
                              </label>
                            ))}
                          </fieldset>
                        ) : !installPreview.isPending ? (
                          <p className="field__hint">Для этой версии дополнений нет.</p>
                        ) : null}
                        {includeDependencies ? (
                          <p className="field__hint">
                            Обязательные зависимости останутся в установке. Проверьте состав и общий
                            размер выше.
                          </p>
                        ) : null}
                        <div className="form-row">
                          <Button
                            disabled={install.isPending}
                            onClick={() => setShowInstallConfirmation(false)}
                          >
                            Назад
                          </Button>
                          <Button
                            variant="primary"
                            busy={install.isPending}
                            disabled={
                              gameRunning ||
                              !instance ||
                              !selectedVersion ||
                              !installPreview.data ||
                              installPreview.isPending ||
                              installPreview.isError ||
                              (projectType === "mod" &&
                                (snapshots.isPending || snapshots.isError)) ||
                              pickedVersion.dependencies.some(
                                (item) => item.dependency_type === "incompatible",
                              )
                            }
                            onClick={() => install.mutate()}
                          >
                            Установить {includeDependencies ? "выбранное" : "только проект"}
                          </Button>
                        </div>
                      </section>
                    ) : (
                      <Button
                        variant="primary"
                        disabled={
                          gameRunning ||
                          !instance ||
                          !selectedVersion ||
                          !installPreview.data ||
                          installPreview.isPending ||
                          installPreview.isError ||
                          (projectType === "mod" && (snapshots.isPending || snapshots.isError)) ||
                          pickedVersion.dependencies.some(
                            (item) => item.dependency_type === "incompatible",
                          )
                        }
                        onClick={() => {
                          setShowInstallConfirmation(true);
                          setSelectedOptionalDependencies(
                            optionalDependencies.length
                              ? optionalDependencies
                                  .filter((dependency) => dependency.available)
                                  .map((dependency) => dependency.id)
                              : null,
                          );
                        }}
                      >
                        Установить в {instance?.name} ·{" "}
                        {projectType === "mod"
                          ? "mods"
                          : projectType === "shader"
                            ? "shaderpacks"
                            : "resourcepacks"}
                      </Button>
                    )}
                  </>
                ) : null}
              </>
            ) : null}
          </div>
        ) : null}
        {install.isError ? (
          <div role="alert" className="field__error">
            <p>{install.error.message}</p>
            {failedInstallSnapshotId ? (
              <Button
                variant="danger"
                disabled={gameRunning || restore.isPending}
                busy={restore.isPending && restore.variables === failedInstallSnapshotId}
                onClick={() => {
                  if (
                    window.confirm(
                      "Установка завершилась с ошибкой. Вернуть файлы mods и config из снимка, созданного перед этой попыткой? Текущее состояние также будет сохранено.",
                    )
                  ) {
                    restore.mutate(failedInstallSnapshotId);
                    setFailedInstallSnapshotId(null);
                  }
                }}
              >
                Восстановить снимок до неудачной установки
              </Button>
            ) : null}
          </div>
        ) : null}
        {snapshotRecoveryError ? (
          <p role="alert" className="field__error">
            Не удалось найти снимок для возможного отката: {snapshotRecoveryError}
          </p>
        ) : null}
        {install.data ? (
          <p className="field__hint">
            Установлено: {install.data.installed.join(", ") || "файлы уже присутствовали"}
            {install.data.already_installed.length
              ? `. Уже были: ${install.data.already_installed.join(", ")}`
              : ""}
            {install.data.snapshot
              ? `. Снимок до установки сохранён (${install.data.snapshot.files} файлов).`
              : ""}
          </p>
        ) : null}
        {instance && projectType === "mod" ? (
          <section className="card" style={{ marginTop: "var(--space-4)" }}>
            <div className="card__title">MinSafeUpdate · снимки модов и конфигурации</div>
            <p className="field__hint">
              Перед каждой установкой модов лаунчер сохраняет папки mods и config. Снимок можно
              восстановить, пока игра закрыта.
            </p>
            <p className="field__hint">
              При создании нового снимка оставляем не более 10 на инстанс. Выбранный для отката
              снимок и новая копия текущего состояния сохраняются.
            </p>
            {snapshots.isError ? (
              <p role="alert" className="field__error">
                {snapshots.error.message}
              </p>
            ) : null}
            {!snapshots.isPending && snapshots.data?.length === 0 ? (
              <p className="field__hint">Снимков пока нет.</p>
            ) : null}
            {!snapshots.isPending && !snapshots.isError && snapshots.data?.length ? (
              <p className="field__hint">
                История снимков: {snapshots.data.length} ·{" "}
                {formatBytes(
                  snapshots.data.reduce((total, snapshot) => total + snapshot.size_bytes, 0),
                )}
              </p>
            ) : null}
            {snapshots.data?.map((snapshot) => (
              <div
                className="form-row"
                key={snapshot.id}
                style={{ justifyContent: "space-between" }}
              >
                <span>
                  {new Date(snapshot.created_at).toLocaleString()} · {snapshot.files} файлов ·{" "}
                  {(snapshot.size_bytes / (1024 * 1024)).toFixed(1)} MiB
                </span>
                <Button
                  variant="danger"
                  busy={restore.isPending && restore.variables === snapshot.id}
                  disabled={gameRunning || restore.isPending}
                  onClick={() => {
                    if (
                      window.confirm(
                        "Восстановить этот снимок? Текущие папки mods и config также сохранятся в новом снимке.",
                      )
                    )
                      restore.mutate(snapshot.id);
                  }}
                >
                  Откатить
                </Button>
              </div>
            ))}
            {restore.isError ? (
              <p role="alert" className="field__error">
                {restore.error.message}
              </p>
            ) : null}
            {restore.isSuccess ? (
              <p className="field__hint">
                Снимок восстановлен; перед откатом сохранено текущее состояние.
              </p>
            ) : null}
          </section>
        ) : null}
      </section>
    </div>
  );
}

function parseVersion(versionId: string): { game: string; loader: string } {
  for (const loader of ["fabric", "quilt"]) {
    const prefix = `${loader}-loader-`;
    if (versionId.startsWith(prefix)) {
      const game = versionId.slice(versionId.lastIndexOf("-") + 1);
      if (game) return { game, loader };
    }
  }
  for (const loader of ["neoforge", "forge", "fabric", "quilt"]) {
    const index = versionId.indexOf(`-${loader}-`);
    if (index > 0) return { game: versionId.slice(0, index), loader };
  }
  return { game: versionId, loader: "vanilla" };
}

function dependencyLabel(dependency: {
  project_id: string | null;
  version_id: string | null;
  file_name: string | null;
}): string {
  return (
    dependency.project_id ?? dependency.version_id ?? dependency.file_name ?? "неизвестный проект"
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КиБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МиБ`;
}
