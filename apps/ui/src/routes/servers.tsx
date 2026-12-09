/**
 * The servers of the player.
 *
 * The answer of a server is asked with the protocol of the game itself:
 * the latency, the players and the icon come from the server, not from
 * a website in between. The list lives in the database; the answer does
 * not, because a ping is only true for the moment it was taken.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { Button } from "../components/Button";
import { EmptyState, ErrorState, LoadingState } from "../components/States";
import {
  addServer,
  listAccounts,
  listHomeVersions,
  listInstances,
  listServers,
  pingServer,
  removeServer,
  setServerFavorite,
  toCommandError,
  versionSupportsQuickPlay,
} from "../ipc/client";
import { queryKeys, useLaunchGame } from "../ipc/queries";
import type { ServerEntry, ServerStatus } from "../ipc/types";
import { useGameStore } from "../stores/game";

/** How often a visible screen asks its servers again. */
const PING_INTERVAL_MS = 60_000;

/** One answer, or the reason there is none. */
interface PingState {
  status?: ServerStatus;
  error?: string;
  pending: boolean;
}

/** The colours of the `§` codes of a description. */
const MOTD_COLORS: Record<string, string> = {
  "0": "#000000",
  "1": "#0000aa",
  "2": "#00aa00",
  "3": "#00aaaa",
  "4": "#aa0000",
  "5": "#aa00aa",
  "6": "#ffaa00",
  "7": "#aaaaaa",
  "8": "#555555",
  "9": "#5555ff",
  a: "#55ff55",
  b: "#55ffff",
  c: "#ff5555",
  d: "#ff55ff",
  e: "#ffff55",
  f: "#ffffff",
};

interface MotdSegment {
  text: string;
  color?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
}

/** Split a description into the spans its `§` codes ask for. */
function parseMotd(raw: string): MotdSegment[] {
  const segments: MotdSegment[] = [];
  let style: Omit<MotdSegment, "text"> = {};
  let text = "";

  const flush = () => {
    if (text) {
      segments.push({ ...style, text });
      text = "";
    }
  };

  for (let index = 0; index < raw.length; index += 1) {
    if (raw[index] === "§" && index + 1 < raw.length) {
      flush();
      const code = raw[index + 1]!.toLowerCase();
      index += 1;
      if (code === "r") style = {};
      else if (MOTD_COLORS[code]) style = { ...style, color: MOTD_COLORS[code] };
      else if (code === "l") style = { ...style, bold: true };
      else if (code === "o") style = { ...style, italic: true };
      else if (code === "n") style = { ...style, underline: true };
      else if (code === "m") style = { ...style, strike: true };
      continue;
    }
    text += raw[index];
  }
  flush();
  return segments;
}

function Motd({ text }: { text: string }) {
  const segments = useMemo(() => parseMotd(text), [text]);
  if (!segments.length) {
    return <p className="server-row__motd server-row__motd--empty">Сервер не описал себя</p>;
  }
  return (
    <p className="server-row__motd">
      {segments.map((segment, index) => (
        <span
          key={index}
          style={{
            color: segment.color,
            fontWeight: segment.bold ? 700 : undefined,
            fontStyle: segment.italic ? "italic" : undefined,
            textDecoration: segment.underline
              ? "underline"
              : segment.strike
                ? "line-through"
                : undefined,
          }}
        >
          {segment.text}
        </span>
      ))}
    </p>
  );
}

function pingClass(latency: number): string {
  if (latency < 90) return "server-ping server-ping--good";
  if (latency < 180) return "server-ping server-ping--ok";
  return "server-ping server-ping--bad";
}

export function ServersRoute() {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [playTarget, setPlayTarget] = useState("");
  const [pings, setPings] = useState<Record<string, PingState>>({});
  const [copied, setCopied] = useState<string | null>(null);
  const running = useGameStore((state) => state.running);
  const launch = useLaunchGame();

  const servers = useQuery({ queryKey: queryKeys.servers(), queryFn: listServers });
  const versions = useQuery({ queryKey: queryKeys.homeVersions(), queryFn: listHomeVersions });
  const instances = useQuery({ queryKey: queryKeys.instances(), queryFn: listInstances });
  const accounts = useQuery({ queryKey: queryKeys.accounts(), queryFn: listAccounts });

  const installed = useMemo(
    () => (versions.data?.versions ?? []).filter((version) => version.installed),
    [versions.data],
  );

  // The first choice the player would make: the newest instance, and
  // only when there is none, the newest installed version.
  useEffect(() => {
    if (playTarget) return;
    const instance = instances.data?.instances[0];
    if (instance) {
      setPlayTarget(`instance:${instance.id}`);
    } else if (installed[0]) {
      setPlayTarget(installed[0].id);
    }
  }, [installed, instances.data, playTarget]);

  const playInstance = playTarget.startsWith("instance:")
    ? instances.data?.instances.find((instance) => instance.id === playTarget.slice(9))
    : undefined;
  const playVersion = playInstance?.version_id ?? playTarget;
  const hasAccount = (accounts.data?.accounts.length ?? 0) > 0;

  const quickPlay = useQuery({
    queryKey: ["versions", "quick-play", playVersion],
    queryFn: () => versionSupportsQuickPlay(playVersion),
    enabled: Boolean(playVersion),
  });

  const refreshPings = useCallback(async () => {
    if (document.visibilityState === "hidden") return;
    const list = servers.data ?? [];
    await Promise.all(
      list.map(async (server) => {
        setPings((previous) => ({
          ...previous,
          [server.id]: { ...previous[server.id], pending: true },
        }));
        try {
          const status = await pingServer(server.address);
          setPings((previous) => ({
            ...previous,
            [server.id]: { status, pending: false },
          }));
        } catch (error) {
          setPings((previous) => ({
            ...previous,
            [server.id]: { error: toCommandError(error).message, pending: false },
          }));
        }
      }),
    );
  }, [servers.data]);

  useEffect(() => {
    void refreshPings();
    const timer = window.setInterval(() => void refreshPings(), PING_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [refreshPings]);

  const add = useMutation({
    mutationFn: () => addServer(name.trim(), address.trim()),
    onSuccess: () => {
      setName("");
      setAddress("");
      void queryClient.invalidateQueries({ queryKey: queryKeys.servers() });
    },
  });

  const remove = useMutation({
    mutationFn: (id: string) => removeServer(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.servers() }),
  });

  const favorite = useMutation({
    mutationFn: (server: ServerEntry) => setServerFavorite(server.id, !server.favorite),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.servers() }),
  });

  async function copyAddress(server: ServerEntry) {
    try {
      await navigator.clipboard.writeText(server.address);
      setCopied(server.id);
      window.setTimeout(
        () => setCopied((current) => (current === server.id ? null : current)),
        1500,
      );
    } catch {
      setCopied(null);
    }
  }

  function playOn(server: ServerEntry) {
    if (!playVersion) return;
    launch.mutate({
      version_id: playVersion,
      ...(playInstance ? { instance_id: playInstance.id } : {}),
      quick_play_multiplayer: server.address,
    });
  }

  if (servers.isError) {
    return <ErrorState error={servers.error} />;
  }

  const canPlay = Boolean(playVersion) && hasAccount && !running && quickPlay.data === true;
  const listError = add.error ?? remove.error ?? favorite.error ?? launch.error;

  return (
    <div className="screen servers-screen">
      <div className="screen__header servers-screen__heading">
        <div>
          <span className="screen__eyebrow">СЕТЬ MINLAUNCHER</span>
          <h1 className="screen__title">Серверы</h1>
          <p className="screen__subtitle">
            Пинг идёт по протоколу Minecraft: иконка, MOTD и игроки приходят от самого сервера.
          </p>
        </div>
        <div className="server-target">
          <label className="server-target__label" htmlFor="server-version">
            Запускать с версией
          </label>
          <select
            id="server-version"
            className="input"
            value={playTarget}
            onChange={(event) => setPlayTarget(event.target.value)}
            disabled={!installed.length}
          >
            {(instances.data?.instances ?? []).map((instance) => (
              <option key={instance.id} value={`instance:${instance.id}`}>
                {instance.name} · {instance.version_id}
              </option>
            ))}
            {installed.map((version) => (
              <option key={version.id} value={version.id}>
                {version.id}
              </option>
            ))}
          </select>
          {!installed.length ? (
            <small className="server-target__hint">
              <Link to="/versions">Установите версию</Link>, чтобы играть с этого экрана.
            </small>
          ) : null}
          {installed.length && !hasAccount ? (
            <small className="server-target__hint">
              Добавьте игровой аккаунт на экране <Link to="/">«Играть»</Link>.
            </small>
          ) : null}
        </div>
      </div>

      {listError ? (
        <p className="field__error" role="alert">
          {toCommandError(listError).message}
        </p>
      ) : null}

      <form
        className="card server-add"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim() && address.trim()) add.mutate();
        }}
      >
        <label className="server-add__field">
          <span>Название</span>
          <input
            className="input"
            name="serverName"
            autoComplete="off"
            placeholder="Hypixel"
            maxLength={48}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className="server-add__field">
          <span>Адрес</span>
          <input
            className="input"
            name="serverAddress"
            autoComplete="off"
            spellCheck={false}
            placeholder="mc.example.com:25565"
            value={address}
            onChange={(event) => setAddress(event.target.value)}
          />
        </label>
        <Button
          type="submit"
          variant="primary"
          busy={add.isPending}
          disabled={!name.trim() || !address.trim()}
        >
          Добавить
        </Button>
      </form>

      {servers.isPending ? <LoadingState label="Читаем список серверов…" /> : null}

      {!servers.isPending && servers.data?.length === 0 ? (
        <EmptyState
          title="Список пуст"
          description="Добавьте адрес сервера — лаунчер покажет его MOTD, игроков и пинг."
        />
      ) : null}

      {servers.data?.length ? (
        <div className="server-list">
          {servers.data.map((server) => {
            const ping = pings[server.id];
            const launching =
              launch.isPending &&
              typeof launch.variables === "object" &&
              launch.variables?.quick_play_multiplayer === server.address;
            return (
              <article className="card server-row" key={server.id}>
                <div className="server-row__icon" aria-hidden="true">
                  {ping?.status?.favicon ? (
                    <img src={ping.status.favicon} alt="" width={44} height={44} />
                  ) : (
                    server.name.slice(0, 1).toUpperCase()
                  )}
                </div>
                <div className="server-row__body">
                  <div className="server-row__title">
                    <strong>{server.name}</strong>
                    <span className="server-row__address mono">{server.address}</span>
                  </div>
                  {ping?.status ? (
                    <Motd text={ping.status.description} />
                  ) : (
                    <p className="server-row__motd server-row__motd--empty">
                      {ping?.error ?? (ping?.pending ? "Спрашиваем сервер…" : "Нет ответа")}
                    </p>
                  )}
                  <div className="server-row__meta">
                    {ping?.status ? (
                      <>
                        <span className="server-players">
                          {ping.status.players_online} / {ping.status.players_max}
                        </span>
                        <span className={pingClass(ping.status.latency_ms)}>
                          {ping.status.latency_ms} мс
                        </span>
                        {ping.status.version_name ? (
                          <span className="server-version">{ping.status.version_name}</span>
                        ) : null}
                      </>
                    ) : null}
                    {ping?.pending ? <span className="server-pending">пинг…</span> : null}
                  </div>
                </div>
                <div className="server-row__actions">
                  <button
                    type="button"
                    className={server.favorite ? "server-icon-button is-on" : "server-icon-button"}
                    aria-label={server.favorite ? "Убрать из избранного" : "В избранное"}
                    aria-pressed={server.favorite}
                    title={server.favorite ? "Убрать из избранного" : "В избранное"}
                    onClick={() => favorite.mutate(server)}
                  >
                    ★
                  </button>
                  <button
                    type="button"
                    className="server-icon-button"
                    aria-label="Скопировать адрес"
                    title={copied === server.id ? "Скопировано" : "Скопировать адрес"}
                    onClick={() => void copyAddress(server)}
                  >
                    {copied === server.id ? "✓" : "⧉"}
                  </button>
                  <button
                    type="button"
                    className="server-icon-button server-icon-button--danger"
                    aria-label="Удалить сервер"
                    title="Удалить"
                    onClick={() => remove.mutate(server.id)}
                  >
                    ✕
                  </button>
                  <Button
                    variant="primary"
                    busy={launching}
                    disabled={!canPlay || launch.isPending}
                    title={
                      quickPlay.data === false
                        ? "Эта версия не умеет входить на сервер сразу"
                        : undefined
                    }
                    onClick={() => playOn(server)}
                  >
                    Играть
                  </Button>
                </div>
              </article>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
