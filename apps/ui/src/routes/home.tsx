/**
 * The screen the launcher opens on.
 *
 * It answers one question — "what do I play, and how do I start it" —
 * and it answers it without scrolling. The version that will be played
 * is chosen here, the account is chosen here, and the play button is
 * the only large thing on the screen.
 */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ActivityProgressSummary } from "@minlauncher/activity-progress";

import { ActivityAtlasLoadout } from "../components/ActivityAtlasLoadout";
import { Button } from "../components/Button";
import { SiteDiorama } from "@minlauncher/visuals/site";
import { EmptyState, ErrorState, LoadingState } from "../components/States";
import {
  addOfflineAccount,
  clearNicknameClaim,
  homeBootstrap,
  offlineAccountIdentity,
  identityStorageGet,
  identityStorageRemove,
  identityStorageSet,
  installVersion,
  listAccounts,
  listInstances,
  removeAccount,
  queueNicknameRelease,
  selectAccount,
  setNicknameClaimStatus,
  stopGame,
  toCommandError,
} from "../ipc/client";
import { queryKeys, useLaunchGame } from "../ipc/queries";
import type { AccountType } from "../ipc/types";
import { LAUNCH_BUDGET_MS } from "../lib/launches";
import { plural } from "../lib/plural";
import { useGameStore } from "../stores/game";

const VERSION_OPTION_LIMIT = 80;
const SITE_SCENES = [
  {
    variant: "island",
    label: "Остров",
    title: "Дом у реки",
    description: "Тихая долина для следующего приключения.",
  },
  {
    variant: "cave",
    label: "Пещера",
    title: "Глубины мира",
    description: "Камень, свет и путь вглубь.",
  },
  {
    variant: "portal",
    label: "Портал",
    title: "Новая граница",
    description: "Выбери мир и отправляйся дальше.",
  },
] as const;

/** The screen the launcher opens on. */
export function HomeRoute() {
  const queryClient = useQueryClient();
  const starting = useGameStore((state) => state.starting);
  const running = useGameStore((state) => state.running);
  const launches = useGameStore((state) => state.launches);

  const [newAccount, setNewAccount] = useState("");
  const [nicknameConflicts, setNicknameConflicts] = useState<Record<string, string>>({});
  const reconciledAccounts = useRef(new Set<string>());
  // The version the player picked on this screen. It is empty until the
  // player picks one, and then the choice is theirs — the version the
  // launcher would have picked on its own is only the default.
  const [picked, setPicked] = useState<string | null>(null);
  const [pickedInstance, setPickedInstance] = useState<string | null>(null);
  const [versionFilter, setVersionFilter] = useState("");
  const [sceneVariant, setSceneVariant] =
    useState<(typeof SITE_SCENES)[number]["variant"]>("island");
  // The field of the name of the player. The empty state of the
  // account points at it, so that the player knows where to type.
  const nameInput = useRef<HTMLInputElement>(null);

  // One IPC round trip carries the two facts the Play button needs.
  const bootstrap = useQuery({
    queryKey: queryKeys.homeBootstrap(),
    queryFn: homeBootstrap,
  });
  const versions = bootstrap.data?.versions;
  const selectedAccountData = bootstrap.data?.selected_account ?? null;

  // Play only needs the versions and the selected account. The heavier
  // account and instance lists start after that point, so they cannot
  // hold the button behind them.
  const homeReady = !bootstrap.isPending && !bootstrap.isError;

  const accounts = useQuery({
    queryKey: queryKeys.accounts(),
    queryFn: listAccounts,
    enabled: homeReady,
  });

  useEffect(() => {
    if (!homeReady) return;
    try {
      performance.mark("minlauncher:home-ready");
      performance.measure("minlauncher:create-root-to-home-ready", {
        start: "minlauncher:create-root",
        end: "minlauncher:home-ready",
      });
    } catch {
      // Browser-only instrumentation: absent marks are harmless.
    }
    const timer = window.setTimeout(
      () => window.dispatchEvent(new Event("minlauncher:home-ready")),
      0,
    );
    return () => window.clearTimeout(timer);
  }, [homeReady]);

  useEffect(() => {
    if (!homeReady || !accounts.data) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void import("../auth")
        .then(({ launcherAuth }) => {
          if (!active || !launcherAuth) return;
          for (const claim of accounts.data.nickname_claims) {
            if (
              claim.status !== "release_pending" ||
              reconciledAccounts.current.has(`release:${claim.account_id}`)
            )
              continue;
            reconciledAccounts.current.add(`release:${claim.account_id}`);
            void (async () => {
              const key = `ml-nickname-${claim.account_id}`;
              try {
                const token = await identityStorageGet(key);
                if (!token) throw new Error("Не найден токен для освобождения ника.");
                const { error } = await launcherAuth.functions.invoke("launcher-nickname", {
                  body: { operation: "release_offline", claim_token: token },
                });
                if (error) throw error;
                await identityStorageRemove(key);
                await clearNicknameClaim(claim.account_id);
                void queryClient.invalidateQueries({ queryKey: queryKeys.accounts() });
              } catch {
                reconciledAccounts.current.delete(`release:${claim.account_id}`);
              }
            })();
          }
          for (const account of accounts.data.accounts) {
            if (account.kind !== "offline" || reconciledAccounts.current.has(account.id)) continue;
            reconciledAccounts.current.add(account.id);
            void (async () => {
              const key = `ml-nickname-${account.id}`;
              try {
                const storedToken = await identityStorageGet(key);
                const { data, error } = await launcherAuth.functions.invoke("launcher-nickname", {
                  body: {
                    operation: "claim_offline",
                    nickname: account.username,
                    player_uuid: account.uuid,
                    ...(storedToken ? { claim_token: storedToken } : {}),
                  },
                });
                if (error) {
                  const status = (error as { context?: Response }).context?.status;
                  if (status === 409 || status === 400) {
                    setNicknameConflicts((current) => ({
                      ...current,
                      [account.id]: "Ник занят. Создайте аккаунт с другим ником.",
                    }));
                    await setNicknameClaimStatus(account.id, account.username, "conflict").catch(
                      () => undefined,
                    );
                    // A conflict is an answer, not a failure: the claim is not
                    // tried again for this session.
                    return;
                  }
                  throw error;
                }
                await setNicknameClaimStatus(account.id, account.username, "reserved");
                if (!storedToken && typeof data?.claim_token === "string") {
                  await identityStorageSet(key, data.claim_token);
                }
                setNicknameConflicts((current) => {
                  const next = { ...current };
                  delete next[account.id];
                  return next;
                });
              } catch {
                // Existing accounts stay playable if the network or registry is
                // unavailable, and the marker is given back so that the next run
                // of this effect tries the claim again — one network blip at
                // startup must not silence it for the whole session.
                reconciledAccounts.current.delete(account.id);
              }
            })();
          }
        })
        .catch((error: unknown) => {
          console.warn("Не удалось запустить проверку ника", error);
        });
    }, 2_500);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [accounts.data, homeReady, queryClient]);

  const instances = useQuery({
    queryKey: queryKeys.instances(),
    queryFn: listInstances,
    enabled: homeReady,
  });

  // The version that will be played. It is the one the player picked,
  // or the newest release that is installed, or the newest version that
  // is installed, or the latest release of Mojang.
  const installed = versions?.versions.filter((version) => version.installed) ?? [];
  const latestRelease = versions?.latest_release ?? "";
  const fallback =
    installed.find((version) => version.kind === "release")?.id ??
    installed[0]?.id ??
    latestRelease;
  const chosenVersion =
    picked && installed.some((version) => version.id === picked) ? picked : fallback;
  const chosenInstance = pickedInstance
    ? instances.data?.instances.find((instance) => instance.id === pickedInstance)
    : picked
      ? undefined
      : instances.data?.instances[0];
  const playVersion = chosenInstance?.version_id ?? chosenVersion;
  const normalizedVersionFilter = versionFilter.trim().toLowerCase();
  const matchingInstalled = normalizedVersionFilter
    ? installed.filter((version) => version.id.toLowerCase().includes(normalizedVersionFilter))
    : installed;
  const visibleInstalled = matchingInstalled.slice(0, VERSION_OPTION_LIMIT);
  const selectedVersion = installed.find((version) => version.id === chosenVersion);
  if (selectedVersion && !visibleInstalled.some((version) => version.id === selectedVersion.id)) {
    visibleInstalled.push(selectedVersion);
  }

  // The last launch of the version that is picked. The number is read
  // from the store and not from the answer of the button, so that it is
  // still there when the player comes back to this screen.
  const lastLaunch = launches.find((record) => record.versionId === playVersion);
  const selectedScene =
    SITE_SCENES.find((scene) => scene.variant === sceneVariant) ?? SITE_SCENES[0];

  const selected =
    selectedAccountData ??
    accounts.data?.accounts.find((account) => account.id === accounts.data?.selected_id);
  const heroStatus = running
    ? "МИР ЗАПУЩЕН"
    : starting
      ? "ИГРА ЗАПУСКАЕТСЯ"
      : bootstrap.isPending
        ? "ПРОВЕРКА АККАУНТА"
        : accounts.isError
          ? "ОШИБКА ПРОФИЛЯ"
          : !playVersion
            ? "НУЖНА ВЕРСИЯ"
            : !selected
              ? "НУЖЕН АККАУНТ"
              : "ГОТОВ К ЗАПУСКУ";

  const launch = useLaunchGame();

  const stop = useMutation({
    mutationFn: stopGame,
    onSuccess: () => useGameStore.setState({ running: null }),
  });

  const chooseAccount = useMutation({
    mutationFn: selectAccount,
    onSuccess: (nextAccounts) => {
      queryClient.setQueryData(queryKeys.accounts(), nextAccounts);
      queryClient.setQueryData(
        queryKeys.selectedAccount(),
        nextAccounts.accounts.find((account) => account.id === nextAccounts.selected_id) ?? null,
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.homeBootstrap() });
    },
  });

  const deleteAccount = useMutation({
    mutationFn: removeAccount,
    onSuccess: (nextAccounts) => {
      queryClient.setQueryData(queryKeys.accounts(), nextAccounts);
      queryClient.setQueryData(
        queryKeys.selectedAccount(),
        nextAccounts.accounts.find((account) => account.id === nextAccounts.selected_id) ?? null,
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.homeBootstrap() });
    },
  });

  const addAccount = useMutation({
    mutationFn: async (username: string) => {
      const { launcherAuth } = await import("../auth");
      if (!launcherAuth) throw new Error("Не настроен сервер MinLauncher.");
      const identity = await offlineAccountIdentity(username);
      const { data, error } = await launcherAuth.functions.invoke("launcher-nickname", {
        body: { operation: "claim_offline", nickname: username, player_uuid: identity.uuid },
      });
      if (error) throw error;
      if (typeof data?.claim_token !== "string")
        throw new Error("Сервер не подтвердил резервирование ника.");
      const key = `ml-nickname-${identity.id}`;
      try {
        await identityStorageSet(key, data.claim_token);
        return await addOfflineAccount(username, data.claim_token);
      } catch (cause) {
        const { error: releaseError } = await launcherAuth.functions.invoke("launcher-nickname", {
          body: { operation: "release_offline", claim_token: data.claim_token },
        });
        if (releaseError) {
          await queueNicknameRelease(identity.id, username).catch(() => undefined);
        } else {
          await identityStorageRemove(key).catch(() => undefined);
        }
        throw cause;
      }
    },
    onSuccess: () => {
      setNewAccount("");
      void queryClient.invalidateQueries({ queryKey: queryKeys.accounts() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.selectedAccount() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.homeBootstrap() });
    },
  });

  // A launcher with nothing installed has nothing to play, and the
  // player must not have to hunt for the screen that installs one.
  const install = useMutation({
    mutationFn: installVersion,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.homeVersions() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.homeBootstrap() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.versions() });
    },
  });

  if (bootstrap.isPending) {
    return <LoadingState label="Читаем список версий…" />;
  }

  if (bootstrap.isError) {
    return <ErrorState error={bootstrap.error} />;
  }

  const canPlay =
    Boolean(playVersion) && Boolean(selectedAccountData) && !running && !starting;

  return (
    <div className="screen home-screen">
      <div className="screen__header home-screen__heading">
        <div>
          <div className="home-screen__kicker">Minecraft Java Edition</div>
          <h1 className="screen__title">Играть</h1>
          <p className="screen__subtitle">
            {installed.length > 0
              ? `${installed.length} ${plural(installed.length, "версия", "версии", "версий")} установлено`
              : "Ни одна версия не установлена"}
          </p>
        </div>
      </div>

      <section className="home-hero" aria-label="Запуск Minecraft">
        <div className="home-hero__content">
          <div className="home-hero__status">
            <span className="home-hero__status-dot" aria-hidden="true" />
            {heroStatus}
          </div>
          <h2 className="home-hero__title">{chosenInstance?.name ?? "Minecraft"}</h2>
          <p className="home-hero__description">
            {selected
              ? `Привет, ${selected.username}. Выбери версию и запускай игру.`
              : "Добавь игровое имя и выбери версию."}
          </p>

          <div className="home-hero__controls">
            <div className="home-hero__version">
              <span>АКТИВНАЯ ВЕРСИЯ</span>
              {installed.length > 0 ? (
                <>
                  {installed.length > VERSION_OPTION_LIMIT && (
                    <input
                      className="input"
                      aria-label="Поиск установленной версии"
                      autoComplete="off"
                      placeholder={`Найти версию среди ${installed.length}…`}
                      value={versionFilter}
                      onChange={(event) => setVersionFilter(event.target.value)}
                    />
                  )}
                  <select
                    className="input"
                    aria-label="Версия"
                    value={chosenInstance ? `instance:${chosenInstance.id}` : chosenVersion}
                    onChange={(event) => {
                      const value = event.target.value;
                      if (value.startsWith("instance:")) {
                        setPickedInstance(value.slice("instance:".length));
                        setPicked(null);
                      } else {
                        setPicked(value);
                        setPickedInstance(null);
                      }
                    }}
                  >
                    {(instances.data?.instances ?? []).map((instance) => (
                      <option key={instance.id} value={`instance:${instance.id}`}>
                        {instance.name} · {instance.version_id}
                      </option>
                    ))}
                    {visibleInstalled.map((version) => (
                      <option key={version.id} value={version.id}>
                        {version.id}
                      </option>
                    ))}
                  </select>
                  {matchingInstalled.length > visibleInstalled.length && (
                    <small className="field__hint" role="status">
                      Показаны первые {VERSION_OPTION_LIMIT} совпадений; текущая версия может быть
                      добавлена отдельно. Уточните поиск, чтобы сузить список.
                    </small>
                  )}
                </>
              ) : (
                <strong>{chosenVersion || "Нет установленной версии"}</strong>
              )}
            </div>
            <section className="home-game-account">
              <div className="card__title">Игровой аккаунт</div>

              {accounts.isPending ? (
                <LoadingState label="Читаем аккаунты…" />
              ) : accounts.isError ? (
                <ErrorState error={accounts.error} />
              ) : (accounts.data?.accounts.length ?? 0) === 0 ? (
                <EmptyState
                  title="Аккаунта нет"
                  description="Добавьте оффлайн-аккаунт, чтобы играть без купленной Java на серверах, где разрешён вход без проверки лицензии."
                  action={
                    <Button onClick={() => nameInput.current?.focus()}>Добавить аккаунт</Button>
                  }
                />
              ) : (
                <ul className="accounts">
                  {accounts.data?.accounts.map((account) => (
                    <li key={account.id} className="accounts__item">
                      <button
                        type="button"
                        className={
                          account.id === accounts.data?.selected_id
                            ? "accounts__button accounts__button--active"
                            : "accounts__button"
                        }
                        onClick={() => chooseAccount.mutate(account.id)}
                      >
                        <span className="accounts__avatar" aria-hidden="true">
                          {account.username.slice(0, 1).toUpperCase()}
                        </span>
                        <span className="accounts__name">{account.username}</span>
                        <span className={`badge badge--account badge--account-${account.kind}`}>
                          {ACCOUNT_KIND_LABELS[account.kind]}
                        </span>
                      </button>
                      <Button variant="ghost" onClick={() => deleteAccount.mutate(account.id)}>
                        Удалить
                      </Button>
                      {accounts.data?.nickname_claims.find(
                        (claim) => claim.account_id === account.id,
                      )?.status === "conflict" ? (
                        <small className="field__error">
                          Ник занят. Удалите профиль и создайте новый с другим ником.
                        </small>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}

              {Object.entries(nicknameConflicts).map(([accountId, message]) => (
                <p key={accountId} className="field__error" role="status">
                  {message}
                </p>
              ))}

              <form
                className="accounts__add"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (newAccount.trim()) {
                    addAccount.mutate(newAccount.trim());
                  }
                }}
              >
                <input
                  ref={nameInput}
                  name="playerName"
                  aria-label="Имя игрока"
                  autoComplete="off"
                  spellCheck={false}
                  className="input"
                  placeholder="Например, Steve…"
                  value={newAccount}
                  onChange={(event) => setNewAccount(event.target.value)}
                  maxLength={16}
                />
                <Button type="submit" busy={addAccount.isPending} disabled={!newAccount.trim()}>
                  Добавить
                </Button>
              </form>
              <p className="field__hint">
                Новый ник резервируется в MinLauncher через интернет. Уже добавленные аккаунты
                запускаются без сети. Серверы с проверкой Microsoft требуют лицензию Minecraft Java.
              </p>

              {addAccount.isError ? (
                <p
                  role="alert"
                  aria-live="polite"
                  className="field__error"
                  style={{ marginTop: "var(--space-2)" }}
                >
                  {toCommandError(addAccount.error).message}
                </p>
              ) : null}
            </section>
            {installed.length === 0 ? (
              <Button
                variant="primary"
                className="button--large home-hero__play"
                busy={install.isPending}
                disabled={!latestRelease}
                onClick={() => install.mutate({ version_id: latestRelease })}
              >
                {latestRelease ? `Установить ${latestRelease}` : "Установить"}
                <span aria-hidden="true">↓</span>
              </Button>
            ) : running ? (
              <Button
                variant="danger"
                className="button--large home-hero__play"
                onClick={() => stop.mutate()}
              >
                Остановить игру <span aria-hidden="true">■</span>
              </Button>
            ) : (
              <Button
                variant="primary"
                className="button--large home-hero__play"
                disabled={!canPlay}
                busy={starting}
                onClick={() =>
                  launch.mutate(
                    chosenInstance
                      ? { version_id: chosenInstance.version_id, instance_id: chosenInstance.id }
                      : chosenVersion,
                  )
                }
              >
                {starting ? "Запуск…" : "Играть"} <span aria-hidden="true">↗</span>
              </Button>
            )}
          </div>

          {playVersion ? (
            <div className="home-hero__specs">
              <span>
                <b>MC</b> {playVersion}
              </span>
              <span>
                <b>JAVA</b>{" "}
                {versions?.versions.find((version) => version.id === playVersion)
                  ?.java_major ?? "AUTO"}
              </span>
              <span>
                <b>СТАТУС</b> {playVersion && selected ? "ГОТОВ" : "НЕ ГОТОВ"}
              </span>
            </div>
          ) : null}
          {launch.isError ? (
            <p role="alert" aria-live="polite" className="field__error home-hero__error">
              {toCommandError(launch.error).message}
            </p>
          ) : null}
          {lastLaunch ? (
            <p className="home-hero__last-launch">
              Подготовка {lastLaunch.versionId} заняла {lastLaunch.prepareMs} мс
              {lastLaunch.prepareMs > LAUNCH_BUDGET_MS ? " · дольше 5 с" : ""}
            </p>
          ) : null}
        </div>
        <div className={`home-hero__scene home-hero__scene--${sceneVariant}`}>
          <div className="home-hero__scene-label">
            <span>МИРЫ MINLAUNCHER</span>
            <span>Сцены сайта</span>
          </div>
          <div className="home-world-switch" role="group" aria-label="Выбрать сцену">
            {SITE_SCENES.map((scene, index) => (
              <button
                key={scene.variant}
                type="button"
                className={
                  sceneVariant === scene.variant
                    ? "home-world-switch__button home-world-switch__button--active"
                    : "home-world-switch__button"
                }
                aria-pressed={sceneVariant === scene.variant}
                onClick={() => setSceneVariant(scene.variant)}
              >
                <span className="home-world-switch__index" aria-hidden="true">
                  0{index + 1}
                </span>
                <span>{scene.label}</span>
              </button>
            ))}
          </div>
          <SiteDiorama
            variant={sceneVariant}
            mode="launcher"
            motion={running || starting ? "paused" : "active"}
          />
          <ActivityAtlasLoadout />
          <div className="home-hero__progress">
            <ActivityProgressSummary compact />
          </div>
          <div className="home-hero__caption">
            <span>{selectedScene.title}</span>
            <span>{selectedScene.description}</span>
          </div>
        </div>
      </section>

      {installed.length === 0 ? (
        <section className="card">
          <EmptyState
            title="Установите версию"
            description="Лаунчер скачает игру, библиотеки и ассеты. После этого версию можно будет запустить."
          />
        </section>
      ) : null}

      {install.isError ? (
        <p role="alert" aria-live="polite" className="field__error">
          {toCommandError(install.error).message}
        </p>
      ) : null}

      <div
        className={
          instances.data && instances.data.instances.length > 0
            ? "home-screen__lower"
            : "home-screen__lower home-screen__lower--single"
        }
      >
        {instances.data && instances.data.instances.length > 0 ? (
          <section className="card">
            <div className="card__title">Инстансы</div>
            <ul className="accounts">
              {instances.data.instances.map((instance) => (
                <li key={instance.id} className="accounts__item">
                  <div className="accounts__button accounts__button--static">
                    <span className="accounts__name">{instance.name}</span>
                    <span className="badge">{instance.version_id}</span>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </div>
  );
}

const ACCOUNT_KIND_LABELS: Record<AccountType, string> = {
  microsoft: "Microsoft",
  mojang: "Mojang",
  offline: "Оффлайн",
  minlauncher: "MinLauncher",
  third_party: "Другой",
};
