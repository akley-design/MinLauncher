//! Pinned performance mod for an isolated Fabric 26.3 instance.
//!
//! The jar is fixed to one Modrinth version and one SHA-512. It is never
//! installed into a global `.minecraft`, never replaces another renderer
//! mod, and is staged before it is moved into `mods/`. A snapshot of the
//! instance is made before the move, so a bad launch can be undone.

use std::fs;
use std::path::Path;

use hex::ToHex;
use serde::Serialize;
use sha2::{Digest, Sha512};
use tauri::State;

use crate::error::{ErrorCode, IpcError, IpcResult};
use crate::state::SharedState;

const GAME_VERSION: &str = "26.3";
const FILENAME: &str = "sodium-fabric-0.9.3+mc26.3.jar";
const URL: &str =
    "https://cdn.modrinth.com/data/AANobbMI/versions/tFcTKXDx/sodium-fabric-0.9.3%2Bmc26.3.jar";
const SHA512: &str = "fa087631e4677b571336974452ba2d21360c4f844325c1fe1695ee3907c3679212aea9081405c6793d55930b88661d62b615342453719a27cf11184946603dc4";
const SIZE: usize = 1_914_989;

/// Result of one install request.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FabricPerformanceModInstall {
    /// The instance the mod was installed into.
    pub instance_id: String,
    /// Filename of the pinned jar.
    pub filename: String,
    /// Whether the jar was written during this request.
    pub installed: bool,
    /// Whether the same verified jar was already present.
    pub already_present: bool,
    /// Identifier of the snapshot made before the change.
    pub snapshot_id: String,
}

fn hash(bytes: &[u8]) -> String {
    Sha512::digest(bytes).encode_hex()
}

fn io_error(context: &str, path: &Path, error: std::io::Error) -> IpcError {
    IpcError::with_detail(
        ErrorCode::Storage,
        context,
        format!("{}: {error}", path.display()),
    )
}

/// Identifiers of all mods in a directory, read from their manifests.
fn mod_ids(directory: &Path) -> Vec<String> {
    let Ok(entries) = fs::read_dir(directory) else {
        return Vec::new();
    };
    entries
        .filter_map(std::result::Result::ok)
        .filter(|entry| {
            entry
                .path()
                .extension()
                .is_some_and(|extension| extension.to_string_lossy().eq_ignore_ascii_case("jar"))
        })
        .filter_map(|entry| ml_minecraft::mod_meta::describe(&entry.path()))
        .map(|modification| modification.id)
        .collect()
}

fn verify(bytes: &[u8], expected_hash: &str, expected_size: usize) -> IpcResult<()> {
    if bytes.len() != expected_size {
        return Err(IpcError::invalid(format!(
            "the downloaded jar has {} bytes, the pinned version has {expected_size}",
            bytes.len()
        )));
    }
    if hash(bytes) != expected_hash {
        return Err(IpcError::invalid(
            "SHA-512 verification failed for the pinned jar",
        ));
    }
    Ok(())
}

/// Install an already downloaded jar after all local checks.
///
/// The function is separated from the network so that the safety rules can
/// be tested without a request. It returns `false` when the same jar was
/// already installed and nothing had to change.
fn install_verified(
    bytes: &[u8],
    mods_dir: &Path,
    expected_hash: &str,
    expected_size: usize,
    filename: &str,
) -> IpcResult<bool> {
    verify(bytes, expected_hash, expected_size)?;
    fs::create_dir_all(mods_dir)
        .map_err(|error| io_error("cannot prepare the mods folder", mods_dir, error))?;

    for id in mod_ids(mods_dir) {
        if id == "iris" || id.starts_with("sodium") {
            return Err(IpcError::invalid(format!(
                "a conflicting mod `{id}` is already installed; remove it before installing Sodium"
            )));
        }
    }

    let destination = mods_dir.join(filename);
    if destination.is_file() {
        let existing = fs::read(&destination)
            .map_err(|error| io_error("cannot inspect the installed jar", &destination, error))?;
        if hash(&existing) == expected_hash {
            return Ok(false);
        }
        return Err(IpcError::invalid(
            "a different file already uses the pinned filename",
        ));
    }

    let staging = mods_dir.join(format!(".minlauncher-performance-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&staging)
        .map_err(|error| io_error("cannot create the staging folder", &staging, error))?;
    let result = (|| {
        let staged = staging.join(filename);
        fs::write(&staged, bytes)
            .map_err(|error| io_error("cannot stage the jar", &staged, error))?;
        if destination.exists() {
            return Err(IpcError::invalid(
                "a file appeared at the pinned path while it was being installed",
            ));
        }
        fs::rename(&staged, &destination)
            .map_err(|error| io_error("cannot install the jar", &destination, error))
    })();
    let _ = fs::remove_dir_all(&staging);
    result?;
    Ok(true)
}

/// Install the pinned Sodium jar into one isolated Fabric 26.3 instance.
///
/// # Errors
/// Fails when the game is running, the version or folder is unsupported,
/// a conflicting mod is present, the download fails, its hash differs, or
/// the snapshot cannot be made.
#[tauri::command]
pub async fn install_fabric_performance_mod(
    instance_id: String,
    state: State<'_, SharedState>,
) -> IpcResult<FabricPerformanceModInstall> {
    if state.running().is_some() {
        return Err(IpcError::invalid("close the game before changing its mods"));
    }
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
        .ok_or_else(|| IpcError::not_found(format!("there is no instance `{instance_id}`")))?;
    let is_supported = instance.version_id == GAME_VERSION
        || (instance.version_id.starts_with("fabric-loader-")
            && instance.version_id.ends_with("-26.3"));
    if !is_supported {
        return Err(IpcError::invalid(
            "the pinned Sodium build supports only Minecraft 26.3",
        ));
    }

    let game_dir = state.paths().instance_dir(&instance.id);
    if instance.game_dir != game_dir.to_string_lossy() {
        return Err(IpcError::invalid(
            "the instance folder is not inside MinLauncher's managed data",
        ));
    }
    let mods_dir = game_dir.join("mods");
    fs::create_dir_all(&mods_dir)
        .map_err(|error| io_error("cannot prepare the mods folder", &mods_dir, error))?;

    // Local conflicts are checked before any network request.
    for id in mod_ids(&mods_dir) {
        if id == "iris" || id.starts_with("sodium") {
            return Err(IpcError::invalid(format!(
                "a conflicting mod `{id}` is already installed; remove it before installing Sodium"
            )));
        }
    }

    let client = reqwest::Client::builder()
        .user_agent(concat!("MinLauncher/", env!("CARGO_PKG_VERSION")))
        .timeout(std::time::Duration::from_secs(45))
        .build()
        .map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Network,
                "cannot prepare the downloader",
                error.to_string(),
            )
        })?;
    let response = client
        .get(URL)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Network,
                "cannot download the pinned Sodium jar",
                error.to_string(),
            )
        })?;
    let bytes = response.bytes().await.map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Network,
            "cannot read the pinned Sodium jar",
            error.to_string(),
        )
    })?;
    verify(&bytes, SHA512, SIZE)?;

    let tracked = state
        .storage()
        .instances()
        .list_mods(&instance.id)
        .map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Storage,
                "cannot read installed mods",
                error.to_string(),
            )
        })?;
    let snapshot =
        crate::commands::snapshots::create_instance_snapshot(&instance.id, &game_dir, tracked)?;

    let installed = install_verified(&bytes, &mods_dir, SHA512, SIZE, FILENAME)?;
    Ok(FabricPerformanceModInstall {
        instance_id: instance.id,
        filename: FILENAME.to_string(),
        installed,
        already_present: !installed,
        snapshot_id: snapshot.id,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use tauri::Manager;

    fn jar_with_mod(path: &Path, id: &str) {
        let file = fs::File::create(path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let options: zip::write::FileOptions<'_, '_, ()> =
            zip::write::FileOptions::default().compression_method(zip::CompressionMethod::Stored);
        writer.start_file("fabric.mod.json", options).unwrap();
        writer
            .write_all(format!(r#"{{"id":"{id}","name":"test"}}"#).as_bytes())
            .unwrap();
        writer.finish().unwrap();
    }

    #[test]
    fn a_wrong_hash_or_size_is_refused() {
        let bytes = b"sodium payload";
        assert!(verify(bytes, &hash(bytes), bytes.len()).is_ok());
        assert!(verify(bytes, "wrong", bytes.len()).is_err());
        assert!(verify(bytes, &hash(bytes), bytes.len() + 1).is_err());
    }

    #[test]
    fn a_conflict_is_read_from_the_mod_manifest() {
        let dir = tempfile::tempdir().unwrap();
        jar_with_mod(&dir.path().join("iris.jar"), "iris");
        assert_eq!(mod_ids(dir.path()), vec!["iris".to_string()]);
    }

    #[test]
    fn an_install_is_idempotent_and_never_overwrites_another_file() {
        let dir = tempfile::tempdir().unwrap();
        let bytes = b"pinned payload";
        let expected = hash(bytes);
        assert!(install_verified(bytes, dir.path(), &expected, bytes.len(), "pinned.jar").unwrap());
        assert_eq!(fs::read(dir.path().join("pinned.jar")).unwrap(), bytes);
        assert!(
            !install_verified(bytes, dir.path(), &expected, bytes.len(), "pinned.jar").unwrap()
        );
        assert!(install_verified(b"other", dir.path(), &hash(b"other"), 5, "pinned.jar").is_err());
        assert_eq!(fs::read(dir.path().join("pinned.jar")).unwrap(), bytes);
    }

    #[test]
    fn a_conflicting_mod_blocks_the_install() {
        let dir = tempfile::tempdir().unwrap();
        jar_with_mod(&dir.path().join("iris.jar"), "iris");
        let bytes = b"pinned payload";
        let expected = hash(bytes);
        assert!(install_verified(bytes, dir.path(), &expected, bytes.len(), "pinned.jar").is_err());
        assert!(!dir.path().join("pinned.jar").exists());
    }

    /// Create a real Fabric 26.3 instance and install Sodium into it.
    /// Ignored by default: it needs the network and downloads the game.
    #[tokio::test]
    #[ignore = "network smoke of a real Fabric 26.3 instance"]
    async fn a_real_fabric_instance_accepts_the_pinned_mod() {
        let temp = tempfile::tempdir().unwrap();
        let paths = ml_core::AppPaths::new(temp.path().join("data"), temp.path().join("cache"));
        paths.ensure_dirs().unwrap();
        let platform = ml_core::Platform::new(ml_core::OsName::Windows, ml_core::OsArch::X86_64);
        let state = std::sync::Arc::new(crate::state::AppState::new(paths, platform).unwrap());
        // A launcher that has never fetched a manifest cannot install a
        // modloader: the base version row must exist before the loader
        // installer tries to remember its JSON path. The real database has
        // this row; a fresh test database does not.
        state
            .storage()
            .versions()
            .upsert(&ml_core::VersionMeta {
                id: "26.3".into(),
                kind: ml_core::VersionKind::Release,
                release_time: Some("2026-09-15T00:00:00Z".into()),
                java_component: Some("java-runtime-epsilon".into()),
                java_major: Some(25),
                main_class: Some("net.minecraft.client.main.Main".into()),
                asset_index_id: Some("34".into()),
                asset_index_sha1: None,
                asset_index_size: None,
                client_sha1: None,
                client_size: None,
                json_sha1: None,
            })
            .unwrap();

        let version_json = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../ml-bench/tests/fixtures/version_26.3.json"
        ))
        .unwrap();
        let version_path = state.paths().version_dir("26.3").join("version.json");
        std::fs::create_dir_all(version_path.parent().unwrap()).unwrap();
        std::fs::write(&version_path, version_json).unwrap();
        state
            .storage()
            .versions()
            .set_installed("26.3", true)
            .unwrap();
        state
            .storage()
            .versions()
            .set_json_path("26.3", &version_path.to_string_lossy())
            .unwrap();

        let app = tauri::test::mock_builder()
            .manage(state)
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();

        let options = crate::commands::modloaders::CreateModloaderInstanceOptions {
            name: "Fabric Smoke".into(),
            minecraft_version: "26.3".into(),
            loader: "fabric".into(),
            loader_version: String::new(),
        };
        let instances =
            crate::commands::modloaders::create_modloader_instance(options, app.state())
                .await
                .unwrap();
        let instance = instances
            .instances
            .first()
            .expect("the new instance is in the list");
        assert!(instance.version_id.contains("fabric-loader"));

        let result = install_fabric_performance_mod(instance.id.clone(), app.state())
            .await
            .unwrap();
        let jar = std::path::Path::new(&instance.game_dir)
            .join("mods")
            .join(FILENAME);
        assert_eq!(fs::read(&jar).unwrap().len(), SIZE);
        assert!(result.installed);
        assert_ne!(result.snapshot_id, "");
    }
    /// Real download into a temporary instance. Ignored by default: it
    /// needs the network and is the smoke gate before enabling the bundle.
    #[tokio::test]
    #[ignore = "network smoke of the pinned Sodium artifact"]
    async fn a_real_install_works_in_an_isolated_instance() {
        let temp = tempfile::tempdir().unwrap();
        let paths = ml_core::AppPaths::new(temp.path().join("data"), temp.path().join("cache"));
        paths.ensure_dirs().unwrap();
        let platform = ml_core::Platform::new(ml_core::OsName::Windows, ml_core::OsArch::X86_64);
        let state = std::sync::Arc::new(crate::state::AppState::new(paths, platform).unwrap());

        let instance_id = "sodium-smoke";
        let private = state.paths().instance_dir(instance_id);
        fs::create_dir_all(&private).unwrap();
        state
            .storage()
            .instances()
            .upsert(&ml_storage::Instance {
                id: instance_id.into(),
                version_id: "26.3".into(),
                name: "Sodium smoke".into(),
                game_dir: private.to_string_lossy().into_owned(),
                java_path: None,
                jvm_args: None,
                created_at: "2026-11-26T00:00:00Z".into(),
            })
            .unwrap();

        let app = tauri::test::mock_builder()
            .manage(state)
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let result = install_fabric_performance_mod(instance_id.into(), app.state())
            .await
            .unwrap();

        let jar = private.join("mods").join(FILENAME);
        assert_eq!(fs::read(&jar).unwrap().len(), SIZE);
        assert!(result.installed);
        assert_ne!(result.snapshot_id, "");
    }
}
