import { hiraganaKey } from "./vocabulary-practice.mjs";

const kanji = /^[\p{Script=Han}々〆〻]$/u;
const kana = /^[\p{Script=Hiragana}\p{Script=Katakana}ー]+$/u;
const ruby = /([\p{Script=Han}々]+)[(（]([\p{Script=Hiragana}\p{Script=Katakana}ー]+)[)）]/gu;
const normalize = text => hiraganaKey(text.normalize("NFKC"));

export function practiceReadingHints(japanese, annotated) {
  if (!annotated) return [];
  const compact = text => text.replace(/\s/gu, "").normalize("NFKC");
  const readings = [];
  let written = "";
  let previous = 0;
  for (const match of annotated.matchAll(ruby)) {
    written += annotated.slice(previous, match.index).replace(/[（(][^）)]*[）)]/gu, "");
    readings.push([compact(written).length, match[1], match[2]]);
    written += match[1];
    previous = match.index + match[0].length;
  }
  written += annotated.slice(previous).replace(/[（(][^）)]*[）)]/gu, "");
  if (compact(written) !== compact(japanese)) return [];
  const offsets = new Map();
  const source = Array.from(japanese);
  let compactOffset = 0;
  for (const [index, character] of source.entries()) {
    if (/\s/u.test(character)) continue;
    offsets.set(compactOffset, index);
    compactOffset += character.normalize("NFKC").length;
  }
  return readings.flatMap(([offset, base, reading]) => {
    const start = offsets.get(offset);
    const end = start + Array.from(base).length;
    return start !== undefined && source.slice(start, end).join("") === base ? [[start, end, reading]] : [];
  });
}

const ambiguous = Symbol("ambiguous");

function alignReading(written, reading, start, end, readingStart, readingEnd, annotations) {
  const parts = [];
  for (let at = start; at < end;) {
    const hint = annotations.get(at);
    const explicit = hint?.end <= end ? hint : null;
    const needsReading = kanji.test(written[at]);
    let stop = explicit?.end ?? at + 1;
    if (needsReading && !explicit) {
      while (stop < end && kanji.test(written[stop]) && !annotations.has(stop)) stop++;
    }
    parts.push({ start: at, end: stop, needsReading, explicit: explicit?.reading });
    at = stop;
  }
  const memo = new Map();
  function find(index, offset) {
    if (index === parts.length) return offset === readingEnd ? [] : null;
    const key = `${index}:${offset}`;
    if (memo.has(key)) return memo.get(key);
    const part = parts[index];
    const literal = written[part.start];
    const remaining = reading.slice(offset, readingEnd);
    let ends = [];
    if (part.explicit) {
      const size = Array.from(part.explicit).length;
      if (normalize(remaining.slice(0, size).join("")) === normalize(part.explicit)) ends = [offset + size];
    } else if (part.needsReading) {
      const length = remaining.findIndex(character => !kana.test(character));
      const available = length < 0 ? remaining.length : length;
      ends = Array.from({ length: available }, (_, i) => offset + i + 1);
    } else if (/\s/u.test(literal)) {
      ends = [/\s/u.test(remaining[0] ?? "") ? offset + 1 : offset];
    } else if (remaining.length && normalize(literal) === normalize(remaining[0])) {
      ends = [offset + 1];
    }
    let result = null;
    for (const next of ends) {
      const rest = find(index + 1, next);
      if (!rest) continue;
      if (result || rest === ambiguous) {
        result = ambiguous;
        break;
      }
      result = [{ ...part, readingStart: offset, readingEnd: next }, ...rest];
    }
    memo.set(key, result);
    return result;
  }
  const result = find(0, readingStart);
  return result === ambiguous ? null : result;
}

export function practiceFurigana(japanese, kanaLine, targets, japaneseTargets, readingHints = []) {
  const written = Array.from(japanese);
  const reading = Array.from(kanaLine);
  const anchors = [[0, 0], [written.length, reading.length]];
  for (const [index, [, start, end]] of targets.entries()) {
    const span = japaneseTargets?.[index];
    if (span) anchors.push([span[0], start], [span[1], end]);
  }
  anchors.sort(([a, x], [b, y]) => a - b || x - y);
  const hints = new Map(readingHints.map(([start, end, reading]) => [start, { end, reading }]));
  const furigana = [];
  const starts = new Map(), ends = new Map();
  function mark(writtenOffset, readingOffset) {
    starts.set(readingOffset, Math.max(starts.get(readingOffset) ?? 0, writtenOffset));
    ends.set(readingOffset, Math.min(ends.get(readingOffset) ?? written.length, writtenOffset));
  }
  for (let i = 1; i < anchors.length; i++) {
    const [start, readingStart] = anchors[i - 1];
    const [end, readingEnd] = anchors[i];
    if (start >= end || readingStart > readingEnd) continue;
    mark(start, readingStart);
    mark(end, readingEnd);
    const aligned = alignReading(written, reading, start, end, readingStart, readingEnd, hints)
      ?? (hints.size ? alignReading(written, reading, start, end, readingStart, readingEnd, new Map()) : null);
    for (const part of aligned ?? []) {
      mark(part.start, part.readingStart);
      mark(part.end, part.readingEnd);
      if (part.needsReading) furigana.push({ start: part.start, end: part.end,
        reading: reading.slice(part.readingStart, part.readingEnd).join("") });
    }
  }
  return {
    furigana,
    span: ([start, end]) => starts.get(start) < ends.get(end) ? [starts.get(start), ends.get(end)] : null,
  };
}
