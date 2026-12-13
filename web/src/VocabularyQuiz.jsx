import { useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { EpisodeTimeline } from "./EpisodeTimeline.jsx";
import { PracticeChat } from "./PracticeChat.jsx";
import { PracticeSettings } from "./PracticeSettings.jsx";
import { PracticeLookupCard, renderPracticeRuby } from "./PracticeWordCard.jsx";
import { episodeShuffleCues, isPracticeGrammar, subtitleCueId } from "./practice-deck.mjs";
import { practiceFurigana } from "./practice-furigana.mjs";
import { masteryAt, recallReviewDue, shufflePracticeItems } from "./vocabulary-practice.mjs";
import { createSubtitlePractice, createSubtitleRetries, japaneseRecallQuestion, quizChatQuestion,
  quizContextSpans, quizKeys, subtitleOccurrence, subtitlePhraseQuestion } from "./vocabulary-quiz.mjs";

const correctFeedbackMs = 350;
const incorrectFeedbackMs = 500;
const subtitleIncorrectFeedbackMs = 1500;
const tapVibrationMs = 35;
const instructions = {
  "word-meaning": "What does the highlighted word mean here?",
  "expression-meaning": "What does the highlighted expression mean here?",
  "verb-form": "What does the highlighted verb form tell you?",
  "grammar-function": "What does the highlighted part do here?",
};

export function QuizAnswer({ index, locked, feedback, selected = Boolean(feedback), onPick, children }) {
  return <button type="button" className="practice__quiz-choice"
    aria-keyshortcuts={locked ? undefined : quizKeys[index]} aria-disabled={locked || undefined}
    data-quiz-feedback={feedback} data-chosen={selected ? "true" : undefined}
    onClick={({ nativeEvent }) => {
      const touch = nativeEvent.pointerType === "touch" || nativeEvent.sourceCapabilities?.firesTouchEvents === true;
      onPick(index, touch);
    }}>
    <span className="practice__quiz-choice-face">
      <kbd aria-hidden="true">{quizKeys[index]}</kbd>
      {children}
      {feedback && <span className="practice__quiz-feedback" aria-hidden="true">
        {feedback === "correct" ? "✓" : "×"}
      </span>}
    </span>
  </button>;
}

function ReviewResult({ count, hadCandidates, repeatButton, onRepeat }) {
  return <section className="practice__review-result">
    <div className="practice__review-art" aria-hidden="true">
      <img src="/assets/fox.png" width="256" height="256" alt="" />
      {count > 0 && <span>✓</span>}
    </div>
    <div role="status">
      <h3>{count > 0 ? "Review complete" : "Nothing to review yet"}</h3>
      {count > 0 ? <p>{count.toLocaleString()} {count === 1 ? "question" : "questions"} completed</p>
        : <p>{hadCandidates ? "No due words or new starred words with a reviewed subtitle are ready."
          : "Practice an episode or star words to build your review queue."}</p>}
    </div>
    {count > 0 && <button type="button" className="install" ref={repeatButton} onClick={onRepeat}>
      <span className="install__face">Review again</span>
    </button>}
  </section>;
}

export function JapaneseReadings({ written, kana, romaji, showWritten = true }) {
  return <>
    <span className="practice__japanese-readings" lang="ja">
      {showWritten && <span className="practice__original-japanese">{written}</span>}
      <strong>{kana}</strong>
    </span>
    <span lang="ja-Latn">{romaji}</span>
  </>;
}

function JapaneseReadingChoice({ written, kana, romaji, targets = [], japaneseTargets, readingHints }) {
  const text = written || kana;
  const characters = Array.from(text);
  const { furigana } = practiceFurigana(text, kana, targets, japaneseTargets, readingHints);
  return <span className="practice__recall-choice">
    <strong lang="ja">
      {furigana.length ? renderPracticeRuby(characters, furigana, 0, characters.length)
        : /[\p{Script=Han}々]/u.test(text) ? <ruby>{text}<rt>{kana}</rt></ruby> : text}
    </strong>
    <span lang="ja-Latn">{romaji}</span>
  </span>;
}

function ContextLine({ text, spans, script, renderWord, renderText, markTarget = true, hideTarget = false }) {
  const characters = Array.from(text);
  const part = renderText ?? ((start, end) => characters.slice(start, end).join(""));
  let previousEnd = 0;
  const pieces = spans.map(({ id, index, [script]: [start, end] }, position) => {
    const before = part(previousEnd, start);
    previousEnd = end;
    if (hideTarget && !id) return <span key={start}>{before}<mark className="practice__recall-blank">
      <span aria-hidden="true">＿＿</span><span className="sr-only" lang="en">blank</span>
    </mark></span>;
    const word = part(start, end);
    const content = id ? renderWord(word, index ?? position, script) : markTarget ? <mark>{word}</mark> : word;
    return <span key={start}>{before}{content}</span>;
  });
  return <>{pieces}{part(previousEnd, characters.length)}</>;
}

function ContextPrompt({ example, japanese, japaneseTarget, phrase, cardId, answer, progress, asOf,
  onPeek, onAsk, markTarget, hideTarget, children }) {
  const [, kana, romaji] = example;
  const [hover, setHover] = useState(null);
  const [focus, setFocus] = useState(null);
  const [peek, setPeek] = useState(null);
  const promptRef = useRef(null);
  const romajiAnchorRef = useRef(null);
  const tooltipRef = useRef(null);
  const openerRef = useRef(null);
  const tooltipId = useId();
  const highlighted = hover ?? focus;
  const spans = quizContextSpans(example, cardId, answer);
  const { targets, japaneseTargets, readingHints } = phrase;
  const ruby = useMemo(() => japanese && (!markTarget || japaneseTarget)
    ? practiceFurigana(japanese, kana, targets, japaneseTargets, readingHints) : null,
  [japanese, kana, markTarget, japaneseTarget, targets, japaneseTargets, readingHints]);
  const japaneseSpans = ruby && spans.flatMap((span, index) => {
    const offsets = span.id ? ruby.span(span.kana) : japaneseTarget;
    return offsets ? [{ ...span, index, japanese: offsets }] : [];
  });
  const word = spans[peek?.index];
  const record = word && progress.get(word.id);
  const mastery = record?.halfLife || record?.reviewContext ? masteryAt(record, asOf) : undefined;
  const kanaReading = word && Array.from(kana).slice(...word.kana).join("");
  const writtenSpan = word && ruby?.span(word.kana);
  const surface = writtenSpan ? Array.from(japanese).slice(...writtenSpan).join("") : kanaReading;
  const dictionaryForm = word?.dictionaryForm ?? word?.written;

  useLayoutEffect(() => {
    if (!peek) return;
    const prompt = promptRef.current;
    const readingArea = prompt.parentElement;
    const responseArea = readingArea.nextElementSibling;
    const tooltip = tooltipRef.current;
    const romajiAnchor = romajiAnchorRef.current;
    if (!tooltip || !romajiAnchor) return;
    function position() {
      const bounds = prompt.getBoundingClientRect();
      const region = readingArea.getBoundingClientRect();
      const trigger = romajiAnchor.getBoundingClientRect();
      const center = trigger.left + trigger.width / 2 - bounds.left;
      const width = tooltip.offsetWidth;
      const left = Math.max(0, Math.min(center - width / 2, bounds.width - width));
      const arrow = Math.max(8, Math.min(center - left, width - 8));
      const height = tooltip.offsetHeight;
      const gap = 9;
      const below = bounds.bottom + gap;
      const above = bounds.top - gap - height >= region.top
        || below + height > responseArea.getBoundingClientRect().top;
      const aboveAnchor = bounds.top - gap - height >= region.top ? bounds : trigger;
      const top = above ? Math.max(region.top, aboveAnchor.top - gap - height) : below;
      tooltip.style.setProperty("--peek-left", `${left}px`);
      tooltip.style.setProperty("--peek-arrow", `${arrow}px`);
      tooltip.style.setProperty("--peek-top", `${top - bounds.top}px`);
      tooltip.toggleAttribute("data-above", above);
    }
    position();
    const observer = new ResizeObserver(position);
    observer.observe(prompt);
    observer.observe(readingArea);
    observer.observe(responseArea);
    observer.observe(romajiAnchor);
    observer.observe(tooltip);
    return () => observer.disconnect();
  }, [peek]);

  useEffect(() => {
    if (!peek) return;
    function dismissOnOutside(event) {
      if (!tooltipRef.current?.contains(event.target) && !event.target.closest?.(".practice__peek-word")) {
        setPeek(null);
      }
    }
    function dismissOnEscape(event) {
      if (event.key === "Escape") {
        event.preventDefault();
        if (tooltipRef.current?.contains(document.activeElement)) openerRef.current?.focus();
        setPeek(null);
      }
    }
    document.addEventListener("pointerdown", dismissOnOutside);
    document.addEventListener("keydown", dismissOnEscape);
    return () => {
      document.removeEventListener("pointerdown", dismissOnOutside);
      document.removeEventListener("keydown", dismissOnEscape);
    };
  }, [peek]);

  function renderWord(text, index, script) {
    if (!onPeek) return text;
    return <button type="button" className="practice__peek-word"
      ref={script === "romaji" && peek?.index === index ? romajiAnchorRef : undefined}
      data-highlighted={highlighted === index || undefined}
      aria-expanded={peek?.index === index}
      aria-controls={peek?.index === index ? tooltipId : undefined}
      onPointerEnter={event => { if (event.pointerType !== "touch") setHover(index); }}
      onPointerLeave={() => setHover(value => value === index ? null : value)}
      onFocus={() => setFocus(index)} onBlur={() => setFocus(value => value === index ? null : value)}
      onClick={event => {
        if (peek?.index === index && peek.script === script) setPeek(null);
        else if (onPeek()) {
          openerRef.current = event.currentTarget;
          setPeek({ index, script });
        }
      }}>{text}</button>;
  }

  const japaneseCharacters = ruby ? Array.from(japanese) : [];

  return <div className="practice__context" ref={promptRef}>
    <div className="practice__prompt" id="practice-prompt" data-context="true"
      style={{ "--context-length": Array.from(ruby ? japanese : kana).length }}>
      <div className="practice__japanese-readings" lang="ja">
        <strong>{ruby ? <ContextLine text={japanese} spans={japaneseSpans} script="japanese"
          renderText={(start, end) => renderPracticeRuby(japaneseCharacters, ruby.furigana, start, end)}
          renderWord={renderWord} markTarget={markTarget} hideTarget={hideTarget} />
          : <ContextLine text={kana} spans={spans} script="kana" renderWord={renderWord}
            markTarget={markTarget} hideTarget={hideTarget} />}</strong>
      </div>
      <span lang="ja-Latn"><ContextLine text={romaji} spans={spans} script="romaji" renderWord={renderWord}
        markTarget={markTarget} hideTarget={hideTarget} /></span>
    </div>
    {children}
    {word && <PracticeLookupCard id={tooltipId} ref={tooltipRef}
      role={onAsk ? "group" : "tooltip"} aria-label={onAsk ? "Word lookup" : undefined}
      meaning={word.meaning} pos={word.pos} verbGroup={word.verbGroup} mastery={mastery}
      dictionaryForm={dictionaryForm !== surface ? dictionaryForm : undefined}>
      {onAsk && <button type="button" className="practice-chat__word" aria-label="Ask about this word" onClick={() => {
        onAsk({ surface, reading: kanaReading, meaning: word.meaning });
        setPeek(null);
      }}>Ask</button>}
    </PracticeLookupCard>}
    <span className="practice__announcement" role="status">
      {word && <><span lang="ja">{kanaReading}</span>{" "}<span lang="en">{word.meaning}</span></>}
    </span>
  </div>;
}

function chatLine(phrase) {
  const japanese = phrase?.japanese || phrase?.kana;
  return japanese ? { japanese, translation: phrase.translation || undefined } : null;
}

function PhrasePrompt({ phrase, englishFirst }) {
  if (englishFirst) return <div className="practice__phrase-prompt" id="practice-prompt" lang="en">{phrase.translation}</div>;
  const japanese = phrase.japanese;
  const characters = Array.from(japanese);
  const furigana = phrase.kana ? practiceFurigana(japanese, phrase.kana, phrase.targets,
    phrase.japaneseTargets, phrase.readingHints).furigana : [];
  return <div className="practice__phrase-prompt" id="practice-prompt">
    <strong lang="ja">{renderPracticeRuby(characters, furigana, 0, characters.length)}</strong>
    {phrase.romaji && <span lang="ja-Latn">{phrase.romaji}</span>}
  </div>;
}

export function VocabularyQuiz({
  practice, progress, asOf, loading, saveAppearances, saveTeaching, onComboOutcome, playSuccessSound,
  saveOutcome, episodeId, dialogRef, renderProgress, reviewing, hadCandidates,
}) {
  const [question, setQuestion] = useState(null);
  const [lastQuestion, setLastQuestion] = useState(null);
  const [announcement, setAnnouncement] = useState("");
  const [completed, setCompleted] = useState(false);
  const [seeking, setSeeking] = useState(false);
  const [seekError, setSeekError] = useState("");
  const [chatStarted, setChatStarted] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatSelection, setChatSelection] = useState(null);
  const [completedAnswers, setCompletedAnswers] = useState([]);
  const [formats, setFormats] = useState({ choices: true, japanese: true, phrases: true });
  const [shuffle, setShuffle] = useState(false);
  const chatId = useId();
  const chatButton = useRef(null);
  const newWordLabel = useId();
  const [subtitles] = useState(createSubtitlePractice);
  const [phraseRetries] = useState(createSubtitleRetries);
  const { retries } = subtitles;
  const game = useRef({ page: null, question: null, turn: 0, phraseTurn: 0, nextPhraseEnglish: false,
    nextWordFormat: "choices",
    lastPlayed: new Map(), timer: null, seeking: false,
    seekingPage: false, shuffle: null, pendingQuestions: [], previousPhrase: null, lastPhrase: null });
  const board = useRef(null);
  const repeatButton = useRef(null);
  const focused = useRef(false);
  const deck = practice.deck;
  const page = reviewing ? deck?.reviewQuestions : deck?.phrases;
  const shuffleCues = useMemo(() => reviewing || !deck ? [] : episodeShuffleCues(deck), [deck, reviewing]);
  const questionId = question?.id;

  function show(next, replay = false, resume, enabled = formats) {
    const current = game.current;
    const wholePhrase = next?.wholePhrase;
    const modeRetries = wholePhrase ? phraseRetries : retries;
    if (!reviewing && isPracticeGrammar(next?.questionType)) subtitles.showGrammar(next);
    const now = Date.now();
    const occurrence = !reviewing && next ? subtitleOccurrence(next.phrase, wholePhrase ? "phrase" : next.word) : null;
    const retry = modeRetries.pending(occurrence);
    const record = next?.card && progress.get(next.card.id);
    const teaching = next?.card && !retry && (!reviewing || next.introducing) && subtitles.isNewWord(next.card, record);
    const delayedReview = next?.card && !reviewing && !current.lastPlayed.has(next.card.id)
      && recallReviewDue(next.card, record, now);
    const wordFormat = enabled[current.nextWordFormat] ? current.nextWordFormat : enabled.choices ? "choices" : "japanese";
    const format = retry?.format ?? (wholePhrase ? "phrases" : wordFormat);
    const japaneseRecall = retry ? retry.japaneseRecall
      : next?.card && !reviewing && !teaching && format === "japanese" ? japaneseRecallQuestion(next, deck) : null;
    current.question = next ? { ...(retry ?? next), line: next.line, occurrence, id: crypto.randomUUID(),
      format, japaneseRecall, missedChoices: retry?.missedChoices ?? [], peeked: false, chatAssisted: false,
      delayedReview, teaching, replay, resume, retry: Boolean(retry) } : null;
    setAnnouncement(retry ? "Try this question again." : replay ? "Again." : "");
    setSeekError("");
    setQuestion(current.question);
    setChatSelection(null);
    if (next) {
      if (wholePhrase && !retry) current.nextPhraseEnglish = !next.englishFirst;
      if (current.lastPhrase && current.lastPhrase.cue !== next.phrase?.cue) current.previousPhrase = current.lastPhrase;
      current.lastPhrase = next.phrase;
      setLastQuestion(current.question);
      if (!wholePhrase && !retries.hasAttempted(occurrence)) {
        saveAppearances([current.question], now);
      }
    }
  }

  function phraseQuestionAt(line, end, enabled, includeMisses = false) {
    if (!enabled.phrases) return null;
    return subtitlePhraseQuestion(deck, line, game.current.nextPhraseEnglish,
      phrase => !includeMisses && phraseRetries.pending(subtitleOccurrence(phrase, "phrase")), end);
  }

  function episodeQuestionAt(line, enabled = formats, includeMisses = false, end = page.length) {
    const word = enabled.choices || enabled.japanese
      ? subtitles.next(deck, line, 0, Math.random() < .5, includeMisses, retry => enabled[retry.format]) : null;
    return phraseQuestionAt(line, Math.min(end, word?.line ?? end), enabled, includeMisses) ?? word;
  }

  async function seekShuffledCue(after) {
    const current = game.current;
    if (current.seeking) return;
    current.seeking = true;
    setSeeking(true);
    setSeekError("");
    try {
      await practice.seek(after);
    } catch {
      setSeekError("Couldn’t load the next shuffled subtitle.");
    } finally {
      current.seeking = false;
      setSeeking(false);
    }
  }

  function showNextShuffledCue(enabled = formats) {
    const queue = game.current.shuffle;
    practice.preload(queue);
    while (queue.length) {
      const { cue, after } = queue[0];
      const line = page.findIndex(phrase => subtitleCueId(phrase.cue) === cue);
      if (line < 0) {
        void seekShuffledCue(after);
        return;
      }
      queue.shift();
      const next = episodeQuestionAt(line, enabled, true, line + 1);
      if (next?.phrase.cue === page[line].cue) {
        show(next, false, undefined, enabled);
        practice.preload(queue);
        return;
      }
    }
    continueSubtitle({}, enabled);
  }

  function applySettings(enabled, shuffled) {
    const current = game.current;
    const currentCue = current.question?.resume?.question?.phrase.cue ?? current.question?.phrase.cue
      ?? (shuffled !== shuffle ? lastQuestion?.phrase.cue : undefined);
    setFormats(enabled);
    setShuffle(shuffled);
    if (shuffled && !shuffle) {
      setCompleted(false);
      const queue = shufflePracticeItems(shuffleCues);
      if (queue.length > 1 && currentCue && queue[0].cue === subtitleCueId(currentCue)) {
        [queue[0], queue[1]] = [queue[1], queue[0]];
      }
      current.shuffle = queue;
      showNextShuffledCue(enabled);
      return;
    }
    if (!shuffled) current.shuffle = null;
    const changedFormats = Object.keys(enabled).some(format => enabled[format] !== formats[format]);
    if (shuffled === shuffle && (!changedFormats || enabled[current.question?.format])) return;
    setCompleted(false);
    const line = Math.max(0, page.findIndex(phrase => phrase.cue === currentCue));
    const next = episodeQuestionAt(line, enabled, true, shuffled ? line + 1 : page.length);
    if (next && (!shuffled || next.phrase.cue === currentCue)) show(next, false, undefined, enabled);
    else continueSubtitle({}, enabled);
  }

  function continueSubtitle(forward, enabled = formats) {
    const { shuffle: queue, turn, phraseTurn } = game.current;
    const exhausted = !forward.question && (queue ? !queue.length : !deck.next);
    const betweenCues = queue ? !forward.question : forward.question || exhausted;
    const retry = betweenCues && (retries.next(turn, exhausted, miss => enabled[miss.format])
      ?? (enabled.phrases && phraseRetries.next(phraseTurn, exhausted)));
    if (retry) show(retry, false, forward, enabled);
    else if (!forward.question && queue?.length) showNextShuffledCue(enabled);
    else {
      show(forward.question, forward.replay, undefined, enabled);
      if (queue && exhausted) setCompleted(true);
    }
  }

  function advanceSubtitle(shown) {
    if (shown.resume) {
      const { question } = shown.resume;
      const available = !question || (question.wholePhrase ? formats.phrases : formats.choices || formats.japanese);
      const next = available ? shown.resume : {
        question: episodeQuestionAt(question.wholePhrase ? question.line + 1 : question.line),
      };
      continueSubtitle(next);
      return;
    }
    const shuffled = game.current.shuffle;
    if (shown.wholePhrase) {
      continueSubtitle(shuffled ? {} : { question: episodeQuestionAt(shown.line + 1) });
      return;
    }
    const forward = subtitles.advance(deck, shown, Math.random() < .5);
    const end = shuffled ? shown.line + 1 : page.length;
    const phrase = phraseQuestionAt(shown.line, Math.min(end, forward.question?.line ?? end), formats);
    if (phrase) continueSubtitle({ question: phrase });
    else continueSubtitle(shuffled && forward.question?.phrase.cue !== shown.phrase.cue ? {} : forward);
  }

  function teach() {
    const current = game.current;
    const shown = current.question;
    if (!shown?.teaching || current.seeking || controlsBlocked) return;
    saveTeaching(shown.card);
    if (!reviewing) subtitles.teach(shown);
    if (reviewing || isPracticeGrammar(shown.questionType)) {
      current.question = { ...shown, teaching: false };
      setQuestion(current.question);
      board.current?.focus({ preventScroll: true });
      return;
    }
    advanceSubtitle(shown);
  }

  async function jumpToPhrase([, cue, after]) {
    const current = game.current;
    if (current.shuffle || current.seeking || current.question?.chosen || (!current.question && !completed)) return;
    const line = page.findIndex(phrase => phrase.cue.endsWith(`:${cue}`));
    if (line >= 0) {
      setCompleted(false);
      show(episodeQuestionAt(line, formats, true));
      return;
    }
    current.seeking = true;
    current.seekingPage = true;
    setSeeking(true);
    setSeekError("");
    try {
      await practice.seek(after);
    } catch {
      current.seekingPage = false;
      setSeekError("Couldn’t jump to that subtitle. Try scrubbing again.");
    } finally {
      current.seeking = false;
      setSeeking(false);
    }
  }

  const openPage = useEffectEvent(() => {
    const current = game.current;
    if (!page || current.page === page) return;
    current.page = page;
    setCompleted(false);
    if (reviewing) {
      current.lastPlayed.clear();
      current.pendingQuestions = page.slice(1);
      show(page[0]);
    } else if (current.shuffle) {
      const target = current.shuffle[0];
      if (target && !page.some(phrase => subtitleCueId(phrase.cue) === target.cue)) {
        setSeekError("Couldn’t find the next shuffled subtitle.");
        return;
      }
      showNextShuffledCue();
    } else {
      const next = episodeQuestionAt(0, formats, current.seekingPage);
      if (current.seekingPage && next) show(next);
      else continueSubtitle({ question: next });
      current.seekingPage = false;
    }
  });
  useEffect(() => { openPage(); }, [page]);

  const finishPage = useEffectEvent(() => {
    if (!page || game.current.page !== page || game.current.question || game.current.shuffle || practice.error) return;
    if (deck.next) void practice.refill();
    else setCompleted(true);
  });
  useEffect(() => { finishPage(); }, [deck, questionId, completed, practice.error]);

  useEffect(() => {
    const current = game.current;
    return () => clearTimeout(current.timer);
  }, []);
  useLayoutEffect(() => {
    if (completed && document.activeElement === document.body) repeatButton.current?.focus({ preventScroll: true });
    if (!questionId) return;
    const dialog = dialogRef.current;
    if (!chatOpen && dialog.scrollTop) dialog.scrollTop = 0;
    if (!focused.current || document.activeElement === document.body || board.current.contains(document.activeElement)) {
      focused.current = true;
      board.current.focus({ preventScroll: true });
    }
  }, [completed, dialogRef, questionId, chatOpen]);

  function answer(index, touch = false) {
    const current = game.current;
    const shown = current.question;
    if (!shown || shown.id !== questionId || shown.teaching || shown.chosen || current.seeking || controlsBlocked) return;
    const choice = displayedChoices[index];
    if (!choice) return;

    const { card, wholePhrase } = shown;
    const modeRetries = wholePhrase ? phraseRetries : retries;
    const turn = wholePhrase ? "phraseTurn" : "turn";
    const correct = choice.id === answerId;
    const firstAttempt = !shown.missedChoices.length && !modeRetries.hasAttempted(shown.occurrence);
    if (firstAttempt && !shown.chatAssisted && !shown.peeked && !wholePhrase) {
      const lastTurn = current.lastPlayed.get(card.id) ?? -Infinity;
      const review = reviewing ? !shown.introducing : shown.delayedReview;
      saveOutcome(shown, { correct, choices: displayedChoices.length,
        spaced: current.turn - lastTurn >= 2, review, direction: shown.japaneseRecall ? "japanese" : "english" });
      current.lastPlayed.set(card.id, current.turn);
    }
    if (firstAttempt) current[turn]++;
    if (!reviewing && firstAttempt && !wholePhrase && !isPracticeGrammar(shown.questionType)) {
      if (shown.japaneseRecall) current.nextWordFormat = "choices";
      else if (shown.format === "choices") current.nextWordFormat = "japanese";
    }
    const missedChoices = correct || shown.missedChoices.includes(choice.id)
      ? shown.missedChoices : [...shown.missedChoices, choice.id];
    if (shown.occurrence) modeRetries.record({ ...shown, missedChoices }, correct, current[turn]);
    if (touch) navigator.vibrate?.(tapVibrationMs);
    if (!reviewing && !correct) onComboOutcome("miss");
    if (!reviewing && correct && !shown.peeked && !shown.chatAssisted && firstAttempt) onComboOutcome("correct");
    if (correct) {
      const missedIndices = displayedChoices.flatMap((option, position) => missedChoices.includes(option.id) ? [position] : []);
      const answered = { ...makeChatQuestion(shown), correctChoice: index, missedChoices: missedIndices };
      setCompletedAnswers(previous => [...previous, { ...answered, number: previous.length + 1 }]);
      playSuccessSound();
    }
    const correctChoice = displayedChoices.find(option => option.id === answerId);
    const correctLabel = wholePhrase && shown.englishFirst ? correctChoice.written : correctChoice.meaning ?? correctChoice.kana;
    setAnnouncement(correct ? "Correct." : reviewing ? "Incorrect. Try again."
      : `Incorrect. Correct answer: ${correctLabel}.`);
    current.question = { ...shown, chosen: choice.id, feedback: correct ? "correct" : "incorrect",
      missedChoices };
    setQuestion(current.question);
    current.timer = setTimeout(() => {
      current.timer = null;
      if (!reviewing) advanceSubtitle(shown);
      else if (correct) show(current.pendingQuestions.shift());
      else {
        current.question = { ...current.question, chosen: null, feedback: null };
        setAnnouncement("");
        setQuestion(current.question);
      }
    }, correct ? correctFeedbackMs : reviewing ? incorrectFeedbackMs : subtitleIncorrectFeedbackMs);
  }

  function peekAtWord() {
    const current = game.current;
    if (!current.question || current.question.chosen || current.seeking) return false;
    current.question.peeked = true;
    if (!reviewing) onComboOutcome("reset");
    return true;
  }

  function handleKey(event) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.repeat) return;
    const index = quizKeys.indexOf(event.key);
    if (index === -1 || event.target.closest("input, textarea, select, [contenteditable]")) return;
    event.preventDefault();
    if (game.current.question?.teaching) {
      if (index === 0) teach();
      return;
    }
    answer(index);
  }

  const shown = question;
  const controlsBlocked = seeking || (shuffle && Boolean(seekError));
  const phrase = shown?.phrase;
  const wholePhrase = shown?.wholePhrase;
  const teaching = shown?.teaching;
  const japaneseRecall = !teaching ? shown?.japaneseRecall : null;
  const displayedChoices = japaneseRecall?.choices ?? shown?.choices;
  const answerId = wholePhrase ? phrase.cue : shown?.card.id;
  const hideTarget = Boolean(japaneseRecall && !shown.chosen);
  const englishTarget = teaching || japaneseRecall ? undefined : shown?.englishTarget;
  const japaneseChoices = Boolean(japaneseRecall || englishTarget || (wholePhrase && shown.englishFirst));
  const replayingCue = subtitles.hasReplay(phrase?.cue);
  const instruction = wholePhrase ? shown.englishFirst ? "Choose the matching Japanese phrase." : "Choose the matching English translation."
    : japaneseRecall ? "Fill in the missing Japanese."
    : shown && instructions[shown.questionType];
  const showTranslation = !instruction && !reviewing && (!replayingCue || teaching || englishTarget);
  const showReplayNotice = shown?.replay && replayingCue && !showTranslation;
  const presented = shown ?? lastQuestion;
  const timeline = presented?.phrase;
  const assessed = shown && !teaching && !shown.chosen ? shown.id : null;
  const activeQuestion = shown && !wholePhrase && !teaching && !hideTarget && (reviewing ? shown.feedback !== "correct" : !shown.chosen)
    ? makeChatQuestion(shown) : undefined;
  const previousPhrase = !reviewing && game.current.previousPhrase;
  const previous = Boolean(chatSelection?.previous && previousPhrase);
  const context = previous ? chatContext(previousPhrase) : chatContext(timeline, chatSelection?.word);
  const duration = deck?.timeline?.duration ?? timeline?.duration;
  const media = episodeId?.includes(":") ? "episode" : "movie";
  const position = reviewing && page ? page.length - game.current.pendingQuestions.length : 0;
  const round = reviewing && page?.length > 0 && (shown || completed)
    ? { number: completed ? page.length : position, total: page.length } : undefined;
  const phraseOnly = !formats.choices && !formats.japanese;
  const completion = game.current.turn || game.current.phraseTurn
    ? phraseOnly ? "Phrase practice complete." : "Practice complete."
    : phraseOnly ? "There aren’t enough paired subtitle phrases for this quiz."
    : "There aren’t any subtitle questions available for the selected modes.";

  function writtenPrompt({ phrase, word }) {
    return !reviewing || phrase?.japaneseTargets?.[word] ? phrase?.japanese : undefined;
  }

  function makeChatQuestion(question) {
    if (question.wholePhrase) {
      const { englishFirst, choices, id, phrase } = question;
      const prompt = englishFirst ? phrase.translation : phrase.japanese;
      return { id, toKana: englishFirst, prompt, line: prompt,
        choices: choices.map(choice => englishFirst ? choice.written : choice.meaning) };
    }
    const card = quizChatQuestion(question, writtenPrompt(question));
    return japaneseRecall ? { ...card, toKana: true, prompt: japaneseRecall.meaning,
      choices: japaneseRecall.choices.map(choice => choice.written || choice.kana) } : card;
  }

  function chatContext(line, word) {
    const index = !reviewing && line ? page?.findIndex(item => item.cue === line.cue) ?? -1 : -1;
    const data = chatLine(line);
    return data && {
      id: JSON.stringify([presented.id, line?.cue, word?.surface]), assessed: previous ? null : assessed,
      assisted: !previous && Boolean(assessed) && !shown.chatAssisted,
      data: { ...data, word, previous: index > 0 ? chatLine(page[index - 1]) : null,
        next: index >= 0 ? chatLine(page[index + 1]) : null, ...(!previous && activeQuestion && { question: activeQuestion }) },
    };
  }

  function openChat(word) {
    if (!context || game.current.seeking) return;
    if (word) setChatSelection({ word });
    setChatStarted(true);
    setChatOpen(true);
  }

  function closeChat() {
    setChatOpen(false);
    chatButton.current?.focus({ preventScroll: true });
  }

  function markChatAssisted(questionId) {
    const current = game.current.question;
    if (!current || current.id !== questionId || current.chatAssisted || (reviewing ? current.feedback === "correct" : current.chosen)) return;
    current.chatAssisted = true;
    if (!reviewing && !current.peeked) onComboOutcome("reset");
  }

  function repeatRound() {
    setCompletedAnswers([]);
    setLastQuestion(null);
    setChatStarted(false);
    setChatOpen(false);
    setChatSelection(null);
    practice.repeatReview();
  }

  return <div className="practice__quiz-session" data-chat-open={chatOpen || undefined} onKeyDown={handleKey}>
    {renderProgress({
      timeline: !reviewing && duration > 0 && <EpisodeTimeline duration={duration} stops={deck?.timeline?.stops}
        time={completed ? duration : timeline?.time}
        blocked={shuffle || seeking || Boolean(shown?.chosen) || (!shown && !completed)}
        label={media === "episode" ? "Episode" : "Movie"} onJump={jumpToPhrase} />,
      round,
      source: reviewing && shown && { title: shown.title, time: phrase?.time },
      settings: !reviewing && <PracticeSettings formats={formats} shuffle={shuffle} canShuffle={shuffleCues.length > 1}
        disabled={seeking || (!seekError && (Boolean(shown?.chosen) || (!shown && !completed)))}
        onApply={applySettings} />,
      chatToggle: context && { button: chatButton, id: chatId, open: chatOpen,
        onToggle: chatOpen ? closeChat : () => openChat() },
    })}
    {seekError && <p role="status">{seekError}{shuffle && <> {" "}
      <button type="button" onClick={() => showNextShuffledCue()}>Try again</button></>}</p>}
    {!shown && !practice.error && (completed
      ? reviewing ? <ReviewResult count={page.length} hadCandidates={hadCandidates}
        repeatButton={repeatButton} onRepeat={repeatRound} />
        : <p className="practice__review-result" role="status">{completion}</p>
      : !shuffle && loading)}
    {shown && <div className="practice__quiz"
      data-japanese-answers={japaneseChoices || undefined}
      data-phrase-quiz={wholePhrase || undefined}
      aria-busy={shuffle && seeking || undefined}
      ref={board} tabIndex={-1}>
      <div className="practice__quiz-prompt">
        {wholePhrase ? <PhrasePrompt phrase={phrase} englishFirst={shown.englishFirst} />
          : <ContextPrompt key={shown.id} example={shown.example} cardId={shown.card.id}
          answer={shown.choices.find(choice => choice.id === shown.card.id)?.meaning}
          japanese={writtenPrompt(shown)} phrase={phrase}
          japaneseTarget={japaneseRecall ? japaneseRecall.writtenSpan : englishTarget ? undefined : phrase.japaneseTargets?.[shown.word]}
          markTarget={!englishTarget} hideTarget={hideTarget} progress={progress} asOf={asOf}
          onPeek={(reviewing || !replayingCue) && !teaching && !japaneseChoices && !shown.delayedReview
            ? peekAtWord : undefined}
          onAsk={context ? openChat : undefined}>
          {japaneseRecall && <p className="practice__quiz-translation" id="practice-recall-clue" lang="en">{japaneseRecall.meaning}</p>}
          {showTranslation && <p id="practice-translation" className="practice__quiz-translation" lang="en">
            {englishTarget ? <ContextLine text={phrase.translation} spans={[{ english: englishTarget }]} script="english" />
              : phrase.translation ?? "English translation unavailable."}
          </p>}
        </ContextPrompt>}
      </div>
      <div className="practice__quiz-response">
        {!teaching && (instruction || shown.retry || showReplayNotice) && <p className="practice__quiz-instruction"
          id="practice-instruction">
          {shown.retry && <span className="practice__quiz-replay">Try this question again. </span>}
          {(instruction || showReplayNotice) && <span>
            {showReplayNotice && !shown.retry && <span className="practice__quiz-replay">Again: </span>}{instruction}
          </span>}
        </p>}
        {teaching ? <div className="practice__quiz-teaching">
          <p id={newWordLabel}>{isPracticeGrammar(shown.questionType) ? "New grammar" : "New word"}</p>
          <button type="button" className="practice__quiz-choice practice__quiz-teach"
            aria-describedby={`${newWordLabel} practice-prompt`} aria-keyshortcuts={controlsBlocked ? undefined : quizKeys[0]}
            aria-disabled={controlsBlocked || undefined} onClick={teach}>
            <span className="practice__quiz-choice-face">
              <kbd aria-hidden="true">{quizKeys[0]}</kbd>
              <span lang="en">{phrase.targets[shown.word][5]?.[0] ?? shown.card.meaning}</span>
            </span>
          </button>
        </div> : <div className="practice__quiz-choices" role="group"
          aria-label={wholePhrase ? japaneseChoices ? "Choose the Japanese phrase" : "Choose the English translation"
            : japaneseChoices ? "Choose the Japanese word" : "Choose the English meaning"}
          aria-describedby={japaneseRecall ? "practice-instruction practice-prompt practice-recall-clue"
            : instruction || shown.retry || showReplayNotice ? "practice-instruction practice-prompt"
            : showTranslation ? "practice-prompt practice-translation" : "practice-prompt"}>
          {displayedChoices.map((choice, index) => {
            const selected = choice.id === shown.chosen;
            const reveal = !reviewing && shown.feedback === "incorrect" && choice.id === answerId;
            const feedback = selected ? shown.feedback : reveal ? "correct" : undefined;
            return <QuizAnswer key={index} index={index} locked={Boolean(shown.chosen || controlsBlocked)}
              selected={selected} feedback={feedback} onPick={answer}>
              {japaneseRecall || (wholePhrase && japaneseChoices) ? <JapaneseReadingChoice {...choice} />
                : japaneseChoices ? <span className="practice__conjugation-reading">
                <JapaneseReadings {...choice} showWritten={Boolean(choice.written && choice.written !== choice.kana)} />
              </span> : <span lang="en">{choice.meaning}</span>}
            </QuizAnswer>;
          })}
        </div>}
      </div>
    </div>}
    {wholePhrase ? <span className="practice__announcement" aria-live="polite">
      {instruction} <span lang={shown.englishFirst ? "en" : "ja"}>{shown.englishFirst ? phrase.translation : phrase.japanese}</span>
    </span> : hideTarget ? <span className="practice__announcement" aria-live="polite">Fill in the missing Japanese. {japaneseRecall.meaning}</span>
    : <span className="practice__announcement" aria-live="polite">
      <span lang="ja">{phrase?.kana}</span>{" "}
      <span lang="ja-Latn">{phrase?.romaji}</span>{" "}
      <span lang="en">{showTranslation && phrase?.translation}</span>{" "}
      {englishTarget ? <span lang="en">{Array.from(phrase.translation).slice(...englishTarget).join("")}</span>
        : <span lang="ja">{shown && Array.from(shown.example[1])
          .slice(shown.example[3], shown.example[4]).join("")}</span>}
    </span>}
    <span className="practice__announcement" role="status">{announcement}</span>
    {chatStarted && context && <PracticeChat id={chatId} context={context} activeQuestion={activeQuestion} completedAnswers={completedAnswers}
      open={chatOpen} alternate={previousPhrase && (previous ? "Current line" : "Previous line")}
      reference={previous ? previousPhrase : teaching ? phrase : undefined}
      onSwitch={() => setChatSelection(previous ? null : { previous: true })}
      onClose={closeChat} onAssist={markChatAssisted} />}
  </div>;
}
