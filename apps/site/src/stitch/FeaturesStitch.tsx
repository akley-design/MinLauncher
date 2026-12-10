import { useEffect, useRef } from "react";

export function FeaturesStitchPage() {
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const ctrl = new AbortController();
    const sig = ctrl.signal;
    const filters = root.querySelectorAll(".feat-filter");
    const cards = root.querySelectorAll(".feat-card");
    filters.forEach((btn) => {
      btn.addEventListener(
        "click",
        () => {
          const cat = btn.getAttribute("data-feat-filter");
          filters.forEach((b) => {
            const active = b.getAttribute("data-feat-filter") === cat;
            b.setAttribute("aria-selected", active ? "true" : "false");
            b.classList.toggle("bg-surface-container-high", active);
            b.classList.toggle("text-primary", active);
            b.classList.toggle("text-on-surface-variant", !active);
          });
          cards.forEach((card) => {
            const match =
              cat === "all" || card.getAttribute("data-feat-cat") === cat;
            card.classList.toggle("hidden", !match);
          });
        },
        { signal: sig },
      );
    });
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
                aria-current="page"
                className="font-body text-label-lg text-primary border-b-2 border-primary py-gutter-xs"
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
          <section className="max-w-[1200px] mx-auto px-gutter-md lg:px-page-margin py-section">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-xl items-center">
              <div className="lg:col-span-7 flex flex-col gap-gutter-lg">
                <div className="flex items-center justify-between border-b border-outline-variant pb-gutter-sm">
                  <span
                    className="font-mono text-label-sm text-primary uppercase"
                    data-design-text-token="label-sm"
                  >
                    ПОЛЕВОЙ СПРАВОЧНИК
                  </span>
                  <span
                    className="font-mono text-label-sm text-outline uppercase"
                    data-design-text-token="label-sm"
                  >
                    01 / ВОЗМОЖНОСТИ
                  </span>
                </div>
                <h1
                  className="font-display text-display-lg-mobile lg:text-display-lg text-on-surface text-balance"
                  data-design-text-token="display-lg"
                >
                  Что внутри <span className="text-primary">лаунчера.</span>
                </h1>
                <p
                  className="font-body text-body-lg text-on-surface-variant max-w-prose text-pretty"
                  data-design-text-token="body-lg"
                >
                  Версии, изолированные профили, подбор Java, установка модов из
                  Modrinth и честные замеры запуска — без лишних папок и ручной
                  сборки аргументов.
                </p>
                <div className="grid grid-cols-3 gap-gutter-md pt-gutter-md border-t border-outline-variant">
                  <div className="flex flex-col gap-gutter-xs">
                    <span
                      className="font-headline text-headline-md text-on-surface tabular-nums"
                      data-design-text-token="headline-md"
                    >
                      06
                    </span>
                    <span
                      className="font-mono text-label-sm text-outline"
                      data-design-text-token="label-sm"
                    >
                      МОДУЛЕЙ ЯДРА
                    </span>
                  </div>
                  <div className="flex flex-col gap-gutter-xs">
                    <span
                      className="font-headline text-headline-md text-on-surface"
                      data-design-text-token="headline-md"
                    >
                      x64
                    </span>
                    <span
                      className="font-mono text-label-sm text-outline"
                      data-design-text-token="label-sm"
                    >
                      WINDOWS
                    </span>
                  </div>
                  <div className="flex flex-col gap-gutter-xs">
                    <span
                      className="font-headline text-headline-md text-primary tabular-nums"
                      data-design-text-token="headline-md"
                    >
                      0.3
                    </span>
                    <span
                      className="font-mono text-label-sm text-outline"
                      data-design-text-token="label-sm"
                    >
                      BETA
                    </span>
                  </div>
                </div>
              </div>
              <div className="lg:col-span-5">
                <div className="rounded-xl bg-surface-container-lowest border border-outline-variant p-gutter-md">
                  <img
                    src="/stitch/cave.webp"
                    alt="Воксельная диорама пещеры MinLauncher"
                    className="w-full aspect-square object-cover rounded-lg"
                  />
                  <div className="flex items-center justify-between pt-gutter-md px-gutter-xs">
                    <span
                      className="font-mono text-label-sm text-outline"
                      data-design-text-token="label-sm"
                    >
                      CAVE / FIELD GUIDE
                    </span>
                    <span
                      className="font-mono text-label-sm text-on-surface-variant"
                      data-design-text-token="label-sm"
                    >
                      АРХИТЕКТУРА 0.3
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </section>
          <section className="max-w-[1200px] mx-auto px-gutter-md lg:px-page-margin py-section border-t border-outline-variant">
            <div className="flex flex-wrap items-center justify-between gap-gutter-md mb-gutter-xl">
              <h2
                className="font-headline text-headline-lg text-on-surface"
                data-design-text-token="headline-lg"
              >
                Ключевые системы
              </h2>
              <div
                role="tablist"
                aria-label="Фильтр возможностей"
                className="inline-flex flex-wrap items-center gap-gutter-xs p-gutter-xs rounded-DEFAULT bg-surface-container-low border border-outline-variant"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected="true"
                  data-feat-filter="all"
                  className="feat-filter px-gutter-md py-gutter-sm rounded-sm bg-surface-container-high text-primary font-body text-label-lg transition-colors duration-state-change"
                >
                  <span data-design-text-token="label-lg">Все</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected="false"
                  data-feat-filter="profiles"
                  className="feat-filter px-gutter-md py-gutter-sm rounded-sm text-on-surface-variant hover:text-on-surface font-body text-label-lg transition-colors duration-state-change"
                >
                  <span data-design-text-token="label-lg">Профили и моды</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected="false"
                  data-feat-filter="runtime"
                  className="feat-filter px-gutter-md py-gutter-sm rounded-sm text-on-surface-variant hover:text-on-surface font-body text-label-lg transition-colors duration-state-change"
                >
                  <span data-design-text-token="label-lg">Java и замеры</span>
                </button>
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-gutter-lg items-stretch">
              <article
                data-feat-cat="profiles"
                data-component-id="card-elevated"
                data-component-type="card"
                data-component-variant="elevated"
                className="feat-card h-full flex flex-col gap-gutter-md p-gutter-lg rounded-lg bg-surface-container border border-outline-variant"
              >
                <header className="flex items-center justify-between">
                  <span
                    className="material-symbols-outlined text-headline-md text-primary"
                    aria-hidden="true"
                  >
                    folder_copy
                  </span>
                  <span
                    className="font-mono text-label-sm text-outline"
                    data-design-text-token="label-sm"
                  >
                    ПРОФИЛИ
                  </span>
                </header>
                <h3
                  className="font-headline text-title-lg text-on-surface"
                  data-design-text-token="title-lg"
                >
                  Отдельные игровые папки
                </h3>
                <p
                  className="font-body text-body-md text-on-surface-variant"
                  data-design-text-token="body-md"
                >
                  Создавай отдельные инстансы Minecraft со своими модами,
                  шейдерами, мирами и параметрами запуска.
                </p>
              </article>
              <article
                data-feat-cat="runtime"
                data-component-id="card-elevated"
                data-component-type="card"
                data-component-variant="elevated"
                className="feat-card h-full flex flex-col gap-gutter-md p-gutter-lg rounded-lg bg-surface-container border border-outline-variant"
              >
                <header className="flex items-center justify-between">
                  <span
                    className="material-symbols-outlined text-headline-md text-primary"
                    aria-hidden="true"
                  >
                    memory
                  </span>
                  <span
                    className="font-mono text-label-sm text-outline"
                    data-design-text-token="label-sm"
                  >
                    RUNTIME
                  </span>
                </header>
                <h3
                  className="font-headline text-title-lg text-on-surface"
                  data-design-text-token="title-lg"
                >
                  Автоподбор Java и памяти
                </h3>
                <p
                  className="font-body text-body-md text-on-surface-variant"
                  data-design-text-token="body-md"
                >
                  Лаунчер подбирает совместимую Java (8, 17 или 21) под
                  выбранную версию игры и сохраняет лимит ОЗУ на профиль.
                </p>
              </article>
              <article
                data-feat-cat="runtime"
                data-component-id="card-elevated"
                data-component-type="card"
                data-component-variant="elevated"
                className="feat-card h-full flex flex-col gap-gutter-md p-gutter-lg rounded-lg bg-surface-container border border-outline-variant"
              >
                <header className="flex items-center justify-between">
                  <span
                    className="material-symbols-outlined text-headline-md text-primary"
                    aria-hidden="true"
                  >
                    cached
                  </span>
                  <span
                    className="font-mono text-label-sm text-outline"
                    data-design-text-token="label-sm"
                  >
                    CACHE
                  </span>
                </header>
                <h3
                  className="font-headline text-title-lg text-on-surface"
                  data-design-text-token="title-lg"
                >
                  Повторное использование кэша
                </h3>
                <p
                  className="font-body text-body-md text-on-surface-variant"
                  data-design-text-token="body-md"
                >
                  Уже скачанные библиотеки и ресурсы проверяются по хешу и
                  переиспользуются во всех новых сборках.
                </p>
              </article>
              <article
                data-feat-cat="profiles"
                data-component-id="card-elevated"
                data-component-type="card"
                data-component-variant="elevated"
                className="feat-card h-full flex flex-col gap-gutter-md p-gutter-lg rounded-lg bg-surface-container border border-outline-variant"
              >
                <header className="flex items-center justify-between">
                  <span
                    className="material-symbols-outlined text-headline-md text-secondary"
                    aria-hidden="true"
                  >
                    extension
                  </span>
                  <span
                    className="font-mono text-label-sm text-secondary"
                    data-design-text-token="label-sm"
                  >
                    МОДЫ · 0.3
                  </span>
                </header>
                <h3
                  className="font-headline text-title-lg text-on-surface"
                  data-design-text-token="title-lg"
                >
                  Установка модов с зависимостями
                </h3>
                <p
                  className="font-body text-body-md text-on-surface-variant"
                  data-design-text-token="body-md"
                >
                  Поддержка Fabric, Forge и NeoForge с автоматическим
                  разрешением зависимостей и проверкой совместимости.
                </p>
              </article>
              <article
                data-feat-cat="profiles"
                data-component-id="card-elevated"
                data-component-type="card"
                data-component-variant="elevated"
                className="feat-card h-full flex flex-col gap-gutter-md p-gutter-lg rounded-lg bg-surface-container border border-outline-variant"
              >
                <header className="flex items-center justify-between">
                  <span
                    className="material-symbols-outlined text-headline-md text-secondary"
                    aria-hidden="true"
                  >
                    bolt
                  </span>
                  <span
                    className="font-mono text-label-sm text-secondary"
                    data-design-text-token="label-sm"
                  >
                    MINBOOST
                  </span>
                </header>
                <h3
                  className="font-headline text-title-lg text-on-surface"
                  data-design-text-token="title-lg"
                >
                  Кампании MinBoost
                </h3>
                <p
                  className="font-body text-body-md text-on-surface-variant"
                  data-design-text-token="body-md"
                >
                  Повторяемые кампании, общий прогресс и синхронизация
                  достижений с аккаунтом MinLauncher.
                </p>
              </article>
              <article
                data-feat-cat="runtime"
                data-component-id="card-elevated"
                data-component-type="card"
                data-component-variant="elevated"
                className="feat-card h-full flex flex-col gap-gutter-md p-gutter-lg rounded-lg bg-surface-container border border-outline-variant"
              >
                <header className="flex items-center justify-between">
                  <span
                    className="material-symbols-outlined text-headline-md text-primary"
                    aria-hidden="true"
                  >
                    timer
                  </span>
                  <span
                    className="font-mono text-label-sm text-outline"
                    data-design-text-token="label-sm"
                  >
                    BENCH
                  </span>
                </header>
                <h3
                  className="font-headline text-title-lg text-on-surface"
                  data-design-text-token="title-lg"
                >
                  Прозрачные замеры запуска
                </h3>
                <p
                  className="font-body text-body-md text-on-surface-variant"
                  data-design-text-token="body-md"
                >
                  Измеряй каждый этап старта игры и сравнивай результаты с
                  учётом конфигурации ПК и условий теста.
                </p>
              </article>
            </div>
          </section>
          <section className="max-w-[1200px] mx-auto px-gutter-md lg:px-page-margin py-section border-t border-outline-variant">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-xl items-center">
              <div className="lg:col-span-6 flex flex-col gap-gutter-lg">
                <span
                  className="font-mono text-label-sm text-primary uppercase"
                  data-design-text-token="label-sm"
                >
                  ПРОИЗВОДИТЕЛЬНОСТЬ
                </span>
                <h2
                  className="font-headline text-headline-lg text-on-surface"
                  data-design-text-token="headline-lg"
                >
                  Скорость, которую можно проверить
                </h2>
                <p
                  className="font-body text-body-md text-on-surface-variant text-pretty"
                  data-design-text-token="body-md"
                >
                  Тест на стенде Ryzen 5 5600X · 16 ГБ RAM · NVMe SSD для
                  Minecraft Java 1.21.4 + Fabric.
                </p>
                <div className="p-gutter-lg rounded-lg bg-surface-container border border-outline-variant flex flex-col gap-gutter-md">
                  <div className="flex flex-col gap-gutter-xs">
                    <div className="flex justify-between font-mono text-label-sm">
                      <span
                        className="text-on-surface"
                        data-design-text-token="label-sm"
                      >
                        Повторный старт (тёплый кэш)
                      </span>
                      <span
                        className="text-primary tabular-nums"
                        data-design-text-token="label-sm"
                      >
                        2.9 сек
                      </span>
                    </div>
                    <div className="h-3 rounded-full bg-surface-container-low overflow-hidden">
                      <div className="h-full bg-primary rounded-full w-2/5"></div>
                    </div>
                  </div>
                  <div className="flex flex-col gap-gutter-xs">
                    <div className="flex justify-between font-mono text-label-sm">
                      <span
                        className="text-on-surface-variant"
                        data-design-text-token="label-sm"
                      >
                        Первый старт (холодная проверка)
                      </span>
                      <span
                        className="text-on-surface-variant tabular-nums"
                        data-design-text-token="label-sm"
                      >
                        6.8 сек
                      </span>
                    </div>
                    <div className="h-3 rounded-full bg-surface-container-low overflow-hidden">
                      <div className="h-full bg-outline rounded-full w-4/5"></div>
                    </div>
                  </div>
                </div>
              </div>
              <div className="lg:col-span-6">
                <div className="rounded-xl bg-surface-container-lowest border border-outline-variant p-gutter-md">
                  <img
                    src="/stitch/cave.webp"
                    alt="Воксельная диорама редстоун-механизма замеров"
                    className="w-full aspect-video object-cover rounded-lg"
                  />
                  <div className="flex items-center justify-between pt-gutter-md px-gutter-xs">
                    <span
                      className="font-mono text-label-sm text-outline"
                      data-design-text-token="label-sm"
                    >
                      BENCH / TELEMETRY
                    </span>
                    <span
                      className="font-mono text-label-sm text-on-surface-variant"
                      data-design-text-token="label-sm"
                    >
                      MINECRAFT 1.21.4
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </section>
          <section className="max-w-[1200px] mx-auto px-gutter-md lg:px-page-margin py-section border-t border-outline-variant">
            <div className="p-gutter-xl rounded-xl bg-surface-container border border-outline-variant flex flex-col md:flex-row items-start md:items-center justify-between gap-gutter-lg">
              <h2
                className="font-headline text-headline-md text-on-surface"
                data-design-text-token="headline-md"
              >
                Осталось выбрать версию и нажать «Играть».
              </h2>
              <a
                href="/download"
                data-component-id="button-with-icon"
                data-component-type="button"
                data-component-variant="with-icon"
                className="inline-flex items-center justify-center gap-gutter-sm px-gutter-xl py-gutter-md rounded-DEFAULT bg-primary text-on-primary font-body text-label-lg hover:bg-primary-container transition-colors duration-state-change"
              >
                <span data-design-text-token="label-lg">Скачать лаунчер</span>
                <span
                  className="material-symbols-outlined text-title-md"
                  aria-hidden="true"
                >
                  arrow_forward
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
