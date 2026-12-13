import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isolatedLookupProjections } from "./parser-research.mjs";

const readJson = async path => JSON.parse(await readFile(path));
const sha = bytes => createHash("sha256").update(bytes).digest("hex");

export async function activeRevision(research) {
  const [lookup, spans] = await Promise.all([
    readJson(resolve(research, "current-lookup-benchmark.json")),
    readJson(resolve(research, "current-benchmark.json")),
  ]);
  if (!/^[\da-f]{64}$/u.test(lookup.revision) || lookup.spanRevision !== spans.revision ||
      lookup.directory !== "lookup-benchmarks/" + lookup.revision) {
    throw new Error("The active lookup benchmark must match the active span revision");
  }
  const directory = resolve(research, lookup.directory);
  const manifest = await readJson(resolve(directory, "manifest.json"));
  if (manifest.revision !== lookup.revision || manifest.spanRevision !== lookup.spanRevision) {
    throw new Error("The active lookup benchmark manifest changed");
  }
  return directory;
}

export function normalizeLookupReading(value, span) {
  const kana = text => text.normalize("NFKC")
    .replace(/[ァ-ヶ]/gu, char => String.fromCodePoint(char.codePointAt(0) - 96));
  const reading = kana(value).trim().replaceAll("・", "");
  const slot = /^[ー〜~]/u;
  if (span && slot.test(reading) && !slot.test(kana(span.text).trim())) {
    const prefix = /^[ぁ-ゖゝゞ]+/u.exec(kana(span.lemma));
    if (prefix && reading.slice(1).startsWith(prefix[0])) return reading.slice(1);
  }
  return reading;
}

export function acceptedLookups(label, dictionary, span) {
  const pairs = (label.accepted ?? []).map(({ senseId, reading }) => {
    const expected = reading ?? dictionary[senseId];
    if (!expected) throw new Error("Missing pinned reading for " + senseId);
    return { senseId, reading: normalizeLookupReading(expected, span) };
  });
  return {
    readings: pairs.length ? [...new Set(pairs.map(p => p.reading))]
      : [...new Set((label.readings ?? []).map(reading => normalizeLookupReading(reading, span)))],
    senses: pairs.length ? [...new Set(pairs.map(p => p.senseId))] : label.senses ?? [],
    pairs,
  };
}

const counts = () => ({
  cues: 0, spans: 0, reviewed: 0, pending: 0,
  reading: { targets: 0, clickable: 0, found: 0, correct: 0 },
  sense: { targets: 0, clickable: 0, traced: 0, traceCorrect: 0, attributable: 0, correct: 0, compatibleFirstGloss: 0 },
  joint: { targets: 0, clickable: 0, correct: 0 },
});

function addTotals(total, part) {
  for (const key of ["cues", "spans", "reviewed", "pending"]) total[key] += part[key];
  for (const dimension of ["reading", "sense", "joint"]) {
    for (const key of Object.keys(total[dimension])) total[dimension][key] += part[dimension][key];
  }
}

function scoreCue(cue, options, dictionary, totals) {
  const labels = cue.lookups ?? [];
  totals.cues++;
  totals.spans += cue.labels.length;
  totals.reviewed += labels.length;
  totals.pending += cue.labels.length - labels.length;
  const spans = new Map(cue.labels.map(span => [span.start + ":" + span.end, span]));
  for (const label of labels) {
    const key = label.start + ":" + label.end;
    const span = spans.get(key);
    const { readings, senses, pairs } = acceptedLookups(label, dictionary, span);
    if (!readings.length && !senses.length) continue;
    if (readings.length) totals.reading.targets++;
    if (senses.length) totals.sense.targets++;
    if (pairs.length) totals.joint.targets++;
    const candidate = options[key];
    if (!candidate) continue;
    if (readings.length) totals.reading.clickable++;
    if (senses.length) totals.sense.clickable++;
    if (pairs.length) totals.joint.clickable++;
    const { trace, firstGlossSenseIds: ids } = candidate;
    const reading = candidate.reading ? normalizeLookupReading(candidate.reading, span) : undefined;
    if (readings.length) {
      if (reading) totals.reading.found++;
      if (readings.includes(reading)) totals.reading.correct++;
    }
    if (senses.length) {
      const verified = trace ?? (ids.length === 1 ? ids[0] : undefined);
      if (trace) totals.sense.traced++;
      if (senses.includes(trace)) totals.sense.traceCorrect++;
      if (verified) totals.sense.attributable++;
      if (senses.includes(verified)) totals.sense.correct++;
      if (ids.some(id => senses.includes(id))) totals.sense.compatibleFirstGloss++;
      if (pairs.some(pair => pair.senseId === verified && pair.reading === reading)) totals.joint.correct++;
    }
  }
}

export async function readLookupPartition(revisionDir, sensesDir, partition) {
  if (!["development", "validation"].includes(partition)) {
    throw new Error("Lookup scoring accepts development and validation only");
  }
  const manifest = await readJson(resolve(revisionDir, "manifest.json"));
  const frozen = manifest.partitions[partition];
  const bytes = await readFile(resolve(revisionDir, partition + ".json"));
  if (manifest.version !== 1 || sha(bytes) !== frozen.bytesSha256) throw new Error("Lookup partition changed");
  const source = await readJson(resolve(sensesDir, "manifest.json"));
  if (source.archiveSha256 !== manifest.dictionarySha256) throw new Error("Stage uses a different dictionary release");
  return { manifest, ...JSON.parse(bytes) };
}

export async function auditLookups(revisionDir, stageDir, partition) {
  const { manifest, cases, referenceReadings } = await readLookupPartition(revisionDir,
    resolve(stageDir, "assets/gloss/senses"), partition);
  const shows = new Map();
  for (const cue of cases) {
    if (!shows.has(cue.show)) shows.set(cue.show, []);
    shows.get(cue.show).push(cue);
  }
  const projections = [...shows].map(([show, cues]) => ({
    trackContext: manifest.singleTrackShows.includes(show) ? cues.map(cue => cue.row.text) : undefined,
    rows: cues.filter(cue => cue.lookups?.length).map(({ row: { text, ruby } }) => ({ text, ruby })),
  }));
  const worker = fileURLToPath(new URL("./lookup-benchmark-worker.mjs", import.meta.url));
  const results = isolatedLookupProjections(resolve(stageDir), worker, resolve(revisionDir, partition + ".json"),
    projections);
  if (!Array.isArray(results) || results.length !== projections.reduce((n, group) => n + group.rows.length, 0)) {
    throw new Error("Unexpected output from the isolated lookup parser");
  }
  const byShow = {}, total = counts();
  let cursor = 0;
  for (const [show, cues] of shows) {
    const part = counts();
    for (const cue of cues) scoreCue(cue, cue.lookups?.length ? results[cursor++] : {}, referenceReadings, part);
    byShow[show] = part;
    addTotals(total, part);
  }
  return { revision: manifest.revision, partition, total, byShow };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [revision, stage, partition] = process.argv.slice(2);
  if (!revision || !stage || !partition) {
    throw new Error("Usage: lookup-benchmark.mjs REVISION_DIR|--current STAGE development|validation");
  }
  const directory = revision === "--current" ? await activeRevision(".local/parser-research") : revision;
  console.log(JSON.stringify(await auditLookups(directory, stage, partition), null, 2));
}
