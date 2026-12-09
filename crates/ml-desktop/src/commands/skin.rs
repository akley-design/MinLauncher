//! The skin the player paints in the launcher.
//!
//! The launcher writes the PNG and a small document next to the game;
//! the mod of the launcher reads both and gives the texture to the local
//! player only. No resource pack is involved: a pack would change the
//! default skin of every player in the world, and the skin of one player
//! is the only thing this feature promises.

use std::path::{Path, PathBuf};

use base64::Engine as _;
use serde::Serialize;
use tauri::State;

use crate::error::{ErrorCode, IpcError, IpcResult};
use crate::state::SharedState;

use ml_minecraft::mod_meta::{ModFit, fit_of_mod};
use ml_storage::Instance;

/// The file of the skin, in the directory of the instance.
const SKIN_FILE: &str = "minlauncher-skin.png";

/// The document the mod reads, in the directory of the instance.
const SKIN_SETTINGS_FILE: &str = "minlauncher-skin.json";

/// The largest document the launcher accepts, before decoding.
const MAX_BASE64_BYTES: usize = 400 * 1024;

/// The largest image the launcher accepts, after decoding.
const MAX_PNG_BYTES: usize = 300 * 1024;

/// The eight bytes every PNG starts with.
const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];

/// The skin of one instance, as the screen reads it back.
#[derive(Debug, Serialize)]
pub struct SkinView {
    /// The image, base64 encoded, without the data URI prefix.
    pub png_base64: String,
    /// `slim` or `default`.
    pub model: String,
}

/// Save the skin of an instance and put the module that reads it in place.
#[tauri::command]
pub fn save_instance_skin(
    instance_id: String,
    png_base64: String,
    model: String,
    state: State<'_, SharedState>,
) -> IpcResult<()> {
    let (instance, directory) = instance_dir(&state, &instance_id)?;
    let png = decode_skin(&png_base64)?;
    let model = if model == "slim" { "slim" } else { "default" };

    // The module comes first: a skin the game cannot read is a file that
    // lies about being applied.
    ensure_module(&state, &instance, &directory)?;

    write_atomically(&directory.join(SKIN_FILE), &png)?;
    let document = serde_json::json!({
        "file": SKIN_FILE,
        "model": model,
        "enabled": true,
    });
    write_atomically(
        &directory.join(SKIN_SETTINGS_FILE),
        document.to_string().as_bytes(),
    )?;
    Ok(())
}

/// The skin of an instance, when one was saved.
#[tauri::command]
pub fn read_instance_skin(
    instance_id: String,
    state: State<'_, SharedState>,
) -> IpcResult<Option<SkinView>> {
    let (_, directory) = instance_dir(&state, &instance_id)?;
    let path = directory.join(SKIN_FILE);
    match std::fs::metadata(&path) {
        Ok(metadata)
            if metadata.is_file()
                && metadata.len() > 0
                && metadata.len() <= MAX_PNG_BYTES as u64 => {}
        _ => return Ok(None),
    }

    let bytes = std::fs::read(&path).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Storage,
            "cannot read the skin of the instance",
            error.to_string(),
        )
    })?;

    let model = read_model(&directory.join(SKIN_SETTINGS_FILE));
    Ok(Some(SkinView {
        png_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
        model,
    }))
}

/// Remove the skin of an instance.
#[tauri::command]
pub fn clear_instance_skin(instance_id: String, state: State<'_, SharedState>) -> IpcResult<()> {
    let (_, directory) = instance_dir(&state, &instance_id)?;
    for name in [SKIN_FILE, SKIN_SETTINGS_FILE] {
        match std::fs::remove_file(directory.join(name)) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                return Err(IpcError::with_detail(
                    ErrorCode::Storage,
                    "cannot remove the skin of the instance",
                    error.to_string(),
                ));
            }
        }
    }
    Ok(())
}

/// Whether the local skin can be applied to an instance.
#[tauri::command]
pub fn instance_skin_supported(
    instance_id: String,
    state: State<'_, SharedState>,
) -> IpcResult<bool> {
    let (instance, _) = instance_dir(&state, &instance_id)?;
    Ok(module_fits(&state, &instance).is_ok())
}

/// Put the module of the launcher into the instance, when it fits.
fn ensure_module(state: &SharedState, instance: &Instance, directory: &Path) -> IpcResult<()> {
    let base = module_fits(state, instance)?;
    let config = state.storage().load_settings()?;

    let source = state.paths().mod_jar();
    crate::commands::fabric::install_mod_jar(&source, &directory.join("mods")).map_err(
        |error| {
            IpcError::with_detail(
                ErrorCode::Storage,
                "cannot install the module of the local skin",
                error.to_string(),
            )
        },
    )?;
    crate::commands::fabric::write_mod_settings(directory, &config.mods.preset, true).map_err(
        |error| {
            IpcError::with_detail(
                ErrorCode::Storage,
                "cannot write the settings of the module",
                error.to_string(),
            )
        },
    )?;
    tracing::info!("the local skin of {base} is applied to the instance");
    Ok(())
}

/// The Minecraft version the module fits, or the reason it does not.
fn module_fits(state: &SharedState, instance: &Instance) -> IpcResult<String> {
    let id = instance.version_id.as_str();
    if id.contains("-forge-") || id.contains("-neoforge-") {
        return Err(IpcError::invalid(
            "the local skin needs a Fabric instance, and this one runs another loader",
        ));
    }
    if id.is_empty() {
        return Err(IpcError::invalid("the instance has no version"));
    }
    let base = base_game_version(state, id)?;
    if !state.storage().load_settings()?.mods.enabled {
        return Err(IpcError::invalid(
            "the mods of the launcher are switched off in the settings",
        ));
    }
    if matches!(fit_of_mod(&state.paths().mod_jar(), &base), ModFit::Fits) {
        return Ok(base);
    }
    Err(IpcError::invalid(format!(
        "the launcher has no local-skin module for Minecraft {base}"
    )))
}

/// The Minecraft version behind a profile id.
///
/// A Fabric profile is named `fabric-loader-<loader>-<version>`, and the
/// version itself may contain hyphens, so the installed versions are
/// what the answer is read from.
fn base_game_version(state: &SharedState, version_id: &str) -> IpcResult<String> {
    if !version_id.starts_with("fabric-loader-") {
        return Ok(version_id.to_owned());
    }

    let installed = state.storage().versions().list_installed()?;
    installed
        .into_iter()
        .map(|version| version.id)
        .filter(|id| version_id.ends_with(&format!("-{id}")))
        .max_by_key(String::len)
        .ok_or_else(|| {
            IpcError::invalid("cannot find the Minecraft version behind this Fabric profile")
        })
}

fn instance_dir(state: &SharedState, instance_id: &str) -> IpcResult<(Instance, PathBuf)> {
    let instance = state
        .storage()
        .instances()
        .get(instance_id)?
        .ok_or_else(|| IpcError::not_found("the selected instance no longer exists"))?;
    let private_dir = state.paths().instance_dir(&instance.id);
    let is_directory =
        std::fs::symlink_metadata(&private_dir).is_ok_and(|metadata| metadata.file_type().is_dir());
    if Path::new(&instance.game_dir) != private_dir || !is_directory {
        return Err(IpcError::invalid(
            "the private instance folder is missing or outside MinLauncher's managed data",
        ));
    }
    Ok((instance, private_dir))
}

/// Decode and validate the image before it reaches the disk.
fn decode_skin(raw: &str) -> IpcResult<Vec<u8>> {
    let raw = raw.trim();
    if raw.is_empty() || raw.len() > MAX_BASE64_BYTES {
        return Err(IpcError::invalid("the skin image is empty or too large"));
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(raw)
        .map_err(|_| IpcError::invalid("the skin image is not base64"))?;
    validate_png(&bytes)?;
    Ok(bytes)
}

fn validate_png(bytes: &[u8]) -> IpcResult<()> {
    if bytes.len() < 33 || bytes.len() > MAX_PNG_BYTES {
        return Err(IpcError::invalid("the skin image has an impossible size"));
    }
    if bytes[..8] != PNG_SIGNATURE {
        return Err(IpcError::invalid("the skin image is not a PNG"));
    }
    if &bytes[12..16] != b"IHDR" {
        return Err(IpcError::invalid("the skin image has no header"));
    }
    let width = u32::from_be_bytes(bytes[16..20].try_into().unwrap_or_default());
    let height = u32::from_be_bytes(bytes[20..24].try_into().unwrap_or_default());
    if width != 64 || height != 64 {
        return Err(IpcError::invalid(format!(
            "the skin has to be 64x64, and this one is {width}x{height}"
        )));
    }
    Ok(())
}

fn read_model(document: &Path) -> String {
    let Ok(text) = std::fs::read_to_string(document) else {
        return "default".to_owned();
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
        return "default".to_owned();
    };
    match value.get("model").and_then(serde_json::Value::as_str) {
        Some("slim") => "slim".to_owned(),
        _ => "default".to_owned(),
    }
}

fn write_atomically(path: &Path, bytes: &[u8]) -> IpcResult<()> {
    let temporary = path.with_extension("part");
    std::fs::write(&temporary, bytes).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Storage,
            "cannot write the skin of the instance",
            format!("{}: {error}", temporary.display()),
        )
    })?;
    std::fs::rename(&temporary, path).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Storage,
            "cannot move the skin into place",
            format!("{}: {error}", path.display()),
        )
    })
}

#[cfg(test)]
mod tests {
    use std::io::Write;
    use std::sync::Arc;

    use tauri::Manager;

    use super::*;

    /// A PNG header of the given size, which is all the launcher reads.
    fn png(width: u32, height: u32) -> Vec<u8> {
        let mut bytes = PNG_SIGNATURE.to_vec();
        bytes.extend_from_slice(&13u32.to_be_bytes());
        bytes.extend_from_slice(b"IHDR");
        bytes.extend_from_slice(&width.to_be_bytes());
        bytes.extend_from_slice(&height.to_be_bytes());
        bytes.extend_from_slice(&[8, 6, 0, 0, 0]);
        bytes.extend_from_slice(&[0, 0, 0, 0]); // the CRC of the header chunk
        bytes
    }

    fn app() -> (tempfile::TempDir, tauri::App<tauri::test::MockRuntime>) {
        let temp = tempfile::tempdir().unwrap();
        let paths = ml_core::AppPaths::new(temp.path().join("data"), temp.path().join("cache"));
        paths.ensure_dirs().unwrap();

        // A real jar whose manifest says which version it was built for.
        {
            let file = std::fs::File::create(paths.mod_jar()).unwrap();
            let mut writer = zip::ZipWriter::new(file);
            writer
                .start_file(
                    "fabric.mod.json",
                    zip::write::SimpleFileOptions::default()
                        .compression_method(zip::CompressionMethod::Stored),
                )
                .unwrap();
            writer
                .write_all(
                    br#"{"id":"minlaucher-optimisations","depends":{"minecraft":"~1.21.4"}}"#,
                )
                .unwrap();
            writer.finish().unwrap();
        }

        let platform = ml_core::Platform::new(ml_core::OsName::Windows, ml_core::OsArch::X86_64);
        let state = Arc::new(crate::state::AppState::new(paths, platform).unwrap());

        let instance_id = "skin-instance";
        let private = state.paths().instance_dir(instance_id);
        std::fs::create_dir_all(&private).unwrap();
        state
            .storage()
            .instances()
            .upsert(&Instance {
                id: instance_id.into(),
                version_id: "1.21.4".into(),
                name: "Skin".into(),
                game_dir: private.to_string_lossy().into_owned(),
                java_path: None,
                jvm_args: None,
                created_at: "2026-11-25T00:00:00Z".into(),
            })
            .unwrap();

        let app = tauri::test::mock_builder()
            .manage(state)
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        (temp, app)
    }

    #[test]
    fn a_skin_is_saved_read_back_and_removed() {
        let (_temp, app) = app();
        let encoded = base64::engine::general_purpose::STANDARD.encode(png(64, 64));

        save_instance_skin(
            "skin-instance".into(),
            encoded,
            "slim".into(),
            app.state::<SharedState>(),
        )
        .unwrap();

        let view = read_instance_skin("skin-instance".into(), app.state::<SharedState>())
            .unwrap()
            .unwrap();
        assert_eq!(view.model, "slim");
        assert_eq!(
            base64::engine::general_purpose::STANDARD
                .decode(view.png_base64)
                .unwrap()
                .len(),
            png(64, 64).len()
        );

        let private = app
            .state::<SharedState>()
            .paths()
            .instance_dir("skin-instance");
        assert!(private.join("mods/minlaucher-optimisations.jar").is_file());
        assert!(private.join(SKIN_SETTINGS_FILE).is_file());

        clear_instance_skin("skin-instance".into(), app.state::<SharedState>()).unwrap();
        assert!(
            read_instance_skin("skin-instance".into(), app.state::<SharedState>())
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn an_image_of_another_size_is_refused() {
        let encoded = base64::engine::general_purpose::STANDARD.encode(png(32, 32));
        let error = decode_skin(&encoded).unwrap_err();
        assert_eq!(error.code, ErrorCode::InvalidInput);
    }

    #[test]
    fn a_skin_of_a_version_without_the_module_is_refused() {
        let (_temp, app) = app();
        let state = app.state::<SharedState>();
        state
            .storage()
            .instances()
            .upsert(&Instance {
                id: "old".into(),
                version_id: "1.12.2".into(),
                name: "Old".into(),
                game_dir: state
                    .paths()
                    .instance_dir("old")
                    .to_string_lossy()
                    .into_owned(),
                java_path: None,
                jvm_args: None,
                created_at: "2026-11-25T00:00:00Z".into(),
            })
            .unwrap();
        std::fs::create_dir_all(state.paths().instance_dir("old")).unwrap();

        let encoded = base64::engine::general_purpose::STANDARD.encode(png(64, 64));
        let error = save_instance_skin("old".into(), encoded, "default".into(), state).unwrap_err();
        assert_eq!(error.code, ErrorCode::InvalidInput);
    }
}
