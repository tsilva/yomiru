import { wasIntroduced, wasMastered } from "./vocabulary-practice.mjs";

export function reviewedVocabularyProgress(words, progress) {
  const distinct = new Set();
  const introduced = new Set();
  const mastered = new Set();
  for (const [id, readingKey, meanings] of words) {
    distinct.add(id);
    const word = progress.get(id);
    if (!wasIntroduced(word)) continue;
    introduced.add(id);
    if (wasMastered(word) && word.readingKey === readingKey && meanings.includes(word.meaningKey)) mastered.add(id);
  }
  return { introduced: introduced.size, mastered: mastered.size, total: distinct.size };
}
