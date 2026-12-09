import { readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { createServer } from "vite";
import { JSDOM } from "jsdom";
import React from "react";
import { renderToString } from "react-dom/server";
import { resolve } from "node:path";

const vite = await createServer({
  server: { middlewareMode: true },
  appType: "custom",
});
try {
  const { Site } = await vite.ssrLoadModule("/src/site.tsx");
  const { resolvePage, SITE_ORIGIN } =
    await vite.ssrLoadModule("/src/page-meta.tsx");
  const { articles } = await vite.ssrLoadModule("/src/news.ts");
  const paths = [
    "/",
    "/features",
    "/download",
    "/news",
    "/statistics",
    ...articles.map(({ slug }) => `/news/${slug}`),
  ];
  const privatePaths = [
    "/account",
    "/account/settings",
    "/auth/reset-password",
    "/auth/callback",
  ];
  const assetFiles = await readdir("dist/assets");
  const template = await readFile("dist/index.html", "utf8");
  for (const path of [...paths, ...privatePaths]) {
    const dom = new JSDOM(template, { url: `${SITE_ORIGIN}${path}` });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.innerWidth = dom.window.innerWidth;
    const { meta } = resolvePage(path);
    const document = dom.window.document;
    document.title = meta.title;
    document.querySelector('meta[name="description"]').content =
      meta.description;
    for (const [selector, value] of [
      ['meta[property="og:title"]', meta.title],
      ['meta[property="og:description"]', meta.description],
      ['meta[property="og:url"]', meta.canonical ?? SITE_ORIGIN],
      ['meta[property="og:type"]', meta.ogType ?? "website"],
      ['meta[name="twitter:title"]', meta.title],
      ['meta[name="twitter:description"]', meta.description],
    ])
      document.querySelector(selector).content = value;
    const canonical = document.createElement("link");
    canonical.rel = "canonical";
    if (meta.canonical) {
      canonical.href = meta.canonical;
      document.head.append(canonical);
    }
    if (meta.noindex) {
      const robots = document.createElement("meta");
      robots.name = "robots";
      robots.content = "noindex, nofollow";
      document.head.append(robots);
    }
    document.getElementById("root").innerHTML = renderToString(
      React.createElement(Site),
    );
    for (const element of document.querySelectorAll("[src], link[href]")) {
      const attribute = element.hasAttribute("src") ? "src" : "href";
      const value = element.getAttribute(attribute);
      if (!value?.startsWith("/@fs/")) continue;
      const filename = decodeURIComponent(value.split("/").pop());
      const extension = filename.slice(filename.lastIndexOf("."));
      const prefix = filename.slice(0, -extension.length);
      const matches = assetFiles.filter(
        (asset) =>
          asset.startsWith(`${prefix}-`) &&
          asset.endsWith(extension) &&
          asset.length === prefix.length + 1 + 8 + extension.length,
      );
      if (matches.length !== 1)
        throw new Error(`Cannot resolve built asset: ${value}`);
      element.setAttribute(attribute, `/assets/${matches[0]}`);
    }
    const directory = resolve("dist", `.${path}`);
    await mkdir(directory, { recursive: true });
    await writeFile(resolve(directory, "index.html"), dom.serialize());
    dom.window.close();
  }
  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${paths.map((path) => `  <url><loc>${SITE_ORIGIN}${path}</loc></url>`).join("\n")}\n</urlset>\n`;
  await writeFile("dist/sitemap.xml", sitemap);
  await writeFile(
    "dist/robots.txt",
    `User-agent: *\nAllow: /\nSitemap: ${SITE_ORIGIN}/sitemap.xml\n`,
  );
} finally {
  await vite.close();
}
