import { useEffect, useState } from "react";
import { activityChannel, readActivitySnapshot, quizCounts, quizSummaryId } from "../lib/netflix-activity-protocol.mjs";

// The extension announces itself at document_idle. If the page missed that
// announcement, even an empty response to our own request confirms the bridge.
export function listenForNetflix(browser, onReady, onSnapshot) {
  const { document, location } = browser;
  let id;
  function request() {
    if (document.hidden || !browser.crypto?.randomUUID) return;
    id = browser.crypto.randomUUID();
    browser.postMessage({ channel: activityChannel, type: "request", id }, location.origin);
  }
  function receive(event) {
    if (event.source !== browser || event.origin !== location.origin || event.data?.channel !== activityChannel) return;
    const message = event.data;
    if (message.type === "ready") {
      onReady();
      if (onSnapshot) request();
    } else if (message.type === "snapshot" && id && message.id === id && Array.isArray(message.rows)) {
      onReady();
      onSnapshot?.({ activity: readActivitySnapshot(message.rows), lookup: message.lookup === true,
        quiz: quizCounts(message.rows.find(row => row?.id === quizSummaryId)) });
    }
  }
  browser.addEventListener("message", receive);
  browser.addEventListener("focus", request);
  document.addEventListener("visibilitychange", request);
  if (onSnapshot) request();
  const fallback = !onSnapshot && browser.setTimeout(request, 200);
  return () => {
    if (fallback) browser.clearTimeout(fallback);
    browser.removeEventListener("message", receive);
    browser.removeEventListener("focus", request);
    document.removeEventListener("visibilitychange", request);
  };
}

export function useNetflixActivity(enabled = true) {
  const [connected, setConnected] = useState(false);
  const [snapshot, setSnapshot] = useState({ activity: null, quiz: null });
  useEffect(() => {
    if (connected && !enabled) return;
    return listenForNetflix(window, () => setConnected(true), enabled ? setSnapshot : null);
  }, [enabled, connected]);
  return { connected, ...snapshot };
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
