import {
  useCallback,
  useEffect,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import type { Session } from "@supabase/supabase-js";
import { sceneWidesSite } from "@minlauncher/visuals/site";
import { supabase } from "./supabase";
import { validateNewPassword } from "./auth-form";

function AuthGateway({ children }: { children: ReactNode }) {
  return (
    <section className="auth-page auth-page--gateway">
      <div className="auth-art page-art" aria-hidden="true">
        <img src={sceneWidesSite.portal} alt="" />
        <span className="auth-art__caption">MINLAUNCHER / PORTAL</span>
      </div>
      {children}
    </section>
  );
}

function AuthWash({
  variant,
  children,
}: {
  variant: "cave" | "portal";
  children: ReactNode;
}) {
  return (
    <section
      className={`auth-page auth-page--${variant === "cave" ? "key" : "airlock"}`}
    >
      <div className="auth-wash" aria-hidden="true">
        <img
          src={variant === "cave" ? sceneWidesSite.cave : sceneWidesSite.portal}
          alt=""
        />
      </div>
      {children}
    </section>
  );
}

export function AuthPage({ session }: { session: Session | null }) {
  const [legacy, setLegacy] = useState(false);
  const [nickname, setNickname] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const launcherProvider =
    new URLSearchParams(window.location.search).get("from") === "launcher"
      ? new URLSearchParams(window.location.search).get("provider")
      : null;

  const signInWithProvider = useCallback(
    async (provider: "google" | "discord") => {
      if (!supabase)
        return setError("Вход временно недоступен. Попробуйте позже.");
      setError("");
      setBusy(true);
      try {
        const { error: authError } = await supabase.auth.signInWithOAuth({
          provider,
          options: { redirectTo: `${window.location.origin}/auth/callback` },
        });
        if (authError) throw authError;
      } catch {
        setError(
          "Не удалось начать вход. Попробуйте другой способ или повторите позже.",
        );
      } finally {
        // When the redirect goes through, the page is gone before this runs;
        // when it does not, the buttons have to come back.
        setBusy(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (launcherProvider !== "google" && launcherProvider !== "discord") return;
    if (session) {
      window.location.replace("/auth/callback");
      return;
    }
    void signInWithProvider(launcherProvider);
  }, [launcherProvider, session?.user.id, signInWithProvider]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase)
      return setError("Вход временно недоступен. Попробуйте позже.");
    setError("");
    setBusy(true);
    try {
      const { data, error: signinError } = await supabase.functions.invoke(
        "launcher-nickname",
        { body: { operation: "sign_in", nickname: nickname.trim(), password } },
      );
      if (signinError || !data?.access_token || !data?.refresh_token)
        throw new Error("Неверный ник или пароль.");
      const { error: sessionError } = await supabase.auth.setSession({
        access_token: data.access_token,
        refresh_token: data.refresh_token,
      });
      if (sessionError) throw new Error("Не удалось восстановить сессию.");
      window.location.assign("/auth/callback");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось войти.");
    } finally {
      setBusy(false);
    }
  }

  if (
    session &&
    launcherProvider !== "google" &&
    launcherProvider !== "discord"
  )
    return (
      <AuthGateway>
        <div className="auth-card">
          <span className="eyebrow">АККАУНТ MINLAUNCHER</span>
          <h1>
            АККАУНТ
            <br />
            <em>ПОДКЛЮЧЁН.</em>
          </h1>
          <p>
            Вы вошли как {session.user.email ?? "пользователь MinLauncher"}.
          </p>
          <a className="button button--primary" href="/account/settings">
            Настройки профиля
          </a>
        </div>
      </AuthGateway>
    );

  return (
    <AuthGateway>
      <div className="auth-card">
        <a className="back-link" href="/">
          ← На главную
        </a>
        <span className="eyebrow">АККАУНТ MINLAUNCHER</span>
        <h1>
          ВОЙТИ
          <br />
          <em>В АККАУНТ.</em>
        </h1>
        <p>
          Войдите или создайте аккаунт через Google или Discord. После первого
          входа выберите ник MinLauncher.
        </p>
        <div className="auth-form">
          <button
            className="button button--primary"
            type="button"
            disabled={busy}
            onClick={() => void signInWithProvider("google")}
          >
            Продолжить с Google
          </button>
          <button
            className="button button--ghost"
            type="button"
            disabled={busy}
            onClick={() => void signInWithProvider("discord")}
          >
            Продолжить с Discord
          </button>
        </div>
        <button
          className="auth-text-button"
          type="button"
          onClick={() => {
            setLegacy(!legacy);
            setError("");
          }}
        >
          {legacy
            ? "Скрыть вход по паролю"
            : "Вход для существующего аккаунта по нику и паролю"}
        </button>
        {legacy && (
          <form className="auth-form" onSubmit={(event) => void submit(event)}>
            <label className="field">
              <span>НИК MINECRAFT</span>
              <input
                value={nickname}
                onChange={(event) => setNickname(event.target.value)}
                autoComplete="username"
                maxLength={16}
                required
              />
            </label>
            <label className="field">
              <span>ПАРОЛЬ</span>
              <input
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="current-password"
                maxLength={72}
                required
              />
            </label>
            <button
              className="button button--primary"
              type="submit"
              disabled={busy}
            >
              {busy ? "ПОДОЖДИТЕ…" : "ВОЙТИ"}
            </button>
            <small>
              После входа привяжите Google или Discord в настройках, чтобы
              входить без пароля.
            </small>
          </form>
        )}
        {error && (
          <p className="form-message form-message--error" role="alert">
            {error}
          </p>
        )}
        <span className="auth-terms">
          Google и Discord подтверждают доступ к своему аккаунту. Для Minecraft
          используется отдельный вход Microsoft.
        </span>
      </div>
    </AuthGateway>
  );
}

export function PasswordRecoveryPage({ session }: { session: Session | null }) {
  const [password, setPassword] = useState("");
  const [repeatPassword, setRepeatPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    window.sessionStorage.removeItem("minlauncher:password-recovery");
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (!supabase) return setError("Восстановление временно недоступно.");
    setBusy(true);
    try {
      if (!session) {
        throw new Error(
          "Ссылка восстановления недействительна. Войдите через Google или Discord.",
        );
      } else {
        const validation = validateNewPassword(password, repeatPassword);
        if (validation) throw new Error(validation);
        const { error: updateError } = await supabase.auth.updateUser({
          password,
        });
        if (updateError)
          throw new Error(
            "Не удалось сохранить пароль. Откройте ссылку из письма ещё раз.",
          );
        window.location.assign("/account/settings");
      }
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Не удалось выполнить запрос.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthWash variant="cave">
      <div className="auth-card">
        <a className="back-link" href="/account">
          ← Ко входу
        </a>
        <span className="eyebrow">ВОССТАНОВЛЕНИЕ ДОСТУПА</span>
        <h1>
          {session ? (
            <>
              НОВЫЙ
              <br />
              <em>ПАРОЛЬ.</em>
            </>
          ) : (
            <>
              ПИСЬМО
              <br />
              <em>ДЛЯ ВХОДА.</em>
            </>
          )}
        </h1>
        <form className="auth-form" onSubmit={(event) => void submit(event)}>
          {session ? (
            <>
              <label className="field">
                <span>НОВЫЙ ПАРОЛЬ</span>
                <input
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  autoComplete="new-password"
                  minLength={12}
                  maxLength={72}
                  required
                />
              </label>
              <label className="field">
                <span>ПОВТОРИТЕ ПАРОЛЬ</span>
                <input
                  type="password"
                  value={repeatPassword}
                  onChange={(event) => setRepeatPassword(event.target.value)}
                  autoComplete="new-password"
                  minLength={12}
                  maxLength={72}
                  required
                />
              </label>
            </>
          ) : (
            <p>
              Ссылка восстановления недействительна. Вернитесь на страницу
              входа.
            </p>
          )}
          <button
            className="button button--primary"
            type="submit"
            disabled={busy || !session}
          >
            {busy
              ? "ПОДОЖДИТЕ…"
              : session
                ? "СОХРАНИТЬ ПАРОЛЬ"
                : "ОТПРАВИТЬ ПИСЬМО"}
          </button>
        </form>
        {error && (
          <p className="form-message form-message--error" role="alert">
            {error}
          </p>
        )}
      </div>
    </AuthWash>
  );
}
