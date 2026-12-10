import { useRef, useState, type FormEvent } from "react";

export interface AccountStitchProps {
  nickname: string;
  password: string;
  busy: boolean;
  error: string;
  onNicknameChange: (value: string) => void;
  onPasswordChange: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onGoogle: () => void;
  onDiscord: () => void;
}

export function AccountStitchPage(props: AccountStitchProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [pwFormOpen, setPwFormOpen] = useState(false);
  const [passwordVisible, setPasswordVisible] = useState(false);
  return (
    <div
      ref={rootRef}
      className="bg-surface text-on-surface font-body antialiased selection:bg-primary selection:text-on-primary min-h-screen"
    >
      <div
        className="min-h-[1024px] flex flex-col"
        data-stitch-vh="min-h-[1024px]===min-h-screen"
      >
        <header className="sticky top-0 z-40 bg-surface border-b border-outline-variant">
          <div className="max-w-[1200px] mx-auto px-gutter-md lg:px-page-margin h-16 flex items-center justify-between gap-gutter-md">
            <a
              href="/"
              className="flex items-center gap-gutter-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded-sm"
            >
              <span
                className="w-8 h-8 rounded-sm bg-primary flex items-center justify-center text-on-primary font-headline text-title-md font-extrabold"
                aria-hidden="true"
              >
                M
              </span>
              <span
                className="font-headline text-title-lg text-on-surface"
                data-design-text-token="title-lg"
              >
                minlauncher.
              </span>
            </a>
            <nav
              aria-label="Основная навигация"
              className="hidden md:flex items-center gap-gutter-lg"
            >
              <a
                href="/features"
                className="font-body text-label-lg text-on-surface-variant hover:text-on-surface transition-colors duration-state-change"
                data-design-text-token="label-lg"
              >
                Возможности
              </a>
              <a
                href="/statistics"
                className="font-body text-label-lg text-on-surface-variant hover:text-on-surface transition-colors duration-state-change"
                data-design-text-token="label-lg"
              >
                Статистика
              </a>
              <a
                href="/download"
                className="font-body text-label-lg text-on-surface-variant hover:text-on-surface transition-colors duration-state-change"
                data-design-text-token="label-lg"
              >
                Скачать
              </a>
              <a
                href="/news"
                className="font-body text-label-lg text-on-surface-variant hover:text-on-surface transition-colors duration-state-change"
                data-design-text-token="label-lg"
              >
                Журнал
              </a>
            </nav>
            <div className="flex items-center gap-gutter-md">
              <a
                href="/account"
                aria-current="page"
                className="inline-flex items-center gap-gutter-xs font-body text-label-lg text-primary border-b-2 border-primary py-gutter-xs"
              >
                <span data-design-text-token="label-lg">Войти</span>
                <span
                  className="material-symbols-outlined text-title-md"
                  aria-hidden="true"
                >
                  arrow_forward
                </span>
              </a>
            </div>
          </div>
        </header>
        <main className="flex-1 flex items-center">
          <section className="max-w-[1200px] w-full mx-auto px-gutter-md lg:px-page-margin py-section">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-xl items-center">
              <div className="lg:col-span-6 flex flex-col gap-gutter-lg">
                <div className="rounded-xl bg-surface-container-lowest border border-outline-variant p-gutter-md">
                  <img
                    src="/stitch/portal.webp"
                    alt="Портал MinLauncher"
                    className="w-full aspect-square object-cover rounded-lg"
                  />
                  <div className="flex items-center justify-between pt-gutter-md px-gutter-xs">
                    <span
                      className="font-mono text-label-sm text-outline"
                      data-design-text-token="label-sm"
                    >
                      MINLAUNCHER / PORTAL
                    </span>
                    <span
                      className="font-mono text-label-sm text-secondary"
                      data-design-text-token="label-sm"
                    >
                      ЕДИНЫЙ ПРОФИЛЬ
                    </span>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-gutter-md">
                  <div className="p-gutter-md rounded-DEFAULT bg-surface-container-low border border-outline-variant flex flex-col gap-gutter-xs">
                    <span
                      className="material-symbols-outlined text-title-lg text-primary"
                      aria-hidden="true"
                    >
                      sync
                    </span>
                    <span
                      className="font-body text-body-sm text-on-surface"
                      data-design-text-token="body-sm"
                    >
                      Синхронизация сборок
                    </span>
                  </div>
                  <div className="p-gutter-md rounded-DEFAULT bg-surface-container-low border border-outline-variant flex flex-col gap-gutter-xs">
                    <span
                      className="material-symbols-outlined text-title-lg text-secondary"
                      aria-hidden="true"
                    >
                      bolt
                    </span>
                    <span
                      className="font-body text-body-sm text-on-surface"
                      data-design-text-token="body-sm"
                    >
                      Прогресс MinBoost
                    </span>
                  </div>
                  <div className="p-gutter-md rounded-DEFAULT bg-surface-container-low border border-outline-variant flex flex-col gap-gutter-xs">
                    <span
                      className="material-symbols-outlined text-title-lg text-primary"
                      aria-hidden="true"
                    >
                      shield
                    </span>
                    <span
                      className="font-body text-body-sm text-on-surface"
                      data-design-text-token="body-sm"
                    >
                      Резерв профилей
                    </span>
                  </div>
                </div>
              </div>
              <div className="lg:col-span-6">
                <div className="p-gutter-lg lg:p-gutter-xl rounded-xl bg-surface-container border border-outline-variant flex flex-col gap-gutter-lg">
                  <div className="flex items-center justify-between">
                    <a
                      href="/"
                      className="inline-flex items-center gap-gutter-xs font-body text-body-sm text-on-surface-variant hover:text-primary transition-colors duration-state-change"
                    >
                      <span
                        className="material-symbols-outlined text-body-md"
                        aria-hidden="true"
                      >
                        arrow_back
                      </span>
                      <span data-design-text-token="body-sm">На главную</span>
                    </a>
                    <span
                      className="font-mono text-label-sm text-outline uppercase"
                      data-design-text-token="label-sm"
                    >
                      АККАУНТ MINLAUNCHER
                    </span>
                  </div>
                  <div className="flex flex-col gap-gutter-xs">
                    <h1
                      className="font-display text-display-md-mobile text-on-surface"
                      data-design-text-token="display-md-mobile"
                    >
                      Войти <span className="text-primary">в аккаунт.</span>
                    </h1>
                    <p
                      className="font-body text-body-md text-on-surface-variant"
                      data-design-text-token="body-md"
                    >
                      Войдите или создайте аккаунт через Google или Discord.
                      После первого входа выберите ник MinLauncher.
                    </p>
                  </div>
                  <div className="flex flex-col gap-gutter-md">
                    <button
                      type="button"
                      disabled={props.busy}
                      onClick={props.onGoogle}
                      data-component-id="button-primary"
                      data-component-type="button"
                      data-component-variant="primary"
                      className="w-full inline-flex items-center justify-center gap-gutter-sm px-gutter-lg py-gutter-md rounded-DEFAULT bg-primary text-on-primary font-body text-label-lg hover:bg-primary-container transition-colors duration-state-change"
                    >
                      <span data-design-text-token="label-lg">
                        Продолжить с Google
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={props.busy}
                      onClick={props.onDiscord}
                      data-component-id="button-secondary"
                      data-component-type="button"
                      data-component-variant="secondary"
                      className="w-full inline-flex items-center justify-center gap-gutter-sm px-gutter-lg py-gutter-md rounded-DEFAULT bg-surface-container-high text-on-surface border border-outline-variant font-body text-label-lg hover:bg-surface-bright transition-colors duration-state-change"
                    >
                      <span data-design-text-token="label-lg">
                        Продолжить с Discord
                      </span>
                    </button>
                  </div>
                  <div className="flex flex-col gap-gutter-md pt-gutter-sm border-t border-outline-variant">
                    <button
                      type="button"
                      id="toggle-pw-form"
                      aria-expanded={pwFormOpen}
                      onClick={() => setPwFormOpen((open) => !open)}
                      className="inline-flex items-center justify-between w-full font-body text-label-lg text-primary hover:text-primary-container transition-colors duration-state-change"
                    >
                      <span data-design-text-token="label-lg">
                        Вход для существующего аккаунта по нику и паролю
                      </span>
                      <span
                        id="toggle-pw-icon"
                        className="material-symbols-outlined text-title-md"
                        aria-hidden="true"
                      >
                        {pwFormOpen ? "expand_less" : "expand_more"}
                      </span>
                    </button>
                    <form
                      id="pw-login-form"
                      onSubmit={props.onSubmit}
                      className={`${pwFormOpen ? "flex" : "hidden"} flex-col gap-gutter-md`}
                    >
                      <label
                        data-component-id="input-field-text"
                        data-component-type="input-field"
                        data-component-variant="text"
                        className="flex flex-col gap-gutter-xs"
                      >
                        <span
                          data-design-text-token="label-lg"
                          className="font-body text-label-lg text-on-surface"
                        >
                          Ник MinLauncher
                        </span>
                        <input
                          type="text"
                          placeholder="AlexCraft"
                          value={props.nickname}
                          onChange={(event) =>
                            props.onNicknameChange(event.target.value)
                          }
                          autoComplete="username"
                          maxLength={16}
                          required
                          className="w-full px-gutter-md py-gutter-sm rounded-DEFAULT bg-surface-container-lowest border border-outline-variant text-on-surface placeholder-outline font-body text-body-md focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                        />
                      </label>
                      <label
                        data-component-id="input-field-text"
                        data-component-type="input-field"
                        data-component-variant="text"
                        className="flex flex-col gap-gutter-xs"
                      >
                        <span
                          data-design-text-token="label-lg"
                          className="font-body text-label-lg text-on-surface"
                        >
                          Пароль
                        </span>
                        <div className="relative flex items-center">
                          <input
                            id="pw-input"
                            type={passwordVisible ? "text" : "password"}
                            value={props.password}
                            onChange={(event) =>
                              props.onPasswordChange(event.target.value)
                            }
                            autoComplete="current-password"
                            maxLength={72}
                            required
                            placeholder="••••••••"
                            className="w-full pr-10 pl-gutter-md py-gutter-sm rounded-DEFAULT bg-surface-container-lowest border border-outline-variant text-on-surface placeholder-outline font-body text-body-md focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                          />
                          <button
                            type="button"
                            id="pw-reveal-btn"
                            aria-label={
                              passwordVisible
                                ? "Скрыть пароль"
                                : "Показать пароль"
                            }
                            onClick={() => setPasswordVisible((v) => !v)}
                            className="absolute right-3 text-outline hover:text-on-surface"
                          >
                            <span
                              id="pw-reveal-icon"
                              className="material-symbols-outlined text-title-md"
                              aria-hidden="true"
                            >
                              {passwordVisible
                                ? "visibility_off"
                                : "visibility"}
                            </span>
                          </button>
                        </div>
                      </label>
                      <button
                        type="submit"
                        disabled={props.busy}
                        className="w-full inline-flex items-center justify-center gap-gutter-sm px-gutter-lg py-gutter-sm rounded-DEFAULT bg-secondary-container text-on-secondary-container font-body text-label-lg hover:bg-secondary hover:text-on-secondary transition-colors duration-state-change"
                      >
                        <span data-design-text-token="label-lg">
                          Войти по паролю
                        </span>
                      </button>
                    </form>
                  </div>
                  {props.error ? (
                    <p
                      role="alert"
                      className="font-body text-body-sm text-error"
                    >
                      {props.error}
                    </p>
                  ) : null}
                  <p
                    className="font-body text-body-sm text-outline"
                    data-design-text-token="body-sm"
                  >
                    Google и Discord подтверждают доступ к аккаунту MinLauncher.
                    Для лицензии Minecraft используется отдельный вход Microsoft
                    внутри лаунчера.
                  </p>
                </div>
              </div>
            </div>
          </section>
        </main>
        <footer className="border-t border-outline-variant bg-surface-dim">
          <div className="max-w-[1200px] mx-auto px-gutter-md lg:px-page-margin py-gutter-xl flex flex-col gap-gutter-lg">
            <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-gutter-md">
              <div className="flex flex-col gap-gutter-xs">
                <div className="flex items-center gap-gutter-sm">
                  <span
                    className="w-6 h-6 rounded-sm bg-primary flex items-center justify-center text-on-primary font-headline text-body-sm font-extrabold"
                    aria-hidden="true"
                  >
                    M
                  </span>
                  <span
                    className="font-headline text-title-md text-on-surface"
                    data-design-text-token="title-md"
                  >
                    minlauncher.
                  </span>
                </div>
                <p
                  className="font-body text-body-sm text-outline"
                  data-design-text-token="body-sm"
                >
                  Лаунчер для Minecraft Java.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-gutter-lg">
                <a
                  href="/features"
                  className="font-body text-body-sm text-on-surface-variant hover:text-on-surface"
                  data-design-text-token="body-sm"
                >
                  Возможности
                </a>
                <a
                  href="/statistics"
                  className="font-body text-body-sm text-on-surface-variant hover:text-on-surface"
                  data-design-text-token="body-sm"
                >
                  Статистика
                </a>
                <a
                  href="/download"
                  className="font-body text-body-sm text-on-surface-variant hover:text-on-surface"
                  data-design-text-token="body-sm"
                >
                  Скачать
                </a>
                <a
                  href="/news"
                  className="font-body text-body-sm text-on-surface-variant hover:text-on-surface"
                  data-design-text-token="body-sm"
                >
                  Журнал
                </a>
                <a
                  href="https://github.com/akley-design/MinLauncher"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-body text-body-sm text-on-surface-variant hover:text-primary"
                  data-design-text-token="body-sm"
                >
                  GitHub ↗
                </a>
              </div>
            </div>
            <div className="pt-gutter-md border-t border-outline-variant flex flex-col sm:flex-row items-start sm:items-center justify-between gap-gutter-sm">
              <span
                className="font-body text-body-sm text-outline"
                data-design-text-token="body-sm"
              >
                © MinLauncher
              </span>
              <span
                className="font-body text-body-sm text-outline"
                data-design-text-token="body-sm"
              >
                Независимый проект. Не связан с Mojang или Microsoft.
              </span>
            </div>
          </div>
        </footer>
      </div>
    </div>
  );
}
