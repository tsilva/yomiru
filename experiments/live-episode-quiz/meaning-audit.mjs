import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Each fixture tests a specific click in a synthetic episode. Score the first
// meaning shown, never a secondary sense or an unrelated overlapping lookup.
export async function checkMeaning(fixture, parsed, hint, queryFor) {
  const { text, target, expect, type } = fixture;
  const start = text.indexOf(target), end = start + target.length;
  if (!target || start < 0 || text.lastIndexOf(target) !== start || (!expect && type !== "Proper name")) {
    throw new Error("Specify a unique click and expected meaning or proper name");
  }
  let offset = 0, previousType;
  const item = parsed.phrases?.find(p => p.start === start && p.end === end)?.lookup
    ?? parsed.parts.find((part, index) => {
      const left = offset;
      previousType = parsed.parts[index - 1]?.type;
      offset += part.units.flatMap(unit => unit.parts).reduce((sum, p) => sum + p.text.length, 0);
      return left === start && offset === end;
    });
  if (!item?.lemma) return { pass: false, reason: "missing" };
  return evaluate(item, hint, type, expect, queryFor?.(item, { text, start, previousType }));
}

async function evaluate(item, hint, type, expect, query) {
  const actual = { lemma: item.lemma, type: item.type };
  if (type && type !== item.type) return { ...actual, pass: false, reason: "type" };
  if (item.type === "Proper name") return { ...actual, pass: type === item.type, reason: "name" };
  const verb = item.type === "Verb" || item.type?.endsWith(" verb");
  const result = await hint(query ?? { ...item, reading: verb ? item.masteryReading : item.lookupReading });
  const first = result.primary || result.formGloss || result.glosses?.[0] || result.componentGlosses?.[0]?.gloss || "";
  const pass = Boolean(first) && new RegExp(expect, "iu").test(first);
  return { ...actual, first, pass, reason: pass ? "match" : "meaning" };
}

export async function auditMeanings(stage, fixtures) {
  const load = name => import(pathToFileURL(resolve(stage, "quiz", name + ".mjs")));
  const [{ createReadingWindow }, { createGlossLookup }, { createMasteryIdentityLookup }, cues] =
    await Promise.all(["reader", "io", "mastery", "cues"].map(load));
  const previous = globalThis.fetch;
  globalThis.fetch = async url => {
    if (url.protocol !== "file:") throw new Error("Only local dictionary files are allowed");
    try { return new Response(await readFile(url)); }
    catch (error) {
      if (error.code !== "ENOENT") throw error;
      return new Response("", { status: 404 });
    }
  };
  try {
    const identify = createMasteryIdentityLookup();
    const read = createReadingWindow(undefined, globalThis.fetch, identify);
    const hint = createGlossLookup(identify);
    const results = [];
    for (const fixture of fixtures) {
      const names = cues.episodeNames?.([...(fixture.context ?? []), fixture.text]) ?? [];
      const [parsed] = await read([fixture.text], names);
      results.push({ ...fixture, ...await checkMeaning(fixture, parsed, hint, cues.dictionaryHint) });
    }
    const passed = results.filter(r => r.pass).length;
    const groups = {};
    for (const { group, pass } of results) {
      const counts = groups[group] ??= { passed: 0, total: 0 };
      counts.total++;
      if (pass) counts.passed++;
    }
    return { passed, total: results.length, groups, results };
  } finally { globalThis.fetch = previous; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const fixtures = JSON.parse(await readFile(new URL("meaning-cases.json", import.meta.url)));
  console.log(JSON.stringify(await auditMeanings(process.argv[2] ?? ".local/chrome-extension", fixtures)));
}
