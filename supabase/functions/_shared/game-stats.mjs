const INSTALLATION_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function normalizeInstallationId(value) {
  return typeof value === "string" && INSTALLATION_ID.test(value)
    ? value.toLowerCase()
    : null;
}

export function parseLaunchBody(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return null;
  const keys = Object.keys(value);
  if (keys.length !== 1 || keys[0] !== "installation_id") return null;
  return normalizeInstallationId(value.installation_id);
}

export function utcDate(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

export function recentUtcDates(date = new Date()) {
  const today = new Date(`${utcDate(date)}T00:00:00.000Z`);
  return Array.from({ length: 30 }, (_, index) => {
    const day = new Date(today);
    day.setUTCDate(day.getUTCDate() - (29 - index));
    return utcDate(day);
  });
}

export async function installationDayHash(installationId, date = new Date()) {
  const normalized = normalizeInstallationId(installationId);
  if (!normalized) throw new TypeError("Invalid installation id");
  const input = new TextEncoder().encode(`${normalized}:${utcDate(date)}`);
  const digest = await crypto.subtle.digest("SHA-256", input);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
