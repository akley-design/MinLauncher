import { useEffect, useRef } from "react";

export function HomeStitchPage() {
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const ctrl = new AbortController();
    const sig = ctrl.signal;
    const tabs = root.querySelectorAll(".launcher-tab");
    const panels = root.querySelectorAll(".launcher-panel");
    tabs.forEach((tab) => {
      tab.addEventListener(
        "click",
        () => {
          const target = tab.getAttribute("data-launcher-tab");
          tabs.forEach((t) => {
            const active = t.getAttribute("data-launcher-tab") === target;
            t.setAttribute("aria-selected", active ? "true" : "false");
            t.classList.toggle("bg-surface-container-high", active);
            t.classList.toggle("text-primary", active);
            t.classList.toggle("text-on-surface-variant", !active);
          });
          panels.forEach((p) => {
            const show = p.id === "launcher-panel-" + target;
            p.classList.toggle("hidden", !show);
            if (show && target !== "play") p.classList.add("flex");
          });
        },
        { signal: sig },
      );
    });
    const launchBtn = root.querySelector("#mock-launch-btn");
    const launchStatus = root.querySelector("#mock-launch-status");
    if (launchBtn && launchStatus) {
      launchBtn.addEventListener(
        "click",
        () => {
          launchStatus.textContent = "Запуск Java 21 · 3.12 сек...";
          launchStatus.classList.add("text-primary");
          window.setTimeout(() => {
            launchStatus.textContent = "Minecraft 1.21.4 запущен";
          }, 900);
        },
        { signal: sig },
      );
    }
    return () => ctrl.abort();
  }, []);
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
          <section className="max-w-[1200px] mx-auto px-gutter-md lg:px-page-margin py-section lg:py-section-lg">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-xl items-center">
              <div className="lg:col-span-6 flex flex-col gap-gutter-lg">
                <div className="inline-flex items-center gap-gutter-sm">
                  <span
                    data-component-id="badge-dot"
                    data-component-type="badge"
                    data-component-variant="dot"
                    role="status"
                    aria-label="Актуальный релиз"
                    className="inline-block w-2.5 h-2.5 rounded-full bg-primary"
                  ></span>
                  <span
                    className="font-mono text-label-sm text-on-surface-variant uppercase"
                    data-design-text-token="label-sm"
                  >
                    ЛАУНЧЕР ДЛЯ MINECRAFT JAVA · 0.3-BETA
                  </span>
                </div>
                <h1
                  className="font-display text-display-lg-mobile lg:text-display-lg text-on-surface text-balance"
                  data-design-text-token="display-lg"
                >
                  Лаунчер для <span className="text-primary">Minecraft.</span>
                </h1>
                <p
                  className="font-body text-body-lg text-on-surface-variant max-w-prose text-pretty"
                  data-design-text-token="body-lg"
                >
                  Выбирай версию Minecraft Java, создавай изолированные сборки с
                  модами и сохраняй параметры Java и памяти отдельно для каждого
                  мира.
                </p>
                <div className="flex flex-wrap items-center gap-gutter-md pt-gutter-sm">
                  <a
                    href="/download"
                    data-component-id="button-with-icon"
                    data-component-type="button"
                    data-component-variant="with-icon"
                    className="inline-flex items-center justify-center gap-gutter-sm px-gutter-lg py-gutter-md rounded-DEFAULT bg-primary text-on-primary font-body text-label-lg transition-colors duration-state-change ease-state-change hover:bg-primary-container focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    <span
                      className="material-symbols-outlined text-title-md"
                      aria-hidden="true"
                    >
                      download
                    </span>
                    <span data-design-text-token="label-lg">
                      Скачать для Windows
                    </span>
                  </a>
                  <a
                    href="#launcher"
                    data-component-id="button-secondary"
                    data-component-type="button"
                    data-component-variant="secondary"
                    className="inline-flex items-center justify-center gap-gutter-sm px-gutter-lg py-gutter-md rounded-DEFAULT bg-surface-container-high text-on-surface border border-outline-variant font-body text-label-lg transition-colors duration-state-change ease-state-change hover:bg-surface-bright focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    <span data-design-text-token="label-lg">
                      Посмотреть интерфейс
                    </span>
                    <span
                      className="material-symbols-outlined text-title-md"
                      aria-hidden="true"
                    >
                      arrow_downward
                    </span>
                  </a>
                </div>
                <div className="grid grid-cols-3 gap-gutter-md pt-gutter-md border-t border-outline-variant">
                  <div className="flex flex-col gap-gutter-xs">
                    <span
                      className="font-headline text-title-lg text-on-surface tabular-nums"
                      data-design-text-token="title-lg"
                    >
                      3.4 сек
                    </span>
                    <span
                      className="font-mono text-label-sm text-outline"
                      data-design-text-token="label-sm"
                    >
                      ТЁПЛЫЙ СТАРТ
                    </span>
                  </div>
                  <div className="flex flex-col gap-gutter-xs">
                    <span
                      className="font-headline text-title-lg text-on-surface tabular-nums"
                      data-design-text-token="title-lg"
                    >
                      18 420
                    </span>
                    <span
                      className="font-mono text-label-sm text-outline"
                      data-design-text-token="label-sm"
                    >
                      УСТАНОВОК / 30Д
                    </span>
                  </div>
                  <div className="flex flex-col gap-gutter-xs">
                    <span
                      className="font-headline text-title-lg text-on-surface tabular-nums"
                      data-design-text-token="title-lg"
                    >
                      x64
                    </span>
                    <span
                      className="font-mono text-label-sm text-outline"
                      data-design-text-token="label-sm"
                    >
                      WINDOWS 10 / 11
                    </span>
                  </div>
                </div>
              </div>
              <div className="lg:col-span-6">
                <div className="relative rounded-xl bg-surface-container-lowest border border-outline-variant p-gutter-md">
                  <img
                    src="/stitch/island.webp"
                    alt="Воксельная диорама мира Minecraft с деревянным домиком и деревьями"
                    className="w-full aspect-square object-cover rounded-lg"
                  />
                  <div className="flex items-center justify-between pt-gutter-md px-gutter-xs">
                    <span
                      className="font-mono text-label-sm text-outline"
                      data-design-text-token="label-sm"
                    >
                      01 / ВЕРХНИЙ МИР
                    </span>
                    <span
                      className="font-mono text-label-sm text-on-surface-variant"
                      data-design-text-token="label-sm"
                    >
                      MINECRAFT JAVA EDITION
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </section>
          <section
            id="launcher"
            className="max-w-[1200px] mx-auto px-gutter-md lg:px-page-margin py-section border-t border-outline-variant"
          >
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-lg items-end mb-gutter-xl">
              <div className="lg:col-span-7 flex flex-col gap-gutter-sm">
                <span
                  className="font-mono text-label-sm text-primary uppercase"
                  data-design-text-token="label-sm"
                >
                  ИНТЕРФЕЙС ЛАУНЧЕРА
                </span>
                <h2
                  className="font-display text-display-md-mobile lg:text-display-md text-on-surface text-balance"
                  data-design-text-token="display-md"
                >
                  Версии и сборки{" "}
                  <span className="text-primary">в одном окне.</span>
                </h2>
              </div>
              <div className="lg:col-span-5">
                <p
                  className="font-body text-body-md text-on-surface-variant text-pretty"
                  data-design-text-token="body-md"
                >
                  Переключай вкладки прямо в макете ниже: запускай профиль,
                  управляй модами и проверяй время старта.
                </p>
              </div>
            </div>
            <div className="rounded-xl bg-surface-container-lowest border border-outline-variant overflow-hidden">
              <div className="px-gutter-lg py-gutter-md bg-surface-container-low border-b border-outline-variant flex flex-wrap items-center justify-between gap-gutter-md">
                <div className="flex items-center gap-gutter-sm">
                  <span
                    className="w-3 h-3 rounded-full bg-surface-bright"
                    aria-hidden="true"
                  ></span>
                  <span
                    className="w-3 h-3 rounded-full bg-surface-bright"
                    aria-hidden="true"
                  ></span>
                  <span
                    className="w-3 h-3 rounded-full bg-surface-bright"
                    aria-hidden="true"
                  ></span>
                  <span
                    className="ml-gutter-sm font-mono text-label-sm text-outline"
                    data-design-text-token="label-sm"
                  >
                    minlauncher · 0.3-beta
                  </span>
                </div>
                <div className="flex items-center gap-gutter-md">
                  <span
                    data-component-id="badge-success"
                    data-component-type="badge"
                    data-component-variant="success"
                    role="status"
                    className="inline-flex items-center gap-gutter-xs px-gutter-sm py-gutter-xs rounded-full bg-surface-container-high text-success border border-outline-variant font-mono text-label-sm"
                  >
                    <span
                      className="w-2 h-2 rounded-full bg-success"
                      aria-hidden="true"
                    ></span>
                    <span data-design-text-token="label-sm">
                      ГОТОВ К ЗАПУСКУ
                    </span>
                  </span>
                </div>
              </div>
              <div className="grid grid-cols-1 lg:grid-cols-12">
                <aside className="lg:col-span-3 bg-surface-container-low border-b lg:border-b-0 lg:border-r border-outline-variant p-gutter-lg flex flex-col justify-between gap-gutter-lg">
                  <div
                    className="flex flex-col gap-gutter-sm"
                    role="tablist"
                    aria-label="Разделы лаунчера"
                  >
                    <span
                      className="font-mono text-label-sm text-outline uppercase px-gutter-sm mb-gutter-xs"
                      data-design-text-token="label-sm"
                    >
                      БИБЛИОТЕКА
                    </span>
                    <button
                      type="button"
                      role="tab"
                      aria-selected="true"
                      data-launcher-tab="play"
                      className="launcher-tab w-full flex items-center gap-gutter-sm px-gutter-md py-gutter-sm rounded-DEFAULT bg-surface-container-high text-primary font-body text-label-lg text-left transition-colors duration-state-change"
                    >
                      <span
                        className="material-symbols-outlined text-title-md"
                        aria-hidden="true"
                      >
                        play_arrow
                      </span>
                      <span data-design-text-token="label-lg">Играть</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected="false"
                      data-launcher-tab="mods"
                      className="launcher-tab w-full flex items-center gap-gutter-sm px-gutter-md py-gutter-sm rounded-DEFAULT text-on-surface-variant hover:bg-surface-container hover:text-on-surface font-body text-label-lg text-left transition-colors duration-state-change"
                    >
                      <span
                        className="material-symbols-outlined text-title-md"
                        aria-hidden="true"
                      >
                        extension
                      </span>
                      <span data-design-text-token="label-lg">
                        Моды и MinBoost
                      </span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected="false"
                      data-launcher-tab="perf"
                      className="launcher-tab w-full flex items-center gap-gutter-sm px-gutter-md py-gutter-sm rounded-DEFAULT text-on-surface-variant hover:bg-surface-container hover:text-on-surface font-body text-label-lg text-left transition-colors duration-state-change"
                    >
                      <span
                        className="material-symbols-outlined text-title-md"
                        aria-hidden="true"
                      >
                        speed
                      </span>
                      <span data-design-text-token="label-lg">
                        Замеры запуска
                      </span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected="false"
                      data-launcher-tab="profiles"
                      className="launcher-tab w-full flex items-center gap-gutter-sm px-gutter-md py-gutter-sm rounded-DEFAULT text-on-surface-variant hover:bg-surface-container hover:text-on-surface font-body text-label-lg text-left transition-colors duration-state-change"
                    >
                      <span
                        className="material-symbols-outlined text-title-md"
                        aria-hidden="true"
                      >
                        folder_managed
                      </span>
                      <span data-design-text-token="label-lg">Профили</span>
                    </button>
                  </div>
                  <div className="p-gutter-md rounded-DEFAULT bg-surface-container border border-outline-variant flex items-center gap-gutter-sm">
                    <span
                      className="w-8 h-8 rounded-full bg-secondary-container text-on-secondary-container flex items-center justify-center font-headline text-label-lg"
                      aria-hidden="true"
                    >
                      A
                    </span>
                    <div className="flex flex-col">
                      <span
                        className="font-body text-label-lg text-on-surface"
                        data-design-text-token="label-lg"
                      >
                        AlexCraft
                      </span>
                      <span
                        className="font-mono text-label-sm text-outline"
                        data-design-text-token="label-sm"
                      >
                        MinLauncher ID
                      </span>
                    </div>
                  </div>
                </aside>
                <div className="lg:col-span-9 p-gutter-lg lg:p-gutter-xl bg-surface-container">
                  <div
                    id="launcher-panel-play"
                    className="launcher-panel grid grid-cols-1 md:grid-cols-12 gap-gutter-xl items-center"
                  >
                    <div className="md:col-span-7 flex flex-col gap-gutter-lg">
                      <div className="flex flex-col gap-gutter-xs">
                        <span
                          className="font-mono text-label-sm text-primary uppercase"
                          data-design-text-token="label-sm"
                        >
                          АКТИВНАЯ СБОРКА · FABRIC 0.16.9
                        </span>
                        <h3
                          className="font-headline text-headline-lg text-on-surface"
                          data-design-text-token="headline-lg"
                        >
                          Мой мир — 1.21.4
                        </h3>
                        <p
                          className="font-body text-body-md text-on-surface-variant"
                          data-design-text-token="body-md"
                        >
                          Изолированная папка с набором оптимизаций Sodium +
                          Lithium. Память: 4 096 МБ, Java 21.0.5.
                        </p>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-md">
                        <div className="p-gutter-md rounded-DEFAULT bg-surface-container-low border border-outline-variant flex flex-col gap-gutter-xs">
                          <span
                            className="font-mono text-label-sm text-outline"
                            data-design-text-token="label-sm"
                          >
                            ВЕРСИЯ MINECRAFT
                          </span>
                          <span
                            className="font-body text-title-md text-on-surface"
                            data-design-text-token="title-md"
                          >
                            Java 1.21.4 (Fabric)
                          </span>
                        </div>
                        <div className="p-gutter-md rounded-DEFAULT bg-surface-container-low border border-outline-variant flex flex-col gap-gutter-xs">
                          <span
                            className="font-mono text-label-sm text-outline"
                            data-design-text-token="label-sm"
                          >
                            ПОСЛЕДНИЙ ЗАПУСК
                          </span>
                          <span
                            className="font-body text-title-md text-on-surface tabular-nums"
                            data-design-text-token="title-md"
                          >
                            3.1 сек · сегодня
                          </span>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-gutter-md">
                        <button
                          type="button"
                          id="mock-launch-btn"
                          className="inline-flex items-center justify-center gap-gutter-sm px-gutter-xl py-gutter-md rounded-DEFAULT bg-primary text-on-primary font-body text-label-lg hover:bg-primary-container transition-colors duration-state-change"
                        >
                          <span
                            className="material-symbols-outlined text-title-md"
                            aria-hidden="true"
                          >
                            play_arrow
                          </span>
                          <span data-design-text-token="label-lg">Играть</span>
                        </button>
                        <span
                          id="mock-launch-status"
                          className="font-mono text-label-sm text-on-surface-variant"
                          data-design-text-token="label-sm"
                        >
                          Кэш библиотек проверен
                        </span>
                      </div>
                    </div>
                    <div className="md:col-span-5">
                      <div className="rounded-lg bg-surface-container-low border border-outline-variant p-gutter-sm">
                        <img
                          src="/stitch/island.webp"
                          alt="Превью мира Мой мир"
                          className="w-full aspect-square object-cover rounded-DEFAULT"
                        />
                      </div>
                    </div>
                  </div>
                  <div
                    id="launcher-panel-mods"
                    className="launcher-panel hidden flex-col gap-gutter-lg"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-gutter-md">
                      <div>
                        <span
                          className="font-mono text-label-sm text-secondary uppercase"
                          data-design-text-token="label-sm"
                        >
                          MINBOOST И МОДЫ
                        </span>
                        <h3
                          className="font-headline text-headline-md text-on-surface"
                          data-design-text-token="headline-md"
                        >
                          Установленные моды (3 из 24)
                        </h3>
                      </div>
                      <span
                        data-component-id="badge-status"
                        data-component-type="badge"
                        data-component-variant="status"
                        role="status"
                        className="inline-flex items-center px-gutter-sm py-gutter-xs rounded-full bg-secondary-container text-on-secondary-container font-mono text-label-sm"
                      >
                        <span data-design-text-token="label-sm">
                          MODRINTH SYNC
                        </span>
                      </span>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-gutter-md">
                      <div className="p-gutter-md rounded-DEFAULT bg-surface-container-low border border-outline-variant flex flex-col gap-gutter-xs">
                        <span
                          className="font-headline text-title-md text-on-surface"
                          data-design-text-token="title-md"
                        >
                          Sodium
                        </span>
                        <span
                          className="font-mono text-label-sm text-success"
                          data-design-text-token="label-sm"
                        >
                          v0.6.5 · Включён
                        </span>
                        <p
                          className="font-body text-body-sm text-on-surface-variant"
                          data-design-text-token="body-sm"
                        >
                          Оптимизация рендеринга и стабильный FPS.
                        </p>
                      </div>
                      <div className="p-gutter-md rounded-DEFAULT bg-surface-container-low border border-outline-variant flex flex-col gap-gutter-xs">
                        <span
                          className="font-headline text-title-md text-on-surface"
                          data-design-text-token="title-md"
                        >
                          Lithium
                        </span>
                        <span
                          className="font-mono text-label-sm text-success"
                          data-design-text-token="label-sm"
                        >
                          v0.14.3 · Включён
                        </span>
                        <p
                          className="font-body text-body-sm text-on-surface-variant"
                          data-design-text-token="body-sm"
                        >
                          Ускорение игровой логики и тиков мира.
                        </p>
                      </div>
                      <div className="p-gutter-md rounded-DEFAULT bg-surface-container-low border border-outline-variant flex flex-col gap-gutter-xs">
                        <span
                          className="font-headline text-title-md text-on-surface"
                          data-design-text-token="title-md"
                        >
                          Iris Shaders
                        </span>
                        <span
                          className="font-mono text-label-sm text-outline"
                          data-design-text-token="label-sm"
                        >
                          v1.8.1 · Отключён
                        </span>
                        <p
                          className="font-body text-body-sm text-on-surface-variant"
                          data-design-text-token="body-sm"
                        >
                          Поддержка шейдер-паков поверх Sodium.
                        </p>
                      </div>
                    </div>
                  </div>
                  <div
                    id="launcher-panel-perf"
                    className="launcher-panel hidden flex-col gap-gutter-lg"
                  >
                    <div>
                      <span
                        className="font-mono text-label-sm text-primary uppercase"
                        data-design-text-token="label-sm"
                      >
                        ТЕЛЕМЕТРИЯ ЗАПУСКА
                      </span>
                      <h3
                        className="font-headline text-headline-md text-on-surface"
                        data-design-text-token="headline-md"
                      >
                        Этапы последнего старта: 3.12 сек
                      </h3>
                    </div>
                    <div className="flex flex-col gap-gutter-md">
                      <div className="flex flex-col gap-gutter-xs">
                        <div className="flex justify-between font-mono text-label-sm">
                          <span
                            className="text-on-surface"
                            data-design-text-token="label-sm"
                          >
                            Проверка кэша и библиотек
                          </span>
                          <span
                            className="text-primary tabular-nums"
                            data-design-text-token="label-sm"
                          >
                            0.42 сек
                          </span>
                        </div>
                        <div className="h-2 rounded-full bg-surface-container-low overflow-hidden">
                          <div className="h-full bg-primary rounded-full w-1/6"></div>
                        </div>
                      </div>
                      <div className="flex flex-col gap-gutter-xs">
                        <div className="flex justify-between font-mono text-label-sm">
                          <span
                            className="text-on-surface"
                            data-design-text-token="label-sm"
                          >
                            Инициализация Java 21 + аргументов
                          </span>
                          <span
                            className="text-primary tabular-nums"
                            data-design-text-token="label-sm"
                          >
                            0.95 сек
                          </span>
                        </div>
                        <div className="h-2 rounded-full bg-surface-container-low overflow-hidden">
                          <div className="h-full bg-primary rounded-full w-1/3"></div>
                        </div>
                      </div>
                      <div className="flex flex-col gap-gutter-xs">
                        <div className="flex justify-between font-mono text-label-sm">
                          <span
                            className="text-on-surface"
                            data-design-text-token="label-sm"
                          >
                            Загрузка модов и окна Minecraft
                          </span>
                          <span
                            className="text-secondary tabular-nums"
                            data-design-text-token="label-sm"
                          >
                            1.75 сек
                          </span>
                        </div>
                        <div className="h-2 rounded-full bg-surface-container-low overflow-hidden">
                          <div className="h-full bg-secondary rounded-full w-3/5"></div>
                        </div>
                      </div>
                    </div>
                  </div>
                  <div
                    id="launcher-panel-profiles"
                    className="launcher-panel hidden flex-col gap-gutter-lg"
                  >
                    <div>
                      <span
                        className="font-mono text-label-sm text-primary uppercase"
                        data-design-text-token="label-sm"
                      >
                        ИЗОЛИРОВАННЫЕ ИНСТАНСЫ
                      </span>
                      <h3
                        className="font-headline text-headline-md text-on-surface"
                        data-design-text-token="headline-md"
                      >
                        3 профиля на диске
                      </h3>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-gutter-md">
                      <div className="p-gutter-md rounded-DEFAULT bg-surface-container-low border border-primary flex flex-col gap-gutter-xs">
                        <span
                          className="font-headline text-title-md text-on-surface"
                          data-design-text-token="title-md"
                        >
                          Мой мир
                        </span>
                        <span
                          className="font-mono text-label-sm text-primary"
                          data-design-text-token="label-sm"
                        >
                          1.21.4 · FABRIC
                        </span>
                        <span
                          className="font-body text-body-sm text-on-surface-variant"
                          data-design-text-token="body-sm"
                        >
                          4 ГБ RAM · 24 мода
                        </span>
                      </div>
                      <div className="p-gutter-md rounded-DEFAULT bg-surface-container-low border border-outline-variant flex flex-col gap-gutter-xs">
                        <span
                          className="font-headline text-title-md text-on-surface"
                          data-design-text-token="title-md"
                        >
                          Create Техно
                        </span>
                        <span
                          className="font-mono text-label-sm text-outline"
                          data-design-text-token="label-sm"
                        >
                          1.20.1 · FORGE
                        </span>
                        <span
                          className="font-body text-body-sm text-on-surface-variant"
                          data-design-text-token="body-sm"
                        >
                          6 ГБ RAM · 68 модов
                        </span>
                      </div>
                      <div className="p-gutter-md rounded-DEFAULT bg-surface-container-low border border-outline-variant flex flex-col gap-gutter-xs">
                        <span
                          className="font-headline text-title-md text-on-surface"
                          data-design-text-token="title-md"
                        >
                          Чистая Ванилла
                        </span>
                        <span
                          className="font-mono text-label-sm text-outline"
                          data-design-text-token="label-sm"
                        >
                          1.16.5 · VANILLA
                        </span>
                        <span
                          className="font-body text-body-sm text-on-surface-variant"
                          data-design-text-token="body-sm"
                        >
                          2 ГБ RAM · Java 8
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </section>
          <section className="max-w-[1200px] mx-auto px-gutter-md lg:px-page-margin py-section border-t border-outline-variant">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-xl items-center">
              <div className="lg:col-span-5">
                <div className="rounded-xl bg-surface-container-lowest border border-outline-variant p-gutter-md">
                  <img
                    src="/stitch/cave.webp"
                    alt="Воксельная диорама входа в пещеру с рельсами и фонарями"
                    className="w-full aspect-square object-cover rounded-lg"
                  />
                  <div className="flex items-center justify-between pt-gutter-md px-gutter-xs">
                    <span
                      className="font-mono text-label-sm text-outline"
                      data-design-text-token="label-sm"
                    >
                      02 / ПЕЩЕРА
                    </span>
                    <span
                      className="font-mono text-label-sm text-on-surface-variant"
                      data-design-text-token="label-sm"
                    >
                      ИЗОЛИРОВАННЫЕ ПАПКИ
                    </span>
                  </div>
                </div>
              </div>
              <div className="lg:col-span-7 flex flex-col gap-gutter-lg">
                <div className="flex flex-col gap-gutter-sm">
                  <span
                    className="font-mono text-label-sm text-primary uppercase"
                    data-design-text-token="label-sm"
                  >
                    ИГРОВЫЕ ПРОФИЛИ
                  </span>
                  <h2
                    className="font-display text-display-md-mobile lg:text-display-md text-on-surface text-balance"
                    data-design-text-token="display-md"
                  >
                    Настройки{" "}
                    <span className="text-primary">для каждой сборки.</span>
                  </h2>
                </div>
                <div className="flex flex-col gap-gutter-md">
                  <article
                    data-component-id="card-elevated"
                    data-component-type="card"
                    data-component-variant="elevated"
                    className="flex flex-col gap-gutter-xs p-gutter-lg rounded-lg bg-surface-container border border-outline-variant"
                  >
                    <header className="flex items-center justify-between gap-gutter-md">
                      <h3
                        className="font-headline text-title-lg text-on-surface"
                        data-design-text-token="title-lg"
                      >
                        Отдельный профиль для каждой версии
                      </h3>
                      <span
                        className="font-mono text-label-sm text-primary"
                        data-design-text-token="label-sm"
                      >
                        01
                      </span>
                    </header>
                    <p
                      className="font-body text-body-md text-on-surface-variant"
                      data-design-text-token="body-md"
                    >
                      Каждая сборка хранит свои моды, конфиги, ресурс-паки и
                      миры в отдельной папке — без конфликтов между 1.16.5 и
                      1.21.4.
                    </p>
                  </article>
                  <article
                    data-component-id="card-elevated"
                    data-component-type="card"
                    data-component-variant="elevated"
                    className="flex flex-col gap-gutter-xs p-gutter-lg rounded-lg bg-surface-container border border-outline-variant"
                  >
                    <header className="flex items-center justify-between gap-gutter-md">
                      <h3
                        className="font-headline text-title-lg text-on-surface"
                        data-design-text-token="title-lg"
                      >
                        Java и память перед стартом
                      </h3>
                      <span
                        className="font-mono text-label-sm text-primary"
                        data-design-text-token="label-sm"
                      >
                        02
                      </span>
                    </header>
                    <p
                      className="font-body text-body-md text-on-surface-variant"
                      data-design-text-token="body-md"
                    >
                      Выбирай версию Java, лимит оперативной памяти и аргументы
                      запуска прямо в карточке сборки.
                    </p>
                  </article>
                  <article
                    data-component-id="card-elevated"
                    data-component-type="card"
                    data-component-variant="elevated"
                    className="flex flex-col gap-gutter-xs p-gutter-lg rounded-lg bg-surface-container border border-outline-variant"
                  >
                    <header className="flex items-center justify-between gap-gutter-md">
                      <h3
                        className="font-headline text-title-lg text-on-surface"
                        data-design-text-token="title-lg"
                      >
                        Общий кэш библиотек
                      </h3>
                      <span
                        className="font-mono text-label-sm text-primary"
                        data-design-text-token="label-sm"
                      >
                        03
                      </span>
                    </header>
                    <p
                      className="font-body text-body-md text-on-surface-variant"
                      data-design-text-token="body-md"
                    >
                      Уже загруженные библиотеки и ассеты переиспользуются между
                      профилями, экономя место на диске и время установки.
                    </p>
                  </article>
                </div>
                <div>
                  <a
                    href="/features"
                    className="inline-flex items-center gap-gutter-xs font-body text-label-lg text-primary hover:text-primary-container transition-colors duration-state-change"
                  >
                    <span data-design-text-token="label-lg">
                      Все возможности лаунчера
                    </span>
                    <span
                      className="material-symbols-outlined text-title-md"
                      aria-hidden="true"
                    >
                      arrow_forward
                    </span>
                  </a>
                </div>
              </div>
            </div>
          </section>
          <section className="max-w-[1200px] mx-auto px-gutter-md lg:px-page-margin py-section border-t border-outline-variant">
            <div className="flex flex-wrap items-end justify-between gap-gutter-md mb-gutter-xl">
              <div className="flex flex-col gap-gutter-xs">
                <span
                  className="font-mono text-label-sm text-primary uppercase"
                  data-design-text-token="label-sm"
                >
                  ИЗ ЖУРНАЛА
                </span>
                <h2
                  className="font-display text-display-md-mobile lg:text-display-md text-on-surface"
                  data-design-text-token="display-md"
                >
                  Журнал <span className="text-primary">MinLauncher.</span>
                </h2>
              </div>
              <a
                href="/news"
                className="inline-flex items-center gap-gutter-xs font-body text-label-lg text-on-surface hover:text-primary transition-colors duration-state-change"
              >
                <span data-design-text-token="label-lg">Все заметки (6)</span>
                <span
                  className="material-symbols-outlined text-title-md"
                  aria-hidden="true"
                >
                  arrow_forward
                </span>
              </a>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-lg items-stretch">
              <a
                href="/news"
                data-component-id="card-interactive"
                data-component-type="card"
                data-component-variant="interactive"
                className="group h-full flex flex-col gap-gutter-md p-gutter-lg rounded-lg bg-surface-container-low border border-outline-variant transition-colors duration-state-change hover:bg-surface-container hover:border-outline"
              >
                <img
                  src="/stitch/portal.webp"
                  alt="Воксельная диорама фиолетового портала Нижнего мира"
                  className="w-full h-56 object-cover rounded-DEFAULT"
                />
                <header className="flex items-center justify-between gap-gutter-sm">
                  <span
                    className="font-mono text-label-sm text-secondary uppercase"
                    data-design-text-token="label-sm"
                  >
                    РЕЛИЗ · БЕТА
                  </span>
                  <span
                    className="font-mono text-label-sm text-outline tabular-nums"
                    data-design-text-token="label-sm"
                  >
                    1 минута
                  </span>
                </header>
                <div className="flex flex-col gap-gutter-xs">
                  <h3
                    className="font-headline text-title-lg text-on-surface group-hover:text-primary transition-colors duration-state-change"
                    data-design-text-token="title-lg"
                  >
                    Бета 0.3: MinBoost и моды
                  </h3>
                  <p
                    className="font-body text-body-md text-on-surface-variant"
                    data-design-text-token="body-md"
                  >
                    Повторяемые кампании MinBoost, улучшенная установка модов и
                    обновлённые страницы статистики и аккаунта.
                  </p>
                </div>
              </a>
              <a
                href="/news"
                data-component-id="card-interactive"
                data-component-type="card"
                data-component-variant="interactive"
                className="group h-full flex flex-col gap-gutter-md p-gutter-lg rounded-lg bg-surface-container-low border border-outline-variant transition-colors duration-state-change hover:bg-surface-container hover:border-outline"
              >
                <img
                  src="/stitch/island.webp"
                  alt="Воксельная мастерская с книгами зачарования и зельями"
                  className="w-full h-56 object-cover rounded-DEFAULT"
                />
                <header className="flex items-center justify-between gap-gutter-sm">
                  <span
                    className="font-mono text-label-sm text-primary uppercase"
                    data-design-text-token="label-sm"
                  >
                    РЕЛИЗ · БЕТА
                  </span>
                  <span
                    className="font-mono text-label-sm text-outline tabular-nums"
                    data-design-text-token="label-sm"
                  >
                    4 минуты
                  </span>
                </header>
                <div className="flex flex-col gap-gutter-xs">
                  <h3
                    className="font-headline text-title-lg text-on-surface group-hover:text-primary transition-colors duration-state-change"
                    data-design-text-token="title-lg"
                  >
                    Бета 0.2: единый MinLauncher
                  </h3>
                  <p
                    className="font-body text-body-md text-on-surface-variant"
                    data-design-text-token="body-md"
                  >
                    Объединили тестовые сборки, добавили социальные функции,
                    общий прогресс и обновили установщик Windows x64.
                  </p>
                </div>
              </a>
            </div>
          </section>
          <section className="max-w-[1200px] mx-auto px-gutter-md lg:px-page-margin py-section border-t border-outline-variant">
            <div className="p-gutter-xl rounded-xl bg-surface-container border border-outline-variant flex flex-col md:flex-row items-start md:items-center justify-between gap-gutter-lg">
              <div className="flex flex-col gap-gutter-xs">
                <span
                  className="font-mono text-label-sm text-outline uppercase"
                  data-design-text-token="label-sm"
                >
                  ДЛЯ WINDOWS X64 · 0.3-BETA
                </span>
                <h2
                  className="font-display text-display-md-mobile lg:text-display-md text-on-surface"
                  data-design-text-token="display-md"
                >
                  Скачать <span className="text-primary">MinLauncher.</span>
                </h2>
              </div>
              <a
                href="/download"
                data-component-id="button-with-icon"
                data-component-type="button"
                data-component-variant="with-icon"
                className="inline-flex items-center justify-center gap-gutter-sm px-gutter-xl py-gutter-md rounded-DEFAULT bg-primary text-on-primary font-body text-label-lg hover:bg-primary-container transition-colors duration-state-change"
              >
                <span
                  className="material-symbols-outlined text-title-md"
                  aria-hidden="true"
                >
                  download
                </span>
                <span data-design-text-token="label-lg">
                  Скачать MinLauncher
                </span>
              </a>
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
