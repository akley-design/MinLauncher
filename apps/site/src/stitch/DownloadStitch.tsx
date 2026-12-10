import { useEffect, useRef, type ReactNode } from "react";

export interface DownloadStitchProps {
  url?: string;
  version?: string;
  dateText?: string;
  sizeText?: string;
  shaText?: string;
  notesText?: string;
  statusText: string;
  buttonLabel: string;
  disabled: boolean;
  onRetry?: () => void;
  children?: ReactNode;
}

export function DownloadStitchPage(props: DownloadStitchProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const ctrl = new AbortController();
    const sig = ctrl.signal;
    const pkgTabs = root.querySelectorAll(".pkg-tab");
    const pkgSize = root.querySelector("#pkg-size");
    const dlLabel = root.querySelector("#download-btn-label");
    const shaVal = root.querySelector("#sha-value");
    const dataFor = () => ({
      size: props.sizeText ?? "—",
      label: props.buttonLabel,
      sha: props.shaText ?? "—",
    });
    pkgTabs.forEach((tab) => {
      tab.addEventListener(
        "click",
        () => {
          const pkg = tab.getAttribute("data-pkg");
          pkgTabs.forEach((tb) => {
            const active = tb.getAttribute("data-pkg") === pkg;
            tb.setAttribute("aria-selected", active ? "true" : "false");
            tb.classList.toggle("bg-surface-container-high", active);
            tb.classList.toggle("text-primary", active);
            tb.classList.toggle("text-on-surface-variant", !active);
          });
          const d = dataFor();
          if (pkgSize) pkgSize.textContent = d.size;
          if (dlLabel) dlLabel.textContent = d.label;
          if (shaVal) shaVal.textContent = d.sha;
        },
        { signal: sig },
      );
    });
    const copyBtn = root.querySelector("#copy-sha-btn");
    const copyText = root.querySelector("#copy-sha-text");
    copyBtn?.addEventListener(
      "click",
      () => {
        const text = shaVal?.textContent ?? "";
        void navigator.clipboard?.writeText(text).catch(() => undefined);
        if (copyText) copyText.textContent = "Скопировано";
        window.setTimeout(() => {
          if (copyText) copyText.textContent = "Копировать";
        }, 1500);
      },
      { signal: sig },
    );
    return () => ctrl.abort();
  }, [props.sizeText, props.buttonLabel, props.shaText]);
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
                aria-current="page"
                className="font-body text-label-lg text-primary border-b-2 border-primary py-gutter-xs"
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
                className="inline-flex items-center gap-gutter-xs font-body text-label-lg text-on-surface hover:text-primary transition-colors duration-state-change"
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
        <main className="flex-1">
          <section className="max-w-[1200px] mx-auto px-gutter-md lg:px-page-margin py-section">
            <div className="flex items-center justify-between border-b border-outline-variant pb-gutter-sm mb-gutter-xl">
              <div className="inline-flex items-center gap-gutter-sm">
                <span
                  data-component-id="badge-dot"
                  data-component-type="badge"
                  data-component-variant="dot"
                  role="status"
                  aria-label="Сборка проверена"
                  className="inline-block w-2.5 h-2.5 rounded-full bg-primary"
                ></span>
                <span
                  className="font-mono text-label-sm text-secondary uppercase"
                  data-design-text-token="label-sm"
                >
                  MINLAUNCHER / ЗАГРУЗКА
                </span>
              </div>
              <span
                className="font-mono text-label-sm text-outline uppercase"
                data-design-text-token="label-sm"
              >
                03 / WINDOWS X64
              </span>
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-xl items-start">
              <div className="lg:col-span-7 flex flex-col gap-gutter-xl">
                <div className="flex flex-col gap-gutter-sm">
                  <h1
                    className="font-display text-display-lg-mobile lg:text-display-lg text-on-surface text-balance"
                    data-design-text-token="display-lg"
                  >
                    Скачать <span className="text-secondary">MinLauncher.</span>
                  </h1>
                  <p
                    className="font-body text-body-lg text-on-surface-variant max-w-prose text-pretty"
                    data-design-text-token="body-lg"
                  >
                    Установи лаунчер, выбери версию Minecraft Java и настрой
                    изолированный профиль за пару минут.
                  </p>
                </div>
                <article
                  data-component-id="card-action"
                  data-component-type="card"
                  data-component-variant="action"
                  className="flex flex-col gap-gutter-lg p-gutter-lg lg:p-gutter-xl rounded-xl bg-surface-container border border-outline-variant"
                >
                  <header className="flex flex-wrap items-center justify-between gap-gutter-md">
                    <div className="flex items-center gap-gutter-md">
                      <span
                        className="w-12 h-12 rounded-md bg-primary flex items-center justify-center text-on-primary font-headline text-title-lg font-extrabold"
                        aria-hidden="true"
                      >
                        M
                      </span>
                      <div>
                        <h2
                          className="font-headline text-headline-md text-on-surface"
                          data-design-text-token="headline-md"
                        >
                          MinLauncher {props.version ?? ""}
                        </h2>
                        <p
                          className="font-mono text-label-sm text-on-surface-variant"
                          data-design-text-token="label-sm"
                        >
                          Windows 10 / 11 · x64
                          {props.dateText ? ` · ${props.dateText}` : ""}
                        </p>
                      </div>
                    </div>
                    <span
                      data-component-id="badge-status"
                      data-component-type="badge"
                      data-component-variant="status"
                      role="status"
                      className="inline-flex items-center px-gutter-sm py-gutter-xs rounded-full bg-secondary-container text-on-secondary-container font-mono text-label-sm"
                    >
                      <span data-design-text-token="label-sm">
                        {props.statusText}
                      </span>
                    </span>
                  </header>
                  <div
                    role="tablist"
                    aria-label="Формат пакета"
                    className="grid grid-cols-2 gap-gutter-xs p-gutter-xs rounded-DEFAULT bg-surface-container-low border border-outline-variant"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected="true"
                      data-pkg="installer"
                      className="pkg-tab py-gutter-sm px-gutter-md rounded-sm bg-surface-container-high text-primary font-body text-label-lg transition-colors duration-state-change"
                    >
                      <span data-design-text-token="label-lg">
                        Установщик (.exe)
                      </span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected="false"
                      data-pkg="portable"
                      className="pkg-tab py-gutter-sm px-gutter-md rounded-sm text-on-surface-variant hover:text-on-surface font-body text-label-lg transition-colors duration-state-change"
                    >
                      <span data-design-text-token="label-lg">
                        Portable (.zip)
                      </span>
                    </button>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-gutter-md p-gutter-md rounded-DEFAULT bg-surface-container-low border border-outline-variant">
                    <div className="flex flex-col gap-gutter-xs">
                      <span
                        className="font-mono text-label-sm text-outline"
                        data-design-text-token="label-sm"
                      >
                        ВЕРСИЯ
                      </span>
                      <span
                        className="font-mono text-mono-md text-on-surface tabular-nums"
                        data-design-text-token="mono-md"
                      >
                        {props.version ?? "—"}
                      </span>
                    </div>
                    <div className="flex flex-col gap-gutter-xs">
                      <span
                        className="font-mono text-label-sm text-outline"
                        data-design-text-token="label-sm"
                      >
                        РАЗМЕР
                      </span>
                      <span
                        id="pkg-size"
                        className="font-mono text-mono-md text-on-surface tabular-nums"
                        data-design-text-token="mono-md"
                      >
                        {props.sizeText ?? "—"}
                      </span>
                    </div>
                    <div className="flex flex-col gap-gutter-xs col-span-2 sm:col-span-1">
                      <span
                        className="font-mono text-label-sm text-outline"
                        data-design-text-token="label-sm"
                      >
                        ТРЕБОВАНИЯ
                      </span>
                      <span
                        className="font-mono text-mono-md text-on-surface"
                        data-design-text-token="mono-md"
                      >
                        Win 10/11 x64
                      </span>
                    </div>
                  </div>
                  <div className="flex flex-col gap-gutter-sm">
                    <button
                      type="button"
                      id="download-btn"
                      disabled={props.disabled}
                      onClick={() => {
                        if (props.url) window.location.href = props.url;
                        else props.onRetry?.();
                      }}
                      data-component-id="button-with-icon"
                      data-component-type="button"
                      data-component-variant="with-icon"
                      className="w-full inline-flex items-center justify-center gap-gutter-sm px-gutter-xl py-gutter-md rounded-DEFAULT bg-primary text-on-primary font-body text-label-lg hover:bg-primary-container transition-colors duration-state-change"
                    >
                      <span
                        className="material-symbols-outlined text-title-md"
                        aria-hidden="true"
                      >
                        download
                      </span>
                      <span
                        id="download-btn-label"
                        data-design-text-token="label-lg"
                      >
                        {props.buttonLabel}
                      </span>
                    </button>
                    <div className="flex items-center justify-between gap-gutter-sm px-gutter-md py-gutter-sm rounded-DEFAULT bg-surface-container-lowest border border-outline-variant">
                      <span
                        id="sha-value"
                        className="font-mono text-label-sm text-outline truncate"
                        data-design-text-token="label-sm"
                      >
                        {props.shaText ?? "—"}
                      </span>
                      <button
                        type="button"
                        id="copy-sha-btn"
                        className="inline-flex items-center gap-gutter-xs font-mono text-label-sm text-primary hover:text-primary-container shrink-0"
                      >
                        <span
                          className="material-symbols-outlined text-body-md"
                          aria-hidden="true"
                        >
                          content_copy
                        </span>
                        <span
                          id="copy-sha-text"
                          data-design-text-token="label-sm"
                        >
                          Копировать
                        </span>
                      </button>
                    </div>
                  </div>
                  <footer className="pt-gutter-md border-t border-outline-variant flex flex-col gap-gutter-xs">
                    <span
                      className="font-mono text-label-sm text-outline uppercase"
                      data-design-text-token="label-sm"
                    >
                      ЧТО НОВОГО В {props.version ?? ""}
                    </span>
                    <p
                      className="font-body text-body-sm text-on-surface-variant"
                      data-design-text-token="body-sm"
                    >
                      {props.notesText ??
                        "Повторяемые кампании MinBoost, автоматическая установка зависимостей модов и ускоренная проверка локального кэша."}
                    </p>
                  </footer>
                </article>
              </div>
              <div className="lg:col-span-5 flex flex-col gap-gutter-lg">
                <div className="rounded-xl bg-surface-container-lowest border border-outline-variant p-gutter-md">
                  <img
                    src="/stitch/portal.webp"
                    alt="Воксельная диорама портала MinLauncher"
                    className="w-full aspect-square object-cover rounded-lg"
                  />
                  <div className="flex items-center justify-between pt-gutter-md px-gutter-xs">
                    <span
                      className="font-mono text-label-sm text-outline"
                      data-design-text-token="label-sm"
                    >
                      ПОРТАЛ / WINDOWS
                    </span>
                    <span
                      className="font-mono text-label-sm text-secondary"
                      data-design-text-token="label-sm"
                    >
                      03 / DOWNLOAD
                    </span>
                  </div>
                </div>
                <div className="p-gutter-lg rounded-lg bg-surface-container-low border border-outline-variant flex flex-col gap-gutter-md">
                  <span
                    className="font-mono text-label-sm text-primary uppercase"
                    data-design-text-token="label-sm"
                  >
                    БЫСТРЫЙ СТАРТ
                  </span>
                  <ol className="flex flex-col gap-gutter-sm font-body text-body-md text-on-surface-variant">
                    <li className="flex gap-gutter-sm">
                      <span
                        className="font-mono text-label-sm text-primary tabular-nums"
                        data-design-text-token="label-sm"
                      >
                        01
                      </span>
                      <span data-design-text-token="body-md">
                        Скачай установщик или portable-архив Windows x64.
                      </span>
                    </li>
                    <li className="flex gap-gutter-sm">
                      <span
                        className="font-mono text-label-sm text-primary tabular-nums"
                        data-design-text-token="label-sm"
                      >
                        02
                      </span>
                      <span data-design-text-token="body-md">
                        Войди в аккаунт MinLauncher или добавь профиль игры.
                      </span>
                    </li>
                    <li className="flex gap-gutter-sm">
                      <span
                        className="font-mono text-label-sm text-primary tabular-nums"
                        data-design-text-token="label-sm"
                      >
                        03
                      </span>
                      <span data-design-text-token="body-md">
                        Выбери версию Java, моды и нажми «Играть».
                      </span>
                    </li>
                  </ol>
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
      {props.children}
    </div>
  );
}
