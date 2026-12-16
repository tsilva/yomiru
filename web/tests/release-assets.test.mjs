import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { dictionaryAsset } from "../lib/jmdict-catalog.mjs";
import { preparedCatalog, releaseAssets, releaseHtml, versionedFonts } from "../scripts/release-assets.mjs";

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

test("only the three public entry points advertise 24 hours to Cloudflare", async () => {
  const { headers } = JSON.parse(await readFile("vercel.json", "utf8"));
  const rules = headers.flatMap(rule => rule.headers
    .filter(header => /cache-control/i.test(header.key))
    .map(header => ({ source: rule.source, ...header })));
  assert.deepEqual(rules, ["/", "/robots.txt", "/sitemap.xml"].map(source =>
    ({ source, key: "Cloudflare-CDN-Cache-Control", value: "public, max-age=86400" })));
});

test("Nunito Sans stays local and every font URL is tied to its bytes", async () => {
  const html = await readFile("index.html", "utf8");
  assert.doesNotMatch(html, /fonts\.(googleapis|gstatic)\.com/);
  const sheet = new URL(import.meta.resolve("@fontsource-variable/nunito-sans"));
  const plugin = versionedFonts();
  const id = fileURLToPath(sheet);
  const css = await plugin.transform(await readFile(sheet, "utf8"), id);
  const urls = [...css.matchAll(/url\(([^)]+)\)/g)];
  assert.ok(urls.length > 0);
  for (const [, url] of urls) {
    const file = new URL(url, sheet);
    const digest = createHash("sha256").update(await readFile(file)).digest("hex");
    assert.ok(url.endsWith(".woff2?v=" + digest));
  }
  assert.equal(await plugin.transform("body {}", "other.css"), undefined);
  await assert.rejects(plugin.transform("body {}", id), /Missing Nunito Sans/);
});

// Opt in only after promotion and purge. CI must never probe the previous release.
const expectedRelease = process.env.YOMIRU_LIVE_RELEASE;
test("anonymous Cloudflare hits serve the promoted homepage and manifest", {
  skip: !expectedRelease,
}, async () => {
  assert.match(expectedRelease, /^gha-[1-9]\d*-[1-9]\d*$/);
  async function homepage(headers = {}) {
    const response = await fetch("https://yomiru.tsilva.eu/", {
      headers, redirect: "error", signal: AbortSignal.timeout(15000),
    });
    assert.equal(response.status, 200);
    const html = await response.text();
    const cache = response.headers.get("cf-cache-status");
    const release = html.match(/<html\b[^>]*\bdata-dpl-id="([^"]+)"/)?.[1];
    const manifest = html.match(/<meta name="release-manifest" content="([^"]+)"/)?.[1];
    console.log(cache, response.headers.get("cf-ray"), release);
    assert.equal(release, expectedRelease);
    assert.match(manifest ?? "", /^https:\/\/assets-yomiru\.tsilva\.eu\/site-assets\/([a-f0-9]{64})\/publication\.json\?v=\1$/);
    return { cache, manifest };
  }

  const origin = await homepage({ Cookie: "release-probe=1" });
  assert.ok(["BYPASS", "DYNAMIC"].includes(origin.cache));
  for (let attempt = 0; attempt < 3; attempt++) {
    const page = await homepage();
    assert.equal(page.manifest, origin.manifest);
    if (page.cache === "HIT") return;
  }
  assert.fail("No anonymous Cloudflare HIT for the promoted homepage");
});
