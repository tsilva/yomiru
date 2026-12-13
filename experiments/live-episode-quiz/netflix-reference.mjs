// Only the unpacked development build loads this isolated-world script.
import wanakana from "./assets/vendor/wanakana.min.js";
import { shortGloss, tooltipMeanings } from "./tooltip-meanings.mjs";
import { conjugationMeaning } from "../../web/src/conjugation-english.mjs";

const key = ({ start, end }) => start + ":" + end;
const spelling = unit => unit.parts.map(piece => piece.text).join("");
const overlaps = (a, b) => a.start < b.end && b.start < a.end;
const contains = (a, b) => a.start <= b.start && b.end <= a.end;

export function referenceIndex(rows) {
  const index = new Map();
  for (const row of rows) {
    const id = key(row);
    if (!index.has(id)) index.set(id, new Map());
    const atTime = index.get(id);
    atTime.set(row.text, atTime.has(row.text) ? null : row.spans);
  }
  return (text, cues) => {
    if (!cues.length || cues.map(cue => cue.text).join("\n") !== text) return;
    const spans = [];
    let offset = 0;
    for (const cue of cues) {
      const labels = index.get(key(cue))?.get(cue.text);
      if (!labels) return;
      for (const span of labels) spans.push({ ...span, start: span.start + offset, end: span.end + offset });
      offset += cue.text.length + 1;
    }
    return spans;
  };
}

function readings(text, live) {
  let offset = 0;
  const ruby = [];
  const units = (live?.parts ?? []).flatMap(group => group.units).map(unit => {
    const start = offset;
    for (const piece of unit.parts) {
      const end = offset + piece.text.length;
      if (piece.reading) ruby.push({ start: offset, end });
      offset = end;
    }
    return { start, end: offset, unit };
  });
  const slice = (start, end) => {
    if (!units.length) return [{ parts: [{ text: text.slice(start, end) }] }];
    return units.filter(row => overlaps(row, { start, end })).map(row => {
      if (start <= row.start && row.end <= end) return row.unit;
      // Reuse a slice only when the aligned readings reproduce the live romaji.
      // A boundary inside a ruby or a sound shared across the cut is ambiguous.
      let pos = row.start;
      const parts = [];
      let before = "", after = "";
      for (const piece of row.unit.parts) {
        const stop = pos + piece.text.length;
        if (stop <= start) before += piece.reading ?? piece.text;
        else if (pos >= end) after += piece.reading ?? piece.text;
        if (pos < end && stop > start) {
          parts.push(start <= pos && stop <= end ? piece : { text: text.slice(Math.max(start, pos), Math.min(end, stop)) });
          if (start > pos) before += text.slice(pos, start);
          if (end < stop) after += text.slice(end, stop);
        }
        pos = stop;
      }
      if (row.unit.romaji) {
        const romanize = value => wanakana.toRomaji(value.normalize("NFKC"));
        const romaji = romanize(parts.map(piece => piece.reading ?? piece.text).join(""));
        if (romanize(before) + romaji + romanize(after) === row.unit.romaji) return { parts, romaji };
      }
      return { parts };
    });
  };
  return { slice, cutsRuby: n => ruby.some(r => r.start < n && n < r.end) };
}

function applyReference(group, reference) {
  if (!reference) return group;
  const { dictionaryReading, parts, surfaceReading, type, form, meaning, glosses } = reference;
  if (dictionaryReading) group.lookupReading = dictionaryReading;
  if (parts) {
    const romaji = wanakana.toRomaji(surfaceReading ?? dictionaryReading);
    // Keep an already correct pronunciation's finer ruby alignment and spacing.
    if (surfaceReading || group.units.map(unit => unit.romaji).join("") !== romaji) group.units = [{ parts, romaji }];
  }
  if (type) group.type = type;
  if (form) group.form = form;
  if (meaning || glosses?.length) {
    const inflect = gloss => conjugationMeaning(shortGloss(gloss), group.glossForm, group.glossConstructions);
    const formGloss = meaning ?? (group.glossForm && group.formation?.role !== "stem"
      ? glosses.map(inflect).find(Boolean) : undefined);
    group.reviewedHint = { glosses, formGloss };
    if (!meaning && glosses?.length) {
      Object.assign(group.reviewedHint, tooltipMeanings(glosses, [glosses], formGloss, inflect));
    }
  }
  return group;
}

export function reviewedLookups(text, live, spans) {
  const liveLookups = new Map();
  const liveStems = new Map();
  const remember = (start, end, lookup) => {
    liveLookups.set(key({ start, end }), lookup);
    const formation = lookup.formation;
    if (formation?.role === "whole" && formation.ending
        && formation.stem + formation.ending === text.slice(start, end)) {
      liveStems.set(key({ start, end: start + formation.stem.length }),
        { ...lookup, formation: { ...formation, role: "stem" } });
    }
  };
  let offset = 0;
  for (const group of live?.parts ?? []) {
    const start = offset;
    offset += group.units.map(spelling).join("").length;
    if (group.lemma) remember(start, offset, group);
  }
  for (const { start, end, lookup } of live?.phrases ?? []) remember(start, end, lookup);

  const { slice, cutsRuby } = readings(text, live);
  const words = [], upper = [], overlapsBelow = [];
  const ordered = [...spans].sort((a, b) => a.start - b.start || a.end - b.end);
  for (const span of ordered) {
    if (ordered.some(s => s !== span && contains(span, s))) upper.push(span);
    else if (cutsRuby(span.start) || cutsRuby(span.end) || words.some(w => overlaps(w, span))) overlapsBelow.push(span);
    else words.push(span);
  }
  const lookup = span => {
    const match = [liveLookups.get(key(span)), liveStems.get(key(span))].find(group => group?.lemma === span.lemma);
    const fields = span.gloss ? { type: "Grammar expression", reviewedGloss: span.gloss }
      : match ?? { type: span.category === "particle" ? "Particle" : "Lookup" };
    const group = { ...fields, lemma: span.lemma, units: slice(span.start, span.end) };
    return applyReference(group, span.reference);
  };
  const top = [], overlines = [];
  for (const span of upper) {
    const target = { start: span.start, end: span.end, lookup: lookup(span) };
    const crosses = cutsRuby(span.start) || cutsRuby(span.end)
      || top.some(p => overlaps(p, span)) || words.some(w => overlaps(w, span) && !contains(span, w));
    (crosses ? overlines : top).push(target);
  }
  const cuts = [...new Set([0, text.length, ...[...words, ...top].flatMap(s => [s.start, s.end])])].sort((a, b) => a - b);
  const plainGroups = new Map();
  const groups = cuts.slice(1).map((end, i) => {
    const start = cuts[i], span = words.find(s => start === s.start && end === s.end);
    if (span) return lookup(span);
    const group = { units: slice(start, end) };
    plainGroups.set(key({ start, end }), group);
    return group;
  });
  const covered = new Uint8Array(text.length);
  for (const { start, end } of [...words, ...overlapsBelow]) covered.fill(1, start, end);
  const underlines = overlapsBelow.map(span => ({ start: span.start, end: span.end, lookup: lookup(span) }));
  // Give uncovered parts of a phrase the same lookup as its solid overline.
  const phrasesByLength = [...top, ...overlines].sort((a, b) => (a.end - a.start) - (b.end - b.start));
  for (const phrase of phrasesByLength) {
    let start = phrase.start;
    while (start < phrase.end) {
      if (covered[start]) { start++; continue; }
      let end = start + 1;
      while (end < phrase.end && !covered[end]) end++;
      const group = plainGroups.get(key({ start, end }));
      // Reuse the primary underline when the gap already has its own text run.
      if (group) group.phraseLookup = phrase;
      else underlines.push({ start, end, lookupStart: phrase.start, lookup: phrase.lookup });
      covered.fill(1, start, end);
      start = end;
    }
  }
  return { parts: groups, phrases: top, overlaps: underlines, overlines };
}

export function referenceTools(rows = []) {
  if (!rows.length) return;
  const find = referenceIndex(rows);
  return ({ toolbar, make, button, redraw }) => {
    let enabled = false;
    const toggle = button("Ground truth", "live-quiz-switch", () => {
      enabled = !enabled;
      toggle.setAttribute("aria-checked", String(enabled));
      redraw();
    });
    toggle.setAttribute("role", "switch");
    toggle.setAttribute("aria-checked", "false");
    const track = make("span", "live-quiz-switch-track");
    track.setAttribute("aria-hidden", "true");
    toggle.append(track);
    toolbar.append(toggle);
    return {
      get enabled() { return enabled; },
      display(text, live, cues) {
        if (!enabled) return live;
        const spans = find(text, cues);
        return spans ? reviewedLookups(text, live, spans) : live;
      },
    };
  };
}

globalThis.yomiruReferenceTools = referenceTools;
