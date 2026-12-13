import { englishKey, hiraganaKey } from "./vocabulary-practice.mjs";

// Earlier episode decks keyed a word by its tokenizer lemma, reading and POS.
// Only the extension's unambiguous spelling index can connect that ID to JMdict.
export async function resolvePracticeIds(history, definitions, lookup, signal) {
  const links = new Map();
  const candidates = new Map();
  for (const [id, record] of history) {
    for (const old of record.legacyIds ?? []) links.set(old, id);
  }
  if (!lookup) return links;

  function consider(id, word, record) {
    if (!/^ja-[a-f0-9]{64}$/u.test(id) || links.has(id) || record?.legacyIds || !word?.word
      || typeof word.reading !== "string" || !word.reading || word.fromLookup || word.form || word.baseId) return;
    const reading = hiraganaKey(word.reading);
    const meaning = record?.meaningKey || word.meanings?.[0];
    if (typeof meaning !== "string" || !meaning || (record?.readingKey && record.readingKey !== reading)) return;
    if (!candidates.has(word.word)) candidates.set(word.word, []);
    candidates.get(word.word).push({ id, reading, meaning: englishKey(meaning) });
  }
  for (const [id, record] of history) consider(id, record.vocabulary, record);
  for (const [id, word] of definitions) if (!history.has(id)) consider(id, word);

  // Bound requests to the local extension even for a large imported deck.
  const queue = candidates.entries();
  async function resolveNext() {
    for (const [word, group] of queue) {
      if (signal.aborted) return;
      const rows = await lookup(word, signal);
      for (const { id, reading, meaning } of group) {
        const matches = rows.filter(row => row.word === word && row.reading === reading);
        if (matches.length !== 1) continue;
        const [match] = matches;
        const target = history.get(match.id);
        if (match.id === id || (target?.readingKey && target.readingKey !== reading)) continue;
        if (match.meanings.some(text => englishKey(text) === meaning)) links.set(id, match.id);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, candidates.size) }, resolveNext));
  // Links must point directly to a stable dictionary ID, never another alias.
  const indirect = [...links].filter(([, id]) => links.has(id));
  for (const [old] of indirect) links.delete(old);
  return links;
}

export function linkedProgress(id, current, previous) {
  // Keep the existing JMdict schedule. With only old records, carry forward
  // the latest one. Never pool successes or reset a missed review.
  const record = current ?? previous.reduce((a, b) => (a.lastSeenAt ?? a.updatedAt ?? 0)
    >= (b.lastSeenAt ?? b.updatedAt ?? 0) ? a : b);
  const legacyIds = [...new Set([...(record.legacyIds ?? []), ...previous.map(item => item.id)])];
  const word = record.vocabulary ?? previous.find(item => item.vocabulary)?.vocabulary;
  return { ...record, id, legacyIds, vocabulary: word && withSpellings({ ...word, id, root: id },
    ...previous.map(item => item.vocabulary?.word)) };
}

export function linkedStars(stars, links) {
  return new Map([...stars].map(([root, id]) => [links.get(root) ?? root, links.get(id) ?? id]));
}

export function withSpellings(entry, ...words) {
  const aliases = new Set([...(entry.aliases ?? []), ...words.filter(Boolean)]);
  aliases.delete(entry.word);
  return aliases.size ? { ...entry, aliases: [...aliases] } : entry;
}
