import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { assertUnseenValidation, buildBenchmark, freezeBenchmark, loadBenchmark } from "./benchmark-dataset.mjs";
import { sourceRows } from "./span-audit.mjs";

const write = (path, body) => writeFile(path, JSON.stringify(body));

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "yomiru-show-benchmark-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const captures = join(root, "captures"), reviews = join(root, "reviews");
  await Promise.all([mkdir(captures), mkdir(reviews)]);
  const rounds = join(root, "rounds"), catalog = join(root, "shows.json");
  async function add(id, texts, { pending = false, tags } = {}) {
    const capture = { version: 2, source: { provider: "netflix", watchId: id }, rawJapanese: texts.join("\n"),
      cues: texts.map((text, index) => ({ start: index * 190, end: index * 190 + 1, text })) };
    const { rows, digest } = sourceRows(capture);
    const cues = rows.map((row, index) => ({ ...row, split: index % 2 ? "validation" : "development",
      status: pending ? "pending" : "reviewed", benchmarkTags: tags,
      spans: [{ start: 0, end: row.text.length, priority: "required", text: row.text, lemma: row.text }] }));
    await write(join(captures, `netflix-${id}-ja-annotated.json`), capture);
    await write(join(reviews, `netflix-${id}-review.json`), { sourceDigest: digest, cues });
  }
  return { root, rounds, add, setCatalog: data => write(catalog, { historicalHoldout: null, ...data }),
    build: () => buildBenchmark(captures, reviews, catalog, rounds) };
}

test("balancing holds out whole shows and freezes reproducible inputs", async t => {
  const f = await fixture(t);
  await Promise.all([
    f.add("1", ["読もう。", "青い本。"], { tags: ["expression"] }),
    f.add("2", ["黄色い箱。", "読もう？"], { tags: ["quotation"] }),
    f.add("3", ["緑の皿。"], { tags: ["expression"] }),
    f.add("4", ["木の机。"], { tags: ["expression"] }),
    f.add("5", ["赤いかばん。"], { pending: true }),
    f.add("6", ["白い窓。"]),
    f.setCatalog({ captures: { 1: "older", 2: "next", 3: "next", 4: "other", 5: "other" }, developmentOnlyWatchIds: ["1", "4"] }),
  ]);
  const { dataset, report } = await f.build();
  assert.deepEqual(report.eligibleShows, ["next"]);
  assert.deepEqual(report.skipped.awaitingReview, ["5"]);
  assert.deepEqual(report.skipped.unmapped, ["6"]);
  assert.equal(report.skipped.crossShowDuplicate, 2);
  assert.deepEqual(dataset.validation.map(item => [item.show, item.row.text]), [["next", "黄色い箱。"], ["next", "緑の皿。"]]);
  assert.deepEqual(dataset.development.map(item => item.row.text), ["青い本。", "木の机。"]);
  assert.ok(dataset.development.every(item => !Object.hasOwn(item, "show")));
  assert.ok(report.gaps.some(gap => gap.includes("colloquial")));
  const directory = join(f.root, "revisions");
  const rebuilt = (await f.build()).dataset;
  const [revision, repeated] = await Promise.all([freezeBenchmark(dataset, directory), freezeBenchmark(rebuilt, directory)]);
  assert.deepEqual(repeated, revision);
  const frozen = await loadBenchmark(revision.path);
  assert.equal(frozen.revision, revision.revision);
  await writeFile(revision.path, (await readFile(revision.path, "utf8")).replace("緑の皿", "青の皿"));
  await assert.rejects(loadBenchmark(revision.path), /failed verification/u);
});

test("the exhaustive split prefers a show with a representative tag mix", async t => {
  const f = await fixture(t);
  const allTags = ["colloquial", "quotation", "expression"];
  await Promise.all([
    f.add("1", ["青い窓。"], { tags: allTags }),
    f.add("2", ["白い壁。"], { tags: allTags }),
    f.add("3", ["緑の皿。"], { tags: allTags }),
    f.add("4", ["赤い椅子。"], { tags: ["colloquial"] }),
    f.setCatalog({ captures: { 1: "older", 2: "previous", 3: "mixed", 4: "skewed" }, developmentOnlyWatchIds: ["1", "2"] }),
  ]);
  const { dataset, report } = await f.build();
  assert.equal(report.balance.method, "exhaustive");
  assert.deepEqual(dataset.validation.map(item => item.show), ["mixed"]);
});

test("previous development exposure survives a show-key correction", async t => {
  const f = await fixture(t);
  await Promise.all([f.add("1", ["青い窓。"]), f.add("2", ["丸い椅子。"])]);
  await f.setCatalog({ captures: { 1: "renamed", 2: "earlier" }, developmentOnlyWatchIds: ["2"] });
  const prior = join(f.rounds, "prior", "private");
  await mkdir(prior, { recursive: true });
  const manifest = JSON.stringify({ groups: [{ show: "old-key", split: "development" }], sources: [{ id: "1", show: "old-key" }] });
  await writeFile(join(prior, "benchmark.json"), manifest);
  await write(join(prior, "inputs.json"), { benchmark: createHash("sha256").update(manifest).digest("hex") });
  const { dataset, report } = await f.build();
  assert.equal(dataset, null);
  assert.deepEqual(report.eligibleShows, []);
});

test("an older revision loses unseen status when its validation show enters later development", async t => {
  const f = await fixture(t);
  await Promise.all([f.add("1", ["青い窓。"]), f.add("2", ["丸い椅子。"])]);
  await f.setCatalog({ captures: { 1: "first", 2: "second" }, developmentOnlyWatchIds: ["1"] });
  const { report } = await f.build();
  await assertUnseenValidation(report, f.rounds);
  const latest = join(f.rounds, "later", "private");
  await mkdir(latest, { recursive: true });
  await write(join(latest, "inputs.json"), { legacyWatchIds: ["2"] });
  await assert.rejects(assertUnseenValidation(report, f.rounds), /second/u);
});

test("protected historical cues and their normalized copies stay outside rebuilt splits", async t => {
  const f = await fixture(t);
  const privateDir = join(f.rounds, "historical", "private");
  const records = JSON.stringify([{ row: { text: "青い窓。" } }, { row: { text: "丸い椅子？" } }]);
  const sha256 = createHash("sha256").update(records).digest("hex");
  await mkdir(privateDir, { recursive: true });
  const validation = join(privateDir, "validation.json");
  await Promise.all([
    f.add("1", ["青い 窓？", "白い壁。"]),
    f.add("2", ["丸い椅子。", "緑の皿。"]),
    writeFile(validation, records),
    f.setCatalog({ captures: { 1: "seen", 2: "unseen" }, developmentOnlyWatchIds: ["1"],
      historicalHoldout: { round: "historical", sha256 } }),
  ]);
  const { dataset, report } = await f.build();
  assert.equal(report.skipped.historicalHoldout, 2);
  assert.deepEqual(dataset.development.map(item => item.row.text), ["白い壁。"]);
  assert.deepEqual(dataset.validation.map(item => item.row.text), ["緑の皿。"]);
  await writeFile(validation, records + "\n");
  await assert.rejects(f.build(), /Historical holdout digest changed/u);
});

test("a three-way rebuild freezes independent test shows and protects subsequent rounds", async t => {
  const f = await fixture(t);
  const catalog = {
    captures: { 1: "seen", 2: "earlier-held-out", 3: "new-one", 4: "new-two", 5: "new-three" },
    developmentOnlyWatchIds: ["1"],
    threeWay: {
      freshShows: ["new-one", "new-two", "new-three"],
      media: { seen: "animation", "earlier-held-out": "animation", "new-one": "live-action",
        "new-two": "animation", "new-three": "live-action" },
    },
  };
  const tags = ["quotation"];
  await Promise.all([
    f.add("1", ["古い布。"], { tags }),
    f.add("2", ["白い鳥。"], { tags }),
    f.add("3", ["赤い箱。"], { tags }),
    f.add("4", ["銀の鍵。"], { tags }),
    f.add("5", ["青い池。"], { tags }),
    f.setCatalog(catalog),
  ]);
  const { dataset, report } = await f.build();
  assert.equal(dataset.version, 2);
  const chosen = dataset.test[0].show;
  assert.ok(catalog.threeWay.freshShows.includes(chosen));
  assert.notEqual(dataset.validation[0].show, chosen);
  assert.equal(dataset.development.length, 3);
  assert.ok(dataset.development.every(item => !Object.hasOwn(item, "show")));
  const revision = await freezeBenchmark(dataset, join(f.root, "revisions"));
  assert.equal((await loadBenchmark(revision.path)).test[0].show, chosen);

  const sealed = join(f.rounds, "sealed", "private");
  await mkdir(sealed, { recursive: true });
  const manifest = JSON.stringify(report);
  await writeFile(join(sealed, "benchmark.json"), manifest);
  await write(join(sealed, "inputs.json"), {
    benchmark: createHash("sha256").update(manifest).digest("hex"), test: "frozen-test-digest",
  });
  await assertUnseenValidation(report, f.rounds);
  await assert.rejects(assertUnseenValidation({
    ...report, groups: [{ show: chosen, split: "development" }],
  }, f.rounds), new RegExp(chosen, "u"));
  assert.equal((await f.build()).dataset.test[0].show, chosen);
});
