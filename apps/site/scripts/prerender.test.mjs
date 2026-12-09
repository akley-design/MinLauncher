import test from "node:test";
import assert from "node:assert/strict";
import { readFile, access } from "node:fs/promises";
import { JSDOM } from "jsdom";
import { join } from "node:path";

const origin = "https://minlauncher.pages.dev";
const publicPaths = [
  "/",
  "/features",
  "/download",
  "/news",
  "/statistics",
  "/news/beta-0-1-1",
  "/news/speed-without-magic",
  "/news/your-library-your-rules",
  "/news/less-wait-more-world",
];
const privatePaths = [
  "/account",
  "/account/settings",
  "/auth/reset-password",
  "/auth/callback",
];

test("generated pages contain crawlable content, correct metadata and existing images", async () => {
  const sitemap = await readFile("dist/sitemap.xml", "utf8");
  for (const path of [...publicPaths, ...privatePaths]) {
    const html = await readFile(join("dist", path, "index.html"), "utf8");
    const doc = new JSDOM(html).window.document;
    if (!privatePaths.includes(path))
      assert.ok(doc.querySelector("main h1"), path);
    assert.ok(
      doc.title && doc.querySelector('meta[name="description"]')?.content,
      path,
    );
    if (privatePaths.includes(path)) {
      assert.match(
        doc.querySelector('meta[name="robots"]')?.content ?? "",
        /noindex/,
      );
      assert.equal(doc.querySelector('link[rel="canonical"]'), null);
      assert.ok(!sitemap.includes(`${origin}${path}<`));
    } else {
      assert.equal(
        doc.querySelector('link[rel="canonical"]')?.href,
        `${origin}${path}`,
      );
      assert.equal(
        doc.querySelector('meta[property="og:url"]')?.content,
        `${origin}${path}`,
      );
      assert.ok(sitemap.includes(`${origin}${path}<`));
    }
    for (const image of doc.querySelectorAll(
      "img[src], link[rel=preload][as=image]",
    )) {
      const url = image.getAttribute("src") ?? image.getAttribute("href");
      assert.ok(url.startsWith("/") && !url.startsWith("/@fs/"), url);
      await access(join("dist", url));
    }
  }
  assert.match(
    await readFile("dist/robots.txt", "utf8"),
    /Sitemap: https:\/\/minlauncher\.pages\.dev\/sitemap\.xml/,
  );
});
