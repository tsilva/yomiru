export const activityChannel = "yomiru-netflix-activity";

const dictionaryId = /^ja-[a-f0-9]{16,64}$/u;
const text = (value, limit) => typeof value === "string" && value.length <= limit ? value.trim() : "";

export function readActivityTerm(value) {
  const word = text(value?.word, 512).normalize("NFKC");
  if (!word) return null;
  const reading = text(value.reading, 512).normalize("NFKC");
  const romaji = text(value.romaji, 512);
  const sense = text(value.sense, 96);
  const type = text(value.type, 96);
  const id = typeof value.dictionaryId === "string" && dictionaryId.test(value.dictionaryId)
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
    if (!exposures && !peeks) continue;
    activity.set(id, { id, word, exposures, peeks, reading: text(row.reading, 512), romaji: text(row.romaji, 512),
      type: text(row.type, 96), meaning: text(row.meaning, 512) });
  }
  return activity;
}
