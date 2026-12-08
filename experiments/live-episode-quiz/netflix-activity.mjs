import { activityChannel, readActivityTerm } from "./netflix-activity-protocol.mjs";
import { fromNetflix } from "./netflix-dictionary.mjs";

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
            store.put({ ...delta.term, word: prior?.word || delta.term.word,
              reading: prior?.reading || delta.term.reading,
              romaji: prior?.romaji || delta.term.romaji,
              exposures: (prior?.exposures ?? 0) + delta.exposures,
              peeks: (prior?.peeks ?? 0) + delta.peeks,
              meaning: delta.meaning || prior?.meaning || delta.dictionaryGloss,
            });
          };
        }
      }
      tx.oncomplete = () => resolve(rows ?? true);
      tx.onabort = () => reject(tx.error ?? new Error("Couldn’t save Netflix activity"));
    });
  } finally { db.close(); }
}

export function activityUpdates(type, values, appearances = 1, meaning = "") {
  if (!["exposure", "peek", "meaning"].includes(type) || !Array.isArray(values) || !values.length || values.length > 512
      || !Number.isSafeInteger(appearances) || appearances < 1 || appearances > 4096) return null;
  const updates = new Map();
  for (const value of values) {
    const term = readActivityTerm(value);
    if (!term) continue;
    let update = updates.get(term.id);
    if (!update) {
      update = { term, exposures: 0, peeks: 0, meaning: "", dictionaryGloss: "" };
      updates.set(term.id, update);
    }
    if (!update.dictionaryGloss && typeof value.meaning === "string") update.dictionaryGloss = value.meaning.trim().slice(0, 512);
    if (type === "exposure") update.exposures += appearances;
    if (type === "peek") update.peeks++;
    if (type === "meaning" && typeof meaning === "string") update.meaning = meaning.trim().slice(0, 512);
  }
  return updates;
}

export function netflixActivityListener(extensionId, storage = indexedDB) {
  return (message, sender, reply) => {
    if (message?.channel !== activityChannel) return;
    let task;
    if (message.type === "read" && fromYomiru(sender, extensionId)) {
      task = transact(storage);
    } else if (fromNetflix(sender, extensionId)) {
      const updates = activityUpdates(message.type, message.terms, message.appearances, message.meaning);
      if (updates?.size) task = transact(storage, updates);
    }
    if (!task) return;
    void task.then(result => reply({ result }), () => reply({ error: "Netflix activity is unavailable." }));
    return true;
  };
}
