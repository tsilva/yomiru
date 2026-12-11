import { parseNetflixCaptions } from "./netflix-captions.mjs";
import { episodeNames } from "./cues.mjs";

const channel = "yomiru-netflix-caption-v2";

export function netflixTrackIO(watchId, dictionaryIO) {
  const pending = new Map();
  let names = [];
  function rememberNames(japanese, raw) {
    names = episodeNames(japanese.map(cue => cue.text), raw);
  }
  const listeners = new AbortController();
  let onAvailable, onJapaneseAvailable, pairedTracks, japaneseTrack;
  window.addEventListener("message", event => {
    const data = event.data;
    if (event.source !== window || event.origin !== location.origin || data?.channel !== channel || data.watchId !== watchId) return;
    if (data.type === "available") { onAvailable?.(); return; }
    if (data.type === "japanese-available") { onJapaneseAvailable?.(); return; }
    const request = pending.get(data.id);
    if (!request || data.type !== request.resultType) return;
    pending.delete(data.id);
    clearTimeout(request.timer);
    if (data.error) { request.reject(Object.assign(new Error(data.error), { code: data.code })); return; }
    request.resolve(data);
  }, { signal: listeners.signal });

  function send(message, resultType, timeout, timeoutMessage) {
    return new Promise((resolve, reject) => {
      const id = crypto.randomUUID();
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(timeoutMessage)); }, timeout);
      pending.set(id, { resolve, reject, timer, resultType });
      window.postMessage({ channel, watchId, id, ...message }, location.origin);
    });
  }

  const control = (action, time) => send({ type: "control", action, time }, "control-result", 4000, "Netflix playback controls did not respond");

  function tracks() {
    pairedTracks ??= (async () => {
      const { tracks } = await send({ type: "load" }, "tracks", 17000, "Netflix captions did not respond. Refresh the episode and retry.");
      const japanese = parseNetflixCaptions(tracks?.japanese);
      rememberNames(japanese, tracks.japanese);
      const english = parseNetflixCaptions(tracks?.english);
      if (!japanese.length || !english.length) throw new Error("Netflix supplied no usable timed text for one language");
      return { japanese, english, rawJapanese: tracks.japanese };
    })().catch(error => { pairedTracks = undefined; throw error; });
    return pairedTracks;
  }

  function loadJapanese() {
    japaneseTrack ??= (async () => {
      const { rawJapanese } = await send({ type: "load-japanese" }, "japanese-track", 17000, "Netflix Japanese captions did not respond.");
      const japanese = parseNetflixCaptions(rawJapanese);
      rememberNames(japanese, rawJapanese);
      if (!japanese.length) throw new Error("Netflix supplied no usable Japanese text captions");
      return { japanese, rawJapanese };
    })().catch(error => { japaneseTrack = undefined; throw error; });
    return japaneseTrack;
  }

  return {
    tracks,
    japaneseTrack: loadJapanese,
    subtitleTracks: () => tracks().catch(() => loadJapanese()),
    onTracksAvailable(callback) { onAvailable = callback; },
    onJapaneseAvailable(callback) { onJapaneseAvailable = callback; },
    playback: { seek: time => control("seek", time), play: () => control("play") },
    analyze: texts => dictionaryIO.analyze(texts, names.filter(name => texts.some(text => text.includes(name)))),
    hint: dictionaryIO.hint,
    close() {
      listeners.abort();
      onAvailable = undefined;
      onJapaneseAvailable = undefined;
      for (const { reject, timer } of pending.values()) { clearTimeout(timer); reject(new Error("Episode changed")); }
      pending.clear();
    },
  };
}
