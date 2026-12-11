import assert from "node:assert/strict";
import test from "node:test";
import { activeCaption, buildQuestions, episodeNames, pairCaptions, parseCaptions } from "./cues.mjs";

const cue = (start, end, text) => ({ start, end, text });

test("parses SRT and WebVTT and keeps source timing through display cleanup", () => {
  assert.deepEqual(parseCaptions("\uFEFF1\r\n00:00:01,010 --> 00:00:02,040\r\n（話者）<i>本を読む。</i>\r\n"),
    [cue(1.01, 2.04, "本を読む。")]);
  assert.deepEqual(parseCaptions("WEBVTT\n\n00:01.100 --> 00:02.500 align:start\nCats &amp; dogs\n"),
    [cue(1.1, 2.5, "Cats & dogs")]);
});

test("keeps WebVTT furigana separate and rebases ranges after speaker and whitespace cleanup", () => {
  const vtt = "WEBVTT\n\n00:01.100 --> 00:02.500\n （話者） 🐦<ruby>冊<rt>さつ</rt>本<rt>ほん</rt></ruby>だ。\n";
  assert.deepEqual(parseCaptions(vtt), [{
    start: 1.1, end: 2.5, text: "🐦冊本だ。",
    ruby: [{ start: 2, end: 3, reading: "さつ" }, { start: 3, end: 4, reading: "ほん" }],
  }]);
});

test("groups adjacent splits and rejects incomplete or unmatched English coverage", () => {
  const ja = [cue(0, 1, "本を"), cue(1, 2, "読んで。"), cue(5, 9, "明日の会議に遅れる。"), cue(10, 11, "また会おう。")];
  const en = [cue(0, 2, "Read the book."), cue(6, 6.4, "The meeting.")];
  assert.deepEqual(pairCaptions(ja, en), [{ start: 0, end: 2, japanese: "本を\n読んで。", english: "Read the book." }]);
});

test("prefers three distinct choices of the same kind and fills sparse sets with nearby lines", () => {
  const sayings = ["Where is my blue book?", "What is inside that bag?", "Who brought their lunch?",
    "When did the shop open?", "Where is my blue book?", "Please close the door."];
  const data = sayings.map((english, i) => ({ start: i * 10, end: i * 10 + 3,
    japanese: "本はどこにあるの？", english }));
  const questions = buildQuestions(data);
  assert.equal(questions.length, 6);
  for (const row of questions) {
    assert.equal(new Set(row.choices).size, 4);
    assert.equal(row.choices[row.correct], row.english);
    assert.ok(row.choices.filter(choice => choice.endsWith("?")).length >= 3);
  }
  assert.deepEqual(buildQuestions(data.slice(0, 3)), []);
  assert.deepEqual(activeCaption([cue(0, 2, "先"), cue(1, 4, "次")], 1.5).map(row => row.text), ["先", "次"]);
});

test("keeps matched one-word dialogue and skips filler replies", () => {
  const data = ["Sorry!", "Stop right there!", "Goodbye!", "Wait!", "Yeah."].map((english, i) => ({
    start: i * 10, end: i * 10 + 3, japanese: "待って！", english,
  }));
  const questions = buildQuestions(data);
  assert.equal(questions.length, 4);
  assert.ok(questions.every(row => !row.choices.includes("Yeah.")));
});

test("name evidence is track-local and needs a speaker, introduction or repeated title", () => {
  const hints = episodeNames(["僕の名前は ぽにゃる", "ミレナさん、こちらへ", "ミレナさん、どうぞ",
    "ルシカさん、待って", "（風の音）", "「こなつ」と書く"], "<p>（かのぴ）行こう</p>");
  assert.deepEqual(new Set(hints), new Set(["ぽにゃる", "ミレナ", "かのぴ"]));
  assert.deepEqual(episodeNames(["かのぴは来ない", "ルシカさん、こんばんは"]), []);
});
