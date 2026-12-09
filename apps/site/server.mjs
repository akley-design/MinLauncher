import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { createGzip } from "node:zlib";

const types = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
};
const releaseManifest =
  "https://github.com/akley-design/MinLauncher/releases/latest/download/latest.json";
// The scheduled moment of the release, for the countdown of the download
// page. The Cloudflare worker (`public/_worker.js`) carries the same
// moment; an environment variable keeps the two settable per deployment.
const defaultReleaseAt = Date.parse("2026-11-03T00:00:00.000Z");
// Installers no longer shipped in the bundle; the Cloudflare worker
// (`public/_worker.js`) redirects the same legacy paths in production.
const CURRENT_INSTALLER_PATH = "/MinLauncher_0.4.0-beta_x64-setup.exe";
const LEGACY_INSTALLER_PATHS = new Set([
  "/MinLauncher_0.3.1-beta_x64-setup.exe",
  "/MinLauncher_0.3.0-beta_x64-setup.exe",
  "/MinLauncher_0.2.0-beta_x64-setup.exe",
]);
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_KEYS = 8192;
const RATE_LIMIT_SWEEP_BATCH_SIZE = 16;
const MAX_RELEASE_MANIFEST_BYTES = 64 * 1024;

async function readBoundedText(response, maxBytes) {
  const declaredLength = response.headers.get("content-length");
  if (declaredLength && /^\d+$/.test(declaredLength)) {
    const parsedLength = Number(declaredLength);
    if (Number.isSafeInteger(parsedLength) && parsedLength > maxBytes) {
      await response.body?.cancel();
      throw new RangeError("Upstream response exceeds the size limit");
    }
  }

  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const chunks = [];
  let byteCount = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      byteCount += value.byteLength;
      if (byteCount > maxBytes) {
        await reader.cancel();
        throw new RangeError("Upstream response exceeds the size limit");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  for (const chunk of chunks) text += decoder.decode(chunk, { stream: true });
  return text + decoder.decode();
}

function safePath(pathname, root) {
  const decoded = decodeURIComponent(pathname);
  const file = resolve(root, `.${decoded}`);
  const rel = relative(root, file);
  if (
    rel === ".." ||
    rel.startsWith(`..${sep}`) ||
    (resolve(file) === root && decoded !== "/")
  )
    return null;
  return file;
}

async function resolveWithinRoot(rootPathPromise, file) {
  const [realRoot, realFile] = await Promise.all([
    rootPathPromise,
    realpath(file),
  ]);
  const rel = relative(realRoot, realFile);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return null;
  }
  return realFile;
}

export function createRateLimiter({
  maxKeys = RATE_LIMIT_MAX_KEYS,
  sweepBatchSize = RATE_LIMIT_SWEEP_BATCH_SIZE,
  now = Date.now,
} = {}) {
  if (!Number.isSafeInteger(maxKeys) || maxKeys < 1) {
    throw new RangeError("maxKeys must be a positive safe integer");
  }
  if (!Number.isSafeInteger(sweepBatchSize) || sweepBatchSize < 1) {
    throw new RangeError("sweepBatchSize must be a positive safe integer");
  }

  const buckets = new Map();
  let sweepCursor = buckets.entries();

  function sweepExpired(currentTime) {
    const cutoff = currentTime - RATE_LIMIT_WINDOW_MS;
    for (let checked = 0; checked < sweepBatchSize; checked += 1) {
      const next = sweepCursor.next();
      if (next.done) {
        sweepCursor = buckets.entries();
        return;
      }
      const [key, bucket] = next.value;
      if (bucket.timestamps.length === 0 || bucket.maxTimestamp <= cutoff) {
        buckets.delete(key);
      }
    }
  }

  return (key, limit) => {
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new RangeError("limit must be a positive safe integer");
    }
    const currentTime = now();
    sweepExpired(currentTime);
    const cutoff = currentTime - RATE_LIMIT_WINDOW_MS;
    const previous = buckets.get(key);
    const recent = previous
      ? previous.timestamps.filter((timestamp) => timestamp > cutoff)
      : [];
    if (previous && recent.length === 0) buckets.delete(key);
    if (recent.length >= limit) {
      buckets.set(key, {
        timestamps: recent,
        maxTimestamp: previous.maxTimestamp,
      });
      return true;
    }
    if (!buckets.has(key) && buckets.size >= maxKeys) return true;
    recent.push(currentTime);
    buckets.set(key, {
      timestamps: recent,
      maxTimestamp: Math.max(
        previous?.maxTimestamp ?? Number.NEGATIVE_INFINITY,
        currentTime,
      ),
    });
    return false;
  };
}

export function createSiteServer(
  siteRoot = fileURLToPath(new URL("./dist/", import.meta.url)),
  fetchRelease = fetch,
  { releaseAt = defaultReleaseAt } = {},
) {
  const root = resolve(siteRoot);
  let realRootPromise;
  function getRealRoot() {
    if (!realRootPromise) {
      realRootPromise = realpath(root).catch((error) => {
        realRootPromise = undefined;
        throw error;
      });
    }
    return realRootPromise;
  }
  // This process-local limiter bounds memory and examines a fixed number of
  // buckets per request. A full table fails closed for unseen addresses.
  const tooMany = createRateLimiter();
  return createServer(async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; img-src 'self' data:; style-src 'self'; font-src 'self' data:; script-src 'self'; connect-src 'self' https: wss:; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
    );

    let pathname;
    try {
      const rawUrl = req.url ?? "/";
      if (rawUrl.length > 2048) {
        res.writeHead(414).end("URI too long");
        return;
      }
      if (rawUrl.includes("\0") || rawUrl.includes("%00")) {
        res.writeHead(400).end("Bad request");
        return;
      }
      pathname = new URL(rawUrl, "http://localhost").pathname;
    } catch {
      res.writeHead(400).end("Bad request");
      return;
    }

    const remote = req.socket?.remoteAddress ?? "unknown";
    if (tooMany(remote, 120)) {
      res
        .writeHead(429, { "Cache-Control": "no-store", "Retry-After": "60" })
        .end("Too many requests");
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { Allow: "GET, HEAD" }).end("Method not allowed");
      return;
    }
    if (pathname === "/api/latest.json") {
      if (tooMany(`${remote}:latest`, 30)) {
        res
          .writeHead(429, { "Cache-Control": "no-store", "Retry-After": "60" })
          .end("Too many requests");
        return;
      }
      try {
        const upstream = await fetchRelease(releaseManifest, {
          method: req.method,
          signal: AbortSignal.timeout(6000),
        });
        if (upstream.status === 404) {
          res
            .writeHead(404, { "Cache-Control": "no-store" })
            .end("Release is not published");
          return;
        }
        if (!upstream.ok) throw new Error(`GitHub returned ${upstream.status}`);
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Cache-Control", "public, max-age=300");
        const body =
          req.method === "HEAD"
            ? undefined
            : await readBoundedText(upstream, MAX_RELEASE_MANIFEST_BYTES);
        res.writeHead(200).end(body);
      } catch {
        res
          .writeHead(502, { "Cache-Control": "no-store" })
          .end("Release manifest unavailable");
      }
      return;
    }
    if (pathname === "/api/clock.json") {
      // The download page counts down to the release with it. The clock of
      // the server, not the clock of the browser: a client clock that is
      // wrong would shift the whole schedule.
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
      res
        .writeHead(200)
        .end(
          req.method === "HEAD"
            ? undefined
            : JSON.stringify({ now: Date.now(), releaseAt }),
        );
      return;
    }
    if (LEGACY_INSTALLER_PATHS.has(pathname)) {
      res.writeHead(302, { Location: CURRENT_INSTALLER_PATH }).end();
      return;
    }

    let file;
    try {
      file = safePath(pathname, root);
    } catch {
      res.writeHead(400).end("Bad request");
      return;
    }
    if (!file) {
      res.writeHead(403).end("Forbidden");
      return;
    }

    let size;
    let streamPath;
    const headOnly = req.method === "HEAD";
    try {
      streamPath = await resolveWithinRoot(getRealRoot(), file);
      if (!streamPath) {
        res.writeHead(403).end("Forbidden");
        return;
      }
      let info = await stat(streamPath);
      if (info.isDirectory()) {
        file = join(file, "index.html");
        streamPath = await resolveWithinRoot(getRealRoot(), file);
        if (!streamPath) {
          res.writeHead(403).end("Forbidden");
          return;
        }
        info = await stat(streamPath);
      }
      size = info.size;
    } catch {
      if (req.headers.accept?.includes("text/html")) {
        try {
          file = join(root, "index.html");
          streamPath = await resolveWithinRoot(getRealRoot(), file);
          if (!streamPath) {
            res.writeHead(403).end("Forbidden");
            return;
          }
          size = (await stat(streamPath)).size;
        } catch {
          res.writeHead(503).end("Site is not built yet");
          return;
        }
      } else {
        res.writeHead(404).end("Not found");
        return;
      }
    }

    const immutableAsset = file.includes(`${sep}assets${sep}`);
    const contentType =
      types[extname(file).toLowerCase()] ?? "application/octet-stream";
    // Only what actually shrinks is compressed. An installer that arrives
    // here as `application/octet-stream` is already compressed from the
    // inside, and gzipSync on it would hold the whole server hostage for
    // megabytes for nothing.
    const compressible =
      contentType.startsWith("text/") ||
      contentType.startsWith("application/json") ||
      contentType === "image/svg+xml" ||
      contentType === "font/ttf";
    res.setHeader("Content-Type", contentType);
    res.setHeader(
      "Cache-Control",
      immutableAsset ? "public, max-age=31536000, immutable" : "no-cache",
    );
    res.setHeader("Vary", "Accept-Encoding");
    const shouldGzip =
      compressible &&
      size > 256 &&
      /\bgzip\b/i.test(req.headers["accept-encoding"] ?? "");
    if (shouldGzip) {
      res.setHeader("Content-Encoding", "gzip");
    } else {
      res.setHeader("Content-Length", size);
    }
    if (headOnly) {
      res.writeHead(200).end();
      return;
    }
    res.writeHead(200);
    try {
      const source = createReadStream(streamPath);
      if (shouldGzip) await pipeline(source, createGzip(), res);
      else await pipeline(source, res);
    } catch (error) {
      if (error.code !== "ERR_STREAM_PREMATURE_CLOSE") {
        console.error(
          "Failed to stream a site response",
          error.code ?? error.name,
        );
      }
      if (!res.destroyed) res.destroy(error);
    }
  });
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const port = Number(process.env.PORT) || 3000;
  createSiteServer().listen(port, "0.0.0.0", () =>
    console.log(`MinLauncher site listening on ${port}`),
  );
}
