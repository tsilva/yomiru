import assert from "node:assert/strict";
import test from "node:test";
import { mountEpisodeQuiz } from "./player.mjs";

class Element extends EventTarget {
  children = [];
  dataset = {};
  attributes = new Map();
  classList = { add() {}, remove() {}, toggle() {} };
  style = new Map();
  bounds = { top: 0, bottom: 500, height: 500, left: 0, width: 700 };

  constructor() {
    super();
    this.style.setProperty = this.style.set.bind(this.style);
    this.style.removeProperty = this.style.delete.bind(this.style);
  }

  append(...children) {
    for (const child of children) {
      child.remove();
      child.parentElement = this;
      this.children.push(child);
    }
  }
  replaceChildren(...children) { this.children = children; }
  contains(element) { return this === element || this.children.some(child => child.contains(element)); }
  getBoundingClientRect() { return this.bounds; }
  setAttribute(name, value) { this.attributes.set(name, value); }
  removeAttribute(name) { this.attributes.delete(name); }
  focus() {}
  remove() {
    if (!this.parentElement) return;
    const siblings = this.parentElement.children;
    const index = siblings.indexOf(this);
    if (index !== -1) siblings.splice(index, 1);
    this.parentElement = null;
  }
  click() { if (!this.disabled) this.dispatchEvent(new Event("click")); }
}

class Media extends EventTarget {
  paused = true;
  duration = 54;
  seeks = [];
  time = 0;

  get currentTime() { return this.time; }
  set currentTime(time) {
    this.time = time;
    this.seeks.push(time);
    this.seeking = true;
    this.dispatchEvent(new Event("seeking"));
    this.seeking = false;
    this.dispatchEvent(new Event("seeked"));
  }

  async play() {
    this.paused = false;
    this.dispatchEvent(new Event("play"));
  }
  pause() { this.paused = true; }
  playTo(time) {
    this.time = time;
    this.dispatchEvent(new Event("timeupdate"));
  }
}

const translations = [
  "Clouds cover the mountains.",
  "Flowers bloom near home.",
  "Snow melts under sunlight.",
  "The path leads uphill.",
  "Birds circle the tower.",
  "Music fills the hall.",
  "Waves reach the shore.",
];
const english = translations.map((text, i) => ({ start: i * 8 + 1, end: i * 8 + 3, text }));
const japanese = ["山は曇り", "花が咲く", "雪が溶ける", "坂を登る", "鳥が飛ぶ", "音が響く", "波が寄せる"]
  .map((text, i) => ({ ...english[i], text }));
const texts = element => [element.textContent, ...element.children.flatMap(texts)].filter(Boolean);
const flush = () => new Promise(resolve => setImmediate(resolve));

test("clickable spans share a centered reading while retaining ruby, lookup boundaries and activity spelling", async t => {
  const unit = (text, romaji, reading) => ({ parts: [{ text, reading }], romaji });
  const parts = [
    { lemma: "だから", units: [unit("だ", "da"), unit("から", "kara")] },
    { lemma: "だけど", units: [unit("だ", "da"), unit("けど", "kedo")] },
    { lemma: "てもいい", units: [unit("て", "te"), unit("も", "mo"), unit("いい", "ii")] },
    { lemma: "気をつける", units: [unit("気", "ki", "き"), unit("を", "o"), unit("つけて", "tsukete")] },
  ];
  const activity = [];
  const { media, subtitle } = await fixture(t, {
    dictionary: {
      analyze: async lines => lines.map(() => ({ parts })),
      recordActivity: (type, terms) => activity.push(terms.map(term => term.romaji)),
    },
  });
  media.playTo(2);
  await flush();
  assert.deepEqual(subtitle.children.map(word => word.attributes.get("aria-label")),
    ["だから", "だけど", "てもいい", "気をつけて"]);
  assert.deepEqual(subtitle.children.map(word => {
    assert.equal(word.children.length, 1);
    const [written, reading] = word.children[0].children;
    assert.equal(reading.lang, "ja-Latn");
    return [texts(written), reading.textContent];
  }), [
    [["だ", "から"], "dakara"], [["だ", "けど"], "dakedo"],
    [["て", "も", "いい"], "temo ii"], [["気", "き", "を", "つけて"], "ki o tsukete"],
  ]);
  assert.deepEqual(activity[0], ["da kara", "da kedo", "te mo ii", "ki o tsukete"]);
});

test("unknown readings and separate buttons keep their own alignment", async t => {
  const { media, subtitle } = await fixture(t, {
    dictionary: { analyze: async lines => lines.map(() => ({ parts: [
      { lemma: "山は", units: [{ parts: [{ text: "山" }] }, { parts: [{ text: "は" }], romaji: "wa" }] },
      { lemma: "だ", units: [{ parts: [{ text: "だ" }], romaji: "da" }] },
      { lemma: "から", units: [{ parts: [{ text: "から" }], romaji: "kara" }] },
    ] })) },
  });
  media.playTo(2);
  await flush();
  const [partial, first, second] = subtitle.children;
  assert.deepEqual(partial.children.map(texts), [["山"], ["は", "wa"]]);
  assert.deepEqual([texts(first), texts(second)], [["だ", "da"], ["から", "kara"]]);
});

test("the phrase control and its component buttons open distinct lookups", async t => {
  const term = (text, lemma) => ({ lemma, type: "Noun", units: [{ parts: [{ text }] }] });
  const lookedUp = [];
  const { media, subtitle } = await fixture(t, {
    dictionary: {
      analyze: async lines => lines.map(text => text === japanese[0].text
        ? { parts: [term("山", "山"), term("は", undefined), term("曇り", "曇り")],
          phrases: [{ start: 0, end: 4, lookup: term(text, "combined-test") }] }
        : { parts: [] }),
      hint: async ({ lemma }) => { lookedUp.push(lemma); return { glosses: [lemma] }; },
    },
  });
  media.playTo(2);
  await flush();
  const [whole, first, , last] = subtitle.children[0].children;
  assert.equal(whole.attributes.get("aria-label"), "Phrase: 山は曇り");
  assert.equal(first.attributes.get("aria-label"), "山");
  assert.equal(last.attributes.get("aria-label"), "曇り");
  for (const control of [whole, first, last]) control.click();
  await flush();
  assert.deepEqual(lookedUp, ["combined-test", "山", "曇り"]);
});

test("each verb control explains its role and the combined lookup keeps the contextual gloss", async t => {
  const form = "Negative request";
  const term = (text, role) => ({
    lemma: role === "ending" ? "ないで" : "見る", type: role === "ending" ? "Grammar expression" : "Ichidan verb",
    formation: { role, stem: "見", ending: "ないで", form }, units: [{ parts: [{ text }] }],
  });
  const { media, subtitle, hint } = await fixture(t, { dictionary: {
    analyze: async lines => lines.map(() => ({
      parts: [term("見", "stem"), { ...term("ないで", "ending"), glossContext: "negativeRequest" }],
      phrases: [{ start: 0, end: 4, lookup: { ...term("見ないで", "whole"), form, glossForm: "negativeRequest" } }],
    })),
    hint: async ({ glossForm, glossContext }) => glossContext ? { glosses: ["don’t do this"] }
      : { glosses: ["to look"], formGloss: glossForm === "negativeRequest" ? "don’t look" : undefined },
  } });
  media.playTo(2);
  await flush();
  const [whole, stem, ending] = subtitle.children[0].children;
  for (const [control, expected, tones] of [
    [stem, ["Ichidan verb", "Verb stem", "0%", "見", "ないで", "見る", "to look"], ["root", "muted"]],
    [ending, ["Verb ending", "Negative request", "0%", "見", "ないで", "don’t do this"], ["muted", "ending"]],
    [whole, ["Ichidan verb", "Negative request", "0%", "見", "ないで", "る", "→", "ないで", "don’t look"], ["root", "ending"]],
  ]) {
    control.click();
    await flush();
    assert.deepEqual(texts(hint), expected);
    const word = hint.children[0].children[1].children[0];
    assert.deepEqual(word.children.map(node => node.dataset.tone), tones);
  }
});

async function fixture(t, { native = false, getScrubber, dictionary, quizToolbar, showEnglishInWatch, mountChat, masteryScore,
  japaneseCues = japanese } = {}) {
  let resize;
  const globals = {
    document: Object.assign(new EventTarget(), {
      body: new Element(),
      createElement: () => new Element(),
      createTextNode: textContent => Object.assign(new Element(), { textContent }),
    }),
    ResizeObserver: class { constructor(callback) { resize = callback; } observe() {} unobserve() {} disconnect() {} },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  };
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  let quiz;
  t.after(() => {
    quiz?.close();
    for (const key of Object.keys(globals)) {
      if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
      else delete globalThis[key];
    }
  });
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
  }
  const host = new Element();
  const shell = new Element();
  document.body.append(shell);
  shell.append(host);
  const media = new Media();
  const controls = [];
  const playback = native ? {
    async seek(time) { controls.push(["seek", time]); media.currentTime = time; },
    async play() { controls.push(["play"]); await media.play(); },
  } : undefined;
  quiz = mountEpisodeQuiz({ host, media, playback, getScrubber, quizToolbar, showEnglishInWatch, mountChat, masteryScore, mode: quizToolbar ? "watch" : "quiz",
    io: { tracks: async () => ({ japanese: japaneseCues, english }), analyze: async () => [], ...dictionary, close() {} } });
  await flush();
  const [root] = host.children;
  const [, panel, captions, start, hint, toolbarControls] = root.children;
  const [[subtitle, replay], [, choices, result]] = [captions.children[0].children, panel.children];
  return { media, controls, root, captions, subtitle, panel, start, hint, result, choices, replay, resize,
    toolbarControls, host, shell, close() { quiz.close(); quiz = undefined; } };
}

test("Chat pauses playback, stays outside the player, and follows fullscreen", async t => {
  const drawer = Object.assign(new Element(), { id: "chat", hidden: true });
  const { host, shell, root, toolbarControls, media, close } = await fixture(t, {
    quizToolbar: { iconUrl: "fox.svg", onToggle() {} },
    mountChat: () => ({ element: drawer, show() { drawer.hidden = false; }, hide() { drawer.hidden = true; } }),
  });
  document.activeElement = drawer;
  const [fox, toolbar] = toolbarControls.children;
  const chat = toolbar.children[1];
  assert.equal(chat.textContent, "Chat");
  await media.play();
  fox.click();
  chat.click();
  assert.equal(drawer.hidden, false);
  assert.equal(drawer.parentElement, document.body);
  assert.equal(host.contains(drawer), false);

  for (const [fullscreen, parent] of [[shell, shell], [host, host], [null, document.body]]) {
    document.fullscreenElement = fullscreen;
    document.dispatchEvent(new Event("fullscreenchange"));
    assert.equal(drawer.parentElement, parent);
    assert.equal(drawer.hidden, false);
    assert.equal(root.dataset.chatOpen, "true");
  }
  assert.equal(media.paused, true);
  await media.play();
  assert.equal(media.paused, false);
  close();
  assert.equal(drawer.parentElement, null);
  document.fullscreenElement = shell;
  document.dispatchEvent(new Event("fullscreenchange"));
  assert.equal(drawer.parentElement, null);
});

test("answer feedback does not resume a video paused by opening Chat", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let closeChat;
  const drawer = Object.assign(new Element(), { id: "chat", hidden: true });
  const { media, panel, choices, toolbarControls } = await fixture(t, {
    quizToolbar: { iconUrl: "fox.svg", onToggle() {} },
    mountChat({ onClose }) {
      closeChat = onClose;
      return { element: drawer, show() { drawer.hidden = false; }, hide() { drawer.hidden = true; } };
    },
  });
  const [fox, toolbar] = toolbarControls.children;
  await media.play();
  fox.click();
  toolbar.children[0].click();
  media.playTo(3.2);
  assert.equal(panel.hidden, false);
  choices.children[0].click();
  fox.click();
  toolbar.children[1].click();
  closeChat();
  t.mock.timers.tick(2000);
  await flush();
  assert.equal(panel.hidden, true);
  assert.equal(media.paused, true);
});

test("starts bilingual captions when tracks arrive during the initial attempt, even without quiz choices", async t => {
  let notify, fail, loads = 0;
  const waiting = new Promise((_, reject) => { fail = reject; });
  const { media, root, captions, subtitle, start } = await fixture(t, { dictionary: {
    onTracksAvailable(callback) { notify = callback; },
    tracks() {
      loads++;
      return loads === 1 ? waiting : Promise.resolve({ japanese: japanese.slice(0, 1), english: english.slice(0, 1) });
    },
  } });
  notify();
  fail(new Error("Waiting for the tracks"));
  await flush();
  assert.equal(loads, 2);
  assert.equal(root.dataset.enabled, "true");
  await media.play();
  media.playTo(2);
  assert.equal(subtitle.textContent, japanese[0].text);
  assert.equal(captions.children[1].textContent, english[0].text);
  media.playTo(4);
  assert.equal(media.paused, false);
  assert.equal(start.hidden, true);
});

test("the sad fox reveals the unavailable track message and becomes the Quiz control when tracks arrive", async t => {
  const message = "Netflix Japanese text track unavailable. If it’s listed in Audio & Subtitles, select it there.";
  let available, notify;
  const { root, toolbarControls } = await fixture(t, {
    quizToolbar: { iconUrl: "fox.svg", unavailableIconUrl: "fox-sad.svg", onToggle() {} },
    dictionary: {
      onTracksAvailable(callback) { notify = callback; },
      async tracks() {
        if (available) return { japanese, english };
        throw Object.assign(new Error(message), { code: "japanese-track-unavailable" });
      },
    },
  });
  const [status] = root.children;
  const [fox, toolbar, tooltip] = toolbarControls.children;
  assert.equal(status.textContent, "");
  assert.equal(fox.children[0].src, "fox-sad.svg");
  assert.equal(tooltip.hidden, true);
  assert.equal(fox.attributes.get("aria-expanded"), "false");
  fox.click();
  assert.equal(tooltip.hidden, false);
  assert.equal(tooltip.textContent, message);
  assert.equal(toolbar.hidden, true);
  assert.equal(fox.attributes.get("aria-describedby"), tooltip.id);
  document.dispatchEvent(Object.assign(new Event("keydown"), { key: "Escape" }));
  assert.equal(tooltip.hidden, true);
  fox.click();

  available = true;
  notify();
  await flush();
  assert.equal(tooltip.hidden, true);
  assert.equal(fox.children[0].src, "fox.svg");
  fox.click();
  assert.equal(toolbar.hidden, false);
  assert.equal(tooltip.hidden, true);
});

test("retries a transient reading failure for the current subtitle", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let fail, calls = 0;
  const waiting = new Promise((_, reject) => { fail = reject; });
  const { media, subtitle } = await fixture(t, { dictionary: {
    analyze: async texts => {
      if (++calls === 1) return waiting;
      return texts.map(text => ({ parts: [{ units: [{ parts: [{ text }], romaji: "yama" }] }] }));
    },
  } });
  media.playTo(2);
  fail(new Error("Dictionary interrupted"));
  await flush();
  t.mock.timers.tick(250);
  await flush();
  assert.equal(calls, 2);
  assert.equal(subtitle.children[0].children[1].textContent, "yama");
});

test("the Quiz switch asks immediately after a phrase and turning it off resumes playback", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const toggles = [];
  const { media, controls, captions, subtitle, panel, start, choices, replay, toolbarControls } = await fixture(t, {
    native: true,
    showEnglishInWatch: false,
    quizToolbar: { iconUrl: "fox.png", onToggle: enabled => toggles.push(enabled) },
  });
  const [fox, toolbar] = toolbarControls.children;
  const [quizSwitch] = toolbar.children;
  assert.equal(fox.attributes.get("aria-expanded"), "false");
  assert.equal(quizSwitch.attributes.get("aria-checked"), "false");
  assert.equal(toolbar.hidden, true);

  await media.play();
  media.playTo(3.2);
  assert.equal(media.paused, false);
  assert.equal(panel.hidden, true);
  assert.equal(replay.hidden, true);
  media.playTo(10);
  assert.equal(subtitle.textContent, japanese[1].text);
  assert.equal(captions.children[1].textContent, "");
  fox.click();
  assert.equal(fox.attributes.get("aria-expanded"), "true");
  assert.equal(toolbar.hidden, false);
  quizSwitch.click();
  assert.equal(quizSwitch.attributes.get("aria-checked"), "true");
  assert.equal(captions.children[1].textContent, "");
  media.playTo(10.9);
  assert.equal(panel.hidden, true);

  media.playTo(11.2);
  assert.equal(media.paused, true);
  assert.equal(panel.hidden, false);
  assert.equal(replay.hidden, false);
  assert.equal(start.hidden, true);
  assert.equal(subtitle.textContent, japanese[1].text);
  assert.equal(panel.children[0].textContent, "What does this line mean?");
  assert.deepEqual(choices.children.map(choice => choice.attributes.get("aria-keyshortcuts")), ["1", "2", "3", "4"]);
  for (const guard of [{ repeat: true }, { isComposing: true }, { metaKey: true }]) {
    document.dispatchEvent(Object.assign(new Event("keydown"), { key: "1", ...guard }));
    assert.equal(replay.disabled, false);
  }
  assert.deepEqual(controls, []);
  choices.children.find(choice => texts(choice).includes(translations[1])).click();
  assert.equal(panel.children[0].textContent, "Correct");
  t.mock.timers.tick(2000);
  await flush();
  assert.equal(media.currentTime, 11.2);
  assert.equal(media.paused, false);
  assert.equal(panel.hidden, true);
  assert.equal(replay.hidden, true);
  assert.deepEqual(controls, [["play"]]);

  media.playTo(19.2);
  assert.equal(subtitle.textContent, japanese[2].text);
  replay.click();
  await flush();
  assert.equal(media.currentTime, japanese[2].start);
  assert.equal(media.paused, false);
  media.playTo(19.2);
  assert.equal(subtitle.textContent, japanese[2].text);
  choices.children[0].click();
  quizSwitch.click();
  assert.equal(quizSwitch.attributes.get("aria-checked"), "false");
  assert.equal(panel.hidden, true);
  assert.equal(media.paused, false);
  t.mock.timers.tick(2000);
  await flush();
  assert.deepEqual(controls, [["play"], ["seek", 17], ["play"], ["play"]]);
  media.playTo(26);
  assert.equal(subtitle.textContent, japanese[3].text);
  assert.equal(captions.children[1].textContent, "");
  media.playTo(27.1);
  assert.equal(media.paused, false);
  assert.equal(panel.hidden, true);
  assert.deepEqual(toggles, [true, false]);
});

test("replays the current phrase and advances after showing each answer for two seconds", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { media, controls, captions, subtitle, panel, start, result, choices, replay, resize } = await fixture(t, { native: true });
  captions.bounds = { top: 400, bottom: 445, height: 45 };
  await media.play();
  media.playTo(2);
  assert.equal(subtitle.textContent, japanese[0].text);
  for (const time of [3.2, 11.1]) {
    media.playTo(time);
    assert.equal(media.paused, false);
    assert.equal(panel.hidden, true);
    assert.equal(start.hidden, true);
  }

  media.playTo(19.2);
  await flush();
  assert.equal(media.paused, true);
  assert.equal(media.currentTime, 19.2);
  assert.equal(start.hidden, false);
  assert.equal(panel.hidden, true);
  assert.deepEqual(controls, []);
  await media.play();
  assert.equal(media.paused, true);

  start.click();
  await flush();
  assert.equal(media.paused, false);
  assert.equal(media.currentTime, 1);
  assert.equal(start.hidden, true);
  assert.equal(panel.hidden, true);
  assert.equal(subtitle.textContent, japanese[0].text);

  for (let i = 0; i < 3; i++) {
    assert.equal(media.currentTime, japanese[i].start);
    assert.equal(media.paused, false);
    media.playTo(japanese[i].end - 0.1);
    assert.equal(panel.hidden, true);
    media.playTo(japanese[i].end);
    assert.equal(panel.hidden, false);
    assert.equal(media.paused, true);
    assert.equal(subtitle.textContent, japanese[i].text);
    if (i === 0) {
      assert.equal(panel.style.get("--quiz-panel-offset"), "108px");
      captions.bounds = { top: 290, bottom: 330, height: 40 };
      resize();
      assert.equal(panel.style.get("--quiz-panel-offset"), "218px");
      assert.equal(panel.style.get("--quiz-panel-room"), "274px");
      const currentChoices = choices.children;
      assert.equal(replay.attributes.get("aria-label"), "Replay phrase");
      assert.deepEqual(texts(replay), ["↺"]);
      replay.click();
      await flush();
      assert.equal(media.currentTime, japanese[0].start);
      assert.equal(media.paused, false);
      assert.equal(panel.hidden, true);
      assert.equal(replay.hidden, true);
      currentChoices[0].click();
      media.playTo(japanese[0].end);
      assert.equal(media.paused, true);
      assert.equal(panel.hidden, false);
      assert.equal(replay.hidden, false);
      assert.equal(choices.children, currentChoices);
    }
    const answer = choices.children.find(choice => texts(choice).includes(translations[i]));
    assert.ok(answer);
    const selected = i === 1 ? choices.children.find(choice => choice !== answer) : answer;
    selected.click();
    assert.equal(answer.dataset.result, "correct");
    assert.equal(choices.children.filter(choice => choice.dataset.result === "wrong").length, i === 1 ? 1 : 0);
    if (i === 1) {
      assert.equal(selected.dataset.result, "wrong");
      assert.match(result.textContent, /^Incorrect/u);
      assert.equal(panel.children[0].textContent,
        `You chose ${choices.children.indexOf(selected) + 1}. The answer is ${choices.children.indexOf(answer) + 1}.`);
    }
    assert.equal(replay.disabled, true);
    t.mock.timers.tick(1999);
    assert.equal(media.paused, true);
    assert.equal(panel.hidden, false);
    assert.equal(media.currentTime, japanese[i].end);
    t.mock.timers.tick(1);
    await flush();
  }
  assert.equal(media.paused, false);
  assert.equal(media.currentTime, 19.2);
  assert.equal(panel.hidden, true);
  assert.equal(start.hidden, true);
  assert.deepEqual(controls, [["seek", 1], ["play"], ["seek", 1], ["play"], ["seek", 9], ["play"],
    ["seek", 17], ["play"], ["seek", 19.2], ["play"]]);
});

test("a manual seek clears the old batch and reviews the final partial batch", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { media, subtitle, panel, choices, start } = await fixture(t);
  await media.play();
  media.playTo(3.2);
  media.currentTime = 39;
  media.playTo(43.1);
  assert.equal(panel.hidden, true);
  media.playTo(51.1);
  assert.deepEqual(media.seeks, [39]);
  start.click();
  await flush();
  assert.deepEqual(media.seeks, [39, 41]);
  media.playTo(43);
  assert.equal(subtitle.textContent, japanese[5].text);
  assert.equal(panel.hidden, false);
  choices.children[0].click();
  t.mock.timers.tick(2000);
  await flush();
  media.playTo(51);
  assert.equal(subtitle.textContent, japanese[6].text);
  assert.equal(panel.hidden, false);
  choices.children[0].click();
  t.mock.timers.tick(2000);
  await flush();
  assert.equal(media.paused, false);
  assert.deepEqual(media.seeks, [39, 41, 49, 51.1]);
});

test("seeking during feedback cancels the queued phrase", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { media, start, panel, choices } = await fixture(t);
  await media.play();
  media.playTo(19.2);
  start.click();
  await flush();
  media.playTo(3);
  choices.children[0].click();
  media.currentTime = 31;
  t.mock.timers.tick(2000);
  await flush();
  assert.equal(panel.hidden, true);
  assert.deepEqual(media.seeks, [1, 31]);
});

test("peeking during a question leaves subtitle and scrubber geometry and the answer state alone", async t => {
  let scrubber = Object.assign(new Element(), { bounds: { top: 426, width: 400, height: 6 } });
  const { media, root, captions, subtitle, panel, start, hint, result, resize } = await fixture(t, {
    getScrubber: () => scrubber,
    dictionary: {
      analyze: async lines => lines.map(text => text === japanese[0].text ? {
        parts: [
          { lemma: "山", type: "Noun", units: [{ parts: [{ text: "山", reading: "やま" }], romaji: "yama" }] },
          { units: [
            { parts: [{ text: "は" }], romaji: "wa" },
            { parts: [{ text: "曇", reading: "くも" }, { text: "り" }], romaji: "kumori" },
          ] },
        ],
      } : undefined),
      hint: async () => ({ glosses: ["mountain"] }),
    },
  });
  await media.play();
  media.playTo(19.2);
  start.click();
  await flush();
  media.playTo(3);
  const [mountain, topic, cloudy] = subtitle.children;
  assert.deepEqual(texts(mountain), ["山", "やま", "yama"]);
  assert.deepEqual(texts(topic), ["は", "wa"]);
  assert.deepEqual(texts(cloudy), ["曇", "くも", "り", "kumori"]);
  captions.bounds = { top: 365, bottom: 406, height: 41 };
  subtitle.bounds = captions.bounds;
  subtitle.children[0].bounds = { top: 373, left: 200, width: 40 };
  hint.bounds = { width: 100 };
  resize();
  const offset = panel.style.get("--quiz-panel-offset");
  subtitle.children[0].click();
  await flush();
  assert.equal(hint.hidden, false);
  assert.deepEqual(texts(hint), ["Noun", "0%", "mountain"]);
  const ring = hint.children[0].children[0].children[1];
  assert.equal(ring.title, "Mastery · No score yet");
  assert.equal(ring.attributes.get("aria-label"), "Mastery 0%, no score yet");
  assert.equal(ring.style.get("--quiz-word-mastery"), "0%");
  assert.equal(hint.style.left, "170px");
  assert.equal(hint.style.bottom, "145px");
  panel.bounds = { top: 210, bottom: 357, height: 147 };
  resize();
  assert.equal(hint.dataset.placement, "panel");
  assert.equal(hint.style.bottom, "300px");
  assert.equal(panel.style.get("--quiz-panel-offset"), offset);
  panel.bounds = { top: 38, bottom: 357, height: 319 };
  // The selected word wraps onto a second line. Keep the whole first line visible.
  subtitle.bounds = { top: 280, bottom: 406, height: 126 };
  resize();
  assert.equal(hint.style.bottom, "230px");
  assert.equal(hint.style.get("--quiz-hint-room"), "260px");
  assert.equal(hint.style.left, "170px");
  assert.ok(!captions.children.includes(hint));
  assert.equal(root.style.get("--quiz-caption-floor"), "82px");
  assert.equal(panel.style.get("--quiz-panel-offset"), offset);
  assert.equal(media.currentTime, 3);
  assert.equal(result.textContent, "");
  subtitle.children[0].click();
  assert.equal(hint.hidden, true);
  scrubber = undefined;
  resize();
  assert.equal(root.style.get("--quiz-caption-floor"), "82px");
});

test("returning to a paused tab refreshes the subtitle and open mastery ring", async t => {
  let score = 50;
  const { media, subtitle, hint } = await fixture(t, {
    quizToolbar: { iconUrl: "fox.svg", onToggle() {} },
    masteryScore: identity => identity?.id === "mountain" ? score : undefined,
    dictionary: {
      analyze: async lines => lines.map(() => ({ parts: [
        { lemma: "山", type: "Noun", masteryIdentity: { id: "mountain" },
          units: [{ parts: [{ text: "山", reading: "やま" }], romaji: "yama" }] },
      ] })),
      hint: async () => ({ glosses: ["mountain"] }),
    },
  });
  await media.play();
  media.playTo(2);
  await flush();
  media.pause();
  const [word] = subtitle.children;
  word.click();
  await flush();
  assert.deepEqual(texts(hint), ["Noun", "50%", "mountain"]);
  score = 25;
  document.visibilityState = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(word.style.get("--quiz-word-mastery"), "25%");
  assert.deepEqual(texts(hint), ["Noun", "25%", "mountain"]);
});

test("Netflix activity counts visible words and full expressions once per cue appearance", async t => {
  const activity = [];
  const { media, subtitle } = await fixture(t, {
    quizToolbar: { iconUrl: "fox.svg", onToggle() {} },
    dictionary: {
      analyze: async lines => lines.map(text => text === japanese[0].text ? { parts: [
        { lemma: "山", type: "Noun", masteryReading: "やま", masteryIdentity: { id: "mountain" },
          units: [{ parts: [{ text: "山", reading: "やま" }], romaji: "yama" }] },
        { lemma: "は曇り", type: "Grammar expression",
          units: [{ parts: [{ text: "は曇り" }], romaji: "wa kumori" }] },
      ] } : { parts: [] }),
      hint: async () => ({ glosses: ["cloudy"] }),
      recordActivity: (type, terms, count, meaning) => activity.push([type, terms.map(term => term.word), count, meaning]),
    },
  });
  assert.deepEqual(activity, []);
  await media.play();
  media.playTo(2);
  await flush();
  media.playTo(2.5);
  assert.deepEqual(activity, [["exposure", ["山", "は曇り"], 1, undefined]]);
  const [, expression] = subtitle.children;
  expression.click();
  await flush();
  expression.click();
  assert.deepEqual(activity.slice(1), [
    ["peek", ["は曇り"], undefined, undefined],
    ["meaning", ["は曇り"], 1, "cloudy"],
  ]);
  media.currentTime = 1.5;
  assert.deepEqual(activity.at(-1), ["exposure", ["山", "は曇り"], 1, undefined]);
  assert.equal(activity.length, 4);
});

test("proper-name peeks show only the label even when a mastery identity is present", async t => {
  const { media, subtitle, hint } = await fixture(t, {
    masteryScore: () => 64,
    dictionary: {
      analyze: async lines => lines.map(() => ({ parts: [{
        lemma: "山田", type: "Proper name", masteryIdentity: { id: "yamada" },
        units: [{ parts: [{ text: "山田", reading: "やまだ" }], romaji: "yamada" }],
      }] })),
      hint: async () => ({ glosses: [] }),
    },
  });
  media.playTo(2);
  await flush();
  const [name] = subtitle.children;
  name.click();
  await flush();
  assert.equal(hint.hidden, false);
  assert.deepEqual(texts(hint), ["Proper name"]);
  assert.deepEqual(texts(name), ["山田", "やまだ", "yamada"]);
  assert.equal(name.attributes.get("aria-label"), "山田");
  assert.equal(name.style.has("--quiz-word-mastery"), false);
});

test("the translation expands unique sense groups locally and resets on each peek", async t => {
  const events = [];
  const { media, subtitle, hint } = await fixture(t, { dictionary: {
    analyze: async lines => lines.map(() => ({ parts: [
      { lemma: "目指す", type: "Godan verb", form: "Plain volitional", glossForm: "volitional",
        formation: { role: "whole", stem: "目指そ", ending: "う" },
        units: [{ parts: [{ text: "目指", reading: "めざ" }, { text: "そう" }] }] },
      { lemma: "か", type: "Particle", glossContext: "question", units: [{ parts: [{ text: "か" }] }] },
    ] })),
    hint: async ({ lemma }) => lemma === "か" ? { glosses: ["question", "question"] } : {
      glosses: ["to aim at", "to try for"], formGloss: "let’s aim for",
      meaningGroups: [["let’s aim for", "let’s try for"], ["let’s head for", "let’s go toward"], ["let’s try for"]],
    },
    recordActivity: type => events.push(type),
  } });
  await media.play();
  media.playTo(2);
  await flush();
  const [word, particle] = subtitle.children;
  word.click();
  await flush();
  const [body] = hint.children;
  const [, spelling, meaning] = body.children;
  assert.deepEqual(texts(spelling), ["目指", "めざ", "そ", "う", "す", "→", "そ", "+", "う"]);
  const [toggle, list] = meaning.children;
  assert.equal(toggle.textContent, "let’s aim for");
  assert.equal(toggle.type, "button");
  assert.equal(toggle.attributes.get("aria-controls"), list.id);
  assert.equal(toggle.attributes.get("aria-expanded"), "false");
  assert.equal(list.hidden, true);
  meaning.offsetTop = 90;
  body.scrollHeight = 450;
  body.clientHeight = 100;
  toggle.click();
  assert.equal(body.tabIndex, 0);
  assert.equal(body.scrollTop, 90);
  assert.equal(toggle.attributes.get("aria-expanded"), "true");
  assert.equal(list.hidden, false);
  assert.deepEqual(texts(list), ["let’s try for", "let’s head for · let’s go toward"]);
  toggle.click();
  assert.equal(body.scrollTop, 0);
  assert.equal(list.hidden, true);
  toggle.click();
  assert.equal(events.filter(type => type === "peek").length, 1);
  assert.ok(media.paused);
  particle.click();
  await flush();
  assert.equal(body.children.at(-1).children.length, 0);
  word.click();
  await flush();
  assert.equal(body.children.at(-1).children[1].hidden, true);
});

test("formulas preserve ichidan endings and account for irregular readings", async t => {
  const cases = [
    ["Ichidan verb", "見る", "見よ", "う", "見", "み", ["る", "→", "よう"]],
    ["Irregular verb", "来る", "来", "た", "来", "き", ["くる", "→", "き", "+", "た"]],
    ["Suru verb", "勉強する", "勉強しよ", "う", "勉強", "べんきょう", ["する", "→", "し", "+", "よう"]],
    ["Godan verb", "書く", "書け", "", "書", "か", ["く", "→", "け"]],
  ];
  const parts = cases.map(([type, lemma, stem, ending, text, reading]) => ({
    type, lemma, formation: { role: "whole", stem, ending },
    units: [{ parts: [{ text, reading }, { text: stem.slice(text.length) + ending }] }],
  }));
  const { media, subtitle, hint } = await fixture(t, { dictionary: {
    analyze: async lines => lines.map(() => ({ parts })), hint: async () => ({ glosses: ["test"] }),
  } });
  media.playTo(2);
  await flush();
  for (const [i, row] of cases.entries()) {
    subtitle.children[i].click();
    await flush();
    const [surface, formula] = hint.children[0].children[1].children;
    assert.equal(texts(surface)[1], row[5]);
    assert.deepEqual(texts(formula), row[6]);
  }
});

test("verb peeks retain ruby and match the changed kana and ending to the formula", async t => {
  const { media, subtitle, hint, resize } = await fixture(t, { dictionary: {
    analyze: async lines => lines.map(() => ({ parts: [{
      lemma: "曇る", type: "Godan verb", form: "Plain past", glossForm: "past",
      formation: { role: "whole", stem: "曇っ", ending: "た" },
      lemmaParts: [{ text: "曇", reading: "くも" }, { text: "る" }], masteryReading: "くもる",
      units: [{ parts: [{ text: "曇", reading: "くも" }, { text: "った" }], romaji: "kumotta" }],
    }] })),
    hint: async input => {
      assert.equal(input.glossForm, "past");
      assert.equal(input.reading, "くもる");
      return { formGloss: "clouded over", glosses: ["to cloud over", "to become overcast", "to fog up"], mastery: 64 };
    },
  } });
  media.playTo(2);
  await flush();
  const [word] = subtitle.children;
  word.bounds = { left: 620, top: 23, bottom: 55, width: 65 };
  subtitle.bounds = { top: 15, bottom: 119, height: 104 };
  hint.bounds = { width: 150 };
  hint.children[0].scrollHeight = 86;
  word.click();
  await flush();
  const [header, spelling, meaning] = hint.children[0].children;
  assert.deepEqual(texts(header), ["Godan verb", "Plain past (た-form)", "64%"]);
  assert.equal(header.children[1].attributes.get("aria-label"), "Mastery 64%");
  assert.equal(spelling.lang, "ja");
  const [surface, formula] = spelling.children;
  assert.deepEqual(texts(surface), ["曇", "くも", "っ", "た"]);
  assert.deepEqual(texts(formula), ["る", "→", "っ", "+", "た"]);
  assert.deepEqual(surface.children.map(piece => piece.dataset.tone), ["root", "change", "ending"]);
  assert.deepEqual(formula.children.map(piece => piece.dataset.tone), ["removed", undefined, "change", undefined, "ending"]);
  assert.deepEqual(texts(meaning), ["clouded over"]);
  assert.equal(meaning.children.length, 0);
  assert.equal(hint.dataset.placement, "below");
  assert.equal(hint.style.left, "542px");
  assert.equal(hint.style.top, "129px");
  word.bounds = { ...word.bounds, top: 230, bottom: 262 };
  subtitle.bounds = { top: 205, bottom: 269, height: 64 };
  resize();
  assert.equal(hint.dataset.placement, "above");
  assert.equal(hint.style.bottom, "305px");
  // In a very short window, favor keeping the selected word visible.
  subtitle.bounds = { top: 12, bottom: 485, height: 473 };
  resize();
  assert.equal(hint.style.bottom, "280px");
});

test("conjugated spelling keeps intact ruby when the reading crosses the split", async t => {
  const { media, subtitle, hint } = await fixture(t, { dictionary: {
    analyze: async lines => lines.map(() => ({ parts: [{
      lemma: "運動する", type: "Suru verb",
      formation: { role: "whole", stem: "運", ending: "動した" },
      units: [{ parts: [{ text: "運動", reading: "うんどう" }, { text: "した" }] }],
    }] })),
    hint: async () => ({ glosses: ["to exercise"], formGloss: "exercised" }),
  } });
  media.playTo(2);
  await flush();
  subtitle.children[0].click();
  await flush();
  const [, spelling, meaning] = hint.children[0].children;
  assert.deepEqual(texts(spelling.children[0]), ["運動", "うんどう", "した"]);
  assert.deepEqual(texts(meaning), ["exercised"]);
});

test("Ground truth switches a paused cue instantly and falls back without playback indicators", async t => {
  const { referenceTools } = await import("./netflix-reference.mjs");
  const calls = [];
  let resolveAnalysis;
  const waiting = new Promise(resolve => { resolveAnalysis = resolve; });
  const dictionary = {
    mountReferenceMode: referenceTools([{ ...japanese[0], spans: [
      { start: 0, end: 1, lemma: "山" }, { start: 1, end: 2, lemma: "は", category: "particle" },
      { start: 2, end: 4, lemma: "曇り" },
    ] }]),
    analyze: async texts => {
      await waiting;
      return texts.map(text => ({ parts: [{ lemma: "雲", units: [{ parts: [{ text }] }] }] }));
    },
    hint: async ({ lemma }) => { calls.push(lemma); return { glosses: ["test"] }; },
  };
  const { media, subtitle, captions, toolbarControls, hint } = await fixture(t, {
    quizToolbar: { iconUrl: "fox", onToggle() {} }, dictionary,
  });
  const toolbar = toolbarControls.children[1];
  const toggle = toolbar.children.find(node => node.textContent === "Ground truth");
  assert.deepEqual(texts(toolbar), ["Quiz", "Ground truth"]);
  assert.equal(toggle.attributes.get("aria-checked"), "false");
  media.currentTime = 2;
  toggle.click();
  assert.equal(toggle.attributes.get("aria-checked"), "true");
  assert.equal(subtitle.children.length, 3);
  assert.equal(captions.children.length, 2);
  resolveAnalysis();
  await flush();
  assert.equal(subtitle.children.length, 3);
  assert.equal(subtitle.children[1].dataset.differs, undefined);
  assert.equal(subtitle.children[1].title, undefined);
  subtitle.children[1].click();
  await flush();
  assert.deepEqual(calls, ["は"]);
  assert.equal(hint.hidden, false);
  assert.deepEqual(texts(hint).filter(text => text !== "0%"), ["Particle", "test"]);
  toggle.click();
  assert.equal(hint.hidden, true);
  assert.equal(subtitle.children.length, 1);
  subtitle.children[0].click();
  await flush();
  assert.deepEqual(calls, ["は", "雲"]);
  assert.equal(media.currentTime, 2);
  toggle.click();
  media.currentTime = 10;
  await flush();
  assert.equal(subtitle.children.length, 1);
  assert.equal(captions.children.length, 2);
  assert.deepEqual(texts(toolbar), ["Quiz", "Ground truth"]);
  subtitle.children[0].click();
  await flush();
  assert.deepEqual(calls, ["は", "雲", "雲"]);
});

test("reviewed phrase-only text uses the word underline and opens the full phrase", async t => {
  const { referenceTools } = await import("./netflix-reference.mjs");
  const cue = { ...japanese[0], text: "見に行く" };
  const calls = [];
  const { media, subtitle, toolbarControls } = await fixture(t, {
    japaneseCues: [cue],
    quizToolbar: { iconUrl: "fox", onToggle() {} },
    dictionary: {
      mountReferenceMode: referenceTools([{ ...cue, spans: [
        { start: 0, end: 1, lemma: "見る" }, { start: 2, end: 4, lemma: "行く" },
        { start: 0, end: 4, lemma: "見に行く" },
      ] }]),
      analyze: async lines => lines.map(() => ({ parts: [
        { units: [{ parts: [{ text: "見", reading: "み" }], romaji: "mi" }] },
        { units: [{ parts: [{ text: "に" }], romaji: "ni" }] },
        { units: [{ parts: [{ text: "行", reading: "い" }, { text: "く" }], romaji: "iku" }] },
      ] })),
      hint: async query => { calls.push(query); return { glosses: ["go to see"] }; },
    },
  });
  media.currentTime = 2;
  await flush();
  toolbarControls.children[1].children.find(node => node.textContent === "Ground truth").click();
  assert.equal(subtitle.children.length, 1);
  const [whole, left, gap, right] = subtitle.children[0].children;
  assert.equal(whole.className, "live-quiz-phrase");
  assert.deepEqual([left, gap, right].map(control => control.className), Array(3).fill("live-quiz-word"));
  assert.equal(subtitle.style.has("--quiz-overlap-lanes"), false);
  assert.deepEqual(texts(gap), ["に", "ni"]);
  assert.equal(gap.attributes.get("aria-label"), whole.attributes.get("aria-label"));
  gap.click();
  await flush();
  assert.deepEqual(calls.map(call => [call.lemma, call.context.surface]), [["見に行く", "見に行く"]]);
});

test("reviewed shared connectors have separate underline and whole-phrase controls", async t => {
  const { referenceTools } = await import("./netflix-reference.mjs");
  const cue = { ...japanese[0], text: "庭で咲いても" };
  const calls = [];
  const { media, subtitle, toolbarControls, hint } = await fixture(t, {
    japaneseCues: [cue],
    quizToolbar: { iconUrl: "fox", onToggle() {} },
    dictionary: {
      mountReferenceMode: referenceTools([{ ...cue, spans: [
        { start: 0, end: 1, lemma: "庭" }, { start: 1, end: 2, lemma: "で", category: "particle" },
        { start: 2, end: 5, lemma: "咲く" }, { start: 4, end: 6, lemma: "ても" },
        { start: 2, end: 6, lemma: "咲いても", gloss: "even if it blooms" },
      ] }]),
      hint: async query => { calls.push(query); return { glosses: ["test"] }; },
    },
  });
  media.currentTime = 2;
  const toggle = toolbarControls.children[1].children.find(node => node.textContent === "Ground truth");
  toggle.click();
  const [, , phrase, overlap] = subtitle.children;
  const [whole, verb] = phrase.children;
  assert.equal(whole.attributes.get("aria-label"), "Phrase: 咲いても");
  assert.equal(verb.attributes.get("aria-label"), "咲いて");
  assert.equal(overlap.attributes.get("aria-label"), "ても");
  assert.equal(overlap.className, "live-quiz-overlap");
  assert.equal(overlap.style.get("--quiz-overlap-lane"), 1);
  assert.equal(subtitle.style.get("--quiz-overlap-lanes"), 1);
  assert.deepEqual(subtitle.children.flatMap(texts), ["庭", "で", "咲いて", "も"]);
  whole.click();
  assert.ok(texts(hint).includes("even if it blooms"));
  verb.click();
  overlap.click();
  await flush();
  assert.deepEqual(calls.map(call => [call.lemma, call.context.surface]), [["咲く", "咲いて"], ["ても", "ても"]]);
});

test("reviewed ranges without a competing underline use the primary row", async t => {
  const { referenceTools } = await import("./netflix-reference.mjs");
  const cue = { ...japanese[0], text: "庭に落葉がある" };
  const { media, subtitle, toolbarControls } = await fixture(t, {
    japaneseCues: [cue],
    quizToolbar: { iconUrl: "fox", onToggle() {} },
    dictionary: {
      mountReferenceMode: referenceTools([{ ...cue, spans: [
        { start: 0, end: 1, lemma: "庭" }, { start: 2, end: 3, lemma: "落" },
        { start: 5, end: 7, lemma: "ある" },
      ] }]),
      analyze: async lines => lines.map(() => ({ parts: [
        { units: [{ parts: [{ text: "庭に" }] }] },
        { units: [{ parts: [{ text: "落葉", reading: "らくよう" }], romaji: "rakuyou" }] },
        { units: [{ parts: [{ text: "がある" }] }] },
      ] })),
    },
  });
  media.currentTime = 2;
  await flush();
  toolbarControls.children[1].children.find(node => node.textContent === "Ground truth").click();
  const overlap = subtitle.children.at(-1);
  assert.equal(overlap.attributes.get("aria-label"), "落");
  assert.equal(overlap.style.get("--quiz-overlap-lane"), 0);
  assert.equal(subtitle.style.get("--quiz-overlap-lanes"), 0);
  assert.ok(texts(subtitle).includes("らくよう"));
});

test("peeking during a Netflix question records an assisted outcome once without dialogue", async t => {
  const activity = [];
  const { media, toolbarControls, subtitle, choices } = await fixture(t, {
    quizToolbar: { iconUrl: "fox.svg", onToggle() {} },
    dictionary: {
      analyze: async lines => lines.map(() => ({ parts: [
        { lemma: "山", type: "Noun", masteryReading: "やま",
          units: [{ parts: [{ text: "山", reading: "やま" }], romaji: "yama" }] },
      ] })),
      hint: async () => ({ glosses: ["mountain"] }),
      recordActivity: (type, terms) => activity.push([type, terms]),
    },
  });
  await media.play();
  media.playTo(2);
  toolbarControls.children[1].children[0].click();
  await flush();
  media.playTo(3.2);
  await flush();
  subtitle.children[0].click();
  const choice = choices.children.find(button => texts(button).includes(translations[0]));
  choice.click();
  choice.click();
  const outcomes = activity.filter(([type]) => type.startsWith("assisted"));
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0][0], "assistedCorrect");
  assert.deepEqual(outcomes[0][1].map(term => term.word), ["山"]);
  assert.ok(!JSON.stringify(outcomes).includes(translations[0]));
});

test("lookup separates usage, readings and word parts and preserves a recorded zero", async t => {
  const part = (lemma, type, extra) => ({ lemma, type, units: [{ parts: [{ text: lemma }] }], ...extra });
  const { media, subtitle, hint } = await fixture(t, { dictionary: {
    analyze: async lines => lines.map(() => ({ parts: [
      part("山", "Noun", { masteryReading: "さん" }),
      part("は", "Particle", { glossContext: "topic" }),
      part("曇り", "Compound"),
    ] })),
    hint: async ({ lemma }) => lemma === "山" ? { glosses: ["mountain", "mountain", "peak"], lookupReading: "やま", mastery: 0 }
      : lemma === "は" ? { glosses: ["as for… (marks the topic or a contrast)"] }
      : { componentGlosses: [{ written: "曇", gloss: "cloud" }] },
  } });
  media.playTo(2);
  await flush();
  const [noun, particle, compound] = subtitle.children;
  noun.click();
  await flush();
  assert.deepEqual(texts(hint), ["Noun", "Dictionary reading ", "やま", "0%", "mountain", "peak"]);
  assert.equal(hint.children[0].children[0].children[1].title, "Mastery 0%");
  const [toggle, alternatives] = hint.children[0].children.at(-1).children;
  assert.equal(alternatives.hidden, true);
  toggle.click();
  assert.equal(alternatives.hidden, false);
  assert.deepEqual(texts(alternatives), ["peak"]);
  particle.click();
  await flush();
  assert.deepEqual(texts(hint), ["Particle", "0%", "as for…", "marks the topic or a contrast"]);
  compound.click();
  await flush();
  assert.deepEqual(texts(hint), ["Compound", "0%", "Word parts", "曇", "cloud"]);
});

test("lookup distinguishes loading, a missing entry and a failed request, ignoring stale replies", async t => {
  let finish;
  const { media, subtitle, hint } = await fixture(t, { dictionary: {
    analyze: async lines => lines.map(() => ({ parts: ["山", "は", "曇り"].map(lemma =>
      ({ lemma, units: [{ parts: [{ text: lemma }] }] })) })),
    hint: async ({ lemma }) => {
      if (lemma === "山") return new Promise(resolve => { finish = resolve; });
      if (lemma === "は") return { glosses: [] };
      throw new Error("offline");
    },
  } });
  media.playTo(2);
  await flush();
  const [pending, missing, failed] = subtitle.children;
  pending.click();
  assert.equal(texts(hint).at(-1), "Looking up…");
  missing.click();
  await flush();
  assert.equal(texts(hint).at(-1), "No dictionary entry found.");
  failed.click();
  await flush();
  finish({ glosses: ["mountain"] });
  await flush();
  assert.equal(texts(hint).at(-1), "Lookup failed. Reopen to retry.");
});

test("Ground truth presents the selected negative form without rerunning the live hint", async t => {
  const { referenceTools } = await import("./netflix-reference.mjs");
  const cue = { ...japanese[0], text: "届かない" };
  const lookup = { start: 0, end: 4, lemma: "届く", reference: {
    dictionaryReading: "とどく", surfaceReading: "とどかない", parts: [{ text: "届", reading: "とど" }, { text: "かない" }],
    glosses: ["to arrive"], type: "Godan verb", form: "Plain negative", meaning: "will not arrive",
  } };
  let queries = 0;
  const { media, subtitle, toolbarControls, hint } = await fixture(t, {
    japaneseCues: [cue], quizToolbar: { iconUrl: "fox", onToggle() {} },
    dictionary: {
      mountReferenceMode: referenceTools([{ ...cue, spans: [lookup] }]),
      analyze: async () => [{ parts: [{ lemma: "届く", units: [{ parts: [{ text: cue.text }] }] }] }],
      hint: async () => { queries++; return { glosses: ["live"] }; },
    },
  });
  media.currentTime = 2;
  await flush();
  const toggle = toolbarControls.children[1].children.find(node => node.textContent === "Ground truth");
  toggle.click();
  assert.ok(texts(subtitle).includes("todokanai"));
  subtitle.children[0].click();
  await flush();
  assert.equal(queries, 0);
  for (const text of ["Plain negative", "will not arrive"]) assert.ok(texts(hint).includes(text));
  assert.ok(!texts(hint).includes("to arrive"));
  toggle.click();
  subtitle.children[0].click();
  await flush();
  assert.equal(queries, 1);
  assert.ok(texts(hint).includes("live"));
});
