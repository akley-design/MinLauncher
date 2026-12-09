/** Pure helpers shared by the release publisher and its tests. */

export function nextPatchVersion(version) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(version);
  if (!match)
    throw new Error(
      `Expected a release version in X.Y.Z form, got: ${version}`,
    );
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(patch + 1))
    throw new Error(`Patch version is too large: ${version}`);
  return `${match[1]}.${match[2]}.${patch + 1}`;
}

export function isSensitivePath(path) {
  const normalized = path.replaceAll("\\", "/").toLowerCase();
  const name = normalized.split("/").at(-1) ?? "";
  if (name === ".env.example") return false;
  return (
    name === ".env" ||
    name.startsWith(".env.") ||
    name.endsWith(".key") ||
    name.endsWith(".pem") ||
    name === "credentials.json" ||
    name === "secrets.json"
  );
}

/**
 * Rewrite the workspace version in Cargo.toml: the `[workspace.package]`
 * header and the `version` of every workspace member's path dependency.
 *
 * Only the lines that point into `crates/` are rewritten. A blanket
 * replace of `version = "<current>"` over the whole file would also
 * rewrite an external dependency that happens to be pinned to exactly the
 * current workspace version.
 *
 * Throws when a member's line was not found: a release with a
 * half-updated version table is worse than a failed one.
 */
export function updateCargoVersions(cargo, current, next, memberNames) {
  const workspaceSection =
    /(^\[workspace\.package\]\s*\r?\n)([\s\S]*?)(?=^\[|\s*$)/m;
  const section = cargo.match(workspaceSection);
  if (!section)
    throw new Error("Could not locate [workspace.package] in Cargo.toml.");
  const updatedSection = section[0].replace(
    new RegExp(`(^version\\s*=\\s*)"${current.replaceAll(".", "\\.")}"`, "m"),
    `$1"${next}"`,
  );
  if (updatedSection === section[0])
    throw new Error("Could not update the Cargo workspace version.");
  let updated = cargo.replace(section[0], updatedSection);

  let updatedMembers = 0;
  updated = updated
    .split("\n")
    .map((line) => {
      if (!line.includes('path = "crates/')) return line;
      const replaced = line.replaceAll(
        `version = "${current}"`,
        `version = "${next}"`,
      );
      if (replaced !== line) updatedMembers += 1;
      return replaced;
    })
    .join("\n");
  if (updatedMembers !== memberNames.length) {
    throw new Error(
      `Cargo.toml updated ${updatedMembers} of ${memberNames.length} workspace member versions; stopping to avoid an inconsistent release.`,
    );
  }
  return updated;
}
