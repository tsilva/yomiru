import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { dictionaryLoader, studyDictionary, studyEntries, studyCard, verbFamilies } from "../src/study-dictionary.mjs";
import { planSession, studyMastery } from "../src/study-session.mjs";
import { gradePracticeCard, masteryAt, presentPracticeCard, wasMastered } from "../src/vocabulary-practice.mjs";
import { readActivitySnapshot } from "../lib/netflix-activity-protocol.mjs";
import { studyAddition, additions } from "../lib/study-forms.mjs";

const day = 86_400_000;
const now = Date.UTC(2026, 0, 1);
const dictionary = await studyDictionary();
const empty = new Map();
const entries = studyEntries(dictionary, null, empty);
const find = word => [...entries.values()].find(item => item.word === word);

test("shared vocabulary has distinct identities for JMdict roots and reviewed forms", () => {
  assert.equal(entries.size, dictionary.length);
  for (const word of entries.values()) {
    if (word.entry) {
      const digest = createHash("sha256").update(JSON.stringify(["jmdict", word.entry, word.reading])).digest("hex");
      assert.equal(word.id, "ja-" + digest);
    } else {
      assert.equal(additions.get(word.id).word, word.word);
      if (word.form) assert.equal(entries.get(word.baseId).word, word.base);
      const term = { units: [{ parts: [{ text: word.word }] }], lemma: word.base || word.word };
      assert.equal(studyAddition(term).id, word.id);
      assert.equal(studyAddition({ ...term, type: "Proper name" }), undefined);
    }
  }
  assert.notEqual(find("飲む").id, find("飲んだ").id);
});

test("dictionary details group forms by base identity and put the dictionary form first", () => {
  const root = find("会う");
  const variant = find("会いたい");
  const families = verbFamilies(entries);
  assert.deepEqual(families.get(variant.baseId).map(item => item.word), ["会う", "会った", "会いたい", "会える"]);
  assert.equal(families.get(root.id)[0], root);
  assert.equal(families.has(find("雨").id), false);

  const other = { ...root, id: "another-entry" };
  const partial = new Map([[variant.id, variant], [other.id, other]]);
  assert.equal(verbFamilies(partial).size, 0);
  partial.set(root.id, root);
  assert.deepEqual(verbFamilies(partial).get(root.id), [root, variant]);
});

test("cold start teaches a family and poses both kinds of form and word questions", () => {
  const { questions, introductions, due } = planSession(entries, empty, null, empty, now);
  assert.equal(due, 0);
  assert.equal(questions.length, 10);
  assert.equal(introductions.length, 10);
  assert.equal(new Set(questions.map(q => q.card.id)).size, 10);
  assert.equal(new Set(questions.map(q => q.instruction)).size, 4);
  for (const { choices, card, root } of questions) {
    assert.ok(choices.length >= 3);
    assert.ok(choices.includes(card));
    assert.equal(new Set(choices.map(c => c.meaningKey)).size, choices.length);
    assert.equal(new Set(choices.map(c => c.readingKey)).size, choices.length);
    if (root) assert.ok(choices.every(c => c.baseId === root.id || c.id === root.id));
  }
});

test("priorities respect due dates, stars, peeks, quiz context and frequency without grading activity", () => {
  const ids = ["水", "猫", "雨", "犬", "友達", "花"].map(word => find(word).id);
  const [water, cat, rain, dog, friend, flower] = ids;
  const progress = new Map([
    [water, { readingKey: "みず", halfLife: 1, dueAt: now, lastAttempt: { direction: "english" } }],
    [flower, { readingKey: "はな", halfLife: 4, dueAt: now + day }],
  ]);
  const stars = new Map([[cat, cat], [flower, flower]]);
  const activity = new Map([[rain, { peeks: 3 }], [dog, { missed: 1 }], [friend, { exposures: 90 }]]);
  const { questions, due } = planSession(entries, progress, activity, stars, now, 5);
  assert.equal(due, 1);
  assert.deepEqual(questions.map(q => q.card.id), ids.slice(0, 5));
  assert.equal(questions[0].direction, "japanese");
  assert.equal(questions[0].previous, progress.get(water));
  assert.equal(progress.size, 2);
});

test("Netflix adds identifiable vocabulary outside the starter set, with no arbitrary fallback cards", () => {
  const id = "ja-" + "a".repeat(64);
  const row = { id, word: "図書館", reading: "としょかん", dictionaryGloss: "library", peeks: 4, exposures: 7 };
  const activity = readActivitySnapshot([row, { ...row, id: "netflix:unresolved" }]);
  const extended = studyEntries(dictionary, activity, empty);
  assert.equal(extended.size, entries.size + 1);
  const { questions } = planSession(extended, empty, activity, empty, now);
  assert.equal(questions[0].card.meaning, "library");
});

function answer(previous, at, direction, correct = true, spaced = true) {
  const card = studyCard(find("飲む"));
  const { word, event } = presentPracticeCard(card, previous, String(at), at);
  return gradePracticeCard(word, event, { at, choices: 4, correct, direction, spaced, review: event.due });
}

test("Practice shows the saved mastery change and keeps retries at the post-miss score", () => {
  const first = answer(undefined, now, "english");
  assert.deepEqual(studyMastery(undefined, null, now), { from: 0, score: 0 });
  assert.deepEqual(studyMastery(undefined, { word: first }, now), { from: 0, score: 9 });
  const at = first.dueAt;
  const missed = answer(first, at, "japanese", false);
  assert.deepEqual(studyMastery(first, null, at), { from: 6, score: 6 });
  assert.deepEqual(studyMastery(first, { previous: first, word: missed }, at), { from: 6, score: 1 });
  assert.deepEqual(studyMastery(missed, null, at), { from: 1, score: 1 });
  const revealed = answer(first, at, "japanese", false, false);
  assert.deepEqual(studyMastery(first, { previous: first, word: revealed }, at), { from: 6, score: 6 });
});

test("100% requires delayed success in both directions, decays, and is lost on a lapse", () => {
  let word = answer(undefined, now, "english");
  assert.equal(Math.round(masteryAt(word, now)), 9);
  for (const gap of [1, 3, 7, 14, 30, 60]) {
    const at = word.dueAt;
    assert.equal(at - word.updatedAt, day * gap);
    word = answer(word, at, "english");
    assert.ok(masteryAt(word, at) < 100);
    assert.equal(wasMastered(word), false);
  }
  const time = word.dueAt;
  word = answer(word, time, "japanese");
  assert.equal(masteryAt(word, time), 100);
  assert.ok(masteryAt(word, time + 30 * day) < 100);
  assert.ok(wasMastered(word));
  word = answer(word, word.dueAt, "english", false);
  assert.equal(wasMastered(word), false);
  assert.ok(masteryAt(word, word.updatedAt) < 100);
});

test("early repeats and assistance cannot advance the schedule", () => {
  const word = answer(undefined, now, "english");
  assert.equal(answer(word, now + 100, "japanese").dueAt, word.dueAt);
  assert.equal(answer(word, word.dueAt, "japanese", true, false).halfLife, word.halfLife);
  assert.equal(answer(undefined, now, "english", true, false).halfLife, 0);
});

test("the dictionary includes words from pre-existing browser mastery records", async () => {
  const { signal } = new AbortController();
  const load = dictionaryLoader(new Map([
    ["saved-word", { readingKey: "みず", meaningKey: "water" }],
  ]));
  const { words } = await load({ query: "water" }, signal);
  assert.deepEqual(words.map(({ root, word, meanings }) => [root, word, meanings]), [["saved-word", "みず", ["water"]]]);
  const starred = await load({ ids: ["saved-word"] }, signal);
  assert.deepEqual(starred.words, words);
});

test("older stars without scores still resolve in the dictionary without adding questions", async () => {
  const id = "practice-demo:駅";
  const load = dictionaryLoader(empty, entries, new Map([[id, id]]));
  const { words } = await load({ ids: [id] }, new AbortController().signal);
  assert.equal(words[0].word, "駅");
  assert.equal(words[0].root, id);
  assert.ok(!entries.has(id));
});

test("older scores keep the original spelling even without a vocabulary snapshot", async () => {
  const id = "practice-demo:切符";
  const load = dictionaryLoader(new Map([[id, { readingKey: "きっぷ", meaningKey: "ticket" }]]), entries);
  const { words } = await load({ query: "切符" }, new AbortController().signal);
  assert.equal(words.find(word => word.id === id).word, "切符");
});
