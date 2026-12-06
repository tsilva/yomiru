import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { episodeCode } from "./library-episodes.mjs";
import { timestamp } from "./EpisodeTimeline.jsx";
import { reviewedVocabularyProgress } from "./library-mastery.mjs";
import { deckPracticeStats } from "./practice-deck.mjs";
import { usePracticeDeck } from "./use-practice-deck.mjs";
import { readPracticeProgress, savePracticeAppearances, savePracticeOutcome, savePracticeTeaching }
  from "./vocabulary-practice-storage.mjs";
import { VocabularyQuiz } from "./VocabularyQuiz.jsx";
import { VocabularyProgress } from "./VocabularyProgress.jsx";
import { PracticeComboFox } from "./PracticeComboFox.jsx";
import { PracticeCombo, PracticeMasteryCredits, usePracticeFeedback } from "./PracticeFeedback.jsx";
import matchSuccessSound from "./match-success.wav";
import practiceFox from "./practice-fox.svg";
import "./vocabulary-practice.css";

export function PracticeLoading() {
  return <div className="practice__loading" role="status">
    <img src={practiceFox} width="480" height="400" alt="" />
    <span>Loading practice…</span>
    <span className="practice__loading-dots" aria-hidden="true"><span /><span /><span /></span>
  </div>;
}

function PracticeMediaTitle({ title, time }) {
  const sourceTime = Number.isFinite(time)
    ? <> <span className="practice__time-separator" aria-hidden="true">·</span> <time dateTime={`PT${time / 1000}S`}>{timestamp(time)}</time></>
    : null;
  return <div className="practice__media-title">
    {title.type === "movie" ? <><strong>{title.title}</strong>{sourceTime}</> : <>
      <strong>{title.show}</strong>
      <span className="practice__episode-title">{episodeCode(title.season, title.episode)} · {title.title}{sourceTime}</span>
    </>}
  </div>;
}

function PracticeSession({ initialProgress, loadDeck, loading, onSaveError,
  dialogRef, title, reviewing, stars, vocabularyWords, renderToolbar }) {
  const [progress, setProgress] = useState(initialProgress);
  const [asOf, setAsOf] = useState(Date.now);
  const { combo, recordComboOutcome, masteryCredits, recordMasteryCredit } = usePracticeFeedback();
  const successSound = useRef(null);
  const practice = usePracticeDeck(loadDeck, progress, reviewing, stars, vocabularyWords);
  const { total, membership, reviewedWords } = practice.deck ?? {};
  const progressWords = reviewing ? vocabularyWords : reviewedWords;
  const vocabularyProgress = useMemo(() => progressWords
    ? reviewedVocabularyProgress(progressWords, progress)
    : !reviewing && membership && deckPracticeStats(total, membership, progress, asOf),
  [progressWords, reviewing, total, membership, progress, asOf]);

  function updateVocabulary(presented) {
    practice.record(presented);
    setProgress(previous => {
      const next = new Map(previous);
      for (const [, word] of presented) next.set(word.id, word);
      return next;
    });
  }

  function saveAppearances(slots, now) {
    void savePracticeAppearances(slots, now, false, title?.id).then(updateVocabulary).catch(onSaveError);
  }

  function saveTeaching(card) {
    void savePracticeTeaching(card).then(word => {
      if (word) updateVocabulary([[card, word]]);
    }).catch(onSaveError);
  }

  function saveOutcome(question, outcome) {
    const { id, card, phrase, word, titleId } = question;
    const context = { titleId: titleId ?? title?.id, cue: phrase.cue,
      meaning: phrase.targets[word][5]?.[0] ?? card.meaning };
    const at = Date.now();
    void savePracticeOutcome(id, { ...outcome, at, context })
      .then(({ previous: before, word }) => {
        updateVocabulary([[card, word]]);
        setAsOf(previous => Math.max(previous, at));
        recordMasteryCredit(id, card, before, word, at, outcome.correct);
      }).catch(onSaveError);
  }

  function playSuccessSound() {
    const sound = successSound.current;
    sound.currentTime = 0;
    void sound.play().catch(() => {});
  }

  const refreshProgress = useEffectEvent(async () => {
    const latest = await readPracticeProgress();
    if (await practice.refreshedProgress(latest)) {
      setAsOf(Date.now());
      setProgress(latest);
    }
  });
  useEffect(() => {
    let hiddenAt = document.hidden ? Date.now() : null;
    const refresh = () => {
      if (document.hidden) hiddenAt = Date.now();
      else if (hiddenAt !== null && Date.now() - hiddenAt > 5 * 60_000) {
        void refreshProgress().catch(onSaveError);
      }
    };
    document.addEventListener("visibilitychange", refresh);
    return () => document.removeEventListener("visibilitychange", refresh);
  }, [onSaveError]);

  const unavailable = practice.error && <p role="alert">{practice.error}{" "}
    <button type="button" onClick={practice.retry}>Try again</button></p>;
  if (!practice.deck) return <>
    {renderToolbar()}
    {unavailable || loading}
  </>;
  function renderProgress({ timeline, round, source, chatToggle, answerModeControl, orderControl } = {}) {
    return <>
      {renderToolbar({ sourceTitle: reviewing ? source?.title : title, time: source?.time, round,
        comboDisplay: (!reviewing || chatToggle) && <PracticeCombo combo={combo} chat={chatToggle} hideCount={reviewing} />,
        progress: vocabularyProgress ?? null, timeline, answerModeControl, orderControl })}
      <PracticeMasteryCredits {...masteryCredits} />
      {unavailable}
    </>;
  }
  return <div className="practice__game">
    <audio ref={successSound} src={matchSuccessSound} preload="auto" />
    <VocabularyQuiz practice={practice} progress={progress} asOf={asOf} loading={loading}
      saveAppearances={saveAppearances} saveTeaching={saveTeaching}
      dialogRef={dialogRef} onComboOutcome={recordComboOutcome} playSuccessSound={playSuccessSound} saveOutcome={saveOutcome}
      episodeId={title?.id} reviewing={reviewing} hadCandidates={Boolean(stars?.size || progress.size)} renderProgress={renderProgress} />
  </div>;
}

export function VocabularyPractice({ loadDeck, loadReview, onClose, error, onRetry, title,
  stars, vocabularyWords, unsupported = false }) {
  const dialog = useRef(null);
  const heading = useRef(null);
  const [initialProgress, setInitialProgress] = useState(null);
  const [storageError, setStorageError] = useState(false);
  const saveFailed = useCallback(() => setStorageError(true), []);

  useLayoutEffect(() => {
    dialog.current.showModal();
    heading.current.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (unsupported) return;
    let active = true;
    void readPracticeProgress()
      .then(progress => { if (active) setInitialProgress(progress); })
      .catch(() => { if (active) setStorageError(true); });
    return () => { active = false; };
  }, [unsupported]);
  const loading = error || storageError ? null : <PracticeLoading />;
  const reviewing = Boolean(loadReview);
  const screenName = reviewing ? "Review" : "Practice";

  function renderToolbar({ sourceTitle = title, time, round, comboDisplay, progress, timeline, answerModeControl, orderControl } = {}) {
    return <header className="practice__toolbar">
      <div className="practice__toolbar-row">
        <button type="button" className="practice__back" onClick={() => dialog.current.close()}>
          <span aria-hidden="true">←</span> Library
        </button>
        <div className="practice__toolbar-title">
          {sourceTitle?.title || sourceTitle?.show ? <PracticeMediaTitle title={sourceTitle} time={time} />
            : <span className="practice__screen-name" aria-hidden="true">{screenName}</span>}
        </div>
        <div className="practice__toolbar-status">
          {round && <span className="practice__round-count">{round.number} of {round.total}</span>}
          {comboDisplay}
        </div>
      </div>
      {progress !== undefined && (progress?.total > 0 ? <VocabularyProgress progress={progress} hideLabel /> :
        <span className="vocabulary-progress__track" aria-hidden="true" />)}
      {timeline}
      {(answerModeControl || orderControl) && <div className="practice__mode-controls">
        {answerModeControl}{orderControl}
      </div>}
      {!unsupported && (storageError || error) && <div className="practice__notices">
        {storageError && <p role="alert">Practice progress couldn’t be saved in this browser.</p>}
        {error && <p role="alert">{error}{onRetry && <> <button type="button" onClick={onRetry}>Try again</button></>}</p>}
      </div>}
    </header>;
  }

  // Keep the last coherent board while the next vocabulary revision loads.
  return <dialog className="practice" ref={dialog} aria-labelledby="practice-title" onClose={onClose}
    onKeyDown={event => { if (event.key === "Escape") event.preventDefault(); }}>
    <h2 className="sr-only" id="practice-title" ref={heading} tabIndex={-1}>{screenName}</h2>
    <div className="practice__content" data-game="quiz" data-reviewing={reviewing || undefined}>
      {unsupported ? <>
        {renderToolbar({ sourceTitle: null })}
        <section className="practice__unavailable">
          <PracticeComboFox disappointed />
          <p role="alert">{error}</p>
          {title && <strong>{title.title}</strong>}
        </section>
      </> : initialProgress ? <PracticeSession initialProgress={initialProgress}
        loadDeck={reviewing ? loadReview : loadDeck}
        loading={loading} onSaveError={saveFailed} dialogRef={dialog} title={title}
        reviewing={reviewing} stars={stars} vocabularyWords={vocabularyWords} renderToolbar={renderToolbar} />
        : <>{renderToolbar()}{loading}</>}
    </div>
  </dialog>;
}
