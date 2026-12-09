import { isTime, maxQuestionLength } from "./netflix-chat-protocol.mjs";
import { formatNetflixChatMarkdown } from "../../web/src/netflix-chat-markdown.mjs";

function make(tag, className, text) {
  const element = document.createElement(tag);
  element.className = className;
  if (text) element.textContent = text;
  return element;
}

function chatAvatar(src, alt) {
  const avatar = make("img", "live-chat-avatar");
  avatar.src = src;
  avatar.alt = alt;
  return avatar;
}

function formatTime(seconds) {
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const rest = total % 60;
  const two = value => String(value).padStart(2, "0");
  return hours ? `${hours}:${two(minutes)}:${two(rest)}` : `${two(minutes)}:${two(rest)}`;
}

export function netflixChatDrawer({ chat, avatarUrl, learnerAvatarUrl, sendIconUrl, media, player, onClose, signal }) {
  const element = make("aside", "live-chat");
  element.id = "yomiru-live-chat";
  element.setAttribute("aria-label", "Chat with Yomiru");
  element.hidden = true;
  const closeButton = make("button", "live-chat-close", "×");
  closeButton.type = "button";
  closeButton.setAttribute("aria-label", "Close chat");
  const transcript = make("div", "live-chat-transcript");
  transcript.tabIndex = 0;
  transcript.setAttribute("role", "log");
  transcript.setAttribute("aria-label", "Conversation");
  const greeting = make("li", "live-chat-reply");
  const rows = make("ol", "live-chat-turns");
  transcript.append(rows);
  const status = make("p", "live-chat-status");
  status.setAttribute("role", "status");
  const form = make("form", "live-chat-composer");
  const input = make("textarea", "live-chat-input");
  input.placeholder = "Message Yomiru…";
  input.setAttribute("aria-label", "Message Yomiru");
  input.rows = 1;
  input.maxLength = maxQuestionLength;
  const send = make("button", "live-chat-send");
  send.type = "submit";
  send.setAttribute("aria-label", "Send message");
  send.disabled = true;
  const sendIcon = document.createElement("img");
  sendIcon.src = sendIconUrl;
  sendIcon.alt = "";
  send.append(sendIcon);
  form.append(input, send);
  element.append(closeButton, transcript, status, form);

  let history = chat.load(), pending;
  let keepComposerFocus = false;

  function replyBubble(text) {
    const bubble = make("div", "live-chat-reply-content");
    const body = make("div", "live-chat-text live-chat-markdown");
    body.innerHTML = formatNetflixChatMarkdown(text);
    bubble.append(chatAvatar(avatarUrl, "Yomiru"), body);
    return bubble;
  }

  greeting.append(replyBubble("Hey! Ask me about a line, a word, or anything on your mind."));
  const thinking = make("div", "live-chat-reply-content live-chat-thinking");
  thinking.setAttribute("aria-hidden", "true");
  const dots = make("span", "live-chat-dots");
  dots.append(document.createElement("span"), document.createElement("span"), document.createElement("span"));
  thinking.append(chatAvatar(avatarUrl, ""), dots);
  const partialReply = replyBubble("");
  partialReply.setAttribute("aria-hidden", "true");
  const partialText = partialReply.lastElementChild;

  function render() {
    status.toggleAttribute("data-thinking", Boolean(pending));
    rows.replaceChildren(greeting);
    for (const turn of [...history, ...(pending ? [pending] : [])]) {
      const row = make("li", "live-chat-turn");
      const question = make("div", "live-chat-question");
      const stamp = make("span", "live-chat-time", formatTime(turn.at));
      stamp.setAttribute("aria-label", `Playback timestamp ${stamp.textContent}`);
      question.append(stamp, make("p", "live-chat-text", turn.question), chatAvatar(learnerAvatarUrl, "You"));
      row.append(question);
      if (turn === pending) {
        partialText.textContent = "";
        partialReply.hidden = true;
        thinking.hidden = false;
        row.append(thinking, partialReply);
      } else if (turn.reply) row.append(replyBubble(turn.reply));
      rows.append(row);
    }
    transcript.scrollTop = transcript.scrollHeight;
  }

  function updateSend() { send.disabled = Boolean(pending) || !input.value.trim(); }

  function showPartial(reply) {
    if (signal.aborted) return;
    const follow = transcript.scrollHeight - transcript.clientHeight - transcript.scrollTop < 30;
    const hasText = Boolean(reply.trim());
    thinking.hidden = hasText;
    partialReply.hidden = !hasText;
    partialText.innerHTML = formatNetflixChatMarkdown(reply);
    const feedback = hasText ? "" : "Yomiru is thinking…";
    if (status.textContent !== feedback) status.textContent = feedback;
    if (follow) transcript.scrollTop = transcript.scrollHeight;
  }

  form.addEventListener("submit", async event => {
    event.preventDefault();
    const question = input.value.trim();
    const at = media.currentTime;
    if (pending || !question || !isTime(at)) return;
    pending = { question, at: Math.round(at * 1000) / 1000 };
    input.value = "";
    updateSend();
    status.textContent = "Yomiru is thinking…";
    render();
    try {
      const saved = await chat.send(pending, showPartial);
      if (signal.aborted) return;
      history = saved;
      status.textContent = "";
    } catch (error) {
      if (signal.aborted) return;
      if (!input.value.trim()) input.value = question;
      status.textContent = error.message || "Yomiru couldn’t reply just now. Try again.";
    } finally {
      pending = undefined;
      if (!signal.aborted) {
        updateSend();
        render();
      }
    }
  }, { signal });
  input.addEventListener("input", updateSend, { signal });
  input.addEventListener("focus", () => { keepComposerFocus = true; }, { signal });
  input.addEventListener("blur", () => {
    if (!keepComposerFocus || element.hidden) return;
    requestAnimationFrame(() => {
      if (signal.aborted || !keepComposerFocus || element.hidden || !document.hasFocus()) return;
      const focused = document.activeElement;
      if (element.contains(focused)) return;
      // The player can take focus when its native controls disappear.
      if (!focused || focused === document.body || focused === document.documentElement || player?.contains(focused)) {
        input.focus({ preventScroll: true });
      }
    });
  }, { signal });
  document.addEventListener("pointerdown", event => {
    if (event.target !== input) keepComposerFocus = false;
  }, { capture: true, signal });
  window.addEventListener("blur", () => { keepComposerFocus = false; }, { signal });
  closeButton.addEventListener("click", onClose, { signal });
  render();

  return {
    element,
    handleKeydown(event) {
      if (event.isComposing) return;
      if (event.key === "Tab") keepComposerFocus = false;
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      } else if (event.target === input && event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        if (!event.repeat && !send.disabled) form.requestSubmit();
      }
    },
    show() {
      element.hidden = false;
      transcript.scrollTop = transcript.scrollHeight;
      input.focus({ preventScroll: true });
    },
    hide() {
      keepComposerFocus = false;
      element.hidden = true;
    },
  };
}
