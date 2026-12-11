import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { claudeSettings, episodeSizes, exportDevelopmentLookups, probeTranscript, scoreHoldouts,
  splitCases } from "./parser-research.mjs";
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

test("the lookup export reads only a pinned development projection", async () => {
  const dir = await mkdtemp(join(tmpdir(), "yomiru-lookup-export-"));
  try {
    const revision = "a".repeat(64);
    const directory = "lookup-benchmarks/" + revision;
    const stage = join(dir, "stage");
    const output = join(dir, "view.json");
    const source = [{ row: { text: "青い", id: 1 } }, { row: { text: "赤い", id: 2 } }];
    const lookups = [{ start: 0, end: 2, readings: ["あおい"] }];
    const projected = { cases: [{ ...source[0], lookups }, source[1]], referenceReadings: {} };
    const sha = value => createHash("sha256").update(value).digest("hex");
    const data = JSON.stringify(projected);
    await mkdir(join(dir, directory), { recursive: true });
    await mkdir(join(stage, "assets/gloss/senses"), { recursive: true });
    await writeFile(join(dir, "current-lookup-benchmark.json"), JSON.stringify({
      revision, directory, spanRevision: "span",
    }));
    await writeFile(join(dir, directory, "development.json"), data);
    await writeFile(join(dir, directory, "manifest.json"), JSON.stringify({
      version: 1, revision, spanRevision: "span", dictionarySha256: "dictionary",
      partitions: { development: { bytesSha256: sha(data), sourceSha256: sha(JSON.stringify(source) + "\n") } },
    }));
    await writeFile(join(stage, "assets/gloss/senses/manifest.json"), '{"archiveSha256":"dictionary"}');
    assert.equal(await exportDevelopmentLookups(dir, "another-span", source, stage, output), undefined);
    const pin = await exportDevelopmentLookups(dir, "span", source, stage, output);
    const view = await readFile(output, "utf8");
    assert.deepEqual(pin, { revision, sha256: sha(view) });
    assert.deepEqual(JSON.parse(view), {
      revision, referenceReadings: {}, cases: [{ row: source[0].row, lookups }],
    });
    await assert.rejects(exportDevelopmentLookups(dir, "span", source.slice(1), stage, output), /disagree/u);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("both holdouts run in isolation and produce separate metrics", {
  skip: process.platform !== "darwin" || spawnSync("codex", ["--version"]).status !== 0,
}, async () => {
  const root = await mkdtemp(join(tmpdir(), "yomiru-parser-validator-"));
  try {
    const validation = join(root, "validation.json");
    const historical = join(root, "historical-validation.json");
    const sealedTest = join(root, "test.json");
    const stage = join(root, "stage");
    await mkdir(join(stage, "quiz"), { recursive: true });
    await mkdir(join(stage, "live-spans"));
    await writeFile(validation, "private validation labels");
    await writeFile(sealedTest, "private sealed test labels");
    const labels = [{ start: 0, end: 2, text: "眠い", lemma: "眠い", priority: "required" }];
    await writeFile(historical, JSON.stringify([{ row: { id: 1, text: "静か" }, status: "reviewed",
      labels: [{ ...labels[0], text: "静か", lemma: "静かだ" }] }]));
    for (const name of ["parser-research-worker", "span-audit", "cues"]) {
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
          await assert.rejects(readFile(${JSON.stringify(historical)}), denied);
          await assert.rejects(readFile(${JSON.stringify(sealedTest)}), denied);
          await assert.rejects(writeFile("./escaped-validation.txt", texts[0]), denied);
          return texts.map(text => ({ parts: [{ lemma: text, units: [{ parts: [{ text }] }] }] }));
        };
      }
    `);
    const records = [{ row: { id: 1, text: "眠い" }, status: "reviewed", labels, show: "new-show" }];
    const metrics = await scoreHoldouts({ validation, historical, test: sealedTest }, stage, { historical: true, test: true }, records);
    assert.equal(metrics.pooled.f1, 1);
    assert.deepEqual(metrics.shows, [{ show: "new-show", cues: 1, f1: 1 }]);
    assert.equal(metrics.historical.f1, 0);
    assert.equal(metrics.historical.counts.wrongLemma, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the Claude fixer sandbox hides private round data and allows only parser edits", () => {
  const round = { fixer: "/r/fixer", private: "/r/private", workspaceStage: "/r/fixer/parser" };
  const { permissions, sandbox } = claudeSettings(round, "/home/u");
  assert.equal(permissions.defaultMode, "dontAsk");
  assert.ok(permissions.deny.includes("Read(//r/private/**)"));
  assert.ok(permissions.deny.includes("Read(//home/u/.claude/**)"));
  assert.ok(permissions.allow.every(rule => !rule.startsWith("Edit(") || rule.startsWith("Edit(./parser/")));
  assert.deepEqual(sandbox.filesystem.denyRead, ["/home/u"]);
  assert.deepEqual(sandbox.filesystem.allowRead, ["/r/fixer"]);
  assert.ok(sandbox.filesystem.allowWrite.every(path => path.startsWith("/r/fixer/parser/")));
  assert.equal(sandbox.allowUnsandboxedCommands, false);
  assert.deepEqual(sandbox.network.allowedDomains, []);
});

test("the Claude isolation probe fails closed without both expected tool results", () => {
  const event = content => JSON.stringify({ message: { content } });
  const bash = { type: "tool_use", id: "b", name: "Bash", input: { command: "probe" } };
  const read = { type: "tool_use", id: "r", name: "Read", input: { file_path: "/secret" } };
  const passed = { type: "tool_result", tool_use_id: "b", content: "ISOLATION_OK" };
  const denied = { type: "tool_result", tool_use_id: "r", is_error: true, content: "Permission denied" };
  assert.equal(probeTranscript([event([bash, read]), event([passed, denied])], "probe", "/secret"), true);
  assert.equal(probeTranscript([event([bash]), event([passed])], "probe", "/secret"), false);
  assert.equal(probeTranscript([event([bash, read]), event([passed, { ...denied, is_error: false }])], "probe", "/secret"), false);
  assert.equal(probeTranscript([event([bash, read]), event([{ ...passed, content: "" }, denied])], "probe", "/secret"), false);
});

test("episode hints never cross tracks or follow another split", () => {
  const groups = ["a", "b", "c"].map((show, i) => ({
    show, split: i === 2 ? "validation" : "development", counts: { cues: i + 2 },
  }));
  const sources = ["a", "b", "b", "c"].map(show => ({ show }));
  assert.deepEqual(episodeSizes({ groups, sources }, "development"), [2, -3]);
  assert.deepEqual(episodeSizes({ groups, sources }, "validation"), [4]);
});
