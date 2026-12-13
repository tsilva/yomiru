import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { developmentLookups, enrichReferences } from "./reference-targets.mjs";
import { reviewedLookups } from "./netflix-reference.mjs";

const label = (text, lemma = text) => ({ start: 0, end: text.length, text, lemma });
const reviewed = (span, row = {}) => ({
  row: { id: 1, text: span.text, ...row },
  labels: new Map([[`${span.start}:${span.end}`, span]]),
});
const enrich = (span, lookup, extra) => {
  const cue = reviewed(span);
  return enrichReferences({ rows: [cue.row], digest: "capture", cases: [cue], show: "demo", lookup, ...extra });
};

test("only verified development readings and exact senses transfer to compatible labels", async t => {
  const root = await mkdtemp(join(tmpdir(), "yomiru-targets-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const save = (path, data) => writeFile(join(root, path), JSON.stringify(data));
  const revision = "a".repeat(64), directory = "lookup-benchmarks/" + revision;
  const pin = { revision, directory, spanRevision: "span" };
  const senses = join(root, "senses");
  await mkdir(join(root, directory), { recursive: true });
  await mkdir(senses);
  assert.equal(await developmentLookups(root, senses, "span"), undefined);
  const item = label("角");
  const cue = { row: { text: item.text }, labels: [item], show: "demo",
    lookups: [{ start: 0, end: 1, readingStatus: "agreed", senseStatus: "adjudicated", accepted: [{ senseId: "2.1" }] }] };
  const data = { referenceReadings: { "2.1": "かど" }, cases: [cue] };
  await save("current-benchmark.json", { revision: "span" });
  await save("current-lookup-benchmark.json", pin);
  await save("senses/manifest.json", { archiveSha256: "dict" });
  await save("senses/89d2.json", { 角: [["1.1", "つの", "n", ["horn"]], ["2.1", "かど", "n", ["corner"]]] });
  const freeze = async () => {
    await save(directory + "/development.json", data);
    await save(directory + "/manifest.json", { ...pin, version: 1, dictionarySha256: "dict",
      singleTrackShows: ["demo"], partitions: { development: {
        bytesSha256: createHash("sha256").update(JSON.stringify(data)).digest("hex"),
      } } });
  };
  await freeze();
  const load = () => developmentLookups(root, senses, "span");
  const lookup = await load();
  assert.deepEqual(await enrich(item, lookup), []);
  assert.deepEqual(item.reference, { dictionaryReading: "かど", senseId: "2.1", glosses: ["corner"],
    parts: [{ text: "角", reading: "かど" }] });
  const wrong = label("角", "別");
  assert.equal((await enrich(wrong, lookup))[0].gap, "different lemma");
  assert.equal(wrong.reference, undefined);
  const duplicate = label("角");
  assert.equal((await enrich(duplicate, lookup, { rows: [cue.row, cue.row] }))[0].gap, "repeated source cue");
  assert.equal(duplicate.reference, undefined);
  const [decision] = cue.lookups;
  cue.lookups = [{ start: 0, end: 1, readingStatus: "agreed", readings: ["かど"],
    senseStatus: "disputed" }];
  await freeze();
  const uncertain = label("角");
  assert.equal((await enrich(uncertain, await load()))[0].gap, "disputed");
  assert.equal(uncertain.reference.dictionaryReading, "かど");
  assert.equal(uncertain.reference.glosses, undefined);
  cue.lookups = [{ ...decision, accepted: [{ senseId: "2.1" }, { senseId: "1.1", reading: "つの" }] }];
  await freeze();
  const alternatives = label("角");
  assert.equal((await enrich(alternatives, await load()))[0].gap, "ambiguous sense");
  assert.equal(alternatives.reference, undefined);
  cue.lookups = [{ start: 0, end: 1, readingStatus: "unresolved", senseStatus: "custom",
    glosses: ["the corner up ahead"] }];
  await freeze();
  const custom = label("角");
  await enrich(custom, await load());
  assert.deepEqual(custom.reference, { glosses: ["the corner up ahead"] });
  data.cases.push(cue);
  await freeze();
  assert.equal((await enrich(label("角"), await load()))[0].gap, "repeated lookup cue");
  await assert.rejects(developmentLookups(root, senses, "wrong"), /revision mismatch/);
  await save("senses/manifest.json", { archiveSha256: "wrong" });
  await assert.rejects(load(), /dictionary release/);
  await save(directory + "/development.json", {});
  await assert.rejects(load(), /partition changed/);
});

test("normalized readings never overwrite an inflection or source ruby", async () => {
  const past = label("届いた", "届く");
  await enrich(past, () => ({ dictionaryReading: "とどく", glosses: ["to arrive"] }));
  assert.equal(past.reference.parts, undefined);
  const live = { parts: [{ lemma: "届く", type: "Godan verb", glossForm: "past",
    units: [{ parts: [{ text: "届いた" }], romaji: "todoita" }] }] };
  const [word] = reviewedLookups(past.text, live, [past]).parts;
  assert.equal(word.units[0].romaji, "todoita");
  assert.equal(word.reviewedHint.formGloss, "arrived");
  const name = label("月");
  const cue = reviewed(name, { ruby: [{ start: 0, end: 1, reading: "るな" }] });
  await enrich(name, () => ({ dictionaryReading: "つき" }), { cases: [cue] });
  assert.equal(name.reference.parts, undefined);
});

test("cue corrections keep pronunciation, normalized form and contextual meaning separate", async () => {
  const span = label("１人", "一人");
  const record = { cue: 1, ...span, surfaceReading: "ひとり", dictionaryReading: "ひとり", meaning: "one person" };
  const context = { sourceDigest: "capture", targets: [record] };
  await enrich(span, () => ({ dictionaryReading: "いちにん", senseId: "1.1", glosses: ["old"] }), { context });
  assert.equal(span.reference.senseId, undefined);
  const live = { parts: [{ lemma: "一人", units: [{ parts: [{ text: "１人" }], romaji: "1nin" }] }] };
  const [word] = reviewedLookups(span.text, live, [span]).parts;
  assert.deepEqual(word.units, [{ parts: [{ text: "１人", reading: "ひとり" }], romaji: "hitori" }]);
  assert.equal(word.reviewedHint.formGloss, "one person");
  assert.equal(live.parts[0].units[0].romaji, "1nin");
  for (const change of [{ cue: 2 }, { text: "人" }, { lemma: "別" }, { surfaceReading: "1nin" }]) {
    await assert.rejects(enrich(span, undefined, { context: { ...context, targets: [{ ...record, ...change }] } }),
      /Invalid development context/);
  }
  await assert.rejects(enrich(span, undefined, { context, digest: "other" }), /Stale/);
  await assert.rejects(enrich(span, undefined, { context: { ...context, targets: [record, record] } }), /Invalid/);
});
