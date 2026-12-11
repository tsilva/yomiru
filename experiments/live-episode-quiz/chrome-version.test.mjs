import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { chromeVersion } from "./chrome-version.mjs";

test("Chrome bumps reset lower components and enforce Chrome's numeric limits", () => {
  assert.equal(chromeVersion("0.4.9", "patch"), "0.4.10");
  assert.equal(chromeVersion("0.4.9", "minor"), "0.5.0");
  assert.equal(chromeVersion("1.4.9", "major"), "2.0.0");
  assert.equal(chromeVersion("0.4.65535", "minor"), "0.5.0");
  for (const value of ["0.0.0", "0.04.1", "1.2", "1.0.0-beta", "1.0.65536", "1.0.65535"]) {
    assert.throws(() => chromeVersion(value, "patch"));
  }
  assert.throws(() => chromeVersion("1.0.0", "other"));
});

test("a retried bump refuses to increment a prepared version again", async t => {
  const root = await mkdtemp(join(tmpdir(), "yomiru-version-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cli = join(root, "chrome-version.mjs");
  const file = join(root, "netflix-manifest.json");
  await copyFile(new URL("./chrome-version.mjs", import.meta.url), cli);
  const original = '{"manifest_version": 3, "version": "0.4.0", "name": "Yomiru"}\n';
  await writeFile(file, original);
  const bump = () => execFileSync(process.execPath, [cli, "0.4.0", "minor"], { stdio: "pipe" });
  bump();
  assert.throws(bump, /Expected 0.4.0, found 0.5.0/u);
  assert.equal(await readFile(file, "utf8"), original.replace("0.4.0", "0.5.0"));
});
