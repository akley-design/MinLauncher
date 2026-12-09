//! Installing a Modrinth version into an instance: plan resolution,
//! optional dependencies and the staged download.

use std::collections::{BTreeMap, HashSet};
use std::io::{Read, Write};
use std::path::Path;

use sha2::{Digest, Sha256, Sha512};

use tauri::State;

use super::http::{
    http_client, network_error, parse_game_profile, storage_error, validate_compatibility,
    validate_id, validate_modrinth_file,
};
use super::{API, MAX_FILE_SIZE, MAX_OPTIONAL_DEPENDENCIES, MAX_PARALLEL_DOWNLOADS};
use super::{
    ApiVersion, ModrinthDependency, ModrinthFile, ModrinthInstallPlan, ModrinthInstallPlanFile,
    ModrinthInstallResult, ModrinthOptionalDependency, ModrinthVersion, ProjectType,
    ResolvedInstallPlan,
};
use crate::error::{ErrorCode, IpcError, IpcResult};
use crate::state::SharedState;

/// Resolve a version, optionally with its required dependencies, without downloading files.
#[tauri::command]
pub async fn preview_modrinth_install(
    instance_id: String,
    project_type: ProjectType,
    version_id: String,
    loader: Option<String>,
    selected_optional_dependencies: Option<Vec<String>>,
    include_dependencies: bool,
    state: State<'_, SharedState>,
) -> IpcResult<ModrinthInstallPlan> {
    validate_id(&version_id)?;
    let selected_optional_dependencies = parse_optional_selection(selected_optional_dependencies)?;
    let instance = state
        .storage()
        .instances()
        .get(&instance_id)?
        .ok_or_else(|| IpcError::not_found("the selected instance no longer exists"))?;
    let private_dir = state.paths().instance_dir(&instance.id);
    if Path::new(&instance.game_dir) != private_dir || !is_plain_directory(&private_dir) {
        return Err(IpcError::invalid(
            "the private instance folder is missing or outside MinLauncher's managed data",
        ));
    }
    let (minecraft_version, instance_loader) = parse_game_profile(&instance.version_id);
    let compatibility_loader = match project_type {
        ProjectType::Mod => Some(instance_loader.as_str()),
        ProjectType::Resourcepack => Some("minecraft"),
        ProjectType::Shader => loader.as_deref(),
    };
    validate_compatibility(project_type, compatibility_loader)?;
    if matches!(project_type, ProjectType::Mod) && instance_loader == "vanilla" {
        return Err(IpcError::invalid(
            "install Fabric, Forge or NeoForge in this instance before adding mods",
        ));
    }
    let old_mods = state.storage().instances().list_mods(&instance.id)?;
    let client = http_client()?;
    let plan = resolve_install_plan(
        &client,
        API,
        &version_id,
        &minecraft_version,
        compatibility_loader,
        project_type,
        selected_optional_dependencies.as_ref(),
        &old_mods,
        &private_dir,
        include_dependencies,
    )
    .await?;
    if matches!(project_type, ProjectType::Mod) {
        tracked_update_files(&client, &old_mods, &plan.files, &private_dir).await?;
    }
    preview_from_plan(&plan, &version_id)
}

/// Install the exact selected preview, with its dependencies when the player asked for them.
#[tauri::command]
#[allow(clippy::too_many_arguments, clippy::too_many_lines)] // One staged transaction; the UI sends one choice per value.
pub async fn install_modrinth_version(
    instance_id: String,
    project_type: ProjectType,
    version_id: String,
    expected_plan_fingerprint: String,
    loader: Option<String>,
    selected_optional_dependencies: Option<Vec<String>>,
    include_dependencies: bool,
    state: State<'_, SharedState>,
) -> IpcResult<ModrinthInstallResult> {
    let _activity = state.begin_activity()?;
    if state.running().is_some() {
        return Err(IpcError::invalid(
            "close Minecraft before installing mods or packs",
        ));
    }
    validate_id(&version_id)?;
    let instance = state
        .storage()
        .instances()
        .get(&instance_id)?
        .ok_or_else(|| IpcError::not_found("the selected instance no longer exists"))?;
    let private_dir = state.paths().instance_dir(&instance.id);
    if Path::new(&instance.game_dir) != private_dir {
        return Err(IpcError::invalid(
            "the instance path is outside MinLauncher's private data",
        ));
    }
    if !is_plain_directory(&private_dir) {
        return Err(IpcError::invalid(
            "the private instance folder is missing or is a symbolic link",
        ));
    }
    let (minecraft_version, instance_loader) = parse_game_profile(&instance.version_id);
    let old_mods = state
        .storage()
        .instances()
        .list_mods(&instance.id)
        .map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Storage,
                "cannot read the installed mod list",
                error.to_string(),
            )
        })?;
    let compatibility_loader = match project_type {
        ProjectType::Mod => Some(instance_loader.as_str()),
        ProjectType::Resourcepack => Some("minecraft"),
        ProjectType::Shader => loader.as_deref(),
    };
    validate_compatibility(project_type, compatibility_loader)?;
    if matches!(project_type, ProjectType::Mod) && instance_loader == "vanilla" {
        return Err(IpcError::invalid(
            "install Fabric, Forge or NeoForge in this instance before adding mods",
        ));
    }

    if expected_plan_fingerprint.len() != 64
        || !expected_plan_fingerprint
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit())
    {
        return Err(IpcError::invalid("install preview fingerprint is invalid"));
    }
    let selected_optional_dependencies = parse_optional_selection(selected_optional_dependencies)?;
    let client = http_client()?;
    let plan = resolve_install_plan(
        &client,
        API,
        &version_id,
        &minecraft_version,
        compatibility_loader,
        project_type,
        selected_optional_dependencies.as_ref(),
        &old_mods,
        &private_dir,
        include_dependencies,
    )
    .await?;
    let preview = preview_from_plan(&plan, &version_id)?;
    if preview.fingerprint != expected_plan_fingerprint {
        return Err(IpcError::invalid(
            "Modrinth dependencies changed; review the refreshed install preview",
        ));
    }

    let old_files = if matches!(project_type, ProjectType::Mod) {
        tracked_update_files(&client, &old_mods, &plan.files, &private_dir).await?
    } else {
        BTreeMap::new()
    };

    let destination = private_dir.join(project_type.directory());
    if destination.exists() && !is_plain_directory(&destination) {
        return Err(IpcError::invalid(
            "the destination folder is a symbolic link or not a directory",
        ));
    }
    let snapshot = if matches!(project_type, ProjectType::Mod) {
        Some(crate::commands::snapshots::create_instance_snapshot(
            &instance.id,
            &private_dir,
            old_mods.clone(),
        )?)
    } else {
        None
    };
    std::fs::create_dir_all(&destination)
        .map_err(|error| storage_error("cannot prepare the instance folder", error))?;
    let stage_root = private_dir.join(".minlauncher-staging");
    if stage_root.exists() && !is_plain_directory(&stage_root) {
        return Err(IpcError::invalid(
            "the temporary install folder is a symbolic link or not a directory",
        ));
    }
    std::fs::create_dir_all(&stage_root)
        .map_err(|error| storage_error("cannot prepare a temporary install folder", error))?;
    let staging = stage_root.join(uuid::Uuid::new_v4().to_string());
    std::fs::create_dir(&staging)
        .map_err(|error| storage_error("cannot create a temporary install folder", error))?;
    let mut installed = Vec::new();
    let mut already_installed = Vec::new();
    let old_files_directory = staging.join(".old-files");
    let mut backed_up = Vec::<String>::new();
    let mut committed = Vec::<String>::new();
    let install_result = async {
        let mut downloads = Vec::with_capacity(plan.files.len());
        for (filename, (version, file)) in &plan.files {
            let target = destination.join(filename);
            match std::fs::symlink_metadata(&target) {
                Ok(metadata) if !metadata.file_type().is_file() => {
                    return Err(IpcError::invalid(format!(
                        "{} exists but is not a regular file",
                        target.file_name().unwrap_or_default().to_string_lossy()
                    )));
                }
                Ok(_) => {
                    let managed_old = old_files.get(filename).is_some_and(|(project_id, _)| project_id == &version.project_id);
                    let existing_hash = hash_sha512_file(&target)?;
                    if managed_old {
                        let (_, expected_old_hash) = &old_files[filename];
                        if existing_hash != *expected_old_hash {
                            return Err(IpcError::invalid(format!("installed file {filename} no longer matches the recorded Modrinth version; update stopped without replacing it")));
                        }
                    } else if old_files.contains_key(filename) {
                        return Err(IpcError::invalid(format!("tracked previous mod file {filename} conflicts with another project")));
                    } else if existing_hash == file.hashes["sha512"] {
                        already_installed.push(format!("{} {}", version.name, version.version_number));
                        continue;
                    } else {
                        return Err(IpcError::invalid(format!("a different or untracked file already uses {filename}")));
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(storage_error("cannot inspect an installed file", error)),
            }
            downloads.push((
                format!("{} {}", version.name, version.version_number),
                file.clone(),
            ));
        }
        // Four files in flight: a mod with a dozen dependencies used to pay one round trip per
        // file, one after another. The commit below still runs only after every file is verified.
        let mut pending = downloads.into_iter();
        let mut joins = tokio::task::JoinSet::new();
        let mut completed = Vec::new();
        for _ in 0..MAX_PARALLEL_DOWNLOADS {
            spawn_download(&mut joins, pending.next(), &client, &staging);
        }
        while let Some(result) = joins.join_next().await {
            match result {
                Ok(Ok(label)) => completed.push(label),
                Ok(Err(error)) => return Err(error),
                Err(error) => {
                    return Err(IpcError::with_detail(
                        ErrorCode::Internal,
                        "a Modrinth download task failed",
                        error.to_string(),
                    ))
                }
            }
            spawn_download(&mut joins, pending.next(), &client, &staging);
        }
        completed.sort();
        installed = completed;
        std::fs::create_dir(&old_files_directory)
            .map_err(|error| storage_error("cannot prepare previous mod files", error))?;
        for (filename, (_project_id, expected_hash)) in &old_files {
            let target = destination.join(filename);
            match std::fs::symlink_metadata(&target) {
                Ok(metadata) if !metadata.file_type().is_file() => return Err(IpcError::invalid(format!("previous mod file {filename} is not a regular file"))),
                Ok(_) => {
                    if hash_sha512_file(&target)? != *expected_hash {
                        return Err(IpcError::invalid(format!("previous mod file {filename} changed during update")));
                    }
                    std::fs::rename(&target, old_files_directory.join(filename))
                        .map_err(|error| storage_error("cannot preserve the previous mod version", error))?;
                    backed_up.push(filename.clone());
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(storage_error("cannot inspect a previous mod file", error)),
            }
        }
        for (filename, (_version, _file)) in &plan.files {
            let staged = staging.join(filename);
            if !staged.exists() { continue; }
            let target = destination.join(filename);
            if std::fs::symlink_metadata(&target).is_ok() {
                return Err(IpcError::invalid(format!("{filename} appeared during installation")));
            }
            std::fs::rename(&staged, &target)
                .map_err(|error| storage_error("cannot finalize the verified install", error))?;
            committed.push(filename.clone());
        }
        if matches!(project_type, ProjectType::Mod) {
            let mut next_mods = old_mods.clone();
            for (version, file) in plan.files.values() {
                let entry = ml_storage::InstanceMod {
                    instance_id: instance.id.clone(),
                    mod_id: version.project_id.clone(),
                    version: Some(version.version_number.clone()),
                    enabled: true,
                    source: Some(format!("modrinth:{}:{}", version.id, file.hashes["sha512"])),
                };
                if let Some(existing) = next_mods.iter_mut().find(|existing| existing.mod_id == version.project_id) {
                    *existing = entry;
                } else {
                    next_mods.push(entry);
                }
            }
            state.storage().instances().replace_mods(&instance.id, &next_mods)
                .map_err(|error| IpcError::with_detail(ErrorCode::Storage, "cannot save the updated Modrinth mod list", error.to_string()))?;
        }
        Ok(())
    }.await;
    if let Err(error) = install_result {
        let mut rollback_failures = Vec::new();
        for filename in committed.iter().rev() {
            if let Err(rollback_error) = std::fs::remove_file(destination.join(filename))
                && rollback_error.kind() != std::io::ErrorKind::NotFound
            {
                rollback_failures.push(format!(
                    "remove {}: {rollback_error}",
                    destination.join(filename).display()
                ));
            }
        }
        for filename in backed_up.iter().rev() {
            if let Err(rollback_error) = std::fs::rename(
                old_files_directory.join(filename),
                destination.join(filename),
            ) {
                rollback_failures.push(format!(
                    "restore {}: {rollback_error}",
                    destination.join(filename).display()
                ));
            }
        }
        if matches!(project_type, ProjectType::Mod)
            && let Err(rollback_error) = state
                .storage()
                .instances()
                .replace_mods(&instance.id, &old_mods)
        {
            rollback_failures.push(format!("restore mod database: {rollback_error}"));
        }
        if !rollback_failures.is_empty() {
            tracing::error!(
                "Modrinth rollback incomplete; preserved staging data at {}: {}",
                staging.display(),
                rollback_failures.join("; ")
            );
            return Err(IpcError::with_detail(
                ErrorCode::Storage,
                "Modrinth installation failed and automatic rollback was incomplete; staging data was preserved",
                format!(
                    "original error: {}; rollback errors: {}",
                    error.message,
                    rollback_failures.join("; ")
                ),
            ));
        }
        let _ = std::fs::remove_dir_all(&staging);
        let _ = std::fs::remove_dir(&stage_root);
        return Err(error);
    }
    let _ = std::fs::remove_dir_all(&staging);
    let _ = std::fs::remove_dir(&stage_root);
    Ok(ModrinthInstallResult {
        instance_id: instance.id,
        destination: project_type.directory().to_string(),
        installed,
        already_installed,
        snapshot,
    })
}

pub(super) async fn fetch_version(
    client: &reqwest::Client,
    api_base: &str,
    id: &str,
) -> IpcResult<ModrinthVersion> {
    validate_id(id)?;
    let response = client
        .get(format!("{api_base}/version/{id}"))
        .send()
        .await
        .map_err(|error| network_error("cannot load a Modrinth version", error))?
        .error_for_status()
        .map_err(|error| network_error("Modrinth version is unavailable", error))?;
    let version: ApiVersion = response
        .json()
        .await
        .map_err(|error| network_error("Modrinth returned invalid version metadata", error))?;
    Ok(version.into())
}

pub(super) fn parse_optional_selection(
    values: Option<Vec<String>>,
) -> IpcResult<Option<HashSet<String>>> {
    let Some(values) = values else {
        return Ok(None);
    };
    if values.len() > MAX_OPTIONAL_DEPENDENCIES {
        return Err(IpcError::invalid(
            "too many optional dependencies were selected",
        ));
    }
    let mut selected = HashSet::with_capacity(values.len());
    for id in values {
        validate_id(&id)?;
        if !selected.insert(id) {
            return Err(IpcError::invalid(
                "an optional dependency was selected more than once",
            ));
        }
    }
    Ok(Some(selected))
}

#[allow(clippy::too_many_arguments, clippy::too_many_lines)] // The plan is one transaction; bundling the inputs would hide which values must agree.
pub(super) async fn resolve_install_plan(
    client: &reqwest::Client,
    api_base: &str,
    version_id: &str,
    minecraft_version: &str,
    compatibility_loader: Option<&str>,
    project_type: ProjectType,
    selected_optional_dependencies: Option<&HashSet<String>>,
    old_mods: &[ml_storage::InstanceMod],
    private_dir: &Path,
    include_dependencies: bool,
) -> IpcResult<ResolvedInstallPlan> {
    let mut plan = BTreeMap::new();
    let mut visited = HashSet::new();
    let mut queue = vec![version_id.to_string()];
    let mut optional_dependencies = BTreeMap::new();
    let mut optional_version_ids = HashSet::new();
    let mut required_version_ids = HashSet::new();
    while let Some(id) = queue.pop() {
        if !visited.insert(id.clone()) {
            continue;
        }
        let version = fetch_version(client, api_base, &id).await?;
        let is_root = version.id == version_id;
        let matches_game = version
            .game_versions
            .iter()
            .any(|version| version == minecraft_version);
        let matches_loader =
            compatibility_loader.is_none_or(|loader| version.loaders.iter().any(|v| v == loader));
        // The project the player picked must be a stable release. A required dependency may be a
        // pre-release when its publisher ships nothing stable for this game and loader.
        if !matches_game || !matches_loader || (is_root && version.version_type != "release") {
            return Err(IpcError::invalid(format!(
                "Modrinth version {} is incompatible with this instance",
                version.version_number
            )));
        }
        let mut available_optional_ids = HashSet::new();
        for (index, dependency) in version.dependencies.iter().enumerate() {
            match dependency.dependency_type.as_str() {
                "required" if include_dependencies => {
                    let project_id = dependency.project_id.as_deref();
                    let dependency_id = if let Some(id) = &dependency.version_id {
                        let pinned = fetch_version(client, api_base, id).await?;
                        if pinned.version_type == "release" {
                            id.clone()
                        } else {
                            // A pinned pre-release is replaced by the newest stable release of
                            // the same project; the pin only stands when nothing stable exists.
                            let project = project_id.unwrap_or(pinned.project_id.as_str());
                            latest_compatible_version(
                                client,
                                api_base,
                                project,
                                minecraft_version,
                                compatibility_loader,
                                true,
                            )
                            .await?
                            .unwrap_or_else(|| id.clone())
                        }
                    } else {
                        let project_id = project_id.ok_or_else(|| {
                            IpcError::invalid(
                                "Modrinth marked a dependency required without identifying it",
                            )
                        })?;
                        let stable = latest_compatible_version(
                            client,
                            api_base,
                            project_id,
                            minecraft_version,
                            compatibility_loader,
                            true,
                        )
                        .await?;
                        match stable {
                            Some(id) => id,
                            // Some publishers ship a required library only as a pre-release.
                            None => latest_compatible_version(
                                client,
                                api_base,
                                project_id,
                                minecraft_version,
                                compatibility_loader,
                                false,
                            )
                            .await?
                            .ok_or_else(|| {
                                IpcError::invalid(format!(
                                    "required dependency {project_id} has no compatible version"
                                ))
                            })?,
                        }
                    };
                    required_version_ids.insert(dependency_id.clone());
                    queue.push(dependency_id);
                }
                "incompatible" => {
                    let conflicts_with_installed =
                        dependency.project_id.as_deref().is_some_and(|project_id| {
                            old_mods
                                .iter()
                                .any(|installed| installed.mod_id == project_id)
                        }) || dependency.file_name.as_deref().is_some_and(|file_name| {
                            ml_core::safe_relative_path(file_name).is_ok_and(|relative| {
                                relative.components().count() == 1
                                    && private_dir
                                        .join(project_type.directory())
                                        .join(relative)
                                        .is_file()
                            })
                        });
                    if conflicts_with_installed {
                        return Err(IpcError::invalid(format!(
                            "{} is incompatible with an item already installed in this instance",
                            version.name
                        )));
                    }
                }
                "optional" if is_root && include_dependencies => {
                    if optional_dependencies.len() >= MAX_OPTIONAL_DEPENDENCIES {
                        return Err(IpcError::invalid(
                            "the selected version lists too many optional dependencies",
                        ));
                    }
                    let (option, candidate) = resolve_optional_dependency(
                        client,
                        api_base,
                        dependency,
                        index,
                        minecraft_version,
                        compatibility_loader,
                        project_type,
                    )
                    .await?;
                    if let Some(candidate) = candidate {
                        available_optional_ids.insert(option.id.clone());
                        if selected_optional_dependencies
                            .is_none_or(|selected| selected.contains(&option.id))
                        {
                            optional_version_ids.insert(candidate.id.clone());
                            queue.push(candidate.id);
                        }
                    }
                    optional_dependencies
                        .entry(option.id.clone())
                        .or_insert(option);
                }
                // Optional dependencies of dependencies are outside this install choice; embedded
                // libraries ship in their parent file. A dependency is also skipped when the
                // player installs the project alone, so an unavailable one cannot block that.
                "required" | "optional" | "embedded" => {}
                _ => {
                    return Err(IpcError::invalid(
                        "Modrinth returned an unknown dependency type",
                    ));
                }
            }
        }
        if is_root
            && include_dependencies
            && selected_optional_dependencies.is_some_and(|selected| {
                selected
                    .iter()
                    .any(|selected_id| !available_optional_ids.contains(selected_id))
            })
        {
            return Err(IpcError::invalid(
                "Modrinth optional dependencies changed; review the install options again",
            ));
        }
        for file in version.files.iter().filter(|file| file.primary).take(1) {
            add_to_plan(&mut plan, &version, file, project_type)?;
        }
        if version.files.iter().all(|file| !file.primary) {
            let file = version.files.first().ok_or_else(|| {
                IpcError::invalid("a required Modrinth version has no downloadable file")
            })?;
            add_to_plan(&mut plan, &version, file, project_type)?;
        }
    }
    optional_version_ids.retain(|id| !required_version_ids.contains(id));
    for option in optional_dependencies.values_mut() {
        option.required = option
            .version_id
            .as_ref()
            .is_some_and(|id| required_version_ids.contains(id));
    }
    Ok(ResolvedInstallPlan {
        files: plan,
        optional_dependencies: optional_dependencies.into_values().collect(),
        optional_version_ids,
    })
}

#[allow(clippy::too_many_lines)] // Resolving one option and its reasons is one decision.
pub(super) async fn resolve_optional_dependency(
    client: &reqwest::Client,
    api_base: &str,
    dependency: &ModrinthDependency,
    index: usize,
    minecraft_version: &str,
    compatibility_loader: Option<&str>,
    project_type: ProjectType,
) -> IpcResult<(ModrinthOptionalDependency, Option<ModrinthVersion>)> {
    let candidate_id = dependency
        .version_id
        .as_deref()
        .or(dependency.project_id.as_deref());
    let id = candidate_id
        .filter(|value| validate_id(value).is_ok())
        .map_or_else(|| format!("unavailable-{index}"), str::to_owned);
    let fallback_name = dependency
        .file_name
        .clone()
        .or_else(|| dependency.project_id.clone())
        .unwrap_or_else(|| "Дополнение".into());
    let unavailable =
        |name: String, version_id: Option<String>, version_number: Option<String>, reason: &str| {
            ModrinthOptionalDependency {
                id: id.clone(),
                project_name: name,
                version_id,
                version_number,
                available: false,
                required: false,
                unavailable_reason: Some(reason.into()),
            }
        };

    if candidate_id.is_none_or(|value| validate_id(value).is_err()) {
        return Ok((
            unavailable(
                fallback_name,
                None,
                None,
                "В каталоге нет корректного идентификатора версии или проекта.",
            ),
            None,
        ));
    }
    let version_id = if let Some(version_id) = &dependency.version_id {
        Some(version_id.clone())
    } else if let Some(project_id) = &dependency.project_id {
        latest_compatible_version(
            client,
            api_base,
            project_id,
            minecraft_version,
            compatibility_loader,
            true,
        )
        .await?
    } else {
        None
    };
    let Some(version_id) = version_id else {
        return Ok((
            unavailable(
                fallback_name,
                None,
                None,
                "Для этой версии Minecraft и загрузчика нет стабильной версии.",
            ),
            None,
        ));
    };
    let version = fetch_version(client, api_base, &version_id).await?;
    let reason = if version.version_type != "release" {
        Some("Доступна только предварительная версия.".to_string())
    } else if !version
        .game_versions
        .iter()
        .any(|value| value == minecraft_version)
        || compatibility_loader
            .is_some_and(|loader| !version.loaders.iter().any(|value| value == loader))
    {
        Some("Версия несовместима с выбранной игрой или загрузчиком.".to_string())
    } else if validate_id(&version.project_id).is_err() {
        Some("Каталог вернул некорректный идентификатор проекта.".to_string())
    } else if let Some(file) = version
        .files
        .iter()
        .find(|file| file.primary)
        .or_else(|| version.files.first())
    {
        validate_modrinth_file(file, project_type)
            .err()
            .map(|_| "У версии нет проверяемого файла для установки.".to_string())
    } else {
        Some("У версии нет файла для установки.".to_string())
    };
    if let Some(reason) = reason {
        return Ok((
            unavailable(
                version.name,
                Some(version.id),
                Some(version.version_number),
                &reason,
            ),
            None,
        ));
    }
    Ok((
        ModrinthOptionalDependency {
            id,
            project_name: version.name.clone(),
            version_id: Some(version.id.clone()),
            version_number: Some(version.version_number.clone()),
            available: true,
            required: false,
            unavailable_reason: None,
        },
        Some(version),
    ))
}

pub(super) fn preview_from_plan(
    plan: &ResolvedInstallPlan,
    root_version_id: &str,
) -> IpcResult<ModrinthInstallPlan> {
    if !plan
        .files
        .values()
        .any(|(version, _)| version.id == root_version_id)
    {
        return Err(IpcError::invalid(
            "Modrinth install plan does not include the selected version",
        ));
    }
    let mut total_bytes = 0_u64;
    let mut files = Vec::with_capacity(plan.files.len());
    for (filename, (version, file)) in &plan.files {
        total_bytes = total_bytes
            .checked_add(file.size)
            .ok_or_else(|| IpcError::invalid("total Modrinth download size is too large"))?;
        let sha512 = file
            .hashes
            .get("sha512")
            .ok_or_else(|| IpcError::invalid("Modrinth file has no SHA-512 hash"))?
            .clone();
        let optional_dependency = plan.optional_version_ids.contains(&version.id);
        files.push(ModrinthInstallPlanFile {
            project_name: version.name.clone(),
            version_id: version.id.clone(),
            version_number: version.version_number.clone(),
            filename: filename.clone(),
            size: file.size,
            sha512,
            required_dependency: version.id != root_version_id && !optional_dependency,
            optional_dependency,
            prerelease: version.version_type != "release",
        });
    }
    let fingerprint_material = serde_json::to_vec(&(total_bytes, &files)).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Internal,
            "cannot encode the Modrinth install plan",
            error.to_string(),
        )
    })?;
    let fingerprint = hex::encode(Sha256::digest(fingerprint_material));
    Ok(ModrinthInstallPlan {
        files,
        optional_dependencies: plan.optional_dependencies.clone(),
        total_bytes,
        fingerprint,
    })
}

pub(super) async fn latest_compatible_version(
    client: &reqwest::Client,
    api_base: &str,
    project_id: &str,
    game: &str,
    loader: Option<&str>,
    stable_only: bool,
) -> IpcResult<Option<String>> {
    validate_id(project_id)?;
    let game_versions = serde_json::to_string(&[game]).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Internal,
            "cannot build dependency filters",
            error.to_string(),
        )
    })?;
    let mut request = client
        .get(format!("{api_base}/project/{project_id}/version"))
        .query(&[("game_versions", game_versions.as_str())]);
    if let Some(loader) = loader {
        let loaders = serde_json::to_string(&[loader]).map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Internal,
                "cannot build dependency loader filters",
                error.to_string(),
            )
        })?;
        request = request.query(&[("loaders", loaders.as_str())]);
    }
    let response = request
        .send()
        .await
        .map_err(|error| network_error("cannot resolve a required dependency", error))?
        .error_for_status()
        .map_err(|error| network_error("required dependency has no compatible release", error))?;
    let versions: Vec<ApiVersion> = response
        .json()
        .await
        .map_err(|error| network_error("dependency version data is invalid", error))?;
    Ok(versions
        .into_iter()
        .filter(|version| {
            (!stable_only || version.version_type == "release")
                && version.game_versions.iter().any(|v| v == game)
                && loader.is_none_or(|loader| version.loaders.iter().any(|v| v == loader))
        })
        .max_by(|a, b| a.date_published.cmp(&b.date_published))
        .map(|version| version.id))
}

pub(super) async fn tracked_update_files(
    client: &reqwest::Client,
    installed: &[ml_storage::InstanceMod],
    plan: &BTreeMap<String, (ModrinthVersion, ModrinthFile)>,
    private_dir: &Path,
) -> IpcResult<BTreeMap<String, (String, String)>> {
    let desired: BTreeMap<_, _> = plan
        .values()
        .map(|(version, _)| (version.project_id.as_str(), version.id.as_str()))
        .collect();
    let mut old_files = BTreeMap::new();
    for entry in installed {
        let Some(source) = entry
            .source
            .as_deref()
            .and_then(|value| value.strip_prefix("modrinth:"))
        else {
            continue;
        };
        let Some((old_version_id, recorded_hash)) = source.split_once(':') else {
            continue;
        };
        let Some(new_version_id) = desired.get(entry.mod_id.as_str()) else {
            continue;
        };
        if old_version_id == *new_version_id {
            continue;
        }
        validate_id(old_version_id)?;
        let old_version = fetch_version(client, API, old_version_id).await?;
        if old_version.project_id != entry.mod_id {
            return Err(IpcError::invalid(
                "tracked Modrinth version belongs to another project",
            ));
        }
        let file = old_version
            .files
            .iter()
            .find(|file| file.primary)
            .or_else(|| old_version.files.first())
            .ok_or_else(|| IpcError::invalid("tracked Modrinth version has no file"))?;
        validate_modrinth_file(file, ProjectType::Mod)?;
        if !recorded_hash.eq_ignore_ascii_case(&file.hashes["sha512"]) {
            return Err(IpcError::invalid(
                "recorded Modrinth hash does not match the publisher's version metadata",
            ));
        }
        if let Some((existing_project, _)) = old_files.get(&file.filename)
            && existing_project != &entry.mod_id
        {
            return Err(IpcError::invalid(
                "tracked mod versions collide on one filename",
            ));
        }
        let path = private_dir.join("mods").join(&file.filename);
        match std::fs::symlink_metadata(&path) {
            Ok(metadata) if !metadata.file_type().is_file() => {
                return Err(IpcError::invalid("tracked mod file is not a regular file"));
            }
            Ok(_) if hash_sha512_file(&path)? != file.hashes["sha512"] => {
                return Err(IpcError::invalid(format!(
                    "tracked mod file {} has changed; update stopped",
                    file.filename
                )));
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(storage_error("cannot inspect tracked mod file", error)),
        }
        old_files.insert(
            file.filename.clone(),
            (entry.mod_id.clone(), file.hashes["sha512"].clone()),
        );
    }
    Ok(old_files)
}

pub(super) fn add_to_plan(
    plan: &mut BTreeMap<String, (ModrinthVersion, ModrinthFile)>,
    version: &ModrinthVersion,
    file: &ModrinthFile,
    project_type: ProjectType,
) -> IpcResult<()> {
    validate_id(&version.project_id)?;
    validate_modrinth_file(file, project_type)?;
    if let Some((existing_version, existing_file)) = plan.get(&file.filename) {
        if existing_file.hashes.get("sha512") != file.hashes.get("sha512") {
            return Err(IpcError::invalid(format!(
                "two required projects use the same filename with different contents: {} and {}",
                existing_version.name, version.name
            )));
        }
        return Ok(());
    }
    plan.insert(file.filename.clone(), (version.clone(), file.clone()));
    Ok(())
}

pub(super) fn spawn_download(
    joins: &mut tokio::task::JoinSet<IpcResult<String>>,
    job: Option<(String, ModrinthFile)>,
    client: &reqwest::Client,
    staging: &Path,
) {
    let Some((label, file)) = job else {
        return;
    };
    let client = client.clone();
    let staging = staging.to_path_buf();
    joins.spawn(async move {
        download_staged(&client, &file, &staging)
            .await
            .map(|()| label)
    });
}

/// Download one Modrinth file into the staging folder, verifying its size and SHA-512.
pub(super) async fn download_staged(
    client: &reqwest::Client,
    file: &ModrinthFile,
    staging: &Path,
) -> IpcResult<()> {
    let filename = &file.filename;
    let mut response = client
        .get(&file.url)
        .send()
        .await
        .map_err(|error| network_error("cannot download a Modrinth file", error))?
        .error_for_status()
        .map_err(|error| network_error("Modrinth file download failed", error))?;
    if response
        .content_length()
        .is_some_and(|length| length != file.size)
    {
        return Err(IpcError::invalid(format!(
            "declared size does not match the Modrinth manifest for {filename}"
        )));
    }
    let staged = staging.join(filename);
    let mut output = std::fs::File::create(&staged)
        .map_err(|error| storage_error("cannot stage a Modrinth file", error))?;
    let mut digest = Sha512::new();
    let mut received = 0_u64;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| network_error("cannot read a Modrinth file", error))?
    {
        received = received
            .checked_add(chunk.len() as u64)
            .ok_or_else(|| IpcError::invalid("Modrinth file size overflowed"))?;
        if received > file.size || received > MAX_FILE_SIZE {
            return Err(IpcError::invalid(format!(
                "download exceeded its declared size for {filename}"
            )));
        }
        digest.update(&chunk);
        output
            .write_all(&chunk)
            .map_err(|error| storage_error("cannot write a staged Modrinth file", error))?;
    }
    output
        .sync_all()
        .map_err(|error| storage_error("cannot flush a staged Modrinth file", error))?;
    if received != file.size || hex::encode(digest.finalize()) != file.hashes["sha512"] {
        return Err(IpcError::invalid(format!(
            "size or SHA-512 verification failed for {filename}"
        )));
    }
    Ok(())
}

pub(super) fn is_plain_directory(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|metadata| metadata.file_type().is_dir())
}

pub(super) fn hash_sha512_file(path: &Path) -> IpcResult<String> {
    let mut file = std::fs::File::open(path)
        .map_err(|error| storage_error("cannot read an installed mod", error))?;
    let mut digest = Sha512::new();
    let mut buffer = vec![0_u8; 64 * 1024];
    loop {
        let count = file
            .read(&mut buffer)
            .map_err(|error| storage_error("cannot hash an installed mod", error))?;
        if count == 0 {
            break;
        }
        digest.update(&buffer[..count]);
    }
    Ok(hex::encode(digest.finalize()))
}
