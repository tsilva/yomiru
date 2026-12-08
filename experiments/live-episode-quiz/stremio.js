(() => {
  const target = "tt4083422:1:1";
  const base = chrome.runtime.getURL("");
  const extensionOrigin = base.replace(/\/$/u, "");
  let attached, frame;

  function isEpisode() {
    try { return decodeURIComponent(location.hash).split("?")[0].replace(/\/$/u, "").endsWith(`/series/tt4083422/${target}`)
      && location.hash.startsWith("#/player/"); }
    catch { return false; }
  }

  function bridge(host) {
    const relay = document.createElement("iframe");
    relay.hidden = true;
    relay.src = chrome.runtime.getURL("quiz/bridge.html");
    relay.title = "Yomiru local subtitle bridge";
    const channel = new MessageChannel();
    const ready = new Promise((resolve, reject) => {
      relay.addEventListener("load", () => {
        relay.contentWindow.postMessage("yomiru-live-quiz-bridge", extensionOrigin, [channel.port2]);
        resolve();
      }, { once: true });
      relay.addEventListener("error", () => reject(new Error("Local subtitle bridge unavailable")), { once: true });
    });
    host.append(relay);
    const pending = new Map();
    let sequence = 0, closed = false;
    channel.port1.onmessage = ({ data: { id, result, error } }) => {
      const request = pending.get(id);
      if (!request) return;
      pending.delete(id);
      clearTimeout(request.timer);
      if (error) request.reject(new Error(error));
      else request.resolve(result);
    };
    async function send(type, value) {
      await ready;
      if (closed) throw new Error("Episode changed");
      return new Promise((resolve, reject) => {
        const id = ++sequence;
        const timer = setTimeout(() => { pending.delete(id); reject(new Error("Local subtitle request timed out")); }, 15000);
        pending.set(id, { resolve, reject, timer });
        channel.port1.postMessage({ id, type, value });
      });
    }
    return {
      tracks: () => send("tracks"), analyze: texts => send("analyze", texts), hint: lemma => send("hint", lemma),
      close() {
        closed = true;
        channel.port1.close();
        for (const { reject, timer } of pending.values()) { clearTimeout(timer); reject(new Error("Episode changed")); }
        pending.clear();
        relay.remove();
      },
    };
  }

  async function check() {
    const video = isEpisode() ? document.querySelector("video") : null;
    if (attached?.video === video) {
      attached?.quiz?.refreshLayout();
      return;
    }
    attached?.quiz?.close();
    attached = null;
    const host = video?.parentElement;
    if (!host) return;
    const session = { video };
    attached = session;
    const { mountEpisodeQuiz } = await import(chrome.runtime.getURL("quiz/player.mjs"));
    if (attached === session && isEpisode() && video.isConnected) {
      session.quiz = mountEpisodeQuiz({
        host, media: video, io: bridge(host), mode: "quiz",
        getScrubber: () => document.querySelector('[class*="control-bar-container-"] [class*="seek-bar-container-"]'),
      });
    }
  }

  function schedule() {
    if (frame !== undefined) return;
    frame = requestAnimationFrame(() => { frame = undefined; void check(); });
  }
  new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
  addEventListener("hashchange", schedule);
  schedule();
})();
