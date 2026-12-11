import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { compareLookups, referenceIndex } from "./netflix-reference.mjs";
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
  const labels = [{ ...word(0, 1, "港"), aliases: ["みなと"] }, word(1, 2, "町"), word(0, 2, "港町")];
  const result = compareLookups(text, live, labels, true);
  assert.deepEqual([...parserSpans(text, result).values()].map(s => s.lemma), ["港", "町", "港町"]);
  assert.equal(result.parts[0].differs, false);
  assert.equal(result.parts[0].units[0].parts[0].reading, "みなと");
  assert.match(result.parts[1].comparison, /Live parser → 街/);
  assert.equal(result.phrases[0].lookup.differs, true);
  assert.equal(live.parts[1].comparison, undefined);
  assert.equal(compareLookups(text, live, labels, false).parts[1].lemma, "街");
});

test("crossing spans and cuts inside one ruby retain every target and the original written text", () => {
  const live = { parts: [{ units: [{ parts: [{ text: "今日", reading: "きょう" }, { text: "まで" }] }] }] };
  const result = compareLookups("今日まで", live,
    [word(0, 2, "今日"), word(0, 1, "今"), word(2, 4, "まで")], true);
  assert.equal(result.other[0].lemma, "今");
  assert.equal(result.parts[0].units[0].parts[0].reading, "きょう");
  const shared = compareLookups("踊ってみた", undefined, [word(0, 3, "踊る"), word(2, 5, "てみる")], true);
  assert.equal(shared.other[0].lemma, "てみる");
  assert.equal(parserSpans("踊ってみた", shared).get("0:3").lemma, "踊る");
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
