import { englishKey, hiraganaKey, practiceDisplayKana, shufflePracticeItems } from "./vocabulary-practice.mjs";

// The archived drill still reads the same saved stars as the catalogue.
export { loadDictionaryEntries } from "./dictionary-stars.mjs";

const minimumRoundSize = 22;

function dictionaryCard(word) {
  const [meaning] = word.meanings;
  const reading = word.reading.normalize("NFKC");
  if (!/^(?=.*[ぁ-ゖァ-ヺ])[ぁ-ゖゝゞァ-ヺヽヾー]+$/u.test(reading) || !meaning || meaning.length > 100) return null;
  const kana = practiceDisplayKana(reading, word.word);
  return { ...word, written: word.word, kana, readingKey: hiraganaKey(kana), meaning, meaningKey: englishKey(meaning),
    acceptable: new Set(word.meanings.map(englishKey)), partOfSpeech: word.pos?.split("/", 1)[0] };
}

function alternativesFor(card, pool) {
  const options = [card];
  const shuffled = shufflePracticeItems(pool);
  const ordered = [...shuffled.filter(other => other.partOfSpeech === card.partOfSpeech),
    ...shuffled.filter(other => other.partOfSpeech !== card.partOfSpeech)];
  for (const other of ordered) {
    if (options.length === 4) break;
    if (options.some(choice => choice.readingKey === other.readingKey
      || [...other.acceptable].some(meaning => choice.acceptable.has(meaning)))) continue;
    options.push(other);
  }
  return options;
}

export function buildWordDrill(starred, frequent, kanaFirst = Math.random() < .5) {
  const byFrequency = (left, right) => right.count - left.count;
  const roots = new Map();
  for (const word of [...starred].sort(byFrequency).concat([...frequent].sort(byFrequency))) {
    if (roots.has(word.root)) continue;
    const card = dictionaryCard(word);
    if (card) roots.set(word.root, card);
  }
  const pool = [...roots.values()];
  const size = Math.max(minimumRoundSize, new Set(starred.map(word => word.root)).size);
  const questions = [];
  for (const card of pool) {
    const options = alternativesFor(card, pool);
    if (options.length !== 4) continue;
    const toKana = (questions.length % 2 === 0) !== kanaFirst;
    questions.push({ card, toKana, choices: shufflePracticeItems(options) });
    if (questions.length === size) break;
  }
  return questions;
}
