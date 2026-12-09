/**
 * The typed client of the backend.
 *
 * Every function here is one Tauri command. The name of the function is
 * the name of the command, and the arguments are the arguments of the
 * command in the form the frontend has them.
 *
 * Tauri 2 converts the arguments of a command from camelCase to
 * snake_case on the Rust side, so `versionId` reaches a command that
 * declares `version_id`. The names below follow that rule.
 *
 * The commands fail with an [`IpcError`], which the backend builds
 * from the error of the domain. The frontend switches on the `code` and
 * shows the `message`.
 */

import { invoke } from "@tauri-apps/api/core";

import type {
  Account,
  AccountList,
  BenchmarkList,
  BenchmarkCampaign,
  BenchmarkRun,
  BenchmarkStatus,
  Directories,
  DownloadEntry,
  HomeBootstrap,
  InstallOptions,
  InstallResult,
  InGameComparisons,
  IpcError,
  Instance,
  InstanceList,
  LaunchOptions,
  LaunchResult,
  ManifestSummary,
  ModloaderCatalog,
  MinBoostFlagsRecommendation,
  MinBoostHeapRecommendation,
  ModrinthInstallResult,
  ModrinthInstallPlan,
  InstanceSnapshot,
  LogView,
  ModrinthProjectType,
  ModrinthSearchPage,
  ModrinthVersion,
  FabricPerformanceModInstall,
  PerformanceModInstall,
  RepairCheck,
  RepairResult,
  RuntimeResult,
  RuntimeView,
  SettingsView,
  ServerEntry,
  ServerStatus,
  SkinView,
  StoredVersionManifest,
  SystemStatus,
  UpdateDownloadView,
  TLauncherBaselineImport,
  UpdateView,
  VersionList,
  VersionScanReport,
} from "./types";

/**
 * The failure of a command, in the form the frontend can use.
 *
 * A command that fails for a reason the backend did not expect — a
 * broken IPC bridge, a webview that was closed mid-call — does not
 * produce an `IpcError`. It produces whatever the runtime throws. The
 * two are merged here, so that a caller only ever has to handle one
 * shape of failure.
 */
export class CommandError extends Error {
  /** The machine-readable kind of the failure. */
  readonly code: IpcError["code"];

  /** The underlying cause, when there is one worth showing. */
  readonly detail: string | undefined;

  constructor(code: IpcError["code"], message: string, detail?: string) {
    super(message);
    this.name = "CommandError";
    this.code = code;
    this.detail = detail;
  }
}

/**
 * Turn whatever a command threw into a [`CommandError`].
 *
 * The backend reports its failures as an object with a `code`. Anything
 * else is a failure of the bridge itself, which is an internal one.
 */
export function toCommandError(error: unknown): CommandError {
  if (error instanceof CommandError) {
    return error;
  }

  if (typeof error === "object" && error !== null && "code" in error && "message" in error) {
    const candidate = error as IpcError;
    return new CommandError(candidate.code, candidate.message, candidate.detail);
  }

  if (error instanceof Error) {
    return new CommandError("internal", error.message);
  }

  return new CommandError("internal", String(error));
}

/**
 * Call a command and turn its failure into a [`CommandError`].
 *
 * Every command goes through here, so that no caller ever sees the raw
 * shape the runtime throws.
 */
async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    throw toCommandError(error);
  }
}

// --- the versions ----------------------------------------------------

/** The list of the versions the launcher knows about. */
export function listVersions(): Promise<VersionList> {
  return call<VersionList>("list_versions");
}

/** The installed versions used by the home screen. */
export function listHomeVersions(): Promise<VersionList> {
  return call<VersionList>("list_home_versions");
}

/** The two startup reads of the home screen, in one IPC round trip. */
export function homeBootstrap(): Promise<HomeBootstrap> {
  return call<HomeBootstrap>("home_bootstrap");
}

/** Fetch the manifest from Mojang and remember what it says. */
export function refreshManifest(): Promise<ManifestSummary> {
  return call<ManifestSummary>("refresh_manifest");
}

/** Read the cached manifest without network, or null when not fetched yet. */
export function readManifest(): Promise<StoredVersionManifest | null> {
  return call<StoredVersionManifest | null>("read_manifest");
}

/** Install a version of the game. */
export function installVersion(options: InstallOptions): Promise<InstallResult> {
  return call<InstallResult>("install_version", { options });
}

// --- the runtimes ----------------------------------------------------

/** The Java runtimes the launcher can download for this machine. */
export function listRuntimes(): Promise<RuntimeView[]> {
  return call<RuntimeView[]>("list_runtimes");
}

/** Download a Java runtime and unpack it. */
export function installRuntime(component: string): Promise<RuntimeResult> {
  return call<RuntimeResult>("install_runtime", { component });
}

// --- the download queue -----------------------------------------------

/** The entries of the download queue. */
export function listDownloads(): Promise<DownloadEntry[]> {
  return call<DownloadEntry[]>("list_downloads");
}

/** Remove the finished entries from the queue. */
export function clearCompletedDownloads(): Promise<number> {
  return call<number>("clear_completed_downloads");
}

/** Remove the failed entries from the queue. */
export function clearFailedDownloads(): Promise<number> {
  return call<number>("clear_failed_downloads");
}

/** Fetch one file of the queue again. */
export function retryDownload(url: string): Promise<DownloadEntry> {
  return call<DownloadEntry>("retry_download", { url });
}

// --- the accounts ----------------------------------------------------

/** The accounts of the launcher, and which one is selected. */
export function listAccounts(): Promise<AccountList> {
  return call<AccountList>("list_accounts");
}

/** The account the launcher will use for the next launch. */
export function selectedAccount(): Promise<Account | null> {
  return call<Account | null>("selected_account");
}

/** Select the account the game is started with. */
export function selectAccount(accountId: string): Promise<AccountList> {
  return call<AccountList>("select_account", { accountId });
}

/** Get the Minecraft offline identity for a nickname before reserving it online. */
export function offlineAccountIdentity(
  username: string,
): Promise<import("./types").OfflineIdentity> {
  return call<import("./types").OfflineIdentity>("offline_account_identity", { username });
}

/** Add an offline account after the nickname registry granted the claim. */
export function addOfflineAccount(username: string, claimToken: string): Promise<AccountList> {
  return call<AccountList>("add_offline_account", { username, claimToken });
}

/** Sync a registered MinLauncher profile to the local game account list. */
export function upsertMinLauncherAccount(
  nickname: string,
  playerUuid: string,
): Promise<AccountList> {
  return call<AccountList>("upsert_minlauncher_account", { nickname, playerUuid });
}

/** Redeem and locally store a short-lived Minecraft account handoff. */
export function redeemMinecraftHandoff(code: string): Promise<AccountList> {
  const url = import.meta.env.VITE_SUPABASE_URL?.trim();
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim();
  if (!url || !anonKey)
    return Promise.reject(new Error("Вход Microsoft не настроен в этой сборке."));
  return call<AccountList>("redeem_minecraft_handoff", {
    endpoint: `${url.replace(/\/$/, "")}/functions/v1/redeem-minecraft-handoff`,
    anonKey,
    code,
  });
}

/** Restore a non-secret game account from encrypted cloud sync data. */
export function upsertSyncedAccount(account: import("./types").Account): Promise<AccountList> {
  return call<AccountList>("upsert_synced_account", { account });
}

/** Encrypt account metadata and credentials locally; only ciphertext leaves the app. */
export function encryptAccountSyncPayload(accountId: string, password: string): Promise<number[]> {
  return call<number[]>("encrypt_account_sync_payload", { accountId, password });
}

/** Decrypt a cloud account and restore credentials inside Rust without exposing tokens to UI code. */
export function restoreAccountSyncPayload(
  accountId: string,
  payload: number[],
  password: string,
): Promise<import("./types").Account> {
  return call<import("./types").Account>("restore_account_sync_payload", {
    accountId,
    payload,
    password,
  });
}

export function setNicknameClaimStatus(
  accountId: string,
  nickname: string,
  status: "reserved" | "conflict",
): Promise<void> {
  return call<void>("set_nickname_claim_status", { accountId, nickname, status });
}

export function clearNicknameClaim(accountId: string): Promise<void> {
  return call<void>("clear_nickname_claim", { accountId });
}

export function queueNicknameRelease(accountId: string, nickname: string): Promise<void> {
  return call<void>("queue_nickname_release", { accountId, nickname });
}

/** Remove an account. */
export function removeAccount(accountId: string): Promise<AccountList> {
  return call<AccountList>("remove_account", { accountId });
}

// --- the secure storage -----------------------------------------------

/** Read an OAuth session item from the OS credential vault. */
export function identityStorageGet(key: string): Promise<string | null> {
  return call<string | null>("identity_storage_get", { key });
}

/** Store an OAuth session item in the OS credential vault. */
export function identityStorageSet(key: string, value: string): Promise<void> {
  return call<void>("identity_storage_set", { key, value });
}

/** Remove an OAuth session item from the OS credential vault. */
export function identityStorageRemove(key: string): Promise<void> {
  return call<void>("identity_storage_remove", { key });
}

// --- the instances ---------------------------------------------------

/** The instances of the launcher. */
export function listInstances(): Promise<InstanceList> {
  return call<InstanceList>("list_instances");
}

/** Create an instance. */
export function createInstance(name: string, versionId: string): Promise<InstanceList> {
  return call<InstanceList>("create_instance", { name, versionId });
}

/** Stable Forge/Fabric/NeoForge choices and the newest stable Fabric API per game release. */
export function listModloaderVersions(): Promise<ModloaderCatalog> {
  return call<ModloaderCatalog>("list_modloader_versions");
}

/** Install the chosen modloader profile and create its isolated instance. */
export function createModloaderInstance(options: {
  name: string;
  minecraft_version: string;
  loader: "forge" | "fabric" | "neoforge" | "quilt" | "legacyfabric";
  loader_version?: string;
}): Promise<InstanceList> {
  return call<InstanceList>("create_modloader_instance", { options });
}

/** Recommend a heap from same-machine runs that match this instance profile. */
export function recommendInstanceHeap(instanceId: string): Promise<MinBoostHeapRecommendation> {
  return call<MinBoostHeapRecommendation>("recommend_instance_heap", { instanceId });
}

/** Read the paired-run evidence for one instance's automatic JVM profile. */
export function recommendInstanceFlags(instanceId: string): Promise<MinBoostFlagsRecommendation> {
  return call<MinBoostFlagsRecommendation>("recommend_instance_flags", { instanceId });
}

/** Save or clear an instance's explicit maximum Java heap, in MiB. */
export function setInstanceHeapLimit(
  instanceId: string,
  heapLimitMib: number | null,
): Promise<Instance> {
  return call<Instance>("set_instance_heap_limit", { instanceId, heapLimitMib });
}

/** Copy the local Forge profile into a private MinLauncher instance. */
export function importForgeInstance(sourceProfileId: string, name: string): Promise<InstanceList> {
  return call<InstanceList>("import_forge_instance", {
    sourceProfileId,
    name,
    sourceGameDir: null,
  });
}

/** Install the checksum-pinned Forge 1.20.1 performance bundle into a private instance. */
export function installPerformanceMods(instanceId: string): Promise<PerformanceModInstall> {
  return call<PerformanceModInstall>("install_performance_mods", { instanceId });
}

/** Install the pinned Sodium build into an isolated Fabric 26.3 instance. */
export function installFabricPerformanceMod(
  instanceId: string,
): Promise<FabricPerformanceModInstall> {
  return call<FabricPerformanceModInstall>("install_fabric_performance_mod", { instanceId });
}

/** Search Modrinth projects using exact game and loader compatibility filters. */
export function searchModrinthProjects(options: {
  query: string;
  projectType: ModrinthProjectType;
  minecraftVersion: string;
  loader: string | null;
  offset: number;
}): Promise<ModrinthSearchPage> {
  return call<ModrinthSearchPage>("search_modrinth_projects", options);
}

/** List stable Modrinth releases that match the selected game and loader. */
export function listModrinthProjectVersions(options: {
  projectId: string;
  projectType: ModrinthProjectType;
  minecraftVersion: string;
  loader: string | null;
}): Promise<ModrinthVersion[]> {
  return call<ModrinthVersion[]>("list_modrinth_project_versions", options);
}

/** Install the reviewed Modrinth version and its selected optional add-ons. */
export function installModrinthVersion(options: {
  instanceId: string;
  projectType: ModrinthProjectType;
  versionId: string;
  expectedPlanFingerprint: string;
  loader: string | null;
  selectedOptionalDependencies: string[] | null;
  includeDependencies: boolean;
}): Promise<ModrinthInstallResult> {
  return call<ModrinthInstallResult>("install_modrinth_version", options);
}

/** Resolve exact files, required dependencies and selectable optional add-ons. */
export function previewModrinthInstall(options: {
  instanceId: string;
  projectType: ModrinthProjectType;
  versionId: string;
  loader: string | null;
  selectedOptionalDependencies: string[] | null;
  includeDependencies: boolean;
}): Promise<ModrinthInstallPlan> {
  return call<ModrinthInstallPlan>("preview_modrinth_install", options);
}

/** List the mods of one instance, read from the jars themselves. */
export function listInstanceMods(instanceId: string): Promise<import("./types").InstalledMod[]> {
  return call<import("./types").InstalledMod[]>("list_instance_mods", { instanceId });
}

/** Enable or disable one installed mod by renaming its file. */
export function setInstanceModEnabled(
  instanceId: string,
  fileName: string,
  enabled: boolean,
): Promise<void> {
  return call<void>("set_instance_mod_enabled", { instanceId, fileName, enabled });
}

/** Remove one installed mod; a snapshot is kept first. */
export function removeInstanceMod(instanceId: string, fileName: string): Promise<void> {
  return call<void>("remove_instance_mod", { instanceId, fileName });
}

/** Install a user-downloaded OptiFine jar into a Forge/NeoForge instance. */
export function installOptifine(instanceId: string, jarPath: string): Promise<string> {
  return call<string>("install_optifine", { instanceId, jarPath });
}

/** Download the stable OptiFine build for the instance's game from optifine.net. */
export function downloadOptifine(instanceId: string): Promise<string> {
  return call<string>("download_optifine", { instanceId });
}

/** List local mods/config snapshots available for one private instance. */
export function listInstanceSnapshots(instanceId: string): Promise<InstanceSnapshot[]> {
  return call<InstanceSnapshot[]>("list_instance_snapshots", { instanceId });
}

/** Restore one checked mods/config snapshot. */
export function restoreInstanceSnapshot(
  instanceId: string,
  snapshotId: string,
): Promise<InstanceSnapshot> {
  return call<InstanceSnapshot>("restore_instance_snapshot", { instanceId, snapshotId });
}

/** Check manifest-owned Minecraft files used by a managed instance. */
export function checkInstanceFiles(instanceId: string): Promise<RepairCheck> {
  return call<RepairCheck>("check_instance_files", { instanceId });
}

/** Restore missing or checksum-mismatched game files for an instance. */
export function repairInstanceFiles(instanceId: string): Promise<RepairResult> {
  return call<RepairResult>("repair_instance_files", { instanceId });
}

/** Remove an instance. Its directory is kept. */
export function removeInstance(instanceId: string): Promise<InstanceList> {
  return call<InstanceList>("remove_instance", { instanceId });
}

// --- the settings ----------------------------------------------------

/** The settings as they are now. */
export function readSettings(): Promise<SettingsView> {
  return call<SettingsView>("read_settings");
}

/** Write the settings. */
export function writeSettings(config: import("./types").LauncherConfig): Promise<SettingsView> {
  return call<SettingsView>("write_settings", { config });
}

/** Ask for the directory that holds the game files. */
export function pickInstallDirectory(): Promise<string | null> {
  return call<string | null>("pick_install_directory");
}

/** Read the directories the launcher uses. */
export function readDirectories(): Promise<Directories> {
  return call<Directories>("read_directories");
}

/** Scan the installation directory and remember what is installed there. */
export function rescanVersions(): Promise<VersionScanReport> {
  return call<VersionScanReport>("rescan_versions");
}

// --- the servers -----------------------------------------------------

/** The servers of the player, pinned ones first. */
export function listServers(): Promise<ServerEntry[]> {
  return call<ServerEntry[]>("list_servers");
}

/** Add a server to the list. */
export function addServer(name: string, address: string): Promise<ServerEntry> {
  return call<ServerEntry>("add_server", { name, address });
}

/** Remove a server from the list. */
export function removeServer(id: string): Promise<void> {
  return call<void>("remove_server", { id });
}

/** Pin or unpin a server. */
export function setServerFavorite(id: string, favorite: boolean): Promise<void> {
  return call<void>("set_server_favorite", { id, favorite });
}

/** Ask a server for its status. */
export function pingServer(address: string): Promise<ServerStatus> {
  return call<ServerStatus>("ping_server", { address });
}

/** Whether the version can join a server in one step. */
export function versionSupportsQuickPlay(versionId: string): Promise<boolean> {
  return call<boolean>("version_supports_quick_play", { versionId });
}

// --- the skin of the local player -------------------------------------

/** Save the skin of an instance; the module that reads it is put in place. */
export function saveInstanceSkin(
  instanceId: string,
  pngBase64: string,
  model: "default" | "slim",
): Promise<void> {
  return call<void>("save_instance_skin", { instanceId, pngBase64, model });
}

/** The skin saved for an instance, when there is one. */
export function readInstanceSkin(instanceId: string): Promise<SkinView | null> {
  return call<SkinView | null>("read_instance_skin", { instanceId });
}

/** Remove the skin of an instance. */
export function clearInstanceSkin(instanceId: string): Promise<void> {
  return call<void>("clear_instance_skin", { instanceId });
}

/** Whether the local skin can be applied to an instance. */
export function instanceSkinSupported(instanceId: string): Promise<boolean> {
  return call<boolean>("instance_skin_supported", { instanceId });
}

// --- the console ------------------------------------------------------

/** The last lines of the log of an instance, or of the default game directory. */
export function readInstanceLog(instanceId: string | null, lines = 300): Promise<LogView> {
  return call<LogView>("read_instance_log", { instanceId, lines });
}

// --- the state of the machine ----------------------------------------

/** The network of Mojang, the Java runtime and what is installed. */
export function systemStatus(): Promise<SystemStatus> {
  return call<SystemStatus>("system_status");
}

// --- the updates of the launcher itself -------------------------------

/**
 * Ask whether there is a newer version of the launcher.
 *
 * A launcher that has no server of the updates to ask answers
 * `configured: false`: that is a state, not a failure.
 */
export function checkForUpdate(): Promise<UpdateView> {
  return call<UpdateView>("check_for_update");
}

let pendingUpdateDownload: {
  offer: string;
  request: Promise<UpdateDownloadView>;
} | null = null;

/** Download and signature-check the update shown by the current check. */
export function downloadUpdate(rawJson: unknown): Promise<UpdateDownloadView> {
  const offer = JSON.stringify(rawJson);
  if (pendingUpdateDownload?.offer === offer) return pendingUpdateDownload.request;

  const request = call<UpdateDownloadView>("download_update", { rawJson });
  const pending = { offer, request };
  pendingUpdateDownload = pending;
  void request.then(
    () => {
      if (pendingUpdateDownload === pending) pendingUpdateDownload = null;
    },
    () => {
      if (pendingUpdateDownload === pending) pendingUpdateDownload = null;
    },
  );
  return request;
}

/** Install the signed package that was downloaded earlier. */
export function installUpdate(): Promise<void> {
  return call<void>("install_update");
}

// --- the measurements ------------------------------------------------

/** The newest measurement of every metric. */
export function latestBenchmarks(): Promise<BenchmarkList> {
  return call<BenchmarkList>("latest_benchmarks");
}

/** The measurements of one metric, newest first. */
export function listBenchmarks(metric: string, scenario: string): Promise<BenchmarkList> {
  return call<BenchmarkList>("list_benchmarks", { metric, scenario });
}

/** The comparison of the game with the mod and without it. */
export function compareInGame(): Promise<InGameComparisons> {
  return call<InGameComparisons>("compare_in_game");
}

/** Import a TLauncher baseline produced by the local FPS collector. */
export function importTLauncherBaseline(samplesJson: string): Promise<TLauncherBaselineImport> {
  return call<TLauncherBaselineImport>("import_tlauncher_baseline", { samplesJson });
}

// --- the game --------------------------------------------------------

/** Start the game. */
export function launchGame(options: LaunchOptions): Promise<LaunchResult> {
  return call<LaunchResult>("launch_game", { options });
}

/** Completed interactive benchmark runs, newest first. */
export function listBenchmarkRuns(): Promise<BenchmarkRun[]> {
  return call<BenchmarkRun[]>("list_benchmark_runs");
}

/** The most recently created guided campaign, including completed campaigns. */
export function latestBenchmarkCampaign(): Promise<BenchmarkCampaign | null> {
  return call<BenchmarkCampaign | null>("latest_benchmark_campaign");
}

/** Accepted, excluded, and pending runs belonging to one guided campaign. */
export function listBenchmarkCampaignRuns(campaignId: string): Promise<BenchmarkRun[]> {
  return call<BenchmarkRun[]>("list_benchmark_campaign_runs", { campaignId });
}

/** Create a durable 30-pair JVM comparison campaign. */
export function createBenchmarkCampaign(input: {
  instanceId: string;
  scene: string;
  resolutionWidth: number;
  resolutionHeight: number;
}): Promise<BenchmarkCampaign> {
  return call<BenchmarkCampaign>("create_benchmark_campaign", input);
}

/** Cancel an active campaign while keeping its results. */
export function cancelBenchmarkCampaign(campaignId: string): Promise<void> {
  return call<void>("cancel_benchmark_campaign", { campaignId });
}

/** Review a completed campaign run. Excluded runs need a reason. */
export function reviewBenchmarkCampaignRun(
  runId: string,
  accepted: boolean,
  reason?: string,
): Promise<BenchmarkCampaign> {
  return call<BenchmarkCampaign>("review_benchmark_campaign_run", {
    runId,
    accepted,
    reason,
  });
}

/** Start the fixed measurement after the player enters the chosen scene. */
export function startBenchmarkMeasurement(scene: string): Promise<BenchmarkStatus> {
  return call<BenchmarkStatus>("start_benchmark_measurement", { scene });
}

/** Cancel the current fixed-window measurement without closing Minecraft. */
export function cancelBenchmarkMeasurement(): Promise<BenchmarkStatus> {
  return call<BenchmarkStatus>("cancel_benchmark_measurement");
}

/** Read progress and the current result of an interactive benchmark. */
export function benchmarkStatus(runId: string): Promise<BenchmarkStatus> {
  return call<BenchmarkStatus>("benchmark_status", { runId });
}

/** Stop the game. */
export function stopGame(): Promise<void> {
  return call<void>("stop_game");
}
