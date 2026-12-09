//! Verify and repair the manifest-owned game files of a managed instance.

use std::sync::Arc;
use std::time::{Duration, Instant};

use ml_minecraft::{AssetIndex, InstallLayout, InstallPlan, PlannedFile, VersionJson};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Runtime, State};

use crate::error::{ErrorCode, IpcError, IpcResult};
use crate::state::SharedState;

const REPAIR_EVENT: &str = "minlauncher://repair";

/// A missing or hash-mismatched file found in the selected instance's game version.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RepairIssue {
    /// File name in the shared Minecraft installation.
    pub file_name: String,
    /// Component named by the verified Mojang version metadata.
    pub kind: String,
    /// Expected size when the manifest specifies one.
    pub expected_size: Option<u64>,
}

/// Result of checking one managed instance.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RepairCheck {
    /// Identifier of the checked managed instance.
    pub instance_id: String,
    /// Display name of the checked instance.
    pub instance_name: String,
    /// Minecraft version whose shared files were checked.
    pub version_id: String,
    /// Number of manifest files examined.
    pub checked_files: usize,
    /// Missing or damaged files found during verification.
    pub issues: Vec<RepairIssue>,
}

/// Result of restoring the files that failed verification.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RepairResult {
    /// Identifier of the repaired managed instance.
    pub instance_id: String,
    /// Minecraft version whose files were restored.
    pub version_id: String,
    /// Number of files downloaded to repair the installation.
    pub repaired_files: usize,
    /// Total bytes downloaded during repair.
    pub bytes_downloaded: u64,
}

/// Progress from a repair run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RepairEvent {
    /// Verification and repair have started.
    Started {
        /// Identifier of the managed instance.
        instance_id: String,
        /// Minecraft version being repaired.
        version_id: String,
        /// Number of manifest files to inspect.
        total: usize,
    },
    /// Verification or downloads have made progress.
    Progress {
        /// Identifier of the managed instance.
        instance_id: String,
        /// Minecraft version being repaired.
        version_id: String,
        /// Number of files checked or downloaded so far.
        completed: usize,
        /// Total number of manifest files in the operation.
        total: usize,
        /// Bytes downloaded so far.
        bytes: u64,
    },
    /// Verification and repair finished successfully.
    Finished {
        /// Identifier of the managed instance.
        instance_id: String,
        /// Minecraft version that was checked.
        version_id: String,
        /// Number of files restored.
        repaired_files: usize,
        /// Total bytes downloaded.
        bytes: u64,
    },
    /// Verification or repair stopped after an error.
    Failed {
        /// Identifier of the managed instance.
        instance_id: String,
        /// Minecraft version being repaired.
        version_id: String,
        /// Error text suitable for the operation status display.
        message: String,
    },
}

/// Check the shared game files required by a managed instance.
#[tauri::command]
pub async fn check_instance_files(
    instance_id: String,
    state: State<'_, SharedState>,
) -> IpcResult<RepairCheck> {
    let _activity = state.begin_activity()?;
    let instance = read_instance(&state, &instance_id)?;
    let (version, _index, all, broken) = build_plans(&state, &instance.version_id).await?;
    let broken_paths: std::collections::HashSet<std::path::PathBuf> = broken
        .files
        .iter()
        .map(|file| file.target.clone())
        .collect();
    let issues = all
        .files
        .iter()
        .filter(|file| broken_paths.contains(&file.target))
        .map(issue_of)
        .collect();
    Ok(RepairCheck {
        instance_id: instance.id,
        instance_name: instance.name,
        version_id: version.id,
        checked_files: all.files.len(),
        issues,
    })
}

/// Restore missing and damaged game files for one managed instance.
#[tauri::command]
#[allow(clippy::too_many_lines)] // The repair plan and its progress are one transaction.
pub async fn repair_instance_files<R: Runtime>(
    app: AppHandle<R>,
    instance_id: String,
    state: State<'_, SharedState>,
) -> IpcResult<RepairResult> {
    let _activity = state.begin_activity()?;
    if state.running().is_some() {
        return Err(IpcError::invalid(
            "close the running game before repairing its files",
        ));
    }
    let instance = read_instance(&state, &instance_id)?;
    let (version, index, _all, plan) = build_plans(&state, &instance.version_id).await?;
    let total = plan.files.len();
    let _ = app.emit(
        REPAIR_EVENT,
        RepairEvent::Started {
            instance_id: instance.id.clone(),
            version_id: version.id.clone(),
            total,
        },
    );
    if plan.is_empty() {
        return Ok(RepairResult {
            instance_id: instance.id,
            version_id: version.id,
            repaired_files: 0,
            bytes_downloaded: 0,
        });
    }

    let service = state.service_clone();
    let throttle = Arc::new(parking_lot::Mutex::new(
        Instant::now()
            .checked_sub(Duration::from_secs(1))
            .unwrap_or_else(Instant::now),
    ));
    let callback_app = app.clone();
    let callback_instance = instance.id.clone();
    let callback_version = version.id.clone();
    let callback_throttle = Arc::clone(&throttle);
    let progress: ml_minecraft::ProgressCallback = Arc::new(move |progress| {
        let mut last = callback_throttle.lock();
        if progress.completed < progress.total && last.elapsed() < Duration::from_millis(100) {
            return;
        }
        *last = Instant::now();
        let _ = callback_app.emit(
            REPAIR_EVENT,
            RepairEvent::Progress {
                instance_id: callback_instance.clone(),
                version_id: callback_version.clone(),
                completed: progress.completed,
                total: progress.total,
                bytes: progress.bytes,
            },
        );
    });
    let downloaded = service
        .install_with_progress(&plan, progress)
        .await
        .map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Network,
                "cannot restore game files",
                error.to_string(),
            )
        })?;
    if !downloaded.is_success() {
        let details = downloaded
            .failed
            .iter()
            .map(|(url, reason)| format!("{url}: {reason}"))
            .collect::<Vec<_>>()
            .join("; ");
        let error = IpcError::with_detail(
            ErrorCode::Network,
            "some files could not be restored",
            details,
        );
        let _ = app.emit(
            REPAIR_EVENT,
            RepairEvent::Failed {
                instance_id: instance.id,
                version_id: version.id,
                message: error.message.clone(),
            },
        );
        return Err(error);
    }

    // Check again against the same remote manifest before reporting success.
    let remaining = ml_minecraft::install::plan_install(
        &version,
        &InstallLayout::new(state.paths(), state.platform()),
        &index,
    )
    .map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Storage,
            "cannot verify repaired files",
            error.to_string(),
        )
    })?;
    if !remaining.is_empty() {
        return Err(IpcError::with_detail(
            ErrorCode::Storage,
            "repair finished but some files still fail verification",
            remaining
                .files
                .iter()
                .map(|file| file.target.display().to_string())
                .collect::<Vec<_>>()
                .join("; "),
        ));
    }

    let result = RepairResult {
        instance_id: instance.id.clone(),
        version_id: version.id.clone(),
        repaired_files: downloaded
            .completed
            .iter()
            .filter(|outcome| !outcome.skipped)
            .count(),
        bytes_downloaded: downloaded.bytes,
    };
    let _ = app.emit(
        REPAIR_EVENT,
        RepairEvent::Finished {
            instance_id: result.instance_id.clone(),
            version_id: result.version_id.clone(),
            repaired_files: result.repaired_files,
            bytes: result.bytes_downloaded,
        },
    );
    Ok(result)
}

fn read_instance(state: &SharedState, instance_id: &str) -> IpcResult<ml_storage::Instance> {
    state
        .storage()
        .instances()
        .get(instance_id)
        .map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Storage,
                "cannot read the selected instance",
                error.to_string(),
            )
        })?
        .ok_or_else(|| IpcError::not_found("the selected instance no longer exists"))
}

async fn build_plans(
    state: &SharedState,
    version_id: &str,
) -> IpcResult<(VersionJson, AssetIndex, InstallPlan, InstallPlan)> {
    let mut service = state.service_clone();
    let manifest = service.manifest().await.map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Network,
            "cannot fetch the trusted Minecraft manifest",
            error.to_string(),
        )
    })?;
    let version = service
        .version(&manifest, version_id)
        .await
        .map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Network,
                "cannot fetch trusted version metadata",
                error.to_string(),
            )
        })?;
    let index = service.asset_index(&version).await.map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Network,
            "cannot fetch the trusted asset index",
            error.to_string(),
        )
    })?;
    let layout = InstallLayout::new(state.paths(), state.platform());
    let all =
        ml_minecraft::install::plan_install_all(&version, &layout, &index).map_err(|error| {
            IpcError::with_detail(
                ErrorCode::InvalidInput,
                "cannot build the game file inventory",
                error.to_string(),
            )
        })?;
    let broken =
        ml_minecraft::install::plan_install(&version, &layout, &index).map_err(|error| {
            IpcError::with_detail(
                ErrorCode::InvalidInput,
                "cannot check the game files",
                error.to_string(),
            )
        })?;
    Ok((version, index, all, broken))
}

fn issue_of(file: &PlannedFile) -> RepairIssue {
    RepairIssue {
        file_name: file
            .target
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned(),
        kind: format!("{:?}", file.kind).to_ascii_lowercase(),
        expected_size: file.size.map(i64::cast_unsigned),
    }
}
