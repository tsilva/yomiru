import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toRomaji } from "wanakana";
import { DialogClose } from "./DialogClose.jsx";
import { verbGroupLabels } from "./conjugation-guides.mjs";
import { masteryAt, nextPracticeReviewAt } from "./vocabulary-practice.mjs";
import { orderVocabularyByMastery, orderVocabularyByNextReview } from "./vocabulary-mastery.mjs";
import {
  filterVocabulary, sortVocabularyByColumn, vocabularyCategories, vocabularyCategory, vocabularyColumns,
  vocabularyMeanings, vocabularyPageSize,
} from "./vocabulary-study.mjs";
import { loadDictionaryEntries } from "./dictionary-stars.mjs";
import { formLabels } from "../lib/study-forms.mjs";
import { useDictionaryLookup } from "./use-netflix-activity.mjs";
import "./vocabulary-browser.css";

const empty = [];
const defaultSort = { column: "japanese", direction: "ascending" };
const noActivity = { exposures: 0, peeks: 0 };
const verbType = word => formLabels[word.form] ?? verbGroupLabels[word.verbGroup];
const activityColumns = new Map([
  ["exposures", { label: "Exposures", value: word => word.exposures, compare: (a, b) => a - b }],
  ["peeks", { label: "Peeks", value: word => word.peeks, compare: (a, b) => a - b }],
]);
const browserColumns = new Map([
  ["mastery", { label: "Mastery" }],
  ...activityColumns,
  ["next-review", { label: "Due in" }],
  ...[...vocabularyColumns].filter(([column]) => column !== "frequency"),
  ["subcategory", { label: "Subcategory", value: verbType }],
]);
const watchingColumns = new Map([...browserColumns].filter(([column]) =>
  !["next-review", "category", "subcategory"].includes(column)));
const practiceOrder = new Map([
  ["mastery", orderVocabularyByMastery],
  ["next-review", orderVocabularyByNextReview],
]);
const formatPercent = new Intl.NumberFormat(undefined, { style: "percent" }).format;
const reviewDateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function timeUntilReview(milliseconds) {
  const minutes = Math.max(1, Math.floor(milliseconds / 60_000));
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  const duration = [];
  if (days) duration.push(`${days}d`);
  if (hours % 24) duration.push(`${hours % 24}h`);
  if (!days && minutes % 60) duration.push(`${minutes % 60}m`);
  return duration;
}

function NextReview({ dueAt, now }) {
  if (dueAt === null) return <small><span aria-hidden="true">—</span><span className="sr-only">No review scheduled</span></small>;
  if (dueAt === 0) return <span className="vocabulary-browser__due">Due now</span>;
  const date = new Date(dueAt);
  const due = dueAt <= now;
  return <time dateTime={date.toISOString()} title={reviewDateTime.format(date)}
    className={due ? "vocabulary-browser__due" : undefined}>
    {due ? "Due now" : timeUntilReview(dueAt - now).map((part, index) => <Fragment key={part}>
      {index > 0 && <wbr />}{part}
    </Fragment>)}
  </time>;
}

function WordMeanings({ meanings }) {
  if (!meanings.length) return null;
  return <details className="vocabulary-browser__meanings">
    <summary aria-label={`${meanings.length} more ${meanings.length === 1 ? "meaning" : "meanings"}`}>
      {meanings.length} more
    </summary>
    <ul>{meanings.map((meaning, index) => <li key={index}>{meaning}</li>)}</ul>
  </details>;
}

const VocabularyRow = memo(function VocabularyRow({ word, starred, awaitingQuestion, onToggleStar, mastery, dueAt, now, activity, watching }) {
  const [shortMeaning, ...otherMeanings] = vocabularyMeanings(word);
  return <tr>
    <td className="vocabulary-browser__star-cell">
      {(!watching || word.source) &&
      <button type="button" className="vocabulary-browser__star" aria-label={`Star ${word.word}`}
        aria-pressed={starred} onClick={() => onToggleStar(word)}>
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="m12 2.8 2.8 5.7 6.3.9-4.5 4.4 1.1 6.3-5.7-3-5.7 3 1.1-6.3-4.5-4.4 6.3-.9Z" />
        </svg>
      </button>}
    </td>
    <td className="vocabulary-browser__mastery">
      {mastery === null ? <small title="Not practiced">
        <span aria-hidden="true">—</span><span className="sr-only">Not practiced</span>
      </small> : <span className="vocabulary-browser__mastery-ring"
        style={{ "--mastery": `${mastery}%` }}>
        <small>{formatPercent(mastery / 100)}</small>
      </span>}
    </td>
    {[...activityColumns.keys()].map(column => <td key={column} className={`vocabulary-browser__${column}`}>
      {activity ? activity[column].toLocaleString() : <>
        <span aria-hidden="true">—</span><span className="sr-only">Activity unavailable</span>
      </>}
    </td>)}
    {!watching && <td className="vocabulary-browser__review"><NextReview dueAt={dueAt} now={now} /></td>}
    <th scope="row"><span lang="ja">{word.word}</span>
      {word.reading && word.reading !== word.word && <small lang="ja">{word.reading}</small>}
      {word.romaji && <small lang="ja-Latn">{word.romaji}</small>}
      {word.source && <small>{word.source}{word.base && ` · ${word.base}`}</small>}
      {word.sample && <small>Sample review</small>}
    </th>
    <td>
      {shortMeaning || <em>Meaning unavailable</em>}
      <WordMeanings meanings={otherMeanings} />
      {awaitingQuestion && <small>No sample question for this word</small>}
    </td>
    {!watching && <>
      <td className="vocabulary-browser__category">{vocabularyCategory(word.pos)}</td>
      <td className="vocabulary-browser__subcategory">{verbType(word) ?? "—"}</td>
    </>}
  </tr>;
});

export function VocabularyBrowser({
  loadDictionary, history, historyError, stars, reviewedWords, onToggleStar, starError, columnSort, onColumnSort, onClose,
  activity, study, lookup,
}) {
  const reviewedIds = useMemo(() => reviewedWords && new Set(reviewedWords.map(([id]) => id)), [reviewedWords]);
  const dialogRef = useRef(null);
  const headingRef = useRef(null);
  const resultsRef = useRef(null);
  const moreRef = useRef(null);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [view, setView] = useState("all");
  const [watchingSort, setWatchingSort] = useState(defaultSort);
  const starredOnly = view === "starred";
  const watching = view === "netflix";
  const [settledQuery, setSettledQuery] = useState("");
  const matches = useDictionaryLookup(settledQuery, lookup && view === "all" && !category);
  const [result, setResult] = useState(null);
  const [page, setPage] = useState(null);
  const [retry, setRetry] = useState(0);
  const [asOf] = useState(Date.now);
  const [now, setNow] = useState(asOf);
  const activeSort = watching ? watchingSort : columnSort ?? defaultSort;
  const pageKey = JSON.stringify([settledQuery, category, activeSort, view, retry]);
  const offset = page?.key === pageKey ? page.offset : 0;
  const { scores, dates } = useMemo(() => {
    const scores = new Map();
    const dates = new Map();
    for (const [id, record] of history) {
      if (record.halfLife || record.reviewContext) scores.set(id, Math.round(masteryAt(record, asOf)));
      const dueAt = nextPracticeReviewAt(record);
      if (Number.isFinite(dueAt)) dates.set(id, dueAt);
    }
    return { scores, dates };
  }, [history, asOf]);
  const watchingRows = useMemo(() => activity ? [...activity.values()].map(term => ({
    ...term, root: term.id, forms: [], meanings: term.meaning ? [term.meaning] : [], source: study?.get(term.id)?.source,
    romaji: term.reading ? toRomaji(term.reading) : term.romaji,
  })) : empty, [activity, study]);
  const watchingWords = useMemo(() => {
    if (!watching) return empty;
    const definition = activeSort.column === "mastery"
      ? { value: word => scores.get(word.id), compare: (a, b) => a - b }
      : watchingColumns.get(activeSort.column);
    return sortVocabularyByColumn(filterVocabulary(watchingRows, settledQuery), activeSort, definition);
  }, [watching, watchingRows, settledQuery, activeSort, scores]);
  const current = useMemo(() => {
    if (!watching) {
      if (result?.key !== pageKey) return null;
      if (!matches?.length) return result;
      const exact = matches.filter(entry => !result.words.some(word => word.id === entry.id))
        .map(entry => ({ ...entry, root: entry.id, source: "JMdict", forms: [], romaji: toRomaji(entry.reading) }));
      return { ...result, words: [...exact, ...result.words] };
    }
    const end = offset + vocabularyPageSize;
    return { offset, words: watchingWords.slice(0, end), nextOffset: end < watchingWords.length ? end : null };
  }, [watching, watchingWords, result, pageKey, offset, matches]);
  const error = current?.error;
  const loading = current?.offset !== offset;
  const priority = useMemo(() => {
    const order = practiceOrder.get(activeSort.column);
    const values = activeSort.column === "mastery" ? scores : dates;
    return order ? order([...values.keys()].map(id => [id, true]), values, activeSort.direction) : empty;
  }, [activeSort, scores, dates]);
  const requestedStars = starredOnly ? stars : null;

  function sortBy(column) {
    const direction = column === activeSort.column
      ? (activeSort.direction === "ascending" ? "descending" : "ascending")
      : (activityColumns.has(column) || column === "mastery" ? "descending" : "ascending");
    (watching ? setWatchingSort : onColumnSort)({ column, direction });
  }

  useLayoutEffect(() => {
    dialogRef.current.showModal();
    headingRef.current.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    resultsRef.current.scrollTop = 0;
  }, [pageKey]);
  useEffect(() => {
    const timer = setTimeout(() => setSettledQuery(query.trim()), 250);
    return () => clearTimeout(timer);
  }, [query]);
  useEffect(() => {
    if (watching) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      const personalSort = practiceOrder.has(activeSort.column);
      if (requestedStars || (personalSort && !offset)) {
        const preferredIds = requestedStars ? requestedStars.values() : priority;
        const entries = await loadDictionaryEntries(preferredIds, loadDictionary, signal);
        const words = filterVocabulary(sortVocabularyByColumn(entries, defaultSort), settledQuery, category);
        if (!personalSort) return {
          words: sortVocabularyByColumn(words, activeSort, browserColumns.get(activeSort.column)), nextOffset: null,
        };
        const byId = new Map(words.map(word => [word.id, word]));
        const first = priority.filter(id => byId.has(id)).map(id => byId.get(id));
        if (requestedStars) {
          const seen = new Set(first.map(word => word.id));
          return { words: [...first, ...words.filter(word => !seen.has(word.id))], nextOffset: null };
        }
        const rest = await loadDictionary({ query: settledQuery, category,
          sort: defaultSort.column, direction: defaultSort.direction }, signal);
        return { words: [...first, ...rest.words], nextOffset: rest.nextOffset };
      }
      const { column, direction } = personalSort ? defaultSort : activeSort;
      return loadDictionary({ query: settledQuery, category, offset, sort: column, direction }, signal);
    }
    void load().then(({ words, nextOffset }) => {
      if (!signal.aborted) setResult(previous => {
        const combined = offset && previous?.key === pageKey ? [...previous.words, ...words] : words;
        const seen = new Set();
        return { key: pageKey, offset, nextOffset, words: combined.filter(word => {
          if (seen.has(word.root)) return false;
          seen.add(word.root);
          return true;
        }) };
      });
    }, failure => {
      if (!signal.aborted) setResult(previous => ({ key: pageKey, offset, error: failure.message,
        words: previous?.key === pageKey ? previous.words : empty }));
    });
    return () => controller.abort();
  }, [loadDictionary, pageKey, settledQuery, category, offset, activeSort, priority, requestedStars, watching]);
  useEffect(() => {
    if (!dates.size) return;
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, [dates]);
  useEffect(() => {
    if (loading || !Number.isInteger(current?.nextOffset)) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setPage({ key: pageKey, offset: current.nextOffset });
    }, { root: resultsRef.current, rootMargin: "0px 0px 240px 0px" });
    observer.observe(moreRef.current);
    return () => observer.disconnect();
  }, [loading, current, pageKey]);

  return <dialog ref={dialogRef} className="vocabulary-browser" aria-labelledby="vocabulary-browser-title"
    onClose={onClose}>
    <DialogClose label="Close vocabulary" />
    <div className="vocabulary-browser__content">
      <header className="vocabulary-browser__header">
        <h2 ref={headingRef} id="vocabulary-browser-title" className="vocabulary-browser__title" tabIndex={-1}>Vocabulary</h2>
        <div className="vocabulary-browser__controls">
          <input className="vocabulary-browser__search" type="search"
            aria-label="Find a word or expression by Japanese, reading, or English meaning"
            value={query} maxLength={100} placeholder={lookup ? "Search vocabulary or enter a Japanese headword" : "Search vocabulary"}
            onChange={event => setQuery(event.target.value)} />
          {!watching && <label>
            <span className="sr-only">Category</span>
            <select value={category} onChange={event => setCategory(event.target.value)}>
              <option value="">All categories</option>
              {vocabularyCategories.map(item => <option key={item} value={item}>{item}</option>)}
            </select>
          </label>}
        </div>
        <div className="vocabulary-browser__views" role="group" aria-label="Dictionary view">
          <button type="button" aria-pressed={view === "all"} onClick={() => setView("all")}>All words</button>
          <button type="button" aria-pressed={starredOnly} onClick={() => setView("starred")}>Starred</button>
          {activity && <button type="button" aria-pressed={watching} onClick={() => setView("netflix")}>Seen on Netflix</button>}
        </div>
        {historyError && <p role="alert">Saved vocabulary couldn’t be read in this browser.</p>}
        {starError && <p role="alert">Stars couldn’t be saved in this browser.</p>}
      </header>
      <div className="sr-only" role="status">{loading && "Loading words…"}</div>
      <div ref={resultsRef} className="vocabulary-browser__results" role="region" aria-label="Vocabulary results"
        aria-busy={loading} tabIndex={0}>
        <table aria-label="Japanese dictionary" className={watching ? "vocabulary-browser__watching" : undefined}>
          <thead><tr>
            <th scope="col" className="vocabulary-browser__star-cell"><span className="sr-only">Star</span></th>
            {[...(watching ? watchingColumns : browserColumns)].map(([column, { label }]) => {
              const direction = activeSort.column === column ? activeSort.direction : undefined;
              return <th key={column} scope="col" aria-sort={direction}
                className={`vocabulary-browser__${column}`}>
                {!watching && activityColumns.has(column) ? label : <button type="button"
                  className="vocabulary-browser__sort" onClick={() => sortBy(column)}>
                  <span>{label}</span>
                  <span aria-hidden="true" className="vocabulary-browser__sort-icon" />
                </button>}
              </th>;
            })}
          </tr></thead>
          <tbody>{current?.words.map(word => {
            const dueAt = dates.get(word.id) ?? null;
            const starred = stars.has(word.root);
            return <VocabularyRow key={word.root} word={word} starred={starred} onToggleStar={onToggleStar}
              awaitingQuestion={starred && reviewedIds && !reviewedIds.has(word.id)}
              mastery={scores.get(word.id) ?? null} dueAt={dueAt} now={dueAt ? now : undefined}
              activity={activity ? activity.get(word.id) ?? noActivity : null} watching={watching} />;
          })}</tbody>
        </table>
        {loading && <div className="loading-spinner" aria-hidden="true" />}
        {error && <p role="alert">{error} <button onClick={() => setRetry(value => value + 1)}>Try again</button></p>}
        {!loading && !error && !current?.words.length && <p>
          {watching && !activity?.size ? "No Netflix subtitle activity yet."
            : starredOnly && !stars.size ? "No starred words yet." : "No entries match your search."}
        </p>}
        {Number.isInteger(current?.nextOffset) && <div ref={moreRef} className="vocabulary-browser__more" aria-hidden="true" />}
      </div>
    </div>
  </dialog>;
}
