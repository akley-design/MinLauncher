//! Repository for benchmark results.
//!
//! Measurements are kept so that the "at least 20% faster than the
//! reference launcher" claim can be re-checked on demand instead of being
//! a one-off assertion in a pull request description.

use rusqlite::{OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use ml_core::Result;

use crate::db::{PooledConnection, SqlitePool, now_iso8601};
use crate::repo::storage_error;

/// One stored measurement series.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BenchmarkRecord {
    /// Unique identifier of the series.
    pub id: String,
    /// Benchmark suite the measurement belongs to.
    pub suite: String,
    /// Metric name, e.g. `launcher_cold_start`.
    pub metric: String,
    /// Scenario the metric was measured in, e.g. `26.3`.
    pub scenario: String,
    /// How many samples the series contains.
    pub samples: i64,
    /// Median.
    pub p50: f64,
    /// 95th percentile.
    pub p95: f64,
    /// 99th percentile.
    pub p99: f64,
    /// Arithmetic mean.
    pub mean: f64,
    /// Standard deviation.
    pub stddev: f64,
    /// Unit of the measurement, e.g. `ms`.
    pub unit: String,
    /// When the series was recorded, ISO-8601.
    pub created_at: String,
    /// Free-form JSON metadata (host details, git revision, ...).
    pub meta_json: Option<String>,
}

/// One completed interactive game benchmark. Each row is a run, so a later
/// measurement never replaces an earlier result.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BenchmarkRun {
    /// UUID assigned before the game starts.
    pub id: String,
    /// Managed instance used for the run, when one was selected.
    pub instance_id: Option<String>,
    /// Minecraft version.
    pub game_version: String,
    /// Player supplied name for the world and camera position.
    pub scene: String,
    /// Loader family (`vanilla`, `fabric`, `forge`, or `neoforge`).
    pub loader: String,
    /// Java runtime version.
    pub java_version: String,
    /// Resolution used for the game window.
    pub resolution_width: u32,
    /// Resolution used for the game window.
    pub resolution_height: u32,
    /// `MinLauncher` graphics profile.
    pub graphics_profile: String,
    /// Fingerprint of the installed mod files.
    pub mods_fingerprint: String,
    /// Fingerprint of Minecraft's graphics options.
    pub options_fingerprint: String,
    /// Hash of every setting that must match before two runs are compared.
    pub compatibility_key: String,
    /// Effective measured JVM flags profile, or `unknown` for old runs.
    #[serde(default = "unknown_flags_profile")]
    pub flags_profile: String,
    /// Compatibility fingerprint which ignores only the measured profile flag.
    #[serde(default)]
    pub comparison_key: String,
    /// Guided A/B campaign identifier, when this run belongs to one.
    #[serde(default)]
    pub campaign_id: Option<String>,
    /// Zero-based pair number inside the guided campaign.
    #[serde(default)]
    pub campaign_pair_index: Option<u32>,
    /// Reviewed runs alone may influence `MinBoost` recommendations.
    #[serde(default = "valid_by_default")]
    pub is_valid: bool,
    /// Player supplied explanation for excluding a completed run.
    #[serde(default)]
    pub invalid_reason: Option<String>,
    /// Mean FPS during the fixed measurement window.
    pub average_fps: f64,
    /// FPS reciprocal of the mean frame time of the slowest one per cent.
    pub one_percent_low_fps: f64,
    /// Peak process working set sampled outside the JVM, in MiB.
    pub peak_rss_mib: f64,
    /// Peak Java heap sampled by the agent, in MiB.
    pub peak_heap_mib: f64,
    /// Launcher preparation plus JVM start to first frame, in milliseconds.
    pub startup_ms: f64,
    /// Number of frames in the 30-second window.
    pub frames: u64,
    /// Local, non-identifying hardware facts as JSON.
    pub hardware_json: String,
    /// Run completion time in ISO-8601.
    pub created_at: String,
    /// Explicit maximum Java heap used by this run, when the launcher set one.
    pub heap_limit_mib: Option<u32>,
}

/// One resumable 30-pair JVM comparison campaign.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BenchmarkCampaign {
    /// Unique campaign identifier.
    pub id: String,
    /// Managed instance frozen when the campaign starts.
    pub instance_id: String,
    /// Minecraft version frozen when the campaign starts.
    pub game_version: String,
    /// Name of the world and camera position used for every run.
    pub scene: String,
    /// Fixed game-window width.
    pub resolution_width: u32,
    /// Fixed game-window height.
    pub resolution_height: u32,
    /// Mod-file fingerprint captured before the first run.
    pub mods_fingerprint: String,
    /// Minecraft graphics-options fingerprint captured before the first run.
    pub options_fingerprint: String,
    /// Launcher graphics profile captured before the first run.
    pub graphics_profile: String,
    /// Index of the next run, from 0 through 60.
    pub next_run_index: u32,
    /// `active`, `complete`, or `cancelled`.
    pub status: String,
    /// Campaign creation time in ISO-8601.
    pub created_at: String,
    /// Last campaign state update in ISO-8601.
    pub updated_at: String,
}

impl BenchmarkCampaign {
    /// The JVM profile expected for the next run, with pair order alternated.
    #[must_use]
    pub fn next_profile(&self) -> Option<&'static str> {
        campaign_profile_for_step(self.next_run_index)
    }
}

fn unknown_flags_profile() -> String {
    "unknown".to_string()
}

fn valid_by_default() -> bool {
    true
}

impl BenchmarkRecord {
    /// Create a record with the current timestamp.
    #[must_use]
    pub fn new(
        id: impl Into<String>,
        suite: impl Into<String>,
        metric: impl Into<String>,
        scenario: impl Into<String>,
        samples: i64,
        unit: impl Into<String>,
    ) -> Self {
        Self {
            id: id.into(),
            suite: suite.into(),
            metric: metric.into(),
            scenario: scenario.into(),
            samples,
            p50: 0.0,
            p95: 0.0,
            p99: 0.0,
            mean: 0.0,
            stddev: 0.0,
            unit: unit.into(),
            created_at: now_iso8601(),
            meta_json: None,
        }
    }
}

/// Reads and writes benchmark results.
#[derive(Debug, Clone)]
pub struct BenchmarkRepo {
    pool: SqlitePool,
}

impl BenchmarkRepo {
    /// Create a repository backed by the given pool.
    #[must_use]
    pub fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    fn conn(&self) -> Result<PooledConnection> {
        crate::db::connection(&self.pool)
    }

    /// Store a measurement series.
    pub fn insert(&self, record: &BenchmarkRecord) -> Result<()> {
        let conn = self.conn()?;
        conn.execute(
            "INSERT INTO benchmarks (
                 id, suite, metric, scenario, samples,
                 p50, p95, p99, mean, stddev, unit, created_at, meta_json
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
             ON CONFLICT(id) DO UPDATE SET
                 suite = excluded.suite,
                 metric = excluded.metric,
                 scenario = excluded.scenario,
                 samples = excluded.samples,
                 p50 = excluded.p50,
                 p95 = excluded.p95,
                 p99 = excluded.p99,
                 mean = excluded.mean,
                 stddev = excluded.stddev,
                 unit = excluded.unit,
                 meta_json = excluded.meta_json",
            params![
                record.id,
                record.suite,
                record.metric,
                record.scenario,
                record.samples,
                record.p50,
                record.p95,
                record.p99,
                record.mean,
                record.stddev,
                record.unit,
                record.created_at,
                record.meta_json,
            ],
        )
        .map_err(|e| storage_error("cannot insert benchmark", &e))?;
        Ok(())
    }

    /// Insert one completed interactive run without replacing an older run.
    pub fn insert_run(&self, run: &BenchmarkRun) -> Result<()> {
        let conn = self.conn()?;
        conn.execute(
            "INSERT INTO benchmark_runs (
                 id, instance_id, game_version, scene, loader, java_version,
                 resolution_width, resolution_height, graphics_profile,
                 mods_fingerprint, options_fingerprint, compatibility_key, average_fps,
                 one_percent_low_fps, peak_rss_mib, peak_heap_mib, startup_ms,
                 frames, hardware_json, created_at, heap_limit_mib, flags_profile,
                 comparison_key, campaign_id, campaign_pair_index, is_valid, invalid_reason
             ) VALUES (
                 ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10,
                 ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23,
                 ?24, ?25, ?26, ?27
             )",
            params![
                run.id,
                run.instance_id,
                run.game_version,
                run.scene,
                run.loader,
                run.java_version,
                i64::from(run.resolution_width),
                i64::from(run.resolution_height),
                run.graphics_profile,
                run.mods_fingerprint,
                run.options_fingerprint,
                run.compatibility_key,
                run.average_fps,
                run.one_percent_low_fps,
                run.peak_rss_mib,
                run.peak_heap_mib,
                run.startup_ms,
                i64::try_from(run.frames).unwrap_or(i64::MAX),
                run.hardware_json,
                run.created_at,
                run.heap_limit_mib.map(i64::from),
                run.flags_profile,
                run.comparison_key,
                run.campaign_id,
                run.campaign_pair_index.map(i64::from),
                run.is_valid,
                run.invalid_reason,
            ],
        )
        .map_err(|error| storage_error("cannot insert benchmark run", &error))?;
        Ok(())
    }

    /// Save a campaign before any measured runs begin.
    pub fn create_campaign(&self, campaign: &BenchmarkCampaign) -> Result<()> {
        if campaign.next_run_index != 0 || campaign.status != "active" {
            return Err(ml_core::Error::Storage(
                "a new benchmark campaign must be active at run zero".into(),
            ));
        }
        let conn = self.conn()?;
        conn.execute(
            "INSERT INTO benchmark_campaigns (
                 id, instance_id, game_version, scene, resolution_width,
                 resolution_height, mods_fingerprint, options_fingerprint,
                 graphics_profile, next_run_index, status, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0, 'active', ?10, ?11)",
            params![
                campaign.id,
                campaign.instance_id,
                campaign.game_version,
                campaign.scene,
                i64::from(campaign.resolution_width),
                i64::from(campaign.resolution_height),
                campaign.mods_fingerprint,
                campaign.options_fingerprint,
                campaign.graphics_profile,
                campaign.created_at,
                campaign.updated_at,
            ],
        )
        .map_err(|error| storage_error("cannot create benchmark campaign", &error))?;
        Ok(())
    }

    /// Read the active campaign, if one is in progress.
    pub fn active_campaign(&self) -> Result<Option<BenchmarkCampaign>> {
        let conn = self.conn()?;
        conn.query_row(
            "SELECT id, instance_id, game_version, scene, resolution_width,
                    resolution_height, mods_fingerprint, options_fingerprint,
                    graphics_profile, next_run_index, status, created_at, updated_at
             FROM benchmark_campaigns WHERE status = 'active'
             ORDER BY created_at DESC, id DESC LIMIT 1",
            [],
            row_to_campaign,
        )
        .optional()
        .map_err(|error| storage_error("cannot read active benchmark campaign", &error))
    }

    /// Read one campaign by identifier.
    pub fn get_campaign(&self, campaign_id: &str) -> Result<Option<BenchmarkCampaign>> {
        let conn = self.conn()?;
        conn.query_row(
            "SELECT id, instance_id, game_version, scene, resolution_width,
                    resolution_height, mods_fingerprint, options_fingerprint,
                    graphics_profile, next_run_index, status, created_at, updated_at
             FROM benchmark_campaigns WHERE id = ?1",
            [campaign_id],
            row_to_campaign,
        )
        .optional()
        .map_err(|error| storage_error("cannot read benchmark campaign", &error))
    }

    /// Read the newest campaign, including a completed or cancelled one.
    pub fn latest_campaign(&self) -> Result<Option<BenchmarkCampaign>> {
        let conn = self.conn()?;
        conn.query_row(
            "SELECT id, instance_id, game_version, scene, resolution_width,
                    resolution_height, mods_fingerprint, options_fingerprint,
                    graphics_profile, next_run_index, status, created_at, updated_at
             FROM benchmark_campaigns ORDER BY created_at DESC, id DESC LIMIT 1",
            [],
            row_to_campaign,
        )
        .optional()
        .map_err(|error| storage_error("cannot read latest benchmark campaign", &error))
    }

    /// Mark an active campaign as cancelled without deleting its measurements.
    pub fn cancel_campaign(&self, campaign_id: &str) -> Result<()> {
        let conn = self.conn()?;
        let changed = conn
            .execute(
                "UPDATE benchmark_campaigns SET status = 'cancelled', updated_at = ?2
                 WHERE id = ?1 AND status = 'active'",
                params![campaign_id, now_iso8601()],
            )
            .map_err(|error| storage_error("cannot cancel benchmark campaign", &error))?;
        if changed == 0 {
            return Err(ml_core::Error::Storage(
                "the benchmark campaign is missing or is no longer active".into(),
            ));
        }
        Ok(())
    }

    /// Read completed, excluded, and pending runs for one campaign.
    pub fn list_runs_for_campaign(
        &self,
        campaign_id: &str,
        limit: usize,
    ) -> Result<Vec<BenchmarkRun>> {
        let conn = self.conn()?;
        let mut statement = conn
            .prepare(
                "SELECT id, instance_id, game_version, scene, loader, java_version,
                        resolution_width, resolution_height, graphics_profile,
                        mods_fingerprint, options_fingerprint, compatibility_key, average_fps,
                        one_percent_low_fps, peak_rss_mib, peak_heap_mib, startup_ms,
                        frames, hardware_json, created_at, heap_limit_mib, flags_profile,
                        comparison_key, campaign_id, campaign_pair_index, is_valid, invalid_reason
                 FROM benchmark_runs WHERE campaign_id = ?1
                 ORDER BY created_at DESC, id DESC LIMIT ?2",
            )
            .map_err(|error| storage_error("cannot prepare campaign runs query", &error))?;
        let rows = statement
            .query_map(
                params![campaign_id, i64::try_from(limit).unwrap_or(i64::MAX)],
                row_to_run,
            )
            .map_err(|error| storage_error("cannot query campaign runs", &error))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| storage_error("cannot read campaign runs", &error))
    }

    /// Accept or exclude the current campaign run and advance it atomically.
    pub fn review_campaign_run(
        &self,
        run_id: &str,
        accepted: bool,
        reason: Option<&str>,
    ) -> Result<BenchmarkCampaign> {
        let reason = validate_campaign_review_reason(accepted, reason)?;
        let mut conn = self.conn()?;
        let transaction = conn
            .transaction()
            .map_err(|error| storage_error("cannot start benchmark review", &error))?;
        let (run, campaign) = load_campaign_review(&transaction, run_id)?;

        if accepted && run.is_valid {
            transaction
                .commit()
                .map_err(|error| storage_error("cannot finish repeated campaign review", &error))?;
            return Ok(campaign);
        }
        let (expected_pair, expected_profile) = validate_campaign_review_slot(&campaign, &run)?;

        if !accepted {
            return exclude_campaign_run(
                transaction,
                run_id,
                &run,
                campaign,
                reason.expect("excluded runs require a validated reason"),
            );
        }

        validate_accepted_campaign_run(
            &transaction,
            &run,
            &campaign,
            expected_pair,
            expected_profile,
        )?;
        accept_campaign_run(transaction, run_id, campaign)
    }

    /// Mark one completed run as accepted or excluded from recommendations.
    pub fn set_run_validity(
        &self,
        run_id: &str,
        is_valid: bool,
        invalid_reason: Option<&str>,
    ) -> Result<()> {
        let reason = if is_valid {
            None
        } else {
            let reason = invalid_reason
                .map(str::trim)
                .filter(|value| !value.is_empty());
            let Some(reason) = reason else {
                return Err(ml_core::Error::Storage(
                    "an excluded benchmark run needs a reason".into(),
                ));
            };
            if reason.len() > 240 || reason.chars().any(char::is_control) {
                return Err(ml_core::Error::Storage(
                    "the benchmark exclusion reason must be 1 to 240 visible characters".into(),
                ));
            }
            Some(reason)
        };
        let conn = self.conn()?;
        let changed = conn
            .execute(
                "UPDATE benchmark_runs SET is_valid = ?2, invalid_reason = ?3
                 WHERE id = ?1 AND campaign_id IS NULL",
                params![run_id, is_valid, reason],
            )
            .map_err(|error| storage_error("cannot review benchmark run", &error))?;
        if changed == 0 {
            let is_campaign_run: bool = conn
                .query_row(
                    "SELECT EXISTS (SELECT 1 FROM benchmark_runs WHERE id = ?1 AND campaign_id IS NOT NULL)",
                    [run_id],
                    |row| row.get(0),
                )
                .map_err(|error| storage_error("cannot check benchmark run ownership", &error))?;
            return Err(ml_core::Error::Storage(if is_campaign_run {
                "campaign runs must be reviewed through their campaign".into()
            } else {
                "the benchmark run no longer exists".into()
            }));
        }
        Ok(())
    }

    /// Read the newest completed interactive runs.
    pub fn list_runs(&self, limit: usize) -> Result<Vec<BenchmarkRun>> {
        let conn = self.conn()?;
        let mut statement = conn
            .prepare(
                "SELECT id, instance_id, game_version, scene, loader, java_version,
                        resolution_width, resolution_height, graphics_profile,
                        mods_fingerprint, options_fingerprint, compatibility_key, average_fps,
                        one_percent_low_fps, peak_rss_mib, peak_heap_mib, startup_ms,
                        frames, hardware_json, created_at, heap_limit_mib, flags_profile,
                        comparison_key, campaign_id, campaign_pair_index, is_valid, invalid_reason
                 FROM benchmark_runs ORDER BY created_at DESC, id DESC LIMIT ?1",
            )
            .map_err(|error| storage_error("cannot prepare benchmark runs query", &error))?;
        let rows = statement
            .query_map([i64::try_from(limit).unwrap_or(i64::MAX)], row_to_run)
            .map_err(|error| storage_error("cannot query benchmark runs", &error))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| storage_error("cannot read benchmark runs", &error))
    }

    /// Read the newest completed runs for one managed instance.
    pub fn list_runs_for_instance(
        &self,
        instance_id: &str,
        limit: usize,
    ) -> Result<Vec<BenchmarkRun>> {
        let conn = self.conn()?;
        let mut statement = conn
            .prepare(
                "SELECT id, instance_id, game_version, scene, loader, java_version,
                        resolution_width, resolution_height, graphics_profile,
                        mods_fingerprint, options_fingerprint, compatibility_key, average_fps,
                        one_percent_low_fps, peak_rss_mib, peak_heap_mib, startup_ms,
                        frames, hardware_json, created_at, heap_limit_mib, flags_profile,
                        comparison_key, campaign_id, campaign_pair_index, is_valid, invalid_reason
                 FROM benchmark_runs WHERE instance_id = ?1
                 ORDER BY created_at DESC, id DESC LIMIT ?2",
            )
            .map_err(|error| {
                storage_error("cannot prepare instance benchmark runs query", &error)
            })?;
        let rows = statement
            .query_map(
                params![instance_id, i64::try_from(limit).unwrap_or(i64::MAX)],
                row_to_run,
            )
            .map_err(|error| storage_error("cannot query instance benchmark runs", &error))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| storage_error("cannot read instance benchmark runs", &error))
    }

    /// List the series recorded for a metric and scenario, newest first.
    pub fn list(&self, metric: &str, scenario: &str) -> Result<Vec<BenchmarkRecord>> {
        let conn = self.conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, suite, metric, scenario, samples, p50, p95, p99, mean, stddev, unit, created_at, meta_json
                 FROM benchmarks WHERE metric = ?1 AND scenario = ?2
                 ORDER BY created_at DESC, id ASC",
            )
            .map_err(|e| storage_error("cannot prepare statement", &e))?;
        let rows = stmt
            .query_map(params![metric, scenario], row_to_record)
            .map_err(|e| storage_error("cannot query benchmarks", &e))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| storage_error("cannot read benchmarks", &e))
    }

    /// The scenarios a metric was measured in.
    ///
    /// A metric can be measured in more than one scenario: the game is
    /// measured with the mod and without it, and the two live side by
    /// side under different scenarios.
    pub fn scenarios(&self, metric: &str) -> Result<Vec<String>> {
        let conn = self.conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT DISTINCT scenario FROM benchmarks
                 WHERE metric = ?1
                 ORDER BY scenario ASC",
            )
            .map_err(|e| storage_error("cannot prepare statement", &e))?;
        let rows = stmt
            .query_map(params![metric], |row| row.get::<_, String>(0))
            .map_err(|e| storage_error("cannot query benchmarks", &e))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| storage_error("cannot read benchmarks", &e))
    }

    /// The most recent series recorded for a metric and scenario.
    pub fn latest(&self, metric: &str, scenario: &str) -> Result<Option<BenchmarkRecord>> {
        let conn = self.conn()?;
        let row = conn
            .query_row(
                "SELECT id, suite, metric, scenario, samples, p50, p95, p99, mean, stddev, unit, created_at, meta_json
                 FROM benchmarks WHERE metric = ?1 AND scenario = ?2
                 ORDER BY created_at DESC, id ASC LIMIT 1",
                params![metric, scenario],
                row_to_record,
            )
            .optional()
            .map_err(|e| storage_error("cannot read benchmark", &e))?;
        Ok(row)
    }

    /// Keep only the `keep` most recent series of a metric, deleting the rest.
    pub fn prune(&self, metric: &str, keep: usize) -> Result<usize> {
        let conn = self.conn()?;
        let removed = conn
            .execute(
                "DELETE FROM benchmarks WHERE id IN (
                     SELECT id FROM benchmarks WHERE metric = ?1
                     ORDER BY created_at DESC, id ASC LIMIT -1 OFFSET ?2
                 )",
                params![metric, i64::try_from(keep).unwrap_or(i64::MAX)],
            )
            .map_err(|e| storage_error("cannot prune benchmarks", &e))?;
        Ok(removed)
    }
}

fn validate_campaign_review_reason(accepted: bool, reason: Option<&str>) -> Result<Option<&str>> {
    if accepted {
        return Ok(None);
    }
    let reason = reason
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| {
            ml_core::Error::Storage("an excluded benchmark run needs a reason".into())
        })?;
    if reason.len() > 240 || reason.chars().any(char::is_control) {
        return Err(ml_core::Error::Storage(
            "the benchmark exclusion reason must be 1 to 240 visible characters".into(),
        ));
    }
    Ok(Some(reason))
}

fn load_campaign_review(
    transaction: &rusqlite::Transaction<'_>,
    run_id: &str,
) -> Result<(BenchmarkRun, BenchmarkCampaign)> {
    let run = transaction
        .query_row(
            "SELECT id, instance_id, game_version, scene, loader, java_version,
                    resolution_width, resolution_height, graphics_profile,
                    mods_fingerprint, options_fingerprint, compatibility_key, average_fps,
                    one_percent_low_fps, peak_rss_mib, peak_heap_mib, startup_ms,
                    frames, hardware_json, created_at, heap_limit_mib, flags_profile,
                    comparison_key, campaign_id, campaign_pair_index, is_valid, invalid_reason
             FROM benchmark_runs WHERE id = ?1",
            [run_id],
            row_to_run,
        )
        .optional()
        .map_err(|error| storage_error("cannot read campaign run for review", &error))?
        .ok_or_else(|| ml_core::Error::Storage("the benchmark run no longer exists".into()))?;
    let campaign_id = run
        .campaign_id
        .as_deref()
        .ok_or_else(|| ml_core::Error::Storage("the run is not part of a campaign".into()))?;
    let campaign = transaction
        .query_row(
            "SELECT id, instance_id, game_version, scene, resolution_width,
                    resolution_height, mods_fingerprint, options_fingerprint,
                    graphics_profile, next_run_index, status, created_at, updated_at
             FROM benchmark_campaigns WHERE id = ?1",
            [campaign_id],
            row_to_campaign,
        )
        .optional()
        .map_err(|error| storage_error("cannot read campaign during review", &error))?
        .ok_or_else(|| ml_core::Error::Storage("the benchmark campaign no longer exists".into()))?;
    Ok((run, campaign))
}

fn validate_campaign_review_slot(
    campaign: &BenchmarkCampaign,
    run: &BenchmarkRun,
) -> Result<(u32, &'static str)> {
    if campaign.status != "active" || campaign.next_run_index >= 60 {
        return Err(ml_core::Error::Storage(
            "the benchmark campaign is no longer accepting runs".into(),
        ));
    }
    let expected_pair = campaign.next_run_index / 2;
    let expected_profile = campaign_profile_for_step(campaign.next_run_index)
        .expect("active campaigns always have a next profile");
    if run.campaign_pair_index != Some(expected_pair) || run.flags_profile != expected_profile {
        return Err(ml_core::Error::Storage(
            "the benchmark run does not match the campaign's current slot".into(),
        ));
    }
    Ok((expected_pair, expected_profile))
}

fn exclude_campaign_run(
    transaction: rusqlite::Transaction<'_>,
    run_id: &str,
    run: &BenchmarkRun,
    campaign: BenchmarkCampaign,
    reason: &str,
) -> Result<BenchmarkCampaign> {
    if run.is_valid {
        return Err(ml_core::Error::Storage(
            "an accepted benchmark run cannot be excluded".into(),
        ));
    }
    if run.invalid_reason.is_some() {
        return Err(ml_core::Error::Storage(
            "this benchmark attempt was already excluded; start a retry".into(),
        ));
    }
    transaction
        .execute(
            "UPDATE benchmark_runs SET is_valid = 0, invalid_reason = ?2 WHERE id = ?1",
            params![run_id, reason],
        )
        .map_err(|error| storage_error("cannot exclude campaign run", &error))?;
    transaction
        .commit()
        .map_err(|error| storage_error("cannot save campaign review", &error))?;
    Ok(campaign)
}

fn validate_accepted_campaign_run(
    transaction: &rusqlite::Transaction<'_>,
    run: &BenchmarkRun,
    campaign: &BenchmarkCampaign,
    expected_pair: u32,
    expected_profile: &str,
) -> Result<()> {
    if run.invalid_reason.is_some() {
        return Err(ml_core::Error::Storage(
            "an excluded benchmark attempt cannot be accepted; start a retry".into(),
        ));
    }
    if run.instance_id.as_deref() != Some(campaign.instance_id.as_str())
        || run.game_version != campaign.game_version
        || run.scene != campaign.scene
        || run.resolution_width != campaign.resolution_width
        || run.resolution_height != campaign.resolution_height
        || run.mods_fingerprint != campaign.mods_fingerprint
        || run.options_fingerprint != campaign.options_fingerprint
        || run.graphics_profile != campaign.graphics_profile
    {
        return Err(ml_core::Error::Storage(
            "the benchmark run no longer matches the campaign configuration".into(),
        ));
    }
    ensure_campaign_slot_available(transaction, campaign, expected_pair, expected_profile)?;
    ensure_campaign_hardware_matches(transaction, run, campaign)
}

fn ensure_campaign_slot_available(
    transaction: &rusqlite::Transaction<'_>,
    campaign: &BenchmarkCampaign,
    expected_pair: u32,
    expected_profile: &str,
) -> Result<()> {
    let accepted_in_slot: bool = transaction
        .query_row(
            "SELECT EXISTS (
                 SELECT 1 FROM benchmark_runs
                 WHERE campaign_id = ?1 AND campaign_pair_index = ?2
                   AND flags_profile = ?3 AND is_valid = 1
             )",
            params![campaign.id, i64::from(expected_pair), expected_profile],
            |row| row.get(0),
        )
        .map_err(|error| storage_error("cannot check accepted campaign slot", &error))?;
    if accepted_in_slot {
        return Err(ml_core::Error::Storage(
            "this campaign slot already has an accepted run".into(),
        ));
    }
    Ok(())
}

fn ensure_campaign_hardware_matches(
    transaction: &rusqlite::Transaction<'_>,
    run: &BenchmarkRun,
    campaign: &BenchmarkCampaign,
) -> Result<()> {
    let previous: Option<(String, Option<String>, String)> = transaction
        .query_row(
            "SELECT comparison_key, instance_id, hardware_json FROM benchmark_runs
             WHERE campaign_id = ?1 AND is_valid = 1
             ORDER BY created_at ASC, id ASC LIMIT 1",
            [&campaign.id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(|error| storage_error("cannot compare campaign hardware", &error))?;
    let current_hardware = stable_hardware_identity(&run.hardware_json).ok_or_else(|| {
        ml_core::Error::Storage(
            "the benchmark run is missing stable CPU and memory identity".into(),
        )
    })?;
    if let Some((comparison_key, instance_id, hardware_json)) = previous {
        let hardware_matches = stable_hardware_identity(&hardware_json)
            .is_some_and(|previous| current_hardware == previous);
        if run.comparison_key != comparison_key
            || run.instance_id != instance_id
            || !hardware_matches
        {
            return Err(ml_core::Error::Storage(
                "the benchmark run uses a different game or hardware configuration".into(),
            ));
        }
    }
    Ok(())
}

fn accept_campaign_run(
    transaction: rusqlite::Transaction<'_>,
    run_id: &str,
    mut campaign: BenchmarkCampaign,
) -> Result<BenchmarkCampaign> {
    transaction
        .execute(
            "UPDATE benchmark_runs SET is_valid = 1, invalid_reason = NULL WHERE id = ?1",
            [run_id],
        )
        .map_err(|error| storage_error("cannot accept campaign run", &error))?;
    campaign.next_run_index += 1;
    campaign.status = if campaign.next_run_index == 60 {
        "complete".into()
    } else {
        "active".into()
    };
    campaign.updated_at = now_iso8601();
    transaction
        .execute(
            "UPDATE benchmark_campaigns SET next_run_index = ?2, status = ?3, updated_at = ?4
             WHERE id = ?1 AND status = 'active'",
            params![
                campaign.id,
                i64::from(campaign.next_run_index),
                campaign.status,
                campaign.updated_at,
            ],
        )
        .map_err(|error| storage_error("cannot advance benchmark campaign", &error))?;
    transaction
        .commit()
        .map_err(|error| storage_error("cannot save accepted campaign run", &error))?;
    Ok(campaign)
}

fn row_to_run(row: &Row<'_>) -> rusqlite::Result<BenchmarkRun> {
    Ok(BenchmarkRun {
        id: row.get(0)?,
        instance_id: row.get(1)?,
        game_version: row.get(2)?,
        scene: row.get(3)?,
        loader: row.get(4)?,
        java_version: row.get(5)?,
        resolution_width: u32::try_from(row.get::<_, i64>(6)?).unwrap_or_default(),
        resolution_height: u32::try_from(row.get::<_, i64>(7)?).unwrap_or_default(),
        graphics_profile: row.get(8)?,
        mods_fingerprint: row.get(9)?,
        options_fingerprint: row.get(10)?,
        compatibility_key: row.get(11)?,
        average_fps: row.get(12)?,
        one_percent_low_fps: row.get(13)?,
        peak_rss_mib: row.get(14)?,
        peak_heap_mib: row.get(15)?,
        startup_ms: row.get(16)?,
        frames: u64::try_from(row.get::<_, i64>(17)?).unwrap_or_default(),
        hardware_json: row.get(18)?,
        created_at: row.get(19)?,
        heap_limit_mib: row
            .get::<_, Option<i64>>(20)?
            .and_then(|value| u32::try_from(value).ok()),
        flags_profile: row.get(21)?,
        comparison_key: row.get(22)?,
        campaign_id: row.get(23)?,
        campaign_pair_index: row
            .get::<_, Option<i64>>(24)?
            .and_then(|value| u32::try_from(value).ok()),
        is_valid: row.get(25)?,
        invalid_reason: row.get(26)?,
    })
}

fn row_to_campaign(row: &Row<'_>) -> rusqlite::Result<BenchmarkCampaign> {
    Ok(BenchmarkCampaign {
        id: row.get(0)?,
        instance_id: row.get(1)?,
        game_version: row.get(2)?,
        scene: row.get(3)?,
        resolution_width: u32::try_from(row.get::<_, i64>(4)?).unwrap_or_default(),
        resolution_height: u32::try_from(row.get::<_, i64>(5)?).unwrap_or_default(),
        mods_fingerprint: row.get(6)?,
        options_fingerprint: row.get(7)?,
        graphics_profile: row.get(8)?,
        next_run_index: u32::try_from(row.get::<_, i64>(9)?).unwrap_or_default(),
        status: row.get(10)?,
        created_at: row.get(11)?,
        updated_at: row.get(12)?,
    })
}

fn campaign_profile_for_step(run_index: u32) -> Option<&'static str> {
    if run_index >= 60 {
        return None;
    }
    let within_pair = run_index % 2;
    let reverse = (run_index / 2) % 2 == 1;
    match (within_pair, reverse) {
        (0, false) | (1, true) => Some("default"),
        (1, false) | (0, true) => Some("measured"),
        _ => None,
    }
}

fn stable_hardware_identity(raw: &str) -> Option<String> {
    let mut value: Value = serde_json::from_str(raw).ok()?;
    let object = value.as_object_mut()?;
    object.remove("available_memory_mib");
    let has_stable_identity = object
        .get("os")
        .and_then(Value::as_str)
        .is_some_and(|value| !value.trim().is_empty())
        && object
            .get("architecture")
            .and_then(Value::as_str)
            .is_some_and(|value| !value.trim().is_empty())
        && object
            .get("cpu_threads")
            .and_then(Value::as_u64)
            .is_some_and(|value| value > 0)
        && object
            .get("cpu_model")
            .and_then(Value::as_str)
            .is_some_and(|value| !value.trim().is_empty())
        && object
            .get("total_memory_mib")
            .and_then(Value::as_u64)
            .is_some_and(|value| value > 0);
    if !has_stable_identity {
        return None;
    }
    serde_json::to_string(&value).ok()
}

fn row_to_record(row: &Row<'_>) -> rusqlite::Result<BenchmarkRecord> {
    Ok(BenchmarkRecord {
        id: row.get(0)?,
        suite: row.get(1)?,
        metric: row.get(2)?,
        scenario: row.get(3)?,
        samples: row.get(4)?,
        p50: row.get(5)?,
        p95: row.get(6)?,
        p99: row.get(7)?,
        mean: row.get(8)?,
        stddev: row.get(9)?,
        unit: row.get(10)?,
        created_at: row.get(11)?,
        meta_json: row.get(12)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;

    fn repo() -> (Database, BenchmarkRepo) {
        let db = Database::open_in_memory().unwrap();
        let repo = BenchmarkRepo::new(db.pool().clone());
        (db, repo)
    }

    fn record(id: &str) -> BenchmarkRecord {
        let mut r = BenchmarkRecord::new(id, "launcher", "cold_start", "26.3", 30, "ms");
        r.p50 = 120.0;
        r.p95 = 180.0;
        r.p99 = 200.0;
        r.mean = 130.0;
        r.stddev = 15.0;
        r
    }

    fn campaign_fixture() -> (BenchmarkCampaign, BenchmarkRun) {
        let created_at = now_iso8601();
        let campaign = BenchmarkCampaign {
            id: "campaign-one".into(),
            instance_id: "instance-one".into(),
            game_version: "1.21.1".into(),
            scene: "same-world / village overlook".into(),
            resolution_width: 1920,
            resolution_height: 1080,
            mods_fingerprint: "mods-a".into(),
            options_fingerprint: "options-a".into(),
            graphics_profile: "original".into(),
            next_run_index: 0,
            status: "active".into(),
            created_at: created_at.clone(),
            updated_at: created_at.clone(),
        };
        let run = BenchmarkRun {
            id: "campaign-run-one".into(),
            instance_id: Some("instance-one".into()),
            game_version: "1.21.1".into(),
            scene: "same-world / village overlook".into(),
            loader: "fabric".into(),
            java_version: "21.0.7".into(),
            resolution_width: 1920,
            resolution_height: 1080,
            graphics_profile: "original".into(),
            mods_fingerprint: "mods-a".into(),
            options_fingerprint: "options-a".into(),
            compatibility_key: "same-settings".into(),
            flags_profile: "default".into(),
            comparison_key: "same-comparison".into(),
            campaign_id: Some(campaign.id.clone()),
            campaign_pair_index: Some(0),
            is_valid: false,
            invalid_reason: None,
            average_fps: 120.0,
            one_percent_low_fps: 75.0,
            peak_rss_mib: 2048.0,
            peak_heap_mib: 1024.0,
            startup_ms: 5500.0,
            frames: 3600,
            hardware_json: r#"{"os":"windows","architecture":"x86_64","cpu_threads":8,"cpu_model":"Test CPU","total_memory_mib":16384,"gpu_adapters":null}"#.into(),
            created_at,
            heap_limit_mib: Some(4096),
        };
        (campaign, run)
    }

    #[test]
    fn insert_and_read_back() {
        let (_db, repo) = repo();
        repo.insert(&record("a")).unwrap();
        let read = repo.latest("cold_start", "26.3").unwrap().unwrap();
        assert_eq!(read.id, "a");
        assert_eq!(read.p50, 120.0);
        assert_eq!(read.unit, "ms");
    }

    #[test]
    fn scenarios_are_independent() {
        let (_db, repo) = repo();
        repo.insert(&record("a")).unwrap();
        assert!(repo.latest("cold_start", "1.20.5").unwrap().is_none());
    }

    #[test]
    fn the_scenarios_of_a_metric_are_told_apart() {
        let (_db, repo) = repo();
        repo.insert(&record("a")).unwrap();

        let mut other = record("b");
        other.id = "launcher/cold_start/27.1".into();
        other.scenario = "27.1".into();
        repo.insert(&other).unwrap();

        let mut foreign = record("c");
        foreign.id = "launcher/warm_start/26.3".into();
        foreign.metric = "warm_start".into();
        repo.insert(&foreign).unwrap();

        assert_eq!(repo.scenarios("cold_start").unwrap(), vec!["26.3", "27.1"]);
    }

    #[test]
    fn prune_keeps_the_newest() {
        let (_db, repo) = repo();
        for index in 0..5 {
            let mut r = record(&format!("r{index}"));
            r.created_at = format!("2026-10-{:02}T00:00:00+00:00", index + 1);
            repo.insert(&r).unwrap();
        }
        assert_eq!(repo.list("cold_start", "26.3").unwrap().len(), 5);
        assert_eq!(repo.prune("cold_start", 2).unwrap(), 3);
        assert_eq!(repo.list("cold_start", "26.3").unwrap().len(), 2);
    }

    #[test]
    fn interactive_runs_keep_a_unique_history() {
        let (_db, repo) = repo();
        let mut run = BenchmarkRun {
            id: "run-one".into(),
            instance_id: Some("instance-one".into()),
            game_version: "1.20.1".into(),
            scene: "test-world / spawn".into(),
            loader: "fabric".into(),
            java_version: "21.0.7".into(),
            resolution_width: 1920,
            resolution_height: 1080,
            graphics_profile: "original".into(),
            mods_fingerprint: "mods-a".into(),
            options_fingerprint: "options-a".into(),
            compatibility_key: "same-settings".into(),
            flags_profile: "default".into(),
            comparison_key: "same-comparison".into(),
            campaign_id: None,
            campaign_pair_index: None,
            is_valid: true,
            invalid_reason: None,
            average_fps: 120.0,
            one_percent_low_fps: 75.0,
            peak_rss_mib: 2048.0,
            peak_heap_mib: 1024.0,
            startup_ms: 5500.0,
            frames: 3600,
            hardware_json: r#"{"os":"windows","architecture":"x86_64","cpu_threads":8,"cpu_model":"Test CPU","total_memory_mib":16384,"gpu_adapters":null}"#.into(),
            created_at: now_iso8601(),
            heap_limit_mib: Some(4096),
        };
        repo.insert_run(&run).unwrap();

        run.id = "run-two".into();
        run.average_fps = 121.0;
        repo.insert_run(&run).unwrap();

        run.id = "other-instance".into();
        run.instance_id = Some("instance-two".into());
        repo.insert_run(&run).unwrap();

        let runs = repo.list_runs(10).unwrap();
        assert_eq!(runs.len(), 3);
        assert!(
            runs.iter()
                .any(|saved| (saved.average_fps - 120.0).abs() < 1e-9)
        );
        assert!(
            runs.iter()
                .any(|saved| (saved.average_fps - 121.0).abs() < 1e-9)
        );
        assert!(runs.iter().all(|saved| saved.heap_limit_mib == Some(4096)));
        assert!(runs.iter().all(|saved| saved.flags_profile == "default"));
        assert!(
            runs.iter()
                .all(|saved| saved.comparison_key == "same-comparison")
        );
        assert_eq!(
            repo.list_runs_for_instance("instance-one", 10)
                .unwrap()
                .len(),
            2
        );
    }

    #[test]
    fn standalone_runs_can_be_excluded_with_a_reason() {
        let (_db, repo) = repo();
        let run = BenchmarkRun {
            id: "campaign-run-one".into(),
            instance_id: Some("instance-one".into()),
            game_version: "1.21.1".into(),
            scene: "same-world / village overlook".into(),
            loader: "fabric".into(),
            java_version: "21.0.7".into(),
            resolution_width: 1920,
            resolution_height: 1080,
            graphics_profile: "original".into(),
            mods_fingerprint: "mods-a".into(),
            options_fingerprint: "options-a".into(),
            compatibility_key: "same-settings".into(),
            flags_profile: "default".into(),
            comparison_key: "same-comparison".into(),
            campaign_id: None,
            campaign_pair_index: None,
            is_valid: true,
            invalid_reason: None,
            average_fps: 120.0,
            one_percent_low_fps: 75.0,
            peak_rss_mib: 2048.0,
            peak_heap_mib: 1024.0,
            startup_ms: 5500.0,
            frames: 3600,
            hardware_json: r#"{"os":"windows","architecture":"x86_64","cpu_threads":8,"cpu_model":"Test CPU","total_memory_mib":16384,"gpu_adapters":null}"#.into(),
            created_at: now_iso8601(),
            heap_limit_mib: Some(4096),
        };
        repo.insert_run(&run).unwrap();

        let initial = repo.list_runs_for_instance("instance-one", 10).unwrap();
        assert!(initial[0].is_valid);
        assert_eq!(initial[0].campaign_id, None);
        assert_eq!(initial[0].campaign_pair_index, None);

        repo.set_run_validity(
            "campaign-run-one",
            false,
            Some("camera moved during measurement"),
        )
        .unwrap();
        let rejected = repo.list_runs_for_instance("instance-one", 10).unwrap();
        assert!(!rejected[0].is_valid);
        assert_eq!(
            rejected[0].invalid_reason.as_deref(),
            Some("camera moved during measurement")
        );
    }

    #[test]
    fn campaign_review_rejection_and_acceptance_are_atomic() {
        let (_db, repo) = repo();
        let (campaign, mut run) = campaign_fixture();
        repo.create_campaign(&campaign).unwrap();
        repo.insert_run(&run).unwrap();
        assert!(
            repo.set_run_validity("campaign-run-one", true, None)
                .is_err()
        );

        let excluded = repo
            .review_campaign_run("campaign-run-one", false, Some("camera moved"))
            .unwrap();
        assert_eq!(excluded.next_run_index, 0);
        assert_eq!(excluded.status, "active");
        assert_eq!(
            repo.list_runs_for_campaign("campaign-one", 10).unwrap()[0]
                .invalid_reason
                .as_deref(),
            Some("camera moved")
        );

        run.id = "campaign-run-two".into();
        run.invalid_reason = None;
        repo.insert_run(&run).unwrap();
        let accepted = repo
            .review_campaign_run("campaign-run-two", true, None)
            .unwrap();
        assert_eq!(accepted.next_run_index, 1);
        assert_eq!(
            repo.review_campaign_run("campaign-run-two", true, None)
                .unwrap()
                .next_run_index,
            1
        );
        assert!(
            repo.list_runs_for_campaign("campaign-one", 10)
                .unwrap()
                .iter()
                .find(|run| run.id == "campaign-run-two")
                .is_some_and(|run| run.is_valid)
        );
    }

    #[test]
    fn campaign_review_rejects_incompatible_runs_without_advancing() {
        let (_db, repo) = repo();
        let (campaign, mut run) = campaign_fixture();
        repo.create_campaign(&campaign).unwrap();

        repo.insert_run(&run).unwrap();
        assert_eq!(
            repo.review_campaign_run("campaign-run-one", true, None)
                .unwrap()
                .next_run_index,
            1
        );

        run.id = "campaign-run-two".into();
        run.flags_profile = "measured".into();
        run.campaign_pair_index = Some(0);
        run.invalid_reason = None;
        repo.insert_run(&run).unwrap();
        assert_eq!(
            repo.review_campaign_run("campaign-run-two", true, None)
                .unwrap()
                .next_run_index,
            2
        );

        run.id = "campaign-run-three".into();
        run.flags_profile = "measured".into();
        run.campaign_pair_index = Some(1);
        run.comparison_key = "changed-settings".into();
        run.invalid_reason = None;
        repo.insert_run(&run).unwrap();
        assert!(
            repo.review_campaign_run("campaign-run-three", true, None)
                .is_err()
        );
        assert_eq!(
            repo.get_campaign("campaign-one")
                .unwrap()
                .unwrap()
                .next_run_index,
            2
        );
    }

    #[test]
    fn campaign_profile_order_alternates_between_adjacent_pairs() {
        assert_eq!(campaign_profile_for_step(0), Some("default"));
        assert_eq!(campaign_profile_for_step(1), Some("measured"));
        assert_eq!(campaign_profile_for_step(2), Some("measured"));
        assert_eq!(campaign_profile_for_step(3), Some("default"));
        assert_eq!(campaign_profile_for_step(59), Some("default"));
        assert_eq!(campaign_profile_for_step(60), None);
    }

    #[test]
    fn campaign_hardware_identity_requires_stable_facts_and_ignores_free_memory() {
        let first = stable_hardware_identity(
            r#"{"os":"windows","architecture":"x86_64","cpu_threads":8,"cpu_model":"Test CPU","total_memory_mib":16384,"available_memory_mib":8000}"#,
        );
        let second = stable_hardware_identity(
            r#"{"os":"windows","architecture":"x86_64","cpu_threads":8,"cpu_model":"Test CPU","total_memory_mib":16384,"available_memory_mib":4000}"#,
        );

        assert_eq!(first, second);
        assert!(stable_hardware_identity("{}").is_none());
    }
}
