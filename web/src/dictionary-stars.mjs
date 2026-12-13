const starKey = "yomiru-dictionary-stars";
const definitionsKey = "yomiru-starred-definitions";
const entryBatchSize = 128;

export function readDictionaryStars() {
  try {
    const entries = JSON.parse(window.localStorage.getItem(starKey) ?? "[]");
    return new Map(entries.filter(entry => Array.isArray(entry) && entry.length === 2
      && entry.every(value => typeof value === "string")));
  } catch {
    return new Map();
  }
}

export function toggleDictionaryStar(word, links = new Map()) {
  const stars = readDictionaryStars();
  const roots = [...stars.keys()].filter(root => (links.get(root) ?? root) === word.root);
  if (roots.length || (word.source === "JMdict" && word.meanings)) {
    const definitions = readStarredDefinitions();
    if (roots.length) {
      for (const root of roots) definitions.delete(stars.get(root));
    } else definitions.set(word.id, word);
    window.localStorage.setItem(definitionsKey, JSON.stringify([...definitions]));
  }
  if (roots.length) {
    for (const root of roots) stars.delete(root);
  } else stars.set(word.root, word.id);
  window.localStorage.setItem(starKey, JSON.stringify([...stars]));
  return stars;
}

// Keep explicit dictionary selections available even without a running extension.
export function readStarredDefinitions() {
  try { return new Map(JSON.parse(window.localStorage.getItem(definitionsKey) ?? "[]")); }
  catch { return new Map(); }
}

export function onDictionaryStarsChange(onChange) {
  const update = event => {
    if (event.key === starKey || event.key === null) onChange(readDictionaryStars());
  };
  window.addEventListener("storage", update);
  return () => window.removeEventListener("storage", update);
}

export async function loadDictionaryEntries(ids, loadDictionary, signal) {
  const uniqueIds = [...new Set(ids)].sort();
  const words = [];
  for (let start = 0; start < uniqueIds.length; start += entryBatchSize) {
    const page = await loadDictionary({ ids: uniqueIds.slice(start, start + entryBatchSize) }, signal);
    words.push(...page.words);
  }
  return words;
}
