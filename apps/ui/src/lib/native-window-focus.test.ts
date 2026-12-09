import type { Window as TauriWindow } from "@tauri-apps/api/window";
import { describe, expect, it, vi } from "vitest";

import { watchNativeWindowFocus } from "./native-window-focus";

type FocusEventHandler = Parameters<Pick<TauriWindow, "onFocusChanged">["onFocusChanged"]>[0];

function focusEvent(payload: boolean) {
  return { event: "tauri://focus", id: 1, payload };
}

function makeNativeWindow({ focused = true, minimized = false } = {}) {
  let onFocusChanged: FocusEventHandler | undefined;
  const unlisten = vi.fn();
  const nativeWindow = {
    isFocused: vi.fn(async () => focused),
    isMinimized: vi.fn(async () => minimized),
    onFocusChanged: vi.fn(async (callback: FocusEventHandler) => {
      onFocusChanged = callback;
      return unlisten;
    }),
  } as unknown as Pick<TauriWindow, "isFocused" | "isMinimized" | "onFocusChanged">;

  return {
    nativeWindow,
    unlisten,
    emitFocus: (payload: boolean) => onFocusChanged?.(focusEvent(payload)),
  };
}

async function flushPromises() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("native window activity focus", () => {
  it("requires focus and a non-minimized window, then unsubscribes", async () => {
    const { nativeWindow, unlisten, emitFocus } = makeNativeWindow({
      minimized: true,
    });
    const onChange = vi.fn();
    const onError = vi.fn();
    const stop = await watchNativeWindowFocus(nativeWindow, onChange, onError);
    await flushPromises();

    expect(onChange).toHaveBeenLastCalledWith(false);

    vi.mocked(nativeWindow.isMinimized).mockResolvedValue(false);
    emitFocus(true);
    await flushPromises();
    expect(onChange).toHaveBeenLastCalledWith(true);
    expect(onError).not.toHaveBeenCalled();

    stop();
    expect(unlisten).toHaveBeenCalledOnce();
    emitFocus(false);
    expect(onChange).toHaveBeenLastCalledWith(true);
  });

  it("ignores a stale restore check when a newer focus-lost event arrives", async () => {
    const { nativeWindow, emitFocus } = makeNativeWindow();
    const onChange = vi.fn();
    const onError = vi.fn();
    const stop = await watchNativeWindowFocus(nativeWindow, onChange, onError);
    await flushPromises();
    onChange.mockClear();

    let finishMinimizedCheck!: (minimized: boolean) => void;
    vi.mocked(nativeWindow.isMinimized).mockImplementationOnce(
      () => new Promise((resolve) => (finishMinimizedCheck = resolve)),
    );
    emitFocus(true);
    emitFocus(false);
    finishMinimizedCheck(false);
    await flushPromises();

    expect(onChange.mock.calls).toEqual([[false]]);
    expect(onError).not.toHaveBeenCalled();
    stop();
  });

  it("fails closed and reports a native state error", async () => {
    const { nativeWindow } = makeNativeWindow();
    const error = new Error("native window query failed");
    vi.mocked(nativeWindow.isMinimized).mockRejectedValue(error);
    const onChange = vi.fn();
    const onError = vi.fn();

    const stop = await watchNativeWindowFocus(nativeWindow, onChange, onError);
    await flushPromises();

    expect(onError).toHaveBeenCalledWith(error);
    expect(onChange).toHaveBeenLastCalledWith(false);
    stop();
  });
});
