//! Shared domain model for `MinLauncher`.
//!
//! This crate is the vocabulary layer: every other crate speaks in the types
//! defined here so that the launcher, the storage engine and the UI can never
//! disagree about what a "version", an "account" or a "rule" is.
//!
//! It deliberately contains **no** I/O beyond filesystem path construction,
//! no async runtime, and no third-party networking, which keeps it cheap to
//! compile and trivial to test.

#![forbid(unsafe_code)]
#![warn(missing_docs)]

pub mod account;
pub mod autostart;
pub mod config;
pub mod error;
pub mod install_root;
pub mod jvmflags;
pub mod paths;
pub mod rules;
pub mod sys;
pub mod version;

pub use account::{Account, AccountSecrets, AccountType, offline_uuid};
pub use config::{
    DownloadConfig, GamePerformanceProfile, JvmConfig, LauncherConfig, ModConfig,
    OptimizationConfig, RestartConfig, is_safe_extra_jvm_arg,
};
pub use error::{Error, Result};
pub use install_root::{
    InstallRootMarker, MARKER_FILE, MARKER_SCHEMA, ensure_disjoint, is_install_root,
    is_same_or_inside, marker_path, prepare_install_root, read_marker,
};
pub use jvmflags::{CollectorMeasurement, FlagDecision, FlagsProfile};
pub use paths::{APP_DIR_NAME, AppPaths, plain_object, safe_relative_path};
pub use rules::{
    FeatureSet, OsArch, OsCondition, OsName, OsVersionRange, Platform, Rule, RuleAction,
    RuleOutcome, VersionRange, evaluate, evaluate_with_features,
};
pub use version::{
    JavaRuntime, VersionKind, VersionMeta, comparable, components, in_supported_range,
};

/// Crate version, surfaced to the UI so it can display "About" information
/// without hard-coding the version in the frontend.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
