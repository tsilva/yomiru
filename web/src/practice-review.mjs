import { isPracticeGrammar, practiceMembership, toPracticeCard } from "./practice-deck.mjs";
import { nextPracticeReviewAt, wasIntroduced } from "./vocabulary-practice.mjs";
import { nextPhraseQuestion, phraseChoiceExclusions, phraseExample, preparedQuizChoices, quizKeys } from "./vocabulary-quiz.mjs";

function meaningKey(meaning) {
  return meaning.normalize("NFKC").toLowerCase().trim().replace(/^to\s+/u, "")
    .replace(/\s+/gu, " ").replace(/[.!?]+$/u, "");
}

const newStarredLimit = 5;

export function indexedReviewTargets(progress, starredIds, available, now) {
  const IDs = available && new Set(available.map(([id]) => id));
  const due = [...progress.values()].filter(word => wasIntroduced(word)
    && (!IDs || IDs.has(word.id)) && (nextPracticeReviewAt(word) ?? 0) <= now);
  due.sort((a, b) => Number(starredIds.has(b.id)) - Number(starredIds.has(a.id))
    || (nextPracticeReviewAt(a) ?? 0) - (nextPracticeReviewAt(b) ?? 0)
    || (a.lastSeenAt ?? 0) - (b.lastSeenAt ?? 0));
  const records = due.slice(0, 59).map(word => {
    const context = word.reviewContext ?? word.presentedContext;
    return { id: word.id,
      ...(word.readingKey && word.meaningKey && { reading: word.readingKey, meaning: word.meaningKey }),
      ...(context?.meaning && { answer: meaningKey(context.meaning) }),
      ...(context?.titleId && { titleId: context.titleId }), ...(context?.cue && { cue: context.cue }) };
  });
  const newWords = [...starredIds].filter(id => !wasIntroduced(progress.get(id)) && (!IDs || IDs.has(id)));
  return [...records, ...newWords.slice(0, 64 - records.length).map(id => ({ id }))];
}

export function indexedReviewQuestions(sources) {
  return sources.flatMap(({ id, title, cards, phrases }) => {
    const question = nextPhraseQuestion(phrases, cards.map(toPracticeCard));
    return question?.questionType ? [{ ...question, titleId: id, title }] : [];
  });
}

export function orderPracticeReview(questions, progress, starredIds, now = Date.now()) {
  const due = [];
  const availableNew = new Map();
  for (const question of questions) {
    const { id } = question.card;
    const word = progress.get(id);
    if (!wasIntroduced(word)) {
      if (starredIds.has(id)) availableNew.set(id, { ...question, introducing: true });
      continue;
    }
    // A word shown in an earlier session without a graded answer is ready now.
    const dueAt = nextPracticeReviewAt(word) ?? 0;
    if (dueAt <= now) due.push({ question, dueAt, starred: starredIds.has(id),
      lastSeenAt: word.lastSeenAt ?? word.updatedAt ?? 0 });
  }
  due.sort((a, b) => Number(b.starred) - Number(a.starred) || a.dueAt - b.dueAt || a.lastSeenAt - b.lastSeenAt);
  const newWords = [...starredIds].filter(id => availableNew.has(id)).slice(0, newStarredLimit);
  const queue = [...due.map(({ question }) => question), ...newWords.map(id => availableNew.get(id))];
  const lastMeaning = new Map(queue.flatMap(({ phrase, questionType }, index) =>
    phrase?.cue && !isPracticeGrammar(questionType) ? [[phrase.cue, index]] : []));
  // Leave the grammar target due for a later round when its choices would spoil a queued meaning.
  return queue.filter(({ phrase, questionType }, index) =>
    !isPracticeGrammar(questionType) || (lastMeaning.get(phrase?.cue) ?? -1) < index);
}

export function createPracticeReview(progress, starredIds = []) {
  const pending = new Map([...progress].map(word => [word.id, {
    word, meaning: meaningKey(word.reviewContext?.meaning ?? word.presentedContext?.meaning
      ?? (word.halfLife ? (word.meaningKey ?? "") : "")),
  }]));
  for (const id of starredIds) {
    if (!pending.has(id)) pending.set(id, { word: null, meaning: "" });
  }
  const best = new Map();
  function addSources(sources) {
    for (const { id: titleId, title, cards, phrases } of sources) {
      const byId = new Map(cards.map(row => [row[0], toPracticeCard(row)]));
      for (const phrase of phrases) {
        const excluded = phraseChoiceExclusions(phrase, byId);
        for (const [word, target] of phrase.targets.entries()) {
          const [id, , , , , prepared] = target;
          const requested = pending.get(id);
          if (!requested || prepared?.length !== quizKeys.length
            || new Set(prepared.map(meaningKey)).size !== quizKeys.length
            || prepared.slice(1).some(excluded.hasMeaning)) continue;
          if (requested.meaning && meaningKey(prepared[0]) !== requested.meaning) continue;
          const card = byId.get(id);
          const record = requested.word;
          if (!card || (record && practiceMembership(card, record.readingKey, record.meaningKey) !== "2")) continue;
          const context = record?.reviewContext ?? record?.presentedContext;
          const priority = context?.titleId && context.titleId !== titleId ? 2 : Number(context?.cue !== phrase.cue);
          if (best.has(id) && best.get(id).priority >= priority) continue;
          best.set(id, { priority, question: { card, phrase, word, titleId, title,
            example: phraseExample(phrase, target), choices: preparedQuizChoices(id, prepared) } });
        }
      }
    }
  }
  return {
    addSources,
    questions: () => [...best.values()].map(({ question }) => question),
  };
}
