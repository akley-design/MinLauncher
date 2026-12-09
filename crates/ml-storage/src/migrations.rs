//! Database schema and migrations.
//!
//! Migrations are plain SQL statements applied in order. Each migration has a
//! monotonically increasing version; the applied version is recorded in
//! `schema_migrations`, so opening an existing database is cheap (one query)
//! and opening a fresh one replays the whole history.

/// Name of the table that records which migrations have been applied.
pub const MIGRATION_TABLE: &str = "schema_migrations";

/// A single forward-only migration.
pub struct Migration {
    /// Version number, applied in ascending order.
    pub version: i64,
    /// Human readable name, stored for diagnostics.
    pub name: &'static str,
    /// SQL statements executed inside a single transaction.
    pub sql: &'static str,
}

/// Every migration, in the order they must be applied.
pub const MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "core_schema",
        sql: r"
    -- Generic key/value store for launcher state that does not deserve a
    -- table of its own (last selected version, cached manifest ETag, ...).
    CREATE TABLE app_meta (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );

    -- Known Minecraft versions. One row per version id, whether or not the
    -- version has been installed locally.
    CREATE TABLE versions (
        id               TEXT PRIMARY KEY,
        kind             TEXT NOT NULL,
        release_time     TEXT,
        java_component   TEXT,
        java_major       INTEGER,
        main_class       TEXT,
        asset_index_id   TEXT,
        asset_index_sha1 TEXT,
        asset_index_size INTEGER,
        client_sha1      TEXT,
        client_size      INTEGER,
        json_sha1        TEXT,
        json_path        TEXT,
        installed        INTEGER NOT NULL DEFAULT 0,
        updated_at       TEXT NOT NULL
    );
    CREATE INDEX idx_versions_kind ON versions(kind);

    -- Asset indexes, one row per (version, index) pair.
    CREATE TABLE asset_indexes (
        version_id   TEXT NOT NULL,
        index_id     TEXT NOT NULL,
        sha1         TEXT NOT NULL,
        size         INTEGER NOT NULL,
        total_size   INTEGER NOT NULL,
        object_count INTEGER NOT NULL,
        PRIMARY KEY (version_id, index_id)
    );

    -- Individual asset objects. The primary key is the content hash, which
    -- makes the store content-addressed: the same object is never stored
    -- twice, and a partially completed download can be resumed safely.
    CREATE TABLE asset_objects (
        version_id  TEXT NOT NULL,
        hash        TEXT NOT NULL,
        size        INTEGER NOT NULL,
        local_path  TEXT NOT NULL,
        verified_at TEXT NOT NULL,
        PRIMARY KEY (version_id, hash)
    );
    CREATE INDEX idx_asset_objects_version ON asset_objects(version_id);

    -- Resolved libraries for a version, after rule evaluation.
    CREATE TABLE libraries (
        version_id    TEXT NOT NULL,
        name          TEXT NOT NULL,
        classifier    TEXT NOT NULL DEFAULT '',
        is_native     INTEGER NOT NULL DEFAULT 0,
        artifact_path TEXT NOT NULL,
        sha1          TEXT,
        size          INTEGER,
        download_url  TEXT,
        rules_json    TEXT,
        PRIMARY KEY (version_id, name, classifier)
    );
    CREATE INDEX idx_libraries_version ON libraries(version_id);

    -- Download queue and its progress. Survives a launcher restart, so an
    -- interrupted installation can resume instead of starting over.
    CREATE TABLE downloads (
        url         TEXT PRIMARY KEY,
        sha1        TEXT,
        size        INTEGER,
        target_path TEXT NOT NULL,
        state       TEXT NOT NULL,
        bytes_done  INTEGER NOT NULL DEFAULT 0,
        attempts    INTEGER NOT NULL DEFAULT 0,
        error       TEXT,
        updated_at  TEXT NOT NULL
    );
    CREATE INDEX idx_downloads_state ON downloads(state);

    -- Player accounts. Access tokens live in the encrypted secrets file,
    -- never in this table.
    CREATE TABLE accounts (
        id          TEXT PRIMARY KEY,
        uuid        TEXT NOT NULL,
        username    TEXT NOT NULL,
        kind        TEXT NOT NULL,
        uuid_prefix TEXT NOT NULL,
        selected    INTEGER NOT NULL DEFAULT 0,
        created_at  TEXT NOT NULL,
        last_used   TEXT
    );

    -- User-created game instances.
    CREATE TABLE instances (
        id         TEXT PRIMARY KEY,
        version_id TEXT NOT NULL,
        name       TEXT NOT NULL,
        game_dir   TEXT NOT NULL,
        java_path  TEXT,
        jvm_args   TEXT,
        created_at TEXT NOT NULL
    );
    CREATE INDEX idx_instances_version ON instances(version_id);

    -- Mods installed into an instance. The rows belong to the instance, so
    -- deleting an instance takes its mods with it.
    CREATE TABLE instance_mods (
        instance_id TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
        mod_id      TEXT NOT NULL,
        version     TEXT,
        enabled     INTEGER NOT NULL DEFAULT 1,
        source      TEXT,
        PRIMARY KEY (instance_id, mod_id)
    );

    -- Downloaded Java runtimes.
    CREATE TABLE jres (
        component  TEXT NOT NULL,
        platform   TEXT NOT NULL,
        version    TEXT NOT NULL,
        path       TEXT NOT NULL,
        status     TEXT NOT NULL,
        size       INTEGER,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (component, platform)
    );

    -- Benchmark results, one row per measurement series.
    CREATE TABLE benchmarks (
        id         TEXT PRIMARY KEY,
        suite      TEXT NOT NULL,
        metric     TEXT NOT NULL,
        scenario   TEXT NOT NULL,
        samples    INTEGER NOT NULL,
        p50        REAL NOT NULL,
        p95        REAL NOT NULL,
        p99        REAL NOT NULL,
        mean       REAL NOT NULL,
        stddev     REAL NOT NULL,
        unit       TEXT NOT NULL,
        created_at TEXT NOT NULL,
        meta_json  TEXT
    );
    CREATE INDEX idx_benchmarks_metric ON benchmarks(metric, scenario);
    CREATE INDEX idx_benchmarks_created ON benchmarks(created_at);
    ",
    },
    Migration {
        version: 2,
        name: "download_tasks",
        sql: r"
    -- The task an entry belongs to: the version that is being installed,
    -- or the runtime. The screen of the queue shows one row per task
    -- instead of one row per file, and a file without a task belongs to
    -- no task at all — the rows that were written before this column
    -- existed.
    ALTER TABLE downloads ADD COLUMN task TEXT;
    ",
    },
    Migration {
        version: 3,
        name: "launcher_nickname_claims",
        sql: r"
    CREATE TABLE nickname_claims (
        account_id TEXT PRIMARY KEY,
        nickname TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('reserved', 'conflict', 'release_pending')),
        updated_at TEXT NOT NULL
    );
    ",
    },
    Migration {
        version: 4,
        name: "interactive_benchmark_runs",
        sql: r"
    CREATE TABLE benchmark_runs (
        id                    TEXT PRIMARY KEY,
        instance_id           TEXT,
        game_version          TEXT NOT NULL,
        scene                 TEXT NOT NULL,
        loader                TEXT NOT NULL,
        java_version          TEXT NOT NULL,
        resolution_width      INTEGER NOT NULL,
        resolution_height     INTEGER NOT NULL,
        graphics_profile      TEXT NOT NULL,
        mods_fingerprint      TEXT NOT NULL,
        options_fingerprint   TEXT NOT NULL,
        compatibility_key    TEXT NOT NULL,
        average_fps           REAL NOT NULL,
        one_percent_low_fps   REAL NOT NULL,
        peak_rss_mib          REAL NOT NULL,
        peak_heap_mib         REAL NOT NULL,
        startup_ms            REAL NOT NULL,
        frames                INTEGER NOT NULL,
        hardware_json         TEXT NOT NULL,
        created_at            TEXT NOT NULL
    );
    CREATE INDEX idx_benchmark_runs_created ON benchmark_runs(created_at DESC);
    ",
    },
    Migration {
        version: 5,
        name: "benchmark_heap_limit",
        sql: r"ALTER TABLE benchmark_runs ADD COLUMN heap_limit_mib INTEGER;",
    },
    Migration {
        version: 6,
        name: "benchmark_jvm_profile_comparison",
        sql: r"
    ALTER TABLE benchmark_runs ADD COLUMN flags_profile TEXT NOT NULL DEFAULT 'unknown';
    ALTER TABLE benchmark_runs ADD COLUMN comparison_key TEXT NOT NULL DEFAULT '';
    ",
    },
    Migration {
        version: 7,
        name: "reviewable_benchmark_campaign_runs",
        sql: r"
    ALTER TABLE benchmark_runs ADD COLUMN campaign_id TEXT;
    ALTER TABLE benchmark_runs ADD COLUMN campaign_pair_index INTEGER CHECK (campaign_pair_index IS NULL OR campaign_pair_index >= 0);
    ALTER TABLE benchmark_runs ADD COLUMN is_valid INTEGER NOT NULL DEFAULT 1 CHECK (is_valid IN (0, 1));
    ALTER TABLE benchmark_runs ADD COLUMN invalid_reason TEXT;
    CREATE INDEX idx_benchmark_runs_campaign ON benchmark_runs(campaign_id, campaign_pair_index);
    ",
    },
    Migration {
        version: 8,
        name: "resumable_benchmark_campaigns",
        sql: r"
    CREATE TABLE benchmark_campaigns (
        id TEXT PRIMARY KEY,
        instance_id TEXT NOT NULL,
        game_version TEXT NOT NULL,
        scene TEXT NOT NULL,
        resolution_width INTEGER NOT NULL CHECK (resolution_width BETWEEN 320 AND 7680),
        resolution_height INTEGER NOT NULL CHECK (resolution_height BETWEEN 200 AND 4320),
        mods_fingerprint TEXT NOT NULL,
        options_fingerprint TEXT NOT NULL,
        graphics_profile TEXT NOT NULL,
        next_run_index INTEGER NOT NULL DEFAULT 0 CHECK (next_run_index BETWEEN 0 AND 60),
        status TEXT NOT NULL CHECK (status IN ('active', 'complete', 'cancelled')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX idx_benchmark_campaign_single_active
        ON benchmark_campaigns(status) WHERE status = 'active';
    CREATE INDEX idx_benchmark_campaign_created ON benchmark_campaigns(created_at DESC);
    ",
    },
    Migration {
        version: 9,
        name: "server_list",
        sql: r"
    -- The servers the player keeps in the launcher. The address is
    -- unique without case: two entries for one server would be two
    -- pings of the same machine.
    CREATE TABLE servers (
        id         TEXT PRIMARY KEY,
        name       TEXT NOT NULL,
        address    TEXT NOT NULL,
        favorite   INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX idx_servers_address ON servers(address COLLATE NOCASE);
    ",
    },
];

/// The schema version a freshly created database ends up at.
#[must_use]
pub fn latest_version() -> i64 {
    MIGRATIONS.last().map_or(0, |m| m.version)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrations_are_contiguous_and_ordered() {
        for (expected, migration) in (1..).zip(MIGRATIONS.iter()) {
            assert_eq!(
                migration.version, expected,
                "migration `{}` is out of order",
                migration.name
            );
        }
    }

    #[test]
    fn latest_version_matches_last_migration() {
        assert_eq!(latest_version(), MIGRATIONS.last().unwrap().version);
    }
}
