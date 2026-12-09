//! The servers the player keeps in the launcher.
//!
//! The list itself is a table; the answer of a server is not: a ping is
//! a connection, a request and a timeout, so it is asked when the screen
//! is open and never cached in the database.

use tauri::State;
use uuid::Uuid;

use crate::error::{ErrorCode, IpcError, IpcResult};
use crate::state::SharedState;

use ml_minecraft::server_list_ping::{self, ServerAddress, ServerStatus};
use ml_storage::ServerEntry;

/// The longest name the list accepts.
const MAX_NAME_CHARS: usize = 48;

/// The servers of the player, pinned ones first.
#[tauri::command]
pub fn list_servers(state: State<'_, SharedState>) -> IpcResult<Vec<ServerEntry>> {
    Ok(state.storage().servers().list()?)
}

/// Add a server to the list.
#[tauri::command]
pub fn add_server(
    name: String,
    address: String,
    state: State<'_, SharedState>,
) -> IpcResult<ServerEntry> {
    let name = validate_name(&name)?;
    let address = ServerAddress::parse(&address)?;
    let entry = ServerEntry {
        id: Uuid::new_v4().to_string(),
        name,
        address: address.canonical(),
        favorite: false,
        created_at: ml_storage::now_iso8601(),
    };
    state.storage().servers().add(&entry)?;
    Ok(entry)
}

/// Remove a server from the list.
#[tauri::command]
pub fn remove_server(id: String, state: State<'_, SharedState>) -> IpcResult<()> {
    if state.storage().servers().remove(&id)? {
        Ok(())
    } else {
        Err(IpcError::not_found("this server is no longer in the list"))
    }
}

/// Pin or unpin a server.
#[tauri::command]
pub fn set_server_favorite(
    id: String,
    favorite: bool,
    state: State<'_, SharedState>,
) -> IpcResult<()> {
    if state.storage().servers().set_favorite(&id, favorite)? {
        Ok(())
    } else {
        Err(IpcError::not_found("this server is no longer in the list"))
    }
}

/// Ask a server for its status.
#[tauri::command]
pub async fn ping_server(address: String) -> IpcResult<ServerStatus> {
    let address = ServerAddress::parse(&address)?;
    Ok(server_list_ping::ping(&address).await?)
}

/// Whether the game of a version can be started on a server in one step.
///
/// The rule is not guessed from the version id: the document of the
/// version either carries the argument of the quick play or it does not.
#[tauri::command]
pub fn version_supports_quick_play(
    version_id: String,
    state: State<'_, SharedState>,
) -> IpcResult<bool> {
    let path = state
        .storage()
        .versions()
        .json_path(&version_id)?
        .ok_or_else(|| IpcError::not_found("the version is not installed"))?;
    let bytes = std::fs::read(&path).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Storage,
            "cannot read the version document",
            error.to_string(),
        )
    })?;
    let version = ml_minecraft::VersionJson::parse(&bytes)?;
    Ok(supports_quick_play(&version))
}

fn supports_quick_play(version: &ml_minecraft::VersionJson) -> bool {
    version
        .arguments
        .game
        .iter()
        .flat_map(ml_minecraft::Argument::templates)
        .any(|template| template == "--quickPlayMultiplayer")
}

fn validate_name(raw: &str) -> IpcResult<String> {
    let name = raw.trim();
    if name.is_empty() {
        return Err(IpcError::invalid("the server needs a name"));
    }
    if name.chars().count() > MAX_NAME_CHARS {
        return Err(IpcError::invalid(format!(
            "the server name is longer than {MAX_NAME_CHARS} characters"
        )));
    }
    if name.chars().any(char::is_control) {
        return Err(IpcError::invalid(
            "the server name carries a control character",
        ));
    }
    Ok(name.to_owned())
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use tauri::Manager;

    use super::*;

    fn app() -> tauri::App<tauri::test::MockRuntime> {
        let temp = tempfile::tempdir().unwrap();
        let paths = ml_core::AppPaths::new(temp.path().join("data"), temp.path().join("cache"));
        paths.ensure_dirs().unwrap();
        // The directory has to outlive the application in this test only.
        std::mem::forget(temp);
        let platform = ml_core::Platform::new(ml_core::OsName::Windows, ml_core::OsArch::X86_64);
        let state = Arc::new(crate::state::AppState::new(paths, platform).unwrap());
        tauri::test::mock_builder()
            .manage(state)
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap()
    }

    #[test]
    fn a_name_is_trimmed_and_bounded() {
        assert_eq!(validate_name("  Hypixel ").unwrap(), "Hypixel");
        assert!(validate_name("   ").is_err());
        assert!(validate_name(&"x".repeat(MAX_NAME_CHARS + 1)).is_err());
    }

    #[test]
    fn a_server_is_added_listed_pinned_and_removed() {
        let app = app();
        let added = add_server(
            "Hypixel".into(),
            "mc.hypixel.net:25566".into(),
            app.state::<SharedState>(),
        )
        .unwrap();
        assert_eq!(added.address, "mc.hypixel.net:25566");

        let duplicate = add_server(
            "Again".into(),
            "MC.HYPIXEL.NET:25566".into(),
            app.state::<SharedState>(),
        )
        .unwrap_err();
        assert_eq!(duplicate.code, ErrorCode::InvalidInput);

        set_server_favorite(added.id.clone(), true, app.state::<SharedState>()).unwrap();
        let list = list_servers(app.state::<SharedState>()).unwrap();
        assert_eq!(list.len(), 1);
        assert!(list[0].favorite);

        remove_server(added.id, app.state::<SharedState>()).unwrap();
        assert_eq!(list_servers(app.state::<SharedState>()).unwrap().len(), 0);
    }

    #[test]
    fn quick_play_is_read_from_the_document() {
        let modern = ml_minecraft::VersionJson::parse(
            br#"{"id":"26.3","type":"release","mainClass":"a.Main","arguments":{"game":[{"rules":[{"action":"allow","features":{"is_quick_play_multiplayer":true}}],"value":["--quickPlayMultiplayer","${quickPlayMultiplayer}"]}]}}"#,
        )
        .unwrap();
        assert!(supports_quick_play(&modern));

        let old = ml_minecraft::VersionJson::parse(
            br#"{"id":"1.12.2","type":"release","mainClass":"a.Main","minecraftArguments":"--username ${auth_player_name}"}"#,
        )
        .unwrap();
        assert!(!supports_quick_play(&old));
    }
}
