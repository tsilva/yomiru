import { createSpanMatcher } from "./matcher.mjs";

let ready;

self.addEventListener("message", async ({ data }) => {
  const { id, type, indexUrl, rankerUrl, cues } = data ?? {};
  try {
    if (type === "init") {
      if (ready) throw new Error("This worker already has a lexicon");
      if (typeof indexUrl !== "string") throw new TypeError("Expected a lexicon URL");
      if (rankerUrl !== undefined && typeof rankerUrl !== "string") throw new TypeError("Expected a ranker URL");
      ready = Promise.all([loadJson(indexUrl), rankerUrl ? loadJson(rankerUrl) : undefined])
        .then(([index, model]) => createSpanMatcher(index, model));
      try {
        await ready;
      } catch (error) {
        ready = undefined;
        throw error;
      }
      self.postMessage({ id, type: "ready" });
      return;
    }
    if (type !== "analyze" || !Array.isArray(cues) || cues.length < 1 || cues.length > 3) {
      throw new TypeError("Expected one to three subtitle cues");
    }
    if (!ready) throw new Error("Initialize the worker with a lexicon first");
    const analyze = await ready;
    const results = cues.map(analyze);
    self.postMessage({ id, type: "spans", results });
  } catch (error) {
    self.postMessage({ id, type: "error", message: error.message });
  }
});

async function loadJson(url) {
  const response = await fetch(new URL(url, import.meta.url));
  if (!response.ok) throw new Error(`Span matcher asset returned HTTP ${response.status}`);
  return response.json();
}
