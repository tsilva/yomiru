import { chatLines, maxChatBytes, netflixChatStream } from "./netflix-chat-protocol.mjs";
import { fromNetflix } from "./netflix-dictionary.mjs";

export function netflixChatListener(extensionId, origin, fetcher = fetch) {
  return port => {
    if (port.name !== "yomiru-netflix-chat" || !fromNetflix(port.sender ?? {}, extensionId)) return;
    const disconnect = new AbortController();
    port.onDisconnect.addListener(() => disconnect.abort());

    async function handle({ watchId, value } = {}) {
      if (typeof watchId !== "string" || !/^\d{1,20}$/u.test(watchId)) throw new Error("Open chat from a Netflix title.");
      const body = JSON.stringify(value);
      if (!body || new TextEncoder().encode(body).length > maxChatBytes) throw new Error("This chat is full. Reload Netflix to start a new one.");
      const response = await fetcher(`${origin}/api/netflix-chat`, {
        method: "POST", redirect: "error", credentials: "omit", cache: "no-store",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.any([disconnect.signal, AbortSignal.timeout(29_000)]), body,
      });
      if (response.ok && response.headers.get("content-type")?.startsWith(netflixChatStream)) {
        for await (const line of chatLines(response.body)) {
          const event = JSON.parse(line);
          if (disconnect.signal.aborted) return;
          if (event.action || event.error) {
            port.postMessage(event);
            return;
          }
          if (typeof event.delta === "string") port.postMessage({ delta: event.delta });
        }
        throw new Error("The reply was interrupted. Try again.");
      }
      const action = await response.json().catch(() => null);
      if (!response.ok || !action) {
        throw new Error(action?.error ?? (response.status === 404
          ? "The Yomiru server hasn’t enabled extension chat yet."
          : "Yomiru couldn’t reply just now. Try again."));
      }
      if (!disconnect.signal.aborted) port.postMessage({ action });
    }

    port.onMessage.addListener(function request(message) {
      port.onMessage.removeListener(request);
      void handle(message).catch(error => {
        if (!disconnect.signal.aborted) port.postMessage({ error: error.name === "TimeoutError"
          ? "Yomiru took too long to reply. Try again."
          : error.message });
      });
    });
  };
}
