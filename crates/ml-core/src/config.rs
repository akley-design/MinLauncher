//! User-facing configuration, persisted as JSON next to the database.

use serde::{Deserialize, Serialize};

use crate::jvmflags::FlagsProfile;

/// Download engine tuning.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct DownloadConfig {
    /// Maximum number of simultaneous HTTP connections.
    pub max_concurrent: usize,
    /// Number of times a failed download is retried.
    pub max_retries: u32,
    /// HTTP timeout for a single request, in seconds.
    pub timeout_secs: u64,
    /// Whether to verify SHA-1 checksums of downloaded files.
    pub verify_checksums: bool,
    /// Bandwidth limit in kilobits per second; `0` means unlimited.
    pub bandwidth_limit_kbps: u64,
}

impl Default for DownloadConfig {
    fn default() -> Self {
        Self {
            // 16 connections saturates a typical home uplink without
            // tripping Mojang's rate limiting.
            max_concurrent: 16,
            max_retries: 3,
            timeout_secs: 30,
            verify_checksums: true,
            bandwidth_limit_kbps: 0,
        }
    }
}

/// JVM tuning exposed to the user.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct JvmConfig {
    /// Maximum heap size, e.g. `4G`; empty means "auto-detect".
    pub max_heap: String,
    /// Minimum heap size.
    pub min_heap: String,
    /// Garbage collector to request (`G1`, `Z`, `Parallel`);
    /// empty = the one the version of the game asks for.
    pub garbage_collector: String,
    /// Extra JVM arguments appended verbatim.
    pub extra_args: Vec<String>,
    /// Whether to enable the startup-profiling Java agent.
    pub enable_agent: bool,
    /// The profile of the flags of the virtual machine.
    ///
    /// The version of the game prescribes its own flags; the profile
    /// says whether the launcher keeps them as they are or corrects the
    /// ones a measurement on this machine showed to be a waste.
    pub flags_profile: FlagsProfile,
}

impl JvmConfig {
    /// The flag that asks the JVM for the collector the player chose.
    ///
    /// An empty choice means "no flag": the version of the game names a
    /// collector of its own, and the launcher does not argue with it.
    #[must_use]
    pub fn collector_flag(&self) -> Option<String> {
        collector_flag(&self.garbage_collector).map(str::to_string)
    }
}

impl Default for JvmConfig {
    fn default() -> Self {
        Self {
            max_heap: String::new(),
            min_heap: String::new(),
            // The collector is the one the version of the game asks for:
            // the version knows the platform it runs on, and the launcher
            // does not. A name of its own here would either fight the
            // version — the JVM refuses to start when two collectors are
            // named at once — or be a flag the JVM does not know.
            garbage_collector: String::new(),
            extra_args: Vec::new(),
            enable_agent: true,
            // The flags of the version are the version's business until
            // a measurement says otherwise on this machine.
            flags_profile: FlagsProfile::default(),
        }
    }
}

/// The flag of the JVM that asks for the collector with this name.
///
/// The names are the short ones the interface offers, and the flags of
/// the JVM are longer: `G1` is `UseG1GC` and `Z` is `UseZGC`. The JVM
/// refuses to start when it is given a flag it does not know — and it
/// stopped knowing `UseG1` in Java 25 — so the names are translated
/// here, in the one place that knows them.
///
/// A name the JVM does not know means no flag at all: a game that does
/// not start helps nobody.
///
/// **Shenandoah is not among the names.** The Java of Mojang that the
/// launcher installs does not have it, and says so at the start:
/// "Unrecognized VM option '`UseShenandoah`'". A collector that the
/// machine refuses cannot be offered to the player, because the game
/// would not start at all.
#[must_use]
pub fn collector_flag(name: &str) -> Option<&'static str> {
    match name {
        "G1" | "G1GC" => Some("-XX:+UseG1GC"),
        "Z" | "ZGC" => Some("-XX:+UseZGC"),
        "Parallel" | "ParallelGC" => Some("-XX:+UseParallelGC"),
        "Serial" | "SerialGC" => Some("-XX:+UseSerialGC"),
        _ => None,
    }
}

/// Whether the argument asks the JVM for a garbage collector.
///
/// The JVM refuses to start when two collectors are named at once, so
/// the launcher has to know which of its arguments name one.
#[must_use]
pub fn is_collector_flag(argument: &str) -> bool {
    matches!(
        argument,
        "-XX:+UseG1GC"
            | "-XX:+UseZGC"
            | "-XX:+UseShenandoah"
            | "-XX:+UseParallelGC"
            | "-XX:+UseSerialGC"
            | "-XX:+UseEpsilonGC"
    )
}

/// Whether one free-text JVM argument is safe to pass to the game.
///
/// A compromised frontend (stored XSS) can call `write_settings` and then
/// `launch_game`. Without a filter that is remote code execution:
/// `-javaagent:Evil.jar` loads attacker code into the game JVM,
/// `-XX:OnOutOfMemoryError=calc.exe` runs a command when the heap fills.
/// The filter below is the last line of defence — the launch path skips
/// anything it rejects and logs why.
#[must_use]
pub fn is_safe_extra_jvm_arg(argument: &str) -> bool {
    if argument.is_empty() || argument.len() > 512 {
        return false;
    }
    if argument.bytes().any(|b| b < 0x20 || b == 0x7f) {
        return false;
    }
    let lower = argument.to_ascii_lowercase();
    // Code-loading and command-execution flags. `starts_with` on the
    // lowercased form blocks `-JavaAgent:`, `-XX:OnError=` etc. as well.
    for blocked in [
        "-javaagent:",
        "-agentlib:",
        "-agentpath:",
        "-xbootclasspath",
        "-xx:onexception",
        "-xx:onerror",
        "-xx:onoutofmemoryerror",
        "-xx:onexit",
        "-djava.security.manager",
    ] {
        if lower.starts_with(blocked) {
            return false;
        }
    }
    // Only value-carrying flags reach the JVM; anything else (a bare
    // `-version`, `-help`, `-jar ...`) could change what gets started.
    argument.starts_with("-Xmx")
        || argument.starts_with("-Xms")
        || argument.starts_with("-Xss")
        || argument.starts_with("-Xmn")
        || argument.starts_with("-XX:")
        || argument.starts_with("-D")
}

/// The settings of the mods.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ModConfig {
    /// Whether the mod of the launcher is used at all.
    ///
    /// The mod makes the game itself faster. It only works with the
    /// Fabric loader, and only for the versions of the game the loader
    /// supports.
    pub enabled: bool,
    /// The version of the Fabric loader to use.
    ///
    /// Empty means "the newest one the loader publishes for the version
    /// of the game".
    pub loader_version: String,
    /// The jar of the mod.
    ///
    /// Empty means "the jar that ships with the launcher".
    pub mod_jar: String,
    /// The preset of the settings of the mod.
    ///
    /// One of `balanced`, `fast` or `off`.
    pub preset: String,
}

impl Default for ModConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            loader_version: String::new(),
            mod_jar: String::new(),
            preset: "balanced".to_string(),
        }
    }
}

/// The rules of the restart of a game that ended on its own.
///
/// The game is started again only when it ended by itself: a game the
/// player closed is not a game that crashed, and starting it again would
/// be exactly the wrong thing to do.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct RestartConfig {
    /// Whether the game is started again when it ends on its own.
    pub enabled: bool,
    /// How many restarts are allowed inside the window.
    pub max_restarts: u32,
    /// How long to wait before the next start, in milliseconds.
    pub backoff_ms: u64,
    /// The window the restarts are counted in, in milliseconds.
    pub window_ms: u64,
}

impl Default for RestartConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            // Three restarts in five minutes: enough for the game that
            // fell over because of a hiccup of the network, and few
            // enough for the game that falls over every time to stop
            // instead of looping until the machine is unusable.
            max_restarts: 3,
            backoff_ms: 5000,
            window_ms: 300_000,
        }
    }
}

/// The graphics profile applied to a `MinLauncher` game directory.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GamePerformanceProfile {
    /// Preserve the game's current graphics settings.
    #[default]
    Original,
    /// Prefer frame rate by reducing expensive graphics settings.
    MaxFps,
}

impl GamePerformanceProfile {
    /// Stable identifier used in local benchmark metadata.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Original => "original",
            Self::MaxFps => "max_fps",
        }
    }
}

/// Game-side performance tuning.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct OptimizationConfig {
    /// The graphics profile applied before a game starts.
    pub profile: GamePerformanceProfile,
}

impl Default for OptimizationConfig {
    fn default() -> Self {
        Self {
            profile: GamePerformanceProfile::Original,
        }
    }
}

/// The appearance of the launcher.
///
/// The palettes are curated, not free colours: every one of them keeps
/// the contrast of the interface, which a colour picker cannot promise.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppearanceConfig {
    /// `moss`, `clay`, `ice` or `ember`.
    pub palette: String,
    /// `comfortable` or `compact`.
    pub density: String,
    /// Whether the animations are cut to the shortest possible.
    pub reduce_motion: bool,
}

impl Default for AppearanceConfig {
    fn default() -> Self {
        Self {
            palette: "moss".to_string(),
            density: "comfortable".to_string(),
            reduce_motion: false,
        }
    }
}

/// The launcher's complete settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct LauncherConfig {
    /// Version schema revision, for future migrations.
    pub schema_version: u32,
    /// Interface language tag, e.g. `ru-RU`.
    pub language: String,
    /// Whether the launcher hides to the tray when the window is closed.
    pub minimize_to_tray: bool,
    /// Whether the launcher starts with Windows.
    pub autostart: bool,
    /// Default game version for new instances.
    pub default_version: Option<String>,
    /// Default Java runtime component; `auto` derives it from the version.
    pub default_jre: String,
    /// Root of the game files: versions, libraries, assets and runtimes.
    ///
    /// An empty string keeps the historical split layout under the data
    /// and cache directories of the operating system. A non-empty path is
    /// an absolute directory that carries the marker `.minlauncher.json`.
    #[serde(default)]
    pub install_dir: String,
    /// Whether to show the launcher's own console window.
    pub show_console: bool,
    /// Download engine tuning.
    pub downloads: DownloadConfig,
    /// JVM tuning.
    pub jvm: JvmConfig,
    /// Game-side performance tuning.
    pub optimization: OptimizationConfig,
    /// The settings of the mods.
    pub mods: ModConfig,
    /// The rules of the restart of a crashed game.
    pub restart: RestartConfig,
    /// Whether to collect anonymous performance samples.
    pub telemetry_enabled: bool,
    /// Whether anonymous game-usage analytics may be sent to `MinLauncher`.
    /// `None` means the player has not answered the first-run consent prompt.
    pub analytics_consent: Option<bool>,
    /// The palette, density and motion of the interface.
    pub appearance: AppearanceConfig,
}

impl Default for LauncherConfig {
    fn default() -> Self {
        Self {
            schema_version: 1,
            language: "ru-RU".to_string(),
            minimize_to_tray: true,
            autostart: false,
            default_version: None,
            default_jre: "auto".to_string(),
            install_dir: String::new(),
            show_console: false,
            downloads: DownloadConfig::default(),
            jvm: JvmConfig::default(),
            optimization: OptimizationConfig::default(),
            mods: ModConfig::default(),
            restart: RestartConfig::default(),
            telemetry_enabled: false,
            analytics_consent: None,
            appearance: AppearanceConfig::default(),
        }
    }
}

impl LauncherConfig {
    /// Load settings from a JSON document, falling back to defaults when the
    /// document is missing or malformed.
    ///
    /// A document that *is there* but cannot be read is not the same thing
    /// as a document that is missing: the launcher says so in its log,
    /// because the settings the player chose are being replaced and the
    /// next save will write the defaults over the broken file.
    #[must_use]
    pub fn from_json(raw: &str) -> Self {
        match serde_json::from_str(raw) {
            Ok(config) => config,
            Err(error) => {
                tracing::warn!("the settings cannot be read, the defaults take over: {error}");
                Self::default()
            }
        }
    }

    /// Serialise the settings to pretty-printed JSON.
    ///
    /// # Errors
    /// Fails if the configuration contains values that cannot be serialised.
    pub fn to_json(&self) -> crate::Result<String> {
        serde_json::to_string_pretty(self).map_err(|e| crate::Error::Json {
            source_name: "settings".into(),
            message: e.to_string(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn game_performance_profiles_have_stable_metadata_names() {
        assert_eq!(GamePerformanceProfile::Original.as_str(), "original");
        assert_eq!(GamePerformanceProfile::MaxFps.as_str(), "max_fps");
    }

    #[test]
    fn defaults_round_trip() {
        let cfg = LauncherConfig::default();
        let json = cfg.to_json().unwrap();
        assert_eq!(LauncherConfig::from_json(&json), cfg);
        assert_eq!(cfg.optimization.profile, GamePerformanceProfile::Original);
    }

    #[test]
    fn malformed_json_falls_back_to_defaults() {
        let cfg = LauncherConfig::from_json("{ not json");
        assert_eq!(cfg.language, "ru-RU");
        assert_eq!(cfg.downloads.max_concurrent, 16);
    }

    #[test]
    fn partial_documents_keep_defaults_for_missing_fields() {
        let cfg = LauncherConfig::from_json(r#"{"language":"en-US"}"#);
        assert_eq!(cfg.language, "en-US");
        assert_eq!(cfg.downloads.max_concurrent, 16);
    }

    #[test]
    fn old_settings_leave_player_analytics_consent_unanswered() {
        let cfg = LauncherConfig::from_json(r#"{"schema_version":1,"language":"ru-RU"}"#);
        assert_eq!(cfg.analytics_consent, None);
        assert!(!cfg.telemetry_enabled);
    }

    #[test]
    fn old_settings_get_the_default_appearance() {
        let cfg = LauncherConfig::from_json(r#"{"schema_version":1,"language":"ru-RU"}"#);
        assert_eq!(cfg.appearance, AppearanceConfig::default());
        assert_eq!(cfg.appearance.palette, "moss");
        assert!(!cfg.appearance.reduce_motion);
    }

    #[test]
    fn a_document_of_the_old_schema_has_no_install_directory() {
        // The field was added after the first installations: a document
        // written by an older launcher must keep the default layout.
        let cfg = LauncherConfig::from_json(r#"{"schema_version":1,"language":"ru-RU"}"#);
        assert_eq!(cfg.install_dir, "");
    }

    #[test]
    fn the_install_directory_round_trips() {
        let cfg = LauncherConfig {
            install_dir: r"E:\MinLauncher".to_string(),
            ..LauncherConfig::default()
        };
        let read = LauncherConfig::from_json(&cfg.to_json().unwrap());
        assert_eq!(read.install_dir, r"E:\MinLauncher");
    }

    #[test]
    fn the_name_of_a_collector_becomes_a_flag_of_the_jvm() {
        // The JVM does not know the short names, and it refuses to start
        // when it is given a flag it does not know.
        assert_eq!(collector_flag("G1"), Some("-XX:+UseG1GC"));
        assert_eq!(collector_flag("Z"), Some("-XX:+UseZGC"));
        assert_eq!(collector_flag("Parallel"), Some("-XX:+UseParallelGC"));
    }

    #[test]
    fn a_collector_the_java_of_mojang_does_not_have_is_not_offered() {
        // The Java of Mojang does not know Shenandoah: it answers
        // "Unrecognized VM option 'UseShenandoah'" and the game does not
        // start. A name that is not translated is no flag at all, so the
        // game starts with the collector of the version of the game.
        assert_eq!(collector_flag("Shenandoah"), None);
    }

    #[test]
    fn an_unknown_collector_is_no_flag_at_all() {
        // A game that does not start helps nobody.
        assert_eq!(collector_flag(""), None);
        assert_eq!(collector_flag("G1GC"), Some("-XX:+UseG1GC"));
        assert_eq!(collector_flag("Nonsense"), None);
    }

    #[test]
    fn a_fresh_installation_leaves_the_collector_to_the_version() {
        let cfg = LauncherConfig::default();
        assert_eq!(cfg.jvm.collector_flag(), None);
    }

    #[test]
    fn the_collector_flags_are_known_to_the_launcher() {
        // The launcher has to recognise a collector of its own and of
        // the version: the JVM refuses to start when it is given two.
        assert!(is_collector_flag("-XX:+UseZGC"));
        assert!(is_collector_flag("-XX:+UseG1GC"));
        assert!(!is_collector_flag("-XX:+UseStringDeduplication"));
        assert!(!is_collector_flag("-Xmx4G"));
    }

    #[test]
    fn dangerous_jvm_flags_are_rejected() {
        // A1: simulated XSS writes settings, launch must not honour these.
        for hostile in [
            "-javaagent:/tmp/evil.jar",
            "-JAVAAGENT:/tmp/evil.jar",
            "-agentlib:jdwp=transport=dt_socket,server=y",
            "-agentpath:/tmp/evil.so",
            "-Xbootclasspath/a:/tmp/evil.jar",
            "-XX:OnOutOfMemoryError=calc.exe",
            "-XX:OnError=calc.exe",
            "-jar",
            "--version",
            "",
        ] {
            assert!(!is_safe_extra_jvm_arg(hostile), "{hostile} was accepted");
        }
        for safe in [
            "-Xmx4G",
            "-Xms1G",
            "-XX:+UseG1GC",
            "-XX:+UseStringDeduplication",
            "-Dfile.encoding=UTF-8",
        ] {
            assert!(is_safe_extra_jvm_arg(safe), "{safe} was rejected");
        }
    }
}
