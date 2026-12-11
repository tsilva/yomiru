import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadReview, reviewedCases, sourceRows } from "./span-audit.mjs";

const json = async file => JSON.parse(await readFile(file, "utf8"));

// The round manifest contains show assignments and hashes only. Never open a
// combined benchmark, a sealed partition, or a review for a held-out show.
export async function stageReferences(root, destination) {
  const directory = join(root, "development-references");
  const files = await readdir(directory, { withFileTypes: true }).catch(error => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const references = {};
  if (files.length) {
    const { round, revision } = await json(join(root, "current-benchmark.json"));
    if (!/^[a-z0-9][a-z0-9-]*$/u.test(round)) throw new Error("Invalid benchmark round");
    const manifest = await json(join(root, "sealed-rounds", round, "private/benchmark.json"));
    if (!revision || manifest.revision !== revision) throw new Error("Development reference revision mismatch");
    const shows = new Set(manifest.groups.filter(group => group.split === "development").map(group => group.show));
    for (const file of files) {
      const id = /^netflix-(\d+)-review\.json$/u.exec(file.name)?.[1];
      if (!id || !file.isFile()) continue;
      const source = manifest.sources.find(item => item.id === id);
      if (!source || !shows.has(source.show)) continue;
      const capture = await json(join(root, "captures", `netflix-${id}-ja-annotated.json`));
      const { rows, digest } = sourceRows(capture);
      if (capture.source.watchId !== id || digest !== source.capture) throw new Error("Development capture changed");
      const { review } = await loadReview(join(directory, file.name), rows, digest);
      references[id] = reviewedCases(rows, review, "development").filter(item => item.status === "reviewed")
        .map(({ row: { start, end, text }, labels }) => ({ start, end, text, spans: [...labels.values()] }));
    }
  }
  // An isolated-world content script, never a web-accessible resource.
  await writeFile(destination, `globalThis.yomiruReferenceRows = ${JSON.stringify(references)};\n`);
}
