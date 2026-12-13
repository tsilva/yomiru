import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { referenceIndex, referenceTools, reviewedLookups } from "./netflix-reference.mjs";
import { sourceRows, parserSpans } from "./span-audit.mjs";
import { stageReferences } from "./stage-reference.mjs";

const word = (start, end, lemma) => ({ start, end, lemma, priority: "required" });
const track = [
  { start: 1, end: 3, text: "港", spans: [word(0, 1, "港")] },
  { start: 2, end: 4, text: "港", spans: [word(0, 1, "みなと")] },
];

test("references require exact time and text, disambiguate repeats and join overlapping cues", () => {
  const match = referenceIndex(track);
  assert.deepEqual(match("港\n港", track), [word(0, 1, "港"), word(2, 3, "みなと")]);
  assert.equal(match("港", [{ ...track[0], end: 2 }]), undefined);
  assert.equal(match("波", [{ ...track[0], text: "波" }]), undefined);
  assert.equal(referenceIndex([track[0], track[0]])("港", [track[0]]), undefined);
  assert.deepEqual(referenceIndex([{ ...track[0], spans: [] }])("港", [track[0]]), []);
});

test("reviewed boundaries preserve ruby and phrase targets without modifying cached live analysis", () => {
  const text = "港町";
  const live = { parts: [{ lemma: "みなと", units: [{ parts: [{ text: "港", reading: "みなと" }], romaji: "minato" }] },
    { lemma: "街", units: [{ parts: [{ text: "町" }], romaji: "machi" }] }] };
  const labels = [word(0, 1, "港"), word(1, 2, "町"), word(0, 2, "港町")];
  const result = reviewedLookups(text, live, labels);
  assert.deepEqual([...parserSpans(text, result).values()].map(s => s.lemma), ["港", "町", "港町"]);
  assert.equal(result.parts[0].units[0].parts[0].reading, "みなと");
  assert.deepEqual(live.parts.map(part => part.lemma), ["みなと", "街"]);
});

test("reviewed components recover separate romaji from one aligned pronunciation unit", () => {
  const unit = { parts: [{ text: "新", reading: "しん" }, { text: "生活", reading: "せいかつ" }], romaji: "shinseikatsu" };
  const result = reviewedLookups("新生活", { parts: [{ units: [unit] }] },
    [word(0, 3, "新生活"), word(0, 1, "新"), word(1, 3, "生活")]);
  assert.deepEqual(result.parts.map(part => part.units[0].romaji), ["shin", "seikatsu"]);
  assert.equal(result.phrases[0].lookup.units[0], unit);
  assert.deepEqual(result.parts.flatMap(part => part.units[0].parts), unit.parts);
});

test("reviewed cuts keep aligned kana but never divide the reading of a single ruby", () => {
  const unit = { parts: [{ text: "今日", reading: "きょう" }, { text: "までに" }], romaji: "kyoumadeni" };
  const result = reviewedLookups("今日までに", { parts: [{ units: [unit] }] },
    [word(0, 2, "今日"), word(0, 1, "今"), word(2, 4, "まで"), word(4, 5, "に")]);
  assert.deepEqual(result.parts.map(part => part.units[0].romaji), ["kyou", "made", "ni"]);
  assert.equal(result.overlaps[0].lookup.units[0].romaji, undefined);
});

test("crossing spans and cuts inside one ruby retain every target and the original written text", () => {
  const live = { parts: [{ units: [{ parts: [{ text: "今日", reading: "きょう" }, { text: "まで" }] }] }] };
  const result = reviewedLookups("今日まで", live,
    [word(0, 2, "今日"), word(0, 1, "今"), word(2, 4, "まで")]);
  assert.deepEqual(result.overlaps.map(({ start, end, lookup }) => [start, end, lookup.lemma]),
    [[0, 1, "今"], [1, 2, "今日"]]);
  assert.equal(result.parts[0].units[0].parts[0].reading, "きょう");
  const shared = reviewedLookups("踊ってみた", undefined, [word(0, 3, "踊る"), word(2, 5, "てみる")]);
  assert.deepEqual(shared.overlaps.map(({ start, end, lookup }) => [start, end, lookup.lemma]), [[2, 5, "てみる"]]);
  assert.equal(parserSpans("踊ってみた", shared).get("0:3").lemma, "踊る");
});

test("phrase gaps open the whole lookup and a reviewed verb stem uses the live formation", () => {
  const formation = { role: "whole", stem: "閉め", ending: "られる", form: "〜られる form" };
  const live = { parts: [{ lemma: "閉める", type: "Ichidan verb", formation,
    units: [{ parts: [{ text: "閉", reading: "し" }, { text: "められる" }] }] }] };
  const whole = word(0, 5, "閉める"), ending = word(2, 5, "られる");
  const gap = reviewedLookups("閉められる", live, [whole, ending]);
  assert.deepEqual(gap.overlaps, []);
  assert.equal(gap.parts[0].phraseLookup, gap.phrases[0]);
  assert.deepEqual(gap.parts[0].units[0].parts, [{ text: "閉", reading: "し" }, { text: "め" }]);
  assert.deepEqual([...parserSpans("閉められる", gap).keys()], ["2:5", "0:5"]);
  const explicit = reviewedLookups("閉められる", live, [whole, word(0, 2, "閉める"), ending]);
  assert.deepEqual(explicit.overlaps, []);
  assert.deepEqual(explicit.parts[0].formation, { ...formation, role: "stem" });
  assert.equal(explicit.phrases[0].lookup.formation.role, "whole");
});

test("nested whole phrases keep separate overlines", () => {
  const result = reviewedLookups("赤い花束", undefined,
    [word(0, 4, "赤い花束"), word(2, 4, "花束"), word(0, 2, "赤い"), word(2, 3, "花"), word(3, 4, "束")]);
  assert.deepEqual(result.phrases.map(phrase => phrase.lookup.lemma), ["赤い花束"]);
  assert.deepEqual(result.overlines.map(phrase => phrase.lookup.lemma), ["花束"]);
  assert.deepEqual(result.overlaps, []);
});

test("the Ground truth switch is unavailable without reviewed cues", () => {
  assert.equal(referenceTools(), undefined);
  assert.equal(referenceTools([]), undefined);
});

test("staging reads only explicitly supplied development episodes with matching capture digests", async t => {
  const dir = await mkdtemp(join(tmpdir(), "yomiru-reference-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const save = (path, data) => writeFile(join(dir, path), JSON.stringify(data));
  const destination = join(dir, "bundle.js");
  await stageReferences(dir, destination);
  const read = async () => {
    const context = {};
    runInNewContext(await readFile(destination, "utf8"), context);
    return JSON.parse(JSON.stringify(context.yomiruReferenceRows));
  };
  assert.deepEqual(await read(), {});
  for (const name of ["development-references", "captures", "sealed-rounds/demo/private"]) {
    await mkdir(join(dir, name), { recursive: true });
  }
  const capture = { version: 2, source: { provider: "netflix", watchId: "11" }, rawJapanese: "synthetic", cues: track };
  const { rows, digest } = sourceRows(capture);
  await save("current-benchmark.json", { revision: "v", round: "demo" });
  await save("sealed-rounds/demo/private/benchmark.json", {
    revision: "v", groups: [{ show: "a", split: "development" }, { show: "b", split: "test" }],
    sources: [{ id: "11", show: "a", capture: digest }, { id: "22", show: "b" }],
  });
  await save("captures/netflix-11-ja-annotated.json", capture);
  await save("development-references/netflix-22-review.json", null);
  await save("development-references/netflix-11-review.json", {
    sourceDigest: digest, cues: rows.map((row, i) => ({ ...row, status: "reviewed",
      split: i ? "validation" : "development", spans: [{ ...track[i].spans[0], text: row.text }] })),
  });
  await stageReferences(dir, destination);
  assert.deepEqual(Object.keys(await read()), ["11"]);
  assert.equal((await read())["11"].length, 1);
  await save("captures/netflix-11-ja-annotated.json", { ...capture, rawJapanese: "changed" });
  await assert.rejects(stageReferences(dir, destination), /capture changed/);
});
