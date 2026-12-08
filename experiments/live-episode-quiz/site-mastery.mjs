import { masteryAt, wasIntroduced } from "../../web/src/vocabulary-practice.mjs";
import { practiceDatabaseName, practiceDatabaseVersion, readPracticeProgress } from "../../web/src/vocabulary-practice-storage.mjs";

const storage = chrome.storage.local;
let pending, last;

async function syncMastery() {
  if (pending) return pending;
  pending = navigator.locks.request("yomiru-extension-mastery", async () => {
    const now = Date.now();
    const exists = (await indexedDB.databases()).some(db => db.name === practiceDatabaseName
      && db.version === practiceDatabaseVersion);
    const words = exists ? [...(await readPracticeProgress()).values()] : [];
    const rows = words.filter(wasIntroduced).map(word => [
      word.id, word.vocabulary?.word ?? "", word.readingKey ?? "", word.meaningKey ?? "",
      Math.round(masteryAt(word, now)),
    ]).filter(row => Number.isFinite(row[4]));
    const signature = JSON.stringify(rows);
    if (signature !== last) {
      await storage.set({ yomiruMastery: rows });
      last = signature;
    }
  }).catch(() => {
    // Keep the last snapshot if browser storage is temporarily unavailable.
  }).finally(() => { pending = undefined; });
  return pending;
}

void syncMastery();
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") void syncMastery();
});
window.addEventListener("blur", syncMastery);
