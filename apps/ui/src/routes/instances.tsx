/**
 * The screen of the instances.
 *
 * An instance is a world with its own directory: its saves, its mods
 * and its resource packs. Removing an instance from the launcher does
 * **not** remove the directory — the world of a player is worth more
 * than the tidiness of a launcher.
 */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { scenePosters } from "@minlauncher/visuals";
import { useEffect, useRef, useState } from "react";

import { Button } from "../components/Button";
import { EmptyState, ErrorState, LoadingState } from "../components/States";
import {
  createInstance,
  createModloaderInstance,
  checkInstanceFiles,
  importForgeInstance,
  installPerformanceMods,
  installVersion,
  listInstances,
  listModloaderVersions,
  listVersions,
  recommendInstanceHeap,
  removeInstance,
  repairInstanceFiles,
  setInstanceHeapLimit,
  toCommandError,
} from "../ipc/client";
import { queryKeys } from "../ipc/queries";
import type { Instance, ModloaderVersion } from "../ipc/types";

/** The screen of the instances. */
export function InstancesRoute() {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [versionId, setVersionId] = useState("");
  const [modloaderName, setModloaderName] = useState("");
  const [modloader, setModloader] = useState<
    "forge" | "fabric" | "neoforge" | "quilt" | "legacyfabric"
  >("fabric");
  const [modloaderGameVersion, setModloaderGameVersion] = useState("");
  const [modloaderBuild, setModloaderBuild] = useState("");
  const [removingId, setRemovingId] = useState<string | null>(null);
  const removalDialog = useRef<HTMLDialogElement>(null);

  const instances = useQuery({
    queryKey: queryKeys.instances(),
    queryFn: listInstances,
  });

  const versions = useQuery({
    queryKey: queryKeys.versions(),
    queryFn: listVersions,
  });

  const modloaderCatalog = useQuery({
    queryKey: queryKeys.modloaders(),
    queryFn: listModloaderVersions,
    staleTime: 6 * 60 * 60 * 1000,
  });

  const create = useMutation({
    mutationFn: () => createInstance(name.trim(), versionId),
    onSuccess: () => {
      setName("");
      void queryClient.invalidateQueries({ queryKey: queryKeys.instances() });
    },
  });

  const createModded = useMutation({
    mutationFn: () =>
      createModloaderInstance({
        name: modloaderName.trim(),
        minecraft_version: selectedModloaderVersion,
        loader: modloader,
        loader_version: selectedModloaderBuild,
      }),
    onSuccess: () => {
      setModloaderName("");
      void queryClient.invalidateQueries({ queryKey: queryKeys.instances() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.versions() });
    },
  });

  const remove = useMutation({
    mutationFn: removeInstance,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.instances() });
    },
  });

  const [importProfileId, setImportProfileId] = useState("Forge 1.20.1");
  const importForge = useMutation({
    mutationFn: async () => {
      const profileId = importProfileId.trim() || "Forge 1.20.1";
      return importForgeInstance(profileId, `${profileId} · MinLauncher`);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.instances() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.versions() });
    },
  });

  const installFpsBundle = useMutation({ mutationFn: installPerformanceMods });
  const checkRepair = useMutation({ mutationFn: checkInstanceFiles });
  const repair = useMutation({ mutationFn: repairInstanceFiles });

  const installed = (versions.data?.versions ?? []).filter((version) => version.installed);
  const loaderBuildsOf = (entry: ModloaderVersion): string[] =>
    modloader === "forge"
      ? entry.forge_versions?.length
        ? entry.forge_versions
        : entry.forge_maven_version
          ? [entry.forge_maven_version]
          : []
      : modloader === "fabric"
        ? entry.fabric_loaders?.length
          ? entry.fabric_loaders
          : entry.fabric_loader
            ? [entry.fabric_loader]
            : []
        : modloader === "neoforge"
          ? entry.neoforge_versions?.length
            ? entry.neoforge_versions
            : entry.neoforge_version
              ? [entry.neoforge_version]
              : []
          : modloader === "quilt"
            ? entry.quilt_loaders?.length
              ? entry.quilt_loaders
              : entry.quilt_loader
                ? [entry.quilt_loader]
                : []
            : entry.legacy_fabric_loaders?.length
              ? entry.legacy_fabric_loaders
              : entry.legacy_fabric_loader
                ? [entry.legacy_fabric_loader]
                : [];
  const availableModloaderVersions = (modloaderCatalog.data?.versions ?? []).filter((entry) =>
    loaderBuildsOf(entry).length > 0,
  );
  const selectedModloaderVersion = availableModloaderVersions.some(
    (entry) => entry.minecraft_version === modloaderGameVersion,
  )
    ? modloaderGameVersion
    : (availableModloaderVersions[0]?.minecraft_version ?? "");
  const selectedModloader = availableModloaderVersions.find(
    (entry) => entry.minecraft_version === selectedModloaderVersion,
  );
  const selectedModloaderBuilds = selectedModloader ? loaderBuildsOf(selectedModloader) : [];
  const selectedModloaderBuild = selectedModloaderBuilds.includes(modloaderBuild)
    ? modloaderBuild
    : (selectedModloaderBuilds[0] ?? "");
  const removing = instances.data?.instances.find((instance) => instance.id === removingId);

  useEffect(() => {
    const dialog = removalDialog.current;
    if (removing && dialog && !dialog.open) dialog.showModal();
    if (!removing && dialog?.open) dialog.close();
  }, [removing]);

  if (instances.isPending) {
    return <LoadingState label="Читаем инстансы…" />;
  }

  if (instances.isError) {
    return <ErrorState error={instances.error} />;
  }

  return (
    <div className="screen instances-screen">
      <div className="screen__header">
        <div>
          <div className="screen__eyebrow">Твои миры и сборки</div>
          <h1 className="screen__title">Инстансы</h1>
          <p className="screen__subtitle">
            У каждого инстанса своя папка с мирами, модами и ресурспаками
          </p>
        </div>
      </div>

      <div className="instances-tools">
        <section className="card">
          <div className="card__title">Новый инстанс</div>

          <form
            className="form-row"
            onSubmit={(event) => {
              event.preventDefault();
              if (name.trim() && versionId) {
                create.mutate();
              }
            }}
          >
            <div className="field" style={{ flex: 1 }}>
              <label className="field__label" htmlFor="instance-name">
                Название
              </label>
              <input
                id="instance-name"
                name="instanceName"
                autoComplete="off"
                className="input"
                placeholder="Например, мой мир…"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </div>

            <div className="field" style={{ flex: 1 }}>
              <label className="field__label" htmlFor="instance-version">
                Версия
              </label>
              <select
                id="instance-version"
                name="instanceVersion"
                className="input"
                value={versionId}
                onChange={(event) => setVersionId(event.target.value)}
              >
                <option value="">—</option>
                {installed.map((version) => (
                  <option key={version.id} value={version.id}>
                    {version.id}
                  </option>
                ))}
              </select>
            </div>

            <Button type="submit" busy={create.isPending} disabled={!name.trim() || !versionId}>
              Создать
            </Button>
          </form>

          {create.isError ? (
            <p
              role="alert"
              aria-live="polite"
              className="field__error"
              style={{ marginTop: "var(--space-3)" }}
            >
              {toCommandError(create.error).message}
            </p>
          ) : null}
        </section>

        <section className="card">
          <div className="card__title">Установить загрузчик модов</div>
          <p className="instances-tools__description">
            Выбери стабильный релиз Minecraft. Лаунчер установит только этот профиль и создаст для
            него отдельную папку.
          </p>
          <form
            className="form-row"
            onSubmit={(event) => {
              event.preventDefault();
              if (modloaderName.trim() && selectedModloaderVersion) createModded.mutate();
            }}
          >
            <div className="field" style={{ flex: 1 }}>
              <label className="field__label" htmlFor="modloader-instance-name">
                Название инстанса
              </label>
              <input
                id="modloader-instance-name"
                className="input"
                autoComplete="off"
                placeholder="Например, Fabric с модами"
                value={modloaderName}
                onChange={(event) => setModloaderName(event.target.value)}
              />
            </div>
            <div className="field" style={{ flex: 1 }}>
              <label className="field__label" htmlFor="modloader-kind">
                Загрузчик
              </label>
              <select
                id="modloader-kind"
                className="input"
                value={modloader}
                onChange={(event) => {
                  setModloader(
                    event.target.value as
                      | "forge"
                      | "fabric"
                      | "neoforge"
                      | "quilt"
                      | "legacyfabric",
                  );
                  setModloaderGameVersion("");
                  setModloaderBuild("");
                }}
              >
                <option value="fabric">Fabric</option>
                <option value="forge">Forge</option>
                <option value="neoforge">NeoForge</option>
                <option value="quilt">Quilt</option>
                <option value="legacyfabric">Legacy Fabric</option>
              </select>
            </div>
            <div className="field" style={{ flex: 1 }}>
              <label className="field__label" htmlFor="modloader-game-version">
                Minecraft
              </label>
              <select
                id="modloader-game-version"
                className="input"
                value={selectedModloaderVersion}
                onChange={(event) => setModloaderGameVersion(event.target.value)}
                disabled={modloaderCatalog.isPending || availableModloaderVersions.length === 0}
              >
                {availableModloaderVersions.map((entry) => (
                  <option key={entry.minecraft_version} value={entry.minecraft_version}>
                    {entry.minecraft_version}
                  </option>
                ))}
              </select>
            </div>
            <div className="field" style={{ flex: 1 }}>
              <label className="field__label" htmlFor="modloader-build">
                Билд загрузчика
              </label>
              <select
                id="modloader-build"
                className="input"
                value={selectedModloaderBuild}
                onChange={(event) => setModloaderBuild(event.target.value)}
                disabled={selectedModloaderBuilds.length === 0}
              >
                {selectedModloaderBuilds.map((build) => (
                  <option key={build} value={build}>
                    {build}
                  </option>
                ))}
              </select>
            </div>
            <Button
              type="submit"
              variant="primary"
              busy={createModded.isPending}
              disabled={
                !modloaderName.trim() || !selectedModloaderVersion || modloaderCatalog.isPending
              }
            >
              {createModded.isPending ? "Установка…" : "Установить"}
            </Button>
          </form>
          <p className="field__hint" style={{ marginTop: "var(--space-3)" }}>
            {modloaderCatalog.isPending
              ? "Проверяем доступные версии…"
              : selectedModloader && selectedModloaderBuild
                ? modloader === "fabric"
                  ? `Fabric Loader ${selectedModloaderBuild}` +
                    (selectedModloader.fabric_api_version
                      ? ` · Fabric API ${selectedModloader.fabric_api_version}`
                      : "")
                  : modloader === "forge"
                    ? `Forge ${selectedModloaderBuild}`
                    : modloader === "neoforge"
                      ? `NeoForge ${selectedModloaderBuild}`
                      : modloader === "quilt"
                        ? `Quilt ${selectedModloaderBuild}`
                        : `Legacy Fabric ${selectedModloaderBuild}`
                : "Для этого загрузчика нет совместимых стабильных релизов."}
          </p>
          {modloaderCatalog.isError ? (
            <p role="alert" aria-live="polite" className="field__error">
              Не удалось загрузить каталог версий: {toCommandError(modloaderCatalog.error).message}
            </p>
          ) : null}
          {createModded.isError ? (
            <p role="alert" aria-live="polite" className="field__error">
              {toCommandError(createModded.error).message}
            </p>
          ) : null}
        </section>

        <section className="card instances-tools__import">
          <div className="card__title">Перенести профиль Forge</div>
          <p className="instances-tools__description">
            Создать отдельную копию профиля, модов, настроек и миров. Исходная папка Minecraft
            останется нетронутой. В копию можно поставить проверенный набор Forge‑оптимизаций.
          </p>
          <div className="field" style={{ flex: 1 }}>
            <label className="field__label" htmlFor="import-forge-profile">
              Профиль в исходной установке
            </label>
            <input
              id="import-forge-profile"
              className="input"
              autoComplete="off"
              value={importProfileId}
              onChange={(event) => setImportProfileId(event.target.value)}
            />
          </div>
          <Button
            variant="primary"
            busy={importForge.isPending}
            onClick={() => importForge.mutate()}
          >
            {importForge.isPending ? "Подготовка Forge…" : "Импортировать профиль"}
          </Button>
          {importForge.isError ? (
            <p
              role="alert"
              aria-live="polite"
              className="field__error"
              style={{ marginTop: "var(--space-3)" }}
            >
              {toCommandError(importForge.error).message}
            </p>
          ) : null}
        </section>
      </div>

      {instances.data.instances.length === 0 ? (
        <EmptyState
          title="Инстансов нет"
          description="Создайте инстанс, чтобы у каждой версии была своя папка."
        />
      ) : (
        <div className="instance-grid">
          {instances.data.instances.map((instance, index) => (
            <article className="instance-card" key={instance.id}>
              <div
                className={`instance-card__art instance-card__art--${index % 3}`}
                aria-hidden="true"
              >
                <img
                  src={[scenePosters.island, scenePosters.cave, scenePosters.portal][index % 3]}
                  alt=""
                />
                <small>{instance.version_id.includes("forge") ? "FORGE" : "MINECRAFT"}</small>
              </div>
              <div className="instance-card__body">
                <span className="badge">{instance.version_id}</span>
                <h2>{instance.name}</h2>
                <p className="instance-card__path selectable" title={instance.game_dir}>
                  {instance.game_dir}
                </p>
                <div className="instance-card__actions">
                  <Button
                    busy={checkRepair.isPending && checkRepair.variables === instance.id}
                    disabled={repair.isPending}
                    onClick={() => checkRepair.mutate(instance.id)}
                    title="Проверить файлы Minecraft по хешам из манифеста Mojang"
                  >
                    Проверить файлы
                  </Button>
                  {checkRepair.data?.instance_id === instance.id &&
                  checkRepair.data.issues.length > 0 ? (
                    <Button
                      variant="primary"
                      busy={repair.isPending && repair.variables === instance.id}
                      disabled={checkRepair.isPending}
                      onClick={() => repair.mutate(instance.id)}
                    >
                      Восстановить · {checkRepair.data.issues.length}
                    </Button>
                  ) : null}
                  {instance.version_id.startsWith("1.20.1-forge-") ? (
                    <Button
                      busy={
                        installFpsBundle.isPending && installFpsBundle.variables === instance.id
                      }
                      onClick={() => installFpsBundle.mutate(instance.id)}
                      title="Установить Embeddium и совместимые клиентские оптимизации в копию"
                    >
                      FPS‑моды
                    </Button>
                  ) : (
                    <span className="field__hint">Отдельная папка игры</span>
                  )}
                  <Button
                    variant="ghost"
                    onClick={() => setRemovingId(instance.id)}
                    title="Убрать из лаунчера, папка останется"
                  >
                    Убрать
                  </Button>
                </div>
                <InstanceMinBoost
                  key={`${instance.id}:${instance.jvm_args ?? ""}`}
                  instance={instance}
                />
              </div>
            </article>
          ))}
        </div>
      )}

      {installFpsBundle.isSuccess ? (
        <p className="field__hint">
          FPS‑набор готов: {installFpsBundle.data.installed.length} установлено,{" "}
          {installFpsBundle.data.already_present.length} уже было. Он действует только в инстансе{" "}
          {installFpsBundle.data.instance_id}.
        </p>
      ) : null}
      {checkRepair.isSuccess ? (
        <p className="field__hint">
          {checkRepair.data.instance_name}: проверено {checkRepair.data.checked_files} файлов,
          проблем найдено {checkRepair.data.issues.length}.
          {checkRepair.data.issues.length
            ? ` ${checkRepair.data.issues
                .slice(0, 5)
                .map((issue) => issue.file_name)
                .join(", ")}`
            : " Файлы соответствуют манифесту."}
        </p>
      ) : null}
      {repair.isSuccess ? (
        <p className="field__hint">
          Восстановлено файлов: {repair.data.repaired_files}; загружено{" "}
          {repair.data.bytes_downloaded} байт.
        </p>
      ) : null}
      {checkRepair.isError || repair.isError ? (
        <p role="alert" aria-live="polite" className="field__error">
          {toCommandError(checkRepair.error ?? repair.error).message}
        </p>
      ) : null}
      {installFpsBundle.isError ? (
        <p role="alert" aria-live="polite" className="field__error">
          {toCommandError(installFpsBundle.error).message}
        </p>
      ) : null}

      {remove.isError ? (
        <p role="alert" aria-live="polite" className="field__error">
          {toCommandError(remove.error).message}
        </p>
      ) : null}
      <dialog
        ref={removalDialog}
        className="confirm-dialog"
        aria-labelledby="remove-instance-title"
        onCancel={() => setRemovingId(null)}
        onClose={() => setRemovingId(null)}
      >
        <div className="confirm-dialog__content">
          <span className="confirm-dialog__icon" aria-hidden="true">
            !
          </span>
          <h2 className="confirm-dialog__title" id="remove-instance-title">
            Убрать инстанс?
          </h2>
          <p className="confirm-dialog__description">
            Запись «{removing?.name}» исчезнет из лаунчера. Папка, миры и моды останутся на диске.
          </p>
          <div className="confirm-dialog__actions">
            <Button variant="ghost" onClick={() => setRemovingId(null)}>
              Оставить
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                if (removingId) remove.mutate(removingId);
                setRemovingId(null);
              }}
            >
              Убрать запись
            </Button>
          </div>
        </div>
      </dialog>
    </div>
  );
}

function InstanceMinBoost({ instance }: { instance: Instance }) {
  const queryClient = useQueryClient();
  const [heapInput, setHeapInput] = useState(() => instanceHeapMib(instance.jvm_args));
  const recommendation = useMutation({ mutationFn: () => recommendInstanceHeap(instance.id) });
  const saveHeap = useMutation({
    mutationFn: (heapLimitMib: number | null) => setInstanceHeapLimit(instance.id, heapLimitMib),
    onSuccess: (updated) => {
      setHeapInput(instanceHeapMib(updated.jvm_args));
      void queryClient.invalidateQueries({ queryKey: queryKeys.instances() });
    },
  });

  return (
    <details className="instance-minboost">
      <summary>MinBoost · память Java</summary>
      <form
        className="form-row"
        onSubmit={(event) => {
          event.preventDefault();
          const value = Number(heapInput);
          if (Number.isInteger(value) && value >= 512 && value <= 65_536 && value % 256 === 0) {
            saveHeap.mutate(value);
          }
        }}
      >
        <label className="field" style={{ flex: 1 }}>
          <span className="field__label">Максимальный heap (MiB)</span>
          <input
            className="input"
            type="number"
            min={512}
            max={65_536}
            step={256}
            inputMode="numeric"
            value={heapInput}
            onChange={(event) => setHeapInput(event.target.value)}
          />
        </label>
        <Button type="submit" busy={saveHeap.isPending} disabled={!heapInput}>
          Сохранить
        </Button>
        <Button
          type="button"
          variant="ghost"
          busy={saveHeap.isPending}
          onClick={() => saveHeap.mutate(null)}
        >
          Авто
        </Button>
      </form>
      <Button
        type="button"
        variant="ghost"
        busy={recommendation.isPending}
        onClick={() => recommendation.mutate()}
      >
        Подобрать по замерам
      </Button>
      <p className="field__hint">
        При выборе «Авто» MinBoost применит подтверждённый heap при запуске. Пока сопоставимых
        замеров для этого инстанса и компьютера нет, останется значение версии игры.
      </p>
      {recommendation.isSuccess ? (
        recommendation.data.recommendation ? (
          <div className="field__hint" role="status">
            По медиане {recommendation.data.recommendation.candidates_compared} heap-вариантов и{" "}
            {recommendation.data.recommendation.runs_for_candidate} повторов:{" "}
            {formatHeapMib(recommendation.data.recommendation.heap_limit_mib)}. Средний FPS{" "}
            {recommendation.data.recommendation.median_average_fps.toFixed(1)}, 1% low{" "}
            {recommendation.data.recommendation.median_one_percent_low_fps.toFixed(1)}.
            <Button
              type="button"
              variant="primary"
              disabled={saveHeap.isPending}
              onClick={() => saveHeap.mutate(recommendation.data.recommendation!.heap_limit_mib)}
            >
              Применить
            </Button>
          </div>
        ) : (
          <p className="field__hint" role="status">
            Пока недостаточно сопоставимых замеров: нужно не менее{" "}
            {recommendation.data.required_runs_per_candidate} повторов для каждого из двух
            heap-вариантов в этом инстансе, сцене и на этом компьютере.
          </p>
        )
      ) : null}
      {recommendation.isError ? (
        <p className="field__error" role="alert">
          {toCommandError(recommendation.error).message}
        </p>
      ) : null}
      {saveHeap.isError ? (
        <p className="field__error" role="alert">
          {toCommandError(saveHeap.error).message}
        </p>
      ) : null}
    </details>
  );
}

function instanceHeapMib(raw: string | null): string {
  if (!raw) return "";
  try {
    const value = (JSON.parse(raw) as { max_heap?: unknown }).max_heap;
    if (typeof value !== "string") return "";
    const match = /^(\d+)([KMG])?$/i.exec(value);
    if (!match) return "";
    const amount = Number(match[1]);
    const suffix = match[2]?.toUpperCase();
    const mib = suffix === "G" ? amount * 1024 : suffix === "K" ? Math.ceil(amount / 1024) : amount;
    return String(mib);
  } catch {
    return "";
  }
}

function formatHeapMib(value: number): string {
  return value % 1024 === 0 ? `${value / 1024} GiB` : `${value} MiB`;
}
