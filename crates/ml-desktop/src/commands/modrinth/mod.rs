//! Modrinth search, compatibility filtering, dependency resolution and installation.

use std::collections::{BTreeMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::error::{ErrorCode, IpcError, IpcResult};

mod http;
pub(crate) mod install;

use http::{http_client, network_error, validate_compatibility, validate_id};
pub use install::{install_modrinth_version, preview_modrinth_install};

const API: &str = "https://api.modrinth.com/v2";
const MAX_FILE_SIZE: u64 = 1024 * 1024 * 1024;
const MAX_OPTIONAL_DEPENDENCIES: usize = 128;
/// How many mod files may be in flight at once. The CDN tolerates more, but a dozen
/// simultaneous connections from one launcher is already impolite.
const MAX_PARALLEL_DOWNLOADS: usize = 4;

/// Type of Modrinth content to search for or install.
#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ProjectType {
    /// Minecraft mod.
    Mod,
    /// Shader pack.
    Shader,
    /// Resource pack.
    Resourcepack,
}

impl ProjectType {
    fn as_api(self) -> &'static str {
        match self {
            Self::Mod => "mod",
            Self::Shader => "shader",
            Self::Resourcepack => "resourcepack",
        }
    }

    fn directory(self) -> &'static str {
        match self {
            Self::Mod => "mods",
            Self::Shader => "shaderpacks",
            Self::Resourcepack => "resourcepacks",
        }
    }
}

#[derive(Debug, Deserialize, Serialize)]
/// One page of a Modrinth search.
pub struct ModrinthSearchPage {
    /// Projects returned for the current page.
    pub hits: Vec<ModrinthProject>,
    /// Zero-based offset of the first result.
    pub offset: usize,
    /// Maximum number of results requested for this page.
    pub limit: usize,
    /// Total number of projects matching the search.
    pub total_hits: usize,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
/// One project in a Modrinth search result.
pub struct ModrinthProject {
    /// Stable Modrinth project identifier.
    pub project_id: String,
    /// Human-readable project URL slug.
    pub slug: String,
    /// Project title shown in search results.
    pub title: String,
    /// Short project description.
    pub description: String,
    /// Project icon URL, when one is published.
    pub icon_url: Option<String>,
    /// Modrinth project type.
    pub project_type: String,
    /// Total downloads reported by Modrinth.
    pub downloads: u64,
    /// Modrinth categories assigned to the project.
    pub categories: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
/// One version of a Modrinth project.
pub struct ModrinthVersion {
    /// Stable Modrinth version identifier.
    pub id: String,
    /// Project that owns this version.
    pub project_id: String,
    /// Display name for this version.
    pub name: String,
    /// Version string shown in the version selector.
    pub version_number: String,
    /// Release channel, such as release, beta, or alpha.
    pub version_type: String,
    /// Minecraft versions supported by this release.
    pub game_versions: Vec<String>,
    /// Mod loaders supported by this release.
    pub loaders: Vec<String>,
    /// Required, optional, and incompatible project dependencies.
    pub dependencies: Vec<ModrinthDependency>,
    /// Download files attached to this release.
    pub files: Vec<ModrinthFile>,
    /// Publication timestamp supplied by Modrinth.
    pub date_published: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
/// One dependency declared by a Modrinth version.
pub struct ModrinthDependency {
    /// Exact version required by the dependency, when pinned.
    pub version_id: Option<String>,
    /// Modrinth project identifier of the dependency.
    pub project_id: Option<String>,
    /// Dependency file name when it is identified by file.
    pub file_name: Option<String>,
    /// Modrinth dependency classification.
    pub dependency_type: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
/// One downloadable file of a Modrinth version.
pub struct ModrinthFile {
    /// Checksums keyed by algorithm name.
    pub hashes: BTreeMap<String, String>,
    /// Download URL for this file.
    pub url: String,
    /// File name provided by Modrinth.
    pub filename: String,
    /// Whether Modrinth marks this as the primary file.
    pub primary: bool,
    /// File size in bytes.
    pub size: u64,
}

#[derive(Debug, Deserialize)]
struct ApiSearchPage {
    hits: Vec<ApiProject>,
    offset: usize,
    limit: usize,
    total_hits: usize,
}

#[derive(Debug, Deserialize)]
struct ApiProject {
    project_id: String,
    slug: String,
    title: String,
    description: String,
    icon_url: Option<String>,
    project_type: String,
    downloads: u64,
    categories: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct ApiVersion {
    id: String,
    project_id: String,
    name: String,
    version_number: String,
    version_type: String,
    game_versions: Vec<String>,
    loaders: Vec<String>,
    dependencies: Vec<ModrinthDependency>,
    files: Vec<ModrinthFile>,
    date_published: String,
}

#[derive(Debug, Serialize)]
/// The result of installing a reviewed Modrinth plan.
pub struct ModrinthInstallResult {
    /// Managed instance that received the files.
    pub instance_id: String,
    /// Instance directory where the files were installed.
    pub destination: String,
    /// File names installed by this operation.
    pub installed: Vec<String>,
    /// File names that were already present and unchanged.
    pub already_installed: Vec<String>,
    /// Backup created before the installation, when available.
    pub snapshot: Option<crate::commands::snapshots::SnapshotView>,
}

/// Files selected for an install after resolving required dependencies and the reviewed add-ons.
#[derive(Debug, Clone, Serialize)]
pub struct ModrinthInstallPlan {
    /// Files that will be downloaded and installed.
    pub files: Vec<ModrinthInstallPlanFile>,
    /// Add-on projects the player may include in the installation.
    pub optional_dependencies: Vec<ModrinthOptionalDependency>,
    /// Combined download size in bytes.
    pub total_bytes: u64,
    /// Hash of the exact file/version list; installation must match this preview.
    pub fingerprint: String,
}

#[derive(Debug, Clone, Serialize)]
/// One optional add-on offered before installing a version.
pub struct ModrinthOptionalDependency {
    /// Stable project identifier for this add-on.
    pub id: String,
    /// Add-on name shown in the confirmation prompt.
    pub project_name: String,
    /// Compatible version selected for this add-on, when available.
    pub version_id: Option<String>,
    /// Display version string selected for this add-on.
    pub version_number: Option<String>,
    /// Whether a compatible downloadable version was found.
    pub available: bool,
    /// Whether Modrinth requires this project for the selected version.
    pub required: bool,
    /// Reason the compatible add-on could not be selected.
    pub unavailable_reason: Option<String>,
}

/// One root project or dependency in the install preview.
#[derive(Debug, Clone, Serialize)]
pub struct ModrinthInstallPlanFile {
    /// Project title associated with the file.
    pub project_name: String,
    /// Modrinth version identifier for the file.
    pub version_id: String,
    /// Display version string for the file.
    pub version_number: String,
    /// Target file name.
    pub filename: String,
    /// File size in bytes.
    pub size: u64,
    /// SHA-512 digest used to verify the downloaded file.
    pub sha512: String,
    /// Whether the file satisfies a required dependency.
    pub required_dependency: bool,
    /// Whether the file was selected as an optional add-on.
    pub optional_dependency: bool,
    /// Whether the version is a pre-release (beta or alpha) chosen because nothing stable exists.
    pub prerelease: bool,
}

struct ResolvedInstallPlan {
    files: BTreeMap<String, (ModrinthVersion, ModrinthFile)>,
    optional_dependencies: Vec<ModrinthOptionalDependency>,
    optional_version_ids: HashSet<String>,
}

/// Search Modrinth with project type, Minecraft version and loader facets.
#[tauri::command]
pub async fn search_modrinth_projects(
    query: String,
    project_type: ProjectType,
    minecraft_version: String,
    loader: Option<String>,
    offset: Option<usize>,
) -> IpcResult<ModrinthSearchPage> {
    let query = query.trim();
    let minecraft_version = minecraft_version.trim();
    if query.len() > 120 || query.chars().any(char::is_control) {
        return Err(IpcError::invalid(
            "search text is too long or contains control characters",
        ));
    }
    validate_compatibility(project_type, loader.as_deref())?;
    if !minecraft_version.is_empty() && minecraft_version.len() > 32 {
        return Err(IpcError::invalid("Minecraft version is invalid"));
    }
    let offset = offset.unwrap_or(0);
    if offset > 100_000 {
        return Err(IpcError::invalid("Modrinth search offset is out of range"));
    }
    let mut facets = vec![vec![format!("project_type:{}", project_type.as_api())]];
    if !minecraft_version.is_empty() {
        facets.push(vec![format!("versions:{minecraft_version}")]);
    }
    if let Some(loader) = loader
        .as_deref()
        .filter(|_| matches!(project_type, ProjectType::Mod))
    {
        facets.push(vec![format!("categories:{loader}")]);
    }
    let facets_json = serde_json::to_string(&facets).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Internal,
            "cannot build Modrinth filters",
            error.to_string(),
        )
    })?;
    let offset_query = offset.to_string();
    let client = http_client()?;
    let response = client
        .get(format!("{API}/search"))
        .query(&[
            ("query", query),
            ("facets", facets_json.as_str()),
            ("index", "relevance"),
            ("offset", offset_query.as_str()),
            ("limit", "20"),
        ])
        .send()
        .await
        .map_err(|error| network_error("Modrinth search request failed", error))?
        .error_for_status()
        .map_err(|error| network_error("Modrinth search returned an error", error))?;
    let page: ApiSearchPage = response
        .json()
        .await
        .map_err(|error| network_error("Modrinth returned an invalid search response", error))?;
    Ok(ModrinthSearchPage {
        hits: page
            .hits
            .into_iter()
            .map(|project| ModrinthProject {
                project_id: project.project_id,
                slug: project.slug,
                title: project.title,
                description: project.description,
                icon_url: project.icon_url,
                project_type: project.project_type,
                downloads: project.downloads,
                categories: project.categories,
            })
            .collect(),
        offset: page.offset,
        limit: page.limit,
        total_hits: page.total_hits,
    })
}

/// List stable, exactly compatible versions of a Modrinth project.
#[tauri::command]
pub async fn list_modrinth_project_versions(
    project_id: String,
    project_type: ProjectType,
    minecraft_version: String,
    loader: Option<String>,
) -> IpcResult<Vec<ModrinthVersion>> {
    validate_id(&project_id)?;
    validate_compatibility(project_type, loader.as_deref())?;
    let expected_loader = loader
        .as_deref()
        .or_else(|| matches!(project_type, ProjectType::Resourcepack).then_some("minecraft"));
    if matches!(project_type, ProjectType::Shader) && expected_loader.is_none() {
        return Err(IpcError::invalid(
            "choose a shader loader such as Iris or OptiFine",
        ));
    }
    let game_versions = serde_json::to_string(&[minecraft_version.as_str()]).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Internal,
            "cannot build version filters",
            error.to_string(),
        )
    })?;
    let client = http_client()?;
    let mut request = client
        .get(format!("{API}/project/{project_id}/version"))
        .query(&[("game_versions", game_versions.as_str())]);
    if let Some(loader) = expected_loader {
        let loaders = serde_json::to_string(&[loader]).map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Internal,
                "cannot build loader filters",
                error.to_string(),
            )
        })?;
        request = request.query(&[("loaders", loaders.as_str())]);
    }
    let response = request
        .send()
        .await
        .map_err(|error| network_error("cannot load project versions", error))?
        .error_for_status()
        .map_err(|error| network_error("Modrinth rejected the version request", error))?;
    let versions: Vec<ApiVersion> = response
        .json()
        .await
        .map_err(|error| network_error("Modrinth returned invalid version data", error))?;
    let mut compatible: Vec<_> = versions
        .into_iter()
        .filter(|version| {
            version.version_type == "release"
                && version
                    .game_versions
                    .iter()
                    .any(|v| v == &minecraft_version)
                && expected_loader
                    .is_some_and(|expected| version.loaders.iter().any(|v| v == expected))
        })
        .map(Into::into)
        .collect();
    compatible
        .sort_by(|left: &ModrinthVersion, right| right.date_published.cmp(&left.date_published));
    Ok(compatible)
}

impl From<ApiVersion> for ModrinthVersion {
    fn from(value: ApiVersion) -> Self {
        Self {
            id: value.id,
            project_id: value.project_id,
            name: value.name,
            version_number: value.version_number,
            version_type: value.version_type,
            game_versions: value.game_versions,
            loaders: value.loaders,
            dependencies: value.dependencies,
            files: value.files,
            date_published: value.date_published,
        }
    }
}

#[cfg(test)]
mod tests {
    use std::io::Write;
    use std::time::Duration;

    use super::http::{parse_game_profile, trusted_redirect, validate_modrinth_file};
    use super::install::{add_to_plan, hash_sha512_file, preview_from_plan, resolve_install_plan};
    use super::*;
    use std::sync::Arc;

    fn dependency(version_id: &str, dependency_type: &str) -> ModrinthDependency {
        ModrinthDependency {
            version_id: Some(version_id.into()),
            project_id: None,
            file_name: None,
            dependency_type: dependency_type.into(),
        }
    }

    fn resolver_version(
        id: &str,
        project_id: &str,
        name: &str,
        loaders: &[&str],
        dependencies: Vec<ModrinthDependency>,
    ) -> ModrinthVersion {
        let filename = format!("{id}.jar");
        ModrinthVersion {
            id: id.into(),
            project_id: project_id.into(),
            name: name.into(),
            version_number: "1.0.0".into(),
            version_type: "release".into(),
            game_versions: vec!["1.21.1".into()],
            loaders: loaders.iter().map(|loader| (*loader).into()).collect(),
            dependencies,
            files: vec![ModrinthFile {
                hashes: BTreeMap::from([("sha512".into(), "a".repeat(128))]),
                url: format!("https://cdn.modrinth.com/data/{project_id}/{id}/{filename}"),
                filename,
                primary: true,
                size: 10,
            }],
            date_published: "2026-11-01T00:00:00Z".into(),
        }
    }

    fn mock_version_api(versions: &[ModrinthVersion]) -> (String, std::thread::JoinHandle<()>) {
        use std::io::BufRead;
        use std::net::TcpListener;
        use std::time::Instant;

        let responses: BTreeMap<_, _> = versions
            .iter()
            .map(|version| (version.id.clone(), serde_json::to_vec(version).unwrap()))
            .collect();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let address = listener.local_addr().unwrap();
        let handle = std::thread::spawn(move || {
            // The server stays up until the first request arrives: a slow test start under
            // parallel load used to be mistaken for an idle server and killed it.
            let mut last_request: Option<Instant> = None;
            loop {
                match listener.accept() {
                    Ok((stream, _)) => {
                        last_request = Some(Instant::now());
                        // Windows hands the accepted socket the listener's non-blocking mode.
                        stream.set_nonblocking(false).unwrap();
                        let mut reader = std::io::BufReader::new(stream);
                        let mut request_line = String::new();
                        if reader.read_line(&mut request_line).is_err() {
                            continue;
                        }
                        loop {
                            let mut header = String::new();
                            if reader.read_line(&mut header).is_err()
                                || header == "\r\n"
                                || header.is_empty()
                            {
                                break;
                            }
                        }
                        let id = request_line
                            .split_whitespace()
                            .nth(1)
                            .and_then(|path| path.rsplit('/').next())
                            .unwrap_or_default();
                        let (status, body) = responses.get(id).map_or(
                            ("404 Not Found", br#"{"error":"not_found"}"#.as_slice()),
                            |body| ("200 OK", body.as_slice()),
                        );
                        let response = format!(
                            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            body.len()
                        );
                        let stream = reader.get_mut();
                        stream.write_all(response.as_bytes()).unwrap();
                        stream.write_all(body).unwrap();
                        stream.flush().unwrap();
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        if last_request.is_some_and(|last| last.elapsed() > Duration::from_secs(2))
                        {
                            break;
                        }
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    Err(error) => panic!("mock Modrinth server failed: {error}"),
                }
            }
        });

        (format!("http://{address}/v2"), handle)
    }

    #[test]
    fn only_the_modrinth_cdn_is_a_trusted_redirect_target() {
        for (url, allowed) in [
            ("https://cdn.modrinth.com/data/x/y.jar", true),
            ("http://cdn.modrinth.com/data/x/y.jar", false),
            ("https://cdn.modrinth.com.evil.example/y.jar", false),
            ("https://evil.example/y.jar", false),
            ("https://cdn.modrinth.com:8443/y.jar", true),
        ] {
            assert_eq!(
                trusted_redirect(&reqwest::Url::parse(url).unwrap()),
                allowed,
                "{url}"
            );
        }
    }

    #[test]
    fn loader_versions_are_parsed_without_matching_forge_inside_neoforge() {
        assert_eq!(
            parse_game_profile("1.20.1-forge-47.4.0"),
            ("1.20.1".into(), "forge".into())
        );
        assert_eq!(
            parse_game_profile("1.21.1-neoforge-21.1.1"),
            ("1.21.1".into(), "neoforge".into())
        );
        assert_eq!(
            parse_game_profile("fabric-loader-0.19.5-1.21.4"),
            ("1.21.4".into(), "fabric".into())
        );
    }

    #[test]
    fn invalid_ids_and_untrusted_urls_are_rejected() {
        assert!(validate_id("../../evil").is_err());
        assert!(validate_compatibility(ProjectType::Mod, None).is_err());
        let file = ModrinthFile {
            hashes: BTreeMap::from([("sha512".into(), "a".repeat(128))]),
            url: "https://example.com/mod.jar".into(),
            filename: "mod.jar".into(),
            primary: true,
            size: 2,
        };
        assert!(validate_modrinth_file(&file, ProjectType::Mod).is_err());

        let traversing = ModrinthFile {
            filename: "../outside.jar".into(),
            url: "https://cdn.modrinth.com/data/test.jar".into(),
            ..file.clone()
        };
        assert!(validate_modrinth_file(&traversing, ProjectType::Mod).is_err());
    }

    #[test]
    fn shader_loader_filters_accept_shader_runtimes_only() {
        for loader in ["iris", "optifine", "oculus", "canvas", "vanilla"] {
            assert!(validate_compatibility(ProjectType::Shader, Some(loader)).is_ok());
        }
        assert!(validate_compatibility(ProjectType::Shader, Some("fabric")).is_err());
        assert!(validate_compatibility(ProjectType::Mod, Some("iris")).is_err());
    }

    #[test]
    fn dependency_files_with_colliding_names_and_different_hashes_are_blocked() {
        let hash = "a".repeat(128);
        let version = |project_id: &str| ModrinthVersion {
            id: format!("{project_id}1"),
            project_id: project_id.into(),
            name: project_id.into(),
            version_number: "1.0.0".into(),
            version_type: "release".into(),
            game_versions: vec!["1.21.1".into()],
            loaders: vec!["fabric".into()],
            dependencies: Vec::new(),
            files: Vec::new(),
            date_published: "2026-11-01T00:00:00Z".into(),
        };
        let file = |digest: &str| ModrinthFile {
            hashes: BTreeMap::from([("sha512".into(), digest.into())]),
            url: "https://cdn.modrinth.com/data/test.jar".into(),
            filename: "same.jar".into(),
            primary: true,
            size: 12,
        };
        let mut plan = BTreeMap::new();
        add_to_plan(
            &mut plan,
            &version("AABBCCDD"),
            &file(&hash),
            ProjectType::Mod,
        )
        .unwrap();
        assert!(
            add_to_plan(
                &mut plan,
                &version("CCCCDDDD"),
                &file(&"b".repeat(128)),
                ProjectType::Mod
            )
            .is_err()
        );
    }

    #[test]
    fn install_preview_labels_required_and_selected_optional_files_and_fingerprints_them() {
        let version = |id: &str, project_id: &str, name: &str| ModrinthVersion {
            id: id.into(),
            project_id: project_id.into(),
            name: name.into(),
            version_number: "1.2.3".into(),
            version_type: "release".into(),
            game_versions: vec!["1.21.1".into()],
            loaders: vec!["fabric".into()],
            dependencies: Vec::new(),
            files: Vec::new(),
            date_published: "2026-11-01T00:00:00Z".into(),
        };
        let file = |filename: &str, size| ModrinthFile {
            hashes: BTreeMap::from([("sha512".into(), "a".repeat(128))]),
            url: "https://cdn.modrinth.com/data/test.jar".into(),
            filename: filename.into(),
            primary: true,
            size,
        };
        let plan = ResolvedInstallPlan {
            files: BTreeMap::from([
                (
                    "helper.jar".into(),
                    (
                        version("DEPVER01", "DEPPROJ1", "Helper"),
                        file("helper.jar", 20),
                    ),
                ),
                (
                    "optional.jar".into(),
                    (
                        version("OPTVER01", "OPTPROJ1", "Optional add-on"),
                        file("optional.jar", 10),
                    ),
                ),
                (
                    "root.jar".into(),
                    (
                        version("ROOTVER1", "ROOTPRJ1", "Root mod"),
                        file("root.jar", 30),
                    ),
                ),
            ]),
            optional_dependencies: vec![ModrinthOptionalDependency {
                id: "OPTVER01".into(),
                project_name: "Optional add-on".into(),
                version_id: Some("OPTVER01".into()),
                version_number: Some("1.2.3".into()),
                available: true,
                required: false,
                unavailable_reason: None,
            }],
            optional_version_ids: HashSet::from(["OPTVER01".into()]),
        };

        let preview = preview_from_plan(&plan, "ROOTVER1").unwrap();
        assert_eq!(preview.total_bytes, 60);
        assert_eq!(preview.files.len(), 3);
        assert_eq!(preview.optional_dependencies.len(), 1);
        assert!(preview.optional_dependencies[0].available);
        let dependency = preview
            .files
            .iter()
            .find(|entry| entry.filename == "helper.jar")
            .unwrap();
        assert_eq!(dependency.project_name, "Helper");
        assert_eq!(dependency.version_id, "DEPVER01");
        assert!(dependency.required_dependency);
        assert!(!dependency.optional_dependency);
        let fingerprint = preview.fingerprint.clone();
        let root = preview
            .files
            .iter()
            .find(|entry| entry.filename == "root.jar")
            .unwrap();
        assert!(!root.required_dependency);
        assert!(!root.optional_dependency);
        let optional = preview
            .files
            .iter()
            .find(|entry| entry.filename == "optional.jar")
            .unwrap();
        assert!(!optional.required_dependency);
        assert!(optional.optional_dependency);

        let mut changed_plan = plan;
        changed_plan
            .files
            .get_mut("helper.jar")
            .unwrap()
            .0
            .version_number = "1.2.4".into();
        assert_ne!(
            preview_from_plan(&changed_plan, "ROOTVER1")
                .unwrap()
                .fingerprint,
            fingerprint
        );
    }

    #[tokio::test]
    #[allow(clippy::too_many_lines)] // The mock graph and its four assertions are one contract.
    async fn install_plan_resolves_selected_addons_without_duplicate_or_cyclic_files() {
        let versions = vec![
            resolver_version(
                "ROOTVER1",
                "ROOTPRJ1",
                "Root mod",
                &["fabric"],
                vec![
                    dependency("REQVER01", "required"),
                    dependency("OPTVER01", "optional"),
                    dependency("BADVER01", "optional"),
                ],
            ),
            resolver_version(
                "REQVER01",
                "REQPROJ1",
                "Required library",
                &["fabric"],
                vec![dependency("ROOTVER1", "required")],
            ),
            resolver_version(
                "OPTVER01",
                "OPTPROJ1",
                "Optional add-on",
                &["fabric"],
                vec![dependency("REQVER01", "required")],
            ),
            resolver_version(
                "BADVER01",
                "BADPROJ1",
                "Forge-only add-on",
                &["forge"],
                Vec::new(),
            ),
        ];
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let temp = tempfile::tempdir().unwrap();
        let no_optionals = HashSet::new();

        let (api, server) = mock_version_api(&versions);
        let base_plan = resolve_install_plan(
            &client,
            &api,
            "ROOTVER1",
            "1.21.1",
            Some("fabric"),
            ProjectType::Mod,
            Some(&no_optionals),
            &[],
            temp.path(),
            true,
        )
        .await
        .unwrap();
        server.join().unwrap();
        assert_eq!(base_plan.files.len(), 2);
        assert!(base_plan.files.contains_key("ROOTVER1.jar"));
        assert!(base_plan.files.contains_key("REQVER01.jar"));
        assert!(!base_plan.files.contains_key("OPTVER01.jar"));
        assert!(
            base_plan
                .optional_dependencies
                .iter()
                .any(|option| option.id == "OPTVER01" && option.available)
        );
        assert!(
            base_plan
                .optional_dependencies
                .iter()
                .any(|option| option.id == "BADVER01" && !option.available)
        );

        let (api, server) = mock_version_api(&versions);
        let selected = HashSet::from(["OPTVER01".to_string()]);
        let selected_plan = resolve_install_plan(
            &client,
            &api,
            "ROOTVER1",
            "1.21.1",
            Some("fabric"),
            ProjectType::Mod,
            Some(&selected),
            &[],
            temp.path(),
            true,
        )
        .await
        .unwrap();
        server.join().unwrap();
        assert_eq!(selected_plan.files.len(), 3);
        assert!(selected_plan.files.contains_key("OPTVER01.jar"));
        assert_eq!(
            selected_plan
                .files
                .keys()
                .filter(|filename| filename.as_str() == "REQVER01.jar")
                .count(),
            1
        );
        assert_eq!(selected_plan.optional_version_ids, selected);

        let (api, server) = mock_version_api(&versions);
        let incompatible = HashSet::from(["BADVER01".to_string()]);
        let result = resolve_install_plan(
            &client,
            &api,
            "ROOTVER1",
            "1.21.1",
            Some("fabric"),
            ProjectType::Mod,
            Some(&incompatible),
            &[],
            temp.path(),
            true,
        )
        .await;
        server.join().unwrap();
        assert!(result.is_err(), "an incompatible option must be rejected");
    }

    #[tokio::test]
    #[allow(clippy::too_many_lines)] // The mocked resolver cases are one contract.
    async fn an_install_without_dependencies_plans_only_the_selected_project() {
        let root = resolver_version(
            "ROOTVER1",
            "ROOTPRJ1",
            "Root mod",
            &["fabric"],
            vec![
                dependency("REQVER01", "required"),
                dependency("OPTVER01", "optional"),
            ],
        );
        let conflicting = resolver_version(
            "ROOTVER2",
            "ROOTPRJ2",
            "Conflicting mod",
            &["fabric"],
            vec![ModrinthDependency {
                version_id: None,
                project_id: Some("CONFLICT".into()),
                file_name: None,
                dependency_type: "incompatible".into(),
            }],
        );
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let temp = tempfile::tempdir().unwrap();
        let no_optionals = HashSet::new();

        // The mock holds only the roots, so any request for a dependency fails: a successful
        // plan proves the dependency graph was not followed.
        let (api, server) = mock_version_api(&[root.clone(), conflicting]);
        let only = resolve_install_plan(
            &client,
            &api,
            "ROOTVER1",
            "1.21.1",
            Some("fabric"),
            ProjectType::Mod,
            Some(&no_optionals),
            &[],
            temp.path(),
            false,
        )
        .await
        .unwrap();
        assert_eq!(only.files.len(), 1);
        assert!(only.files.contains_key("ROOTVER1.jar"));
        assert!(only.optional_dependencies.is_empty());
        assert!(only.optional_version_ids.is_empty());

        // An optional add-on left selected by a previous review must not fail the plan.
        let stale_selection = HashSet::from(["OPTVER01".to_string()]);
        let with_stale_optionals = resolve_install_plan(
            &client,
            &api,
            "ROOTVER1",
            "1.21.1",
            Some("fabric"),
            ProjectType::Mod,
            Some(&stale_selection),
            &[],
            temp.path(),
            false,
        )
        .await
        .unwrap();
        assert_eq!(with_stale_optionals.files.len(), 1);

        // An incompatibility is not something "project only" may bypass.
        let installed = ml_storage::InstanceMod {
            instance_id: "test".into(),
            mod_id: "CONFLICT".into(),
            version: None,
            enabled: true,
            source: None,
        };
        let conflict = resolve_install_plan(
            &client,
            &api,
            "ROOTVER2",
            "1.21.1",
            Some("fabric"),
            ProjectType::Mod,
            Some(&no_optionals),
            std::slice::from_ref(&installed),
            temp.path(),
            false,
        )
        .await;
        server.join().unwrap();
        assert!(
            conflict.is_err(),
            "an incompatibility must block the project-only install"
        );

        // The same root with its dependencies is a different plan and a different fingerprint.
        let dependency_version = resolver_version(
            "REQVER01",
            "REQPROJ1",
            "Required library",
            &["fabric"],
            Vec::new(),
        );
        // The optional add-on is resolved for the choice list even when it is not selected.
        let optional_version = resolver_version(
            "OPTVER01",
            "OPTPROJ1",
            "Optional add-on",
            &["fabric"],
            Vec::new(),
        );
        let (api, server) = mock_version_api(&[root, dependency_version, optional_version]);
        let all = resolve_install_plan(
            &client,
            &api,
            "ROOTVER1",
            "1.21.1",
            Some("fabric"),
            ProjectType::Mod,
            Some(&no_optionals),
            &[],
            temp.path(),
            true,
        )
        .await
        .unwrap();
        server.join().unwrap();
        assert_eq!(all.files.len(), 2);
        assert!(all.files.contains_key("REQVER01.jar"));
        assert_ne!(
            preview_from_plan(&only, "ROOTVER1").unwrap().fingerprint,
            preview_from_plan(&all, "ROOTVER1").unwrap().fingerprint
        );
    }

    #[tokio::test]
    #[allow(clippy::too_many_lines)] // The live flow is one end-to-end contract.
    async fn live_modrinth_install_resolves_and_verifies_required_files() {
        use tauri::Manager;

        if std::env::var("MINLAUNCHER_MODRINTH_E2E").as_deref() != Ok("1") {
            eprintln!("the Modrinth E2E is switched off");
            return;
        }

        let versions = list_modrinth_project_versions(
            "iris".into(),
            ProjectType::Mod,
            "1.21.1".into(),
            Some("fabric".into()),
        )
        .await
        .expect("Modrinth must return stable compatible Iris versions");
        let root = versions
            .iter()
            .find(|version| {
                version.dependencies.iter().any(|dependency| {
                    dependency.dependency_type == "required"
                        && dependency.project_id.is_some()
                        && dependency.version_id.is_none()
                })
            })
            .expect("a stable Iris release with a required project dependency must exist");
        let root_version_id = root.id.clone();
        let update_version_id = versions
            .first()
            .filter(|version| version.id != root_version_id)
            .map(|version| version.id.clone())
            .expect("a second compatible Iris release must be available for the update check");

        let temp = tempfile::tempdir().unwrap();
        let paths = ml_core::AppPaths::new(temp.path().join("data"), temp.path().join("cache"));
        paths.ensure_dirs().unwrap();
        let private_dir = paths.instance_dir("modrinth-e2e");
        std::fs::create_dir_all(&private_dir).unwrap();
        let platform = ml_core::Platform::new(ml_core::OsName::Windows, ml_core::OsArch::X86_64);
        let state = Arc::new(crate::state::AppState::new(paths.clone(), platform).unwrap());
        state
            .storage()
            .instances()
            .upsert(&ml_storage::Instance {
                id: "modrinth-e2e".into(),
                version_id: "fabric-loader-0.16.9-1.21.1".into(),
                name: "Modrinth E2E".into(),
                game_dir: private_dir.to_string_lossy().into_owned(),
                java_path: None,
                jvm_args: None,
                created_at: "2026-11-06T00:00:00Z".into(),
            })
            .unwrap();

        let app = tauri::test::mock_builder()
            .manage(state)
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let preview = preview_modrinth_install(
            "modrinth-e2e".into(),
            ProjectType::Mod,
            root_version_id.clone(),
            None,
            Some(Vec::new()),
            true,
            app.state::<crate::state::SharedState>(),
        )
        .await
        .expect("the preview must resolve Iris and its required dependencies");
        assert!(preview.files.len() >= 2);
        assert!(preview.files.iter().any(|file| file.required_dependency));

        let solo_preview = preview_modrinth_install(
            "modrinth-e2e".into(),
            ProjectType::Mod,
            root_version_id.clone(),
            None,
            Some(Vec::new()),
            false,
            app.state::<crate::state::SharedState>(),
        )
        .await
        .expect("the preview must resolve the selected project without its dependencies");
        assert_eq!(solo_preview.files.len(), 1);
        assert!(!solo_preview.files[0].required_dependency);
        assert_ne!(solo_preview.fingerprint, preview.fingerprint);

        let result = install_modrinth_version(
            "modrinth-e2e".into(),
            ProjectType::Mod,
            root_version_id,
            preview.fingerprint.clone(),
            None,
            Some(Vec::new()),
            true,
            app.state::<crate::state::SharedState>(),
        )
        .await
        .expect("the verified Modrinth plan must install");
        assert_eq!(result.destination, "mods");
        assert_eq!(result.installed.len(), preview.files.len());
        assert!(result.snapshot.is_some());
        let initial_preview = preview.clone();

        let initial_mods = app
            .state::<crate::state::SharedState>()
            .storage()
            .instances()
            .list_mods("modrinth-e2e")
            .unwrap();
        assert!(initial_mods.len() >= 2);
        for file in &preview.files {
            let target = private_dir.join("mods").join(&file.filename);
            assert_eq!(std::fs::metadata(&target).unwrap().len(), file.size);
            assert_eq!(hash_sha512_file(&target).unwrap(), file.sha512);
        }

        let update_preview = preview_modrinth_install(
            "modrinth-e2e".into(),
            ProjectType::Mod,
            update_version_id.clone(),
            None,
            Some(Vec::new()),
            true,
            app.state::<crate::state::SharedState>(),
        )
        .await
        .expect("a second compatible Iris release must produce an update preview");
        let update_result = install_modrinth_version(
            "modrinth-e2e".into(),
            ProjectType::Mod,
            update_version_id,
            update_preview.fingerprint.clone(),
            None,
            Some(Vec::new()),
            true,
            app.state::<crate::state::SharedState>(),
        )
        .await
        .expect("the compatible Iris and Sodium update must install");
        let rollback_source = update_result
            .snapshot
            .as_ref()
            .expect("the update must create a pre-update snapshot")
            .id
            .clone();
        crate::commands::snapshots::restore_instance_snapshot(
            "modrinth-e2e".into(),
            rollback_source,
            app.state::<crate::state::SharedState>(),
        )
        .expect("the pre-update snapshot must restore");
        let restored_mods = app
            .state::<crate::state::SharedState>()
            .storage()
            .instances()
            .list_mods("modrinth-e2e")
            .unwrap();
        assert_eq!(restored_mods, initial_mods);
        for file in &initial_preview.files {
            let target = private_dir.join("mods").join(&file.filename);
            assert_eq!(std::fs::metadata(&target).unwrap().len(), file.size);
            assert_eq!(hash_sha512_file(&target).unwrap(), file.sha512);
        }
    }

    /// The live matrix: different mods, game versions and loaders against the real Modrinth API.
    ///
    /// A missing stable release for a combination is reported as a skip; a compatible
    /// combination that fails to resolve, or a file that does not verify after install, fails.
    #[tokio::test]
    #[allow(clippy::too_many_lines)] // The matrix and its report are one contract.
    async fn live_mod_matrix_covers_versions_and_loaders() {
        use tauri::Manager;

        async fn with_retry<T, F, Fut>(mut make: F) -> IpcResult<T>
        where
            F: FnMut() -> Fut,
            Fut: std::future::Future<Output = IpcResult<T>>,
        {
            match make().await {
                Ok(value) => Ok(value),
                // One transient network failure must not fail a live matrix case.
                Err(_) => make().await,
            }
        }

        struct Case {
            slug: &'static str,
            query: &'static str,
            game: &'static str,
            loader: &'static str,
            version_id: &'static str,
            install: bool,
        }

        if std::env::var("MINLAUNCHER_MODRINTH_E2E").as_deref() != Ok("1") {
            eprintln!("the Modrinth matrix is switched off");
            return;
        }

        let cases = [
            Case {
                slug: "sodium",
                query: "sodium",
                game: "1.21.1",
                loader: "fabric",
                version_id: "fabric-loader-0.17.2-1.21.1",
                install: true,
            },
            Case {
                slug: "sodium",
                query: "sodium",
                game: "1.20.1",
                loader: "fabric",
                version_id: "fabric-loader-0.16.9-1.20.1",
                install: false,
            },
            Case {
                slug: "iris",
                query: "iris shaders",
                game: "1.20.1",
                loader: "fabric",
                version_id: "fabric-loader-0.16.9-1.20.1",
                install: false,
            },
            Case {
                slug: "sodium",
                query: "sodium",
                game: "1.19.4",
                loader: "fabric",
                version_id: "fabric-loader-0.15.11-1.19.4",
                install: false,
            },
            Case {
                slug: "lithium",
                query: "lithium",
                game: "1.21.1",
                loader: "fabric",
                version_id: "fabric-loader-0.17.2-1.21.1",
                install: false,
            },
            Case {
                slug: "modmenu",
                query: "mod menu",
                game: "1.21.1",
                loader: "fabric",
                version_id: "fabric-loader-0.17.2-1.21.1",
                install: false,
            },
            Case {
                slug: "jei",
                query: "jei",
                game: "1.20.1",
                loader: "forge",
                version_id: "1.20.1-forge-47.3.0",
                install: true,
            },
            Case {
                slug: "create",
                query: "create",
                game: "1.20.1",
                loader: "forge",
                version_id: "1.20.1-forge-47.3.0",
                install: false,
            },
            Case {
                slug: "jei",
                query: "jei",
                game: "1.19.2",
                loader: "forge",
                version_id: "1.19.2-forge-43.2.0",
                install: false,
            },
            Case {
                slug: "jei",
                query: "jei",
                game: "1.21.1",
                loader: "neoforge",
                version_id: "1.21.1-neoforge-21.1.0",
                install: false,
            },
            Case {
                slug: "jei",
                query: "jei",
                game: "1.20.4",
                loader: "neoforge",
                version_id: "1.20.4-neoforge-20.4.237",
                install: false,
            },
        ];

        let temp = tempfile::tempdir().unwrap();
        let paths = ml_core::AppPaths::new(temp.path().join("data"), temp.path().join("cache"));
        paths.ensure_dirs().unwrap();
        let platform = ml_core::Platform::new(ml_core::OsName::Windows, ml_core::OsArch::X86_64);
        let state =
            std::sync::Arc::new(crate::state::AppState::new(paths.clone(), platform).unwrap());
        let app = tauri::test::mock_builder()
            .manage(state)
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let shared = || app.state::<crate::state::SharedState>();

        let mut failures = Vec::new();
        let mut passed = 0;
        let mut skipped = 0;

        for (index, case) in cases.iter().enumerate() {
            let instance_id = format!("matrix-{index}");
            let private_dir = paths.instance_dir(&instance_id);
            std::fs::create_dir_all(&private_dir).unwrap();
            shared()
                .storage()
                .instances()
                .upsert(&ml_storage::Instance {
                    id: instance_id.clone(),
                    version_id: case.version_id.into(),
                    name: instance_id.clone(),
                    game_dir: private_dir.to_string_lossy().into_owned(),
                    java_path: None,
                    jvm_args: None,
                    created_at: "2026-11-25T00:00:00Z".into(),
                })
                .unwrap();

            let label = format!("{} {} {}", case.loader, case.game, case.slug);

            let page = match with_retry(|| {
                search_modrinth_projects(
                    case.query.into(),
                    ProjectType::Mod,
                    case.game.into(),
                    Some(case.loader.into()),
                    Some(0),
                )
            })
            .await
            {
                Ok(page) => page,
                Err(error) => {
                    failures.push(format!("{label}: search failed: {error:?}"));
                    continue;
                }
            };
            let Some(project) = page.hits.iter().find(|hit| hit.slug == case.slug) else {
                skipped += 1;
                println!("[skip] {label}: the project is not in the search page");
                continue;
            };
            let versions = match with_retry(|| {
                list_modrinth_project_versions(
                    project.project_id.clone(),
                    ProjectType::Mod,
                    case.game.into(),
                    Some(case.loader.into()),
                )
            })
            .await
            {
                Ok(versions) => versions,
                Err(error) => {
                    failures.push(format!("{label}: versions failed: {error:?}"));
                    continue;
                }
            };
            let Some(version) = versions.first() else {
                skipped += 1;
                println!("[skip] {label}: no stable release for this game and loader");
                continue;
            };

            let preview = match preview_modrinth_install(
                instance_id.clone(),
                ProjectType::Mod,
                version.id.clone(),
                None,
                Some(Vec::new()),
                true,
                shared(),
            )
            .await
            {
                Ok(preview) => preview,
                Err(error) => {
                    failures.push(format!("{label}: preview failed: {error:?}"));
                    continue;
                }
            };

            if preview.files.is_empty()
                || preview.total_bytes == 0
                || !preview
                    .files
                    .iter()
                    .any(|file| file.version_id == version.id)
                || preview.files.iter().any(|file| {
                    file.sha512.len() != 128
                        || !file.sha512.bytes().all(|byte| byte.is_ascii_hexdigit())
                })
            {
                failures.push(format!("{label}: the plan is incomplete or unhashed"));
                continue;
            }
            let dependencies = preview
                .files
                .iter()
                .filter(|file| file.required_dependency)
                .count();
            let optional = preview
                .files
                .iter()
                .filter(|file| file.optional_dependency)
                .count();
            let beta = preview.files.iter().filter(|file| file.prerelease).count();
            println!(
                "[ok] {label} → {} {}: {} files ({} deps, {} optional, {} beta), {:.1} MiB",
                version.name,
                version.version_number,
                preview.files.len(),
                dependencies,
                optional,
                beta,
                preview.total_bytes as f64 / (1024.0 * 1024.0),
            );

            if case.install {
                let result = match install_modrinth_version(
                    instance_id.clone(),
                    ProjectType::Mod,
                    version.id.clone(),
                    preview.fingerprint.clone(),
                    None,
                    Some(Vec::new()),
                    true,
                    shared(),
                )
                .await
                {
                    Ok(result) => result,
                    Err(error) => {
                        failures.push(format!("{label}: install failed: {error:?}"));
                        continue;
                    }
                };
                let expected = preview.files.len();
                if result.installed.len() + result.already_installed.len() != expected {
                    failures.push(format!(
                        "{label}: installed {} of {expected} files",
                        result.installed.len()
                    ));
                    continue;
                }
                for file in &preview.files {
                    let target = private_dir.join("mods").join(&file.filename);
                    if std::fs::metadata(&target).map(|meta| meta.len()).ok() != Some(file.size)
                        || hash_sha512_file(&target).ok().as_deref() != Some(file.sha512.as_str())
                    {
                        failures.push(format!(
                            "{label}: {} does not verify on disk",
                            file.filename
                        ));
                    }
                }
                println!(
                    "[install] {label}: {} files verified on disk",
                    result.installed.len()
                );
            }

            passed += 1;
        }

        println!(
            "matrix: {passed} passed, {skipped} skipped, {} failed",
            failures.len()
        );
        assert!(failures.is_empty(), "matrix failures: {failures:#?}");
    }
}
