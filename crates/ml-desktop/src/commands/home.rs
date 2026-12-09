//! The one IPC call the home screen needs before it can show «Играть».
//!
//! The screen used to ask for the installed versions and the selected
//! account separately. Both answers come from the same local storage,
//! so one round trip can carry both. The command stays thin: it only
//! translates one IPC call into two calls of the domain layer.

use ml_core::Account;
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::error::IpcResult;
use crate::state::SharedState;

use super::accounts::selected;
use super::versions::{VersionList, home_versions};

/// Everything the home screen needs to decide what to play and who plays.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HomeBootstrap {
    /// The installed versions, without loading the full Mojang catalog.
    pub versions: VersionList,
    /// The account selected for the next launch, if there is one.
    pub selected_account: Option<Account>,
}

/// Read the startup data of the home screen in one call.
pub(crate) fn bootstrap(storage: &ml_storage::Storage) -> IpcResult<HomeBootstrap> {
    Ok(HomeBootstrap {
        versions: home_versions(storage)?,
        selected_account: selected(storage)?,
    })
}

/// The IPC command used by the home screen.
///
/// # Errors
/// Fails when either of the two local reads fails. The frontend shows
/// the same error state as it did for the two separate commands.
#[tauri::command]
pub fn home_bootstrap(state: State<'_, SharedState>) -> IpcResult<HomeBootstrap> {
    bootstrap(state.storage())
}

#[cfg(test)]
mod tests {
    use super::*;
    use ml_core::{AppPaths, OsArch, OsName, Platform};

    #[test]
    fn the_bootstrap_carries_both_answers_from_one_storage() {
        let dir = tempfile::tempdir().unwrap();
        let paths = AppPaths::new(dir.path().join("data"), dir.path().join("cache"));
        let platform = Platform::new(OsName::Windows, OsArch::X86_64);
        let state = crate::state::AppState::new(paths, platform).unwrap();

        let result = bootstrap(state.storage()).unwrap();

        assert_eq!(result.versions.versions, Vec::new());
        assert_eq!(result.selected_account, None);
    }
}
