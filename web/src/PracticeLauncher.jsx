import { useEffect, useRef, useState } from "react";
import { DialogClose } from "./DialogClose.jsx";
import { libraryTitle } from "./library-episodes.mjs";
import { readLibrarySnapshot } from "./library-snapshot.mjs";
import { titlePracticePath } from "./practice-route.mjs";
import { VocabularySelection } from "./VocabularySelection.jsx";

export function PracticeLauncher({ onPickerChange }) {
  const picker = useRef(null);
  const heading = useRef(null);
  const [open, setOpen] = useState(false);
  const [snapshot, setSnapshot] = useState(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const { signal } = controller;
    void readLibrarySnapshot({ signal }).then(result => {
      if (!signal.aborted) setSnapshot(result);
    }).catch(() => {
      if (!signal.aborted) setError(true);
    });
    return () => controller.abort();
  }, [open, attempt]);

  function showPicker() {
    setSnapshot(null);
    setError(false);
    picker.current.showModal();
    heading.current.focus();
    setOpen(true);
    onPickerChange(true);
  }

  const titles = snapshot?.rows.filter(row => row.practiceSupported === true);
  return <VocabularySelection publication={snapshot?.publication ?? ""} active={false} backLabel="Home"
    onPublicationChange={publication => {
      if (snapshot?.publication === publication) {
        setSnapshot(null);
        setAttempt(value => value + 1);
      }
    }}>
    {(_summary, _progressFor, openTitlePractice, openDictionary) => <>
      <button id="practice-start" type="button" className="install"
        aria-haspopup="dialog" onClick={showPicker}>
        <span className="install__face">Practice</span>
      </button>
      <dialog ref={picker} className="practice-picker" aria-labelledby="practice-picker-title"
        onClose={() => {
          setOpen(false);
          onPickerChange(false);
        }}>
        <DialogClose label="Close Practice picker" />
        <div className="practice-picker__content">
          <h2 ref={heading} id="practice-picker-title" tabIndex={-1}>Choose an episode to practice</h2>
          {error ? <p role="alert">Practice is temporarily unavailable. <button type="button" onClick={() => {
            setError(false);
            setAttempt(value => value + 1);
          }}>Try again</button></p>
            : !titles ? <p role="status">Loading Practice…</p>
              : titles.length === 0 ? <p>No episodes are ready for Practice.</p>
                : <ul>
                  {titles.map(row => <li key={row.id}><button type="button" onClick={() => {
                    picker.current.close();
                    openTitlePractice(titlePracticePath(row), row, snapshot.publication);
                  }}>{libraryTitle(row)}</button></li>)}
                </ul>}
          {snapshot?.publication && <button className="practice-picker__dictionary" type="button"
            aria-haspopup="dialog" onClick={openDictionary}>Browse words</button>}
        </div>
      </dialog>
    </>}
  </VocabularySelection>;
}
