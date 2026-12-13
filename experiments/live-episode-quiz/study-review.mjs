import { createSenseLookup } from "./dictionary-senses.mjs";

// A tokenizer category must agree with the dictionary *sense*. A valid ID alone
// can also identify an unrelated noun spelled like a verb stem or a sound.
const categories = new Map([
  ["Noun", ["名詞", /^n(?:-adv|-t)?$/u]], ["Pronoun", ["代名詞", /^pn$/u]],
  ["Compound", ["名詞", /^n$/u]], ["Number and counter", ["名詞", /^(?:n|num)$/u]],
  ["Adverb", ["副詞", /^adv(?:-to)?$/u]], ["Adnominal", ["連体詞", /^adj-pn$/u]],
  ["I-adjective", ["形容詞", /^adj-i/u]], ["Na-adjective", ["形状詞", /^adj-na$/u]],
  ["Conjunction", ["接続詞", /^conj$/u]], ["Interjection", ["感動詞", /^int$/u]],
  ["Expression", ["表現", /^exp$/u]], ["Grammar expression", ["表現", /^exp$/u]],
  ["Verb phrase", ["表現", /^exp$/u]], ["Godan verb", ["動詞", /^v5/u]],
  ["Ichidan verb", ["動詞", /^v1/u]], ["Suru verb", ["動詞", /^vs/u]],
  ["Irregular verb", ["動詞", /^v[ks]/u]], ["Verb", ["動詞", /^v[15ks]/u]],
]);

async function matchesEntry(id, entry, reading) {
  const key = new TextEncoder().encode(JSON.stringify(["jmdict", Number(entry), reading]));
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", key));
  return id === "ja-" + Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("");
}

async function review(row, lookup) {
  const { id, word, reading, type, senseId } = row;
  const category = categories.get(type);
  if (!category || !reading || !/^ja-[a-f0-9]{64}$/u.test(id) ||
      !/^[\p{Script=Han}ぁ-ゖァ-ヺー々0-9]+$/u.test(word) || !/[\p{Script=Han}ぁ-ゖァ-ヺ]/u.test(word)) return;
  // Short kana nouns often come from sighs, names and partial words. No
  // dialogue is retained to disambiguate them. Exact search stays available.
  const [pos, tag] = category;
  if (pos === "名詞" && /^[ぁ-ゖァ-ヺー]{1,2}$/u.test(word)) return;
  const options = (await lookup(word)).filter(s => s.reading === reading &&
    s.pos.some(t => tag.test(t)) && (!senseId || s.id === senseId));
  const entries = new Set(options.map(s => s.id.split(".")[0]));
  for (const entry of entries) {
    if (!await matchesEntry(id, entry, reading)) continue;
    const matches = options.filter(s => s.id.startsWith(entry + "."));
    if (matches.length !== 1) return;
    const [sense] = matches;
    return { pos, senseId: sense.id, meaning: sense.glosses[0] };
  }
}

// Recheck legacy activity without rewriting counters or retaining subtitles.
// Group shard reads and bound concurrency on large profiles.
export function createStudyReview(lookup = createSenseLookup()) {
  const cache = new Map();
  return async rows => {
    const terms = rows.filter(row => typeof row.word === "string" && row.id?.startsWith("ja-")).sort((a, b) =>
      a.word.codePointAt(0) - b.word.codePointAt(0));
    for (let i = 0; i < terms.length; i += 16) {
      await Promise.all(terms.slice(i, i + 16).map(async row => {
        const key = JSON.stringify([row.id, row.word, row.reading, row.type, row.senseId]);
        if (!cache.has(key)) {
          if (cache.size >= 10000) cache.delete(cache.keys().next().value);
          cache.set(key, await review(row, lookup));
        }
        row.study = cache.get(key);
      }));
    }
    return rows;
  };
}
