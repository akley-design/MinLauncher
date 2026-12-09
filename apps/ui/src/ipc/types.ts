/**
 * The types that cross the IPC boundary.
 *
 * Every one of them mirrors a Rust type of the `ml-desktop` crate, and
 * the names of the fields are the names of the JSON the Rust side
 * produces. When a Rust type changes, the matching type here changes
 * with it — the compiler is what keeps the two halves together, because
 * `invoke` is typed by the generic that is given to it.
 *
 * The Rust side is the truth. This file is a copy of it, and the copy is
 * checked by the type checker on every build.
 */

/** The kind of a version, as Mojang classifies it. */
export type VersionKind = "release" | "snapshot" | "old_beta" | "old_alpha";

/** The kind of an account. */
export type AccountType = "microsoft" | "mojang" | "offline" | "minlauncher" | "third_party";

/** The machine-readable kind of a failure. */
export type ErrorCode =
  "invalid_input" | "not_found" | "storage" | "network" | "launch" | "unimplemented" | "internal";

/** A failure that a command reported. */
export interface IpcError {
  code: ErrorCode;
  message: string;
  detail?: string;
}

/** A version, as the frontend sees it. */
export interface VersionView {
  id: string;
  kind: VersionKind;
  release_time?: string;
  installed: boolean;
  java_major?: number;
  asset_index_id?: string;
}

/** The list of the versions and the latest of them. */
export interface VersionList {
  versions: VersionView[];
  latest_release: string;
  latest_snapshot: string;
  installed_count: number;
}

/** What the launcher learned from the manifest. */
export interface ManifestSummary {
  latest_release: string;
  latest_snapshot: string;
  total: number;
}

/** A player account. Never carries a token. */
export interface Account {
  id: string;
  uuid: string;
  username: string;
  kind: AccountType;
  uuid_prefix: string;
  selected: boolean;
  created_at: string;
}

/** The single IPC answer the home screen needs before «Играть» is usable. */
export interface HomeBootstrap {
  versions: VersionList;
  selected_account: Account | null;
}

/** The accounts of the launcher, and which one is selected. */
export interface AccountList {
  accounts: Account[];
  selected_id: string | null;
  nickname_claims: {
    account_id: string;
    nickname: string;
    status: "reserved" | "conflict" | "release_pending";
  }[];
}

export interface OfflineIdentity {
  id: string;
  uuid: string;
}

/** A game instance. */
export interface Instance {
  id: string;
  version_id: string;
  name: string;
  game_dir: string;
  java_path: string | null;
  jvm_args: string | null;
  created_at: string;
}

/** The instances of the launcher. */
export interface InstanceList {
  instances: Instance[];
}

/** Stable Forge/Fabric/NeoForge releases compatible with a Minecraft release. */
export interface ModloaderVersion {
  minecraft_version: string;
  forge_version: string | null;
  forge_maven_version: string | null;
  forge_versions: string[];
  fabric_loader: string | null;
  fabric_loaders: string[];
  fabric_api_version: string | null;
  neoforge_version: string | null;
  neoforge_versions: string[];
  quilt_loader: string | null;
  quilt_loaders: string[];
  legacy_fabric_loader: string | null;
  legacy_fabric_loaders: string[];
}

/** The on-demand catalog of compatible modloader profiles. */
export interface ModloaderCatalog {
  versions: ModloaderVersion[];
}

/** Heap recommendation derived from repeatable runs of one matching profile. */
export interface HeapRecommendation {
  heap_limit_mib: number;
  median_average_fps: number;
  median_one_percent_low_fps: number;
  runs_for_candidate: number;
  candidates_compared: number;
}

/** Evidence available for MinBoost's per-instance heap recommendation. */
export interface MinBoostHeapRecommendation {
  recommendation: HeapRecommendation | null;
  compatible_runs: number;
  heap_candidates: number;
  required_runs_per_candidate: number;
  hardware_identity_complete: boolean;
}

/** Evidence for automatically selecting the measured JVM profile. */
export interface JvmFlagRecommendation {
  pairs: number;
  average_fps_wins: number;
  one_percent_low_wins: number;
  median_average_fps_gain_percent: number;
  median_one_percent_low_gain_percent: number;
}

export interface MinBoostFlagsRecommendation {
  recommendation: JvmFlagRecommendation | null;
  compatible_runs: number;
  compatible_pairs: number;
  hardware_identity_complete: boolean;
}

export type ModrinthProjectType = "mod" | "shader" | "resourcepack";

export interface ModrinthProject {
  project_id: string;
  slug: string;
  title: string;
  description: string;
  icon_url: string | null;
  project_type: string;
  downloads: number;
  categories: string[];
}

export interface ModrinthSearchPage {
  hits: ModrinthProject[];
  offset: number;
  limit: number;
  total_hits: number;
}

export interface ModrinthVersion {
  id: string;
  project_id: string;
  name: string;
  version_number: string;
  version_type: string;
  game_versions: string[];
  loaders: string[];
  dependencies: Array<{
    version_id: string | null;
    project_id: string | null;
    file_name: string | null;
    dependency_type: string;
  }>;
  files: Array<{
    hashes: Record<string, string>;
    url: string;
    filename: string;
    primary: boolean;
    size: number;
  }>;
  date_published: string;
}

export interface ModrinthInstallResult {
  instance_id: string;
  destination: string;
  installed: string[];
  already_installed: string[];
  snapshot: InstanceSnapshot | null;
}

/** One jar in an instance's `mods` folder, as the jar describes itself. */
export interface InstalledMod {
  file_name: string;
  display_name: string;
  version: string | null;
  enabled: boolean;
  size_bytes: number;
}

export interface ModrinthInstallPlan {
  files: ModrinthInstallPlanFile[];
  optional_dependencies: ModrinthOptionalDependency[];
  total_bytes: number;
  fingerprint: string;
}

export interface ModrinthOptionalDependency {
  id: string;
  project_name: string;
  version_id: string | null;
  version_number: string | null;
  available: boolean;
  required: boolean;
  unavailable_reason: string | null;
}

export interface ModrinthInstallPlanFile {
  project_name: string;
  version_id: string;
  version_number: string;
  filename: string;
  size: number;
  sha512: string;
  required_dependency: boolean;
  optional_dependency: boolean;
  prerelease: boolean;
}

export interface InstanceSnapshot {
  id: string;
  instance_id: string;
  created_at: string;
  files: number;
  size_bytes: number;
}

/** The result of installing the pinned Fabric 26.3 performance mod. */
export interface FabricPerformanceModInstall {
  instance_id: string;
  filename: string;
  installed: boolean;
  already_present: boolean;
  snapshot_id: string;
}

/** The result of installing the pinned Forge 1.20.1 performance mods. */
export interface PerformanceModInstall {
  instance_id: string;
  installed: string[];
  already_present: string[];
}

export interface RepairIssue {
  file_name: string;
  kind: string;
  expected_size: number | null;
}

export interface RepairCheck {
  instance_id: string;
  instance_name: string;
  version_id: string;
  checked_files: number;
  issues: RepairIssue[];
}

export interface RepairResult {
  instance_id: string;
  version_id: string;
  repaired_files: number;
  bytes_downloaded: number;
}

/** Download engine tuning. */
export interface DownloadConfig {
  max_concurrent: number;
  max_retries: number;
  timeout_secs: number;
  verify_checksums: boolean;
  bandwidth_limit_kbps: number;
}

/** JVM tuning exposed to the user. */
export interface JvmConfig {
  max_heap: string;
  min_heap: string;
  garbage_collector: string;
  extra_args: string[];
  enable_agent: boolean;
  /**
   * The profile of the flags of the virtual machine.
   *
   * `default` keeps the flags the version of the game prescribes;
   * `measured` corrects the ones a measurement on this machine showed
   * to be a waste.
   */
  flags_profile: FlagsProfile;
}

/** The profile of the flags of the virtual machine. */
export type FlagsProfile = "auto" | "default" | "measured";

/**
 * What the measurement said about one flag of the virtual machine.
 *
 * The interface shows this next to the choice of the profile: a flag
 * that is on because of a measurement has to say which measurement.
 */
export interface FlagDecision {
  /** The flag itself. */
  flag: string;
  /** Whether the flag is in effect with this profile. */
  applied: boolean;
  /**
   * What the measurement showed, in milliseconds.
   *
   * A positive number means the flag costs that much; a negative one
   * means it saves that much.
   */
  effect_ms: number;
  /** Why the decision was made. */
  reason: string;
}

/** The settings of the mods. */
export interface ModConfig {
  enabled: boolean;
  loader_version: string;
  mod_jar: string;
  preset: string;
}

/** The rules of the restart of a game that fell over. */
export interface RestartConfig {
  enabled: boolean;
  max_restarts: number;
  backoff_ms: number;
  window_ms: number;
}

/**
 * The launcher's complete settings.
 *
 * The copy of the Rust type has to be whole: the settings are read
 * whole and written whole, and a field that is missing here is a field
 * that goes back to its default when the player presses «Сохранить».
 */
export interface LauncherConfig {
  schema_version: number;
  language: string;
  minimize_to_tray: boolean;
  autostart: boolean;
  default_version: string | null;
  default_jre: string;
  /**
   * Root of the game files: versions, libraries, assets and runtimes.
   *
   * An empty string keeps the historical layout under the data and cache
   * directories of the operating system.
   */
  install_dir: string;
  show_console: boolean;
  downloads: DownloadConfig;
  jvm: JvmConfig;
  optimization: OptimizationConfig;
  mods: ModConfig;
  restart: RestartConfig;
  telemetry_enabled: boolean;
  /** null means the player has not answered the optional analytics prompt. */
  analytics_consent: boolean | null;
  appearance: AppearanceConfig;
}

/** The palette, density and motion of the interface. */
export interface AppearanceConfig {
  palette: "moss" | "clay" | "ice" | "ember";
  density: "comfortable" | "compact";
  reduce_motion: boolean;
}

/** Graphics policy applied to a MinLauncher game directory before launch. */
export interface OptimizationConfig {
  profile: "original" | "max_fps";
}

/** The directories the launcher uses. */
export interface Directories {
  data: string;
  cache: string;
  database: string;
  /** The chosen game root; empty for the historical layout. */
  install: string;
  versions: string;
  libraries: string;
  assets: string;
  runtimes: string;
}

/** The settings as they are now, together with the directories. */
export interface SettingsView {
  config: LauncherConfig;
  directories: Directories;
  /** Whether this system can start the launcher with itself. */
  autostart_supported: boolean;
  /** What the measurement said about the flags of the virtual machine. */
  jvm_flags: ProfileFlags[];
  /** What the measurement said about the collectors of the garbage. */
  jvm_collectors: CollectorMeasurement[];
  /** Why the configured installation directory is not in use. */
  install_dir_error?: string | null;
}

/** One version directory that a scan of the installation could not read. */
export interface VersionScanFailure {
  version_id: string;
  message: string;
}

/** What a scan of the installation directory found. */
export interface VersionScanReport {
  scanned: number;
  installed: number;
  failed: VersionScanFailure[];
}

/**
 * What the measurement said about one collector of the garbage.
 *
 * The player may pick a collector instead of the one the version of the
 * game prescribes. The choice is offered with the measurement next to
 * it, so that the player knows what the choice costs.
 */
export interface CollectorMeasurement {
  /** The name of the collector, as it is written in the settings. */
  name: string;
  /** The flag that turns the collector on. */
  flag: string;
  /** The start of the virtual machine with this collector, in milliseconds. */
  start_ms: number;
  /**
   * The resident memory of the game with this collector, in mebibytes.
   *
   * Zero when the collector was not measured with the game itself.
   */
  game_rss_mib: number;
  /** What the measurement showed. */
  reason: string;
}

/** The decisions of one profile of the flags of the virtual machine. */
export interface ProfileFlags {
  /** The profile these decisions belong to. */
  profile: FlagsProfile;
  /** The decisions themselves. */
  decisions: FlagDecision[];
}

/**
 * What the launcher knows about an update of itself.
 *
 * The three states of the updater are told apart by the two flags: there
 * is no server to ask at all, the launcher is the newest one, or a newer
 * version is waiting. The manifest of the release travels back to the
 * backend when the update is installed, so that the version that is put
 * in place is the one that was shown.
 */
export interface UpdateView {
  /** Whether there is a server to ask at all. */
  configured: boolean;
  /** Whether a newer version is waiting. */
  available: boolean;
  /** The version that is installed. */
  current_version: string;
  /** The version that is offered, when there is one. */
  version: string | null;
  /** What the author wrote about the release. */
  notes: string | null;
  /** The manifest of the release. */
  raw_json: unknown | null;
}

/** The result of downloading and verifying a launcher update. */
export interface UpdateDownloadView {
  version: string;
}

/** Progress of a launcher update download. */
export interface UpdateDownloadProgress {
  version: string;
  downloaded_bytes: number;
  total_bytes: number | null;
  ready: boolean;
}

/** The state of one entry of the download queue. */
export type DownloadState = "queued" | "downloading" | "completed" | "failed";

/**
 * One entry of the download queue.
 *
 * The queue is what the launcher remembers about the files it fetched.
 * The key of an entry is its address, so two versions that share a
 * library share one entry.
 */
export interface DownloadEntry {
  /** The address the payload comes from. */
  url: string;
  /** The expected SHA-1 of the payload, when it is known. */
  sha1: string | null;
  /** The expected size of the payload, when it is known. */
  size: number | null;
  /** Where the payload is written. */
  target_path: string;
  /** Where the entry stands now. */
  state: DownloadState;
  /** How many bytes of the payload are on the disk. */
  bytes_done: number;
  /** How many attempts have been made. */
  attempts: number;
  /** The reason of the last failure, when there was one. */
  error: string | null;
  /** When the entry was last touched, ISO-8601. */
  updated_at: string;
  /**
   * The task the entry belongs to — the version that was being
   * installed, or the runtime.
   *
   * It is `null` for the entries that were written before the queue knew
   * about tasks.
   */
  task: string | null;
}

/** One stored measurement. */
export interface BenchmarkView {
  suite: string;
  metric: string;
  scenario: string;
  samples: number;
  p50: number;
  p95: number;
  p99: number;
  mean: number;
  stddev: number;
  unit: string;
  created_at: string;
}

/** The stored measurements. */
export interface BenchmarkList {
  records: BenchmarkView[];
}

/** One completed interactive benchmark run. */
export interface BenchmarkRun {
  id: string;
  instance_id: string | null;
  game_version: string;
  scene: string;
  loader: string;
  java_version: string;
  resolution_width: number;
  resolution_height: number;
  graphics_profile: string;
  mods_fingerprint: string;
  options_fingerprint: string;
  compatibility_key: string;
  flags_profile: "unknown" | FlagsProfile;
  comparison_key: string;
  campaign_id: string | null;
  campaign_pair_index: number | null;
  is_valid: boolean;
  invalid_reason: string | null;
  average_fps: number;
  one_percent_low_fps: number;
  peak_rss_mib: number;
  peak_heap_mib: number;
  startup_ms: number;
  frames: number;
  hardware_json: string;
  created_at: string;
}

/** A resumable 30-pair JVM comparison campaign. */
export interface BenchmarkCampaign {
  id: string;
  instance_id: string;
  game_version: string;
  scene: string;
  resolution_width: number;
  resolution_height: number;
  mods_fingerprint: string;
  options_fingerprint: string;
  graphics_profile: string;
  next_run_index: number;
  status: "active" | "complete" | "cancelled";
  created_at: string;
  updated_at: string;
}

/** Live state of the currently selected interactive benchmark run. */
export interface BenchmarkStatus {
  run_id: string;
  phase: "starting" | "waiting" | "warmup" | "measuring" | "complete" | "cancelled" | "failed";
  warmup_remaining_ms: number;
  measurement_elapsed_ms: number;
  duration_ms: number;
  frames: number;
  average_fps: number | null;
  one_percent_low_fps: number | null;
  saved: boolean;
  message: string | null;
}

/**
 * The verdict on a comparison.
 *
 * The names are the ones the Rust side writes: a target that was
 * reached, a target that was missed, and a comparison that could not
 * be made at all.
 */
export type Verdict = "met" | "missed" | "unknown";

/** One metric measured by TLauncher and MinLauncher's optimized profile. */
export interface InGameComparison {
  metric: string;
  unit: string;
  optimized_scenario: string;
  optimized: number;
  optimized_samples: number;
  reference_scenario: string;
  reference: number;
  reference_samples: number;
  /** How much the optimized MinLauncher run changed the game, in percent. */
  improvement_percent: number | null;
  /** The verdict on the target of the metric. */
  verdict: Verdict | null;
}

/** The comparisons of the game: the metrics M5 and M6. */
export interface InGameComparisons {
  comparisons: InGameComparison[];
}

/** The result of loading a measured TLauncher reference file. */
export interface TLauncherBaselineImport {
  scenario: string;
  runs_per_metric: number;
}

/** The state of the running game. */
export interface RunningGame {
  pid: number | null;
  version_id: string;
  instance_id?: string | null;
  instance_name?: string | null;
  benchmark_run_id?: string | null;
  benchmark_prepare_ms?: number | null;
  command: string;
  started_at: number;
}

/** What the frontend gets after a successful start. */
export interface LaunchResult {
  game: RunningGame;
  prepare_ms: number;
}

/** The request of a launch. */
export interface LaunchOptions {
  version_id: string;
  instance_id?: string;
  width?: number;
  height?: number;
  java_path?: string;
  /** Join this server right after the game starts, when the version allows it. */
  quick_play_multiplayer?: string;
  benchmark_mode?: boolean;
  /** Applies only to a benchmark launch; ordinary game settings stay unchanged. */
  benchmark_flags_profile?: FlagsProfile;
  benchmark_campaign_id?: string;
  benchmark_campaign_step?: number;
}

/**
 * What the launcher tells the frontend while the game runs.
 *
 * The three kinds are the three moments of a run of the game: it
 * started, it fell over and is being started again, it ended.
 */
export type GameEvent =
  | { kind: "started"; game: RunningGame }
  | { kind: "restarting"; version_id: string; attempt: number }
  | {
      kind: "exited";
      version_id: string;
      instance_id: string | null;
      started_at: number;
      success: boolean;
      code: number | null;
      /** Whether the player stopped the game on purpose. */
      stopped: boolean;
    };

/** The request of an installation. */
export interface InstallOptions {
  version_id: string;
  allow_network?: boolean;
}

/** What the frontend gets after a successful installation. */
export interface InstallResult {
  version_id: string;
  files: number;
  bytes: number;
  elapsed_ms: number;
}

/**
 * What the launcher tells the frontend while it installs a version.
 *
 * The four kinds are the four moments of an installation: it begins, it
 * makes progress, it ends, or it fails.
 */
/**
 * What the launcher tells the frontend while the installation root changes.
 */
export type InstallRootEvent =
  | { kind: "copying"; copied_bytes: number; total_bytes: number }
  | { kind: "scanning" }
  | { kind: "ready"; installed: number; failed: number };

export type InstallEvent =
  | { kind: "started"; version_id: string; total: number; bytes: number }
  | {
      kind: "progress";
      version_id: string;
      completed: number;
      total: number;
      bytes: number;
    }
  | { kind: "finished"; version_id: string; files: number; bytes: number; elapsed_ms: number }
  | { kind: "failed"; version_id: string; message: string };

/**
 * A Java runtime the launcher can download.
 *
 * The runtimes are published by Mojang for every platform; the launcher
 * only shows the ones that fit the machine it runs on.
 */
export interface RuntimeView {
  /** The component of the runtime, e.g. `java-runtime-epsilon`. */
  component: string;
  /** The version of the runtime, e.g. `21.0.7`. */
  version: string;
  /** Whether the runtime is on the disk already. */
  installed: boolean;
  /** Where the runtime lives. */
  path: string;
}

/** What the frontend gets after a successful download of a runtime. */
export interface RuntimeResult {
  component: string;
  files: number;
  bytes: number;
  elapsed_ms: number;
}

/**
 * What the launcher tells the frontend while it downloads a runtime.
 *
 * The four kinds are the same four moments as the installation of a
 * version has.
 */
export type RuntimeEvent =
  | { kind: "started"; component: string; total: number; bytes: number }
  | { kind: "progress"; component: string; completed: number; total: number; bytes: number }
  | { kind: "finished"; component: string; files: number; bytes: number; elapsed_ms: number }
  | { kind: "failed"; component: string; message: string };

/**
 * The manifest of the versions, as Mojang publishes it.
 *
 * Only the fields the launcher reads are described. The rest of the
 * document is ignored on both sides.
 */
export interface VersionManifest {
  latest: { release: string; snapshot: string };
  versions: ManifestVersion[];
}

/** One version in the manifest. */
export interface ManifestVersion {
  id: string;
  type: string;
  url: string;
  time: string;
  releaseTime: string;
  sha1: string;
}

/**
 * The cached manifest as the backend stores it: snake_case Rust shape,
 * not the raw Mojang document above.
 */
export interface StoredManifestVersion {
  id: string;
  kind: VersionKind;
  url: string;
  release_time: string;
  sha1: string;
}

/** The manifest as `read_manifest` returns it, or null when not cached yet. */
export interface StoredVersionManifest {
  latest_release: string;
  latest_snapshot: string;
  versions: StoredManifestVersion[];
}

/** One server of the player's list. */
export interface ServerEntry {
  id: string;
  name: string;
  /** Canonical `host:port`. */
  address: string;
  favorite: boolean;
  created_at: string;
}

/** What a server answered to the status request. */
export interface ServerStatus {
  host: string;
  port: number;
  latency_ms: number;
  version_name: string;
  protocol: number;
  players_online: number;
  players_max: number;
  /** The description with its `§` codes kept. */
  description: string;
  /** A PNG data URI, or null when the server sends none. */
  favicon: string | null;
}

/** The skin saved for one instance. */
export interface SkinView {
  /** The 64x64 PNG, base64 encoded, without the data URI prefix. */
  png_base64: string;
  /** `slim` or `default`. */
  model: string;
}

/** The tail of the log of a game. */
export interface LogView {
  path: string;
  lines: string[];
}

/** The state of the machine and of the installation. */
export interface SystemStatus {
  mojang_reachable: boolean;
  java: string | null;
  installed_versions: number;
  launcher_version: string;
  data_dir: string;
}
