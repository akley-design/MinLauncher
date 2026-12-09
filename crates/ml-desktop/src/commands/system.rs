//! The state of the machine and of the installation.
//!
//! One card of the settings answers the questions a player asks before
//! writing a bug report: is the network of Mojang reachable, is there a
//! Java runtime, what is installed, and which version of the launcher is
//! running.

use std::time::Duration;

use serde::Serialize;
use tauri::State;

use crate::error::IpcResult;
use crate::state::SharedState;

use ml_core::AppPaths;

/// The document the launcher asks Mojang for.
const MANIFEST_URL: &str = "https://launchermeta.mojang.com/mc/game/version_manifest_v2.json";

/// What the card shows.
#[derive(Debug, Serialize)]
pub struct SystemStatus {
    /// Whether the Mojang metadata server answered.
    pub mojang_reachable: bool,
    /// The home of the Java runtime that was found, if any.
    pub java: Option<String>,
    /// How many versions are installed.
    pub installed_versions: i64,
    /// The version of the launcher.
    pub launcher_version: String,
    /// The directory the launcher keeps its data in.
    pub data_dir: String,
}

/// Read the state of the machine.
#[tauri::command]
pub async fn system_status(state: State<'_, SharedState>) -> IpcResult<SystemStatus> {
    let installed_versions =
        i64::try_from(state.storage().versions().list_installed()?.len()).unwrap_or(i64::MAX);

    let mojang_reachable = match reqwest::Client::builder()
        .timeout(Duration::from_secs(3))
        .build()
    {
        Ok(client) => client
            .head(MANIFEST_URL)
            .send()
            .await
            .is_ok_and(|response| response.status().is_success()),
        Err(_) => false,
    };

    let paths = state.paths();
    Ok(SystemStatus {
        mojang_reachable,
        java: find_java(&paths),
        installed_versions,
        launcher_version: ml_core::VERSION.to_string(),
        data_dir: paths.data_dir.to_string_lossy().into_owned(),
    })
}

/// The first Java runtime of the launcher that has an executable.
fn find_java(paths: &AppPaths) -> Option<String> {
    let entries = std::fs::read_dir(&paths.jre_dir).ok()?;
    for entry in entries.flatten() {
        let bin = entry.path().join("bin");
        let executable = if cfg!(windows) {
            bin.join("java.exe")
        } else {
            bin.join("java")
        };
        if executable.is_file() {
            return Some(entry.path().to_string_lossy().into_owned());
        }
    }
    None
}
