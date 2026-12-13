import { additions } from "./study-forms.mjs";

export const activityChannel = "yomiru-netflix-activity";
export const quizSummaryId = "quiz-summary";
export const quizOutcomes = ["correct", "missed", "assistedCorrect", "assistedMissed"];
export const isStudyId = id => dictionaryId.test(id) || additions.has(id);

export function quizCounts(row) {
  return Object.fromEntries(quizOutcomes.map(key => [key,
    Number.isSafeInteger(row?.[key]) && row[key] > 0 ? row[key] : 0]));
}

const dictionaryId = /^ja-[a-f0-9]{16,64}$/u;
const text = (value, limit) => typeof value === "string" && value.length <= limit ? value.trim() : "";

export function readActivityTerm(value) {
  const word = text(value?.word, 512).normalize("NFKC");
  if (!word) return null;
  const reading = text(value.reading, 512).normalize("NFKC");
  const romaji = text(value.romaji, 512);
  const sense = text(value.sense, 96);
  const type = text(value.type, 96);
  const id = typeof value.dictionaryId === "string" && isStudyId(value.dictionaryId)
    ? value.dictionaryId : `netflix:${JSON.stringify([word, reading || (!sense && romaji) || "", sense || type])}`;
  return { id, word, reading, romaji, type };
}

export function readActivitySnapshot(rows) {
  const activity = new Map();
  if (!Array.isArray(rows)) return activity;
  for (const row of rows) {
    if (!text(row?.id, 4096) || !text(row.word, 512)) continue;
    const { id, word, exposures, peeks } = row;
    if (!Number.isSafeInteger(exposures) || exposures < 0 || !Number.isSafeInteger(peeks) || peeks < 0) continue;
    const quiz = quizCounts(row);
    if (!exposures && !peeks && !Object.values(quiz).some(Boolean)) continue;
    const senseId = text(row.study?.senseId, 32);
    const pos = text(row.study?.pos, 16);
    const meaning = text(row.study?.meaning, 512);
    const study = /^ja-[a-f0-9]{64}$/u.test(id) && /^\d+\.\d+$/u.test(senseId) && pos && meaning
      ? { senseId, pos, meaning } : undefined;
    activity.set(id, { id, word, exposures, peeks, ...quiz, study, dictionaryGloss: text(row.dictionaryGloss, 512),
      reading: text(row.reading, 512), romaji: text(row.romaji, 512),
      type: text(row.type, 96), meaning: text(row.meaning, 512) });
  }
  return activity;
}
