//! The log of a running game.
//!
//! The game writes its own log into `logs/latest.log` of its directory;
//! the launcher only reads the tail of it. The whole file is never read:
//! a session that ran for hours has a log of hundreds of megabytes, and
//! a screen that shows the last two hundred lines does not need them.

use std::io::{Read, Seek, SeekFrom};

use serde::Serialize;
use tauri::State;

use crate::error::{ErrorCode, IpcError, IpcResult};
use crate::state::SharedState;

/// How much of the end of the file is read.
const TAIL_BYTES: u64 = 512 * 1024;

/// The number of lines the screen asks for by default.
const DEFAULT_LINES: u32 = 200;

/// The most lines one answer carries.
const MAX_LINES: u32 = 500;

/// The log of one instance, as the screen shows it.
#[derive(Debug, Serialize)]
pub struct LogView {
    /// The file the lines came from.
    pub path: String,
    /// The last lines of the file, oldest first.
    pub lines: Vec<String>,
}

/// Read the tail of the log of an instance, or of the default game
/// directory when no instance is named.
#[tauri::command]
pub fn read_instance_log(
    instance_id: Option<String>,
    lines: Option<u32>,
    state: State<'_, SharedState>,
) -> IpcResult<LogView> {
    let directory = match instance_id.as_deref() {
        Some(id) => crate::commands::private_instance_dir(&state, id)?,
        None => state.paths().instance_dir("default"),
    };
    let path = directory.join("logs").join("latest.log");
    let wanted = lines.unwrap_or(DEFAULT_LINES).clamp(1, MAX_LINES) as usize;

    if !path.is_file() {
        return Ok(LogView {
            path: path.to_string_lossy().into_owned(),
            lines: Vec::new(),
        });
    }

    let mut file = std::fs::File::open(&path).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Storage,
            "cannot open the log of the game",
            error.to_string(),
        )
    })?;
    let length = file
        .metadata()
        .map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Storage,
                "cannot read the size of the log",
                error.to_string(),
            )
        })?
        .len();
    let start = length.saturating_sub(TAIL_BYTES);
    file.seek(SeekFrom::Start(start)).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Storage,
            "cannot seek in the log of the game",
            error.to_string(),
        )
    })?;

    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Storage,
            "cannot read the log of the game",
            error.to_string(),
        )
    })?;

    // A tail that starts in the middle of a line starts with half a line,
    // and half a line is not worth showing.
    let text = String::from_utf8_lossy(&bytes);
    let mut lines: Vec<String> = text
        .lines()
        .map(|line| line.trim_end_matches('\r').to_owned())
        .collect();
    if start > 0 && !lines.is_empty() {
        lines.remove(0);
    }
    if lines.len() > wanted {
        lines.drain(..lines.len() - wanted);
    }

    Ok(LogView {
        path: path.to_string_lossy().into_owned(),
        lines,
    })
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use tauri::Manager;

    use super::*;
    use ml_storage::Instance;

    fn app() -> tauri::App<tauri::test::MockRuntime> {
        let temp = tempfile::tempdir().unwrap();
        let paths = ml_core::AppPaths::new(temp.path().join("data"), temp.path().join("cache"));
        paths.ensure_dirs().unwrap();
        std::mem::forget(temp);
        let platform = ml_core::Platform::new(ml_core::OsName::Windows, ml_core::OsArch::X86_64);
        let state = Arc::new(crate::state::AppState::new(paths, platform).unwrap());
        let instance_id = "log-instance";
        let directory = state.paths().instance_dir(instance_id);
        std::fs::create_dir_all(directory.join("logs")).unwrap();
        std::fs::write(directory.join("logs/latest.log"), "first\nsecond\nthird\n").unwrap();
        state
            .storage()
            .instances()
            .upsert(&Instance {
                id: instance_id.into(),
                version_id: "1.21.4".into(),
                name: "Log".into(),
                game_dir: directory.to_string_lossy().into_owned(),
                java_path: None,
                jvm_args: None,
                created_at: "2026-11-25T00:00:00Z".into(),
            })
            .unwrap();
        tauri::test::mock_builder()
            .manage(state)
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap()
    }

    #[test]
    fn the_tail_of_the_log_is_returned() {
        let app = app();
        let view = read_instance_log(
            Some("log-instance".into()),
            Some(2),
            app.state::<SharedState>(),
        )
        .unwrap();
        assert_eq!(view.lines, ["second", "third"]);
        assert!(view.path.ends_with("latest.log"));
    }

    #[test]
    fn a_missing_log_is_an_empty_answer() {
        let app = app();
        let directory = app
            .state::<SharedState>()
            .paths()
            .instance_dir("log-instance");
        std::fs::remove_file(directory.join("logs/latest.log")).unwrap();
        let view = read_instance_log(
            Some("log-instance".into()),
            None,
            app.state::<SharedState>(),
        )
        .unwrap();
        assert_eq!(view.lines.len(), 0);
    }
}
