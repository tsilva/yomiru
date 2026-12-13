import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { linkedProgress, linkedStars, resolvePracticeIds } from "../src/practice-identities.mjs";
import { dictionaryLoader, studyDictionary, studyEntries } from "../src/study-dictionary.mjs";
import { toggleDictionaryStar, readStarredDefinitions } from "../src/dictionary-stars.mjs";
import { planSession } from "../src/study-session.mjs";
import { linkPracticeProgress } from "../src/vocabulary-practice-storage.mjs";

const hash = key => "ja-" + createHash("sha256").update(JSON.stringify(key)).digest("hex");
const id = hash(["jmdict", 1381390, "あおい"]);
const old = hash(["青い", "アオイ", "形容詞/一般"]);
const word = { id: old, word: "青い", reading: "あおい", romaji: "aoi", meanings: ["blue"], pos: "形容詞", forms: [] };
const legacy = { id: old, vocabulary: word, readingKey: word.reading, meaningKey: "blue", halfLife: 0,
  lastSeenAt: 12, reviewContext: { correct: false }, dueAt: 0 };
const activity = new Map([[id, { id, word: "蒼い", reading: word.reading, exposures: 1, peeks: 0,
  type: "I-adjective", dictionaryGloss: "blue", meaning: "blue",
  study: { pos: word.pos, meaning: "blue", senseId: "1381390.1" } }]]);
const dictionary = await studyDictionary();
const signal = new AbortController().signal;
const lookup = async spelling => spelling === word.word ? [{ ...word, id }] : [];
const empty = new Map();

test("one linked row carries Netflix activity, the saved review and either star through both searches", async () => {
  const links = await resolvePracticeIds(new Map([[old, legacy]]), empty, lookup, signal);
  assert.deepEqual([...links], [[old, id]]);
  const canonical = linkedProgress(id, undefined, [legacy]);
  const records = new Map([[old, legacy], [id, canonical]]);
  const restored = await resolvePracticeIds(records, empty, null, signal);
  assert.deepEqual(restored, links);
  const history = await linkPracticeProgress(records, restored);
  assert.deepEqual([...history.keys()], [id]);
  assert.equal(records.get(old).vocabulary.id, old);
  assert.equal(canonical.vocabulary.id, id);
  const stars = linkedStars(new Map([[old, old], [id, id]]), links);
  assert.deepEqual([...stars], [[id, id]]);
  const entries = studyEntries(dictionary, activity, stars, empty, history, links);
  const load = dictionaryLoader(history, entries, stars, activity);
  for (const query of ["青い", "蒼い", "aoi", "あおい"]) {
    const { words } = await load({ query }, signal);
    assert.deepEqual(words.map(row => row.id), [id]);
    assert.deepEqual(words[0].aliases, ["青い"]);
    assert.equal(activity.get(words[0].id).exposures, 1);
  }
  const plan = planSession(entries, history, activity, stars, 100);
  assert.equal(plan.due, 1);
  assert.equal(plan.questions.filter(q => q.card.id === id).length, 1);
  assert.equal(plan.questions[0].previous, canonical);
  assert.ok(!plan.introductions.some(q => q.card.id === id));
});

test("a spelling match alone keeps a saved word visible without reviving an uncertain card", async () => {
  const history = new Map([[id, linkedProgress(id, undefined, [legacy])]]);
  const uncertain = new Map([[id, { ...activity.get(id), study: undefined, dictionaryGloss: "", meaning: "" }]]);
  const entries = studyEntries(dictionary, uncertain, empty, empty, history);
  assert.equal(entries.get(id).source, undefined);
  const load = dictionaryLoader(history, entries, empty, uncertain);
  const { words } = await load({ query: "蒼い" }, signal);
  assert.deepEqual(words.map(row => row.word), ["青い"]);
  assert.ok(!planSession(entries, history, uncertain, empty, 100, 200).questions.some(q => q.card.id === id));
});

test("only unique spelling, reading and gloss matches link and unrelated homophones stay separate", async () => {
  const records = new Map([[old, legacy]]);
  const entry = { ...word, id };
  for (const rows of [[], [entry, { ...entry, id: hash(["other"]) }], [{ ...entry, reading: "あお" }],
    [{ ...entry, meanings: ["mallow"] }], [word]]) {
    assert.equal((await resolvePracticeIds(records, empty, async () => rows, signal)).size, 0);
  }
  const mallow = { ...word, id: hash(["葵"]), word: "葵", meanings: ["mallow"] };
  const nounId = hash(["jmdict", 1151180, "あおい"]);
  const links = await resolvePracticeIds(records, new Map([[mallow.id, mallow]]),
    async spelling => spelling === "葵" ? [{ ...mallow, id: nounId }] : lookup(spelling), signal);
  assert.equal(links.get(mallow.id), nounId);
  assert.notEqual(links.get(old), links.get(mallow.id));
});

test("canonical reviews take precedence without combining evidence or changing the old rows", () => {
  const current = { ...legacy, id, halfLife: 8, dueAt: 900, checks: [{ correct: true }],
    vocabulary: { ...word, id, word: "蒼い" } };
  const linked = linkedProgress(id, current, [legacy]);
  assert.equal(linked.dueAt, 900);
  assert.equal(linked.halfLife, 8);
  assert.deepEqual(linked.checks, current.checks);
  assert.deepEqual(linked.vocabulary.aliases, ["青い"]);
  assert.equal(current.legacyIds, undefined);
  assert.deepEqual(linkedProgress(id, linked, [legacy]), linked);
});

test("unstarring a linked row clears both stored stars without touching other definitions", t => {
  const values = new Map([
    ["yomiru-dictionary-stars", JSON.stringify([[old, old], [id, id], ["other", "other"]])],
    ["yomiru-starred-definitions", JSON.stringify([[old, word], [id, { ...word, id }], ["other", {}]])],
  ]);
  globalThis.window = { localStorage: { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) } };
  t.after(() => { delete globalThis.window; });
  const links = new Map([[old, id]]);
  const target = { ...word, root: id, id, source: "JMdict" };
  assert.deepEqual([...toggleDictionaryStar(target, links)], [["other", "other"]]);
  assert.deepEqual([...readStarredDefinitions().keys()], ["other"]);
  assert.ok(toggleDictionaryStar(target, links).has(id));
});
