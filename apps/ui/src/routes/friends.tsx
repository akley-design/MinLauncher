import { useCallback, useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Session } from "@supabase/supabase-js";
import { open } from "@tauri-apps/plugin-shell";

import { launcherAuth } from "../auth";
import { Button } from "../components/Button";
import { EmptyState, ErrorState, LoadingState } from "../components/States";
import {
  answerSocialFriendRequest,
  answerSocialGameInvite,
  listIncomingSocialInvites,
  listSocialFriends,
  removeSocialFriend,
  searchSocialPlayers,
  sendSocialFriendRequest,
  sendSocialGameInvite,
  syncSocialProfile,
  watchSocialChanges,
  type SocialFriend,
} from "../lib/social";
import { useGameStore } from "../stores/game";

const SOCIAL_KEYS = {
  profile: (userId: string) => ["social", "profile", userId] as const,
  friends: (userId: string) => ["social", "friends", userId] as const,
  invites: (userId: string) => ["social", "invites", userId] as const,
  search: (userId: string, query: string) => ["social", "search", userId, query] as const,
};

function useLauncherSession() {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(!launcherAuth);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    if (!launcherAuth) {
      return;
    }
    let active = true;
    const {
      data: { subscription },
    } = launcherAuth.auth.onAuthStateChange((_event, nextSession) => {
      if (active) {
        setSession(nextSession);
        setReady(true);
      }
    });
    void launcherAuth.auth
      .getSession()
      .then(({ data, error: sessionError }) => {
        if (!active) return;
        if (sessionError) setError(new Error("Не удалось прочитать сессию MinLauncher."));
        setSession(data.session);
        setReady(true);
      })
      .catch(() => {
        if (active) {
          setError(new Error("Не удалось проверить вход в MinLauncher."));
          setReady(true);
        }
      });
    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  return { session, ready, error };
}

function friendStatus(friend: SocialFriend): string {
  if (friend.status === "accepted") {
    return friend.presence
      ? `В игре · ${friend.presence.instance_name ?? friend.presence.game_version} · ${friend.presence.game_version}`
      : "Не в игре";
  }
  if (friend.status === "declined") return "Запрос отклонён";
  return friend.outgoing ? "Запрос отправлен" : "Ждёт твоего ответа";
}

export function FriendsRoute() {
  const queryClient = useQueryClient();
  const { session, ready, error: authError } = useLauncherSession();
  const userId = session?.user.id ?? "";
  const [search, setSearch] = useState("");
  const [siteError, setSiteError] = useState("");
  const [acceptedInvite, setAcceptedInvite] = useState<{
    sender: string;
    instanceName: string;
    gameVersion: string;
  } | null>(null);
  const running = useGameStore((state) => state.running);

  const profile = useQuery({
    queryKey: SOCIAL_KEYS.profile(userId),
    queryFn: () => syncSocialProfile(launcherAuth),
    enabled: Boolean(userId),
  });
  const friends = useQuery({
    queryKey: SOCIAL_KEYS.friends(userId),
    queryFn: () => listSocialFriends(launcherAuth, userId),
    enabled: Boolean(userId && profile.data),
  });
  const invites = useQuery({
    queryKey: SOCIAL_KEYS.invites(userId),
    queryFn: () => listIncomingSocialInvites(launcherAuth, userId),
    enabled: Boolean(userId && profile.data),
  });
  const searchQuery = useQuery({
    queryKey: SOCIAL_KEYS.search(userId, search.trim()),
    queryFn: () => searchSocialPlayers(launcherAuth, search, userId),
    enabled: Boolean(userId && profile.data && search.trim()),
  });

  const refreshSocial = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["social", "friends", userId] });
    void queryClient.invalidateQueries({ queryKey: ["social", "invites", userId] });
    void queryClient.invalidateQueries({ queryKey: ["social", "search", userId] });
  }, [queryClient, userId]);

  useEffect(() => {
    if (!userId || !launcherAuth || !profile.data) return;
    return watchSocialChanges(launcherAuth, refreshSocial);
  }, [profile.data, refreshSocial, userId]);

  const friendRequest = useMutation({
    mutationFn: (targetId: string) => sendSocialFriendRequest(launcherAuth, userId, targetId),
    onSuccess: refreshSocial,
  });
  const friendAnswer = useMutation({
    mutationFn: (input: { requesterId: string; status: "accepted" | "declined" }) =>
      answerSocialFriendRequest(launcherAuth, userId, input.requesterId, input.status),
    onSuccess: refreshSocial,
  });
  const friendRemove = useMutation({
    mutationFn: (otherId: string) => removeSocialFriend(launcherAuth, userId, otherId),
    onSuccess: refreshSocial,
  });
  const inviteAnswer = useMutation({
    mutationFn: (input: { id: string; status: "accepted" | "declined" }) =>
      answerSocialGameInvite(launcherAuth, userId, input.id, input.status),
    onSuccess: (_result, input) => {
      if (input.status === "accepted") {
        const invite = invites.data?.find((item) => item.id === input.id);
        if (invite) {
          setAcceptedInvite({
            sender: invite.from.username,
            instanceName: invite.instance_name,
            gameVersion: invite.game_version,
          });
        }
      }
      refreshSocial();
    },
  });
  const inviteSend = useMutation({
    mutationFn: (targetId: string) => {
      if (!running) throw new Error("Сначала запусти игру, чтобы отправить приглашение.");
      return sendSocialGameInvite(launcherAuth, {
        fromId: userId,
        toId: targetId,
        instanceId: running.instance_id ?? null,
        instanceName: running.instance_name ?? "Minecraft",
        gameVersion: running.version_id,
      });
    },
    onSuccess: refreshSocial,
  });

  async function openNicknameSettings() {
    setSiteError("");
    try {
      await open("https://minlauncher.pages.dev/account/settings");
    } catch (cause) {
      setSiteError(
        cause instanceof Error ? cause.message : "Не удалось открыть настройки аккаунта.",
      );
    }
  }

  if (!ready) return <LoadingState label="Проверяем вход в MinLauncher…" />;
  if (authError) return <ErrorState error={authError} />;

  if (!session) {
    return (
      <div className="screen social-screen">
        <div className="screen__header">
          <div>
            <span className="screen__eyebrow">ИГРОВОЕ СООБЩЕСТВО</span>
            <h1 className="screen__title">Друзья</h1>
          </div>
        </div>
        <section className="card">
          <EmptyState
            title="Войди в аккаунт MinLauncher"
            description="Для профиля игрока и списка друзей нужен аккаунт MinLauncher. Открой блок «Твой MinLauncher» внизу боковой панели и выполни вход."
          />
        </section>
      </div>
    );
  }

  if (profile.isPending) return <LoadingState label="Загружаем профиль игрока…" />;
  if (profile.isError) return <ErrorState error={profile.error} />;
  if (!profile.data) {
    return (
      <div className="screen social-screen">
        <div className="screen__header">
          <div>
            <span className="screen__eyebrow">ИГРОВОЕ СООБЩЕСТВО</span>
            <h1 className="screen__title">Друзья</h1>
          </div>
        </div>
        <section className="card social-gate">
          <EmptyState
            title="Сначала выбери ник MinLauncher"
            description="Для друзей используется зарегистрированный ник из аккаунта MinLauncher."
            action={
              <Button variant="primary" onClick={() => void openNicknameSettings()}>
                Настроить ник
              </Button>
            }
          />
          {siteError ? (
            <p className="field__error" role="alert">
              {siteError}
            </p>
          ) : null}
        </section>
      </div>
    );
  }

  if (friends.isError || invites.isError)
    return <ErrorState error={friends.error ?? invites.error} />;
  const connectedIds = new Set((friends.data ?? []).map((friend) => friend.profile.user_id));
  const searchPlayers =
    searchQuery.data?.filter((player) => !connectedIds.has(player.user_id)) ?? [];
  const actionError =
    friendRequest.error ??
    friendAnswer.error ??
    friendRemove.error ??
    inviteAnswer.error ??
    inviteSend.error;

  return (
    <div className="screen social-screen">
      <div className="screen__header social-screen__heading">
        <div>
          <span className="screen__eyebrow">ИГРОВОЕ СООБЩЕСТВО</span>
          <h1 className="screen__title">Друзья</h1>
          <p className="screen__subtitle">
            Твой профиль: <strong>{profile.data.username}</strong>
          </p>
        </div>
        <span
          className={
            running ? "social-self-status social-self-status--online" : "social-self-status"
          }
        >
          <i aria-hidden="true" />
          {running ? `В игре · ${running.version_id}` : "Не в игре"}
        </span>
      </div>

      {acceptedInvite ? (
        <section className="card social-accepted-invite" role="status">
          <div>
            <strong>Приглашение принято</strong>
            <p>
              {acceptedInvite.sender} ждёт тебя в инстансе «{acceptedInvite.instanceName}» ·
              Minecraft {acceptedInvite.gameVersion}.
            </p>
            <small>Запусти этот инстанс вручную из библиотеки лаунчера.</small>
          </div>
          <Button variant="ghost" onClick={() => setAcceptedInvite(null)}>
            Закрыть
          </Button>
        </section>
      ) : null}

      {actionError ? (
        <p className="field__error" role="alert">
          {actionError.message}
        </p>
      ) : null}

      <section className="card social-section">
        <div className="social-section__header">
          <div>
            <span className="card__eyebrow">ИГРОКИ</span>
            <h2 className="card__title">Найти друзей</h2>
          </div>
        </div>
        <label className="social-search">
          <span className="sr-only">Поиск по нику MinLauncher</span>
          <input
            className="input"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Введи ник MinLauncher"
            maxLength={16}
          />
        </label>
        {searchQuery.isError ? (
          <p className="field__error" role="alert">
            {searchQuery.error.message}
          </p>
        ) : null}
        {search.trim() && searchQuery.isPending ? <LoadingState label="Ищем игроков…" /> : null}
        {search.trim() && searchQuery.data?.length === 0 ? (
          <EmptyState title="Игроки не найдены" description="Попробуй другой ник или его начало." />
        ) : null}
        {search.trim() &&
        searchQuery.data &&
        searchQuery.data.length > 0 &&
        searchPlayers.length === 0 ? (
          <EmptyState title="Все результаты уже в контактах" />
        ) : null}
        {searchPlayers.map((player) => (
          <div className="social-row" key={player.user_id}>
            <div className="social-row__identity">
              <span className="social-avatar">{player.username.slice(0, 1).toUpperCase()}</span>
              <div>
                <strong>{player.username}</strong>
                <small>Игрок MinLauncher</small>
              </div>
            </div>
            <Button
              variant="ghost"
              disabled={friendRequest.isPending}
              onClick={() => friendRequest.mutate(player.user_id)}
            >
              Добавить
            </Button>
          </div>
        ))}
      </section>

      <div className="social-columns">
        <section className="card social-section">
          <div className="social-section__header">
            <div>
              <span className="card__eyebrow">КОНТАКТЫ</span>
              <h2 className="card__title">Друзья и запросы</h2>
            </div>
          </div>
          {friends.isPending ? <LoadingState label="Загружаем друзей…" /> : null}
          {!friends.isPending && !friends.data?.length ? (
            <EmptyState
              title="Пока здесь пусто"
              description="Найди игрока по нику и отправь запрос в друзья."
            />
          ) : null}
          {friends.data?.map((friend) => (
            <div className="social-row" key={`${friend.profile.user_id}:${friend.outgoing}`}>
              <div className="social-row__identity">
                <span
                  className={
                    friend.presence ? "social-avatar social-avatar--online" : "social-avatar"
                  }
                >
                  {friend.profile.username.slice(0, 1).toUpperCase()}
                </span>
                <div>
                  <strong>{friend.profile.username}</strong>
                  <small>{friendStatus(friend)}</small>
                </div>
              </div>
              <div className="social-row__actions">
                {friend.status === "pending" && !friend.outgoing ? (
                  <>
                    <Button
                      variant="primary"
                      disabled={friendAnswer.isPending}
                      onClick={() =>
                        friendAnswer.mutate({
                          requesterId: friend.profile.user_id,
                          status: "accepted",
                        })
                      }
                    >
                      Принять
                    </Button>
                    <Button
                      variant="ghost"
                      disabled={friendAnswer.isPending}
                      onClick={() =>
                        friendAnswer.mutate({
                          requesterId: friend.profile.user_id,
                          status: "declined",
                        })
                      }
                    >
                      Отклонить
                    </Button>
                  </>
                ) : null}
                {friend.status === "accepted" && friend.presence ? (
                  <Button
                    variant="ghost"
                    disabled={!running || inviteSend.isPending}
                    onClick={() => inviteSend.mutate(friend.profile.user_id)}
                  >
                    Пригласить
                  </Button>
                ) : null}
                {friend.status !== "pending" || friend.outgoing ? (
                  <Button
                    variant="ghost"
                    disabled={friendRemove.isPending}
                    onClick={() => friendRemove.mutate(friend.profile.user_id)}
                  >
                    Убрать
                  </Button>
                ) : null}
              </div>
            </div>
          ))}
        </section>

        <section className="card social-section">
          <div className="social-section__header">
            <div>
              <span className="card__eyebrow">ВХОДЯЩИЕ</span>
              <h2 className="card__title">Приглашения в игру</h2>
            </div>
          </div>
          {invites.isPending ? <LoadingState label="Проверяем приглашения…" /> : null}
          {!invites.isPending && !invites.data?.length ? (
            <EmptyState
              title="Приглашений нет"
              description="Когда друг позовёт в свою игру, приглашение появится здесь."
            />
          ) : null}
          {invites.data?.map((invite) => (
            <div className="social-invite" key={invite.id}>
              <div>
                <strong>{invite.from.username} приглашает играть</strong>
                <p>
                  {invite.instance_name} · Minecraft {invite.game_version}
                </p>
                <small>Приглашение действует 5 минут с момента отправки</small>
              </div>
              <div className="social-row__actions">
                <Button
                  variant="primary"
                  disabled={inviteAnswer.isPending}
                  onClick={() => inviteAnswer.mutate({ id: invite.id, status: "accepted" })}
                >
                  Принять
                </Button>
                <Button
                  variant="ghost"
                  disabled={inviteAnswer.isPending}
                  onClick={() => inviteAnswer.mutate({ id: invite.id, status: "declined" })}
                >
                  Отклонить
                </Button>
              </div>
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}
