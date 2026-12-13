import { useLayoutEffect, useRef, useState } from "react";
import { DialogClose } from "./DialogClose.jsx";
import { formLabels } from "../lib/study-forms.mjs";
import { masteryAt, shufflePracticeItems } from "./vocabulary-practice.mjs";
import { saveDictionaryAnswer } from "./vocabulary-practice-storage.mjs";
import fox from "./practice-fox.svg";
import "./study-session.css";

function Japanese({ card }) {
  return <span className="study__japanese" lang="ja">
    {card.kana !== card.written && <small>{card.kana}</small>}
    {card.written}
    <small lang="ja-Latn">{card.romaji}</small>
  </span>;
}

function stepsFor(plan) {
  const steps = plan.questions.filter(item => item.due);
  const rest = plan.questions.filter(item => !item.due);
  const newItems = new Set(plan.introductions);
  while (rest.length) {
    const group = rest.splice(0, 5);
    const introduce = group.filter(item => newItems.has(item));
    if (introduce.length) steps.push({ introduce });
    steps.push(...group);
  }
  return steps;
}

export function StudySession({ plan, onClose, stars, onToggleStar, starError }) {
  const dialog = useRef(null);
  const heading = useRef(null);
  const locked = useRef(false);
  const shown = useRef(0);
  const [steps, setSteps] = useState(() => stepsFor(plan));
  const [index, setIndex] = useState(0);
  const [feedback, setFeedback] = useState(null);
  const [correct, setCorrect] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const item = steps[index];
  const { card, root, introduce, retry } = item ?? {};
  const count = steps.slice(0, index).filter(step => step.card && !step.retry).length + (feedback && !retry ? 1 : 0);
  const total = plan.questions.length;

  useLayoutEffect(() => { dialog.current.showModal(); }, []);
  useLayoutEffect(() => {
    shown.current = Date.now();
    locked.current = false;
    heading.current.focus({ preventScroll: true });
    dialog.current.scrollTop = 0;
  }, [index]);

  async function answer(choice) {
    if (locked.current || !card || feedback) return;
    locked.current = true;
    const right = choice?.id === card.id;
    setSaving(true);
    setError("");
    try {
      const result = !retry && await saveDictionaryAnswer(card, {
        shownAt: shown.current, at: Date.now(), direction: item.direction,
        correct: right, choices: item.choices.length, assisted: !choice,
      });
      if (!retry && !result) setError("Progress changed in another tab. This answer was not saved.");
      if (!retry && right) setCorrect(value => value + 1);
      if (!retry && !right) {
        const next = [...steps];
        next.splice(index + 3, 0, { ...item, retry: true, choices: shufflePracticeItems(item.choices) });
        setSteps(next);
      }
      setFeedback({ choice, right, score: result ? Math.round(masteryAt(result.word, Date.now())) : null });
    } catch {
      setError("Couldn’t save this answer. Try again or close Practice.");
      locked.current = false;
    } finally { setSaving(false); }
  }

  function advance() {
    if (!item) return dialog.current.close();
    if (!introduce && !feedback) return;
    setFeedback(null);
    setError("");
    setIndex(value => value + 1);
  }

  return <dialog ref={dialog} className="study" aria-label="Practice" onClose={onClose}
    onKeyDown={event => {
      if (event.repeat || event.altKey || event.metaKey || event.ctrlKey) return;
      if (card && /^[1-4]$/u.test(event.key) && item.choices[Number(event.key) - 1]) {
        event.preventDefault();
        void answer(item.choices[Number(event.key) - 1]);
      } else if (event.key === "Enter" && event.target.tagName !== "BUTTON") {
        event.preventDefault();
        advance();
      }
    }}>
    <DialogClose label="Close practice" />
    <div className="study__body" key={index}>
      <header><span>Practice</span><progress max={total} value={count} aria-label="Questions completed" />
        <span>{count} / {total}</span></header>
      <section>
        <h2 ref={heading} tabIndex={-1}>{introduce ? "Meet the new words" : item?.instruction ?? "Session complete"}</h2>
        {!item ? <div className="study__summary">
          <img src={fox} alt="" width="140" height="116" />
          <strong>{correct} of {total} correct on the first try</strong>
          <p>Practice will bring these back when they’re due.</p>
        </div> : introduce ? <div className="study__introductions">
          {introduce.map(({ card, root }) => <div key={card.id}>
            <Japanese card={card} />
            <span>{card.meaning}{root && <small>{root.written} · {formLabels[card.form]}</small>}</span>
          </div>)}
        </div> : <>
          <div className="study__target">
            <div className="study__origin">{retry ? "Try again · unscored" : item.reason}</div>
            {item.direction === "english" ? <Japanese card={card} /> : <strong>{item.prompt}</strong>}
            <button type="button" className="study__star" aria-label="Star this item" aria-pressed={stars.has(card.id)}
              onClick={() => onToggleStar({ id: card.id, root: card.id })}>{stars.has(card.id) ? "★" : "☆"}</button>
          </div>
          <div className="study__choices">
            {item.choices.map((choice, i) => <button key={choice.id} disabled={saving || Boolean(feedback)}
              data-result={feedback ? choice.id === card.id ? "right" : feedback.choice === choice ? "wrong" : undefined : undefined}
              onClick={() => void answer(choice)}>
              <kbd>{i + 1}</kbd>
              {item.direction === "japanese" ? <Japanese card={choice} /> : choice.meaning}
            </button>)}
          </div>
          <div className="study__feedback" role="status">{feedback && <>
            <strong>{feedback.right ? "Correct" : feedback.choice ? "Incorrect" : "Answer revealed"}</strong>
            <span>{card.written} · {card.meaning}{root && ` · ${root.written} (${formLabels[card.form]})`}</span>
            {feedback.score != null && <span>Mastery {feedback.score}%</span>}
          </>}</div>
        </>}
        {(error || starError) && <p role="alert">{error || "Couldn’t save stars in this browser."}</p>}
      </section>
      {card && !feedback ? <button className="study__reveal" disabled={saving} onClick={() => void answer(null)}>Show answer</button>
        : <button className="study__next" onClick={advance} autoFocus={Boolean(feedback)}>
          {!item ? "Done" : introduce ? "Start questions" : "Continue"}</button>}
    </div>
  </dialog>;
}
