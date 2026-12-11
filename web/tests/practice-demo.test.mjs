import assert from "node:assert/strict";
import test from "node:test";
import { demoDictionary, demoVocabulary, loadDemoDeck, loadDemoReview } from "../src/practice-demo.mjs";
import { toPracticeCard } from "../src/practice-deck.mjs";
import { indexedReviewQuestions } from "../src/practice-review.mjs";
import { japaneseRecallQuestion, nextPhraseQuestion, subtitlePhraseQuestion } from "../src/vocabulary-quiz.mjs";

test("the bundled Practice deck supplies the original quiz formats and Review", async () => {
  const { signal } = new AbortController();
  const page = await loadDemoDeck("practice-page", {}, signal);
  const cards = page.cards.map(toPracticeCard);
  for (const [index, phrase] of page.phrases.entries()) {
    const word = nextPhraseQuestion(page.phrases, cards, index);
    assert.equal(word.phrase, phrase);
    assert.equal(word.choices.length, 4);
    assert.equal(japaneseRecallQuestion(word, { ...page, cards }).choices.length, 4);
    for (const englishFirst of [true, false]) {
      assert.equal(subtitlePhraseQuestion(page, index, englishFirst).choices.length, 4);
    }
  }
  const [[id]] = demoVocabulary;
  const { sources } = await loadDemoReview("indexed-practice-review", { targets: [{ id }, { id: "missing" }] }, signal);
  assert.deepEqual(indexedReviewQuestions(sources).map(question => question.card.id), [id]);
});

test("the dictionary includes words from pre-existing browser mastery records", async () => {
  const { signal } = new AbortController();
  const load = demoDictionary(new Map([
    ["saved-word", { readingKey: "みず", meaningKey: "water" }],
  ]));
  const { words } = await load({ query: "water" }, signal);
  assert.deepEqual(words.map(({ root, word, meanings }) => [root, word, meanings]), [["saved-word", "みず", ["water"]]]);
  const starred = await load({ ids: ["saved-word"] }, signal);
  assert.deepEqual(starred.words, words);
});
