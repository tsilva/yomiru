import DictionaryWorker from "./dictionary-worker.mjs?worker&inline";

export function openDictionary() {
  let worker, sentEntries;
  let nextId = 0;
  const pending = new Map();

  function close() {
    worker?.terminate();
    worker = undefined;
    sentEntries = undefined;
    for (const finish of pending.values()) finish({ error: "The dictionary worker stopped." });
  }

  return {
    close,
    load(request, signal, personal) {
      signal.throwIfAborted();
      if (!worker) {
        worker = new DictionaryWorker();
        worker.onmessage = ({ data }) => pending.get(data.id)?.(data);
        worker.onerror = close;
      }
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        function cancel() { finish({ error: signal.reason }); }
        function finish({ result, error }) {
          pending.delete(id);
          signal.removeEventListener("abort", cancel);
          if (error) reject(error instanceof Error ? error : new Error(error));
          else resolve(result);
        }
        pending.set(id, finish);
        signal.addEventListener("abort", cancel, { once: true });
        worker.postMessage({ id, personal: personal === sentEntries ? undefined : personal, request });
        sentEntries = personal;
      });
    },
  };
}
