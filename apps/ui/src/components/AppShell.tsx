/**
 * The shell of the launcher: the sidebar, the header and the screen.
 *
 * The shell is the frame the screens live in. It knows about the
 * running game, because the state of the game is shown in the frame and
 * not inside a screen: the player has to see that the game is running
 * from every screen. The same is true of an installation, which takes
 * long enough that the player has to be able to leave the screen it
 * started on.
 */

import { Link, Outlet, useRouterState } from "@tanstack/react-router";
import { Suspense, type ReactNode, useEffect, useRef, useState } from "react";
import { lazy } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { isTauri } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { getCurrentWindow } from "@tauri-apps/api/window";

import { BrandMark } from "@minlauncher/visuals";
import { LauncherUpdateNotice } from "./LauncherUpdateNotice";
import { ConsolePanel } from "./ConsolePanel";
import { LoadingState } from "./States";
import { watchGame } from "../stores/game";
import { useGameStore } from "../stores/game";
import { useInstallStore } from "../stores/install";
import { watchInstall } from "../stores/install";
import { watchRuntime } from "../stores/runtime";
import {
  listInstanceSnapshots,
  readSettings,
  restoreInstanceSnapshot,
  writeSettings,
} from "../ipc/client";
import { queryKeys } from "../ipc/queries";
import type { InstanceSnapshot } from "../ipc/types";
import { reportGameLaunch, shouldReportGameLaunch } from "../lib/usage-analytics";
import { watchNativeWindowFocus } from "../lib/native-window-focus";
import { recentSnapshotForFailedLaunch } from "../lib/mod-recovery";

const MinLauncherAccount = lazy(async () => ({
  default: (await import("./MinLauncherAccount")).MinLauncherAccount,
}));
const SocialPresenceBridge = lazy(async () => ({
  default: (await import("./SocialPresenceBridge")).SocialPresenceBridge,
}));

/** One entry of the sidebar. */
interface NavItem {
  /** The route the entry leads to. */
  to: string;
  /** The name of the entry. */
  label: string;
}

/** The entries of the sidebar. */
const NAV_ITEMS: NavItem[] = [
  { to: "/", label: "Играть" },
  { to: "/friends", label: "Друзья" },
  { to: "/versions", label: "Версии" },
  { to: "/instances", label: "Инстансы" },
  { to: "/mods", label: "Моды" },
  { to: "/servers", label: "Серверы" },
  { to: "/skin", label: "Скин" },
  { to: "/downloads", label: "Загрузки" },
  { to: "/performance", label: "Производительность" },
  { to: "/settings", label: "Настройки" },
];

function NavIcon({ route }: { route: string }) {
  const icons: Record<string, ReactNode> = {
    "/": <path d="m5 3 7 5-7 5z" />,
    "/versions": (
      <>
        <path d="M4 3h9M4 8h9M4 13h9" />
        <path d="M1.5 3h.01M1.5 8h.01M1.5 13h.01" />
      </>
    ),
    "/friends": (
      <>
        <circle cx="5.5" cy="5.2" r="2.3" />
        <circle cx="11" cy="6.2" r="1.8" />
        <path d="M1.5 14c.3-2.6 1.7-4 4-4s3.7 1.4 4 4M9 10.5c2.5-.8 4.5.5 5.2 2.8" />
      </>
    ),
    "/instances": (
      <>
        <path d="m8 1 6 3.5v7L8 15l-6-3.5v-7z" />
        <path d="M2.2 4.7 8 8l5.8-3.3M8 8v7" />
      </>
    ),
    "/downloads": (
      <>
        <path d="M8 1v9m0 0 3.5-3.5M8 10 4.5 6.5" />
        <path d="M2 11v3h12v-3" />
      </>
    ),
    "/mods": (
      <>
        <path d="M3 3h4v4H3zM9 3h4v4H9zM3 9h4v4H3zM9 9h4v4H9z" />
      </>
    ),
    "/servers": (
      <>
        <circle cx="8" cy="8" r="6" />
        <path d="M2 8h12M8 2c2.2 2.4 2.2 9.6 0 12M8 2c-2.2 2.4-2.2 9.6 0 12" />
      </>
    ),
    "/skin": (
      <>
        <circle cx="8" cy="8" r="6" />
        <path d="M5.2 6.3h.01M10.8 6.3h.01M5.2 9.6c1.6 1.6 4 1.6 5.6 0" />
      </>
    ),
    "/performance": (
      <>
        <path d="M2 13.5a6 6 0 1 1 12 0" />
        <path d="m8 10 3-3M4 13.5h8" />
      </>
    ),
    "/settings": (
      <>
        <path d="M8 2.5v1.2m0 8.6v1.2M13.5 8h-1.2m-8.6 0H2.5" />
        <circle cx="8" cy="8" r="3.2" />
        <circle cx="8" cy="8" r="6.1" />
      </>
    ),
  };
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      {icons[route]}
    </svg>
  );
}

const PAGE_TITLES: Record<string, string> = {
  "/": "MINECRAFT",
  "/versions": "БИБЛИОТЕКА",
  "/friends": "ДРУЗЬЯ",
  "/instances": "ПРОФИЛИ",
  "/mods": "MODRINTH",
  "/servers": "СЕРВЕРЫ",
  "/skin": "СКИН",
  "/downloads": "ФАЙЛЫ И УСТАНОВКА",
  "/performance": "ЗАМЕРЫ",
  "/settings": "ПАРАМЕТРЫ",
};

/** The frame of the launcher. */
export function AppShell() {
  const queryClient = useQueryClient();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const viewportRef = useRef<HTMLDivElement>(null);
  const running = useGameStore((state) => state.running);
  const restarting = useGameStore((state) => state.restarting);
  const installing = useInstallStore((state) => state.versionId);
  const installCompleted = useInstallStore((state) => state.completed);
  const installTotal = useInstallStore((state) => state.total);
  const [maximized, setMaximized] = useState(false);
  const [appVersion, setAppVersion] = useState("0.1.1.0-alpha.beta");
  const [consentDismissed, setConsentDismissed] = useState(false);
  const [consentBusy, setConsentBusy] = useState(false);
  const [consentError, setConsentError] = useState("");
  const [homeReady, setHomeReady] = useState(false);
  const [loadSocialPresence, setLoadSocialPresence] = useState(false);
  const [accountPanelOpen, setAccountPanelOpen] = useState(false);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [consoleInstanceId, setConsoleInstanceId] = useState<string | null>(null);
  const [recovery, setRecovery] = useState<{
    instanceId: string;
    snapshot: InstanceSnapshot;
  } | null>(null);
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const [recoveryMessage, setRecoveryMessage] = useState("");
  const settings = useQuery({
    queryKey: queryKeys.settings(),
    queryFn: readSettings,
    enabled: isTauri(),
  });
  const lastReportedStart = useRef<number | null>(null);

  // The palette, the density and the motion are attributes of the root:
  // the stylesheet owns the look, and the settings only name one of it.
  useEffect(() => {
    const appearance = settings.data?.config.appearance;
    const root = document.documentElement;
    root.dataset.palette = appearance?.palette ?? "moss";
    root.dataset.density = appearance?.density ?? "comfortable";
    root.dataset.motion = appearance?.reduce_motion ? "reduced" : "full";
  }, [settings.data]);

  useEffect(() => {
    let timer: number | undefined;
    const onHomeReady = () => {
      // Everything that is not needed to press Play starts from here.
      setHomeReady(true);
      timer = window.setTimeout(() => setLoadSocialPresence(true), 2_500);
    };
    window.addEventListener("minlauncher:home-ready", onHomeReady, { once: true });
    return () => {
      window.removeEventListener("minlauncher:home-ready", onHomeReady);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    const startedAt = running?.started_at;
    if (
      !startedAt ||
      lastReportedStart.current === startedAt ||
      !shouldReportGameLaunch(settings.data?.config.analytics_consent, isTauri())
    )
      return;
    lastReportedStart.current = startedAt;
    void reportGameLaunch().catch((error: unknown) => {
      console.warn("Не удалось отправить анонимную статистику запуска", error);
    });
  }, [running?.started_at, settings.data?.config.analytics_consent]);

  async function chooseAnalyticsConsent(consent: boolean) {
    if (!settings.data || consentBusy) return;
    setConsentBusy(true);
    setConsentError("");
    try {
      const saved = await writeSettings({ ...settings.data.config, analytics_consent: consent });
      queryClient.setQueryData(queryKeys.settings(), saved);
      setConsentDismissed(true);
    } catch (error) {
      setConsentError(error instanceof Error ? error.message : "Не удалось сохранить выбор.");
    } finally {
      setConsentBusy(false);
    }
  }

  useEffect(() => {
    viewportRef.current?.scrollTo({ top: 0, behavior: "auto" });
  }, [pathname]);

  useEffect(() => {
    if (!isTauri() || !homeReady) return;
    let active = true;
    void getVersion()
      .then((version) => {
        if (active) {
          setAppVersion(version.replace(/^(\d+\.\d+\.\d+)-alpha\.beta$/, "$1.0-alpha.beta"));
        }
      })
      .catch((error: unknown) => {
        console.error("Could not read launcher version", error);
      });
    return () => {
      active = false;
    };
  }, [homeReady]);

  useEffect(() => {
    if (!isTauri() || !homeReady) return;
    const currentWindow = getCurrentWindow();
    let unlistenResize: (() => void) | undefined;
    let unlistenFocus: (() => void) | undefined;
    let disposed = false;
    void currentWindow
      .isMaximized()
      .then(setMaximized)
      .catch(() => undefined);
    void watchNativeWindowFocus(
      currentWindow,
      (focused) => {
        globalThis.dispatchEvent(new CustomEvent("minlauncher:window-focus", { detail: focused }));
      },
      (error) => {
        console.warn("Не удалось проверить фокус окна лаунчера", error);
      },
    )
      .then((stop) => {
        if (disposed) stop();
        else unlistenFocus = stop;
      })
      .catch((error: unknown) => {
        console.error("Не удалось подписаться на фокус окна лаунчера", error);
      });
    void currentWindow
      .onResized(() => {
        void currentWindow
          .isMaximized()
          .then(setMaximized)
          .catch(() => undefined);
      })
      .then((stop) => {
        if (disposed) stop();
        else unlistenResize = stop;
      })
      .catch((error: unknown) => {
        console.error("Не удалось подписаться на изменение размера окна", error);
      });
    return () => {
      disposed = true;
      unlistenResize?.();
      unlistenFocus?.();
    };
  }, [homeReady]);

  // Three channels, one lifetime: the window.
  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    const stops: Array<() => void> = [];

    for (const watch of [
      () =>
        watchGame(async (event) => {
          if (event.kind === "started" && event.game.instance_id) {
            // The console keeps the instance the game was started in, so
            // that the log of a game that already ended is still the log
            // of that game.
            setConsoleInstanceId(event.game.instance_id);
          }
          if (event.kind !== "exited" || event.success || event.stopped || !event.instance_id)
            return;
          try {
            const snapshots = await listInstanceSnapshots(event.instance_id);
            const start = event.started_at;
            const fresh = recentSnapshotForFailedLaunch(snapshots, start);
            if (!cancelled && fresh) {
              setRecovery({ instanceId: event.instance_id!, snapshot: fresh });
              setRecoveryMessage("");
            }
          } catch (error) {
            console.warn("Не удалось проверить снимки модов после сбоя игры", error);
          }
        }),
      watchInstall,
      watchRuntime,
    ]) {
      void watch().then((stop) => {
        if (cancelled) stop();
        else stops.push(stop);
      });
    }

    return () => {
      cancelled = true;
      stops.forEach((stop) => stop());
    };
  }, []);

  async function restoreAfterLaunchFailure() {
    if (!recovery || recoveryBusy) return;
    setRecoveryBusy(true);
    setRecoveryMessage("");
    try {
      await restoreInstanceSnapshot(recovery.instanceId, recovery.snapshot.id);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.instances() }),
        queryClient.invalidateQueries({ queryKey: ["instance-snapshots", recovery.instanceId] }),
      ]);
      setRecovery(null);
      setRecoveryMessage("Снимок модов восстановлен.");
    } catch (error) {
      setRecoveryMessage(
        error instanceof Error ? error.message : "Не удалось восстановить снимок.",
      );
    } finally {
      setRecoveryBusy(false);
    }
  }

  return (
    <div className="shell">
      {recovery && (
        <aside className="shell__recovery" role="status" aria-label="Восстановление модов">
          <div>
            <strong>Игра завершилась с ошибкой</strong>
            <p>
              Есть снимок модов от {new Date(recovery.snapshot.created_at).toLocaleString()}.
              Восстановить его?
            </p>
            {recoveryMessage && <p role="alert">{recoveryMessage}</p>}
          </div>
          <button
            className="button button--primary"
            disabled={recoveryBusy}
            onClick={() => void restoreAfterLaunchFailure()}
          >
            {recoveryBusy ? "Восстанавливаем…" : "Откатить моды"}
          </button>
          <button className="button button--ghost" onClick={() => setRecovery(null)}>
            Закрыть
          </button>
        </aside>
      )}
      {loadSocialPresence && (
        <Suspense fallback={null}>
          <SocialPresenceBridge />
        </Suspense>
      )}
      <a
        className="skip-link"
        href="#main-content"
        onClick={(event) => {
          event.preventDefault();
          const main = document.getElementById("main-content");
          main?.focus();
          main?.querySelector(".shell__viewport")?.scrollTo({ top: 0 });
        }}
      >
        К содержимому
      </a>
      <header className="shell__windowbar">
        <div className="shell__windowbar-drag" data-tauri-drag-region>
          <BrandMark className="shell__window-logo" />
          <span className="shell__window-name">MINLAUNCHER</span>
          <span className="shell__window-divider" />
          <span className="shell__window-route">{PAGE_TITLES[pathname] ?? "ИГРОВАЯ СРЕДА"}</span>
        </div>
        <div className="shell__windowbar-right">
          <button
            type="button"
            className={consoleOpen ? "shell__console is-on" : "shell__console"}
            aria-expanded={consoleOpen}
            aria-controls="game-console"
            onClick={() => setConsoleOpen((open) => !open)}
          >
            Консоль
          </button>
          <span className={running ? "shell__live shell__live--on" : "shell__live"}>
            <span className="shell__live-dot" aria-hidden="true" />
            {running ? "Игра запущена" : "Готов к работе"}
          </span>
          <span className="shell__topbar-version">V {appVersion}</span>
          <div className="window-controls">
            <button
              className="window-controls__button"
              aria-label="Свернуть"
              onClick={() => void getCurrentWindow().minimize()}
            >
              <svg viewBox="0 0 12 12" aria-hidden="true">
                <path d="M2 6h8" />
              </svg>
            </button>
            <button
              className="window-controls__button"
              aria-label={maximized ? "Восстановить" : "Развернуть"}
              onClick={() => void getCurrentWindow().toggleMaximize()}
            >
              <svg viewBox="0 0 12 12" aria-hidden="true">
                {maximized ? (
                  <>
                    <path d="M4 2.5h5.5V8" />
                    <rect x="2.5" y="4" width="5.5" height="5.5" rx=".5" />
                  </>
                ) : (
                  <rect x="2.5" y="2.5" width="7" height="7" rx=".5" />
                )}
              </svg>
            </button>
            <button
              className="window-controls__button window-controls__button--close"
              aria-label="Закрыть"
              onClick={() => void getCurrentWindow().close()}
            >
              <svg viewBox="0 0 12 12" aria-hidden="true">
                <path d="m3 3 6 6M9 3 3 9" />
              </svg>
            </button>
          </div>
        </div>
      </header>
      <aside className="shell__sidebar">
        <div className="shell__brand">
          <BrandMark />
          <div>
            MinLauncher<span>Minecraft Java</span>
          </div>
        </div>
        <div className="shell__nav-label">Твоя библиотека</div>
        <nav className="shell__nav" aria-label="Основная навигация">
          {NAV_ITEMS.slice(0, 1).map((item) => (
            <Link
              key={item.to}
              to={item.to}
              className="shell__link"
              title={item.label}
              aria-label={item.label}
              activeProps={{ className: "shell__link--active" }}
              activeOptions={{ exact: item.to === "/" }}
            >
              <span className="shell__glyph">
                <NavIcon route={item.to} />
              </span>
              {item.label}
            </Link>
          ))}
        </nav>

        <div className="shell__nav-label shell__nav-label--manage">Управление</div>
        <nav className="shell__nav shell__nav--secondary" aria-label="Управление">
          {NAV_ITEMS.slice(1).map((item) => (
            <Link
              key={item.to}
              to={item.to}
              className="shell__link"
              title={item.label}
              aria-label={item.label}
              activeProps={{ className: "shell__link--active" }}
            >
              <span className="shell__glyph">
                <NavIcon route={item.to} />
              </span>
              {item.label}
            </Link>
          ))}
        </nav>

        <div className="shell__footer">
          <details
            className="shell__identity"
            onToggle={(event) => {
              if (event.currentTarget.open) setAccountPanelOpen(true);
            }}
          >
            <summary>
              <span className="shell__identity-avatar">M</span>
              <span>
                Твой MinLauncher<small>Аккаунт и вход</small>
              </span>
              <span aria-hidden="true">⌃</span>
            </summary>
            {accountPanelOpen && (
              <Suspense fallback={<LoadingState label="Загружаем аккаунт…" />}>
                <MinLauncherAccount />
              </Suspense>
            )}
          </details>
          {installing ? (
            <div className="shell__status shell__status--running" role="status" aria-live="polite">
              <span className="shell__dot" aria-hidden="true" />
              <div>
                <div className="shell__status-title">Установка</div>
                <div className="shell__status-sub">
                  {installing} — {installCompleted} из {installTotal}
                </div>
              </div>
            </div>
          ) : restarting ? (
            <div className="shell__status shell__status--running" role="status" aria-live="polite">
              <span className="shell__dot" aria-hidden="true" />
              <div>
                <div className="shell__status-title">Игра перезапускается</div>
                <div className="shell__status-sub">Попытка {restarting}</div>
              </div>
            </div>
          ) : running ? (
            <div className="shell__status shell__status--running" role="status" aria-live="polite">
              <span className="shell__dot" aria-hidden="true" />
              <div>
                <div className="shell__status-title">Игра запущена</div>
                <div className="shell__status-sub">{running.version_id}</div>
              </div>
            </div>
          ) : (
            <div className="shell__status" role="status" aria-live="polite">
              <span className="shell__dot shell__dot--idle" aria-hidden="true" />
              <div className="shell__status-sub">Игра не запущена</div>
            </div>
          )}
        </div>
      </aside>

      <main id="main-content" className="shell__main" data-path={pathname} tabIndex={-1}>
        <div ref={viewportRef} className="shell__viewport">
          {isTauri() && settings.data?.config.analytics_consent === null && !consentDismissed && (
            <aside
              className="analytics-consent"
              role="dialog"
              aria-labelledby="analytics-consent-title"
            >
              <div className="analytics-consent__eyebrow">Анонимная статистика</div>
              <h2 id="analytics-consent-title">Помочь понять активность игроков?</h2>
              <p>
                После запуска игры MinLauncher может отправить случайный идентификатор установки. Он
                помогает посчитать уникальные установки за день. Мы не отправляем ник, аккаунты,
                игровые токены или версию игры. Выбор можно изменить в настройках.
              </p>
              {consentError && (
                <p className="analytics-consent__error" role="alert">
                  {consentError}
                </p>
              )}
              <div className="analytics-consent__actions">
                <button
                  type="button"
                  disabled={consentBusy}
                  onClick={() => void chooseAnalyticsConsent(false)}
                >
                  Не разрешать
                </button>
                <button
                  className="analytics-consent__allow"
                  type="button"
                  disabled={consentBusy}
                  onClick={() => void chooseAnalyticsConsent(true)}
                >
                  Разрешить
                </button>
                <button
                  className="analytics-consent__later"
                  type="button"
                  onClick={() => setConsentDismissed(true)}
                >
                  Не сейчас
                </button>
              </div>
            </aside>
          )}
          {homeReady && import.meta.env.VITE_STORE_BUILD !== "true" && (
            <LauncherUpdateNotice />
          )}
          <Suspense fallback={<LoadingState label="Загружаем экран…" />}>
            <Outlet />
          </Suspense>
        </div>
        {consoleOpen ? (
          <ConsolePanel instanceId={consoleInstanceId} onClose={() => setConsoleOpen(false)} />
        ) : null}
      </main>
    </div>
  );
}
