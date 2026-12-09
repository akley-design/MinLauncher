/** Measurements from the benchmark database, not hand-entered numbers. */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";

import { Button } from "../components/Button";
import { EmptyState, ErrorState, LoadingState } from "../components/States";
import {
  benchmarkStatus,
  cancelBenchmarkCampaign,
  cancelBenchmarkMeasurement,
  compareInGame,
  createBenchmarkCampaign,
  importTLauncherBaseline,
  latestBenchmarks,
  latestBenchmarkCampaign,
  launchGame,
  listBenchmarkCampaignRuns,
  listBenchmarkRuns,
  listInstances,
  recommendInstanceFlags,
  reviewBenchmarkCampaignRun,
  startBenchmarkMeasurement,
} from "../ipc/client";
import { queryKeys } from "../ipc/queries";
import { formatImprovement, formatValue } from "../lib/format";
import { LAUNCH_BUDGET_MS, summarizeLaunches } from "../lib/launches";
import { useGameStore } from "../stores/game";
import type { BenchmarkCampaign, BenchmarkRun } from "../ipc/types";
import { campaignProfileForStep, summarizeBenchmarkCampaign } from "../lib/benchmark-campaign";

export function PerformanceRoute() {
  const queryClient = useQueryClient();
  const baselineFile = useRef<HTMLInputElement>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const baselineImport = useMutation({
    mutationFn: importTLauncherBaseline,
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.benchmarks() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.inGameComparison() }),
      ]);
    },
  });
  const benchmarks = useQuery({
    queryKey: queryKeys.benchmarks(),
    queryFn: latestBenchmarks,
  });

  const inGame = useQuery({
    queryKey: queryKeys.inGameComparison(),
    queryFn: compareInGame,
  });

  // The launches of this session. They are not in the database: the
  // number of the preparation is written on the path of the launch, and
  // a write there would cost the milliseconds it measures.
  const launches = useGameStore((state) => state.launches);

  const records = useMemo(() => benchmarks.data?.records ?? [], [benchmarks.data]);
  const comparisons = useMemo(() => inGame.data?.comparisons ?? [], [inGame.data]);
  const summary = useMemo(() => summarizeLaunches(launches), [launches]);

  if (benchmarks.isPending) {
    return <LoadingState label="Читаем результаты замеров…" />;
  }

  if (benchmarks.isError) {
    return <ErrorState error={benchmarks.error} />;
  }

  return (
    <div className="screen performance-screen">
      <div className="screen__header">
        <div>
          <div className="screen__eyebrow">Аналитика и тесты</div>
          <h1 className="screen__title">Производительность</h1>
          <p className="screen__subtitle">Здесь показаны результаты замеров.</p>
        </div>
      </div>

      <InteractiveBenchmarkCard />

      <section className="card">
        <div className="card__title">Доля лаунчера в запуске</div>
        {summary.length === 0 ? (
          <p className="field__hint">
            Появится после первого запуска: здесь видно, сколько времени лаунчер потратил на
            подготовку каждой версии.
          </p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Версия</th>
                <th>Запусков</th>
                <th>Медиана</th>
                <th>Минимум</th>
                <th>Максимум</th>
              </tr>
            </thead>
            <tbody>
              {summary.map((row) => (
                <tr key={row.versionId}>
                  <td className="mono">{row.versionId}</td>
                  <td>{row.count}</td>
                  <td className="mono">
                    {row.median} мс{" "}
                    {row.median > LAUNCH_BUDGET_MS ? (
                      <span className="badge badge--warning">больше 5 с</span>
                    ) : (
                      <span className="badge badge--success">в пределах 5 с</span>
                    )}
                  </td>
                  <td className="mono">{row.fastest} мс</td>
                  <td className="mono">{row.slowest} мс</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="card">
        <div className="card__title">Сравнение MinLauncher с TLauncher</div>
        <p className="field__hint">
          Сначала соберите 30 игровых запусков TLauncher скриптом из папки проекта, затем выберите
          созданный JSON. Он должен относиться к Minecraft 1.20.1 на этом компьютере.
        </p>
        <p className="field__hint">
          Профиль «Максимум кадров» ставит дальность прорисовки и симуляции на 4 чанка. Результат
          отражает этот обмен качества картинки на скорость.
        </p>
        <input
          ref={baselineFile}
          type="file"
          accept=".json,application/json"
          className="visually-hidden"
          aria-label="Файл замеров TLauncher"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            setFileError(null);
            if (!file) return;
            void file
              .text()
              .then((json) => baselineImport.mutate(json))
              .catch((error: unknown) =>
                setFileError(error instanceof Error ? error.message : String(error)),
              );
          }}
        />
        <div className="form-row" style={{ marginTop: "var(--space-3)" }}>
          <Button
            variant="primary"
            busy={baselineImport.isPending}
            onClick={() => baselineFile.current?.click()}
          >
            Импортировать замеры TLauncher
          </Button>
          {baselineImport.data ? (
            <span className="badge badge--success">
              Эталон загружен · {baselineImport.data.runs_per_metric} запусков
            </span>
          ) : null}
        </div>
        {fileError ? (
          <p role="alert" aria-live="polite" className="field__error">
            {fileError}
          </p>
        ) : null}
        {baselineImport.isError ? (
          <p role="alert" aria-live="polite" className="field__error">
            {baselineImport.error.message}
          </p>
        ) : null}

        {comparisons.length === 0 ? (
          <p className="field__hint">
            Сравнение появится после импорта эталона и 30 замеров игры через MinLauncher с профилем
            «Максимум кадров».
          </p>
        ) : (
          <div className="comparison-list">
            {comparisons.map((comparison) => {
              const scale = Math.max(comparison.reference, comparison.optimized, 1);
              const verdictLabel =
                comparison.verdict === "met"
                  ? "Цель достигнута"
                  : comparison.verdict === "missed"
                    ? "Цель не достигнута"
                    : "Недостаточно данных";
              const verdictClass =
                comparison.verdict === "met"
                  ? "badge badge--success"
                  : comparison.verdict === "missed"
                    ? "badge badge--warning"
                    : "badge";

              return (
                <article className="comparison-card" key={comparison.metric}>
                  <div className="comparison-card__heading">
                    <div>
                      <div className="card__eyebrow">
                        {comparison.metric === "in_game_fps" ? "M5 · СКОРОСТЬ" : "M6 · ПЛАВНОСТЬ"}
                      </div>
                      <h3 className="comparison-card__title">
                        {METRIC_LABELS[comparison.metric] ?? comparison.metric}
                      </h3>
                    </div>
                    <span className={verdictClass}>{verdictLabel}</span>
                  </div>
                  <div className="benchmark-compare">
                    <div className="benchmark-stat">
                      <span className="benchmark-stat__label">TLauncher</span>
                      <strong className="benchmark-stat__value">
                        {formatValue(comparison.reference, comparison.unit)}
                      </strong>
                      <span className="benchmark-stat__detail">
                        {comparison.reference_samples} замеров
                      </span>
                    </div>
                    <div className="benchmark-stat benchmark-stat--optimized">
                      <span className="benchmark-stat__label">MinLauncher</span>
                      <strong className="benchmark-stat__value">
                        {formatValue(comparison.optimized, comparison.unit)}
                      </strong>
                      <span className="benchmark-stat__detail">
                        {comparison.optimized_samples} замеров · Max FPS
                      </span>
                    </div>
                    <div className="benchmark-stat benchmark-stat--result">
                      <span className="benchmark-stat__label">Изменение</span>
                      <strong className="benchmark-stat__value">
                        {formatImprovement(comparison.improvement_percent)}
                      </strong>
                      <span className="benchmark-stat__detail">по медиане серии</span>
                    </div>
                  </div>
                  <div className="benchmark-bars" aria-label="Сравнение измеренных значений">
                    <div className="benchmark-bars__row">
                      <span className="benchmark-bars__label">TLauncher</span>
                      <div className="benchmark-bars__track" aria-hidden="true">
                        <div
                          className="benchmark-bars__fill benchmark-bars__fill--reference"
                          style={{ width: `${(comparison.reference / scale) * 100}%` }}
                        />
                      </div>
                      <span className="benchmark-bars__value">
                        {formatValue(comparison.reference, comparison.unit)}
                      </span>
                    </div>
                    <div className="benchmark-bars__row">
                      <span className="benchmark-bars__label">MinLauncher</span>
                      <div className="benchmark-bars__track" aria-hidden="true">
                        <div
                          className="benchmark-bars__fill benchmark-bars__fill--optimized"
                          style={{ width: `${(comparison.optimized / scale) * 100}%` }}
                        />
                      </div>
                      <span className="benchmark-bars__value">
                        {formatValue(comparison.optimized, comparison.unit)}
                      </span>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {records.length === 0 ? (
        <EmptyState
          title={comparisons.length > 0 ? "Замеров запуска лаунчера пока нет" : "Замеров пока нет"}
          description={
            comparisons.length > 0
              ? "Игровое сравнение уже отображается выше. Метрики запуска лаунчера появятся после работы измерителя."
              : "Запустите измеритель, и его результаты появятся здесь."
          }
        />
      ) : (
        <div className="card table-panel">
          <table className="table">
            <thead>
              <tr>
                <th>Метрика</th>
                <th>Сценарий</th>
                <th>Медиана</th>
                <th>99 %</th>
                <th>Замеров</th>
              </tr>
            </thead>
            <tbody>
              {records.map((record) => (
                <tr key={`${record.metric}-${record.scenario}`}>
                  <td>{METRIC_LABELS[record.metric] ?? record.metric}</td>
                  <td className="mono">{record.scenario}</td>
                  <td className="mono">{formatValue(record.p50, record.unit)}</td>
                  <td className="mono">{formatValue(record.p99, record.unit)}</td>
                  <td>{record.samples}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <section className="card">
        <div className="card__title">Что значат эти числа</div>
        <p className="field__hint">
          Медиана — это обычное время, а 99-й перцентиль — худший из сотни замеров. Именно на нём
          видно, что игра подтормаживает.
        </p>
        <p className="field__hint" style={{ marginTop: "var(--space-2)" }}>
          Сравнение с TLauncher считается по медианам обеих сторон: вердикт не должен зависеть от
          того, сколько замеров попало в серию.
        </p>
      </section>
    </div>
  );
}

function InteractiveBenchmarkCard() {
  const queryClient = useQueryClient();
  const running = useGameStore((state) => state.running);
  const [instanceId, setInstanceId] = useState("");
  const [scene, setScene] = useState("Мир и ракурс 1");
  const [benchmarkProfile, setBenchmarkProfile] = useState<"auto" | "default" | "measured">("auto");
  const [width, setWidth] = useState(1280);
  const [height, setHeight] = useState(720);
  const [runId, setRunId] = useState<string | null>(null);
  const [exclusionReason, setExclusionReason] = useState("");
  const activeRunId = runId ?? running?.benchmark_run_id ?? null;
  const instances = useQuery({ queryKey: queryKeys.instances(), queryFn: listInstances });
  const history = useQuery({
    queryKey: queryKeys.benchmarkRuns(),
    queryFn: listBenchmarkRuns,
    refetchInterval: 5000,
  });
  const campaignQuery = useQuery({
    queryKey: queryKeys.benchmarkCampaign(),
    queryFn: latestBenchmarkCampaign,
    refetchInterval: 5000,
  });
  const latestCampaign = campaignQuery.data ?? null;
  const activeCampaign = latestCampaign?.status === "active" ? latestCampaign : null;
  const campaignRunsQuery = useQuery({
    queryKey: queryKeys.benchmarkCampaignRuns(latestCampaign?.id ?? ""),
    queryFn: () => listBenchmarkCampaignRuns(latestCampaign!.id),
    enabled: latestCampaign !== null,
    refetchInterval: 4000,
  });
  const progress = useQuery({
    queryKey: queryKeys.benchmarkStatus(activeRunId ?? ""),
    queryFn: () => benchmarkStatus(activeRunId!),
    enabled: activeRunId !== null,
    refetchInterval: (query) =>
      ["complete", "cancelled", "failed"].includes(query.state.data?.phase ?? "") ? false : 1000,
  });
  const effectiveInstanceId = activeCampaign?.instance_id ?? instanceId;
  const selected = instances.data?.instances.find(
    (instance) => instance.id === effectiveInstanceId,
  );
  const effectiveScene = activeCampaign?.scene ?? scene;
  const flagEvidence = useQuery({
    queryKey: queryKeys.benchmarkFlags(instanceId),
    queryFn: () => recommendInstanceFlags(instanceId),
    enabled: Boolean(instanceId),
    refetchInterval: 5000,
  });
  const launch = useMutation({
    mutationFn: (campaign: BenchmarkCampaign | null) =>
      launchGame({
        version_id: selected!.version_id,
        instance_id: selected!.id,
        width: campaign?.resolution_width ?? width,
        height: campaign?.resolution_height ?? height,
        benchmark_mode: true,
        benchmark_flags_profile: campaign
          ? (campaignProfileForStep(campaign.next_run_index) ?? undefined)
          : benchmarkProfile === "auto"
            ? undefined
            : benchmarkProfile,
        benchmark_campaign_id: campaign?.id,
        benchmark_campaign_step: campaign?.next_run_index,
      }),
    onSuccess: (result) => setRunId(result.game.benchmark_run_id ?? null),
  });
  const createCampaign = useMutation({
    mutationFn: () =>
      createBenchmarkCampaign({
        instanceId: selected!.id,
        scene: scene.trim(),
        resolutionWidth: width,
        resolutionHeight: height,
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.benchmarkCampaign() });
    },
  });
  const reviewCampaignRun = useMutation({
    mutationFn: ({
      run,
      accepted,
      reason,
    }: {
      run: BenchmarkRun;
      accepted: boolean;
      reason?: string;
    }) => reviewBenchmarkCampaignRun(run.id, accepted, reason),
    onSuccess: async (updatedCampaign) => {
      setExclusionReason("");
      await Promise.all([
        queryClient.setQueryData(queryKeys.benchmarkCampaign(), updatedCampaign),
        queryClient.invalidateQueries({
          queryKey: queryKeys.benchmarkCampaignRuns(updatedCampaign.id),
        }),
        queryClient.invalidateQueries({ queryKey: queryKeys.benchmarkRuns() }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.benchmarkFlags(updatedCampaign.instance_id),
        }),
      ]);
    },
  });
  const cancelCampaign = useMutation({
    mutationFn: () => cancelBenchmarkCampaign(activeCampaign!.id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.benchmarkCampaign() });
    },
  });
  const start = useMutation({
    mutationFn: () => startBenchmarkMeasurement(effectiveScene),
    onSuccess: (result) => {
      setRunId(result.run_id);
      void queryClient.invalidateQueries({ queryKey: queryKeys.benchmarkRuns() });
      if (instanceId)
        void queryClient.invalidateQueries({ queryKey: queryKeys.benchmarkFlags(instanceId) });
    },
  });
  const cancel = useMutation({
    mutationFn: cancelBenchmarkMeasurement,
    onSuccess: () =>
      void queryClient.invalidateQueries({
        queryKey: queryKeys.benchmarkStatus(activeRunId ?? ""),
      }),
  });
  const status = progress.data;
  const campaignRuns = campaignRunsQuery.data ?? [];
  const pendingCampaignRun = activeCampaign
    ? campaignRuns.find(
        (run) =>
          run.campaign_id === activeCampaign.id && !run.is_valid && run.invalid_reason === null,
      )
    : undefined;
  const campaignReport =
    latestCampaign?.status === "complete" ? summarizeBenchmarkCampaign(campaignRuns) : null;
  const current = history.data?.find((run) => run.id === activeRunId);
  const comparable = current?.is_valid
    ? history.data?.find(
        (run) =>
          run.id !== current.id &&
          run.is_valid &&
          run.compatibility_key === current.compatibility_key &&
          !run.mods_fingerprint.startsWith("unavailable:") &&
          !run.options_fingerprint.startsWith("unavailable:"),
      )
    : undefined;
  const isBenchmarkGame = Boolean(running?.benchmark_run_id);
  const campaignExpectedProfile = activeCampaign
    ? campaignProfileForStep(activeCampaign.next_run_index)
    : null;
  const createError = createCampaign.error?.message;
  const campaignError =
    campaignQuery.error?.message ??
    campaignRunsQuery.error?.message ??
    reviewCampaignRun.error?.message ??
    cancelCampaign.error?.message ??
    launch.error?.message ??
    createError;

  return (
    <section className="card">
      <div className="card__title">MinBenchmark · повторяемый игровой тест</div>
      <p className="field__hint">
        Запустите управляемый инстанс, загрузите один и тот же мир и вручную вернитесь к тому же
        ракурсу. Отсчёт начнётся только после нажатия кнопки.
      </p>
      {!isBenchmarkGame ? (
        <div className="form-row" style={{ alignItems: "end" }}>
          <label className="field">
            <span className="field__label">Инстанс</span>
            <select
              value={effectiveInstanceId}
              disabled={Boolean(activeCampaign)}
              onChange={(event) => setInstanceId(event.currentTarget.value)}
            >
              <option value="">Выберите инстанс</option>
              {(instances.data?.instances ?? []).map((instance) => (
                <option key={instance.id} value={instance.id}>
                  {instance.name} · {instance.version_id}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field__label">Мир и ракурс</span>
            <input
              value={effectiveScene}
              maxLength={80}
              disabled={Boolean(activeCampaign)}
              onChange={(event) => setScene(event.currentTarget.value)}
            />
          </label>
          <label className="field">
            <span className="field__label">Ширина</span>
            <input
              type="number"
              min={320}
              max={7680}
              value={activeCampaign?.resolution_width ?? width}
              disabled={Boolean(activeCampaign)}
              onChange={(event) => setWidth(Number(event.currentTarget.value))}
            />
          </label>
          <label className="field">
            <span className="field__label">Высота</span>
            <input
              type="number"
              min={200}
              max={4320}
              value={activeCampaign?.resolution_height ?? height}
              disabled={Boolean(activeCampaign)}
              onChange={(event) => setHeight(Number(event.currentTarget.value))}
            />
          </label>
          <label className="field">
            <span className="field__label">Профиль JVM для теста</span>
            <select
              value={benchmarkProfile}
              disabled={Boolean(activeCampaign)}
              onChange={(event) =>
                setBenchmarkProfile(event.currentTarget.value as typeof benchmarkProfile)
              }
            >
              <option value="auto">Как в настройках</option>
              <option value="default">Флаги Minecraft</option>
              <option value="measured">Измеренная поправка</option>
            </select>
          </label>
          {!activeCampaign ? (
            <Button
              variant="primary"
              busy={launch.isPending}
              disabled={!selected || Boolean(running)}
              onClick={() => launch.mutate(null)}
            >
              Запустить одиночный тест
            </Button>
          ) : null}
        </div>
      ) : (
        <>
          <label className="field" style={{ maxWidth: 420 }}>
            <span className="field__label">Название мира и ракурса</span>
            <input
              value={effectiveScene}
              maxLength={80}
              disabled={Boolean(activeCampaign)}
              onChange={(event) => setScene(event.currentTarget.value)}
            />
          </label>
          <p className="field__hint">
            Для сравнимых запусков используйте один и тот же мир, точку стояния и направление
            камеры. Не двигайтесь и не меняйте графику; после подготовки сцены запустите 10 секунд
            прогрева и 30 секунд измерения. Укажите одно и то же название сцены во всех повторах.
          </p>
          <div className="form-row">
            <Button
              variant="primary"
              busy={start.isPending}
              disabled={Boolean(status && status.phase !== "waiting") || !scene.trim()}
              onClick={() => start.mutate()}
            >
              Начать измерение
            </Button>
            {status && ["starting", "waiting", "warmup", "measuring"].includes(status.phase) ? (
              <Button variant="danger" busy={cancel.isPending} onClick={() => cancel.mutate()}>
                Отменить замер
              </Button>
            ) : null}
            {status ? (
              <span className="badge">
                {status.phase === "warmup"
                  ? `Прогрев · ${Math.ceil(status.warmup_remaining_ms / 1000)} с`
                  : status.phase === "measuring"
                    ? `Замер · ${Math.floor(status.measurement_elapsed_ms / 1000)} / 30 с`
                    : status.phase}
              </span>
            ) : null}
          </div>
          {status && status.phase === "measuring" ? (
            <progress
              aria-label="Ход игрового замера"
              max={status.duration_ms}
              value={status.measurement_elapsed_ms}
              style={{ width: "100%", marginTop: "var(--space-3)" }}
            />
          ) : null}
          {start.isError || cancel.isError || launch.isError || progress.isError ? (
            <p role="alert" className="field__error">
              {(start.error ?? cancel.error ?? launch.error ?? progress.error)?.message}
            </p>
          ) : null}
          {status?.message ? <p className="field__hint">{status.message}</p> : null}
          {status?.phase === "cancelled" || status?.phase === "failed" ? (
            <p className="field__hint">Для нового прогона запустите тестовый инстанс заново.</p>
          ) : null}
          {status?.phase === "complete" && current ? (
            <p className="field__hint">
              Результат: {current.average_fps.toFixed(1)} FPS · 1% low{" "}
              {current.one_percent_low_fps.toFixed(1)} FPS · RSS {current.peak_rss_mib.toFixed(0)}{" "}
              MiB · heap {current.peak_heap_mib.toFixed(0)} MiB · запуск{" "}
              {current.startup_ms.toFixed(0)} мс.
              {comparable
                ? ` Сравнение с предыдущим совместимым прогоном: ${(current.average_fps - comparable.average_fps).toFixed(1)} FPS.`
                : " Для сравнения пока недостаточно сопоставимых прогонов."}
            </p>
          ) : null}
        </>
      )}
      <div className="card" style={{ marginTop: "var(--space-4)" }}>
        <div className="card__title">Сравнение MinBoost · 30 пар</div>
        {activeCampaign ? (
          <>
            <p className="field__hint">
              Кампания сохранена и возобновляется после перезапуска. Используйте мир «
              {activeCampaign.scene}», ту же точку и направление камеры; настройки инстанса, версия
              и разрешение закреплены.
            </p>
            <p className="field__hint">
              Принято {activeCampaign.next_run_index} из 60 прогонов · пара{" "}
              {Math.min(Math.floor(activeCampaign.next_run_index / 2) + 1, 30)} из 30 · следующий
              профиль:{" "}
              {campaignExpectedProfile === "default"
                ? "Флаги Minecraft"
                : campaignExpectedProfile === "measured"
                  ? "Измеренная поправка"
                  : "все пары завершены"}
              .
            </p>
            {pendingCampaignRun ? (
              <div>
                <p className="field__hint">
                  Оцените прогон: {pendingCampaignRun.average_fps.toFixed(1)} FPS · 1% low{" "}
                  {pendingCampaignRun.one_percent_low_fps.toFixed(1)} FPS · RSS{" "}
                  {pendingCampaignRun.peak_rss_mib.toFixed(0)} MiB · heap{" "}
                  {pendingCampaignRun.peak_heap_mib.toFixed(0)} MiB · запуск{" "}
                  {pendingCampaignRun.startup_ms.toFixed(0)} мс.
                </p>
                <label className="field" style={{ maxWidth: 420 }}>
                  <span className="field__label">Причина исключения (если замер испорчен)</span>
                  <input
                    value={exclusionReason}
                    maxLength={240}
                    onChange={(event) => setExclusionReason(event.currentTarget.value)}
                    placeholder="Например, камера сместилась"
                  />
                </label>
                <div className="form-row">
                  <Button
                    variant="primary"
                    busy={reviewCampaignRun.isPending}
                    onClick={() =>
                      reviewCampaignRun.mutate({ run: pendingCampaignRun, accepted: true })
                    }
                  >
                    Принять прогон
                  </Button>
                  <Button
                    variant="danger"
                    busy={reviewCampaignRun.isPending}
                    disabled={!exclusionReason.trim()}
                    onClick={() =>
                      reviewCampaignRun.mutate({
                        run: pendingCampaignRun,
                        accepted: false,
                        reason: exclusionReason.trim(),
                      })
                    }
                  >
                    Исключить и повторить
                  </Button>
                </div>
              </div>
            ) : (
              <Button
                variant="primary"
                busy={launch.isPending}
                disabled={
                  !selected ||
                  Boolean(running) ||
                  campaignRunsQuery.isPending ||
                  Boolean(
                    status && ["starting", "waiting", "warmup", "measuring"].includes(status.phase),
                  )
                }
                onClick={() => launch.mutate(activeCampaign)}
              >
                Запустить прогон {activeCampaign.next_run_index + 1} из 60
              </Button>
            )}
            <Button
              variant="ghost"
              busy={cancelCampaign.isPending}
              disabled={Boolean(running)}
              onClick={() => cancelCampaign.mutate()}
            >
              Завершить кампанию
            </Button>
          </>
        ) : latestCampaign?.status === "complete" ? (
          campaignReport ? (
            <>
              <p className="field__hint">
                Приняты все 30 пар. Показаны средние значения; прирост FPS и 1% low — медиана
                изменения внутри каждой пары.
              </p>
              <p className="field__hint">
                Средний FPS: {campaignReport.default.averageFps.toFixed(1)} →{" "}
                {campaignReport.measured.averageFps.toFixed(1)} · медианный прирост{" "}
                {campaignReport.medianAverageFpsGainPercent >= 0 ? "+" : ""}
                {campaignReport.medianAverageFpsGainPercent.toFixed(1)}%.
              </p>
              <p className="field__hint">
                1% low: {campaignReport.default.onePercentLowFps.toFixed(1)} →{" "}
                {campaignReport.measured.onePercentLowFps.toFixed(1)} FPS · медианный прирост{" "}
                {campaignReport.medianOnePercentLowGainPercent >= 0 ? "+" : ""}
                {campaignReport.medianOnePercentLowGainPercent.toFixed(1)}%.
              </p>
              <p className="field__hint">
                RAM (RSS): {campaignReport.default.peakRssMib.toFixed(0)} →{" "}
                {campaignReport.measured.peakRssMib.toFixed(0)} MiB · heap:{" "}
                {campaignReport.default.peakHeapMib.toFixed(0)} →{" "}
                {campaignReport.measured.peakHeapMib.toFixed(0)} MiB.
              </p>
              <p className="field__hint">
                Время запуска: {campaignReport.default.startupMs.toFixed(0)} →{" "}
                {campaignReport.measured.startupMs.toFixed(0)} мс.
              </p>
            </>
          ) : (
            <p className="field__hint">
              Кампания отмечена завершённой, но полный отчёт не найден. Обновите экран или проверьте
              журнал замеров.
            </p>
          )
        ) : (
          <>
            <p className="field__hint">
              Лаунчер по очереди запускает обе JVM-конфигурации, сохраняет каждый прогон и просит
              принять его или исключить с причиной. Для сравнения используйте один мир, ракурс и
              фиксированное разрешение.
            </p>
            {latestCampaign?.status === "cancelled" ? (
              <p className="field__hint">
                Предыдущая кампания завершена на шаге {latestCampaign.next_run_index} из 60; её
                результаты сохранены.
              </p>
            ) : null}
            <Button
              variant="primary"
              busy={createCampaign.isPending}
              disabled={
                !selected || Boolean(running) || !scene.trim() || Boolean(campaignQuery.isPending)
              }
              onClick={() => createCampaign.mutate()}
            >
              Создать кампанию на 30 пар
            </Button>
          </>
        )}
        {campaignError ? (
          <p role="alert" className="field__error">
            {campaignError}
          </p>
        ) : null}
      </div>
      {selected ? (
        <div className="field__hint" style={{ marginTop: "var(--space-3)" }}>
          <strong>MinBoost · JVM A/B:</strong>{" "}
          {flagEvidence.isPending
            ? "считаем сопоставимые пары…"
            : flagEvidence.isError
              ? flagEvidence.error.message
              : flagEvidence.data.hardware_identity_complete
                ? `собрано ${flagEvidence.data.compatible_pairs}/30 пар`
                : "сравнение недоступно"}
          {flagEvidence.data?.recommendation
            ? ` · подтверждён выигрыш: средний FPS +${flagEvidence.data.recommendation.median_average_fps_gain_percent.toFixed(1)} %, 1% low +${flagEvidence.data.recommendation.median_one_percent_low_gain_percent.toFixed(1)} %; профиль «Авто» сможет его применять.`
            : flagEvidence.data && !flagEvidence.data.hardware_identity_complete
              ? " · этим тестам не хватает метаданных CPU/GPU или версии драйвера. Запустите новый тест после определения оборудования лаунчером."
              : " · запустите и пройдите кампанию на 30 пар в блоке выше. Рекомендация появится только после принятых сопоставимых измерений."}
        </div>
      ) : null}
      <div style={{ marginTop: "var(--space-4)" }}>
        <div className="card__title">История MinBenchmark</div>
        {(history.data ?? []).length === 0 ? (
          <p className="field__hint">Завершённые прогоны появятся здесь.</p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Версия · сцена</th>
                  <th>FPS</th>
                  <th>1% low</th>
                  <th>RSS / heap</th>
                  <th>Запуск</th>
                  <th>Совместимость</th>
                </tr>
              </thead>
              <tbody>
                {(history.data ?? []).map((run) => (
                  <BenchmarkRunRow
                    key={run.id}
                    run={run}
                    reference={(history.data ?? []).find(
                      (other) =>
                        run.is_valid &&
                        other.is_valid &&
                        other.id !== run.id &&
                        other.compatibility_key === run.compatibility_key &&
                        !run.mods_fingerprint.startsWith("unavailable:") &&
                        !run.options_fingerprint.startsWith("unavailable:"),
                    )}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}

function BenchmarkRunRow({ run, reference }: { run: BenchmarkRun; reference?: BenchmarkRun }) {
  return (
    <tr>
      <td>
        {run.game_version} · {run.scene}
        <br />
        <small>
          {run.loader} · {run.resolution_width}×{run.resolution_height} · Java {run.java_version} ·
          JVM {run.flags_profile} ·{" "}
          {run.is_valid
            ? "принят"
            : run.invalid_reason
              ? `исключён: ${run.invalid_reason}`
              : "ожидает проверки"}
        </small>
      </td>
      <td>{run.average_fps.toFixed(1)}</td>
      <td>{run.one_percent_low_fps.toFixed(1)}</td>
      <td>
        {run.peak_rss_mib.toFixed(0)} / {run.peak_heap_mib.toFixed(0)} MiB
      </td>
      <td>{run.startup_ms.toFixed(0)} мс</td>
      <td>
        {reference
          ? `${(run.average_fps - reference.average_fps).toFixed(1)} FPS к ${new Date(reference.created_at).toLocaleDateString()}`
          : "Недостаточно данных"}
      </td>
    </tr>
  );
}

/** The names of the metrics, in Russian. */
const METRIC_LABELS: Record<string, string> = {
  launcher_cold_start: "Холодный старт лаунчера",
  launcher_warm_start: "Тёплый старт лаунчера",
  click_to_window: "Клик до окна игры",
  fresh_install: "Установка с нуля",
  in_game_fps: "FPS в игре",
  in_game_frametime: "Время кадра",
  launcher_rss: "Память лаунчера",
  game_rss: "Память игры",
};
