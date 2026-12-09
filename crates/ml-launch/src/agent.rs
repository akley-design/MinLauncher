//! Reading the report of the profiling agent.
//!
//! The agent writes a small JSON document while the game runs, and once
//! more when it ends. The launcher reads it after the game is over, and
//! turns the numbers in it into the measurements of the metrics M5, M6
//! and M8.
//!
//! The document is flat on purpose: the agent must not depend on
//! anything that can fail to load, and the launcher must not have to
//! guess what the fields mean.
//!
//! A missing report is not a failure. The game may have been started
//! without the agent, or the agent may have failed — it says so in the
//! report itself, but the report of a failed agent is still a report,
//! and a game that was not measured is a game that was not measured.

use std::path::Path;

use serde::{Deserialize, Serialize};

/// The report of a run of the agent.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AgentReport {
    /// When the agent was attached, in nanoseconds.
    #[serde(default)]
    pub agent_started_at_nanos: i64,
    /// How long the game has been running, in nanoseconds.
    #[serde(default)]
    pub uptime_nanos: i64,
    /// How long after JVM start the first frame was presented, in milliseconds.
    #[serde(default)]
    pub first_frame_after_jvm_ms: Option<f64>,
    /// How many frames were measured.
    #[serde(default)]
    pub frames: u64,
    /// The average frame rate, in frames a second.
    #[serde(default)]
    pub average_fps: f64,
    /// The average frame time, in milliseconds.
    #[serde(default)]
    pub average_frametime_ms: f64,
    /// The 99th percentile of the frame time, in milliseconds.
    #[serde(default)]
    pub p99_frametime_ms: f64,
    /// The 95th percentile of the frame time, in milliseconds.
    #[serde(default)]
    pub p95_frametime_ms: f64,
    /// The 50th percentile of the frame time, in milliseconds.
    #[serde(default)]
    pub p50_frametime_ms: f64,
    /// The average of the slowest one per cent of the frames, in
    /// milliseconds.
    #[serde(default)]
    pub one_percent_low_ms: f64,
    /// The memory the game uses, in mebibytes.
    #[serde(default)]
    pub heap_used_mib: f64,
    /// The player-started fixed-window measurement, when enabled for this run.
    #[serde(default)]
    pub benchmark_window: Option<AgentBenchmarkWindow>,
    /// Whether the frames were counted at all.
    #[serde(default)]
    pub frames_counted: bool,
    /// What the agent has to say about the run.
    #[serde(default)]
    pub notes: Vec<String>,
    /// What went wrong while the agent worked.
    #[serde(default)]
    pub failures: Vec<String>,
}

/// Progress and measurements of the player's fixed benchmark window.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AgentBenchmarkWindow {
    /// `waiting`, `warmup`, `measuring`, `complete`, or `cancelled`.
    pub phase: String,
    /// Milliseconds left in the warm-up phase.
    #[serde(default)]
    pub warmup_remaining_ms: f64,
    /// Elapsed milliseconds in the measurement phase.
    #[serde(default)]
    pub measurement_elapsed_ms: f64,
    /// Total measurement duration in milliseconds.
    #[serde(default)]
    pub duration_ms: f64,
    /// Frames included in the measurement window.
    #[serde(default)]
    pub frames: u64,
    /// Average FPS in the measurement window.
    #[serde(default)]
    pub average_fps: f64,
    /// Average frame time of the slowest one per cent of frames.
    #[serde(default)]
    pub one_percent_low_ms: f64,
    /// Peak Java heap during the window.
    #[serde(default)]
    pub peak_heap_mib: f64,
    /// Whether the fixed measurement window reached its end.
    #[serde(default)]
    pub complete: bool,
}

impl AgentReport {
    /// Whether the report holds a usable measurement.
    ///
    /// A report without frames says nothing about how the game runs,
    /// even when the agent itself did not fail: the game may simply
    /// not use the library the agent knows how to watch.
    #[must_use]
    pub fn is_usable(&self) -> bool {
        self.frames_counted && self.frames > 0
    }

    /// The frame time of the metric M6, in milliseconds.
    ///
    /// M6 is the 99th percentile of the frame time, so the percentile
    /// reported by the agent is used when it is finite and positive.
    /// Older reports may carry only the one per cent low; that value
    /// is the fallback.
    #[must_use]
    pub fn frametime_ms(&self) -> f64 {
        if self.p99_frametime_ms.is_finite() && self.p99_frametime_ms > 0.0 {
            self.p99_frametime_ms
        } else {
            self.one_percent_low_ms
        }
    }

    /// The average FPS of the slowest one per cent of measured frames.
    ///
    /// The agent defines its 1% low as the average frame time of that
    /// slowest group, so the comparable FPS value is its reciprocal.
    #[must_use]
    pub fn one_percent_low_fps(&self) -> Option<f64> {
        let frame_time_ms = self.frametime_ms();
        if frame_time_ms.is_finite() && frame_time_ms > 0.0 {
            Some(1000.0 / frame_time_ms)
        } else {
            None
        }
    }
}

/// Read the report of the agent.
///
/// Returns `None` when the report is missing or cannot be read. The
/// document is written by a process that may have been killed, so a
/// half-written file is possible in principle — the agent writes it
/// atomically, but a launcher that reads it at the wrong moment must
/// not fall over.
#[must_use]
pub fn read_report(path: &Path) -> Option<AgentReport> {
    let bytes = std::fs::read(path).ok()?;
    serde_json::from_slice(&bytes).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = r#"{
  "agent_started_at_nanos": 48826054101100,
  "uptime_nanos": 2031442800,
  "first_frame_after_jvm_ms": 178.25,
  "frames": 119,
  "average_fps": 60.673668,
  "average_frametime_ms": 16.481614,
  "p99_frametime_ms": 17.850600,
  "p95_frametime_ms": 17.507900,
  "p50_frametime_ms": 16.547800,
  "one_percent_low_ms": 17.869300,
  "heap_used_mib": 512.5,
  "frames_counted": true,
  "notes": ["the agent is attached"],
  "failures": []
}"#;

    #[test]
    fn the_report_of_a_run_is_read() {
        let report: AgentReport = serde_json::from_str(SAMPLE).unwrap();

        assert_eq!(report.frames, 119);
        assert_eq!(report.first_frame_after_jvm_ms, Some(178.25));
        assert!((report.average_fps - 60.673_668).abs() < 1e-6);
        assert!((report.average_frametime_ms - 16.481_614).abs() < 1e-6);
        assert!((report.heap_used_mib - 512.5).abs() < 1e-9);
        assert!(report.frames_counted);
        assert_eq!(report.failures, Vec::<String>::new());
    }

    #[test]
    fn a_report_without_frames_is_not_usable() {
        let report: AgentReport =
            serde_json::from_str(r#"{"frames": 0, "frames_counted": false}"#).unwrap();

        assert!(!report.is_usable());
    }

    #[test]
    fn a_report_with_frames_is_usable() {
        let report: AgentReport =
            serde_json::from_str(r#"{"frames": 10, "frames_counted": true}"#).unwrap();

        assert!(report.is_usable());
    }

    #[test]
    fn the_percentile_is_the_frametime_of_the_metric() {
        let report: AgentReport = serde_json::from_str(SAMPLE).unwrap();

        assert!((report.frametime_ms() - 17.8506).abs() < 1e-6);
    }

    #[test]
    fn the_low_is_used_when_there_is_no_percentile() {
        let report: AgentReport =
            serde_json::from_str(r#"{"p99_frametime_ms": 0.0, "one_percent_low_ms": 17.5}"#)
                .unwrap();

        assert!((report.frametime_ms() - 17.5).abs() < 1e-9);
    }

    #[test]
    fn the_low_is_used_when_the_percentile_is_not_finite() {
        let mut report: AgentReport = serde_json::from_str(SAMPLE).unwrap();
        report.p99_frametime_ms = f64::NAN;

        assert!((report.frametime_ms() - 17.8693).abs() < 1e-6);
    }

    #[test]
    fn one_percent_low_fps_is_the_inverse_of_the_metric_frametime() {
        let report: AgentReport = serde_json::from_str(SAMPLE).unwrap();

        assert_eq!(report.one_percent_low_fps(), Some(1000.0 / 17.8506));
    }

    #[test]
    fn a_report_without_positive_frame_times_has_no_one_percent_low_fps() {
        let report: AgentReport =
            serde_json::from_str(r#"{"one_percent_low_ms": 0.0, "p99_frametime_ms": 0.0}"#)
                .unwrap();

        assert_eq!(report.one_percent_low_fps(), None);

        let mut report: AgentReport = serde_json::from_str(SAMPLE).unwrap();
        report.p99_frametime_ms = f64::INFINITY;
        report.one_percent_low_ms = 0.0;

        assert_eq!(report.one_percent_low_fps(), None);
    }

    #[test]
    fn a_missing_report_is_not_a_failure() {
        assert_eq!(read_report(Path::new("/does/not/exist.json")), None);
    }

    #[test]
    fn a_broken_report_is_not_a_failure() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("report.json");
        std::fs::write(&path, b"{ this is not json").unwrap();

        assert_eq!(read_report(&path), None);
    }

    #[test]
    fn a_report_is_read_from_the_disk() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("report.json");
        std::fs::write(&path, SAMPLE).unwrap();

        let report = read_report(&path).expect("the report was not read");
        assert_eq!(report.frames, 119);
    }

    #[test]
    fn a_report_without_the_new_fields_is_still_read() {
        // The agent of an older build does not know about every field.
        // The launcher has to be able to read its report anyway.
        let report: AgentReport = serde_json::from_str(r#"{"frames": 3}"#).unwrap();

        assert_eq!(report.frames, 3);
        assert!(!report.frames_counted);
        assert_eq!(report.first_frame_after_jvm_ms, None);
        assert_eq!(report.benchmark_window, None);
    }

    #[test]
    fn a_fixed_window_report_is_read_independently_of_session_totals() {
        let report: AgentReport = serde_json::from_str(
            r#"{"frames": 9000, "average_fps": 90.0, "benchmark_window": {
                "phase": "complete", "measurement_elapsed_ms": 30000,
                "duration_ms": 30000, "frames": 2400, "average_fps": 80.0,
                "one_percent_low_ms": 20.0, "peak_heap_mib": 1024.0,
                "complete": true
            }}"#,
        )
        .unwrap();

        let window = report.benchmark_window.unwrap();
        assert_eq!(window.phase, "complete");
        assert_eq!(window.frames, 2400);
        assert_eq!(window.average_fps, 80.0);
        assert_eq!(window.one_percent_low_ms, 20.0);
        assert!(window.complete);
    }
}
