const RELEASE_AT = Date.parse("2026-11-25T00:00:00.000Z");
const INSTALLER_PATH = "/MinLauncher_0.4.0-beta_x64-setup.exe";
const LEGACY_INSTALLER_PATHS = new Set([
  "/MinLauncher_0.3.1-beta_x64-setup.exe",
  "/MinLauncher_0.3.0-beta_x64-setup.exe",
  "/MinLauncher_0.2.0-beta_x64-setup.exe",
  "/MinLauncher_0.1.1-beta_x64-setup.exe",
  "/MinLauncher_0.1.1.0-alpha.beta_x64-setup.exe",
  "/MinLauncher_0.1.2.0-alpha.beta_x64-setup.exe",
]);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/clock.json") {
      return Response.json(
        { now: Date.now(), releaseAt: RELEASE_AT },
        {
          headers: {
            "Cache-Control": "no-store, no-cache, must-revalidate",
            "Content-Type": "application/json; charset=utf-8",
            "X-Content-Type-Options": "nosniff",
          },
        },
      );
    }

    if (LEGACY_INSTALLER_PATHS.has(url.pathname)) {
      return Response.redirect(new URL(INSTALLER_PATH, url), 302);
    }

    if (url.pathname === INSTALLER_PATH && Date.now() < RELEASE_AT) {
      return new Response(request.method === "HEAD" ? null : "Beta release is scheduled.", {
        status: 404,
        headers: {
          "Cache-Control": "no-store",
          "Retry-After": "60",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    return env.ASSETS.fetch(request);
  },
};
