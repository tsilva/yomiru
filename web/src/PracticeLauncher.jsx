import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { DialogClose } from "./DialogClose.jsx";
import { onDictionaryStarsChange, readDictionaryStars, readStarredDefinitions, toggleDictionaryStar } from "./dictionary-stars.mjs";
import { linkPracticeProgress, readPracticeProgress } from "./vocabulary-practice-storage.mjs";
import { linkedStars, resolvePracticeIds } from "./practice-identities.mjs";
import { dictionaryLoader, studyDictionary, studyEntries } from "./study-dictionary.mjs";
import { planSession } from "./study-session.mjs";
import { lookupDictionaryWord, useNetflixActivity } from "./use-netflix-activity.mjs";
import { isStudyId } from "../lib/netflix-activity-protocol.mjs";
import "./practice-launcher.css";

const VocabularyBrowser = lazy(() => import("./VocabularyBrowser.jsx")
  .then(module => ({ default: module.VocabularyBrowser })));
const StudySession = lazy(() => import("./StudySession.jsx")
  .then(module => ({ default: module.StudySession })));

function NetflixSummary({ activity, quiz }) {
  if (!activity?.size && !quiz) return <p>Start with common words. Watch Netflix with Yomiru in this browser to personalize your sessions.</p>;
  let linked = 0, exposures = 0, peeks = 0;
  for (const term of activity.values()) {
    if (isStudyId(term.id)) linked += term.exposures;
    exposures += term.exposures;
    peeks += term.peeks;
  }
  const total = quiz.correct + quiz.missed + quiz.assistedCorrect + quiz.assistedMissed;
  return <div className="practice-picker__stats">
    <strong>Netflix activity</strong>
    <p>{exposures.toLocaleString()} exposures · {peeks.toLocaleString()} lookups</p>
    {exposures > 0 && <p>{Math.round(100 * linked / exposures)}% of exposures matched a dictionary entry.</p>}
    {total > 0 && <p>{quiz.correct + quiz.assistedCorrect} of {total} phrases correct · {quiz.assistedCorrect + quiz.assistedMissed} with help</p>}
  </div>;
}

export function PracticeLauncher({ onOpenChange }) {
  const picker = useRef(null);
  const trigger = useRef(null);
  const dictionaryLookups = useRef(new Map());
  const [screen, setScreen] = useState(null);
  const [session, setSession] = useState(null);
  const [saved, setSaved] = useState(null);
  const [historyError, setHistoryError] = useState(false);
  const [rawStars, setStars] = useState(readDictionaryStars);
  const [starError, setStarError] = useState(false);
  const [columnSort, setColumnSort] = useState(null);
  const { connected, activity, quiz, lookup } = useNetflixActivity(Boolean(screen));
  const history = saved?.history;
  const stars = useMemo(() => saved ? linkedStars(rawStars, saved.links) : rawStars, [saved, rawStars]);
  const study = useMemo(() => {
    if (!saved) return null;
    return studyEntries(saved.dictionary, activity, stars, readStarredDefinitions(), saved.history, saved.links);
  }, [saved, activity, stars]);
  const loadDictionary = useMemo(() => study && dictionaryLoader(history, study, stars, activity), [history, study, stars, activity]);
  const plan = useMemo(() => study && screen === "picker" && planSession(study, history, activity, stars, Date.now()),
    [study, history, activity, stars, screen]);

  useEffect(() => onOpenChange(Boolean(screen)), [screen, onOpenChange]);
  useEffect(() => onDictionaryStarsChange(setStars), []);
  useEffect(() => {
    if (screen !== "picker") return;
    picker.current.showModal();
  }, [screen]);
  useEffect(() => {
    if (screen !== "picker") return;
    const controller = new AbortController();
    const { signal } = controller;
    setHistoryError(false);
    async function checkSpelling(word, request) {
      // The picker reopens after every review. Reuse verified replies for
      // this page, but retry a missing or interrupted response next time.
      const cache = dictionaryLookups.current;
      if (cache.has(word)) return cache.get(word);
      const rows = await lookupDictionaryWord(window, word, request);
      if (rows.length) cache.set(word, rows);
      return rows;
    }
    async function load() {
      const [dictionary, records] = await Promise.all([studyDictionary(), readPracticeProgress()]);
      const links = await resolvePracticeIds(records, readStarredDefinitions(), lookup && checkSpelling,
        AbortSignal.any([signal, AbortSignal.timeout(4000)]));
      if (signal.aborted) return;
      const history = await linkPracticeProgress(records, links);
      if (!signal.aborted) setSaved({ dictionary, history, links });
    }
    // Let the first snapshot advertise dictionary support. Keep the starter
    // deck available if a previously connected extension stops responding.
    const timer = setTimeout(() => {
      void load().catch(() => { if (!signal.aborted) setHistoryError(true); });
    }, lookup === undefined ? 1000 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [screen, lookup]);

  function openScreen(next) {
    if (next === "study") setSession(plan);
    picker.current.close();
    setScreen(next);
  }

  function closeScreen() {
    setSaved(null);
    setSession(null);
    setScreen("picker");
  }

  function toggleStar(word) {
    try {
      setStars(toggleDictionaryStar(word, saved.links));
      setStarError(false);
    } catch { setStarError(true); }
  }

  const action = <span className="install__face">
    {connected ? "Practice" : "Setup"}
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 12h16m-7-7 7 7-7 7" />
    </svg>
  </span>;

  if (!connected) return <a className="install" href="https://github.com/tsilva/yomiru#try-it">{action}</a>;

  return <>
    <button className="install" type="button" ref={trigger} aria-haspopup="dialog"
      onClick={() => setScreen("picker")}>{action}</button>
    <dialog className="practice-picker" ref={picker} aria-labelledby="practice-picker-title"
      onClose={() => {
        if (screen === "picker") {
          setSaved(null);
          setScreen(null);
          trigger.current.focus({ preventScroll: true });
        }
      }}>
      <DialogClose label="Close Practice" />
      <div className="practice-picker__content">
        <h2 id="practice-picker-title">Today’s practice</h2>
        {historyError ? <p role="alert">Couldn’t load your progress. Reopen Practice to try again.</p>
          : !plan ? <p role="status">Loading your words…</p>
            : <>
              <p>{plan.questions.length ? `${plan.due} due · ${plan.questions.length - plan.due} new · about ${Math.ceil(plan.questions.length / 3)} min`
                : "All caught up. Watch more or come back when a review is due."}</p>
              <button type="button" className="study__next" disabled={!plan.questions.length}
                onClick={() => openScreen("study")}>Start practice</button>
              <NetflixSummary activity={activity} quiz={quiz} />
              <button type="button" className="practice-picker__browse" onClick={() => openScreen("dictionary")}>
                Browse dictionary <span aria-hidden="true">→</span>
              </button>
            </>}
      </div>
    </dialog>
    <Suspense fallback={<span className="sr-only" role="status">Opening {screen}…</span>}>
      {screen === "study" && <StudySession plan={session} stars={stars} onToggleStar={toggleStar}
        starError={starError} onClose={closeScreen} />}
      {screen === "dictionary" && <VocabularyBrowser loadDictionary={loadDictionary}
        history={history} historyError={historyError} stars={stars} study={study} activity={activity}
        onToggleStar={toggleStar} starError={starError} columnSort={columnSort} onColumnSort={setColumnSort}
        onClose={closeScreen} />}
    </Suspense>
  </>;
}
