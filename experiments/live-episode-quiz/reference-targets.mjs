import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { createSenseLookup } from "./dictionary-senses.mjs";
import { acceptedLookups, activeRevision, readLookupPartition } from "./lookup-benchmark.mjs";
import { alignedRuby } from "./morphology.mjs";

const key = span => span.start + ":" + span.end;
const forms = span => [span.lemma, ...(span.aliases ?? [])];
const kana = /^[ぁ-ゖァ-ヶー]+$/u;

export async function optionalJSON(path) {
  try { return JSON.parse(await readFile(path, "utf8")); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

// Frozen rows have no episode timestamp. Only join an unambiguous occurrence in
// a single-track show, and only at identical boundaries with compatible lemmas.
export async function developmentLookups(root, senses, revision) {
  const pin = await optionalJSON(join(root, "current-lookup-benchmark.json"));
  if (!pin) return;
  if (pin.spanRevision !== revision) throw new Error("Development lookup revision mismatch");
  const directory = await activeRevision(root);
  const { manifest, cases, referenceReadings } = await readLookupPartition(directory, senses, "development");
  if (manifest.revision !== pin.revision) throw new Error("Development lookup revision changed");
  const byShow = new Map(manifest.singleTrackShows.map(show => [show, new Map()]));
  for (const cue of cases) {
    const index = byShow.get(cue.show);
    if (index) index.set(cue.row.text, index.has(cue.row.text) ? null : cue);
  }
  const candidates = createSenseLookup(async url => {
    const shard = await optionalJSON(join(senses, basename(url.pathname)));
    return { ok: Boolean(shard), json: () => shard };
  });
  return async (show, row, span) => {
    const index = byShow.get(show);
    if (!index) return { gap: "multiple tracks" };
    const cue = index.get(row.text);
    if (!cue) return { gap: cue === null ? "repeated lookup cue" : "missing lookup cue" };
    const label = cue.labels.find(item => key(item) === key(span));
    const lookup = cue.lookups?.find(item => key(item) === key(span));
    if (!label) return { gap: "different boundaries" };
    if (!lookup) return { gap: "unreviewed lookup" };
    if (!forms(label).some(name => forms(span).includes(name))) return { gap: "different lemma" };
    const { readings, senses: ids } = acceptedLookups(lookup, referenceReadings, label);
    const target = {};
    if (lookup.readingStatus === "agreed" && readings.length === 1) target.dictionaryReading = readings[0];
    if (lookup.senseStatus === "custom" && lookup.glosses?.length === 1) {
      target.glosses = lookup.glosses;
    } else if (["agreed", "adjudicated"].includes(lookup.senseStatus) && ids.length === 1) {
      // Productive する can be part of the reviewed lemma while the citation
      // belongs to its noun. Still require the exact reviewed sense ID.
      const names = [...forms(label), ...forms(span), ...readings];
      const nouns = names.filter(name => name.length > 2 && name.endsWith("する")).map(name => name.slice(0, -2));
      for (const name of new Set([...names, ...nouns])) {
        const match = (await candidates(name)).find(entry => entry.id === ids[0]);
        if (match) {
          target.senseId = match.id;
          target.glosses = match.glosses;
          break;
        }
      }
    }
    if (!target.glosses) target.gap = ids.length > 1 ? "ambiguous sense"
      : ids.length === 1 ? "unmapped sense" : lookup.senseStatus;
    else if (!target.dictionaryReading) target.gap = "ambiguous reading";
    return target;
  };
}

// A normalized dictionary reading cannot in general be spoken over an inflection.
// Only project unchanged headwords. Explicit surface readings are separate labels.
function pronunciation(span, target, row) {
  const { text, start, end, lemma } = span;
  const reading = target.surfaceReading ?? (text.normalize("NFKC") === lemma.normalize("NFKC")
    && /[\p{Script=Han}\d]/u.test(text.normalize("NFKC")) && target.dictionaryReading);
  if (!reading || !kana.test(reading)) return;
  const parts = alignedRuby(text, reading);
  const ruby = row.ruby?.some(item => item.start < end && start < item.end);
  if (ruby && !target.surfaceReading) return;
  if (!parts.some(part => part.reading) && /[\p{Script=Han}\p{Number}]/u.test(text)) {
    if (!target.surfaceReading) return;
    return [{ text, reading }];
  }
  return parts;
}

function correctionsFor(context, digest, cases) {
  const corrections = new Map();
  if (context === undefined) return corrections;
  if (context?.sourceDigest !== digest || !Array.isArray(context.targets)) throw new Error("Stale development context");
  for (const target of context.targets) {
    const cue = cases.find(item => item.row.id === target.cue);
    const span = cue?.labels.get(key(target));
    const { surfaceReading, dictionaryReading, type, form, meaning } = target;
    const fields = { surfaceReading, dictionaryReading, type, form, meaning };
    if (!span || span.text !== target.text || span.lemma !== target.lemma || corrections.has(span)
        || !Object.values(fields).some(Boolean)
        || Object.values(fields).some(v => v !== undefined && (typeof v !== "string" || !v.trim()))
        || [surfaceReading, dictionaryReading].some(v => v && !kana.test(v))
        || ((type || form) && !meaning)) throw new Error("Invalid development context at cue " + target.cue);
    corrections.set(span, Object.fromEntries(Object.entries(fields).filter(([, value]) => value)));
  }
  return corrections;
}

export async function enrichReferences({ rows, digest, cases, show, lookup, context }) {
  const corrections = correctionsFor(context, digest, cases);
  const seen = new Set(), repeats = new Set();
  for (const { text } of rows) {
    if (seen.has(text)) repeats.add(text);
    seen.add(text);
  }
  const gaps = [];
  for (const { row, labels } of cases) {
    for (const span of labels.values()) {
      const { gap, ...match } = repeats.has(row.text) ? { gap: "repeated source cue" }
        : await lookup?.(show, row, span) ?? { gap: "no lookup benchmark" };
      const local = corrections.get(span);
      if (gap) gaps.push({ cue: row.id, start: span.start, end: span.end, gap });
      if (!Object.keys(match).length && !local) continue;
      const target = { ...match, ...local };
      if (local?.dictionaryReading && local.dictionaryReading !== match.dictionaryReading) {
        delete target.senseId;
        delete target.glosses;
      }
      const parts = pronunciation(span, target, row);
      if (parts) target.parts = parts;
      if (local) target.localFields = Object.keys(local);
      span.reference = target;
    }
  }
  return gaps;
}
