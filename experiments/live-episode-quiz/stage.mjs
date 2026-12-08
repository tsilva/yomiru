import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { stageEnglishGloss } from "./stage-gloss.mjs";

const [output, ipadic, wasm, index, japanese, english, artwork] = process.argv.slice(2);
if (!output || !ipadic || !wasm || !index || !japanese || !english || !artwork) {
  throw new Error("Usage: node stage.mjs OUTPUT IPADIC_DIR WASM_DIR INDEX JA_SRT EN_SRT ARTWORK");
}
const root = dirname(fileURLToPath(import.meta.url));
await mkdir(output);
for (const name of ["quiz", "live-spans", "assets", "assets/ipadic", "assets/wasm"]) await mkdir(resolve(output, name));
const jobs = [
  [resolve(root, "manifest.json"), "manifest.json"], [resolve(root, "serve.mjs"), "serve.mjs"],
  [index, "assets/span-index.json"], [japanese, "assets/ja.srt"], [english, "assets/en.srt"],
  [artwork, "assets/artwork.webp"], [resolve(root, "../../stremio-web-extension/icons/32.png"), "assets/fox.png"],
];
for (const name of ["preview.html", "preview.css", "preview.mjs", "quiz.css", "bridge.html", "bridge.mjs",
  "stremio.js", "cues.mjs", "player.mjs", "io.mjs", "morphology.mjs", "reader.mjs", "reading-worker.mjs",
  "calibrate.mjs", "peek-recovery.mjs"]) {
  jobs.push([resolve(root, name), `quiz/${name}`]);
}
for (const name of ["matcher.mjs", "lexicon.mjs", "ranker.mjs", "reference.mjs"]) {
  jobs.push([resolve(root, "../live-spans", name), `live-spans/${name}`]);
}
for (const name of ["metadata.json", "dict.trie", "dict.valsidx", "dict.vals", "dict.wordsidx", "dict.words",
  "matrix.mtx", "char_def.bin", "unk.bin", "NOTICE.txt"]) jobs.push([resolve(ipadic, name), `assets/ipadic/${name}`]);
for (const name of ["lindera_wasm.js", "lindera_wasm_bg.wasm", "LICENSE"]) {
  jobs.push([resolve(wasm, name), `assets/wasm/${name}`]);
}
for (const name of ["wanakana.min.js", "wanakana.LICENSE"]) {
  jobs.push([resolve(root, "../../stremio-web-extension/vendor", name), `assets/${name}`]);
}
await Promise.all([
  ...jobs.map(([src, dst]) => copyFile(src, resolve(output, dst))),
  stageEnglishGloss(resolve(output, "assets")),
]);
await writeFile(resolve(output, "package.json"), '{"private":true,"type":"module","scripts":{"dev":"node serve.mjs"}}\n');
