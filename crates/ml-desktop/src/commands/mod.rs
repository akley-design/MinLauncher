//! The commands the frontend can call.
//!
//! Every command is a plain function that takes the shared state and
//! returns a value that can be serialised to JSON. The commands are
//! grouped by the part of the launcher they belong to:
//!
//! | Module | What it does |
//! |--------|--------------|
//! | [`versions`] | The list of versions, the manifest and the state of an installation |
//! | [`runtimes`] | The Java runtimes the launcher can download |
//! | [`downloads`] | The queue of the downloads |
//! | [`accounts`] | The player accounts |
//! | [`identity`] | The OS credential vault for the OAuth session |
//! | [`instances`] | The game instances |
//! | [`launch`] | Starting and stopping the game |
//! | [`agent`] | Finding the profiling agent that measures the game |
//! | [`fabric`] | Putting the Fabric loader in front of the game |
//! | [`minboost`] | The per-instance heap and JVM flag recommendations |
//! | [`modloaders`] | The Forge/Fabric/NeoForge catalog and instance creation |
//! | [`modrinth`] | The Modrinth catalog and installation |
//! | [`mods`] | The installed mods of an instance |
//! | [`repair`] | Checking and repairing instance files |
//! | [`settings`] | The settings of the launcher |
//! | [`servers`] | The servers of the player and their status |
//! | [`skin`] | The skin of the local player |
//! | [`snapshots`] | The mods/config snapshots of an instance |
//! | [`throttle`] | Pacing the progress events of long operations |
//! | [`updater`] | The updates of the launcher itself |
//! | [`benchmarks`] | The results of the measurements |
//! | [`console`] | The tail of the log of a running game |
//! | [`system`] | The state of the machine and of the installation |
//!
//! The commands do not contain business logic. They translate a call of
//! the frontend into a call of the other crates and translate the result
//! back. Everything that is worth testing lives below this layer.

pub mod accounts;
pub mod agent;
pub mod benchmarks;
pub mod console;
pub mod downloads;
pub mod fabric;
pub mod fabric_perf;
pub mod home;
pub mod identity;
pub mod instances;
pub mod launch;
pub mod minboost;
pub mod modloaders;
pub mod modrinth;
pub mod mods;
pub mod repair;
pub mod runtimes;
pub mod servers;
pub mod settings;
pub mod skin;
pub mod snapshots;
pub mod system;
pub mod throttle;
pub mod updater;
pub mod versions;

use std::path::{Path, PathBuf};

use crate::error::{IpcError, IpcResult};
use crate::state::SharedState;

/// The private directory of an instance, checked before anything is read
/// or written there.
///
/// The directory of an instance is stored in the database, and a record
/// that points outside the managed data would let a command touch a
/// folder the launcher does not own.
pub(crate) fn private_instance_dir(state: &SharedState, instance_id: &str) -> IpcResult<PathBuf> {
    let instance = state
        .storage()
        .instances()
        .get(instance_id)?
        .ok_or_else(|| IpcError::not_found("the selected instance no longer exists"))?;
    let directory = state.paths().instance_dir(&instance.id);
    let is_directory =
        std::fs::symlink_metadata(&directory).is_ok_and(|metadata| metadata.file_type().is_dir());
    if Path::new(&instance.game_dir) != directory || !is_directory {
        return Err(IpcError::invalid(
            "the private instance folder is missing or outside MinLauncher's managed data",
        ));
    }
    Ok(directory)
}
