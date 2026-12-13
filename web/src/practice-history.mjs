export function vocabularyFromPractice(card) {
  const { id, written, kana, romaji, meaning, partOfSpeech } = card;
  return { id, word: written || kana, reading: kana, romaji, meanings: [meaning], pos: partOfSpeech,
    count: 0, forms: [] };
}

export function rememberedVocabulary(id, record) {
  if (record.vocabulary) return record.vocabulary;
  const reading = record.readingKey || "";
  const meaning = record.reviewContext?.meaning ?? record.meaningKey;
  return { id, word: reading, reading, meanings: meaning ? [meaning] : [], count: 0, forms: [] };
}
