import { englishKey } from "../../web/src/vocabulary-practice.mjs";

const assets = new URL("../assets/gloss/mastery/", import.meta.url);
const key = (word, reading) => `${word.normalize("NFKC")}\n${reading}`;

export function createMasteryIdentityLookup(load = fetch) {
  const shards = new Map();
  const terms = new Map();
  return function identify(word, reading) {
    const identity = key(word, reading);
    if (!terms.has(identity)) {
      const code = word.codePointAt(0).toString(16);
      if (!shards.has(code)) {
        shards.set(code, load(new URL(`${code}.json`, assets))
          .then(response => response.ok ? response.json() : {}).catch(() => ({})));
      }
      terms.set(identity, shards.get(code).then(index => {
        const entry = Object.hasOwn(index, word) && index[word][reading];
        if (entry) return { id: entry[0], key: identity, meanings: entry[1].map(englishKey), glosses: entry[1] };
      }));
    }
    return terms.get(identity);
  };
}

export function createMasteryScores(rows = []) {
  const byId = new Map();
  const bySpelling = new Map();
  for (const [id, word, reading, meaning, score] of rows) {
    if (!Number.isFinite(score) || score < 0 || score > 100) continue;
    byId.set(id, score);
    if (!word || !reading || !meaning) continue;
    const identity = key(word, reading);
    let matches = bySpelling.get(identity);
    if (!matches) bySpelling.set(identity, matches = []);
    matches.push({ meaning, score });
  }
  const cached = new Map();
  return function score(term) {
    if (!term) return undefined;
    if (byId.has(term.id)) return byId.get(term.id);
    if (!cached.has(term.key)) {
      const compatible = bySpelling.get(term.key)?.filter(row => term.meanings.includes(row.meaning));
      cached.set(term.key, compatible?.length === 1 ? compatible[0].score : undefined);
    }
    return cached.get(term.key);
  };
}
