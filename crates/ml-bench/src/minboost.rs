//! Recommendations for Java heap settings based on repeatable game runs.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::stats::{Series, is_stable};

const MIN_RUNS_PER_HEAP: usize = 3;
const MAX_RELATIVE_SPREAD_PERCENT: f64 = 5.0;
const PERFORMANCE_TOLERANCE: f64 = 0.03;
const SYSTEM_MEMORY_RESERVE_MIB: u64 = 2048;
const HEAP_HEADROOM: f64 = 1.20;
const HEAP_STEP_MIB: f64 = 512.0;
const JVM_PROFILE_REQUIRED_PAIRS: usize = 30;
const JVM_PROFILE_SIGN_TEST_WINS: usize = 21;
const JVM_PROFILE_MIN_GAIN_PERCENT: f64 = 3.0;
const JVM_PROFILE_MAX_REGRESSION_PERCENT: f64 = 5.0;

/// Measurements from two runs in one JVM-profile comparison pair.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct JvmFlagPair {
    /// Run with the version's unmodified JVM flags.
    pub baseline: JvmFlagMeasurement,
    /// Run with the candidate JVM profile.
    pub candidate: JvmFlagMeasurement,
}

/// Game and startup metrics from one JVM-profile run.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct JvmFlagMeasurement {
    /// Mean FPS in the fixed in-game measurement window.
    pub average_fps: f64,
    /// 1% low FPS in the fixed in-game measurement window.
    pub one_percent_low_fps: f64,
    /// Time from launch request to the first game frame, in milliseconds.
    pub startup_ms: f64,
    /// Peak process resident memory, in mebibytes.
    pub peak_rss_mib: f64,
}

/// Evidence supporting an automatic JVM-profile choice.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct JvmFlagRecommendation {
    /// Number of matched runs compared.
    pub pairs: usize,
    /// Pairs where the candidate had higher average FPS.
    pub average_fps_wins: usize,
    /// Pairs where the candidate had higher 1% low FPS.
    pub one_percent_low_wins: usize,
    /// Median average-FPS improvement over the baseline, in percent.
    pub median_average_fps_gain_percent: f64,
    /// Median 1% low improvement over the baseline, in percent.
    pub median_one_percent_low_gain_percent: f64,
}

/// Recommend a candidate JVM profile only after 30 stable paired runs.
///
/// At least 21 of 30 pairs must improve both average FPS and 1% low. For
/// each metric this meets a one-sided exact sign-test threshold below 2.5%.
/// The medians must improve by at least three per cent, while startup and
/// process memory may regress by no more than five per cent. The caller must
/// provide pairs with identical scene, game, Java, hardware, mods and settings
/// other than the JVM-profile flags.
#[must_use]
pub fn recommend_jvm_profile(pairs: &[JvmFlagPair]) -> Option<JvmFlagRecommendation> {
    if pairs.len() < JVM_PROFILE_REQUIRED_PAIRS {
        return None;
    }
    let pairs = &pairs[pairs.len() - JVM_PROFILE_REQUIRED_PAIRS..];
    if pairs
        .iter()
        .any(|pair| !measurement_is_valid(&pair.baseline) || !measurement_is_valid(&pair.candidate))
    {
        return None;
    }
    let (baseline_average, candidate_average, baseline_low, candidate_low) =
        stable_fps_series(pairs)?;
    let average_fps_wins = pairs
        .iter()
        .filter(|pair| pair.candidate.average_fps > pair.baseline.average_fps)
        .count();
    let one_percent_low_wins = pairs
        .iter()
        .filter(|pair| pair.candidate.one_percent_low_fps > pair.baseline.one_percent_low_fps)
        .count();
    if average_fps_wins < JVM_PROFILE_SIGN_TEST_WINS
        || one_percent_low_wins < JVM_PROFILE_SIGN_TEST_WINS
    {
        return None;
    }
    let median_average_fps_gain_percent = median_gain(&candidate_average, &baseline_average)?;
    let median_one_percent_low_gain_percent = median_gain(&candidate_low, &baseline_low)?;
    if median_average_fps_gain_percent < JVM_PROFILE_MIN_GAIN_PERCENT
        || median_one_percent_low_gain_percent < JVM_PROFILE_MIN_GAIN_PERCENT
        || !resource_regressions_are_acceptable(pairs)?
    {
        return None;
    }

    Some(JvmFlagRecommendation {
        pairs: pairs.len(),
        average_fps_wins,
        one_percent_low_wins,
        median_average_fps_gain_percent,
        median_one_percent_low_gain_percent,
    })
}

fn measurement_is_valid(measurement: &JvmFlagMeasurement) -> bool {
    measurement.average_fps.is_finite()
        && measurement.average_fps > 0.0
        && measurement.one_percent_low_fps.is_finite()
        && measurement.one_percent_low_fps > 0.0
        && measurement.startup_ms.is_finite()
        && measurement.startup_ms > 0.0
        && measurement.peak_rss_mib.is_finite()
        && measurement.peak_rss_mib > 0.0
}

fn stable_fps_series(pairs: &[JvmFlagPair]) -> Option<(Series, Series, Series, Series)> {
    let baseline_average =
        Series::from_samples(pairs.iter().map(|pair| pair.baseline.average_fps).collect());
    let candidate_average = Series::from_samples(
        pairs
            .iter()
            .map(|pair| pair.candidate.average_fps)
            .collect(),
    );
    let baseline_low = Series::from_samples(
        pairs
            .iter()
            .map(|pair| pair.baseline.one_percent_low_fps)
            .collect(),
    );
    let candidate_low = Series::from_samples(
        pairs
            .iter()
            .map(|pair| pair.candidate.one_percent_low_fps)
            .collect(),
    );
    [
        &baseline_average,
        &candidate_average,
        &baseline_low,
        &candidate_low,
    ]
    .iter()
    .all(|series| is_stable(series, MAX_RELATIVE_SPREAD_PERCENT))
    .then_some((
        baseline_average,
        candidate_average,
        baseline_low,
        candidate_low,
    ))
}

fn median_gain(candidate: &Series, baseline: &Series) -> Option<f64> {
    let baseline_median = baseline.median()?;
    Some((candidate.median()? / baseline_median - 1.0) * 100.0)
}

fn resource_regressions_are_acceptable(pairs: &[JvmFlagPair]) -> Option<bool> {
    let baseline_startup =
        Series::from_samples(pairs.iter().map(|pair| pair.baseline.startup_ms).collect());
    let candidate_startup =
        Series::from_samples(pairs.iter().map(|pair| pair.candidate.startup_ms).collect());
    let baseline_rss = Series::from_samples(
        pairs
            .iter()
            .map(|pair| pair.baseline.peak_rss_mib)
            .collect(),
    );
    let candidate_rss = Series::from_samples(
        pairs
            .iter()
            .map(|pair| pair.candidate.peak_rss_mib)
            .collect(),
    );
    Some(
        median_gain(&candidate_startup, &baseline_startup)? <= JVM_PROFILE_MAX_REGRESSION_PERCENT
            && median_gain(&candidate_rss, &baseline_rss)? <= JVM_PROFILE_MAX_REGRESSION_PERCENT,
    )
}

/// One completed game run with an explicit maximum heap.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct HeapMeasurement {
    /// `-Xmx` in mebibytes.
    pub heap_limit_mib: u32,
    /// Mean FPS from the fixed measurement window.
    pub average_fps: f64,
    /// FPS of the slowest one per cent of measured frames.
    pub one_percent_low_fps: f64,
    /// Peak heap used by Minecraft, in mebibytes.
    pub peak_heap_mib: f64,
}

/// A measured recommendation for the selected hardware and game profile.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct HeapRecommendation {
    /// Suggested maximum heap in mebibytes.
    pub heap_limit_mib: u32,
    /// Median average FPS of the selected heap candidate.
    pub median_average_fps: f64,
    /// Median 1% low FPS of the selected heap candidate.
    pub median_one_percent_low_fps: f64,
    /// Runs used for each compared candidate.
    pub runs_for_candidate: usize,
    /// Number of stable, memory-safe candidates compared.
    pub candidates_compared: usize,
}

/// Recommend the smallest memory-safe heap within three per cent of the best
/// stable median FPS and 1% low, using at least three runs per candidate.
#[must_use]
pub fn recommend_heap(
    measurements: &[HeapMeasurement],
    total_physical_memory_mib: u64,
) -> Option<HeapRecommendation> {
    if total_physical_memory_mib <= SYSTEM_MEMORY_RESERVE_MIB {
        return None;
    }
    let max_heap = total_physical_memory_mib - SYSTEM_MEMORY_RESERVE_MIB;
    let mut grouped: BTreeMap<u32, Vec<&HeapMeasurement>> = BTreeMap::new();
    for measurement in measurements.iter().filter(|run| {
        run.heap_limit_mib > 0
            && run.average_fps.is_finite()
            && run.average_fps > 0.0
            && run.one_percent_low_fps.is_finite()
            && run.one_percent_low_fps > 0.0
            && run.peak_heap_mib.is_finite()
            && run.peak_heap_mib > 0.0
    }) {
        grouped
            .entry(measurement.heap_limit_mib)
            .or_default()
            .push(measurement);
    }

    let mut candidates = Vec::new();
    for (heap_limit_mib, runs) in grouped {
        if runs.len() < MIN_RUNS_PER_HEAP || u64::from(heap_limit_mib) > max_heap {
            continue;
        }
        let required_heap_mib = runs
            .iter()
            .map(|run| run.peak_heap_mib)
            .fold(0.0_f64, f64::max)
            * HEAP_HEADROOM;
        let rounded_required_mib = (required_heap_mib / HEAP_STEP_MIB).ceil() * HEAP_STEP_MIB;
        if f64::from(heap_limit_mib) < rounded_required_mib {
            continue;
        }
        let average_fps = Series::from_samples(runs.iter().map(|run| run.average_fps).collect());
        let one_percent_low_fps =
            Series::from_samples(runs.iter().map(|run| run.one_percent_low_fps).collect());
        if !is_stable(&average_fps, MAX_RELATIVE_SPREAD_PERCENT)
            || !is_stable(&one_percent_low_fps, MAX_RELATIVE_SPREAD_PERCENT)
        {
            continue;
        }
        candidates.push((
            heap_limit_mib,
            average_fps.median()?,
            one_percent_low_fps.median()?,
            runs.len(),
        ));
    }
    if candidates.len() < 2 {
        return None;
    }
    let best_average_fps = candidates
        .iter()
        .map(|candidate| candidate.1)
        .fold(0.0_f64, f64::max);
    let best_one_percent_low_fps = candidates
        .iter()
        .map(|candidate| candidate.2)
        .fold(0.0_f64, f64::max);
    let candidates_compared = candidates.len();
    candidates
        .into_iter()
        .filter(|candidate| {
            candidate.1 >= best_average_fps * (1.0 - PERFORMANCE_TOLERANCE)
                && candidate.2 >= best_one_percent_low_fps * (1.0 - PERFORMANCE_TOLERANCE)
        })
        .min_by_key(|candidate| candidate.0)
        .map(
            |(
                heap_limit_mib,
                median_average_fps,
                median_one_percent_low_fps,
                runs_for_candidate,
            )| {
                HeapRecommendation {
                    heap_limit_mib,
                    median_average_fps,
                    median_one_percent_low_fps,
                    runs_for_candidate,
                    candidates_compared,
                }
            },
        )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn flag_pair(candidate_wins: bool) -> JvmFlagPair {
        JvmFlagPair {
            baseline: JvmFlagMeasurement {
                average_fps: 100.0,
                one_percent_low_fps: 60.0,
                startup_ms: 10_000.0,
                peak_rss_mib: 4096.0,
            },
            candidate: JvmFlagMeasurement {
                average_fps: if candidate_wins { 104.0 } else { 99.5 },
                one_percent_low_fps: if candidate_wins { 62.4 } else { 59.7 },
                startup_ms: 10_100.0,
                peak_rss_mib: 4100.0,
            },
        }
    }

    #[test]
    fn recommends_a_jvm_profile_only_after_thirty_stable_pairs_with_significant_gains() {
        let pairs = (0..30)
            .map(|index| flag_pair(index < 21))
            .collect::<Vec<_>>();

        let recommendation = recommend_jvm_profile(&pairs).unwrap();

        assert_eq!(recommendation.pairs, 30);
        assert_eq!(recommendation.average_fps_wins, 21);
        assert_eq!(recommendation.one_percent_low_wins, 21);
        assert!(recommendation.median_average_fps_gain_percent >= 3.0);
        assert!(recommendation.median_one_percent_low_gain_percent >= 3.0);
    }

    #[test]
    fn does_not_recommend_a_profile_when_either_metric_misses_the_sign_test_threshold() {
        let pairs = (0..30)
            .map(|index| flag_pair(index < 20))
            .collect::<Vec<_>>();

        assert!(recommend_jvm_profile(&pairs).is_none());
    }

    #[test]
    fn does_not_recommend_a_profile_from_fewer_than_thirty_pairs() {
        let pairs = (0..29).map(|_| flag_pair(true)).collect::<Vec<_>>();

        assert!(recommend_jvm_profile(&pairs).is_none());
    }

    #[test]
    fn does_not_recommend_a_profile_that_slows_startup_or_uses_too_much_memory() {
        let mut pairs = (0..30).map(|_| flag_pair(true)).collect::<Vec<_>>();
        for pair in &mut pairs {
            pair.candidate.startup_ms = 10_600.0;
        }

        assert!(recommend_jvm_profile(&pairs).is_none());

        for pair in &mut pairs {
            pair.candidate.startup_ms = 10_100.0;
            pair.candidate.peak_rss_mib = 4400.0;
        }
        assert!(recommend_jvm_profile(&pairs).is_none());
    }

    fn sample(heap: u32, fps: f64, low: f64, peak: f64) -> HeapMeasurement {
        HeapMeasurement {
            heap_limit_mib: heap,
            average_fps: fps,
            one_percent_low_fps: low,
            peak_heap_mib: peak,
        }
    }

    #[test]
    fn recommendation_uses_the_smallest_heap_within_three_percent_of_best() {
        let samples = [
            sample(3072, 62.0, 42.0, 2200.0),
            sample(3072, 62.2, 42.2, 2210.0),
            sample(3072, 61.9, 41.9, 2205.0),
            sample(4096, 65.0, 43.0, 2800.0),
            sample(4096, 65.1, 43.1, 2810.0),
            sample(4096, 64.9, 42.9, 2790.0),
            sample(5120, 66.0, 43.0, 3600.0),
            sample(5120, 66.1, 43.1, 3610.0),
            sample(5120, 65.9, 42.9, 3590.0),
        ];

        let recommendation = recommend_heap(&samples, 16 * 1024).unwrap();
        assert_eq!(recommendation.heap_limit_mib, 4096);
        assert_eq!(recommendation.candidates_compared, 3);
        assert_eq!(recommendation.runs_for_candidate, 3);
    }

    #[test]
    fn recommendation_waits_for_multiple_repeated_heap_candidates() {
        let samples = [
            sample(4096, 65.0, 43.0, 2800.0),
            sample(4096, 65.1, 43.1, 2810.0),
            sample(4096, 64.9, 42.9, 2790.0),
        ];
        assert!(recommend_heap(&samples, 16 * 1024).is_none());
    }

    #[test]
    fn recommendation_rejects_noisy_candidates_and_heap_that_exceeds_memory_budget() {
        let noisy = [
            sample(4096, 45.0, 30.0, 2500.0),
            sample(4096, 65.0, 43.0, 2800.0),
            sample(4096, 85.0, 56.0, 2810.0),
            sample(6144, 66.0, 44.0, 5000.0),
            sample(6144, 66.1, 44.1, 5010.0),
            sample(6144, 65.9, 43.9, 4990.0),
        ];
        assert!(recommend_heap(&noisy, 8 * 1024).is_none());
    }
}
