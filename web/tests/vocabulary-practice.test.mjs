import assert from "node:assert/strict";
import test from "node:test";
import { gradePracticeCard, markPracticeTaught, masteryAt, nextPracticeCards, practiceCards, presentPracticeCard,
  recallReviewDue, selectionPracticeStats, upgradePracticeProgress } from "../src/vocabulary-practice.mjs";
import { createSubtitlePractice, createSubtitleRetries, episodeStopAt, japaneseRecallQuestion, nextPhraseQuestion,
  quizChatQuestion, subtitleOccurrence, subtitlePhraseQuestion } from "../src/vocabulary-quiz.mjs";
import { createPracticePageCache, deckPracticeStats, episodePracticePhrases, episodeShuffleCues, toPracticeCard }
  from "../src/practice-deck.mjs";
import { reviewedVocabularyProgress, vocabularyProgressForWords } from "../src/library-mastery.mjs";

const day = 86_400_000;
const raw = (id, reading, meaning, count = 1) => ({ id, word: reading, reading, romaji: "kana",
  meanings: meaning ? [meaning] : [], count });
const shared = raw("shared", "みる", "to see", 30);
const [card] = practiceCards([shared]);

test("chat cards capture the displayed target and choices for both subtitle directions and verb forms", () => {
  const phrase = { japanese: "🎵海を見た。", japaneseTargets: [[1, 2]], translation: "I saw the ocean." };
  const example = ["cue-1", "🎵うみをみた。", "umi o mita", 1, 3, 0, 3];
  const meanings = ["ocean", "river", "lake", "rain"];
  const readings = ["みた", "みる", "みて", "みない"];
  const target = { written: phrase.japanese, kana: example[1], romaji: example[2] };
  assert.deepEqual(quizChatQuestion({ id: "q1", phrase, word: 0, example, choices: meanings.map(meaning => ({ meaning })) }, phrase.japanese),
    { id: "q1", prompt: "うみ", line: "🎵うみをみた。", choices: meanings, toKana: false,
      readings: { ...target, targets: [[1, 2], [1, 3], [0, 3]] } });
  assert.deepEqual(quizChatQuestion({ id: "q2", phrase, example, englishTarget: [10, 15],
    choices: readings.map(kana => ({ kana })) }, phrase.japanese),
  { id: "q2", prompt: "ocean", line: phrase.translation, choices: readings, toKana: true, readings: target });
  const verb = { written: "見る", kana: "みる", romaji: "miru" };
  assert.deepEqual(quizChatQuestion({ id: "q3", conjugation: { prompt: verb, label: "Past" }, choices: readings.map(kana => ({ kana })) }),
    { id: "q3", prompt: "みる", label: "Past", choices: readings, toKana: true, readings: verb });
});

test("episode seeking snaps to the nearest subtitle and includes zero and the last stop", () => {
  const stops = [[0, "c00001", null], [15_000, "c00002", [1, "c00001"]],
    [35_000, "c00003", [1, "c00002"]]];
  assert.equal(episodeStopAt(stops, 0), stops[0]);
  assert.equal(episodeStopAt(stops, 7_500), stops[0]);
  assert.equal(episodeStopAt(stops, 7_501), stops[1]);
  assert.equal(episodeStopAt(stops, 90_000), stops[2]);
});

test("episode shuffle keeps every reviewed cue addressable through its existing page cursor", () => {
  const cues = Array.from({ length: 49 }, (_, index) => `c${String(index + 1).padStart(5, "0")}`);
  const stops = [[3000, cues[0], null], [3300, cues[24], [1, cues[23]]]];
  const queued = episodeShuffleCues({ timeline: { cues, stops }, phrases: [], next: [1, cues[23]] });
  assert.deepEqual(queued.map(({ cue }) => cue), cues);
  assert.deepEqual(queued[23], { cue: cues[23], after: null });
  assert.deepEqual(queued[24], { cue: cues[24], after: [1, cues[23]] });
  assert.deepEqual(queued[48], { cue: cues[48], after: [1, cues[47]] });
  assert.deepEqual(episodeShuffleCues({ timeline: { stops } }), [queued[0], queued[24]]);
  assert.deepEqual(episodeShuffleCues({ phrases: [{ cue: `source:${cues[0]}` }] }), [queued[0]]);
  assert.deepEqual(episodeShuffleCues({ phrases: [], next: [1, cues[23]] }), []);
});

test("shuffle preloads a bounded set of pages and shares in-flight reads with foreground requests", async () => {
  const requested = [];
  const cache = createPracticePageCache(after => new Promise((resolve, reject) => {
    requested.push({ after, resolve, reject });
  }));
  const cues = [null, [1, "c00024"], [1, "c00048"], [1, "c00072"]].map(after => ({ after }));
  cache.preload([cues[0], ...cues]);
  const first = cache.get(null);
  assert.equal(first, cache.get(null));
  await Promise.resolve();
  assert.deepEqual(requested.map(({ after }) => after), cues.slice(0, 3).map(({ after }) => after));

  requested[0].resolve({ phrases: ["first"] });
  assert.deepEqual(await first, { phrases: ["first"] });
  await cache.get(null);
  const failed = cache.get(cues[1].after);
  requested[1].reject(new Error("temporary failure"));
  await assert.rejects(failed, /temporary failure/);
  const retried = cache.get(cues[1].after);
  requested[2].resolve({ phrases: ["third"] });
  await Promise.resolve();
  assert.equal(requested.length, 4);
  requested[3].resolve({ phrases: ["second"] });
  assert.deepEqual(await retried, { phrases: ["second"] });
});

test("Japanese recall uses the reviewed form and rejects homophones, synonyms and words visible in the cue", () => {
  const phrase = { cue: "cue-1", japanese: "🎵海を見た。", kana: "🎵うみをみた。", romaji: "umi o mita",
    japaneseTargets: [[1, 2]], targets: [["sea", 1, 3, 0, 3, ["the sea", "the river"]]],
    peeks: [["see", "saw"]] };
  const cards = practiceCards([
    ["sea", "海", "うみ", "umi", "the sea"], ["river", "川", "かわ", "kawa", "the river"],
    ["lake", "湖", "みずうみ", "mizuumi", "lake"], ["pond", "池", "いけ", "ike", "pond"],
    ["synonym", "海原", "うなばら", "unabara", "the sea"], ["homophone", "産み", "うみ", "umi", "birth"],
    ["see", "見た", "みた", "mita", "saw"], ["id", "ID", "アイディー", "aidii", "identification"],
  ].map(([id, word, reading, romaji, meaning]) => ({ id, word, reading, romaji, meanings: [meaning], pos: "名詞", count: 1 })));
  const question = { questionType: "word-meaning", phrase, word: 0, card: cards[0] };
  const deck = { phrases: [phrase], cards, supplemental: new Map(cards.map(candidate => [candidate.id, candidate])) };
  const recall = japaneseRecallQuestion(question, deck);
  assert.equal(recall.meaning, "the sea");
  assert.deepEqual(recall.writtenSpan, [1, 2]);
  assert.deepEqual(recall.choices.map(choice => choice.id).sort(), ["lake", "pond", "river", "sea"]);
  assert.deepEqual(recall.choices.find(choice => choice.id === "sea"), { id: "sea", kana: "うみ", romaji: "umi", written: "海" });
  assert.equal(japaneseRecallQuestion({ ...question, questionType: "verb-form" }, deck), null);
  assert.equal(japaneseRecallQuestion(question, { ...deck, supplemental: new Map() }), null);

  const unaligned = japaneseRecallQuestion({ ...question, phrase: { ...phrase, japaneseTargets: [[1, 20]] } }, deck);
  assert.equal(unaligned.writtenSpan, undefined);
  assert.equal(unaligned.choices.find(choice => choice.id === "sea").kana, "うみ");
});

test("phrase translation keeps cue order and offers four distinct pairs in either direction", () => {
  const first = { cue: "c1", japanese: "月が見える。", kana: "つきがみえる。", romaji: "tsuki ga mieru", translation: "I can see the moon." };
  const duplicateEnglish = { cue: "c2", japanese: "月が見えます。", kana: "つきがみえます。", romaji: "tsuki ga miemasu", translation: "I can see the moon!" };
  const duplicateJapanese = { ...first, cue: "c3", translation: "The moon is visible." };
  const unpaired = { cue: "c4", japanese: "窓を開ける。", translation: "Open the window." };
  const second = { cue: "c5", japanese: "静かな夜だ。", kana: "しずかなよるだ。", romaji: "shizuka na yoru da", translation: "It's a quiet night." };
  const third = { cue: "c6", japanese: "風が止んだ。", kana: "かぜがやんだ。", romaji: "kaze ga yanda", translation: "The wind died down." };
  const fourth = { cue: "c7", japanese: "灯りを消した。", kana: "あかりをけした。", romaji: "akari o keshita", translation: "I turned off the light." };
  const deck = { phrases: [first, duplicateEnglish, duplicateJapanese, unpaired, second, third], previousPhrases: [fourth] };

  const japanesePrompt = subtitlePhraseQuestion(deck, 0, false);
  assert.equal(japanesePrompt.phrase, first);
  assert.equal(japanesePrompt.englishFirst, false);
  assert.deepEqual(japanesePrompt.choices.map(({ id }) => id).sort(), ["c1", "c5", "c6", "c7"]);
  const englishPrompt = subtitlePhraseQuestion(deck, 3, true);
  assert.equal(englishPrompt.phrase, second);
  assert.equal(englishPrompt.englishFirst, true);
  assert.equal(englishPrompt.choices.filter(({ written }) => written === second.japanese).length, 1);
  assert.ok(englishPrompt.choices.every(({ kana, romaji }) => kana && romaji));
  assert.equal(subtitlePhraseQuestion(deck, 4, false, phrase => phrase === second).phrase, third);
  assert.equal(subtitlePhraseQuestion(deck, 3, false, undefined, 4), null);
  assert.equal(subtitlePhraseQuestion(deck, 3, false, undefined, 5).phrase, second);
  assert.equal(subtitlePhraseQuestion({ phrases: [first, duplicateEnglish, duplicateJapanese] }, 0, false), null);
});

test("disabled question formats keep their pending misses until re-enabled", () => {
  const retries = createSubtitleRetries();
  const word = { occurrence: "first", format: "choices", missedChoices: ["one"] };
  const recall = { occurrence: "second", format: "japanese", missedChoices: ["two"] };
  retries.record(word, false, 1);
  retries.record(recall, false, 2);

  const recallOnly = question => question.format === "japanese";
  assert.equal(retries.next(3, false, recallOnly), undefined);
  assert.deepEqual(retries.next(4, false, recallOnly), recall);
  retries.record(recall, true, 4);
  assert.equal(retries.next(4, true, recallOnly), undefined);
  assert.deepEqual(retries.next(4, true), word);
});

function review(previous, at, { correct = true, choices = 4, spaced = true, delayed = false, answer = card } = {}) {
  const { word, event } = presentPracticeCard(answer, previous, `appearance-${at}`, at);
  return gradePracticeCard(word, event, { correct, choices, spaced, review: delayed, at });
}

test("shared mastery survives a selection change and overlaps count once", () => {
  const eva = practiceCards([shared, raw("eva", "まつ", "to wait")]);
  const onePiece = practiceCards([shared, raw("one-piece", "ふね", "ship"), raw("missing", "なに", "")]);
  const both = practiceCards([shared, raw("eva", "まつ", "to wait"), shared, raw("one-piece", "ふね", "ship")]);
  let word;
  for (const elapsedDays of [0, 1, 4, 11, 25, 55]) word = review(word, elapsedDays * day, { delayed: elapsedDays > 0 });
  const progress = new Map([[word.id, word]]);
  const now = 55 * day;
  const score = masteryAt(word, now);
  assert.deepEqual(selectionPracticeStats(eva, progress, now), { mastery: score / 2, introduced: 1, mastered: 1, total: 2 });
  assert.deepEqual(selectionPracticeStats(onePiece, progress, now), { mastery: score / 2, introduced: 1, mastered: 1, total: 2 });
  assert.deepEqual(selectionPracticeStats(both, progress, now), { mastery: score / 3, introduced: 1, mastered: 1, total: 3 });
  assert.deepEqual(selectionPracticeStats([], progress, now), { mastery: 0, introduced: 0, mastered: 0, total: 0 });
  const decayed = selectionPracticeStats(both, progress, now + day);
  assert.ok(decayed.mastery < 100 / 3);
  assert.equal(decayed.mastered, 1);
  const changed = practiceCards([raw("shared", "みる", "to look at")]);
  assert.equal(selectionPracticeStats(changed, progress, now).mastered, 0);
});

test("vocabulary coverage includes unanswered appearances and counts mastery inside introduced words", () => {
  const words = new Set(["unseen", "shown", "known", "shared"]);
  const progress = new Map([
    ["shown", { lastSeenAt: 0, halfLife: 0, stage: 0 }],
    ["known", { halfLife: 16, stage: 4, updatedAt: 0 }],
    ["shared", { halfLife: 32, stage: 5, updatedAt: 0 }],
    ["outside", { halfLife: 32, stage: 5, updatedAt: 0 }],
  ]);
  assert.deepEqual(vocabularyProgressForWords(words, progress), { total: 4, introduced: 3, mastered: 1 });
  const membership = new Map([["shown", "2"], ["known", "2"], ["shared", "2"], ["outside", "0"]]);
  const { mastery, ...deck } = deckPracticeStats(4, membership, progress, 0);
  assert.ok(mastery > 0);
  assert.deepEqual(deck, vocabularyProgressForWords(words, progress));
  membership.set("shared", "1");
  const revised = deckPracticeStats(4, membership, progress, 0);
  assert.equal(revised.introduced, 3);
  assert.equal(revised.mastered, 0);
});

test("reviewed progress counts each word once and credits mastery only for a current definition", () => {
  const first = [["shared", "ねこ", ["cat"]], ["new", "いぬ", ["dog"]]];
  const second = [["shared", "ねこ", ["kitty"]], ["extra", "さかな", ["fish"]]];
  const progress = new Map([
    ["shared", { readingKey: "ねこ", meaningKey: "kitty", lastSeenAt: 0, stage: 5 }],
    ["extra", { readingKey: "さかな", meaningKey: "fish", lastSeenAt: 0, stage: 0 }],
    ["withdrawn", { lastSeenAt: 0, stage: 5 }],
  ]);
  assert.deepEqual(reviewedVocabularyProgress(first, progress), { introduced: 1, mastered: 0, total: 2 });
  assert.deepEqual(reviewedVocabularyProgress(second, progress), { introduced: 2, mastered: 1, total: 2 });
  assert.deepEqual(reviewedVocabularyProgress([...first, ...second], progress), { introduced: 2, mastered: 1, total: 3 });
});

test("first recognition seeds the curve while repeats cannot inflate or refresh it", () => {
  for (const setup of [{ choices: 1 }, { spaced: false }, { correct: false }, { delayed: true }]) {
    assert.equal(masteryAt(review(undefined, 0, setup), 0), 0);
  }
  let word = review(undefined, day);
  const first = masteryAt(word, day);
  assert.equal(Math.round(first), 9);
  for (let repeat = 1; repeat <= 120; repeat++) word = review(word, day + repeat * 30_000);
  assert.equal(masteryAt(word, day), first);
  word = review(word, 3 * day);
  assert.equal(word.halfLife, 2);
  assert.equal(masteryAt(word, 3 * day), first / 2);
  assert.equal(word.stage, 0);
});

test("a scheduled multiple-choice review strengthens retention, and a lapse keeps prior evidence", () => {
  let word = review(undefined, 0);
  assert.equal(recallReviewDue(card, word, day - 1), false);
  assert.equal(recallReviewDue(card, word, day), true);
  word = review(word, day, { delayed: true, choices: 2 });
  assert.equal(word.halfLife, 3);
  assert.equal(Math.round(masteryAt(word, day)), 20);
  word = review(word, 4 * day, { delayed: true });
  word = review(word, 11 * day, { delayed: true });
  const stable = word;
  word = review(word, 25 * day, { delayed: true, correct: false });
  assert.ok(masteryAt(word, 25 * day) < masteryAt(stable, 25 * day));
  assert.equal(word.reviewGap, 7 * day);
  assert.equal(word.checks.length, 4);
  const tooEarly = review(word, 26 * day, { delayed: true });
  assert.equal(tooEarly.halfLife, word.halfLife);
  assert.equal(recallReviewDue(card, tooEarly, 32 * day - 1), false);
  assert.equal(recallReviewDue(card, tooEarly, 32 * day), true);
  word = review(tooEarly, 56 * day, { delayed: true });
  assert.equal(word.stage, 5);
  assert.deepEqual(word.checks.map(check => check.correct), [true, true, true, false, true]);
});

test("daily practice of a shared word preserves its due date and cannot substitute for a longer gap", () => {
  const initial = review(review(undefined, 0), day, { delayed: true });
  // Simulate an existing recall record saved before explicit due dates.
  const { dueAt, ...saved } = initial;
  let word = review(saved, 2 * day);
  word = review(word, 3 * day);
  assert.equal(recallReviewDue(card, word, dueAt - 1), false);
  assert.equal(recallReviewDue(card, word, dueAt), true);

  word = review(word, dueAt, { delayed: true });
  assert.equal(word.stage, initial.stage);
  assert.equal(word.halfLife, initial.halfLife);
  assert.deepEqual(word.checks, initial.checks);
  assert.equal(word.updatedAt, 4 * day);
  assert.equal(recallReviewDue(card, word, 7 * day - 1), false);

  word = review(word, 7 * day, { delayed: true });
  assert.equal(word.stage, 2);
  assert.ok(word.halfLife > initial.halfLife);
  assert.deepEqual(word.checks.at(-1), { correct: true, elapsed: 3 * day });
});

test("a review is still due just after ordinary practice without refreshing mastery", () => {
  const initial = review(undefined, 0);
  const recent = review(initial, day - 1000);
  assert.equal(recallReviewDue(card, recent, day), true);
  const word = review(recent, day, { delayed: true });
  assert.equal(word.updatedAt, initial.updatedAt);
  assert.equal(word.halfLife, initial.halfLife);
  assert.deepEqual(word.checks, []);
  assert.equal(recallReviewDue(card, word, day + 1), false);
  assert.equal(recallReviewDue(card, word, 2 * day), true);
});

test("a different definition gets a fresh check without affecting other words", () => {
  const word = review(review(undefined, 0), day, { delayed: true });
  const corrected = practiceCards([raw("shared", "みる", "to look at")])[0];
  assert.equal(recallReviewDue(corrected, word, 100 * day), false);
  const next = review(word, day + 1, { answer: corrected });
  assert.equal(next.id, word.id);
  assert.equal(next.halfLife, 2);
  assert.deepEqual(next.checks, []);
  assert.equal(next.stage, 0);
});

test("legacy recognition history seeds progress without granting recall milestones", () => {
  const previous = { id: card.id, score: 100, updatedAt: day, lastSeenAt: day,
    halfLife: 365, stage: 5, checks: [{ correct: true }, { correct: false }], version: 1 };
  const upgraded = upgradePracticeProgress(previous);
  assert.equal(upgradePracticeProgress(upgraded), upgraded);
  assert.equal(upgraded.halfLife, 2.5);
  assert.equal(upgraded.stage, 0);
  assert.deepEqual(upgraded.checks, []);
  assert.equal(upgradePracticeProgress({ ...previous, score: 0 }).halfLife, 0);
});

test("a board excludes homophones and overlapping English answers", () => {
  const cards = practiceCards([shared, raw("homophone", "みる", "to inspect", 20),
    { ...raw("overlap", "みえる", "to appear", 10), meanings: ["to appear", "to see"] },
    raw("distinct", "いく", "to go"), { ...raw("loanword", "ちゃんす", "chance"), word: "チャンス" }]);
  const picked = nextPracticeCards(cards, new Map(), [], new Map(), 0, 4, 0, true);
  assert.deepEqual(picked.map(item => item.id), ["shared", "distinct", "loanword"]);
  assert.equal(picked[2].kana, "チャンス");
});

test("a rolling refill brings back a correct word sooner than a missed word", () => {
  const cards = practiceCards([shared, raw("missed", "まつ", "to wait", 40), raw("new", "ふね", "ship")]);
  const lastPlayed = new Map([["shared", { turn: 2, correct: true }], ["missed", { turn: 1, correct: false }]]);
  const refill = turn => nextPracticeCards(cards, new Map(), [], lastPlayed, turn, 1, 0, false)[0].id;
  assert.equal(refill(4), "shared");
  lastPlayed.set("shared", { turn: 6, correct: true });
  assert.equal(refill(7), "missed");
});

test("a missed word gets the next compatible refill after four other attempts", () => {
  const cards = practiceCards([shared, raw("missed", "まつ", "to wait"),
    raw("new", "ふね", "ship", 100), raw("homophone", "まつ", "pine")]);
  const [active, missed, , homophone] = cards;
  const lastPlayed = new Map([[missed.id, { turn: 5, correct: false }]]);
  const refill = (turn, board = [active]) => nextPracticeCards(cards, new Map(), board, lastPlayed, turn, 1, 0, false)
    .map(item => item.id);
  for (const turn of [5, 6, 7, 8]) assert.deepEqual(refill(turn), ["new"]);
  assert.deepEqual(refill(9, [active, homophone]), ["new"]);
  assert.deepEqual(refill(9), ["missed"]);
});

test("a two-word board skips the immediate miss and refills both gaps after another attempt", () => {
  const cards = practiceCards([shared, raw("missed", "まつ", "to wait")]);
  const [remaining, missed] = cards;
  const lastPlayed = new Map([[missed.id, { turn: 1, correct: false }]]);
  assert.deepEqual(nextPracticeCards(cards, new Map(), [remaining], lastPlayed, 1, 1, 0, false), []);
  assert.deepEqual(nextPracticeCards(cards, new Map(), [], lastPlayed, 1, 4, 0, true), [remaining]);
  lastPlayed.set(remaining.id, { turn: 2, correct: true });
  assert.deepEqual(nextPracticeCards(cards, new Map(), [], lastPlayed, 2, 4, 0, false), [remaining, missed]);
});

test("opening boards and early refills favor content words over frequent grammar", () => {
  const cards = practiceCards([{ ...raw("particle", "の", "possessive marker", 120), pos: "助詞/格助詞" },
    { ...raw("auxiliary", "だ", "copula", 140), pos: "助動詞" },
    { ...raw("interjection", "あっ", "ah", 90), pos: "感動詞/一般" },
    raw("common", "する", "to do", 40), raw("wait", "まつ", "to wait", 18),
    raw("rare", "ふね", "ship", 15), raw("sea", "うみ", "sea", 5)]);
  assert.equal(cards.some(card => card.id === "particle"), false);
  const auxiliary = cards.find(card => card.id === "auxiliary");
  const opening = (progress, now) => nextPracticeCards(cards, progress, [], new Map(), 0, 4, now, true).map(item => item.id);
  assert.deepEqual(opening(new Map(), 0), ["common", "wait", "rare", "sea"]);
  const progress = new Map([[auxiliary.id, review(undefined, 0, { answer: auxiliary })]]);
  assert.deepEqual(opening(progress, day), ["common", "wait", "rare", "auxiliary"]);
  const active = cards.filter(item => ["common", "wait", "rare"].includes(item.id));
  const refill = turn => nextPracticeCards(cards, new Map(), active, new Map(), turn, 1, 0, false)[0].id;
  assert.equal(refill(1), "sea");
  assert.equal(refill(4), "auxiliary");
});

const quizWord = (id, kana, romaji, meaning, count, pos = "動詞") =>
  ({ ...raw(id, kana, meaning, count), romaji, pos });

const phrase = (cue, translation, targets) => ({
  cue, kana: "ねこといぬ。", romaji: "Neko to inu.", translation, targets, peeks: [],
});

test("the quiz finishes each phrase in word order and keeps every repeated occurrence", () => {
  const cards = practiceCards([
    quizWord("cat", "ねこ", "neko", "cat", 10, "名詞"),
    quizWord("dog", "いぬ", "inu", "dog", 10, "名詞"),
    quizWord("and", "と", "to", "and", 100, "助詞"),
    quizWord("bird", "とり", "tori", "bird", 1, "名詞"),
    quizWord("fish", "さかな", "sakana", "fish", 1, "名詞"),
    quizWord("rabbit", "うさぎ", "usagi", "rabbit", 1, "名詞"),
  ]);
  const cat = ["cat", 0, 2, 0, 4];
  const phrases = [
    phrase("c00001", "A cat and a dog.", [cat, ["and", 2, 3, 5, 7], ["dog", 3, 5, 8, 11]]),
    { ...phrase("c00002", "A cat and another cat.", [cat, ["cat", 3, 5, 8, 12]]),
      kana: "ねことねこ。", romaji: "Neko to neko." },
  ];
  const shown = [];
  let question = nextPhraseQuestion(phrases, cards);
  while (question) {
    shown.push([question.phrase.cue, question.card.id, question.example[3], question.phrase.translation]);
    assert.equal(question.choices.length, 4);
    assert.ok(question.choices.every(choice => choice.id !== "and"));
    question = nextPhraseQuestion(phrases, cards, question.line, question.word + 1);
  }
  assert.deepEqual(shown, [
    ["c00001", "cat", 0, "A cat and a dog."], ["c00001", "dog", 3, "A cat and a dog."],
    ["c00002", "cat", 0, "A cat and another cat."], ["c00002", "cat", 3, "A cat and another cat."],
  ]);
});

test("a reviewed particle uses only its prepared contextual choices", () => {
  const card = toPracticeCard(["dake", "だけ", "dake", "only", "だけ", "only", ["only"],
    1, false, "助詞", null, "だけ"]);
  const choices = ["only", "even", "also", "mainly"];
  const target = [card.id, 2, 4, 5, 9, choices];
  const cue = { ...phrase("c00001", "Only the cat came.", [target]),
    kana: "ねこだけきた。", romaji: "Neko dake kita." };
  const question = nextPhraseQuestion([cue], [card], 0, 0, true);
  assert.equal(question.card, card);
  assert.equal(question.englishTarget, undefined);
  assert.equal(question.choices.find(choice => choice.id === card.id).meaning, "only");
  assert.deepEqual(new Set(question.choices.map(choice => choice.meaning)), new Set(choices));
  for (const prepared of [null, choices.slice(0, 3)]) {
    assert.equal(nextPhraseQuestion([{ ...cue, targets: [[...target.slice(0, 5), prepared]] }], [card]), undefined);
  }
});

test("unanswered and missed legacy appearances still get the teaching card", () => {
  const { word, event } = presentPracticeCard(card, undefined, "first-appearance", 0);
  const session = createSubtitlePractice();
  assert.equal(session.isNewWord(card, word), true);
  assert.equal(session.isNewWord(card, { ...word, reviewContext: { correct: false } }), true);
  assert.equal(session.isNewWord(card, { ...word, reviewContext: { correct: true } }), false);

  const answered = gradePracticeCard(word, event, { correct: true, choices: 4, spaced: true, at: 1 });
  assert.ok(answered.halfLife > 0);
  assert.equal(session.isNewWord(card, answered), false);

  const taught = markPracticeTaught(card, word);
  assert.deepEqual(taught, { ...word, taught: true });
  assert.equal(markPracticeTaught(card, taught), taught);
  const reopened = createSubtitlePractice();
  assert.equal(reopened.isNewWord(card, presentPracticeCard(card, taught, "later-appearance", day).word), false);
  assert.equal(reopened.isNewWord(card, { ...taught, readingKey: "changed" }), true);
});

test("subtitle misses wait for two new questions between retries and clear on success", () => {
  const { retries } = createSubtitlePractice();
  const first = { occurrence: '["cue-1",0]', choices: ["air", "water"], missedChoices: [0] };
  const second = { ...first, occurrence: '["cue-1",1]' };

  retries.record(first, false, 1);
  retries.record(second, false, 2);
  assert.equal(retries.hasAttempted(first.occurrence), true);
  assert.deepEqual(retries.pending(first.occurrence), first);
  assert.equal(retries.next(2, false), undefined);
  assert.deepEqual(retries.next(3, false), first);

  retries.record({ ...first, choices: ["water", "air"], missedChoices: [0, 1] }, false, 3);
  assert.equal(retries.next(4, false), undefined);
  assert.deepEqual(retries.next(5, false), second);

  retries.record(second, true, 5);
  assert.equal(retries.pending(second.occurrence), undefined);
  assert.equal(retries.next(6, false), undefined);
  const retry = retries.next(7, false);
  assert.deepEqual(retry, { ...first, missedChoices: [0, 1] });
  retries.record(retry, true, 7);
  assert.equal(retries.next(7, true), undefined);
  assert.equal(retries.hasAttempted(first.occurrence), true);
});

test("subtitle retries rotate through remaining misses when forward questions are exhausted", () => {
  const { retries } = createSubtitlePractice();
  const first = { occurrence: "first", missedChoices: [0] };
  const last = { occurrence: "last", missedChoices: [1] };
  retries.record(first, false, 1);
  retries.record(last, false, 2);
  assert.equal(retries.next(2, false), undefined);
  assert.deepEqual(retries.next(2, true), first);

  retries.record(first, false, 2);
  assert.deepEqual(retries.next(2, true), last);
  retries.record(last, true, 2);
  assert.deepEqual(retries.next(2, true), first);
  retries.record(first, true, 2);
  assert.equal(retries.next(2, true), undefined);
});

test("grammar waits for meaning replay and cannot spoil a meaning question on seek", () => {
  const cards = practiceCards([
    quizWord("walk", "あるく", "aruku", "to walk"),
    quizWord("yesterday", "きのう", "kinou", "yesterday"),
    quizWord("grammar:past", "た", "ta", "past"),
  ]);
  const time = ["yesterday", 0, 3, 0, 5, ["yesterday", "today", "tomorrow", "now"], [0, 2], "word-meaning"];
  const meaning = ["walk", 3, 7, 6, 12, ["walked", "ran", "danced", "swam"], [2, 6], "word-meaning"];
  const form = ["grammar:past", 3, 7, 6, 12, ["did walk", "will walk", "can't walk", "must walk"], [2, 6], "verb-form"];
  const firstLine = { cue: "c00001", kana: "きのうあるいた", romaji: "Kinou aruita", targets: [time, form, meaning] };
  const nextLine = { ...firstLine, cue: "c00002", targets: [meaning] };
  const deck = { cards, phrases: episodePracticePhrases([firstLine, nextLine]) };
  const session = createSubtitlePractice();
  const first = session.next(deck);
  assert.equal(first.card.id, "yesterday");
  const verb = session.advance(deck, first).question;
  assert.equal(verb.card.id, "walk");
  session.teach(verb);

  const replay = session.advance(deck, verb);
  assert.equal(replay.replay, true);
  const verbAgain = session.advance(deck, replay.question).question;
  assert.equal(verbAgain.card.id, "walk");
  const grammar = session.advance(deck, verbAgain).question;
  assert.equal(grammar.questionType, "verb-form");
  assert.equal(session.hasReplay(firstLine.cue), false);

  session.showGrammar(grammar);
  session.teach(grammar);
  assert.equal(session.hasReplay(firstLine.cue), false);
  assert.equal(session.advance(deck, grammar).question.phrase.cue, nextLine.cue);
  assert.equal(session.next(deck).questionType, "verb-form");
  assert.equal(session.next(deck, 1).card.id, "walk");
});

test("teaching new words replays the whole subtitle once before the next cue or page", () => {
  const cards = practiceCards([
    quizWord("cat", "ねこ", "neko", "cat"),
    quizWord("dog", "いぬ", "inu", "dog"),
    quizWord("bird", "とり", "tori", "bird"),
    quizWord("fish", "さかな", "sakana", "fish"),
    quizWord("rabbit", "うさぎ", "usagi", "rabbit"),
    quizWord("mouse", "ねずみ", "nezumi", "mouse"),
  ]);
  const cat = ["cat", 0, 2, 0, 4];
  const dog = ["dog", 3, 5, 8, 11];
  const bird = ["bird", 6, 8, 12, 16];
  const line = { ...phrase("c00001", "A cat, a dog and a bird.", [cat, dog, bird]),
    kana: "ねこ、いぬ、とり。", romaji: "Neko to inu tori." };
  const nextLine = phrase("c00002", "A cat.", [cat]);
  const deck = { cards, phrases: [line, nextLine] };
  const session = createSubtitlePractice();
  const first = nextPhraseQuestion(deck.phrases, cards);
  const familiar = presentPracticeCard(first.card, undefined, "known-appearance", 0).word;
  assert.equal(session.isNewWord(first.card, markPracticeTaught(first.card, familiar)), false);
  const second = session.advance(deck, first).question;
  assert.equal(session.isNewWord(second.card), true);
  session.teach(second);
  const third = session.advance(deck, second).question;
  assert.equal(third.card.id, "bird");
  assert.equal(session.isNewWord(third.card), true);
  session.teach(third);

  const { question: rewind, replay } = session.advance(deck, third);
  assert.equal(replay, true);
  assert.equal(rewind.word, 0);
  assert.equal(rewind.card.id, "cat");
  const secondAgain = session.advance(deck, rewind).question;
  assert.equal(secondAgain.word, 1);
  assert.equal(session.isNewWord(secondAgain.card), false);
  const thirdAgain = session.advance(deck, secondAgain).question;
  assert.equal(thirdAgain.word, 2);
  assert.equal(session.isNewWord(thirdAgain.card), false);
  const nextQuestion = session.advance(deck, thirdAgain).question;
  assert.equal(nextQuestion.phrase, nextLine);
  assert.equal(session.hasReplay(line.cue), false);
  assert.equal(session.advance(deck, nextQuestion).question, undefined);

  const lastPage = { cards, phrases: [line] };
  const lastSession = createSubtitlePractice();
  lastSession.teach(third);
  const finalReplay = lastSession.advance(lastPage, third);
  assert.equal(finalReplay.replay, true);
  let remaining = finalReplay.question;
  for (let word = 0; word < line.targets.length; word++) {
    assert.equal(remaining.word, word);
    remaining = lastSession.advance(lastPage, remaining).question;
  }
  assert.equal(remaining, undefined);

  const mixedSession = createSubtitlePractice();
  const missed = { ...first, occurrence: subtitleOccurrence(line, first.word), missedChoices: [0] };
  mixedSession.retries.record(missed, false, 1);
  mixedSession.teach(second);
  mixedSession.teach(third);
  const mixedReplay = mixedSession.advance(deck, third);
  assert.equal(mixedReplay.replay, true);
  assert.equal(mixedReplay.question.word, 1);
  assert.equal(mixedSession.retries.next(2, false), undefined);
  assert.equal(mixedSession.next(deck, 0, 0, false, true).word, first.word);
  assert.deepEqual(mixedSession.retries.next(3, false), missed);
});

test("contextual questions replace same-cue distractors and preserve the prepared answer", () => {
  const cards = practiceCards([
    quizWord("cat", "ねこ", "neko", "cat", 10, "名詞"),
    quizWord("dog", "いぬ", "inu", "dog", 10, "名詞"),
    quizWord("bird", "とり", "tori", "bird", 1, "名詞"),
    quizWord("fish", "さかな", "sakana", "fish", 1, "名詞"),
    quizWord("rabbit", "うさぎ", "usagi", "rabbit", 1, "名詞"),
  ]);
  const meanings = ["hound", " CAT. ", "TO SLEEP!", "fox"];
  const dog = ["dog", 3, 5, 8, 11, meanings];
  const line = { cue: "c00001", kana: "ねこといぬがねる。", romaji: "Neko to inu ga neru.",
    targets: [["cat", 0, 2, 0, 4], dog], peeks: [["sleep", "sleep", 6, 8, 15, 19]] };
  const fallback = [{ ...cards.at(-1), id: "another-sleep", meaning: "to sleep", meaningKey: "to sleep" }];
  const first = nextPhraseQuestion([line], cards, 0, 0, false, fallback);
  assert.equal(first.card.id, "cat");
  assert.deepEqual(new Set(first.choices.map(choice => choice.meaning)), new Set(["cat", "bird", "fish", "rabbit"]));
  const second = nextPhraseQuestion([line], [cards[0], cards[1], cards[2]], first.line, first.word + 1, false,
    [fallback[0], cards[3]]);
  assert.equal(second.word, 1);
  assert.equal(second.card.id, "dog");
  assert.equal(second.choices.find(choice => choice.id === "dog").meaning, "hound");
  assert.deepEqual(new Set(second.choices.map(choice => choice.meaning)), new Set(["hound", "fox", "bird", "fish"]));
});

test("reverse questions keep the cue intact and use distinct Japanese choices for its reviewed translation", () => {
  const noun = (id, written, kana, romaji, meaning) => ({
    ...quizWord(id, kana, romaji, meaning, 10, "名詞"), word: written,
  });
  const cards = practiceCards([
    noun("dog", "犬", "いぬ", "inu", "dog"),
    noun("synonym", "猟犬", "りょうけん", "ryouken", "hound"),
    noun("homophone", "狗", "いぬ", "inu", "animal"),
    noun("cat", "猫", "ねこ", "neko", "cat"),
    noun("book", "本", "ほん", "hon", "book"),
    { ...quizWord("see", "みる", "miru", "to see", 10), word: "見る" },
    noun("fish", "魚", "さかな", "sakana", "fish"),
  ]);
  const cue = { ...phrase("c00001", "🐾 A cat and a HOUND saw a book. A hunting dog and another dog were there, too.", [
    ["cat", 0, 2, 0, 4, ["cat", "bat", "rat", "hamster"]],
    ["dog", 3, 5, 8, 11, ["hound", "rabbit", "wolf", "fox"]],
    ["book", 6, 8, 15, 18, ["book"]],
    ["see", 9, 11, 21, 25, ["saw"]],
    ["synonym", 12, 17, 27, 34, ["hunting dog"]],
    ["homophone", 18, 20, 38, 41, ["another dog"]],
  ]), japanese: "猫とイヌが本を見た。猟犬と狗もいた。", japaneseTargets: [[0, 1], [2, 4], [5, 6], [7, 9], [10, 12], [13, 14]],
  kana: "ねことイヌがほんをみた。りょうけんといぬもいた。",
  romaji: "Neko to inu ga hon o mita. Ryouken to inu mo ita." };

  const first = nextPhraseQuestion([cue], cards);
  const reverse = nextPhraseQuestion([cue], cards, first.line, first.word + 1, true);
  assert.equal(first.englishTarget, undefined);
  assert.equal(reverse.phrase, cue);
  assert.equal(reverse.card.id, "dog");
  assert.equal(reverse.card.written, "犬");
  assert.equal(reverse.card.meaning, "dog");
  assert.equal(Array.from(cue.translation).slice(...reverse.englishTarget).join(""), "HOUND");
  assert.deepEqual(new Set(reverse.choices), new Set([
    { id: "dog", written: "イヌ", kana: "イヌ", romaji: "inu" },
    { id: "cat", written: "猫", kana: "ねこ", romaji: "Neko" },
    { id: "book", written: "本", kana: "ほん", romaji: "hon" },
    { id: "see", written: "見た", kana: "みた", romaji: "mita" },
  ]));

  for (const translation of [null, "A hound and another hound.", "A houndfish.", "A dog."]) {
    const fallback = nextPhraseQuestion([{ ...cue, translation }], cards, 0, 1, true);
    assert.equal(fallback.englishTarget, undefined);
    assert.equal(fallback.choices.find(choice => choice.id === "dog").meaning, "hound");
  }
  const noAlternatives = nextPhraseQuestion([cue], cards.slice(0, 4), 0, 1, true);
  assert.equal(noAlternatives.englishTarget, undefined);
  assert.equal(noAlternatives.card.id, "dog");
  const unaligned = nextPhraseQuestion([{ ...cue, japaneseTargets: [[0, 1], [2, 4], null, [7, 9], [10, 12], [13, 14]] }],
    cards, 0, 1, true);
  assert.equal(unaligned.englishTarget, undefined);
  const readingsOnly = nextPhraseQuestion([{ ...cue, japanese: undefined, japaneseTargets: undefined }], cards, 0, 1, true);
  assert.ok(readingsOnly.englishTarget);
  assert.ok(readingsOnly.choices.every(choice => !choice.written));
});

test("short subtitle choice sets use other cues and the library to keep all four cards", () => {
  const words = practiceCards([
    quizWord("blue", "あおい", "aoi", "blue", 10, "形容詞"),
    quizWord("hot", "あつい", "atsui", "hot", 10, "形容詞"),
    quizWord("cold", "さむい", "samui", "cold", 10, "形容詞"),
    quizWord("tall", "たかい", "takai", "tall", 10, "形容詞"),
    quizWord("room", "へや", "heya", "room", 10, "名詞"),
  ]);
  const cue = { cue: "c00001", kana: "あおいそらだ。", romaji: "Aoi sora da.", translation: "A blue sky.",
    targets: [["blue", 0, 3, 0, 3, ["blue", "hot"]]] };
  const reverse = nextPhraseQuestion([cue], words, 0, 0, true);
  assert.equal(reverse.englishTarget, undefined);
  assert.deepEqual(new Set(reverse.choices.map(choice => choice.meaning)), new Set(["blue", "hot", "cold", "tall"]));

  const [blue, hot, cold, tall] = words;
  const forward = nextPhraseQuestion([cue], [blue, hot], 0, 0, false, [cold, tall]);
  assert.deepEqual(new Set(forward.choices.map(choice => choice.meaning)), new Set(["blue", "hot", "cold", "tall"]));
  assert.equal(forward.choices.find(choice => choice.id === "blue").meaning, "blue");
  const ambiguous = nextPhraseQuestion([{ ...cue, translation: "A blue sky and blue waves." }],
    [blue, hot, cold], 0, 0, true, [tall]);
  assert.equal(ambiguous.englishTarget, undefined);
  assert.equal(ambiguous.choices.length, 4);
  assert.equal(nextPhraseQuestion([cue], [blue, hot], 0, 0, true), undefined);
});

test("color questions prefer other hues and still fill four distinct choices", () => {
  const episode = practiceCards([
    quizWord("blue", "あおい", "aoi", "blue", 10, "形容詞"),
    quizWord("azure", "そらいろ", "sorairo", "sky blue", 10, "名詞"),
    quizWord("green", "みどり", "midori", "green (colour)", 10, "名詞"),
    quizWord("hot", "あつい", "atsui", "hot", 10, "形容詞"),
    quizWord("tall", "たかい", "takai", "tall", 10, "形容詞"),
    { ...quizWord("plane", "ひこうき", "hikouki", "airplane", 10, "名詞"), meanings: ["airplane", "yellow"] },
  ]);
  const others = practiceCards([
    quizWord("red", "あかい", "akai", "red", 10, "形容詞"),
    quizWord("yellow", "きいろい", "kiiroi", "yellow", 10, "形容詞"),
  ]);
  const cue = { cue: "c00001", kana: "あおいいろだ。", romaji: "Aoi iro da.", translation: "It's blue.",
    targets: [["blue", 0, 3, 0, 3, ["blue", "red"]]] };
  const question = nextPhraseQuestion([cue], episode, 0, 0, true, others);
  assert.equal(question.englishTarget, undefined);
  assert.deepEqual(new Set(question.choices.map(choice => choice.meaning)), new Set(["blue", "green (colour)", "red", "yellow"]));

  const sparse = nextPhraseQuestion([cue], episode, 0, 0, true);
  assert.equal(sparse.choices.length, 4);
  assert.ok(sparse.choices.some(choice => choice.meaning === "green (colour)"));
  assert.ok(sparse.choices.every(choice => choice.meaning !== "sky blue"));
});

test("Japanese options can reuse the reviewed meaning of an English distractor", () => {
  const cards = practiceCards([
    quizWord("tea", "おちゃ", "ocha", "tea", 10, "名詞"),
    quizWord("coffee", "コーヒー", "koohii", "coffee", 10, "名詞"),
    quizWord("water", "みず", "mizu", "water", 10, "名詞"),
    quizWord("milk", "ぎゅうにゅう", "gyuunyuu", "milk", 10, "名詞"),
    quizWord("book", "ほん", "hon", "book", 10, "名詞"),
  ]);
  const cue = { cue: "c00001", kana: "おちゃとコーヒーとみずとぎゅうにゅう。",
    romaji: "Ocha to koohii to mizu to gyuunyuu.", translation: "Tea, coffee, water and milk.",
    targets: [["tea", 0, 3, 0, 4, ["tea", "coffee", "juice", "milk"]],
      ["coffee", 4, 8, 8, 14], ["water", 9, 11, 18, 22], ["milk", 12, 18, 26, 34]] };
  const question = nextPhraseQuestion([cue], cards, 0, 0, true);
  assert.deepEqual(question.englishTarget, [0, 3]);
  assert.deepEqual(new Set(question.choices.map(choice => choice.id)), new Set(["tea", "coffee", "water", "milk"]));
});

test("the quiz prefers distinct choices from the same part of speech and excludes valid alternatives", () => {
  const prompt = quizWord("choose", "えらぶ", "erabu", "to choose", 100);
  const cards = practiceCards([
    { ...prompt, meanings: ["to choose", "to select"] },
    quizWord("select", "えりぬく", "erinuku", "select", 20),
    quizWord("homophone", "えらぶ", "erabu", "to publish", 20),
    quizWord("carry", "はこぶ", "hakobu", "to carry", 3),
    quizWord("change", "かえる", "kaeru", "to change", 2),
    quizWord("return", "もどる", "modoru", "to return", 1),
    quizWord("ship", "ふね", "fune", "ship", 20, "名詞"),
  ]);
  const lines = [{ cue: "c00001", kana: "えらぶ。", romaji: "Erabu.",
    targets: [["choose", 0, 3, 0, 5]], translation: "Choose." }];
  const question = nextPhraseQuestion(lines, cards);
  assert.equal(question.card.id, "choose");
  assert.deepEqual(new Set(question.choices.map(choice => choice.id)), new Set(["choose", "carry", "change", "return"]));
});
