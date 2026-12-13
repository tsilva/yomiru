import { englishKey, masteryAt, nextPracticeReviewAt, shufflePracticeItems } from "./vocabulary-practice.mjs";
import { studyCard } from "./study-dictionary.mjs";
import { formLabels } from "../lib/study-forms.mjs";

const defaultLimit = 10;

export function studyMastery(previous, result, at) {
  const score = Math.round(masteryAt(result ? result.word : previous, at));
  return { score, from: result ? Math.round(masteryAt(result.previous, at)) : score };
}

const glossaryKey = text => englishKey(text).replace(/^to /u, "").replace(/\s*\(.*?\)/gu, "").trim();

function choicesFor(card, pool) {
  const choices = [card];
  const meanings = new Set([...card.acceptable].map(glossaryKey));
  for (const other of pool) {
    if (choices.some(item => item.written === other.written || item.readingKey === other.readingKey)
        || [...other.acceptable].some(text => meanings.has(glossaryKey(text)))) continue;
    choices.push(other);
    for (const text of other.acceptable) meanings.add(glossaryKey(text));
    if (choices.length === 4) break;
  }
  return choices.length >= 3 ? shufflePracticeItems(choices) : [];
}

function question(card, pools, previous, index, reason, due) {
  const root = pools.cards.get(card.baseId);
  if (card.form && !root) return;
  const family = root && [root, ...pools.forms.get(root.id)];
  const similar = pools.byType.get(card.partOfSpeech);
  let choices = choicesFor(card, shufflePracticeItems(family ?? similar));
  if (!choices.length && !family) choices = choicesFor(card, shufflePracticeItems(pools.words));
  if (!choices.length) return;
  const reverse = previous?.lastAttempt ? previous.lastAttempt.direction === "english" : index % 2 === 1;
  const prompt = reverse
    ? root ? `${root.written} · ${formLabels[card.form]}` : card.meaning
    : card.written;
  return { card, choices, prompt, root, previous, direction: reverse ? "japanese" : "english", reason, due,
    instruction: reverse ? root ? "Choose the requested form" : "Choose the Japanese"
      : root ? "What does this form mean?" : "Choose the meaning" };
}

function rank(entry, progress, activity, stars, now) {
  const previous = progress.get(entry.id);
  const dueAt = nextPracticeReviewAt(previous);
  if (dueAt != null && dueAt > now) return;
  const seen = activity?.get(entry.id);
  if (dueAt != null) return [0, dueAt, "Due for review"];
  if (previous?.lastAttempt?.correct === false) return [1, previous.lastAttempt.at, "Try again"];
  if (stars.has(entry.id)) return [2, 0, "Starred"];
  if (seen?.peeks) return [3, -seen.peeks, "Looked up on Netflix"];
  if (seen?.missed || seen?.assistedMissed || seen?.assistedCorrect) {
    return [4, -((seen.missed ?? 0) + (seen.assistedMissed ?? 0) + (seen.assistedCorrect ?? 0)), "From a Netflix quiz"];
  }
  if (seen?.exposures) return [5, -seen.exposures, "Seen on Netflix"];
  if (entry.baseId && (progress.has(entry.baseId) || activity?.has(entry.baseId))) {
    return [6, 0, "Related verb form"];
  }
  return [7, 0, "New vocabulary"];
}

export function planSession(entries, progress, activity, stars, now, limit = defaultLimit) {
  const pools = { cards: new Map(), forms: new Map(), byType: new Map(), words: [] };
  const candidates = [];
  for (const entry of entries.values()) {
    if (!entry.source || !entry.meanings[0] || entry.meanings[0].length > 100 || !entry.reading) continue;
    const previous = progress.get(entry.id);
    const card = studyCard(entry, previous);
    if (previous && previous.readingKey !== card.readingKey) continue;
    pools.cards.set(entry.id, card);
    const group = card.form ? pools.forms : pools.byType;
    const key = card.form ? card.baseId : card.partOfSpeech;
    if (!group.has(key)) group.set(key, []);
    group.get(key).push(card);
    if (!card.form) pools.words.push(card);
    const priority = rank(entry, progress, activity, stars, now);
    if (priority) candidates.push({ card, priority });
  }
  const sorted = shufflePracticeItems(candidates).sort((a, b) =>
    a.priority[0] - b.priority[0] || a.priority[1] - b.priority[1]);
  const selected = new Set();
  const questions = [];
  const append = ({ card, priority }) => {
    if (selected.has(card.id) || questions.length >= limit) return;
    const item = question(card, pools, progress.get(card.id), questions.length, priority[2], priority[0] === 0);
    if (item) {
      selected.add(card.id);
      questions.push(item);
    }
  };
  // Reviews and personal signals take precedence over introducing a new family.
  for (const candidate of sorted) if (candidate.priority[0] < 6) append(candidate);
  const fresh = sorted.filter(item => item.priority[0] >= 6);
  const variant = fresh.find(item => item.card.form);
  if (variant) {
    const baseId = variant.card.baseId;
    const root = fresh.find(item => item.card.id === baseId);
    if (root) append(root);
    for (const item of fresh.filter(item => item.card.baseId === baseId).slice(0, 2)) append(item);
  }
  for (const item of fresh) if (!item.card.form) append(item);
  for (const item of fresh) append(item);

  // Teach new items together, then interleave their first tests with unrelated items.
  const introductions = questions.filter(item => !progress.has(item.card.id));
  const tests = [];
  const remaining = questions.slice();
  while (remaining.length) {
    const family = tests.at(-1)?.card;
    const next = remaining.findIndex(({ card }) => !family || (card.baseId ?? card.id) !== (family.baseId ?? family.id));
    tests.push(...remaining.splice(Math.max(0, next), 1));
  }
  return { introductions, questions: tests, due: questions.filter(item => item.due).length };
}
