import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { dictionaryRows } from "../scripts/jmdict-catalog.mjs";
import { dictionaryVerbType, readCatalog } from "../src/dictionary-catalog.mjs";

const form = (text, common = true) => ({ text, common, tags: [], appliesToKanji: ["*"] });
const sense = (partOfSpeech, text, appliesToKanji = ["*"]) => ({
  partOfSpeech, appliesToKanji, appliesToKana: ["*"], misc: [], gloss: [{ lang: "eng", text }],
});
const record = (id, written, reading, tags, gloss) => ({
  id, kanji: [form(written)], kana: [form(reading)], sense: [sense(tags, gloss)],
});
const run = record("1402540", "走る", "はしる", ["v5r", "vi"], "to run");
const cut = record("1378220", "切る", "きる", ["v5r", "vt"], "to cut");
const wear = record("1421560", "着る", "きる", ["v1", "vt"], "to put on");
const starch = record("1587230", "糊", "のり", ["n"], "paste");
const idFor = ({ id, kana }) => "ja-" + createHash("sha256")
  .update(JSON.stringify(["jmdict", Number(id), kana[0].text])).digest("hex");

test("browses and searches classified verbs beyond the personal collection", async () => {
  const compound = record("2805000", "駆け走る", "かけはしる", ["v5r"], "to run at full speed");
  const packed = [run, cut, wear, starch, compound].flatMap(dictionaryRows);
  const search = await readCatalog(packed)([]);
  for (const query of ["走る", "はしる", "hashiru", "to run"]) {
    const { words, nextOffset } = await search({ category: "Verb", query });
    assert.deepEqual([words[0].id, dictionaryVerbType(words[0])], [idFor(run), "Godan"]);
    assert.ok(!words[0].aliases.includes("はしる"));
    assert.equal(nextOffset, null);
  }
  assert.deepEqual((await search({ category: "Noun", query: "走る" })).words, []);
  const { words } = await search({ category: "Verb", query: "kiru" });
  assert.deepEqual(new Set(words.map(row => row.id)), new Set([idFor(cut), idFor(wear)]));
});

test("classifies an older starred verb and merges aliases by the shared entry ID", async () => {
  const historical = { id: idFor(run), word: "奔る", reading: "はしる", meanings: ["to run"], forms: [] };
  const search = await readCatalog([run, cut, wear].flatMap(dictionaryRows))([historical]);
  const { words } = await search({ ids: [historical.id], category: "Verb" });
  assert.equal(words[0].pos, "動詞");
  assert.equal(words[0].verbGroup, "godan");
  assert.equal(words[0].root, historical.id);
  assert.ok(words[0].aliases.includes("奔る"));
  assert.equal((await search({ category: "Verb", query: "奔る" })).words.length, 1);
});

test("the Verb sort paginates through the full result set", async () => {
  const records = Array.from({ length: 85 }, (_, i) => record(String(i), "試す", "ためす", ["v5s"], "to test"));
  const search = await readCatalog(records.flatMap(dictionaryRows))([]);
  const options = { category: "Verb", sort: "subcategory" };
  const first = await search(options);
  const second = await search({ ...options, offset: first.nextOffset });
  const third = await search({ ...options, offset: second.nextOffset });
  assert.deepEqual([first.words.length, second.words.length, third.words.length], [40, 40, 5]);
  assert.equal(third.nextOffset, null);
  assert.equal(new Set([...first.words, ...second.words, ...third.words].map(word => word.id)).size, 85);
});
