import type { Window as TauriWindow } from "@tauri-apps/api/window";

type NativeFocusWindow = Pick<TauriWindow, "isFocused" | "isMinimized" | "onFocusChanged">;

/** Watch focus changes without polling the native window continuously. */
export async function watchNativeWindowFocus(
  currentWindow: NativeFocusWindow,
  onChange: (focused: boolean) => void,
  onError: (error: unknown) => void,
): Promise<() => void> {
  let disposed = false;
  let revision = 0;

  const reportFocusedState = async () => {
    const requestRevision = ++revision;
    try {
      const [focused, minimized] = await Promise.all([
        currentWindow.isFocused(),
        currentWindow.isMinimized(),
      ]);
      if (!disposed && requestRevision === revision) {
        onChange(focused && !minimized);
      }
    } catch (error) {
      if (!disposed && requestRevision === revision) {
        onError(error);
        onChange(false);
      }
    }
  };

  let unlisten: (() => void) | undefined;
  try {
    unlisten = await currentWindow.onFocusChanged(({ payload }) => {
      const requestRevision = ++revision;
      if (!payload) {
        if (!disposed) onChange(false);
        return;
      }

      void currentWindow
        .isMinimized()
        .then((minimized) => {
          if (!disposed && requestRevision === revision) {
            onChange(!minimized);
          }
        })
        .catch((error: unknown) => {
          if (!disposed && requestRevision === revision) {
            onError(error);
            onChange(false);
          }
        });
    });
  } catch (error) {
    disposed = true;
    unlisten?.();
    throw error;
  }

  void reportFocusedState();
  return () => {
    disposed = true;
    revision += 1;
    unlisten?.();
  };
}
