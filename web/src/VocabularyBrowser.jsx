import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toRomaji } from "wanakana";
import { DialogClose } from "./DialogClose.jsx";
import { masteryAt, nextPracticeReviewAt } from "./vocabulary-practice.mjs";
import { orderVocabularyByMastery, orderVocabularyByNextReview } from "./vocabulary-mastery.mjs";
import {
  filterVocabulary, sortVocabularyByColumn, vocabularyCategories, vocabularyCategory, vocabularyColumns,
  vocabularyMeanings, vocabularyPageSize,
} from "./vocabulary-study.mjs";
import { verbFamilies } from "./study-dictionary.mjs";
import { loadDictionaryEntries } from "./dictionary-stars.mjs";
import { formLabels } from "../lib/study-forms.mjs";
import { openDictionary } from "./dictionary-client.mjs";
import { dictionaryFrequencyColumns, dictionaryVerbType, verbTypeColumn } from "./dictionary-catalog.mjs";
import { dictionaryFrequencySource, jmdictLicense } from "../lib/jmdict-catalog.mjs";
import { withSpellings } from "./practice-identities.mjs";
import "./vocabulary-browser.css";

const empty = [];
const defaultSort = { column: "japanese", direction: "ascending" };

const activityColumns = new Map([
  ["exposures", { label: "Exposures", value: word => word.exposures, compare: (a, b) => a - b }],
  ["peeks", { label: "Lookups", value: word => word.peeks, compare: (a, b) => a - b }],
]);
const browserColumns = new Map([
  ...[...vocabularyColumns].filter(([column]) => column !== "frequency"),
  ...dictionaryFrequencyColumns,
  ["subcategory", verbTypeColumn],
  ["mastery", { label: "Mastery" }],
  ["next-review", { label: "Next review" }],
]);
const watchingColumns = new Map([
  ...[...browserColumns].filter(([column]) =>
    !["next-review", "category", "subcategory"].includes(column) && !dictionaryFrequencyColumns.has(column)),
  ...activityColumns,
]);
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
  return duration.join(" ");
}

function NextReview({ dueAt, now }) {
  if (dueAt === 0) return <span className="vocabulary-browser__due">Due now</span>;
  const date = new Date(dueAt);
  const due = dueAt <= now;
  return <time dateTime={date.toISOString()} title={reviewDateTime.format(date)}
    className={due ? "vocabulary-browser__due" : undefined}>
    {due ? "Due now" : `Due in ${timeUntilReview(dueAt - now)}`}
  </time>;
}

function StarIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="m12 2.8 2.8 5.7 6.3.9-4.5 4.4 1.1 6.3-5.7-3-5.7 3 1.1-6.3-4.5-4.4 6.3-.9Z" />
  </svg>;
}

function Readings({ word }) {
  const kana = word.reading !== word.word && word.reading;
  return <span className="dictionary-readings">
    {kana && <span lang="ja">{kana}</span>}
    {kana && word.romaji && " · "}
    {word.romaji && <span lang="ja-Latn">{word.romaji}</span>}
  </span>;
}

function EntryDetails({ word, meanings, family, mastery, dueAt, watching, frequencyColumn }) {
  const rank = frequencyColumn?.value(word);
  return <div className="dictionary-details">
    {meanings.length > 0 && <>
      <strong>Other meanings</strong>
      <ul>{meanings.map((meaning, index) => <li key={index}>{meaning}</li>)}</ul>
    </>}
    {family && <>
      <strong>Related forms</strong>
      <ul className="dictionary-forms">
        {family.filter(item => item.id !== word.id).map(item => <li key={item.id}>
          <span><b lang="ja">{item.word}</b> <Readings word={item} /></span>
          <span>{item.meanings[0]}</span>
          <span>{formLabels[item.form] ?? "Dictionary form"}</span>
        </li>)}
      </ul>
    </>}
    <div className="dictionary-facts">
      {word.source === "JMdict" ? <a href={jmdictLicense} target="_blank" rel="noreferrer">JMdict / EDRDG</a>
        : <span>{word.source || (watching ? "Netflix subtitles" : "Practice history")}</span>}
      {rank != null && <a href={dictionaryFrequencySource} target="_blank" rel="noreferrer">
        {frequencyColumn.label} #{rank.toLocaleString()} · Jiten
      </a>}
      {mastery === null && (!watching || word.source) && <span>Not practiced</span>}
      {dueAt === null && mastery !== null && <span>No review scheduled</span>}
      {dueAt > 0 && <span>Review · {reviewDateTime.format(dueAt)}</span>}
      {watching && !word.source && <span>Excluded from automatic practice</span>}
    </div>
  </div>;
}

const VocabularyRow = memo(function VocabularyRow({ word, starred, onToggleStar,
  mastery, dueAt, now, activity, watching, family, frequencyColumn }) {
  const [shortMeaning, ...otherMeanings] = vocabularyMeanings(word);
  const category = watching ? word.type : vocabularyCategory(word.pos);
  const subtype = !watching && dictionaryVerbType(word);
  return <li className="dictionary-entry">
    {(!watching || word.source) &&
      <button type="button" className="dictionary-star" aria-label={`Star ${word.word}`}
        title={starred ? "Remove from starred" : "Star for practice"}
        aria-pressed={starred} onClick={() => onToggleStar(word)}><StarIcon /></button>}
    <details>
      <summary>
        <span className="dictionary-word">
          <b lang="ja">{word.word}</b>
          {word.aliases?.length > 0 && <span className="dictionary-aliases" lang="ja">{word.aliases.join("、")}</span>}
          <Readings word={word} />
        </span>
        <span className="dictionary-meaning">
          {shortMeaning || <em>Meaning unavailable</em>}
          {otherMeanings.length > 0 && <small> +{otherMeanings.length} more</small>}
        </span>
        <span className="dictionary-type" data-category={category}>
          <span>{category}</span>
          {subtype && <small>{subtype}{word.base && <> · <span lang="ja">{word.base}</span></>}</small>}
        </span>
        <span className="dictionary-progress">
          {activity && (activity.exposures > 0 || activity.peeks > 0) && <span className="dictionary-activity">
            {activity.exposures > 0 && <span>Seen {activity.exposures.toLocaleString()}×<span className="sr-only"> on Netflix</span></span>}
            {activity.peeks > 0 && <span>{activity.peeks.toLocaleString()} {activity.peeks === 1 ? "lookup" : "lookups"}</span>}
          </span>}
          {dueAt !== null && <NextReview dueAt={dueAt} now={now} />}
          {mastery !== null && <span className="dictionary-ring" style={{ "--mastery": `${mastery}%` }}>
            <span><span className="sr-only">Mastery </span>{formatPercent(mastery / 100)}</span>
          </span>}
        </span>
      </summary>
      <EntryDetails word={word} meanings={otherMeanings} family={family}
        mastery={mastery} dueAt={dueAt} watching={watching} frequencyColumn={frequencyColumn} />
    </details>
  </li>;
});

export function VocabularyBrowser({
  loadDictionary, history, historyError, stars, onToggleStar, starError, columnSort, onColumnSort, onClose,
  activity, study,
}) {
  const dialogRef = useRef(null);
  const searchRef = useRef(null);
  const families = useMemo(() => verbFamilies(study), [study]);
  const resultsRef = useRef(null);
  const moreRef = useRef(null);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [view, setView] = useState("all");
  const [watchingSort, setWatchingSort] = useState(defaultSort);
  const starredOnly = view === "starred";
  const watching = view === "netflix";
  const [settledQuery, setSettledQuery] = useState("");
  const [catalog] = useState(openDictionary);
  useEffect(() => catalog.close, [catalog]);
  const [result, setResult] = useState(null);
  const [page, setPage] = useState(null);
  const [retry, setRetry] = useState(0);
  const [asOf] = useState(Date.now);
  const [now, setNow] = useState(asOf);
  const activeSort = watching ? watchingSort : columnSort ?? defaultSort;
  const frequencyColumn = dictionaryFrequencyColumns.get(activeSort.column);
  const ascending = activeSort.direction === "ascending";
  const sortStatus = frequencyColumn ? (ascending ? "Most common first" : "Rarest first") : `Sorted ${activeSort.direction}`;
  const reverseLabel = frequencyColumn ? (ascending ? "Sort rarest first" : "Sort most common first")
    : `Sort ${ascending ? "descending" : "ascending"}`;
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
  const watchingRows = useMemo(() => activity ? [...activity.values()].map(term => {
    const entry = study?.get(term.id);
    const meaning = term.id.startsWith("ja-") ? entry?.meanings[0] : term.meaning;
    return withSpellings({ ...term, root: term.id, forms: [], meanings: meaning ? [meaning] : [], source: entry?.source,
      romaji: term.reading ? toRomaji(term.reading) : term.romaji },
      entry?.word, ...(entry?.aliases ?? []));
  }) : empty, [activity, study]);
  const watchingWords = useMemo(() => {
    if (!watching) return empty;
    const definition = activeSort.column === "mastery"
      ? { value: word => scores.get(word.id), compare: (a, b) => a - b }
      : watchingColumns.get(activeSort.column);
    return sortVocabularyByColumn(filterVocabulary(watchingRows, settledQuery), activeSort, definition);
  }, [watching, watchingRows, settledQuery, activeSort, scores]);
  const current = useMemo(() => {
    if (!watching) return result?.key === pageKey ? result : null;
    const end = offset + vocabularyPageSize;
    return { offset, words: watchingWords.slice(0, end), nextOffset: end < watchingWords.length ? end : null };
  }, [watching, watchingWords, result, pageKey, offset]);
  const error = current?.error;
  const loading = current?.offset !== offset;
  const emptyView = (starredOnly && !stars.size) || (watching && !activity?.size);
  const priority = useMemo(() => {
    const order = practiceOrder.get(activeSort.column);
    const values = activeSort.column === "mastery" ? scores : dates;
    return order ? order([...values.keys()].map(id => [id, true]), values, activeSort.direction) : empty;
  }, [activeSort, scores, dates]);
  const requestedStars = starredOnly ? stars : null;

  function clearFilters() {
    setQuery("");
    if (!watching) setCategory("");
    searchRef.current.focus();
  }

  function sortBy(column) {
    const direction = column === activeSort.column
      ? (activeSort.direction === "ascending" ? "descending" : "ascending")
      : (activityColumns.has(column) || column === "mastery" ? "descending" : "ascending");
    (watching ? setWatchingSort : onColumnSort)({ column, direction });
  }

  useLayoutEffect(() => {
    dialogRef.current.showModal();
    if (window.matchMedia("(pointer: fine)").matches) searchRef.current.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    resultsRef.current.scrollTop = 0;
  }, [pageKey]);
  useEffect(() => {
    if (!query.trim()) return setSettledQuery("");
    const timer = setTimeout(() => setSettledQuery(query.trim()), 150);
    return () => clearTimeout(timer);
  }, [query]);
  useEffect(() => {
    if (watching) return;
    const controller = new AbortController();
    const { signal } = controller;
    const search = (request, signal) => catalog.load(request, signal, loadDictionary.entries);
    async function load() {
      const personalSort = practiceOrder.has(activeSort.column);
      if (requestedStars || (personalSort && !offset)) {
        const preferredIds = requestedStars ? requestedStars.values() : priority;
        const entries = await loadDictionaryEntries(preferredIds, (request, signal) => search({ ...request, category }, signal), signal);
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
        const rest = await search({ query: settledQuery, category,
          sort: defaultSort.column, direction: defaultSort.direction }, signal);
        return { words: [...first, ...rest.words], nextOffset: rest.nextOffset };
      }
      const { column, direction } = personalSort ? defaultSort : activeSort;
      return search({ query: settledQuery, category, offset, sort: column, direction }, signal);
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
  }, [catalog, loadDictionary, pageKey, settledQuery, category, offset, activeSort, priority, requestedStars, watching]);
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
    <div className="vocabulary-browser__content">
      <header className="vocabulary-browser__header">
        <h2 id="vocabulary-browser-title">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 6Q8 3 2 4v15q6-1 10 2 4-3 10-2V4q-6-1-10 2v15" />
          </svg>
          Dictionary
        </h2>
        <div className="dictionary-views" role="group" aria-label="Dictionary view">
          <button type="button" aria-pressed={view === "all"} onClick={() => setView("all")}>All words</button>
          <button type="button" aria-pressed={starredOnly} onClick={() => setView("starred")}>
            <StarIcon /> Starred{stars.size > 0 && <span>{stars.size.toLocaleString()}</span>}
          </button>
          {activity && <button type="button" aria-pressed={watching} onClick={() => setView("netflix")}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="2" y="4" width="20" height="14" rx="3" /><path d="M8 21h8M10 8l5 3-5 3Z" />
            </svg>
            Seen on Netflix
          </button>}
        </div>
        <DialogClose label="Close dictionary" />
        <div className="dictionary-tools">
          <label className="dictionary-search">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="7" /><path d="m16 16 5 5" /></svg>
            <input ref={searchRef} type="search" aria-label="Search Japanese, reading, romaji or English"
              value={query} maxLength={100} placeholder="Search Japanese, romaji or English"
              onChange={event => setQuery(event.target.value)} />
          </label>
          {!watching && <label className="dictionary-select">
            <span className="sr-only">Category</span>
            <select value={category} onChange={event => setCategory(event.target.value)}>
              <option value="">All categories</option>
              {vocabularyCategories.map(item => <option key={item} value={item}>{item}</option>)}
            </select>
          </label>}
          <div className="dictionary-order">
            <label className="dictionary-select">
              <span className="dictionary-sort-label" aria-hidden="true">Sort by</span>
              <select aria-label="Sort by" value={activeSort.column} onChange={event => sortBy(event.target.value)}>
                {[...(watching ? watchingColumns : browserColumns)].map(([key, { label }]) =>
                  <option value={key} key={key}>{label}</option>)}
              </select>
            </label>
            <button type="button" aria-label={reverseLabel}
              title={`${sortStatus}. Reverse order`} onClick={() => sortBy(activeSort.column)}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d={activeSort.direction === "ascending" ? "M6 20V4m-4 4 4-4 4 4M13 6h3m-3 6h6m-6 6h9"
                  : "M6 4v16m-4-4 4 4 4-4M13 6h9m-9 6h6m-6 6h3"} />
              </svg>
            </button>
          </div>
        </div>
        {historyError && <p role="alert">Saved vocabulary couldn’t be read in this browser.</p>}
        {starError && <p role="alert">Stars couldn’t be saved in this browser.</p>}
      </header>
      <div className="sr-only" role="status">{loading && "Loading words…"}</div>
      <div ref={resultsRef} className="vocabulary-browser__results" role="region" aria-label="Vocabulary results"
        aria-busy={loading} tabIndex={0}>
        <ul className="dictionary-list" aria-label="Japanese dictionary"
          data-activity={Boolean(activity?.size)} data-progress={Boolean(scores.size || dates.size)}>
          {current?.words.map(word => {
            const dueAt = dates.get(word.id) ?? null;
            const starred = stars.has(word.root);
            return <VocabularyRow key={word.root} word={word} starred={starred} onToggleStar={onToggleStar}
              mastery={scores.get(word.id) ?? null} dueAt={dueAt} now={dueAt ? now : undefined}
              activity={activity?.get(word.id)} watching={watching} frequencyColumn={frequencyColumn}
              family={families.get(study?.get(word.id)?.baseId ?? word.id)} />;
          })}
        </ul>
        {loading && <div className="dictionary-empty" aria-hidden="true">Loading words…</div>}
        {error && <p role="alert">{error} <button onClick={() => setRetry(value => value + 1)}>Try again</button></p>}
        {!loading && !error && !current?.words.length && <div className="dictionary-empty" role="status">
          {watching && !activity?.size ? "No Netflix subtitle activity yet."
            : starredOnly && !stars.size ? "Star a word to save it for practice." : "No matching words."}
          {emptyView
            ? <button type="button" onClick={() => setView("all")}>Browse all words</button>
            : <button type="button" onClick={clearFilters}>Clear filters</button>}
        </div>}
        {Number.isInteger(current?.nextOffset) && <div ref={moreRef} className="vocabulary-browser__more" aria-hidden="true" />}
      </div>
    </div>
  </dialog>;
}
