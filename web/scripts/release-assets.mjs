import { readFile, mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { dirname, join } from "node:path";
import { buildCatalog } from "./jmdict-catalog.mjs";
import { dictionaryAsset } from "../lib/jmdict-catalog.mjs";

const sha = data => createHash("sha256").update(data).digest("hex");
// Bind cache hits to the verified dictionary rows, independent of zlib version.
const catalogHash = "627c3b184402ee310dd5645a73fb9d747a1cab34eeecee749b5668a4fb5d51c3";
export async function preparedCatalog(cache, build = buildCatalog) {
  if (!cache) return undefined;
  try {
    const bytes = await readFile(cache);
    if (sha(gunzipSync(bytes, {maxOutputLength:128 * 1024 * 1024})) === catalogHash) return bytes;
  } catch (error) {
    if (error.code !== "ENOENT") console.warn("Ignoring an invalid catalog cache");
  }
  const bytes = await build();
  await mkdir(dirname(cache), {recursive:true});
  await writeFile(cache,bytes);
  return bytes;
}

export async function releaseAssets(mode, directory, catalog) {
  if (!mode) return {};
  if (!["public","all"].includes(mode) || !catalog || !directory) throw Error("Incomplete asset settings");
  const files = {
    [dictionaryAsset.slice(1)]: "application/gzip",
    "assets/hero.webp": "image/webp", "assets/hero-portrait.webp": "image/webp",
    "assets/fox.png": "image/png", "og-image.png": "image/png", "apple-touch-icon.png": "image/png",
    "favicon.ico": "image/x-icon",
  };
  const assets = {};
  for (const [file,contentType] of Object.entries(files)) {
    const digest = sha(file === dictionaryAsset.slice(1) ? catalog : await readFile(join("public",file)));
    assets[file] = {contentType, url:"https://assets-yomiru.tsilva.eu/site-assets/" + digest + "/" + file + "?v=" + digest};
  }
  await mkdir(directory,{recursive:true});
  await writeFile(join(directory,"public.json"), JSON.stringify(assets));
  return assets;
}

export function releaseHtml(assets,id) {
  return { name:"versioned-landing", transformIndexHtml: {order:"post",handler(html) {
    if (!id) return html;
    if (!/^gha-[1-9]\d*-[1-9]\d*$/.test(id)) throw Error("Invalid release ID");
    for (const path of ["favicon.ico","apple-touch-icon.png","og-image.png"]) {
      if (!assets[path]) continue;
      html = html.replace('"./' + path + '"','"/' + path + '"');
      html = html.replace('"' + (path === "og-image.png" ? "https://yomiru.tsilva.eu/" : "/") + path + '"',
        '"' + assets[path].url + '"');
    }
    return html.replace("<html ", '<html data-dpl-id="' + id + '" ');
  }}};
}

// Let Vite keep the relative CSS references inside its sealed R2 graph.
// The query matches the publication manifest even when a font file changes.
export function versionedFonts() {
  const stylesheet = new URL(import.meta.resolve("@fontsource-variable/nunito-sans"));
  return {
    name: "versioned-nunito-sans",
    apply: "build",
    enforce: "pre",
    async transform(css, id) {
      if (id !== fileURLToPath(stylesheet)) return;
      const urls = [...css.matchAll(/url\((\.\/files\/[\w-]+\.woff2)\)/g)];
      if (!urls.length) throw Error("Missing Nunito Sans font files");
      for (const [original, path] of urls) {
        const digest = sha(await readFile(new URL(path, stylesheet)));
        css = css.replace(original, `url(${path}?v=${digest})`);
      }
      return css;
    },
    async generateBundle() {
      this.emitFile({ type: "asset", fileName: "nunito-sans-license.txt",
        source: await readFile(new URL("LICENSE", stylesheet)) });
    },
  };
}
