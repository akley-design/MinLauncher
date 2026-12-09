package dev.minlaucher.agent;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;

/** The fixed warm-up and measurement window of an in-game benchmark. */
class BenchmarkWindowTest {

    @Test
    void ignores_warmup_and_measures_only_the_fixed_window() {
        BenchmarkWindow window = new BenchmarkWindow(10_000_000L, 20_000_000L);
        window.start(0L);

        window.recordFrame(0L, 5_000_000L);
        window.recordFrame(5_000_000L, 10_000_000L);
        window.recordFrame(10_000_000L, 15_000_000L);
        window.recordFrame(15_000_000L, 20_000_000L);
        window.snapshot(20_000_000L, 48L * 1024L * 1024L);
        window.recordFrame(20_000_000L, 25_000_000L);
        window.recordFrame(25_000_000L, 30_000_000L);

        BenchmarkWindow.Snapshot result = window.snapshot(30_000_000L, 48L * 1024L * 1024L);

        assertEquals(BenchmarkWindow.Phase.COMPLETE, result.phase());
        assertEquals(4, result.frames());
        assertEquals(200.0, result.averageFps(), 1e-6);
        assertEquals(5.0, result.onePercentLowMs(), 1e-6);
        assertEquals(48.0, result.peakHeapMib(), 1e-6);
    }

    @Test
    void cancellation_never_reports_a_completed_measurement() {
        BenchmarkWindow window = new BenchmarkWindow(10_000_000L, 20_000_000L);
        window.start(0L);
        window.recordFrame(10_000_000L, 15_000_000L);
        window.cancel();

        BenchmarkWindow.Snapshot result = window.snapshot(30_000_000L, 64L * 1024L * 1024L);

        assertEquals(BenchmarkWindow.Phase.CANCELLED, result.phase());
        assertFalse(result.completed());
    }

    @Test
    void a_window_completes_when_time_expires_even_without_a_frame() {
        BenchmarkWindow window = new BenchmarkWindow(10L, 20L);
        window.start(100L);

        BenchmarkWindow.Snapshot result = window.snapshot(130L, 0L);

        assertTrue(result.completed());
        assertEquals(0, result.frames());
        assertEquals(BenchmarkWindow.Phase.COMPLETE, result.phase());
    }
}
