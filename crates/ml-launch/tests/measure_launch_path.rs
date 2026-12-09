//! The launch path, measured against the installation of this machine.
//!
//! The launcher promises four seconds from the click to the process of
//! the game, and the share of the launcher in that time is what this
//! file measures. It runs against the real installation of the machine —
//! real version documents, the real library store, the real
//! native jars — because the numbers of a hand-written fixture say
//! nothing about the numbers of the game.
//!
//! It does not run by itself:
//!
//! ```text
//! cargo test -p ml-launch --test measure_launch_path -- --ignored --nocapture
//! ```
//!
//! It measures every complete installed version. Each attempt uses a
//! temporary game directory and stops only the JVM process it started,
//! so no player saves or settings are touched.

use std::path::PathBuf;
use std::time::Instant;

use ml_core::{AppPaths, FeatureSet, Platform};
use ml_launch::Supervisor;
use ml_launch::args::Session;
use ml_launch::command::LaunchRequest;
use ml_minecraft::version::VersionJson;

/// The request the launcher builds for the version.
fn the_request(
    paths: &AppPaths,
    version_id: &str,
    natives: PathBuf,
    game: PathBuf,
) -> Result<LaunchRequest, String> {
    let bytes = std::fs::read(paths.version_dir(version_id).join("version.json"))
        .map_err(|error| format!("cannot read the version document: {error}"))?;
    let version = VersionJson::parse(&bytes).map_err(|error| error.to_string())?;
    let platform = Platform::current();
    let libraries = version.resolve_libraries(platform, Some(version_id));
    let runtime = version.java_runtime();
    let java = ml_launch::find_runtime(paths, &runtime, None).map_err(|error| error.to_string())?;
    let assets_index_name = version.asset_index_id().unwrap_or_default().to_owned();
    let version_type = version.kind.clone();
    let assets_tree = version
        .asset_index_id()
        .and_then(|index| ml_minecraft::plain_tree_root(paths, index));

    Ok(LaunchRequest {
        version,
        libraries,
        java,
        session: Session {
            player_name: "Steve".into(),
            uuid: "069a79f4-44e9-4726-a5be-fca90e38aaf5".into(),
            uuid_prefix: "069a79f444e94726a5befca90e38aaf5".into(),
            version_name: version_id.into(),
            version_type,
            game_directory: game,
            assets_root: paths.assets_dir.clone(),
            assets_tree,
            assets_index_name,
            library_directory: paths.libraries_dir.clone(),
            natives_directory: natives,
            launcher_name: "MinLauncher".into(),
            launcher_version: ml_core::VERSION.into(),
            ..Session::default()
        },
        client_jar: paths.version_dir(version_id).join("client.jar"),
        library_directory: paths.libraries_dir.clone(),
        extra_jvm_args: Vec::new(),
        agent_jar: None,
        agent_report: None,
        loader: None,
        mod_jars: Vec::new(),
    })
}

fn installed_versions(paths: &AppPaths) -> Vec<String> {
    let mut version_ids = Vec::new();
    for entry in std::fs::read_dir(&paths.versions_dir).expect("the version directory is readable")
    {
        let entry = entry.expect("the version entry is readable");
        if !entry
            .file_type()
            .expect("the version entry type is readable")
            .is_dir()
        {
            continue;
        }
        let version_id = entry.file_name().to_string_lossy().into_owned();
        let version_dir = paths.version_dir(&version_id);
        let client = version_dir.join("client.jar");
        if version_dir.join("version.json").is_file()
            && client.is_file()
            && std::fs::metadata(&client)
                .expect("the client jar metadata is readable")
                .len()
                > 0
        {
            version_ids.push(version_id);
        }
    }
    version_ids.sort_unstable();
    version_ids
}

async fn measure_version(
    paths: &AppPaths,
    platform: Platform,
    version_id: &str,
) -> Result<(serde_json::Value, f64), serde_json::Value> {
    let version_temp = tempfile::tempdir().unwrap();
    let natives = version_temp.path().join("natives");
    let game = version_temp.path().join("game");
    let total_started = Instant::now();

    let request_started = Instant::now();
    let request = the_request(paths, version_id, natives, game).map_err(
        |error| serde_json::json!({"version": version_id, "phase": "request", "error": error}),
    )?;
    let request_elapsed = request_started.elapsed();

    let prepare_started = Instant::now();
    let prepared = ml_launch::prepare(&request, platform, &FeatureSet::none(), "release")
        .map_err(|error| {
            serde_json::json!({"version": version_id, "phase": "prepare", "error": error.to_string()})
        })?;
    let prepare_elapsed = prepare_started.elapsed();
    let native_files = prepared.extraction.files.len();

    let spawn_started = Instant::now();
    let mut process = Supervisor::new(prepared.command).start().map_err(|error| {
        serde_json::json!({"version": version_id, "phase": "spawn", "error": error.to_string()})
    })?;
    let spawn_elapsed = spawn_started.elapsed();
    let total_elapsed = total_started.elapsed();
    let pid = process.id().expect("a spawned game process has a PID");
    let total_ms = total_elapsed.as_secs_f64() * 1000.0;
    let sample = serde_json::json!({
        "version": version_id,
        "request_ms": request_elapsed.as_secs_f64() * 1000.0,
        "prepare_ms": prepare_elapsed.as_secs_f64() * 1000.0,
        "native_files": native_files,
        "spawn_ms": spawn_elapsed.as_secs_f64() * 1000.0,
        "request_to_process_ms": total_ms,
    });

    if let Err(error) = process.stop().await
        && process.is_running()
    {
        return Err(serde_json::json!({
            "version": version_id,
            "pid": pid,
            "phase": "stop",
            "error": error.to_string(),
        }));
    }
    process
        .wait()
        .await
        .expect("the measured game process must be reaped");
    Ok((sample, total_ms))
}

#[tokio::test]
#[ignore = "it measures the installation of this machine"]
async fn the_launch_path_is_measured() {
    let Ok(base_paths) = AppPaths::discover() else {
        eprintln!("the paths of this machine are not known; the measurement is skipped");
        return;
    };
    let settings = std::fs::read(&base_paths.settings_path)
        .expect("the settings of the machine must be readable");
    let config: ml_core::LauncherConfig =
        serde_json::from_slice(&settings).expect("the settings of the machine must parse");
    let configured_root = PathBuf::from(config.install_dir.trim());
    assert!(
        configured_root.is_absolute() && configured_root.is_dir(),
        "the configured installation root must be available for this measurement"
    );
    let paths = base_paths.rebase_install_root(Some(&configured_root));

    let platform = Platform::current();

    let version_ids = installed_versions(&paths);
    println!("measuring {} installed versions", version_ids.len());

    let mut samples = Vec::with_capacity(version_ids.len());
    let mut failures = Vec::new();
    let mut maximum: Option<(String, f64)> = None;

    for (index, version_id) in version_ids.iter().enumerate() {
        let latest_total_ms = match measure_version(&paths, platform, version_id).await {
            Ok((sample, total_ms)) => {
                samples.push(sample);
                if maximum
                    .as_ref()
                    .is_none_or(|(_, current)| total_ms > *current)
                {
                    maximum = Some((version_id.clone(), total_ms));
                }
                Some(total_ms)
            }
            Err(failure) => {
                failures.push(failure);
                None
            }
        };

        if let Some(total_ms) = latest_total_ms
            && ((index + 1) % 100 == 0 || total_ms > 1_000.0)
        {
            println!(
                "measured {} of {} versions; latest {version_id}: {total_ms:.1} ms",
                index + 1,
                version_ids.len()
            );
        }
    }

    let report = serde_json::json!({
        "installed_candidates": version_ids.len(),
        "measured": samples.len(),
        "failures": failures,
        "maximum_request_to_process": maximum,
        "samples": samples,
    });
    if let Some(output) = std::env::var_os("MINLAUNCHER_BENCHMARK_OUT") {
        let output = PathBuf::from(output);
        std::fs::write(&output, serde_json::to_vec_pretty(&report).unwrap())
            .expect("the launch matrix report can be written");
        println!("launch matrix written to {}", output.display());
    }
    println!(
        "launch matrix: {} measured, {} failed; maximum request-to-process: {:?}",
        samples.len(),
        report["failures"].as_array().unwrap().len(),
        maximum
    );
    assert!(
        report["failures"].as_array().unwrap().is_empty(),
        "one or more installed versions could not reach the process boundary"
    );

    // The launcher builds the download engine once, not on every launch.
    let started = Instant::now();
    let _ = ml_minecraft::Downloader::new().unwrap();
    println!(
        "building the engine of the downloads took {} µs",
        started.elapsed().as_micros()
    );

    // Reading the version from the `release` file is the fast path.
    let home = paths.jre_dir_for("java-runtime-epsilon");
    let executable = home.join("bin").join("java.exe");
    if executable.is_file() {
        // The file first; the process only when the file says nothing.
        for round in 1..=5 {
            let started = Instant::now();
            let _ = ml_launch::jvm::version_of(&home, &executable).unwrap();
            println!(
                "finding the version of the java took {} µs (round {round})",
                started.elapsed().as_micros()
            );
        }

        // The fallback: start Java and ask.
        for round in 1..=5 {
            let started = Instant::now();
            let _ = ml_launch::jvm::probe_version(&executable).unwrap();
            println!(
                "asking java for its version took {} ms (round {round})",
                started.elapsed().as_millis()
            );
        }
    }
}
