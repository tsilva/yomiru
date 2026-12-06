import { useId, useRef, useState } from "react";
import { DialogClose } from "./DialogClose.jsx";

const practiceFormats = {
  choices: "Multiple choice",
  japanese: "Recall the Japanese",
  phrases: "Phrase translation",
};

export function PracticeSettings({ disabled, canShuffle, formats, shuffle, onApply }) {
  const dialog = useRef(null);
  const title = useRef(null);
  const heading = useId();
  const [selected, setSelected] = useState(formats);
  const [shuffled, setShuffled] = useState(shuffle);

  function open() {
    setSelected(formats);
    setShuffled(shuffle);
    dialog.current.showModal();
    title.current.focus({ preventScroll: true });
  }

  function apply(event) {
    event.preventDefault();
    dialog.current.close();
    onApply(selected, shuffled);
  }

  const count = Object.values(selected).filter(Boolean).length;
  return <>
    <button type="button" className="practice__settings-button" aria-label="Practice settings"
      title="Practice settings" aria-haspopup="dialog" disabled={disabled} onClick={open}>
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor"
        strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4 7h3m4 0h9M4 12h9m4 0h3M4 17h3m4 0h9" />
        <circle cx="9" cy="7" r="2" /><circle cx="15" cy="12" r="2" /><circle cx="9" cy="17" r="2" />
      </svg>
    </button>
    <dialog className="practice__settings" ref={dialog} aria-labelledby={heading}
      onKeyDown={event => event.stopPropagation()}>
      <DialogClose label="Close practice settings" />
      <div className="practice__settings-content">
        <h2 id={heading} ref={title} tabIndex={-1}>Practice settings</h2>
        <form className="practice__settings-form" onSubmit={apply}>
          <fieldset>
            <legend>Question modes</legend>
            {Object.entries(practiceFormats).map(([format, label]) => <label key={format}>
              <input type="checkbox" checked={selected[format]} disabled={count === 1 && selected[format]}
                onChange={event => setSelected({ ...selected, [format]: event.target.checked })} />
              {label}
            </label>)}
          </fieldset>
          <fieldset>
            <legend>Order</legend>
            <label>
              <input type="checkbox" checked={shuffled} disabled={!canShuffle}
                onChange={event => setShuffled(event.target.checked)} />
              Shuffle subtitles
            </label>
          </fieldset>
          <button type="submit" className="practice__settings-done">Done</button>
        </form>
      </div>
    </dialog>
  </>;
}
