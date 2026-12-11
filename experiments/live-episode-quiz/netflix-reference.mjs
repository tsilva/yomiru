// Only the unpacked development build loads this isolated-world script.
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
      // Do not guess the pronunciation of part of a reading unit.
      let pos = row.start;
      const parts = [];
      for (const piece of row.unit.parts) {
        const stop = pos + piece.text.length;
        if (pos < end && stop > start) {
          parts.push(start <= pos && stop <= end ? piece : { text: text.slice(Math.max(start, pos), Math.min(end, stop)) });
        }
        pos = stop;
      }
      return { parts };
    });
  };
  return { slice, cutsRuby: n => ruby.some(r => r.start < n && n < r.end) };
}

export function compareLookups(text, live, spans, useReference) {
  const actual = new Map(), expected = new Map(spans.map(s => [key(s), s]));
  let offset = 0;
  const parts = live?.parts.map(group => {
    const start = offset;
    offset += group.units.map(spelling).join("").length;
    if (group.lemma) actual.set(key({ start, end: offset }), group);
    return { group, id: key({ start, end: offset }) };
  });
  for (const phrase of live?.phrases ?? []) actual.set(key(phrase), phrase.lookup);
  const differences = new Set();
  for (const id of new Set([...actual.keys(), ...expected.keys()])) {
    const label = expected.get(id), term = actual.get(id);
    if (!label || !term || (term.lemma !== label.lemma && !label.aliases?.includes(term.lemma))) differences.add(id);
  }
  const describe = (group, id) => {
    const other = useReference ? actual.get(id) : expected.get(id);
    const differs = Boolean(live && differences.has(id));
    const source = useReference ? "Ground truth" : "Live parser";
    const alternate = useReference ? "Live parser" : "Ground truth";
    const detail = differs ? " · " + alternate + (other ? " → " + other.lemma : " has no matching span") : "";
    const label = expected.get(id);
    const role = label?.choice ? "alternative" : label?.priority;
    const credit = useReference && role ? " (" + role + ")" : "";
    return { ...group, differs, comparison: source + " → " + group.lemma + credit + detail };
  };
  if (!useReference) {
    return {
      parts: parts?.map(({ group, id }) => group.lemma ? describe(group, id) : group),
      phrases: live?.phrases?.map(p => ({ ...p, lookup: describe(p.lookup, key(p)) })),
      differences: differences.size,
    };
  }

  const { slice, cutsRuby } = readings(text, live);
  const words = [], upper = [], other = [];
  const ordered = [...spans].sort((a, b) => a.start - b.start || a.end - b.end);
  for (const span of ordered) {
    if (cutsRuby(span.start) || cutsRuby(span.end)) other.push(span);
    else if (ordered.some(s => s !== span && contains(span, s))) upper.push(span);
    else if (words.some(w => overlaps(w, span))) other.push(span);
    else words.push(span);
  }
  const lookup = span => {
    const match = actual.get(key(span));
    const fields = match?.lemma === span.lemma ? match : { type: span.category === "particle" ? "Particle" : "Lookup" };
    return describe({ ...fields, lemma: span.lemma, units: slice(span.start, span.end) }, key(span));
  };
  const top = [];
  for (const span of upper) {
    // Shared connectors and deeper nesting cannot be represented by a
    // single upper line. Keep each such lookup in a separate clickable row.
    if (top.some(p => overlaps(p, span)) || words.some(w => overlaps(w, span) && !contains(span, w))) other.push(span);
    else top.push({ start: span.start, end: span.end, lookup: lookup(span) });
  }
  const cuts = [...new Set([0, text.length, ...[...words, ...top].flatMap(s => [s.start, s.end])])].sort((a, b) => a - b);
  const groups = cuts.slice(1).map((end, i) => {
    const start = cuts[i], span = words.find(s => start === s.start && end === s.end);
    return span ? lookup(span) : { units: slice(start, end) };
  });
  return { parts: groups, phrases: top, other: other.map(lookup), differences: differences.size };
}

export function referenceTools(rows = []) {
  const find = referenceIndex(rows);
  return ({ toolbar, captions, make, button, redraw }) => {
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
    const note = make("div", "live-quiz-reference-note");
    note.textContent = rows.length ? "Live parser" : "No reviewed track";
    toggle.disabled = !rows.length;
    toolbar.append(note);
    if (!rows.length) return;
    const badge = make("div", "live-quiz-reference-source");
    badge.hidden = true;
    captions.append(badge);
    return {
      get enabled() { return enabled; },
      display(text, live, cues) {
        const spans = find(text, cues);
        badge.hidden = !text || (!enabled && !spans);
        if (!spans) {
          note.textContent = enabled && text ? "No matching cue" : enabled ? "Ground truth" : "Live parser";
          badge.textContent = "Live parser · No matching reference";
          return live;
        }
        const result = compareLookups(text, live, spans, enabled);
        const source = enabled ? "Ground truth" : "Live parser";
        note.textContent = source;
        const highlighted = [...(result.parts ?? []), ...(result.phrases ?? []).map(p => p.lookup), ...(result.other ?? [])]
          .some(group => group.differs);
        const info = !live ? "Waiting for parser" : !result.differences ? "Same lookups"
          : highlighted ? "Differences in amber" : (enabled ? "Live parser" : "Ground truth") + " has extra lookups";
        badge.textContent = source + " · " + info;
        return result;
      },
    };
  };
}

globalThis.yomiruReferenceTools = referenceTools;
