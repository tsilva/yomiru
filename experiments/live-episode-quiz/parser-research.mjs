import { spawnSync } from "node:child_process";
import { constants } from "node:fs";
import { cp, lstat, mkdir, open, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadReview, parserSpans, reviewedCases, score, sourceRows } from "./span-audit.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const root = join(repo, ".local/parser-research/sealed-rounds");
const worker = "quiz/parser-research-worker.mjs";
const editable = Object.fromEntries([
  ...["io", "morphology", "peek-recovery", "reader"].map(name => [
    `quiz/${name}.mjs`, `experiments/live-episode-quiz/${name}.mjs`,
  ]),
  ...["lexicon", "matcher", "ranker"].map(name => [
    `live-spans/${name}.mjs`, `experiments/live-spans/${name}.mjs`,
  ]),
]);
const readJson = async path => JSON.parse(await readFile(path, "utf8"));
const writeJson = (path, value) => writeFile(path, JSON.stringify(value) + "\n", { flag: "wx", mode: 0o600 });
const sha = value => createHash("sha256").update(value).digest("hex");
const commandOutput = { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 };

function requireSuccess(result, message) {
  if (result.status !== 0 || result.error) throw new Error(message);
  return result.stdout;
}

async function stageFiles(stage, directory = stage) {
  const files = [];
  for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name, "en"))) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await stageFiles(stage, path));
    else if (entry.isFile()) files.push(relative(stage, path));
    else throw new Error("Research stages must contain only regular files and directories");
  }
  return files;
}

async function fingerprint(stage) {
  const hash = createHash("sha256");
  for (const name of await stageFiles(stage)) hash.update(JSON.stringify([name, sha(await readFile(join(stage, name)))]));
  return hash.digest("hex");
}

async function copyStage(source, target) {
  await stageFiles(source);
  await cp(source, target, { recursive: true, mode: constants.COPYFILE_FICLONE, force: false, errorOnExist: true });
}

export async function splitCases(captures, reviews) {
  const output = { development: [], validation: [] };
  for (const name of (await readdir(captures)).filter(name => /^netflix-\d+-ja-annotated\.json$/u.test(name)).sort()) {
    const capture = await readJson(join(captures, name));
    const { rows, digest } = sourceRows(capture);
    if (name !== `netflix-${capture.source.watchId}-ja-annotated.json`) throw new Error("Capture filename disagrees with ID");
    const { review } = await loadReview(join(reviews, name.replace("-ja-annotated", "-review")), rows, digest);
    for (const { row, split, labels, status } of reviewedCases(rows, review)) {
      if (status === "pending") throw new Error("Finish reviewing the selected captures before starting an isolated round");
      const { text } = row;
      const record = output[split];
      // The parser receives a cue's text. Strip original IDs, timestamps, and full-track text from both exports.
      record.push({ row: { id: record.length + 1, text }, status, labels: labels && [...labels.values()] });
    }
  }
  for (const cases of Object.values(output)) {
    if (!cases.some(({ status, row, labels }) => status === "reviewed" && row.text.length <= 512
        && labels.some(label => label.priority === "required"))) {
      throw new Error("Both splits need reviewed, supported cues with required spans");
    }
  }
  return output;
}

async function prepare(round, captures, reviews, stage) {
  const cases = await splitCases(captures, reviews);
  const baselineStage = await realpath(stage);
  if (dirname(baselineStage) !== await realpath(join(repo, ".local/parser-research/stages"))) {
    throw new Error("Use a named baseline built by stage-netflix.mjs --research-stage");
  }
  for (const [file, source] of Object.entries(editable)) {
    if (!(await readFile(join(baselineStage, file))).equals(await readFile(join(repo, source)))) {
      throw new Error("Stage a fresh baseline from the current parser sources before preparing the round");
    }
  }
  await mkdir(root, { recursive: true, mode: 0o700 });
  await mkdir(round.path, { mode: 0o700 });
  try {
    await mkdir(round.private, { mode: 0o700 });
    await mkdir(round.fixer, { mode: 0o700 });
    await copyStage(baselineStage, round.baseline);
    await cp(join(here, "span-audit.mjs"), join(round.baseline, "quiz/span-audit.mjs"));
    await cp(join(here, "parser-research-worker.mjs"), join(round.baseline, worker));
    await copyStage(round.baseline, round.workspaceStage);
    await writeJson(round.development, cases.development);
    await writeJson(round.validation, cases.validation);
    await writeJson(round.inputs, {
      baseline: await fingerprint(round.baseline),
      validation: sha(await readFile(round.validation)),
    });
  } catch (error) {
    await rm(round.path, { recursive: true, force: true });
    throw error;
  }
  console.log(`Prepared development-only workspace with ${cases.development.length} cues`);
}

function permissions(name, paths) {
  const pathsToml = Object.entries({ ":minimal": "read", ...paths })
    .map(([path, permission]) => `${JSON.stringify(path)}=${JSON.stringify(permission)}`).join(", ");
  return ["-c", `default_permissions="${name}"`, "-c", `permissions.${name}.filesystem={${pathsToml}}`,
    "-c", `permissions.${name}.network.enabled=false`];
}

function sandbox(name, settings, cwd, executable, args, input) {
  return spawnSync("codex", [
    "sandbox", "-P", name, "-C", cwd, ...settings, "--",
    "/usr/bin/env", "-i", "PATH=/usr/bin:/bin", executable, ...args,
  ], { ...commandOutput, input, timeout: 120_000 });
}

function nodeRuntime() {
  // Homebrew node uses libraries resolved from its installation, outside the copied parser.
  return Object.fromEntries(["/opt/homebrew", "/usr/local/bin", "/usr/local/lib", process.execPath].map(path => [path, "read"]));
}

function testIsolation(name, config, cwd, readable, round) {
  // A file read must actually fail. OS/Codex combinations without enforcing profiles must fail closed.
  const probe = 'const fs=require("node:fs"); fs.accessSync(process.argv[1],fs.constants.R_OK); '
    + 'for(const path of process.argv.slice(2)){try{fs.accessSync(path,fs.constants.R_OK)}catch(error){'
    + 'if(["EACCES","EPERM"].includes(error.code))continue;throw error}process.exit(1)}';
  requireSuccess(sandbox(name, config, cwd, process.execPath, ["-e", probe, readable, round.validation,
    join(repo, "SPECS.md")]), "The sandbox isolation probe failed or the restricted Codex CLI is unavailable");
}

async function fix(round) {
  if (process.platform !== "darwin") throw new Error("The isolated research workflow currently requires macOS Codex");
  if (await lstat(round.seal).catch(error => error.code === "ENOENT" ? null : Promise.reject(error))) {
    throw new Error("This round already has a frozen candidate");
  }
  const profile = "yomiru-fixer";
  const config = permissions(profile, {
    ...nodeRuntime(), [round.fixer]: "read",
    ...Object.fromEntries(Object.keys(editable).map(file => [join(round.workspaceStage, file), "write"])),
  });
  testIsolation(profile, config, round.fixer, round.development, round);
  const command = `${JSON.stringify(process.execPath)} ${worker} development . ../development.json`;
  const prompt = [
    "Improve the Yomiru Japanese subtitle lookup parser using only the supplied development cues.",
    "Find one recurring error in exact clickable span boundaries or dictionary lemmas.",
    `Run cd parser && ${command} to get the development score and cue-level errors.`,
    `You can edit these runtime files in parser/: ${Object.keys(editable).join(", ")}.`,
    "Test changes on development, apply general Japanese rules, and finish with one best candidate left on disk.",
    "Keep source subtitle spelling and pronunciation intact. Never hardcode episode-specific dialogue.",
    "The coordinator will freeze the candidate and score it privately. Your final reply should describe your hypothesis and development result.",
  ].join("\n");
  const result = spawnSync("codex", ["-a", "never", "exec", "--ephemeral", "--ignore-user-config", "--ignore-rules",
    "--skip-git-repo-check", "-C", round.fixer, ...config,
    "-c", 'project_doc_max_bytes=0', "-c", 'mcp_servers={}', "-c", 'web_search="disabled"', "-c", 'allow_login_shell=false',
    "-c", 'shell_environment_policy.inherit="none"', "-c", 'features.shell_snapshot=false',
    "-c", 'features.hooks=false', "-c", 'features.memories=false', "-c", 'features.plugins=false',
    "-c", 'features.multi_agent=false', "-c", 'features.multi_agent_v2=false',
    "-"], { input: prompt, stdio: ["pipe", "inherit", "inherit"] });
  requireSuccess(result, "The restricted fixer did not complete");
}

async function assertInputs(round, inputs) {
  if (sha(await readFile(round.validation)) !== inputs.validation || await fingerprint(round.baseline) !== inputs.baseline) {
    throw new Error("Frozen research inputs changed");
  }
}

async function editableBytes(stage, file) {
  const path = join(stage, file);
  if (await realpath(path) !== path || !(await lstat(path)).isFile()) throw new Error("Editable parser files must be regular files");
  return readFile(path);
}

async function freeze(round) {
  const inputs = await readJson(round.inputs);
  await assertInputs(round, inputs);
  await copyStage(round.baseline, round.candidate);
  try {
    for (const file of Object.keys(editable)) {
      await writeFile(join(round.candidate, file), await editableBytes(round.workspaceStage, file));
    }
    await writeJson(round.seal, { ...inputs, candidate: await fingerprint(round.candidate) });
  } catch (error) {
    await rm(round.candidate, { recursive: true, force: true });
    throw error;
  }
  console.log("Candidate frozen");
}

async function verifySeal(round) {
  const seal = await readJson(round.seal).catch(error => {
    if (error.code === "ENOENT") throw new Error("Freeze the candidate before validating or applying it");
    throw error;
  });
  await assertInputs(round, seal);
  if (await fingerprint(round.candidate) !== seal.candidate) throw new Error("Frozen candidate changed");
  return seal;
}

export function validationF1(round, stage, records) {
  const profile = "yomiru-evaluator";
  const config = permissions(profile, { ...nodeRuntime(), [stage]: "read" });
  testIsolation(profile, config, stage, join(stage, worker), round);
  const supported = records.filter(({ row }) => row.text.length <= 512);
  const output = requireSuccess(sandbox(profile, config, stage, process.execPath, [worker, "parse", stage],
    JSON.stringify(supported.map(({ row }) => row.text))), "The isolated validation parser failed");
  try {
    const analyses = JSON.parse(output);
    if (!Array.isArray(analyses) || analyses.length !== supported.length || analyses.some(item => !Array.isArray(item?.parts))) {
      throw new Error("Unexpected parser output");
    }
    const byId = new Map(supported.map(({ row }, i) => [row.id, analyses[i]]));
    return score(records.map(item => ({
      ...item,
      labels: item.labels && new Map(item.labels.map(span => [`${span.start}:${span.end}`, span])),
      actual: parserSpans(item.row.text, byId.get(item.row.id)),
    }))).f1;
  } catch {
    throw new Error("The isolated validation parser returned invalid output");
  }
}

async function validate(round) {
  if (process.platform !== "darwin") throw new Error("The isolated research workflow currently requires macOS Codex");
  const seal = await verifySeal(round);
  let receipt = await readJson(round.receipt).catch(error => error.code === "ENOENT" ? null : Promise.reject(error));
  if (!receipt) {
    const records = await readJson(round.validation);
    receipt = { seal, scores: {
      baselineF1: validationF1(round, round.baseline, records),
      candidateF1: validationF1(round, round.candidate, records),
    } };
    await writeJson(round.receipt, receipt);
  }
  if (JSON.stringify(receipt.seal) !== JSON.stringify(seal)) throw new Error("Validation receipt and seal differ");
  console.log(JSON.stringify(receipt.scores));
}

async function apply(round) {
  const seal = await verifySeal(round);
  const receipt = await readJson(round.receipt);
  if (!Number.isFinite(receipt.scores?.candidateF1) || !Number.isFinite(receipt.scores?.baselineF1)
      || receipt.scores.candidateF1 < receipt.scores.baselineF1
      || JSON.stringify(receipt.seal) !== JSON.stringify(seal)) throw new Error("The frozen candidate has no qualifying validation receipt");
  const edits = [];
  for (const [file, source] of Object.entries(editable)) {
    const path = join(repo, source);
    const before = await editableBytes(round.baseline, file);
    const after = await editableBytes(round.candidate, file);
    if (!(await editableBytes(repo, source)).equals(before)) throw new Error("Parser sources changed while the round was running");
    if (!after.equals(before)) edits.push([path, after]);
  }
  for (const [path, data] of edits) await writeFile(path, data);
  console.log(`Applied ${edits.length} validated parser source changes`);
}

async function main() {
  const [action, name, ...args] = process.argv.slice(2);
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/u.test(name ?? "") || (action === "prepare" ? args.length !== 3 : args.length > 0)
      || !["prepare", "fix", "freeze", "validate", "apply"].includes(action)) {
    throw new Error("Usage: node parser-research.mjs prepare NAME CAPTURES REVIEWS BASELINE_STAGE | fix|freeze|validate|apply NAME");
  }
  const path = join(root, name);
  const privateDir = join(path, "private");
  const fixer = join(path, "fixer");
  const round = { path, private: privateDir, fixer, workspaceStage: join(fixer, "parser"),
    baseline: join(privateDir, "baseline"), candidate: join(privateDir, "candidate"),
    development: join(fixer, "development.json"), validation: join(privateDir, "validation.json"),
    inputs: join(privateDir, "inputs.json"), seal: join(privateDir, "seal.json"), receipt: join(privateDir, "receipt.json"),
  };
  if (action === "prepare") return prepare(round, ...args);
  const lockPath = join(privateDir, "running");
  const lock = await open(lockPath, "wx", 0o600);
  try {
    await { fix, freeze, validate, apply }[action](round);
  } finally {
    await lock.close();
    await rm(lockPath);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
