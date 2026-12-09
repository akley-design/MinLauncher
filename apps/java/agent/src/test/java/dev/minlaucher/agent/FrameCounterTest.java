package dev.minlaucher.agent;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;

/**
 * The tests of the counter of the frames.
 */
class FrameCounterTest {

    @Test
    void the_first_frame_is_not_measured() {
        FrameCounter counter = FrameCounter.get();
        counter.reset();

        // The first frame has no predecessor, so there is no interval
        // to measure: the time before the game started says nothing
        // about how the game runs.
        FrameCounter.recordFrame(1_000_000L);

        assertEquals(0, counter.statistics().count());
    }

    @Test
    void the_first_frame_time_is_kept_for_startup_measurement() {
        FrameCounter counter = FrameCounter.get();
        counter.reset();
        long startedAt = System.nanoTime();

        FrameCounter.recordFrame(startedAt + 25_000_000L);

        assertEquals(startedAt + 25_000_000L, counter.firstFrameAt());
    }

    @Test
    void the_report_includes_time_from_jvm_start_to_first_frame() {
        FrameCounter counter = FrameCounter.get();
        counter.reset();
        AgentReport report = new AgentReport();
        long startedAt = System.nanoTime();
        report.setStartedAt(startedAt);
        report.setJvmStartedAt(startedAt - 1_000_000_000L);
        FrameCounter.recordFrame(startedAt + 25_000_000L);

        String json = report.toJson(counter, 0L);

        assertTrue(json.contains("\"first_frame_after_jvm_ms\": 1025"));
    }

    @Test
    void the_report_leaves_the_first_frame_time_empty_before_a_frame() {
        FrameCounter counter = FrameCounter.get();
        counter.reset();
        AgentReport report = new AgentReport();
        report.setJvmStartedAt(1L);

        String json = report.toJson(counter, 0L);

        assertTrue(json.contains("\"first_frame_after_jvm_ms\": null"));
    }

    @Test
    void the_time_between_two_frames_is_measured() {
        FrameCounter counter = FrameCounter.get();
        counter.reset();

        // Two frames, sixteen milliseconds apart.
        FrameCounter.recordFrame(1_000_000L);
        FrameCounter.recordFrame(17_000_000L);

        assertEquals(1, counter.statistics().count());
        assertEquals(16.0, counter.statistics().averageFrametime(), 1e-9);
    }

    @Test
    void the_frames_that_go_backwards_are_ignored() {
        FrameCounter counter = FrameCounter.get();
        counter.reset();

        // A frame cannot be put on the screen before the one before
        // it. Such a frame is dropped, because a negative interval
        // would make the average of the frame times a lie.
        FrameCounter.recordFrame(1_000_000L);
        FrameCounter.recordFrame(500_000L);
        FrameCounter.recordFrame(17_000_000L);

        assertEquals(1, counter.statistics().count());
    }
}
