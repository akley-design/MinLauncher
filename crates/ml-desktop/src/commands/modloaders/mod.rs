//! The stable Forge and Fabric releases available for each Minecraft release.

use std::fs;
use std::sync::Arc;
use std::time::Duration;

use ml_core::AppPaths;
use ml_minecraft::install::InstallLayout;
use ml_minecraft::version::VersionJson;
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::error::{ErrorCode, IpcError, IpcResult};
use crate::state::SharedState;

mod catalog;
mod install;
mod profile;

use catalog::{
    fetch_catalog, fetch_fabric_api_artifact, fetch_fabric_profile, fetch_knot_profile,
    fetch_newest_fabric_api_version, forge_short_version, is_safe_version_token,
    is_supported_minecraft_release, network_error, now_seconds, read_catalog_cache, valid_sha1,
    write_catalog_cache,
};
use install::{
    copy_client_jar, download_file_verified, ensure_profile_libraries, file_matches,
    install_forge_profile, install_neoforge_profile,
};
use profile::{compose_fabric_profile, compose_forge_profile, compose_knot_profile};

const FORGE_PROMOTIONS: &str =
    "https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json";
const FORGE_MAVEN_METADATA: &str =
    "https://maven.minecraftforge.net/net/minecraftforge/forge/maven-metadata.xml";
const NEOFORGE_MAVEN_METADATA: &str =
    "https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml";
const FABRIC_META_BASE: &str = "https://meta.fabricmc.net/v2";
const FABRIC_GAMES: &str = "https://meta.fabricmc.net/v2/versions/game";
const LEGACY_GAMES: &str = "https://meta.legacyfabric.net/v2/versions/game";
const QUILT_META: &str = "https://meta.quiltmc.org/v3";
const LEGACY_META: &str = "https://meta.legacyfabric.net/v2";
const MODRINTH_FABRIC_API: &str = "https://api.modrinth.com/v2/project/P7dR8mSH/version";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
/// Stable Forge and Fabric choices for supported Minecraft releases.
pub struct ModloaderCatalog {
    /// The entries are ordered newest Minecraft release first.
    pub versions: Vec<ModloaderVersion>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
/// The recommended loader builds for one Minecraft release.
pub struct ModloaderVersion {
    /// The stable Minecraft release identifier.
    pub minecraft_version: String,
    /// Forge's recommended build, or its latest promoted build.
    pub forge_version: Option<String>,
    /// Exact Forge Maven version; older builds can append the game version.
    #[serde(default)]
    pub forge_maven_version: Option<String>,
    /// Every published Forge Maven build for this release, newest first.
    #[serde(default)]
    pub forge_versions: Vec<String>,
    /// The newest Fabric Loader build marked stable.
    pub fabric_loader: Option<String>,
    /// Every published Fabric Loader build for this release, newest first.
    #[serde(default)]
    pub fabric_loaders: Vec<String>,
    /// The newest stable Fabric API version compatible with this release.
    pub fabric_api_version: Option<String>,
    /// Newest stable `NeoForge` build compatible with this release.
    #[serde(default)]
    pub neoforge_version: Option<String>,
    /// Every published `NeoForge` build for this release, newest first.
    #[serde(default)]
    pub neoforge_versions: Vec<String>,
    /// Newest non-beta Quilt Loader build for this release.
    #[serde(default)]
    pub quilt_loader: Option<String>,
    /// Every published Quilt Loader build for this release, newest first.
    #[serde(default)]
    pub quilt_loaders: Vec<String>,
    /// Newest stable Legacy Fabric Loader build for this release.
    #[serde(default)]
    pub legacy_fabric_loader: Option<String>,
    /// Every published Legacy Fabric Loader build, newest first.
    #[serde(default)]
    pub legacy_fabric_loaders: Vec<String>,
}

impl ModloaderVersion {
    /// The build installed when the user did not pick one.
    fn default_build(&self, loader: &str) -> Option<&str> {
        match loader {
            "forge" => self.forge_maven_version.as_deref(),
            "fabric" => self.fabric_loader.as_deref(),
            "neoforge" => self.neoforge_version.as_deref(),
            "quilt" => self.quilt_loader.as_deref(),
            _ => self.legacy_fabric_loader.as_deref(),
        }
    }
}

/// Every build the catalog publishes for one loader, newest first.
fn build_candidates(entry: &ModloaderVersion, loader: &str) -> Vec<String> {
    let (scalar, list) = match loader {
        "forge" => (entry.forge_maven_version.as_deref(), &entry.forge_versions),
        "fabric" => (entry.fabric_loader.as_deref(), &entry.fabric_loaders),
        "neoforge" => (entry.neoforge_version.as_deref(), &entry.neoforge_versions),
        "quilt" => (entry.quilt_loader.as_deref(), &entry.quilt_loaders),
        _ => (
            entry.legacy_fabric_loader.as_deref(),
            &entry.legacy_fabric_loaders,
        ),
    };
    if !list.is_empty() {
        return list.clone();
    }
    scalar.map_or_else(Vec::new, |one| vec![one.to_string()])
}

#[derive(Debug, Clone, Deserialize)]
/// The user selection sent to the loader installation command.
pub struct CreateModloaderInstanceOptions {
    /// The display name of the isolated instance.
    pub name: String,
    /// A stable Minecraft release from the loader catalog.
    pub minecraft_version: String,
    /// One of `forge`, `fabric`, `neoforge`, `quilt`, or `legacyfabric`.
    pub loader: String,
    /// Exact loader build to install; empty means the catalog default
    /// (recommended/promoted for Forge, newest stable otherwise).
    #[serde(default)]
    pub loader_version: String,
}

/// Resolve stable loaders from their publishers and intersect them with Mojang releases.
#[tauri::command]
pub async fn list_modloader_versions(state: State<'_, SharedState>) -> IpcResult<ModloaderCatalog> {
    let paths = state.paths();
    let cache_path = paths.cache_dir.join("modloader-catalog-v5.json");
    if let Some(cache) = read_catalog_cache(&cache_path)
        && now_seconds()
            .checked_sub(cache.fetched_at)
            .is_some_and(|age| age < 6 * 60 * 60)
    {
        return Ok(cache.catalog);
    }
    let http = reqwest::Client::builder()
        .user_agent(concat!("MinLauncher/", env!("CARGO_PKG_VERSION")))
        .timeout(Duration::from_secs(25))
        .build()
        .map_err(|error| network_error("cannot create the modloader catalog client", error))?;

    let loaded = fetch_catalog(&http).await;

    match loaded {
        Ok(catalog) => {
            if let Err(error) = write_catalog_cache(&cache_path, &catalog) {
                tracing::warn!("cannot cache the modloader catalog: {error}");
            }
            Ok(catalog)
        }
        Err(error) => read_catalog_cache(&cache_path).map_or(Err(error), |cache| Ok(cache.catalog)),
    }
}

/// Install the selected stable loader and create one isolated game instance.
#[tauri::command]
#[allow(clippy::too_many_lines)] // The loader install is one transaction.
pub async fn create_modloader_instance(
    options: CreateModloaderInstanceOptions,
    state: State<'_, SharedState>,
) -> IpcResult<crate::commands::instances::InstanceList> {
    let name = options.name.trim().to_string();
    if name.is_empty() {
        return Err(IpcError::invalid("the instance name cannot be empty"));
    }
    let loader = options.loader.as_str();
    if !matches!(
        loader,
        "forge" | "fabric" | "neoforge" | "quilt" | "legacyfabric"
    ) {
        return Err(IpcError::invalid("unknown modloader"));
    }
    let instance_id = crate::commands::instances::instance_id(&name);
    if instance_id.is_empty() {
        return Err(IpcError::invalid(
            "the instance name has no usable characters",
        ));
    }
    if state.storage().instances().get(&instance_id)?.is_some() {
        return Err(IpcError::invalid(
            "an instance with this name already exists",
        ));
    }

    let _activity = state.begin_activity()?;
    let paths = state.paths();
    let http = http_client()?;
    let catalog = catalog_for_install(&paths, &http).await?;
    let selected = catalog
        .versions
        .iter()
        .find(|entry| entry.minecraft_version == options.minecraft_version)
        .ok_or_else(|| {
            IpcError::invalid("this Minecraft release is not in the current modloader catalog")
        })?;
    let requested = options.loader_version.trim().to_string();
    let builds = build_candidates(selected, loader);
    let loader_version: String = if requested.is_empty() {
        selected
            .default_build(loader)
            .or_else(|| builds.first().map(String::as_str))
            .ok_or_else(|| {
                IpcError::invalid(format!(
                    "{loader} is not available for Minecraft {}",
                    selected.minecraft_version
                ))
            })?
            .to_string()
    } else if builds.iter().any(|build| build == &requested) {
        requested
    } else {
        return Err(IpcError::invalid(format!(
            "{loader} build {requested} is not published for Minecraft {}",
            selected.minecraft_version
        )));
    };
    // For Forge the catalog default is the promoted build; an explicit
    // pick is a full Maven version, whose short form names the profile.
    let forge_version: String = if loader == "forge" {
        forge_short_version(&selected.minecraft_version, &loader_version)
    } else {
        selected.forge_version.clone().unwrap_or_default()
    };
    if !is_supported_minecraft_release(&selected.minecraft_version)
        || !is_safe_version_token(&loader_version)
        || (loader == "forge" && !is_safe_version_token(&forge_version))
    {
        return Err(IpcError::invalid(
            "the selected version metadata is invalid",
        ));
    }

    let version_id = match loader {
        "fabric" | "legacyfabric" => {
            ml_minecraft::fabric::profile_id(&selected.minecraft_version, &loader_version)
        }
        "quilt" => format!(
            "quilt-loader-{loader_version}-{}",
            selected.minecraft_version
        ),
        "forge" => format!("{}-forge-{forge_version}", selected.minecraft_version),
        _ => format!("{}-neoforge-{loader_version}", selected.minecraft_version),
    };
    let game_directory = paths.instance_dir(&instance_id);
    if game_directory.exists() {
        return Err(IpcError::invalid("the instance directory already exists"));
    }

    let mut service = state.service_clone();
    let base_options = crate::commands::versions::InstallOptions {
        version_id: selected.minecraft_version.clone(),
        allow_network: true,
    };
    let base_installed = state
        .storage()
        .versions()
        .is_installed(&selected.minecraft_version)?;
    let base_json_path = state
        .storage()
        .versions()
        .json_path(&selected.minecraft_version)?;
    let base_is_usable = base_installed
        && base_json_path.as_deref().is_some_and(|json_path| {
            fs::read(json_path)
                .ok()
                .and_then(|bytes| VersionJson::parse(&bytes).ok())
                .is_some_and(|version| {
                    version.downloads.client.as_ref().is_some_and(|client| {
                        file_matches(
                            &paths
                                .version_dir(&selected.minecraft_version)
                                .join("client.jar"),
                            &client.sha1,
                        )
                    })
                })
        });
    if !base_is_usable {
        let reporter: crate::commands::versions::InstallReporter = Arc::new(|_| {});
        crate::commands::versions::install_version_files(
            &mut service,
            state.storage(),
            &paths,
            &base_options,
            &reporter,
        )
        .await?;
    }
    let base_json_path = state
        .storage()
        .versions()
        .json_path(&selected.minecraft_version)?
        .ok_or_else(|| IpcError::not_found("the base Minecraft profile is missing"))?;
    let base_json = fs::read(&base_json_path).map_err(IpcError::from)?;
    let base_version = VersionJson::parse(&base_json)?;

    // Fabric API is a mod on top of the loader, not part of it: a game
    // version without a published API still gets a working loader-only
    // instance instead of disappearing from the catalog. The catalog no
    // longer carries the API version; it is resolved here, for the
    // chosen game only.
    let api_version_owned: Option<String> = if loader == "fabric" {
        match &selected.fabric_api_version {
            Some(version) => Some(version.clone()),
            None => fetch_newest_fabric_api_version(&http, &selected.minecraft_version).await?,
        }
    } else {
        None
    };
    let api_artifact = match api_version_owned.as_deref() {
        Some(api_version) => {
            if !is_safe_version_token(api_version) {
                return Err(IpcError::invalid(
                    "the selected Fabric API version metadata is invalid",
                ));
            }
            Some(fetch_fabric_api_artifact(&http, &selected.minecraft_version, api_version).await?)
        }
        None => None,
    };
    let existing_version_path = paths.version_dir(&version_id).join("version.json");
    let profile_value = if existing_version_path.is_file() {
        let existing = fs::read(&existing_version_path).map_err(IpcError::from)?;
        serde_json::from_slice(&existing).map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Storage,
                "the installed loader profile is invalid",
                error.to_string(),
            )
        })?
    } else if loader == "fabric" {
        let game_version = selected.minecraft_version.clone();
        let profile = fetch_fabric_profile(&http, &game_version, &loader_version).await?;
        compose_fabric_profile(&base_json, &game_version, &loader_version, profile)?
    } else if loader == "legacyfabric" {
        let game_version = selected.minecraft_version.clone();
        let profile =
            fetch_knot_profile(&http, LEGACY_META, &game_version, &loader_version).await?;
        compose_knot_profile(&base_json, &version_id, &game_version, profile)?
    } else if loader == "quilt" {
        let game_version = selected.minecraft_version.clone();
        let profile = fetch_knot_profile(&http, QUILT_META, &game_version, &loader_version).await?;
        compose_knot_profile(&base_json, &version_id, &game_version, profile)?
    } else if loader == "forge" {
        let profile = install_forge_profile(
            &http,
            &mut service,
            &paths,
            &selected.minecraft_version,
            &loader_version,
            &base_version,
            &version_id,
        )
        .await?;
        compose_forge_profile(&base_json, profile, &version_id)?
    } else {
        let profile = install_neoforge_profile(
            &http,
            &mut service,
            &paths,
            &selected.minecraft_version,
            &loader_version,
            &base_version,
            &version_id,
        )
        .await?;
        compose_forge_profile(&base_json, profile, &version_id)?
    };
    let normalized = serde_json::to_vec_pretty(&profile_value).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Storage,
            "cannot write the modloader profile",
            error.to_string(),
        )
    })?;
    let version = VersionJson::parse(&normalized)?;
    if version.id != version_id {
        return Err(IpcError::invalid(
            "the loader profile has an unexpected version identifier",
        ));
    }
    let layout = InstallLayout::new(paths.clone(), state.platform());
    ensure_profile_libraries(&version, &layout, &paths, state.platform()).await?;

    let version_dir = paths.version_dir(&version_id);
    let version_dir_existed = version_dir.exists();
    if version_dir_existed
        && !version
            .downloads
            .client
            .as_ref()
            .is_some_and(|client| file_matches(&version_dir.join("client.jar"), &client.sha1))
    {
        return Err(IpcError::invalid(
            "the installed loader profile is incomplete; remove its version folder and retry",
        ));
    }
    let staging_version = paths
        .versions_dir
        .join(format!("{version_id}.installing-{}", uuid::Uuid::new_v4()));
    let staging_game = paths
        .instances_dir
        .join(format!("{instance_id}.installing-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&staging_version).map_err(IpcError::from)?;
    fs::create_dir_all(&staging_game).map_err(IpcError::from)?;
    let setup_result = (|| {
        fs::write(staging_version.join("version.json"), &normalized).map_err(IpcError::from)?;
        copy_client_jar(
            &paths
                .version_dir(&selected.minecraft_version)
                .join("client.jar"),
            &staging_version.join("client.jar"),
            &version,
        )?;
        Ok::<(), IpcError>(())
    })();
    if let Err(error) = setup_result {
        let _ = fs::remove_dir_all(&staging_version);
        let _ = fs::remove_dir_all(&staging_game);
        return Err(error);
    }
    if let Some(api) = &api_artifact {
        let target = staging_game.join("mods").join("fabric-api.jar");
        if let Err(error) = download_file_verified(&api.url, &api.sha1, &target).await {
            let _ = fs::remove_dir_all(&staging_version);
            let _ = fs::remove_dir_all(&staging_game);
            return Err(error);
        }
    }
    if version_dir.exists() {
        let _ = fs::remove_dir_all(&staging_version);
    } else if let Err(error) = fs::rename(&staging_version, &version_dir) {
        let _ = fs::remove_dir_all(&staging_version);
        let _ = fs::remove_dir_all(&staging_game);
        return Err(IpcError::from(error));
    }
    if let Err(error) = fs::rename(&staging_game, &game_directory) {
        let _ = fs::remove_dir_all(&staging_game);
        if !version_dir_existed {
            let _ = fs::remove_dir_all(&version_dir);
        }
        return Err(IpcError::from(error));
    }

    let version_path = version_dir.join("version.json");
    let mut meta = version.to_meta(None);
    meta.id.clone_from(&version_id);
    let registration = (|| {
        state.storage().versions().upsert(&meta)?;
        state
            .storage()
            .versions()
            .set_json_path(&version_id, &version_path.to_string_lossy())?;
        state
            .storage()
            .versions()
            .set_installed(&version_id, true)?;
        ml_minecraft::install::store_libraries(
            state.storage(),
            &version_id,
            &version.resolve_libraries(state.platform(), Some(&version_id)),
        )?;
        let instance = ml_storage::Instance {
            id: instance_id,
            version_id: version_id.clone(),
            name,
            game_dir: game_directory.to_string_lossy().into_owned(),
            java_path: None,
            jvm_args: None,
            created_at: ml_storage::now_iso8601(),
        };
        state.storage().instances().upsert(&instance)?;
        Ok::<_, IpcError>(())
    })();
    if let Err(error) = registration {
        let _ = state.storage().versions().set_installed(&version_id, false);
        let _ = fs::remove_dir_all(&game_directory);
        if !version_dir_existed {
            let _ = fs::remove_dir_all(&version_dir);
        }
        return Err(error);
    }
    Ok(crate::commands::instances::InstanceList {
        instances: state.storage().instances().list()?,
    })
}

fn http_client() -> IpcResult<reqwest::Client> {
    reqwest::Client::builder()
        .user_agent(concat!("MinLauncher/", env!("CARGO_PKG_VERSION")))
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|error| network_error("cannot create the modloader download client", error))
}

async fn catalog_for_install(
    paths: &AppPaths,
    http: &reqwest::Client,
) -> IpcResult<ModloaderCatalog> {
    let cache_path = paths.cache_dir.join("modloader-catalog-v5.json");
    if let Some(cache) = read_catalog_cache(&cache_path)
        && now_seconds()
            .checked_sub(cache.fetched_at)
            .is_some_and(|age| age < 6 * 60 * 60)
    {
        return Ok(cache.catalog);
    }
    match fetch_catalog(http).await {
        Ok(catalog) => {
            if let Err(error) = write_catalog_cache(&cache_path, &catalog) {
                tracing::warn!("cannot cache the modloader catalog: {error}");
            }
            Ok(catalog)
        }
        Err(error) => read_catalog_cache(&cache_path).map_or(Err(error), |cache| Ok(cache.catalog)),
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use serde_json::Value;

    use super::catalog::{
        forge_builds_for, forge_maven_artifact_version, forge_version_for, neoforge_build_prefix,
        neoforge_builds_for, newest_neoforge_for_game, parse_forge_maven_versions,
        parse_neoforge_maven_versions, quilt_order,
    };
    use super::profile::{find_loader_profile, merge_version_profile, normalize_maven_library};
    use super::*;

    #[test]
    fn forge_prefers_recommended_and_uses_latest_as_fallback() {
        let promos = HashMap::from([
            ("1.20.1-latest".to_string(), "47.4.20".to_string()),
            ("1.20.1-recommended".to_string(), "47.4.18".to_string()),
            ("1.21.4-latest".to_string(), "54.1.0".to_string()),
        ]);
        let maven = std::collections::HashSet::from([
            "1.20.1-47.4.18".to_string(),
            "1.21.4-54.1.0".to_string(),
        ]);
        assert_eq!(
            forge_version_for(&promos, &maven, "1.20.1"),
            (
                Some("47.4.18".to_string()),
                Some("1.20.1-47.4.18".to_string())
            )
        );
        assert_eq!(
            forge_version_for(&promos, &maven, "1.21.4"),
            (
                Some("54.1.0".to_string()),
                Some("1.21.4-54.1.0".to_string())
            )
        );
        assert_eq!(forge_version_for(&promos, &maven, "1.21.5"), (None, None));
    }

    #[test]
    fn legacy_forge_builds_use_their_published_maven_suffix() {
        let versions = parse_forge_maven_versions(
            "<metadata><versioning><versions><version>1.7.10-10.13.4.1614-1.7.10</version><version>1.7.2-10.12.2.1161-mc172</version></versions></versioning></metadata>",
        );
        assert_eq!(
            forge_maven_artifact_version(&versions, "1.7.10", "10.13.4.1614").as_deref(),
            Some("1.7.10-10.13.4.1614-1.7.10")
        );
        assert_eq!(
            forge_maven_artifact_version(&versions, "1.7.2", "10.12.2.1161").as_deref(),
            Some("1.7.2-10.12.2.1161-mc172")
        );
    }

    #[test]
    fn release_floor_is_inclusive_and_compares_numeric_components() {
        assert!(!is_supported_minecraft_release("1.7.4"));
        assert!(is_supported_minecraft_release("1.7.5"));
        assert!(is_supported_minecraft_release("1.20.1"));
        assert!(is_supported_minecraft_release("26.3"));
        assert!(!is_supported_minecraft_release("1.7-snapshot"));
    }

    #[test]
    fn neoforge_build_prefix_matches_minecraft_release_numbering() {
        assert_eq!(neoforge_build_prefix("1.21.1").as_deref(), Some("21.1"));
        assert_eq!(neoforge_build_prefix("1.20.2").as_deref(), Some("20.2"));
        assert_eq!(neoforge_build_prefix("26.1").as_deref(), Some("26.1.0"));
        assert_eq!(neoforge_build_prefix("26.1.2").as_deref(), Some("26.1.2"));
        assert_eq!(neoforge_build_prefix("1.21-snapshot"), None);
    }

    #[test]
    fn neoforge_versions_ignore_prereleases_and_choose_highest_numeric_build() {
        let versions = parse_neoforge_maven_versions(
            "<metadata><versioning><versions><version>21.1.9</version><version>21.1.10</version><version>21.1.11-beta</version><version>21.10.2</version></versions></versioning></metadata>",
        );
        assert_eq!(
            newest_neoforge_for_game(&versions, "1.21.1").as_deref(),
            Some("21.1.10")
        );
        assert_eq!(newest_neoforge_for_game(&versions, "1.20.2"), None);
    }

    #[test]
    fn forge_installer_profile_is_found_only_for_the_exact_build() {
        let dir = tempfile::tempdir().unwrap();
        let profile_dir = dir.path().join("versions").join("1.20.1-forge-47.4.10");
        fs::create_dir_all(&profile_dir).unwrap();
        fs::write(
            profile_dir.join("1.20.1-forge-47.4.10.json"),
            br#"{"id":"1.20.1-forge-47.4.10","mainClass":"cpw.mods.bootstraplauncher.BootstrapLauncher"}"#,
        )
        .unwrap();

        let profile = find_loader_profile(
            dir.path(),
            "1.20.1",
            "1.20.1-forge-47.4.10",
            "forge",
            "1.20.1-47.4.10",
        )
        .unwrap();
        assert_eq!(profile["id"], "1.20.1-forge-47.4.10");

        // A profile of another build must not be picked up silently.
        assert!(
            find_loader_profile(
                dir.path(),
                "1.20.1",
                "1.20.1-forge-47.4.28",
                "forge",
                "1.20.1-47.4.28",
            )
            .is_err()
        );
    }

    #[test]
    fn neoforge_installer_profile_is_found_by_loader_and_exact_build() {
        let dir = tempfile::tempdir().unwrap();
        let profile_dir = dir.path().join("versions").join("neoforge-21.1.10");
        fs::create_dir_all(&profile_dir).unwrap();
        fs::write(
            profile_dir.join("neoforge-21.1.10.json"),
            br#"{"id":"neoforge-21.1.10","mainClass":"net.neoforged.client.ClientMain"}"#,
        )
        .unwrap();

        let profile = find_loader_profile(
            dir.path(),
            "1.21.1",
            "1.21.1-neoforge-21.1.10",
            "neoforge",
            "21.1.10",
        )
        .unwrap();
        assert_eq!(profile["id"], "neoforge-21.1.10");
    }

    #[test]
    fn fabric_profile_keeps_vanilla_files_and_adds_loader_launch_data() {
        let base = serde_json::json!({
            "id": "1.21.4",
            "type": "release",
            "mainClass": "net.minecraft.client.main.Main",
            "assets": "1.21",
            "assetIndex": {"id": "1.21", "sha1": "abc", "size": 10, "url": "https://example.invalid/index.json"},
            "javaVersion": {"component": "java-runtime-gamma", "majorVersion": 21},
            "downloads": {"client": {"sha1": "1234", "size": 20, "url": "https://example.invalid/client.jar"}},
            "libraries": [{"name": "com.mojang:base:1.0", "downloads": {"artifact": {"path": "com/mojang/base/1.0/base-1.0.jar", "sha1": "abcd", "size": 5, "url": "https://example.invalid/base.jar"}}}],
            "arguments": {"jvm": ["-Xmx2G"], "game": ["--username", "${auth_player_name}"]}
        });
        let child = serde_json::json!({
            "id": "fabric-loader-0.19.5-1.21.4",
            "inheritsFrom": "1.21.4",
            "mainClass": "net.fabricmc.loader.impl.launch.knot.KnotClient",
            "arguments": {"jvm": ["-DFabricMcEmu= net.minecraft.client.main.Main "], "game": []},
            "libraries": [{"name": "net.fabricmc:fabric-loader:0.19.5", "url": "https://maven.fabricmc.net/", "sha1": "0123456789012345678901234567890123456789", "size": 100}]
        });

        let result = compose_fabric_profile(
            &serde_json::to_vec(&base).unwrap(),
            "1.21.4",
            "0.19.5",
            child,
        )
        .unwrap();
        let parsed = VersionJson::parse(&serde_json::to_vec(&result).unwrap()).unwrap();

        assert_eq!(parsed.id, "fabric-loader-0.19.5-1.21.4");
        assert_eq!(
            parsed.main_class.as_deref(),
            Some("net.fabricmc.loader.impl.launch.knot.KnotClient")
        );
        assert_eq!(parsed.downloads.client.as_ref().unwrap().sha1, "1234");
        assert_eq!(parsed.asset_index_id(), Some("1.21"));
        assert_eq!(parsed.arguments.jvm.len(), 2);
        assert_eq!(parsed.libraries.len(), 2);
        assert_eq!(
            parsed.libraries[1].downloads.artifact.as_ref().unwrap().url,
            "https://maven.fabricmc.net/net/fabricmc/fabric-loader/0.19.5/fabric-loader-0.19.5.jar"
        );
    }

    #[test]
    fn forge_child_profile_is_flattened_and_legacy_arguments_are_kept() {
        let base = serde_json::json!({
            "id": "1.12.2",
            "type": "release",
            "mainClass": "net.minecraft.client.main.Main",
            "assets": "1.12",
            "downloads": {"client": {"sha1": "1234", "size": 20, "url": "https://example.invalid/client.jar"}},
            "minecraftArguments": "--username ${auth_player_name} --version ${version_name}"
        });
        let child = serde_json::json!({
            "id": "1.12.2-forge-14.23.5.2860",
            "inheritsFrom": "1.12.2",
            "mainClass": "net.minecraft.launchwrapper.Launch",
            "minecraftArguments": "--username ${auth_player_name} --version ${version_name} --tweakClass net.minecraftforge.fml.common.launcher.FMLTweaker",
            "libraries": [{"name": "net.minecraftforge:forge:1.12.2-14.23.5.2860", "url": "https://maven.minecraftforge.net/"}]
        });

        let result = compose_forge_profile(
            &serde_json::to_vec(&base).unwrap(),
            child,
            "1.12.2-forge-14.23.5.2860",
        )
        .unwrap();
        let parsed = VersionJson::parse(&serde_json::to_vec(&result).unwrap()).unwrap();
        assert_eq!(parsed.id, "1.12.2-forge-14.23.5.2860");
        assert_eq!(parsed.downloads.client.unwrap().sha1, "1234");
        assert!(parsed.minecraft_arguments.unwrap().contains("FMLTweaker"));
        assert!(parsed.libraries[0].downloads.artifact.is_some());
    }

    #[test]
    fn quilt_profile_is_flattened_onto_the_base_version() {
        // The shape meta.quiltmc.org serves for 1.21.1 / 0.24.0, trimmed to
        // two libraries: the loader and its hashed intermediary.
        let base = serde_json::json!({
            "id": "1.21.1",
            "type": "release",
            "mainClass": "net.minecraft.client.main.Main",
            "assets": "16",
            "downloads": {"client": {"sha1": "1234", "size": 20, "url": "https://example.invalid/client.jar"}},
            "libraries": [{"name": "com.mojang:base:1.0", "downloads": {"artifact": {"path": "com/mojang/base/1.0/base-1.0.jar", "sha1": "abcd", "size": 5, "url": "https://example.invalid/base.jar"}}}],
            "arguments": {"jvm": ["-Xmx2G"], "game": ["--username", "${auth_player_name}"]}
        });
        let child = serde_json::json!({
            "id": "quilt-loader-0.24.0-1.21.1",
            "inheritsFrom": "1.21.1",
            "mainClass": "org.quiltmc.loader.impl.launch.knot.KnotClient",
            "arguments": {"jvm": ["-XX:+UnlockDiagnosticVMOptions"], "game": []},
            "libraries": [
                {"name": "org.quiltmc:quilt-loader:0.24.0", "url": "https://maven.quiltmc.org/repository/release/"},
                {"name": "org.quiltmc:hashed:1.21.1", "url": "https://maven.quiltmc.org/repository/release/"}
            ]
        });

        let result = compose_knot_profile(
            &serde_json::to_vec(&base).unwrap(),
            "quilt-loader-0.24.0-1.21.1",
            "1.21.1",
            child,
        )
        .unwrap();
        let parsed = VersionJson::parse(&serde_json::to_vec(&result).unwrap()).unwrap();
        assert_eq!(parsed.id, "quilt-loader-0.24.0-1.21.1");
        assert_eq!(
            parsed.main_class.as_deref(),
            Some("org.quiltmc.loader.impl.launch.knot.KnotClient")
        );
        assert_eq!(parsed.downloads.client.unwrap().sha1, "1234");
        assert_eq!(parsed.libraries.len(), 3);
        assert!(parsed
            .arguments
            .jvm
            .iter()
            .any(|arg| matches!(arg, ml_minecraft::version::Argument::Plain(value) if value == "-XX:+UnlockDiagnosticVMOptions")));
    }

    #[test]
    fn a_natives_library_without_a_plain_artifact_uses_its_classifier_jar() {
        // Legacy Fabric's lwjgl-platform: only `-natives-<os>` jars were
        // ever published, the plain artifact answers 404.
        let mut library = serde_json::json!({
            "name": "org.lwjgl.lwjgl:lwjgl-platform:2.9.4+legacyfabric.18",
            "url": "https://maven.legacyfabric.net/",
            "extract": {"exclude": ["META-INF/"]},
            "natives": {"linux": "natives-linux", "osx": "natives-osx", "windows": "natives-windows"}
        });
        normalize_maven_library(&mut library).unwrap();
        let url = library["downloads"]["artifact"]["url"]
            .as_str()
            .expect("the artifact url");
        let classifier = match std::env::consts::OS {
            "windows" => "natives-windows",
            "macos" => "natives-osx",
            _ => "natives-linux",
        };
        assert!(
            url.ends_with(&format!(
                "lwjgl-platform-2.9.4+legacyfabric.18-{classifier}.jar"
            )),
            "{url}"
        );
        assert!(
            library["downloads"]["classifiers"][classifier]["url"]
                .as_str()
                .is_some_and(|u| u.ends_with(&format!("-{classifier}.jar")))
        );
    }

    #[test]
    fn a_loader_library_replaces_the_game_library_of_the_same_identity() {
        // Legacy Fabric ships its own LWJGL: the game's 2.9.1 platform
        // library must not stay next to the loader's 2.9.4 one.
        let base = serde_json::json!({
            "id": "1.7.10",
            "type": "release",
            "mainClass": "net.minecraft.client.main.Main",
            "libraries": [
                {"name": "org.lwjgl.lwjgl:lwjgl-platform:2.9.1"},
                {"name": "org.lwjgl.lwjgl:lwjgl:2.9.1"}
            ]
        });
        let child = serde_json::json!({
            "id": "fabric-loader-0.18.4-1.7.10",
            "inheritsFrom": "1.7.10",
            "mainClass": "net.fabricmc.loader.impl.launch.knot.KnotClient",
            "libraries": [
                {"name": "org.lwjgl.lwjgl:lwjgl-platform:2.9.4+legacyfabric.18", "url": "https://maven.legacyfabric.net/", "natives": {"windows": "natives-windows"}}
            ]
        });
        let result = compose_knot_profile(
            &serde_json::to_vec(&base).unwrap(),
            "fabric-loader-0.18.4-1.7.10",
            "1.7.10",
            child,
        )
        .unwrap();
        let names: Vec<&str> = result["libraries"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|library| library.get("name").and_then(Value::as_str))
            .collect();
        assert_eq!(
            names,
            vec![
                "org.lwjgl.lwjgl:lwjgl:2.9.1",
                "org.lwjgl.lwjgl:lwjgl-platform:2.9.4+legacyfabric.18"
            ]
        );
    }

    #[test]
    fn a_partial_arguments_object_of_the_base_is_merged_without_a_panic() {
        // A base document whose `arguments` object carries only one
        // section — or a section that is not an array — used to reach an
        // `expect` in the merge, and a panic in a release build aborts the
        // whole launcher in the middle of a loader installation.
        let mut base = serde_json::json!({
            "id": "1.21.4",
            "type": "release",
            "arguments": {"game": ["--username"]}
        });
        let child = serde_json::json!({
            "id": "fabric-loader-0.19.5-1.21.4",
            "inheritsFrom": "1.21.4",
            "arguments": {"jvm": ["-DFabricMcEmu=net.minecraft.client.main.Main"], "game": ["--version"]}
        });

        merge_version_profile(&mut base, &child, "fabric-loader-0.19.5-1.21.4");

        let arguments = base["arguments"].as_object().unwrap();
        assert_eq!(
            arguments["jvm"],
            serde_json::json!(["-DFabricMcEmu=net.minecraft.client.main.Main"])
        );
        assert_eq!(
            arguments["game"],
            serde_json::json!(["--username", "--version"])
        );

        // A section of another shape is replaced, not extended.
        let mut base = serde_json::json!({
            "id": "1.21.4",
            "type": "release",
            "arguments": {"jvm": "not an array"}
        });
        let child = serde_json::json!({
            "id": "fabric-loader-0.19.5-1.21.4",
            "inheritsFrom": "1.21.4",
            "arguments": {"jvm": ["-Xmx2G"]}
        });
        merge_version_profile(&mut base, &child, "fabric-loader-0.19.5-1.21.4");
        assert_eq!(base["arguments"]["jvm"], serde_json::json!(["-Xmx2G"]));
    }

    #[test]
    fn forge_builds_are_grouped_by_game_and_sorted_newest_first() {
        let versions = parse_forge_maven_versions(
            "<metadata><versioning><versions>\
             <version>1.20.1-47.4.10</version><version>1.20.1-47.4.18</version>\
             <version>1.20.11-99.0.0</version><version>1.7.10-10.13.4.1614-1.7.10</version>\
             <version>1.7.2-10.12.2.1161-mc172</version>\
             </versions></versioning></metadata>",
        );
        assert_eq!(
            forge_builds_for(&versions, "1.20.1"),
            vec!["1.20.1-47.4.18", "1.20.1-47.4.10"]
        );
        assert_eq!(
            forge_builds_for(&versions, "1.7.10"),
            vec!["1.7.10-10.13.4.1614-1.7.10"]
        );
        assert_eq!(forge_builds_for(&versions, "1.7.5"), Vec::<String>::new());
    }

    #[test]
    fn forge_short_version_strips_game_prefix_and_suffix() {
        assert_eq!(forge_short_version("1.20.1", "1.20.1-47.4.18"), "47.4.18");
        assert_eq!(
            forge_short_version("1.7.10", "1.7.10-10.13.4.1614-1.7.10"),
            "10.13.4.1614"
        );
        assert_eq!(
            forge_short_version("1.7.2", "1.7.2-10.12.2.1161-mc172"),
            "10.12.2.1161"
        );
    }

    #[test]
    fn neoforge_builds_list_every_build_newest_first() {
        let versions = parse_neoforge_maven_versions(
            "<metadata><versioning><versions><version>21.1.9</version><version>21.1.10</version><version>21.2.0-beta</version></versions></versioning></metadata>",
        );
        let builds = neoforge_builds_for(&versions, "1.21.1");
        assert_eq!(builds.first().map(String::as_str), Some("21.1.10"));
        assert!(builds.contains(&"21.1.9".to_string()));
        assert!(!builds.iter().any(|build| build.starts_with("21.2")));
    }

    #[test]
    fn quilt_order_puts_release_above_beta_of_same_numbers() {
        assert!(quilt_order("0.24.0") > quilt_order("0.24.0-beta.3"));
        assert!(quilt_order("0.25.0-beta.1") > quilt_order("0.24.0"));
    }

    /// Live check of the whole catalog against the publishers' indexes.
    /// Ignored by default: it makes dozens of requests.
    #[tokio::test]
    #[ignore = "live catalog fetch against every publisher"]
    async fn live_catalog_covers_every_publisher_build_kind() {
        let http = reqwest::Client::builder()
            .user_agent(concat!("MinLauncher/", env!("CARGO_PKG_VERSION")))
            .timeout(Duration::from_secs(25))
            .build()
            .unwrap();
        let catalog = fetch_catalog(&http).await.unwrap();
        eprintln!("catalog entries: {}", catalog.versions.len());
        for entry in &catalog.versions {
            assert!(is_supported_minecraft_release(&entry.minecraft_version));
        }
        let by_game = |game: &str| {
            catalog
                .versions
                .iter()
                .find(|entry| entry.minecraft_version == game)
                .unwrap_or_else(|| panic!("no catalog entry for {game}"))
        };

        let g1211 = by_game("1.21.1");
        assert!(!g1211.quilt_loaders.is_empty(), "quilt builds for 1.21.1");
        assert!(g1211.quilt_loader.is_some(), "quilt default for 1.21.1");
        assert!(
            g1211.neoforge_versions.len() >= 2,
            "neoforge builds for 1.21.1: {:?}",
            g1211.neoforge_versions
        );
        assert!(!g1211.fabric_loaders.is_empty(), "fabric builds for 1.21.1");

        let g1710 = by_game("1.7.10");
        assert!(
            g1710.legacy_fabric_loader.is_some(),
            "legacy default for 1.7.10"
        );
        assert!(
            g1710.legacy_fabric_loaders.len() >= 2,
            "legacy builds for 1.7.10: {:?}",
            g1710.legacy_fabric_loaders
        );

        let g1201 = by_game("1.20.1");
        assert!(
            g1201.forge_versions.contains(&"1.20.1-47.4.10".to_string()),
            "non-promoted forge builds for 1.20.1: {:?}",
            g1201.forge_versions
        );
        // The catalog carries far more Forge builds than there are
        // promoted ones: selection is not limited to the promoted build.
        let promoted = catalog
            .versions
            .iter()
            .filter(|entry| entry.forge_version.is_some())
            .count();
        let all_forge_builds: usize = catalog
            .versions
            .iter()
            .map(|entry| entry.forge_versions.len())
            .sum();
        assert!(
            all_forge_builds > promoted,
            "forge builds {all_forge_builds} must exceed promoted {promoted}"
        );
    }

    #[test]
    fn version_tokens_reject_path_and_url_separators() {
        assert!(is_safe_version_token("14.23.5.2860"));
        assert!(is_safe_version_token("0.16.9+build.1"));
        assert!(!is_safe_version_token("../latest"));
        assert!(!is_safe_version_token("1.2\\x"));
    }
}
