import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./span-audit.mjs", import.meta.url));

test("corpus scoring requires the exact boundaries and lemma and parses unreviewed cues", async t => {
  const root = await mkdtemp(join(tmpdir(), "yomiru-span-audit-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  const captures = join(root, "captures");
  const reviews = join(root, "reviews");
  const stage = join(root, "stage");
  const report = join(root, "report.json");
  const audit = (command, ...args) => execFileSync(process.execPath, [script, command, captures, reviews, ...args]);
  const json = async (path, data) => writeFile(path, JSON.stringify(data));
  await Promise.all([mkdir(captures), mkdir(join(stage, "quiz"), { recursive: true })]);
  await writeFile(join(stage, "quiz", "reader.mjs"), `
    const span = (text, lemma) => ({ units: [{ parts: [{ text }] }], lemma });
    const output = {
      "気をつけてね": [span("気", "気"), span("をつけて"), span("ね", "ね")],
      "先生": [span("先生", "生徒")],
      "海": [span("海", "海")],
      "山": [span("山", "山")],
    };
    export const createReadingWindow = () => async texts => texts.map(text => ({ parts: output[text] }));
  `);
  async function capture(watchId, cues) {
    await json(join(captures, `netflix-${watchId}-ja-annotated.json`), {
      version: 2, source: { provider: "netflix", watchId }, rawJapanese: "WEBVTT",
      cues: cues.map(([start, text]) => ({ start, end: start + 1, text })),
    });
  }
  await capture("10", [[0, "気をつけてね"], [1, "先生"]]);
  await capture("20", [[180, "海"], [181, "山"]]);
  audit("prepare-corpus");
  const label = (start, end, text, lemma, priority = "required") => ({ start, end, text, lemma, priority });
  async function review(watchId, labels) {
    const path = join(reviews, `netflix-${watchId}-review.json`);
    const value = JSON.parse(await readFile(path));
    labels.forEach((spans, i) => Object.assign(value.cues[i], { status: "reviewed", spans }));
    await json(path, value);
  }
  await review("10", [[label(0, 5, "気をつけて", "気をつける"), label(5, 6, "ね", "ね", "optional")],
    [label(0, 2, "先生", "先生")]]);
  await review("20", [[label(0, 1, "海", "海")]]);
  audit("prepare-corpus");
  audit("corpus", stage, report);
  const { summary, performance, episodes } = JSON.parse(await readFile(report));
  assert.equal(performance.parsedCues, 4);
  assert.equal(summary.all.counts.reviewed, 3);
  assert.equal(summary.all.counts.pending, 1);
  assert.equal(summary.all.precision, 0.5);
  assert.equal(summary.all.recall, 1 / 3);
  assert.equal(summary.all.f1, 0.4);
  assert.equal(summary.development.f1, 0);
  assert.equal(summary.validation.f1, 1);
  assert.equal(episodes["10"].scores.all.counts.tooShort, 1);
  assert.equal(episodes["10"].scores.all.counts.wrongLemma, 1);
  assert.equal(episodes["20"].predictions[1].spans[0].lemma, "山");
  const compare = candidate => execFileSync(process.execPath, [script, "compare", report, candidate],
    { stdio: ["ignore", "pipe", "pipe"] });
  assert.equal(JSON.parse(compare(report)).perTitle["20"].candidate, 1);
  const changedReport = join(root, "changed-report.json");
  episodes["20"].reviewDigest = "changed";
  await json(changedReport, { summary, performance, episodes });
  assert.throws(() => compare(changedReport), /identical capture and review digests/u);
});
