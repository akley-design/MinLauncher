import assert from "node:assert/strict";
import { get } from "node:http";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { gunzipSync } from "node:zlib";
import test from "node:test";
import { createRateLimiter, createSiteServer } from "./server.mjs";

test("rate limiter preserves a sliding window and expires old attempts", () => {
  let currentTime = 10_000;
  const tooMany = createRateLimiter({ now: () => currentTime });

  assert.equal(tooMany("client", 2), false);
  assert.equal(tooMany("client", 2), false);
  assert.equal(tooMany("client", 2), true);

  currentTime += 60_001;
  assert.equal(tooMany("client", 2), false);
});

test("rate limiter does not expire active attempts after a wall-clock rollback", () => {
  let currentTime = 50_000;
  const tooMany = createRateLimiter({ now: () => currentTime });

  assert.equal(tooMany("client", 2), false);
  currentTime = 1_000;
  assert.equal(tooMany("client", 2), false);
  currentTime = 70_000;
  assert.equal(tooMany("client", 2), false);
  assert.equal(tooMany("client", 2), true);
});

test("rate limiter caps address memory without evicting active limits", () => {
  const tooMany = createRateLimiter({
    maxKeys: 2,
    sweepBatchSize: 1,
    now: () => 10_000,
  });

  assert.equal(tooMany("first", 1), false);
  assert.equal(tooMany("second", 1), false);
  assert.equal(tooMany("unseen", 1), true);
  assert.equal(tooMany("first", 1), true);
  assert.equal(tooMany("another-unseen", 1), true);
});

test("rate limiter reclaims expired keys incrementally", () => {
  let currentTime = 10_000;
  const tooMany = createRateLimiter({
    maxKeys: 2,
    sweepBatchSize: 1,
    now: () => currentTime,
  });

  assert.equal(tooMany("old-first", 1), false);
  assert.equal(tooMany("old-second", 1), false);
  currentTime += 60_001;
  assert.equal(tooMany("new-client", 1), false);
});

test("rate limiter stays bounded during a unique-address flood", () => {
  const capacity = 8192;
  const tooMany = createRateLimiter({
    sweepBatchSize: 16,
    now: () => 10_000,
  });
  let admitted = 0;
  let rejected = 0;

  const attempts = 10_000;
  for (let index = 0; index < attempts; index += 1) {
    if (tooMany(`synthetic-${index}`, 1)) rejected += 1;
    else admitted += 1;
  }

  assert.equal(admitted, capacity);
  assert.equal(rejected, attempts - capacity);
  assert.equal(tooMany("synthetic-0", 1), true);
});

test("does not trust X-Forwarded-For to create rate-limit identities", async () => {
  const temp = await mkdtemp(join(tmpdir(), "minlaucher-site-forwarded-for-"));
  const testDist = join(temp, "dist");
  await mkdir(testDist, { recursive: true });
  await writeFile(join(testDist, "index.html"), "<main>site</main>");
  const server = createSiteServer(testDist, fetch);
  const address = await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address()));
  });
  try {
    const base = `http://127.0.0.1:${address.port}/`;
    for (let index = 0; index < 120; index += 1) {
      const response = await fetch(base, {
        headers: { "X-Forwarded-For": `198.51.100.${index}` },
      });
      assert.equal(response.status, 200, `attempt ${index + 1}`);
    }
    const spoofed = await fetch(base, {
      headers: { "X-Forwarded-For": "203.0.113.99" },
    });
    assert.equal(spoofed.status, 429);
    assert.equal(spoofed.headers.get("retry-after"), "60");
  } finally {
    server.close();
    await rm(temp, { recursive: true, force: true });
  }
});

test("serves deep links with SPA fallback, serves assets, and blocks traversal", async () => {
  const temp = await mkdtemp(join(tmpdir(), "minlaucher-site-"));
  const testDist = join(temp, "dist");
  await mkdir(join(testDist, "assets"), { recursive: true });
  await writeFile(join(testDist, "index.html"), "<main>site</main>");
  await writeFile(join(temp, "synthetic-secret.txt"), "synthetic-only-marker");
  const assetBody = "x".repeat(512);
  await writeFile(join(testDist, "assets", "app.js"), assetBody);
  let hasRelease = true;
  let releaseFailed = false;
  let oversizedRelease = null;
  let oversizedStreamCancelled = false;
  let releaseMethod;
  const fetchRelease = async (url, options) => {
    assert.equal(
      url,
      "https://github.com/akley-design/MinLauncher/releases/latest/download/latest.json",
    );
    releaseMethod = options.method;
    if (releaseFailed) throw new Error("Network unavailable");
    if (oversizedRelease === "stream")
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(64 * 1024 + 1));
          },
          cancel() {
            oversizedStreamCancelled = true;
          },
        }),
        { status: 200 },
      );
    if (oversizedRelease === "content-length")
      return new Response("x", {
        status: 200,
        headers: { "content-length": String(64 * 1024 + 1) },
      });
    return hasRelease
      ? new Response('{"version":"1.2.3"}', { status: 200 })
      : new Response("Not found", { status: 404 });
  };
  const server = createSiteServer(testDist, fetchRelease);
  const address = await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address()));
  });
  try {
    const base = `http://127.0.0.1:${address.port}`;
    const home = await fetch(`${base}/news/speed-without-magic`, {
      headers: { Accept: "text/html" },
    });
    assert.equal(home.status, 200);
    assert.equal(await home.text(), "<main>site</main>");
    const asset = await new Promise((resolve, reject) =>
      get(
        `${base}/assets/app.js`,
        { headers: { "Accept-Encoding": "gzip" } },
        (response) => {
          const chunks = [];
          response.on("data", (chunk) => chunks.push(chunk));
          response.on("end", () =>
            resolve({ response, body: Buffer.concat(chunks) }),
          );
          response.on("error", reject);
        },
      ).on("error", reject),
    );
    assert.equal(asset.response.statusCode, 200);
    assert.equal(asset.response.headers["content-encoding"], "gzip");
    assert.equal(
      asset.response.headers["cache-control"],
      "public, max-age=31536000, immutable",
    );
    assert.equal(gunzipSync(asset.body).toString(), assetBody);
    const headAsset = await fetch(`${base}/assets/app.js`, {
      method: "HEAD",
      headers: { "Accept-Encoding": "gzip" },
    });
    assert.equal(headAsset.status, 200);
    assert.equal(headAsset.headers.get("content-encoding"), "gzip");
    assert.equal(
      headAsset.headers.get("content-type"),
      "text/javascript; charset=utf-8",
    );
    assert.equal(await headAsset.text(), "");
    const manifest = await fetch(`${base}/api/latest.json`);
    assert.equal(manifest.status, 200);
    assert.equal(
      manifest.headers.get("content-type"),
      "application/json; charset=utf-8",
    );
    assert.equal(
      manifest.headers.get("content-security-policy").includes("unsafe-inline"),
      false,
    );
    assert.equal(await manifest.text(), '{"version":"1.2.3"}');
    const headManifest = await fetch(`${base}/api/latest.json`, {
      method: "HEAD",
    });
    assert.equal(headManifest.status, 200);
    assert.equal(releaseMethod, "HEAD");
    assert.equal(await headManifest.text(), "");
    oversizedRelease = "stream";
    const oversizedManifest = await fetch(`${base}/api/latest.json`);
    assert.equal(oversizedManifest.status, 502);
    assert.equal(
      await oversizedManifest.text(),
      "Release manifest unavailable",
    );
    assert.equal(oversizedStreamCancelled, true);
    oversizedRelease = "content-length";
    const declaredOversizedManifest = await fetch(`${base}/api/latest.json`);
    assert.equal(declaredOversizedManifest.status, 502);
    assert.equal(
      await declaredOversizedManifest.text(),
      "Release manifest unavailable",
    );
    oversizedRelease = null;
    hasRelease = false;
    const missingRelease = await fetch(`${base}/api/latest.json`);
    assert.equal(missingRelease.status, 404);
    assert.equal(await missingRelease.text(), "Release is not published");
    releaseFailed = true;
    const failedRelease = await fetch(`${base}/api/latest.json`);
    assert.equal(failedRelease.status, 502);
    assert.equal(await failedRelease.text(), "Release manifest unavailable");
    for (const path of [
      "/..%2fsynthetic-secret.txt",
      "/%2e%2e%2fsynthetic-secret.txt",
      "/..%5csynthetic-secret.txt",
      "/%2e%2e%5csynthetic-secret.txt",
      "/..%252fsynthetic-secret.txt",
      "/..%255csynthetic-secret.txt",
    ]) {
      const traversal = await fetch(`${base}${path}`);
      assert.notEqual(traversal.status, 200, path);
      assert.equal(
        (await traversal.text()).includes("synthetic-only-marker"),
        false,
        path,
      );
    }
  } finally {
    server.close();
    await rm(temp, { recursive: true, force: true });
  }
});

test("rejects overlong URIs and null bytes", async () => {
  const temp = await mkdtemp(join(tmpdir(), "minlaucher-site-"));
  const testDist = join(temp, "dist");
  await mkdir(testDist, { recursive: true });
  await writeFile(join(testDist, "index.html"), "<main>site</main>");
  const server = createSiteServer(testDist, fetch);
  const address = await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address()));
  });
  try {
    const base = `http://127.0.0.1:${address.port}`;
    const long = await fetch(`${base}/${"x".repeat(3000)}`);
    assert.equal(long.status, 414);
    const nul = await fetch(`${base}/%00`);
    assert.equal(nul.status, 400);
  } finally {
    server.close();
    await rm(temp, { recursive: true, force: true });
  }
});

test("does not serve files through a directory junction outside the site root", async () => {
  const temp = await mkdtemp(join(tmpdir(), "minlaucher-site-junction-"));
  const testDist = join(temp, "dist");
  const privateDir = join(temp, "private");
  await mkdir(testDist, { recursive: true });
  await mkdir(privateDir, { recursive: true });
  await writeFile(join(testDist, "index.html"), "<main>site</main>");
  await writeFile(join(privateDir, "synthetic-secret.txt"), "do-not-serve");
  await symlink(privateDir, join(testDist, "outside"), "junction");
  const server = createSiteServer(testDist, fetch);
  const address = await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address()));
  });
  try {
    const response = await fetch(
      `http://127.0.0.1:${address.port}/outside/synthetic-secret.txt`,
    );
    assert.equal(response.status, 403);
    assert.equal(await response.text(), "Forbidden");
  } finally {
    server.close();
    await rm(temp, { recursive: true, force: true });
  }
});

test("serves the release clock, gzips text, never gzips the installer", async () => {
  const temp = await mkdtemp(join(tmpdir(), "minlaucher-site-"));
  const testDist = join(temp, "dist");
  await mkdir(testDist, { recursive: true });
  await writeFile(join(testDist, "index.html"), "<main>site</main>");
  const installerBody = Buffer.alloc(1024, 0x4d);
  await writeFile(
    join(testDist, "MinLauncher_0.1.1-beta_x64-setup.exe"),
    installerBody,
  );
  const svgBody = `<svg xmlns="http://www.w3.org/2000/svg"></svg>`.repeat(20);
  await writeFile(join(testDist, "logo.svg"), svgBody);
  const releaseAt = Date.parse("2026-10-27T22:04:21.000Z");
  const server = createSiteServer(testDist, fetch, { releaseAt });
  const address = await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address()));
  });
  try {
    const base = `http://127.0.0.1:${address.port}`;
    const clock = await fetch(`${base}/api/clock.json`);
    assert.equal(clock.status, 200);
    assert.equal(
      clock.headers.get("content-type"),
      "application/json; charset=utf-8",
    );
    assert.equal(
      clock.headers.get("cache-control"),
      "no-store, no-cache, must-revalidate",
    );
    const value = await clock.json();
    assert.equal(typeof value.now, "number");
    assert.equal(value.releaseAt, releaseAt);
    const headClock = await fetch(`${base}/api/clock.json`, {
      method: "HEAD",
    });
    assert.equal(headClock.status, 200);
    assert.equal(await headClock.text(), "");

    const installer = await new Promise((resolve, reject) =>
      get(
        `${base}/MinLauncher_0.1.1-beta_x64-setup.exe`,
        { headers: { "Accept-Encoding": "gzip" } },
        (response) => {
          const chunks = [];
          response.on("data", (chunk) => chunks.push(chunk));
          response.on("end", () =>
            resolve({ response, body: Buffer.concat(chunks) }),
          );
          response.on("error", reject);
        },
      ).on("error", reject),
    );
    assert.equal(installer.response.statusCode, 200);
    assert.equal(
      installer.response.headers["content-type"],
      "application/octet-stream",
    );
    assert.equal(
      installer.response.headers["content-encoding"],
      undefined,
      "the installer is already compressed; gzipSync on it only costs time",
    );
    assert.equal(installer.body.compare(installerBody), 0);

    const svg = await fetch(`${base}/logo.svg`, {
      headers: { "Accept-Encoding": "gzip" },
    });
    assert.equal(svg.status, 200);
    assert.equal(svg.headers.get("content-encoding"), "gzip");
    assert.equal(await svg.text(), svgBody);
  } finally {
    server.close();
    await rm(temp, { recursive: true, force: true });
  }
});

test("redirects legacy installers to the current one", async () => {
  const temp = await mkdtemp(join(tmpdir(), "minlaucher-site-legacy-"));
  const testDist = join(temp, "dist");
  await mkdir(testDist, { recursive: true });
  await writeFile(join(testDist, "index.html"), "<main>site</main>");
  const server = createSiteServer(testDist, fetch);
  const address = await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address()));
  });
  try {
    const base = `http://127.0.0.1:${address.port}`;
    for (const legacy of [
      "MinLauncher_0.3.1-beta_x64-setup.exe",
      "MinLauncher_0.3.0-beta_x64-setup.exe",
      "MinLauncher_0.2.0-beta_x64-setup.exe",
    ]) {
      const response = await fetch(`${base}/${legacy}`, {
        redirect: "manual",
      });
      assert.equal(response.status, 302, legacy);
      assert.equal(
        response.headers.get("location"),
        "/MinLauncher_0.4.0-beta_x64-setup.exe",
        legacy,
      );
    }
  } finally {
    server.close();
    await rm(temp, { recursive: true, force: true });
  }
});

test("streams a large installer to concurrent clients", async () => {
  const temp = await mkdtemp(join(tmpdir(), "minlaucher-site-stream-"));
  const testDist = join(temp, "dist");
  const installerSize = 8 * 1024 * 1024;
  await mkdir(testDist, { recursive: true });
  await writeFile(
    join(testDist, "installer.exe"),
    Buffer.alloc(installerSize, 0x4d),
  );
  const server = createSiteServer(testDist, fetch);
  const address = await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address()));
  });
  try {
    const download = () =>
      new Promise((resolve, reject) =>
        get(
          `http://127.0.0.1:${address.port}/installer.exe`,
          { headers: { "Accept-Encoding": "gzip" } },
          (response) => {
            let bytes = 0;
            response.on("data", (chunk) => (bytes += chunk.length));
            response.on("end", () =>
              resolve({
                status: response.statusCode,
                length: Number(response.headers["content-length"]),
                encoding: response.headers["content-encoding"],
                bytes,
              }),
            );
            response.on("error", reject);
          },
        ).on("error", reject),
      );
    const results = await Promise.all(
      Array.from({ length: 6 }, () => download()),
    );
    for (const result of results) {
      assert.equal(result.status, 200);
      assert.equal(result.length, installerSize);
      assert.equal(result.encoding, undefined);
      assert.equal(result.bytes, installerSize);
    }
  } finally {
    server.close();
    await rm(temp, { recursive: true, force: true });
  }
});

test("serves 100 parallel compressed and identity static requests", async () => {
  const temp = await mkdtemp(join(tmpdir(), "minlaucher-site-load-"));
  const testDist = join(temp, "dist");
  const textBody = "static-load-".repeat(5_000);
  await mkdir(testDist, { recursive: true });
  await writeFile(join(testDist, "load.txt"), textBody);
  const server = createSiteServer(testDist, fetch);
  const address = await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address()));
  });
  try {
    const started = performance.now();
    const download = (encoding) => {
      const requestStarted = performance.now();
      return new Promise((resolve, reject) =>
        get(
          `http://127.0.0.1:${address.port}/load.txt`,
          { headers: { "Accept-Encoding": encoding } },
          (response) => {
            const chunks = [];
            response.on("data", (chunk) => chunks.push(chunk));
            response.on("end", () => {
              const responseBody = Buffer.concat(chunks);
              resolve({
                status: response.statusCode,
                latency: performance.now() - requestStarted,
                requestedEncoding: encoding,
                encoding: response.headers["content-encoding"],
                body: (encoding === "gzip"
                  ? gunzipSync(responseBody)
                  : responseBody
                ).toString(),
              });
            });
            response.on("error", reject);
          },
        ).on("error", reject),
      );
    };
    const results = await Promise.all(
      Array.from({ length: 50 }, () => download("gzip")).concat(
        Array.from({ length: 50 }, () => download("identity")),
      ),
    );
    const totalMs = performance.now() - started;
    const percentile = (values, fraction) => {
      const sorted = values.sort((left, right) => left - right);
      return sorted[Math.ceil(sorted.length * fraction) - 1];
    };
    const gzipLatencies = results
      .filter((result) => result.requestedEncoding === "gzip")
      .map((result) => result.latency);
    const identityLatencies = results
      .filter((result) => result.requestedEncoding === "identity")
      .map((result) => result.latency);
    const throttled = results.filter((result) => result.status === 429).length;
    console.log(
      `synthetic 100-client static: total=${totalMs.toFixed(1)}ms 429=${throttled} gzip-p50/p95/p99=${percentile(gzipLatencies, 0.5).toFixed(1)}/${percentile(gzipLatencies, 0.95).toFixed(1)}/${percentile(gzipLatencies, 0.99).toFixed(1)}ms identity-p50/p95/p99=${percentile(identityLatencies, 0.5).toFixed(1)}/${percentile(identityLatencies, 0.95).toFixed(1)}/${percentile(identityLatencies, 0.99).toFixed(1)}ms`,
    );
    assert.equal(results.length, 100);
    for (const result of results) {
      assert.equal(result.status, 200);
      assert.equal(
        result.encoding,
        result.requestedEncoding === "gzip" ? "gzip" : undefined,
      );
      assert.equal(result.body, textBody);
    }
  } finally {
    server.close();
    await rm(temp, { recursive: true, force: true });
  }
});
