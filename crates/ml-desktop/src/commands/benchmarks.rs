//! The commands about the measurements.
//!
//! The results of the benchmark harness are stored in the same database
//! the UI reads, so the tab "Performance" shows what was measured
//! rather than a number that somebody typed in.

use ml_bench::SampleFile;
use ml_bench::metric::{Metric, Verdict};
use ml_storage::{BenchmarkCampaign, BenchmarkRecord, BenchmarkRun};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::State;

use crate::error::{ErrorCode, IpcError, IpcResult};
use crate::state::SharedState;

/// One stored measurement.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BenchmarkView {
    /// The suite the measurement belongs to.
    pub suite: String,
    /// The name of the metric.
    pub metric: String,
    /// The scenario the metric was measured in.
    pub scenario: String,
    /// How many samples the series contains.
    pub samples: i64,
    /// The median.
    pub p50: f64,
    /// The 95th percentile.
    pub p95: f64,
    /// The 99th percentile.
    pub p99: f64,
    /// The arithmetic mean.
    pub mean: f64,
    /// The standard deviation.
    pub stddev: f64,
    /// The unit of the measurement.
    pub unit: String,
    /// When the measurement was recorded.
    pub created_at: String,
}

impl From<&BenchmarkRecord> for BenchmarkView {
    fn from(record: &BenchmarkRecord) -> Self {
        Self {
            suite: record.suite.clone(),
            metric: record.metric.clone(),
            scenario: record.scenario.clone(),
            samples: record.samples,
            p50: record.p50,
            p95: record.p95,
            p99: record.p99,
            mean: record.mean,
            stddev: record.stddev,
            unit: record.unit.clone(),
            created_at: record.created_at.clone(),
        }
    }
}

/// The stored measurements, newest first.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BenchmarkList {
    /// The measurements.
    pub records: Vec<BenchmarkView>,
}

/// Progress and measurements of an interactive benchmark.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BenchmarkStatus {
    /// UUID of the launch being measured.
    pub run_id: String,
    /// `starting`, `waiting`, `warmup`, `measuring`, `complete`, `cancelled`, or `failed`.
    pub phase: String,
    /// Remaining warm-up time in milliseconds.
    pub warmup_remaining_ms: f64,
    /// Elapsed measurement time in milliseconds.
    pub measurement_elapsed_ms: f64,
    /// Fixed measurement duration in milliseconds.
    pub duration_ms: f64,
    /// Frames counted in the measurement window so far.
    pub frames: u64,
    /// Average FPS when the agent has published a report.
    pub average_fps: Option<f64>,
    /// 1% low FPS when the agent has published a report.
    pub one_percent_low_fps: Option<f64>,
    /// True after the completed result has been saved locally.
    pub saved: bool,
    /// Error or next step for the player, when one is needed.
    pub message: Option<String>,
}

/// Settings captured before the player starts the timed window.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct InteractiveRunContext {
    instance_id: Option<String>,
    campaign_id: Option<String>,
    campaign_run_index: Option<u32>,
    campaign_scene: Option<String>,
    game_directory: PathBuf,
    game_version: String,
    loader: String,
    java_version: String,
    java_origin: String,
    resolution_width: u32,
    resolution_height: u32,
    graphics_profile: String,
    jvm_args_fingerprint: String,
    flags_profile: String,
    comparison_jvm_args_fingerprint: String,
    heap_limit_mib: Option<u32>,
    mods_fingerprint: String,
    options_fingerprint: String,
    hardware_json: String,
}

/// Prepare private context for a run before the game process is spawned.
#[allow(clippy::too_many_lines)] // One run is prepared in one place so the recorded context cannot drift.
pub fn prepare_interactive_run(
    paths: &ml_core::AppPaths,
    run_id: &str,
    request: &ml_launch::command::LaunchRequest,
    instance: Option<&ml_storage::Instance>,
    graphics_profile: &str,
    campaign: Option<&BenchmarkCampaign>,
    campaign_run_index: Option<u32>,
) -> IpcResult<()> {
    let directory = run_directory(paths, run_id)?;
    std::fs::create_dir_all(&directory).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Storage,
            "cannot prepare the benchmark run",
            error.to_string(),
        )
    })?;
    let resolution_width = request.session.resolution_width.ok_or_else(|| {
        IpcError::invalid("choose a fixed window width before starting a benchmark")
    })?;
    let resolution_height = request.session.resolution_height.ok_or_else(|| {
        IpcError::invalid("choose a fixed window height before starting a benchmark")
    })?;
    let cpu_threads = std::thread::available_parallelism().map_or(0, std::num::NonZeroUsize::get);
    let (total_memory_mib, available_memory_mib) = system_memory_mib()
        .map_or((None, None), |(total, available)| {
            (Some(total), Some(available))
        });
    let cpu_model = processor_model();
    let gpu_adapters = super::minboost::gpu_adapters_for_benchmark();
    #[cfg(windows)]
    if gpu_adapters.is_none() {
        tracing::warn!("GPU identity is not ready for benchmark {run_id}");
    }
    let hardware_json = serde_json::to_string(&serde_json::json!({
        "os": std::env::consts::OS,
        "architecture": std::env::consts::ARCH,
        "cpu_threads": cpu_threads,
        "cpu_model": cpu_model,
        "total_memory_mib": total_memory_mib,
        "available_memory_mib": available_memory_mib,
        "gpu_adapters": gpu_adapters,
    }))
    .map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Storage,
            "cannot describe this PC",
            error.to_string(),
        )
    })?;
    let comparable_jvm_args = comparable_jvm_args(&request.extra_jvm_args);
    let jvm_args = serde_json::to_vec(&comparable_jvm_args).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Storage,
            "cannot fingerprint the Java settings",
            error.to_string(),
        )
    })?;
    let effective_flags_profile = if request
        .extra_jvm_args
        .iter()
        .any(|arg| arg == "-XX:-AlwaysPreTouch")
    {
        "measured"
    } else {
        "default"
    };
    let comparable_profile_args: Vec<_> = request
        .extra_jvm_args
        .iter()
        .map(String::as_str)
        .filter(|argument| {
            *argument != "-XX:-AlwaysPreTouch"
                && !argument.starts_with("-Dminlaucher.agent.benchmark.control=")
        })
        .collect();
    let comparison_jvm_args = serde_json::to_vec(&comparable_profile_args).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Storage,
            "cannot fingerprint comparable Java settings",
            error.to_string(),
        )
    })?;

    let mods_fingerprint = fingerprint_mods(&request.session.game_directory.join("mods"))
        .ok_or_else(|| {
            IpcError::invalid("cannot read the instance's mod files for this campaign")
        })?;
    let options_fingerprint = fingerprint_file(&request.session.game_directory.join("options.txt"))
        .ok_or_else(|| {
            IpcError::invalid("launch this instance once before starting a benchmark campaign")
        })?;
    if let Some(campaign) = campaign {
        let expected_profile = campaign
            .next_profile()
            .ok_or_else(|| IpcError::invalid("the benchmark campaign has no remaining runs"))?;
        let actual_profile = if effective_flags_profile == "measured" {
            "measured"
        } else {
            "default"
        };
        if campaign_run_index != Some(campaign.next_run_index)
            || instance.map(|value| value.id.as_str()) != Some(campaign.instance_id.as_str())
            || request.version.id != campaign.game_version
            || resolution_width != campaign.resolution_width
            || resolution_height != campaign.resolution_height
            || graphics_profile != campaign.graphics_profile
            || mods_fingerprint != campaign.mods_fingerprint
            || options_fingerprint != campaign.options_fingerprint
            || actual_profile != expected_profile
        {
            return Err(IpcError::invalid(
                "the instance settings changed; this run does not match the active campaign",
            ));
        }
    }

    let context = InteractiveRunContext {
        instance_id: instance.map(|value| value.id.clone()),
        campaign_id: campaign.map(|value| value.id.clone()),
        campaign_run_index,
        campaign_scene: campaign.map(|value| value.scene.clone()),
        game_directory: request.session.game_directory.clone(),
        game_version: request.version.id.clone(),
        loader: loader_family(&request.version.id),
        java_version: request.java.version.clone(),
        java_origin: request.java.origin.label().to_string(),
        resolution_width,
        resolution_height,
        graphics_profile: graphics_profile.to_string(),
        jvm_args_fingerprint: hex::encode(Sha256::digest(jvm_args)),
        flags_profile: effective_flags_profile.to_string(),
        comparison_jvm_args_fingerprint: hex::encode(Sha256::digest(comparison_jvm_args)),
        heap_limit_mib: heap_limit_mib(&request.extra_jvm_args),
        mods_fingerprint,
        options_fingerprint,
        hardware_json,
    };
    write_json_atomic(&directory.join("context.json"), &context)
}

/// Read the completed interactive benchmark history.
#[tauri::command]
pub fn list_benchmark_runs(state: State<'_, SharedState>) -> IpcResult<Vec<BenchmarkRun>> {
    state
        .storage()
        .benchmarks()
        .list_runs(100)
        .map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Storage,
                "cannot read the benchmark history",
                error.to_string(),
            )
        })
}

/// Return the newest guided campaign so the performance screen can resume it.
#[tauri::command]
pub fn latest_benchmark_campaign(
    state: State<'_, SharedState>,
) -> IpcResult<Option<BenchmarkCampaign>> {
    state
        .storage()
        .benchmarks()
        .latest_campaign()
        .map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Storage,
                "cannot read the MinBenchmark campaign",
                error.to_string(),
            )
        })
}

/// List a campaign's accepted, excluded, and pending runs, newest first.
#[tauri::command]
pub fn list_benchmark_campaign_runs(
    campaign_id: String,
    state: State<'_, SharedState>,
) -> IpcResult<Vec<BenchmarkRun>> {
    state
        .storage()
        .benchmarks()
        .list_runs_for_campaign(&campaign_id, 500)
        .map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Storage,
                "cannot read the campaign's benchmark runs",
                error.to_string(),
            )
        })
}

/// Start a resumable 30-pair JVM campaign for a previously launched instance.
#[tauri::command]
pub fn create_benchmark_campaign(
    instance_id: String,
    scene: String,
    resolution_width: u32,
    resolution_height: u32,
    state: State<'_, SharedState>,
) -> IpcResult<BenchmarkCampaign> {
    let _activity = state.begin_activity()?;
    if state.running().is_some() {
        return Err(IpcError::invalid(
            "close the running game before starting a benchmark campaign",
        ));
    }
    let scene = scene.trim();
    if scene.is_empty() || scene.len() > 80 || scene.chars().any(char::is_control) {
        return Err(IpcError::invalid(
            "enter a scene name of 1 to 80 visible characters",
        ));
    }
    if !(320..=7680).contains(&resolution_width) || !(200..=4320).contains(&resolution_height) {
        return Err(IpcError::invalid(
            "choose a fixed benchmark resolution between 320×200 and 7680×4320",
        ));
    }
    let repository = state.storage().benchmarks();
    if repository
        .active_campaign()
        .map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Storage,
                "cannot check for an active benchmark campaign",
                error.to_string(),
            )
        })?
        .is_some()
    {
        return Err(IpcError::invalid(
            "finish or cancel the active benchmark campaign before starting another",
        ));
    }
    let instance = state
        .storage()
        .instances()
        .get(&instance_id)
        .map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Storage,
                "cannot read the selected instance",
                error.to_string(),
            )
        })?
        .ok_or_else(|| IpcError::not_found("the selected instance no longer exists"))?;
    let game_directory = PathBuf::from(&instance.game_dir);
    let mods_fingerprint = fingerprint_mods(&game_directory.join("mods"))
        .ok_or_else(|| IpcError::invalid("cannot read the instance's mod files"))?;
    let options_fingerprint =
        fingerprint_file(&game_directory.join("options.txt")).ok_or_else(|| {
            IpcError::invalid("launch this instance once before starting a benchmark campaign")
        })?;
    let config = state.storage().load_settings().map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Storage,
            "cannot read the graphics profile",
            error.to_string(),
        )
    })?;
    let timestamp = ml_storage::now_iso8601();
    let campaign = BenchmarkCampaign {
        id: uuid::Uuid::new_v4().to_string(),
        instance_id: instance.id,
        game_version: instance.version_id,
        scene: scene.to_string(),
        resolution_width,
        resolution_height,
        mods_fingerprint,
        options_fingerprint,
        graphics_profile: config.optimization.profile.as_str().to_string(),
        next_run_index: 0,
        status: "active".into(),
        created_at: timestamp.clone(),
        updated_at: timestamp,
    };
    repository.create_campaign(&campaign).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Storage,
            "cannot create the MinBenchmark campaign",
            error.to_string(),
        )
    })?;
    Ok(campaign)
}

/// Cancel the active campaign without deleting measurements already collected.
#[tauri::command]
pub fn cancel_benchmark_campaign(
    campaign_id: String,
    state: State<'_, SharedState>,
) -> IpcResult<()> {
    if state
        .running()
        .is_some_and(|game| game.benchmark_run_id.is_some())
    {
        return Err(IpcError::invalid(
            "finish or cancel the current benchmark run before cancelling its campaign",
        ));
    }
    state
        .storage()
        .benchmarks()
        .cancel_campaign(&campaign_id)
        .map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Storage,
                "cannot cancel the MinBenchmark campaign",
                error.to_string(),
            )
        })
}

/// Accept or exclude a completed campaign run. Excluded runs leave the current slot open.
#[tauri::command]
pub fn review_benchmark_campaign_run(
    run_id: String,
    accepted: bool,
    reason: Option<String>,
    state: State<'_, SharedState>,
) -> IpcResult<BenchmarkCampaign> {
    state
        .storage()
        .benchmarks()
        .review_campaign_run(&run_id, accepted, reason.as_deref())
        .map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Storage,
                "cannot review the MinBenchmark run",
                error.to_string(),
            )
        })
}

/// Start the warm-up and fixed measurement after the player is ready in-world.
#[tauri::command]
#[allow(clippy::too_many_lines)] // The measurement lifecycle is one state machine.
pub fn start_benchmark_measurement(
    scene: String,
    state: State<'_, SharedState>,
) -> IpcResult<BenchmarkStatus> {
    let game = state
        .running()
        .ok_or_else(|| IpcError::invalid("start the selected game instance first"))?;
    let run_id = game
        .benchmark_run_id
        .clone()
        .ok_or_else(|| IpcError::invalid("the running game was not started in benchmark mode"))?;
    let pid = game
        .pid
        .ok_or_else(|| IpcError::new(ErrorCode::Launch, "the game process has no process ID"))?;
    let scene = scene.trim();
    if scene.is_empty() || scene.len() > 80 || scene.chars().any(char::is_control) {
        return Err(IpcError::invalid(
            "enter a scene name of 1 to 80 visible characters",
        ));
    }

    let paths = state.paths();
    let directory = run_directory(&paths, &run_id)?;
    let report_path = directory.join("agent-report.json");
    if !report_path.is_file() {
        return Err(IpcError::invalid(
            "wait for Minecraft to finish starting, then begin the measurement",
        ));
    }
    let control = directory.join("control");
    std::fs::create_dir_all(&control).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Storage,
            "cannot open benchmark controls",
            error.to_string(),
        )
    })?;
    let start_path = control.join("start");
    if start_path.exists()
        || control.join("started").exists()
        || control.join("cancelled-by-launcher").exists()
    {
        return Err(IpcError::invalid(
            "this benchmark launch has already been started or cancelled; launch it again for another run",
        ));
    }

    let mut context: InteractiveRunContext = read_json(&directory.join("context.json"))?;
    let scene = scene.to_string();
    if let Some(campaign_id) = context.campaign_id.as_deref() {
        if context.campaign_scene.as_deref() != Some(scene.as_str()) {
            return Err(IpcError::invalid(
                "use the same world and camera scene saved in this benchmark campaign",
            ));
        }
        let campaign = state
            .storage()
            .benchmarks()
            .get_campaign(campaign_id)
            .map_err(|error| {
                IpcError::with_detail(
                    ErrorCode::Storage,
                    "cannot read the active benchmark campaign",
                    error.to_string(),
                )
            })?
            .ok_or_else(|| IpcError::not_found("the benchmark campaign no longer exists"))?;
        if campaign.status != "active"
            || context.campaign_run_index != Some(campaign.next_run_index)
            || campaign.scene != scene
        {
            return Err(IpcError::invalid(
                "the active campaign changed; reload the performance screen before measuring",
            ));
        }
        let current_options = fingerprint_file(&context.game_directory.join("options.txt"))
            .ok_or_else(|| IpcError::invalid("cannot verify Minecraft's graphics options"))?;
        let current_mods = fingerprint_mods(&context.game_directory.join("mods"))
            .ok_or_else(|| IpcError::invalid("cannot verify this instance's mod files"))?;
        if current_options != campaign.options_fingerprint
            || current_mods != campaign.mods_fingerprint
        {
            return Err(IpcError::invalid(
                "the instance settings changed; this run does not match the active campaign",
            ));
        }
        context.options_fingerprint = current_options;
        context.mods_fingerprint = current_mods;
    } else {
        context.options_fingerprint = fingerprint_file(&context.game_directory.join("options.txt"))
            .unwrap_or_else(|| format!("unavailable:{run_id}"));
        context.mods_fingerprint = fingerprint_mods(&context.game_directory.join("mods"))
            .unwrap_or_else(|| format!("unavailable:{run_id}"));
    }
    write_json_atomic(&directory.join("context.json"), &context)?;

    create_marker(&start_path)?;
    let storage = state.storage_handle();
    let sampler_paths = paths.clone();
    let sampler_run_id = run_id.clone();
    let prepare_ms = game.benchmark_prepare_ms.unwrap_or_default();
    std::thread::Builder::new()
        .name("minlauncher-benchmark-sampler".into())
        .spawn(move || {
            sample_and_store_run(
                sampler_paths,
                storage,
                sampler_run_id,
                pid,
                prepare_ms,
                scene,
            );
        })
        .map_err(|error| {
            let _ = std::fs::write(control.join("cancel"), []);
            IpcError::with_detail(
                ErrorCode::Internal,
                "cannot start the benchmark memory sampler",
                error.to_string(),
            )
        })?;

    Ok(BenchmarkStatus {
        run_id,
        phase: "starting".into(),
        warmup_remaining_ms: 10_000.0,
        measurement_elapsed_ms: 0.0,
        duration_ms: 30_000.0,
        frames: 0,
        average_fps: None,
        one_percent_low_fps: None,
        saved: false,
        message: Some(
            "Встаньте в выбранном мире в нужный ракурс; через 10 секунд начнётся замер.".into(),
        ),
    })
}

fn status_for(run_id: &str, phase: &str, message: Option<&str>, saved: bool) -> BenchmarkStatus {
    BenchmarkStatus {
        run_id: run_id.to_string(),
        phase: phase.to_string(),
        warmup_remaining_ms: 0.0,
        measurement_elapsed_ms: 0.0,
        duration_ms: 30_000.0,
        frames: 0,
        average_fps: None,
        one_percent_low_fps: None,
        saved,
        message: message.map(str::to_string),
    }
}

fn comparable_jvm_args(arguments: &[String]) -> Vec<&str> {
    arguments
        .iter()
        .filter(|argument| {
            !argument.starts_with("-Xmx")
                && !argument.starts_with("-Xms")
                && !argument.starts_with("-Dminlaucher.agent.benchmark.control=")
        })
        .map(String::as_str)
        .collect()
}

fn heap_limit_mib(arguments: &[String]) -> Option<u32> {
    let argument = arguments
        .iter()
        .rev()
        .find(|argument| argument.starts_with("-Xmx"))?;
    let value = &argument[4..];
    let (digits, multiplier, divisor) = match value.chars().last()? {
        'G' | 'g' => (&value[..value.len() - 1], 1024_u64, 1_u64),
        'M' | 'm' => (&value[..value.len() - 1], 1, 1),
        'K' | 'k' => (&value[..value.len() - 1], 1, 1024),
        'B' | 'b' => (&value[..value.len() - 1], 1, 1024 * 1024),
        byte if byte.is_ascii_digit() => (value, 1, 1024 * 1024),
        _ => return None,
    };
    let bytes = digits.parse::<u64>().ok()?.checked_mul(multiplier)?;
    u32::try_from(bytes.div_ceil(divisor)).ok()
}

#[cfg(windows)]
#[allow(unsafe_code)]
fn system_memory_mib() -> Option<(u64, u64)> {
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut status = MEMORYSTATUSEX {
        dwLength: u32::try_from(std::mem::size_of::<MEMORYSTATUSEX>()).ok()?,
        ..Default::default()
    };
    // SAFETY: `status` is a writable MEMORYSTATUSEX with dwLength initialized as required.
    let queried = unsafe { GlobalMemoryStatusEx(&raw mut status) } != 0;
    queried.then_some((
        status.ullTotalPhys / (1024 * 1024),
        status.ullAvailPhys / (1024 * 1024),
    ))
}

#[cfg(windows)]
#[allow(unsafe_code)]
pub(crate) fn processor_model() -> Option<String> {
    use windows_sys::Win32::System::Registry::{HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ, RegGetValueW};

    let subkey: Vec<u16> = r"HARDWARE\DESCRIPTION\System\CentralProcessor\0"
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let value: Vec<u16> = "ProcessorNameString"
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let mut bytes = 0_u32;
    // SAFETY: the registry strings are NUL-terminated and the output size pointer is writable.
    let queried = unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            subkey.as_ptr(),
            value.as_ptr(),
            RRF_RT_REG_SZ,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &raw mut bytes,
        )
    } == 0;
    if !queried || !(2..=4096).contains(&bytes) || !bytes.is_multiple_of(2) {
        return None;
    }

    let mut buffer = vec![0_u16; bytes as usize / 2];
    // SAFETY: buffer has the size reported by RegGetValueW and is writable for that many bytes.
    let read = unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            subkey.as_ptr(),
            value.as_ptr(),
            RRF_RT_REG_SZ,
            std::ptr::null_mut(),
            buffer.as_mut_ptr().cast(),
            &raw mut bytes,
        )
    } == 0;
    if !read {
        return None;
    }
    if buffer.last() == Some(&0) {
        buffer.pop();
    }
    let model = String::from_utf16_lossy(&buffer).trim().to_string();
    (!model.is_empty()).then_some(model)
}

#[cfg(not(windows))]
pub(crate) fn processor_model() -> Option<String> {
    None
}

#[cfg(not(windows))]
fn system_memory_mib() -> Option<(u64, u64)> {
    None
}

fn run_directory(paths: &ml_core::AppPaths, run_id: &str) -> IpcResult<PathBuf> {
    crate::commands::agent::benchmark_run_directory(paths, run_id)
        .ok_or_else(|| IpcError::invalid("the benchmark run identifier is invalid"))
}

fn loader_family(version_id: &str) -> String {
    let version = version_id.to_ascii_lowercase();
    if version.contains("neoforge") {
        "neoforge".into()
    } else if version.contains("fabric") {
        "fabric".into()
    } else if version.contains("forge") {
        "forge".into()
    } else {
        "vanilla".into()
    }
}

fn read_json<T: DeserializeOwned>(path: &Path) -> IpcResult<T> {
    let bytes = std::fs::read(path).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Storage,
            "cannot read benchmark metadata",
            error.to_string(),
        )
    })?;
    serde_json::from_slice(&bytes).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Storage,
            "benchmark metadata is invalid",
            error.to_string(),
        )
    })
}

fn write_json_atomic<T: Serialize>(path: &Path, value: &T) -> IpcResult<()> {
    let bytes = serde_json::to_vec(value).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Storage,
            "cannot serialize benchmark metadata",
            error.to_string(),
        )
    })?;
    let temporary = path.with_extension("json.tmp");
    std::fs::write(&temporary, bytes).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Storage,
            "cannot write benchmark metadata",
            error.to_string(),
        )
    })?;
    if path.exists() {
        std::fs::remove_file(path).map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Storage,
                "cannot replace benchmark metadata",
                error.to_string(),
            )
        })?;
    }
    std::fs::rename(&temporary, path).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Storage,
            "cannot finish benchmark metadata",
            error.to_string(),
        )
    })
}

fn create_marker(path: &Path) -> IpcResult<()> {
    use std::io::Write as _;

    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Storage,
                "cannot create benchmark marker",
                error.to_string(),
            )
        })?;
    file.write_all(b"1").map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Storage,
            "cannot write benchmark marker",
            error.to_string(),
        )
    })?;
    file.sync_all().map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Storage,
            "cannot flush benchmark marker",
            error.to_string(),
        )
    })
}

fn fingerprint_file(path: &Path) -> Option<String> {
    Some(hex::encode(Sha256::digest(std::fs::read(path).ok()?)))
}

fn fingerprint_mods(directory: &Path) -> Option<String> {
    let mut files = std::fs::read_dir(directory)
        .map(|entries| {
            entries
                .filter_map(Result::ok)
                .map(|entry| entry.path())
                .filter(|path| {
                    path.is_file()
                        && path
                            .extension()
                            .and_then(|extension| extension.to_str())
                            .is_some_and(|extension| extension.eq_ignore_ascii_case("jar"))
                })
                .collect::<Vec<_>>()
        })
        .or_else(|error| {
            if error.kind() == std::io::ErrorKind::NotFound {
                Ok(Vec::new())
            } else {
                Err(error)
            }
        })
        .ok()?;
    files.sort();
    let mut digest = Sha256::new();
    for path in files {
        let name = path.file_name()?.to_string_lossy();
        let bytes = std::fs::read(&path).ok()?;
        digest.update((name.len() as u64).to_le_bytes());
        digest.update(name.as_bytes());
        digest.update((bytes.len() as u64).to_le_bytes());
        digest.update(bytes);
    }
    Some(hex::encode(digest.finalize()))
}

#[allow(clippy::too_many_lines)] // Sampling, storage and reporting belong to one run.
fn sample_and_store_run(
    paths: ml_core::AppPaths,
    storage: std::sync::Arc<ml_storage::Storage>,
    run_id: String,
    pid: u32,
    prepare_ms: u64,
    scene: String,
) {
    let Some(directory) = crate::commands::agent::benchmark_run_directory(&paths, &run_id) else {
        return;
    };
    let control = directory.join("control");
    let report_path = directory.join("agent-report.json");
    let deadline = std::time::Instant::now() + Duration::from_secs(180);
    let mut peak_rss_mib: f64 = 0.0;

    while std::time::Instant::now() < deadline {
        if control.join("cancelled-by-launcher").exists() || control.join("game-ended").exists() {
            return;
        }
        if let Some(report) = ml_launch::read_report(&report_path)
            && let Some(window) = report.benchmark_window
        {
            if window.phase == "cancelled" {
                return;
            }
            if window.phase == "measuring"
                && let Some(rss_mib) = process_working_set_mib(pid)
            {
                peak_rss_mib = peak_rss_mib.max(rss_mib);
            }
            if window.complete {
                let result = (|| -> Option<BenchmarkRun> {
                    if window.frames == 0
                        || !window.average_fps.is_finite()
                        || window.average_fps <= 0.0
                        || !window.one_percent_low_ms.is_finite()
                        || window.one_percent_low_ms <= 0.0
                        || !window.peak_heap_mib.is_finite()
                        || window.peak_heap_mib <= 0.0
                        || !peak_rss_mib.is_finite()
                        || peak_rss_mib <= 0.0
                    {
                        return None;
                    }
                    let first_frame_ms = report.first_frame_after_jvm_ms?;
                    if !first_frame_ms.is_finite() || first_frame_ms <= 0.0 {
                        return None;
                    }
                    let context: InteractiveRunContext =
                        read_json(&directory.join("context.json")).ok()?;
                    let low_fps = 1000.0 / window.one_percent_low_ms;
                    let compatibility_material = serde_json::to_vec(&(
                        &context.game_version,
                        &scene,
                        &context.loader,
                        &context.java_version,
                        &context.java_origin,
                        context.resolution_width,
                        context.resolution_height,
                        &context.graphics_profile,
                        &context.jvm_args_fingerprint,
                        &context.mods_fingerprint,
                        &context.options_fingerprint,
                    ))
                    .ok()?;
                    let comparison_material = serde_json::to_vec(&(
                        &context.game_version,
                        &scene,
                        &context.loader,
                        &context.java_version,
                        &context.java_origin,
                        context.resolution_width,
                        context.resolution_height,
                        &context.graphics_profile,
                        &context.comparison_jvm_args_fingerprint,
                        &context.mods_fingerprint,
                        &context.options_fingerprint,
                    ))
                    .ok()?;
                    let campaign_id = context.campaign_id.clone();
                    Some(BenchmarkRun {
                        id: run_id.clone(),
                        instance_id: context.instance_id,
                        game_version: context.game_version,
                        scene,
                        loader: context.loader,
                        java_version: context.java_version,
                        resolution_width: context.resolution_width,
                        resolution_height: context.resolution_height,
                        graphics_profile: context.graphics_profile,
                        mods_fingerprint: context.mods_fingerprint,
                        options_fingerprint: context.options_fingerprint,
                        compatibility_key: hex::encode(Sha256::digest(compatibility_material)),
                        flags_profile: context.flags_profile,
                        comparison_key: hex::encode(Sha256::digest(comparison_material)),
                        campaign_id: campaign_id.clone(),
                        campaign_pair_index: context.campaign_run_index.map(|index| index / 2),
                        is_valid: campaign_id.is_none(),
                        invalid_reason: None,
                        average_fps: window.average_fps,
                        one_percent_low_fps: low_fps,
                        peak_rss_mib,
                        peak_heap_mib: window.peak_heap_mib,
                        startup_ms: prepare_ms as f64 + first_frame_ms,
                        frames: window.frames,
                        hardware_json: context.hardware_json,
                        created_at: ml_storage::now_iso8601(),
                        heap_limit_mib: context.heap_limit_mib,
                    })
                })();

                if let Some(run) = result {
                    if let Err(error) = storage.benchmarks().insert_run(&run) {
                        tracing::error!("cannot store interactive benchmark {}: {error}", run.id);
                    }
                } else {
                    tracing::warn!(
                        "interactive benchmark {run_id} completed without a complete set of measurements"
                    );
                }
                return;
            }
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    tracing::warn!("interactive benchmark {run_id} timed out before completion");
}

#[cfg(windows)]
#[allow(unsafe_code)]
fn process_working_set_mib(pid: u32) -> Option<f64> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::ProcessStatus::{
        GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_QUERY_INFORMATION, PROCESS_VM_READ,
    };

    // SAFETY: the process identifier comes from the child process that this
    // launcher started; the handle is closed below after querying its counters.
    let process = unsafe { OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, 0, pid) };
    if process.is_null() {
        return None;
    }
    let mut counters = PROCESS_MEMORY_COUNTERS {
        cb: u32::try_from(std::mem::size_of::<PROCESS_MEMORY_COUNTERS>()).ok()?,
        ..Default::default()
    };
    // SAFETY: `counters` is a writable, correctly sized PROCESS_MEMORY_COUNTERS.
    let queried = unsafe { GetProcessMemoryInfo(process, &raw mut counters, counters.cb) } != 0;
    // SAFETY: `process` is the valid handle returned by OpenProcess above.
    unsafe { CloseHandle(process) };
    queried.then_some(counters.WorkingSetSize as f64 / (1024.0 * 1024.0))
}

#[cfg(not(windows))]
fn process_working_set_mib(_pid: u32) -> Option<f64> {
    None
}

/// Cancel the active window without closing Minecraft.
#[tauri::command]
pub fn cancel_benchmark_measurement(state: State<'_, SharedState>) -> IpcResult<BenchmarkStatus> {
    let game = state
        .running()
        .ok_or_else(|| IpcError::invalid("there is no running benchmark game"))?;
    let run_id = game
        .benchmark_run_id
        .ok_or_else(|| IpcError::invalid("the running game is not a benchmark run"))?;
    let paths = state.paths();
    let directory = run_directory(&paths, &run_id)?;
    let control = directory.join("control");
    std::fs::create_dir_all(&control).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Storage,
            "cannot open benchmark controls",
            error.to_string(),
        )
    })?;
    let _ = std::fs::remove_file(control.join("start"));
    create_marker(&control.join("cancelled-by-launcher"))?;
    create_marker(&control.join("cancel"))?;
    Ok(BenchmarkStatus {
        run_id,
        phase: "cancelled".into(),
        warmup_remaining_ms: 0.0,
        measurement_elapsed_ms: 0.0,
        duration_ms: 30_000.0,
        frames: 0,
        average_fps: None,
        one_percent_low_fps: None,
        saved: false,
        message: Some("Замер отменён. Результат не сохранён.".into()),
    })
}

/// Read the live status of the selected interactive run.
#[tauri::command]
pub fn benchmark_status(
    run_id: String,
    state: State<'_, SharedState>,
) -> IpcResult<BenchmarkStatus> {
    let directory = run_directory(&state.paths(), &run_id)?;
    let report_path = directory.join("agent-report.json");
    let control = directory.join("control");
    if control.join("cancelled-by-launcher").exists() {
        return Ok(status_for(&run_id, "cancelled", None, false));
    }
    let saved = state
        .storage()
        .benchmarks()
        .list_runs(100)
        .map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Storage,
                "cannot read benchmark history",
                error.to_string(),
            )
        })?
        .iter()
        .any(|run| run.id == run_id);
    if saved {
        let run = state
            .storage()
            .benchmarks()
            .list_runs(100)
            .map_err(|error| {
                IpcError::with_detail(
                    ErrorCode::Storage,
                    "cannot read benchmark history",
                    error.to_string(),
                )
            })?
            .into_iter()
            .find(|run| run.id == run_id);
        return Ok(BenchmarkStatus {
            run_id,
            phase: "complete".into(),
            warmup_remaining_ms: 0.0,
            measurement_elapsed_ms: 30_000.0,
            duration_ms: 30_000.0,
            frames: run.as_ref().map_or(0, |value| value.frames),
            average_fps: run.as_ref().map(|value| value.average_fps),
            one_percent_low_fps: run.as_ref().map(|value| value.one_percent_low_fps),
            saved: true,
            message: None,
        });
    }

    let current = state
        .running()
        .is_some_and(|game| game.benchmark_run_id.as_deref() == Some(run_id.as_str()));
    let report = ml_launch::read_report(&report_path);
    let window = report.and_then(|value| value.benchmark_window);
    if let Some(window) = window {
        let phase = if window.complete {
            "complete"
        } else {
            window.phase.as_str()
        };
        return Ok(BenchmarkStatus {
            run_id,
            phase: phase.to_string(),
            warmup_remaining_ms: window.warmup_remaining_ms.max(0.0),
            measurement_elapsed_ms: window.measurement_elapsed_ms.max(0.0),
            duration_ms: window.duration_ms.max(0.0),
            frames: window.frames,
            average_fps: (window.average_fps > 0.0).then_some(window.average_fps),
            one_percent_low_fps: (window.one_percent_low_ms > 0.0)
                .then_some(1000.0 / window.one_percent_low_ms),
            saved: false,
            message: if window.complete {
                Some("Замер закончен; сохраняем результат.".into())
            } else {
                None
            },
        });
    }
    if !current {
        return Ok(status_for(
            &run_id,
            "failed",
            Some("Игра закрылась до завершения замера; результата нет."),
            false,
        ));
    }
    Ok(status_for(&run_id, "waiting", None, false))
}

/// The newest measurement of every metric and every scenario.
///
/// A metric can be measured in more than one scenario — the game is
/// measured with the mod and without it — so the newest measurement of
/// the metric is not one row but one row per scenario. The older
/// measurements of the same scenario are kept in the database and can be
/// asked for with [`list_benchmarks`].
///
/// # Errors
/// Fails when the database cannot be read.
#[tauri::command]
pub fn latest_benchmarks(state: State<'_, SharedState>) -> IpcResult<BenchmarkList> {
    latest_benchmarks_of(state.inner())
}

/// The newest measurement of every metric and every scenario.
///
/// # Errors
/// Fails when the database cannot be read.
fn latest_benchmarks_of(state: &SharedState) -> IpcResult<BenchmarkList> {
    let storage = state.storage();

    let mut records = Vec::new();
    for metric in Metric::all() {
        let scenarios = storage
            .benchmarks()
            .scenarios(metric.as_str())
            .map_err(|error| {
                IpcError::with_detail(
                    ErrorCode::Storage,
                    "cannot read the measurements",
                    error.to_string(),
                )
            })?;

        for scenario in scenarios {
            let record = storage
                .benchmarks()
                .latest(metric.as_str(), &scenario)
                .map_err(|error| {
                    IpcError::with_detail(
                        ErrorCode::Storage,
                        "cannot read the measurements",
                        error.to_string(),
                    )
                })?;

            if let Some(record) = record {
                records.push(BenchmarkView::from(&record));
            }
        }
    }

    Ok(BenchmarkList { records })
}

/// One metric of the game, measured with the mod and without it.
///
/// The run without the mod is the base, and the run with it is what the
/// mod of the launcher changed. Both of them are the medians of their
/// own series, so that the verdict does not depend on how many samples
/// a run had.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct InGameComparison {
    /// The name of the metric.
    pub metric: String,
    /// The unit of the measurement.
    pub unit: String,
    /// The scenario of the run with the mod.
    pub optimized_scenario: String,
    /// The median of the run with the mod.
    pub optimized: f64,
    /// How many runs contribute to the measurement with the optimization.
    pub optimized_samples: i64,
    /// The scenario of the run without the mod.
    pub reference_scenario: String,
    /// The median of the run without the mod.
    pub reference: f64,
    /// How many reference runs contribute to the comparison.
    pub reference_samples: i64,
    /// How much the mod changed the game, in percent.
    ///
    /// A positive number means the game got better. It is absent when
    /// the two runs are not comparable — a series that is too noisy is
    /// not a result.
    pub improvement_percent: Option<f64>,
    /// The verdict on the target of the metric.
    pub verdict: Option<Verdict>,
}

/// The comparisons of the game: the metrics M5 and M6.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct InGameComparisons {
    /// The comparisons, one per metric that has both of its runs.
    pub comparisons: Vec<InGameComparison>,
}

/// The comparison of the game with the mod and without it.
///
/// The two runs of one build stand side by side: the run without the
/// mod is the base, and the run with it is what the mod changed. A
/// metric whose two sides are not both measured is not in the list —
/// there is nothing to compare it against, and a comparison against a
/// run that never happened would be a number nobody measured.
#[tauri::command]
pub fn compare_in_game(state: State<'_, SharedState>) -> InGameComparisons {
    compare_in_game_of(state.inner())
}

/// The result of importing the `TLauncher` side of an in-game comparison.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TLauncherBaselineImport {
    /// The canonical scenario used for future comparisons.
    pub scenario: String,
    /// The number of complete game sessions in each metric.
    pub runs_per_metric: usize,
}

/// Import the `TLauncher` FPS file produced by `scripts/measure-tlauncher-fps.ps1`.
///
/// The file is validated for the same Minecraft version and machine, then
/// stored under a launcher-owned scenario. The source `.minecraft` directory
/// is never read or written by this command.
#[tauri::command]
pub fn import_tlauncher_baseline(
    samples_json: String,
    state: State<'_, SharedState>,
) -> IpcResult<TLauncherBaselineImport> {
    if samples_json.len() > 1_000_000 {
        return Err(IpcError::invalid("the benchmark file is too large"));
    }
    let mut file: SampleFile = serde_json::from_str(&samples_json).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::InvalidInput,
            "invalid benchmark JSON",
            error.to_string(),
        )
    })?;

    if !file
        .meta
        .launcher
        .as_deref()
        .is_some_and(|launcher| launcher.to_ascii_lowercase().contains("tlauncher"))
    {
        return Err(IpcError::invalid(
            "the benchmark file is not marked as TLauncher data",
        ));
    }
    if file.meta.game_version.as_deref() != Some("1.20.1") {
        return Err(IpcError::invalid(
            "the TLauncher reference must be measured on Minecraft 1.20.1",
        ));
    }
    let current_host = std::env::var("COMPUTERNAME").unwrap_or_default();
    if current_host.is_empty() || file.meta.host.as_deref() != Some(current_host.as_str()) {
        return Err(IpcError::invalid(
            "the TLauncher reference must come from this same PC",
        ));
    }

    let fps = file.samples.get(Metric::InGameFps.as_str());
    let frametime = file.samples.get(Metric::InGameFrametime.as_str());
    let (Some(fps), Some(frametime)) = (fps, frametime) else {
        return Err(IpcError::invalid(
            "the TLauncher file must contain FPS and frame-time samples",
        ));
    };
    if fps.len() < ml_bench::DEFAULT_SAMPLES || fps.len() != frametime.len() {
        return Err(IpcError::invalid(format!(
            "the TLauncher file must contain at least {} matched runs for both metrics",
            ml_bench::DEFAULT_SAMPLES
        )));
    }
    if fps
        .iter()
        .chain(frametime)
        .any(|sample| !sample.is_finite() || *sample <= 0.0)
    {
        return Err(IpcError::invalid(
            "the TLauncher file contains an invalid FPS or frame-time value",
        ));
    }

    let runs_per_metric = fps.len();
    file.samples.retain(|metric, _| {
        metric == Metric::InGameFps.as_str() || metric == Metric::InGameFrametime.as_str()
    });
    let scenario = ml_bench::scenario_of("tlauncher");
    file.scenario = Some(scenario.clone());
    let paths = state.paths();
    std::fs::create_dir_all(&paths.benchmarks_dir).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Storage,
            "cannot prepare the benchmark directory",
            error.to_string(),
        )
    })?;
    let path = ml_bench::samples::scenario_file(&paths, &scenario);
    file.write(&path).map_err(IpcError::from)?;

    let stored = file.import(state.storage());
    if stored != 2 {
        return Err(IpcError::new(
            ErrorCode::Storage,
            "the TLauncher samples could not be stored",
        ));
    }

    Ok(TLauncherBaselineImport {
        scenario,
        runs_per_metric,
    })
}

/// The comparison of the game with the mod and without it.
///
/// A pair that is not there is not a failure: a run that has not
/// happened yet is a state of the launcher, not a fault of it.
fn compare_in_game_of(state: &SharedState) -> InGameComparisons {
    let storage = state.storage();
    let mut comparisons = Vec::new();

    for metric in [Metric::InGameFps, Metric::InGameFrametime] {
        let with_mod_scenario = if state.storage().load_settings().is_ok_and(|config| {
            config.optimization.profile == ml_core::GamePerformanceProfile::MaxFps
        }) {
            ml_bench::scenario_of("max_fps")
        } else if let Some(scenario) = ml_bench::scenario_with_mod(storage, metric) {
            scenario
        } else {
            continue;
        };
        let reference_scenario = ml_bench::scenario_of("tlauncher");
        let Ok(Some(with_mod)) = storage
            .benchmarks()
            .latest(metric.as_str(), &with_mod_scenario)
        else {
            continue;
        };
        let Ok(Some(reference)) = storage
            .benchmarks()
            .latest(metric.as_str(), &reference_scenario)
        else {
            continue;
        };

        let with_mod_samples = series_from_samples(state, metric, &with_mod_scenario);
        let reference_samples = series_from_samples(state, metric, &reference_scenario);
        let comparison = with_mod_samples
            .as_ref()
            .zip(reference_samples.as_ref())
            .filter(|(with, without)| {
                with.len() >= ml_bench::DEFAULT_SAMPLES
                    && without.len() >= ml_bench::DEFAULT_SAMPLES
            })
            .and_then(|(with, without)| ml_bench::compare(metric, with, without));

        comparisons.push(InGameComparison {
            metric: metric.as_str().to_string(),
            unit: metric.unit().to_string(),
            optimized_scenario: with_mod_scenario,
            optimized: with_mod.p50,
            optimized_samples: with_mod.samples,
            reference_scenario,
            reference: reference.p50,
            reference_samples: reference.samples,
            improvement_percent: comparison
                .as_ref()
                .map(ml_bench::Comparison::improvement_percent),
            verdict: comparison.map(|comparison| comparison.verdict),
        });
    }

    InGameComparisons { comparisons }
}

fn series_from_samples(
    state: &SharedState,
    metric: Metric,
    scenario: &str,
) -> Option<ml_bench::Series> {
    let paths = state.paths();
    let path = ml_bench::samples::scenario_file(&paths, scenario);
    ml_bench::SampleFile::read(&path).ok()?.series_of(metric)
}

/// The measurements of one metric, newest first.
///
/// # Errors
/// Fails when the database cannot be read.
#[tauri::command]
pub fn list_benchmarks(
    metric: String,
    scenario: String,
    state: State<'_, SharedState>,
) -> IpcResult<BenchmarkList> {
    let records = state
        .storage()
        .benchmarks()
        .list(&metric, &scenario)
        .map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Storage,
                "cannot read the measurements",
                error.to_string(),
            )
        })?;

    Ok(BenchmarkList {
        records: records.iter().map(BenchmarkView::from).collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn reads_a_bounded_nonempty_cpu_model_from_the_windows_registry() {
        let model = processor_model().expect("Windows should report its processor model");
        assert_ne!(model.trim(), "");
        assert!(model.len() <= 2048);
    }

    #[test]
    fn heap_limit_parser_converts_supported_jvm_units_to_mib() {
        assert_eq!(heap_limit_mib(&["-Xmx4G".into()]), Some(4096));
        assert_eq!(heap_limit_mib(&["-Xmx1536M".into()]), Some(1536));
        assert_eq!(heap_limit_mib(&["-Xmx2048K".into()]), Some(2));
        assert_eq!(
            heap_limit_mib(&["-Xmx2G".into(), "-Xmx5G".into()]),
            Some(5120)
        );
        assert_eq!(heap_limit_mib(&["-Xmxauto".into()]), None);
    }

    #[test]
    fn heap_changes_do_not_make_otherwise_equal_benchmark_runs_incomparable() {
        let base = vec!["-Xmx4G".into(), "-Xms1G".into(), "-XX:+UseG1GC".into()];
        let candidate = vec!["-Xmx6G".into(), "-Xms2G".into(), "-XX:+UseG1GC".into()];
        assert_eq!(comparable_jvm_args(&base), comparable_jvm_args(&candidate));
    }

    #[test]
    fn unique_agent_control_directories_do_not_split_a_benchmark_profile() {
        let first = vec![
            "-XX:+UseG1GC".into(),
            "-Dminlaucher.agent.benchmark.control=C:\\runs\\one".into(),
        ];
        let second = vec![
            "-XX:+UseG1GC".into(),
            "-Dminlaucher.agent.benchmark.control=C:\\runs\\two".into(),
        ];
        assert_eq!(comparable_jvm_args(&first), comparable_jvm_args(&second));
    }
    use ml_core::{AppPaths, OsArch, OsName, Platform};

    fn state() -> (tempfile::TempDir, SharedState) {
        let dir = tempfile::tempdir().unwrap();
        let paths = AppPaths::new(dir.path().join("data"), dir.path().join("cache"));
        let platform = Platform::new(OsName::Windows, OsArch::X86_64);
        let state = crate::state::AppState::new(paths, platform).unwrap();
        (dir, std::sync::Arc::new(state))
    }

    /// Store one run of the game, the way the launcher stores it.
    ///
    /// A run of the game is a single measurement, and a single
    /// measurement is a series of one sample: the record holds the same
    /// number in every percentile.
    fn store_run(state: &SharedState, metric: Metric, scenario: &str, value: f64) {
        store_run_values(
            state,
            metric,
            scenario,
            vec![value; ml_bench::DEFAULT_SAMPLES],
        );
    }

    fn store_run_values(state: &SharedState, metric: Metric, scenario: &str, values: Vec<f64>) {
        let meta = ml_bench::Meta::of_this_machine();
        for value in &values {
            ml_bench::samples::append(&state.paths(), scenario, metric, *value, &meta).unwrap();
        }
        ml_bench::store(
            state.storage(),
            metric,
            scenario,
            &ml_bench::Series::from_samples(values),
            &meta,
        )
        .unwrap();
    }

    #[test]
    fn there_are_no_measurements_on_a_fresh_installation() {
        let (_dir, state) = state();
        let storage = state.storage();
        assert!(
            storage
                .benchmarks()
                .latest("click_to_window", "")
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn a_measurement_can_be_stored_and_read_back() {
        let (_dir, state) = state();
        let storage = state.storage();

        let record = BenchmarkRecord {
            id: "install/click_to_window/26.3".into(),
            suite: "install".into(),
            metric: "click_to_window".into(),
            scenario: "26.3".into(),
            samples: 30,
            p50: 800.0,
            p95: 900.0,
            p99: 950.0,
            mean: 820.0,
            stddev: 40.0,
            unit: "ms".into(),
            created_at: "2026-10-19T00:00:00Z".into(),
            meta_json: None,
        };

        storage.benchmarks().insert(&record).unwrap();

        let read = storage
            .benchmarks()
            .latest("click_to_window", "26.3")
            .unwrap()
            .unwrap();
        assert_eq!(read.p50, 800.0);
        assert_eq!(read.samples, 30);
    }

    #[test]
    fn the_table_shows_every_scenario_of_a_metric() {
        // The bug this closes: the table asked for the measurements of
        // the empty scenario, and every measurement of the game lives
        // under a scenario of its own.
        let (_dir, state) = state();

        store_run(
            &state,
            Metric::InGameFps,
            &ml_bench::scenario_without_mod(),
            60.0,
        );
        store_run(
            &state,
            Metric::InGameFps,
            &ml_bench::scenario_of("balanced"),
            120.0,
        );

        let list = latest_benchmarks_of(&state).unwrap();

        assert_eq!(list.records.len(), 2, "the table is not empty");
        let scenarios: Vec<&str> = list
            .records
            .iter()
            .map(|record| record.scenario.as_str())
            .collect();
        assert!(scenarios.contains(&"in_game/off"));
        assert!(scenarios.contains(&"in_game/balanced"));
    }

    #[test]
    fn minlauncher_is_compared_with_tlauncher_samples() {
        let (_dir, state) = state();
        let mut config = state.storage().load_settings().unwrap();
        config.optimization.profile = ml_core::GamePerformanceProfile::Original;
        state.storage().save_settings(&config).unwrap();

        store_run(
            &state,
            Metric::InGameFps,
            &ml_bench::scenario_of("tlauncher"),
            60.0,
        );
        store_run(
            &state,
            Metric::InGameFps,
            &ml_bench::scenario_of("balanced"),
            120.0,
        );

        let comparisons = compare_in_game_of(&state);
        let fps = comparisons
            .comparisons
            .iter()
            .find(|comparison| comparison.metric == "in_game_fps")
            .expect("there is no comparison of the frame rate");

        assert!((fps.optimized - 120.0).abs() < 1e-6);
        assert!((fps.reference - 60.0).abs() < 1e-6);
        assert_eq!(fps.optimized_scenario, "in_game/balanced");
        assert_eq!(fps.reference_scenario, "in_game/tlauncher");

        // Twice the frame rate is a hundred percent better.
        let improvement = fps.improvement_percent.expect("there is no difference");
        assert!((improvement - 100.0).abs() < 1e-6);
        assert_eq!(fps.verdict, Some(Verdict::Met));
    }

    #[test]
    fn there_is_no_comparison_without_both_runs() {
        // A run with the mod alone says nothing: there is no base to
        // compare it against.
        let (_dir, state) = state();

        store_run(
            &state,
            Metric::InGameFps,
            &ml_bench::scenario_of("balanced"),
            120.0,
        );

        let comparisons = compare_in_game_of(&state);
        assert_eq!(comparisons.comparisons.len(), 0, "{comparisons:?}");
    }

    #[test]
    fn the_game_target_is_not_judged_before_thirty_runs_per_side() {
        let (_dir, state) = state();
        store_run(
            &state,
            Metric::InGameFps,
            &ml_bench::scenario_of("tlauncher"),
            60.0,
        );
        store_run_values(
            &state,
            Metric::InGameFps,
            &ml_bench::scenario_of("max_fps"),
            vec![120.0],
        );

        let comparisons = compare_in_game_of(&state);
        let fps = comparisons
            .comparisons
            .iter()
            .find(|comparison| comparison.metric == "in_game_fps")
            .expect("the measurements should still be visible");

        assert_eq!(fps.optimized_samples, 1);
        assert_eq!(fps.reference_samples, 30);
        assert_eq!(fps.improvement_percent, None);
        assert_eq!(fps.verdict, None);
    }
}
