// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  signInWithOAuth: vi.fn(),
  setSession: vi.fn(),
}));
vi.mock("./supabase", () => ({
  supabase: {
    functions: { invoke: mocks.invoke },
    auth: {
      signInWithOAuth: mocks.signInWithOAuth,
      setSession: mocks.setSession,
    },
  },
}));
import { AuthPage } from "./account-auth";

describe("account sign in", () => {
  beforeEach(() => {
    mocks.signInWithOAuth.mockResolvedValue({ error: null });
  });
  afterEach(() => {
    cleanup();
    window.history.replaceState({}, "", "/account");
    vi.resetAllMocks();
  });
  it("starts the requested provider automatically when opened from the launcher", async () => {
    window.history.replaceState(
      {},
      "",
      "/account?from=launcher&provider=google",
    );
    render(<AuthPage session={null} />);
    await waitFor(() =>
      expect(mocks.signInWithOAuth).toHaveBeenCalledWith({
        provider: "google",
        options: { redirectTo: `${window.location.origin}/auth/callback` },
      }),
    );
  });
  for (const provider of ["google", "discord"] as const) {
    it(`starts ${provider} OAuth with the site callback`, async () => {
      render(<AuthPage session={null} />);
      fireEvent.click(
        screen.getByRole("button", { name: new RegExp(provider, "i") }),
      );
      await waitFor(() =>
        expect(mocks.signInWithOAuth).toHaveBeenCalledWith({
          provider,
          options: { redirectTo: `${window.location.origin}/auth/callback` },
        }),
      );
      expect(screen.queryByLabelText("ЭЛЕКТРОННАЯ ПОЧТА")).toBeNull();
    });
  }
  it("shows a safe error if OAuth cannot start", async () => {
    mocks.signInWithOAuth.mockRejectedValue(new Error("private error"));
    render(<AuthPage session={null} />);
    fireEvent.click(screen.getByRole("button", { name: /Google/ }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Попробуйте другой способ",
    );
    expect(screen.queryByText("private error")).toBeNull();
  });
  it("retains nickname and password sign-in for existing accounts", async () => {
    mocks.invoke.mockResolvedValue({ data: null, error: new Error("invalid") });
    render(<AuthPage session={null} />);
    fireEvent.click(
      screen.getByRole("button", { name: /существующего аккаунта/ }),
    );
    fireEvent.change(screen.getByLabelText("Ник MinLauncher"), {
      target: { value: "Player_1" },
    });
    fireEvent.change(screen.getByLabelText("Пароль"), {
      target: { value: "password" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Войти по паролю" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Неверный ник или пароль",
    );
    expect(mocks.invoke).toHaveBeenCalledWith("launcher-nickname", {
      body: {
        operation: "sign_in",
        nickname: "Player_1",
        password: "password",
      },
    });
  });
});
