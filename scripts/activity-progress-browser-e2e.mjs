import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const siteRoot = path.join(repositoryRoot, "apps", "site");
const viteCli = path.join(
  repositoryRoot,
  "node_modules",
  "vite",
  "bin",
  "vite.js",
);
const supabaseOrigin = "http://127.0.0.1:54321";
const sessionId = (number) =>
  `11111111-1111-4111-8111-${String(number).padStart(12, "0")}`;

function createProgress() {
  return {
    curveVersion: 1,
    level: 0,
    totalSeconds: 0,
    totalMilliseconds: 0,
    confirmedSeconds: 0,
    secondsIntoLevel: 0,
    requiredSeconds: 1200,
    secondsRemaining: 1200,
    nextLevel: 1,
    unlockedRewardIds: [],
    equippedAtlasIds: [],
    creditedMilliseconds: 0,
    currentReward: null,
    nextReward: {
      level: 1,
      stepSeconds: 1200,
      totalSeconds: 1200,
      rewardId: "welcome_atlas",
      rewardLabel: "Первая отметка",
    },
  };
}

async function reserveLoopbackPort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert(address && typeof address === "object");
  const { port } = address;
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

async function waitForServer(url, child, output) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (child.exitCode !== null) {
      throw new Error(
        `Vite exited early (${child.exitCode}):\n${output.join("")}`,
      );
    }
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // Vite has not opened its loopback listener yet.
    }
    await delay(250);
  }
  throw new Error(`Vite did not become ready:\n${output.join("")}`);
}

async function waitUntil(description, predicate, timeoutMs = 10_000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const result = await predicate();
    if (result) return result;
    await delay(25);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

const port = await reserveLoopbackPort();
const siteOrigin = `http://127.0.0.1:${port}`;
const viteOutput = [];
const blockedExternalRequests = [];
const apiCalls = [];
let child;
let context;
let profileDir;

try {
  assert(
    process.argv.includes("--native-tab-switch"),
    "Pass --native-tab-switch, then use the isolated Chrome window and follow the printed Ctrl+T/Ctrl+Shift+Tab prompts.",
  );
  profileDir = await mkdtemp(
    path.join(os.tmpdir(), "minlaucher-activity-e2e-"),
  );
  assert.equal(
    path.dirname(path.resolve(profileDir)),
    path.resolve(os.tmpdir()),
  );

  child = spawn(
    process.execPath,
    [viteCli, "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
    {
      cwd: siteRoot,
      env: {
        ...process.env,
        VITE_SUPABASE_URL: supabaseOrigin,
        VITE_SUPABASE_ANON_KEY: "local-only-playwright-test-key",
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  child.stdout.on("data", (chunk) => viteOutput.push(chunk.toString()));
  child.stderr.on("data", (chunk) => viteOutput.push(chunk.toString()));
  await waitForServer(siteOrigin, child, viteOutput);

  context = await chromium.launchPersistentContext(profileDir, {
    args: ["--new-window"],
    channel: "chrome",
    headless: false,
  });
  await context.addInitScript(
    ({ key, value }) => localStorage.setItem(key, JSON.stringify(value)),
    {
      key: "sb-127-auth-token",
      value: {
        access_token: "local-only-playwright-access-token",
        token_type: "bearer",
        expires_in: 3600,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        refresh_token: "local-only-playwright-refresh-token",
        user: {
          id: "7b7c68b1-12d1-4f7e-a299-a89c63250b31",
          aud: "authenticated",
          role: "authenticated",
          app_metadata: { provider: "email", providers: ["email"] },
          user_metadata: {},
          created_at: new Date().toISOString(),
        },
      },
    },
  );

  await context.route("**/*", async (route) => {
    const requestUrl = new URL(route.request().url());
    if (requestUrl.origin === siteOrigin) {
      await route.continue();
      return;
    }
    if (requestUrl.origin !== supabaseOrigin) {
      blockedExternalRequests.push(requestUrl.origin);
      await route.abort("blockedbyclient");
      return;
    }

    const cors = {
      "access-control-allow-origin": "*",
      "access-control-allow-headers":
        "authorization, x-client-info, apikey, content-type",
      "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    };
    if (route.request().method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers: cors });
      return;
    }

    const requestPath = requestUrl.pathname;
    if (requestPath === "/auth/v1/user") {
      await route.fulfill({
        status: 200,
        headers: cors,
        contentType: "application/json",
        body: JSON.stringify({
          id: "7b7c68b1-12d1-4f7e-a299-a89c63250b31",
          aud: "authenticated",
          role: "authenticated",
          app_metadata: { provider: "email", providers: ["email"] },
          user_metadata: {},
          created_at: new Date().toISOString(),
        }),
      });
      return;
    }
    if (requestPath.startsWith("/rest/v1/")) {
      await route.fulfill({
        status: 200,
        headers: cors,
        contentType: "application/json",
        body: "[]",
      });
      return;
    }
    if (requestPath === "/functions/v1/activity-progress") {
      const body = route.request().postDataJSON();
      apiCalls.push(body);
      let result;
      switch (body?.action) {
        case "start":
          result = { sessionId: sessionId(apiCalls.length) };
          break;
        case "pause":
          result = { paused: true };
          break;
        case "progress":
        case "heartbeat":
          result = createProgress();
          break;
        default:
          await route.fulfill({
            status: 400,
            headers: cors,
            contentType: "application/json",
            body: JSON.stringify({ error: "Unexpected mocked action" }),
          });
          return;
      }
      await route.fulfill({
        status: 200,
        headers: cors,
        contentType: "application/json",
        body: JSON.stringify(result),
      });
      return;
    }
    if (requestPath === "/auth/v1/token") {
      await route.fulfill({
        status: 200,
        headers: cors,
        contentType: "application/json",
        body: JSON.stringify({}),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      headers: cors,
      contentType: "application/json",
      body: JSON.stringify({}),
    });
  });

  const pageErrors = [];
  const firstTab = context.pages()[0] ?? (await context.newPage());
  firstTab.on("pageerror", (error) => pageErrors.push(error.message));
  await firstTab.clock.install();
  await firstTab.goto(siteOrigin, { waitUntil: "domcontentloaded" });
  const nativeWindowTitle = `MinLauncher activity E2E ${process.pid}`;
  await firstTab.evaluate((title) => {
    document.title = title;
  }, nativeWindowTitle);
  await waitUntil("an authenticated activity session", () =>
    apiCalls.some((call) => call.action === "start"),
  );
  await delay(150);

  const initialState = await firstTab.evaluate(() => ({
    visibility: document.visibilityState,
    focused: document.hasFocus(),
  }));
  assert.deepEqual(initialState, { visibility: "visible", focused: true });
  const initialStartCount = apiCalls.filter(
    (call) => call.action === "start",
  ).length;

  await firstTab.clock.fastForward(20_000);
  await waitUntil("the active tab heartbeat", () =>
    apiCalls.some((call) => call.action === "heartbeat"),
  );
  const heartbeatCountBeforeHide = apiCalls.filter(
    (call) => call.action === "heartbeat",
  ).length;
  const pauseCountBeforeHide = apiCalls.filter(
    (call) => call.action === "pause",
  ).length;

  console.log(
    JSON.stringify({
      step: "ready_for_native_tab_switch",
      windowTitle: nativeWindowTitle,
      instruction:
        "In the isolated Chrome window, press Ctrl+T once to open a new tab.",
      initialState,
    }),
  );
  let switchedState;
  let switchedPauseCount;
  await waitUntil(
    "the first tab becoming hidden and pausing after Ctrl+T",
    async () => {
      const state = await firstTab.evaluate(() => ({
        visibility: document.visibilityState,
        focused: document.hasFocus(),
      }));
      const pauseCount = apiCalls.filter(
        (call) => call.action === "pause",
      ).length;
      switchedState = state;
      switchedPauseCount = pauseCount;
      return (
        state.visibility === "hidden" &&
        !state.focused &&
        pauseCount > pauseCountBeforeHide
      );
    },
  ).catch(async (error) => {
    const allPageStates = await Promise.all(
      context.pages().map(async (page) => ({
        url: page.url(),
        state: await page.evaluate(() => ({
          visibility: document.visibilityState,
          focused: document.hasFocus(),
        })),
      })),
    );
    throw new Error(
      `${error.message}; last state=${JSON.stringify(switchedState)}, ` +
        `pause count=${switchedPauseCount}, before=${pauseCountBeforeHide}, ` +
        `actions=${apiCalls.map((call) => call.action).join(",")}, ` +
        `pages=${JSON.stringify(allPageStates)}`,
    );
  }, 90_000);
  const hiddenState = await firstTab.evaluate(() => ({
    visibility: document.visibilityState,
    focused: document.hasFocus(),
  }));
  await firstTab.clock.fastForward(60_000);
  await delay(150);
  const heartbeatCountWhileHidden = apiCalls.filter(
    (call) => call.action === "heartbeat",
  ).length;
  assert.equal(heartbeatCountWhileHidden, heartbeatCountBeforeHide);

  console.log(
    JSON.stringify({
      step: "ready_for_native_tab_return",
      windowTitle: nativeWindowTitle,
      instruction:
        "In the isolated Chrome window, press Ctrl+Shift+Tab once to return to the activity tab.",
      hiddenState,
      heartbeatsWhileHidden: heartbeatCountWhileHidden,
    }),
  );
  await waitUntil("the first tab resuming with a fresh session", async () => {
    const state = await firstTab.evaluate(() => ({
      visibility: document.visibilityState,
      focused: document.hasFocus(),
    }));
    const starts = apiCalls.filter((call) => call.action === "start").length;
    return (
      state.visibility === "visible" &&
      state.focused &&
      starts > initialStartCount
    );
  });
  await firstTab.clock.fastForward(20_000);
  await waitUntil(
    "a heartbeat after resuming",
    () =>
      apiCalls.filter((call) => call.action === "heartbeat").length >
      heartbeatCountBeforeHide,
  );

  assert.deepEqual(pageErrors, []);
  console.log(
    JSON.stringify(
      {
        result: "passed",
        initialState,
        hiddenState,
        initialStartCount,
        pausesAfterTabSwitch:
          apiCalls.filter((call) => call.action === "pause").length -
          pauseCountBeforeHide,
        heartbeatsBeforeHide: heartbeatCountBeforeHide,
        heartbeatsWhileHidden: heartbeatCountWhileHidden,
        heartbeatsAfterResume:
          apiCalls.filter((call) => call.action === "heartbeat").length -
          heartbeatCountWhileHidden,
        actions: apiCalls.map((call) => call.action),
        externalRequestsBlocked: blockedExternalRequests.length,
        pageErrors,
      },
      null,
      2,
    ),
  );
} finally {
  if (context) await context.close();
  if (child && child.exitCode === null) {
    child.kill();
    await Promise.race([
      new Promise((resolve) => child.once("exit", resolve)),
      delay(3000),
    ]);
  }
  if (profileDir) {
    assert.equal(
      path.dirname(path.resolve(profileDir)),
      path.resolve(os.tmpdir()),
    );
    assert.match(path.basename(profileDir), /^minlaucher-activity-e2e-/);
    await rm(profileDir, { recursive: true, force: true });
  }
}
