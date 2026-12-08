import { performance } from "node:perf_hooks";
import { createSpanMatcher } from "./matcher.mjs";
import { readJson, readReference, spanKey as key } from "./reference.mjs";

const [indexPath, sourcePath, reviewPath, modelPath] = process.argv.slice(2);
if (!indexPath || !sourcePath || !reviewPath) {
  throw new Error("Usage: node benchmark.mjs INDEX.json SOURCE_OR_CORPUS.json REVIEW.json [RANKER.json]");
}
const cues = readReference(sourcePath, reviewPath);

const startLoad = performance.now();
const index = readJson(indexPath);
const analyze = createSpanMatcher(index, modelPath ? readJson(modelPath) : undefined);
const indexLoad = performance.now() - startLoad;
const indexForms = Object.keys(index.forms).length;
const segmenter = new Intl.Segmenter("ja", { granularity: "word" });
const metrics = {
  gold: 0, segmenterMatches: 0, selected: 0, selectedMatches: 0,
  shortlist: 0, shortlistMatches: 0, candidates: 0, candidateMatches: 0,
};
const types = {};
const windows = [];
const selectedWrong = {};
const unresolved = { selected: 0, matches: 0 };
const ranked = [4, 8, 12, 16].map(score => ({ score, emitted: 0, matches: 0 }));
const calibrated = [0.35, 0.5, 0.65].map(score => ({ score, emitted: 0, matches: 0 }));
for (let offset = 0; offset < cues.length; offset += 3) {
  const window = cues.slice(offset, offset + 3);
  const start = performance.now();
  const results = window.map(cue => analyze(cue.text));
  windows.push(performance.now() - start);

  for (const [i, cue] of window.entries()) {
    const result = results[i];
    const primary = new Map(result.selected.concat(result.grammar).map(span => [key(span.start, span.end), span]));
    const shortlist = new Set([...primary.keys(), ...result.alternatives.map(span => key(span.start, span.end))]);
    const candidates = new Set(result.candidates.map(span => key(span.start, span.end)));
    const baseline = new Set([...segmenter.segment(cue.text)].filter(span => span.isWordLike)
      .map(span => key(span.index, span.index + span.segment.length)));
    metrics.gold += cue.gold.size;
    metrics.selected += primary.size;
    metrics.shortlist += shortlist.size;
    metrics.candidates += candidates.size;
    for (const span of result.practiceCandidates ?? []) {
      for (const threshold of calibrated) {
        if (span.referenceScore < threshold.score) continue;
        threshold.emitted++;
        threshold.matches += Number(cue.gold.has(key(span.start, span.end)));
      }
    }
    for (const [id, span] of primary) {
      const match = cue.gold.has(id);
      if (span.kind === "unresolved") {
        unresolved.selected++;
        unresolved.matches += Number(match);
      }
      if (!match) selectedWrong[span.kind] = (selectedWrong[span.kind] ?? 0) + 1;
      for (const threshold of ranked) {
        if (span.score < threshold.score) continue;
        threshold.emitted++;
        threshold.matches += Number(match);
      }
    }
    for (const [id, labels] of cue.gold) {
      const chosen = Number(primary.has(id));
      const generated = Number(candidates.has(id));
      metrics.selectedMatches += chosen;
      metrics.shortlistMatches += Number(shortlist.has(id));
      metrics.candidateMatches += generated;
      metrics.segmenterMatches += Number(baseline.has(id));
      for (const label of labels) {
        const type = types[label] ??= { gold: 0, selectedMatches: 0, candidateMatches: 0 };
        type.gold++;
        type.selectedMatches += chosen;
        type.candidateMatches += generated;
      }
    }
  }
}

const round = value => Number(value.toFixed(3));
const [firstWindow] = windows;
const sorted = windows.toSorted((a, b) => a - b);
console.log(JSON.stringify({
  cues: cues.length,
  ...metrics,
  types,
  unresolved,
  selectedOutsideReference: selectedWrong,
  scoreThresholds: ranked,
  ...(modelPath ? { calibrated } : {}),
  indexForms,
  indexLoadMs: round(indexLoad),
  firstThreeCuesMs: round(firstWindow),
  threeCueWindowP95Ms: round(sorted[Math.ceil(sorted.length * 0.95) - 1]),
  threeCueWindowMaxMs: round(sorted.at(-1)),
  allWindowsMs: round(windows.reduce((sum, duration) => sum + duration, 0)),
}, null, 2));
