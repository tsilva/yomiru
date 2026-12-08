import { createLexicon } from "./lexicon.mjs";
import { createRanker } from "./ranker.mjs";

const japanese = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}々〆ー]/u;
const writtenWord = /[\p{Script=Han}\p{Script=Katakana}]/u;
const japaneseRuns = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{M}々〆ー]+(?:[ \u3000][\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{M}々〆ー]+)*/gu;
const katakanaRuns = /[\p{Script=Katakana}ー]+/gu;
const spacing = /[ \u3000]/u;
const maxSpanLength = 24;
const maxCueLength = 512;

// These patterns describe grammatical constructions, including spoken variants.
// The predicate or noun they attach to is free to be a separate vocabulary span.
const constructions = [
  ["obligation", /(?:なければ|なくては|なきゃ)(?:ならな(?:い|かった)|いけな(?:い|かった))/gu],
  ["situational-inability", /(?:わけ|訳)には(?:い|行)か(?:ない|なかった|なくて|ぬ)/gu],
  ["experiential", /(?:こと|事)が(?:あ(?:る|った|って|ります)|ない|なかった)/gu],
  ["attempt", /(?:て|で)(?:み(?:る|た|ます|たい)|見(?:る|た|ます|たい))/gu],
];
const predicateConstructions = [
  ["recent-event", /(?:ばかり|許り)(?:だ|です|だった|でした)?/gu, /[ただ]$/u],
  ["implausibility", /(?:わけ|訳)(?:が|は)?(?:な(?:い|かった)|無(?:い|かった))/gu, null],
  ["prohibition", /(?:は|ちゃ|じゃ)(?:だめ|ダメ|駄目|いけな(?:い|かった))(?:だ|です)?/gu, /[てで]$/u],
  ["conjecture", /(?:でしょう|だろう|でしょ|だろ)/gu, null],
  ["conditional", /なら(?:ば)?/gu, null],
];

function boundaryScore(start, end, boundaries) {
  return Number(boundaries.has(start)) + Number(boundaries.has(end));
}

function spanScore(match, length, boundaries) {
  if (match.kind === "function") return boundaries === 2 ? 2 : 0;
  const dictionaryEvidence = match.kind === "expression" ? 4 : match.verb ? 3 : 1;
  return dictionaryEvidence + (match.common ? 2 : 0) + boundaries * 2
    + (match.frequency ?? 0)
    + length * 3
    + (match.inflected ? 4 : 0) + (match.auxiliary ? 2 : 0)
    + 2 * Math.max(0, Math.min(5, length - 2))
    - (match.predicateEnding ? 8 : 0)
    - (length === 1 && boundaries < 2 ? 6 : 0);
}

function bestPath(edges, length) {
  const totals = new Float64Array(length + 1);
  const prefixes = new Float64Array(length + 1);
  const next = new Array(length);
  const weight = span => span.score - (span.kind === "function" ? 0 : 7);
  for (let start = length - 1; start >= 0; start--) {
    totals[start] = totals[start + 1];
    for (const span of edges[start] ?? []) {
      const score = weight(span) + totals[span.end];
      if (score > totals[start]) {
        totals[start] = score;
        next[start] = span;
      }
    }
  }
  const selected = [];
  for (let start = 0; start < length;) {
    const span = next[start];
    if (span) selected.push(span);
    start = span?.end ?? start + 1;
  }

  const alternatives = [];
  const picked = new Set(selected);
  for (let start = 0; start < length; start++) {
    prefixes[start + 1] = Math.max(prefixes[start + 1], prefixes[start]);
    let alternative;
    for (const span of edges[start] ?? []) {
      const score = prefixes[start] + weight(span);
      prefixes[span.end] = Math.max(prefixes[span.end], score);
      if (picked.has(span) || !["word", "expression"].includes(span.kind)) continue;
      // Measure how much choosing this span would cost the complete path.
      const gap = totals[0] - score - totals[span.end];
      if (gap <= 4 && (!alternative || gap < alternative.gap)) alternative = { ...span, gap };
    }
    if (alternative) alternatives.push(alternative);
  }
  return { selected, alternatives };
}

function grammarSpans(text, boundaries, selected, candidates, lookup) {
  const spans = [];
  for (const [pattern, expression] of constructions) {
    for (const match of text.matchAll(expression)) {
      const start = match.index;
      const end = start + match[0].length;
      if (!boundaries.has(end)) continue;
      // Attach endings to a preceding predicate, and avoid using the first
      // syllable of an unrelated word as an auxiliary across a boundary.
      if ((pattern === "attempt" || pattern === "obligation")
          && !selected.some(span => span.verb && span.start < start && start <= span.end)) continue;
      spans.push({ start, end, kind: "grammar", pattern, score: 11 });
    }
  }
  for (const [pattern, expression, requiredEnding] of predicateConstructions) {
    for (const match of text.matchAll(expression)) {
      const end = match.index + match[0].length;
      if (!boundaries.has(end)) continue;
      const contracted = pattern === "prohibition" && /^[ちじ]ゃ/u.test(match[0]);
      const predicates = candidates.filter(span => span.verb && span.end === match.index
        && (!requiredEnding || contracted || requiredEnding.test(text.slice(span.start, span.end))));
      if (contracted) {
        // Spoken ちゃ and じゃ attach to the same stem as て or で.
        const ending = match[0].startsWith("ちゃ") ? "て" : "で";
        for (const start of boundaries) {
          if (start >= match.index || match.index - start > 12) continue;
          const predicate = lookup(text.slice(start, match.index) + ending);
          if (predicate?.verb) predicates.push({ ...predicate, start, end: match.index, score: 12 });
        }
      }
      const predicate = predicates.reduce((best, span) => !best || span.score > best.score ? span : best, null);
      if (predicate) spans.push({ start: predicate.start, end, kind: "grammar", pattern, score: predicate.score });
    }
  }
  return spans;
}

/** Analyze raw cue text with a reusable index. Offsets are UTF-16 for DOM slicing. */
export function createSpanMatcher(index, model) {
  const { lookup, isCounter, isPrefix, isSuffix } = createLexicon(index);
  const segmenter = new Intl.Segmenter("ja", { granularity: "word" });
  const rank = model ? createRanker(model) : null;

  return function analyze(text, suppliedSegments) {
    if (typeof text !== "string") throw new TypeError("Expected Japanese cue text");
    if (text.length > maxCueLength) throw new RangeError(`Cue exceeds ${maxCueLength} UTF-16 units`);
    const boundaries = new Set([0, text.length]);
    const edges = new Array(text.length);
    const seen = new Set();
    const add = (start, end, match, score) => {
      (edges[start] ??= []).push({ start, end, ...match, score, boundaries: boundaryScore(start, end, boundaries) });
      seen.add(start * (text.length + 1) + end);
    };
    const has = (start, end) => seen.has(start * (text.length + 1) + end);
    const segments = Array.isArray(suppliedSegments) ? suppliedSegments : [...segmenter.segment(text)];
    for (const { index, segment } of segments) {
      boundaries.add(index);
      boundaries.add(index + segment.length);
    }
    for (const run of text.matchAll(japaneseRuns)) {
      const offsets = [run.index];
      for (const character of run[0]) offsets.push(offsets.at(-1) + character.length);
      for (let i = 0; i < offsets.length - 1; i++) {
        const start = offsets[i];
        for (let j = Math.min(offsets.length - 1, i + maxSpanLength); j > i; j--) {
          const end = offsets[j];
          const boundary = boundaryScore(start, end, boundaries);
          const surface = text.slice(start, end);
          if (spacing.test(surface[0]) || spacing.test(surface.at(-1))) continue;
          if (j === i + 1 && boundary < 2 && !writtenWord.test(surface)) continue;
          const match = lookup(surface);
          if (!match) continue;
          const score = spanScore(match, j - i, boundary) - (spacing.test(surface) ? 4 : 0);
          if (score > 0) add(start, end, match, score);
        }
      }
    }
    for (const match of text.matchAll(katakanaRuns)) {
      const word = match[0];
      const end = match.index + word.length;
      if (word.length >= 3 && !has(match.index, end)) {
        add(match.index, end, { kind: "unresolved", lemma: word }, 5 + word.length * 3);
      }
    }
    for (const [i, { index, segment, isWordLike }] of segments.entries()) {
      const end = index + segment.length;
      if (isWordLike && japanese.test(segment) && writtenWord.test(segment)
          && !has(index, end)) {
        add(index, end, { kind: "unresolved", lemma: segment }, 6 + segment.length * 2);
      }
      const right = segments[i + 1];
      if (!right?.isWordLike || !japanese.test(right.segment)) continue;
      const rightEnd = end + right.segment.length;
      if (has(index, rightEnd)) continue;
      if (/^\p{Nd}+$/u.test(segment) && isCounter(right.segment)) {
        add(index, rightEnd, { kind: "counter", lemma: right.segment }, 8 + (rightEnd - index) * 3);
        continue;
      }
      if ((isPrefix(segment) && writtenWord.test(right.segment))
          || (writtenWord.test(segment) && isSuffix(right.segment))) {
        add(index, rightEnd, { kind: "unresolved", lemma: text.slice(index, rightEnd) }, 6 + (rightEnd - index) * 3);
      }
    }
    const { selected, alternatives } = bestPath(edges, text.length);
    const lexical = edges.flat();
    const grammar = grammarSpans(text, boundaries, selected, lexical, lookup);
    const candidates = lexical.concat(grammar);
    return {
      selected, alternatives, grammar, candidates,
      ...(rank ? { practiceCandidates: rank(text, candidates, segments) } : {}),
    };
  };
}
