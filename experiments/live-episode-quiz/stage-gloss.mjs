import { copyFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const requireWeb = createRequire(new URL("../../web/package.json", import.meta.url));
const requireVite = createRequire(requireWeb.resolve("vite/package.json"));

export function stageBrowserModule(source, outfile, format = "esm") {
  return requireVite("esbuild").build({
    entryPoints: [fileURLToPath(source)], outfile, bundle: true, format, platform: "browser",
  });
}

export async function stageEnglishGloss(assets) {
  const inflectors = requireWeb.resolve("en-inflectors/package.json");
  const stemmer = createRequire(inflectors).resolve("en-stemmer/package.json");
  await Promise.all([
    stageBrowserModule(new URL("../../web/src/conjugation-english.mjs", import.meta.url),
      resolve(assets, "conjugation-english.mjs")),
    ...[[inflectors, "en-inflectors"], [stemmer, "en-stemmer"]].map(([manifest, name]) =>
      copyFile(resolve(dirname(manifest), "LICENSE.md"), resolve(assets, `${name}.LICENSE`))),
  ]);
}
