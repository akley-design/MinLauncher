/** Checks for a launcher update at startup and offers a signed install. */

import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { Button } from "../components/Button";
import { onUpdateDownloadEvent } from "../ipc/events";
import { checkForUpdate, downloadUpdate, installUpdate, toCommandError } from "../ipc/client";
import { queryKeys } from "../ipc/queries";
import { useGameStore } from "../stores/game";

export function LauncherUpdateNotice() {
  const dialog = useRef<HTMLDialogElement>(null);
  const requestedVersion = useRef<string | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [reopenAfterGame, setReopenAfterGame] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<{
    version: string;
    downloaded_bytes: number;
    total_bytes: number | null;
    ready: boolean;
  } | null>(null);
  const gameRunning = useGameStore((state) => state.running !== null);
  const update = useQuery({
    queryKey: queryKeys.launcherUpdate(),
    queryFn: checkForUpdate,
    staleTime: 60_000,
  });
  const {
    data: downloadedUpdate,
    error: downloadError,
    isError: downloadFailed,
    isPending: downloadPending,
    mutate: startDownload,
  } = useMutation({ mutationFn: downloadUpdate });
  const install = useMutation({
    mutationFn: installUpdate,
  });

  const rawJson = update.data?.raw_json;
  const version = update.data?.version;
  const available =
    update.data?.available === true &&
    rawJson !== null &&
    rawJson !== undefined &&
    version !== null;
  const downloaded =
    version !== null && version !== undefined && downloadedUpdate?.version === version;
  const currentDownloadProgress = downloadProgress?.version === version ? downloadProgress : null;
  const reopenNotice = reopenAfterGame && !gameRunning && downloaded;
  const noticeDismissed = dismissed && !reopenNotice;

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;

    void onUpdateDownloadEvent((event) => {
      if (event.version === version) setDownloadProgress(event);
    })
      .then((stop) => {
        if (active) unlisten = stop;
        else stop();
      })
      .catch((error: unknown) => {
        console.warn("Не удалось подписаться на ход загрузки обновления", error);
      });

    return () => {
      active = false;
      unlisten?.();
    };
  }, [version]);

  useEffect(() => {
    if (!available || !version || rawJson === null || rawJson === undefined) {
      requestedVersion.current = null;
      return;
    }
    if (downloaded || downloadPending || requestedVersion.current === version) return;

    requestedVersion.current = version;
    startDownload(rawJson);
  }, [available, downloadPending, downloaded, rawJson, startDownload, version]);

  useEffect(() => {
    if (available && !noticeDismissed && !dialog.current?.open) dialog.current?.showModal();
    if ((!available || noticeDismissed) && dialog.current?.open) dialog.current.close();
  }, [available, noticeDismissed]);

  function dismissNotice() {
    setDismissed(true);
    setReopenAfterGame(gameRunning);
  }

  function retryDownload() {
    if (!available || !version || rawJson === null || rawJson === undefined) return;
    requestedVersion.current = version;
    startDownload(rawJson);
  }

  return (
    <dialog
      ref={dialog}
      className="confirm-dialog"
      aria-labelledby="launcher-update-title"
      onCancel={dismissNotice}
      onClose={dismissNotice}
    >
      <div className="confirm-dialog__content">
        <h2 className="confirm-dialog__title" id="launcher-update-title">
          Обновление MinLauncher {update.data?.version}
        </h2>
        {update.data?.notes ? (
          <p className="confirm-dialog__description" style={{ whiteSpace: "pre-wrap" }}>
            {update.data.notes}
          </p>
        ) : (
          <p className="confirm-dialog__description">Описание обновления не указано.</p>
        )}
        {downloadPending ? (
          <div className="field__hint" aria-live="polite">
            <p>Загружаем обновление в фоне…</p>
            <progress
              aria-label="Загрузка обновления"
              max={currentDownloadProgress?.total_bytes || undefined}
              value={
                currentDownloadProgress?.total_bytes
                  ? currentDownloadProgress.downloaded_bytes
                  : undefined
              }
            />
          </div>
        ) : null}
        {downloaded ? (
          <div className="field__hint" role="status">
            <p>Подписанное обновление {version} загружено и готово к установке.</p>
            <p>После нажатия лаунчер закроется и перезапустится для завершения обновления.</p>
          </div>
        ) : null}
        {gameRunning && downloaded ? (
          <p className="field__hint">Закройте Minecraft, чтобы установить обновление лаунчера.</p>
        ) : null}
        {downloadFailed ? (
          <p role="alert" className="field__error">
            {toCommandError(downloadError).message}
          </p>
        ) : null}
        {install.isError ? (
          <p role="alert" className="field__error">
            {toCommandError(install.error).message}
          </p>
        ) : null}
        <div className="confirm-dialog__actions">
          <Button variant="ghost" onClick={dismissNotice}>
            Позже
          </Button>
          {downloadFailed ? (
            <Button variant="default" onClick={retryDownload}>
              Повторить загрузку
            </Button>
          ) : null}
          <Button
            variant="primary"
            busy={install.isPending}
            disabled={!downloaded || gameRunning || downloadPending}
            onClick={() => install.mutate()}
          >
            {downloaded ? "Обновить" : "Загрузка…"}
          </Button>
        </div>
      </div>
    </dialog>
  );
}
