import { toRomaji } from "wanakana";
import { filterVocabulary, sortVocabularyByColumn, vocabularyCategory, vocabularyColumns, vocabularyPageSize } from "./vocabulary-study.mjs";
import { englishKey, hiraganaKey } from "./vocabulary-practice.mjs";
import { withSpellings } from "./practice-identities.mjs";
import { formLabels } from "../lib/study-forms.mjs";
import { verbGroupLabels } from "./conjugation-guides.mjs";

export const dictionaryVerbType = word => formLabels[word.form] ?? verbGroupLabels[word.verbGroup];
const verbTypeOrder = ["Godan", "Ichidan", "Irregular", "Classical"];
const compareVerbType = (a, b) => {
  const rank = label => verbTypeOrder.includes(label) ? verbTypeOrder.indexOf(label) : verbTypeOrder.length;
  return rank(a) - rank(b) || a.localeCompare(b);
};
export const verbTypeColumn = { label: "Verb type", value: dictionaryVerbType, compare: compareVerbType };

const japanese = vocabularyColumns.get("japanese");
const compareByJapanese = (a, b) => japanese.compare(japanese.value(a), japanese.value(b))
  || japanese.compare(a.word, b.word);
export const dictionaryFrequencyColumns = new Map([
  ["anime-frequency", { label: "Anime frequency", value: word => word.animeRank }],
  ["drama-frequency", { label: "Drama frequency", value: word => word.dramaRank }],
].map(([key, definition]) => [key, { ...definition, compare: (a, b) => a - b, compareTies: compareByJapanese }]));

function putExactMatchesFirst(words, query) {
  const exact = [], partial = [];
  const japanese = hiraganaKey(query.normalize("NFKC"));
  const english = englishKey(query);
  for (const word of words) {
    const spellings = [word.word, word.reading, ...(word.aliases ?? [])];
    const isExact = word.romaji === english
      || spellings.some(spelling => hiraganaKey(spelling.normalize("NFKC")) === japanese)
      || (word.searchMeanings?.length ? word.searchMeanings : word.meanings).some(meaning => englishKey(meaning) === english);
    (isExact ? exact : partial).push(word);
  }
  return exact.concat(partial);
}

const encoder = new TextEncoder();
async function dictionaryId(entry, reading) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(JSON.stringify(["jmdict", entry, reading]))));
  return "ja-" + Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}

export function readCatalog(packed) {
  const entries = [];
  const byReading = new Map();
  const ids = new WeakMap();
  for (const [entry, word, reading, romaji, meanings, parts, verbGroup, aliases, searchMeanings, animeRank, dramaRank] of packed) {
    const pos = parts.includes("動詞") ? "動詞" : parts[0];
    const row = { entry, word, reading, romaji, meanings, pos, parts, verbGroup, aliases: aliases.filter(alias => alias !== reading), searchMeanings,
      animeRank, dramaRank, forms: [], source: "JMdict", fromLookup: true };
    entries.push(row);
    if (!byReading.has(reading)) byReading.set(reading, []);
    byReading.get(reading).push(row);
  }

  function identify(row) {
    if (row.id) return Promise.resolve(row.id);
    if (!ids.has(row)) ids.set(row, dictionaryId(row.entry, row.reading));
    return ids.get(row);
  }

  return async function merge(personal) {
    const byId = new Map(personal.map(word => [word.id, word]));
    const overlays = new Map();
    const mergedIds = new Set();
    for (let offset = 0; offset < personal.length; offset += 64) {
      await Promise.all(personal.slice(offset, offset + 64).map(async saved => {
        if (!saved.id.startsWith("ja-") || !saved.reading) return;
        const candidates = byReading.get(hiraganaKey(saved.reading.normalize("NFKC"))) ?? [];
        // Check the reading's candidates against the same JMdict ID used by
        // Practice and the player. A homophone can never inherit this history.
        for (const row of candidates) {
          if (await identify(row) !== saved.id) continue;
          const word = withSpellings({ ...row, id: saved.id, forms: saved.forms, formReadings: saved.formReadings },
            saved.word, ...(saved.aliases ?? []));
          overlays.set(row, word);
          mergedIds.add(saved.id);
          byId.set(saved.id, { ...word, id: saved.id, root: saved.id });
          return;
        }
      }));
    }
    const browsable = entries.map(row => overlays.get(row) ?? row);
    for (const word of personal) if (!mergedIds.has(word.id)) browsable.push(word);

    let lastKey;
    let results;
    async function complete(word, category) {
      const id = await identify(word);
      const pos = word.parts?.find(part => vocabularyCategory(part) === category) ?? word.pos;
      return { ...word, id, root: word.root ?? id, pos, romaji: word.romaji || toRomaji(word.reading) };
    }
    return async ({ ids, query = "", category, offset = 0, sort = "japanese", direction = "ascending" }) => {
      if (ids) {
        const words = ids.filter(id => byId.has(id)).map(id => complete(byId.get(id), category));
        return { words: await Promise.all(words), nextOffset: null };
      }
      const key = JSON.stringify([query, category, sort, direction]);
      if (key !== lastKey) {
        const frequency = dictionaryFrequencyColumns.get(sort);
        results = sortVocabularyByColumn(filterVocabulary(browsable, query, category),
          { column: sort, direction }, sort === "subcategory" ? verbTypeColumn : frequency);
        if (query && !frequency) results = putExactMatchesFirst(results, query);
        lastKey = key;
      }
      const end = offset + vocabularyPageSize;
      return { words: await Promise.all(results.slice(offset, end).map(word => complete(word, category))),
        nextOffset: end < results.length ? end : null };
    };
  };
}
