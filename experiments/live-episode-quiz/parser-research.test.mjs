import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { splitCases, validationF1 } from "./parser-research.mjs";
import { sourceRows } from "./span-audit.mjs";

test("development exports omit the raw track and every held-out cue and label", async () => {
  const dir = await mkdtemp(join(tmpdir(), "yomiru-parser-split-"));
  try {
    const captures = join(dir, "captures");
    const reviews = join(dir, "reviews");
    await mkdir(captures);
    await mkdir(reviews);
    const capture = {
      version: 2, source: { provider: "netflix", watchId: "123" }, rawJapanese: "raw holdout marker",
      cues: [{ start: 5, end: 6, text: "青い" }, { start: 190, end: 191, text: "眠い" }],
    };
    const { rows, digest } = sourceRows(capture);
    const cues = rows.map((row, i) => ({
      ...row, split: i === 0 ? "development" : "validation", status: "reviewed",
      spans: [{ start: 0, end: row.text.length, priority: "required", text: row.text, lemma: row.text }],
    }));
    await writeFile(join(captures, "netflix-123-ja-annotated.json"), JSON.stringify(capture));
    await writeFile(join(reviews, "netflix-123-review.json"), JSON.stringify({ sourceDigest: digest, cues }));
    const { development, validation } = await splitCases(captures, reviews);
    assert.deepEqual(development, [{ row: { id: 1, text: "青い" }, status: "reviewed", labels: cues[0].spans }]);
    assert.deepEqual(validation, [{ row: { id: 1, text: "眠い" }, status: "reviewed", labels: cues[1].spans }]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("validation runs parser code without access to labels or write access to its stage", {
  skip: process.platform !== "darwin" || spawnSync("codex", ["--version"]).status !== 0,
}, async () => {
  const root = await mkdtemp(join(tmpdir(), "yomiru-parser-validator-"));
  try {
    const validation = join(root, "validation.json");
    const stage = join(root, "stage");
    await mkdir(join(stage, "quiz"), { recursive: true });
    await mkdir(join(stage, "live-spans"));
    await writeFile(validation, "private validation labels");
    for (const name of ["parser-research-worker", "span-audit"]) {
      await copyFile(new URL(`./${name}.mjs`, import.meta.url), join(stage, "quiz", `${name}.mjs`));
    }
    await copyFile(new URL("../live-spans/ranker.mjs", import.meta.url), join(stage, "live-spans/ranker.mjs"));
    await writeFile(join(stage, "quiz/reader.mjs"), `
      import assert from "node:assert/strict";
      import { readFile, writeFile } from "node:fs/promises";
      export function createReadingWindow() {
        return async texts => {
          const denied = error => ["EACCES", "EPERM"].includes(error.code);
          await assert.rejects(readFile(${JSON.stringify(validation)}), denied);
          await assert.rejects(writeFile("./escaped-validation.txt", texts[0]), denied);
          return texts.map(text => ({ parts: [{ lemma: text, units: [{ parts: [{ text }] }] }] }));
        };
      }
    `);
    const labels = [{ start: 0, end: 2, text: "眠い", lemma: "眠い", priority: "required" }];
    const records = [{ row: { id: 1, text: "眠い" }, status: "reviewed", labels }];
    assert.equal(validationF1({ validation }, stage, records), 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
