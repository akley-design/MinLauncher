import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: null as { user: { id: string } } | null,
  launcherAuth: {
    auth: {
      getSession: vi.fn(),
      onAuthStateChange: vi.fn(),
    },
  },
  social: {
    syncSocialProfile: vi.fn(),
    listSocialFriends: vi.fn(),
    listIncomingSocialInvites: vi.fn(),
    searchSocialPlayers: vi.fn(),
    sendSocialFriendRequest: vi.fn(),
    answerSocialFriendRequest: vi.fn(),
    removeSocialFriend: vi.fn(),
    answerSocialGameInvite: vi.fn(),
    sendSocialGameInvite: vi.fn(),
    watchSocialChanges: vi.fn(() => vi.fn()),
  },
  open: vi.fn(),
  game: { running: null as null | { version_id: string; started_at: number } },
}));

vi.mock("../auth", () => ({ launcherAuth: mocks.launcherAuth }));
vi.mock("../lib/social", () => mocks.social);
vi.mock("@tauri-apps/plugin-shell", () => ({ open: mocks.open }));
vi.mock("../stores/game", () => ({
  useGameStore: (selector: (state: typeof mocks.game) => unknown) => selector(mocks.game),
}));

import { FriendsRoute } from "./friends";

function renderFriends() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <FriendsRoute />
    </QueryClientProvider>,
  );
}

describe("экран друзей", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.session = null;
    mocks.game.running = null;
    mocks.launcherAuth.auth.getSession.mockResolvedValue({
      data: { session: mocks.session },
      error: null,
    });
    mocks.launcherAuth.auth.onAuthStateChange.mockReturnValue({
      data: { subscription: { unsubscribe: vi.fn() } },
    });
    mocks.social.syncSocialProfile.mockResolvedValue({ user_id: "me", username: "PlayerMe" });
    mocks.social.listSocialFriends.mockResolvedValue([]);
    mocks.social.listIncomingSocialInvites.mockResolvedValue([]);
    mocks.social.searchSocialPlayers.mockResolvedValue([]);
  });

  it("предлагает войти, если сессии нет", async () => {
    renderFriends();
    expect(await screen.findByText("Войди в аккаунт MinLauncher")).toBeInTheDocument();
    expect(mocks.social.syncSocialProfile).not.toHaveBeenCalled();
  });

  it("просит настроить зарегистрированный ник, если его ещё нет", async () => {
    mocks.session = { user: { id: "me" } };
    mocks.launcherAuth.auth.getSession.mockResolvedValue({
      data: { session: mocks.session },
      error: null,
    });
    mocks.social.syncSocialProfile.mockResolvedValue(null);
    renderFriends();
    expect(await screen.findByText("Сначала выбери ник MinLauncher")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Настроить ник" })).toBeInTheDocument();
  });

  it("ищет игроков и отправляет запрос в друзья", async () => {
    mocks.session = { user: { id: "me" } };
    mocks.launcherAuth.auth.getSession.mockResolvedValue({
      data: { session: mocks.session },
      error: null,
    });
    mocks.social.searchSocialPlayers.mockResolvedValue([
      { user_id: "friend", username: "Friend_1" },
    ]);
    mocks.social.sendSocialFriendRequest.mockResolvedValue(undefined);
    renderFriends();
    const search = await screen.findByLabelText("Поиск по нику MinLauncher");
    fireEvent.change(search, { target: { value: "Friend" } });
    expect(await screen.findByText("Friend_1")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Добавить" }));
    await waitFor(() =>
      expect(mocks.social.sendSocialFriendRequest).toHaveBeenCalledWith(
        mocks.launcherAuth,
        "me",
        "friend",
      ),
    );
  });

  it("показывает входящий запрос и позволяет принять его", async () => {
    mocks.session = { user: { id: "me" } };
    mocks.launcherAuth.auth.getSession.mockResolvedValue({
      data: { session: mocks.session },
      error: null,
    });
    mocks.social.listSocialFriends.mockResolvedValue([
      {
        profile: { user_id: "friend", username: "Friend_1" },
        status: "pending",
        outgoing: false,
        presence: null,
      },
    ]);
    renderFriends();
    const name = await screen.findByText("Friend_1");
    const row = name.closest(".social-row");
    expect(row).not.toBeNull();
    fireEvent.click(within(row as HTMLElement).getByRole("button", { name: "Принять" }));
    await waitFor(() =>
      expect(mocks.social.answerSocialFriendRequest).toHaveBeenCalledWith(
        mocks.launcherAuth,
        "me",
        "friend",
        "accepted",
      ),
    );
  });

  it("показывает ошибку загрузки поиска", async () => {
    mocks.session = { user: { id: "me" } };
    mocks.launcherAuth.auth.getSession.mockResolvedValue({
      data: { session: mocks.session },
      error: null,
    });
    mocks.social.searchSocialPlayers.mockRejectedValue(new Error("Сервер недоступен"));
    renderFriends();
    fireEvent.change(await screen.findByLabelText("Поиск по нику MinLauncher"), {
      target: { value: "abc" },
    });
    expect(await screen.findByText("Сервер недоступен")).toBeInTheDocument();
  });

  it("показывает пустые состояния без друзей и приглашений", async () => {
    mocks.session = { user: { id: "me" } };
    mocks.launcherAuth.auth.getSession.mockResolvedValue({
      data: { session: mocks.session },
      error: null,
    });
    renderFriends();
    expect(await screen.findByText("Пока здесь пусто")).toBeInTheDocument();
    expect(screen.getByText("Приглашений нет")).toBeInTheDocument();
  });

  it("оставляет детали приглашения после принятия", async () => {
    mocks.session = { user: { id: "me" } };
    mocks.launcherAuth.auth.getSession.mockResolvedValue({
      data: { session: mocks.session },
      error: null,
    });
    mocks.social.listIncomingSocialInvites.mockResolvedValue([
      {
        id: "invite-1",
        from_id: "friend",
        from: { user_id: "friend", username: "Friend_1" },
        instance_id: "instance-1",
        instance_name: "Survival",
        game_version: "1.21.1",
        sent_at: "2026-10-30T12:00:00.000Z",
        expires_at: "2026-10-30T12:05:00.000Z",
      },
    ]);
    mocks.social.answerSocialGameInvite.mockResolvedValue(undefined);
    renderFriends();
    fireEvent.click(await screen.findByRole("button", { name: "Принять" }));
    expect(await screen.findByText(/Friend_1 ждёт тебя в инстансе «Survival»/)).toBeInTheDocument();
    expect(mocks.social.answerSocialGameInvite).toHaveBeenCalledWith(
      mocks.launcherAuth,
      "me",
      "invite-1",
      "accepted",
    );
  });
});
