import { beforeEach, describe, expect, it } from "vitest";

import { applyGameEvent, MAX_LAUNCHES, useGameStore } from "./game";

/**
 * The state of the game.
 *
 * The state changes on its own, when the backend sends an event. The
 * events are the only thing that can start or stop the game, and the
 * interface has to believe them — so the transition is worth a test.
 */
describe("the state of the game", () => {
  beforeEach(() => {
    useGameStore.setState({
      running: null,
      starting: false,
      restarting: null,
      error: null,
      lastVersion: null,
      launches: [],
    });
  });

  it("starts empty", () => {
    expect(useGameStore.getState().running).toBeNull();
    expect(useGameStore.getState().starting).toBe(false);
  });

  it("remembers the game that was started", () => {
    const game = {
      pid: 4242,
      version_id: "26.3",
      command: "java -version 25 Main",
      started_at: 1_700_000_000_000,
    };

    applyGameEvent({ kind: "started", game }, useGameStore);

    const state = useGameStore.getState();
    expect(state.running).toEqual(game);
    expect(state.starting).toBe(false);
    expect(state.lastVersion).toBe("26.3");
  });

  it("forgets the game when it ended", () => {
    useGameStore.setState({
      running: {
        pid: 1,
        version_id: "26.3",
        command: "",
        started_at: 0,
      },
    });

    applyGameEvent(
      {
        kind: "exited",
        instance_id: null,
        started_at: 1_700_000_000_000,
        version_id: "26.3",
        success: true,
        code: 0,
        stopped: false,
      },
      useGameStore,
    );

    const state = useGameStore.getState();
    expect(state.running).toBeNull();
    expect(state.error).toBeNull();
  });

  it("reports the failure when the game ended badly", () => {
    applyGameEvent(
      {
        kind: "exited",
        instance_id: null,
        started_at: 1_700_000_000_000,
        version_id: "26.3",
        success: false,
        code: 1,
        stopped: false,
      },
      useGameStore,
    );

    const state = useGameStore.getState();
    expect(state.running).toBeNull();
    expect(state.error).toContain("26.3");
  });

  it("does not call a game the player closed a failure", () => {
    // The player closed the game: it did not fall over, and the
    // interface must not say that it did.
    applyGameEvent(
      {
        kind: "exited",
        instance_id: null,
        started_at: 1_700_000_000_000,
        version_id: "26.3",
        success: false,
        code: 1,
        stopped: true,
      },
      useGameStore,
    );

    const state = useGameStore.getState();
    expect(state.running).toBeNull();
    expect(state.error).toBeNull();
  });

  it("remembers that the game is being started again", () => {
    applyGameEvent({ kind: "restarting", version_id: "26.3", attempt: 2 }, useGameStore);

    const state = useGameStore.getState();
    expect(state.restarting).toBe(2);
    expect(state.error).toBeNull();
  });

  it("forgets the restart when the game is started again", () => {
    applyGameEvent({ kind: "restarting", version_id: "26.3", attempt: 2 }, useGameStore);

    applyGameEvent(
      {
        kind: "started",
        game: { pid: 7, version_id: "26.3", command: "java", started_at: 1 },
      },
      useGameStore,
    );

    expect(useGameStore.getState().restarting).toBeNull();
  });

  it("remembers the failure of a start", () => {
    useGameStore.getState().beginStart();
    expect(useGameStore.getState().starting).toBe(true);

    useGameStore.getState().failed("there is no java runtime");
    expect(useGameStore.getState().starting).toBe(false);
    expect(useGameStore.getState().error).toBe("there is no java runtime");
  });

  it("remembers the preparation of every launch", () => {
    useGameStore.getState().prepared("26.3", 700);
    useGameStore.getState().prepared("1.12.2", 900);

    const launches = useGameStore.getState().launches;
    expect(launches).toHaveLength(2);
    expect(launches[0]?.versionId).toBe("1.12.2");
    expect(launches[0]?.prepareMs).toBe(900);
    expect(launches[1]?.prepareMs).toBe(700);
  });

  it("keeps the preparation of the launch when the game ends", () => {
    // The screen is gone long before the game is; the number of the
    // preparation has to outlive it.
    useGameStore.getState().prepared("26.3", 700);

    applyGameEvent(
      {
        kind: "exited",
        instance_id: null,
        started_at: 1_700_000_000_000,
        version_id: "26.3",
        success: true,
        code: 0,
        stopped: false,
      },
      useGameStore,
    );

    expect(useGameStore.getState().launches[0]?.prepareMs).toBe(700);
  });

  it("forgets the oldest launches when there are too many", () => {
    for (let index = 0; index < MAX_LAUNCHES + 5; index += 1) {
      useGameStore.getState().prepared("26.3", index);
    }

    const launches = useGameStore.getState().launches;
    expect(launches).toHaveLength(MAX_LAUNCHES);
    expect(launches[0]?.prepareMs).toBe(MAX_LAUNCHES + 4);
  });
});
