import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { dictionaryRows } from "../scripts/jmdict-catalog.mjs";
import { addFrequencyRanks, frequencySpellings } from "../scripts/dictionary-frequency.mjs";
import { dictionaryFrequencyColumns, dictionaryVerbType, readCatalog } from "../src/dictionary-catalog.mjs";
import { sortVocabularyByColumn } from "../src/vocabulary-study.mjs";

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

test("frequency ranks resolve spelling and reading, including aliases and ambiguous kana", async () => {
  const alternate = { ...run, kanji: [...run.kanji, form("奔る", false)] };
  const particle = { id: "2000000", kanji: [], kana: [form("のり")], sense: [sense(["prt"], "synthetic particle")] };
  const packed = [alternate, cut, wear, starch, particle].flatMap(dictionaryRows);
  const index = frequencySpellings(packed);
  const commonKana = frequencySpellings([packed.at(-1)]);
  const rank = (word, reading, value) => [word, "freq", { reading, frequency: { value } }];
  assert.equal(addFrequencyRanks(index, commonKana, [
    rank("走る", "はしる", 200), rank("奔る", "ハシル", 120), rank("走る", "はしる", 205),
    rank("走る", "そうる", 5), ["きる", "freq", { value: 1 }], ["のり", "freq", { value: 2 }],
    rank("切る", "きる", 90), rank("着る", "きる", 300),
  ], 9), 4);
  assert.equal(packed.at(-1)[9], 2);
  assert.equal(addFrequencyRanks(index, commonKana, [rank("着る", "きる", 45), rank("切る", "きる", 150)], 10), 2);

  const saved = { id: idFor(run), word: "走る", reading: "はしる", meanings: ["to run"], forms: [] };
  const personal = [saved, ...[starch, cut].map(entry => ({
    id: idFor(entry), word: entry.kanji[0].text, reading: entry.kana[0].text, meanings: [], forms: [],
  }))];
  const search = await readCatalog(packed)(personal);
  const ids = words => words.map(word => word.id);
  const anime = { column: "anime-frequency", direction: "ascending" };
  const options = { sort: anime.column, category: "Verb", query: "to", direction: anime.direction };
  const result = await search(options);
  assert.deepEqual(result.words.map(word => word.animeRank), [90, 120, 300]);
  assert.deepEqual(ids((await search({ ...options, sort: "drama-frequency", direction: "descending" })).words),
    [idFor(cut), idFor(wear), idFor(run)]);
  assert.deepEqual(ids((await search({ ...options, sort: "drama-frequency" })).words),
    [idFor(wear), idFor(cut), idFor(run)]);

  const starred = (await search({ ids: [saved.id, idFor(starch), idFor(cut)] })).words;
  assert.equal(starred[0].animeRank, 120);
  assert.deepEqual(ids(sortVocabularyByColumn(starred, anime, dictionaryFrequencyColumns.get(anime.column))),
    [idFor(cut), idFor(run), idFor(starch)]);
});

test("frequency orders all filtered results before paging, with unranked exact matches last", async () => {
  const records = Array.from({ length: 42 }, (_, i) =>
    record(String(i + 1), "試す", "ためす", ["v5s"], i === 41 ? "test" : "to test"));
  const packed = records.flatMap(dictionaryRows);
  // Direct ranks exercise the packed schema and put the most common entry across the page boundary.
  packed.slice(0, -1).forEach((row, i) => { row[9] = 100 - i; });
  const search = await readCatalog(packed)([]);
  const options = { sort: "anime-frequency", query: "test", category: "Verb" };
  const first = await search(options);
  const last = await search({ ...options, offset: first.nextOffset });
  assert.equal(first.words[0].id, idFor(records[40]));
  assert.equal(first.nextOffset, 40);
  assert.deepEqual(last.words.map(word => word.animeRank), [100, undefined]);
  assert.equal(last.words.at(-1).id, idFor(records[41]));
  assert.equal(last.nextOffset, null);
});
