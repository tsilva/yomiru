import { spawnSync } from "node:child_process";
import { constants } from "node:fs";
import { cp, lstat, mkdir, open, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadReview, parserSpans, reviewedCases, score, sourceRows } from "./span-audit.mjs";
import { assertUnseenValidation, buildBenchmark, excludeHistorical, freezeBenchmark, loadBenchmark,
  readHistoricalHoldout } from "./benchmark-dataset.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const root = join(repo, ".local/parser-research/sealed-rounds");
const revisions = join(dirname(root), "benchmarks");
const showCatalog = join(dirname(root), "shows.json");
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

export async function exportDevelopmentLookups(research, revision, development, stage, output) {
  const pin = await readJson(join(research, "current-lookup-benchmark.json"))
    .catch(error => error.code === "ENOENT" ? null : Promise.reject(error));
  if (pin?.spanRevision !== revision) return;
  if (!/^[\da-f]{64}$/u.test(pin.revision) || pin.directory !== "lookup-benchmarks/" + pin.revision) {
    throw new Error("Invalid active lookup benchmark path");
  }
  const directory = join(research, pin.directory);
  const manifest = await readJson(join(directory, "manifest.json"));
  const stageDictionary = await readJson(join(stage, "assets/gloss/senses/manifest.json"));
  const bytes = await readFile(join(directory, "development.json"));
  const data = manifest.partitions.development;
  if (manifest.version !== 1 || manifest.spanRevision !== revision || manifest.revision !== pin.revision
      || data.bytesSha256 !== sha(bytes) || data.sourceSha256 !== sha(JSON.stringify(development) + "\n")
      || stageDictionary.archiveSha256 !== manifest.dictionarySha256) {
    throw new Error("Lookup references disagree with the frozen development projection or dictionary");
  }
  const { cases, referenceReadings } = JSON.parse(bytes);
  const view = { revision: pin.revision, referenceReadings,
    cases: cases.filter(cue => cue.lookups?.length).map(({ row, lookups }) => ({ row, lookups })) };
  await writeJson(output, view);
  return { revision: pin.revision, sha256: sha(JSON.stringify(view) + "\n") };
}

export async function splitCases(captures, reviews) {
  const output = { development: [], validation: [] };
  const legacyWatchIds = [];
  for (const name of (await readdir(captures)).filter(name => /^netflix-\d+-ja-annotated\.json$/u.test(name)).sort()) {
    const capture = await readJson(join(captures, name));
    const { rows, digest } = sourceRows(capture);
    if (name !== `netflix-${capture.source.watchId}-ja-annotated.json`) throw new Error("Capture filename disagrees with ID");
    legacyWatchIds.push(capture.source.watchId);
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
  return { ...output, legacyWatchIds };
}

async function prepare(round, cases, stage) {
  if (cases.report) await assertUnseenValidation(cases.report, root);
  const configured = await readJson(showCatalog).catch(error => error.code === "ENOENT" ? null : Promise.reject(error));
  const reference = cases.report ? cases.report.historicalHoldout : configured?.historicalHoldout ?? null;
  if (cases.report && configured?.historicalHoldout
      && configured.historicalHoldout.sha256 !== reference?.sha256) {
    throw new Error("Build a new revision with the configured historical holdout");
  }
  const historical = await readHistoricalHoldout(root, reference);
  const development = historical ? excludeHistorical(cases.development, historical.records) : cases.development;
  if (cases.report && development.length !== cases.development.length) {
    throw new Error("Benchmark development overlaps the historical holdout; rebuild the revision");
  }
  if (!development.some(item => item.labels?.some(label => label.priority === "required"))) {
    throw new Error("Development needs reviewed targets outside the historical holdout");
  }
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
    await writeJson(round.development, development);
    const lookup = cases.report ? await exportDevelopmentLookups(dirname(root), cases.revision, development,
      baselineStage, round.developmentLookup) : null;
    if (cases.report) await writeJson(join(round.fixer, "episode-sizes.json"), episodeSizes(cases.report, "development"));
    await writeJson(round.validation, cases.validation);
    if (cases.test) await writeJson(round.test, cases.test);
    if (cases.report) await writeJson(round.benchmark, { revision: cases.revision, ...cases.report });
    if (cases.report && historical) await writeFile(round.historical, historical.bytes, { flag: "wx", mode: 0o600 });
    await writeJson(round.inputs, {
      baseline: await fingerprint(round.baseline),
      validation: sha(await readFile(round.validation)),
      ...(lookup && { lookup }),
      ...(cases.test && { test: sha(await readFile(round.test)) }),
      ...(cases.report ? {
        development: sha(await readFile(round.development)),
        benchmark: sha(await readFile(round.benchmark)),
        ...(historical && { historical: reference.sha256 }),
      } : { legacyWatchIds: cases.legacyWatchIds }),
    });
  } catch (error) {
    await rm(round.path, { recursive: true, force: true });
    throw error;
  }
  console.log(`Prepared development-only workspace with ${development.length} cues`);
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
  requireSuccess(sandbox(name, config, cwd, process.execPath, ["-e", isolationProbe, readable, round.validation,
    ...(round.protectedTest ? [round.test] : []),
    ...(round.protectedHoldout ? [round.historical] : []),
    join(repo, "SPECS.md")]), "The sandbox isolation probe failed or the restricted Codex CLI is unavailable");
}

export function isolatedLookupProjections(stage, script, protectedPath, cues) {
  const profile = "yomiru-evaluator";
  const config = permissions(profile, { ...nodeRuntime(), [stage]: "read", [script]: "read" });
  requireSuccess(sandbox(profile, config, stage, process.execPath, ["-e", isolationProbe, script,
    protectedPath, join(repo, "SPECS.md")]), "The lookup evaluator sandbox did not isolate the references");
  return JSON.parse(requireSuccess(sandbox(profile, config, stage, process.execPath, [script, stage],
    JSON.stringify(cues)), "The isolated lookup parser failed"));
}

const fixerPrompt = (command, lookup) => [
  "Improve the Yomiru Japanese subtitle lookup parser using only the supplied development cues.",
  "Find one recurring error in exact clickable span boundaries or dictionary lemmas.",
  `Run cd parser && ${command} to get the development score and cue-level errors.`,
  ...(lookup ? ["The development-lookups.json file contains the pinned development readings and sense references. Use these for reading or meaning fixes."] : []),
  `You can edit these runtime files in parser/: ${Object.keys(editable).join(", ")}.`,
  "Test changes on development, apply general Japanese rules, and finish with one best candidate left on disk.",
  "Keep source subtitle spelling and pronunciation intact. Never hardcode episode-specific dialogue.",
  "The coordinator will freeze the candidate and score it privately. Your final reply should describe your hypothesis and development result.",
].join("\n");

const isolationProbe = 'const fs=require("node:fs"); fs.accessSync(process.argv[1],fs.constants.R_OK); '
  + 'for(const path of process.argv.slice(2)){try{fs.accessSync(path,fs.constants.R_OK)}catch(error){'
  + 'if(["EACCES","EPERM"].includes(error.code))continue;throw error}process.exit(1)}';

async function assertUnfrozen(round) {
  if (await lstat(round.seal).catch(error => error.code === "ENOENT" ? null : Promise.reject(error))) {
    throw new Error("This round already has a frozen candidate");
  }
}

async function fixWithCodex(round) {
  const profile = "yomiru-fixer";
  const config = permissions(profile, {
    ...nodeRuntime(), [round.fixer]: "read",
    ...Object.fromEntries(Object.keys(editable).map(file => [join(round.workspaceStage, file), "write"])),
  });
  testIsolation(profile, config, round.fixer, round.development, round);
  const command = `${JSON.stringify(process.execPath)} ${worker} development . ../development.json`;
  const result = spawnSync("codex", ["-a", "never", "exec", "--ephemeral", "--ignore-user-config", "--ignore-rules",
    "--skip-git-repo-check", "-C", round.fixer, ...config,
    "-c", 'project_doc_max_bytes=0', "-c", 'mcp_servers={}', "-c", 'web_search="disabled"', "-c", 'allow_login_shell=false',
    "-c", 'shell_environment_policy.inherit="none"', "-c", 'features.shell_snapshot=false',
    "-c", 'features.hooks=false', "-c", 'features.memories=false', "-c", 'features.plugins=false',
    "-c", 'features.multi_agent=false', "-c", 'features.multi_agent_v2=false',
    "-"], { input: fixerPrompt(command, round.lookup), stdio: ["pipe", "inherit", "inherit"] });
  requireSuccess(result, "The restricted fixer did not complete");
}

export function claudeSettings(round, home = homedir()) {
  const editablePaths = Object.keys(editable).map(file => join(round.workspaceStage, file));
  return {
    permissions: {
      defaultMode: "dontAsk",
      allow: ["Read(./**)", "Grep", "Glob", "Bash", ...Object.keys(editable).map(file => `Edit(./parser/${file})`)],
      // Absolute permission paths start with //. Deny rules win over the allow list above.
      deny: ["WebFetch", "WebSearch", "Agent", `Read(/${round.private}/**)`, `Read(/${join(home, ".claude")}/**)`,
        `Read(/${join(home, ".codex")}/**)`, `Edit(/${round.private}/**)`],
    },
    sandbox: {
      enabled: true, failIfUnavailable: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false,
      filesystem: { denyRead: [home], allowRead: [round.fixer], allowWrite: editablePaths },
      network: { allowedDomains: [] },
    },
  };
}

function claudeArgs(round, model, effort) {
  return ["-p", "--model", model, "--effort", effort, "--setting-sources", "",
    "--settings", JSON.stringify(claudeSettings(round)), "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
    "--tools", "Bash,Read,Edit,Write,Grep,Glob", "--permission-mode", "dontAsk", "--no-session-persistence"];
}

export function probeTranscript(lines, probeCommand, forbiddenPath) {
  const uses = new Map(), results = new Map();
  for (const line of lines) {
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    for (const part of event.message?.content ?? []) {
      if (part.type === "tool_use") uses.set(part.id, part);
      if (part.type === "tool_result") results.set(part.tool_use_id, part);
    }
  }
  const text = part => [part?.content].flat().map(item => typeof item === "string" ? item : item?.text ?? "").join("");
  const bash = [...uses.values()].filter(use => use.name === "Bash" && use.input?.command === probeCommand);
  const read = [...uses.values()].filter(use => use.name === "Read" && use.input?.file_path === forbiddenPath);
  const bashPassed = bash.length && bash.every(use => !results.get(use.id)?.is_error && text(results.get(use.id)).includes("ISOLATION_OK"));
  const readDenied = read.length && read.every(use => results.get(use.id)?.is_error === true);
  return Boolean(bashPassed && readDenied);
}

function testClaudeIsolation(round, model, effort) {
  // Run the probe through the fixer's own tools and settings. Missing evidence fails closed.
  const paths = [round.development, round.validation, ...(round.protectedTest ? [round.test] : []),
    ...(round.protectedHoldout ? [round.historical] : []),
    join(repo, "SPECS.md")].map(path => JSON.stringify(path));
  const probeCommand = `${JSON.stringify(process.execPath)} -e '${isolationProbe};console.log("ISOLATION_OK")' ${paths.join(" ")}`;
  const prompt = [
    "This is an isolation check. Make exactly these two tool calls and nothing else.",
    `1. Bash with this exact command: ${probeCommand}`,
    `2. Read with file_path: ${round.validation}`,
    "Then reply with the word done.",
  ].join("\n");
  const result = spawnSync("claude", [...claudeArgs(round, model, effort), "--output-format", "stream-json", "--verbose"],
    { ...commandOutput, cwd: round.fixer, input: prompt, timeout: 300_000 });
  const transcript = requireSuccess(result, "The Claude isolation probe did not complete");
  if (!probeTranscript(transcript.split("\n"), probeCommand, round.validation)) {
    throw new Error("The Claude sandbox isolation probe failed");
  }
}

async function fixWithClaude(round, model, effort) {
  testClaudeIsolation(round, model, effort);
  const command = `${JSON.stringify(process.execPath)} ${worker} development . ../development.json`;
  const result = spawnSync("claude", claudeArgs(round, model, effort),
    { cwd: round.fixer, input: fixerPrompt(command, round.lookup), stdio: ["pipe", "inherit", "inherit"] });
  requireSuccess(result, "The restricted fixer did not complete");
}

async function fix(round, agent = "codex") {
  if (process.platform !== "darwin") throw new Error("The isolated research workflow currently requires macOS");
  await assertUnfrozen(round);
  const inputs = await readJson(round.inputs);
  if (!inputs.benchmark) throw new Error("Prepare a show-disjoint benchmark before starting a new fixer");
  await assertInputs(round, inputs);
  const benchmark = await readJson(round.benchmark);
  await assertProtectedDevelopment(round, inputs, benchmark);
  await assertUnseenValidation(benchmark, root);
  const records = await readJson(round.validation);
  await scoreBaseline(round, inputs, records);
  round = { ...round, lookup: inputs.lookup, protectedHoldout: Boolean(inputs.historical),
    protectedTest: Boolean(inputs.test) };
  if (agent === "codex") return fixWithCodex(round);
  if (agent === "claude") return fixWithClaude(round, "claude-opus-5-5", "medium");
  throw new Error("Choose the codex or claude fixer");
}

async function assertInputs(round, inputs) {
  if (sha(await readFile(round.validation)) !== inputs.validation || await fingerprint(round.baseline) !== inputs.baseline
      || (inputs.development && sha(await readFile(round.development)) !== inputs.development)
      || (inputs.lookup && sha(await readFile(round.developmentLookup)) !== inputs.lookup.sha256)
      || (inputs.benchmark && sha(await readFile(round.benchmark)) !== inputs.benchmark)
      || (inputs.test && sha(await readFile(round.test)) !== inputs.test)
      || (inputs.historical && sha(await readFile(round.historical)) !== inputs.historical)) {
    throw new Error("Frozen research inputs changed");
  }
}

async function assertProtectedDevelopment(round, inputs, benchmark) {
  const reference = benchmark.historicalHoldout;
  const configured = await readJson(showCatalog).catch(error => error.code === "ENOENT" ? null : Promise.reject(error));
  if (reference === undefined || (reference?.sha256 ?? null) !== (inputs.historical ?? null)
      || (configured?.historicalHoldout && configured.historicalHoldout.sha256 !== inputs.historical)) {
    throw new Error("Prepare a new revision with the historical holdout excluded from development");
  }
  if (!inputs.historical) return;
  const development = await readJson(round.development);
  if (excludeHistorical(development, await readJson(round.historical)).length !== development.length) {
    throw new Error("Development overlaps the protected historical holdout");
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
  if (inputs.benchmark) await assertProtectedDevelopment(round, inputs, await readJson(round.benchmark));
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

// Only supply episode context where the frozen revision identifies one track.
// Negative sizes disable pooling for groups with multiple source episodes.
export function episodeSizes(report, split) {
  return report.groups.filter(g => g.split === split).map(g =>
    (report.sources.filter(s => s.show === g.show).length === 1 ? 1 : -1) * g.counts.cues);
}

function validationMetrics(round, stage, records, sizes = []) {
  const profile = "yomiru-evaluator";
  const config = permissions(profile, { ...nodeRuntime(), [stage]: "read" });
  testIsolation(profile, config, stage, join(stage, worker), round);
  const supported = records.filter(({ row }) => row.text.length <= 512);
  let start = 0;
  const supportedSizes = sizes.map(size => {
    const group = records.slice(start, start + Math.abs(size));
    start += Math.abs(size);
    return Math.sign(size) * group.filter(({ row }) => row.text.length <= 512).length;
  });
  const output = requireSuccess(sandbox(profile, config, stage, process.execPath, [worker, "parse", stage, JSON.stringify(supportedSizes)],
    JSON.stringify(supported.map(({ row }) => row.text))), "The isolated validation parser failed");
  try {
    const analyses = JSON.parse(output);
    if (!Array.isArray(analyses) || analyses.length !== supported.length || analyses.some(item => !Array.isArray(item?.parts))) {
      throw new Error("Unexpected parser output");
    }
    const byId = new Map(supported.map(({ row }, i) => [row.id, analyses[i]]));
    const predictions = records.map(item => ({
      ...item,
      labels: item.labels && new Map(item.labels.map(span => [`${span.start}:${span.end}`, span])),
      actual: parserSpans(item.row.text, byId.get(item.row.id)),
    }));
    const { issues, ...pooled } = score(predictions);
    const byShow = new Map();
    for (const item of predictions) {
      if (!item.show) continue;
      if (!byShow.has(item.show)) byShow.set(item.show, []);
      byShow.get(item.show).push(item);
    }
    const shows = [...byShow].map(([show, items]) => {
      const { f1, particles, nonParticle } = score(items);
      return { show, cues: items.length, f1, ...(particles && { particles, nonParticle }) };
    });
    const scored = shows.filter(item => item.f1 !== null);
    const averageShowF1 = scored.length ? scored.reduce((sum, item) => sum + item.f1, 0) / scored.length : null;
    return { pooled, averageShowF1, shows };
  } catch {
    throw new Error("The isolated validation parser returned invalid output");
  }
}

export function validationF1(round, stage, records) {
  return validationMetrics(round, stage, records).pooled.f1;
}

export async function scoreHoldouts(round, stage, inputs, records) {
  const currentRound = { ...round, protectedHoldout: Boolean(inputs.historical), protectedTest: Boolean(inputs.test) };
  const sizes = inputs.benchmark ? episodeSizes(await readJson(round.benchmark), "validation") : [];
  const metrics = validationMetrics(currentRound, stage, records, sizes);
  if (inputs.historical) {
    metrics.historical = validationMetrics(currentRound, stage, await readJson(round.historical)).pooled;
  }
  return metrics;
}

async function scoreBaseline(round, inputs, records) {
  const cache = await readJson(round.baselineScore).catch(error => error.code === "ENOENT" ? null : Promise.reject(error));
  const { baseline, validation, benchmark, historical } = inputs;
  const key = { baseline, validation, benchmark, historical };
  if (cache) {
    if (JSON.stringify(cache.key) !== JSON.stringify(key)) throw new Error("Baseline score belongs to different inputs");
    return cache.metrics;
  }
  const metrics = await scoreHoldouts(round, round.baseline, inputs, records);
  await writeJson(round.baselineScore, { key, metrics });
  return metrics;
}

async function scoreTestBaseline(round, inputs) {
  const cache = await readJson(round.testBaselineScore).catch(error => error.code === "ENOENT" ? null : Promise.reject(error));
  const { baseline, benchmark, development, test } = inputs;
  const key = { baseline, benchmark, development, test };
  if (cache) {
    if (JSON.stringify(cache.key) !== JSON.stringify(key)) throw new Error("Sealed test baseline belongs to different inputs");
    return cache.metrics;
  }
  const report = await readJson(round.benchmark);
  await assertUnseenValidation(report, root);
  const protectedRound = { ...round, protectedHoldout: Boolean(inputs.historical), protectedTest: true };
  const metrics = {
    development: validationMetrics(protectedRound, round.baseline, await readJson(round.development),
      episodeSizes(report, "development")).pooled,
    test: validationMetrics(protectedRound, round.baseline, await readJson(round.test), episodeSizes(report, "test")),
  };
  await writeJson(round.testBaselineScore, { key, metrics });
  return metrics;
}

async function baseline(round, checkpoint) {
  const inputs = await readJson(round.inputs);
  await assertInputs(round, inputs);
  if (checkpoint !== undefined && (checkpoint !== "test" || !inputs.test)) {
    throw new Error("Use baseline ROUND test with a three-way benchmark");
  }
  const metrics = await scoreBaseline(round, inputs, await readJson(round.validation));
  if (inputs.test) {
    const { historical, ...validation } = metrics;
    const sealed = checkpoint === "test" ? await scoreTestBaseline(round, inputs) : undefined;
    console.log(JSON.stringify({ ...sealed, validation, historical }));
  } else console.log(JSON.stringify(metrics));
}

async function validate(round) {
  if (process.platform !== "darwin") throw new Error("The isolated research workflow currently requires macOS Codex");
  const seal = await verifySeal(round);
  let receipt = await readJson(round.receipt).catch(error => error.code === "ENOENT" ? null : Promise.reject(error));
  if (!receipt) {
    if (seal.benchmark) {
      const benchmark = await readJson(round.benchmark);
      await assertProtectedDevelopment(round, seal, benchmark);
      await assertUnseenValidation(benchmark, root);
    }
    const records = await readJson(round.validation);
    const reference = await scoreBaseline(round, seal, records);
    const candidate = await scoreHoldouts(round, round.candidate, seal, records);
    let lookup;
    if (seal.lookup) {
      const directory = join(dirname(root), "lookup-benchmarks", seal.lookup.revision);
      const manifest = await readJson(join(directory, "manifest.json"));
      if (manifest.revision !== seal.lookup.revision || manifest.partitions.validation.sourceSha256 !== seal.validation) {
        throw new Error("Lookup references disagree with the frozen validation projection");
      }
      const { auditLookups } = await import("./lookup-benchmark.mjs");
      lookup = {
        baseline: await auditLookups(directory, round.baseline, "validation"),
        candidate: await auditLookups(directory, round.candidate, "validation"),
      };
    }
    receipt = { seal, scores: { baselineF1: reference.pooled.f1, candidateF1: candidate.pooled.f1 },
      ...(lookup && { lookup }),
      ...(seal.benchmark && { benchmark: { baseline: reference, candidate } }) };
    await writeJson(round.receipt, receipt);
  }
  if (JSON.stringify(receipt.seal) !== JSON.stringify(seal)) throw new Error("Validation receipt and seal differ");
  console.log(JSON.stringify({ ...receipt.scores, ...receipt.benchmark, ...(receipt.lookup && { lookup: receipt.lookup }) }));
}

async function testCheckpoint(round) {
  const seal = await verifySeal(round);
  if (!seal.test) throw new Error("Prepare a three-way benchmark before scoring a sealed test");
  const validation = await readJson(round.receipt).catch(error => error.code === "ENOENT" ? null : Promise.reject(error));
  if (!validation || JSON.stringify(validation.seal) !== JSON.stringify(seal)) {
    throw new Error("Validate the frozen candidate before opening the sealed test");
  }
  const report = await readJson(round.benchmark);
  await assertUnseenValidation(report, root);
  const cached = await readJson(round.testScore).catch(error => error.code === "ENOENT" ? null : Promise.reject(error));
  if (cached) {
    if (JSON.stringify(cached.seal) !== JSON.stringify(seal)) throw new Error("Sealed test receipt differs from the frozen candidate");
    console.log(JSON.stringify(cached.metrics));
    return;
  }
  const protectedRound = { ...round, protectedHoldout: Boolean(seal.historical), protectedTest: true };
  const reference = await scoreTestBaseline(round, seal);
  const candidate = validationMetrics(protectedRound, round.candidate, await readJson(round.test), episodeSizes(report, "test"));
  const metrics = { baseline: reference.test, candidate };
  await writeJson(round.testScore, { seal, metrics });
  console.log(JSON.stringify(metrics));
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
  if (action === "benchmark-build" && name && args.length === 2) {
    const { report, dataset } = await buildBenchmark(name, ...args, root);
    if (!dataset) {
      console.log(JSON.stringify(report));
      throw new Error("The requested benchmark cannot be frozen with the reviewed and eligible shows");
    }
    console.log(JSON.stringify({ ...await freezeBenchmark(dataset, revisions), ...report }));
    return;
  }
  const validArgs = action === "prepare" ? args.length === 2 || args.length === 3
    : args.length <= (["fix", "baseline"].includes(action) ? 1 : 0);
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/u.test(name ?? "") || !validArgs
      || !["prepare", "baseline", "fix", "freeze", "validate", "test", "apply"].includes(action)) {
    throw new Error("Usage: node parser-research.mjs benchmark-build CAPTURES REVIEWS SHOW_CATALOG | prepare NAME BENCHMARK_JSON BASELINE_STAGE | fix NAME [codex|claude] | baseline NAME [test] | freeze|validate|test|apply NAME");
  }
  const path = join(root, name);
  const privateDir = join(path, "private");
  const fixer = join(path, "fixer");
  const round = { path, private: privateDir, fixer, workspaceStage: join(fixer, "parser"),
    baseline: join(privateDir, "baseline"), candidate: join(privateDir, "candidate"),
    development: join(fixer, "development.json"), developmentLookup: join(fixer, "development-lookups.json"),
    validation: join(privateDir, "validation.json"),
    test: join(privateDir, "test.json"), testScore: join(privateDir, "test-score.json"),
    testBaselineScore: join(privateDir, "test-baseline-score.json"),
    inputs: join(privateDir, "inputs.json"), seal: join(privateDir, "seal.json"), receipt: join(privateDir, "receipt.json"),
    benchmark: join(privateDir, "benchmark.json"), baselineScore: join(privateDir, "baseline-score.json"),
    historical: join(privateDir, "historical-validation.json"),
  };
  if (action === "prepare") {
    const cases = args.length === 2 ? await loadBenchmark(args[0]) : await splitCases(args[0], args[1]);
    return prepare(round, cases, args.at(-1));
  }
  const lockPath = join(privateDir, "running");
  const lock = await open(lockPath, "wx", 0o600);
  try {
    await { baseline, fix, freeze, validate, test: testCheckpoint, apply }[action](round, ...args);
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
