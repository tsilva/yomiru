import { readFileSync } from "node:fs";

export const readJson = path => JSON.parse(readFileSync(path, "utf8"));
export const spanKey = (start, end) => `${start}:${end}`;

export function readReference(sourcePath, reviewPath) {
  const review = readJson(reviewPath);
  const corpus = readJson(sourcePath);
  const source = corpus.sources?.find(item => item.id === review.sourceRevision) ?? corpus;
  if (source.id !== review.sourceRevision || !review.practice?.targets?.length || !source.cues?.length) {
    throw new Error("Source and review must have the same Japanese source revision");
  }
  const cues = new Map(source.cues.map(cue => [cue.id, { text: cue.japanese, gold: new Map() }]));
  for (const target of review.practice.targets) {
    const cue = cues.get(target.cue);
    if (!cue) throw new Error("A reviewed target refers to an unknown cue");
    // The archival exporter uses Python code-point offsets.
    const points = Array.from(cue.text);
    if (!Number.isInteger(target.start) || !Number.isInteger(target.end)
        || target.start < 0 || target.end <= target.start || target.end > points.length) {
      throw new Error(`Reviewed offsets are outside source cue ${target.cue}`);
    }
    const start = points.slice(0, target.start).join("").length;
    const end = points.slice(0, target.end).join("").length;
    if (cue.text.slice(start, end) !== target.form) {
      throw new Error(`Reviewed highlight does not match source cue ${target.cue}`);
    }
    const key = spanKey(start, end);
    if (!cue.gold.has(key)) cue.gold.set(key, new Set());
    cue.gold.get(key).add(target.type ?? "untyped");
  }
  return [...cues.values()];
}
