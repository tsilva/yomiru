import { toRomaji } from "wanakana";
import { formLabels, studyExpressions, studyForms } from "../lib/study-forms.mjs";
import { verbGroupLabels } from "./conjugation-guides.mjs";
import { filterVocabulary, sortVocabularyByColumn, vocabularyPageSize } from "./vocabulary-study.mjs";
import { rememberedVocabulary } from "./practice-history.mjs";
import { withSpellings } from "./practice-identities.mjs";
import { englishKey, hiraganaKey } from "./vocabulary-practice.mjs";

// JMdict entry numbers and dictionary readings use the extension's identity scheme.
// These common headwords also make Practice usable before the first Netflix session.
const verbs = [
  [1358280, "食べる", "たべる", "to eat", "ichidan"],
  [1169870, "飲む", "のむ", "to drink"],
  [1578850, "行く", "いく", "to go"],
  [1259290, "見る", "みる", "to see", "ichidan"],
  [1456360, "読む", "よむ", "to read"],
  [1343950, "書く", "かく", "to write"],
  [1591110, "聞く", "きく", "to hear"],
  [1221270, "帰る", "かえる", "to go home"],
  [1562350, "話す", "はなす", "to speak"],
  [1305990, "使う", "つかう", "to use"],
  [1410590, "待つ", "まつ", "to wait"],
  [1606560, "分かる", "わかる", "to understand"],
  [1198180, "会う", "あう", "to meet"],
  [1338240, "出る", "でる", "to leave", "ichidan"],
  [1473740, "買う", "かう", "to buy"],
  [1360010, "寝る", "ねる", "to sleep", "ichidan"],
  [1519210, "忘れる", "わすれる", "to forget", "ichidan"],
  [1236900, "教える", "おしえる", "to teach", "ichidan"],
  [1451150, "働く", "はたらく", "to work"],
  [1514320, "歩く", "あるく", "to walk"],
];
const nouns = [
  [1175140, "駅", "えき", "train station"], [1443530, "電車", "でんしゃ", "train"],
  [1385170, "切符", "きっぷ", "ticket"], [1195430, "荷物", "にもつ", "luggage"],
  [1519230, "忘れ物", "わすれもの", "forgotten item"], [1338850, "出口", "でぐち", "exit"],
  [1371260, "水", "みず", "water"], [1302680, "山", "やま", "mountain"],
  [1522150, "本", "ほん", "book"], [1584660, "明日", "あした", "tomorrow"],
  [1579260, "昨日", "きのう", "yesterday"], [1540170, "友達", "ともだち", "friend"],
  [1206730, "学校", "がっこう", "school"], [1531710, "名前", "なまえ", "name"],
  [1538130, "約束", "やくそく", "promise"], [1315920, "時間", "じかん", "time"],
  [1171900, "雨", "あめ", "rain"], [1194500, "花", "はな", "flower"],
  [1258330, "犬", "いぬ", "dog"], [1467640, "猫", "ねこ", "cat"],
  [1323080, "車", "くるま", "car"], [1245290, "空", "そら", "sky"],
  [1579110, "今日", "きょう", "today"], [1387990, "先生", "せんせい", "teacher"],
  [1307850, "子供", "こども", "child"], [1499320, "部屋", "へや", "room"],
  [1578010, "魚", "さかな", "fish"], [1001820, "お金", "おかね", "money"],
  [1428280, "朝", "あさ", "morning"], [1536350, "夜", "よる", "night"],
];
const expressions = [
  [1591990, "気を付ける", "きをつける", "to be careful"],
  [1305420, "仕方がない", "しかたがない", "it can’t be helped"],
  [1586820, "ありがとう", "ありがとう", "thank you"],
  [1612820, "おはよう", "おはよう", "good morning"],
  [1270680, "ごめんなさい", "ごめんなさい", "I’m sorry"],
  [1410800, "いただきます", "いただきます", "thanks for the meal (before eating)"],
  [1002970, "かもしれない", "かもしれない", "might"],
  [1632350, "なければならない", "なければならない", "must do"],
];

async function jmdictWord([entry, word, reading, meaning, group], pos) {
  const key = new TextEncoder().encode(JSON.stringify(["jmdict", entry, reading]));
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", key));
  const id = "ja-" + Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("");
  return { id, word, reading, meaning, pos, source: "JMdict", entry,
    verbGroup: pos === "動詞" ? group ?? "godan" : undefined };
}

let shared;
export function studyDictionary() {
  shared ??= Promise.all([
    ...verbs.map(row => jmdictWord(row, "動詞")), ...nouns.map(row => jmdictWord(row, "名詞")),
    ...expressions.map(row => jmdictWord(row, "表現")),
  ]).then(roots => {
    const byWord = new Map(roots.map(item => [item.word, item]));
    return [...roots,
      ...studyExpressions.map(item => ({ ...item, source: "Yomiru", pos: "表現" })),
      ...studyForms.map(item => ({ ...item, source: "Yomiru", pos: "活用",
        baseId: byWord.get(item.base).id, verbGroup: byWord.get(item.base).verbGroup })),
    ];
  });
  return shared;
}

const parts = new Map([["Noun", "名詞"], ["Pronoun", "代名詞"], ["Adverb", "副詞"],
  ["I-adjective", "形容詞"], ["Na-adjective", "形状詞"], ["Grammar expression", "表現"]]);

export function studyEntries(dictionary, activity, stars = new Map(), definitions = new Map(),
  history = new Map(), links = new Map()) {
  const entries = new Map();
  function add(item) {
    const { id, word, reading, meaning, meanings = [meaning] } = item;
    if (entries.has(id) || !word || !reading || !meanings[0]) return;
    entries.set(id, { ...item, root: id, forms: [], meanings, romaji: item.romaji || toRomaji(reading) });
  }
  for (const item of dictionary) add(item);
  for (const term of activity?.values() ?? []) {
    if (!term.id.startsWith("ja-") || term.type === "Proper name") continue;
    const pos = /verb$/iu.test(term.type) ? "動詞" : parts.get(term.type);
    add({ id: term.id, word: term.word, reading: term.reading, meaning: term.dictionaryGloss || term.meaning.split(" · ")[0],
      source: "JMdict", pos });
  }
  for (const [id, record] of history) {
    if (!id.startsWith("ja-") || (record.legacyIds?.length && activity?.has(id))) continue;
    add({ ...rememberedVocabulary(id, record), source: "JMdict" });
  }
  for (const [key, word] of definitions) {
    const id = links.get(key) ?? key;
    if (!stars.has(id)) continue;
    if (!entries.has(id)) entries.set(id, { ...word, id, root: id });
    entries.set(id, withSpellings(entries.get(id), word.word));
  }
  // A verified spelling link does not establish a contextual meaning.
  // Show the saved word even if the Netflix exposure isn't practice-ready.
  for (const [id, record] of history) {
    if (record.legacyIds?.length && record.vocabulary && !entries.has(id)) {
      entries.set(id, { ...record.vocabulary, id, root: id, source: undefined });
    }
  }
  for (const [id, entry] of entries) {
    const saved = history.get(id)?.vocabulary;
    entries.set(id, withSpellings(entry, activity?.get(id)?.word, saved?.word, ...(saved?.aliases ?? [])));
  }
  return entries;
}

export function verbFamilies(entries) {
  const families = new Map();
  for (const word of entries?.values() ?? []) {
    if (!word.baseId || !entries.has(word.baseId)) continue;
    if (!families.has(word.baseId)) families.set(word.baseId, [entries.get(word.baseId)]);
    families.get(word.baseId).push(word);
  }
  return families;
}

export function studyCard(entry, previous) {
  const { id, word, reading, romaji, meanings, pos, form, baseId } = entry;
  const readingKey = hiraganaKey(reading);
  const meaning = meanings[0];
  const acceptable = new Set(meanings.map(englishKey));
  // An older deck may have used a different gloss for the same dictionary reading.
  if (previous?.readingKey === readingKey && previous.meaningKey) acceptable.add(previous.meaningKey);
  return { id, written: word, kana: reading, readingKey, romaji, meaning, meaningKey: englishKey(meaning),
    acceptable, partOfSpeech: pos, form, baseId };
}

export function dictionaryLoader(history, study = new Map(), stars = new Map()) {
  const entries = new Map(study);
  // Older stars and scores may only identify a starter noun by its spelling.
  for (const [, word, reading, meaning] of nouns) {
    const id = `practice-demo:${word}`;
    if (history.get(id)?.vocabulary || (!history.has(id) && !stars.has(id))) continue;
    entries.set(id, { id, root: id, word, reading, romaji: toRomaji(reading), pos: "名詞",
      meanings: [history.get(id)?.meaningKey || meaning], forms: [] });
  }
  for (const [id, record] of history) {
    if (entries.has(id)) continue;
    const word = rememberedVocabulary(id, record);
    if (word.word) entries.set(id, { ...word, root: word.root ?? id });
  }
  const dictionary = [...entries.values()];
  const load = async ({ ids, query = "", category, offset = 0, sort = "japanese", direction = "ascending" }, signal) => {
    signal.throwIfAborted();
    if (ids) return { words: ids.flatMap(id => entries.has(id) ? [entries.get(id)] : []), nextOffset: null };
    const definition = sort === "subcategory" ? { value: word => formLabels[word.form] ?? verbGroupLabels[word.verbGroup] } : undefined;
    const result = sortVocabularyByColumn(filterVocabulary(dictionary, query, category), { column: sort, direction }, definition);
    const end = offset + vocabularyPageSize;
    return { words: result.slice(offset, end), nextOffset: end < result.length ? end : null };
  };
  load.entries = dictionary;
  return load;
}
