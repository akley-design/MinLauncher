//! Per-instance `MinBoost` recommendations and settings.

use std::collections::BTreeSet;
#[cfg(windows)]
use std::process::{Command, Stdio};
#[cfg(windows)]
use std::sync::OnceLock;
#[cfg(windows)]
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(windows)]
use std::time::{Duration, Instant};

use ml_bench::minboost::{HeapMeasurement, HeapRecommendation};
use ml_bench::minboost::{JvmFlagMeasurement, JvmFlagPair, JvmFlagRecommendation};
use ml_storage::Instance;
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::error::{ErrorCode, IpcError, IpcResult};
use crate::state::SharedState;

/// JVM overrides saved with one managed game instance.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct InstanceJvmSettings {
    pub(crate) max_heap: String,
    pub(crate) min_heap: String,
    pub(crate) extra_args: Vec<String>,
}

/// A recommendation and the amount of matching local evidence behind it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MinBoostHeapRecommendation {
    /// Recommendation, absent until enough compatible measurements exist.
    pub recommendation: Option<HeapRecommendation>,
    /// Matching runs on this instance and hardware.
    pub compatible_runs: usize,
    /// Distinct explicit heap sizes among those runs.
    pub heap_candidates: usize,
    /// Minimum repeated runs required for each heap size.
    pub required_runs_per_candidate: usize,
    /// Whether the selected benchmark has enough hardware metadata to compare safely.
    pub hardware_identity_complete: bool,
}

/// Evidence for automatically selecting the measured JVM flag profile.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MinBoostFlagsRecommendation {
    /// Statistical recommendation, absent without enough stable evidence.
    pub recommendation: Option<JvmFlagRecommendation>,
    /// Runs with the same instance, game, settings and hardware.
    pub compatible_runs: usize,
    /// Adjacent baseline/candidate pairs available for analysis, up to 30.
    pub compatible_pairs: usize,
    /// Whether the selected benchmark has enough hardware metadata to compare safely.
    pub hardware_identity_complete: bool,
}

/// Hardware identity used to avoid comparing runs from different PCs.
#[derive(Debug, Deserialize, PartialEq, Eq)]
struct HardwareIdentity {
    os: String,
    architecture: String,
    cpu_threads: usize,
    #[serde(default)]
    cpu_model: Option<String>,
    total_memory_mib: Option<u64>,
    #[serde(default)]
    gpu_adapters: Option<Vec<GpuAdapterIdentity>>,
}

/// Display adapter identity used to keep recommendations tied to the same GPU driver.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "PascalCase")]
pub(crate) struct GpuAdapterIdentity {
    name: String,
    driver_version: String,
}

impl HardwareIdentity {
    fn is_sufficient_for_windows_recommendation(&self) -> bool {
        self.cpu_model
            .as_ref()
            .is_some_and(|model| !model.trim().is_empty())
            && self.gpu_adapters.as_ref().is_some_and(|adapters| {
                !adapters.is_empty()
                    && adapters.iter().all(|adapter| {
                        !adapter.name.trim().is_empty() && !adapter.driver_version.trim().is_empty()
                    })
            })
    }
}

#[cfg(windows)]
static GPU_ADAPTERS: OnceLock<Vec<GpuAdapterIdentity>> = OnceLock::new();
#[cfg(windows)]
static GPU_ADAPTER_QUERY_RUNNING: AtomicBool = AtomicBool::new(false);

fn parse_gpu_adapters(json: &[u8]) -> Result<Vec<GpuAdapterIdentity>, String> {
    let adapters: Vec<GpuAdapterIdentity> = serde_json::from_slice(json)
        .map_err(|error| format!("cannot parse GPU metadata: {error}"))?;
    if adapters
        .iter()
        .any(|adapter| adapter.name.trim().is_empty() || adapter.driver_version.trim().is_empty())
    {
        return Err("GPU metadata is missing an adapter name or driver version".into());
    }
    Ok(adapters)
}

/// Read installed display adapter names and driver versions through local Windows CIM.
#[cfg(windows)]
pub(crate) fn detect_gpu_adapters() -> Result<Vec<GpuAdapterIdentity>, String> {
    use std::os::windows::process::CommandExt;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const TIMEOUT: Duration = Duration::from_secs(5);
    let script = "$ErrorActionPreference='Stop'; $adapters = @(Get-CimInstance -ClassName Win32_VideoController -Property Name,DriverVersion | Select-Object Name,DriverVersion); ConvertTo-Json -InputObject $adapters -Compress";
    let mut child = Command::new("powershell.exe")
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            script,
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("cannot start Windows CIM query: {error}"))?;
    let deadline = Instant::now() + TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => {
                let output = child
                    .wait_with_output()
                    .map_err(|error| format!("cannot read Windows CIM result: {error}"))?;
                if !output.status.success() {
                    let message = String::from_utf8_lossy(&output.stderr).trim().to_string();
                    return Err(if message.is_empty() {
                        format!("Windows CIM query exited with {}", output.status)
                    } else {
                        message
                    });
                }
                let adapters = parse_gpu_adapters(&output.stdout)?;
                if adapters.is_empty() {
                    return Err("Windows CIM reported no display adapters".into());
                }
                return Ok(adapters);
            }
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(20));
            }
            Ok(None) => {
                if let Err(error) = child.kill() {
                    tracing::error!("cannot stop timed-out Windows CIM query: {error}");
                }
                if let Err(error) = child.wait() {
                    tracing::error!("cannot reap timed-out Windows CIM query: {error}");
                }
                return Err("Windows CIM query timed out after five seconds".into());
            }
            Err(error) => {
                if let Err(kill_error) = child.kill() {
                    tracing::error!("cannot stop failed Windows CIM query: {kill_error}");
                }
                if let Err(wait_error) = child.wait() {
                    tracing::error!("cannot reap failed Windows CIM query: {wait_error}");
                }
                return Err(format!("cannot wait for Windows CIM query: {error}"));
            }
        }
    }
}

/// Start GPU discovery in the background so it does not extend game startup.
#[cfg(windows)]
pub(crate) fn prefetch_gpu_adapters() {
    if GPU_ADAPTERS.get().is_some()
        || GPU_ADAPTER_QUERY_RUNNING
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
    {
        return;
    }
    if let Err(error) = std::thread::Builder::new()
        .name("minlauncher-gpu-discovery".into())
        .spawn(|| {
            match detect_gpu_adapters() {
                Ok(adapters) => {
                    let _ = GPU_ADAPTERS.set(adapters);
                }
                Err(error) => tracing::warn!("cannot discover GPU identity: {error}"),
            }
            GPU_ADAPTER_QUERY_RUNNING.store(false, Ordering::Release);
        })
    {
        GPU_ADAPTER_QUERY_RUNNING.store(false, Ordering::Release);
        tracing::warn!("cannot start GPU discovery thread: {error}");
    }
}

/// Return GPU identity only after the background discovery has completed.
#[cfg(windows)]
pub(crate) fn gpu_adapters_for_benchmark() -> Option<Vec<GpuAdapterIdentity>> {
    if let Some(adapters) = GPU_ADAPTERS.get() {
        return Some(adapters.clone());
    }
    prefetch_gpu_adapters();
    None
}

#[cfg(not(windows))]
pub(crate) fn gpu_adapters_for_benchmark() -> Option<Vec<GpuAdapterIdentity>> {
    None
}

/// Compute a measured, hardware-specific heap suggestion for an instance.
#[tauri::command]
pub fn recommend_instance_heap(
    instance_id: String,
    state: State<'_, SharedState>,
) -> IpcResult<MinBoostHeapRecommendation> {
    let instance = state
        .storage()
        .instances()
        .get(&instance_id)
        .map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Storage,
                "cannot read the instance",
                error.to_string(),
            )
        })?
        .ok_or_else(|| IpcError::not_found("the selected instance no longer exists"))?;
    recommend_heap_for_instance(state.storage(), &instance)
}

/// Compute the recommendation shared by the command and automatic launch path.
pub(crate) fn recommend_heap_for_instance(
    storage: &ml_storage::Storage,
    instance: &Instance,
) -> IpcResult<MinBoostHeapRecommendation> {
    let runs = storage
        .benchmarks()
        .list_runs_for_instance(&instance.id, 500)
        .map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Storage,
                "cannot read MinBoost measurements",
                error.to_string(),
            )
        })?;
    let Some(latest) = runs
        .iter()
        .find(|run| run.is_valid && run.game_version == instance.version_id)
    else {
        return Ok(no_recommendation(0, 0));
    };
    // Older benchmark records did not contain a stable hardware identity.
    // They remain visible in history, but cannot safely drive a recommendation.
    let Ok(latest_hardware) = serde_json::from_str::<HardwareIdentity>(&latest.hardware_json)
    else {
        return Ok(no_recommendation(0, 0));
    };
    if cfg!(windows) && !latest_hardware.is_sufficient_for_windows_recommendation() {
        return Ok(no_recommendation(0, 0));
    }
    let matching: Vec<_> = runs
        .iter()
        .filter(|run| {
            run.is_valid
                && run.compatibility_key == latest.compatibility_key
                && serde_json::from_str::<HardwareIdentity>(&run.hardware_json)
                    .is_ok_and(|identity| identity == latest_hardware)
        })
        .collect();
    let samples: Vec<_> = matching
        .iter()
        .filter_map(|run| {
            Some(HeapMeasurement {
                heap_limit_mib: run.heap_limit_mib?,
                average_fps: run.average_fps,
                one_percent_low_fps: run.one_percent_low_fps,
                peak_heap_mib: run.peak_heap_mib,
            })
        })
        .collect();
    let heap_candidates = samples
        .iter()
        .map(|sample| sample.heap_limit_mib)
        .collect::<BTreeSet<_>>()
        .len();
    let recommendation = latest_hardware
        .total_memory_mib
        .and_then(|total_memory| ml_bench::minboost::recommend_heap(&samples, total_memory));

    Ok(MinBoostHeapRecommendation {
        recommendation,
        compatible_runs: samples.len(),
        heap_candidates,
        required_runs_per_candidate: 3,
        hardware_identity_complete: true,
    })
}

/// Compare the latest 30 adjacent default/measured pairs for the same scene and PC.
#[allow(clippy::too_many_lines)] // The comparison and its explanation are one decision.
pub(crate) fn recommend_flags_for_instance(
    storage: &ml_storage::Storage,
    instance: &Instance,
) -> IpcResult<MinBoostFlagsRecommendation> {
    let runs = storage
        .benchmarks()
        .list_runs_for_instance(&instance.id, 500)
        .map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Storage,
                "cannot read JVM profile measurements",
                error.to_string(),
            )
        })?;
    let Some(latest) = runs
        .iter()
        .find(|run| run.is_valid && run.game_version == instance.version_id)
    else {
        return Ok(MinBoostFlagsRecommendation {
            recommendation: None,
            compatible_runs: 0,
            compatible_pairs: 0,
            hardware_identity_complete: false,
        });
    };
    let Ok(hardware) = serde_json::from_str::<HardwareIdentity>(&latest.hardware_json) else {
        return Ok(MinBoostFlagsRecommendation {
            recommendation: None,
            compatible_runs: 0,
            compatible_pairs: 0,
            hardware_identity_complete: false,
        });
    };
    if cfg!(windows) && !hardware.is_sufficient_for_windows_recommendation() {
        return Ok(MinBoostFlagsRecommendation {
            recommendation: None,
            compatible_runs: 0,
            compatible_pairs: 0,
            hardware_identity_complete: false,
        });
    }
    let mut matching: Vec<_> = runs
        .iter()
        .filter(|run| {
            run.is_valid
                && run.game_version == instance.version_id
                && run.comparison_key == latest.comparison_key
                && run.flags_profile != "unknown"
                && serde_json::from_str::<HardwareIdentity>(&run.hardware_json)
                    .is_ok_and(|id| id == hardware)
        })
        .collect();
    matching.reverse();
    let compatible_runs = matching.len();
    let profiles: Vec<_> = matching
        .iter()
        .map(|run| run.flags_profile.as_str())
        .collect();
    let compatible_pairs = count_compatible_flag_pairs(&profiles).min(30);
    if matching.len() < 60 {
        return Ok(MinBoostFlagsRecommendation {
            recommendation: None,
            compatible_runs,
            compatible_pairs,
            hardware_identity_complete: true,
        });
    }
    let sample = &matching[matching.len() - 60..];
    let mut pairs = Vec::with_capacity(30);
    for chunk in sample.as_chunks::<2>().0 {
        let (baseline, candidate) = match (
            chunk[0].flags_profile.as_str(),
            chunk[1].flags_profile.as_str(),
        ) {
            ("default", "measured") => (chunk[0], chunk[1]),
            ("measured", "default") => (chunk[1], chunk[0]),
            _ => {
                return Ok(MinBoostFlagsRecommendation {
                    recommendation: None,
                    compatible_runs,
                    compatible_pairs,
                    hardware_identity_complete: true,
                });
            }
        };
        pairs.push(JvmFlagPair {
            baseline: JvmFlagMeasurement {
                average_fps: baseline.average_fps,
                one_percent_low_fps: baseline.one_percent_low_fps,
                startup_ms: baseline.startup_ms,
                peak_rss_mib: baseline.peak_rss_mib,
            },
            candidate: JvmFlagMeasurement {
                average_fps: candidate.average_fps,
                one_percent_low_fps: candidate.one_percent_low_fps,
                startup_ms: candidate.startup_ms,
                peak_rss_mib: candidate.peak_rss_mib,
            },
        });
    }
    Ok(MinBoostFlagsRecommendation {
        recommendation: ml_bench::minboost::recommend_jvm_profile(&pairs),
        compatible_runs,
        compatible_pairs,
        hardware_identity_complete: true,
    })
}

fn count_compatible_flag_pairs(profiles: &[&str]) -> usize {
    profiles
        .as_chunks::<2>()
        .0
        .iter()
        .filter(|pair| {
            matches!(
                (pair[0], pair[1]),
                ("default", "measured") | ("measured", "default")
            )
        })
        .count()
}

/// Compute the automatic JVM profile recommendation for one managed instance.
#[tauri::command]
pub fn recommend_instance_flags(
    instance_id: String,
    state: State<'_, SharedState>,
) -> IpcResult<MinBoostFlagsRecommendation> {
    let instance = state
        .storage()
        .instances()
        .get(&instance_id)
        .map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Storage,
                "cannot read the instance",
                error.to_string(),
            )
        })?
        .ok_or_else(|| IpcError::not_found("the selected instance no longer exists"))?;
    recommend_flags_for_instance(state.storage(), &instance)
}

/// Save or clear the explicit maximum heap for one instance.
#[tauri::command]
pub fn set_instance_heap_limit(
    instance_id: String,
    heap_limit_mib: Option<u32>,
    state: State<'_, SharedState>,
) -> IpcResult<Instance> {
    if let Some(limit) = heap_limit_mib
        && (!(512..=65_536).contains(&limit) || limit % 256 != 0)
    {
        return Err(IpcError::invalid(
            "heap size must be 512–65536 MiB in 256 MiB steps",
        ));
    }
    let storage = state.storage();
    let mut instance = storage
        .instances()
        .get(&instance_id)
        .map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Storage,
                "cannot read the instance",
                error.to_string(),
            )
        })?
        .ok_or_else(|| IpcError::not_found("the selected instance no longer exists"))?;
    let mut settings: InstanceJvmSettings = instance
        .jvm_args
        .as_deref()
        .map(serde_json::from_str)
        .transpose()
        .map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Storage,
                "instance JVM settings are invalid",
                error.to_string(),
            )
        })?
        .unwrap_or_default();
    settings.max_heap = heap_limit_mib.map_or_else(String::new, |mib| format!("{mib}M"));
    instance.jvm_args = if settings == InstanceJvmSettings::default() {
        None
    } else {
        Some(serde_json::to_string(&settings).map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Storage,
                "cannot encode instance JVM settings",
                error.to_string(),
            )
        })?)
    };
    storage.instances().upsert(&instance).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Storage,
            "cannot save the instance heap",
            error.to_string(),
        )
    })?;
    Ok(instance)
}

fn no_recommendation(compatible_runs: usize, heap_candidates: usize) -> MinBoostHeapRecommendation {
    MinBoostHeapRecommendation {
        recommendation: None,
        compatible_runs,
        heap_candidates,
        required_runs_per_candidate: 3,
        hardware_identity_complete: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ml_core::AppPaths;
    use ml_storage::{BenchmarkRun, Storage};

    fn storage_and_instance() -> (tempfile::TempDir, Storage, Instance) {
        let directory = tempfile::tempdir().unwrap();
        let paths = AppPaths::new(
            directory.path().join("data"),
            directory.path().join("cache"),
        );
        let storage = Storage::open(&paths).unwrap();
        let instance = Instance {
            id: "test-instance".into(),
            version_id: "1.21.1".into(),
            name: "Test instance".into(),
            game_dir: directory.path().join("game").to_string_lossy().into_owned(),
            java_path: None,
            jvm_args: None,
            created_at: "2026-11-09T00:00:00Z".into(),
        };
        storage.instances().upsert(&instance).unwrap();
        (directory, storage, instance)
    }

    fn benchmark_run(id: &str, created_at: &str) -> BenchmarkRun {
        BenchmarkRun {
            id: id.into(),
            instance_id: Some("test-instance".into()),
            game_version: "1.21.1".into(),
            scene: "same-world-camera".into(),
            loader: "fabric".into(),
            java_version: "21".into(),
            resolution_width: 1280,
            resolution_height: 720,
            graphics_profile: "original".into(),
            mods_fingerprint: "mods".into(),
            options_fingerprint: "options".into(),
            compatibility_key: "compatibility".into(),
            flags_profile: "unknown".into(),
            comparison_key: "comparison".into(),
            campaign_id: None,
            campaign_pair_index: None,
            is_valid: true,
            invalid_reason: None,
            average_fps: 100.0,
            one_percent_low_fps: 60.0,
            peak_rss_mib: 3000.0,
            peak_heap_mib: 1800.0,
            startup_ms: 10000.0,
            frames: 3000,
            hardware_json: r#"{"os":"windows","architecture":"x86_64","cpu_threads":8,"cpu_model":"Test CPU","total_memory_mib":16384,"gpu_adapters":[{"Name":"Test GPU","DriverVersion":"1.0"}]}"#.into(),
            created_at: created_at.into(),
            heap_limit_mib: Some(4096),
        }
    }

    #[test]
    fn flag_pair_count_only_counts_adjacent_runs_with_opposite_profiles() {
        assert_eq!(
            count_compatible_flag_pairs(&["default", "measured", "measured", "default", "default"]),
            2
        );
    }

    #[test]
    fn excluded_newer_runs_do_not_replace_flag_evidence_or_increase_its_count() {
        let (_directory, storage, instance) = storage_and_instance();
        let mut baseline = benchmark_run("baseline", "2026-11-09T10:00:00Z");
        baseline.flags_profile = "default".into();
        storage.benchmarks().insert_run(&baseline).unwrap();
        let mut measured = benchmark_run("measured", "2026-11-09T10:01:00Z");
        measured.flags_profile = "measured".into();
        storage.benchmarks().insert_run(&measured).unwrap();
        let mut excluded = benchmark_run("excluded", "2026-11-09T10:02:00Z");
        excluded.flags_profile = "measured".into();
        excluded.comparison_key = "different-settings".into();
        excluded.is_valid = false;
        excluded.invalid_reason = Some("camera moved".into());
        storage.benchmarks().insert_run(&excluded).unwrap();

        let recommendation = recommend_flags_for_instance(&storage, &instance).unwrap();

        assert_eq!(recommendation.compatible_runs, 2);
        assert_eq!(recommendation.compatible_pairs, 1);
    }

    #[test]
    fn excluded_runs_do_not_count_as_heap_measurements() {
        let (_directory, storage, instance) = storage_and_instance();
        for (index, heap_limit_mib) in [2048, 4096, 6144].into_iter().enumerate() {
            let mut run = benchmark_run(
                &format!("heap-{index}"),
                &format!("2026-11-09T10:0{index}:00Z"),
            );
            run.heap_limit_mib = Some(heap_limit_mib);
            storage.benchmarks().insert_run(&run).unwrap();
        }
        let mut excluded = benchmark_run("heap-excluded", "2026-11-09T10:04:00Z");
        excluded.heap_limit_mib = Some(8192);
        excluded.is_valid = false;
        excluded.invalid_reason = Some("incomplete measurement".into());
        storage.benchmarks().insert_run(&excluded).unwrap();

        let recommendation = recommend_heap_for_instance(&storage, &instance).unwrap();

        assert_eq!(recommendation.compatible_runs, 3);
        assert_eq!(recommendation.heap_candidates, 3);
    }

    #[test]
    fn hardware_identity_ignores_dynamic_available_memory() {
        let a: HardwareIdentity = serde_json::from_str(
            r#"{"os":"windows","architecture":"x86_64","cpu_threads":16,"cpu_model":"Example CPU","total_memory_mib":32768,"available_memory_mib":12000}"#,
        )
        .unwrap();
        let b: HardwareIdentity = serde_json::from_str(
            r#"{"os":"windows","architecture":"x86_64","cpu_threads":16,"cpu_model":"Example CPU","total_memory_mib":32768,"available_memory_mib":9000}"#,
        )
        .unwrap();
        assert_eq!(a, b);
    }

    #[test]
    fn hardware_identity_separates_different_cpu_models() {
        let a: HardwareIdentity = serde_json::from_str(
            r#"{"os":"windows","architecture":"x86_64","cpu_threads":16,"cpu_model":"CPU A","total_memory_mib":32768}"#,
        )
        .unwrap();
        let b: HardwareIdentity = serde_json::from_str(
            r#"{"os":"windows","architecture":"x86_64","cpu_threads":16,"cpu_model":"CPU B","total_memory_mib":32768}"#,
        )
        .unwrap();
        assert_ne!(a, b);
    }

    #[test]
    fn hardware_identity_separates_different_gpu_adapters_and_drivers() {
        let amd: HardwareIdentity = serde_json::from_str(
            r#"{"os":"windows","architecture":"x86_64","cpu_threads":16,"cpu_model":"Example CPU","total_memory_mib":32768,"gpu_adapters":[{"Name":"AMD Radeon Graphics","DriverVersion":"31.0.1"}]}"#,
        )
        .unwrap();
        let nvidia: HardwareIdentity = serde_json::from_str(
            r#"{"os":"windows","architecture":"x86_64","cpu_threads":16,"cpu_model":"Example CPU","total_memory_mib":32768,"gpu_adapters":[{"Name":"NVIDIA GeForce","DriverVersion":"31.0.1"}]}"#,
        )
        .unwrap();
        let newer_driver: HardwareIdentity = serde_json::from_str(
            r#"{"os":"windows","architecture":"x86_64","cpu_threads":16,"cpu_model":"Example CPU","total_memory_mib":32768,"gpu_adapters":[{"Name":"AMD Radeon Graphics","DriverVersion":"31.0.2"}]}"#,
        )
        .unwrap();

        assert_ne!(amd, nvidia);
        assert_ne!(amd, newer_driver);
    }

    #[test]
    fn windows_automatic_recommendations_require_cpu_and_gpu_identity() {
        let incomplete: HardwareIdentity = serde_json::from_str(
            r#"{"os":"windows","architecture":"x86_64","cpu_threads":16,"cpu_model":"Example CPU","total_memory_mib":32768}"#,
        )
        .unwrap();
        let complete: HardwareIdentity = serde_json::from_str(
            r#"{"os":"windows","architecture":"x86_64","cpu_threads":16,"cpu_model":"Example CPU","total_memory_mib":32768,"gpu_adapters":[{"Name":"Example GPU","DriverVersion":"1.2.3"}]}"#,
        )
        .unwrap();

        assert!(!incomplete.is_sufficient_for_windows_recommendation());
        assert!(complete.is_sufficient_for_windows_recommendation());
    }

    #[cfg(windows)]
    #[test]
    fn detects_a_named_gpu_and_driver_through_local_windows_cim() {
        let adapters = detect_gpu_adapters().expect("Windows CIM should report a GPU");
        assert_ne!(adapters.len(), 0);
        assert!(
            adapters
                .iter()
                .all(|adapter| !adapter.name.trim().is_empty())
        );
    }

    #[test]
    fn parses_gpu_metadata_from_the_windows_cim_json_shape() {
        let adapters = parse_gpu_adapters(
            br#"[{"Name":"AMD Radeon(TM) Graphics","DriverVersion":"31.0.21925.1001"}]"#,
        )
        .unwrap();

        assert_eq!(adapters.len(), 1);
        assert_eq!(adapters[0].name, "AMD Radeon(TM) Graphics");
        assert_eq!(adapters[0].driver_version, "31.0.21925.1001");
    }

    #[test]
    fn rejects_invalid_gpu_metadata_instead_of_treating_it_as_a_detected_adapter() {
        assert!(parse_gpu_adapters(br#"[{"DriverVersion":"31.0"}]"#).is_err());
        assert!(parse_gpu_adapters(br#"[{"Name":"Example GPU"}]"#).is_err());
        assert!(parse_gpu_adapters(b"not-json").is_err());
    }
}
