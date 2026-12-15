import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { dictionaryAsset } from "../lib/jmdict-catalog.mjs";
import { preparedCatalog, releaseAssets, releaseHtml } from "../scripts/release-assets.mjs";

test("the public manifest binds dictionary and image URLs to their bytes", async t => {
  const dir = await mkdtemp(join(tmpdir(), "yomiru-public-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const files = await releaseAssets("public", dir, Buffer.from("one"));
  const changed = await releaseAssets("all", dir, Buffer.from("two"));
  const key = dictionaryAsset.slice(1);
  assert.notEqual(files[key].url, changed[key].url);
  assert.deepEqual(files["assets/hero.webp"], changed["assets/hero.webp"]);
  for (const [file, { url }] of Object.entries(files)) {
    const asset = new URL(url);
    const digest = asset.searchParams.get("v");
    assert.match(digest, /^[0-9a-f]{64}$/);
    assert.equal(url, "https://assets-yomiru.tsilva.eu/site-assets/" + digest + "/" + file + "?v=" + digest);
  }
  await assert.rejects(releaseAssets("all", dir));
  assert.deepEqual(await releaseAssets(""), {});
});

test("wrong dictionary bytes in a valid gzip cache force regeneration", async t => {
  const dir = await mkdtemp(join(tmpdir(), "yomiru-cache-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cache = join(dir, "dictionary.gz");
  await writeFile(cache, gzipSync("stale"));
  const rebuilt = gzipSync("regenerated");
  assert.deepEqual(await preparedCatalog(cache, async () => rebuilt), rebuilt);
});

test("production HTML identifies its build even before asset offload", () => {
  const html = '<html lang="en">';
  const render = id => releaseHtml({}, id).transformIndexHtml.handler(html);
  assert.equal(render(""), html);
  assert.match(render("gha-123-2"), /data-dpl-id="gha-123-2"/);
  assert.throws(() => render("gha-123-fake"));
});
