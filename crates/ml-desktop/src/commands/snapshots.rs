//! Per-instance backups used by `MinSafeUpdate`.

use std::collections::HashSet;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha512};
use tauri::State;
use walkdir::WalkDir;

use crate::error::{ErrorCode, IpcError, IpcResult};
use crate::state::SharedState;

const ROOT: &str = ".minlauncher-snapshots";
const MAX_SNAPSHOTS_PER_INSTANCE: usize = 10;
const SNAPSHOT_SPACE_MARGIN: u64 = 1024 * 1024;
const SNAPSHOT_MANIFEST_BYTES_PER_FILE: u64 = 512;

#[derive(Debug, Clone, Deserialize, Serialize)]
/// Summary of a saved instance backup.
pub struct SnapshotView {
    /// Snapshot identifier.
    pub id: String,
    /// Managed instance that owns this snapshot.
    pub instance_id: String,
    /// Snapshot creation timestamp.
    pub created_at: String,
    /// Number of files stored in the snapshot.
    pub files: usize,
    /// Combined size of snapshot files in bytes.
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
struct SnapshotFile {
    path: String,
    size: u64,
    sha512: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
struct Manifest {
    id: String,
    instance_id: String,
    created_at: String,
    files: Vec<SnapshotFile>,
    #[serde(default)]
    tracked_mods: Vec<ml_storage::InstanceMod>,
}

/// List the mods/config snapshots of one managed instance.
#[tauri::command]
pub fn list_instance_snapshots(
    instance_id: String,
    state: State<'_, SharedState>,
) -> IpcResult<Vec<SnapshotView>> {
    let instance = instance(&state, &instance_id)?;
    let root = snapshot_root(&state, &instance.id)?;
    if !root.exists() {
        return Ok(Vec::new());
    }
    ensure_directory(&root)?;
    let mut snapshots = Vec::new();
    for entry in std::fs::read_dir(&root)
        .map_err(|error| storage_error("cannot read snapshot history", error))?
    {
        let entry = entry.map_err(|error| storage_error("cannot read snapshot history", error))?;
        if !entry
            .file_type()
            .map_err(|error| storage_error("cannot inspect a snapshot", error))?
            .is_dir()
        {
            return Err(IpcError::invalid(
                "snapshot history contains a non-directory entry",
            ));
        }
        let manifest = read_manifest(&entry.path())?;
        validate_manifest(
            &manifest,
            &instance.id,
            entry.file_name().to_string_lossy().as_ref(),
        )?;
        snapshots.push(view(&manifest));
    }
    snapshots.sort_by(|left, right| right.created_at.cmp(&left.created_at));
    Ok(snapshots)
}

/// Make a complete, hash-verified backup of the mod and config directories.
pub fn create_instance_snapshot(
    instance_id: &str,
    private_dir: &Path,
    tracked_mods: Vec<ml_storage::InstanceMod>,
) -> IpcResult<SnapshotView> {
    create_instance_snapshot_preserving(instance_id, private_dir, tracked_mods, None)
}

fn create_instance_snapshot_preserving(
    instance_id: &str,
    private_dir: &Path,
    tracked_mods: Vec<ml_storage::InstanceMod>,
    preserve_snapshot_id: Option<&str>,
) -> IpcResult<SnapshotView> {
    check_snapshot_space(private_dir)?;
    let root = private_dir.join(ROOT);
    if root.exists() {
        ensure_directory(&root)?;
    } else {
        std::fs::create_dir(&root)
            .map_err(|error| storage_error("cannot create snapshot history", error))?;
    }
    let id = uuid::Uuid::new_v4().to_string();
    let snapshot = root.join(&id);
    std::fs::create_dir(&snapshot)
        .map_err(|error| storage_error("cannot create a snapshot", error))?;
    let mut files = Vec::new();
    let snapshot_view = (|| {
        for name in ["mods", "config"] {
            copy_tree(
                &private_dir.join(name),
                &snapshot.join(name),
                name,
                name == "mods",
                &mut files,
            )?;
        }
        let manifest = Manifest {
            id: id.clone(),
            instance_id: instance_id.to_string(),
            created_at: ml_storage::now_iso8601(),
            files,
            tracked_mods,
        };
        write_manifest(&snapshot, &manifest)?;
        Ok(view(&manifest))
    })();
    let snapshot_view = match snapshot_view {
        Ok(snapshot_view) => snapshot_view,
        Err(error) => {
            if let Err(cleanup_error) = std::fs::remove_dir_all(&snapshot) {
                tracing::warn!("cannot remove incomplete instance snapshot: {cleanup_error}");
            }
            return Err(error);
        }
    };
    prune_snapshot_history(&root, instance_id, &id, preserve_snapshot_id)?;
    Ok(snapshot_view)
}

fn check_snapshot_space(private_dir: &Path) -> IpcResult<()> {
    let mut source_bytes = 0_u64;
    let mut file_count = 0_u64;
    for name in ["mods", "config"] {
        let source = private_dir.join(name);
        match std::fs::symlink_metadata(&source) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(storage_error("cannot inspect snapshot source", error)),
            Ok(metadata) if !metadata.file_type().is_dir() => {
                return Err(IpcError::invalid(
                    "mods or config is not a regular directory",
                ));
            }
            Ok(_) => {}
        }
        for entry in WalkDir::new(&source).min_depth(1).follow_links(false) {
            let entry = entry.map_err(|error| {
                storage_error("cannot inspect snapshot size before copying", error)
            })?;
            if entry.file_type().is_symlink() {
                return Err(IpcError::invalid(
                    "cannot snapshot symbolic links in mods or config",
                ));
            }
            if entry.file_type().is_file() {
                let size = entry
                    .metadata()
                    .map_err(|error| storage_error("cannot inspect snapshot source file", error))?
                    .len();
                source_bytes = source_bytes.checked_add(size).ok_or_else(|| {
                    IpcError::invalid("snapshot size exceeds the supported limit")
                })?;
                file_count = file_count.checked_add(1).ok_or_else(|| {
                    IpcError::invalid("snapshot file count exceeds the supported limit")
                })?;
            } else if !entry.file_type().is_dir() {
                return Err(IpcError::invalid("mods or config contains a special file"));
            }
        }
    }
    let manifest_margin = file_count
        .checked_mul(SNAPSHOT_MANIFEST_BYTES_PER_FILE)
        .and_then(|bytes| bytes.checked_add(SNAPSHOT_SPACE_MARGIN))
        .ok_or_else(|| IpcError::invalid("snapshot size exceeds the supported limit"))?;
    let required = source_bytes
        .checked_add(manifest_margin)
        .ok_or_else(|| IpcError::invalid("snapshot size exceeds the supported limit"))?;
    let available = fs2::available_space(private_dir)
        .map_err(|error| storage_error("cannot check free space for a snapshot", error))?;
    ensure_snapshot_space(required, available)
}

fn ensure_snapshot_space(required_bytes: u64, available_bytes: u64) -> IpcResult<()> {
    if available_bytes < required_bytes {
        return Err(IpcError::with_detail(
            ErrorCode::Storage,
            "not enough free space to create a safe snapshot",
            format!("requires {required_bytes} bytes; {available_bytes} bytes are available"),
        ));
    }
    Ok(())
}

fn prune_snapshot_history(
    root: &Path,
    instance_id: &str,
    newest_snapshot_id: &str,
    preserve_snapshot_id: Option<&str>,
) -> IpcResult<()> {
    ensure_directory(root)?;
    let mut snapshots = Vec::new();
    for entry in std::fs::read_dir(root)
        .map_err(|error| storage_error("cannot read snapshot history for retention", error))?
    {
        let entry = entry.map_err(|error| {
            storage_error("cannot inspect snapshot history for retention", error)
        })?;
        if !entry
            .file_type()
            .map_err(|error| storage_error("cannot inspect a snapshot for retention", error))?
            .is_dir()
        {
            return Err(IpcError::invalid(
                "snapshot history contains a non-directory entry",
            ));
        }
        let id = entry.file_name().to_string_lossy().into_owned();
        let manifest = read_manifest(&entry.path())?;
        validate_manifest(&manifest, instance_id, &id)?;
        snapshots.push(view(&manifest));
    }
    snapshots.sort_by(|left, right| {
        right
            .created_at
            .cmp(&left.created_at)
            .then_with(|| right.id.cmp(&left.id))
    });

    let mut keep: HashSet<String> = snapshots
        .iter()
        .take(MAX_SNAPSHOTS_PER_INSTANCE)
        .map(|snapshot| snapshot.id.clone())
        .collect();
    let protected_ids = std::iter::once(newest_snapshot_id).chain(preserve_snapshot_id);
    for protected_id in protected_ids {
        if !snapshots.iter().any(|snapshot| snapshot.id == protected_id) {
            return Err(IpcError::invalid(
                "a snapshot selected for retention does not exist",
            ));
        }
        if keep.insert(protected_id.to_string())
            && keep.len() > MAX_SNAPSHOTS_PER_INSTANCE
            && let Some(oldest) = snapshots.iter().rev().find(|snapshot| {
                snapshot.id != newest_snapshot_id
                    && Some(snapshot.id.as_str()) != preserve_snapshot_id
                    && keep.contains(&snapshot.id)
            })
        {
            keep.remove(&oldest.id);
        }
    }

    for snapshot in snapshots
        .iter()
        .filter(|snapshot| !keep.contains(&snapshot.id))
    {
        std::fs::remove_dir_all(root.join(&snapshot.id))
            .map_err(|error| storage_error("cannot remove an expired snapshot", error))?;
    }
    Ok(())
}

/// Restore one checked snapshot and keep the current state as a snapshot too.
#[tauri::command]
#[allow(clippy::too_many_lines)] // The restore is one staged transaction with a rollback.
pub fn restore_instance_snapshot(
    instance_id: String,
    snapshot_id: String,
    state: State<'_, SharedState>,
) -> IpcResult<SnapshotView> {
    if state.running().is_some() {
        return Err(IpcError::invalid(
            "close Minecraft before restoring a snapshot",
        ));
    }
    let instance = instance(&state, &instance_id)?;
    let private_dir = state.paths().instance_dir(&instance.id);
    if Path::new(&instance.game_dir) != private_dir || !plain_directory(&private_dir) {
        return Err(IpcError::invalid(
            "the instance path is outside MinLauncher's private data",
        ));
    }
    if !valid_snapshot_id(&snapshot_id) {
        return Err(IpcError::invalid("snapshot ID is invalid"));
    }
    let root = snapshot_root(&state, &instance.id)?;
    let snapshot = root.join(&snapshot_id);
    ensure_directory(&root)?;
    ensure_directory(&snapshot)?;
    let manifest = read_manifest(&snapshot)?;
    validate_manifest(&manifest, &instance.id, &snapshot_id)?;
    verify_snapshot(&snapshot, &manifest)?;

    // Preserve the current state too, so a mistaken rollback remains reversible.
    let current_mods = state
        .storage()
        .instances()
        .list_mods(&instance.id)
        .map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Storage,
                "cannot read tracked mods before rollback",
                error.to_string(),
            )
        })?;
    create_instance_snapshot_preserving(
        &instance.id,
        &private_dir,
        current_mods,
        Some(&snapshot_id),
    )?;
    let restore = private_dir.join(format!(".minlauncher-restore-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&restore)
        .map_err(|error| storage_error("cannot prepare snapshot restore", error))?;
    let stage_result = (|| {
        for name in ["mods", "config"] {
            copy_tree(
                &snapshot.join(name),
                &restore.join(name),
                name,
                false,
                &mut Vec::new(),
            )?;
        }
        Ok(())
    })();
    if let Err(error) = stage_result {
        let _ = std::fs::remove_dir_all(&restore);
        return Err(error);
    }

    let backup = private_dir.join(format!(".minlauncher-rollback-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&backup)
        .map_err(|error| storage_error("cannot prepare rollback protection", error))?;
    let mut moved_old = Vec::new();
    let mut moved_new = Vec::new();
    let result = (|| {
        for name in ["mods", "config"] {
            let current = private_dir.join(name);
            if current.exists() {
                ensure_directory(&current)?;
                std::fs::rename(&current, backup.join(name)).map_err(|error| {
                    storage_error("cannot preserve current instance files", error)
                })?;
                moved_old.push(name.to_string());
            }
        }
        for name in ["mods", "config"] {
            std::fs::rename(restore.join(name), private_dir.join(name))
                .map_err(|error| storage_error("cannot restore snapshot files", error))?;
            moved_new.push(name.to_string());
        }
        state
            .storage()
            .instances()
            .replace_mods(&instance.id, &manifest.tracked_mods)
            .map_err(|error| {
                IpcError::with_detail(
                    ErrorCode::Storage,
                    "cannot restore the tracked mod list",
                    error.to_string(),
                )
            })?;
        Ok(())
    })();
    if let Err(error) = result {
        for name in moved_new.iter().rev() {
            let _ = std::fs::remove_dir_all(private_dir.join(name));
        }
        for name in moved_old.iter().rev() {
            let _ = std::fs::rename(backup.join(name), private_dir.join(name));
        }
        let _ = std::fs::remove_dir_all(&restore);
        let _ = std::fs::remove_dir_all(&backup);
        return Err(error);
    }
    if let Err(error) = std::fs::remove_dir_all(&restore) {
        tracing::warn!("cannot remove temporary snapshot restore directory: {error}");
    }
    if let Err(error) = std::fs::remove_dir_all(&backup) {
        tracing::warn!("cannot remove temporary snapshot rollback directory: {error}");
    }
    Ok(view(&manifest))
}

fn instance(state: &SharedState, id: &str) -> IpcResult<ml_storage::Instance> {
    state
        .storage()
        .instances()
        .get(id)
        .map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Storage,
                "cannot read selected instance",
                error.to_string(),
            )
        })?
        .ok_or_else(|| IpcError::not_found("the selected instance no longer exists"))
}

fn snapshot_root(state: &SharedState, instance_id: &str) -> IpcResult<PathBuf> {
    let path = state.paths().instance_dir(instance_id);
    if !plain_directory(&path) {
        return Err(IpcError::invalid(
            "the instance folder is missing or is a symbolic link",
        ));
    }
    Ok(path.join(ROOT))
}

fn valid_snapshot_id(id: &str) -> bool {
    uuid::Uuid::parse_str(id).is_ok() && !id.contains(['/', '\\'])
}

fn validate_manifest(manifest: &Manifest, instance_id: &str, id: &str) -> IpcResult<()> {
    if manifest.instance_id != instance_id || manifest.id != id || !valid_snapshot_id(id) {
        return Err(IpcError::invalid(
            "snapshot does not belong to this instance",
        ));
    }
    for file in &manifest.files {
        let path = ml_core::safe_relative_path(&file.path)
            .map_err(|_| IpcError::invalid("snapshot contains an unsafe file path"))?;
        let mut components = path.components();
        let Some(Component::Normal(root)) = components.next() else {
            return Err(IpcError::invalid("snapshot contains an unsafe file path"));
        };
        if root != "mods" && root != "config" || components.next().is_none() {
            return Err(IpcError::invalid(
                "snapshot contains a file outside mods or config",
            ));
        }
        if file.sha512.len() != 128 || !file.sha512.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err(IpcError::invalid("snapshot contains an invalid file hash"));
        }
    }
    if manifest
        .tracked_mods
        .iter()
        .any(|entry| entry.instance_id != instance_id)
    {
        return Err(IpcError::invalid(
            "snapshot contains mod records from another instance",
        ));
    }
    Ok(())
}

fn verify_snapshot(snapshot: &Path, manifest: &Manifest) -> IpcResult<()> {
    let expected: HashSet<_> = manifest
        .files
        .iter()
        .map(|file| file.path.as_str())
        .collect();
    let mut actual = HashSet::new();
    for name in ["mods", "config"] {
        let root = snapshot.join(name);
        ensure_directory(&root)?;
        for entry in WalkDir::new(&root).min_depth(1).follow_links(false) {
            let entry =
                entry.map_err(|error| storage_error("cannot inspect snapshot files", error))?;
            if entry.file_type().is_symlink() {
                return Err(IpcError::invalid("snapshot contains a symbolic link"));
            }
            if entry.file_type().is_file() {
                let relative = entry
                    .path()
                    .strip_prefix(snapshot)
                    .map_err(|error| storage_error("cannot resolve snapshot path", error))?
                    .to_string_lossy()
                    .replace('\\', "/");
                actual.insert(relative);
            } else if !entry.file_type().is_dir() {
                return Err(IpcError::invalid("snapshot contains a special file"));
            }
        }
    }
    if actual.len() != expected.len() || actual.iter().any(|path| !expected.contains(path.as_str()))
    {
        return Err(IpcError::invalid(
            "snapshot file list does not match its contents",
        ));
    }
    for file in &manifest.files {
        let relative = ml_core::safe_relative_path(&file.path)
            .map_err(|_| IpcError::invalid("snapshot contains an unsafe file path"))?;
        let path = snapshot.join(relative);
        let metadata = std::fs::symlink_metadata(&path)
            .map_err(|error| storage_error("snapshot file is missing", error))?;
        if !metadata.file_type().is_file()
            || metadata.len() != file.size
            || hash_file(&path)? != file.sha512
        {
            return Err(IpcError::invalid(format!(
                "snapshot file failed integrity check: {}",
                file.path
            )));
        }
    }
    Ok(())
}

/// Copy a tree into a snapshot, or a snapshot into a restore folder.
///
/// `link` asks for hardlinks on a fresh snapshot: a mod jar is never edited in place, only
/// replaced by rename, so the snapshot keeps the old inode without spending disk. A restore
/// always copies, because the restored file becomes live and may be written again.
fn copy_tree(
    source: &Path,
    destination: &Path,
    root: &str,
    link: bool,
    files: &mut Vec<SnapshotFile>,
) -> IpcResult<()> {
    match std::fs::symlink_metadata(source) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            std::fs::create_dir(destination)
                .map_err(|error| storage_error("cannot create snapshot folder", error))?;
            return Ok(());
        }
        Err(error) => return Err(storage_error("cannot inspect an instance folder", error)),
        Ok(_) => {}
    }
    if !plain_directory(source) {
        return Err(IpcError::invalid(
            "mods or config is not a regular directory",
        ));
    }
    std::fs::create_dir(destination)
        .map_err(|error| storage_error("cannot create snapshot folder", error))?;
    for entry in WalkDir::new(source).min_depth(1).follow_links(false) {
        let entry = entry
            .map_err(|error| storage_error("cannot read instance files for snapshot", error))?;
        if entry.file_type().is_symlink() {
            return Err(IpcError::invalid(
                "cannot snapshot symbolic links in mods or config",
            ));
        }
        let relative = entry
            .path()
            .strip_prefix(source)
            .map_err(|error| storage_error("cannot resolve a snapshot path", error))?;
        let target = destination.join(relative);
        if entry.file_type().is_dir() {
            std::fs::create_dir_all(&target)
                .map_err(|error| storage_error("cannot copy a snapshot directory", error))?;
        } else if entry.file_type().is_file() {
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|error| storage_error("cannot copy a snapshot directory", error))?;
            }
            let linked = link && std::fs::hard_link(entry.path(), &target).is_ok();
            if !linked {
                std::fs::copy(entry.path(), &target).map_err(|error| {
                    storage_error("cannot copy an instance file into snapshot", error)
                })?;
            }
            let metadata = std::fs::metadata(&target)
                .map_err(|error| storage_error("cannot inspect a snapshot file", error))?;
            let rel = relative.to_string_lossy().replace('\\', "/");
            files.push(SnapshotFile {
                path: format!("{root}/{rel}"),
                size: metadata.len(),
                sha512: hash_file(&target)?,
            });
        } else {
            return Err(IpcError::invalid("mods or config contains a special file"));
        }
    }
    Ok(())
}

fn hash_file(path: &Path) -> IpcResult<String> {
    let mut file = std::fs::File::open(path)
        .map_err(|error| storage_error("cannot read a snapshot file", error))?;
    let mut digest = Sha512::new();
    let mut buffer = vec![0_u8; 64 * 1024];
    loop {
        let count = file
            .read(&mut buffer)
            .map_err(|error| storage_error("cannot hash a snapshot file", error))?;
        if count == 0 {
            break;
        }
        digest.update(&buffer[..count]);
    }
    Ok(hex::encode(digest.finalize()))
}

fn read_manifest(snapshot: &Path) -> IpcResult<Manifest> {
    let path = snapshot.join("snapshot.json");
    if !std::fs::symlink_metadata(&path).is_ok_and(|metadata| metadata.file_type().is_file()) {
        return Err(IpcError::invalid(
            "snapshot manifest is missing or is a symbolic link",
        ));
    }
    let bytes = std::fs::read(path)
        .map_err(|error| storage_error("cannot read snapshot manifest", error))?;
    serde_json::from_slice(&bytes)
        .map_err(|error| storage_error("snapshot manifest is invalid", error))
}

fn write_manifest(snapshot: &Path, manifest: &Manifest) -> IpcResult<()> {
    let bytes = serde_json::to_vec_pretty(manifest)
        .map_err(|error| storage_error("cannot serialize snapshot manifest", error))?;
    let path = snapshot.join("snapshot.json");
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|error| storage_error("cannot create snapshot manifest", error))?;
    file.write_all(&bytes)
        .map_err(|error| storage_error("cannot write snapshot manifest", error))?;
    file.sync_all()
        .map_err(|error| storage_error("cannot flush snapshot manifest", error))
}

fn view(manifest: &Manifest) -> SnapshotView {
    SnapshotView {
        id: manifest.id.clone(),
        instance_id: manifest.instance_id.clone(),
        created_at: manifest.created_at.clone(),
        files: manifest.files.len(),
        size_bytes: manifest.files.iter().map(|file| file.size).sum(),
    }
}

fn ensure_directory(path: &Path) -> IpcResult<()> {
    if plain_directory(path) {
        Ok(())
    } else {
        Err(IpcError::invalid(
            "snapshot path is missing or is not a regular directory",
        ))
    }
}

fn plain_directory(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|metadata| metadata.file_type().is_dir())
}

fn storage_error(message: &str, error: impl std::fmt::Display) -> IpcError {
    IpcError::with_detail(ErrorCode::Storage, message, error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snapshot_ids_and_manifest_paths_are_confined() {
        assert!(valid_snapshot_id(&uuid::Uuid::new_v4().to_string()));
        assert!(!valid_snapshot_id("../outside"));
        let base = Manifest {
            id: "123e4567-e89b-42d3-a456-426614174000".into(),
            instance_id: "instance-a".into(),
            created_at: "2026-11-06T00:00:00Z".into(),
            tracked_mods: Vec::new(),
            files: vec![SnapshotFile {
                path: "mods/good.jar".into(),
                size: 12,
                sha512: "a".repeat(128),
            }],
        };
        assert!(validate_manifest(&base, "instance-a", &base.id).is_ok());
        let mut foreign = base.clone();
        assert!(validate_manifest(&foreign, "instance-b", &foreign.id).is_err());
        foreign.instance_id = "instance-a".into();
        foreign.files[0].path = "../../outside.jar".into();
        assert!(validate_manifest(&foreign, "instance-a", &foreign.id).is_err());
        foreign.files[0].path = "saves/world.dat".into();
        assert!(validate_manifest(&foreign, "instance-a", &foreign.id).is_err());
    }

    #[test]
    fn snapshot_space_preflight_rejects_insufficient_capacity() {
        assert!(ensure_snapshot_space(1_000, 2_000).is_ok());
        assert!(ensure_snapshot_space(1_000, 999).is_err());
    }

    #[test]
    fn a_snapshot_links_mods_but_a_restore_copy_stays_independent() {
        let temp = tempfile::tempdir().unwrap();
        let live = temp.path().join("live");
        std::fs::create_dir_all(live.join("mods")).unwrap();
        std::fs::write(live.join("mods/example.jar"), b"old").unwrap();

        copy_tree(
            &live.join("mods"),
            &temp.path().join("linked"),
            "mods",
            true,
            &mut Vec::new(),
        )
        .unwrap();
        // The installer replaces a jar by rename, never by writing into it, so the linked
        // snapshot keeps the old bytes.
        std::fs::write(live.join("staged.jar"), b"new").unwrap();
        std::fs::rename(live.join("staged.jar"), live.join("mods/example.jar")).unwrap();
        assert_eq!(
            std::fs::read(temp.path().join("linked/example.jar")).unwrap(),
            b"old"
        );

        copy_tree(
            &live.join("mods"),
            &temp.path().join("copied"),
            "mods",
            false,
            &mut Vec::new(),
        )
        .unwrap();
        // A restore must not share the inode: writing the restored file would rewrite the
        // snapshot otherwise.
        std::fs::write(
            temp.path().join("copied/example.jar"),
            b"restored-then-edited",
        )
        .unwrap();
        assert_eq!(
            std::fs::read(live.join("mods/example.jar")).unwrap(),
            b"new"
        );
    }

    #[test]
    fn snapshot_retention_keeps_ten_newest_and_a_selected_rollback_source() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join(ROOT);
        std::fs::create_dir(&root).unwrap();
        let mut ids = Vec::new();
        for second in 1..=12 {
            let id = uuid::Uuid::from_u128(second).to_string();
            let snapshot = root.join(&id);
            std::fs::create_dir(&snapshot).unwrap();
            write_manifest(
                &snapshot,
                &Manifest {
                    id: id.clone(),
                    instance_id: "instance-a".into(),
                    created_at: format!("2026-11-06T00:00:{second:02}Z"),
                    files: Vec::new(),
                    tracked_mods: Vec::new(),
                },
            )
            .unwrap();
            ids.push(id);
        }

        prune_snapshot_history(&root, "instance-a", &ids[11], Some(&ids[0])).unwrap();

        let kept: HashSet<_> = std::fs::read_dir(&root)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(kept.len(), 10);
        assert!(
            kept.contains(&ids[0]),
            "the selected rollback source is protected"
        );
        assert!(ids[3..].iter().all(|id| kept.contains(id)));
        assert!(!kept.contains(&ids[1]));
        assert!(!kept.contains(&ids[2]));
    }

    #[test]
    fn snapshot_retention_leaves_history_untouched_when_a_manifest_is_invalid() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join(ROOT);
        std::fs::create_dir(&root).unwrap();
        let id = uuid::Uuid::from_u128(1).to_string();
        let snapshot = root.join(&id);
        std::fs::create_dir(&snapshot).unwrap();
        write_manifest(
            &snapshot,
            &Manifest {
                id: id.clone(),
                instance_id: "instance-a".into(),
                created_at: "2026-11-06T00:00:01Z".into(),
                files: Vec::new(),
                tracked_mods: Vec::new(),
            },
        )
        .unwrap();
        let invalid = root.join(uuid::Uuid::from_u128(2).to_string());
        std::fs::create_dir(&invalid).unwrap();

        assert!(prune_snapshot_history(&root, "instance-a", &id, None).is_err());
        assert!(snapshot.exists());
        assert!(invalid.exists());
    }
}
