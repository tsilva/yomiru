import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { DialogClose } from "./DialogClose.jsx";
import { onDictionaryStarsChange, readDictionaryStars, readStarredDefinitions, toggleDictionaryStar } from "./dictionary-stars.mjs";
import { readPracticeProgress } from "./vocabulary-practice-storage.mjs";
import { demoDictionary, demoTitle, demoVocabulary, loadDemoDeck, loadDemoReview } from "./practice-demo.mjs";
import { studyDictionary, studyEntries } from "./study-dictionary.mjs";
import { planSession } from "./study-session.mjs";
import { useNetflixActivity } from "./use-netflix-activity.mjs";
import { isStudyId } from "../lib/netflix-activity-protocol.mjs";
import "./practice-launcher.css";

const VocabularyBrowser = lazy(() => import("./VocabularyBrowser.jsx")
  .then(module => ({ default: module.VocabularyBrowser })));
const VocabularyPractice = lazy(() => import("./VocabularyPractice.jsx")
  .then(module => ({ default: module.VocabularyPractice })));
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
  const [screen, setScreen] = useState(null);
  const [session, setSession] = useState(null);
  const [saved, setSaved] = useState(null);
  const [historyError, setHistoryError] = useState(false);
  const [stars, setStars] = useState(readDictionaryStars);
  const [starError, setStarError] = useState(false);
  const [columnSort, setColumnSort] = useState(null);
  const { connected, activity, quiz, lookup } = useNetflixActivity(Boolean(screen));
  const history = saved?.history;
  const study = useMemo(() => {
    if (!saved) return null;
    const entries = studyEntries(saved.dictionary, activity, history);
    for (const [id, word] of readStarredDefinitions()) {
      if (!entries.has(id) && stars.has(id)) entries.set(id, word);
    }
    return entries;
  }, [saved, activity, history, stars]);
  const loadDictionary = useMemo(() => study && demoDictionary(history, study, stars), [history, study, stars]);
  const plan = useMemo(() => study && screen === "picker" && planSession(study, history, activity, stars, Date.now()),
    [study, history, activity, stars, screen]);

  useEffect(() => onOpenChange(Boolean(screen)), [screen, onOpenChange]);
  useEffect(() => onDictionaryStarsChange(setStars), []);
  useEffect(() => {
    if (screen !== "picker") return;
    let active = true;
    picker.current.showModal();
    setHistoryError(false);
    void Promise.all([studyDictionary(), readPracticeProgress()]).then(([dictionary, history]) => {
      if (active) setSaved({ dictionary, history });
    }).catch(() => { if (active) setHistoryError(true); });
    return () => { active = false; };
  }, [screen]);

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
      setStars(toggleDictionaryStar(word));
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
        <div className="practice-picker__samples">
          <button type="button" className="practice-picker__dictionary" onClick={() => openScreen("practice")}>Sample session</button>
          <button type="button" className="practice-picker__dictionary" onClick={() => openScreen("review")}>Sample review</button>
        </div>
      </div>
    </dialog>
    <Suspense fallback={<span className="sr-only" role="status">Opening {screen}…</span>}>
      {screen === "study" && <StudySession plan={session} stars={stars} onToggleStar={toggleStar}
        starError={starError} onClose={closeScreen} />}
      {screen === "practice" && <VocabularyPractice title={demoTitle} loadDeck={loadDemoDeck}
        backLabel="Practice" onClose={closeScreen} />}
      {screen === "review" && <VocabularyPractice loadReview={loadDemoReview}
        stars={stars} vocabularyWords={demoVocabulary} backLabel="Practice" onClose={closeScreen} />}
      {screen === "dictionary" && <VocabularyBrowser loadDictionary={loadDictionary}
        history={history} historyError={historyError} stars={stars} study={study} activity={activity} lookup={lookup}
        onToggleStar={toggleStar} starError={starError} columnSort={columnSort} onColumnSort={setColumnSort}
        onClose={closeScreen} />}
    </Suspense>
  </>;
}
