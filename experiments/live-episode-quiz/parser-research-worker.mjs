import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { loadReader, predict, score } from "./span-audit.mjs";

const [mode, stage, development] = process.argv.slice(2);
const read = await loadReader(stage);
if (mode === "development") {
  const cases = JSON.parse(await readFile(resolve(development), "utf8")).map(item => ({
    ...item, labels: item.labels && new Map(item.labels.map(span => [`${span.start}:${span.end}`, span])),
  }));
  const timing = { batches: [], cues: 0 };
  const predictions = await predict(cases, read, timing);
  const result = score(predictions);
  const rows = new Map(cases.map(({ row }) => [row.id, row.text]));
  for (const issue of result.issues) issue.text = rows.get(issue.cue);
  const [firstBatchMs, ...warm] = timing.batches;
  warm.sort((a, b) => a - b);
  console.log(JSON.stringify({ ...result, timing: {
    firstBatchMs, p95WarmBatchMs: warm[Math.ceil(warm.length * 0.95) - 1],
    parserMs: timing.batches.reduce((a, b) => a + b, 0),
  } }));
} else if (mode === "parse") {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const texts = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const results = [];
  for (let i = 0; i < texts.length; i += 3) results.push(...await read(texts.slice(i, i + 3)));
  console.log(JSON.stringify(results));
} else {
  throw new Error("Expected development or parse");
}
