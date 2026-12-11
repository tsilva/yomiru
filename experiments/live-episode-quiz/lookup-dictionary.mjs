import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createSenseLookup } from "./dictionary-senses.mjs";

const [directory, ...headwords] = process.argv.slice(2);
if (!directory || !headwords.length) {
  throw new Error("Usage: lookup-dictionary.mjs SENSE_INDEX_DIRECTORY HEADWORD [HEADWORD ...]");
}
async function load(url) {
  const name = basename(fileURLToPath(url));
  if (!/^[\da-f]+\.json$/u.test(name)) throw new Error("Invalid dictionary index shard");
  try { return new Response(await readFile(resolve(directory, name))); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    return new Response("", { status: 404 });
  }
}
const lookup = createSenseLookup(load);
const { archiveSha256 } = JSON.parse(await readFile(resolve(directory, "manifest.json")));
const results = [];
for (const headword of headwords) {
  const candidates = await lookup(headword);
  results.push({ headword, candidates: candidates.map(candidate => ({
    ...candidate, citation: candidate.id + "/" + candidate.reading,
  })) });
}
console.log(JSON.stringify({ archiveSha256, results }, null, 2));
