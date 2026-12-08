import { writeFileSync } from "node:fs";
import { createSpanMatcher } from "./matcher.mjs";
import { referenceScore, spanExamples } from "./ranker.mjs";
import { readJson, readReference, spanKey } from "./reference.mjs";

const [indexPath, outputPath, ...references] = process.argv.slice(2);
if (!indexPath || !outputPath || !references.length || references.length % 2 !== 0) {
  throw new Error("Usage: node calibrate.mjs INDEX.json RANKER.json SOURCE.json REVIEW.json [...]");
}
const analyze = createSpanMatcher(readJson(indexPath));
const segmenter = new Intl.Segmenter("ja", { granularity: "word" });
const examples = [];
for (let i = 0; i < references.length; i += 2) {
  for (const { text, gold } of readReference(references[i], references[i + 1])) {
    const { candidates } = analyze(text);
    for (const { span, features } of spanExamples(text, candidates, [...segmenter.segment(text)])) {
      examples.push({ features, matched: Number(gold.has(spanKey(span.start, span.end))) });
    }
  }
}
if (!examples.some(example => example.matched)) throw new Error("No reviewed spans matched a candidate");

const weights = new Float64Array(examples[0].features.length);
for (let epoch = 0; epoch < 400; epoch++) {
  const gradient = new Float64Array(weights.length);
  for (const { features, matched } of examples) {
    const error = matched - referenceScore(features, weights);
    for (let i = 0; i < weights.length; i++) gradient[i] += error * features[i];
  }
  for (let i = 0; i < weights.length; i++) {
    weights[i] += 3 * (gradient[i] / examples.length - 0.0015 * weights[i]);
  }
}
writeFileSync(outputPath, JSON.stringify({ version: 1, weights: [...weights] }), { flag: "wx" });
