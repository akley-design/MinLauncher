import { useEffect, useRef } from "react";

export interface StitchStatDataset {
  total: string;
  delta: string;
  peak: string;
  peakDate: string;
  start: string;
  end: string;
  values: number[];
}

const EMPTY: StitchStatDataset = {
  total: "—",
  delta: "Нет данных",
  peak: "—",
  peakDate: "",
  start: "",
  end: "",
  values: [],
};

export interface StatisticsStitchProps {
  datasets?: Partial<Record<"7" | "30" | "90", StitchStatDataset>>;
}

export function StatisticsStitchPage(props: StatisticsStitchProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const datasetsRef = useRef(props.datasets);
  datasetsRef.current = props.datasets;
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const ctrl = new AbortController();
    const sig = ctrl.signal;
    const datasets = datasetsRef.current;
    const container = root.querySelector<HTMLElement>("#bars-container");
    const readout = root.querySelector("#chart-hover-readout");
    const kpiTotal = root.querySelector("#kpi-total");
    const kpiDelta = root.querySelector("#kpi-delta");
    const kpiPeak = root.querySelector("#kpi-peak");
    const kpiPeakDate = root.querySelector("#kpi-peak-date");
    const startLabel = root.querySelector("#chart-start-label");
    const endLabel = root.querySelector("#chart-end-label");
    if (!container) return;
    function renderPeriod(key: string) {
      const d = datasets?.[key as "7" | "30" | "90"] ?? EMPTY;
      if (kpiTotal) kpiTotal.textContent = d.total;
      if (kpiDelta) kpiDelta.textContent = d.delta;
      if (kpiPeak) kpiPeak.textContent = d.peak;
      if (kpiPeakDate) kpiPeakDate.textContent = d.peakDate;
      if (startLabel) startLabel.textContent = d.start;
      if (endLabel) endLabel.textContent = d.end;
      container!.replaceChildren();
      if (!d.values.length) return;
      const maxVal = Math.max(...d.values);
      d.values.forEach((val, idx) => {
        const pct = Math.max(12, Math.round((val / maxVal) * 100));
        const bar = document.createElement("button");
        bar.type = "button";
        bar.className =
          "flex-1 rounded-t-sm bg-primary-container hover:bg-primary transition-colors duration-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary";
        bar.style.height = pct + "%";
        bar.setAttribute("aria-label", `День ${idx + 1}: ${val} установок`);
        const show = () => {
          if (readout)
            readout.textContent = `День ${idx + 1}: ${val.toLocaleString("ru-RU")} уст.`;
        };
        bar.addEventListener("mouseenter", show, { signal: sig });
        bar.addEventListener("focus", show, { signal: sig });
        container!.appendChild(bar);
      });
    }
    root.querySelectorAll(".period-tab").forEach((tab) => {
      tab.addEventListener(
        "click",
        () => {
          const period = tab.getAttribute("data-period") ?? "30";
          root.querySelectorAll(".period-tab").forEach((tb) => {
            const active = tb.getAttribute("data-period") === period;
            tb.setAttribute("aria-selected", active ? "true" : "false");
            tb.classList.toggle("bg-surface-container-high", active);
            tb.classList.toggle("text-primary", active);
            tb.classList.toggle("text-on-surface-variant", !active);
          });
          renderPeriod(period);
        },
        { signal: sig },
      );
    });
    renderPeriod("30");
    return () => ctrl.abort();
    // datasets are read through a ref; re-render on new data is handled by
    // the wrapper remounting via key when stats arrive.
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
                aria-current="page"
                className="font-body text-label-lg text-primary border-b-2 border-primary py-gutter-xs"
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
          <section className="max-w-[1200px] mx-auto px-gutter-md lg:px-page-margin py-section flex flex-col gap-gutter-xl">
            <div className="flex flex-col gap-gutter-md">
              <div className="flex items-center justify-between border-b border-outline-variant pb-gutter-sm">
                <div className="inline-flex items-center gap-gutter-sm">
                  <span
                    data-component-id="badge-dot"
                    data-component-type="badge"
                    data-component-variant="dot"
                    role="status"
                    aria-label="Данные активны"
                    className="inline-block w-2.5 h-2.5 rounded-full bg-primary"
                  ></span>
                  <span
                    className="font-mono text-label-sm text-primary uppercase"
                    data-design-text-token="label-sm"
                  >
                    ДАННЫЕ СООБЩЕСТВА
                  </span>
                </div>
                <span
                  className="font-mono text-label-sm text-outline uppercase"
                  data-design-text-token="label-sm"
                >
                  ACTIVITY · UTC
                </span>
              </div>
              <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-gutter-lg">
                <div>
                  <h1
                    className="font-display text-display-lg-mobile lg:text-display-lg text-on-surface text-balance"
                    data-design-text-token="display-lg"
                  >
                    Пульс <span className="text-primary">сообщества.</span>
                  </h1>
                  <p
                    className="font-body text-body-lg text-on-surface-variant mt-gutter-sm"
                    data-design-text-token="body-lg"
                  >
                    Уникальные установки, запускавшие Minecraft Java · границы
                    суток по UTC.
                  </p>
                </div>
                <div
                  role="tablist"
                  aria-label="Период статистики"
                  className="inline-flex items-center gap-gutter-xs p-gutter-xs rounded-DEFAULT bg-surface-container-low border border-outline-variant w-fit"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected="false"
                    data-period="7"
                    className="period-tab px-gutter-md py-gutter-sm rounded-sm text-on-surface-variant hover:text-on-surface font-body text-label-lg transition-colors duration-state-change"
                  >
                    <span data-design-text-token="label-lg">7 дней</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected="true"
                    data-period="30"
                    className="period-tab px-gutter-md py-gutter-sm rounded-sm bg-surface-container-high text-primary font-body text-label-lg transition-colors duration-state-change"
                  >
                    <span data-design-text-token="label-lg">30 дней</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected="false"
                    data-period="90"
                    className="period-tab px-gutter-md py-gutter-sm rounded-sm text-on-surface-variant hover:text-on-surface font-body text-label-lg transition-colors duration-state-change"
                  >
                    <span data-design-text-token="label-lg">90 дней</span>
                  </button>
                </div>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-gutter-lg items-stretch">
              <article className="p-gutter-lg rounded-lg bg-surface-container border border-outline-variant flex flex-col justify-between gap-gutter-sm">
                <span
                  className="font-mono text-label-sm text-outline uppercase"
                  data-design-text-token="label-sm"
                >
                  УСТАНОВОК ЗА ПЕРИОД
                </span>
                <span
                  id="kpi-total"
                  className="font-display text-display-md-mobile text-on-surface tabular-nums"
                  data-design-text-token="display-md-mobile"
                >
                  18 420
                </span>
                <span
                  id="kpi-delta"
                  className="font-mono text-label-sm text-success tabular-nums"
                  data-design-text-token="label-sm"
                >
                  +14.2% к прошлому
                </span>
              </article>
              <article className="p-gutter-lg rounded-lg bg-surface-container border border-outline-variant flex flex-col justify-between gap-gutter-sm">
                <span
                  className="font-mono text-label-sm text-outline uppercase"
                  data-design-text-token="label-sm"
                >
                  ПИКОВЫЙ ДЕНЬ
                </span>
                <span
                  id="kpi-peak"
                  className="font-display text-display-md-mobile text-primary tabular-nums"
                  data-design-text-token="display-md-mobile"
                >
                  2 140
                </span>
                <span
                  id="kpi-peak-date"
                  className="font-mono text-label-sm text-on-surface-variant tabular-nums"
                  data-design-text-token="label-sm"
                >
                  18 нояб. · UTC
                </span>
              </article>
              <article className="p-gutter-lg rounded-lg bg-surface-container border border-outline-variant flex flex-col justify-between gap-gutter-sm">
                <span
                  className="font-mono text-label-sm text-outline uppercase"
                  data-design-text-token="label-sm"
                >
                  СРЕДНИЙ ЗАПУСК
                </span>
                <span
                  className="font-display text-display-md-mobile text-on-surface tabular-nums"
                  data-design-text-token="display-md-mobile"
                >
                  3.4 сек
                </span>
                <span
                  className="font-mono text-label-sm text-on-surface-variant"
                  data-design-text-token="label-sm"
                >
                  С тёплым кэшем
                </span>
              </article>
              <article className="p-gutter-lg rounded-lg bg-surface-container border border-outline-variant flex flex-col justify-between gap-gutter-sm">
                <span
                  className="font-mono text-label-sm text-outline uppercase"
                  data-design-text-token="label-sm"
                >
                  АКТИВНЫХ СБОРОК
                </span>
                <span
                  className="font-display text-display-md-mobile text-secondary tabular-nums"
                  data-design-text-token="display-md-mobile"
                >
                  42 890
                </span>
                <span
                  className="font-mono text-label-sm text-on-surface-variant"
                  data-design-text-token="label-sm"
                >
                  ~2.3 на установку
                </span>
              </article>
            </div>
            <div className="p-gutter-lg lg:p-gutter-xl rounded-xl bg-surface-container border border-outline-variant flex flex-col gap-gutter-lg">
              <div className="flex flex-wrap items-center justify-between gap-gutter-md">
                <div>
                  <span
                    className="font-mono text-label-sm text-primary uppercase"
                    data-design-text-token="label-sm"
                  >
                    АКТИВНОСТЬ ПО ДНЯМ
                  </span>
                  <h2
                    className="font-headline text-headline-md text-on-surface"
                    data-design-text-token="headline-md"
                  >
                    Запуски игры по дням
                  </h2>
                </div>
                <span
                  id="chart-hover-readout"
                  className="font-mono text-label-sm text-on-surface-variant tabular-nums px-gutter-md py-gutter-xs rounded-full bg-surface-container-low border border-outline-variant"
                  data-design-text-token="label-sm"
                >
                  Наведите на столбец для деталей
                </span>
              </div>
              <div
                id="bars-container"
                role="group"
                aria-label="Количество уникальных установок по дням"
                className="h-64 flex items-end gap-gutter-xs pt-gutter-lg border-b border-outline-variant"
              ></div>
              <div className="flex items-center justify-between font-mono text-label-sm text-outline">
                <span id="chart-start-label" data-design-text-token="label-sm">
                  11 нояб.
                </span>
                <span data-design-text-token="label-sm">
                  УНИКАЛЬНЫЕ УСТАНОВКИ / ДЕНЬ · UTC
                </span>
                <span id="chart-end-label" data-design-text-token="label-sm">
                  10 дек.
                </span>
              </div>
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-gutter-lg items-stretch">
              <article className="p-gutter-lg rounded-xl bg-surface-container border border-outline-variant flex flex-col gap-gutter-md">
                <div className="flex items-center justify-between">
                  <h3
                    className="font-headline text-title-lg text-on-surface"
                    data-design-text-token="title-lg"
                  >
                    Популярные версии Java
                  </h3>
                  <span
                    className="font-mono text-label-sm text-outline"
                    data-design-text-token="label-sm"
                  >
                    ДОЛЯ ЗАПУСКОВ
                  </span>
                </div>
                <div className="flex flex-col gap-gutter-md">
                  <div className="flex flex-col gap-gutter-xs">
                    <div className="flex justify-between font-mono text-label-sm">
                      <span
                        className="text-on-surface"
                        data-design-text-token="label-sm"
                      >
                        1.21.4
                      </span>
                      <span
                        className="text-primary tabular-nums"
                        data-design-text-token="label-sm"
                      >
                        44%
                      </span>
                    </div>
                    <div className="h-2.5 rounded-full bg-surface-container-low overflow-hidden">
                      <div className="h-full bg-primary rounded-full w-[44%]"></div>
                    </div>
                  </div>
                  <div className="flex flex-col gap-gutter-xs">
                    <div className="flex justify-between font-mono text-label-sm">
                      <span
                        className="text-on-surface"
                        data-design-text-token="label-sm"
                      >
                        1.20.1
                      </span>
                      <span
                        className="text-on-surface-variant tabular-nums"
                        data-design-text-token="label-sm"
                      >
                        29%
                      </span>
                    </div>
                    <div className="h-2.5 rounded-full bg-surface-container-low overflow-hidden">
                      <div className="h-full bg-primary-container rounded-full w-[29%]"></div>
                    </div>
                  </div>
                  <div className="flex flex-col gap-gutter-xs">
                    <div className="flex justify-between font-mono text-label-sm">
                      <span
                        className="text-on-surface"
                        data-design-text-token="label-sm"
                      >
                        1.19.2
                      </span>
                      <span
                        className="text-on-surface-variant tabular-nums"
                        data-design-text-token="label-sm"
                      >
                        16%
                      </span>
                    </div>
                    <div className="h-2.5 rounded-full bg-surface-container-low overflow-hidden">
                      <div className="h-full bg-secondary rounded-full w-[16%]"></div>
                    </div>
                  </div>
                  <div className="flex flex-col gap-gutter-xs">
                    <div className="flex justify-between font-mono text-label-sm">
                      <span
                        className="text-on-surface"
                        data-design-text-token="label-sm"
                      >
                        1.16.5 и ниже
                      </span>
                      <span
                        className="text-outline tabular-nums"
                        data-design-text-token="label-sm"
                      >
                        11%
                      </span>
                    </div>
                    <div className="h-2.5 rounded-full bg-surface-container-low overflow-hidden">
                      <div className="h-full bg-outline rounded-full w-[11%]"></div>
                    </div>
                  </div>
                </div>
              </article>
              <article className="p-gutter-lg rounded-xl bg-surface-container border border-outline-variant flex flex-col gap-gutter-md">
                <div className="flex items-center justify-between">
                  <h3
                    className="font-headline text-title-lg text-on-surface"
                    data-design-text-token="title-lg"
                  >
                    Загрузчики модов
                  </h3>
                  <span
                    className="font-mono text-label-sm text-outline"
                    data-design-text-token="label-sm"
                  >
                    РАСПРЕДЕЛЕНИЕ
                  </span>
                </div>
                <div className="flex flex-col gap-gutter-md">
                  <div className="flex flex-col gap-gutter-xs">
                    <div className="flex justify-between font-mono text-label-sm">
                      <span
                        className="text-on-surface"
                        data-design-text-token="label-sm"
                      >
                        Fabric
                      </span>
                      <span
                        className="text-primary tabular-nums"
                        data-design-text-token="label-sm"
                      >
                        54%
                      </span>
                    </div>
                    <div className="h-2.5 rounded-full bg-surface-container-low overflow-hidden">
                      <div className="h-full bg-primary rounded-full w-[54%]"></div>
                    </div>
                  </div>
                  <div className="flex flex-col gap-gutter-xs">
                    <div className="flex justify-between font-mono text-label-sm">
                      <span
                        className="text-on-surface"
                        data-design-text-token="label-sm"
                      >
                        Forge
                      </span>
                      <span
                        className="text-on-surface-variant tabular-nums"
                        data-design-text-token="label-sm"
                      >
                        22%
                      </span>
                    </div>
                    <div className="h-2.5 rounded-full bg-surface-container-low overflow-hidden">
                      <div className="h-full bg-secondary rounded-full w-[22%]"></div>
                    </div>
                  </div>
                  <div className="flex flex-col gap-gutter-xs">
                    <div className="flex justify-between font-mono text-label-sm">
                      <span
                        className="text-on-surface"
                        data-design-text-token="label-sm"
                      >
                        NeoForge
                      </span>
                      <span
                        className="text-on-surface-variant tabular-nums"
                        data-design-text-token="label-sm"
                      >
                        15%
                      </span>
                    </div>
                    <div className="h-2.5 rounded-full bg-surface-container-low overflow-hidden">
                      <div className="h-full bg-tertiary rounded-full w-[15%]"></div>
                    </div>
                  </div>
                  <div className="flex flex-col gap-gutter-xs">
                    <div className="flex justify-between font-mono text-label-sm">
                      <span
                        className="text-on-surface"
                        data-design-text-token="label-sm"
                      >
                        Vanilla (без модов)
                      </span>
                      <span
                        className="text-outline tabular-nums"
                        data-design-text-token="label-sm"
                      >
                        9%
                      </span>
                    </div>
                    <div className="h-2.5 rounded-full bg-surface-container-low overflow-hidden">
                      <div className="h-full bg-outline rounded-full w-[9%]"></div>
                    </div>
                  </div>
                </div>
              </article>
            </div>
            <p
              className="font-body text-body-sm text-outline max-w-prose"
              data-design-text-token="body-sm"
            >
              Данные анонимны и считаются по случайным идентификаторам
              установок. Это оценка активности, а не точное число людей. Дата и
              границы суток указаны по UTC.
            </p>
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
