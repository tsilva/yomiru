(() => {
  "use strict";

  const channel = "yomiru-netflix-caption-v2";
  const nativeParse = JSON.parse;
  const nativeFetch = window.fetch.bind(window);
  const maximumBytes = 2 * 1024 * 1024;
  const languages = ["japanese", "english"];
  const textProfile = /^(?:webvtt|dfxp|ttml)(?:-|$)|^imsc[\d.]*(?:$|-text(?:-|$))/iu;
  const captionType = /(?:application\/(?:[a-z0-9.+-]*\+)?(?:xml|ttml)|text\/(?:vtt|xml)|dfxp)/iu;
  const captionXml = /<(?:(?:[\w-]+):)?tt(?:\s|>)/iu;
  const manifests = new Map();
  let current;

  function watchSession() {
    const watchId = /^\/watch\/(\d{1,20})\/?$/u.exec(location.pathname)?.[1];
    if (current?.watchId !== watchId) {
      current?.abort.abort();
      if (current?.trackTimer !== undefined) clearTimeout(current.trackTimer);
      current = watchId && { watchId, saved: new Map(), abort: new AbortController(), selected: new Set(), trackRetries: 0 };
    }
    return current;
  }

  function missingLanguage(session) {
    const offered = manifests.get(session.watchId);
    return languages.find(lang => !offered?.has(lang) && !session.saved.has(lang));
  }

  function notify(session) {
    if (!session) return;
    if (manifests.get(session.watchId)?.has("japanese") || session.saved.has("japanese")) {
      window.postMessage({ channel, watchId: session.watchId, type: "japanese-available" }, location.origin);
    }
    if (!missingLanguage(session)) {
      window.postMessage({ channel, watchId: session.watchId, type: "available" }, location.origin);
    }
  }

  globalThis.navigation?.addEventListener("currententrychange", watchSession);
  addEventListener("popstate", watchSession);

  function language(value) {
    const base = typeof value === "string" && value.toLowerCase().split(/[-_]/u)[0];
    if (base === "ja" || base === "jpn") return "japanese";
    if (base === "en" || base === "eng") return "english";
  }

  function allowedSource(value) {
    if (typeof value !== "string") return false;
    try {
      const { protocol, hostname, username, password, port } = new URL(value);
      return protocol === "https:" && !username && !password && !port && /\.(?:nflxvideo|nflxso)\.net$/u.test(hostname);
    } catch { return false; }
  }

  function mergeTracks(node) {
    const tracks = node.textTracks ?? node.timedtexttracks;
    const watchId = String(node.movieId ?? node.viewableId ?? "");
    if (!/^\d{1,20}$/u.test(watchId) || !Array.isArray(tracks)) return;
    const found = new Map();
    for (const track of tracks.slice(0, 256)) {
      if (!track || track.isNoneTrack || track.isForcedNarrative) continue;
      const lang = language(track.language) ?? language(track.bcp47);
      if (!lang) continue;
      const choices = found.get(lang) ?? [];
      for (const [profile, file] of Object.entries(track.downloadables ?? track.ttDownloadables ?? {})) {
        if (!textProfile.test(profile) || !file || file.isDrm === true) continue;
        const urls = [...(Array.isArray(file.urls) ? file.urls.map(item => item?.url ?? item) : []),
          ...Object.values(file.downloadUrls ?? {})];
        const url = urls.find(allowedSource);
        if (url && !choices.some(entry => entry.url === url)) {
          const regular = String(track.rawTrackType ?? track.trackType).toLowerCase() === "subtitles";
          choices.push({ url, score: Number(regular) * 2 + Number(/^webvtt/iu.test(profile)) });
        }
      }
      found.set(lang, choices);
    }
    const offered = manifests.get(watchId) ?? new Map();
    let updated = false;
    for (const [lang, choices] of found) {
      if (!choices.length) continue;
      const best = choices.sort((a, b) => b.score - a.score).slice(0, 3);
      const previous = offered.get(lang);
      if (best.length === previous?.length && best.every(({ url }, i) => url === previous[i].url)) continue;
      offered.set(lang, best);
      updated = true;
    }
    if (updated) {
      // Remember a few prefetched manifests by title. Fetch captions only for the active watch route.
      manifests.delete(watchId);
      manifests.set(watchId, offered);
      const session = watchSession();
      if (manifests.size > 6) {
        const oldest = [...manifests.keys()].find(id => id !== session?.watchId);
        manifests.delete(oldest);
      }
      if (session?.watchId === watchId) notify(session);
    }
  }

  function observe(manifest) {
    // The normal player has already parsed this object. Visit only bounded JSON data.
    const queue = [manifest];
    for (let cursor = 0; cursor < queue.length && cursor < 1600; cursor++) {
      const value = queue[cursor];
      if (!value || typeof value !== "object") continue;
      if (Array.isArray(value.textTracks) || Array.isArray(value.timedtexttracks)) mergeTracks(value);
      for (const child of Object.values(value)) {
        if (queue.length >= 1600) break;
        if (child && typeof child === "object") queue.push(child);
      }
    }
  }

  JSON.parse = function parse(value, reviver) {
    const parsed = nativeParse.apply(JSON, arguments);
    if (typeof value === "string" && /"(?:textTracks|timedtexttracks)"\s*:/u.test(value)) {
      try { observe(parsed); } catch { /* Leave Netflix parsing behavior intact. */ }
    }
    return parsed;
  };

  async function readCaption(response) {
    const supplied = Number(response.headers.get("content-length"));
    if (supplied > maximumBytes || !response.body) throw new Error("Subtitle payload exceeds the preview limit");
    const reader = response.body.getReader(), decoder = new TextDecoder("utf-8", { fatal: true });
    let length = 0, text = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return text + decoder.decode();
        length += value.byteLength;
        if (length > maximumBytes) throw new Error("Subtitle payload exceeds the preview limit");
        text += decoder.decode(value, { stream: true });
      }
    } finally { void reader.cancel().catch(() => {}); }
  }

  function observeCaption(session, text) {
    if (watchSession() !== session || session.saved.size === 2 || !captionXml.test(text) || /<!DOCTYPE/iu.test(text)) return;
    const header = /<(?:(?:[\w-]+):)?tt\b[^>]*\bxml:lang=["']([^"']+)["']/iu.exec(text);
    const lang = language(header?.[1]);
    if (lang && !session.saved.has(lang)) {
      session.saved.set(lang, text);
      notify(session);
    }
  }

  function players() {
    const app = window.netflix?.appContext;
    const playerApp = (app?.getState?.() ?? app?.state)?.playerApp;
    const api = playerApp?.getAPI?.()?.videoPlayer;
    return (api?.getAllPlayerSessionIds?.() ?? []).map(id => api.getVideoPlayerBySessionId(id)).filter(Boolean);
  }
  const playerId = player => String(player?.getMovieId?.() ?? player?.getVideoId?.() ?? "");
  const activePlayers = watchId => players().filter(player => playerId(player) === watchId);
  const trackKind = track => String(track.rawTrackType ?? track.trackType ?? "").toLowerCase();
  const japanese = track => (language(track?.bcp47) ?? language(track?.language)) === "japanese";
  const fullSubtitles = track => japanese(track) && !track.isNoneTrack && !track.isForcedNarrative
    && trackKind(track) !== "forcednarrative";

  const preferences = [
    { list: "getAudioTrackList", get: "getAudioTrack", set: "setAudioTrack", matches: japanese,
      preferred: track => !track.isAudioDescription && !["assistive", "description"].includes(trackKind(track)) },
    { list: "getTimedTextTrackList", get: "getTimedTextTrack", set: "setTimedTextTrack", matches: fullSubtitles,
      preferred: track => trackKind(track) === "subtitles" },
  ];

  function chooseTrack(session, player, { list, get, set, matches, preferred }) {
    if (session.selected.has(set)) return;
    try {
      const offered = (player[list]?.() ?? []).filter(matches);
      const track = offered.find(preferred) ?? offered[0];
      if (!track || typeof player[set] !== "function") return;
      const selected = player[get]?.();
      if (matches(selected) && (preferred(selected) || !preferred(track))) {
        session.selected.add(set);
        return;
      }
      session.selected.add(set);
      void Promise.resolve(player[set](track)).catch(() => session.selected.delete(set));
    } catch { session.selected.delete(set); }
  }

  function preferJapanese(session) {
    try {
      const matches = activePlayers(session.watchId);
      if (matches.length === 1) {
        for (const preference of preferences) chooseTrack(session, matches[0], preference);
      }
    } catch { /* The Netflix player may still be starting. */ }
    if (session.selected.size === preferences.length || session.trackTimer !== undefined || session.trackRetries >= 10) return;
    session.trackRetries++;
    session.trackTimer = setTimeout(() => {
      session.trackTimer = undefined;
      if (watchSession() === session) preferJapanese(session);
    }, 1000);
  }

  for (const type of ["loadedmetadata", "playing"]) {
    addEventListener(type, event => {
      if (event.target !== document.querySelector('[data-uia="player"] video')) return;
      const session = watchSession();
      if (session) preferJapanese(session);
    }, true);
  }

  function captionSession(url) {
    if (!allowedSource(url)) return;
    const session = watchSession();
    if (!session || session.ready || session.saved.size === 2) return;
    const offered = manifests.get(session.watchId);
    if (offered && [...offered.values()].some(choices => choices.some(choice => choice.url === url))) return session;
    // On route changes Netflix may still be fetching for the previous video.
    try {
      const currentPlayers = players();
      if (currentPlayers.length === 1 && playerId(currentPlayers[0]) === session.watchId) return session;
    } catch { /* Leave Netflix requests intact. */ }
  }

  // Keep the text of already requested captions as a fallback when a subtitle
  // profile is missing from the parsed manifest. Media requests pass through.
  window.fetch = function fetch(input) {
    const response = nativeFetch(...arguments);
    const session = captionSession(typeof input === "string" ? input : input?.url ?? input?.href);
    if (session) {
      void response.then(reply => {
        if (reply.ok && captionType.test(reply.headers.get("content-type") ?? "")) {
          return readCaption(reply.clone()).then(text => observeCaption(session, text));
        }
      }).catch(() => {});
    }
    return response;
  };

  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function openCaption(method, url) {
    const result = open.apply(this, arguments);
    const session = captionSession(typeof url === "string" ? url : url?.href);
    if (session) {
      this.addEventListener("load", () => {
        try {
          if (this.status === 200 && captionType.test(this.getResponseHeader("content-type") ?? "")
              && (!this.responseType || this.responseType === "text") && this.responseText.length <= maximumBytes) {
            observeCaption(session, this.responseText);
          }
        } catch { /* Preserve playback. */ }
      }, { once: true });
    }
    return result;
  };

  function unavailable(lang) {
    const error = new Error(`Netflix ${lang === "japanese" ? "Japanese" : "English"} text track unavailable. If it’s listed in Audio & Subtitles, select it there.`);
    if (lang === "japanese") error.code = "japanese-track-unavailable";
    return error;
  }

  async function loadLanguage(session, lang) {
    for (const { url } of manifests.get(session.watchId)?.get(lang) ?? []) {
      if (session.abort.signal.aborted) break;
      try {
        const signal = AbortSignal.any([session.abort.signal, AbortSignal.timeout(4500)]);
        const response = await nativeFetch(url, { credentials: "omit", redirect: "error", signal });
        if (!response.ok) continue;
        const text = await readCaption(response);
        if (/^\s*\uFEFF?WEBVTT/u.test(text) || (captionXml.test(text) && !/<!DOCTYPE/iu.test(text))) return text;
      } catch { /* Try the next existing text profile, if available. */ }
    }
    if (session.saved.has(lang)) return session.saved.get(lang);
    throw unavailable(lang);
  }

  function verifyActivePlayer(session) {
    let activeIds = [];
    try { activeIds = players().map(playerId).filter(Boolean); } catch { /* Caption metadata can arrive before playback controls are ready. */ }
    if (activeIds.length && !activeIds.includes(session.watchId)) throw new Error("Waiting for the current Netflix title to load…");
  }

  async function loadJapanese(session) {
    verifyActivePlayer(session);
    session.japanese ??= loadLanguage(session, "japanese").catch(error => {
      session.japanese = undefined;
      throw error;
    });
    return session.japanese;
  }

  async function loadTracks(session) {
    verifyActivePlayer(session);
    const missing = missingLanguage(session);
    if (missing) throw unavailable(missing);
    session.loading ??= Promise.allSettled([loadJapanese(session), loadLanguage(session, "english")]).then(([japanese, english]) => {
      if (japanese.status === "rejected") throw japanese.reason;
      if (english.status === "rejected") throw english.reason;
      session.ready = true;
      return { japanese: japanese.value, english: english.value };
    }).catch(error => { session.loading = undefined; throw error; });
    return session.loading;
  }

  async function controlPlayback(watchId, action, time) {
    const matches = activePlayers(watchId);
    if (matches.length !== 1) throw new Error("Netflix playback controls are unavailable");
    const [player] = matches;
    if (action === "play") {
      await player.play();
    } else {
      const video = document.querySelector('[data-uia="player"] video');
      if (!Number.isFinite(time) || time < 0 || !Number.isFinite(video?.duration) || time > video.duration) {
        throw new Error("Netflix cannot seek to that time");
      }
      await player.seek(Math.round(time * 1000));
    }
  }

  addEventListener("message", event => {
    const data = event.data;
    if (event.source !== window || event.origin !== location.origin || data?.channel !== channel
        || typeof data?.id !== "string" || data.id.length > 64) return;
    const session = watchSession();
    if (!session || data.watchId !== session.watchId) return;
    const reply = (type, result) => {
      if (watchSession() === session) window.postMessage({ channel, type, watchId: session.watchId, id: data.id, ...result }, location.origin);
    };
    if (data.type === "load") {
      preferJapanese(session);
      void loadTracks(session).then(tracks => reply("tracks", { tracks }),
        error => reply("tracks", { error: error.message, code: error.code }));
    } else if (data.type === "load-japanese") {
      void loadJapanese(session).then(rawJapanese => reply("japanese-track", { rawJapanese }),
        error => reply("japanese-track", { error: error.message }));
    } else if (data.type === "control" && session.ready && (data.action === "play" || data.action === "seek")) {
      void controlPlayback(session.watchId, data.action, data.time).then(() => reply("control-result", {}), () => {
        reply("control-result", { error: data.action === "seek" ? "Netflix couldn’t seek to the subtitle" : "Use Play to resume" });
      });
    }
  });
})();
