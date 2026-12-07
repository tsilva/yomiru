const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createContext, runInContext } = require("node:vm");
require("../stremio-web-extension/episode.js");

const { episodeFor, parseSubtitles, activeCue, parseNativeDelay, isYomiruTrack, wordFurigana, lookupCategory,
  playbackCues } = globalThis.yomiruEva;
const episode = "https://web.stremio.com/#/player/stream/streams/meta/series/tt0112159/";

test("matches only the three supported episode routes", () => {
  assert.equal(episodeFor(`${episode}tt0112159%3a1%3a1?forceTranscoding=true`), "tt0112159:1:1");
  for (const id of ["tt0112159", "tt8086718", "tt4083422"]) {
    const route = episode.replace("tt0112159", id);
    assert.equal(episodeFor(`${route}${id}:1:1`), `${id}:1:1`);
    assert.equal(episodeFor(`${route}${id}:1:2`), null);
    assert.equal(episodeFor(`${route}${id}:1:10`), null);
  }
  assert.equal(episodeFor(`${episode}%`), null);
  assert.equal(episodeFor("https://web.stremio.com/#/detail/series/tt0112159/tt0112159:1:1"), null);
});

test("preserves paired text, punctuation and line breaks through seeks and cue gaps", () => {
  const ass = String.raw`[Events]
Dialogue: 0,0:00:02.03,0:00:02.80,English,,0,0,0,,{\pos(1,2)}Hello, there.\NReady?
Dialogue: 1,0:00:02.03,0:00:02.80,Japanese,,0,0,0,,{\pos(1,2)}こんにちは。
Dialogue: 1,0:00:03.10,0:00:04.25,Japanese,,0,0,0,,またね。`;
  const cues = parseSubtitles(ass);
  assert.deepEqual(cues[0], { start: 2.03, end: 2.8, japanese: "こんにちは。", english: "Hello, there.\nReady?" });
  assert.equal(activeCue(cues, 4), cues[1]);
  assert.equal(activeCue(cues, 2.03), cues[0]);
  assert.equal(activeCue(cues, 2.8), null);
  assert.equal(activeCue(cues, 0), null);
});

test("native Furigana comments carry the full written line and reading for the companion", () => {
  const ass = `Comment: 0,0:00:02.03,0:00:02.80,Japanese,YomiruWritten,0,0,0,,花だ。
Comment: 0,0:00:02.03,0:00:02.80,Japanese,YomiruKana,0,0,0,,はなだ。
Dialogue: 0,0:00:02.03,0:00:02.80,Japanese,,0,0,0,,だ。
Dialogue: 0,0:00:02.03,0:00:02.80,Japanese,,0,0,0,,花
Dialogue: 1,0:00:02.03,0:00:02.80,Furigana,,0,0,0,,はな
Dialogue: 0,0:00:02.03,0:00:02.80,English,,0,0,0,,A flower.`;
  assert.deepEqual(parseSubtitles(ass), [{ start: 2.03, end: 2.8, japanese: "はなだ。", written: "花だ。", english: "A flower." }]);
});

test("uses the reviewed occurrence and meaning in both scripts, including overlapping targets", () => {
  const cue = { start: 5, end: 8, english: "We can look.", japanese: "ここでみられる" };
  const latin = { ...cue, japanese: "Koko de mirareru" };
  const phrase = { time: 6000, japanese: "ここで見られる", kana: cue.japanese, romaji: latin.japanese,
    japaneseTargets: [[0, 2], [3, 7], [3, 7]], targets: [
      ["place", 0, 2, 0, 4, ["here"], [0, 2], "word-meaning"],
      ["look", 3, 7, 8, 16, ["look"], [3, 7], "word-meaning"],
      ["grammar:potential", 3, 7, 8, 16, ["can look"], [3, 7], "verb-form"],
    ] };
  const cards = new Map([["place", ["place", "ここ", "koko", "this place"]]]);
  function matches(script, ass) {
    const [result] = playbackCues([ass], [cue], [], [phrase], cards, script);
    assert.equal(result.english, "We can look.");
    assert.equal(result.start, 5);
    return result.parts.map(group => [group.parts.map(part => part.text).join(""),
      group.words.map(word => word.meanings[0])]);
  }
  assert.deepEqual(matches("japanese", cue), [["ここ", ["here"]], ["で", []], ["見られる", ["look", "can look"]]]);
  assert.deepEqual(matches("romaji", latin), [["Koko", ["here"]], [" de ", []], ["mirareru", ["look", "can look"]]]);
  const [result] = playbackCues([cue], [cue], [], [phrase], cards, "japanese");
  assert.deepEqual(result.parts.flatMap(group => group.parts.filter(part => part.reading)), [{ text: "見", reading: "み" }]);
  assert.equal(playbackCues([cue], [cue], [], [], cards, "japanese")[0].parts[0].words.length, 0);
});

test("only a fully annotated Practice target suppresses furigana in its lookup", () => {
  const cue = { start: 5, end: 8, english: "A flower and some people.", japanese: "はな ひとななひと" };
  const phrase = { time: 5000, japanese: "花 人な人", kana: cue.japanese, romaji: "Hana hito na na hito",
    japaneseTargets: [[0, 5], [0, 1]], targets: [
      ["phrase", 0, 9, 0, 20, ["a flower and people"]],
      ["flower", 0, 2, 0, 4, ["flower"]],
    ] };
  const [result] = playbackCues([cue], [cue], [], [phrase], new Map(), "japanese");
  const [overlappingPhrase, flower] = result.parts[0].words;
  assert.equal(overlappingPhrase.inlineFurigana, undefined);
  assert.equal(flower.inlineFurigana, true);
});

test("recognizes Stremio's timing readout without using its size or vertical position", () => {
  assert.equal(parseNativeDelay("0s"), 0);
  assert.equal(parseNativeDelay("0.1s"), 0.1);
  assert.equal(parseNativeDelay("−0,25 s"), -0.25);
  assert.equal(parseNativeDelay("100%"), null);
  assert.equal(parseNativeDelay("--"), null);
});

test("recognizes published Yomiru variants from the picker without matching another add-on", () => {
  assert.equal(isYomiruTrack("🦊 Kana", "Yomiru"), true);
  assert.equal(isYomiruTrack("🦊 Romaji", "+0.1s · Yomiru"), true);
  assert.equal(isYomiruTrack("🦊 Japanese", "Yomiru"), true);
  assert.equal(isYomiruTrack("🦊 Kana", "Other add-on"), false);
  assert.equal(isYomiruTrack("English", "Other add-on"), false);
});

test("the lookup card puts furigana above the kanji and keeps the kana endings plain", () => {
  assert.deepEqual(wordFurigana("動く", "うごく"), [{ text: "動", reading: "うご" }, { text: "く" }]);
  assert.deepEqual(wordFurigana("申し込む", "もうしこむ"), [
    { text: "申", reading: "もう" }, { text: "し" }, { text: "込", reading: "こ" }, { text: "む" },
  ]);
  assert.equal(wordFurigana("人な人", "ひとななひと"), null);
  assert.equal(wordFurigana("うごく", "うごく"), null);
  assert.equal(wordFurigana("動く", ""), null);
});

test("an obsolete content script without a runtime stops before touching the page", () => {
  const context = createContext({ chrome: {} });
  const source = readFileSync(`${__dirname}/../stremio-web-extension/content.js`, "utf8");
  // The missing DOM also catches any attempt to initialize the obsolete script.
  assert.doesNotThrow(() => runInContext(source, context));
});

test("Furigana starts automatically, lookup stays over the selected span, and fullscreen controls work", async () => {
  let spanBounds = { left: 240, top: 430, width: 80, bottom: 465 };
  class Element extends EventTarget {
    children = [];
    dataset = {};
    attributes = new Map();
    classes = new Set();
    style = new Map();
    offsetWidth = 120;
    offsetHeight = 70;
    scrollHeight = 70;
    classList = { toggle: (name, value) => value ? this.classes.add(name) : this.classes.delete(name),
      remove: name => this.classes.delete(name), contains: name => this.classes.has(name) };
    setAttribute(name, value) { this.attributes.set(name, value); }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    hasAttribute(name) { return this.attributes.has(name); }
    removeAttribute(name) { this.attributes.delete(name); }
    toggleAttribute(name, value) { if (value) this.setAttribute(name, ""); else this.removeAttribute(name); }
    get isConnected() { return Boolean(this.parentNode); }
    append(...elements) {
      for (const element of elements) {
        element.remove();
        this.children.push(element);
        element.parentNode = this;
      }
    }
    replaceChildren(...elements) {
      for (const element of [...this.children]) element.remove();
      this.append(...elements);
    }
    remove() {
      if (!this.parentNode) return;
      this.parentNode.children = this.parentNode.children.filter(element => element !== this);
      delete this.parentNode;
    }
    closest() { return null; }
    getBoundingClientRect() { return spanBounds; }
    getClientRects() { return [{}]; }
    querySelector() { return null; }
  }
  let update, observing = false, animation;
  const body = new Element();
  const player = new Element();
  const fullscreen = new Element();
  const video = Object.assign(new Element(), { parentElement: player, currentTime: 3,
    paused: false, pause() { this.paused = true; }, async play() { this.paused = false; } });
  const menu = new Element();
  const window = new EventTarget();
  let menuOpen = false;
  const englishLanguage = Object.assign(new Element(), { dataset: { lang: "eng" } });
  const off = new Element();
  off.closest = selector => selector.includes("subtitles-menu-container") ? menu :
    selector.includes("language-option") ? off : null;
  function option(title, origin = "Yomiru") {
    const text = { nodeType: 3, data: title };
    const element = Object.assign(new Element(), { title, text, querySelector: selector =>
      selector.includes("variant-label") ? { firstChild: text } : { textContent: origin } });
    element.closest = selector => selector.includes("subtitles-menu-container") ? menu :
      selector.includes("variant-option") ? element : null;
    return element;
  }
  const kanaOption = option("🦊 Kana");
  const romajiOption = option("🦊 Romaji");
  const duplicateRomaji = option("🦊 Romaji");
  const legacyOption = option("🦊 Japanese");
  const ordinary = option("English", "Another add-on");
  menu.append(romajiOption, duplicateRomaji, kanaOption, legacyOption, ordinary);
  menu.querySelectorAll = () => menu.children;
  menu.querySelector = selector => selector.includes("language-option") ? englishLanguage : null;
  const kanaCue = { start: 2, end: 4, english: "A flower.", japanese: "はな" };
  const romajiCue = { ...kanaCue, japanese: "Hana" };
  const phrase = { time: 2000, japanese: "花", kana: kanaCue.japanese, romaji: romajiCue.japanese,
    japaneseTargets: [[0, 1]], targets: [["flower", 0, 2, 0, 4, ["flower"]]],
    peeks: [["flower", "flower", 0, 2, 0, 4, "花", "名詞"]] };
  const messages = [];
  const finishLookup = new Map();
  const chrome = { runtime: { id: "yomiru", getManifest: () => ({ version: "test" }),
    getURL: path => `chrome-extension://yomiru/${path}`,
    async sendMessage(message) {
      messages.push(message);
      const furigana = message.mode === "furigana";
      const cue = furigana ? kanaCue : romajiCue;
      if (message.type === globalThis.yomiruEva.captionsMessage) {
        return { cues: [{ ...cue, parts: [{ parts: [{ text: cue.japanese }], words: [] }] }] };
      }
      return new Promise(resolve => finishLookup.set(message.mode, error => {
        resolve(error ? { error } : {
          cues: playbackCues([cue], [kanaCue], [], [phrase], new Map(), furigana ? "japanese" : "romaji"),
        });
      }));
    } } };
  const document = Object.assign(new EventTarget(), { body, createElement: () => {
    const element = new Element();
    element.style.setProperty = element.style.set.bind(element.style);
    return element;
  },
    createTextNode: text => Object.assign(new Element(), { textContent: text }),
    querySelector: selector => selector === "video" ? video : null,
    querySelectorAll: selector => menuOpen && selector.includes("subtitles-menu-container") ? [menu] : [] });
  const context = createContext({ chrome, document, URL, AbortController, Event, Node: { TEXT_NODE: 3 }, innerWidth: 800,
    innerHeight: 600, cancelAnimationFrame() {},
    requestAnimationFrame: callback => { animation = callback; return 1; },
    addEventListener: window.addEventListener.bind(window),
    location: new URL(`${episode}tt0112159:1:1`),
    ResizeObserver: class { observe() {} disconnect() {} },
    MutationObserver: class {
      constructor(callback) { update = callback; }
      observe() { observing = true; }
      disconnect() { observing = false; }
    },
  });
  for (const file of ["episode.js", "content.js"]) {
    runInContext(readFileSync(`${__dirname}/../stremio-web-extension/${file}`, "utf8"), context);
  }
  const flush = () => new Promise(resolve => setImmediate(resolve));
  await flush();
  const [root] = body.children;
  const [panel, controls, status] = root.children;
  const [popup, reading, english] = panel.children;
  const [toggle, replay] = controls.children;
  assert.equal(root.dataset.yomiruVersion, "test");
  assert.equal(observing, true);
  assert.deepEqual(messages.map(message => message.mode), ["furigana", "furigana"]);
  assert.equal(player.classes.has("yomiru-eva-replacing"), true);
  assert.equal(reading.children[0].textContent, "はな");
  assert.equal(replay.disabled, false);
  const clickPickerOption = option => {
    const event = new Event("click");
    Object.defineProperty(event, "target", { value: option });
    document.dispatchEvent(event);
  };
  let nativeDefaultClicks = 0;
  romajiOption.classes.add("selected");
  kanaOption.click = () => {
    nativeDefaultClicks++;
    clickPickerOption(kanaOption);
    romajiOption.classes.delete("selected");
    kanaOption.classes.add("selected");
  };
  menuOpen = true;
  update();
  update();
  assert.equal(nativeDefaultClicks, 1);
  assert.equal(kanaOption.classes.has("selected"), true);
  assert.equal(kanaOption.getAttribute("aria-label"), "🦊 Furigana");
  assert.equal(kanaOption.text.data, "🦊 Furigana");
  assert.equal(kanaOption.title, "🦊 Furigana");
  assert.equal(romajiOption.text.data, "🦊 Romaji");
  assert.equal(romajiOption.title, "🦊 Romaji");
  assert.equal(duplicateRomaji.hasAttribute("data-yomiru-eva-excluded"), true);
  assert.equal(legacyOption.hasAttribute("data-yomiru-eva-excluded"), true);
  assert.equal(ordinary.hasAttribute("data-yomiru-eva-excluded"), false);
  assert.equal(messages.length, 2);

  assert.equal(player.classes.has("yomiru-eva-replacing"), true);
  await flush();
  assert.equal(reading.children[0].textContent, "はな");
  assert.equal(english.textContent, "A flower.");
  assert.equal(status.textContent, "Loading Practice spans…");
  assert.equal(replay.disabled, false);
  finishLookup.get("furigana")();
  await flush();
  assert.equal(status.hidden, true);
  assert.equal(reading.children[0].children[0].textContent, "花");
  assert.equal(reading.children[0].children[0].children[0].textContent, "はな");
  assert.equal(english.textContent, "A flower.");
  document.fullscreenElement = fullscreen;
  document.dispatchEvent(new Event("fullscreenchange"));
  assert.equal(root.parentNode, fullscreen);
  const press = new Event("pointerdown");
  Object.defineProperty(press, "button", { value: 0 });
  reading.children[0].dispatchEvent(press);
  assert.equal(video.paused, true);
  const click = new Event("click", { bubbles: true });
  root.dispatchEvent(click);
  assert.equal(click.cancelBubble, true);
  reading.children[0].dispatchEvent(new Event("click"));
  assert.equal(popup.hidden, false);
  assert.equal(popup.style.get("--yomiru-eva-lookup-left"), "220px");
  assert.equal(popup.style.get("--yomiru-eva-lookup-top"), "355px");
  spanBounds = { left: 760, top: 25, width: 38, bottom: 62 };
  window.dispatchEvent(new Event("resize"));
  assert.equal(popup.style.get("--yomiru-eva-lookup-left"), "672px");
  assert.equal(popup.style.get("--yomiru-eva-lookup-top"), "67px");
  assert.equal(video.paused, true);
  assert.equal(popup.children[0].children[0].children[0].textContent, "花");
  assert.equal(popup.children[0].children[0].children[0].children.length, 0);
  assert.equal(popup.children[0].children[1].textContent, "flower");
  assert.deepEqual(popup.children[0].children[2].children.map(element => element.textContent), ["Noun", "hana"]);
  reading.children[0].dispatchEvent(new Event("click"));
  assert.equal(popup.hidden, true);
  replay.dispatchEvent(new Event("click"));
  assert.ok(video.currentTime >= 2 && video.currentTime < 2.01);
  assert.equal(video.paused, false);
  video.currentTime = 4;
  animation();
  assert.ok(video.currentTime < 4);
  assert.equal(video.paused, true);

  kanaOption.classes.delete("selected");
  duplicateRomaji.classes.add("selected");
  update();
  assert.equal(romajiOption.hasAttribute("data-yomiru-eva-excluded"), true);
  assert.equal(duplicateRomaji.hasAttribute("data-yomiru-eva-excluded"), false);
  menuOpen = false;
  update();
  await flush();
  assert.equal(reading.children[0].textContent, "Hana");
  finishLookup.get("romaji")("Request timed out");
  await flush();
  assert.equal(reading.children[0].textContent, "Hana");
  assert.equal(english.textContent, "A flower.");
  assert.equal(player.classes.has("yomiru-eva-replacing"), true);
  assert.equal(replay.disabled, false);
  assert.match(status.textContent, /Toggle Yomiru to retry/);
  toggle.dispatchEvent(new Event("click"));
  toggle.dispatchEvent(new Event("click"));
  await flush();
  finishLookup.get("romaji")();
  await flush();
  assert.equal(reading.lang, "ja-Latn");
  assert.equal(reading.children[0].children[0].textContent, "Hana");
  reading.children[0].dispatchEvent(new Event("click"));
  assert.equal(popup.children[0].children[0].children[0].children[0].textContent, "はな");
  assert.equal(popup.children[0].children[1].textContent, "flower");
  assert.deepEqual(popup.children[0].children[2].children.map(element => element.textContent), ["Noun"]);
  assert.deepEqual(messages.map(message => message.mode), ["furigana", "furigana", "romaji", "romaji", "romaji"]);

  // A native click reaches the extension even if Stremio immediately closes the menu.
  menuOpen = true;
  update();
  clickPickerOption(ordinary);
  menuOpen = false;
  assert.equal(player.classes.has("yomiru-eva-replacing"), false);

  menuOpen = true;
  update();
  clickPickerOption(duplicateRomaji);
  await flush();
  assert.equal(player.classes.has("yomiru-eva-replacing"), true);
  clickPickerOption(off);
  duplicateRomaji.classes.delete("selected");
  menuOpen = false;
  update();
  assert.equal(player.classes.has("yomiru-eva-replacing"), false);
  assert.equal(nativeDefaultClicks, 1);

  chrome.runtime = undefined;
  assert.doesNotThrow(() => update());
  assert.equal(observing, false);
  assert.equal(fullscreen.children.length, 0);
  assert.equal(player.classes.has("yomiru-eva-replacing"), false);
  assert.equal(kanaOption.getAttribute("aria-label"), null);
  assert.equal(kanaOption.text.data, "🦊 Kana");
  assert.equal(kanaOption.title, "🦊 Kana");
  assert.equal(legacyOption.hasAttribute("data-yomiru-eva-excluded"), false);
});

test("uses a published verb class in the lookup footer", () => {
  assert.equal(lookupCategory({ pos: "動詞/一般" }), "Verb");
  assert.equal(lookupCategory({ pos: "動詞/一般", verbGroup: "ichidan" }), "Verb · Ichidan");
  assert.equal(lookupCategory({ pos: "助詞/格助詞" }), "Particle");
});

test("worker exposes two English choices and shares the reviewed Practice pages between them", async () => {
  let listen;
  let assetRequests = 0;
  const { episodeId, assetOrigin, captionsMessage, playbackMessage } = globalThis.yomiruEva;
  const revision = "f".repeat(64), anchor = "source";
  const [furigana, romaji, superseded, portuguese, legacyRomaji] = ["a", "b", "c", "d", "e"].map(hex => `/library/${hex.repeat(64)}.ass`);
  const options = { revision, vocabulary: [{ anchor, videoIds: [episodeId] }], tracks: [
    { path: furigana, script: "kana", lang: "eng" }, { path: romaji, script: "romaji", lang: "eng" },
    { path: superseded, script: "kana", lang: "eng", superseded: true },
    { path: portuguese, script: "romaji", lang: "por" },
    { path: legacyRomaji, script: "romaji", lang: "eng", anchor: "old" },
  ].map(track => ({ anchor, ...track, videoIds: [episodeId] })) };
  const cursors = [];
  const context = createContext({ URL, URLSearchParams, AbortSignal,
    fetch: async url => {
      if (url === "https://yomiru.tsilva.eu/library/index.json") return Response.json(options);
      if (url.startsWith("https://yomiru.tsilva.eu/api/vocabulary-selection?")) {
        const query = new URL(url).searchParams;
        assert.equal(query.get("publication"), revision);
        assert.equal(query.get("titles"), episodeId);
        assert.equal(query.get("format"), "typed-v1");
        const cursor = query.get("cursor");
        cursors.push(cursor);
        const phrase = { japanese: "花だ", kana: "はなだ", romaji: "Hana da",
          time: cursor ? 4000 : 2000, japaneseTargets: [[0, 1]],
          targets: [["flower", 0, 2, 0, 4, ["flower"]]] };
        return Response.json({ phrases: [phrase], cards: [], next: cursor ? null : [1, "c00001"] },
          cursor ? undefined : { headers: { "X-Yomiru-Publication": revision } });
      }
      assert.ok([`${assetOrigin}${furigana}`, `${assetOrigin}${romaji}`].includes(url));
      assetRequests++;
      if (assetRequests === 1) return new Response(null, { status: 503 });
      const text = url.endsWith(furigana) ? "はなだ" : "Hana da";
      return new Response(`Dialogue: 1,0:00:02.00,0:00:03.00,Japanese,,0,0,0,,${text}`);
    },
    chrome: { runtime: { onMessage: { addListener: fn => { listen = fn; } } } },
  });
  context.importScripts = path => runInContext(readFileSync(`${__dirname}/../stremio-web-extension/${path}`, "utf8"), context);
  context.importScripts("background.js");
  const sender = { url: "https://web.stremio.com/", frameId: 0 };
  const send = message => new Promise(resolve => assert.equal(listen({ id: episodeId, ...message }, sender, resolve), true));
  assert.equal(listen({ type: captionsMessage, mode: "furigana" }, { ...sender, frameId: 1 }, () => {}), undefined);
  assert.equal(listen({ type: playbackMessage, mode: "/unpublished.ass" }, sender, () => {}), undefined);
  assert.match((await send({ type: captionsMessage, mode: "furigana" })).error, /503/);
  const raw = await send({ type: captionsMessage, mode: "furigana" });
  assert.equal(raw.cues[0].parts[0].parts[0].text, "はなだ");
  assert.equal(raw.cues[0].parts[0].words.length, 0);
  assert.deepEqual(cursors, []);
  const japanese = await send({ type: playbackMessage, mode: "furigana" });
  const romanized = await send({ type: playbackMessage, mode: "romaji" });
  assert.equal(japanese.cues[0].parts[0].parts[0].reading, "はな");
  assert.equal(romanized.cues[0].parts[0].parts[0].text, "Hana");
  for (const result of [japanese, romanized]) assert.equal(result.cues[0].parts[0].words[0].meanings[0], "flower");
  assert.deepEqual(cursors, [null, "c00001"]);
  assert.equal(assetRequests, 3);
});

test("worker can load reviewed targets with all Practice network requests unavailable", async () => {
  let listen;
  const { episodeId, assetOrigin, playbackMessage } = globalThis.yomiruEva;
  const revision = "f".repeat(64), anchor = "current";
  const [kanaPath, romajiPath] = ["a", "b"].map(hex => `/library/${hex.repeat(64)}.ass`);
  const localUrl = "chrome-extension://yomiru/local/eva01-practice.json";
  const phrase = { japanese: "花だ", kana: "はなだ", romaji: "Hana da", time: 2000,
    japaneseTargets: [[0, 1]], targets: [["flower", 0, 2, 0, 4, ["flower"]]] };
  const index = { revision, vocabulary: [{ anchor, videoIds: [episodeId] }], tracks: [
    { path: kanaPath, script: "kana" }, { path: romajiPath, script: "romaji" },
  ].map(track => ({ ...track, anchor, lang: "eng", videoIds: [episodeId] })) };
  const context = createContext({ URL, URLSearchParams, AbortSignal,
    fetch: async url => {
      if (url === "https://yomiru.tsilva.eu/library/index.json") return Response.json(index);
      if (url === localUrl) return Response.json({ version: 1, episode: episodeId, revision, phrases: [phrase], cards: [] });
      assert.ok([`${assetOrigin}${kanaPath}`, `${assetOrigin}${romajiPath}`].includes(url), `Unexpected request ${url}`);
      const text = url.endsWith(kanaPath) ? phrase.kana : phrase.romaji;
      return new Response(`Dialogue: 1,0:00:02.00,0:00:03.00,Japanese,,0,0,0,,${text}`);
    },
    chrome: { runtime: { getURL: path => `chrome-extension://yomiru/${path}`,
      onMessage: { addListener: fn => { listen = fn; } } } },
  });
  context.importScripts = path => runInContext(readFileSync(`${__dirname}/../stremio-web-extension/${path}`, "utf8"), context);
  context.importScripts("background.js");
  for (const [mode, text] of [["furigana", "花"], ["romaji", "Hana"]]) {
    const result = await new Promise(resolve => listen({ type: playbackMessage, mode, id: episodeId },
      { url: "https://web.stremio.com/", frameId: 0 }, resolve));
    assert.ok(result.cues?.length, result.error);
    assert.equal(result.cues[0].parts[0].parts[0].text, text);
    assert.equal(result.cues[0].parts[0].words[0].meanings[0], "flower");
  }
});
