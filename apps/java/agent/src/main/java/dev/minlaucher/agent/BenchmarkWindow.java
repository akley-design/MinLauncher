package dev.minlaucher.agent;

/**
 * A fixed warm-up and measurement window started by the player.
 *
 * <p>The launcher asks the player to enter the same world and set the
 * same view before starting this window. Frames before the end of the
 * warm-up are excluded from the result.
 */
final class BenchmarkWindow {

    enum Phase {
        WAITING,
        WARMUP,
        MEASURING,
        COMPLETE,
        CANCELLED
    }

    private final long warmupNanos;
    private final long durationNanos;
    private final FrameStatistics statistics = new FrameStatistics();

    private Phase phase = Phase.WAITING;
    private long measurementStartsAt;
    private long measurementEndsAt;
    private double peakHeapMib;

    BenchmarkWindow(long warmupNanos, long durationNanos) {
        if (warmupNanos < 0L || durationNanos <= 0L) {
            throw new IllegalArgumentException("the benchmark window has invalid timing");
        }
        this.warmupNanos = warmupNanos;
        this.durationNanos = durationNanos;
    }

    synchronized void start(long now) {
        if (phase != Phase.WAITING) {
            return;
        }
        measurementStartsAt = now + warmupNanos;
        measurementEndsAt = measurementStartsAt + durationNanos;
        phase = warmupNanos == 0L ? Phase.MEASURING : Phase.WARMUP;
    }

    synchronized void recordFrame(long previous, long now) {
        if (phase == Phase.WARMUP && now >= measurementStartsAt) {
            phase = Phase.MEASURING;
        }
        if (phase == Phase.MEASURING
                && previous >= measurementStartsAt
                && now <= measurementEndsAt
                && now > previous) {
            statistics.add(now - previous);
        }
        advance(now, 0L);
    }

    synchronized void cancel() {
        if (phase == Phase.WAITING || phase == Phase.WARMUP || phase == Phase.MEASURING) {
            phase = Phase.CANCELLED;
        }
    }

    synchronized Snapshot snapshot(long now, long heapUsedBytes) {
        advance(now, heapUsedBytes);
        return new Snapshot(
                phase,
                warmupRemainingNanos(now),
                measurementElapsedNanos(now),
                durationNanos,
                statistics.count(),
                statistics.averageFps(),
                statistics.onePercentLow(),
                peakHeapMib);
    }

    private void advance(long now, long heapUsedBytes) {
        if (phase == Phase.WARMUP && now >= measurementStartsAt) {
            phase = Phase.MEASURING;
        }
        if (phase == Phase.MEASURING && heapUsedBytes > 0L) {
            peakHeapMib = Math.max(peakHeapMib, heapUsedBytes / (1024.0 * 1024.0));
        }
        if (phase == Phase.MEASURING && now >= measurementEndsAt) {
            phase = Phase.COMPLETE;
        }
    }

    private long warmupRemainingNanos(long now) {
        if (phase == Phase.WAITING) {
            return warmupNanos;
        }
        if (phase != Phase.WARMUP) {
            return 0L;
        }
        return Math.max(0L, measurementStartsAt - now);
    }

    private long measurementElapsedNanos(long now) {
        if (phase == Phase.WAITING || phase == Phase.WARMUP) {
            return 0L;
        }
        return Math.min(durationNanos, Math.max(0L, now - measurementStartsAt));
    }

    /** A point-in-time view that can be written into the agent report. */
    static final class Snapshot {
        private final Phase phase;
        private final long warmupRemainingNanos;
        private final long measurementElapsedNanos;
        private final long durationNanos;
        private final int frames;
        private final double averageFps;
        private final double onePercentLowMs;
        private final double peakHeapMib;

        Snapshot(
                Phase phase,
                long warmupRemainingNanos,
                long measurementElapsedNanos,
                long durationNanos,
                int frames,
                double averageFps,
                double onePercentLowMs,
                double peakHeapMib) {
            this.phase = phase;
            this.warmupRemainingNanos = warmupRemainingNanos;
            this.measurementElapsedNanos = measurementElapsedNanos;
            this.durationNanos = durationNanos;
            this.frames = frames;
            this.averageFps = averageFps;
            this.onePercentLowMs = onePercentLowMs;
            this.peakHeapMib = peakHeapMib;
        }

        Phase phase() {
            return phase;
        }

        long warmupRemainingNanos() {
            return warmupRemainingNanos;
        }

        long measurementElapsedNanos() {
            return measurementElapsedNanos;
        }

        long durationNanos() {
            return durationNanos;
        }

        int frames() {
            return frames;
        }

        double averageFps() {
            return averageFps;
        }

        double onePercentLowMs() {
            return onePercentLowMs;
        }

        double peakHeapMib() {
            return peakHeapMib;
        }

        boolean completed() {
            return phase == Phase.COMPLETE;
        }
    }
}
