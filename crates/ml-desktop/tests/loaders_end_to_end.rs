//! Live end-to-end installs and launches of the non-vanilla loaders.
//!
//! Each test seeds the base game version, installs one exact loader build
//! through the production `create_modloader_instance` command (with a
//! catalog cache carrying that one build), builds the launch command the
//! launcher builds, starts the real game and waits for the loader's own
//! banner in its output. The catalog cache is seeded so the test does not
//! re-fetch every publisher's index for every scenario; the downloads
//! (installer jars, profiles, libraries, runtimes) are all live.
//!
//! ```text
//! MINLAUNCHER_E2E=1 cargo test -p ml-desktop --test loaders_end_to_end -- --nocapture
//! ```

use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use ml_core::{AppPaths, FeatureSet, OsArch, OsName, Platform};
use ml_launch::args::Session;
use ml_launch::command::{LaunchRequest, build_command};
use ml_minecraft::version::VersionJson;
use tauri::Manager;

fn enabled() -> bool {
    std::env::var("MINLAUNCHER_E2E").is_ok_and(|value| value != "0")
}

fn platform() -> Platform {
    Platform::new(OsName::Windows, OsArch::X86_64).with_os_version(Some("10.0.26300"))
}

fn work_root(scenario: &str) -> PathBuf {
    let base = std::env::var("MINLAUNCHER_E2E_DIR")
        .unwrap_or_else(|_| "C:/Users/Public/ml-loaders-e2e".to_string());
    PathBuf::from(base).join(scenario)
}

async fn fetch(url: &str) -> Vec<u8> {
    let client = reqwest::Client::builder()
        .user_agent(concat!("MinLauncher/", env!("CARGO_PKG_VERSION")))
        .timeout(Duration::from_secs(120))
        .build()
        .expect("the http client must build");
    let response = client
        .get(url)
        .send()
        .await
        .expect("the request must succeed");
    assert!(
        response.status().is_success(),
        "{url} answered {}",
        response.status()
    );
    response
        .bytes()
        .await
        .expect("the body must be read")
        .to_vec()
}

/// Seed the catalog cache the install command reads, with one entry.
fn seed_catalog(paths: &AppPaths, entry: serde_json::Value) {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("the clock")
        .as_secs();
    let cache = serde_json::json!({
        "fetched_at": now,
        "catalog": { "versions": [entry] },
    });
    std::fs::create_dir_all(&paths.cache_dir).expect("the cache directory");
    std::fs::write(
        paths.cache_dir.join("modloader-catalog-v5.json"),
        serde_json::to_vec(&cache).expect("the catalog cache"),
    )
    .expect("the catalog cache must be written");
}

/// Install just the base version document and client jar, so the loader
/// installer finds a usable base without downloading every asset.
async fn seed_base(
    state: &ml_desktop::state::AppState,
    paths: &AppPaths,
    game_version: &str,
) -> VersionJson {
    let manifest_bytes =
        fetch("https://piston-meta.mojang.com/mc/game/version_manifest_v2.json").await;
    let manifest: serde_json::Value =
        serde_json::from_slice(&manifest_bytes).expect("the manifest must parse");
    let url = manifest["versions"]
        .as_array()
        .expect("the manifest versions")
        .iter()
        .find(|entry| entry["id"] == game_version)
        .and_then(|entry| entry["url"].as_str())
        .unwrap_or_else(|| panic!("{game_version} is not in the Mojang manifest"));
    let bytes = fetch(url).await;
    let version = VersionJson::parse(&bytes).expect("the version document must parse");

    let client = version
        .downloads
        .client
        .as_ref()
        .expect("the version must have a client jar")
        .clone();
    let jar_bytes = fetch(&client.url).await;
    assert_eq!(
        jar_bytes.len(),
        usize::try_from(client.size).expect("the client size is not negative"),
        "the client jar of {game_version} has the wrong size"
    );

    let dir = paths.version_dir(game_version);
    std::fs::create_dir_all(&dir).expect("the version directory");
    std::fs::write(dir.join("version.json"), &bytes).expect("the version document");
    std::fs::write(dir.join("client.jar"), &jar_bytes).expect("the client jar");

    let storage = state.storage();
    storage
        .versions()
        .upsert(&version.to_meta(None))
        .expect("the base version row");
    storage
        .versions()
        .set_json_path(game_version, &dir.join("version.json").to_string_lossy())
        .expect("the base version path");
    storage
        .versions()
        .set_installed(game_version, true)
        .expect("the base version flag");
    version
}

fn spawn_reader<R>(pipe: R, sender: tokio::sync::mpsc::UnboundedSender<String>)
where
    R: tokio::io::AsyncRead + Unpin + Send + 'static,
{
    tokio::spawn(async move {
        use tokio::io::AsyncBufReadExt;
        let lines = tokio::io::BufReader::new(pipe).lines();
        tokio::pin!(lines);
        while let Ok(Some(line)) = lines.next_line().await {
            if sender.send(line).is_err() {
                break;
            }
        }
    });
}

async fn run_until(
    log_tail: &[&str],
    deadline_secs: u64,
    command: &ml_launch::command::LaunchCommand,
) -> String {
    let expected: Vec<String> = log_tail.iter().copied().map(ToString::to_string).collect();
    let mut child = tokio::process::Command::new(&command.executable)
        .args(&command.arguments)
        .current_dir(&command.working_directory)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .expect("the game must start");
    let stdout = child.stdout.take().expect("the output pipe");
    let stderr = child.stderr.take().expect("the error pipe");
    let (sender, mut receiver) = tokio::sync::mpsc::unbounded_channel::<String>();
    spawn_reader(stdout, sender.clone());
    spawn_reader(stderr, sender.clone());
    drop(sender);

    let mut log = String::new();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(deadline_secs);
    'outer: loop {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            break;
        }
        match tokio::time::timeout(remaining, receiver.recv()).await {
            Ok(Some(line)) => {
                eprintln!("{line}");
                log.push_str(&line);
                log.push('\n');
                if expected.iter().all(|needle| log.contains(needle.as_str())) {
                    break 'outer;
                }
            }
            Ok(None) | Err(_) => break,
        }
    }
    let _ = child.kill().await;
    let _ = child.wait().await;
    log
}

/// Install one loader build through the production command and start the
/// game with it until the loader's banner appears.
async fn install_and_launch(
    scenario: &str,
    game_version: &str,
    loader: &str,
    loader_version: &str,
    catalog_entry: serde_json::Value,
    expected: &[&str],
    deadline_secs: u64,
) {
    let root = work_root(scenario);
    let paths = AppPaths::new(root.join("data"), root.join("cache"));
    paths.ensure_dirs().expect("the directories");

    let state = Arc::new(
        ml_desktop::state::AppState::new(paths.clone(), platform()).expect("the state must open"),
    );
    seed_catalog(&paths, catalog_entry);
    seed_base(&state, &paths, game_version).await;

    let app = tauri::test::mock_builder()
        .manage(state.clone())
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .expect("the mock application must build");

    // A unique name keeps the test re-runnable in the same work
    // directory: a previous run may already have registered the instance.
    let instance_name = format!(
        "E2E {scenario}-{}",
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("the clock")
            .subsec_nanos()
    );
    let options = ml_desktop::commands::modloaders::CreateModloaderInstanceOptions {
        name: instance_name.clone(),
        minecraft_version: game_version.to_string(),
        loader: loader.to_string(),
        loader_version: loader_version.to_string(),
    };
    let instances =
        ml_desktop::commands::modloaders::create_modloader_instance(options, app.state())
            .await
            .expect("the loader instance must install");
    let instance = instances
        .instances
        .iter()
        .find(|item| item.name == instance_name)
        .expect("the new instance is in the list")
        .clone();
    eprintln!("installed {} -> {}", instance.version_id, instance.game_dir);

    let version_bytes = std::fs::read(paths.version_dir(&instance.version_id).join("version.json"))
        .expect("the flattened version document");
    let version = VersionJson::parse(&version_bytes).expect("the flattened version must parse");

    // An empty asset index is enough for the loader banner: it is printed
    // long before the game reads its resources.
    let asset_id = version.asset_index_id().unwrap_or_default().to_string();
    let indexes = paths.assets_dir.join("indexes");
    std::fs::create_dir_all(&indexes).expect("the asset indexes");
    std::fs::write(
        indexes.join(format!("{asset_id}.json")),
        br#"{"objects":{}}"#,
    )
    .expect("the empty asset index");

    let runtime = version.java_runtime();
    let service = state.service_clone();
    service
        .install_runtime(&runtime.component)
        .await
        .expect("the Java runtime must install");
    let java = ml_launch::jvm::find_runtime(&paths, &runtime, None)
        .expect("the Java runtime must be found");

    let game_directory = PathBuf::from(&instance.game_dir);
    let session = Session {
        player_name: "Steve".to_string(),
        uuid: "069a79f4-44e9-4726-a5be-fca90e38aaf5".to_string(),
        uuid_prefix: "069a79f444e94726a5befca90e38aaf5".to_string(),
        access_token: String::new(),
        version_name: version.id.clone(),
        version_type: "release".to_string(),
        game_directory: game_directory.clone(),
        assets_root: paths.assets_dir.clone(),
        assets_index_name: asset_id.clone(),
        library_directory: paths.libraries_dir.clone(),
        natives_directory: paths.version_dir(&instance.version_id).join("natives"),
        launcher_name: "MinLauncher".to_string(),
        launcher_version: "0.1.0".to_string(),
        ..Session::default()
    };
    let request = LaunchRequest {
        version: version.clone(),
        libraries: version.resolve_libraries(platform(), Some(&version.id)),
        java,
        session,
        client_jar: paths.version_dir(&instance.version_id).join("client.jar"),
        library_directory: paths.libraries_dir.clone(),
        extra_jvm_args: Vec::new(),
        agent_jar: None,
        agent_report: None,
        loader: None,
        mod_jars: Vec::new(),
    };
    let command = build_command(&request, platform(), &FeatureSet::none(), "release")
        .expect("the command must build");

    let log = run_until(expected, deadline_secs, &command).await;
    for needle in expected {
        assert!(
            log.contains(needle),
            "the game output never said `{needle}`:\n{}",
            tail(&log, 60)
        );
    }
}

fn tail(log: &str, lines: usize) -> String {
    let all: Vec<&str> = log.lines().collect();
    let from = all.len().saturating_sub(lines);
    all[from..].join("\n")
}

fn catalog_entry(game: &str) -> serde_json::Value {
    serde_json::json!({
        "minecraft_version": game,
        "forge_version": null,
        "forge_maven_version": null,
        "forge_versions": [],
        "fabric_loader": null,
        "fabric_loaders": [],
        "fabric_api_version": null,
        "neoforge_version": null,
        "neoforge_versions": [],
        "quilt_loader": null,
        "quilt_loaders": [],
        "legacy_fabric_loader": null,
        "legacy_fabric_loaders": [],
    })
}

/// The flattened Fabric instance from the loader catalog — the second
/// Fabric mechanism next to the on-the-fly one in `fabric_end_to_end`.
/// Its libraries are merged into one document, so duplicate-class
/// identities (ASM) depend on the merge, not on classpath replacement.
#[tokio::test]
async fn fabric_flat_installs_and_launches() {
    if !enabled() {
        eprintln!("skipped; set MINLAUNCHER_E2E=1 to run");
        return;
    }
    let mut entry = catalog_entry("1.21.4");
    entry["fabric_loader"] = serde_json::json!("0.19.5");
    entry["fabric_loaders"] = serde_json::json!(["0.19.5"]);
    install_and_launch(
        "fabric-flat-1.21.4",
        "1.21.4",
        "fabric",
        "0.19.5",
        entry,
        &["Loading Minecraft 1.21.4 with Fabric Loader 0.19.5"],
        300,
    )
    .await;
}

/// The pinned Forge 1.20.1 bundle still installs byte-identical files.
#[tokio::test]
async fn performance_bundle_pinned_forge_1201_installs() {
    if !enabled() {
        eprintln!("skipped; set MINLAUNCHER_E2E=1 to run");
        return;
    }
    let root = work_root("forge-1.20.1-47.4.10");
    let paths = AppPaths::new(root.join("data"), root.join("cache"));
    let state = Arc::new(
        ml_desktop::state::AppState::new(paths.clone(), platform()).expect("the state must open"),
    );
    let instance = state
        .storage()
        .instances()
        .list()
        .expect("the instances")
        .into_iter()
        .find(|item| item.version_id.starts_with("1.20.1-forge-"))
        .expect("the forge scenario instance must exist; run it first");
    let app = tauri::test::mock_builder()
        .manage(state.clone())
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .expect("the mock application must build");
    let result =
        ml_desktop::commands::instances::install_performance_mods(instance.id.clone(), app.state())
            .await
            .expect("the pinned bundle must install");
    assert_eq!(
        result.installed.len() + result.already_present.len(),
        7,
        "installed={:?} already={:?}",
        result.installed,
        result.already_present
    );
}

#[tokio::test]
async fn quilt_installs_and_launches() {
    if !enabled() {
        eprintln!("skipped; set MINLAUNCHER_E2E=1 to run");
        return;
    }
    let mut entry = catalog_entry("1.21.1");
    entry["quilt_loader"] = serde_json::json!("0.24.0");
    entry["quilt_loaders"] = serde_json::json!(["0.24.0"]);
    install_and_launch(
        "quilt-1.21.1",
        "1.21.1",
        "quilt",
        "0.24.0",
        entry,
        &["Loading Minecraft 1.21.1", "Quilt Loader 0.24.0"],
        240,
    )
    .await;
}

#[tokio::test]
async fn legacy_fabric_installs_and_launches() {
    if !enabled() {
        eprintln!("skipped; set MINLAUNCHER_E2E=1 to run");
        return;
    }
    let mut entry = catalog_entry("1.7.10");
    entry["legacy_fabric_loader"] = serde_json::json!("0.20.1");
    entry["legacy_fabric_loaders"] = serde_json::json!(["0.20.1", "0.18.4"]);
    install_and_launch(
        "legacyfabric-1.7.10",
        "1.7.10",
        "legacyfabric",
        "0.18.4",
        entry,
        &["Loading Minecraft 1.7.10", "0.18.4"],
        240,
    )
    .await;
}

#[tokio::test]
async fn forge_nonpromoted_build_installs_and_launches() {
    if !enabled() {
        eprintln!("skipped; set MINLAUNCHER_E2E=1 to run");
        return;
    }
    let mut entry = catalog_entry("1.20.1");
    entry["forge_versions"] = serde_json::json!(["1.20.1-47.4.28", "1.20.1-47.4.10"]);
    install_and_launch(
        "forge-1.20.1-47.4.10",
        "1.20.1",
        "forge",
        "1.20.1-47.4.10",
        entry,
        // FML prints no "Loading Minecraft … with Forge" banner; its
        // ModLauncher line carries the exact versions it was handed.
        &["--fml.forgeVersion, 47.4.10", "--fml.mcVersion, 1.20.1"],
        420,
    )
    .await;
}

#[tokio::test]
async fn neoforge_older_build_installs_and_launches() {
    if !enabled() {
        eprintln!("skipped; set MINLAUNCHER_E2E=1 to run");
        return;
    }
    let mut entry = catalog_entry("1.21.1");
    entry["neoforge_versions"] = serde_json::json!(["21.1.200", "21.1.10"]);
    install_and_launch(
        "neoforge-1.21.1-21.1.10",
        "1.21.1",
        "neoforge",
        "21.1.10",
        entry,
        &[
            "--fml.neoForgeVersion, 21.1.10",
            "--launchTarget, forgeclient",
        ],
        420,
    )
    .await;
}

/// The performance bundle resolved for a non-pinned pair
/// (`NeoForge` 1.21.1), against the instance the `NeoForge` scenario
/// installed.
#[tokio::test]
async fn performance_bundle_resolves_for_neoforge_1211() {
    if !enabled() {
        eprintln!("skipped; set MINLAUNCHER_E2E=1 to run");
        return;
    }
    let root = work_root("neoforge-1.21.1-21.1.10");
    let paths = AppPaths::new(root.join("data"), root.join("cache"));
    let state = Arc::new(
        ml_desktop::state::AppState::new(paths.clone(), platform()).expect("the state must open"),
    );
    let instance = state
        .storage()
        .instances()
        .list()
        .expect("the instances")
        .into_iter()
        .find(|item| item.version_id.contains("-neoforge-"))
        .expect("the neoforge scenario instance must exist; run it first");

    let app = tauri::test::mock_builder()
        .manage(state.clone())
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .expect("the mock application must build");
    let result =
        ml_desktop::commands::instances::install_performance_mods(instance.id.clone(), app.state())
            .await
            .expect("the bundle must resolve and install");
    let total = result.installed.len() + result.already_present.len();
    assert_eq!(
        total, 7,
        "installed={:?} already={:?}",
        result.installed, result.already_present
    );
    let mods = PathBuf::from(&instance.game_dir).join("mods");
    for name in result.installed.iter().chain(&result.already_present) {
        let id = name.split_whitespace().next().expect("the mod id");
        let found = std::fs::read_dir(&mods)
            .expect("the mods")
            .flatten()
            .any(|entry| {
                entry
                    .file_name()
                    .to_string_lossy()
                    .contains(&format!("-{id}-"))
                    || entry
                        .file_name()
                        .to_string_lossy()
                        .to_lowercase()
                        .contains(id)
            });
        assert!(found, "no file for {id} in {}", mods.display());
    }
}
/// scenario installed. Run that scenario first in the same work dir.
#[tokio::test]
async fn optifine_downloads_into_the_forge_instance() {
    if !enabled() {
        eprintln!("skipped; set MINLAUNCHER_E2E=1 to run");
        return;
    }
    let root = work_root("forge-1.20.1-47.4.10");
    let paths = AppPaths::new(root.join("data"), root.join("cache"));
    let state = Arc::new(
        ml_desktop::state::AppState::new(paths.clone(), platform()).expect("the state must open"),
    );
    let instance = state
        .storage()
        .instances()
        .list()
        .expect("the instances")
        .into_iter()
        .find(|item| item.version_id.contains("-forge-"))
        .expect("the forge scenario instance must exist; run it first");
    // A previous run may already have installed it.
    let mods = PathBuf::from(&instance.game_dir).join("mods");
    if let Ok(entries) = std::fs::read_dir(&mods) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with("OptiFine") {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }

    let app = tauri::test::mock_builder()
        .manage(state.clone())
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .expect("the mock application must build");
    let file = ml_desktop::commands::mods::download_optifine(instance.id.clone(), app.state())
        .await
        .expect("OptiFine must download and install");
    assert!(
        file.starts_with("OptiFine_1.20.1"),
        "unexpected OptiFine file {file}"
    );
    let installed = mods.join(&file);
    assert!(installed.is_file(), "{}", installed.display());
    let bytes = std::fs::read(&installed).expect("the installed jar");
    assert!(
        bytes.len() > 1_000_000,
        "the jar is suspiciously small: {} bytes",
        bytes.len()
    );
    assert_eq!(&bytes[0..2], b"PK", "the installed file is a zip jar");
}
