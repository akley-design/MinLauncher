//! The commands that start and stop the game.
//!
//! Starting the game is the one operation of the launcher that a player
//! waits for, so the command is built to spend as little time as
//! possible before the process exists:
//!
//! * the version document is read from the cache, not from the network;
//! * the libraries are resolved from the database, not by resolving the
//!   rules again;
//! * the command line is built and the natives are unpacked only when
//!   the natives are not unpacked yet.
//!
//! The command returns as soon as the process exists. The launcher does
//! not wait for the game: a launcher that waits is a launcher that
//! cannot be closed.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use ml_core::{Account, AppPaths, FeatureSet, JavaRuntime, LauncherConfig};
use ml_launch::args::Session;
use ml_launch::command::LaunchRequest;
use ml_launch::jvm::JavaInstallation;
use ml_launch::supervisor::{GameProcess, Supervisor};
use ml_minecraft::mod_meta::{ModFit, fit_of_mod};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

use crate::commands::minboost::InstanceJvmSettings;
use crate::error::{ErrorCode, IpcError, IpcResult};
use crate::state::SharedState;

/// The event the frontend listens to while the game runs.
pub const GAME_EVENT: &str = "minlauncher://game";

/// The state of the running game.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RunningGame {
    /// The identifier of the process, when the platform gives one.
    pub pid: Option<u32>,
    /// The version that is running.
    pub version_id: String,
    /// The instance used by this run, when it is not the default profile.
    #[serde(default)]
    pub instance_id: Option<String>,
    /// The display name of the selected instance.
    #[serde(default)]
    pub instance_name: Option<String>,
    /// Run identifier of a player-started benchmark, when this launch is one.
    #[serde(default)]
    pub benchmark_run_id: Option<String>,
    /// Launcher preparation time used by an interactive benchmark.
    #[serde(default)]
    pub benchmark_prepare_ms: Option<u64>,
    /// The command line the game was started with.
    pub command: String,
    /// When the game was started, in milliseconds since the epoch.
    pub started_at: i64,
}

/// What the frontend gets after a successful start.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LaunchResult {
    /// The state of the running game.
    pub game: RunningGame,
    /// How long the launcher spent preparing the launch, in milliseconds.
    ///
    /// This is the number M3 is built on, and it is measured from the
    /// moment the player clicked the button.
    pub prepare_ms: u64,
}

/// The request of a launch.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LaunchOptions {
    /// The version to launch.
    pub version_id: String,
    /// The instance to launch it in; empty means the default directory.
    #[serde(default)]
    pub instance_id: Option<String>,
    /// The width of the game window.
    #[serde(default)]
    pub width: Option<u32>,
    /// The height of the game window.
    #[serde(default)]
    pub height: Option<u32>,
    /// A Java executable that overrides the one of the launcher.
    #[serde(default)]
    pub java_path: Option<String>,
    /// The address of a server to join right after the game starts.
    ///
    /// The argument is passed only when the version declares the quick
    /// play in its own document; older versions start at the menu.
    #[serde(default)]
    pub quick_play_multiplayer: Option<String>,
    /// Attach a fresh benchmark agent to this managed-instance launch.
    #[serde(default)]
    pub benchmark_mode: bool,
    /// Override the saved JVM profile for this benchmark run only.
    #[serde(default)]
    pub benchmark_flags_profile: Option<ml_core::FlagsProfile>,
    /// Campaign whose expected profile and frozen settings govern this run.
    #[serde(default)]
    pub benchmark_campaign_id: Option<String>,
    /// Zero-based run slot expected by the campaign.
    #[serde(default)]
    pub benchmark_campaign_step: Option<u32>,
}

/// Start the game.
///
/// # Errors
/// Fails when the version is not installed, when no account is selected,
/// when no Java runtime is found, or when the process cannot be started.
#[tauri::command]
#[allow(clippy::too_many_lines)] // The launch steps run in order and share state.
pub async fn launch_game(
    app: AppHandle,
    state: State<'_, SharedState>,
    mut options: LaunchOptions,
) -> IpcResult<LaunchResult> {
    let started_at = std::time::Instant::now();

    // Only one launch is prepared at a time. A check of the running state
    // alone is not enough: two calls that run at once would both pass it,
    // both start a game, and the watcher of each would then clear the
    // running state while the other game is still up.
    let _launch = state.begin_launch()?;
    // The folder cannot move while a launch is being prepared, and a
    // launch cannot start in the middle of a move.
    let _activity = state.begin_activity()?;

    let (benchmark_campaign, benchmark_campaign_step) = match (
        options.benchmark_campaign_id.as_deref(),
        options.benchmark_campaign_step,
    ) {
        (Some(campaign_id), Some(step)) => {
            if !options.benchmark_mode {
                return Err(IpcError::invalid(
                    "a benchmark campaign can only be used for a benchmark launch",
                ));
            }
            let campaign = state
                .storage()
                .benchmarks()
                .get_campaign(campaign_id)
                .map_err(|error| {
                    IpcError::with_detail(
                        ErrorCode::Storage,
                        "cannot read the benchmark campaign",
                        error.to_string(),
                    )
                })?
                .ok_or_else(|| IpcError::not_found("the benchmark campaign no longer exists"))?;
            let expected_profile = campaign
                .next_profile()
                .ok_or_else(|| IpcError::invalid("the benchmark campaign is complete"))?;
            let expected_flags = match expected_profile {
                "default" => ml_core::FlagsProfile::Default,
                "measured" => ml_core::FlagsProfile::Measured,
                _ => return Err(IpcError::invalid("the campaign JVM profile is invalid")),
            };
            if campaign.status != "active"
                || step != campaign.next_run_index
                || options.instance_id.as_deref() != Some(campaign.instance_id.as_str())
                || options.version_id != campaign.game_version
                || options.width != Some(campaign.resolution_width)
                || options.height != Some(campaign.resolution_height)
                || options
                    .benchmark_flags_profile
                    .is_some_and(|profile| profile != expected_flags)
            {
                return Err(IpcError::invalid(
                    "the launch does not match the active campaign's next run",
                ));
            }
            options.benchmark_flags_profile = Some(expected_flags);
            (Some(campaign), Some(step))
        }
        (None, None) => (None, None),
        _ => {
            return Err(IpcError::invalid(
                "the benchmark campaign identifier and run step must be provided together",
            ));
        }
    };

    let benchmark_run_id = if options.benchmark_mode {
        if options.instance_id.is_none() {
            return Err(IpcError::invalid(
                "choose a MinLauncher instance before starting a benchmark",
            ));
        }
        if options
            .width
            .is_none_or(|width| !(320..=7680).contains(&width))
            || options
                .height
                .is_none_or(|height| !(200..=4320).contains(&height))
        {
            return Err(IpcError::invalid(
                "choose a fixed benchmark resolution between 320×200 and 7680×4320",
            ));
        }
        Some(uuid::Uuid::new_v4().to_string())
    } else {
        None
    };
    if options.benchmark_flags_profile.is_some() && !options.benchmark_mode {
        return Err(IpcError::invalid(
            "a JVM profile override is only valid for a benchmark launch",
        ));
    }

    // --- the account and the version --------------------------------
    let (account, meta) = read_context(&state, &options)?;

    let launch_config = state.storage().load_settings().map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Storage,
            "cannot read the optimization profile",
            error.to_string(),
        )
    })?;

    // --- the request ------------------------------------------------
    let paths = state.paths();
    let phase_started = std::time::Instant::now();
    let mut request = build_request_from(
        state.storage(),
        &paths,
        state.platform(),
        &launch_config,
        &account,
        &meta,
        &options,
    )?;
    if let Some(run_id) = benchmark_run_id.as_deref() {
        let agent =
            crate::commands::agent::prepare_for_benchmark(&paths, run_id).ok_or_else(|| {
                IpcError::new(
                    ErrorCode::Launch,
                    "the Java benchmark agent is unavailable; install the agent and try again",
                )
            })?;
        let control = crate::commands::agent::benchmark_control_directory(&paths, run_id)
            .ok_or_else(|| IpcError::invalid("the benchmark run identifier is invalid"))?;
        request.agent_jar = Some(agent.jar);
        request.agent_report = Some(agent.report);
        request.extra_jvm_args.push(format!(
            "-Dminlaucher.agent.benchmark.control={}",
            control.display()
        ));
    }
    tracing::debug!(target: "minlaucher::performance", phase = "launch_request", version = %meta.id, elapsed_ms = phase_started.elapsed().as_millis());

    if account.kind == ml_core::AccountType::Microsoft {
        let secrets = state
            .storage()
            .secrets()
            .get(&account.id)
            .map_err(|error| {
                IpcError::with_detail(
                    ErrorCode::Storage,
                    "не удалось прочитать данные Microsoft-аккаунта",
                    error.to_string(),
                )
            })?
            .ok_or_else(|| {
                IpcError::invalid("Для Microsoft-аккаунта нужно снова войти через сайт")
            })?;
        let access_token = secrets
            .access_token
            .clone()
            .filter(|token| !token.is_empty())
            .ok_or_else(|| {
                IpcError::invalid(
                    "Токен Minecraft отсутствует. Подключите аккаунт снова через сайт.",
                )
            })?;
        if minecraft_token_needs_sign_in(secrets.expires_at, chrono::Utc::now().timestamp()) {
            return Err(IpcError::invalid(
                "Срок входа Minecraft истёк. На сайте MinLauncher обновите вход Microsoft и снова откройте лаунчер.",
            ));
        }
        request.session.access_token = access_token;
        request.session.xuid = secrets.xuid.unwrap_or_default();
        request.session.client_id = secrets.client_id.unwrap_or_default();
    }

    ml_launch::gameoptions::apply_profile(
        &request.session.game_directory,
        launch_config.optimization.profile,
    )
    .map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Storage,
            "cannot apply the graphics profile to this MinLauncher instance",
            error.to_string(),
        )
    })?;

    // --- the loader -------------------------------------------------
    //
    // The loader makes the game itself faster. It is optional: a
    // version of the game the loader does not support is started without
    // it, and the game is a little slower but works.
    let phase_started = std::time::Instant::now();
    let loader_warmup = prepare_loader(&state, &mut request, &meta.id);
    tracing::debug!(target: "minlaucher::performance", phase = "prepare_loader", version = %meta.id, elapsed_ms = phase_started.elapsed().as_millis());

    // The scenario of the run is known now: the preset of the mod that
    // was in the game. The runs with the mod and without it are stored
    // apart, because they are compared against each other.
    let forge_minopt = request.version.main_class.as_deref()
        == Some("cpw.mods.bootstraplauncher.BootstrapLauncher")
        && ml_minecraft::mod_meta::directory_contains_forge_mod(
            &request.session.game_directory.join("mods"),
            "minopt",
        );
    let scenario = scenario_of_run(&state, !request.mod_jars.is_empty() || forge_minopt);

    // --- the command ------------------------------------------------
    let platform = state.platform();
    let features = features_for(&request);
    let phase_started = std::time::Instant::now();
    let prepared = ml_launch::prepare(&request, platform, &features, meta.kind.as_manifest_str())
        .map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Launch,
            "cannot prepare the launch",
            error.to_string(),
        )
    })?;
    tracing::debug!(target: "minlaucher::performance", phase = "prepare_command_and_natives", version = %meta.id, elapsed_ms = phase_started.elapsed().as_millis(), natives_cache_hit = prepared.extraction.skipped, native_files = prepared.extraction.files.len());

    let command_line = prepared.display();

    let selected_instance = match options.instance_id.as_deref() {
        Some(instance_id) => state
            .storage()
            .instances()
            .get(instance_id)
            .map_err(|error| {
                IpcError::with_detail(
                    ErrorCode::Storage,
                    "cannot read the selected instance",
                    error.to_string(),
                )
            })?,
        None => None,
    };

    if let Some(run_id) = benchmark_run_id.as_deref() {
        crate::commands::benchmarks::prepare_interactive_run(
            &paths,
            run_id,
            &request,
            selected_instance.as_ref(),
            launch_config.optimization.profile.as_str(),
            benchmark_campaign.as_ref(),
            benchmark_campaign_step,
        )?;
    }

    let supervisor = Supervisor::new(prepared.command);
    let phase_started = std::time::Instant::now();
    let process = supervisor.start().map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Launch,
            "cannot start the game",
            error.to_string(),
        )
    })?;
    tracing::debug!(target: "minlaucher::performance", phase = "spawn_game_process", version = %meta.id, elapsed_ms = phase_started.elapsed().as_millis());

    if let Some(requested) = loader_warmup {
        let paths = state.paths();
        let version_id = meta.id.clone();
        if let Some(guard) = crate::commands::fabric::claim_loader_warmup(&paths, &version_id) {
            let platform = state.platform();
            tracing::info!("preparing the optional loader for {version_id} in the background");
            tauri::async_runtime::spawn(async move {
                if let Err(error) = crate::commands::fabric::warm_loader_cache(
                    &paths,
                    platform,
                    &version_id,
                    &requested,
                )
                .await
                {
                    tracing::warn!("cannot prepare the optional loader for {version_id}: {error}");
                }
                drop(guard);
            });
        }
    }

    let prepare_ms = started_at.elapsed().as_millis() as u64;
    let game = RunningGame {
        pid: process.id(),
        version_id: meta.id.clone(),
        instance_id: selected_instance
            .as_ref()
            .map(|instance| instance.id.clone()),
        instance_name: selected_instance.map(|instance| instance.name),
        benchmark_run_id: benchmark_run_id.clone(),
        benchmark_prepare_ms: benchmark_run_id.as_ref().map(|_| prepare_ms),
        command: command_line.clone(),
        started_at: chrono::Utc::now().timestamp_millis(),
    };

    state.set_running(Some(game.clone()));
    // Every run gets a flag of its own. The watcher of this run reads
    // this flag and not the one of the run before it.
    let run_flag = state.begin_run();

    // The frontend is told that the game started, and that the window
    // of the launcher can be closed.
    let _ = app.emit(GAME_EVENT, &GameEvent::Started { game: game.clone() });

    // The process is watched in the background: the launcher stays
    // usable while the game runs, and the frontend is told when the
    // game ends.
    tauri::async_runtime::spawn(watch_game(Watch {
        app: app.clone(),
        state: Arc::clone(&state),
        supervisor,
        process,
        game: game.clone(),
        report_path: request.agent_report.clone(),
        benchmark_run_id,
        scenario,
        run_flag,
    }));

    Ok(LaunchResult { game, prepare_ms })
}

fn minecraft_token_needs_sign_in(expires_at: Option<i64>, now: i64) -> bool {
    expires_at.is_none_or(|expires_at| expires_at <= now.saturating_add(120))
}

/// The account and the version a launch needs.
fn read_context(
    state: &SharedState,
    options: &LaunchOptions,
) -> IpcResult<(Account, ml_core::VersionMeta)> {
    let storage = state.storage();

    let account = storage
        .accounts()
        .selected()
        .map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Storage,
                "cannot read the accounts",
                error.to_string(),
            )
        })?
        .ok_or_else(|| IpcError::invalid("no account is selected"))?;

    let meta = storage
        .versions()
        .get(&options.version_id)
        .map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Storage,
                "cannot read the versions",
                error.to_string(),
            )
        })?
        .ok_or_else(|| {
            IpcError::not_found(format!("there is no version `{}`", options.version_id))
        })?;

    Ok((account, meta))
}

/// What the watcher of a game needs to know.
struct Watch {
    /// The handle of the application, for the events.
    app: AppHandle,
    /// The state of the launcher.
    state: SharedState,
    /// The supervisor that starts the game.
    supervisor: Supervisor,
    /// The game that is running now.
    process: GameProcess,
    /// The game as the frontend knows it.
    game: RunningGame,
    /// Where the agent writes its report.
    report_path: Option<PathBuf>,
    /// Interactive runs are persisted by the benchmark sampler.
    benchmark_run_id: Option<String>,
    /// The scenario the measurements of the run are stored under.
    scenario: String,
    /// The flag that says the player stopped the game.
    run_flag: Arc<AtomicBool>,
}

/// Watch a game that was started, and start it again when it falls over.
///
/// The task lives as long as the game does. It tells the frontend about
/// the start, about the restart and about the end.
async fn watch_game(watch: Watch) {
    let Watch {
        app,
        state,
        supervisor,
        process,
        game,
        report_path,
        benchmark_run_id,
        scenario,
        run_flag,
    } = watch;

    let policy = restart_policy(&state);
    let mut last_started_at = game.started_at;

    // The game is started again when it falls over. The frontend is
    // told about it, so that the player is not left in front of a
    // screen that says the game ended and does not explain why it is
    // still running.
    let mut on_started = |attempt: u32, pid: Option<u32>| {
        let started = RunningGame {
            pid,
            version_id: game.version_id.clone(),
            instance_id: game.instance_id.clone(),
            instance_name: game.instance_name.clone(),
            benchmark_run_id: game.benchmark_run_id.clone(),
            benchmark_prepare_ms: game.benchmark_prepare_ms,
            command: game.command.clone(),
            started_at: chrono::Utc::now().timestamp_millis(),
        };
        last_started_at = started.started_at;
        state.set_running(Some(started.clone()));
        let _ = app.emit(GAME_EVENT, &GameEvent::Started { game: started });
        tracing::info!("the game was started again, attempt {attempt}");
    };

    // A game the player closed is not a game that fell over, and a game
    // that ended quietly is not one either — the player closed the
    // window. Only a game that ended with a failure is started again.
    let mut on_ended = |attempt: u32, status: &ml_launch::ExitStatus| -> bool {
        if run_flag.load(Ordering::Relaxed) || status.is_success() {
            return false;
        }
        let _ = app.emit(
            GAME_EVENT,
            &GameEvent::Restarting {
                version_id: game.version_id.clone(),
                attempt: attempt + 1,
            },
        );
        true
    };

    let status = supervisor
        .watch_with_restart(process, &policy, &mut on_started, &mut on_ended)
        .await;
    state.set_running(None);

    if let Some(run_id) = benchmark_run_id.as_deref() {
        let paths = state.paths();
        if let Some(directory) = crate::commands::agent::benchmark_run_directory(&paths, run_id) {
            let completed = report_path
                .as_deref()
                .and_then(ml_launch::read_report)
                .and_then(|report| report.benchmark_window)
                .is_some_and(|window| window.complete);
            if !completed {
                let _ = std::fs::write(directory.join("control").join("game-ended"), b"1");
            }
        }
    }

    // The agent writes its report when the game ends, and it is read
    // now that the game is gone. What it says becomes the measurements
    // of the metrics M5 and M6.
    if benchmark_run_id.is_none()
        && let Some(path) = report_path
    {
        store_agent_report(&state, &path, &scenario);
    }

    let stopped = run_flag.load(Ordering::Relaxed);
    let event = GameEvent::Exited {
        version_id: game.version_id.clone(),
        instance_id: game.instance_id.clone(),
        started_at: last_started_at,
        success: status.as_ref().is_ok_and(ml_launch::ExitStatus::is_success),
        code: status.as_ref().ok().and_then(|status| status.code),
        stopped,
    };
    let _ = app.emit(GAME_EVENT, &event);
}

/// The rules of the restart of a game that fell over.
///
/// The settings are read once, when the game is started: a rule that
/// changes while the game runs would change the meaning of the run that
/// is already under way.
fn restart_policy(state: &SharedState) -> ml_launch::RestartPolicy {
    let config = state.storage().load_settings().unwrap_or_default();

    ml_launch::RestartPolicy {
        enabled: config.restart.enabled,
        max_restarts: config.restart.max_restarts,
        backoff: std::time::Duration::from_millis(config.restart.backoff_ms),
        window: std::time::Duration::from_millis(config.restart.window_ms),
    }
}

/// Read the report of the agent and store what it says.
///
/// A report that is missing, or that holds nothing usable, is not an
/// error: the game may have been started without the agent, and a game
/// that was not measured is not a broken game.
fn store_agent_report(state: &SharedState, path: &std::path::Path, scenario: &str) {
    let Some(report) = ml_launch::read_report(path) else {
        tracing::info!("the agent wrote no report at {}", path.display());
        return;
    };

    for failure in &report.failures {
        tracing::warn!("the agent: {failure}");
    }

    let Some(measurements) = ml_bench::measurements_of(&report) else {
        tracing::info!("the report holds no measurement");
        return;
    };

    let mut meta = ml_bench::Meta::of_this_machine();
    meta.set("frames", report.frames.to_string());
    meta.set("agent", "minlaucher-agent");
    if let Some(first_frame_ms) = report.first_frame_after_jvm_ms
        && first_frame_ms.is_finite()
        && first_frame_ms > 0.0
    {
        meta.set("first_frame_after_agent_ms", first_frame_ms.to_string());
    }
    if measurements.heap_mib > 0.0 {
        meta.set("heap_mib", measurements.heap_mib.to_string());
    }
    if let Ok(config) = state.storage().load_settings() {
        let profile = match config.optimization.profile {
            ml_core::GamePerformanceProfile::Original => "original",
            ml_core::GamePerformanceProfile::MaxFps => "max_fps",
        };
        meta.set("game_performance_profile", profile);
    }

    // The measurements are also written into the file of the scenario,
    // so that a measurer outside can pick them up.
    let paths = state.paths();
    for (metric, sample) in [
        (ml_bench::Metric::InGameFps, measurements.fps),
        (ml_bench::Metric::InGameFrametime, measurements.frametime_ms),
    ] {
        if let Err(error) = ml_bench::samples::append(&paths, scenario, metric, sample, &meta) {
            tracing::warn!("the measurement of {} was not written: {error}", metric);
        }
    }
    if let Some(first_frame_ms) = report.first_frame_after_jvm_ms
        && first_frame_ms.is_finite()
        && first_frame_ms > 0.0
        && let Err(error) = ml_bench::samples::append_named(
            &paths,
            scenario,
            "first_frame_after_jvm_ms",
            first_frame_ms,
            &meta,
        )
    {
        tracing::warn!("cannot save the first-frame measurement: {error}");
    }

    // The JSON file is the source of truth for the whole run series. The
    // database stores its summary, so each session refreshes the summary
    // from all runs collected under this scenario instead of replacing it
    // with a one-run "benchmark".
    let samples_path = ml_bench::samples::scenario_file(&paths, scenario);
    let Ok(samples) = ml_bench::SampleFile::read(&samples_path) else {
        tracing::warn!(
            "cannot read the accumulated game samples at {}",
            samples_path.display()
        );
        return;
    };
    let mut stored = 0;
    for metric in [
        ml_bench::Metric::InGameFps,
        ml_bench::Metric::InGameFrametime,
    ] {
        if let Some(series) = samples.series_of(metric)
            && ml_bench::store(state.storage(), metric, scenario, &series, &meta).is_some()
        {
            stored += 1;
        }
    }
    tracing::info!("the agent report refreshed {stored} cumulative measurements under {scenario}");
}

/// The scenario of a run: the preset of the mod that was in the game.
///
/// The preset is `off` when the mod of the launcher was not in the
/// game: either the player switched it off, or the loader was not
/// there, or its jar could not be put in place, or the loader would
/// have refused it in this version of the game. The scenario has to
/// say what really happened — a run without the mod that calls itself a
/// run with it would poison the comparison.
fn scenario_of_run(state: &SharedState, mod_is_in_the_game: bool) -> String {
    if !mod_is_in_the_game {
        return ml_bench::scenario_without_mod();
    }

    let Ok(config) = state.storage().load_settings() else {
        return ml_bench::scenario_without_mod();
    };

    if config.optimization.profile == ml_core::GamePerformanceProfile::MaxFps {
        ml_bench::scenario_of("max_fps")
    } else {
        ml_bench::scenario_of(&config.mods.preset)
    }
}

/// What the launcher tells the frontend while the game runs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum GameEvent {
    /// The game was started.
    Started {
        /// The state of the running game.
        game: RunningGame,
    },
    /// The game ended and is being started again.
    Restarting {
        /// The version that was running.
        version_id: String,
        /// The number of the attempt that is coming, counting from one.
        attempt: u32,
    },
    /// The game ended.
    Exited {
        /// The version that was running.
        version_id: String,
        /// The instance that was launched, when it is managed by the launcher.
        instance_id: Option<String>,
        /// Start time of the final process in this run, in Unix milliseconds.
        started_at: i64,
        /// Whether the game ended with a zero exit code.
        success: bool,
        /// The exit code, when the platform gives one.
        code: Option<i32>,
        /// Whether the player stopped the game on purpose.
        ///
        /// A game the player closed is not a failure, and the interface
        /// must not say that it was.
        stopped: bool,
    },
}

/// Stop the game.
///
/// # Errors
/// Fails when no game is running or the process cannot be stopped.
#[tauri::command]
pub async fn stop_game(state: State<'_, SharedState>) -> IpcResult<()> {
    let game = state
        .running()
        .ok_or_else(|| IpcError::invalid("no game is running"))?;

    // The flag is set before the process is killed: the watcher of the
    // game must know that the player closed it, and it must know it
    // before the process is gone.
    state.stop_current_run();

    // The process is stopped by its identifier, because the handle the
    // launcher kept belongs to the background task.
    if let Some(pid) = game.pid {
        stop_process(pid)?;
    }

    state.set_running(None);
    Ok(())
}

/// Ask the operating system to stop a process.
fn stop_process(pid: u32) -> IpcResult<()> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;

        // `taskkill` is used because the launcher does not keep a handle
        // to the process it started in the command that stops it.
        let output = std::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|error| {
                IpcError::with_detail(ErrorCode::Launch, "cannot stop the game", error.to_string())
            })?;

        if !output.status.success() {
            return Err(IpcError::with_detail(
                ErrorCode::Launch,
                "cannot stop the game",
                String::from_utf8_lossy(&output.stderr).trim().to_string(),
            ));
        }
    }

    #[cfg(not(windows))]
    {
        let _ = pid;
    }

    Ok(())
}

/// The flag that tells Windows not to open a console window.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Build the request of a launch.
///
/// Everything that has to be known before the game can start is put
/// together here: the version document, the Java runtime, the libraries
/// and the session.
#[allow(clippy::too_many_lines)] // The launch request is assembled once, from one set of inputs.
pub fn build_request_from(
    storage: &ml_storage::Storage,
    paths: &AppPaths,
    platform: ml_core::Platform,
    config: &LauncherConfig,
    account: &Account,
    meta: &ml_core::VersionMeta,
    options: &LaunchOptions,
) -> IpcResult<LaunchRequest> {
    // --- the version document ---------------------------------------
    let version_json_path = storage
        .versions()
        .json_path(&meta.id)
        .map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Storage,
                "cannot read the versions",
                error.to_string(),
            )
        })?
        .ok_or_else(|| {
            IpcError::not_found(format!("the version `{}` is not installed", meta.id))
        })?;

    let version_bytes = std::fs::read(&version_json_path).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Storage,
            "cannot read the version document",
            error.to_string(),
        )
    })?;

    let version = ml_minecraft::version::VersionJson::parse(&version_bytes)?;

    // --- the java runtime -------------------------------------------
    let instance = options
        .instance_id
        .as_deref()
        .map(|id| storage.instances().get(id))
        .transpose()
        .map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Storage,
                "cannot read the instance settings",
                error.to_string(),
            )
        })?
        .flatten();
    let java_override = options.java_path.as_deref().or_else(|| {
        instance
            .as_ref()
            .and_then(|value| value.java_path.as_deref())
    });
    let java = find_java(paths, meta, java_override)?;

    // --- the libraries ----------------------------------------------
    //
    // The libraries come from the rules of the version, not from the
    // database: the database knows what was downloaded, and the rules
    // know what is needed. The path of every jar is derived from its
    // coordinate, so the two never have to be reconciled.
    let libraries = version.resolve_libraries(platform, Some(&meta.id));

    // --- the session ------------------------------------------------
    let session = build_session(paths, account, meta, options)?;

    // --- the agent --------------------------------------------------
    //
    // The agent measures the game from the inside. It is optional: a
    // game without it runs perfectly well, it is only not measured.
    let agent = agent_for(paths, config, &meta.id);

    let mut effective_config = config.clone();
    if config.jvm.flags_profile == ml_core::FlagsProfile::Auto
        && options.benchmark_flags_profile.is_none()
    {
        let has_measured_evidence = instance
            .as_ref()
            .map(|value| crate::commands::minboost::recommend_flags_for_instance(storage, value))
            .transpose()?
            .is_some_and(|result| result.recommendation.is_some());
        effective_config.jvm.flags_profile = if has_measured_evidence
            && !ml_core::jvmflags::adjustment_for_hardware(
                ml_core::FlagsProfile::Measured,
                &meta.id,
                std::env::consts::OS,
                crate::commands::benchmarks::processor_model().as_deref(),
                meta.java_component.as_deref(),
                java.major_version,
            )
            .is_empty()
        {
            ml_core::FlagsProfile::Measured
        } else {
            ml_core::FlagsProfile::Default
        };
    }
    let measured_profile_supported = !ml_core::jvmflags::adjustment_for_hardware(
        ml_core::FlagsProfile::Measured,
        &meta.id,
        std::env::consts::OS,
        crate::commands::benchmarks::processor_model().as_deref(),
        meta.java_component.as_deref(),
        java.major_version,
    )
    .is_empty();
    effective_config.jvm.flags_profile = resolve_benchmark_flags_profile(
        effective_config.jvm.flags_profile,
        options.benchmark_flags_profile,
        options.benchmark_mode,
        measured_profile_supported,
    )?;
    let mut extra_jvm_args = extra_jvm_args_from(
        &effective_config,
        &meta.id,
        crate::commands::benchmarks::processor_model().as_deref(),
        meta.java_component.as_deref(),
        java.major_version,
    );
    let instance_jvm_settings = instance
        .as_ref()
        .and_then(|value| value.jvm_args.as_deref())
        .map(|raw| {
            serde_json::from_str::<InstanceJvmSettings>(raw).map_err(|error| {
                IpcError::with_detail(
                    ErrorCode::Storage,
                    "instance optimization settings are invalid",
                    error.to_string(),
                )
            })
        })
        .transpose()?;
    if let Some(settings) = &instance_jvm_settings {
        apply_instance_jvm_settings(&mut extra_jvm_args, settings)?;
    }
    let instance_heap = instance_jvm_settings
        .as_ref()
        .map_or("", |settings| settings.max_heap.as_str());
    if config.jvm.max_heap.is_empty()
        && instance_heap.is_empty()
        && let Some(instance) = instance.as_ref()
    {
        let recommendation =
            crate::commands::minboost::recommend_heap_for_instance(storage, instance)?;
        apply_heap_recommendation(
            &mut extra_jvm_args,
            &config.jvm.max_heap,
            instance_heap,
            recommendation.recommendation.as_ref(),
        );
    }

    Ok(LaunchRequest {
        version,
        libraries,
        java,
        session,
        client_jar: paths.version_dir(&meta.id).join("client.jar"),
        library_directory: library_directory(paths),
        extra_jvm_args,
        agent_jar: agent.as_ref().map(|agent| agent.jar.clone()),
        agent_report: agent.as_ref().map(|agent| agent.report.clone()),
        loader: None,
        mod_jars: Vec::new(),
    })
}

fn resolve_benchmark_flags_profile(
    configured: ml_core::FlagsProfile,
    requested: Option<ml_core::FlagsProfile>,
    benchmark_mode: bool,
    measured_profile_supported: bool,
) -> IpcResult<ml_core::FlagsProfile> {
    if requested.is_some() && !benchmark_mode {
        return Err(IpcError::invalid(
            "a JVM profile override is only valid for a benchmark launch",
        ));
    }
    if requested == Some(ml_core::FlagsProfile::Measured) && !measured_profile_supported {
        return Err(IpcError::invalid(
            "the measured JVM profile is unavailable for this Minecraft, Java runtime, or PC",
        ));
    }
    Ok(requested.unwrap_or(configured))
}

/// Put the loader in front of the game, when everything is ready for it.
///
/// Everything that can go wrong here is a normal thing: the loader does
/// not publish a loader for every version of the game, the network may
/// be down, and the jar of the mod may not be built yet. In every one of
/// those cases the game is started without the loader, and the launcher
/// says why in its log.
/// Whether a stored profile already carries its loader, so the launch
/// must not wrap it again with the on-the-fly Fabric loader.
///
/// Two Fabric mechanisms coexist by design: catalog instances are
/// flattened profiles (library, main class and arguments merged into
/// one version document — launched as-is), while a plain vanilla
/// version launched with the launcher's own optimization mod gets the
/// loader wrapped around it at launch time (`FabricLaunch`). This
/// predicate is the single boundary between the two.
fn profile_provides_loader(version_id: &str, main_class: Option<&str>) -> bool {
    version_id.contains("-forge-")
        || version_id.contains("-neoforge-")
        || version_id.starts_with("fabric-loader-")
        || version_id.starts_with("quilt-loader-")
        || main_class == Some("cpw.mods.bootstraplauncher.BootstrapLauncher")
}

fn prepare_loader(
    state: &SharedState,
    request: &mut LaunchRequest,
    version_id: &str,
) -> Option<String> {
    if profile_provides_loader(version_id, request.version.main_class.as_deref()) {
        tracing::info!("the selected profile already provides its mod loader");
        return None;
    }
    let Ok(config) = state.storage().load_settings() else {
        return None;
    };

    if !config.mods.enabled {
        tracing::info!("the mod of the launcher is switched off");
        return None;
    }

    // Preparing an optional loader must not hold the game's launch on the
    // network or on a missing library. Use only fresh metadata and jars
    // that are already on disk; a cold cache starts the installed game
    // without the optional loader.
    let paths = state.paths();
    let cache = crate::commands::fabric::LoaderCache::new(&paths);

    let loader_version = match crate::commands::fabric::cached_loader_version(
        &cache,
        version_id,
        &config.mods.loader_version,
    ) {
        Ok(Some(Some(version))) => version,
        Ok(Some(None)) => {
            tracing::info!("the loader has no release for the version {version_id}");
            return None;
        }
        Ok(None) => {
            tracing::info!("the loader list for {version_id} is not cached; starting without it");
            return Some(config.mods.loader_version);
        }
        Err(error) => {
            tracing::warn!("cannot read the cached loader list for {version_id}: {error}");
            return Some(config.mods.loader_version);
        }
    };

    let profile = match crate::commands::fabric::cached_profile(&cache, version_id, &loader_version)
    {
        Ok(Some(profile)) => profile,
        Ok(None) => {
            tracing::info!(
                "the loader profile for {version_id} is not cached; starting without it"
            );
            return Some(config.mods.loader_version);
        }
        Err(error) => {
            tracing::warn!("cannot read the cached loader profile for {version_id}: {error}");
            return Some(config.mods.loader_version);
        }
    };

    if !crate::commands::fabric::libraries_are_cached(&paths, state.platform(), &profile) {
        tracing::info!("a library of the loader is missing; starting {version_id} without it");
        return Some(config.mods.loader_version);
    }

    // The settings of the mod are read by the mod itself, at the start
    // of the game.
    let game_directory = request.session.game_directory.clone();
    if let Err(error) =
        crate::commands::fabric::write_mod_settings(&game_directory, &config.mods.preset, true)
    {
        tracing::warn!("cannot write the settings of the mod: {error}");
    }

    // The jar of the mod goes where the loader looks for the mods.
    // A custom path comes from the settings (IPC), so it is validated:
    // an arbitrary file here would be loaded as code into the game JVM.
    let source = if config.mods.mod_jar.is_empty() {
        state.paths().mod_jar()
    } else {
        let Some(path) = validated_mod_jar(&config.mods.mod_jar) else {
            tracing::warn!("the custom mod jar is not a readable .jar file and is ignored");
            return None;
        };
        path
    };

    // The loader refuses a mod whose requirement the version of the game
    // does not meet, and the launcher has to know that before the game
    // starts: a mod that is put in place and then refused would still be
    // counted as a run of the game with the mod, and the measurement would
    // say that the optimisation was in the game when it was not.
    if let Some(mod_to_install) = mod_jar_to_install(&source, version_id) {
        let mods_directory = game_directory.join("mods");
        match crate::commands::fabric::install_mod_jar(mod_to_install, &mods_directory) {
            Ok(jar) => request.mod_jars.push(jar),
            Err(error) => {
                tracing::warn!("cannot install the jar of the mod: {error}");
                // The loader without the mod of the launcher is still worth
                // having: the mods of the player are still loaded.
            }
        }
    }

    request.loader = Some(ml_minecraft::fabric::FabricLaunch::from_profile(
        version_id,
        &loader_version,
        &profile,
    ));

    tracing::info!(
        "the game is started with the loader {loader_version} and {} mods",
        request.mod_jars.len()
    );
    None
}

/// A custom mod jar from the settings, validated before it is trusted.
///
/// `None` when the path is not a readable `.jar` file of a sane size.
fn validated_mod_jar(path: &str) -> Option<PathBuf> {
    if path.is_empty() || path.len() > 1024 {
        return None;
    }
    let candidate = PathBuf::from(path);
    if candidate
        .extension()
        .and_then(|ext| ext.to_str())
        .is_none_or(|ext| !ext.eq_ignore_ascii_case("jar"))
    {
        return None;
    }
    let metadata = std::fs::metadata(&candidate).ok()?;
    if !metadata.is_file() || metadata.len() == 0 || metadata.len() > 256 * 1024 * 1024 {
        return None;
    }
    Some(candidate)
}

/// The jar of the mod that goes into the game, when the loader will take it.
///
/// The loader refuses a mod whose requirement the version of the game does
/// not meet, and the launcher has to know that before the game starts: a
/// mod that is put in place and then refused would still be counted as a
/// run of "the game with the mod", and the measurement would say that the
/// optimisation was in the game when it was not.
///
/// `None` when there is nothing to install: the jar is not on the disk,
/// or the loader would not take it in this version of the game.
fn mod_jar_to_install<'a>(source: &'a Path, version_id: &str) -> Option<&'a Path> {
    match fit_of_mod(source, version_id) {
        ModFit::Fits => Some(source),
        ModFit::Refused => {
            tracing::warn!(
                "the loader will not take the mod of the launcher in the version {version_id}: it is left out of the game"
            );
            None
        }
        ModFit::Missing => {
            tracing::warn!(
                "cannot install the jar of the mod: it is not at `{}`",
                source.display()
            );
            None
        }
    }
}

/// The agent to attach to the game, when the settings ask for it.
fn agent_for(
    paths: &AppPaths,
    config: &LauncherConfig,
    version_id: &str,
) -> Option<crate::commands::agent::Agent> {
    if !config.jvm.enable_agent {
        return None;
    }

    crate::commands::agent::prepare(paths, version_id)
}

/// The runtime a version needs.
///
/// The component is the name the runtime is stored under, and the major
/// version alone does not give it: `java-runtime-21` is not a directory
/// anybody writes, `java-runtime-delta` is. The document of the version
/// carries the right name, so it is used whenever it is known.
fn runtime_for(meta: &ml_core::VersionMeta) -> JavaRuntime {
    let fallback = JavaRuntime::fallback_for(&meta.id);
    JavaRuntime {
        component: meta
            .java_component
            .clone()
            .filter(|component| !component.is_empty())
            .unwrap_or(fallback.component),
        major_version: meta.java_major.unwrap_or(fallback.major_version),
    }
}

/// Find the Java runtime the version needs.
fn find_java(
    paths: &AppPaths,
    meta: &ml_core::VersionMeta,
    explicit: Option<&str>,
) -> IpcResult<JavaInstallation> {
    let runtime = runtime_for(meta);

    let explicit = explicit.map(PathBuf::from);

    ml_launch::jvm::find_runtime(paths, &runtime, explicit.as_deref()).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Launch,
            "cannot find a java runtime",
            error.to_string(),
        )
    })
}

/// Build the session of the launch.
fn build_session(
    paths: &AppPaths,
    account: &Account,
    meta: &ml_core::VersionMeta,
    options: &LaunchOptions,
) -> IpcResult<Session> {
    let game_directory = match &options.instance_id {
        Some(id) => paths.instance_dir(id),
        None => paths.instance_dir("default"),
    };

    // The address is validated where it enters the launcher, so that a
    // typo is an error of the screen and not an argument of the game.
    let quick_play_multiplayer = options
        .quick_play_multiplayer
        .as_deref()
        .map(ml_minecraft::server_list_ping::ServerAddress::parse)
        .transpose()?
        .map(|address| address.canonical());

    Ok(Session {
        player_name: account.username.clone(),
        uuid: account.uuid.clone(),
        uuid_prefix: account.uuid_prefix.clone(),
        user_type: account.kind.user_type().to_string(),
        access_token: String::new(),
        version_name: meta.id.clone(),
        version_type: meta.kind.as_manifest_str().to_string(),
        game_directory,
        assets_root: paths.assets_dir.clone(),
        // The versions before 1.7 read a plain tree of assets instead of
        // the store. The tree of the versions from 1.6.4 to 1.7.2 is the
        // directory the game is given as `--assetsDir`, and the tree of
        // the older ones is `~/.minecraft/resources`.
        assets_tree: meta
            .asset_index_id
            .as_deref()
            .and_then(|id| ml_minecraft::plain_tree_root(paths, id)),
        assets_index_name: meta.asset_index_id.clone().unwrap_or_default(),
        library_directory: library_directory(paths),
        natives_directory: paths.version_dir(&meta.id).join("natives"),
        launcher_name: "MinLauncher".to_string(),
        launcher_version: ml_core::VERSION.to_string(),
        resolution_width: options.width,
        resolution_height: options.height,
        quick_play_multiplayer,
        ..Session::default()
    })
}

/// The directory the libraries live in.
fn library_directory(paths: &AppPaths) -> PathBuf {
    paths.libraries_dir.clone()
}

/// The features the launcher can turn on for the rules of the version.
///
/// Mojang puts `--width` and `--height` behind the `has_custom_resolution`
/// feature, so a resolution the player asked for is dropped from the
/// command line unless the feature is on.
fn features_for(request: &LaunchRequest) -> FeatureSet {
    let sized =
        request.session.resolution_width.is_some() && request.session.resolution_height.is_some();
    let mut features = Vec::new();
    if sized {
        features.push("has_custom_resolution");
    }
    if request.session.quick_play_multiplayer.is_some() {
        features.push("has_quick_plays_support");
        features.push("is_quick_play_multiplayer");
    }
    if request.session.quick_play_singleplayer.is_some() {
        features.push("has_quick_plays_support");
        features.push("is_quick_play_singleplayer");
    }
    FeatureSet::of(features)
}

/// The extra JVM arguments the settings of the launcher ask for.
#[cfg(test)]
fn extra_jvm_args(state: &SharedState) -> Vec<String> {
    state.storage().load_settings().map_or_else(
        |_| Vec::new(),
        |config| {
            extra_jvm_args_from(
                &config,
                "26.3",
                Some("AMD Ryzen 5 PRO 4650G with Radeon Graphics"),
                Some("java-runtime-epsilon"),
                25,
            )
        },
    )
}

/// The extra JVM arguments of one settings value.
fn extra_jvm_args_from(
    config: &LauncherConfig,
    game_version: &str,
    cpu_model: Option<&str>,
    java_component: Option<&str>,
    java_major: u32,
) -> Vec<String> {
    let mut args = Vec::new();

    if !config.jvm.max_heap.is_empty() {
        args.push(format!("-Xmx{}", config.jvm.max_heap));
    }
    if !config.jvm.min_heap.is_empty() {
        args.push(format!("-Xms{}", config.jvm.min_heap));
    }
    // The player may name a collector in the free-text field, and the
    // dropdown may name another one. The virtual machine refuses to
    // start when two different collectors are named at once ("Multiple
    // garbage collectors selected"), so the choice written out by hand
    // replaces the one of the dropdown — the same rule that lets the
    // choice of the player replace the one of the version of the game
    // (see `build_command`).
    let player_names_a_collector = config
        .jvm
        .extra_args
        .iter()
        .any(|argument| ml_core::config::is_collector_flag(argument));
    if !player_names_a_collector {
        args.extend(config.jvm.collector_flag());
    }

    // The profile of the flags comes after the arguments of the version
    // and before the arguments of the player: the last of a pair
    // `+Flag` / `-Flag` is the one the virtual machine obeys, so a flag
    // of the version can be switched off without deleting it, and a
    // player who writes the flag out by hand still gets what they
    // asked for.
    args.extend(ml_core::jvmflags::adjustment_for_hardware(
        config.jvm.flags_profile,
        game_version,
        std::env::consts::OS,
        cpu_model,
        java_component,
        java_major,
    ));
    // The free-text field reaches the JVM command line. A compromised
    // frontend could write `-javaagent:Evil.jar` or `-XX:OnError=...`
    // here and get code execution inside the game JVM, so only safe
    // flags are honoured — the rest is dropped and logged, never started.
    for argument in &config.jvm.extra_args {
        if ml_core::is_safe_extra_jvm_arg(argument) {
            args.push(argument.clone());
        } else {
            tracing::warn!("an unsafe JVM argument was not passed to the game: {argument}");
        }
    }

    // The log says what was asked of the virtual machine, so that a
    // measurement of the flags can be checked against what the launcher
    // really did. The arguments of the virtual machine hold no secret:
    // the token of the player is in the arguments of the game.
    tracing::info!(
        "the profile of the flags of the virtual machine is {}; the extra arguments are {:?}",
        config.jvm.flags_profile.as_str(),
        args
    );

    args
}

/// Apply bounded per-instance heap and safe JVM flag overrides.
fn apply_instance_jvm_settings(
    args: &mut Vec<String>,
    settings: &InstanceJvmSettings,
) -> IpcResult<()> {
    for (prefix, value) in [("-Xmx", &settings.max_heap), ("-Xms", &settings.min_heap)] {
        if value.is_empty() {
            continue;
        }
        if !valid_heap_size(value) {
            return Err(IpcError::invalid(
                "instance heap size must be a positive number with an optional K, M, or G suffix",
            ));
        }
        let argument = format!("{prefix}{value}");
        if !ml_core::is_safe_extra_jvm_arg(&argument) {
            return Err(IpcError::invalid("instance heap setting is invalid"));
        }
        args.retain(|existing| !existing.starts_with(prefix));
        args.push(argument);
    }
    if settings.extra_args.len() > 64 {
        return Err(IpcError::invalid("instance has too many JVM arguments"));
    }
    for argument in &settings.extra_args {
        if !ml_core::is_safe_extra_jvm_arg(argument) {
            return Err(IpcError::invalid(
                "instance contains an unsafe JVM argument",
            ));
        }
        args.push(argument.clone());
    }
    Ok(())
}

fn apply_heap_recommendation(
    args: &mut Vec<String>,
    global_heap: &str,
    instance_heap: &str,
    recommendation: Option<&ml_bench::minboost::HeapRecommendation>,
) -> bool {
    if !global_heap.is_empty()
        || !instance_heap.is_empty()
        || args.iter().any(|argument| argument.starts_with("-Xmx"))
    {
        return false;
    }
    let Some(recommendation) = recommendation else {
        return false;
    };
    args.push(format!("-Xmx{}M", recommendation.heap_limit_mib));
    true
}

fn valid_heap_size(value: &str) -> bool {
    let digits = value
        .strip_suffix(['K', 'M', 'G', 'k', 'm', 'g'])
        .unwrap_or(value);
    !digits.is_empty()
        && digits.len() <= 6
        && digits.bytes().all(|byte| byte.is_ascii_digit())
        && digits.parse::<u32>().is_ok_and(|number| number > 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn benchmark_profile_override_is_limited_to_benchmark_launches() {
        assert_eq!(
            resolve_benchmark_flags_profile(
                ml_core::FlagsProfile::Default,
                Some(ml_core::FlagsProfile::Measured),
                false,
                true,
            )
            .unwrap_err()
            .message,
            "a JVM profile override is only valid for a benchmark launch"
        );
    }

    #[test]
    fn measured_benchmark_profile_requires_the_supported_hardware_and_runtime() {
        assert_eq!(
            resolve_benchmark_flags_profile(
                ml_core::FlagsProfile::Default,
                Some(ml_core::FlagsProfile::Measured),
                true,
                false,
            )
            .unwrap_err()
            .message,
            "the measured JVM profile is unavailable for this Minecraft, Java runtime, or PC"
        );
    }

    #[test]
    fn a_benchmark_override_does_not_change_the_global_profile_choice() {
        assert_eq!(
            resolve_benchmark_flags_profile(
                ml_core::FlagsProfile::Auto,
                Some(ml_core::FlagsProfile::Default),
                true,
                true,
            )
            .unwrap(),
            ml_core::FlagsProfile::Default
        );
    }

    fn heap_recommendation(limit_mib: u32) -> ml_bench::minboost::HeapRecommendation {
        ml_bench::minboost::HeapRecommendation {
            heap_limit_mib: limit_mib,
            median_average_fps: 60.0,
            median_one_percent_low_fps: 45.0,
            runs_for_candidate: 3,
            candidates_compared: 2,
        }
    }

    #[test]
    fn automatic_heap_uses_a_measured_recommendation_only_without_user_overrides() {
        let recommendation = heap_recommendation(4096);
        let mut args = vec!["-Dexample=true".into()];
        assert!(apply_heap_recommendation(
            &mut args,
            "",
            "",
            Some(&recommendation),
        ));
        assert_eq!(args, vec!["-Dexample=true", "-Xmx4096M"]);

        let before = args.clone();
        assert!(!apply_heap_recommendation(
            &mut args,
            "6G",
            "",
            Some(&recommendation),
        ));
        assert!(!apply_heap_recommendation(
            &mut args,
            "",
            "3G",
            Some(&recommendation),
        ));
        assert!(!apply_heap_recommendation(&mut args, "", "", None));
        assert_eq!(args, before);

        let mut explicit_argument = vec!["-Xmx2G".into()];
        assert!(!apply_heap_recommendation(
            &mut explicit_argument,
            "",
            "",
            Some(&recommendation),
        ));
        assert_eq!(explicit_argument, vec!["-Xmx2G"]);
    }
    use std::io::Write;

    use ml_core::{OsArch, OsName, Platform};
    use ml_minecraft::library::ResolvedLibrary;

    #[test]
    fn an_expired_minecraft_token_requires_a_new_sign_in() {
        assert!(minecraft_token_needs_sign_in(Some(99), 100));
        assert!(minecraft_token_needs_sign_in(Some(220), 100));
        assert!(!minecraft_token_needs_sign_in(Some(221), 100));
        assert!(minecraft_token_needs_sign_in(None, 100));
        assert!(minecraft_token_needs_sign_in(None, i64::MAX));
    }

    #[test]
    fn instance_heap_overrides_replace_global_limits_and_reject_unsafe_values() {
        let mut args = vec!["-Xmx2G".to_string(), "-Xms1G".to_string()];
        apply_instance_jvm_settings(
            &mut args,
            &InstanceJvmSettings {
                max_heap: "6G".into(),
                min_heap: String::new(),
                extra_args: vec!["-XX:+UseG1GC".into()],
            },
        )
        .unwrap();
        assert!(!args.contains(&"-Xmx2G".to_string()));
        assert!(args.contains(&"-Xmx6G".to_string()));
        assert!(args.contains(&"-Xms1G".to_string()));

        let result = apply_instance_jvm_settings(
            &mut args,
            &InstanceJvmSettings {
                max_heap: String::new(),
                min_heap: String::new(),
                extra_args: vec!["-XX:OnError=calc.exe".into()],
            },
        );
        assert!(result.is_err());
    }

    fn library(name: &str) -> ResolvedLibrary {
        ResolvedLibrary {
            name: format!("org.lwjgl:{name}:3.4.3"),
            coordinate: ml_minecraft::library::Coordinate {
                group: "org.lwjgl".into(),
                artifact: name.into(),
                version: "3.4.3".into(),
                classifier: String::new(),
                extension: "jar".into(),
            },
            is_native: false,
            artifact: None,
            natives: Vec::new(),
            rules_json: None,
        }
    }

    #[test]
    fn the_extra_arguments_follow_the_settings() {
        let dir = tempfile::tempdir().unwrap();
        let paths = AppPaths::new(dir.path().join("data"), dir.path().join("cache"));
        let platform = Platform::new(OsName::Windows, OsArch::X86_64);
        let state = std::sync::Arc::new(crate::state::AppState::new(paths, platform).unwrap());

        let mut config = state.storage().load_settings().unwrap();
        config.jvm.max_heap = "4G".into();
        config.jvm.min_heap = "1G".into();
        config.jvm.garbage_collector = "Z".into();
        config.jvm.extra_args = vec!["-XX:+UseStringDeduplication".into()];
        state.storage().save_settings(&config).unwrap();

        let args = extra_jvm_args(&state);
        assert!(args.contains(&"-Xmx4G".to_string()), "{args:?}");
        assert!(args.contains(&"-Xms1G".to_string()), "{args:?}");
        assert!(args.contains(&"-XX:+UseZGC".to_string()), "{args:?}");
        assert!(
            args.contains(&"-XX:+UseStringDeduplication".to_string()),
            "{args:?}"
        );
    }

    #[test]
    fn a_fresh_installation_leaves_the_collector_to_the_version() {
        // The version of the game knows the platform it runs on, and the
        // launcher does not. A collector of its own here would either
        // fight the version — the JVM refuses to start when two
        // collectors are named at once — or be a flag the JVM does not
        // know: `UseG1` is gone since Java 25.
        let dir = tempfile::tempdir().unwrap();
        let paths = AppPaths::new(dir.path().join("data"), dir.path().join("cache"));
        let platform = Platform::new(OsName::Windows, OsArch::X86_64);
        let state = std::sync::Arc::new(crate::state::AppState::new(paths, platform).unwrap());

        let mut config = state.storage().load_settings().unwrap();
        config.optimization.profile = ml_core::GamePerformanceProfile::Original;
        config.jvm.flags_profile = ml_core::FlagsProfile::Default;
        state.storage().save_settings(&config).unwrap();

        let args = extra_jvm_args(&state);
        assert!(args.is_empty(), "{args:?}");
        assert!(!args.iter().any(|arg| arg.starts_with("-Xmx")), "{args:?}");
        assert!(!args.iter().any(|arg| arg.starts_with("-Xms")), "{args:?}");
    }

    #[test]
    fn max_fps_does_not_assume_a_fixed_heap_size() {
        let dir = tempfile::tempdir().unwrap();
        let paths = AppPaths::new(dir.path().join("data"), dir.path().join("cache"));
        let platform = Platform::new(OsName::Windows, OsArch::X86_64);
        let state = std::sync::Arc::new(crate::state::AppState::new(paths, platform).unwrap());

        let mut config = state.storage().load_settings().unwrap();
        config.optimization.profile = ml_core::GamePerformanceProfile::MaxFps;
        config.jvm.max_heap.clear();
        state.storage().save_settings(&config).unwrap();

        let args = extra_jvm_args(&state);
        assert!(!args.iter().any(|argument| argument.starts_with("-Xmx")));
    }

    #[test]
    fn an_empty_collector_is_left_to_the_runtime() {
        let dir = tempfile::tempdir().unwrap();
        let paths = AppPaths::new(dir.path().join("data"), dir.path().join("cache"));
        let platform = Platform::new(OsName::Windows, OsArch::X86_64);
        let state = std::sync::Arc::new(crate::state::AppState::new(paths, platform).unwrap());

        let mut config = state.storage().load_settings().unwrap();
        config.optimization.profile = ml_core::GamePerformanceProfile::Original;
        config.jvm.flags_profile = ml_core::FlagsProfile::Default;
        config.jvm.garbage_collector = String::new();
        state.storage().save_settings(&config).unwrap();

        let args = extra_jvm_args(&state);
        assert!(args.is_empty(), "{args:?}");
    }

    #[test]
    fn the_profile_of_the_flags_follows_the_settings() {
        let dir = tempfile::tempdir().unwrap();
        let paths = AppPaths::new(dir.path().join("data"), dir.path().join("cache"));
        let platform = Platform::new(OsName::Windows, OsArch::X86_64);
        let state = std::sync::Arc::new(crate::state::AppState::new(paths, platform).unwrap());

        // The profile of the version adds nothing: the version's own
        // flags are already in the command.
        let mut config = state.storage().load_settings().unwrap();
        config.optimization.profile = ml_core::GamePerformanceProfile::Original;
        config.jvm.flags_profile = ml_core::FlagsProfile::Default;
        state.storage().save_settings(&config).unwrap();

        let args = extra_jvm_args(&state);
        assert!(
            !args.iter().any(|arg| arg.contains("AlwaysPreTouch")),
            "{args:?}"
        );

        // The measured profile switches the flag off — by appending, so
        // that the argument of the version stays where it is.
        config.jvm.flags_profile = ml_core::FlagsProfile::Measured;
        state.storage().save_settings(&config).unwrap();

        let args = extra_jvm_args(&state);
        assert_eq!(args, vec!["-XX:-AlwaysPreTouch".to_string()], "{args:?}");

        let args = extra_jvm_args_from(
            &config,
            "26.3",
            Some("AMD Ryzen 7 5800X"),
            Some("java-runtime-epsilon"),
            25,
        );
        assert!(
            args.is_empty(),
            "unmeasured hardware must keep manifest flags"
        );
    }

    #[test]
    fn the_arguments_of_the_player_come_after_the_profile() {
        let dir = tempfile::tempdir().unwrap();
        let paths = AppPaths::new(dir.path().join("data"), dir.path().join("cache"));
        let platform = Platform::new(OsName::Windows, OsArch::X86_64);
        let state = std::sync::Arc::new(crate::state::AppState::new(paths, platform).unwrap());

        let mut config = state.storage().load_settings().unwrap();
        config.optimization.profile = ml_core::GamePerformanceProfile::Original;
        config.jvm.flags_profile = ml_core::FlagsProfile::Measured;
        // The player writes the flag out by hand, against the profile.
        config.jvm.extra_args = vec!["-XX:+AlwaysPreTouch".to_string()];
        state.storage().save_settings(&config).unwrap();

        // The profile switches the flag off, and the player switches it
        // back on: the last of a pair `+Flag` / `-Flag` is the one the
        // virtual machine obeys, and the player is the one who has the
        // last word.
        let args = extra_jvm_args(&state);
        assert_eq!(
            args,
            vec![
                "-XX:-AlwaysPreTouch".to_string(),
                "-XX:+AlwaysPreTouch".to_string()
            ],
            "{args:?}"
        );
    }

    #[test]
    fn two_collectors_are_never_sent_to_the_virtual_machine() {
        let dir = tempfile::tempdir().unwrap();
        let paths = AppPaths::new(dir.path().join("data"), dir.path().join("cache"));
        let platform = Platform::new(OsName::Windows, OsArch::X86_64);
        let state = std::sync::Arc::new(crate::state::AppState::new(paths, platform).unwrap());

        let mut config = state.storage().load_settings().unwrap();
        // The dropdown names one collector and the free-text field
        // another. The virtual machine refuses to start when two
        // different collectors are named at once.
        config.jvm.garbage_collector = "G1".to_string();
        config.jvm.extra_args = vec!["-XX:+UseZGC".to_string()];
        state.storage().save_settings(&config).unwrap();

        let args = extra_jvm_args(&state);
        let collectors: Vec<&String> = args
            .iter()
            .filter(|arg| ml_core::config::is_collector_flag(arg))
            .collect();
        assert_eq!(collectors, vec!["-XX:+UseZGC"], "{args:?}");
    }

    #[test]
    fn hostile_extra_arguments_never_reach_the_command_line() {
        // Even if hostile flags were persisted (hand-edited settings
        // file), the launch must drop them instead of starting them.
        let dir = tempfile::tempdir().unwrap();
        let paths = AppPaths::new(dir.path().join("data"), dir.path().join("cache"));
        let platform = Platform::new(OsName::Windows, OsArch::X86_64);
        let state = std::sync::Arc::new(crate::state::AppState::new(paths, platform).unwrap());

        let mut config = state.storage().load_settings().unwrap();
        config.jvm.extra_args = vec![
            "-javaagent:/tmp/evil.jar".to_string(),
            "-XX:OnOutOfMemoryError=calc.exe".to_string(),
            "-Xmx4G".to_string(),
        ];
        state.storage().save_settings(&config).unwrap();

        let args = extra_jvm_args(&state);
        assert!(
            !args.iter().any(|arg| arg.contains("javaagent")),
            "{args:?}"
        );
        assert!(
            !args.iter().any(|arg| arg.contains("OnOutOfMemoryError")),
            "{args:?}"
        );
        assert!(args.contains(&"-Xmx4G".to_string()), "{args:?}");
    }

    #[test]
    fn the_rules_of_the_restart_follow_the_settings() {
        let dir = tempfile::tempdir().unwrap();
        let paths = AppPaths::new(dir.path().join("data"), dir.path().join("cache"));
        let platform = Platform::new(OsName::Windows, OsArch::X86_64);
        let state = std::sync::Arc::new(crate::state::AppState::new(paths, platform).unwrap());

        let mut config = state.storage().load_settings().unwrap();
        config.restart.enabled = false;
        config.restart.max_restarts = 7;
        config.restart.backoff_ms = 1500;
        config.restart.window_ms = 60_000;
        state.storage().save_settings(&config).unwrap();

        let policy = restart_policy(&state);
        assert!(!policy.enabled, "the restart is switched off");
        assert_eq!(policy.max_restarts, 7);
        assert_eq!(policy.backoff, std::time::Duration::from_millis(1500));
        assert_eq!(policy.window, std::time::Duration::from_secs(60));
    }

    #[test]
    fn the_classpath_of_a_request_is_built_from_the_coordinates() {
        // The path of a library is derived from its coordinate, so the
        // launcher and the download engine always agree on it.
        let request = LaunchRequest {
            version: ml_minecraft::version::VersionJson::parse(
                br#"{"id":"26.3","type":"release","mainClass":"Main"}"#,
            )
            .unwrap(),
            libraries: vec![library("lwjgl")],
            java: JavaInstallation {
                executable: PathBuf::from("java"),
                windowless_executable: None,
                major_version: 25,
                version: "25.0.1".into(),
                origin: ml_launch::jvm::JavaOrigin::System,
            },
            session: Session::default(),
            client_jar: PathBuf::from("C:/v/client.jar"),
            library_directory: PathBuf::from("C:/cache/libraries"),
            extra_jvm_args: Vec::new(),
            agent_jar: None,
            agent_report: None,
            loader: None,
            mod_jars: Vec::new(),
        };

        // The library has no artifact, so it does not go on the
        // classpath — but the entry point does not panic either.
        assert_eq!(request.classpath_entries().len(), 0);
    }

    #[test]
    fn the_runtime_keeps_the_name_of_its_component() {
        // `java-runtime-25` is not a directory anybody writes: the
        // runtime of Java 25 is `java-runtime-epsilon`. A component made
        // up from the major version never matches what was downloaded.
        let mut meta = ml_core::VersionMeta {
            id: "26.3".into(),
            kind: ml_core::VersionKind::Release,
            release_time: None,
            java_component: Some("java-runtime-epsilon".into()),
            java_major: Some(25),
            main_class: None,
            asset_index_id: None,
            asset_index_sha1: None,
            asset_index_size: None,
            client_sha1: None,
            client_size: None,
            json_sha1: None,
        };

        assert_eq!(runtime_for(&meta).component, "java-runtime-epsilon");
        assert_eq!(runtime_for(&meta).major_version, 25);

        // A version whose document was not read falls back to the table.
        meta.java_component = None;
        meta.java_major = None;
        assert_eq!(runtime_for(&meta).component, "java-runtime-epsilon");
        assert_eq!(runtime_for(&meta).major_version, 25);
    }

    #[test]
    fn a_resolution_is_only_announced_when_it_is_complete() {
        let mut request = LaunchRequest {
            version: ml_minecraft::version::VersionJson::parse(
                br#"{"id":"26.3","type":"release","mainClass":"Main"}"#,
            )
            .unwrap(),
            libraries: Vec::new(),
            java: JavaInstallation {
                executable: PathBuf::from("java"),
                windowless_executable: None,
                major_version: 25,
                version: "25.0.1".into(),
                origin: ml_launch::jvm::JavaOrigin::System,
            },
            session: Session::default(),
            client_jar: PathBuf::from("C:/v/client.jar"),
            library_directory: PathBuf::from("C:/cache/libraries"),
            extra_jvm_args: Vec::new(),
            agent_jar: None,
            agent_report: None,
            loader: None,
            mod_jars: Vec::new(),
        };

        assert!(!features_for(&request).is_enabled("has_custom_resolution"));

        request.session.resolution_width = Some(1920);
        assert!(!features_for(&request).is_enabled("has_custom_resolution"));

        request.session.resolution_height = Some(1080);
        assert!(features_for(&request).is_enabled("has_custom_resolution"));
    }

    #[test]
    fn the_library_directory_follows_the_chosen_root() {
        let paths = AppPaths::new("C:/data", "C:/cache")
            .rebase_install_root(Some(Path::new("E:/MinLauncher")));
        assert_eq!(
            library_directory(&paths),
            PathBuf::from("E:/MinLauncher/libraries")
        );
    }

    #[test]
    fn the_scenario_of_a_run_says_what_was_in_the_game() {
        // The whole point of the scenario: a run without the mod and a
        // run with it are two different measurements, and they have to
        // stand side by side instead of overwriting each other.
        let dir = tempfile::tempdir().unwrap();
        let paths = AppPaths::new(dir.path().join("data"), dir.path().join("cache"));
        let platform = Platform::new(OsName::Windows, OsArch::X86_64);
        let state = std::sync::Arc::new(crate::state::AppState::new(paths, platform).unwrap());

        // Without the mod in the game.
        assert_eq!(scenario_of_run(&state, false), "in_game/off");

        // With the mod, under the preset of the settings.
        let mut config = state.storage().load_settings().unwrap();
        config.mods.preset = "fast".into();
        config.optimization.profile = ml_core::GamePerformanceProfile::Original;
        state.storage().save_settings(&config).unwrap();

        assert_eq!(scenario_of_run(&state, true), "in_game/fast");

        config.optimization.profile = ml_core::GamePerformanceProfile::MaxFps;
        state.storage().save_settings(&config).unwrap();
        assert_eq!(scenario_of_run(&state, true), "in_game/max_fps");
    }

    #[test]
    fn game_measurements_accumulate_across_launches() {
        let dir = tempfile::tempdir().unwrap();
        let paths = AppPaths::new(dir.path().join("data"), dir.path().join("cache"));
        let platform = Platform::new(OsName::Windows, OsArch::X86_64);
        let state = std::sync::Arc::new(crate::state::AppState::new(paths, platform).unwrap());
        let report_path = dir.path().join("agent-report.json");
        let scenario = "in_game/max_fps";

        let mut report = ml_launch::agent::AgentReport {
            agent_started_at_nanos: 1,
            uptime_nanos: 1_000_000_000,
            first_frame_after_jvm_ms: Some(123.5),
            frames: 120,
            average_fps: 120.0,
            average_frametime_ms: 8.3,
            p99_frametime_ms: 10.0,
            p95_frametime_ms: 9.0,
            p50_frametime_ms: 8.0,
            one_percent_low_ms: 10.0,
            heap_used_mib: 1024.0,
            frames_counted: true,
            benchmark_window: None,
            notes: Vec::new(),
            failures: Vec::new(),
        };

        std::fs::write(&report_path, serde_json::to_vec(&report).unwrap()).unwrap();
        store_agent_report(&state, &report_path, scenario);

        report.average_fps = 130.0;
        report.one_percent_low_ms = 9.0;
        std::fs::write(&report_path, serde_json::to_vec(&report).unwrap()).unwrap();
        store_agent_report(&state, &report_path, scenario);

        let fps = state
            .storage()
            .benchmarks()
            .latest("in_game_fps", scenario)
            .unwrap()
            .unwrap();
        assert_eq!(fps.samples, 2);
        assert!((fps.p50 - 120.0).abs() < 1e-6);
        assert!(
            fps.meta_json
                .as_deref()
                .is_some_and(|metadata| metadata.contains("game_performance_profile"))
        );
        let samples = ml_bench::samples::of_scenario(&state.paths(), scenario);
        assert_eq!(
            samples.samples["first_frame_after_jvm_ms"],
            vec![123.5, 123.5]
        );
    }

    #[test]
    fn a_mod_the_loader_would_refuse_is_not_installed() {
        let dir = tempfile::tempdir().unwrap();
        let jar = dir.path().join("mod.jar");
        jar_with_manifest(&jar, r#"{"depends":{"minecraft":"~1.21.4"}}"#);

        // The mod is built for another version of the game: the loader
        // would refuse it, so it must not go into the game — otherwise the
        // run would be counted as a run of the game with the mod.
        assert!(mod_jar_to_install(&jar, "26.3").is_none());

        // The version the mod is built for takes it.
        assert!(mod_jar_to_install(&jar, "1.21.4").is_some());

        // A jar that is not a mod at all is not a mod either.
        let not_a_mod = dir.path().join("not-a-mod.jar");
        std::fs::write(&not_a_mod, b"not a zip file").unwrap();
        assert!(mod_jar_to_install(&not_a_mod, "1.21.4").is_none());

        // A mod that is not on the disk is not installed either.
        assert!(mod_jar_to_install(&dir.path().join("missing.jar"), "1.21.4").is_none());
    }

    #[test]
    fn older_running_game_events_deserialize_without_instance_metadata() {
        let game: RunningGame = serde_json::from_str(
            r#"{"pid":7,"version_id":"1.21.1","command":"java","started_at":42}"#,
        )
        .unwrap();

        assert_eq!(game.instance_id, None);
        assert_eq!(game.instance_name, None);
        assert_eq!(game.version_id, "1.21.1");
    }

    /// A jar with the manifest of a mod in it.
    fn jar_with_manifest(path: &Path, manifest: &str) {
        let file = std::fs::File::create(path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let options: zip::write::FileOptions<'_, '_, ()> =
            zip::write::FileOptions::default().compression_method(zip::CompressionMethod::Stored);
        writer.start_file("fabric.mod.json", options).unwrap();
        writer.write_all(manifest.as_bytes()).unwrap();
        writer.finish().unwrap();
    }
}
