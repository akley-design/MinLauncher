//! Fetching the loader catalog from every publisher's index.

use std::collections::HashMap;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{ErrorCode, IpcError, IpcResult};

use super::{
    FABRIC_GAMES, FABRIC_META_BASE, FORGE_MAVEN_METADATA, FORGE_PROMOTIONS, LEGACY_GAMES,
    LEGACY_META, MODRINTH_FABRIC_API, ModloaderCatalog, ModloaderVersion, NEOFORGE_MAVEN_METADATA,
    QUILT_META,
};

/// The short Forge number inside a Maven version: strip the leading
/// `<game>-` and a trailing game suffix (`-1.7.10`, `-1.7.10.0`, `-mc172`).
pub(super) fn forge_short_version(game: &str, maven_version: &str) -> String {
    let rest = maven_version
        .strip_prefix(&format!("{game}-"))
        .unwrap_or(maven_version);
    for suffix in [
        format!("-{game}.0"),
        format!("-{game}"),
        format!("-mc{}", game.replace('.', "")),
    ] {
        if let Some(short) = rest.strip_suffix(&suffix) {
            return short.to_string();
        }
    }
    rest.to_string()
}

/// Leading numeric segments of a version string, for ordering builds.
pub(super) fn version_key(version: &str) -> Vec<u64> {
    version
        .split('.')
        .map_while(|part| part.parse::<u64>().ok())
        .collect()
}

/// Every Forge Maven build published for one game release, newest first.
pub(super) fn forge_builds_for(
    maven_versions: &std::collections::HashSet<String>,
    game: &str,
) -> Vec<String> {
    let prefix = format!("{game}-");
    let mut builds: Vec<String> = maven_versions
        .iter()
        .filter(|version| version.starts_with(&prefix))
        .cloned()
        .collect();
    builds.sort_by(|left, right| {
        version_key(&left[prefix.len()..])
            .cmp(&version_key(&right[prefix.len()..]))
            .then_with(|| left.cmp(right))
    });
    builds.reverse();
    builds
}

/// Every `NeoForge` build published for one game release, newest first.
pub(super) fn neoforge_builds_for(
    versions: &std::collections::HashSet<String>,
    game_version: &str,
) -> Vec<String> {
    let Some(prefix) = neoforge_build_prefix(game_version) else {
        return Vec::new();
    };
    let mut builds: Vec<String> = versions
        .iter()
        .filter(|version| version.starts_with(&format!("{prefix}.")))
        .cloned()
        .collect();
    builds.sort_by(|left, right| {
        version_key(left)
            .cmp(&version_key(right))
            .then_with(|| left.cmp(right))
    });
    builds.reverse();
    builds
}

#[derive(Serialize, Deserialize)]
pub(super) struct CatalogCache {
    pub(super) fetched_at: u64,
    pub(super) catalog: ModloaderCatalog,
}

#[derive(Debug, Deserialize)]
pub(super) struct ForgePromotions {
    promos: HashMap<String, String>,
}

#[derive(Debug, Deserialize)]
pub(super) struct FabricGame {
    version: String,
    stable: bool,
}

#[derive(Debug, Deserialize)]
pub(super) struct ModrinthVersion {
    version_number: String,
    version_type: String,
    date_published: String,
    game_versions: Vec<String>,
    files: Vec<ModrinthFile>,
}

#[derive(Debug, Deserialize)]
pub(super) struct ModrinthFile {
    filename: String,
    url: String,
    primary: bool,
    hashes: HashMap<String, String>,
}

#[derive(Debug, Clone, Deserialize)]
pub(super) struct FabricApiArtifact {
    pub(super) url: String,
    pub(super) sha1: String,
}

pub(super) async fn fetch_knot_profile(
    http: &reqwest::Client,
    meta_base: &str,
    game_version: &str,
    loader_version: &str,
) -> IpcResult<Value> {
    let url = format!("{meta_base}/versions/loader/{game_version}/{loader_version}/profile/json");
    get_json(http, &url).await
}

pub(super) async fn fetch_fabric_profile(
    http: &reqwest::Client,
    game_version: &str,
    loader_version: &str,
) -> IpcResult<Value> {
    fetch_knot_profile(http, FABRIC_META_BASE, game_version, loader_version).await
}

pub(super) async fn fetch_fabric_api_artifact(
    http: &reqwest::Client,
    game_version: &str,
    api_version: &str,
) -> IpcResult<FabricApiArtifact> {
    let response = http
        .get(MODRINTH_FABRIC_API)
        .query(&[
            ("loaders", "[\"fabric\"]".to_string()),
            ("game_versions", format!("[\"{game_version}\"]")),
            ("include_changelog", "false".to_string()),
        ])
        .send()
        .await
        .map_err(|error| network_error("cannot fetch the selected Fabric API", error))?;
    if !response.status().is_success() {
        return Err(IpcError::with_detail(
            ErrorCode::Network,
            "cannot fetch the selected Fabric API",
            format!("Modrinth returned HTTP {}", response.status()),
        ));
    }
    let versions: Vec<ModrinthVersion> = response
        .json()
        .await
        .map_err(|error| network_error("Fabric API metadata is invalid", error))?;
    let version = versions
        .into_iter()
        .find(|version| {
            version.version_type == "release"
                && version.version_number == api_version
                && version
                    .game_versions
                    .iter()
                    .any(|version| version == game_version)
        })
        .ok_or_else(|| {
            IpcError::invalid("the selected Fabric API version is no longer available")
        })?;
    let file = version
        .files
        .iter()
        .find(|file| file.primary && is_jar_name(&file.filename))
        .or_else(|| {
            version
                .files
                .iter()
                .find(|file| is_jar_name(&file.filename))
        })
        .ok_or_else(|| IpcError::invalid("the selected Fabric API version has no jar file"))?;
    let sha1 = file
        .hashes
        .get("sha1")
        .filter(|hash| hash.len() == 40 && hash.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .cloned()
        .ok_or_else(|| IpcError::invalid("the selected Fabric API file has no valid SHA-1"))?;
    Ok(FabricApiArtifact {
        url: file.url.clone(),
        sha1,
    })
}

pub(super) fn stable_set(games: &[FabricGame]) -> std::collections::HashSet<String> {
    games
        .iter()
        .filter(|game| game.stable)
        .map(|game| game.version.clone())
        .collect()
}

#[allow(clippy::too_many_lines)] // The catalog fetch is one transaction over every publisher.
pub(super) async fn fetch_catalog(http: &reqwest::Client) -> IpcResult<ModloaderCatalog> {
    let mut manifest = ml_minecraft::manifest::ManifestClient::new()
        .map_err(|error| network_error("cannot create the Minecraft manifest client", error))?;
    let manifest = manifest
        .fetch()
        .await
        .map_err(|error| network_error("cannot fetch the Minecraft release manifest", error))?;
    // Each publisher degrades on its own: one endpoint being down must
    // not take the loaders of every other publisher with it. The game
    // manifest is the only fatal input — without it there is no list of
    // releases to intersect with.
    let (forge, forge_maven_xml, neoforge_maven_xml, fabric_games, legacy_games) = tokio::join!(
        get_json::<ForgePromotions>(http, FORGE_PROMOTIONS),
        get_text(http, FORGE_MAVEN_METADATA),
        get_text(http, NEOFORGE_MAVEN_METADATA),
        get_json::<Vec<FabricGame>>(http, FABRIC_GAMES),
        get_json::<Vec<FabricGame>>(http, LEGACY_GAMES),
    );
    let forge_promos = match &forge {
        Ok(forge) => forge.promos.clone(),
        Err(error) => {
            tracing::warn!("forge promotions unavailable, continuing without them: {error}");
            HashMap::new()
        }
    };
    let forge_maven_versions = match &forge_maven_xml {
        Ok(xml) => parse_forge_maven_versions(xml),
        Err(error) => {
            tracing::warn!("forge maven metadata unavailable: {error}");
            std::collections::HashSet::new()
        }
    };
    let neoforge_maven_versions = match &neoforge_maven_xml {
        Ok(xml) => parse_neoforge_maven_versions(xml),
        Err(error) => {
            tracing::warn!("neoforge maven metadata unavailable: {error}");
            std::collections::HashSet::new()
        }
    };
    let fabric_stable = match &fabric_games {
        Ok(games) => stable_set(games),
        Err(error) => {
            tracing::warn!("fabric game list unavailable: {error}");
            std::collections::HashSet::new()
        }
    };
    let legacy_stable = match &legacy_games {
        Ok(games) => stable_set(games),
        Err(error) => {
            tracing::warn!("legacy fabric game list unavailable: {error}");
            std::collections::HashSet::new()
        }
    };
    // A loader is offered wherever its publisher publishes it; Fabric API
    // is an optional mod on top, never a gate on the loader itself.
    let knot_games: Vec<String> = manifest
        .releases()
        .filter(|game| {
            is_supported_minecraft_release(&game.id)
                && (fabric_stable.contains(&game.id)
                    || legacy_stable.contains(&game.id)
                    || ml_core::comparable(&game.id) >= (1, 19, 0))
        })
        .map(|game| game.id.clone())
        .collect();

    let mut fabric_loaders: HashMap<String, (Option<String>, Vec<String>)> = HashMap::new();
    let mut legacy_loaders: HashMap<String, (Option<String>, Vec<String>)> = HashMap::new();
    let mut quilt_loaders: HashMap<String, (Option<String>, Vec<String>)> = HashMap::new();
    for batch in knot_games.chunks(6) {
        let mut loader_jobs = tokio::task::JoinSet::new();
        for version in batch {
            let client = http.clone();
            let version = version.clone();
            let want_fabric = fabric_stable.contains(&version);
            let want_legacy = legacy_stable.contains(&version);
            let want_quilt = ml_core::comparable(&version) >= (1, 19, 0);
            loader_jobs.spawn(async move {
                let fabric = if want_fabric {
                    fabric_loader_builds(&client, FABRIC_META_BASE, &version).await
                } else {
                    Ok((None, Vec::new()))
                };
                let legacy = if want_legacy {
                    fabric_loader_builds(&client, LEGACY_META, &version).await
                } else {
                    Ok((None, Vec::new()))
                };
                let quilt = if want_quilt {
                    quilt_loader_builds(&client, &version).await
                } else {
                    Ok((None, Vec::new()))
                };
                (version, fabric, legacy, quilt)
            });
        }
        while let Some(job) = loader_jobs.join_next().await {
            let (version, fabric, legacy, quilt) = job.map_err(|error| {
                IpcError::with_detail(
                    ErrorCode::Network,
                    "loader version lookup failed",
                    error.to_string(),
                )
            })?;
            // One game's failed lookup skips that game for that loader;
            // it does not fail the whole catalog.
            match fabric {
                Ok(fabric) if !fabric.1.is_empty() => {
                    fabric_loaders.insert(version.clone(), fabric);
                }
                Ok(_) => {}
                Err(error) => {
                    tracing::warn!("fabric lookup failed for {version}: {error}");
                }
            }
            match legacy {
                Ok(legacy) if !legacy.1.is_empty() => {
                    legacy_loaders.insert(version.clone(), legacy);
                }
                Ok(_) => {}
                Err(error) => {
                    tracing::warn!("legacy fabric lookup failed for {version}: {error}");
                }
            }
            match quilt {
                Ok(quilt) if !quilt.1.is_empty() => {
                    quilt_loaders.insert(version, quilt);
                }
                Ok(_) => {}
                Err(error) => {
                    tracing::warn!("quilt lookup failed for {version}: {error}");
                }
            }
        }
    }

    let versions = manifest
        .releases()
        .filter(|game| is_supported_minecraft_release(&game.id))
        .filter_map(|game| {
            let (forge_version, forge_maven_version) =
                forge_version_for(&forge_promos, &forge_maven_versions, &game.id);
            let forge_versions = forge_builds_for(&forge_maven_versions, &game.id);
            let (fabric_loader, fabric_loaders_list) =
                fabric_loaders.get(&game.id).cloned().unwrap_or_default();
            // Fabric API is resolved at install time for the chosen
            // game only; the catalog no longer pays a paginated
            // Modrinth walk for every release to fill this field.
            let fabric_api_version: Option<String> = None;
            let neoforge_version = newest_neoforge_for_game(&neoforge_maven_versions, &game.id);
            let neoforge_versions = neoforge_builds_for(&neoforge_maven_versions, &game.id);
            let (quilt_loader, quilt_loaders_list) =
                quilt_loaders.get(&game.id).cloned().unwrap_or_default();
            let (legacy_fabric_loader, legacy_fabric_loaders_list) =
                legacy_loaders.get(&game.id).cloned().unwrap_or_default();
            let any = forge_version.is_some()
                || !forge_versions.is_empty()
                || fabric_loader.is_some()
                || neoforge_version.is_some()
                || !neoforge_versions.is_empty()
                || quilt_loader.is_some()
                || legacy_fabric_loader.is_some();
            any.then(|| ModloaderVersion {
                minecraft_version: game.id.clone(),
                forge_version,
                forge_maven_version,
                forge_versions,
                fabric_loader,
                fabric_loaders: fabric_loaders_list,
                fabric_api_version,
                neoforge_version,
                neoforge_versions,
                quilt_loader,
                quilt_loaders: quilt_loaders_list,
                legacy_fabric_loader,
                legacy_fabric_loaders: legacy_fabric_loaders_list,
            })
        })
        .collect();
    Ok(ModloaderCatalog { versions })
}

pub(super) fn neoforge_build_prefix(game_version: &str) -> Option<String> {
    if !is_supported_minecraft_release(game_version) {
        return None;
    }
    let mut parts: Vec<_> = game_version.split('.').collect();
    if parts.first() == Some(&"1") {
        parts.remove(0);
        if parts.len() == 1 {
            parts.push("0");
        }
    } else if parts.len() == 2 {
        parts.push("0");
    }
    Some(parts.join("."))
}

pub(super) fn parse_neoforge_maven_versions(xml: &str) -> std::collections::HashSet<String> {
    xml.split("<version>")
        .skip(1)
        .filter_map(|tail| tail.split_once("</version>").map(|(version, _)| version))
        .filter(|version| is_safe_version_token(version))
        .map(str::to_owned)
        .collect()
}

pub(super) fn newest_neoforge_for_game(
    versions: &std::collections::HashSet<String>,
    game_version: &str,
) -> Option<String> {
    let prefix = neoforge_build_prefix(game_version)?;
    versions
        .iter()
        .filter(|version| version.starts_with(&format!("{prefix}.")))
        .filter_map(|version| {
            let parts = version
                .split('.')
                .map(str::parse::<u32>)
                .collect::<Result<Vec<_>, _>>()
                .ok()?;
            Some((parts, version))
        })
        .max_by(|(left, _), (right, _)| left.cmp(right))
        .map(|(_, version)| version.clone())
}

pub(super) async fn get_json<T: for<'de> Deserialize<'de>>(
    http: &reqwest::Client,
    url: &str,
) -> IpcResult<T> {
    let response = http
        .get(url)
        .send()
        .await
        .map_err(|error| network_error("cannot fetch modloader metadata", error))?;
    if !response.status().is_success() {
        return Err(IpcError::with_detail(
            ErrorCode::Network,
            "cannot fetch modloader metadata",
            format!("{url} returned HTTP {}", response.status()),
        ));
    }
    response
        .json()
        .await
        .map_err(|error| network_error("modloader metadata is invalid", error))
}

pub(super) async fn get_text(http: &reqwest::Client, url: &str) -> IpcResult<String> {
    let response = http
        .get(url)
        .send()
        .await
        .map_err(|error| network_error("cannot fetch Forge Maven metadata", error))?;
    if !response.status().is_success() {
        return Err(IpcError::with_detail(
            ErrorCode::Network,
            "cannot fetch Forge Maven metadata",
            format!("{url} returned HTTP {}", response.status()),
        ));
    }
    response
        .text()
        .await
        .map_err(|error| network_error("Forge Maven metadata is invalid", error))
}

/// The newest stable Fabric API release for one game, resolved at
/// install time. The catalog used to walk Modrinth for every release
/// up front; only the chosen game is asked now.
pub(super) async fn fetch_newest_fabric_api_version(
    http: &reqwest::Client,
    game_version: &str,
) -> IpcResult<Option<String>> {
    let game_versions = serde_json::to_string(&[game_version]).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Internal,
            "cannot build the Fabric API query",
            error.to_string(),
        )
    })?;
    let mut versions: Vec<ModrinthVersion> = Vec::new();
    let mut offset = 0usize;
    loop {
        let page: Vec<ModrinthVersion> = {
            let response = http
                .get(MODRINTH_FABRIC_API)
                .query(&[
                    ("loaders", "[\"fabric\"]"),
                    ("game_versions", game_versions.as_str()),
                    ("include_changelog", "false"),
                    ("limit", "100"),
                ])
                .query(&[("offset", offset)])
                .send()
                .await
                .map_err(|error| network_error("cannot fetch Fabric API versions", error))?;
            if !response.status().is_success() {
                return Err(IpcError::with_detail(
                    ErrorCode::Network,
                    "cannot fetch Fabric API versions",
                    format!("Modrinth returned HTTP {}", response.status()),
                ));
            }
            response
                .json()
                .await
                .map_err(|error| network_error("Fabric API metadata is invalid", error))?
        };
        let page_size = page.len();
        versions.extend(page);
        if page_size < 100 {
            break;
        }
        offset += page_size;
    }
    versions.retain(|version| version.version_type == "release");
    versions.sort_by(|left, right| right.date_published.cmp(&left.date_published));
    for version in versions {
        let has_usable_file = version.files.iter().any(|file| {
            is_jar_name(&file.filename)
                && file.hashes.get("sha1").is_some_and(|hash| valid_sha1(hash))
                && file.url.starts_with("https://")
        });
        if has_usable_file {
            return Ok(Some(version.version_number));
        }
    }
    Ok(None)
}

/// Every build a Fabric-shaped meta server publishes for one game, newest
/// first as published, plus the first stable one. A missing game is an
/// empty list, not an error — most games have no loader at all.
pub(super) async fn fabric_loader_builds(
    http: &reqwest::Client,
    meta_base: &str,
    game_version: &str,
) -> IpcResult<(Option<String>, Vec<String>)> {
    #[derive(Deserialize)]
    struct LoaderEntry {
        loader: Loader,
    }
    #[derive(Deserialize)]
    struct Loader {
        version: String,
        #[serde(default)]
        stable: bool,
    }
    let url = format!("{meta_base}/versions/loader/{game_version}");
    let loaders: Vec<LoaderEntry> = match get_json(http, &url).await {
        Ok(loaders) => loaders,
        Err(error)
            if error.detail.as_deref().is_some_and(|detail| {
                detail.contains("HTTP 400") || detail.contains("HTTP 404")
            }) =>
        {
            return Ok((None, Vec::new()));
        }
        Err(error) => return Err(error),
    };
    let mut builds: Vec<String> = Vec::new();
    let mut stable = None;
    for entry in loaders {
        if !is_safe_version_token(&entry.loader.version) || builds.contains(&entry.loader.version) {
            continue;
        }
        if stable.is_none() && entry.loader.stable {
            stable = Some(entry.loader.version.clone());
        }
        builds.push(entry.loader.version);
    }
    Ok((stable, builds))
}

/// Every Quilt Loader build for one game. Quilt's list carries no stable
/// flag and is not sorted, so the default is the highest non-beta build.
pub(super) async fn quilt_loader_builds(
    http: &reqwest::Client,
    game_version: &str,
) -> IpcResult<(Option<String>, Vec<String>)> {
    #[derive(Deserialize)]
    struct LoaderEntry {
        loader: Loader,
    }
    #[derive(Deserialize)]
    struct Loader {
        version: String,
    }
    let url = format!("{QUILT_META}/versions/loader/{game_version}");
    let loaders: Vec<LoaderEntry> = match get_json(http, &url).await {
        Ok(loaders) => loaders,
        Err(error)
            if error.detail.as_deref().is_some_and(|detail| {
                detail.contains("HTTP 400") || detail.contains("HTTP 404")
            }) =>
        {
            return Ok((None, Vec::new()));
        }
        Err(error) => return Err(error),
    };
    let mut builds: Vec<String> = Vec::new();
    for entry in loaders {
        if is_safe_version_token(&entry.loader.version) && !builds.contains(&entry.loader.version) {
            builds.push(entry.loader.version);
        }
    }
    builds.sort_by(|left, right| {
        quilt_order(left)
            .cmp(&quilt_order(right))
            .then_with(|| left.cmp(right))
    });
    builds.reverse();
    let default = builds
        .iter()
        .find(|version| !version.contains('-'))
        .cloned()
        .or_else(|| builds.first().cloned());
    Ok((default, builds))
}

/// Ordering key for Quilt builds: numeric segments, beta below release.
pub(super) fn quilt_order(version: &str) -> (Vec<u64>, bool) {
    (version_key(version), !version.contains('-'))
}

pub(super) fn forge_version_for(
    promos: &HashMap<String, String>,
    maven_versions: &std::collections::HashSet<String>,
    game: &str,
) -> (Option<String>, Option<String>) {
    for key in [format!("{game}-recommended"), format!("{game}-latest")] {
        let Some(forge_version) = promos
            .get(&key)
            .filter(|version| is_safe_version_token(version))
        else {
            continue;
        };
        if let Some(maven_version) =
            forge_maven_artifact_version(maven_versions, game, forge_version)
        {
            return (Some(forge_version.clone()), Some(maven_version));
        }
    }
    (None, None)
}

pub(super) fn forge_maven_artifact_version(
    maven_versions: &std::collections::HashSet<String>,
    game: &str,
    forge: &str,
) -> Option<String> {
    let base = format!("{game}-{forge}");
    if maven_versions.contains(&base) {
        return Some(base);
    }
    let parts: Vec<_> = game.split('.').collect();
    let mut suffixes = vec![game.to_string()];
    if parts.len() == 2 {
        suffixes.push(format!("{game}.0"));
    }
    suffixes.push(format!("mc{}", game.replace('.', "")));
    suffixes
        .into_iter()
        .map(|suffix| format!("{base}-{suffix}"))
        .find(|candidate| maven_versions.contains(candidate))
}

pub(super) fn parse_forge_maven_versions(xml: &str) -> std::collections::HashSet<String> {
    xml.split("<version>")
        .skip(1)
        .filter_map(|tail| tail.split_once("</version>").map(|(version, _)| version))
        .filter(|version| is_safe_version_token(version))
        .map(str::to_owned)
        .collect()
}

pub(super) fn is_supported_minecraft_release(version: &str) -> bool {
    let parts: Vec<u32> = version
        .split('.')
        .filter_map(|part| part.parse().ok())
        .collect();
    let valid = (2..=4).contains(&parts.len())
        && version
            .bytes()
            .all(|byte| byte.is_ascii_digit() || byte == b'.')
        && version.split('.').all(|part| !part.is_empty());
    valid && ml_core::in_supported_range(version)
}

pub(super) fn is_safe_version_token(version: &str) -> bool {
    !version.is_empty()
        && version.len() <= 80
        && version != "."
        && version != ".."
        && version
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'+' | b'-'))
}

pub(super) fn valid_sha1(hash: &str) -> bool {
    hash.len() == 40 && hash.bytes().all(|byte| byte.is_ascii_hexdigit())
}

pub(super) fn is_jar_name(filename: &str) -> bool {
    std::path::Path::new(filename)
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("jar"))
}

pub(super) fn write_catalog_cache(path: &Path, catalog: &ModloaderCatalog) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let bytes = serde_json::to_vec(&CatalogCache {
        fetched_at: now_seconds(),
        catalog: catalog.clone(),
    })
    .map_err(std::io::Error::other)?;
    std::fs::write(path, bytes)
}

pub(super) fn read_catalog_cache(path: &Path) -> Option<CatalogCache> {
    let bytes = std::fs::read(path).ok()?;
    serde_json::from_slice(&bytes).ok()
}

pub(super) fn now_seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

pub(super) fn network_error(context: &str, error: impl std::fmt::Display) -> IpcError {
    IpcError::with_detail(ErrorCode::Network, context, error.to_string())
}
