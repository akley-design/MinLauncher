//! HTTP client, redirect policy and validation helpers shared by the
//! Modrinth commands.

use std::path::Path;
use std::sync::OnceLock;
use std::time::Duration;

use super::{MAX_FILE_SIZE, ModrinthFile, ProjectType};
use crate::error::{ErrorCode, IpcError, IpcResult};

pub(super) fn http_client() -> IpcResult<reqwest::Client> {
    // One client per process: every command used to build its own, paying a TLS handshake for
    // search, versions, preview and each file. Cloning a client is cheap; it shares the pool.
    static CLIENT: OnceLock<std::result::Result<reqwest::Client, String>> = OnceLock::new();
    match CLIENT.get_or_init(|| build_http_client().map_err(|error| error.to_string())) {
        Ok(client) => Ok(client.clone()),
        Err(detail) => Err(IpcError::with_detail(
            ErrorCode::Network,
            "cannot prepare the Modrinth connection",
            detail.clone(),
        )),
    }
}

pub(super) fn build_http_client() -> reqwest::Result<reqwest::Client> {
    reqwest::Client::builder()
        .user_agent(concat!("MinLauncher/", env!("CARGO_PKG_VERSION")))
        // A total timeout would abort a large mod on a slow link. Bound the connect and each
        // read instead, so a stalled server still fails and big downloads finish.
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() >= 5
                || !trusted_redirect(attempt.url())
                || attempt.previous().iter().any(|url| !trusted_redirect(url))
            {
                attempt.stop()
            } else {
                attempt.follow()
            }
        }))
        .build()
}

/// A redirect is followed only inside the Modrinth CDN over HTTPS.
pub(super) fn trusted_redirect(url: &reqwest::Url) -> bool {
    url.scheme() == "https" && url.host_str() == Some("cdn.modrinth.com")
}

pub(super) fn validate_compatibility(
    project_type: ProjectType,
    loader: Option<&str>,
) -> IpcResult<()> {
    if let Some(loader) = loader {
        let valid = match project_type {
            ProjectType::Shader => matches!(
                loader,
                "iris" | "optifine" | "oculus" | "canvas" | "vanilla"
            ),
            ProjectType::Resourcepack => loader == "minecraft",
            ProjectType::Mod => matches!(loader, "fabric" | "forge" | "neoforge" | "quilt"),
        };
        if !valid {
            return Err(IpcError::invalid("unsupported Modrinth loader filter"));
        }
    }
    if matches!(project_type, ProjectType::Mod | ProjectType::Shader) && loader.is_none() {
        return Err(IpcError::invalid(
            "select a mod loader before searching for mods",
        ));
    }
    if matches!(project_type, ProjectType::Shader)
        && !loader.is_some_and(|value| {
            matches!(value, "iris" | "optifine" | "oculus" | "canvas" | "vanilla")
        })
    {
        return Err(IpcError::invalid("select a supported shader loader"));
    }
    Ok(())
}

pub(super) fn parse_game_profile(version_id: &str) -> (String, String) {
    for loader in ["fabric", "quilt"] {
        let prefix = format!("{loader}-loader-");
        if version_id.starts_with(&prefix)
            && let Some((_, game)) = version_id.rsplit_once('-')
            && !game.is_empty()
        {
            return (game.to_string(), loader.to_string());
        }
    }
    for loader in ["neoforge", "forge", "fabric", "quilt"] {
        let marker = format!("-{loader}-");
        if let Some((game, _)) = version_id.split_once(&marker) {
            return (game.to_string(), loader.to_string());
        }
    }
    (version_id.to_string(), "vanilla".into())
}

pub(super) fn validate_id(id: &str) -> IpcResult<()> {
    if id.is_empty()
        || id.len() > 64
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
    {
        return Err(IpcError::invalid(
            "Modrinth returned an invalid project or version ID",
        ));
    }
    Ok(())
}

pub(super) fn validate_modrinth_file(
    file: &ModrinthFile,
    project_type: ProjectType,
) -> IpcResult<()> {
    let url = reqwest::Url::parse(&file.url)
        .map_err(|_| IpcError::invalid("Modrinth returned an invalid download URL"))?;
    if url.scheme() != "https" || url.host_str() != Some("cdn.modrinth.com") {
        return Err(IpcError::invalid(
            "Modrinth download URL is outside its trusted HTTPS CDN",
        ));
    }
    let relative = ml_core::safe_relative_path(&file.filename)
        .map_err(|_| IpcError::invalid("Modrinth returned an unsafe file name"))?;
    if relative.components().count() != 1
        || file.filename.contains(['/', '\\'])
        || file.size == 0
        || file.size > MAX_FILE_SIZE
    {
        return Err(IpcError::invalid("Modrinth file name or size is invalid"));
    }
    let extension = Path::new(&file.filename)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let allowed = match project_type {
        ProjectType::Mod => extension == "jar",
        ProjectType::Shader | ProjectType::Resourcepack => {
            matches!(extension.as_str(), "zip" | "jar")
        }
    };
    if !allowed
        || file.hashes.get("sha512").is_none_or(|hash| {
            hash.len() != 128 || !hash.bytes().all(|byte| byte.is_ascii_hexdigit())
        })
    {
        return Err(IpcError::invalid(
            "Modrinth file has an unsupported type or missing SHA-512",
        ));
    }
    Ok(())
}

pub(super) fn network_error(message: &str, error: impl std::fmt::Display) -> IpcError {
    IpcError::with_detail(ErrorCode::Network, message, error.to_string())
}

pub(super) fn storage_error(message: &str, error: impl std::fmt::Display) -> IpcError {
    IpcError::with_detail(ErrorCode::Storage, message, error.to_string())
}
