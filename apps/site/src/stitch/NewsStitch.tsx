import { useEffect, useRef } from "react";

export function NewsStitchPage() {
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const ctrl = new AbortController();
    const sig = ctrl.signal;
    const catTabs = root.querySelectorAll(".news-cat-tab");
    const items = root.querySelectorAll("[data-news-item]");
    const searchInput = root.querySelector<HTMLInputElement>("#news-search");
    let currentCat = "all";
    function applyFilter() {
      const q = (searchInput ? searchInput.value : "").trim().toLowerCase();
      items.forEach((el) => {
        const catMatch =
          currentCat === "all" || el.getAttribute("data-cat") === currentCat;
        const textMatch =
          !q || (el.textContent ?? "").toLowerCase().includes(q);
        el.classList.toggle("hidden", !(catMatch && textMatch));
      });
    }
    catTabs.forEach((tab) => {
      tab.addEventListener(
        "click",
        () => {
          currentCat = tab.getAttribute("data-news-cat") ?? "all";
          catTabs.forEach((t) => {
            const active = t.getAttribute("data-news-cat") === currentCat;
            t.setAttribute("aria-selected", active ? "true" : "false");
            t.classList.toggle("bg-surface-container-high", active);
            t.classList.toggle("text-primary", active);
            t.classList.toggle("text-on-surface-variant", !active);
          });
          applyFilter();
        },
        { signal: sig },
      );
    });
    searchInput?.addEventListener("input", applyFilter, { signal: sig });
    const reader = root.querySelector("#note-reader");
    const readerTitle = root.querySelector("#note-reader-title");
    const readerBody = root.querySelector("#note-reader-body");
    const closeReader = root.querySelector("#close-reader-btn");
    root.querySelectorAll(".read-note-btn").forEach((btn) => {
      btn.addEventListener(
        "click",
        () => {
          if (readerTitle)
            readerTitle.textContent = btn.getAttribute("data-note-title");
          if (readerBody)
            readerBody.textContent = btn.getAttribute("data-note-body");
          reader?.classList.remove("hidden");
          reader?.classList.add("flex");
        },
        { signal: sig },
      );
    });
    closeReader?.addEventListener(
      "click",
      () => {
        reader?.classList.add("hidden");
        reader?.classList.remove("flex");
      },
      { signal: sig },
    );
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
                aria-current="page"
                className="font-body text-label-lg text-primary border-b-2 border-primary py-gutter-xs"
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
          <section className="max-w-[1200px] mx-auto px-gutter-md lg:px-page-margin py-section flex flex-col gap-gutter-xl">
            <div className="flex flex-col gap-gutter-md">
              <div className="flex items-center justify-between border-b border-outline-variant pb-gutter-sm">
                <div className="inline-flex items-center gap-gutter-sm">
                  <span
                    data-component-id="badge-dot"
                    data-component-type="badge"
                    data-component-variant="dot"
                    role="status"
                    aria-label="Журнал обновлён"
                    className="inline-block w-2.5 h-2.5 rounded-full bg-primary"
                  ></span>
                  <span
                    className="font-mono text-label-sm text-primary uppercase"
                    data-design-text-token="label-sm"
                  >
                    ЖУРНАЛ
                  </span>
                </div>
                <span
                  className="font-mono text-label-sm text-outline uppercase"
                  data-design-text-token="label-sm"
                >
                  02 / ЗАМЕТКИ
                </span>
              </div>
              <div className="flex flex-col md:flex-row md:items-end justify-between gap-gutter-lg">
                <div>
                  <h1
                    className="font-display text-display-lg-mobile lg:text-display-lg text-on-surface text-balance"
                    data-design-text-token="display-lg"
                  >
                    Заметки <span className="text-primary">и наблюдения.</span>
                  </h1>
                  <p
                    className="font-body text-body-lg text-on-surface-variant mt-gutter-sm max-w-prose"
                    data-design-text-token="body-lg"
                  >
                    О релизах, производительности и технических деталях, которые
                    обычно остаются за кадром.
                  </p>
                </div>
                <div className="flex items-baseline gap-gutter-sm px-gutter-lg py-gutter-md rounded-lg bg-surface-container border border-outline-variant">
                  <span
                    className="font-display text-display-md-mobile text-primary tabular-nums"
                    data-design-text-token="display-md-mobile"
                  >
                    06
                  </span>
                  <span
                    className="font-mono text-label-sm text-outline uppercase"
                    data-design-text-token="label-sm"
                  >
                    ЗАПИСЕЙ
                  </span>
                </div>
              </div>
            </div>
            <article className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-lg p-gutter-lg rounded-xl bg-surface-container border border-outline-variant items-center">
              <div className="lg:col-span-6">
                <img
                  src="/stitch/portal.webp"
                  alt="Бета 0.3: MinBoost и моды"
                  className="w-full h-72 object-cover rounded-lg"
                />
              </div>
              <div className="lg:col-span-6 flex flex-col gap-gutter-md">
                <div className="flex items-center justify-between">
                  <span
                    className="font-mono text-label-sm text-secondary uppercase"
                    data-design-text-token="label-sm"
                  >
                    РЕЛИЗ · БЕТА · ГЛАВНАЯ ЗАПИСЬ
                  </span>
                  <span
                    className="font-mono text-label-sm text-outline tabular-nums"
                    data-design-text-token="label-sm"
                  >
                    1 минута
                  </span>
                </div>
                <h2
                  className="font-headline text-headline-lg text-on-surface"
                  data-design-text-token="headline-lg"
                >
                  Бета 0.3: MinBoost и моды
                </h2>
                <p
                  className="font-body text-body-md text-on-surface-variant text-pretty"
                  data-design-text-token="body-md"
                >
                  Повторяемые кампании MinBoost, улучшенная установка модов с
                  автоматической проверкой зависимостей и обновлённые страницы
                  статистики, активности и аккаунта.
                </p>
                <div>
                  <button
                    type="button"
                    className="read-note-btn inline-flex items-center gap-gutter-xs font-body text-label-lg text-primary hover:text-primary-container"
                    data-note-title="Бета 0.3: MinBoost и моды"
                    data-note-body="В обновлении 0.3-beta мы сосредоточились на скорости и предсказуемости работы с модами. Кампании MinBoost теперь можно повторять, прогресс синхронизируется с аккаунтом, а установщик модов автоматически подтягивает нужные библиотеки для Fabric, Forge и NeoForge."
                  >
                    <span data-design-text-token="label-lg">
                      Читать заметку
                    </span>
                    <span
                      className="material-symbols-outlined text-title-md"
                      aria-hidden="true"
                    >
                      arrow_forward
                    </span>
                  </button>
                </div>
              </div>
            </article>
            <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-gutter-md pt-gutter-md border-t border-outline-variant">
              <div
                role="tablist"
                aria-label="Категории журнала"
                className="inline-flex flex-wrap items-center gap-gutter-xs p-gutter-xs rounded-DEFAULT bg-surface-container-low border border-outline-variant"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected="true"
                  data-news-cat="all"
                  className="news-cat-tab px-gutter-md py-gutter-sm rounded-sm bg-surface-container-high text-primary font-body text-label-lg"
                >
                  <span data-design-text-token="label-lg">Все</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected="false"
                  data-news-cat="release"
                  className="news-cat-tab px-gutter-md py-gutter-sm rounded-sm text-on-surface-variant hover:text-on-surface font-body text-label-lg"
                >
                  <span data-design-text-token="label-lg">Релизы</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected="false"
                  data-news-cat="perf"
                  className="news-cat-tab px-gutter-md py-gutter-sm rounded-sm text-on-surface-variant hover:text-on-surface font-body text-label-lg"
                >
                  <span data-design-text-token="label-lg">
                    Производительность
                  </span>
                </button>
              </div>
              <label
                data-component-id="input-field-icon"
                data-component-type="input-field"
                data-component-variant="with-icon"
                className="relative flex items-center md:w-72"
              >
                <span
                  aria-hidden="true"
                  className="material-symbols-outlined text-title-md text-outline absolute left-3 pointer-events-none"
                >
                  search
                </span>
                <input
                  id="news-search"
                  type="search"
                  placeholder="Поиск по заметкам..."
                  className="w-full pl-10 pr-gutter-md py-gutter-sm rounded-DEFAULT bg-surface-container-lowest border border-outline-variant text-on-surface placeholder-outline font-body text-body-md focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                />
              </label>
            </div>
            <div
              id="note-reader"
              className="hidden p-gutter-lg rounded-lg bg-surface-container-high border border-primary flex-col gap-gutter-sm"
            >
              <div className="flex items-center justify-between gap-gutter-md">
                <h3
                  id="note-reader-title"
                  className="font-headline text-title-lg text-primary"
                  data-design-text-token="title-lg"
                >
                  Заголовок
                </h3>
                <button
                  type="button"
                  id="close-reader-btn"
                  aria-label="Закрыть заметку"
                  className="inline-flex items-center justify-center w-8 h-8 rounded-DEFAULT bg-surface-container text-on-surface-variant hover:text-on-surface"
                >
                  <span
                    className="material-symbols-outlined text-title-md"
                    aria-hidden="true"
                  >
                    close
                  </span>
                </button>
              </div>
              <p
                id="note-reader-body"
                className="font-body text-body-md text-on-surface"
                data-design-text-token="body-md"
              ></p>
            </div>
            <div id="news-list" className="flex flex-col gap-gutter-md">
              <article
                data-news-item
                data-cat="release"
                className="grid grid-cols-1 md:grid-cols-12 gap-gutter-lg items-center p-gutter-lg rounded-lg bg-surface-container-low border border-outline-variant hover:bg-surface-container transition-colors duration-state-change"
              >
                <span
                  className="md:col-span-1 font-mono text-label-sm text-outline tabular-nums"
                  data-design-text-token="label-sm"
                >
                  02
                </span>
                <div className="md:col-span-7 flex flex-col gap-gutter-xs">
                  <span
                    className="font-mono text-label-sm text-primary uppercase"
                    data-design-text-token="label-sm"
                  >
                    РЕЛИЗ · БЕТА · 4 МИНУТЫ
                  </span>
                  <h3
                    className="font-headline text-title-lg text-on-surface"
                    data-design-text-token="title-lg"
                  >
                    Бета 0.2: единый MinLauncher
                  </h3>
                  <p
                    className="font-body text-body-md text-on-surface-variant"
                    data-design-text-token="body-md"
                  >
                    Объединили прежние тестовые сборки, добавили социальные
                    функции и общий прогресс, обновили запуск и установщик.
                  </p>
                </div>
                <div className="md:col-span-4">
                  <img
                    src="/stitch/island.webp"
                    alt="Бета 0.2"
                    className="w-full h-36 object-cover rounded-DEFAULT"
                  />
                </div>
              </article>
              <article
                data-news-item
                data-cat="release"
                className="grid grid-cols-1 md:grid-cols-12 gap-gutter-lg items-center p-gutter-lg rounded-lg bg-surface-container-low border border-outline-variant hover:bg-surface-container transition-colors duration-state-change"
              >
                <span
                  className="md:col-span-1 font-mono text-label-sm text-outline tabular-nums"
                  data-design-text-token="label-sm"
                >
                  03
                </span>
                <div className="md:col-span-7 flex flex-col gap-gutter-xs">
                  <span
                    className="font-mono text-label-sm text-primary uppercase"
                    data-design-text-token="label-sm"
                  >
                    РЕЛИЗ · БЕТА · 3 МИНУТЫ
                  </span>
                  <h3
                    className="font-headline text-title-lg text-on-surface"
                    data-design-text-token="title-lg"
                  >
                    Бета 0.1.1: что изменилось
                  </h3>
                  <p
                    className="font-body text-body-md text-on-surface-variant"
                    data-design-text-token="body-md"
                  >
                    Сравнение с 0.1.0-beta: обновлённый интерфейс, аккаунт
                    MinLauncher и больше контроля над игровыми сборками.
                  </p>
                </div>
                <div className="md:col-span-4">
                  <img
                    src="/stitch/island.webp"
                    alt="Бета 0.1.1"
                    className="w-full h-36 object-cover rounded-DEFAULT"
                  />
                </div>
              </article>
              <article
                data-news-item
                data-cat="perf"
                className="grid grid-cols-1 md:grid-cols-12 gap-gutter-lg items-center p-gutter-lg rounded-lg bg-surface-container-low border border-outline-variant hover:bg-surface-container transition-colors duration-state-change"
              >
                <span
                  className="md:col-span-1 font-mono text-label-sm text-outline tabular-nums"
                  data-design-text-token="label-sm"
                >
                  04
                </span>
                <div className="md:col-span-7 flex flex-col gap-gutter-xs">
                  <span
                    className="font-mono text-label-sm text-secondary uppercase"
                    data-design-text-token="label-sm"
                  >
                    ПРОИЗВОДИТЕЛЬНОСТЬ · 4 МИНУТЫ
                  </span>
                  <h3
                    className="font-headline text-title-lg text-on-surface"
                    data-design-text-token="title-lg"
                  >
                    Скорость, которую можно проверить
                  </h3>
                  <p
                    className="font-body text-body-md text-on-surface-variant"
                    data-design-text-token="body-md"
                  >
                    Почему мы измеряем запуск отдельно от лаунчера и публикуем
                    условия теста вместе с результатами.
                  </p>
                </div>
                <div className="md:col-span-4">
                  <img
                    src="/stitch/cave.webp"
                    alt="Замеры скорости"
                    className="w-full h-36 object-cover rounded-DEFAULT"
                  />
                </div>
              </article>
              <article
                data-news-item
                data-cat="perf"
                className="grid grid-cols-1 md:grid-cols-12 gap-gutter-lg items-center p-gutter-lg rounded-lg bg-surface-container-low border border-outline-variant hover:bg-surface-container transition-colors duration-state-change"
              >
                <span
                  className="md:col-span-1 font-mono text-label-sm text-outline tabular-nums"
                  data-design-text-token="label-sm"
                >
                  05
                </span>
                <div className="md:col-span-7 flex flex-col gap-gutter-xs">
                  <span
                    className="font-mono text-label-sm text-outline uppercase"
                    data-design-text-token="label-sm"
                  >
                    ВОЗМОЖНОСТИ · 3 МИНУТЫ
                  </span>
                  <h3
                    className="font-headline text-title-lg text-on-surface"
                    data-design-text-token="title-lg"
                  >
                    Версии Minecraft и профили
                  </h3>
                  <p
                    className="font-body text-body-md text-on-surface-variant"
                    data-design-text-token="body-md"
                  >
                    Как хранить разные версии Minecraft с отдельными
                    настройками, мирами и параметрами Java.
                  </p>
                </div>
                <div className="md:col-span-4">
                  <img
                    src="/stitch/cave.webp"
                    alt="Версии и профили"
                    className="w-full h-36 object-cover rounded-DEFAULT"
                  />
                </div>
              </article>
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
