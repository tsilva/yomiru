import { useEffect, useState } from "react";
import { activityChannel, readActivitySnapshot, quizCounts, quizSummaryId } from "../lib/netflix-activity-protocol.mjs";

export function useNetflixActivity(enabled = true) {
  const [snapshot, setSnapshot] = useState({ activity: null, quiz: null });
  useEffect(() => {
    if (!enabled) return;
    let id;
    function request() {
      if (document.visibilityState === "hidden") return;
      id = crypto.randomUUID();
      window.postMessage({ channel: activityChannel, type: "request", id }, location.origin);
    }
    function receive(event) {
      if (event.source !== window || event.origin !== location.origin || event.data?.channel !== activityChannel) return;
      if (event.data.type === "ready") request();
      if (event.data.type === "snapshot" && event.data.id === id && Array.isArray(event.data.rows)) {
        setSnapshot({ activity: readActivitySnapshot(event.data.rows), lookup: event.data.lookup === true,
          quiz: quizCounts(event.data.rows.find(row => row?.id === quizSummaryId)) });
      }
    }
    window.addEventListener("message", receive);
    window.addEventListener("focus", request);
    document.addEventListener("visibilitychange", request);
    request();
    return () => {
      window.removeEventListener("message", receive);
      window.removeEventListener("focus", request);
      document.removeEventListener("visibilitychange", request);
    };
  }, [enabled]);
  return snapshot;
}

export function useDictionaryLookup(query, enabled) {
  const [results, setResults] = useState(null);
  useEffect(() => {
    if (!enabled || !/^[\p{Script=Han}ぁ-ゖァ-ヺー々]{1,64}$/u.test(query)) return;
    const id = crypto.randomUUID();
    function receive(event) {
      if (event.source !== window || event.origin !== location.origin || event.data?.channel !== activityChannel
          || event.data.id !== id || event.data.type !== "entries" || !Array.isArray(event.data.rows)) return;
      const entries = event.data.rows.filter(row => row?.word === query && /^ja-[a-f0-9]{64}$/u.test(row.id)
        && typeof row.reading === "string" && Array.isArray(row.meanings) && row.meanings.length
        && row.meanings.every(text => typeof text === "string"));
      setResults({ query, entries });
    }
    window.addEventListener("message", receive);
    window.postMessage({ channel: activityChannel, type: "lookup", id, word: query }, location.origin);
    return () => window.removeEventListener("message", receive);
  }, [query, enabled]);
  return enabled && results?.query === query ? results.entries : null;
}
