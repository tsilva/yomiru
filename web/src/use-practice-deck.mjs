import { useEffect, useEffectEvent, useRef, useState } from "react";
import { practiceCheckLimit, practiceMembership, toPracticeCard } from "./practice-deck.mjs";
import { createPracticeReview, orderPracticeReview } from "./practice-review.mjs";
import { nextPracticeReviewAt, presentedWords } from "./vocabulary-practice.mjs";

function checksFor(progress) {
  return [...progress.values()].map(({ id, readingKey, meaningKey }) => [id, readingKey ?? "", meaningKey ?? ""]);
}

function addChecks(membership, checks, statuses) {
  if (typeof statuses !== "string" || statuses.length !== checks.length) throw new Error("Could not verify mastery.");
  checks.forEach(([id], index) => membership.set(id, statuses[index]));
}

async function checkProgress(load, signal, checks, membership) {
  for (let i = 0; i < checks.length; i += practiceCheckLimit) {
    const batch = checks.slice(i, i + practiceCheckLimit);
    const { checked } = await load("practice-membership", { checks: batch }, signal);
    addChecks(membership, batch, checked);
  }
  return membership;
}

function applySupplementalChecks(membership, checks, cards) {
  for (const [id, reading, meaning] of checks) {
    if (cards.has(id) && (!membership.get(id) || membership.get(id) === "0")) {
      membership.set(id, practiceMembership(cards.get(id), reading, meaning));
    }
  }
}

async function loadMeaningReview(load, progress, stars, signal) {
  const now = Date.now();
  const history = presentedWords(progress);
  const starredIds = new Set(stars?.values());
  const due = [...history.values()].filter(word => (nextPracticeReviewAt(word) ?? 0) <= now);
  const newIds = [...starredIds].filter(id => !history.has(id));
  if (!due.length && !newIds.length) return [];
  const review = createPracticeReview(due, newIds);
  let cursor;
  do {
    const { sources, next } = await load("practice-review", { cursor }, signal);
    if (signal.aborted) return [];
    review.addSources(sources);
    cursor = next;
  } while (cursor);
  return orderPracticeReview(review.questions(), history, starredIds, now);
}

export function usePracticeDeck(load, progress, reviewing, stars) {
  const [deck, setDeck] = useState(null);
  const [error, setError] = useState("");
  const session = useRef(null);

  async function start(current, progress) {
    if (current.loading) return;
    current.loading = true;
    setError("");
    const { signal } = current.controller;
    try {
      if (reviewing) {
        const reviewQuestions = await loadMeaningReview(load, progress, stars, signal);
        if (!signal.aborted) setDeck({ reviewQuestions });
        return;
      }
      const checks = checksFor(progress);
      const first = checks.slice(0, practiceCheckLimit);
      const result = await load("practice-page", { checks: first }, signal, "phrase");
      const playableIds = result.playableIds && new Set(result.playableIds);
      const supplemental = new Map((result.supplementalCards ?? []).map(row => [row[0], toPracticeCard(row)]));
      const membership = new Map();
      addChecks(membership, first, result.checked);
      await checkProgress(load, signal, checks.slice(first.length).filter(([id]) => !playableIds || playableIds.has(id)), membership);
      if (playableIds) for (const id of membership.keys()) if (!playableIds.has(id)) membership.delete(id);
      applySupplementalChecks(membership, checks, supplemental);
      if (signal.aborted) return;
      setDeck({ cards: result.cards.map(toPracticeCard), fallbackCards: result.fallbackCards?.map(toPracticeCard),
        timeline: result.timeline, membership, playableIds, supplemental, reviewedWords: result.reviewedWords,
        next: result.next, total: result.total, phrases: result.phrases });
    } catch (failure) {
      if (!signal.aborted) setError(failure.message);
    } finally {
      current.loading = false;
    }
  }

  const open = useEffectEvent(current => { void start(current, progress); });
  useEffect(() => {
    setDeck(null);
    setError("");
    if (!load) return;
    const current = { controller: new AbortController(), loading: false };
    session.current = current;
    open(current);
    return () => { current.controller.abort(); session.current = null; };
  }, [load, reviewing]);

  async function loadPhrasePage(after, signal) {
    const result = await load("practice-page", { after }, signal, "phrase");
    if (!signal.aborted) setDeck(previous => ({ ...previous, cards: result.cards.map(toPracticeCard),
      phrases: result.phrases, next: result.next }));
  }

  async function seek(after) {
    const current = session.current;
    if (!current || current.loading) return;
    current.loading = true;
    setError("");
    try {
      await loadPhrasePage(after, current.controller.signal);
    } finally {
      current.loading = false;
    }
  }

  async function refill() {
    const current = session.current;
    if (!current || current.loading || !deck?.next) return;
    const { signal } = current.controller;
    current.loading = true;
    setError("");
    try {
      await loadPhrasePage(deck.next, signal);
    } catch (failure) {
      if (!signal.aborted) setError(failure.message);
    } finally {
      current.loading = false;
    }
  }

  function record(presented) {
    if (reviewing) return;
    setDeck(previous => {
      if (!previous) return previous;
      const membership = new Map(previous.membership);
      for (const [card, word] of presented) {
        if (!previous.playableIds || previous.playableIds.has(word.id) || previous.supplemental?.has(word.id)) {
          membership.set(word.id, practiceMembership(card, word.readingKey, word.meaningKey));
        }
      }
      return { ...previous, membership };
    });
  }

  function retry() {
    const current = session.current;
    if (!current || current.loading) return;
    if (deck && !reviewing) void refill();
    else void start(current, progress);
  }

  async function refreshedProgress(next) {
    const current = session.current;
    if (!current || !deck) return false;
    const { signal } = current.controller;
    if (reviewing) return !signal.aborted;
    const changed = checksFor(next).filter(([id, reading, meaning]) => {
      if (deck.playableIds && !deck.playableIds.has(id)) return false;
      const prior = progress.get(id);
      return !deck.membership.has(id) || prior?.readingKey !== reading || prior?.meaningKey !== meaning;
    });
    const membership = await checkProgress(load, signal, changed, new Map());
    applySupplementalChecks(membership, changed, deck.supplemental);
    if (signal.aborted) return false;
    setDeck(previous => previous && ({ ...previous, membership: new Map([...previous.membership, ...membership]) }));
    return true;
  }

  return { deck, error, record, refill, refreshedProgress, repeatReview: retry, retry, seek };
}
