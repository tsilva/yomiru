const timing = /^(\d{1,2}:\d{2}:\d{2}[,.]\d{3}|\d{2}:\d{2}\.\d{3})\s+-->\s+(\d{1,2}:\d{2}:\d{2}[,.]\d{3}|\d{2}:\d{2}\.\d{3})(?:\s|$)/u;
const japanese = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu;
const scriptOnly = /^\s*[([（【].*[)\]）】]\s*$/u;
const wordPattern = /[\p{L}\p{N}]+(?:['’][\p{L}]+)?/gu;
const stopWords = new Set(["a", "an", "the", "to", "of", "i", "it", "you", "he", "she", "we", "they", "and", "is", "in", "was"]);
const fillerReplies = new Set(["ah", "oh", "uh", "um", "hmm", "huh", "yes", "yeah", "no", "ok", "okay"]);
const speaker = /^\s*[(（][\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー・]{1,14}[)）][\t ]*(?=\S)/gmu;

// Collect evidence from this track only. Keep the list local to its caller so
// concurrent tabs, seeks and service-worker restarts cannot mix up characters.
export function episodeNames(lines, raw = "") {
  const names = new Set(), titles = new Map();
  const add = name => {
    if (/^[ぁ-ゖァ-ヶー]{2,12}$/u.test(name) && !/^(.+)\1+$/u.test(name)) names.add(name);
  };
  // The parsed track may already have removed the speaker prefix.
  for (const match of raw.matchAll(/(?:^|>|\n)[ 　]*[（(]([ぁ-ゖァ-ヶー]{2,12})[）)]\s*(?=[^\s<])/gu)) add(match[1]);
  for (const text of lines) {
    for (const match of text.matchAll(/(?:^|\n)[- 　]*[（(]([ぁ-ゖァ-ヶー]{2,12})[）)]\s*(?=\S)/gu)) add(match[1]);
    for (const match of text.matchAll(/(?:名前|あだ名|呼び名|ニックネーム)[はが]?[ 　]*[「『“"]([ぁ-ゖァ-ヶー]{2,12})[」』”"]/gu)) add(match[1]);
    const intro = /(?:^|[\s、]|[\p{Script=Han}]+の)(?:([ぁ-ゖァ-ヶー]{2,8})の)?(?:名前|あだ名|呼び名)は[ 　]+([ぁ-ゖァ-ヶー]{2,12})[。！？!?]*$/u.exec(text);
    if (intro) { add(intro[2]); if (intro[1]) add(intro[1]); }
    for (const match of text.matchAll(/(?:^|[\s、。「])([ァ-ヶー]{2,10})(?:さん|ちゃん|くん|君|様)/gu)) {
      const name = match[1];
      titles.set(name, (titles.get(name) ?? 0) + 1);
      if (titles.get(name) >= 2) add(name);
    }
  }
  return [...names].sort((a, b) => b.length - a.length).slice(0, 256);
}

function seconds(stamp) {
  return stamp.replace(",", ".").split(":").reduce((clock, field) => clock * 60 + Number(field), 0);
}

export function cleanCue({ text, ruby = [] }, collapseSpaces = false) {
  const edits = [
    ...(collapseSpaces ? [[/[^\S\n]+/gu, " "]] : []),
    [speaker, ""],
    [/^\s+|\s+$/gu, ""],
  ];
  for (const [pattern, replacement] of edits) {
    const matches = [...text.matchAll(pattern)];
    if (!matches.length) continue;
    const remap = position => {
      let offset = 0;
      for (const match of matches) {
        if (position <= match.index) break;
        const end = match.index + match[0].length;
        if (position < end) return match.index + offset;
        offset += replacement.length - match[0].length;
      }
      return position + offset;
    };
    ruby = ruby.map(({ start, end, reading }) => ({ start: remap(start), end: remap(end), reading }))
      .filter(({ start, end }) => end > start);
    text = text.replace(pattern, replacement);
  }
  return { text, ...(ruby.length && { ruby }) };
}

function decodeCaptionText(text) {
  const entities = { amp: "&", lt: "<", gt: ">", nbsp: " ", lrm: "\u200e", rlm: "\u200f" };
  return text.replace(/&(amp|lt|gt|nbsp|lrm|rlm);/gu, (_, entity) => entities[entity]);
}

function webvttText(payload) {
  let text = "", reading, base;
  const ruby = [];
  function closeReading() {
    if (reading === undefined) return;
    if (base !== undefined && text.length > base && reading.trim()) {
      ruby.push({ start: base, end: text.length, reading: reading.trim() });
    }
    reading = undefined;
    if (base !== undefined) base = text.length;
  }
  for (const part of payload.split(/(<[^>\n]+>)/gu)) {
    if (/^<ruby(?:\.[\w-]+)*>$/u.test(part)) base = text.length;
    else if (/^<rt(?:\.[\w-]+)*>$/u.test(part)) { closeReading(); reading = ""; }
    else if (part === "</rt>") closeReading();
    else if (part === "</ruby>") { closeReading(); base = undefined; }
    else if (!part.startsWith("<") || !part.endsWith(">")) {
      if (reading !== undefined) reading += decodeCaptionText(part);
      else text += decodeCaptionText(part);
    }
  }
  closeReading();
  return cleanCue({ text, ruby });
}

export function parseCaptions(raw) {
  const cues = [];
  for (const block of raw.replace(/^\uFEFF/u, "").replace(/\r\n?/gu, "\n").split(/\n[\t ]*\n/u)) {
    const lines = block.trim().split("\n");
    const position = lines.findIndex(line => timing.test(line));
    if (position < 0 || position > 1 || /^(NOTE|STYLE|REGION)(?:\s|$)/u.test(lines[0])) continue;
    const [, from, to] = timing.exec(lines[position]);
    const [start, end] = [seconds(from), seconds(to)];
    const cue = webvttText(lines.slice(position + 1).join("\n").replace(/\{\\[^}]*\}/gu, ""));
    if (cue.text && start < end) cues.push({ start, end, ...cue });
  }
  return cues.sort((a, b) => a.start - b.start || a.end - b.end);
}

const overlap = (a, b) => Math.min(a.end, b.end) - Math.max(a.start, b.start);

function connects(a, b) {
  const shared = overlap(a, b);
  const shortest = Math.min(a.end - a.start, b.end - b.start);
  return shared >= Math.min(0.10, shortest / 2) && shared >= shortest * 0.55;
}

function interval(cues) {
  return { start: cues[0].start, end: Math.max(...cues.map(cue => cue.end)) };
}

function adjacent(cues) {
  return cues.every((cue, i) => !i || cue.start - cues[i - 1].end <= 0.6);
}

/** Pair connected intervals, retaining the original Japanese timing for playback. */
export function pairCaptions(japaneseCues, englishCues) {
  const japLinks = japaneseCues.map(() => []);
  const engLinks = englishCues.map(() => []);
  let first = 0;
  for (const [j, cue] of japaneseCues.entries()) {
    while (englishCues[first]?.end <= cue.start) first++;
    for (let e = first; englishCues[e]?.start < cue.end; e++) {
      if (!connects(cue, englishCues[e])) continue;
      japLinks[j].push(e);
      engLinks[e].push(j);
    }
  }
  const visited = new Set();
  const pairs = [];
  for (const [index, links] of japLinks.entries()) {
    if (!links.length || visited.has(index)) continue;
    const left = [index], right = new Set();
    visited.add(index);
    for (let cursor = 0; cursor < left.length; cursor++) {
      for (const i of japLinks[left[cursor]]) {
        if (right.has(i)) continue;
        right.add(i);
        for (const j of engLinks[i]) {
          if (visited.has(j)) continue;
          visited.add(j);
          left.push(j);
        }
      }
    }
    if (left.length > 3 || right.size > 3) continue;
    const ja = left.sort((a, b) => a - b).map(i => japaneseCues[i]);
    const en = [...right].sort((a, b) => a - b).map(i => englishCues[i]);
    const a = interval(ja), b = interval(en);
    if (a.end - a.start > 15 || !adjacent(ja) || !adjacent(en)
        || overlap(a, b) < 0.68 * Math.max(a.end - a.start, b.end - b.start)) continue;
    const jp = ja.map(cue => cue.text).join("\n");
    const english = en.map(cue => cue.text).join(" ").replace(/\s+/gu, " ");
    if ((jp.match(japanese) ?? []).length < 2 || scriptOnly.test(jp) || scriptOnly.test(english)) continue;
    pairs.push({ ...a, japanese: jp, english });
  }
  return pairs;
}

function describe(text) {
  const words = text.toLowerCase().match(wordPattern) ?? [];
  const key = words.join(" ");
  const type = /\?\s*["”']?$/u.test(text) ? "question"
    : /^(please|let[’']?s|don't|wait|stop|look|come|go|tell|give|listen|help)\b/iu.test(text) ? "request"
      : /!\s*["”']?$/u.test(text) ? "exclamation" : "statement";
  const content = new Set(words.filter(word => !stopWords.has(word)));
  const eligible = words.length >= 2 || (content.size === 1 && !fillerReplies.has(key));
  return { words, key, type, content, eligible };
}

function similar(a, b) {
  if (a.key === b.key) return true;
  let shared = 0;
  for (const word of a.content) if (b.content.has(word)) shared++;
  return shared >= 2 && shared / (a.content.size + b.content.size - shared) >= 0.58;
}

/** Build choices from this session's paired subtitles; all offsets are media seconds. */
export function buildQuestions(pairs) {
  const rows = pairs.map(pair => ({ ...pair, ...describe(pair.english) }));
  const questions = [];
  for (const [index, answer] of rows.entries()) {
    if (!answer.eligible || answer.words.length > 26 || answer.japanese.length > 300) continue;
    const ranked = [];
    for (const [otherIndex, option] of rows.entries()) {
      const gap = Math.abs(option.start - answer.start);
      const difference = Math.abs(option.words.length - answer.words.length);
      if (otherIndex === index || !option.eligible || gap < 6
          || difference > Math.max(2, answer.words.length * 0.45) || similar(answer, option)) continue;
      // Past choices are preferred. Future choices stay near the viewer's current scene.
      const future = option.start > answer.start;
      if (future && gap > 160) continue;
      const score = -difference * 1.5 + (future ? 0 : 4) + Math.max(0, 3 - gap / 40);
      ranked.push({ option, score, sameType: Number(option.type === answer.type) });
    }
    ranked.sort((a, b) => b.sameType - a.sameType || b.score - a.score);
    const choices = [];
    for (const { option } of ranked) {
      if (choices.some(old => similar(old, option))) continue;
      choices.push(option);
      if (choices.length === 3) break;
    }
    if (choices.length !== 3) continue;
    // A repeatable position for a session, varied by time and cue order.
    const correct = ((Math.round(answer.start * 1000) ^ Math.imul(index + 1, 2654435761)) >>> 5) & 3;
    const choicesText = choices.map(option => option.english);
    choicesText.splice(correct, 0, answer.english);
    questions.push({ start: answer.start, end: answer.end, japanese: answer.japanese,
      english: answer.english, choices: choicesText, correct });
  }
  return questions.sort((a, b) => a.end - b.end || a.start - b.start);
}

export function activeCaption(cues, time) {
  let low = 0, high = cues.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (cues[mid].start <= time) low = mid + 1;
    else high = mid;
  }
  // Caption tracks may briefly overlap. Keep all active dialogue in source order.
  const active = [];
  for (let index = low - 1; index >= 0 && cues[index].start >= time - 30; index--) {
    if (cues[index].end > time) active.push(cues[index]);
  }
  return active.reverse();
}

// Source annotations can constrain the reading of an exact written headword.
function headwordReading(cues, text, start, end) {
  if (cues.map(cue => cue.text).join("\n") !== text) return;
  let offset = 0;
  for (const cue of cues) {
    const right = offset + cue.text.length;
    if (start >= offset && end <= right) {
      let position = start - offset, reading = "", foundRuby = false;
      const stop = end - offset;
      const ruby = (cue.ruby ?? []).filter(mark => mark.start < stop && position < mark.end);
      for (const mark of ruby) {
        const gap = cue.text.slice(position, mark.start);
        if (mark.start < position || mark.end > stop || /[^\p{Script=Hiragana}\p{Script=Katakana}ー]/u.test(gap)) return;
        reading += gap + mark.reading;
        position = mark.end;
        foundRuby = true;
      }
      const tail = cue.text.slice(position, stop);
      if (foundRuby && !/[^\p{Script=Hiragana}\p{Script=Katakana}ー]/u.test(tail)) return reading + tail;
      return;
    }
    offset = right + 1;
  }
}

export function dictionaryHint(group, { text, start, cues = [], previousType } = {}) {
  const { lemma, type, glossContext, glossForm, glossConstructions, conjugationLemma, components,
    prohibitionVerb, formation, lookupReading, masteryReading } = group;
  const verb = type === "Verb" || type?.endsWith(" verb");
  let context;
  if (typeof text === "string" && Number.isInteger(start) && start >= 0 && text.length <= 512) {
    const surface = group.units.flatMap(unit => unit.parts).map(piece => piece.text).join("");
    const end = start + surface.length;
    if (surface && text.slice(start, end) === surface) {
      const reading = lemma === surface ? headwordReading(cues, text, start, end) : undefined;
      context = { before: text.slice(0, start), after: text.slice(end), surface, previousType,
        ...(reading && { sourceReading: reading }) };
    }
  }
  return {
    lemma, type, glossContext, glossForm: formation?.role === "stem" ? undefined : glossForm,
    glossConstructions, conjugationLemma, components, prohibitionVerb,
    ...((verb || lookupReading) && { reading: lookupReading ?? masteryReading }),
    ...(context && { context }),
  };
}
