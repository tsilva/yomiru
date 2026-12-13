import { activityChannel, readActivityTerm, quizCounts, quizOutcomes, quizSummaryId } from "./netflix-activity-protocol.mjs";
import { fromNetflix } from "./netflix-dictionary.mjs";
import { createStudyReview } from "./study-review.mjs";

const storeName = "terms";

function fromYomiru(sender, extensionId) {
  if (sender.id !== extensionId || sender.frameId !== 0 || !Number.isInteger(sender.tab?.id)) return false;
  try { return (sender.origin ?? new URL(sender.url).origin) === "https://yomiru.tsilva.eu"; }
  catch { return false; }
}

function openActivity(storage) {
  return new Promise((resolve, reject) => {
    const request = storage.open("yomiru-netflix-activity", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName, { keyPath: "id" });
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

export function mergeActivity(prior, delta) {
  const quiz = quizCounts(prior);
  if (delta.outcome) quiz[delta.outcome]++;
  const senseId = delta.senseId ?? prior?.senseId;
  return { ...delta.term, ...quiz, word: prior?.word || delta.term.word,
    reading: prior?.reading || delta.term.reading,
    romaji: prior?.romaji || delta.term.romaji,
    exposures: (prior?.exposures ?? 0) + delta.exposures,
    peeks: (prior?.peeks ?? 0) + delta.peeks,
    senseId,
    dictionaryGloss: delta.dictionaryGloss || prior?.dictionaryGloss,
    meaning: delta.meaning || prior?.meaning || delta.dictionaryGloss,
  };
}

async function transact(storage, updates) {
  const db = await openActivity(storage);
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, updates ? "readwrite" : "readonly");
      const store = tx.objectStore(storeName);
      let rows;
      if (!updates) {
        const request = store.getAll();
        request.onsuccess = () => { rows = request.result; };
      } else {
        for (const [id, delta] of updates) {
          const request = store.get(id);
          request.onsuccess = () => {
            const prior = request.result;
            store.put(mergeActivity(prior, delta));
          };
        }
      }
      tx.oncomplete = () => resolve(rows ?? true);
      tx.onabort = () => reject(tx.error ?? new Error("Couldn’t save Netflix activity"));
    });
  } finally { db.close(); }
}

export function activityUpdates(type, values, appearances = 1, meaning = "") {
  const quiz = quizOutcomes.includes(type);
  if ((!quiz && !["exposure", "peek", "meaning"].includes(type)) || !Array.isArray(values)
      || (!quiz && !values.length) || values.length > 512
      || !Number.isSafeInteger(appearances) || appearances < 1 || appearances > 4096) return null;
  const updates = new Map();
  // Count each phrase once even if parsing is pending or a word repeats in the question.
  if (quiz) updates.set(quizSummaryId, { term: { id: quizSummaryId }, exposures: 0, peeks: 0, outcome: type });
  for (const value of values) {
    const term = readActivityTerm(value);
    if (!term) continue;
    let update = updates.get(term.id);
    if (!update) {
      update = { term, exposures: 0, peeks: 0, meaning: "", dictionaryGloss: "" };
      updates.set(term.id, update);
    }
    if (type === "meaning" && /^\d+\.\d+$/u.test(value.senseId)) update.senseId = value.senseId;
    if (!update.dictionaryGloss && typeof value.meaning === "string") update.dictionaryGloss = value.meaning.trim().slice(0, 512);
    if (quiz) update.outcome = type;
    if (type === "exposure") update.exposures += appearances;
    if (type === "peek") update.peeks++;
    if (type === "meaning" && typeof meaning === "string") update.meaning = meaning.trim().slice(0, 512);
  }
  return updates;
}

export function netflixActivityListener(extensionId, storage = indexedDB, lookup) {
  const review = createStudyReview();
  return (message, sender, reply) => {
    if (message?.channel !== activityChannel) return;
    let task;
    if (message.type === "lookup" && lookup && fromYomiru(sender, extensionId)
        && typeof message.word === "string" && /^[\p{Script=Han}ぁ-ゖァ-ヺー々]{1,64}$/u.test(message.word)) {
      task = lookup(message.word);
    } else if (message.type === "read" && fromYomiru(sender, extensionId)) {
      task = transact(storage).then(review);
    } else if (fromNetflix(sender, extensionId)) {
      const updates = activityUpdates(message.type, message.terms, message.appearances, message.meaning);
      if (updates?.size) task = transact(storage, updates);
    }
    if (!task) return;
    void task.then(result => reply({ result }), () => reply({ error: "Netflix activity is unavailable." }));
    return true;
  };
}
