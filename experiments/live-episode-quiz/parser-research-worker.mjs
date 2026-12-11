import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { loadReader, predict, score } from "./span-audit.mjs";
import { episodeNames } from "./cues.mjs";

const [mode, stage, development] = process.argv.slice(2);
const read = await loadReader(stage);
function episodeReader(texts, sizes) {
  if (!sizes.length) return read;
  const names = [];
  for (const size of sizes) {
    const start = names.length;
    const local = size > 0 ? episodeNames(texts.slice(start, start + size)) : [];
    for (let i = 0; i < Math.abs(size); i++) names.push(local);
  }
  if (names.length !== texts.length) throw new Error("Episode boundaries disagree with cue count");
  // predict() skips unsupported rows before it calls this reader.
  const supported = names.filter((_, i) => texts[i].length <= 512);
  let cursor = 0;
  return async batch => {
    const out = [];
    for (let offset = 0; offset < batch.length;) {
      const local = supported[cursor];
      let n = 1;
      while (offset + n < batch.length && supported[cursor + n] === local) n++;
      out.push(...await read(batch.slice(offset, offset + n), local));
      offset += n;
      cursor += n;
    }
    return out;
  };
}
if (mode === "development") {
  const cases = JSON.parse(await readFile(resolve(development), "utf8")).map(item => ({
    ...item, labels: item.labels && new Map(item.labels.map(span => [`${span.start}:${span.end}`, span])),
  }));
  const timing = { batches: [], cues: 0 };
  const sizes = await readFile(resolve(development, "../episode-sizes.json"), "utf8").catch(error => {
    if (error.code === "ENOENT") return "[]";
    throw error;
  });
  const predictions = await predict(cases, episodeReader(cases.map(c => c.row.text), JSON.parse(sizes)), timing);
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
  const parse = episodeReader(texts, JSON.parse(development ?? "[]"));
  for (let i = 0; i < texts.length; i += 3) results.push(...await parse(texts.slice(i, i + 3)));
  console.log(JSON.stringify(results));
} else {
  throw new Error("Expected development or parse");
}
