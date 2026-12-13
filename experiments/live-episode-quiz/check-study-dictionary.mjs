// Offline integration check. Read only the frozen development split and local dictionary assets.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { studyDictionary } from "../../web/src/study-dictionary.mjs";
import { additions } from "../../web/lib/study-forms.mjs";
import { createMasteryIdentityLookup } from "../../.local/chrome-extension/quiz/mastery.mjs";
import { createReadingWindow } from "../../.local/chrome-extension/quiz/reader.mjs";

const research = new URL("../../.local/parser-research/", import.meta.url);
const json = async file => JSON.parse(await readFile(new URL(file, research), "utf8"));
const { revision, directory } = await json("current-lookup-benchmark.json");
assert.match(revision, /^[a-f0-9]{64}$/u);
assert.equal(directory, `lookup-benchmarks/${revision}`);
const { cases } = await json(`${directory}/development.json`);
const reviewed = cases.filter(item => item.status === "reviewed").flatMap(item => item.labels);
const load = async url => {
  assert.equal(url.protocol, "file:");
  return new Response(await readFile(url));
};
const identify = createMasteryIdentityLookup(load);
const read = createReadingWindow(undefined, load, identify);
const dictionary = await studyDictionary();
const roots = dictionary.filter(item => item.entry);
for (const item of roots) {
  const match = await identify(item.word, item.reading);
  assert.equal(match?.id, item.id, `Check JMdict entry for ${item.word}`);
}
for (const item of additions.values()) {
  assert.ok(reviewed.some(span => span.text === item.word && (!item.base || span.lemma === item.base)),
    `No reviewed development match for ${item.word}`);
  const [parsed] = await read([(item.base ? "" : "食べ") + item.word + "。"]);
  const terms = [...parsed.parts, ...(parsed.phrases ?? []).map(phrase => phrase.lookup)];
  assert.ok(terms.some(term => term.masteryIdentity?.id === item.id), `Check live mapping for ${item.word}`);
}
console.log(`Matched ${roots.length} JMdict entries and ${additions.size} reviewed additions.`);
