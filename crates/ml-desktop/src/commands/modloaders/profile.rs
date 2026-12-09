//! Flattening a loader profile onto the base game version.

use std::fs;
use std::path::Path;

use serde_json::Value;

use crate::error::{ErrorCode, IpcError, IpcResult};

use super::forge_short_version;

pub(super) fn compose_fabric_profile(
    base_json: &[u8],
    game_version: &str,
    loader_version: &str,
    profile: Value,
) -> IpcResult<Value> {
    let expected_id = ml_minecraft::fabric::profile_id(game_version, loader_version);
    compose_knot_profile(base_json, &expected_id, game_version, profile)
}

/// Flatten a knot-style loader profile (Fabric, Quilt or Legacy Fabric —
/// all three publish the same profile shape) onto the base version.
pub(super) fn compose_knot_profile(
    base_json: &[u8],
    expected_id: &str,
    game_version: &str,
    mut profile: Value,
) -> IpcResult<Value> {
    if profile.get("id").and_then(Value::as_str) != Some(expected_id)
        || profile.get("inheritsFrom").and_then(Value::as_str) != Some(game_version)
    {
        return Err(IpcError::invalid(
            "the loader returned a profile for a different game or loader version",
        ));
    }
    if profile.get("mainClass").and_then(Value::as_str).is_none() {
        return Err(IpcError::invalid("the loader profile has no launch class"));
    }
    let mut libraries = Vec::new();
    for library in profile
        .get_mut("libraries")
        .and_then(Value::as_array_mut)
        .into_iter()
        .flatten()
    {
        normalize_maven_library(library)?;
        libraries.push(library.clone());
    }
    profile["libraries"] = Value::Array(libraries);
    let mut base: Value = serde_json::from_slice(base_json).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Storage,
            "the base Minecraft profile is invalid",
            error.to_string(),
        )
    })?;
    merge_version_profile(&mut base, &profile, expected_id);
    Ok(base)
}

pub(super) fn compose_forge_profile(
    base_json: &[u8],
    mut profile: Value,
    version_id: &str,
) -> IpcResult<Value> {
    if profile.get("mainClass").and_then(Value::as_str).is_none() {
        return Err(IpcError::invalid(
            "Forge's installer created a profile with no launch class",
        ));
    }
    for library in profile
        .get_mut("libraries")
        .and_then(Value::as_array_mut)
        .into_iter()
        .flatten()
    {
        normalize_maven_library(library)?;
    }
    let mut base: Value = serde_json::from_slice(base_json).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Storage,
            "the base Minecraft profile is invalid",
            error.to_string(),
        )
    })?;
    merge_version_profile(&mut base, &profile, version_id);
    Ok(base)
}

/// The Maven identity of a library name (`group:artifact[:classifier]`),
/// used to let a loader's library replace the game's copy of the same
/// artifact at another version.
pub(super) fn library_identity(name: &str) -> String {
    match ml_minecraft::library::Coordinate::parse(name) {
        Ok(coordinate) => coordinate.identity(),
        Err(_) => name.to_string(),
    }
}

pub(super) fn merge_version_profile(base: &mut Value, child: &Value, version_id: &str) {
    base["id"] = Value::String(version_id.to_string());
    base["type"] = Value::String("release".to_string());
    for field in ["mainClass", "minecraftArguments"] {
        if let Some(value) = child.get(field) {
            base[field] = value.clone();
        }
    }
    for field in [
        "downloads",
        "assetIndex",
        "assets",
        "javaVersion",
        "logging",
    ] {
        if base.get(field).is_none_or(Value::is_null)
            && let Some(value) = child.get(field)
        {
            base[field] = value.clone();
        }
    }
    if let Some(child_libraries) = child.get("libraries").and_then(Value::as_array) {
        let libraries = base["libraries"].as_array_mut();
        if let Some(libraries) = libraries {
            for child_library in child_libraries {
                // The child's library replaces the base library with
                // the same identity (group:artifact[:classifier]),
                // whatever its version: two versions of one artifact
                // on the classpath is exactly what loader families
                // refuse (duplicate ASM, duplicate LWJGL).
                let child_identity = child_library
                    .get("name")
                    .and_then(Value::as_str)
                    .map(library_identity);
                if let Some(identity) = &child_identity {
                    libraries.retain(|library| {
                        library
                            .get("name")
                            .and_then(Value::as_str)
                            .is_none_or(|name| library_identity(name) != *identity)
                    });
                }
                libraries.push(child_library.clone());
            }
        } else {
            base["libraries"] = Value::Array(child_libraries.clone());
        }
    }
    if let Some(child_arguments) = child.get("arguments").and_then(Value::as_object) {
        if !base.get("arguments").is_some_and(Value::is_object) {
            base["arguments"] = serde_json::json!({"jvm": [], "game": []});
        }
        let base_arguments = base["arguments"].as_object_mut();
        if let Some(base_arguments) = base_arguments {
            for section in ["jvm", "game"] {
                if let Some(extra) = child_arguments.get(section).and_then(Value::as_array) {
                    let target = base_arguments
                        .entry(section)
                        .or_insert_with(|| Value::Array(Vec::new()));
                    match target {
                        Value::Array(target) => target.extend(extra.iter().cloned()),
                        // A section of another shape is replaced, not
                        // extended: there is nothing to extend, and the
                        // loader needs its arguments in the game.
                        other => *other = Value::Array(extra.clone()),
                    }
                }
            }
        }
    }
    base.as_object_mut()
        .map(|object| object.remove("inheritsFrom"));
}

pub(super) fn normalize_maven_library(library: &mut Value) -> IpcResult<()> {
    if library.pointer("/downloads/artifact").is_some() || library.get("artifact").is_some() {
        return Ok(());
    }
    let Some(name) = library.get("name").and_then(Value::as_str) else {
        return Ok(());
    };
    let coord_name = name.split('@').next().unwrap_or(name);
    let coordinate = ml_minecraft::library::Coordinate::parse(coord_name).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::InvalidInput,
            "a loader library has an invalid Maven coordinate",
            error.to_string(),
        )
    })?;
    let path = coordinate.artifact_path();
    let safe = ml_core::safe_relative_path(&path).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::InvalidInput,
            "a loader library has an unsafe path",
            error.to_string(),
        )
    })?;
    let repository = library
        .get("url")
        .and_then(Value::as_str)
        .unwrap_or("https://libraries.minecraft.net/");
    let repository = format!("{}/", repository.trim_end_matches('/'));
    let sha1 = library
        .get("sha1")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let size = library.get("size").and_then(Value::as_i64).unwrap_or(0);
    // Old-style libraries carry a `natives` mapping instead of Mojang-style
    // classifiers. Some of them (Legacy Fabric's lwjgl-platform) were only
    // ever published as per-OS classifier jars — the plain artifact is a
    // 404 — so the classifier jar for this OS becomes both the artifact
    // and the natives entry the game extracts its libraries from.
    if let Some(classifier) = natives_classifier(library) {
        let classifier_path = match path.rsplit_once('.') {
            Some((stem, ext)) => format!("{stem}-{classifier}.{ext}"),
            None => format!("{path}-{classifier}"),
        };
        let safe = ml_core::safe_relative_path(&classifier_path).map_err(|error| {
            IpcError::with_detail(
                ErrorCode::InvalidInput,
                "a loader library has an unsafe path",
                error.to_string(),
            )
        })?;
        let entry = serde_json::json!({
            "path": safe.to_string_lossy().replace('\\', "/"),
            "sha1": sha1,
            "size": size,
            "url": format!("{repository}{classifier_path}"),
        });
        library["downloads"]["artifact"] = entry.clone();
        library["downloads"]["classifiers"][&classifier] = entry;
        return Ok(());
    }
    library["downloads"]["artifact"] = serde_json::json!({
        "path": safe.to_string_lossy().replace('\\', "/"),
        "sha1": sha1,
        "size": size,
        "url": format!("{repository}{path}"),
    });
    Ok(())
}

/// The natives classifier a library declares for this OS, if it declares
/// an old-style `natives` mapping at all.
pub(super) fn natives_classifier(library: &Value) -> Option<String> {
    let natives = library.get("natives")?.as_object()?;
    let os = match std::env::consts::OS {
        "windows" => "windows",
        "macos" => "osx",
        _ => "linux",
    };
    natives.get(os)?.as_str().map(ToString::to_string)
}

pub(super) fn find_loader_profile(
    root: &Path,
    game_version: &str,
    id: &str,
    loader: &str,
    loader_version: &str,
) -> IpcResult<Value> {
    let versions_dir = root.join("versions");
    let entries = fs::read_dir(&versions_dir).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Launch,
            "modloader installer created no client profile",
            error.to_string(),
        )
    })?;
    for entry in entries.flatten() {
        let candidate = entry
            .path()
            .join(format!("{}.json", entry.file_name().to_string_lossy()));
        let Ok(bytes) = fs::read(candidate) else {
            continue;
        };
        let Ok(profile) = serde_json::from_slice::<Value>(&bytes) else {
            continue;
        };
        let profile_id = profile
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let lower_profile_id = profile_id.to_ascii_lowercase();
        // The installer names its profile after the exact build that was
        // installed (`1.20.1-forge-47.4.10`, `neoforge-21.1.10`): a
        // profile for another build must never be picked up silently.
        let match_token = if loader == "forge" {
            forge_short_version(game_version, loader_version)
        } else {
            loader_version.to_string()
        };
        let matches_identity = profile_id == id
            || (profile_id.starts_with(game_version)
                && lower_profile_id.contains(loader)
                && !match_token.is_empty()
                && profile_id.contains(&match_token))
            || (loader == "neoforge"
                && lower_profile_id.contains(loader)
                && profile_id.contains(loader_version));
        let has_launch_class = profile.get("mainClass").and_then(Value::as_str).is_some();
        if matches_identity && has_launch_class {
            return Ok(profile);
        }
    }
    Err(IpcError::invalid(
        "modloader installer finished but did not create a recognizable profile",
    ))
}
