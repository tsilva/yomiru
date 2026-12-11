import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { constants, createContext, runInContext } from "node:vm";
import { parseNetflixCaptions, ttmlSeconds } from "./netflix-captions.mjs";
import { netflixDictionaryListener } from "./netflix-dictionary.mjs";
import { netflixCaptureListener } from "./netflix-capture.mjs";

const source = await readFile(new URL("./netflix-source.js", import.meta.url), "utf8");
const localTools = await readFile(new URL("./netflix-local.js", import.meta.url), "utf8");
const entrypoint = await readFile(new URL("./netflix.js", import.meta.url), "utf8");
const cdn = "https://example.oca.nflxvideo.net/";
const subtitle = "WEBVTT\n\n00:01.100 --> 00:02.500\nBring it here.\n";
const firstTitle = "70123456";
const secondTitle = "80987654";
const track = (language, url, profile = "webvtt-lssdh-ios8") => ({ language, ttDownloadables: { [profile]: { urls: [{ url }] } } });
const pair = (movieId, path) => ({ movieId, textTracks: [track("ja", cdn + path + "/ja"), track("en", cdn + path + "/en")] });

function fixture({ request = () => Promise.resolve(new Response(subtitle)) } = {}) {
  const requests = [], handlers = new Map(), replies = [], controls = [];
  const location = { pathname: `/watch/${firstTitle}`, origin: "https://www.netflix.com" };
  const navigation = new EventTarget();
  const makePlayer = id => ({ getMovieId: () => id, seek: ms => controls.push([id, "seek", ms]), play: () => controls.push([id, "play"]) });
  let players = [makePlayer(firstTitle), makePlayer(secondTitle)];
  const timers = new Map();
  let nextTimer = 0;
  const videoPlayer = { getAllPlayerSessionIds: () => players.map((_, i) => i),
    getVideoPlayerBySessionId: id => players[id] };
  const window = {
    fetch(url, options) { requests.push([url, options]); return request(url, options); },
    postMessage(data, origin) { replies.push({ data, origin }); },
    netflix: { appContext: { getState: () => ({ playerApp: { getAPI: () => ({ videoPlayer }) } }) } },
  };
  class XMLHttpRequest extends EventTarget { open() {} }
  const document = { querySelector: () => ({ duration: 100 }) };
  const context = createContext({ URL, AbortSignal, AbortController, TextDecoder, window, location, navigation, document, XMLHttpRequest,
    setTimeout(callback) { timers.set(++nextTimer, callback); return nextTimer; },
    clearTimeout(id) { timers.delete(id); },
    addEventListener: (type, callback) => handlers.set(type, callback) });
  runInContext(source, context);
  function parse(input) { return runInContext(`JSON.parse(${JSON.stringify(JSON.stringify(input))})`, context); }
  let sequence = 0;
  async function send(message, origin = location.origin) {
    const id = `t${++sequence}`;
    handlers.get("message")({ origin, source: window, data: {
      channel: "yomiru-netflix-caption-v2", id, watchId: location.pathname.split("/")[2], ...message,
    } });
    for (let i = 0; i < 10; i++) {
      const reply = replies.find(entry => entry.data.id === id);
      if (reply) return reply.data;
      await new Promise(resolve => setImmediate(resolve));
    }
  }
  return { parse, load: origin => send({ type: "load" }, origin), send, requests, controls, replies, window,
    players: () => players,
    runTimers() {
      for (const [id, callback] of [...timers]) {
        timers.delete(id);
        callback();
      }
    },
    setPlayers: (...ids) => { players = ids.map(makePlayer); },
    navigate(path) { location.pathname = path; navigation.dispatchEvent(new Event("currententrychange")); },
  };
}

test("observes the current Netflix manifest without modifying it or requesting anything until tracks are needed", async () => {
  const f = fixture();
  const manifest = { result: { movieId: firstTitle, textTracks: [
    { language: "ja-JP", downloadables: { "webvtt-lssdh-ios8": { urls: [{ url: cdn + "ja" }] } } },
    { language: "en", isForcedNarrative: true, downloadables: { "webvtt-lssdh-ios8": { urls: [{ url: cdn + "forced" }] } } },
    { language: "en-US", rawTrackType: "subtitles", ttDownloadables: { "dfxp-ls-sdh": { downloadUrls: { x: cdn + "en" } } } },
  ] } };
  assert.equal(JSON.stringify(f.parse(manifest)), JSON.stringify(manifest));
  assert.equal(f.requests.length, 0);
  const reply = await f.load();
  assert.equal(reply.tracks.japanese, subtitle);
  assert.equal(reply.tracks.english, subtitle);
  assert.deepEqual(f.requests.map(([url]) => url), [cdn + "ja", cdn + "en"]);
  assert.ok(f.requests.every(([, options]) => options.credentials === "omit" && options.redirect === "error"));
  assert.ok(!JSON.stringify(reply).includes(cdn));
});

test("rejects unrelated episodes, off-origin messages, and lookalike or binary sources", async () => {
  const f = fixture();
  f.parse({ movieId: secondTitle, timedtexttracks: [track("ja", cdn + "unrelated"), track("en", cdn + "unrelated")] });
  f.parse({ movieId: firstTitle, timedtexttracks: [track("ja", "https://example.nflxvideo.net.invalid/x"),
    track("en", cdn + "video", "h264-video")] });
  assert.equal(await f.load("https://other.invalid"), undefined);
  const unavailable = await f.load();
  assert.equal(unavailable.code, "japanese-track-unavailable");
  assert.match(unavailable.error, /Japanese text track unavailable/u);
  assert.equal(f.requests.length, 0);
});

test("selects only the active title's Japanese tracks, including tracks that arrive after startup", async () => {
  const f = fixture();
  const [first, second] = f.players();
  const en = { bcp47: "en" };
  const jaAudio = { bcp47: "ja-JP", trackType: "primary" };
  const jaAssistive = { bcp47: "ja", trackType: "assistive" };
  const forced = { bcp47: "ja", isForcedNarrative: true };
  const jaCaption = { bcp47: "ja", rawTrackType: "closedcaptions" };
  const jaSubtitles = { language: "jpn", rawTrackType: "subtitles" };
  const selected = [];
  let audioTracks = [en], subtitleTracks = [forced, en];
  for (const player of [first, second]) Object.assign(player, {
    getAudioTrackList: () => audioTracks,
    getAudioTrack: () => en,
    setAudioTrack: track => selected.push([player.getMovieId(), "audio", track]),
    getTimedTextTrackList: () => subtitleTracks,
    getTimedTextTrack: () => en,
    setTimedTextTrack: track => selected.push([player.getMovieId(), "subtitles", track]),
  });

  await f.load();
  assert.deepEqual(selected, []);
  audioTracks = [jaAssistive, en, jaAudio];
  f.runTimers();
  assert.deepEqual(selected, [[firstTitle, "audio", jaAudio]]);
  subtitleTracks = [forced, en, jaCaption, jaSubtitles];
  f.runTimers();
  await f.load();
  assert.deepEqual(selected, [[firstTitle, "audio", jaAudio], [firstTitle, "subtitles", jaSubtitles]]);

  f.navigate(`/watch/${secondTitle}`);
  second.getAudioTrack = () => jaAudio;
  await f.load();
  assert.deepEqual(selected.at(-1), [secondTitle, "subtitles", jaSubtitles]);
  assert.equal(selected.length, 3);
});

test("reads TTML media time in clock, frame, tick, and offset form", () => {
  assert.equal(ttmlSeconds("00:02:10.500", 24, 1000), 130.5);
  assert.equal(ttmlSeconds("00:01:00:12", 24, 1000), 60.5);
  assert.equal(ttmlSeconds("42500t", 24, 1000), 42.5);
  assert.equal(ttmlSeconds("1950ms", 24, 1000), 1.95);
  assert.ok(Number.isNaN(ttmlSeconds("not a time", 24, 1000)));
});

test("TTML resolves referenced ruby styles and keeps the readings over their written ranges", t => {
  const styling = "http://www.w3.org/ns/ttml#styling";
  const xml = "http://www.w3.org/XML/1998/namespace";
  function element(localName, attributes = {}, ...items) {
    const childNodes = items.map(item => typeof item === "string" ? { nodeType: 3, nodeValue: item } : item);
    return {
      localName, childNodes, nodeType: 1,
      children: childNodes.filter(item => item.nodeType === 1),
      textContent: childNodes.map(item => item.textContent ?? item.nodeValue).join(""),
      getAttribute(name) { return attributes[name] ?? null; },
      getAttributeNS(namespace, name) { return attributes[`${namespace}:${name}`] ?? null; },
    };
  }
  const styles = ["container", "baseContainer", "base", "textContainer", "text", "delimiter"].map(value =>
    element("style", { [`${xml}:id`]: value, [`${styling}:ruby`]: value }));
  styles.push(element("style", { [`${xml}:id`]: "kana", style: "text" }));
  const p = element("p", { begin: "1s", end: "3s" },
    "  （話者） あ  ",
    element("span", { style: "container" },
      element("span", { style: "baseContainer" }, "\n ",
        element("span", { style: "base" }, "海"),
        "\n ", element("span", { style: "base" }, "山")),
      element("span", { style: "textContainer" },
        element("span", { style: "delimiter" }, "("),
        element("span", { style: "kana" }, "うみ"),
        element("span", { [`${styling}:ruby`]: "text" }, "やま"),
        element("span", { style: "delimiter" }, ")"))),
    element("br"), "です。  ");
  const old = Object.getOwnPropertyDescriptor(globalThis, "DOMParser");
  Object.defineProperty(globalThis, "DOMParser", { configurable: true, value: class {
    parseFromString() {
      return {
        documentElement: element("tt"),
        getElementsByTagNameNS: (_, tag) => tag === "style" ? styles : [p],
        getElementsByTagName: () => [],
      };
    }
  } });
  t.after(() => old ? Object.defineProperty(globalThis, "DOMParser", old) : delete globalThis.DOMParser);
  assert.deepEqual(parseNetflixCaptions("<tt/>"), [{
    start: 1, end: 3, text: "あ 海山\nです。",
    ruby: [{ start: 2, end: 3, reading: "うみ" }, { start: 3, end: 4, reading: "やま" }],
  }]);
});

test("review seeks use the active Netflix player with a validated millisecond timestamp", async () => {
  const f = fixture();
  f.parse(pair(firstTitle, "first"));
  await f.load();
  const seek = { type: "control", action: "seek", time: 12.345 };
  assert.equal(await f.send(seek, "https://other.invalid"), undefined);
  assert.match((await f.send({ ...seek, time: 101 })).error, /seek/u);
  assert.equal(await f.send({ ...seek, action: "destroy" }), undefined);
  assert.deepEqual(f.controls, []);
  assert.equal((await f.send(seek)).type, "control-result");
  assert.equal((await f.send({ type: "control", action: "play" })).error, undefined);
  f.navigate(`/watch/${secondTitle}`);
  assert.equal(await f.send({ ...seek, watchId: firstTitle }), undefined);
  assert.deepEqual(f.controls, [[firstTitle, "seek", 12345], [firstTitle, "play"]]);
});

test("switches between titles using prefetched manifests without mixing captions", async () => {
  const f = fixture({ request: url => Promise.resolve(new Response(subtitle.replace("Bring it here.", url.split("/").at(-2)))) });
  f.navigate("/browse");
  f.parse(pair(firstTitle, "first"));
  f.parse(pair(secondTitle, "second"));
  assert.equal(await f.load(), undefined);
  assert.deepEqual(f.requests, []);
  f.navigate(`/watch/${firstTitle}`);
  assert.match((await f.load()).tracks.japanese, /first/u);
  f.navigate(`/watch/${secondTitle}`);
  const next = await f.load();
  assert.match(next.tracks.japanese, /second/u);
  assert.match(next.tracks.english, /second/u);
  assert.deepEqual(f.requests.map(([url]) => url), [cdn + "first/ja", cdn + "first/en", cdn + "second/ja", cdn + "second/en"]);
});

test("announces late caption availability and keeps an earlier response out of a new watch session", async () => {
  const pending = [];
  const f = fixture({ request: (url, options) => {
    if (url.includes("/first/")) return new Promise(resolve => pending.push({ resolve, signal: options.signal }));
    return Promise.resolve(new Response(subtitle));
  } });
  assert.match((await f.load()).error, /Japanese text track unavailable/u);
  f.parse(pair(firstTitle, "first"));
  assert.deepEqual(f.replies.filter(entry => entry.data.type === "available").map(entry => entry.data.watchId), [firstTitle]);
  const stale = f.load();
  f.navigate(`/watch/${secondTitle}`);
  assert.ok(pending.every(({ signal }) => signal.aborted));
  for (const { resolve } of pending) resolve(new Response(subtitle));
  assert.equal(await stale, undefined);
  assert.match((await f.load()).error, /Japanese text track unavailable/u);
  f.parse(pair(secondTitle, "second"));
  assert.equal((await f.load()).watchId, secondTitle);
});

test("waits for the new player instead of loading into the previous title's video", async () => {
  const f = fixture();
  f.setPlayers(firstTitle);
  f.navigate(`/watch/${secondTitle}`);
  f.parse(pair(secondTitle, "second"));
  assert.match((await f.load()).error, /Waiting for the current Netflix title/u);
  assert.deepEqual(f.requests, []);
  f.setPlayers(secondTitle);
  assert.equal((await f.load()).watchId, secondTitle);
});

test("captures selected text tracks only for the title that requested them", async () => {
  const xml = lang => new Response(`<tt xml:lang="${lang}"><body/></tt>`, { headers: { "content-type": "application/ttml+xml" } });
  let release;
  const f = fixture({ request: url => url.endsWith("old") ? new Promise(resolve => { release = resolve; })
    : Promise.resolve(xml(url.split("/").at(-1))) });
  f.setPlayers(firstTitle);
  const old = f.window.fetch(cdn + "old");
  f.navigate(`/watch/${secondTitle}`);
  f.setPlayers(secondTitle);
  release(xml("ja"));
  await old;
  await f.window.fetch(cdn + "en");
  await new Promise(resolve => setImmediate(resolve));
  assert.match((await f.load()).error, /Japanese text track unavailable/u);
  await f.window.fetch(cdn + "ja");
  await new Promise(resolve => setImmediate(resolve));
  const reply = await f.load();
  assert.match(reply.tracks.japanese, /lang="ja"/u);
  assert.match(reply.tracks.english, /lang="en"/u);
  assert.ok(f.replies.some(entry => entry.data.watchId === secondTitle && entry.data.type === "available"));
});

test("the capture bridge loads Japanese alone and shares it with the bilingual loader", async () => {
  const f = fixture();
  assert.match((await f.send({ type: "load-japanese" })).error, /Japanese text track unavailable/u);
  f.parse({ movieId: firstTitle, textTracks: [track("ja", cdn + "ja")] });
  assert.ok(f.replies.some(entry => entry.data.type === "japanese-available" && entry.data.watchId === firstTitle));
  const captured = await f.send({ type: "load-japanese" });
  assert.equal(captured.type, "japanese-track");
  assert.equal(captured.rawJapanese, subtitle);
  assert.deepEqual(f.requests.map(([url]) => url), [cdn + "ja"]);
  f.parse({ movieId: firstTitle, textTracks: [track("en", cdn + "en")] });
  assert.equal((await f.load()).tracks.japanese, subtitle);
  assert.deepEqual(f.requests.map(([url]) => url), [cdn + "ja", cdn + "en"]);
});

function contentScript(runtime, chatStubs = {}, { local = false, search = "" } = {}) {
  const getURL = runtime.getURL;
  const chatModules = {
    "quiz/netflix-chat.mjs": "export const createNetflixChat = () => ({});",
    "quiz/netflix-chat-drawer.mjs": "export const netflixChatDrawer = () => ({});",
    ...chatStubs,
  };
  runtime.getURL = path => Object.hasOwn(chatModules, path)
    ? `data:text/javascript,${encodeURIComponent(chatModules[path])}`
    : getURL(path);
  const chrome = { runtime };
  const window = new EventTarget();
  const navigation = new EventTarget();
  const errors = [];
  let observe, nextFrame = 0, observing = false;
  const frames = new Map();
  const video = Object.assign(new EventTarget(), { isConnected: true });
  const host = {
    querySelector(selector) {
      if (selector === "video") return video;
      if (selector === '[data-uia="control-audio-subtitle"]') return this.subtitles;
    },
  };
  const location = { pathname: `/watch/${firstTitle}`, search };
  const context = createContext({
    chrome, AbortController, URLSearchParams,
    document: { documentElement: {}, querySelector: () => host, createElement: () => new EventTarget() },
    location, navigation,
    console: { error: (...args) => errors.push(args), warn: (...args) => errors.push(args) },
    addEventListener: window.addEventListener.bind(window),
    requestAnimationFrame: callback => { frames.set(++nextFrame, callback); return nextFrame; },
    cancelAnimationFrame: id => { frames.delete(id); },
    MutationObserver: class {
      constructor(callback) { this.callback = callback; }
      observe() { observe = this.callback; observing = true; }
      disconnect() { observing = false; }
    },
  });
  if (local) runInContext(localTools, context);
  runInContext(entrypoint, context, { importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER });
  return {
    chrome, host, errors, window,
    observing: () => observing,
    mutate: () => observe(),
    navigate(path) { location.pathname = path; navigation.dispatchEvent(new Event("currententrychange")); },
    scheduled: () => frames.size > 0,
    async render() {
      for (const id of [...frames.keys()]) {
        const callback = frames.get(id);
        frames.delete(id);
        callback?.();
      }
      await new Promise(resolve => setImmediate(resolve));
    },
  };
}

test("the early chat capture shields the player while preserving typing and the closing keyup", async () => {
  const modules = {
    "quiz/player.mjs": `export function mountEpisodeQuiz({ host, mountChat }) {
      host.chat = mountChat({});
      return { refreshLayout() {}, close() {} };
    }`,
    "quiz/netflix-adapter.mjs": "export const netflixTrackIO = () => ({ onJapaneseAvailable() {} });",
  };
  const f = contentScript({ id: "yomiru", getURL: path => path in modules
    ? `data:text/javascript,${encodeURIComponent(modules[path])}` : path }, {
    "quiz/netflix-chat-drawer.mjs": `export function netflixChatDrawer() {
      const element = { hidden: false, contains(target) { return target.inChat; } };
      return { element, handleKeydown(event) {
        if (event.key === "Escape") { event.preventDefault(); element.hidden = true; }
      } };
    }`,
  });
  const playerKeys = [];
  for (const type of ["keydown", "keypress", "keyup"]) {
    f.window.addEventListener(type, event => playerKeys.push([event.type, event.key]), { capture: true });
  }
  await f.render();
  function key(type, value, code, inChat) {
    const event = Object.assign(new Event(type, { cancelable: true }), { key: value, code });
    Object.defineProperty(event, "target", { value: { nodeType: 1, inChat } });
    f.window.dispatchEvent(event);
    return event.defaultPrevented;
  }
  assert.equal(key("keydown", " ", "Space", true), false);
  assert.equal(key("keypress", " ", "Space", true), false);
  assert.equal(key("keyup", " ", "Space", true), false);
  assert.equal(key("keydown", "Escape", "Escape", true), true);
  assert.equal(f.host.chat.element.hidden, true);
  key("keyup", "Escape", "Escape", false);
  assert.deepEqual(playerKeys, []);
  key("keydown", " ", "Space", false);
  assert.deepEqual(playerKeys, [["keydown", " "]]);
});

test("the Netflix toolbar tracks the native subtitle slot and icon when controls are rebuilt", async () => {
  const modules = {
    "quiz/player.mjs": `export function mountEpisodeQuiz({ host, quizToolbar }) {
      host.iconUrl = quizToolbar.iconUrl;
      return { refreshLayout() { host.placement = quizToolbar.getPlacement(); }, close() {} };
    }`,
    "quiz/netflix-adapter.mjs": "export const netflixTrackIO = () => ({ onJapaneseAvailable() {} });",
  };
  const f = contentScript({ id: "yomiru", getURL: path => path in modules
    ? `data:text/javascript,${encodeURIComponent(modules[path])}` : path });
  await f.render();
  assert.equal(f.host.placement, null);
  assert.equal(f.host.iconUrl, "assets/fox-outline.svg");

  function subtitleControl() {
    const icon = {};
    const button = { closest: () => button, querySelector: selector => selector === "svg" ? icon : null };
    const wrapper = { children: [button] };
    const speedIcon = {};
    const speed = { matches: selector => selector === '[data-uia^="control-"]', closest: () => speed,
      querySelector: selector => selector === "svg" ? speedIcon : null };
    const row = { children: [wrapper, speed], parentElement: f.host };
    button.parentElement = wrapper;
    wrapper.parentElement = row;
    return { button, wrapper, icon, speedIcon };
  }

  for (let i = 0; i < 2; i++) {
    const { button, wrapper, icon, speedIcon } = subtitleControl();
    f.host.subtitles = button;
    f.mutate();
    await f.render();
    assert.equal(f.host.placement.slot, wrapper);
    assert.equal(f.host.placement.icon, icon);
    assert.equal(f.host.placement.nextIcon, speedIcon);
  }

  f.host.subtitles = null;
  f.mutate();
  await f.render();
  assert.equal(f.host.placement, null);
  assert.deepEqual(f.errors, []);
});

test("reloading during URL resolution stops the old content script without an unhandled import", async () => {
  const requests = [];
  const f = contentScript({
    id: "yomiru",
    getURL(path) {
      requests.push(path);
      if (requests.length === 2) throw new Error("Extension context invalidated.");
      return "chrome-extension://yomiru/quiz/player.mjs";
    },
  });
  assert.equal(f.observing(), true);
  await f.render();
  assert.deepEqual(requests, ["quiz/player.mjs", "quiz/netflix-adapter.mjs"]);
  assert.equal(f.observing(), false);
  assert.deepEqual(f.errors, []);
  f.mutate();
  assert.equal(f.scheduled(), false);
});

test("invalidating a mounted quiz closes its overlay and stops watching the page", async () => {
  const modules = {
    "quiz/player.mjs": `export function mountEpisodeQuiz({ host, io }) {
      host.quizMounted = true;
      return { close() { io.close(); host.quizMounted = false; } };
    }`,
    "quiz/netflix-adapter.mjs": "export const netflixTrackIO = () => ({ onJapaneseAvailable() {}, close() {} });",
  };
  const f = contentScript({ id: "yomiru", getURL: path => `data:text/javascript,${encodeURIComponent(modules[path])}` });
  await f.render();
  assert.equal(f.host.quizMounted, true);
  f.chrome.runtime = undefined;
  f.mutate();
  assert.equal(f.host.quizMounted, false);
  assert.equal(f.observing(), false);
  assert.equal(f.scheduled(), false);
  assert.deepEqual(f.errors, []);
});

test("starting playback from browse attaches Japanese-only captions to each title, even when Netflix reuses the video element", async () => {
  const modules = {
    "quiz/player.mjs": `export function mountEpisodeQuiz({ host, io, mode, quizToolbar, showEnglishInWatch }) {
      host.titles ??= [];
      host.titles.push(io.watchId);
      (host.sessions ??= []).push({ mode, showEnglishInWatch });
      host.quizToolbar = quizToolbar;
      return { close() { (host.closed ??= []).push(io.watchId); } };
    }`,
    "quiz/netflix-adapter.mjs": "export const netflixTrackIO = watchId => ({ watchId, onJapaneseAvailable() {} });",
  };
  const f = contentScript({ id: "yomiru", getURL: path => `data:text/javascript,${encodeURIComponent(modules[path])}` });
  f.navigate("/browse");
  await f.render();
  assert.equal(f.host.titles, undefined);
  f.navigate(`/watch/${firstTitle}`);
  await f.render();
  assert.deepEqual(f.host.sessions, [{ mode: "watch", showEnglishInWatch: false }]);
  f.host.quizToolbar.onToggle(true);
  f.navigate(`/watch/${secondTitle}/`);
  await f.render();
  assert.deepEqual(f.host.titles, [firstTitle, secondTitle]);
  assert.deepEqual(f.host.closed, [firstTitle]);
  assert.deepEqual(f.host.sessions, [
    { mode: "watch", showEnglishInWatch: false },
    { mode: "quiz", showEnglishInWatch: false },
  ]);
  f.navigate("/browse");
  await f.render();
  assert.deepEqual(f.host.closed, [firstTitle, secondTitle]);
  assert.deepEqual(f.errors, []);
});

test("dictionary requests survive a route switch within the same Netflix document", async () => {
  let releaseFirst;
  const listener = netflixDictionaryListener("yomiru", {
    analyze: async ([watchId]) => watchId === firstTitle
      ? new Promise(resolve => { releaseFirst = () => resolve([watchId]); }) : [watchId],
  });
  const sender = { id: "yomiru", frameId: 0, tab: { id: 1 }, origin: "https://www.netflix.com", url: "https://www.netflix.com/browse" };
  const modules = {
    "quiz/netflix-adapter.mjs": "export const netflixTrackIO = (id, dictionary) => ({ id, ...dictionary, onJapaneseAvailable() {} });",
    "quiz/player.mjs": `export function mountEpisodeQuiz({ host, io }) {
      void io.analyze([io.id]).then(words => {
        if (words.length) (host.readings ??= []).push(...words);
      }, error => { (host.failures ??= []).push(error.message); });
      return { close() {} };
    }`,
  };
  const f = contentScript({ id: "yomiru", getURL: path => `data:text/javascript,${encodeURIComponent(modules[path])}`,
    sendMessage: message => new Promise(resolve => { if (!listener(message, sender, resolve)) resolve(); }),
  });
  await f.render();
  assert.ok(releaseFirst);
  f.navigate(`/watch/${secondTitle}`);
  await f.render();
  releaseFirst();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.host.readings, [secondTitle]);
  assert.equal(f.host.failures, undefined);
});

test("dictionary worker scopes requests to its own Netflix top-frame content script", async () => {
  const listener = netflixDictionaryListener("yomiru", { hint: async word => word });
  const message = { channel: "yomiru-netflix-dictionary", watchId: secondTitle, type: "hint", value: "海" };
  const sender = { id: "yomiru", frameId: 0, tab: { id: 1 }, url: `https://www.netflix.com/watch/${firstTitle}` };
  for (const badSender of [{ ...sender, frameId: 1 }, { ...sender, id: "other" },
    { ...sender, origin: "null" }, { ...sender, url: "https://www.netflix.com.example/browse" }]) {
    assert.equal(listener(message, badSender, () => assert.fail()), undefined);
  }
  assert.equal(listener({ ...message, watchId: "browse" }, sender, () => assert.fail()), undefined);
  const reply = await new Promise(resolve => assert.equal(listener(message, sender, resolve), true));
  assert.deepEqual(reply, { result: "海" });
});

test("only local builds archive and expose export on the audit URL", async () => {
  for (const local of [false, true]) {
    const messages = [], controls = [];
    const modules = {
      "quiz/player.mjs": "export function mountEpisodeQuiz({ host }) { host.mounted = true; return { close() {} }; }",
      "quiz/netflix-adapter.mjs": "export const netflixTrackIO = () => ({ onJapaneseAvailable() {} });",
    };
    const f = contentScript({
      id: "yomiru",
      getURL: path => `data:text/javascript,${encodeURIComponent(modules[path])}`,
      async sendMessage(message) { messages.push(message.channel); return { needed: false }; },
    }, {}, { local, search: "?yomiru-span-audit=1" });
    f.host.append = control => {
      controls.push(control.textContent);
      control.remove = () => controls.pop();
    };
    await f.render();
    assert.deepEqual(f.errors, []);
    assert.equal(f.host.mounted, true);
    assert.deepEqual(messages, local ? ["yomiru-netflix-capture"] : []);
    assert.deepEqual(controls, local ? ["Export Japanese cues"] : []);
    f.navigate("/browse");
    assert.deepEqual(controls, []);
  }
});

test("automatic capture follows the watch route and deduplicates across tabs and worker restarts", async () => {
  const modules = {
    "quiz/player.mjs": "export const mountEpisodeQuiz = () => ({ close() {} });",
    "quiz/netflix-adapter.mjs": `export const netflixTrackIO = watchId => ({
      onJapaneseAvailable() {},
      async japaneseTrack() {
        return { japanese: [{ start: 1, end: 2, text: "海" }], rawJapanese: "WEBVTT" };
      },
    });`,
  };
  const records = new Map(), writes = [];
  let keyPath;
  const storage = {
    open(name, version) {
      assert.equal(name, "yomiru-netflix-captures");
      assert.equal(version, 1);
      const request = {};
      setImmediate(() => {
        request.result = {
          createObjectStore(name, options) {
            assert.equal(name, "episodes");
            keyPath = options.keyPath;
          },
          transaction(name, mode) {
            assert.equal(name, "episodes");
            const tx = {
              objectStore(store) {
                assert.equal(store, "episodes");
                return {
                  getKey(id) {
                    assert.equal(mode, "readonly");
                    return run(() => records.has(id) ? id : undefined);
                  },
                  add(capture) {
                    assert.equal(mode, "readwrite");
                    return run(() => {
                      const id = keyPath.split(".").reduce((value, key) => value[key], capture);
                      writes.push(id);
                      if (records.has(id)) throw new DOMException("Duplicate episode", "ConstraintError");
                      records.set(id, structuredClone(capture));
                      return id;
                    });
                  },
                };
              },
            };
            function run(operation) {
              const action = {};
              setImmediate(() => {
                try {
                  action.result = operation();
                } catch (error) {
                  action.error = error;
                  const event = new Event("error", { cancelable: true });
                  action.onerror(event);
                  if (!event.defaultPrevented) {
                    tx.error = error;
                    tx.onabort();
                    return;
                  }
                }
                if (!action.error) action.onsuccess();
                tx.oncomplete();
              });
              return action;
            }
            return tx;
          },
          close() {},
        };
        if (!keyPath) request.onupgradeneeded();
        request.onsuccess();
      });
      return request;
    },
  };
  let listener = netflixCaptureListener("yomiru", storage);
  const pending = new Set();
  function openTab(id) {
    const sender = { id: "yomiru", frameId: 0, tab: { id }, origin: "https://www.netflix.com" };
    return contentScript({ id: "yomiru", getURL: path => `data:text/javascript,${encodeURIComponent(modules[path])}`,
      sendMessage(message) {
        const response = new Promise(resolve => assert.equal(listener(message, sender, resolve), true));
        pending.add(response);
        void response.then(() => pending.delete(response));
        return response;
      },
    }, {}, { local: true });
  }

  async function finishCapture() {
    do {
      await Promise.all(pending);
      await new Promise(resolve => setImmediate(resolve));
    } while (pending.size);
  }

  const first = openTab(1), concurrent = openTab(2);
  await Promise.all([first.render(), concurrent.render()]);
  await finishCapture();
  assert.deepEqual(writes, [firstTitle, firstTitle]);
  first.navigate(`/watch/${secondTitle}`);
  await first.render();
  await finishCapture();
  listener = netflixCaptureListener("yomiru", storage);
  first.navigate(`/watch/${firstTitle}`);
  await first.render();
  await finishCapture();

  assert.deepEqual(writes, [firstTitle, firstTitle, secondTitle]);
  assert.deepEqual([...records.keys()], [firstTitle, secondTitle]);
  for (const [watchId, capture] of records) {
    assert.deepEqual(capture, {
      version: 2,
      source: { provider: "netflix", watchId },
      rawJapanese: "WEBVTT",
      cues: [{ start: 1, end: 2, text: "海" }],
    });
  }
  assert.deepEqual(first.errors, []);
  assert.deepEqual(concurrent.errors, []);
});

test("Netflix keeps speaker evidence in the active track and sends only relevant hints", async t => {
  const { netflixTrackIO } = await import("./netflix-adapter.mjs");
  const original = { window: globalThis.window, location: globalThis.location };
  const host = new EventTarget();
  globalThis.window = host;
  globalThis.location = { origin: "https://www.netflix.com" };
  t.after(() => {
    for (const [k, value] of Object.entries(original)) {
      if (value === undefined) delete globalThis[k];
      else globalThis[k] = value;
    }
  });
  host.postMessage = ({ channel, watchId, id }) => {
    const name = watchId === firstTitle ? "もにゅ" : "るぽん";
    const rawJapanese = "WEBVTT\n\n00:01.100 --> 00:02.500\n（" + name + "）行こう\n";
    const data = { channel, id, watchId, type: "japanese-track", rawJapanese };
    host.dispatchEvent(Object.assign(new Event("message"), { source: host, origin: location.origin, data }));
  };
  const dictionary = { analyze: (_, names) => names };
  const a = netflixTrackIO(firstTitle, dictionary), b = netflixTrackIO(secondTitle, dictionary);
  t.after(() => { a.close(); b.close(); });
  await Promise.all([a.japaneseTrack(), b.japaneseTrack()]);
  assert.deepEqual(a.analyze(["もにゅはどこ"]), ["もにゅ"]);
  assert.deepEqual(b.analyze(["もにゅはどこ"]), []);
  assert.deepEqual(b.analyze(["るぽんは来た"]), ["るぽん"]);
  assert.deepEqual(a.analyze(["別の話"]), []);
});
