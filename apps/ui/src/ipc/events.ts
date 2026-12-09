/** Event channels the backend emits on. */

import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import type {
  GameEvent,
  InstallEvent,
  InstallRootEvent,
  RuntimeEvent,
  UpdateDownloadProgress,
} from "./types";

export const GAME_EVENT = "minlauncher://game";
export const INSTALL_EVENT = "minlauncher://install";
export const RUNTIME_EVENT = "minlauncher://runtime";
export const INSTALL_ROOT_EVENT = "minlauncher://install-root";
export const UPDATE_DOWNLOAD_EVENT = "minlauncher://update-download";

/** Call the returned function on unmount, or every event is handled twice. */
export async function onGameEvent(handler: (event: GameEvent) => void): Promise<UnlistenFn> {
  const unlisten = await listen<GameEvent>(GAME_EVENT, (message) => {
    handler(message.payload);
  });

  return unlisten;
}

export async function onInstallEvent(handler: (event: InstallEvent) => void): Promise<UnlistenFn> {
  const unlisten = await listen<InstallEvent>(INSTALL_EVENT, (message) => {
    handler(message.payload);
  });

  return unlisten;
}

export async function onRuntimeEvent(handler: (event: RuntimeEvent) => void): Promise<UnlistenFn> {
  const unlisten = await listen<RuntimeEvent>(RUNTIME_EVENT, (message) => {
    handler(message.payload);
  });

  return unlisten;
}

export async function onInstallRootEvent(
  handler: (event: InstallRootEvent) => void,
): Promise<UnlistenFn> {
  const unlisten = await listen<InstallRootEvent>(INSTALL_ROOT_EVENT, (message) => {
    handler(message.payload);
  });

  return unlisten;
}

/** Listen for progress of the signed launcher update. */
export async function onUpdateDownloadEvent(
  handler: (event: UpdateDownloadProgress) => void,
): Promise<UnlistenFn> {
  const unlisten = await listen<UpdateDownloadProgress>(UPDATE_DOWNLOAD_EVENT, (message) => {
    handler(message.payload);
  });

  return unlisten;
}
