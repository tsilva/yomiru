import { readFile, writeFile } from "node:fs/promises";

export function chromeVersion(version, bump) {
  const parts = typeof version === "string" ? version.split(".") : [];
  if (parts.length !== 3 || !parts.every(part => /^(0|[1-9]\d{0,4})$/u.test(part) && Number(part) <= 65535)
      || version === "0.0.0") throw new Error(`Invalid three-part Chrome version: ${version}`);
  if (bump === undefined) return version;
  const index = ["major", "minor", "patch"].indexOf(bump);
  if (index < 0) throw new Error("Choose major, minor or patch.");
  parts[index] = Number(parts[index]) + 1;
  return chromeVersion(parts.fill(0, index + 1).join("."));
}

if (import.meta.main) {
  const [expected, bump] = process.argv.slice(2);
  if (!bump || process.argv.length !== 4) throw new Error("Usage: node chrome-version.mjs CURRENT_VERSION major|minor|patch");
  const file = new URL("./netflix-manifest.json", import.meta.url);
  const source = await readFile(file, "utf8");
  const { version } = JSON.parse(source);
  if (version !== expected) throw new Error(`Expected ${expected}, found ${version}. Check for an existing bump.`);
  const next = chromeVersion(version, bump);
  const updated = source.replace(/("version"\s*:\s*")[^"]+"/u, (_, prefix) => `${prefix}${next}"`);
  if (JSON.parse(updated).version !== next) throw new Error("Could not update the Chrome manifest.");
  await writeFile(file, updated);
  console.log(`Chrome extension ${version} -> ${next}`);
}
