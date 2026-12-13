import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { activityUpdates, mergeActivity } from "./netflix-activity.mjs";
import { readActivitySnapshot } from "./netflix-activity-protocol.mjs";
import { createStudyReview } from "./study-review.mjs";

const idFor = reading => "ja-" + createHash("sha256").update(JSON.stringify(["jmdict", 123, reading])).digest("hex");
const row = (word, reading, type) => ({ id: idFor(reading), word, reading, type, exposures: 1, peeks: 0 });
const sense = (reading, tag, gloss, id = "123.1") => ({ id, reading, pos: [tag], glosses: [gloss] });

test("legacy activity must match the entry, reading and category of a standalone sense", async () => {
  const rows = [
    row("多分", "たぶん", "Adverb"), row("覚え", "おぼえ", "Ichidan verb"),
    row("ー", "ー", "Noun"), row("フウ", "ふう", "Noun"), row("庭園", "ていえん", "Noun"),
    row("花子", "はなこ", "Proper name"), row("庭先", "にわさき", "Noun"),
  ];
  const review = createStudyReview(async word => {
    if (word === "多分") return [sense("たぶん", "adv", "probably")];
    if (word === "庭園") return [sense("ていえん", "n", "garden", "321.1")];
    if (word === "庭先") return [sense("ていえん", "n", "garden")];
    return [sense(rows.find(r => r.word === word).reading, "n", "noun")];
  });
  const result = await review(rows);
  assert.deepEqual(result[0].study, { pos: "副詞", senseId: "123.1", meaning: "probably" });
  assert.ok(result.slice(1).every(item => !item.study));
});

test("a resolved sense survives further exposures and overrides the first gloss", async () => {
  const reading = "はし";
  const review = createStudyReview(async () => [sense(reading, "n", "end"), sense(reading, "n", "edge", "123.2")]);
  const value = { dictionaryId: idFor(reading), word: "端", reading, type: "Noun", meaning: "end" };
  const delta = type => activityUpdates(type, [{ ...value, senseId: "123.2" }], 1, "edge").get(value.dictionaryId);
  const prior = mergeActivity(undefined, delta("exposure"));
  assert.equal((await review([prior]))[0].study, undefined);
  const seen = mergeActivity(mergeActivity(prior, delta("meaning")), delta("exposure"));
  const [term] = readActivitySnapshot(await review([seen])).values();
  assert.equal(term.exposures, 2);
  assert.deepEqual(term.study, { pos: "名詞", meaning: "edge", senseId: "123.2" });
  assert.equal((await review([{ ...seen, senseId: "123.3" }]))[0].study, undefined);
});
