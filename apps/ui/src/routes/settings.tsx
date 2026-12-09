/**
 * The screen of the settings.
 *
 * The settings are read whole and written whole. The screen keeps a
 * copy of what was read, edits the copy, and writes it back when the
 * player presses the button — so that a half-filled form never reaches
 * the disk, and so that the form can be closed without a change.
 */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type MouseEvent, useEffect, useState } from "react";

import { Button } from "../components/Button";
import { JavaRuntimes } from "../components/JavaRuntimes";
import { ErrorState, LoadingState } from "../components/States";
import { Updates } from "../components/Updates";
import {
  pickInstallDirectory,
  readSettings,
  systemStatus,
  toCommandError,
  writeSettings,
} from "../ipc/client";
import { onInstallRootEvent } from "../ipc/events";
import { queryKeys } from "../ipc/queries";
import { formatBytes } from "../lib/format";
import type {
  CollectorMeasurement,
  Directories,
  FlagsProfile,
  InstallRootEvent,
  LauncherConfig,
  ProfileFlags,
} from "../ipc/types";

/** The curated palettes. Every one keeps the contrast of the interface. */
const PALETTES = [
  { id: "moss", label: "Мох", accent: "#b6d879" },
  { id: "clay", label: "Глина", accent: "#d9a06a" },
  { id: "ice", label: "Лёд", accent: "#9cc8e4" },
  { id: "ember", label: "Уголь", accent: "#ef9a72" },
] as const;

/** The screen of the settings. */
export function SettingsRoute() {
  const queryClient = useQueryClient();
  const [rootEvent, setRootEvent] = useState<InstallRootEvent | null>(null);

  const settings = useQuery({
    queryKey: queryKeys.settings(),
    queryFn: readSettings,
  });

  const save = useMutation({
    mutationFn: writeSettings,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.settings() });
    },
    onSettled: () => setRootEvent(null),
  });

  // A copy of a large installation can take minutes. The backend tells
  // how far it is; the save bar shows it instead of an indefinite
  // "saving" that looks like a hang.
  useEffect(() => {
    let stop: (() => void) | undefined;
    let cancelled = false;

    void onInstallRootEvent((event) => setRootEvent(event))
      .then((unlisten) => {
        if (cancelled) {
          unlisten();
        } else {
          stop = unlisten;
        }
      })
      .catch(() => {
        // A browser preview has no backend to listen to.
      });

    return () => {
      cancelled = true;
      stop?.();
    };
  }, []);

  if (settings.isPending) {
    return <LoadingState label="Читаем настройки…" />;
  }

  if (settings.isError) {
    return <ErrorState error={settings.error} />;
  }

  return (
    <div className="screen settings-screen">
      <div className="screen__header">
        <div>
          <div className="screen__eyebrow">Конфигурация лаунчера</div>
          <h1 className="screen__title">Настройки</h1>
          <p className="screen__subtitle">Сделай лаунчер удобным для себя</p>
        </div>
      </div>

      {/*
       * The form is a child of the screen, and it is keyed on the
       * settings it was given. When the backend sends something new —
       * after a save, or after the player changed the file by hand —
       * the key changes, and React throws the old form away and builds
       * a new one from the new settings. The copy the player edits is
       * therefore never out of date, and no effect has to keep the two
       * in sync.
       */}
      <SettingsForm
        key={JSON.stringify(settings.data.config)}
        config={settings.data.config}
        directories={settings.data.directories}
        autostartSupported={settings.data.autostart_supported}
        jvmFlags={settings.data.jvm_flags}
        jvmCollectors={settings.data.jvm_collectors ?? []}
        installDirError={settings.data.install_dir_error ?? null}
        rootEvent={rootEvent}
        busy={save.isPending}
        saved={save.isSuccess}
        saveError={save.isError ? toCommandError(save.error).message : null}
        onSave={(config) => save.mutate(config)}
      />
    </div>
  );
}

interface SettingsFormProps {
  /** The settings as they are now. */
  config: LauncherConfig;
  /** The directories the launcher uses. */
  directories: Directories;
  /** Whether this system can start the launcher with itself. */
  autostartSupported: boolean;
  /** What the measurement said about the flags of the virtual machine. */
  jvmFlags: ProfileFlags[];
  /** What the measurement said about the collectors of the garbage. */
  jvmCollectors: CollectorMeasurement[];
  /** Why the configured installation directory is not in use. */
  installDirError: string | null;
  /** What the backend is doing with the installation folder right now. */
  rootEvent: InstallRootEvent | null;
  /** Whether a save is under way. */
  busy: boolean;
  /** Whether the last save completed. */
  saved: boolean;
  /** The error from the last save, if it failed. */
  saveError: string | null;
  /** The player asked to save the copy. */
  onSave: (config: LauncherConfig) => void;
}

/** The editable copy of the settings. */
function SettingsForm({
  config,
  directories,
  autostartSupported,
  jvmFlags,
  jvmCollectors,
  installDirError,
  rootEvent,
  busy,
  saved,
  saveError,
  onSave,
}: SettingsFormProps) {
  const [draft, setDraft] = useState<LauncherConfig>(config);
  const [pickError, setPickError] = useState<string | null>(null);
  const dirty = JSON.stringify(draft) !== JSON.stringify(config);

  const patch = (change: Partial<LauncherConfig>) => {
    setDraft({ ...draft, ...change });
  };

  const chooseInstallDir = async () => {
    setPickError(null);
    try {
      const path = await pickInstallDirectory();
      if (path) {
        patch({ install_dir: path });
      }
    } catch (error) {
      setPickError(toCommandError(error).message);
    }
  };

  // The list under the choice follows the choice: the player sees what
  // the profile does before saving it.
  const decisions =
    jvmFlags.find((entry) => entry.profile === draft.jvm.flags_profile)?.decisions ?? [];

  return (
    <>
      <nav className="settings-section-nav" aria-label="Разделы настроек">
        <a href="#appearance" onClick={scrollToSettingsSection}>
          Внешний вид
        </a>
        <a href="#optimization" onClick={scrollToSettingsSection}>
          Игра
        </a>
        <a href="#launch" onClick={scrollToSettingsSection}>
          Запуск
        </a>
        <a href="#jvm" onClick={scrollToSettingsSection}>
          Java и память
        </a>
        <a href="#downloads" onClick={scrollToSettingsSection}>
          Загрузки
        </a>
        <a href="#java" onClick={scrollToSettingsSection}>
          Среда Java
        </a>
        <a href="#updates" onClick={scrollToSettingsSection}>
          Обновления
        </a>
        <a href="#folders" onClick={scrollToSettingsSection}>
          Папки
        </a>
        <a href="#status" onClick={scrollToSettingsSection}>
          Состояние
        </a>
      </nav>
      <section className="card settings-section" id="appearance">
        <div className="card__title">Внешний вид</div>
        <div className="palette-choice" role="group" aria-label="Палитра интерфейса">
          {PALETTES.map((palette) => (
            <button
              key={palette.id}
              type="button"
              className={
                draft.appearance.palette === palette.id
                  ? "palette-choice__option palette-choice__option--active"
                  : "palette-choice__option"
              }
              aria-pressed={draft.appearance.palette === palette.id}
              onClick={() => patch({ appearance: { ...draft.appearance, palette: palette.id } })}
            >
              <span
                className="palette-choice__swatch"
                style={{ background: palette.accent }}
                aria-hidden="true"
              />
              <strong>{palette.label}</strong>
            </button>
          ))}
        </div>
        <div className="settings-grid">
          <div className="field" style={{ flex: 1 }}>
            <label className="field__label" htmlFor="density">
              Плотность
            </label>
            <select
              id="density"
              name="density"
              className="input"
              value={draft.appearance.density}
              onChange={(event) =>
                patch({
                  appearance: {
                    ...draft.appearance,
                    density: event.target.value === "compact" ? "compact" : "comfortable",
                  },
                })
              }
            >
              <option value="comfortable">Просторная</option>
              <option value="compact">Компактная</option>
            </select>
          </div>
          <label className="toggle">
            <input
              type="checkbox"
              name="reduceMotion"
              checked={draft.appearance.reduce_motion}
              onChange={(event) =>
                patch({
                  appearance: { ...draft.appearance, reduce_motion: event.target.checked },
                })
              }
            />
            <span>
              <span className="toggle__title">Меньше анимаций</span>
              <span className="toggle__hint">Убирает плавные переходы и движения</span>
            </span>
          </label>
        </div>
      </section>
      <section className="card settings-section" id="optimization">
        <div className="card__title">Игровая оптимизация</div>
        <div className="profile-choice" role="group" aria-label="Профиль графики">
          <button
            type="button"
            className={
              draft.optimization.profile === "max_fps"
                ? "profile-choice__option profile-choice__option--active"
                : "profile-choice__option"
            }
            aria-pressed={draft.optimization.profile === "max_fps"}
            onClick={() => patch({ optimization: { profile: "max_fps" } })}
          >
            <span className="profile-choice__eyebrow">ДЛЯ МАКСИМАЛЬНОГО FPS</span>
            <strong>Максимум кадров</strong>
            <span className="profile-choice__description">
              Снижает тяжёлые эффекты и дальность прорисовки, отключает VSync и включает
              неограниченный лимит кадров.
            </span>
          </button>
          <button
            type="button"
            className={
              draft.optimization.profile === "original"
                ? "profile-choice__option profile-choice__option--active"
                : "profile-choice__option"
            }
            aria-pressed={draft.optimization.profile === "original"}
            onClick={() => patch({ optimization: { profile: "original" } })}
          >
            <span className="profile-choice__eyebrow">БЕЗ ПЕРЕНАСТРОЙКИ</span>
            <strong>Исходные настройки</strong>
            <span className="profile-choice__description">
              Возвращает сохранённый options.txt и запускает игру с обычной графикой.
            </span>
          </button>
        </div>
        <p className="profile-choice__note">
          Профиль действует только в папках MinLauncher. Исходный файл сохраняется для возврата.
        </p>
      </section>
      <section className="card settings-section" id="launch">
        <div className="card__title">Запуск</div>

        <div className="settings-grid">
          <label className="toggle">
            <input
              type="checkbox"
              name="minimizeToTray"
              checked={draft.minimize_to_tray}
              onChange={(event) => patch({ minimize_to_tray: event.target.checked })}
            />
            <span>
              <span className="toggle__title">Сворачивать в трей</span>
              <span className="toggle__hint">
                Закрытие окна прячет лаунчер, а игра продолжает идти
              </span>
            </span>
          </label>

          <label className="toggle">
            <input
              type="checkbox"
              name="analyticsConsent"
              checked={draft.analytics_consent === true}
              onChange={(event) => patch({ analytics_consent: event.target.checked })}
            />
            <span>
              <span className="toggle__title">Отправлять анонимную статистику игроков</span>
              <span className="toggle__hint">
                Только случайный ID установки при запуске игры. Без ника и аккаунтов.
              </span>
            </span>
          </label>

          {autostartSupported ? (
            <label className="toggle">
              <input
                type="checkbox"
                name="autostart"
                checked={draft.autostart}
                onChange={(event) => patch({ autostart: event.target.checked })}
              />
              <span>
                <span className="toggle__title">Запускать вместе с системой</span>
                <span className="toggle__hint">Лаунчер открывается при входе в Windows</span>
              </span>
            </label>
          ) : null}

          <label className="toggle">
            <input
              type="checkbox"
              name="restartEnabled"
              checked={draft.restart.enabled}
              onChange={(event) =>
                patch({ restart: { ...draft.restart, enabled: event.target.checked } })
              }
            />
            <span>
              <span className="toggle__title">Перезапускать игру при падении</span>
              <span className="toggle__hint">
                Игра, которая упала сама, запускается заново. Закрытая игроком — нет
              </span>
            </span>
          </label>

          <label className="toggle">
            <input
              type="checkbox"
              name="showConsole"
              checked={draft.show_console}
              onChange={(event) => patch({ show_console: event.target.checked })}
            />
            <span>
              <span className="toggle__title">Показывать консоль</span>
              <span className="toggle__hint">Окно лаунчера с выводом, полезно при отладке</span>
            </span>
          </label>

          <label className="toggle">
            <input
              type="checkbox"
              name="telemetryEnabled"
              checked={draft.telemetry_enabled}
              onChange={(event) => patch({ telemetry_enabled: event.target.checked })}
            />
            <span>
              <span className="toggle__title">Собирать замеры производительности</span>
              <span className="toggle__hint">
                Обезличенные замеры помогают понять, что стало медленнее
              </span>
            </span>
          </label>
        </div>

        <div className="form-row" style={{ marginTop: "var(--space-4)" }}>
          <div className="field" style={{ flex: 1 }}>
            <label className="field__label" htmlFor="restarts">
              Перезапусков подряд
            </label>
            <input
              id="restarts"
              name="restartLimit"
              autoComplete="off"
              className="input"
              type="number"
              min={0}
              max={20}
              value={draft.restart.max_restarts}
              onChange={(event) =>
                patch({
                  restart: {
                    ...draft.restart,
                    max_restarts: Number(event.target.value) || 0,
                  },
                })
              }
            />
            <span className="field__hint">Сколько раз игра поднимется сама</span>
          </div>

          <div className="field" style={{ flex: 1 }}>
            <label className="field__label" htmlFor="language">
              Язык интерфейса
            </label>
            <input
              id="language"
              name="language"
              autoComplete="off"
              spellCheck={false}
              className="input"
              value={draft.language}
              onChange={(event) => patch({ language: event.target.value })}
              placeholder="ru-RU"
            />
          </div>

          <div className="field" style={{ flex: 1 }}>
            <label className="field__label" htmlFor="default-jre">
              Java по умолчанию
            </label>
            <input
              id="default-jre"
              name="defaultJavaRuntime"
              autoComplete="off"
              className="input"
              value={draft.default_jre}
              onChange={(event) => patch({ default_jre: event.target.value })}
              placeholder="auto"
            />
            <span className="field__hint">«auto» — взять ту версию, что требует игра</span>
          </div>
        </div>
      </section>

      <section className="card settings-section" id="jvm">
        <div className="card__title">Память и сборщик мусора</div>

        <div className="form-row">
          <div className="field" style={{ flex: 1 }}>
            <label className="field__label" htmlFor="max-heap">
              Максимальная куча
            </label>
            <input
              id="max-heap"
              name="maxHeap"
              autoComplete="off"
              className="input"
              value={draft.jvm.max_heap}
              onChange={(event) => patch({ jvm: { ...draft.jvm, max_heap: event.target.value } })}
              placeholder="4G"
            />
            <span className="field__hint">Пусто — определить по памяти машины</span>
          </div>

          <div className="field" style={{ flex: 1 }}>
            <label className="field__label" htmlFor="min-heap">
              Минимальная куча
            </label>
            <input
              id="min-heap"
              name="minHeap"
              autoComplete="off"
              className="input"
              value={draft.jvm.min_heap}
              onChange={(event) => patch({ jvm: { ...draft.jvm, min_heap: event.target.value } })}
              placeholder="1G"
            />
          </div>

          <div className="field" style={{ flex: 1 }}>
            <label className="field__label" htmlFor="gc">
              Сборщик мусора
            </label>
            <select
              id="gc"
              name="garbageCollector"
              className="input"
              value={draft.jvm.garbage_collector}
              onChange={(event) =>
                patch({ jvm: { ...draft.jvm, garbage_collector: event.target.value } })
              }
            >
              <option value="">Как в версии игры</option>
              <option value="G1">G1</option>
              <option value="Z">Z</option>
              <option value="Parallel">Parallel</option>
            </select>
            {/*
             * A collector is a flag of the virtual machine, and the rule
             * of the project is the same for it as for every other flag:
             * the choice is offered with the measurement next to it. The
             * numbers are the ones of this machine — the start of the
             * virtual machine and the memory of the game.
             */}
            {jvmCollectors.map((collector) => (
              <div key={collector.name} className="field__hint">
                <span className="mono">{collector.name}</span> — {collector.reason}:{" "}
                {collector.start_ms} ms старта,{" "}
                {collector.game_rss_mib > 0
                  ? `${collector.game_rss_mib} МиБ в игре`
                  : "в игре не измерялся"}
              </div>
            ))}
          </div>
        </div>

        <label className="toggle" style={{ marginTop: "var(--space-4)" }}>
          <input
            type="checkbox"
            name="enableProfiler"
            checked={draft.jvm.enable_agent}
            onChange={(event) =>
              patch({ jvm: { ...draft.jvm, enable_agent: event.target.checked } })
            }
          />
          <span>
            <span className="toggle__title">Включить агент профилирования</span>
            <span className="toggle__hint">
              Java-агент замеряет фазы старта игры и пишет их в журнал лаунчера
            </span>
          </span>
        </label>

        <div className="field" style={{ marginTop: "var(--space-4)" }}>
          <label className="field__label" htmlFor="extra-args">
            Дополнительные аргументы JVM
          </label>
          <textarea
            id="extra-args"
            name="extraJvmArguments"
            autoComplete="off"
            className="input"
            style={{ height: 84, paddingTop: "var(--space-2)", resize: "vertical" }}
            value={draft.jvm.extra_args.join("\n")}
            onChange={(event) =>
              patch({
                jvm: {
                  ...draft.jvm,
                  extra_args: event.target.value
                    .split("\n")
                    .map((line) => line.trim())
                    .filter(Boolean),
                },
              })
            }
            placeholder={"-XX:+UseStringDeduplication\n-XX:+UseG1GC"}
          />
          <span className="field__hint">По одному аргументу в строке</span>
        </div>

        {/*
         * The profile of the flags is the only place where the launcher
         * is allowed to differ from the version of the game — and it
         * differs only where a measurement on this machine showed a
         * win. The list under the choice says which flags that is, what
         * the measurement said, and why the decision was made, so that
         * the choice is never a black box.
         */}
        <div className="field" style={{ marginTop: "var(--space-4)" }}>
          <label className="field__label" htmlFor="flags-profile">
            Флаги виртуальной машины
          </label>
          <select
            id="flags-profile"
            name="vmFlagsProfile"
            className="input"
            value={draft.jvm.flags_profile}
            onChange={(event) =>
              patch({
                jvm: { ...draft.jvm, flags_profile: event.target.value as FlagsProfile },
              })
            }
          >
            <option value="auto">Автоматически: только после подтверждённых замеров</option>
            <option value="default">Как в версии игры</option>
            <option value="measured">
              По замеру: Windows · Ryzen 5 PRO 4650G · Java 25 · Minecraft 26.3
            </option>
          </select>
          <span className="field__hint">
            {draft.jvm.flags_profile === "measured"
              ? "Поправка применяется только на Windows с AMD Ryzen 5 PRO 4650G, Minecraft 26.3 и Mojang Java 25 (java-runtime-epsilon). На другом ПК, версии игры или Java runtime лаунчер сохраняет флаги версии игры."
              : draft.jvm.flags_profile === "auto"
                ? "Автовыбор включит измеренную поправку только после 30 стабильных пар запусков на этом ПК и с этими настройками. Пока подтверждения нет, используются флаги версии игры."
                : "Лаунчер не трогает флаги, которые предписывает версия игры"}
          </span>

          {decisions.map((decision) => (
            <div key={decision.flag} style={{ marginTop: "var(--space-3)" }}>
              <span className="mono">{decision.flag}</span>
              <span className="field__hint">
                {describe(decision.applied, decision.effect_ms)} — {decision.reason}
              </span>
            </div>
          ))}
        </div>
      </section>

      <section className="card settings-section" id="downloads">
        <div className="card__title">Загрузка</div>

        <div className="form-row">
          <div className="field" style={{ flex: 1 }}>
            <label className="field__label" htmlFor="concurrent">
              Одновременных соединений
            </label>
            <input
              id="concurrent"
              name="downloadConcurrency"
              autoComplete="off"
              className="input"
              type="number"
              min={1}
              max={64}
              value={draft.downloads.max_concurrent}
              onChange={(event) =>
                patch({
                  downloads: {
                    ...draft.downloads,
                    max_concurrent: Number(event.target.value) || 1,
                  },
                })
              }
            />
          </div>

          <div className="field" style={{ flex: 1 }}>
            <label className="field__label" htmlFor="retries">
              Повторов при ошибке
            </label>
            <input
              id="retries"
              name="downloadRetries"
              autoComplete="off"
              className="input"
              type="number"
              min={0}
              max={10}
              value={draft.downloads.max_retries}
              onChange={(event) =>
                patch({
                  downloads: {
                    ...draft.downloads,
                    max_retries: Number(event.target.value) || 0,
                  },
                })
              }
            />
          </div>

          <div className="field" style={{ flex: 1 }}>
            <label className="field__label" htmlFor="timeout">
              Таймаут, с
            </label>
            <input
              id="timeout"
              name="downloadTimeout"
              autoComplete="off"
              className="input"
              type="number"
              min={1}
              max={600}
              value={draft.downloads.timeout_secs}
              onChange={(event) =>
                patch({
                  downloads: {
                    ...draft.downloads,
                    timeout_secs: Number(event.target.value) || 1,
                  },
                })
              }
            />
          </div>
        </div>

        <label className="toggle" style={{ marginTop: "var(--space-4)" }}>
          <input
            type="checkbox"
            name="verifyChecksums"
            checked={draft.downloads.verify_checksums}
            onChange={(event) =>
              patch({
                downloads: {
                  ...draft.downloads,
                  verify_checksums: event.target.checked,
                },
              })
            }
          />
          <span>
            <span className="toggle__title">Проверять контрольные суммы</span>
            <span className="toggle__hint">SHA-1 каждого файла сверяется с манифестом Mojang</span>
          </span>
        </label>
      </section>

      <div id="java">
        <JavaRuntimes />
      </div>

      <div id="updates">
        <Updates />
      </div>

      <section className="card settings-section" id="folders">
        <div className="card__title">Папки</div>

        {installDirError ? (
          <p className="field__error" role="alert">
            Настройка указывает на папку, которую не удалось открыть: {installDirError}
          </p>
        ) : null}

        <div className="form-row">
          <div className="field" style={{ flex: 1 }}>
            <label className="field__label" htmlFor="install-dir">
              Папка установки
            </label>
            <input
              id="install-dir"
              name="installDir"
              autoComplete="off"
              spellCheck={false}
              className="input mono"
              value={draft.install_dir}
              onChange={(event) => patch({ install_dir: event.target.value })}
              placeholder="По умолчанию — папка данных лаунчера"
            />
            <span className="field__hint">
              Версии, библиотеки, ресурсы и Java. Миры и инстансы остаются в папке данных лаунчера.
            </span>
          </div>
        </div>

        <div className="form-row" style={{ marginTop: "var(--space-3)" }}>
          <Button onClick={() => void chooseInstallDir()}>Выбрать…</Button>
          <Button onClick={() => patch({ install_dir: "" })} disabled={draft.install_dir === ""}>
            Сбросить
          </Button>
        </div>

        {pickError ? (
          <p role="alert" aria-live="polite" className="field__error">
            {pickError}
          </p>
        ) : null}

        <p className="field__hint">
          При смене папки файлы игры копируются в новую; в старой папке они остаются. Маркер
          <span className="mono"> .minlauncher.json </span>
          говорит лаунчеру, что папка его.
        </p>

        {rootEvent ? <InstallRootProgressView event={rootEvent} /> : null}

        <dl className="paths">
          <div className="paths__row">
            <dt>Установка</dt>
            <dd className="mono selectable">{directories.install || "По умолчанию — пути ниже"}</dd>
          </div>
          <div className="paths__row">
            <dt>Версии</dt>
            <dd className="mono selectable">{directories.versions}</dd>
          </div>
          <div className="paths__row">
            <dt>Библиотеки</dt>
            <dd className="mono selectable">{directories.libraries}</dd>
          </div>
          <div className="paths__row">
            <dt>Ресурсы</dt>
            <dd className="mono selectable">{directories.assets}</dd>
          </div>
          <div className="paths__row">
            <dt>Java</dt>
            <dd className="mono selectable">{directories.runtimes}</dd>
          </div>
          <div className="paths__row">
            <dt>Данные</dt>
            <dd className="mono selectable">{directories.data}</dd>
          </div>
          <div className="paths__row">
            <dt>Кэш</dt>
            <dd className="mono selectable">{directories.cache}</dd>
          </div>
          <div className="paths__row">
            <dt>База</dt>
            <dd className="mono selectable">{directories.database}</dd>
          </div>
        </dl>
      </section>

      <SystemStatusCard />

      <div className="settings-savebar">
        {saveError ? (
          <span className="settings-savebar__status settings-savebar__status--error" role="alert">
            {saveError}
          </span>
        ) : busy ? (
          <span className="settings-savebar__status" role="status" aria-live="polite">
            Сохраняем настройки…
          </span>
        ) : dirty ? (
          <span className="settings-savebar__status settings-savebar__status--dirty" role="status">
            Есть несохранённые изменения
          </span>
        ) : saved ? (
          <span className="settings-savebar__status settings-savebar__status--saved" role="status">
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="m3 8.5 3.1 3L13 4.8" />
            </svg>
            Сохранено
          </span>
        ) : null}
        <Button variant="primary" busy={busy} onClick={() => onSave(draft)}>
          Сохранить
        </Button>
      </div>
    </>
  );
}

/** The card that answers "is my machine ready" before a bug report. */
function SystemStatusCard() {
  const status = useQuery({
    queryKey: ["system-status"],
    queryFn: systemStatus,
    staleTime: 60_000,
  });

  return (
    <section className="card settings-section" id="status">
      <div className="card__title">Состояние</div>
      {status.isPending ? <LoadingState label="Проверяем окружение…" /> : null}
      {status.isError ? <ErrorState error={status.error} /> : null}
      {status.data ? (
        <dl className="paths">
          <div className="paths__row">
            <dt>Mojang API</dt>
            <dd className={status.data.mojang_reachable ? "status-ok" : "status-bad"}>
              {status.data.mojang_reachable ? "Доступен" : "Недоступен"}
            </dd>
          </div>
          <div className="paths__row">
            <dt>Java</dt>
            <dd className="mono selectable">{status.data.java ?? "Не найден"}</dd>
          </div>
          <div className="paths__row">
            <dt>Версий установлено</dt>
            <dd>{status.data.installed_versions}</dd>
          </div>
          <div className="paths__row">
            <dt>Лаунчер</dt>
            <dd>{status.data.launcher_version}</dd>
          </div>
          <div className="paths__row">
            <dt>Данные</dt>
            <dd className="mono selectable">{status.data.data_dir}</dd>
          </div>
        </dl>
      ) : null}
    </section>
  );
}

function InstallRootProgressView({ event }: { event: InstallRootEvent }) {
  if (event.kind === "copying") {
    const percent =
      event.total_bytes === 0
        ? 100
        : Math.min(100, Math.round((event.copied_bytes / event.total_bytes) * 100));
    return (
      <div className="progress" role="status">
        <div className="progress__head">
          <span className="progress__title">Копируем файлы игры</span>
          <span className="progress__value">
            {formatBytes(event.copied_bytes)} из {formatBytes(event.total_bytes)} · {percent}%
          </span>
        </div>
        <div
          className="progress__track"
          role="progressbar"
          aria-label="Копирование файлов игры"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
        >
          <div className="progress__fill" style={{ width: `${percent}%` }} />
        </div>
      </div>
    );
  }

  if (event.kind === "scanning") {
    return (
      <p className="field__hint" role="status">
        Сканируем новую папку…
      </p>
    );
  }

  return (
    <p className="field__hint" role="status">
      Папка изменена: установлено {event.installed}
      {event.failed > 0 ? `, не прочитано ${event.failed}` : ""}.
    </p>
  );
}

function scrollToSettingsSection(event: MouseEvent<HTMLAnchorElement>) {
  event.preventDefault();
  document.getElementById(event.currentTarget.hash.slice(1))?.scrollIntoView({
    block: "start",
  });
}

/**
 * Say what a decision means, in one line.
 *
 * A positive effect is what the flag costs; a negative one is what it
 * saves. The word is the same in both cases — the sign is what differs.
 *
 * The time is the time of the start of the virtual machine, and not the
 * time of the launch of the game: the flag is read by the virtual
 * machine when it starts, and the game begins long after that. Saying
 * it otherwise would promise a launch that is faster than it is.
 */
function describe(applied: boolean, effectMs: number): string {
  const millis = Math.abs(effectMs);
  const verb = applied ? "включён" : "выключен";
  const cost = applied ? "дольше" : "быстрее";
  return `${verb} — виртуальная машина стартует на ${millis} мс ${cost}`;
}
