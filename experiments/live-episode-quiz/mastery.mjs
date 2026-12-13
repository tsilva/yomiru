import { englishKey, masteryAt } from "../../web/src/vocabulary-practice.mjs";

const assets = new URL("../assets/gloss/mastery/", import.meta.url);
const key = (word, reading) => `${word.normalize("NFKC")}\n${reading}`;

export function createMasteryIdentityLookup(load = fetch) {
  const shards = new Map();
  const terms = new Map();
  async function entries(word) {
    const code = word.codePointAt(0).toString(16);
    if (!shards.has(code)) {
      shards.set(code, load(new URL(`${code}.json`, assets))
        .then(response => response.ok ? response.json() : {}).catch(() => ({})));
    }
    const index = await shards.get(code);
    return Object.hasOwn(index, word) ? index[word] : {};
  }
  function identify(word, reading) {
    const identity = key(word, reading);
    if (!terms.has(identity)) {
      terms.set(identity, entries(word).then(index => {
        const entry = index[reading];
        if (entry) return { id: entry[0], key: identity, meanings: entry[1].map(englishKey), glosses: entry[1] };
      }));
    }
    return terms.get(identity);
  }
  identify.lookup = async word => Object.entries(await entries(word)).map(([reading, [id, meanings]]) =>
    ({ id, word, reading, meanings }));
  return identify;
}

export function createMasteryScores(rows = []) {
  const byId = new Map();
  const bySpelling = new Map();
  for (const [id, word, reading, meaning, score, halfLife, updatedAt, verified] of rows) {
    if (!Number.isFinite(score) || score < 0 || score > 100) continue;
    // Cache the recall record, not today's percentage. Old snapshots only have a score.
    const record = Number.isFinite(halfLife) && halfLife > 0 && Number.isFinite(updatedAt)
      ? { meaning, halfLife, updatedAt, verified: verified === true } : { meaning, score };
    byId.set(id, record);
    if (!word || !reading || !meaning) continue;
    const identity = key(word, reading);
    let matches = bySpelling.get(identity);
    if (!matches) bySpelling.set(identity, matches = []);
    matches.push(record);
  }
  const cached = new Map();
  return function score(term, now = Date.now()) {
    if (!term) return undefined;
    let record = byId.get(term.id);
    if (record === undefined) {
      if (!cached.has(term.key)) {
        const compatible = bySpelling.get(term.key)?.filter(row => term.meanings.includes(row.meaning));
        cached.set(term.key, compatible?.length === 1 ? compatible[0] : undefined);
      }
      record = cached.get(term.key);
    }
    return record?.halfLife ? Math.round(masteryAt(record, now)) : record?.score;
  };
}
