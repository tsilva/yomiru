import { verbGroupLabels } from "./conjugation-guides.mjs";
import { practiceFurigana } from "./practice-furigana.mjs";
import { vocabularyCategory } from "./vocabulary-study.mjs";

const percent = value => (value / 100).toLocaleString(undefined, {
  style: "percent", maximumFractionDigits: 1,
});

export function renderPracticeRuby(characters, furigana, start, end) {
  const pieces = [];
  for (const { start: from, end: to, reading } of furigana) {
    if (from < start || to > end) continue;
    pieces.push(characters.slice(start, from).join(""),
      <ruby key={from}>{characters.slice(from, to).join("")}<rt>{reading}</rt></ruby>);
    start = to;
  }
  return <>{pieces}{characters.slice(start, end).join("")}</>;
}

export function PracticeLookupCard({ meaning, pos, verbGroup, dictionaryForm, mastery, children, ...attributes }) {
  const category = pos && vocabularyCategory(pos);
  const verbClass = category === "Verb" && verbGroupLabels[verbGroup];
  const showMastery = mastery != null || category !== "Particle";
  const score = mastery == null ? null : `${Math.round(mastery)}%`;
  const masteryLabel = score == null ? "Not practiced" : `Mastery ${score}`;

  return <div className="practice__word-card practice__peek-tooltip" {...attributes}>
    <div className="practice__peek-details">
      {category && <span>{verbClass ? `${verbClass} verb` : category}</span>}
      {children}
      {showMastery && <span className="practice__peek-mastery" role="img"
        aria-label={masteryLabel} title={masteryLabel} style={{ "--mastery": score ?? "0%" }}>
        <span aria-hidden="true">{score}</span>
      </span>}
    </div>
    {category === "Verb" && dictionaryForm && <span className="practice__peek-dictionary" lang="ja">
      {dictionaryForm}
    </span>}
    <strong className="practice__peek-meaning" lang="en">{meaning}</strong>
  </div>;
}

export function PracticeWordCard({ written: spelling, kana, romaji, meaning, pos, verbGroup,
  from, mastery, className = "", ...attributes }) {
  const written = spelling || kana;
  const characters = Array.from(written);
  const { furigana } = practiceFurigana(written, kana, []);
  const fallbackReading = !furigana.length && written !== kana && /\p{Script=Han}/u.test(written);
  const changed = from != null && from !== mastery;
  const score = mastery == null ? null
    : `${changed ? `${percent(from)} → ` : ""}${percent(mastery)}`;
  const category = pos && vocabularyCategory(pos);
  const verbClass = category === "Verb" && verbGroupLabels[verbGroup];

  return <div className={`practice__word-card ${className}`} {...attributes}>
    <div className="practice__word-card-title">
      <strong lang="ja">{renderPracticeRuby(characters, furigana, 0, characters.length)}</strong>
      {score && <span className="practice__word-card-score">
        {mastery != null && <span className="practice__announcement">Mastery </span>}{score}
      </span>}
    </div>
    {fallbackReading && <span className="practice__word-card-reading" lang="ja">{kana}</span>}
    {meaning && <span className="practice__word-card-meaning" lang="en">{meaning}</span>}
    {mastery != null && <div className="practice__word-card-track" data-changed={changed || undefined}
      role="progressbar" aria-label={`Mastery for ${written}`} aria-valuenow={Math.round(mastery)}
      aria-valuemin={0} aria-valuemax={100}
      style={{ "--credit-from": `${from ?? mastery}%`, "--credit-to": `${mastery}%` }}><span /></div>}
    {(category || romaji) && <small className="practice__word-card-meta">
      {category && <span lang="en">{category}{verbClass && ` · ${verbClass}`}</span>}
      {romaji && <span lang="ja-Latn">{romaji}</span>}
    </small>}
  </div>;
}
