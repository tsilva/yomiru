import { useLayoutEffect, useRef, useState } from "react";
import { formatPracticeReply } from "./practice-chat-format.mjs";
import fox from "./practice-chat-fox.webp";
import student from "./practice-chat-student.webp";
import "./practice-chat.css";

const maxQuestion = 1200;
const noAnswers = [];

function ChatAvatar({ learner = false }) {
  return <img className="practice-chat__avatar" src={learner ? student : fox} width="44" height="44" alt="" />;
}

function ChatMessage({ role, children }) {
  const learner = role === "user";
  return <div className="practice-chat__message" data-learner={learner || undefined}>
    <ChatAvatar learner={learner} />
    <div className="practice-chat__message-copy">
      <span className="sr-only">{learner ? "You" : "Yomiru"}</span>
      <p>{learner ? children : formatPracticeReply(children).map((part, index) => typeof part === "string"
        ? part : <strong key={index} lang={part.lang}>{part.text}</strong>)}</p>
    </div>
  </div>;
}

function ChatReadings({ readings: { written, kana, romaji, targets } }) {
  return <div className="practice-chat__readings">
    {[written, kana, romaji].map((text, index) => {
      if (!text) return null;
      const target = targets?.[index];
      const lang = index === 2 ? "ja-Latn" : "ja";
      let content = text;
      if (target?.length === 2) {
        const [start, end] = target;
        const characters = Array.from(text);
        content = <>{characters.slice(0, start).join("")}
          <mark>{characters.slice(start, end).join("")}</mark>{characters.slice(end).join("")}</>;
      }
      return <p key={index} lang={lang} className={index === 1 ? "practice-chat__kana" : undefined}>{content}</p>;
    })}
  </div>;
}

function QuestionCard({ answer, number }) {
  const { prompt, toKana, choices, correctChoice, missedChoices, label, readings } = answer;
  return <div className="practice-chat__drill-answer" role="group" aria-label={`Question ${number}`}>
    <span className="practice-chat__drill-number" aria-hidden="true">#{number}</span>
    <div className="practice-chat__drill-copy">
      {(!readings || (toKana && !label)) && <strong lang={toKana ? "en" : "ja"}>{prompt}</strong>}
      {readings && <ChatReadings readings={readings} />}
      {label && <p className="practice-chat__question-detail" lang="en">{label}</p>}
      <ul role="list" aria-label="Answer choices">
        {choices.map((choice, index) => {
          const correct = index === correctChoice;
          const missed = missedChoices?.includes(index);
          return <li key={index}>
            {index > 0 && <span aria-hidden="true">·</span>}
            <span lang={toKana ? "ja" : "en"}>{choice}</span>
            {(correct || missed) && <>
              <span className="practice-chat__drill-mark" data-correct={correct || undefined} aria-hidden="true">{correct ? "✓" : "×"}</span>
              <span className="sr-only">{correct ? "Correct answer" : "Incorrect attempt"}</span>
            </>}
          </li>;
        })}
      </ul>
    </div>
  </div>;
}

export function PracticeChat({ id, context, open, alternate, onSwitch, onClose, onAssist,
  activeQuestion = context.data.question, reference, completedAnswers = noAnswers }) {
  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState(null);
  const transcript = useRef(null);
  const field = useRef(null);
  const panel = useRef(null);
  const { word } = context.data;
  const questions = activeQuestion ? [...completedAnswers, activeQuestion] : completedAnswers;
  const currentMessages = messages.filter(message => message.context?.id === context.id && message.role === "user");
  const locked = context.assisted && !currentMessages.some(message => message.assisted);
  const draftText = draft?.id === context.id ? draft?.text ?? "" : "";

  useLayoutEffect(() => {
    if (open) panel.current.focus({ preventScroll: true });
  }, [open]);
  useLayoutEffect(() => {
    if (!open) return;
    const scroll = transcript.current;
    const latest = scroll.lastElementChild;
    scroll.scrollTop = Math.min(scroll.scrollHeight - scroll.clientHeight, latest.offsetTop);
  }, [open, messages, completedAnswers, activeQuestion, reference]);

  function send(event) {
    event.preventDefault();
    const content = draftText.trim();
    if (!content) return;
    const message = { role: "user", content, context, assisted: true,
      questionCount: completedAnswers.length + Number(Boolean(context.data.question)),
      questionId: context.data.question?.id };
    setDraft(null);
    if (locked) onAssist(context.assessed);
    const reply = word?.meaning ? `${word.surface} means “${word.meaning}” in this line.`
      : `${context.data.japanese}\n${context.data.translation ?? ""}`;
    setMessages(previous => [...previous, message, { role: "assistant", content: reply }]);
  }

  function questionCards(start, end) {
    return questions.slice(start, end).map((answer, index) => {
      const number = start + index + 1;
      return <QuestionCard key={`question-${number}`} answer={answer} number={number} />;
    });
  }

  function questionBoundary(message) {
    const { questionCount, questionId } = message;
    return questionId && questions[questionCount - 1]?.id !== questionId ? questionCount - 1 : questionCount;
  }

  let nextCard = 0;
  const visibleMessages = messages.flatMap((message, index) => {
    const end = message.role === "user" ? Math.max(nextCard, questionBoundary(message)) : nextCard;
    const cards = questionCards(nextCard, end);
    nextCard = end;
    return [...cards, <ChatMessage key={`message-${index}`} role={message.role}>{message.content}</ChatMessage>];
  });
  return <aside id={id} ref={panel} className="practice-chat" aria-label="Chat with Yomiru" tabIndex={-1} hidden={!open}
    onKeyDown={event => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    }}>
    <button type="button" className="practice-chat__handle" aria-label="Close chat" onClick={onClose} />
    <div ref={transcript} className="practice-chat__transcript" data-question-cards={Boolean(questions.length) || undefined}
      role="log" aria-label="Conversation">
      <ChatMessage role="assistant">This demo chat can show the sample line or a word meaning.</ChatMessage>
      {visibleMessages}
      {questionCards(nextCard)}
      {reference && <div className="practice-chat__reference"><ChatReadings readings={{ ...reference, written: reference.japanese }} /></div>}
    </div>
    <form className="practice-chat__form" onSubmit={send}>
      {alternate && <button type="button" className="practice-chat__switch" onClick={onSwitch}>{alternate}</button>}
      {word && <p className="practice-chat__status">Asking about <strong lang="ja">{word.surface}</strong></p>}
      {locked && <p className="practice-chat__status">If Yomiru helps with this question, this turn won’t count toward mastery.</p>}
      <div className="practice-chat__composer">
        <textarea ref={field} rows={1} value={draftText} maxLength={maxQuestion}
          placeholder="Message Yomiru…" aria-label="Message Yomiru" onChange={event => setDraft({ id: context.id, text: event.target.value })}
          onKeyDown={event => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.currentTarget.form.requestSubmit();
          }} />
        <button type="submit" aria-label="Send message" disabled={!draftText.trim()}
          onClick={() => field.current.focus({ preventScroll: true })}>
          <span aria-hidden="true" />
        </button>
      </div>
    </form>
  </aside>;
}
