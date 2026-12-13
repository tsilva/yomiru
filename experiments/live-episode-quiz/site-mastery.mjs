import { masteryAt, wasIntroduced } from "../../web/src/vocabulary-practice.mjs";
import { practiceDatabaseName, practiceDatabaseVersion, readPracticeProgress } from "../../web/src/vocabulary-practice-storage.mjs";
import { activityChannel } from "../../web/lib/netflix-activity-protocol.mjs";

const storage = chrome.storage.local;
let pending, last;

async function syncMastery() {
  if (pending) return pending;
  pending = navigator.locks.request("yomiru-extension-mastery", async () => {
    const now = Date.now();
    const exists = (await indexedDB.databases()).some(db => db.name === practiceDatabaseName
      && db.version === practiceDatabaseVersion);
    const words = exists ? [...(await readPracticeProgress()).values()] : [];
    // Keep the five original fields readable by players still running the previous build.
    const rows = words.filter(wasIntroduced).map(word => [
      word.id, word.vocabulary?.word ?? "", word.readingKey ?? "", word.meaningKey ?? "",
      Math.round(masteryAt(word, now)), word.halfLife, word.updatedAt, word.verified === true,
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

window.addEventListener("message", event => {
  const { channel, type, id } = event.data ?? {};
  if (event.source !== window || event.origin !== location.origin || channel !== activityChannel
      || typeof id !== "string" || id.length > 64) return;
  if (type === "lookup") {
    const { word } = event.data;
    if (typeof word !== "string" || !word || word.length > 64) return;
    void chrome.runtime.sendMessage({ channel, type, word }).then(reply => {
      window.postMessage({ channel, type: "entries", id, rows: reply?.result ?? [] }, location.origin);
    }).catch(() => {});
    return;
  }
  if (type !== "request") return;
  void chrome.runtime.sendMessage({ channel, type: "read" }).then(reply => {
    if (reply?.result) window.postMessage({ channel, type: "snapshot", id, rows: reply.result, lookup: true }, location.origin);
  }).catch(() => { /* The website can still browse its shared dictionary. */ });
});
window.postMessage({ channel: activityChannel, type: "ready" }, location.origin);
