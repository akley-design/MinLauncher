//! Running the official Forge/NeoForge installers and fetching the
//! libraries of a composed profile.

use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use ml_core::AppPaths;
use ml_minecraft::download::{DownloadTask, Downloader, hash_file};
use ml_minecraft::install::InstallLayout;
use ml_minecraft::version::VersionJson;
use serde_json::Value;

use crate::error::{ErrorCode, IpcError, IpcResult};

use super::profile::find_loader_profile;
use super::{network_error, valid_sha1};

/// The Forge/NeoForge installers refuse to run into a directory without
/// a Minecraft launcher profile ("you need to run the launcher first!").
/// A minimal empty profiles file satisfies them; the profile they inject
/// is read back from the staging tree either way.
pub(super) fn seed_launcher_profiles(staging_root: &Path) -> IpcResult<()> {
    fs::write(
        staging_root.join("launcher_profiles.json"),
        br#"{"profiles":{},"settings":{},"version":3}"#,
    )
    .map_err(IpcError::from)
}

/// The tail of an installer's combined output, for an error detail.
pub(super) fn installer_output_tail(output: &std::process::Output) -> String {
    let mut text = String::from_utf8_lossy(&output.stdout).into_owned();
    text.push_str(&String::from_utf8_lossy(&output.stderr));
    let tail: String = text.chars().rev().take(1600).collect();
    tail.chars().rev().collect()
}

#[allow(clippy::too_many_lines)] // The profile install is one transaction.
pub(super) async fn install_forge_profile(
    http: &reqwest::Client,
    service: &mut ml_minecraft::MinecraftService,
    paths: &AppPaths,
    game_version: &str,
    forge_maven_version: &str,
    base_version: &VersionJson,
    profile_id: &str,
) -> IpcResult<Value> {
    let runtime = base_version.java_runtime();
    let runtime_home = paths.jre_dir_for(&runtime.component);
    if !ml_launch::jvm::java_in_home(&runtime_home).is_file() {
        let plan = service
            .runtime_plan(&runtime.component)
            .await
            .map_err(|error| network_error("cannot prepare Java for the Forge installer", error))?;
        let installed = service
            .install_runtime_plan(&plan, Arc::new(|_| {}))
            .await
            .map_err(|error| {
                network_error("cannot download Java for the Forge installer", error)
            })?;
        if !installed.is_success() {
            return Err(IpcError::with_detail(
                ErrorCode::Network,
                "cannot install Java for the Forge installer",
                "the runtime download was incomplete",
            ));
        }
    }
    let java = ml_launch::jvm::find_runtime(paths, &runtime, None).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Launch,
            "cannot find Java for the Forge installer",
            error.to_string(),
        )
    })?;
    let artifact = forge_maven_version.to_string();
    let base_url = format!(
        "https://maven.minecraftforge.net/net/minecraftforge/forge/{artifact}/forge-{artifact}-installer.jar"
    );
    let installer_url = base_url;
    let hash_url = format!("{installer_url}.sha1");
    let hash_response = http
        .get(&hash_url)
        .send()
        .await
        .map_err(|error| network_error("cannot fetch the Forge installer checksum", error))?;
    if !hash_response.status().is_success() {
        return Err(IpcError::with_detail(
            ErrorCode::Network,
            "cannot verify the Forge installer",
            format!(
                "Maven returned HTTP {} for the checksum",
                hash_response.status()
            ),
        ));
    }
    let hash_text = hash_response
        .text()
        .await
        .map_err(|error| network_error("cannot read the Forge installer checksum", error))?;
    let expected = hash_text
        .split_whitespace()
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    if expected.len() != 40 || !expected.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(IpcError::invalid(
            "Forge returned an invalid installer checksum",
        ));
    }
    let installer = paths
        .cache_dir
        .join("forge-installers")
        .join(format!("forge-{artifact}-installer.jar"));
    download_file_verified(&installer_url, &expected, &installer).await?;
    let staging_root = paths
        .cache_dir
        .join(format!("forge-stage-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&staging_root).map_err(IpcError::from)?;
    seed_launcher_profiles(&staging_root)?;
    let java_path = java.executable;
    let installer_path = installer.clone();
    let root_path = staging_root.clone();
    let mut command = tokio::process::Command::new(java_path);
    command
        .arg("-jar")
        .arg(installer_path)
        .arg("--installClient")
        .arg(root_path)
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.as_std_mut().creation_flags(0x0800_0000);
    }
    let output = match tokio::time::timeout(Duration::from_secs(15 * 60), command.output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(error)) => {
            let _ = fs::remove_dir_all(&staging_root);
            return Err(IpcError::with_detail(
                ErrorCode::Launch,
                "cannot start the Forge installer",
                error.to_string(),
            ));
        }
        Err(_) => {
            let _ = fs::remove_dir_all(&staging_root);
            return Err(IpcError::new(
                ErrorCode::Launch,
                "Forge installation timed out after 15 minutes",
            ));
        }
    };
    if !output.status.success() {
        let _ = fs::remove_dir_all(&staging_root);
        return Err(IpcError::with_detail(
            ErrorCode::Launch,
            "Forge installer failed",
            installer_output_tail(&output),
        ));
    }
    let profile = match find_loader_profile(
        &staging_root,
        game_version,
        profile_id,
        "forge",
        forge_maven_version,
    ) {
        Ok(profile) => profile,
        Err(error) => {
            let _ = fs::remove_dir_all(&staging_root);
            return Err(error);
        }
    };
    let staged_libraries = staging_root.join("libraries");
    if staged_libraries.is_dir()
        && let Err(error) = copy_tree(&staged_libraries, &paths.libraries_dir)
    {
        let _ = fs::remove_dir_all(&staging_root);
        return Err(IpcError::with_detail(
            ErrorCode::Storage,
            "cannot copy Forge libraries",
            error,
        ));
    }
    let _ = fs::remove_dir_all(staging_root);
    Ok(profile)
}

#[allow(clippy::too_many_lines)] // One profile installs in one staged transaction.
pub(super) async fn install_neoforge_profile(
    http: &reqwest::Client,
    service: &mut ml_minecraft::MinecraftService,
    paths: &AppPaths,
    game_version: &str,
    neoforge_version: &str,
    base_version: &VersionJson,
    profile_id: &str,
) -> IpcResult<Value> {
    let runtime = base_version.java_runtime();
    let runtime_home = paths.jre_dir_for(&runtime.component);
    if !ml_launch::jvm::java_in_home(&runtime_home).is_file() {
        let plan = service
            .runtime_plan(&runtime.component)
            .await
            .map_err(|error| {
                network_error("cannot prepare Java for the NeoForge installer", error)
            })?;
        let installed = service
            .install_runtime_plan(&plan, Arc::new(|_| {}))
            .await
            .map_err(|error| {
                network_error("cannot download Java for the NeoForge installer", error)
            })?;
        if !installed.is_success() {
            return Err(IpcError::with_detail(
                ErrorCode::Network,
                "cannot install Java for the NeoForge installer",
                "the runtime download was incomplete",
            ));
        }
    }
    let java = ml_launch::jvm::find_runtime(paths, &runtime, None).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Launch,
            "cannot find Java for the NeoForge installer",
            error.to_string(),
        )
    })?;
    let base = format!(
        "https://maven.neoforged.net/releases/net/neoforged/neoforge/{neoforge_version}/neoforge-{neoforge_version}-installer.jar"
    );
    let response = http
        .get(format!("{base}.sha1"))
        .send()
        .await
        .map_err(|error| network_error("cannot fetch the NeoForge installer checksum", error))?;
    if !response.status().is_success() {
        return Err(IpcError::with_detail(
            ErrorCode::Network,
            "cannot verify the NeoForge installer",
            format!("Maven returned HTTP {} for the checksum", response.status()),
        ));
    }
    let expected = response
        .text()
        .await
        .map_err(|error| network_error("cannot read the NeoForge installer checksum", error))?
        .split_whitespace()
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    if !valid_sha1(&expected) {
        return Err(IpcError::invalid(
            "NeoForge returned an invalid installer checksum",
        ));
    }
    let installer = paths
        .cache_dir
        .join("neoforge-installers")
        .join(format!("neoforge-{neoforge_version}-installer.jar"));
    download_file_verified(&base, &expected, &installer).await?;
    let staging_root = paths
        .cache_dir
        .join(format!("neoforge-stage-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&staging_root).map_err(IpcError::from)?;
    seed_launcher_profiles(&staging_root)?;
    let mut command = tokio::process::Command::new(java.executable);
    command
        .arg("-jar")
        .arg(&installer)
        .arg("--installClient")
        .arg(&staging_root)
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.as_std_mut().creation_flags(0x0800_0000);
    }
    let output = match tokio::time::timeout(Duration::from_secs(15 * 60), command.output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(error)) => {
            let _ = fs::remove_dir_all(&staging_root);
            return Err(IpcError::with_detail(
                ErrorCode::Launch,
                "cannot start the NeoForge installer",
                error.to_string(),
            ));
        }
        Err(_) => {
            let _ = fs::remove_dir_all(&staging_root);
            return Err(IpcError::new(
                ErrorCode::Launch,
                "NeoForge installation timed out after 15 minutes",
            ));
        }
    };
    if !output.status.success() {
        let _ = fs::remove_dir_all(&staging_root);
        return Err(IpcError::with_detail(
            ErrorCode::Launch,
            "NeoForge installer failed",
            installer_output_tail(&output),
        ));
    }
    let profile = match find_loader_profile(
        &staging_root,
        game_version,
        profile_id,
        "neoforge",
        neoforge_version,
    ) {
        Ok(profile) => profile,
        Err(error) => {
            let _ = fs::remove_dir_all(&staging_root);
            return Err(error);
        }
    };
    let staged_libraries = staging_root.join("libraries");
    if staged_libraries.is_dir()
        && let Err(error) = copy_tree(&staged_libraries, &paths.libraries_dir)
    {
        let _ = fs::remove_dir_all(&staging_root);
        return Err(IpcError::with_detail(
            ErrorCode::Storage,
            "cannot copy NeoForge libraries",
            error,
        ));
    }
    let _ = fs::remove_dir_all(staging_root);
    Ok(profile)
}

pub(super) async fn ensure_profile_libraries(
    version: &VersionJson,
    layout: &InstallLayout,
    paths: &AppPaths,
    platform: ml_core::Platform,
) -> IpcResult<()> {
    let mut tasks = Vec::new();
    for library in version.resolve_libraries(platform, Some(&version.id)) {
        if let (Some(relative), Some(download)) =
            (library.artifact_path(), library.artifact.as_ref())
        {
            let relative_path = ml_core::safe_relative_path(&relative).map_err(|error| {
                IpcError::with_detail(
                    ErrorCode::InvalidInput,
                    "a loader library path is unsafe",
                    error.to_string(),
                )
            })?;
            let target = layout.library_path(&relative_path.to_string_lossy());
            if !file_matches(&target, &download.sha1) {
                tasks.push(
                    DownloadTask::new(download.url.clone(), target, nonempty_hash(&download.sha1))
                        .with_size((download.size > 0).then_some(download.size)),
                );
            }
        }
        for (classifier, download) in &library.natives {
            let Some(relative) = library.native_path(classifier) else {
                continue;
            };
            let relative_path = ml_core::safe_relative_path(&relative).map_err(|error| {
                IpcError::with_detail(
                    ErrorCode::InvalidInput,
                    "a loader native path is unsafe",
                    error.to_string(),
                )
            })?;
            let target = paths.libraries_dir.join(relative_path);
            if !file_matches(&target, &download.sha1) {
                tasks.push(
                    DownloadTask::new(download.url.clone(), target, nonempty_hash(&download.sha1))
                        .with_size((download.size > 0).then_some(download.size)),
                );
            }
        }
    }
    if tasks.is_empty() {
        return Ok(());
    }
    let downloader = Downloader::new()
        .map_err(|error| network_error("cannot create the library downloader", error))?;
    let result = downloader
        .download_all(tasks)
        .await
        .map_err(|error| network_error("cannot download modloader libraries", error))?;
    if !result.is_success() {
        return Err(IpcError::with_detail(
            ErrorCode::Network,
            "cannot install modloader libraries",
            result
                .failed
                .iter()
                .map(|(url, cause)| format!("{url}: {cause}"))
                .collect::<Vec<_>>()
                .join("; "),
        ));
    }
    Ok(())
}

pub(super) async fn download_file_verified(url: &str, sha1: &str, target: &Path) -> IpcResult<()> {
    if file_matches(target, sha1) {
        return Ok(());
    }
    let parent = target
        .parent()
        .ok_or_else(|| IpcError::invalid("download path has no parent directory"))?;
    fs::create_dir_all(parent).map_err(IpcError::from)?;
    let task = DownloadTask::new(url, target, Some(sha1.to_string()));
    let downloader = Downloader::new()
        .map_err(|error| network_error("cannot create the verified downloader", error))?;
    let result = downloader
        .download_all(vec![task])
        .await
        .map_err(|error| network_error("cannot download a loader file", error))?;
    if result.is_success() && file_matches(target, sha1) {
        Ok(())
    } else {
        Err(IpcError::with_detail(
            ErrorCode::Network,
            "cannot verify a downloaded loader file",
            result
                .failed
                .iter()
                .map(|(_, cause)| cause.as_str())
                .collect::<Vec<_>>()
                .join("; "),
        ))
    }
}

pub(super) fn copy_client_jar(
    source: &Path,
    target: &Path,
    version: &VersionJson,
) -> IpcResult<()> {
    let client =
        version.downloads.client.as_ref().ok_or_else(|| {
            IpcError::invalid("the base Minecraft release has no client download")
        })?;
    if !source.is_file()
        || !hash_file(source).is_ok_and(|hash| hash.eq_ignore_ascii_case(&client.sha1))
    {
        return Err(IpcError::invalid(
            "the installed Minecraft client jar is missing or corrupt",
        ));
    }
    fs::copy(source, target).map_err(IpcError::from)?;
    Ok(())
}

pub(super) fn file_matches(path: &Path, sha1: &str) -> bool {
    path.is_file()
        && (sha1.is_empty()
            || hash_file(path).is_ok_and(|actual| actual.eq_ignore_ascii_case(sha1)))
}

pub(super) fn nonempty_hash(hash: &str) -> Option<String> {
    (!hash.is_empty()).then(|| hash.to_string())
}

pub(super) fn copy_tree(source: &Path, destination: &Path) -> Result<(), String> {
    for entry in walkdir::WalkDir::new(source).follow_links(false) {
        let entry = entry.map_err(|error| error.to_string())?;
        if !entry.file_type().is_file() {
            continue;
        }
        let relative = entry
            .path()
            .strip_prefix(source)
            .map_err(|error| error.to_string())?;
        let safe = ml_core::safe_relative_path(&relative.to_string_lossy())
            .map_err(|error| error.to_string())?;
        let target = destination.join(safe);
        let parent = target
            .parent()
            .ok_or_else(|| "library path has no parent".to_string())?;
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        fs::copy(entry.path(), &target).map_err(|error| error.to_string())?;
    }
    Ok(())
}
