/**
 * The screens of the launcher.
 *
 * Hash history is not a preference: the frontend runs on a custom
 * protocol, where a path deep link asks for a file that does not exist.
 */

import {
  createHashHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { lazy } from "react";

import { AppShell } from "./components/AppShell";

// The home screen is on the critical path: start fetching its chunk while
// the entry bundle is still being evaluated, not after the router mounts.
// Other screens stay lazy.
const homeChunk = import("./routes/home").then((module) => ({
  default: module.HomeRoute,
}));

// These lazy components are route values, not Fast Refresh exports.
/* eslint-disable react-refresh/only-export-components */
const DownloadsRoute = lazy(async () => ({
  default: (await import("./routes/downloads")).DownloadsRoute,
}));
const HomeRoute = lazy(() => homeChunk);
const FriendsRoute = lazy(async () => ({
  default: (await import("./routes/friends")).FriendsRoute,
}));
const InstancesRoute = lazy(async () => ({
  default: (await import("./routes/instances")).InstancesRoute,
}));
const PerformanceRoute = lazy(async () => ({
  default: (await import("./routes/performance")).PerformanceRoute,
}));
const ModsRoute = lazy(async () => ({
  default: (await import("./routes/mods")).ModsRoute,
}));
const ServersRoute = lazy(async () => ({
  default: (await import("./routes/servers")).ServersRoute,
}));
const SkinRoute = lazy(async () => ({
  default: (await import("./routes/skin")).SkinRoute,
}));
const SettingsRoute = lazy(async () => ({
  default: (await import("./routes/settings")).SettingsRoute,
}));
const VersionsRoute = lazy(async () => ({
  default: (await import("./routes/versions")).VersionsRoute,
}));
/* eslint-enable react-refresh/only-export-components */

/** The shell is the root, so the frame mounts once and does not blink on navigation. */
const rootRoute = createRootRoute({
  component: AppShell,
});

/** The screen the launcher opens on. */
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: HomeRoute,
});

/** The list of the versions. */
const versionsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/versions",
  component: VersionsRoute,
});

/** The list of the instances. */
const instancesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/instances",
  component: InstancesRoute,
});

/** The settings of the launcher. */
const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings",
  component: SettingsRoute,
});

/** The measurements of the benchmark harness. */
const performanceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/performance",
  component: PerformanceRoute,
});

/** The Modrinth catalog and per-instance mod installation. */
const modsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/mods",
  component: ModsRoute,
});

/** The queue of the downloads. */
const downloadsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/downloads",
  component: DownloadsRoute,
});

/** The MinLauncher friends and game invitations screen. */
const friendsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/friends",
  component: FriendsRoute,
});

/** The servers of the player and their live status. */
const serversRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/servers",
  component: ServersRoute,
});

/** The editor of the local skin. */
const skinRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/skin",
  component: SkinRoute,
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  friendsRoute,
  versionsRoute,
  instancesRoute,
  downloadsRoute,
  settingsRoute,
  performanceRoute,
  modsRoute,
  serversRoute,
  skinRoute,
]);

/** The router of the launcher. */
export const router = createRouter({
  routeTree,
  history: createHashHistory(),
  defaultPreload: "intent",
});

/** The router has to know the types of itself, or the links are not typed. */
declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
