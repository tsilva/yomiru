import { verbGroupLabels } from "./conjugation-guides.mjs";
import { formLabels } from "../lib/study-forms.mjs";
import { hiraganaKey, englishKey } from "./vocabulary-practice.mjs";
import { filterVocabulary, sortVocabularyByColumn, vocabularyPageSize } from "./vocabulary-study.mjs";
import { rememberedVocabulary } from "./practice-history.mjs";

export const demoTitle = { id: "practice-demo", type: "movie", title: "At the station" };

// Original dialogue with aligned written, kana and romaji forms for the existing quiz.
const lines = [
  ["駅はまだ開いていますか。", "えきはまだあいていますか。", "Eki wa mada aite imasu ka?", "Is the station still open?",
    ["駅", "えき", "Eki", "station", "airport", "theater", "market"]],
  ["切符を一枚ください。", "きっぷをいちまいください。", "Kippu o ichimai kudasai.", "One ticket, please.",
    ["切符", "きっぷ", "Kippu", "ticket", "letter", "map", "receipt"]],
  ["荷物はここに置いてください。", "にもつはここにおいてください。", "Nimotsu wa koko ni oite kudasai.", "Please leave your luggage here.",
    ["荷物", "にもつ", "Nimotsu", "luggage", "wallet", "umbrella", "bicycle"]],
  ["電車は五分後に来ます。", "でんしゃはごふんごにきます。", "Densha wa gofun go ni kimasu.", "The train comes in five minutes.",
    ["電車", "でんしゃ", "Densha", "train", "boat", "taxi", "airplane"]],
  ["忘れ物はありませんか。", "わすれものはありませんか。", "Wasuremono wa arimasen ka?", "Did you forget anything?",
    ["忘れ物", "わすれもの", "Wasuremono", "forgotten item", "gift", "reservation", "souvenir"]],
  ["出口はあちらです。", "でぐちはあちらです。", "Deguchi wa achira desu.", "The exit is over there.",
    ["出口", "でぐち", "Deguchi", "exit", "platform", "stairs", "bridge"]],
];

const duration = lines.length * 5000;
const cards = [];
const words = [];
const phrases = lines.map(([japanese, kana, romaji, translation, [word, reading, latin, ...choices]], index) => {
  const id = `practice-demo:${word}`;
  const cue = `line-${index + 1}`;
  const time = index * 5000;
  const pos = "名詞";
  const [meaning] = choices;
  const meaningKey = englishKey(meaning);
  cards.push([id, reading, latin.toLowerCase(), meaning, hiraganaKey(reading), meaningKey, [meaningKey], 1, false, pos, null, word]);
  words.push({ id, root: id, word, reading, romaji: latin.toLowerCase(), meanings: [meaning], pos, count: 1, forms: [] });
  return {
    cue: `${demoTitle.id}:${cue}`, time, duration, japanese, kana, romaji, translation,
    japaneseTargets: [[0, word.length]],
    targets: [[id, 0, reading.length, 0, latin.length, choices, [0, word.length], "word-meaning"]],
  };
});

export const demoVocabulary = cards.map(([id, , , , reading, , meanings]) => [id, reading, meanings]);
const stops = phrases.map(({ time }, index) => [time, `line-${index + 1}`, null]);
const timeline = { duration, stops, cues: stops.map(([, cue]) => cue) };
const page = { cards, timeline, reviewedWords: demoVocabulary, total: cards.length, phrases, next: null };
const source = { id: demoTitle.id, title: demoTitle, cards };

export async function loadDemoDeck(mode, _request, signal) {
  signal.throwIfAborted();
  if (mode === "practice-page") return page;
  throw new Error("Sample Practice data is unavailable.");
}

export async function loadDemoReview(_mode, { targets }, signal) {
  signal.throwIfAborted();
  const requested = new Set(targets.map(({ id }) => id));
  return { sources: phrases.filter(({ targets: [[id]] }) => requested.has(id))
    .map(phrase => ({ ...source, phrases: [phrase] })) };
}

export function demoDictionary(history, study = new Map(), stars = new Map()) {
  const entries = new Map(study);
  // The full starter set covers all sample spellings. Keep legacy sample scores and stars accessible.
  for (const word of words) {
    if (!study.size || history.has(word.id) || stars.has(word.id)) entries.set(word.id, { ...word, sample: true });
  }
  for (const [id, record] of history) {
    if (entries.has(id)) continue;
    const word = rememberedVocabulary(id, record);
    if (word.word) entries.set(id, { ...word, root: word.root ?? id });
  }
  const dictionary = [...entries.values()];
  return async ({ ids, query = "", category, offset = 0, sort = "japanese", direction = "ascending" }, signal) => {
    signal.throwIfAborted();
    if (ids) return { words: ids.flatMap(id => entries.has(id) ? [entries.get(id)] : []), nextOffset: null };
    const definition = sort === "subcategory" ? { value: word => formLabels[word.form] ?? verbGroupLabels[word.verbGroup] } : undefined;
    const result = sortVocabularyByColumn(filterVocabulary(dictionary, query, category), { column: sort, direction }, definition);
    const end = offset + vocabularyPageSize;
    return { words: result.slice(offset, end), nextOffset: end < result.length ? end : null };
  };
}
