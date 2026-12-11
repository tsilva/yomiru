import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const stage = process.argv[2];
const load = name => import(pathToFileURL(resolve(stage, "quiz", name + ".mjs")));
const [{ createReadingWindow }, { createMasteryIdentityLookup }, { createGlossLookup },
  { createSenseLookup }, { dictionaryHint, episodeNames }] =
  await Promise.all(["reader", "mastery", "io", "dictionary-senses", "cues"].map(load));

globalThis.fetch = async uri => {
  if (uri.protocol !== "file:") throw new Error("Lookup benchmark reads local stage files only");
  try { return new Response(await readFile(uri)); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    return new Response("", { status: 404 });
  }
};

const identify = createMasteryIdentityLookup();
const read = createReadingWindow(undefined, globalThis.fetch, identify);
const hint = createGlossLookup(identify);
const lookup = createSenseLookup();
const normalizeReading = reading => reading?.normalize("NFKC").replace(/[ァ-ヶ]/gu,
  ch => String.fromCodePoint(ch.codePointAt(0) - 96));

function targets(parsed) {
  let offset = 0, previousType;
  const options = new Map(), types = new Map();
  for (const item of parsed.parts) {
    const text = item.units.flatMap(u => u.parts).map(piece => piece.text).join("");
    types.set(offset, previousType);
    if (item.lemma) options.set(offset + ":" + (offset + text.length), { item, start: offset, previousType });
    if (item.lemma || /\S/u.test(text)) previousType = item.type;
    offset += text.length;
  }
  for (const phrase of parsed.phrases ?? []) {
    const key = phrase.start + ":" + phrase.end;
    if (!options.has(key)) options.set(key, {
      item: phrase.lookup, start: phrase.start, previousType: types.get(phrase.start),
    });
  }
  return options;
}

async function project(row, names) {
  if (row.text.length > 512) return {};
  const [parsed] = await read([row.text], names);
  if (!parsed) return {};
  const output = {};
  for (const [key, { item, start, previousType }] of targets(parsed)) {
    const query = dictionaryHint(item, { text: row.text, start, cues: [row], previousType });
    const result = item.type === "Proper name" ? {} : await hint(query);
    const reading = normalizeReading(result.lookupReading ?? query.reading ?? item.masteryReading ??
      (/^[ぁ-ゖァ-ヶー]+$/u.test(item.lemma) ? item.lemma : undefined));
    const first = result.glosses?.[0];
    const base = item.type === "Suru verb" && item.lemma.endsWith("する") ? item.lemma.slice(0, -2) : item.lemma;
    const items = first ? await lookup(base) : [];
    const ids = [...new Set(items.filter(option => option.glosses.includes(first) &&
      (!reading || option.reading === reading || (item.type === "Suru verb" && option.reading + "する" === reading)))
      .map(option => option.id))];
    output[key] = { reading, trace: result.senseId, firstGlossSenseIds: ids };
  }
  return output;
}

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const groups = JSON.parse(Buffer.concat(chunks).toString("utf8"));
const results = [];
for (const { trackContext, rows } of groups) {
  const names = trackContext ? episodeNames(trackContext) : [];
  for (const row of rows) results.push(await project(row, names));
}
console.log(JSON.stringify(results));
