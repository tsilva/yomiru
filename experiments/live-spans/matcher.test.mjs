import assert from "node:assert/strict";
import test from "node:test";
import { createSpanMatcher } from "./matcher.mjs";

const word = 1 | 2;
const expression = 4;
const functionWord = 8;
const ichidan = 16;
const godan = 32;
const verbalNoun = 1024;
const counter = 2048;
const analyze = createSpanMatcher({ version: 1, forms: {
  "気": word, "を": functionWord,
  "つける": word | ichidan, "気をつける": word | expression | ichidan,
  "走る": word | godan, "読む": word | godan, "泳ぐ": word | godan,
  "発表": word | verbalNoun, "と": functionWord, "冊": functionWord | counter,
  "帰る": word | godan, "いく": word | godan, "ない": word,
} });

function highlights(text, spans) {
  return spans.map(({ start, end, lemma }) => [text.slice(start, end), lemma]);
}

test("keeps a dictionary expression whole through inflection and retains component alternatives", () => {
  const text = "📚 気をつけて。";
  const result = analyze(text);
  const phrase = result.selected.find(span => span.lemma === "気をつける");
  assert.deepEqual([phrase.start, phrase.end], [3, 8]);
  assert.equal(text.slice(phrase.start, phrase.end), "気をつけて");
  assert.ok(result.candidates.some(span => span.lemma === "気"));
  assert.ok(result.candidates.some(span => span.lemma === "つける"));
});

test("uses productive rules for full polite, voiced-past, and passive forms", () => {
  const text = "読みませんでした。泳いだ。発表されました。";
  assert.deepEqual(highlights(text, analyze(text).selected), [
    ["読みませんでした", "読む"], ["泳いだ", "泳ぐ"], ["発表されました", "発表する"],
  ]);
});

test("matches a number with a dictionary counter and leaves grammar independent", () => {
  const text = "3冊。帰るわけにはいかない。";
  const result = analyze(text);
  assert.ok(highlights(text, result.selected).some(([span]) => span === "3冊"));
  assert.ok(highlights(text, result.selected).some(([span]) => span === "帰る"));
  assert.ok(result.grammar.some(({ start, end, pattern }) => (
    pattern === "situational-inability" && text.slice(start, end) === "わけにはいかない"
  )));
});

test("keeps near-best alternatives bounded and preserves cue breaks", () => {
  const text = "気をつけて。走った。";
  const result = analyze(text);
  assert.ok(result.alternatives.every(span => span.gap >= 0 && span.gap <= 4));
  assert.ok(result.candidates.every(span => !text.slice(span.start, span.end).includes("。")));
  assert.deepEqual(analyze(""), { selected: [], alternatives: [], grammar: [], candidates: [] });
  assert.throws(() => analyze("走".repeat(513)), RangeError);
});

test("the optional ranker scores features without changing the base selection", () => {
  const index = { version: 1, forms: { "読む": word | godan } };
  const base = createSpanMatcher(index);
  const ranked = createSpanMatcher(index, { version: 1, weights: Array(40).fill(0) });
  const result = ranked("読みました。");
  assert.deepEqual(result.selected, base("読みました。").selected);
  assert.ok(result.practiceCandidates.length);
  assert.ok(result.practiceCandidates.every(span => span.referenceScore === 0.5));
  assert.throws(() => createSpanMatcher(index, { version: 1, weights: [1] }), TypeError);
});

test("worker loads the index once and processes a three-cue window", async () => {
  const replies = [];
  let handler;
  globalThis.self = {
    addEventListener(type, receive) {
      assert.equal(type, "message");
      handler = receive;
    },
    postMessage: reply => replies.push(reply),
  };
  try {
    await import("./worker.mjs");
    const index = JSON.stringify({ version: 1, forms: { "読む": word | godan } });
    const indexUrl = "data:application/json," + encodeURIComponent(index);
    await handler({ data: { id: 1, type: "init", indexUrl } });
    assert.deepEqual(replies.pop(), { id: 1, type: "ready" });
    await handler({ data: { id: 2, type: "analyze", cues: ["読んだ", "読んで", "読みます"] } });
    const { id, results } = replies.pop();
    assert.equal(id, 2);
    assert.deepEqual(results.map(result => result.selected[0].lemma), ["読む", "読む", "読む"]);
    await handler({ data: { id: 3, type: "analyze", cues: ["", "", "", ""] } });
    assert.equal(replies.pop().type, "error");
  } finally {
    delete globalThis.self;
  }
});
