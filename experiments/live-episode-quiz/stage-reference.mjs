import { readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadReview, reviewedCases, sourceRows } from "./span-audit.mjs";
import { developmentLookups, enrichReferences, optionalJSON } from "./reference-targets.mjs";

const json = async file => JSON.parse(await readFile(file, "utf8"));

// Only the round manifest and the isolated development partition are eligible.
export async function collectReferences(root) {
  const directory = join(root, "development-references");
  const files = await readdir(directory, { withFileTypes: true }).catch(error => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const references = {}, reports = {};
  if (files.length) {
    const { round, revision } = await json(join(root, "current-benchmark.json"));
    if (!/^[a-z0-9][a-z0-9-]*$/u.test(round)) throw new Error("Invalid benchmark round");
    const manifest = await json(join(root, "sealed-rounds", round, "private/benchmark.json"));
    if (!revision || manifest.revision !== revision) throw new Error("Development reference revision mismatch");
    const shows = new Set(manifest.groups.filter(group => group.split === "development").map(group => group.show));
    const lookup = await developmentLookups(root, join(root, "../netflix-extension-assets/gloss/senses"), revision);
    for (const file of files) {
      const id = /^netflix-(\d+)-review\.json$/u.exec(file.name)?.[1];
      if (!id || !file.isFile()) continue;
      const source = manifest.sources.find(item => item.id === id);
      if (!source || !shows.has(source.show)) continue;
      const capture = await json(join(root, "captures", `netflix-${id}-ja-annotated.json`));
      const { rows, digest } = sourceRows(capture);
      if (capture.source.watchId !== id || digest !== source.capture) throw new Error("Development capture changed");
      const { review } = await loadReview(join(directory, file.name), rows, digest);
      const cases = reviewedCases(rows, review, "development").filter(item => item.status === "reviewed");
      const context = await optionalJSON(join(directory, `netflix-${id}-context.json`));
      const gaps = await enrichReferences({ rows, digest, cases, show: source.show, lookup, context });
      references[id] = cases.map(({ row: { start, end, text }, labels }) =>
        ({ start, end, text, spans: [...labels.values()] }));
      const spans = references[id].flatMap(row => row.spans);
      reports[id] = {
        cues: cases.length, spans: spans.length,
        dictionaryReadings: spans.filter(s => s.reference?.dictionaryReading).length,
        dictionarySenses: spans.filter(s => s.reference?.senseId).length,
        localTargets: spans.filter(s => s.reference?.localFields).length,
        gaps,
      };
    }
  }
  return { references, reports };
}

export async function stageReferences(root, destination) {
  const { references } = await collectReferences(root);
  // An isolated-world content script, never a web-accessible resource.
  await writeFile(destination, `globalThis.yomiruReferenceRows = ${JSON.stringify(references)};\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] !== "--audit") throw new Error("Usage: node stage-reference.mjs --audit");
  const root = fileURLToPath(new URL("../../.local/parser-research/", import.meta.url));
  const { reports } = await collectReferences(root);
  console.log(JSON.stringify(reports, null, 2));
}
