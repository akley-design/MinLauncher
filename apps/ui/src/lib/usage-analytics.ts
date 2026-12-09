const INSTALL_ID_KEY = "minlauncher:anonymous-install-id";

export function shouldReportGameLaunch(
  consent: boolean | null | undefined,
  desktopApp: boolean,
): boolean {
  return desktopApp && consent === true;
}

function installationId(): string {
  const existing = localStorage.getItem(INSTALL_ID_KEY);
  if (
    existing &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(existing)
  )
    return existing;
  const created = crypto.randomUUID();
  localStorage.setItem(INSTALL_ID_KEY, created);
  return created;
}

/** Send only an installation identifier, never the signed-in user's JWT. */
export async function reportGameLaunch(): Promise<void> {
  const url = import.meta.env.VITE_SUPABASE_URL?.trim();
  const key = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim();
  if (!url || !key) throw new Error("Anonymous game statistics are not configured");

  const response = await fetch(`${url.replace(/\/$/, "")}/functions/v1/minlauncher-game-launch`, {
    method: "POST",
    headers: {
      apikey: key,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ installation_id: installationId() }),
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`Game statistics returned HTTP ${response.status}`);
}
