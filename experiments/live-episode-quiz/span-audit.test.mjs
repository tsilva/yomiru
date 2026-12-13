import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { annotationsFor, parserSpans, reviewAgreement, reviewCoverage, score } from "./span-audit.mjs";

const script = fileURLToPath(new URL("./span-audit.mjs", import.meta.url));

test("blind agreement separates segmentation and lemma differences, with both review directions", () => {
  const rows = ["ふね", "駅前", "ん"].map((text, i) => ({ id: i + 1, start: i, end: i + 1, text }));
  const first = { cues: rows.map(row => ({ ...row, split: "development", status: "reviewed",
    spans: [{ start: 0, end: row.text.length, text: row.text, lemma: row.text, priority: "required" }] })) };
  const second = structuredClone(first);
  second.cues[0].spans[0].lemma = "船";
  second.cues[0].spans[0].priority = "optional";
  second.cues[1].spans = Array.from("駅前", (text, i) =>
    ({ text, lemma: text, start: i, end: i + 1, priority: "required" }));
  Object.assign(second.cues[2], { status: "uncertain", reason: "indistinct", spans: [] });
  const result = reviewAgreement(rows, first, second);
  assert.equal(result.paired, 2);
  assert.equal(result.excluded[0].cue, 3);
  assert.deepEqual(result.disagreements[0].roles, ["0:2"]);
  assert.equal(result.firstAgainstSecond.boundaries.counts.accepted, 1);
  assert.equal(result.firstAgainstSecond.withLemma.counts.accepted, 0);
  assert.equal(result.secondAgainstFirst.boundaries.counts.found, 1);
  assert.equal(result.secondAgainstFirst.withLemma.counts.wrongLemma, 1);
  second.cues[2].status = "pending";
  assert.throws(() => reviewAgreement(rows, first, second), /Complete both/);
});

test("review coverage accepts optional labels and explicit nonspoken ranges", () => {
  const row = { id: 1, start: 0, end: 1, text: "（声）𠮷だね！" };
  const annotation = { ...row, split: "development", status: "reviewed", spans: [
    { start: 3, end: 5, text: "𠮷", lemma: "𠮷", priority: "required" },
    { start: 5, end: 6, text: "だ", lemma: "だ", priority: "optional" },
  ], nonSpoken: [{ start: 0, end: 3, text: "（声）", kind: "speaker" }] };
  const coverage = () => reviewCoverage([row], { cues: [annotation] });
  assert.deepEqual(coverage().issues, [
    { cue: 1, problem: "unspanned text", ranges: [{ start: 6, end: 7, text: "ね" }] },
  ]);
  annotation.spans.push({ start: 6, end: 7, text: "ね", lemma: "ね", priority: "optional" });
  assert.deepEqual(coverage().issues, []);
  annotation.nonSpoken.push({ start: 5, end: 6, text: "だ", kind: "editorial" });
  assert.throws(coverage, /overlapping nonSpoken range/u);
  annotation.status = "uncertain";
  assert.deepEqual(coverage().issues, [{ cue: 1, problem: "missing uncertainty reason" }]);
  annotation.reason = "Unclear dialogue";
  assert.equal(coverage().uncertain, 1);
  assert.deepEqual(coverage().issues, []);
});

test("either complete view earns one recall credit and both views are counted separately", () => {
  const row = { id: 1, text: "ママ探しはダメ" };
  const label = (start, end, lemma, variant) => ({ start, end, text: row.text.slice(start, end), lemma,
    priority: "required", ...(variant && { choice: "compound", variant }) });
  const labels = annotationsFor(row, { status: "reviewed", spans: [
    label(0, 4, "ママ探し", "whole"), label(0, 2, "ママ", "parts"), label(2, 4, "探す", "parts"),
    { ...label(5, 7, "ダメ"), aliases: ["駄目"] },
  ] });
  const term = (text, lemma) => ({ units: [{ parts: [{ text }] }], lemma });
  const parts = [term("ママ", "ママ"), term("探し", "探す"), term("は"), term("ダメ", "駄目")];
  const phrases = [{ start: 0, end: 4, lookup: term("ママ探し", "ママ探し") }];
  const evaluate = parsed => score([{ row, status: "reviewed", labels, actual: parserSpans(row.text, parsed) }]);
  const either = evaluate({ parts });
  assert.equal(either.f1, 1);
  assert.deepEqual(either.nested, { alternatives: 1, either: 1, both: 0 });
  const both = evaluate({ parts, phrases });
  assert.equal(both.counts.required, 2);
  assert.equal(both.f1, 1);
  assert.deepEqual(both.nested, { alternatives: 1, either: 1, both: 1 });
  const partial = evaluate({ parts: [parts[0], term("探し"), parts[2], term("ダメ", "玉") ] });
  assert.equal(partial.counts.found, 0);
  assert.equal(partial.counts.wrongLemma, 1);
});

test("particle coverage counts optional targets without inflating word and expression F1", () => {
  const row = { id: 1, text: "畑に豆をまく" };
  const spans = [
    { start: 0, end: 1, text: "畑", lemma: "畑", priority: "required" },
    { start: 1, end: 2, text: "に", lemma: "に", priority: "optional", category: "particle" },
    { start: 2, end: 3, text: "豆", lemma: "豆", priority: "required" },
    { start: 3, end: 4, text: "を", lemma: "を", priority: "required", category: "particle" },
    { start: 4, end: 6, text: "まく", lemma: "まく", priority: "required" },
  ];
  const labels = annotationsFor(row, { status: "reviewed", spans });
  const evaluate = terms => score([{ row, status: "reviewed", labels,
    actual: new Map(terms.map(span => [`${span.start}:${span.end}`, span])) }]);
  const words = [spans[0], spans[2]];
  const before = evaluate(words);
  const after = evaluate([...words, spans[1], spans[3]]);
  assert.equal(before.particles.coverage, 0);
  assert.equal(after.particles.coverage, 1);
  assert.equal(after.particles.precision, 1);
  assert.equal(after.counts.required, 4);
  assert.equal(after.nonParticle.recall, 2 / 3);
  assert.deepEqual(after.nonParticle, before.nonParticle);
  assert.ok(after.f1 > before.f1);
  const wrong = evaluate([...words, { ...spans[1], lemma: "二" }, spans[3]]);
  assert.equal(wrong.particles.coverage, 0.5);
  assert.equal(wrong.particles.precision, 0.5);
  assert.deepEqual(wrong.nonParticle, before.nonParticle);
  const term = (text, type) => ({ units: [{ parts: [{ text }] }], lemma: text, type });
  const parts = [term("畑"), term("に", "Particle"), term("豆"), term("を", "Particle"),
    term("ま", "Particle"), term("く")];
  const extra = score([{ row, status: "reviewed", labels, actual: parserSpans(row.text, { parts }) }]);
  assert.equal(extra.particles.precision, 2 / 3);
  assert.equal(extra.nonParticle.precision, 2 / 3);
  assert.throws(() => annotationsFor(row, { status: "reviewed", spans: [{ ...spans[0], category: "bad" }] }));
});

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
  const coverage = watchId => execFileSync(process.execPath, [script, "check-coverage",
    join(captures, `netflix-${watchId}-ja-annotated.json`), join(reviews, `netflix-${watchId}-review.json`)]);
  assert.equal(JSON.parse(coverage("10")).reviewed, 2);
  assert.throws(() => coverage("20"), error => error.status === 1 && JSON.parse(error.stdout).pending === 1);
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
