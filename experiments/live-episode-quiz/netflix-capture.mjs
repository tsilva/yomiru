import { fromNetflix } from "./netflix-dictionary.mjs";

const databaseName = "yomiru-netflix-captures";
const storeName = "episodes";

function verifiedCapture(capture, watchId) {
  return capture?.version === 2 && capture.source?.provider === "netflix" && capture.source.watchId === watchId
    && typeof capture.rawJapanese === "string" && capture.rawJapanese.length > 0 && capture.rawJapanese.length <= 2 * 1024 * 1024
    && Array.isArray(capture.cues) && capture.cues.length > 0 && capture.cues.length <= 6000;
}

function openDatabase(storage) {
  return new Promise((resolve, reject) => {
    const request = storage.open(databaseName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName, { keyPath: "source.watchId" });
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

async function accessCapture(storage, watchId, capture) {
  const db = await openDatabase(storage);
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, capture ? "readwrite" : "readonly");
      const store = tx.objectStore(storeName);
      const request = capture ? store.add(capture) : store.getKey(watchId);
      let key;
      request.onsuccess = () => { key = request.result; };
      request.onerror = event => {
        // A concurrent tab saved the episode first. Keep its capture.
        if (capture && request.error.name === "ConstraintError") event.preventDefault();
      };
      tx.onabort = () => reject(tx.error ?? new Error("Subtitle capture transaction aborted"));
      tx.oncomplete = () => resolve(key);
    });
  } finally {
    db.close();
  }
}

export function netflixCaptureListener(extensionId, storage = indexedDB) {
  return (message, sender, reply) => {
    if (message?.channel !== "yomiru-netflix-capture" || !fromNetflix(sender, extensionId)
        || typeof message.watchId !== "string" || !/^\d{1,20}$/u.test(message.watchId)) return;
    const { type, watchId, capture } = message;
    let task;
    if (type === "status") task = accessCapture(storage, watchId).then(key => ({ needed: key === undefined }));
    else if (type === "save" && verifiedCapture(capture, watchId)) {
      task = accessCapture(storage, watchId, capture).then(() => ({ saved: true }));
    } else return;
    void task.then(reply, error => reply({ error: error.message }));
    return true;
  };
}
