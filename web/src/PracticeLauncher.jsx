import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { DialogClose } from "./DialogClose.jsx";
import { onDictionaryStarsChange, readDictionaryStars, toggleDictionaryStar } from "./dictionary-stars.mjs";
import { readPracticeProgress } from "./vocabulary-practice-storage.mjs";
import { demoDictionary, demoTitle, demoVocabulary, loadDemoDeck, loadDemoReview } from "./practice-demo.mjs";
import "./practice-launcher.css";

const VocabularyBrowser = lazy(() => import("./VocabularyBrowser.jsx")
  .then(module => ({ default: module.VocabularyBrowser })));
const VocabularyPractice = lazy(() => import("./VocabularyPractice.jsx")
  .then(module => ({ default: module.VocabularyPractice })));

export function PracticeLauncher({ onOpenChange }) {
  const picker = useRef(null);
  const trigger = useRef(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [screen, setScreen] = useState(null);
  const [history, setHistory] = useState(() => new Map());
  const [historyError, setHistoryError] = useState(false);
  const [stars, setStars] = useState(readDictionaryStars);
  const [starError, setStarError] = useState(false);
  const [columnSort, setColumnSort] = useState(null);
  const loadDictionary = useMemo(() => demoDictionary(history), [history]);
  const demoOpen = pickerOpen || screen !== null;

  useEffect(() => onOpenChange(demoOpen), [demoOpen, onOpenChange]);
  useEffect(() => onDictionaryStarsChange(setStars), []);
  useEffect(() => {
    if (screen !== "dictionary") return;
    let active = true;
    void readPracticeProgress().then(progress => {
      if (active) {
        setHistory(progress);
        setHistoryError(false);
      }
    }).catch(() => { if (active) setHistoryError(true); });
    return () => { active = false; };
  }, [screen]);

  function openScreen(next) {
    picker.current.close();
    setScreen(next);
  }

  function closeScreen() {
    setScreen(null);
    trigger.current.focus({ preventScroll: true });
  }

  function toggleStar(word) {
    try {
      setStars(toggleDictionaryStar(word));
      setStarError(false);
    } catch {
      setStarError(true);
    }
  }

  return <>
    <button className="practice-demo-link" type="button" ref={trigger} aria-haspopup="dialog" onClick={() => {
      picker.current.showModal();
      setPickerOpen(true);
    }}>Practice demo</button>
    <dialog className="practice-picker" ref={picker} aria-labelledby="practice-picker-title"
      onClose={() => setPickerOpen(false)}>
      <DialogClose label="Close Practice picker" />
      <div className="practice-picker__content">
        <h2 id="practice-picker-title">Practice demo</h2>
        <ul>
          <li><button type="button" onClick={() => openScreen("practice")}>{demoTitle.title}</button></li>
        </ul>
        <button className="practice-picker__dictionary" type="button" onClick={() => openScreen("review")}>Review</button>
        <button className="practice-picker__dictionary" type="button" onClick={() => openScreen("dictionary")}>
          Browse words
        </button>
      </div>
    </dialog>
    <Suspense fallback={<span className="sr-only" role="status">Opening {screen}…</span>}>
      {screen === "practice" && <VocabularyPractice title={demoTitle} loadDeck={loadDemoDeck}
        backLabel="Home" onClose={closeScreen} />}
      {screen === "review" && <VocabularyPractice loadReview={loadDemoReview}
        stars={stars} vocabularyWords={demoVocabulary} backLabel="Home" onClose={closeScreen} />}
      {screen === "dictionary" && <VocabularyBrowser loadDictionary={loadDictionary}
        history={history} historyError={historyError} stars={stars} reviewedWords={demoVocabulary}
        onToggleStar={toggleStar} starError={starError} columnSort={columnSort} onColumnSort={setColumnSort}
        onClose={closeScreen} />}
    </Suspense>
  </>;
}
