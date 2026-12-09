/**
 * The screen of the versions.
 *
 * The list comes from the database, not from the network: a launcher
 * that has to reach the internet before it can show anything is a
 * launcher that is slow every single time it is opened. The button
 * "Обновить" asks the backend to fetch the manifest, and the list
 * changes under the player's fingers while the network answers.
 *
 * The button "Установить" starts an installation. The installation
 * takes minutes, so its progress is shown in the frame of the launcher
 * and not only here — the player can go to another screen while the
 * files come in.
 */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { Button } from "../components/Button";
import { EmptyState, ErrorState, LoadingState } from "../components/States";
import { installVersion, listVersions, refreshManifest, toCommandError } from "../ipc/client";
import { queryKeys, useLaunchGame } from "../ipc/queries";
import type { VersionKind } from "../ipc/types";
import { formatBytes, formatTime } from "../lib/format";
import { useGameStore } from "../stores/game";
import { progressOf, useInstallStore } from "../stores/install";

/** The screen of the versions. */
export function VersionsRoute() {
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<VersionKind | "all">("release");
  const [search, setSearch] = useState("");

  const versions = useQuery({
    queryKey: queryKeys.versions(),
    queryFn: listVersions,
  });

  const refresh = useMutation({
    mutationFn: refreshManifest,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.versions() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.manifest() });
    },
  });

  const install = useMutation({
    mutationFn: installVersion,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.versions() });
    },
  });

  // The game is started from here as well: the version the player wants
  // to play is often the one they are looking at.
  const launch = useLaunchGame();
  const running = useGameStore((state) => state.running);
  const starting = useGameStore((state) => state.starting);

  // The state of the installation is in a store of its own, because the
  // frame of the launcher shows it too.
  const installing = useInstallStore((state) => state.versionId);
  const installState = useInstallStore((state) => state);
  const progress = Math.round(progressOf(installState) * 100);

  const shown = useMemo(() => {
    const all = versions.data?.versions ?? [];
    const needle = search.trim().toLowerCase();

    return all.filter((version) => {
      // The supported range is releases 1.7.5–26.3 only: snapshots and
      // the alpha/beta eras are not offered, whatever the filter says.
      if (version.kind !== "release" || !inSupportedRange(version.id)) {
        return false;
      }
      if (filter !== "all" && version.kind !== filter) {
        return false;
      }
      if (needle && !version.id.toLowerCase().includes(needle)) {
        return false;
      }
      return true;
    });
  }, [versions.data, filter, search]);

  if (versions.isPending) {
    return <LoadingState label="Читаем список версий…" />;
  }

  if (versions.isError) {
    return <ErrorState error={versions.error} />;
  }

  return (
    <div className="screen versions-screen">
      <div className="screen__header">
        <div>
          <div className="screen__eyebrow">Библиотека игры</div>
          <h1 className="screen__title">Версии</h1>
          <p className="screen__subtitle">
            {versions.data?.installed_count ?? 0} установлено, {versions.data?.versions.length ?? 0}{" "}
            известно
          </p>
        </div>
        <div className="screen__actions">
          <Button busy={refresh.isPending} onClick={() => refresh.mutate()}>
            Обновить
          </Button>
        </div>
      </div>

      {refresh.isError ? (
        <p role="alert" aria-live="polite" className="field__error">
          {toCommandError(refresh.error).message}
        </p>
      ) : null}

      {install.isError ? (
        <p role="alert" aria-live="polite" className="field__error">
          {toCommandError(install.error).message}
        </p>
      ) : null}

      {launch.isError ? (
        <p role="alert" aria-live="polite" className="field__error">
          {toCommandError(launch.error).message}
        </p>
      ) : null}

      {installing ? (
        <div className="progress" role="status">
          <div className="progress__head">
            <span className="progress__title">Установка {installing}</span>
            <span className="progress__value">
              {installState.completed} из {installState.total} · {formatBytes(installState.bytes)} ·{" "}
              {progress}%
            </span>
          </div>
          <div
            className="progress__track"
            role="progressbar"
            aria-label={`Установка ${installing}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress}
          >
            <div className="progress__fill" style={{ width: `${progress}%` }} />
          </div>
        </div>
      ) : null}

      <div className="toolbar">
        <input
          className="input"
          name="versionSearch"
          aria-label="Поиск версии"
          autoComplete="off"
          placeholder="Например, 1.20.1…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <div className="filters">
          {(["all", "release"] as const).map((kind) => (
            <button
              key={kind}
              type="button"
              className={filter === kind ? "filters__chip filters__chip--active" : "filters__chip"}
              aria-pressed={filter === kind}
              onClick={() => setFilter(kind)}
            >
              {KIND_LABELS[kind]}
            </button>
          ))}
        </div>
      </div>

      {shown.length === 0 ? (
        <EmptyState
          title="Ничего не найдено"
          description="Измените фильтр или обновите список версий."
        />
      ) : (
        <div className="card table-panel">
          <table className="table">
            <thead>
              <tr>
                <th>Версия</th>
                <th>Тип</th>
                <th>Java</th>
                <th>Опубликована</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {shown.map((version) => (
                <tr key={version.id}>
                  <td className="mono">{version.id}</td>
                  <td>
                    <span className="badge">{KIND_LABELS[version.kind]}</span>
                  </td>
                  <td>{version.java_major ?? "—"}</td>
                  <td className="selectable">{formatTime(version.release_time)}</td>
                  <td>
                    <div className="table__actions">
                      {version.installed ? (
                        <>
                          <span className="badge badge--success">Установлена</span>
                          <Button
                            busy={launch.isPending && launch.variables === version.id}
                            disabled={Boolean(running) || starting}
                            onClick={() => launch.mutate(version.id)}
                          >
                            Играть
                          </Button>
                        </>
                      ) : (
                        <Button
                          variant="primary"
                          busy={install.isPending && installing === version.id}
                          disabled={installing !== null}
                          onClick={() => install.mutate({ version_id: version.id })}
                        >
                          Установить
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** The names of the kinds, in Russian. */
const KIND_LABELS: Record<VersionKind | "all", string> = {
  all: "Все",
  release: "Релиз",
  snapshot: "Снапшот",
  old_beta: "Старые beta",
  old_alpha: "Старые alpha",
};

/** Whether the id is a numeric release inside 1.7.5–26.3 (inclusive). */
function inSupportedRange(id: string): boolean {
  const core = id.split("-")[0] ?? id;
  const parts = core.split(".");
  if (parts.length < 2 || parts.length > 3 || !parts.every((part) => /^\d+$/.test(part))) {
    return false;
  }
  const key = parts.map((part) => Number(part));
  while (key.length < 3) key.push(0);
  const atLeast = (key[0] ?? 0) > 1 || (key[1] ?? 0) > 7 || ((key[1] ?? 0) === 7 && (key[2] ?? 0) >= 5);
  const atMost = (key[0] ?? 0) < 26 || ((key[0] ?? 0) === 26 && (key[1] ?? 0) < 3) || ((key[0] ?? 0) === 26 && (key[1] ?? 0) === 3 && (key[2] ?? 0) === 0);
  const majorOne = (key[0] ?? 0) === 1;
  return ((majorOne && atLeast) || (key[0] ?? 0) > 1) && atMost;
}
