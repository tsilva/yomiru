import { maxChatBytes, readTurn } from "./netflix-chat-protocol.mjs";
import { fromNetflix } from "./netflix-dictionary.mjs";

const storageKey = "yomiruNetflixChats";
const maxEpisodes = 24;
const maxSavedTurns = 24;

export function netflixChatListener(extensionId, storage, origin, fetcher = fetch) {
  let saves = Promise.resolve();

  async function load() {
    const stored = (await storage.get(storageKey))[storageKey];
    return stored && typeof stored === "object" ? stored : {};
  }

  async function handle({ watchId, type, value }) {
    if (type === "load") return (await load())[watchId]?.turns ?? [];
    if (type === "save") {
      const turn = readTurn(value?.turn);
      const id = value?.id;
      if (!turn || typeof id !== "string" || !/^[\da-f-]{36}$/u.test(id)) throw new Error("That turn could not be saved.");
      const save = saves.then(async () => {
        const episodes = await load();
        const turns = episodes[watchId]?.turns ?? [];
        if (turns.some(entry => entry.id === id)) return turns;
        const updated = [...turns.slice(1 - maxSavedTurns), { ...turn, id }];
        episodes[watchId] = { updatedAt: Date.now(), turns: updated };
        const retained = Object.entries(episodes).sort(([, a], [, b]) => b.updatedAt - a.updatedAt).slice(0, maxEpisodes);
        await storage.set({ [storageKey]: Object.fromEntries(retained) });
        return updated;
      });
      saves = save.catch(() => {});
      return save;
    }
    const body = JSON.stringify(value);
    if (!body || new TextEncoder().encode(body).length > maxChatBytes) throw new Error("Try a shorter question.");
    const response = await fetcher(`${origin}/api/netflix-chat`, {
      method: "POST", redirect: "error", credentials: "omit", cache: "no-store",
      headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(29_000), body,
    });
    const action = await response.json().catch(() => null);
    if (!response.ok || !action) {
      throw new Error(action?.error ?? (response.status === 404
        ? "The Yomiru server hasn’t enabled extension chat yet."
        : "Yomiru couldn’t reply just now. Try again."));
    }
    return action;
  }

  return (message, sender, reply) => {
    if (message?.channel !== "yomiru-netflix-chat" || !["load", "save", "step"].includes(message.type)
        || typeof message.watchId !== "string" || !/^\d{1,20}$/u.test(message.watchId)
        || !fromNetflix(sender, extensionId)) return;
    void handle(message).then(result => reply({ result }), error => reply({ error: error.message }));
    return true;
  };
}
