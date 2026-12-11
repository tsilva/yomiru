import { colorHue } from "./practice-distractors.mjs";
import { isPracticeGrammar } from "./practice-deck.mjs";
import { englishKey, hiraganaKey, isPracticePartOfSpeech, shufflePracticeItems,
  wasTaughtOrRecalled } from "./vocabulary-practice.mjs";

export const quizKeys = ["1", "2", "3", "4"];

export function episodeStopAt(stops, time) {
  const next = stops.findIndex(([start]) => start >= time);
  if (next <= 0) return next === 0 ? stops[0] : stops.at(-1);
  const before = stops[next - 1];
  const after = stops[next];
  return time - before[0] <= after[0] - time ? before : after;
}

export function quizContextSpans(example, targetId, answer) {
  const [, , , kanaStart, kanaEnd, romajiStart, romajiEnd, peeks] = example;
  const target = { kana: [kanaStart, kanaEnd], romaji: [romajiStart, romajiEnd] };
  const words = (peeks ?? []).map(([id, meaning, hs, he, rs, re, written, pos, verbGroup, dictionaryForm]) =>
    ({ id, meaning, written, kana: [hs, he], romaji: [rs, re],
      ...(pos && { pos }), ...(verbGroup && { verbGroup }), ...(dictionaryForm && { dictionaryForm }) }));
  const overlaps = (a, b) => ["kana", "romaji"].some(script =>
    a[script][0] < b[script][1] && b[script][0] < a[script][1]);
  const blocked = [target, ...words.filter(word => word.id === targetId)];
  const correct = answer && answerKey(englishKey(answer));
  const length = (word, script) => word[script][1] - word[script][0];
  words.sort((a, b) => length(b, "kana") - length(a, "kana")
    || length(b, "romaji") - length(a, "romaji"));
  const displayed = [target];
  for (const word of words) {
    if (correct && answerKey(englishKey(word.meaning)) === correct) continue;
    if (!blocked.some(span => overlaps(span, word))) {
      displayed.push(word);
      blocked.push(word);
    }
  }
  return displayed.sort((a, b) => a.kana[0] - b.kana[0]);
}

function answerKey(meaningKey) {
  return meaningKey.replace(/^to /, "").replaceAll("’", "'");
}

export function phraseChoiceExclusions(phrase, cards) {
  const ids = new Set();
  const meanings = new Set();
  function addMeaning(meaning) {
    if (meaning) meanings.add(answerKey(englishKey(meaning)));
  }
  for (const [id, , , , , contextual] of phrase.targets) {
    ids.add(id);
    addMeaning(cards.get(id)?.meaning);
    addMeaning(contextual?.[0]);
  }
  for (const [id, gloss] of phrase.peeks ?? []) {
    ids.add(id);
    addMeaning(gloss);
  }
  return {
    hasMeaning: meaning => meanings.has(answerKey(englishKey(meaning))),
    hasCard: card => ids.has(card.id) || meanings.has(answerKey(card.meaningKey)),
  };
}

function sharesAnswer(keys, answers, hue) {
  return [...keys].some(key => answers.has(answerKey(key)) || (hue && colorHue(key) === hue));
}

function distractors(prompt, cards, meanings = [prompt.meaning]) {
  const correct = englishKey(meanings[0]);
  const hue = colorHue(correct);
  const answers = new Set([...prompt.acceptable, correct].map(answerKey));
  const used = new Set([...answers, ...meanings.map(englishKey).map(answerKey)]);
  const alternatives = [];
  for (const card of cards) {
    const key = answerKey(card.meaningKey);
    if (card.id === prompt.id || card.readingKey === prompt.readingKey
      || card.romaji === prompt.romaji || used.has(key)
      || sharesAnswer(card.acceptable, answers, hue)) continue;
    alternatives.push(card);
    used.add(key);
    if (meanings.length + alternatives.length === quizKeys.length) break;
  }
  return alternatives;
}

function prioritizeAlternatives(card, shuffled) {
  const similar = candidate => card.partOfSpeech && candidate.partOfSpeech
    ? candidate.partOfSpeech === card.partOfSpeech
    : candidate.meaningKey.startsWith("to ") === card.meaningKey.startsWith("to ");
  const sameKind = [], other = [];
  for (const candidate of shuffled) {
    (similar(candidate) ? sameKind : other).push(candidate);
  }
  return [...sameKind, ...other];
}

function prioritizePhraseAlternatives(card, prepared, episode, fallback) {
  const candidates = [...prioritizeAlternatives(card, episode), ...prioritizeAlternatives(card, fallback)]
    .filter(candidate => isPracticePartOfSpeech(candidate.partOfSpeech));
  const hue = colorHue(englishKey(prepared?.[0] ?? card.meaning));
  const reviewed = new Set(prepared?.slice(1).map(meaning => answerKey(englishKey(meaning))));
  const colors = new Map(), extraColors = [], reviewedMatches = [], other = [];
  for (const candidate of candidates) {
    // The primary gloss avoids unrelated homographs with a color or reviewed alias.
    const candidateHue = hue && colorHue(candidate.meaningKey);
    if (candidateHue && candidateHue !== hue) {
      if (colors.has(candidateHue)) extraColors.push(candidate);
      else colors.set(candidateHue, candidate);
    } else if (reviewed.has(answerKey(candidate.meaningKey))) reviewedMatches.push(candidate);
    else other.push(candidate);
  }
  return [...colors.values(), ...extraColors, ...reviewedMatches, ...other];
}

export function phraseExample(phrase, target) {
  return [phrase.cue, phrase.kana, phrase.romaji, ...target.slice(1, 5), phrase.peeks];
}

export function preparedQuizChoices(id, prepared) {
  return shufflePracticeItems(prepared.map((meaning, index) => ({ id: index ? `alternative-${index}` : id, meaning })));
}

function englishQuestion(card, prepared, candidates) {
  const meanings = prepared ?? [card.meaning];
  if (!meanings.length) return null;
  const alternatives = meanings.length < quizKeys.length ? distractors(card, candidates, meanings) : [];
  if (meanings.length + alternatives.length !== quizKeys.length) return null;
  return { choices: prepared ? preparedQuizChoices(card.id, [...prepared, ...alternatives.map(choice => choice.meaning)])
    : shufflePracticeItems([card, ...alternatives]) };
}

function translationSpan(translation, meaning) {
  if (!meaning) return null;
  const key = answerKey(englishKey(meaning));
  if (!key) return null;
  const pattern = key.replace(/’/gu, "'").replace(/[.*+?^${}()|[\]\\]/gu, "\\$&").replaceAll(" ", "\\s+");
  const matches = [...translation.replace(/’/gu, "'").matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])`, "giu"))];
  if (matches.length !== 1) return null;
  const [{ 0: match, index }] = matches;
  const start = Array.from(translation.slice(0, index)).length;
  return [start, start + Array.from(match).length];
}

function spanText(characters, [start, end] = []) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)
    || start < 0 || start >= end || end > characters.length) return "";
  return characters.slice(start, end).join("").trim();
}

function japaneseChoiceAt(phrase, index) {
  const [id, hs, he, rs, re] = phrase.targets[index];
  const kana = spanText(Array.from(phrase.kana), [hs, he]);
  const romaji = spanText(Array.from(phrase.romaji), [rs, re]);
  const written = spanText(Array.from(phrase.japanese ?? ""), phrase.japaneseTargets?.[index] ?? undefined);
  return kana && romaji ? { id, kana, romaji, ...(written && { written }) } : null;
}

function fourJapaneseChoices(answer, candidates) {
  const choices = [answer];
  const readingKey = choice => hiraganaKey(choice.kana.normalize("NFKC"));
  const romajiKey = choice => choice.romaji.normalize("NFKC").toLowerCase();
  for (const choice of candidates) {
    if (choices.some(used => choice.id === used.id || readingKey(choice) === readingKey(used)
      || romajiKey(choice) === romajiKey(used) || (choice.written && choice.written === used.written))) continue;
    choices.push(choice);
    if (choices.length === quizKeys.length) return shufflePracticeItems(choices);
  }
  return null;
}

export function japaneseRecallQuestion({ questionType, phrase, word, card }, { phrases, cards, supplemental }) {
  if (questionType !== "word-meaning" && questionType !== "expression-meaning") return null;
  const [meaning, ...alternatives] = phrase.targets[word][5] ?? [];
  const answer = japaneseChoiceAt(phrase, word);
  if (!meaning || !answer) return null;

  const byId = new Map(cards.map(candidate => [candidate.id, candidate]));
  const excluded = phraseChoiceExclusions(phrase, byId);
  const correct = new Set([...card.acceptable, englishKey(meaning)].map(answerKey));
  const reviewedAlternatives = new Set(alternatives.map(gloss => answerKey(englishKey(gloss))));
  const candidates = new Map();
  function add(candidate, choice, gloss) {
    if (!candidate || !choice?.kana || !choice.romaji || !isPracticePartOfSpeech(candidate.partOfSpeech)
      || candidates.has(candidate.id) || excluded.hasCard(candidate)) return;
    if (!/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(choice.written ?? choice.kana)) return;
    const keys = [...candidate.acceptable, candidate.meaningKey, englishKey(gloss ?? candidate.meaning)];
    if (sharesAnswer(keys, correct)) return;
    candidates.set(candidate.id, { ...candidate, choice, reviewed: sharesAnswer(keys, reviewedAlternatives) });
  }
  for (const other of phrases) {
    if (other.cue === phrase.cue) continue;
    for (const [index, [id, , , , , glosses, , kind]] of other.targets.entries()) {
      if (isPracticeGrammar(kind)) continue;
      const candidate = byId.get(id);
      if (candidate) add(candidate, japaneseChoiceAt(other, index), glosses?.[0]);
    }
  }
  for (const candidate of supplemental?.values() ?? []) add(candidate, candidate);

  const preferred = prioritizeAlternatives(card, shufflePracticeItems([...candidates.values()]));
  preferred.sort((a, b) => Number(b.reviewed) - Number(a.reviewed));
  const choices = fourJapaneseChoices(answer, preferred.map(({ choice }) => choice));
  return choices && { meaning, choices, writtenSpan: answer.written ? phrase.japaneseTargets[word] : undefined };
}

export function quizChatQuestion({ id, choices, conjugation, englishTarget, example, phrase, word }, written) {
  const toKana = Boolean(conjugation || englishTarget);
  const line = englishTarget ? phrase.translation : example?.[1];
  const span = englishTarget ?? example?.slice(3, 5);
  const readings = conjugation ? conjugation.prompt : {
    written, kana: example[1], romaji: example[2],
    ...(!toKana && { targets: [phrase.japaneseTargets?.[word], span, example.slice(5, 7)] }),
  };
  return {
    prompt: conjugation?.prompt.kana ?? spanText(Array.from(line), span),
    toKana,
    choices: choices.map(choice => toKana ? choice.kana : choice.meaning),
    ...(conjugation ? { label: conjugation.label } : { line }),
    readings,
    id,
  };
}

function japaneseQuestion(phrase, word, card, byId) {
  const prepared = phrase.targets[word][5];
  const meaning = prepared?.[0];
  if (phrase.targets.length < quizKeys.length || !phrase.translation || !card.partOfSpeech || !meaning) return null;
  const englishTarget = translationSpan(phrase.translation, meaning);
  if (!englishTarget) return null;
  const [start, end] = englishTarget;
  if (phrase.targets.some(([, , , , , glosses], index) => {
    if (index === word) return false;
    const other = translationSpan(phrase.translation, glosses?.[0]);
    return other && start < other[1] && other[0] < end;
  })) return null;

  function choiceAt(index) {
    const choice = japaneseChoiceAt(phrase, index);
    return phrase.japanese?.trim() && !choice?.written ? null : choice;
  }
  const answer = choiceAt(word);
  if (!answer) return null;
  const correct = englishKey(meaning);
  const hue = colorHue(correct);
  const glosses = new Set([...card.acceptable, correct].map(answerKey));
  const candidates = phrase.targets.flatMap(([id, , , , , contextual], index) => {
    const candidate = byId.get(id);
    if (id === card.id || !candidate || !isPracticePartOfSpeech(candidate.partOfSpeech)
      || sharesAnswer([...candidate.acceptable, englishKey(contextual?.[0] ?? candidate.meaning)], glosses, hue)) return [];
    const choice = choiceAt(index);
    return choice ? [{ ...candidate, choice }] : [];
  });
  const choices = fourJapaneseChoices(answer, prioritizeAlternatives(card, shufflePracticeItems(candidates))
    .map(({ choice }) => choice));
  return choices && { englishTarget, choices };
}

export function nextPhraseQuestion(phrases, cards, phraseIndex = 0, wordIndex = 0, preferJapanese = false,
  fallbackCards = [], skip) {
  const byId = new Map(cards.map(card => [card.id, card]));
  let episode, fallback;
  for (let line = phraseIndex; line < phrases.length; line++) {
    const phrase = phrases[line];
    const excluded = phraseChoiceExclusions(phrase, byId);
    for (let word = line === phraseIndex ? wordIndex : 0; word < phrase.targets.length; word++) {
      const target = phrase.targets[word];
      if (skip?.(phrase, target, word)) continue;
      const [id, , , , , prepared, , questionType] = target;
      const card = byId.get(id);
      if (!card) continue;
      const safe = prepared?.filter((meaning, index) => !index || !excluded.hasMeaning(meaning));
      if (questionType) {
        if (safe?.length !== quizKeys.length) continue;
        return { card, phrase, line, word, questionType, example: phraseExample(phrase, target),
          choices: preparedQuizChoices(id, safe) };
      }
      if (!isPracticePartOfSpeech(card.partOfSpeech)) {
        if (safe?.length !== quizKeys.length) continue;
        return { card, phrase, line, word, example: phraseExample(phrase, target),
          choices: preparedQuizChoices(id, safe) };
      }
      episode ??= shufflePracticeItems(cards);
      fallback ??= shufflePracticeItems(fallbackCards);
      const candidates = prioritizePhraseAlternatives(card, safe,
        episode.filter(candidate => !excluded.hasCard(candidate)),
        fallback.filter(candidate => !excluded.hasCard(candidate)));
      const question = (preferJapanese && japaneseQuestion(phrase, word, card, byId))
        || englishQuestion(card, safe, candidates)
        || (!preferJapanese && japaneseQuestion(phrase, word, card, byId));
      if (question) return { card, phrase, line, word, example: phraseExample(phrase, target), ...question };
    }
  }
}

const reviewInterval = 2;

export function subtitleOccurrence(phrase, word) {
  return JSON.stringify([phrase.cue, word]);
}

export function subtitlePhraseQuestion({ phrases, previousPhrases = [] }, line, englishFirst, skip, end = phrases.length) {
  if (line >= end) return null;
  const normalize = text => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  function pair(phrase) {
    const written = phrase.japanese ?? "";
    const meaning = phrase.translation?.trim() ?? "";
    const kana = phrase.kana ?? "";
    const romaji = phrase.romaji?.trim() ?? "";
    const writtenKey = normalize(written);
    const meaningKey = normalize(meaning);
    const readingKey = normalize(hiraganaKey(kana));
    return writtenKey && meaningKey && readingKey && romaji && {
      id: phrase.cue, written, meaning, kana, romaji, writtenKey, meaningKey, readingKey,
      targets: phrase.targets, japaneseTargets: phrase.japaneseTargets, readingHints: phrase.readingHints,
    };
  }
  const current = phrases.map(pair);
  const prior = previousPhrases.map(pair).filter(Boolean);
  const available = current.filter(Boolean);
  const choiceKey = englishFirst ? "writtenKey" : "meaningKey";
  for (; line < end; line++) {
    const phrase = phrases[line];
    const correct = current[line];
    if (!correct || skip?.(phrase)) continue;
    const size = correct[choiceKey].length;
    const distance = item => Math.abs(item[choiceKey].length - size);
    const byLength = (a, b) => distance(a) - distance(b);
    const choices = [correct];
    for (const candidate of [...available.slice().sort(byLength), ...prior.slice().sort(byLength)]) {
      if (choices.some(used => candidate.id === used.id || candidate.writtenKey === used.writtenKey
        || candidate.meaningKey === used.meaningKey || (candidate.readingKey && candidate.readingKey === used.readingKey))) continue;
      choices.push(candidate);
      if (choices.length === quizKeys.length) {
        return { phrase, line, englishFirst, wholePhrase: true, choices: shufflePracticeItems(choices) };
      }
    }
  }
  return null;
}

export function createSubtitleRetries() {
  const attempted = new Set();
  const missed = new Map();
  let lastRetry = -Infinity;

  return {
    hasAttempted: occurrence => attempted.has(occurrence),
    pending: occurrence => missed.get(occurrence)?.question,
    record(question, correct, turn) {
      const { occurrence, missedChoices } = question;
      const previous = missed.get(occurrence)?.question;
      attempted.add(occurrence);
      missed.delete(occurrence);
      if (previous) lastRetry = turn;
      if (!correct) {
        missed.set(occurrence, { question: { ...(previous ?? question), missedChoices }, turn });
      }
    },
    next(turn, exhausted, enabled = () => true) {
      for (const miss of missed.values()) {
        if (enabled(miss.question) && (exhausted || turn - Math.max(lastRetry, miss.turn) >= reviewInterval)) {
          return miss.question;
        }
      }
    },
  };
}

export function createSubtitlePractice() {
  const taught = new Set();
  const replays = new Map();
  const grammarShown = new Set();
  const retries = createSubtitleRetries();
  function next({ phrases, cards, fallbackCards }, line, word, preferJapanese, includeMisses = false,
    retryEnabled = () => true) {
    const skip = (phrase, target, index) => {
      const miss = retries.pending(subtitleOccurrence(phrase, index));
      return (grammarShown.has(phrase.cue) && !isPracticeGrammar(target[7]))
        || (miss && (!includeMisses || !retryEnabled(miss)));
    };
    return nextPhraseQuestion(phrases, cards, line, word, preferJapanese, fallbackCards, skip);
  }
  return {
    next,
    retries,
    isNewWord(card, record) {
      return !taught.has(card.id) && !wasTaughtOrRecalled(card, record);
    },
    teach({ card, phrase, questionType }) {
      taught.add(card.id);
      if (!isPracticeGrammar(questionType)) replays.set(phrase.cue, "pending");
    },
    showGrammar({ phrase }) {
      // Form answers and particle explanations can give away meanings elsewhere in the cue.
      grammarShown.add(phrase.cue);
    },
    hasReplay(cue) {
      return replays.has(cue);
    },
    advance(deck, { phrase: { cue }, line, word }, preferJapanese) {
      const question = next(deck, line, word + 1, preferJapanese);
      const finishesMeanings = question?.phrase.cue !== cue || isPracticeGrammar(question.questionType);
      if (finishesMeanings && replays.get(cue) === "pending") {
        const replay = next(deck, line, 0, preferJapanese);
        if (replay?.phrase.cue === cue && !isPracticeGrammar(replay.questionType)) {
          replays.set(cue, "in progress");
          return { question: replay, replay: true };
        }
      }
      if (finishesMeanings) replays.delete(cue);
      return { question };
    },
  };
}

export function episodeQuestionFor(card, cards, exposed = () => false) {
  const example = card?.examples?.find(example => !exposed(example));
  if (!example) return undefined;
  const alternatives = distractors(card, prioritizeAlternatives(card, cards));
  if (alternatives.length === quizKeys.length - 1) {
    return { card, choices: shufflePracticeItems([card, ...alternatives]), example };
  }
}

export function nextEpisodeQuestion({ cards, fresh, next }, { turn, seen, retries, forward }, exposed = () => false) {
  let ready;
  let earliest;
  for (const retry of retries.values()) {
    const { question } = retry;
    const example = [question.example, ...(question.card.examples ?? [])].find(line => !exposed(line));
    if (!example) continue;
    const available = { ...retry, question: { ...question, example, review: true } };
    if (retry.after <= turn && (!ready || retry.correct < ready.correct)) ready = available;
    if (!earliest || retry.after < earliest.after) earliest = available;
  }
  if (ready && forward >= reviewInterval) return ready.question;

  const shuffled = shufflePracticeItems(cards);
  for (const card of fresh) {
    if (seen.has(card.id) || !card.examples?.some(example => !exposed(example))) continue;
    const question = episodeQuestionFor(card, shuffled, exposed);
    if (question) return question;
    if (next) return undefined;
  }
  if (next) return undefined;
  const retry = ready ?? earliest;
  return retry?.question ?? null;
}
