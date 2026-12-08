import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useId, useRef, useState } from "react";
import { libraryTitle } from "./library-episodes.mjs";
import { VocabularyProgress } from "./VocabularyProgress.jsx";
import { useLibraryMastery } from "./use-library-mastery.mjs";
import { startMobilePracticeFullscreen } from "./mobile-display.mjs";
import { practicePageVersion, sharedPracticeSelectionLimit, typedPracticeFormat } from "./practice-deck.mjs";
import { titlePracticePath, unsupportedPracticeMessage } from "./practice-route.mjs";
import { useTitlePractice } from "./use-title-practice.mjs";
import { onDictionaryStarsChange, readDictionaryStars, toggleDictionaryStar } from "./dictionary-stars.mjs";
import "./vocabulary-selection.css";

const Selection = createContext(null);
const VocabularyBrowser = lazy(() => import("./VocabularyBrowser.jsx").then(module => ({ default: module.VocabularyBrowser })));
const VocabularyPractice = lazy(() => import("./VocabularyPractice.jsx").then(module => ({ default: module.VocabularyPractice })));
const emptyHistory = new Map();
class LibraryPublicationChanged extends Error {}

function DumbbellIcon() {
  return <svg viewBox="0 0 24 24" focusable="false">
    <g transform="rotate(-42 12 12)">
      <rect x="2" y="11" width="20" height="2" rx="1" />
      <rect x="2" y="8.5" width="2.5" height="7" rx="1" />
      <rect x="5.5" y="5.5" width="3.5" height="13" rx="1.25" />
      <rect x="15" y="5.5" width="3.5" height="13" rx="1.25" />
      <rect x="19.5" y="8.5" width="2.5" height="7" rx="1" />
    </g>
  </svg>;
}

function ReviewButton({ disabled }) {
  const { setExercise } = useContext(Selection);
  return <button className="install subtitle-library__control" type="button"
    aria-label="Review" title="Review" aria-haspopup="dialog" disabled={disabled}
    onClick={event => setExercise({ trigger: event.currentTarget, endFullscreen: startMobilePracticeFullscreen() })}>
    <span className="install__face" aria-hidden="true"><DumbbellIcon /></span>
  </button>;
}

export function SubtitlePracticeButton({ row, disabled, onPracticeReturn }) {
  const { openTitlePractice, publication } = useContext(Selection);
  const trigger = useRef(null);
  const reasonId = useId();
  const title = libraryTitle(row);
  const path = titlePracticePath(row);
  const unavailable = row.practiceSupported !== true ? unsupportedPracticeMessage(row)
    : disabled ? "The subtitle library is loading." : undefined;
  const props = {
    className: "install subtitle-library__control subtitle-library__sidebar-practice",
    "aria-label": `Practice subtitles for ${title}`,
    "aria-describedby": unavailable ? reasonId : undefined,
    ref: trigger,
  };
  const face = <span className="install__face">
    <span className="subtitle-library__sidebar-action-icon" aria-hidden="true"><DumbbellIcon /></span> Practice subtitles
  </span>;
  if (unavailable) return <>
    <button {...props} type="button" aria-disabled="true">{face}</button>
    <p className="subtitle-library__practice-reason" id={reasonId}>{unavailable}</p>
  </>;
  return <a {...props} href={path} aria-haspopup="dialog" onClick={event => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    openTitlePractice(path, row, publication, onPracticeReturn ??
      (() => trigger.current?.focus({ preventScroll: true })));
  }}>{face}</a>;
}

async function requestVocabulary(body, signal) {
  const { mode, publication, practice = {}, titles = [], order, cursor } = JSON.parse(body);
  const sharedPractice = publication && mode === "practice-page" && !practice.checks?.length
    && !practice.review?.length && !practice.continuation;
  const sharedPhrase = sharedPractice && order === "phrase" && titles.length === 1
    && (!practice.after || practice.after[0] === 1);
  const firstPractice = sharedPractice && !order && !practice.after && titles.length <= sharedPracticeSelectionLimit;
  let response;
  if (mode === "practice-review") {
    const query = new URLSearchParams({ mode, publication });
    if (cursor) query.set("cursor", cursor);
    response = await fetch(`/api/vocabulary-selection?${query}`, { signal });
  } else if (sharedPhrase || firstPractice) {
    const query = new URLSearchParams({
      mode, publication, format: sharedPhrase ? typedPracticeFormat : practicePageVersion, titles: [...titles].sort().join(","),
    });
    if (sharedPhrase) {
      query.set("order", "phrase");
      if (practice.after) query.set("cursor", practice.after[1]);
    }
    response = await fetch(`/api/vocabulary-selection?${query}`, { signal });
  } else {
    response = await fetch("/api/vocabulary-selection", {
      method: "POST", headers: { "Content-Type": "application/json" }, body, signal,
    });
  }
  if (response.ok) return response;
  if (response.status === 409) throw new LibraryPublicationChanged("The library changed while loading vocabulary.");
  throw new Error(mode === "practice-review" || mode === "indexed-practice-review" ? "Review is temporarily unavailable."
    : "Vocabulary is temporarily unavailable.");
}

export function VocabularySelection({ children, publication, onPublicationChange, active, backLabel }) {
  const [columnSort, setColumnSort] = useState(null);
  const [browsing, setBrowsing] = useState(false);
  const [stars, setStars] = useState(readDictionaryStars);
  const [starError, setStarError] = useState(false);
  const [exercise, setExercise] = useState(null);
  useEffect(() => exercise?.endFullscreen, [exercise]);
  useEffect(() => onDictionaryStarsChange(setStars), []);
  const titlePractice = useTitlePractice();
  const retriedPractice = useRef(null);
  const mastery = useLibraryMastery({ publication,
    active, browsing, exercising: Boolean(exercise || titlePractice.id), onPublicationChange });
  const { history, historyError, scopeError } = mastery;
  const total = history?.size ?? 0;
  const libraryProgress = mastery.progressFor("selection");
  const reviewedWords = mastery.wordsFor("selection");
  const showPracticePrompt = libraryProgress?.total > 0 && total === 0;
  const loadDictionary = useCallback(async (request, signal) => {
    try {
      const response = await requestVocabulary(JSON.stringify({
        ...request, publication, mode: "dictionary",
      }), signal);
      if (response.headers.get("X-Yomiru-Publication") !== publication) throw new LibraryPublicationChanged("The library changed while loading vocabulary.");
      return await response.json();
    } catch (failure) {
      if (!signal.aborted && failure instanceof LibraryPublicationChanged) onPublicationChange(publication);
      throw failure;
    }
  }, [publication, onPublicationChange]);
  function onToggleStar(word) {
    try {
      setStars(toggleDictionaryStar(word));
      setStarError(false);
    } catch {
      setStarError(true);
    }
  }
  const titlePracticeId = titlePractice.id;
  const practicePublication = titlePracticeId ? titlePractice.publication : publication;
  const retryTitle = titlePractice.retry;
  const practiceScope = JSON.stringify({
    scope: "titles", publication: practicePublication, titles: [titlePracticeId],
  });
  const loadDeck = useCallback(async (mode, practice, signal, order) => {
    try {
      const response = await requestVocabulary(JSON.stringify({ ...JSON.parse(practiceScope), mode, practice, order }), signal);
      if (response.headers.get("X-Yomiru-Publication") !== practicePublication) throw new LibraryPublicationChanged("The library changed while loading vocabulary.");
      return await response.json();
    } catch (failure) {
      if (!signal.aborted && failure instanceof LibraryPublicationChanged) {
        onPublicationChange(practicePublication);
        if (titlePracticeId && retriedPractice.current !== practiceScope) {
          retriedPractice.current = practiceScope;
          retryTitle();
        }
      }
      throw failure;
    }
  }, [practiceScope, practicePublication, titlePracticeId, onPublicationChange, retryTitle]);
  const loadReview = useCallback(async (mode, { targets }, signal) => {
    try {
      const response = await requestVocabulary(JSON.stringify({ mode, publication, targets }), signal);
      if (response.headers.get("X-Yomiru-Publication") !== publication) throw new LibraryPublicationChanged("The library changed while loading vocabulary.");
      return await response.json();
    } catch (failure) {
      if (!signal.aborted && failure instanceof LibraryPublicationChanged) onPublicationChange(publication);
      throw failure;
    }
  }, [publication, onPublicationChange]);
  function closeExercise() {
    setExercise(null);
    requestAnimationFrame(() => exercise.trigger?.focus({ preventScroll: true }));
  }
  function openDictionary() { setBrowsing(true); }
  const summaryBar = (
    <div className="vocabulary-selection" role="region" aria-label="Your vocabulary">
      <div className="vocabulary-selection__summary" aria-live="polite" aria-atomic="true">
        <div className="vocabulary-selection__progress">
          {libraryProgress?.total > 0 ? <VocabularyProgress progress={libraryProgress} showCounts hideLabel />
            : <strong>{historyError || scopeError ? "Vocabulary progress unavailable"
              : libraryProgress === undefined ? "Loading vocabulary…" : "No reviewed Practice available"}</strong>}
        </div>
        <span className="vocabulary-selection__prompt" data-visible={showPracticePrompt}
          aria-hidden={!showPracticePrompt}>Start Practice on an episode to build your vocabulary.</span>
      </div>
      <div className="vocabulary-selection__actions">
        <ReviewButton disabled={!publication} />
        <button type="button" className="install subtitle-library__control" aria-label="Browse words" title="Browse words"
          disabled={!publication} aria-haspopup="dialog" onClick={openDictionary}>
          <span className="install__face" aria-hidden="true">
            <svg className="subtitle-library__book" viewBox="0 0 24 24" focusable="false">
              <path d="M12 6c-3-2-6-2-9-1v14c3-1 6-1 9 1 3-2 6-2 9-1V5c-3-1-6-1-9 1v14" />
            </svg>
          </span>
        </button>
      </div>
      {(historyError || scopeError) && <p className="vocabulary-selection__note" role="alert">
        {historyError || scopeError} <button type="button" onClick={mastery.retry}>Try again</button>
      </p>}
    </div>
  );
  return <Selection.Provider value={{ setExercise, openTitlePractice: titlePractice.open, publication }}>
    {children(summaryBar, mastery.progressFor, titlePractice.open, openDictionary)}
    <Suspense fallback={null}>
      {browsing && <VocabularyBrowser key={publication} loadDictionary={loadDictionary}
        history={history ?? emptyHistory} stars={stars} reviewedWords={reviewedWords}
        onToggleStar={onToggleStar} starError={starError}
        onClose={() => setBrowsing(false)} columnSort={columnSort} onColumnSort={setColumnSort} />}
      {titlePracticeId && <VocabularyPractice key={titlePracticeId} title={titlePractice.title}
        loadDeck={practicePublication ? loadDeck : null} error={titlePractice.error} onRetry={retryTitle}
        unsupported={titlePractice.unsupported} backLabel={backLabel}
        onClose={titlePractice.close} />}
      {exercise && !titlePracticeId && <VocabularyPractice
        loadReview={publication ? loadReview : null} stars={stars}
        vocabularyWords={reviewedWords} onClose={closeExercise} />}
    </Suspense>
  </Selection.Provider>;
}
