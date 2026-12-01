import { practiceMembership, toPracticeCard } from "./practice-deck.mjs";
import { nextPracticeReviewAt, wasIntroduced } from "./vocabulary-practice.mjs";
import { phraseChoiceExclusions, phraseExample, preparedQuizChoices, quizKeys } from "./vocabulary-quiz.mjs";

function meaningKey(meaning) {
  return meaning.normalize("NFKC").toLowerCase().trim().replace(/^to\s+/u, "")
    .replace(/\s+/gu, " ").replace(/[.!?]+$/u, "");
}

const newStarredLimit = 5;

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
  return [...due.map(({ question }) => question), ...newWords.map(id => availableNew.get(id))];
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
