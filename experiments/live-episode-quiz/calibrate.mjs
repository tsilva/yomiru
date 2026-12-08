import { readFile, writeFile } from "node:fs/promises";
import { loadAnalyzer } from "./morphology.mjs";
import { fitReferenceModel, spanExamples } from "../live-spans/ranker.mjs";
import { readReference, spanKey } from "../live-spans/reference.mjs";

const [source, review, output] = process.argv.slice(2);
if (!source || !review || !output) throw new Error("Usage: node quiz/calibrate.mjs SOURCE REVIEW OUTPUT");
const asset = path => new URL(`../assets/${path}`, import.meta.url);
const analyze = await loadAnalyzer(asset, readFile);
const rows = readReference(source, review).flatMap(({ text, gold }) => {
  const { tokens, candidates } = analyze(text);
  return spanExamples(text, candidates, tokens).map(({ span, features }) => ({
    features, matched: Number(gold.has(spanKey(span.start, span.end))),
  }));
});
await writeFile(output, JSON.stringify(fitReferenceModel(rows)), { flag: "wx" });
