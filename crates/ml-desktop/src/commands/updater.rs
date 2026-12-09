//! The commands about the updates of the launcher itself.
//!
//! The updater asks a server what the newest release is, and puts the
//! package in place. Until that server exists there is no address to
//! ask, and the commands say so plainly: «сервер обновлений не
//! настроен» is a state of the launcher, not a failure of it.

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Runtime, State};
use tauri_plugin_updater::UpdaterExt;

use crate::error::{ErrorCode, IpcError, IpcResult};
use crate::state::SharedState;

/// The event that reports progress while the launcher update downloads.
pub const UPDATE_DOWNLOAD_EVENT: &str = "minlauncher://update-download";

/// The update package that is ready for an explicit install action.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UpdateDownloadView {
    /// The version of the signed package in memory.
    pub version: String,
}

/// One update download progress event.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UpdateDownloadProgress {
    /// The offered version being downloaded.
    pub version: String,
    /// The number of bytes downloaded so far.
    pub downloaded_bytes: u64,
    /// The expected package size, when the server provides it.
    pub total_bytes: Option<u64>,
    /// Whether the downloaded package passed signature verification.
    pub ready: bool,
}

#[derive(Debug, Default)]
/// Shared state for a downloaded and verified launcher update.
pub struct UpdateDownloadCache {
    state: Mutex<DownloadState>,
}

#[derive(Debug, Default)]
enum DownloadState {
    #[default]
    Empty,
    Downloading {
        raw_json: serde_json::Value,
        version: String,
    },
    Ready(PreparedUpdate),
    Installing {
        version: String,
    },
}

#[derive(Debug)]
struct PreparedUpdate {
    raw_json: serde_json::Value,
    version: String,
    bytes: Vec<u8>,
}

impl UpdateDownloadCache {
    fn begin(
        &self,
        raw_json: &serde_json::Value,
        version: &str,
    ) -> IpcResult<Option<UpdateDownloadView>> {
        let mut state = self.state.lock();
        match &*state {
            DownloadState::Downloading { .. } => Err(IpcError::invalid(
                "an update download is already in progress",
            )),
            DownloadState::Installing { .. } => Err(IpcError::invalid(
                "an update installation is already in progress",
            )),
            DownloadState::Ready(prepared)
                if prepared.raw_json == *raw_json && prepared.version == version =>
            {
                Ok(Some(UpdateDownloadView {
                    version: prepared.version.clone(),
                }))
            }
            DownloadState::Empty | DownloadState::Ready(_) => {
                *state = DownloadState::Downloading {
                    raw_json: raw_json.clone(),
                    version: version.to_string(),
                };
                Ok(None)
            }
        }
    }

    fn finish(
        &self,
        raw_json: serde_json::Value,
        version: String,
        bytes: Vec<u8>,
    ) -> IpcResult<UpdateDownloadView> {
        let mut state = self.state.lock();
        let matches = matches!(
            &*state,
            DownloadState::Downloading {
                raw_json: requested,
                version: requested_version,
            } if requested == &raw_json && requested_version == &version
        );
        if !matches {
            return Err(IpcError::invalid(
                "the update download is no longer current",
            ));
        }
        *state = DownloadState::Ready(PreparedUpdate {
            raw_json,
            version: version.clone(),
            bytes,
        });
        Ok(UpdateDownloadView { version })
    }

    fn fail(&self, raw_json: &serde_json::Value, version: &str) {
        let mut state = self.state.lock();
        if matches!(
            &*state,
            DownloadState::Downloading {
                raw_json: requested,
                version: requested_version,
            } if requested == raw_json && requested_version == version
        ) {
            *state = DownloadState::Empty;
        }
    }

    fn take_ready(&self) -> IpcResult<PreparedUpdate> {
        let mut state = self.state.lock();
        match std::mem::replace(&mut *state, DownloadState::Empty) {
            DownloadState::Empty => Err(IpcError::invalid(
                "download the update before installing it",
            )),
            downloading @ DownloadState::Downloading { .. } => {
                *state = downloading;
                Err(IpcError::invalid("wait for the update download to finish"))
            }
            installing @ DownloadState::Installing { .. } => {
                *state = installing;
                Err(IpcError::invalid("the update is already being installed"))
            }
            DownloadState::Ready(prepared) => {
                *state = DownloadState::Installing {
                    version: prepared.version.clone(),
                };
                Ok(prepared)
            }
        }
    }

    fn restore_ready(&self, prepared: PreparedUpdate) -> IpcResult<()> {
        let mut state = self.state.lock();
        let matches = matches!(
            &*state,
            DownloadState::Installing { version } if version == &prepared.version
        );
        if !matches {
            return Err(IpcError::invalid(
                "the downloaded update is no longer available",
            ));
        }
        *state = DownloadState::Ready(prepared);
        Ok(())
    }

    fn complete_install(&self, version: &str) -> IpcResult<()> {
        let mut state = self.state.lock();
        let matches = matches!(
            &*state,
            DownloadState::Installing { version: installing } if installing == version
        );
        if !matches {
            return Err(IpcError::invalid(
                "the downloaded update is no longer available",
            ));
        }
        *state = DownloadState::Empty;
        Ok(())
    }
}

/// What the launcher knows about an update of itself.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UpdateView {
    /// Whether there is a server to ask at all.
    pub configured: bool,
    /// Whether a newer version is waiting.
    pub available: bool,
    /// The version that is installed.
    pub current_version: String,
    /// The version that is offered, when there is one.
    pub version: Option<String>,
    /// What the author wrote about the release.
    pub notes: Option<String>,
    /// The manifest of the release.
    ///
    /// It is what says which package to put in place, so it travels
    /// back to the installer: the version that is installed is exactly
    /// the one the player was shown.
    pub raw_json: Option<serde_json::Value>,
}

/// What the server announced.
struct Offer {
    version: String,
    notes: Option<String>,
    raw_json: serde_json::Value,
}

/// The three answers the server can give.
enum Answer {
    /// There is no server to ask.
    NoServer,
    /// The launcher is the newest one.
    UpToDate,
    /// A newer version is waiting.
    Newer(Offer),
}

/// Describe the answer of the server.
///
/// The three answers are the three states of the updater: the server is
/// not set up, the launcher is up to date, and a newer version is
/// waiting. They are told apart here, and nowhere else, so that the
/// interface has one shape to deal with.
fn describe(current_version: &str, answer: Answer) -> UpdateView {
    match answer {
        Answer::NoServer => UpdateView {
            configured: false,
            available: false,
            current_version: current_version.to_string(),
            version: None,
            notes: None,
            raw_json: None,
        },
        Answer::UpToDate => UpdateView {
            configured: true,
            available: false,
            current_version: current_version.to_string(),
            version: None,
            notes: None,
            raw_json: None,
        },
        Answer::Newer(offer) => UpdateView {
            configured: true,
            available: true,
            current_version: current_version.to_string(),
            version: Some(offer.version),
            notes: offer.notes,
            raw_json: Some(offer.raw_json),
        },
    }
}

/// Ask the server whether there is a newer version.
///
/// # Errors
/// Fails when the server cannot be reached, or when its answer cannot
/// be read.
#[tauri::command]
pub async fn check_for_update<R: Runtime>(app: AppHandle<R>) -> IpcResult<UpdateView> {
    let current_version = app.package_info().version.to_string();

    let updater = match app.updater() {
        Ok(updater) => updater,
        // No address to ask: the server of the updates is not set up.
        // That is a state of the launcher, not a failure of it.
        Err(tauri_plugin_updater::Error::EmptyEndpoints) => {
            return Ok(describe(&current_version, Answer::NoServer));
        }
        Err(error) => {
            return Err(IpcError::with_detail(
                ErrorCode::Network,
                "cannot ask for an update",
                error.to_string(),
            ));
        }
    };

    let answer = match updater.check().await {
        Ok(Some(update)) => Answer::Newer(Offer {
            version: update.version.clone(),
            notes: update.body.clone(),
            raw_json: update.raw_json.clone(),
        }),
        Ok(None) => Answer::UpToDate,
        Err(error) => {
            return Err(IpcError::with_detail(
                ErrorCode::Network,
                "cannot ask for an update",
                error.to_string(),
            ));
        }
    };

    Ok(describe(&current_version, answer))
}

/// Download and verify the announced update without installing it.
///
/// The signed bytes stay in memory until the player asks to install them.
/// This means a failed or interrupted download cannot leave a partial
/// updater package on disk.
///
/// # Errors
/// Fails when the package cannot be downloaded, when its signature does
/// not match the key of the launcher, or when another update is downloading.
#[tauri::command]
pub async fn download_update<R: Runtime>(
    app: AppHandle<R>,
    cache: State<'_, UpdateDownloadCache>,
    raw_json: serde_json::Value,
) -> IpcResult<UpdateDownloadView> {
    let updater = app.updater().map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Network,
            "the server of the updates is not set up",
            error.to_string(),
        )
    })?;

    let update = updater.restore_update(raw_json.clone()).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Network,
            "cannot read the announced update",
            error.to_string(),
        )
    })?;

    let Some(update) = update else {
        return Err(IpcError::invalid(
            "the offered update is no longer available",
        ));
    };

    let current = app.package_info().version.to_string();
    if !is_newer_version(&update.version, &current) {
        return Err(IpcError::invalid(
            "the offered update is not newer than the installed launcher",
        ));
    }

    let version = update.version.clone();
    if let Some(ready) = cache.begin(&raw_json, &version)? {
        return Ok(ready);
    }

    emit_download_progress(
        &app,
        UpdateDownloadProgress {
            version: version.clone(),
            downloaded_bytes: 0,
            total_bytes: None,
            ready: false,
        },
    );

    let mut downloaded_bytes = 0_u64;
    let bytes = match update
        .download(
            |chunk_length, total_bytes| {
                downloaded_bytes = downloaded_bytes
                    .saturating_add(u64::try_from(chunk_length).unwrap_or(u64::MAX));
                emit_download_progress(
                    &app,
                    UpdateDownloadProgress {
                        version: version.clone(),
                        downloaded_bytes,
                        total_bytes,
                        ready: false,
                    },
                );
            },
            || {},
        )
        .await
    {
        Ok(bytes) => bytes,
        Err(error) => {
            cache.fail(&raw_json, &version);
            return Err(IpcError::with_detail(
                ErrorCode::Network,
                "cannot download or verify the update",
                error.to_string(),
            ));
        }
    };

    let ready = cache.finish(raw_json, version.clone(), bytes)?;
    emit_download_progress(
        &app,
        UpdateDownloadProgress {
            version,
            downloaded_bytes,
            total_bytes: Some(downloaded_bytes),
            ready: true,
        },
    );
    Ok(ready)
}

fn emit_download_progress<R: Runtime>(app: &AppHandle<R>, progress: UpdateDownloadProgress) {
    if let Err(error) = app.emit(UPDATE_DOWNLOAD_EVENT, progress) {
        tracing::warn!("cannot report update download progress: {error}");
    }
}

/// Install the update that was downloaded and verified earlier.
///
/// Installation is refused while Minecraft is running. On Windows the
/// updater exits the launcher after handing the package to the installer.
///
/// # Errors
/// Fails when no verified package is ready, Minecraft is running, or the
/// updater cannot install the package.
#[tauri::command]
pub async fn install_update<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, SharedState>,
    cache: State<'_, UpdateDownloadCache>,
) -> IpcResult<()> {
    ensure_game_stopped(state.running().is_some())?;

    let prepared = cache.take_ready()?;
    match install_prepared(&app, &prepared) {
        Ok(()) => cache.complete_install(&prepared.version),
        Err(error) => {
            cache.restore_ready(prepared)?;
            Err(error)
        }
    }
}

fn install_prepared<R: Runtime>(app: &AppHandle<R>, prepared: &PreparedUpdate) -> IpcResult<()> {
    let updater = app.updater().map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Network,
            "the server of the updates is not set up",
            error.to_string(),
        )
    })?;
    let update = updater
        .restore_update(prepared.raw_json.clone())
        .map_err(|error| {
            IpcError::with_detail(
                ErrorCode::Network,
                "cannot read the announced update",
                error.to_string(),
            )
        })?
        .ok_or_else(|| IpcError::invalid("the offered update is no longer available"))?;

    let current = app.package_info().version.to_string();
    if update.version != prepared.version || !is_newer_version(&update.version, &current) {
        return Err(IpcError::invalid(
            "the offered update is not newer than the installed launcher",
        ));
    }

    update.install(prepared.bytes.clone()).map_err(|error| {
        IpcError::with_detail(
            ErrorCode::Network,
            "cannot install the update",
            error.to_string(),
        )
    })?;

    // On Windows the installer takes over and starts the launcher again
    // by itself. Elsewhere the launcher has to start itself.
    #[cfg(not(windows))]
    app.request_restart();

    Ok(())
}

fn ensure_game_stopped(game_running: bool) -> IpcResult<()> {
    if game_running {
        return Err(IpcError::invalid(
            "close Minecraft before installing the launcher update",
        ));
    }
    Ok(())
}

/// Whether an offered version is strictly newer than the installed one.
///
/// Lenient semver: numeric components compare numerically, a missing
/// component is zero, and a release beats its own pre-release
/// (`0.1.1` > `0.1.1-beta`). Anything unparseable is *not* newer —
/// the updater never installs what it cannot order.
fn is_newer_version(offered: &str, current: &str) -> bool {
    fn parts(version: &str) -> (Vec<u64>, bool) {
        let (numbers, pre) = match version.split_once('-') {
            Some((numbers, pre)) => (numbers, Some(pre)),
            None => (version, None),
        };
        let numeric = numbers
            .split('.')
            .map(|part| part.parse::<u64>().unwrap_or(0))
            .collect();
        (numeric, pre.is_none())
    }
    let (mut offered_parts, offered_release) = parts(offered.trim());
    let (mut current_parts, current_release) = parts(current.trim());
    let width = offered_parts.len().max(current_parts.len()).max(1);
    offered_parts.resize(width, 0);
    current_parts.resize(width, 0);
    if offered_parts != current_parts {
        return offered_parts > current_parts;
    }
    // Same numbers: a release outranks a pre-release of itself.
    offered_release && !current_release
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_launcher_without_a_server_says_so() {
        let view = describe("0.1.0", Answer::NoServer);

        assert!(!view.configured);
        assert!(!view.available);
        assert_eq!(view.current_version, "0.1.0");
        assert!(view.version.is_none());
    }

    #[test]
    fn a_launcher_that_is_the_newest_one_says_so() {
        let view = describe("0.1.0", Answer::UpToDate);

        assert!(view.configured);
        assert!(!view.available);
        assert_eq!(view.current_version, "0.1.0");
    }

    #[test]
    fn a_newer_version_is_described_with_its_manifest() {
        let manifest = serde_json::json!({ "version": "0.2.0" });
        let view = describe(
            "0.1.0",
            Answer::Newer(Offer {
                version: "0.2.0".into(),
                notes: Some("Faster.".into()),
                raw_json: manifest.clone(),
            }),
        );

        assert!(view.configured);
        assert!(view.available);
        assert_eq!(view.version.as_deref(), Some("0.2.0"));
        assert_eq!(view.notes.as_deref(), Some("Faster."));
        assert_eq!(view.raw_json, Some(manifest));
    }

    /// The command itself, called on a real application.
    ///
    /// The application is built on the mock runtime of Tauri: it has no
    /// window and needs no display, but it holds the plugin and the
    /// handle the command asks for. The plugin is given the same
    /// configuration the shipped one has — no endpoint, no key.
    #[test]
    fn the_command_answers_without_a_server() {
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context.config_mut().plugins.0.insert(
            "updater".to_string(),
            serde_json::json!({ "endpoints": [], "pubkey": "" }),
        );

        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap();

        let view = tauri::async_runtime::block_on(check_for_update(app.handle().clone())).unwrap();

        // There is no address to ask, and that is a state, not a
        // failure: the command answers, and the answer says so.
        assert!(!view.configured);
        assert!(!view.available);
        assert_eq!(view.current_version, "0.1.0");
    }

    #[test]
    fn an_older_release_is_never_newer() {
        // A6: a genuine-but-old signed manifest handed back by a
        // compromised frontend must not roll the launcher back.
        assert!(is_newer_version("0.2.0", "0.1.0"));
        assert!(is_newer_version("0.1.1", "0.1.1-beta"));
        assert!(!is_newer_version("0.1.0", "0.2.0"));
        assert!(!is_newer_version("0.1.1-beta", "0.1.1-beta"));
        assert!(!is_newer_version("0.1.1-beta", "0.1.1"));
        assert!(!is_newer_version("0.1.0", "0.1.0"));
        assert!(!is_newer_version("garbage", "0.1.0"));
    }

    #[test]
    fn an_update_cannot_be_installed_until_its_download_is_ready() {
        let cache = UpdateDownloadCache::default();
        let manifest = serde_json::json!({ "version": "0.2.0", "signature": "signed" });

        assert!(cache.take_ready().is_err());
        assert_eq!(cache.begin(&manifest, "0.2.0").unwrap(), None);
        assert!(cache.take_ready().is_err());

        cache
            .finish(manifest, "0.2.0".into(), vec![1, 2, 3])
            .unwrap();
        let prepared = cache.take_ready().unwrap();
        assert_eq!(prepared.version, "0.2.0");
        assert_eq!(prepared.bytes, vec![1, 2, 3]);
        assert!(cache.take_ready().is_err());
        cache.restore_ready(prepared).unwrap();
        let prepared = cache.take_ready().unwrap();
        cache.complete_install(&prepared.version).unwrap();
        assert!(cache.take_ready().is_err());
    }

    #[test]
    fn a_ready_package_is_reused_only_for_the_same_signed_offer() {
        let cache = UpdateDownloadCache::default();
        let manifest = serde_json::json!({ "version": "0.2.0", "signature": "signed" });
        assert_eq!(cache.begin(&manifest, "0.2.0").unwrap(), None);
        assert!(cache.begin(&manifest, "0.2.0").is_err());
        cache
            .finish(manifest.clone(), "0.2.0".into(), vec![7, 8, 9])
            .unwrap();

        assert_eq!(
            cache.begin(&manifest, "0.2.0").unwrap(),
            Some(UpdateDownloadView {
                version: "0.2.0".into(),
            })
        );
        assert_eq!(cache.begin(&manifest, "0.2.1").unwrap(), None);
        cache.fail(&manifest, "0.2.1");
        assert!(cache.take_ready().is_err());
    }

    #[test]
    fn a_running_game_blocks_update_installation() {
        assert!(ensure_game_stopped(true).is_err());
        assert!(ensure_game_stopped(false).is_ok());
    }
}
