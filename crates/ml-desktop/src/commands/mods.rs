//! The mods installed in an instance's `mods` folder.
//!
//! The loader loads `*.jar` and ignores everything else, so a disabled mod is a renamed file:
//! `example.jar.disabled`. The list reads each jar's own manifest, which also covers mods that
//! were copied in by hand and never went through Modrinth.

use std::path::{Path, PathBuf};

use tauri::State;

use crate::error::{ErrorCode, IpcError, IpcResult};
use crate::state::SharedState;

const MODS: &str = "mods";

/// One file in the `mods` folder of an instance.
#[derive(Debug, serde::Serialize)]
pub struct InstalledMod {
    /// File name, including the `.disabled` suffix when the mod is off.
    pub file_name: String,
    /// Name the jar reports, or the file name when it says nothing.
    pub display_name: String,
    /// Version the jar reports.
    pub version: Option<String>,
    /// Whether the loader will load this file.
    pub enabled: bool,
    /// File size in bytes.
    pub size_bytes: u64,
}

/// List the mod files of one instance and what each jar says about itself.
#[tauri::command]
pub fn list_instance_mods(
    instance_id: String,
    state: State<'_, SharedState>,
) -> IpcResult<Vec<InstalledMod>> {
    let (_, private_dir) = instance_dir(&state, &instance_id)?;
    let Ok(entries) = std::fs::read_dir(private_dir.join(MODS)) else {
        return Ok(Vec::new());
    };
    let mut mods = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|error| storage_error("cannot read the mods folder", error))?;
        let path = entry.path();
        let metadata = std::fs::symlink_metadata(&path)
            .map_err(|error| storage_error("cannot inspect a mod file", error))?;
        if !metadata.file_type().is_file() {
            continue;
        }
        let file_name = entry.file_name().to_string_lossy().into_owned();
        let Some(enabled) = mod_file_state(&file_name) else {
            continue;
        };
        let identity = ml_minecraft::mod_meta::describe(&path);
        let display_name = identity
            .as_ref()
            .and_then(|identity| identity.name.clone())
            .unwrap_or_else(|| file_name.clone());
        mods.push(InstalledMod {
            display_name,
            version: identity.and_then(|identity| identity.version),
            file_name,
            enabled,
            size_bytes: metadata.len(),
        });
    }
    mods.sort_by(|left, right| {
        left.display_name
            .to_lowercase()
            .cmp(&right.display_name.to_lowercase())
    });
    Ok(mods)
}

/// Enable or disable one installed mod by renaming its file.
#[tauri::command]
pub fn set_instance_mod_enabled(
    instance_id: String,
    file_name: String,
    enabled: bool,
    state: State<'_, SharedState>,
) -> IpcResult<()> {
    if state.running().is_some() {
        return Err(IpcError::invalid("close Minecraft before changing mods"));
    }
    let (_, private_dir) = instance_dir(&state, &instance_id)?;
    let mods_dir = mods_dir(&private_dir)?;
    let path = plain_mod_path(&mods_dir, &file_name)?;
    let target_name = toggled_name(&file_name, enabled)?;
    let target = mods_dir.join(&target_name);
    if std::fs::symlink_metadata(&target).is_ok() {
        return Err(IpcError::invalid(format!(
            "{target_name} already exists in this instance"
        )));
    }
    std::fs::rename(&path, &target)
        .map_err(|error| storage_error("cannot rename the mod file", error))?;
    Ok(())
}

/// Remove one installed mod. A snapshot of `mods` and `config` is kept first.
#[tauri::command]
pub fn remove_instance_mod(
    instance_id: String,
    file_name: String,
    state: State<'_, SharedState>,
) -> IpcResult<()> {
    if state.running().is_some() {
        return Err(IpcError::invalid("close Minecraft before removing mods"));
    }
    let (instance, private_dir) = instance_dir(&state, &instance_id)?;
    let mods_dir = mods_dir(&private_dir)?;
    let path = plain_mod_path(&mods_dir, &file_name)?;
    let tracked = state.storage().instances().list_mods(&instance.id)?;
    crate::commands::snapshots::create_instance_snapshot(&instance.id, &private_dir, tracked)?;
    std::fs::remove_file(&path)
        .map_err(|error| storage_error("cannot remove the mod file", error))?;
    Ok(())
}

/// Install an `OptiFine` jar the user downloaded themselves into a Forge or
/// `NeoForge` instance's `mods` folder.
///
/// `OptiFine` is not a loader profile; this installs a jar the player
/// downloaded themselves (the launcher can also download it itself, see
/// [`download_optifine`]). On a Fabric instance the raw `OptiFine` jar
/// does not work — that needs `OptiFabric` — so it is refused there.
#[tauri::command]
pub fn install_optifine(
    instance_id: String,
    jar_path: String,
    state: State<'_, SharedState>,
) -> IpcResult<String> {
    if state.running().is_some() {
        return Err(IpcError::invalid("close Minecraft before changing mods"));
    }
    let (instance, private_dir) = instance_dir(&state, &instance_id)?;
    if !optifine_supported(&instance.version_id) {
        return Err(IpcError::invalid(
            "OptiFine needs a Forge or NeoForge instance; on Fabric it requires OptiFabric",
        ));
    }
    let source = PathBuf::from(&jar_path);
    let file_name = source
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .ok_or_else(|| IpcError::invalid("the OptiFine jar path has no file name"))?;
    if mod_file_state(&file_name) != Some(true) {
        return Err(IpcError::invalid("the selected file is not a .jar"));
    }
    let metadata = std::fs::symlink_metadata(&source)
        .map_err(|error| storage_error("cannot inspect the OptiFine jar", error))?;
    if !metadata.file_type().is_file() {
        return Err(IpcError::invalid("the selected file is not a regular file"));
    }
    let bytes = std::fs::read(&source)
        .map_err(|error| storage_error("cannot read the OptiFine jar", error))?;
    validate_jar(&bytes)?;
    store_optifine_jar(&state, &instance, &private_dir, &file_name, &bytes)
}

/// Whether an `OptiFine` jar can be dropped into this instance's `mods`.
fn optifine_supported(version_id: &str) -> bool {
    version_id.contains("-forge-") || version_id.contains("-neoforge-")
}

/// Download the current stable `OptiFine` build for this instance's game
/// version from optifine.net and install it.
///
/// The site serves the file in two steps — an interstitial page that
/// carries the real `downloadx` link — which is followed here, then the
/// bytes are validated as a jar before anything is written.
#[tauri::command]
pub async fn download_optifine(
    instance_id: String,
    state: State<'_, SharedState>,
) -> IpcResult<String> {
    if state.running().is_some() {
        return Err(IpcError::invalid("close Minecraft before changing mods"));
    }
    let (instance, private_dir) = instance_dir(&state, &instance_id)?;
    if !optifine_supported(&instance.version_id) {
        return Err(IpcError::invalid(
            "OptiFine needs a Forge or NeoForge instance; on Fabric it requires OptiFabric",
        ));
    }
    let game = optifine_game_of(&instance.version_id).ok_or_else(|| {
        IpcError::invalid("cannot tell which Minecraft version this instance runs")
    })?;
    let client = reqwest::Client::builder()
        .user_agent(concat!("MinLauncher/", env!("CARGO_PKG_VERSION")))
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Network,
                "cannot create the downloader",
                error.to_string(),
            )
        })?;
    let page = fetch_text(&client, "https://optifine.net/downloads.php").await?;
    let file = optifine_file_for_game(&page, &game).ok_or_else(|| {
        IpcError::invalid(format!(
            "no stable OptiFine is published for Minecraft {game}"
        ))
    })?;
    let ad_page = fetch_text(&client, &format!("https://optifine.net/adloadx?f={file}")).await?;
    let link = optifine_download_link(&ad_page).ok_or_else(|| {
        IpcError::invalid("the OptiFine download page no longer carries a download link")
    })?;
    let response = client
        .get(format!("https://optifine.net/{link}"))
        .send()
        .await
        .map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Network,
                "cannot download OptiFine",
                error.to_string(),
            )
        })?;
    if !response.status().is_success() {
        return Err(IpcError::with_detail(
            ErrorCode::Network,
            "cannot download OptiFine",
            format!("optifine.net answered HTTP {}", response.status()),
        ));
    }
    let bytes = response.bytes().await.map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Network,
            "cannot read the OptiFine download",
            error.to_string(),
        )
    })?;
    validate_jar(&bytes)?;
    store_optifine_jar(&state, &instance, &private_dir, &file, &bytes)
}

async fn fetch_text(client: &reqwest::Client, url: &str) -> IpcResult<String> {
    let response = client.get(url).send().await.map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Network,
            "cannot reach optifine.net",
            error.to_string(),
        )
    })?;
    if !response.status().is_success() {
        return Err(IpcError::with_detail(
            ErrorCode::Network,
            "cannot reach optifine.net",
            format!("{url} answered HTTP {}", response.status()),
        ));
    }
    response.text().await.map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Network,
            "cannot read optifine.net",
            error.to_string(),
        )
    })
}

/// The stable `OptiFine` file name offered for one game on the downloads
/// page: the first main-table row of that game's section.
fn optifine_file_for_game(page: &str, game: &str) -> Option<String> {
    let heading = format!("<h2>Minecraft {game}</h2>");
    let start = page.find(&heading)? + heading.len();
    let rest = &page[start..];
    let bound = rest.find("<h2>Minecraft ").unwrap_or(rest.len());
    let section = &rest[..bound];
    let main = section.find("downloadLineMain")?;
    let after = &section[main..];
    let file_start = after.find("adloadx?f=")? + "adloadx?f=".len();
    let file_end = after[file_start..].find(".jar")? + file_start + ".jar".len();
    Some(after[file_start..file_end].to_string())
}

/// The `downloadx?…` link the interstitial page hands to the browser.
fn optifine_download_link(page: &str) -> Option<String> {
    let start = page.find("downloadx?f=")?;
    let link: String = page[start..]
        .chars()
        .take_while(|c| !matches!(c, '\'' | '"' | '<' | '>' | ' ' | '\t' | '\r' | '\n'))
        .collect();
    (!link.is_empty()).then_some(link)
}

/// The Minecraft version an instance runs, from its loader profile id.
fn optifine_game_of(version_id: &str) -> Option<String> {
    for marker in ["-forge-", "-neoforge-"] {
        if let Some((game, _)) = version_id.split_once(marker) {
            return Some(game.to_string());
        }
    }
    None
}

/// A jar is a non-empty zip archive; anything else is not installed.
fn validate_jar(bytes: &[u8]) -> IpcResult<()> {
    let archive = zip::ZipArchive::new(std::io::Cursor::new(bytes))
        .map_err(|error| IpcError::invalid(format!("the selected file is not a jar: {error}")))?;
    if archive.is_empty() {
        return Err(IpcError::invalid("the selected jar is empty"));
    }
    Ok(())
}

/// Whether a file name is one plain `.jar` name with no directory part.
fn plain_optifine_name(file_name: &str) -> bool {
    mod_file_state(file_name) == Some(true)
        && !file_name.contains(['/', '\\'])
        && Path::new(file_name).components().count() == 1
}

/// Write the jar into the instance's `mods`, behind a snapshot.
fn store_optifine_jar(
    state: &SharedState,
    instance: &ml_storage::Instance,
    private_dir: &Path,
    file_name: &str,
    bytes: &[u8],
) -> IpcResult<String> {
    // The downloaded name comes from a remote page: it must stay one
    // plain file name, or the write could leave the mods folder.
    if !plain_optifine_name(file_name) {
        return Err(IpcError::invalid("the OptiFine file name is unsafe"));
    }
    let mods_dir = mods_dir(private_dir)?;
    std::fs::create_dir_all(&mods_dir)
        .map_err(|error| storage_error("cannot create the mods folder", error))?;
    let target = mods_dir.join(file_name);
    if std::fs::symlink_metadata(&target).is_ok() {
        return Err(IpcError::invalid(format!(
            "{file_name} already exists in this instance"
        )));
    }
    let tracked = state.storage().instances().list_mods(&instance.id)?;
    crate::commands::snapshots::create_instance_snapshot(&instance.id, private_dir, tracked)?;
    std::fs::write(&target, bytes)
        .map_err(|error| storage_error("cannot install the OptiFine jar", error))?;
    Ok(file_name.to_string())
}

fn instance_dir(
    state: &SharedState,
    instance_id: &str,
) -> IpcResult<(ml_storage::Instance, PathBuf)> {
    let instance = state
        .storage()
        .instances()
        .get(instance_id)?
        .ok_or_else(|| IpcError::not_found("the selected instance no longer exists"))?;
    let private_dir = state.paths().instance_dir(&instance.id);
    if Path::new(&instance.game_dir) != private_dir || !is_plain_directory(&private_dir) {
        return Err(IpcError::invalid(
            "the private instance folder is missing or outside MinLauncher's managed data",
        ));
    }
    Ok((instance, private_dir))
}

fn mods_dir(private_dir: &Path) -> IpcResult<PathBuf> {
    let dir = private_dir.join(MODS);
    match std::fs::symlink_metadata(&dir) {
        Ok(metadata) if metadata.file_type().is_dir() => Ok(dir),
        Ok(_) => Err(IpcError::invalid(
            "the mods folder is not a regular directory",
        )),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(dir),
        Err(error) => Err(storage_error("cannot inspect the mods folder", error)),
    }
}

/// A mod file name that stays inside `mods` and names a regular file.
fn plain_mod_path(mods_dir: &Path, file_name: &str) -> IpcResult<PathBuf> {
    let relative = ml_core::safe_relative_path(file_name)
        .map_err(|_| IpcError::invalid("the mod file name is invalid"))?;
    if relative.components().count() != 1
        || file_name.contains(['/', '\\'])
        || mod_file_state(file_name).is_none()
    {
        return Err(IpcError::invalid("the file is not a mod of this instance"));
    }
    let path = mods_dir.join(&relative);
    match std::fs::symlink_metadata(&path) {
        Ok(metadata) if metadata.file_type().is_file() => Ok(path),
        Ok(_) => Err(IpcError::invalid("the mod file is not a regular file")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            Err(IpcError::not_found("the mod file no longer exists"))
        }
        Err(error) => Err(storage_error("cannot inspect the mod file", error)),
    }
}

/// Whether a file name belongs to the mods folder, and whether the loader loads it.
///
/// Windows compares names without case, and the loader takes any `*.jar`, so the check does too.
#[allow(clippy::case_sensitive_file_extension_comparisons)] // The name is lowercased above; the lint cannot see it.
fn mod_file_state(file_name: &str) -> Option<bool> {
    let lower = file_name.to_ascii_lowercase();
    if lower.ends_with(".jar.disabled") {
        Some(false)
    } else if lower.ends_with(".jar") {
        Some(true)
    } else {
        None
    }
}

/// The name a mod file has after enabling or disabling it.
fn toggled_name(file_name: &str, enabled: bool) -> IpcResult<String> {
    let lower = file_name.to_ascii_lowercase();
    if enabled {
        if !lower.ends_with(".jar.disabled") {
            return Err(IpcError::invalid("this mod is already enabled"));
        }
        Ok(file_name[..file_name.len() - ".disabled".len()].to_owned())
    } else if lower.ends_with(".jar.disabled") {
        Err(IpcError::invalid("this mod is already disabled"))
    } else {
        Ok(format!("{file_name}.disabled"))
    }
}

fn is_plain_directory(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|metadata| metadata.file_type().is_dir())
}

fn storage_error(message: &str, error: impl std::fmt::Display) -> IpcError {
    IpcError::with_detail(ErrorCode::Storage, message, error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn optifine_is_only_for_forge_and_neoforge_instances() {
        assert!(optifine_supported("1.20.1-forge-47.2.0"));
        assert!(optifine_supported("1.21.1-neoforge-21.1.10"));
        assert!(!optifine_supported("fabric-loader-0.16.9-1.21.4"));
        assert!(!optifine_supported("1.21.4"));
    }

    #[test]
    fn an_optifine_name_with_a_directory_part_is_refused() {
        assert!(plain_optifine_name("OptiFine_1.20.1_HD_U_I6.jar"));
        assert!(!plain_optifine_name("../evil.jar"));
        assert!(!plain_optifine_name("a/b.jar"));
        assert!(!plain_optifine_name("a\\b.jar"));
        assert!(!plain_optifine_name("evil.txt"));
        assert!(!plain_optifine_name("evil.jar.disabled"));
    }

    #[test]
    fn the_stable_optifine_file_is_taken_from_the_main_row_of_the_game() {
        // The shape of optifine.net/downloads.php: previews come first,
        // the stable build is the main row, the next game follows.
        let page = "<h2>Minecraft 1.20.1</h2>\
            <tr class='downloadLinePreview'><td><a href=\"http://optifine.net/adloadx?f=preview_OptiFine_1.20.1_HD_U_I7_pre1.jar\">Download</a></td></tr>\
            <tr class='downloadLine downloadLineMain'><td>OptiFine HD U I6</td>\
            <td class='colDownload'><a href=\"http://adfoc.us/serve/sitelinks/?id=475250&url=http://optifine.net/adloadx?f=OptiFine_1.20.1_HD_U_I6.jar&x=128d\">Download</a></td></tr>\
            <h2>Minecraft 1.20</h2><tr class='downloadLineMain'><a href=\"adloadx?f=OptiFine_1.20_HD_U_I5.jar\">x</a></tr>";
        assert_eq!(
            optifine_file_for_game(page, "1.20.1").as_deref(),
            Some("OptiFine_1.20.1_HD_U_I6.jar")
        );
        assert_eq!(optifine_file_for_game(page, "26.3"), None);
    }

    #[test]
    fn a_game_with_only_previews_has_no_stable_optifine() {
        let page = "<h2>Minecraft 26.3</h2>\
            <tr class='downloadLinePreview'><a href=\"adloadx?f=preview_OptiFine_26.3_HD_U_K3_pre5.jar\">Download</a></tr>\
            <h2>Minecraft 1.21.11</h2><tr class='downloadLineMain'><a href=\"adloadx?f=OptiFine_1.21.11_HD_U_J9.jar\">x</a></tr>";
        assert_eq!(optifine_file_for_game(page, "26.3"), None);
        assert_eq!(
            optifine_file_for_game(page, "1.21.11").as_deref(),
            Some("OptiFine_1.21.11_HD_U_J9.jar")
        );
    }

    #[test]
    fn the_download_link_is_taken_from_the_interstitial_page() {
        let page = "<a href='downloadx?f=OptiFine_1.20.1_HD_U_I6.jar&x=7084ec96f94e03f3acfa7b5a4e253baa' onclick='onDownload()'>Download</a>";
        assert_eq!(
            optifine_download_link(page).as_deref(),
            Some("downloadx?f=OptiFine_1.20.1_HD_U_I6.jar&x=7084ec96f94e03f3acfa7b5a4e253baa")
        );
        assert_eq!(optifine_download_link("<p>nothing here</p>"), None);
    }

    #[test]
    fn the_game_of_an_instance_comes_from_its_loader_profile_id() {
        assert_eq!(
            optifine_game_of("1.20.1-forge-47.4.10").as_deref(),
            Some("1.20.1")
        );
        assert_eq!(
            optifine_game_of("26.1.2-neoforge-26.1.2.10").as_deref(),
            Some("26.1.2")
        );
        assert_eq!(optifine_game_of("fabric-loader-0.16.9-1.21.4"), None);
    }

    #[test]
    fn only_jar_files_of_the_mods_folder_are_listed() {
        assert_eq!(mod_file_state("sodium.jar"), Some(true));
        assert_eq!(mod_file_state("sodium.jar.disabled"), Some(false));
        assert_eq!(mod_file_state("Sodium.JAR"), Some(true));
        assert_eq!(mod_file_state("Sodium.JAR.DISABLED"), Some(false));
        assert_eq!(mod_file_state("sodium.jar.txt"), None);
        assert_eq!(mod_file_state("notes.txt"), None);
    }

    #[test]
    fn toggling_a_mod_renames_it_both_ways() {
        assert_eq!(
            toggled_name("sodium.jar", false).unwrap(),
            "sodium.jar.disabled"
        );
        assert_eq!(
            toggled_name("sodium.jar.disabled", true).unwrap(),
            "sodium.jar"
        );
        assert_eq!(
            toggled_name("Sodium.JAR.DISABLED", true).unwrap(),
            "Sodium.JAR"
        );
        assert!(toggled_name("sodium.jar", true).is_err());
        assert!(toggled_name("sodium.jar.disabled", false).is_err());
    }

    #[test]
    fn a_mod_path_cannot_leave_the_mods_folder() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        std::fs::write(dir.join("sodium.jar"), b"jar").unwrap();

        assert!(plain_mod_path(dir, "sodium.jar").is_ok());
        for name in [
            "../sodium.jar",
            "sub/sodium.jar",
            "C:\\sodium.jar",
            "notes.txt",
        ] {
            assert!(plain_mod_path(dir, name).is_err(), "{name}");
        }
    }

    #[test]
    fn the_panel_lists_disables_and_removes_a_mod() {
        use std::io::Write;
        use std::sync::Arc;
        use tauri::Manager;

        let temp = tempfile::tempdir().unwrap();
        let paths = ml_core::AppPaths::new(temp.path().join("data"), temp.path().join("cache"));
        paths.ensure_dirs().unwrap();
        let private_dir = paths.instance_dir("mods-panel");
        std::fs::create_dir_all(private_dir.join("mods")).unwrap();

        // A real Fabric jar, so the name and version come from the manifest, not the file name.
        {
            let file = std::fs::File::create(private_dir.join("mods/sodium.jar")).unwrap();
            let mut writer = zip::ZipWriter::new(file);
            writer
                .start_file(
                    "fabric.mod.json",
                    zip::write::SimpleFileOptions::default()
                        .compression_method(zip::CompressionMethod::Stored),
                )
                .unwrap();
            writer
                .write_all(br#"{"id":"sodium","name":"Sodium","version":"0.6.13"}"#)
                .unwrap();
            writer.finish().unwrap();
        }

        let platform = ml_core::Platform::new(ml_core::OsName::Windows, ml_core::OsArch::X86_64);
        let state = Arc::new(crate::state::AppState::new(paths, platform).unwrap());
        state
            .storage()
            .instances()
            .upsert(&ml_storage::Instance {
                id: "mods-panel".into(),
                version_id: "fabric-loader-0.17.2-1.21.1".into(),
                name: "Mods panel".into(),
                game_dir: private_dir.to_string_lossy().into_owned(),
                java_path: None,
                jvm_args: None,
                created_at: "2026-11-25T00:00:00Z".into(),
            })
            .unwrap();
        let app = tauri::test::mock_builder()
            .manage(state)
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();

        let listed = list_instance_mods(
            "mods-panel".into(),
            app.state::<crate::state::SharedState>(),
        )
        .unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].display_name, "Sodium");
        assert_eq!(listed[0].version.as_deref(), Some("0.6.13"));
        assert!(listed[0].enabled);

        set_instance_mod_enabled(
            "mods-panel".into(),
            "sodium.jar".into(),
            false,
            app.state::<crate::state::SharedState>(),
        )
        .unwrap();
        assert!(private_dir.join("mods/sodium.jar.disabled").is_file());
        let disabled = list_instance_mods(
            "mods-panel".into(),
            app.state::<crate::state::SharedState>(),
        )
        .unwrap();
        assert_eq!(disabled.len(), 1);
        assert!(!disabled[0].enabled);

        remove_instance_mod(
            "mods-panel".into(),
            "sodium.jar.disabled".into(),
            app.state::<crate::state::SharedState>(),
        )
        .unwrap();
        assert!(!private_dir.join("mods/sodium.jar.disabled").exists());
        let snapshots = std::fs::read_dir(private_dir.join(".minlauncher-snapshots"))
            .unwrap()
            .count();
        assert_eq!(snapshots, 1, "removing a mod keeps one snapshot");
        assert!(
            list_instance_mods(
                "mods-panel".into(),
                app.state::<crate::state::SharedState>(),
            )
            .unwrap()
            .is_empty()
        );
    }
}
