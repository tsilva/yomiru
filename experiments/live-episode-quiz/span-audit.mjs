import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fitReferenceModel } from "../live-spans/ranker.mjs";

const readJson = async path => JSON.parse(await readFile(path, "utf8"));
const writeJson = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });
const key = ({ start, end }) => `${start}:${end}`;
const ratio = (value, total) => total ? value / total : null;
const fileResponse = async url => new Response(await readFile(url));

export function sourceRows(capture) {
  if (capture?.version !== 2 || capture.source?.provider !== "netflix"
      || typeof capture.rawJapanese !== "string" || !capture.rawJapanese.trim()
      || !/^\d+$/u.test(capture.source.watchId) || !Array.isArray(capture.cues) || !capture.cues.length) {
    throw new Error("Expected an annotated Netflix Japanese-cue capture");
  }
  const rows = capture.cues.map(({ start, end, text, ruby }, index) => {
    if (!Number.isFinite(start) || start < 0 || !Number.isFinite(end) || end <= start || !text?.trim()) {
      throw new Error(`Invalid source cue ${index + 1}`);
    }
    if (ruby && (!Array.isArray(ruby) || ruby.some(range => !Number.isInteger(range.start)
        || !Number.isInteger(range.end) || range.start < 0 || range.end > text.length || range.end <= range.start
        || typeof range.reading !== "string" || !range.reading.trim()))) {
      throw new Error(`Invalid source furigana for cue ${index + 1}`);
    }
    return { id: index + 1, start, end, text, ...(ruby?.length && { ruby }) };
  });
  const digest = createHash("sha256").update(JSON.stringify([capture.source.watchId, capture.rawJapanese, rows])).digest("hex");
  return { rows, digest };
}

export function annotationsFor(row, review) {
  const { spans, status } = review;
  if (!["pending", "uncertain", "reviewed"].includes(status) || !Array.isArray(spans)) {
    throw new Error(`Invalid review status or spans for cue ${row.id}`);
  }
  if (status !== "reviewed") return null;
  const boundaries = new Set([0]);
  let end = 0;
  for (const point of row.text) { end += point.length; boundaries.add(end); }
  const labels = new Map();
  for (const span of spans) {
    if (!boundaries.has(span.start) || !boundaries.has(span.end) || span.end <= span.start
        || row.text.slice(span.start, span.end) !== span.text || !["required", "optional"].includes(span.priority)
        || typeof span.lemma !== "string" || !span.lemma || labels.has(key(span))) {
      throw new Error(`Invalid or duplicated reviewed span for cue ${row.id}`);
    }
    labels.set(key(span), span);
  }
  return labels;
}

export function parserSpans(text, analysis) {
  const spans = new Map();
  let end = 0;
  for (const group of analysis?.parts ?? []) {
    const surface = group.units.flatMap(unit => unit.parts).map(part => part.text).join("");
    const start = end;
    end += surface.length;
    if (surface !== text.slice(start, end)) throw new Error("The runtime parser changed the source spelling");
    if (group.lemma) spans.set(key({ start, end }), { start, end, text: surface, lemma: group.lemma, form: group.form });
  }
  if (analysis && end !== text.length) throw new Error("The runtime parser did not preserve the full cue");
  return spans;
}

export function reviewedCases(rows, review, split) {
  return rows.flatMap(row => {
    const annotation = review.cues[row.id - 1];
    if (annotation.id !== row.id || annotation.text !== row.text
        || annotation.start !== row.start || annotation.end !== row.end
        || !["development", "validation"].includes(annotation.split)) {
      throw new Error(`Review differs from source cue ${row.id}`);
    }
    if (split && annotation.split !== split) return [];
    return [{ row, split: annotation.split, labels: annotationsFor(row, annotation), status: annotation.status }];
  });
}

export async function loadReader(stage) {
  const { createReadingWindow } = await import(pathToFileURL(resolve(stage, "quiz/reader.mjs")));
  return createReadingWindow(undefined, fileResponse);
}

export async function predict(cases, read, timing) {
  const predictions = [];
  for (let offset = 0; offset < cases.length; offset += 3) {
    const batch = cases.slice(offset, offset + 3);
    const supported = batch.filter(({ row }) => row.text.length <= 512);
    const started = performance.now();
    const parsed = supported.length ? await read(supported.map(({ row }) => row.text)) : [];
    if (supported.length) timing.batches.push(performance.now() - started);
    if (parsed.length !== supported.length || parsed.some(row => !Array.isArray(row?.parts))) {
      throw new Error("The runtime parser did not return one analysis per cue");
    }
    timing.cues += supported.length;
    const byId = new Map(supported.map(({ row }, i) => [row.id, parsed[i]]));
    for (const item of batch) {
      predictions.push({ ...item, actual: parserSpans(item.row.text, byId.get(item.row.id)) });
    }
  }
  return predictions;
}

function emptyCounts() {
  return { reviewed: 0, pending: 0, uncertain: 0, unsupported: 0, required: 0, found: 0, predicted: 0,
    accepted: 0, wrongLemma: 0, extra: 0, tooShort: 0, eligibleCharacters: 0, coveredCharacters: 0 };
}

function metrics(counts) {
  const precision = ratio(counts.accepted, counts.predicted);
  const recall = ratio(counts.found, counts.required);
  const f1 = !counts.required ? null : precision && recall ? 2 * precision * recall / (precision + recall) : 0;
  return { counts, precision, recall, f1, eligibleCharacterCoverage: ratio(counts.coveredCharacters, counts.eligibleCharacters) };
}

export function score(predictions) {
  const counts = emptyCounts();
  const issues = [];
  for (const { status, row, labels, actual } of predictions) {
    counts[status]++;
    if (row.text.length > 512) counts.unsupported++;
    if (!labels) continue;

    const required = [...labels.values()].filter(span => span.priority === "required");
    const missing = required.filter(span => actual.get(key(span))?.lemma !== span.lemma);
    const extra = [...actual.values()].filter(span => !labels.has(key(span)));
    const tooShort = extra.filter(span => required.some(label => label.start <= span.start && label.end >= span.end));
    const wrongLemma = [...actual.values()].flatMap(span => {
      const label = labels.get(key(span));
      return label && label.lemma !== span.lemma ? [{ expected: label, actual: span }] : [];
    });
    counts.required += required.length;
    counts.found += required.length - missing.length;
    counts.predicted += actual.size;
    counts.accepted += actual.size - extra.length - wrongLemma.length;
    counts.wrongLemma += wrongLemma.length;
    counts.extra += extra.length;
    counts.tooShort += tooShort.length;
    const gold = new Set(), clickable = new Set();
    for (const { start, end } of required) for (let pos = start; pos < end; pos++) gold.add(pos);
    for (const { start, end } of actual.values()) {
      for (let pos = start; pos < end; pos++) if (gold.has(pos)) clickable.add(pos);
    }
    counts.eligibleCharacters += gold.size;
    counts.coveredCharacters += clickable.size;
    if (missing.length || extra.length || wrongLemma.length) issues.push({ cue: row.id, missing, extra, tooShort, wrongLemma });
  }
  return { ...metrics(counts), issues };
}

async function tune(cases, stage) {
  const { loadAnalyzer } = await import(pathToFileURL(resolve(stage, "quiz/morphology.mjs")));
  const { quizPeekExamples } = await import(pathToFileURL(resolve(stage, "quiz/peek-recovery.mjs")));
  const analyze = await loadAnalyzer(name => pathToFileURL(resolve(stage, "assets", name)), readFile);
  const examples = cases.filter(({ row, labels }) => labels && row.text.length <= 512).flatMap(({ row, labels }) => {
    return quizPeekExamples(row.text, analyze(row.text), 4).examples.map(({ span, features }) => ({
      features, matched: Number(labels.has(key(span))),
    }));
  });
  return fitReferenceModel(examples, { version: 4, epochs: 800, rate: 0.45, penalty: 0.004, positiveWeight: 2 });
}

function prepare(capture, rows, digest, path) {
  return writeJson(path, {
    source: capture.source, sourceDigest: digest,
    cues: rows.map(row => ({ ...row, split: Math.floor(row.start / 60) % 4 === 3 ? "validation" : "development", status: "pending", spans: [] })),
  });
}

export async function loadReview(path, rows, digest) {
  const contents = await readFile(path, "utf8");
  const review = JSON.parse(contents);
  if (review.sourceDigest !== digest || review.cues?.length !== rows.length) throw new Error(`Review does not match the capture: ${path}`);
  return { review, reviewDigest: createHash("sha256").update(contents).digest("hex") };
}

function timingSummary({ batches, cues }) {
  const [firstBatchMs = null, ...warm] = batches;
  const ordered = warm.toSorted((a, b) => a - b);
  const p95WarmBatchMs = ordered[Math.ceil(ordered.length * 0.95) - 1] ?? null;
  const totalParserMs = batches.reduce((a, b) => a + b, 0);
  return { parsedCues: cues, parserBatches: batches.length, firstBatchMs, p95WarmBatchMs, totalParserMs };
}

const splits = ["development", "validation"];

async function corpus(command, capturesDir, reviewsDir, stage, output) {
  const files = (await readdir(capturesDir)).filter(name => /^netflix-\d+-ja-annotated\.json$/u.test(name)).sort();
  if (!files.length) throw new Error("No Netflix captures found");
  if (command === "prepare-corpus") await mkdir(reviewsDir, { recursive: true, mode: 0o700 });
  const read = command === "corpus" ? await loadReader(stage) : undefined;
  const timing = { batches: [], cues: 0 };
  const counts = { all: emptyCounts(), development: emptyCounts(), validation: emptyCounts() };
  const episodes = {};
  for (const name of files) {
    const capture = await readJson(resolve(capturesDir, name));
    const { rows, digest } = sourceRows(capture);
    const watchId = capture.source.watchId;
    if (name !== `netflix-${watchId}-ja-annotated.json`) throw new Error(`Capture filename disagrees with ID: ${name}`);
    const reviewPath = resolve(reviewsDir, `netflix-${watchId}-review.json`);
    if (command === "prepare-corpus") {
      try {
        await prepare(capture, rows, digest, reviewPath);
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
        await loadReview(reviewPath, rows, digest);
      }
      continue;
    }

    const { review, reviewDigest } = await loadReview(reviewPath, rows, digest);
    const predictions = await predict(reviewedCases(rows, review), read, timing);
    const scores = { all: score(predictions) };
    for (const split of splits) scores[split] = score(predictions.filter(item => item.split === split));
    for (const split of ["all", ...splits]) {
      for (const field of Object.keys(counts[split])) counts[split][field] += scores[split].counts[field];
    }
    episodes[watchId] = {
      sourceDigest: digest, reviewDigest, scores,
      predictions: predictions.map(({ row, actual }) => ({ cue: row.id, spans: [...actual.values()] })),
    };
  }
  if (command === "prepare-corpus") {
    console.log(`Prepared or verified reviews for ${files.length} captures`);
    return;
  }
  const summary = Object.fromEntries(Object.entries(counts).map(([split, totals]) => [split, metrics(totals)]));
  const performance = timingSummary(timing);
  await writeJson(output, { summary, performance, episodes });
  console.log(JSON.stringify({ titles: files.length, summary, performance }));
}

async function compare(baselinePath, candidatePath) {
  const [baseline, candidate] = await Promise.all([readJson(baselinePath), readJson(candidatePath)]);
  const reference = ({ episodes }) => Object.entries(episodes)
    .map(([id, { sourceDigest, reviewDigest }]) => [id, sourceDigest, reviewDigest]).sort();
  if (JSON.stringify(reference(baseline)) !== JSON.stringify(reference(candidate))) {
    throw new Error("Comparison requires identical capture and review digests");
  }
  const quality = report => Object.fromEntries(["all", ...splits].map(split => [split, report.summary[split]]));
  console.log(JSON.stringify({
    baseline: quality(baseline),
    candidate: quality(candidate),
    pending: baseline.summary.all.counts.pending,
    performance: { baseline: baseline.performance, candidate: candidate.performance },
    perTitle: Object.fromEntries(Object.keys(baseline.episodes).map(id => [id, {
      baseline: baseline.episodes[id].scores.all.f1,
      candidate: candidate.episodes[id].scores.all.f1,
    }])),
  }, null, 2));
}

async function main() {
  const [command, capturePath, reviewPath, stage, output, split = "development"] = process.argv.slice(2);
  if (!capturePath || !reviewPath || !["prepare", "score", "tune", "prepare-corpus", "corpus", "compare"].includes(command)
      || (!["prepare", "prepare-corpus", "compare"].includes(command) && (!stage || !output))
      || (command === "score" && !splits.includes(split))
      || (command === "tune" && split !== "development")) {
    throw new Error("Usage: node span-audit.mjs prepare CAPTURE REVIEW | prepare-corpus CAPTURES REVIEWS | corpus CAPTURES REVIEWS STAGE REPORT | compare BASELINE CANDIDATE | tune CAPTURE REVIEW STAGE RANKER | score CAPTURE REVIEW STAGE REPORT [development|validation]");
  }
  if (command === "compare") {
    await compare(capturePath, reviewPath);
  } else if (command === "corpus" || command === "prepare-corpus") {
    await corpus(command, capturePath, reviewPath, stage, output);
  } else {
    const capture = await readJson(capturePath);
    const { rows, digest } = sourceRows(capture);
    if (command === "prepare") await prepare(capture, rows, digest, reviewPath);
    else {
      const { review } = await loadReview(reviewPath, rows, digest);
      const cases = reviewedCases(rows, review, split);
      if (command === "tune") await writeJson(output, await tune(cases, stage));
      else {
        const predictions = await predict(cases, await loadReader(stage), { batches: [], cues: 0 });
        await writeJson(output, { sourceDigest: digest, split, ...score(predictions) });
      }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
