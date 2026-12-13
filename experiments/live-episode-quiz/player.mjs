import { activeCaption, buildQuestions, dictionaryHint, pairCaptions, parseCaptions } from "./cues.mjs";

const batchSize = 3;
const panelGap = 8;
const feedbackDuration = 2000;
const readingRetryDelay = 250;
const readingUnavailable = "Japanese readings unavailable";

function activityTerm(group) {
  if (group.studyItem) {
    const { id, word, reading, meaning } = group.studyItem;
    return { dictionaryId: id, word, reading, meaning, type: group.type };
  }
  return { word: group.lemma, dictionaryId: group.masteryIdentity?.id, reading: group.masteryReading,
    romaji: group.units.map(unit => unit.romaji).filter(Boolean).join(" "), type: group.type,
    meaning: group.dictionaryGloss,
    sense: group.glossContext ?? (group.type === "Grammar expression" ? group.type : undefined) };
}

function formationExplanation({ formation, lemma, glossContext }) {
  const { role, stem, ending } = formation;
  if (role === "stem") return `${stem} is the stem of ${lemma} used before ${ending}.`;
  const add = `Add ${ending} to the stem ${stem}`;
  if (glossContext === "negativeRequest") return `${add} to make a negative request.`;
  if (glossContext === "negativeConnective") return `${add} to link two actions with “without”.`;
  return `${add} to form ${stem}${ending}.`;
}

const make = (tag, className, text) => {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) element.textContent = text;
  return element;
};

function button(name, className, action) {
  const element = make("button", className, name);
  element.type = "button";
  element.addEventListener("click", action);
  return element;
}

function writtenWithRuby(parts, recordText) {
  const spelling = make("span", "live-quiz-written");
  for (const { text, reading } of parts) {
    const piece = make(reading ? "ruby" : "span", "live-quiz-piece");
    const base = make("span", "live-quiz-base", text);
    recordText?.(base.firstChild, text);
    piece.append(base);
    if (reading) piece.append(make("rt", null, reading));
    spelling.append(piece);
  }
  return spelling;
}

function splitConjugation(parts, { stem, ending }) {
  if (!stem || !ending || parts.map(part => part.text).join("") !== stem + ending) return;
  const left = [], right = [];
  let remaining = stem.length;
  for (const part of parts) {
    if (remaining <= 0) right.push(part);
    else if (remaining >= part.text.length) left.push(part);
    else {
      // Keep a reading that covers both sides attached to its full spelling.
      if (part.reading) return;
      left.push({ text: part.text.slice(0, remaining) });
      right.push({ text: part.text.slice(remaining) });
    }
    remaining -= part.text.length;
  }
  return [left, right];
}

function conjugatedSpelling({ units, formation }) {
  const parts = units.flatMap(unit => unit.parts);
  const spelling = make("div", "live-quiz-hint-form live-quiz-hint-spelling");
  spelling.lang = "ja";
  const segments = splitConjugation(parts, formation);
  if (!segments) spelling.append(writtenWithRuby(parts));
  else {
    for (const [index, label] of ["Stem", "Ending"].entries()) {
      const segment = make("span", "live-quiz-hint-segment");
      const caption = make("span", "live-quiz-hint-segment-label", label);
      caption.lang = "en";
      segment.append(writtenWithRuby(segments[index]), caption);
      spelling.append(segment);
    }
  }
  return spelling;
}

// Only join adjacent units inside a lookup. Keep the original readings for activity IDs.
const compactPairs = new Set(["だから", "だけど", "だけれど", "だけれども", "だが", "だし", "ても", "でも", "ので", "のに"]);

function captionUnits({ lemma, units }) {
  // A partial reading must stay under the characters it actually describes.
  if (!lemma || units.length < 2 || units.some(unit => !unit.romaji)) return units;
  let romaji = "", previous = "";
  for (const unit of units) {
    const written = unit.parts.map(part => part.text).join("");
    if (previous && !compactPairs.has(previous + written)) romaji += " ";
    romaji += unit.romaji;
    previous = written;
  }
  return [{ parts: units.flatMap(unit => unit.parts), romaji }];
}

function pronunciationStack({ parts, romaji }, recordText) {
  const written = parts.map(part => part.text).join("");
  if (!romaji && /\s/u.test(written) && !parts.some(part => part.reading)) {
    const text = document.createTextNode(written);
    recordText?.(text, written);
    return text;
  }
  const stack = make("span", "live-quiz-stack");
  if (romaji) stack.classList.add("live-quiz-stack--spoken");
  const romanized = make("span", "live-quiz-romaji", romaji);
  romanized.lang = "ja-Latn";
  stack.append(writtenWithRuby(parts, recordText), romanized);
  return stack;
}

function nextAt(rows, time, boundary = "end") {
  let low = 0, high = rows.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (rows[middle][boundary] <= time) low = middle + 1;
    else high = middle;
  }
  return low;
}

export function mountEpisodeQuiz({
  host, media, io, playback, getScrubber, mode = "off", quizToolbar, showEnglishInWatch = true, masteryScore, mountChat,
}) {
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  const root = make("section", "live-quiz");
  root.dataset.enabled = "false";
  root.setAttribute("aria-label", "Yomiru episode quiz");
  const status = make("div", "live-quiz-status");
  status.role = "status";
  const captions = make("div", "live-quiz-captions");
  const japaneseCaption = make("div", "live-quiz-japanese");
  const captionJA = make("div", "live-quiz-ja"); captionJA.lang = "ja";
  const captionEN = make("div", "live-quiz-en"); captionEN.lang = "en";
  const captionHint = make("div", "live-quiz-hint"); captionHint.role = "status";
  captionHint.id = "yomiru-live-word-lookup";
  const hintBody = make("div", "live-quiz-hint-body");
  captionHint.append(hintBody);
  const start = button("Quiz", "live-quiz-start", () => {
    if (review?.phase === "ready") void seekReview(review, review.position);
  });
  const panel = make("section", "live-quiz-panel");
  panel.setAttribute("aria-label", "Subtitle question");
  const prompt = make("p", "live-quiz-prompt", "What did they mean here?");
  prompt.tabIndex = -1;
  const replay = button("", "live-quiz-replay", () => {
    if (review?.phase === "question") void seekReview(review, review.position);
  });
  replay.setAttribute("aria-label", "Replay phrase");
  replay.title = "Replay phrase";
  const replayIcon = make("span", null, "↺");
  replayIcon.setAttribute("aria-hidden", "true");
  replay.append(replayIcon);
  japaneseCaption.append(captionJA, replay);
  captions.append(japaneseCaption, captionEN);
  const choices = make("div", "live-quiz-choices");
  const result = make("span", "live-quiz-result"); result.role = "status";
  panel.append(prompt, choices, result);
  root.append(status, panel, captions, start, captionHint);
  const controls = quizToolbar && make("div", "live-quiz-controls");
  const toolbar = controls && make("div", "live-quiz-toolbar");
  const warning = quizToolbar?.unavailableIconUrl && make("div", "live-quiz-track-warning");
  const icon = controls && make("img");
  const fox = controls && button("", "live-quiz-fox", () => showToolbar(!controlOpen()));
  const chatDrawer = controls && mountChat?.({ media, onClose: closeChat, signal: listeners.signal });
  const chatButton = chatDrawer && button("Chat", "live-quiz-chat-action", () => {
    showToolbar(false);
    chatPaused = true;
    markAssisted();
    media.pause();
    root.dataset.chatOpen = "true";
    chatButton.setAttribute("aria-expanded", "true");
    chatDrawer.show();
    refreshLayout();
  });
  const quizSwitch = controls && button("Quiz", "live-quiz-switch", () => {
    const enabled = targetMode !== "quiz";
    quizToolbar.onToggle(enabled);
    void setMode(enabled ? "quiz" : "watch");
  });
  if (controls) {
    icon.src = quizToolbar.iconUrl;
    icon.alt = "";
    fox.append(icon);
    fox.title = "Yomiru controls";
    fox.setAttribute("aria-label", fox.title);
    fox.setAttribute("aria-controls", "yomiru-quiz-toolbar");
    toolbar.id = "yomiru-quiz-toolbar";
    toolbar.setAttribute("role", "group");
    toolbar.setAttribute("aria-label", "Yomiru controls");
    quizSwitch.setAttribute("role", "switch");
    quizSwitch.setAttribute("aria-checked", String(mode === "quiz"));
    const track = make("span", "live-quiz-switch-track");
    track.setAttribute("aria-hidden", "true");
    quizSwitch.append(track);
    toolbar.append(quizSwitch);
    if (chatButton) {
      chatButton.setAttribute("aria-controls", chatDrawer.element.id);
      chatButton.setAttribute("aria-expanded", "false");
      toolbar.append(chatButton);
    }
    controls.append(fox, toolbar);
    if (warning) {
      warning.id = "yomiru-track-warning";
      warning.setAttribute("role", "tooltip");
      (chatButton ? toolbar : controls).append(warning);
    }
    if (!quizToolbar.getPlacement) root.append(controls);
    showToolbar(false);
  }
  host.append(root);
  start.hidden = panel.hidden = replay.hidden = captions.hidden = captionHint.hidden = true;

  let currentMode = "off", targetMode = mode, dataPromise, data, requestedMode = 0;
  let retryPending = false;
  let chatPaused = false;
  let index = 0, watched = [], review, nativeSeek = false, jumpingTo, frame, advanceTimer;
  let readingRetry;
  let visibleText, visibleEnglish, hintAnchor, hintMastery, resolvedMastery, selectedHint = 0;
  let scrubber, scrubberInset = 0;
  let observedControlSlot, observedControlIcon, observedNextIcon;
  const marked = new Map(), pending = new Set();
  const pendingExposures = new Map();
  const assistedQuestions = new WeakSet();
  function markAssisted() {
    if (review?.phase === "feedback") return;
    const question = review?.question ?? data?.questions?.[index];
    if (question && currentMode === "quiz" && (review?.question || media.currentTime >= question.start)) {
      assistedQuestions.add(question);
    }
  }
  let exposedCues = [], visibleCues = [], visibleQuestion;
  let writtenPieces = [], overlapControls = [];
  const referenceMode = toolbar && io.mountReferenceMode?.({
    toolbar, make, button,
    redraw() {
      clearHint();
      showJapanese(visibleText ?? "");
      refreshLayout();
    },
  });
  const visibleLookups = new Map();
  const layout = new ResizeObserver(refreshLayout);
  for (const element of [root, captions, panel, captionHint]) layout.observe(element);
  if (chatDrawer) {
    placeChatDrawer();
    document.addEventListener("fullscreenchange", placeChatDrawer, options);
  }

  function controlOpen() {
    return !toolbar.hidden || (warning && !warning.hidden);
  }

  function placeChatDrawer() {
    const fullscreen = document.fullscreenElement;
    const parent = fullscreen?.contains(host) ? fullscreen : document.body;
    const drawer = chatDrawer.element;
    if (fullscreen && parent !== fullscreen) closeChat();
    if (drawer.parentElement === parent) return;
    const focused = document.activeElement;
    parent.append(drawer);
    if (drawer.contains(focused)) focused.focus({ preventScroll: true });
  }

  function closeChat() {
    if (!chatDrawer || chatDrawer.element.hidden) return;
    const restoreFocus = chatDrawer.element.contains(document.activeElement);
    chatDrawer.hide();
    root.dataset.chatOpen = "false";
    chatButton.setAttribute("aria-expanded", "false");
    if (restoreFocus) fox.focus({ preventScroll: true });
    refreshLayout();
  }

  function showToolbar(open) {
    toolbar.hidden = !open || (!chatButton && Boolean(warning?.textContent));
    if (warning) {
      warning.hidden = !open || !warning.textContent;
      if (warning.hidden) fox.removeAttribute("aria-describedby");
      else fox.setAttribute("aria-describedby", warning.id);
    }
    fox.setAttribute("aria-expanded", String(open));
  }

  function showTrackWarning(message) {
    if (!warning || (warning.textContent ?? "") === message) return;
    warning.textContent = message;
    if (chatButton) quizSwitch.disabled = Boolean(message);
    controls.dataset.unavailable = String(Boolean(message));
    icon.src = message ? quizToolbar.unavailableIconUrl : quizToolbar.iconUrl;
    fox.title = message ? "" : "Yomiru controls";
    fox.setAttribute("aria-label", message ? "Japanese subtitles unavailable" : fox.title);
    fox.setAttribute("aria-controls", message && !chatButton ? warning.id : toolbar.id);
    showToolbar(false);
    refreshLayout();
  }

  function placeToolbar() {
    const { slot, icon, nextIcon } = quizToolbar.getPlacement() ?? {};
    if (slot !== observedControlSlot || icon !== observedControlIcon || nextIcon !== observedNextIcon) {
      for (const element of new Set([observedControlSlot, observedControlIcon, observedNextIcon])) {
        if (element) layout.unobserve(element);
      }
      for (const element of new Set([slot, icon, nextIcon])) {
        if (element) layout.observe(element);
      }
      observedControlSlot = slot;
      observedControlIcon = icon;
      observedNextIcon = nextIcon;
    }
    if (!slot) {
      if (warning?.textContent) {
        if (controls.parentElement !== root) {
          controls.style.cssText = "";
          root.append(controls);
        }
      } else if (controls.parentElement) {
        showToolbar(false);
        controls.remove();
      }
      return;
    }
    if (slot.previousElementSibling !== controls) slot.before(controls);

    const nativeStyle = getComputedStyle(slot);
    const slotRect = slot.getBoundingClientRect();
    const iconRect = icon.getBoundingClientRect();
    if (!slotRect.width || !slotRect.height || !iconRect.width || !iconRect.height) return;
    const controlRect = controls.getBoundingClientRect();
    const scaleX = controls.offsetWidth ? controlRect.width / controls.offsetWidth : 1;
    const scaleY = controls.offsetHeight ? controlRect.height / controls.offsetHeight : 1;
    const nextRect = nextIcon?.getBoundingClientRect();
    const nativePitch = nextRect?.width && nextRect.left + nextRect.width / 2 - (iconRect.left + iconRect.width / 2);
    const gap = Math.max(0, slotRect.left - controlRect.right);
    const pitch = nativePitch > 0 ? nativePitch : Math.max(slotRect.width + gap, iconRect.width * 1.5);
    Object.assign(controls.style, {
      width: `${Math.max(slotRect.width, pitch - gap) / scaleX}px`, height: `${slotRect.height / scaleY}px`,
      marginTop: nativeStyle.marginTop, marginRight: nativeStyle.marginRight,
      marginBottom: nativeStyle.marginBottom, marginLeft: nativeStyle.marginLeft,
      alignSelf: nativeStyle.alignSelf,
    });

    // Measure again after reserving space because the row can move when its width changes.
    const placed = controls.getBoundingClientRect();
    const subtitle = icon.getBoundingClientRect();
    controls.style.setProperty("--fox-x", `${(subtitle.left + subtitle.width / 2 - pitch - placed.left) / scaleX}px`);
    controls.style.setProperty("--fox-y", `${(subtitle.top + subtitle.height / 2 - placed.top) / scaleY}px`);
    controls.style.setProperty("--fox-size", `${Math.min(subtitle.width / scaleX, subtitle.height / scaleY)}px`);
  }

  function refreshLayout() {
    if (quizToolbar?.getPlacement) placeToolbar();
    if (getScrubber) {
      const current = getScrubber();
      if (scrubber !== current) {
        if (scrubber) layout.unobserve(scrubber);
        scrubber = current;
        if (scrubber) layout.observe(scrubber);
      }
      const player = root.getBoundingClientRect();
      const bar = scrubber?.getBoundingClientRect();
      if (bar?.width && bar.height && bar.top > player.top + player.height / 2 && bar.top < player.bottom) {
        const inset = Math.ceil(player.bottom - bar.top);
        if (scrubberInset !== inset) {
          scrubberInset = inset;
          root.style.setProperty("--quiz-caption-floor", `${inset + panelGap}px`);
        }
      }
    }
    placeOverlapLookups();
    placePanel();
    placeHint();
  }

  function placePanel() {
    if (panel.hidden || captions.hidden) return;
    const player = root.getBoundingClientRect();
    const { top } = captions.getBoundingClientRect();
    panel.style.setProperty("--quiz-panel-offset", `${player.bottom - top + panelGap}px`);
    panel.style.setProperty("--quiz-panel-room", `${Math.max(0, top - player.top - 2 * panelGap)}px`);
  }

  function placeHint() {
    if (!hintAnchor) return;
    const player = root.getBoundingClientRect();
    const word = hintAnchor.getBoundingClientRect();
    const width = captionHint.getBoundingClientRect().width;
    const center = word.left - player.left + word.width / 2;
    const left = Math.max(panelGap, Math.min(center - width / 2, player.width - width - panelGap));
    const gap = 7;
    const above = Math.max(0, word.top - player.top - gap - panelGap);
    const below = Math.max(0, player.bottom - word.bottom - gap - panelGap);
    const placeBelow = above < hintBody.scrollHeight + 2 && below > above;
    captionHint.dataset.placement = placeBelow ? "below" : "above";
    captionHint.style.left = `${left}px`;
    captionHint.style.top = placeBelow ? `${word.bottom - player.top + gap}px` : "";
    captionHint.style.bottom = placeBelow ? "" : `${player.bottom - word.top + gap}px`;
    captionHint.style.setProperty("--quiz-hint-room", `${placeBelow ? below : above}px`);
    captionHint.style.setProperty("--quiz-hint-arrow", `${Math.max(8, Math.min(center - left, width - 8))}px`);
    hintBody.tabIndex = hintBody.scrollHeight > hintBody.clientHeight ? 0 : -1;
  }

  function updateRing(ring, value) {
    const percent = value ?? 0;
    const score = `${percent}%`;
    const label = `Mastery ${score}`;
    ring.children[0].textContent = score;
    ring.style.setProperty("--quiz-word-mastery", score);
    ring.title = percent === 0 ? score : label;
    ring.setAttribute("aria-label", label);
  }

  function refreshMastery() {
    for (const [anchor, { identity, written }] of visibleLookups) {
      const value = masteryScore?.(identity);
      if (value === undefined) anchor.style.removeProperty("--quiz-word-mastery");
      else anchor.style.setProperty("--quiz-word-mastery", `${value}%`);
      anchor.setAttribute("aria-label", value === undefined ? written : `${written}, mastery ${value}%`);
    }
    if (hintMastery) {
      const identity = resolvedMastery === undefined ? visibleLookups.get(hintAnchor)?.identity : resolvedMastery;
      updateRing(hintMastery, masteryScore?.(identity));
    }
  }

  async function peekWord(anchor, group, location) {
    const { lemma, lemmaParts, type, form, formation, masteryIdentity, masteryReading } = group;
    const sameWord = hintAnchor === anchor;
    clearHint();
    if (sameWord) return;
    markAssisted();
    if (!review && !media.paused) media.pause();
    hintAnchor = anchor;
    anchor.setAttribute("aria-expanded", "true");
    const request = selectedHint;
    const header = make("div", "live-quiz-hint-header");
    const properName = type === "Proper name";
    const verb = type === "Verb" || type?.endsWith(" verb");
    const conjugation = form === "Plain past" ? "Plain past (た-form)" : form === "Dictionary form" ? "Plain non-past" : form;
    const label = formation?.role === "stem" ? `${type} · Verb stem`
      : formation?.role === "ending" ? `Verb ending · ${formation.form}`
        : verb && conjugation ? `${type} · ${conjugation}` : formation?.form ?? type;
    const grammar = make("span", null, label);
    header.append(grammar);
    const mastery = properName ? null : make("span", "live-quiz-hint-mastery");
    if (mastery) {
      const score = make("span");
      mastery.setAttribute("role", "img");
      score.setAttribute("aria-hidden", "true");
      mastery.append(score);
      hintMastery = mastery;
      updateRing(mastery, masteryScore?.(masteryIdentity));
      header.append(mastery);
    }
    const meaning = make("strong", "live-quiz-hint-meaning", "…");
    meaning.lang = "en";
    const dictionary = verb && make("div", "live-quiz-hint-dictionary");
    const dictionaryMeanings = verb && make("span", "live-quiz-hint-definitions");
    captionHint.classList.toggle("live-quiz-hint--verb", verb || Boolean(formation));
    let details = [meaning];
    if (formation?.role === "whole") {
      const conjugated = make("div", "live-quiz-hint-conjugation");
      conjugated.append(conjugatedSpelling(group), meaning);
      details = [conjugated];
    } else if (formation) {
      details.unshift(make("span", "live-quiz-hint-formation", formationExplanation(group)));
    }
    if (properName) {
      hintBody.replaceChildren(header);
    } else if (verb) {
      const spelling = writtenWithRuby(lemmaParts ?? [{ text: lemma }]);
      spelling.classList.add("live-quiz-hint-spelling");
      spelling.lang = "ja";
      dictionaryMeanings.lang = "en";
      dictionary.append(make("span", "live-quiz-hint-label", "Dictionary form"), spelling, dictionaryMeanings);
      hintBody.replaceChildren(header, dictionary, ...details);
    } else hintBody.replaceChildren(header, ...details);
    captionHint.hidden = false;
    hintBody.scrollTop = 0;
    const tracked = !referenceMode?.enabled && io.recordActivity && activityTerm(group);
    placeHint();
    if (properName) {
      if (tracked) io.recordActivity("peek", [tracked]);
      return;
    }
    if (group.reviewedGloss) {
      meaning.textContent = group.reviewedGloss;
      return;
    }
    const query = dictionaryHint(group, location);
    let glosses, formGloss, componentGlosses, masteryValue, selectedReading, selectedId;
    try { ({ glosses, formGloss, componentGlosses, lookupReading: selectedReading, dictionaryId: selectedId,
      mastery: masteryValue } = await io.hint(query)); }
    catch { /* Leave a clear result when the dictionary is unavailable. */ }
    const definitions = glosses?.slice(0, 2).join(" · ");
    const activityMeaning = group.studyItem?.meaning || definitions || formGloss || componentGlosses?.map(item => item.gloss).join(" · ");
    if (tracked) {
      const term = !group.studyItem && selectedReading && selectedReading !== (query.reading ?? masteryReading)
        ? { ...tracked, reading: selectedReading, dictionaryId: selectedId, romaji: undefined, meaning: undefined }
        : tracked;
      io.recordActivity("peek", [term]);
      if (activityMeaning) io.recordActivity("meaning", [term], 1, activityMeaning);
    }
    if (request !== selectedHint) return;
    if (!group.studyItem && selectedReading && selectedReading !== (query.reading ?? masteryReading)) {
      const resolved = make("span", "live-quiz-hint-reading", selectedReading);
      resolved.lang = "ja";
      header.append(resolved);
      resolvedMastery = selectedId ? {
        id: selectedId, key: lemma.normalize("NFKC") + "\n" + selectedReading, meanings: glosses ?? [],
      } : null;
      if (mastery && masteryScore) updateRing(mastery, masteryScore(resolvedMastery));
    }
    if (!masteryScore && Number.isFinite(masteryValue) && masteryValue >= 0 && masteryValue <= 100) {
      updateRing(mastery, Math.round(masteryValue));
    }
    if (verb && glosses?.length) {
      dictionaryMeanings.textContent = glosses.slice(0, 3).join(", ");
      meaning.hidden = !formGloss;
    }
    meaning.textContent = formGloss || definitions || (componentGlosses?.length ? "" : "Meaning unavailable");
    if (componentGlosses?.length) meaning.lang = "";
    for (const component of componentGlosses ?? []) {
      const row = make("span", "live-quiz-hint-component");
      const label = make("span", null, component.written);
      label.lang = "ja";
      const gloss = make("span", null, ` · ${component.gloss}`);
      gloss.lang = "en";
      row.append(label, gloss);
      meaning.append(row);
    }
    placeHint();
  }

  function fetchData() {
    dataPromise ??= io.tracks().then(({ japanese: jp, english: en }) => {
      const ja = typeof jp === "string" ? parseCaptions(jp) : jp;
      const english = typeof en === "string" ? parseCaptions(en) : en;
      if (!ja.length || !english.length) throw new Error("Japanese and English captions are needed for Yomiru");
      const paired = pairCaptions(ja, english);
      const questions = buildQuestions(paired);
      return { ja, english, questions, paired: paired.length };
    }).catch(error => { dataPromise = undefined; throw error; });
    return dataPromise;
  }

  function decorate(texts, canRetry = true) {
    const missing = [...new Set(texts)].filter(text => text && text.length <= 512
      && !marked.has(text) && !pending.has(text)).slice(0, 3);
    if (!missing.length) return;
    for (const text of missing) pending.add(text);
    void io.analyze(missing).then(parts => {
      if (listeners.signal.aborted) return;
      for (const [i, text] of missing.entries()) {
        if (parts[i]) marked.set(text, parts[i]);
        const appearances = pendingExposures.get(text);
        if (appearances && parts[i]) saveExposures(parts[i], appearances);
        pendingExposures.delete(text);
      }
      if (missing.includes(visibleText)) {
        if (marked.has(visibleText) && status.textContent === readingUnavailable) status.textContent = "";
        if (referenceMode?.enabled && hintAnchor) clearHint();
        showJapanese(visibleText);
      }
    }).catch(() => {
      for (const text of missing) if (!canRetry || text !== visibleText) pendingExposures.delete(text);
      if (listeners.signal.aborted || currentMode === "off" || !missing.includes(visibleText)) return;
      if (!canRetry) { status.textContent = readingUnavailable; return; }
      const text = visibleText;
      clearTimeout(readingRetry);
      readingRetry = setTimeout(() => {
        if (currentMode !== "off" && visibleText === text) decorate([text], false);
      }, readingRetryDelay);
    }).finally(() => { for (const text of missing) pending.delete(text); });
  }

  function activityTerms({ parts, phrases = [] }) {
    return [...parts, ...phrases.map(phrase => phrase.lookup)].filter(group => group.lemma).map(activityTerm);
  }

  function saveExposures(parsed, appearances = 1) {
    const terms = activityTerms(parsed);
    if (terms.length) io.recordActivity("exposure", terms, appearances);
  }

  function trackExposures(cues) {
    if (cues.length === exposedCues.length && cues.every((cue, index) => cue === exposedCues[index])) return;
    const missing = new Set();
    for (const cue of cues) {
      if (exposedCues.includes(cue)) continue;
      const parsed = marked.get(cue.text);
      if (parsed) saveExposures(parsed);
      else if (cue.text.length <= 512) {
        pendingExposures.set(cue.text, (pendingExposures.get(cue.text) ?? 0) + 1);
        if (!pending.has(cue.text)) missing.add(cue.text);
      }
    }
    exposedCues = cues;
    const texts = [...missing];
    for (let i = 0; i < texts.length; i += batchSize) decorate(texts.slice(i, i + batchSize));
  }

  function placeOverlapLookups() {
    if (!overlapControls.length || !captionJA.offsetWidth || !captionJA.offsetHeight) return;
    const caption = captionJA.getBoundingClientRect();
    const scaleX = caption.width / captionJA.offsetWidth;
    const scaleY = caption.height / captionJA.offsetHeight;
    const range = document.createRange();
    for (const { start, end, control, above } of overlapControls) {
      const lines = [];
      for (const piece of writtenPieces) {
        if (piece.end <= start || piece.start >= end) continue;
        range.setStart(piece.node, Math.max(0, start - piece.start));
        range.setEnd(piece.node, Math.min(end, piece.end) - piece.start);
        for (const rect of range.getClientRects()) {
          if (!rect.width || !rect.height) continue;
          const edge = above ? rect.top : rect.bottom;
          const line = lines.find(line => Math.abs(line.edge - edge) < 3);
          if (line) {
            line.left = Math.min(line.left, rect.left);
            line.right = Math.max(line.right, rect.right);
          } else lines.push({ left: rect.left, right: rect.right, edge });
        }
      }
      const first = lines[0];
      control.style.left = first ? `${(first.left - caption.left) / scaleX}px` : "";
      control.style.top = first ? `${(first.edge - caption.top) / scaleY}px` : "";
      control.style.width = first ? `${(first.right - first.left) / scaleX}px` : "";
      control.replaceChildren(...lines.slice(1).map(line => {
        const segment = make("span", "live-quiz-overlap-segment");
        segment.style.left = `${(line.left - first.left) / scaleX}px`;
        segment.style.top = `${(line.edge - first.edge) / scaleY}px`;
        segment.style.width = `${(line.right - line.left) / scaleX}px`;
        return segment;
      }));
    }
  }

  function showJapanese(text) {
    visibleLookups.clear();
    writtenPieces = [];
    overlapControls = [];
    captionJA.style.removeProperty("--quiz-overlap-lanes");
    captionJA.style.removeProperty("--quiz-phrase-lanes");
    const live = marked.get(text);
    const { parts, phrases = [], overlaps = [], overlines = [] } =
      (referenceMode?.display(text, live, visibleCues) ?? live) ?? {};
    captionJA.classList.toggle("live-quiz-ja--layered", Boolean(phrases.length || overlines.length));
    if (!parts) { captionJA.textContent = text; return; }
    const spelling = group => group.units.flatMap(unit => unit.parts).map(part => part.text).join("");
    const lookupButton = (group, className, phrase = false, start, previousType) => {
      const written = spelling(group);
      const label = phrase ? `Phrase: ${written}` : written;
      const location = Number.isInteger(start) ? { text, start, cues: visibleCues, previousType } : undefined;
      const lookup = button("", className, () => void peekWord(lookup, group, location));
      lookup.setAttribute("aria-expanded", "false");
      lookup.setAttribute("aria-controls", captionHint.id);
      lookup.setAttribute("aria-label", label);
      if (group.masteryIdentity && group.type !== "Proper name") {
        visibleLookups.set(lookup, { identity: group.masteryIdentity, written: label });
      }
      return lookup;
    };
    const nodes = [];
    let writtenOffset = 0;
    const recordText = overlaps.length || overlines.length ? (node, text) => {
      if (text.length) writtenPieces.push({ start: writtenOffset, end: writtenOffset + text.length, node });
      writtenOffset += text.length;
    } : undefined;
    let offset = 0, phraseIndex = 0, combo, previousType;
    for (const group of parts) {
      const phrase = phrases[phraseIndex];
      if (phrase?.start === offset) {
        combo = make("span", "live-quiz-combo");
        combo.append(lookupButton(phrase.lookup, "live-quiz-phrase", true, offset, previousType));
        nodes.push(combo);
      }
      const stacks = captionUnits(group).map(unit => pronunciationStack(unit, recordText));
      const phraseLookup = group.phraseLookup;
      if (group.lemma || phraseLookup) {
        const word = phraseLookup
          ? lookupButton(phraseLookup.lookup, "live-quiz-word", true, phraseLookup.start)
          : lookupButton(group, "live-quiz-word", false, offset, previousType);
        word.append(...stacks);
        if (combo) combo.append(word); else nodes.push(word);
      } else if (combo) combo.append(...stacks);
      else nodes.push(...stacks);
      const written = spelling(group);
      if (group.lemma || /\S/u.test(written)) previousType = group.type;
      offset += written.length;
      if (combo && phrase.end === offset) {
        combo = undefined;
        phraseIndex++;
      }
    }
    for (const [ranges, above] of [[overlaps, false], [overlines, true]]) {
      if (!ranges.length) continue;
      const laneEnds = above && phrases.length ? [text.length] : [];
      for (const { start, end, lookup, lookupStart } of ranges.toSorted((a, b) => a.start - b.start)) {
        const available = laneEnds.findIndex(previousEnd => previousEnd <= start);
        const lane = available === -1 ? laneEnds.length : available;
        laneEnds[lane] = end;
        const control = lookupButton(lookup, "live-quiz-overlap", above || lookupStart !== undefined, lookupStart ?? start);
        if (above) control.classList.add("live-quiz-overlap--upper");
        control.style.setProperty("--quiz-overlap-lane", lane);
        overlapControls.push({ start, end, control, above });
        nodes.push(control);
      }
      captionJA.style.setProperty(above ? "--quiz-phrase-lanes" : "--quiz-overlap-lanes", laneEnds.length);
    }
    captionJA.replaceChildren(...nodes);
    placeOverlapLookups();
    refreshMastery();
  }

  function renderCaptions() {
    if (currentMode === "off" || !data) { captions.hidden = true; return; }
    const time = media.currentTime;
    const active = !review?.question || review.phase === "listening" ? activeCaption(data.ja, time) : [];
    const ja = review?.question?.japanese ?? active.map(cue => cue.text).join("\n");
    const en = showEnglishInWatch && currentMode === "watch"
      ? activeCaption(data.english, time).map(cue => cue.text).join("\n")
      : "";
    const question = review?.question;
    const changedCue = question !== visibleQuestion || (!question
      && (visibleCues.length !== active.length || active.some((cue, i) => visibleCues[i] !== cue)));
    if (ja !== visibleText || changedCue) {
      visibleQuestion = question;
      visibleCues = question
        ? data.ja.filter(cue => cue.start >= question.start && cue.end <= question.end)
        : active;
      visibleText = ja;
      clearHint();
      showJapanese(ja);
      const next = currentMode === "watch" ? nextAt(data.ja, time, "start") : index;
      const upcoming = currentMode === "watch" ? data.ja.slice(next, next + batchSize).map(row => row.text)
        : data.questions.slice(next, next + 2).map(row => row.japanese);
      decorate([ja, ...upcoming]);
    }
    if (en !== visibleEnglish) { visibleEnglish = en; captionEN.textContent = en; }
    captions.hidden = !ja && !en;
    if (!referenceMode?.enabled && io.recordActivity && !media.seeking && !nativeSeek && document.visibilityState !== "hidden"
        && (!review || review.phase === "listening")) trackExposures(active);
  }

  function showQuestion(session, row) {
    const replayed = session.question === row;
    session.phase = "question";
    session.question = row;
    media.pause();
    clearHint();
    renderCaptions();
    if (!replayed) {
      decorate(session.rows.slice(session.position, session.position + batchSize).map(candidate => candidate.japanese));
      result.textContent = "";
      choices.replaceChildren(...row.choices.map((choice, i) => {
        const control = button("", "live-quiz-choice", () => grade(i));
        const number = make("span", "live-quiz-number", String(i + 1)); number.setAttribute("aria-hidden", "true");
        control.append(number, make("span", null, choice));
        return control;
      }));
    }
    replay.disabled = false;
    panel.hidden = replay.hidden = false;
    placePanel();
    (replayed ? replay : prompt).focus({ preventScroll: true });
  }

  function grade(selected) {
    const session = review;
    if (session?.phase !== "question") return;
    const question = session.question;
    if (quizToolbar && io.recordActivity && !referenceMode?.enabled) {
      const correct = selected === question.correct;
      const outcome = assistedQuestions.has(question) ? (correct ? "assistedCorrect" : "assistedMissed")
        : correct ? "correct" : "missed";
      const parsed = marked.get(question.japanese);
      const terms = parsed ? activityTerms(parsed) : visibleCues.flatMap(cue =>
        marked.has(cue.text) ? activityTerms(marked.get(cue.text)) : []);
      io.recordActivity(outcome, terms);
    }
    assistedQuestions.delete(question);
    clearHint();
    session.phase = "feedback";
    replay.disabled = true;
    for (const [i, control] of [...choices.children].entries()) {
      control.setAttribute("aria-disabled", "true");
      if (i === question.correct) control.dataset.result = "correct";
      else if (i === selected) control.dataset.result = "wrong";
    }
    result.textContent = selected === question.correct ? "Correct" : `Incorrect. Correct answer: ${question.choices[question.correct]}`;
    advanceTimer = setTimeout(() => {
      if (review !== session) return;
      if (quizToolbar) void finishReview();
      else void seekReview(session, session.position + 1);
    }, feedbackDuration);
  }

  async function jump(time) {
    if (!playback) {
      if (Math.abs(media.currentTime - time) > 0.001) {
        jumpingTo = time;
        media.currentTime = time;
      }
      return;
    }
    nativeSeek = true;
    try {
      await playback.seek(time);
      const deadline = performance.now() + 3500;
      while (!listeners.signal.aborted && performance.now() < deadline) {
        if (!media.seeking && Math.abs(media.currentTime - time) < 0.3) return;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      throw new Error("Netflix didn’t reach the subtitle timestamp");
    } finally { nativeSeek = false; }
  }

  async function play() {
    if (playback) await playback.play();
    else await media.play();
  }

  function clearHint() {
    selectedHint++;
    hintMastery = undefined;
    resolvedMastery = undefined;
    hintAnchor?.setAttribute("aria-expanded", "false");
    hintAnchor = undefined;
    captionHint.hidden = true;
  }

  function clearReview() {
    clearTimeout(advanceTimer);
    review = undefined;
    start.hidden = panel.hidden = replay.hidden = true;
    clearHint();
  }

  async function seekReview(session, position) {
    const row = session.rows[position];
    session.phase = "seeking";
    session.position = position;
    if (session.question !== row) session.question = undefined;
    start.hidden = panel.hidden = replay.hidden = true;
    clearHint();
    status.textContent = "";
    try {
      exposedCues = [];
      await jump(row ? row.start : session.resumeAt);
      if (review !== session || listeners.signal.aborted) return;
      if (row) {
        session.phase = "listening";
        renderCaptions();
        await play();
        return;
      }
    } catch (error) {
      if (review !== session || session.phase === "question" || listeners.signal.aborted) return;
      if (session.question) {
        showQuestion(session, row);
        status.textContent = "Could not replay the phrase. Try again.";
        return;
      }
      session.phase = "ready";
      media.pause();
      start.textContent = row ? "Quiz" : "Continue watching";
      start.hidden = false;
      renderCaptions();
      start.focus({ preventScroll: true });
      status.textContent = playback ? error.message : row ? "Could not play the phrase. Press Quiz to retry." : "Could not return to playback.";
      return;
    }

    await finishReview();
  }

  async function resumePlayback() {
    if (chatPaused || media.ended || (Number.isFinite(media.duration) && media.currentTime >= media.duration)) return;
    try { await play(); }
    catch {
      if (!listeners.signal.aborted && currentMode !== "off" && !review) status.textContent = "Use Play to resume";
    }
  }

  function finishReview() {
    clearReview();
    renderCaptions();
    return resumePlayback();
  }

  function tick() {
    if (!data || currentMode === "off" || nativeSeek) return;
    const time = media.currentTime;
    if (review?.phase === "listening" && !media.seeking) {
      const row = review.rows[review.position];
      if (time >= row.end || media.ended) showQuestion(review, row);
    }
    if (currentMode === "quiz" && !review && !media.seeking && (!media.paused || media.ended)) {
      if (quizToolbar) {
        const row = data.questions[index];
        if (row?.end <= time) {
          index++;
          review = { rows: [row], position: 0 };
          showQuestion(review, row);
          return;
        }
      } else {
        while (watched.length < batchSize && data.questions[index]?.end <= time) watched.push(data.questions[index++]);
        if (watched.length && (watched.length === batchSize || index === data.questions.length || media.ended)) {
          review = { phase: "ready", rows: watched, resumeAt: time, position: 0 };
          watched = [];
          media.pause();
          start.textContent = "Quiz";
          start.hidden = false;
          start.focus({ preventScroll: true });
        }
      }
    }
    renderCaptions();
  }

  function animation() {
    frame = undefined;
    tick();
    if (currentMode !== "off" && !media.paused) frame = requestAnimationFrame(animation);
  }

  async function setMode(next) {
    const request = ++requestedMode;
    const wasHoldingPlayback = review && review.phase !== "listening";
    targetMode = next;
    quizSwitch?.setAttribute("aria-checked", String(next === "quiz"));
    retryPending = false;
    if (next === "off") {
      currentMode = "off";
      showTrackWarning("");
      clearTimeout(readingRetry);
      clearReview();
      watched = [];
      status.textContent = "";
      root.dataset.enabled = "false";
      host.classList.remove("live-quiz-active");
      renderCaptions();
      return;
    }
    if (!data && !warning?.textContent) status.textContent = "Loading subtitles…";
    try {
      const loaded = data ?? await fetchData();
      if (request !== requestedMode || listeners.signal.aborted) return;
      data = loaded;
      currentMode = next === "quiz" && !loaded.questions.length ? "watch" : next;
      showTrackWarning("");
      status.textContent = "";
      clearReview();
      watched = [];
      root.dataset.enabled = "true";
      host.classList.add("live-quiz-active");
      index = nextAt(data.questions, media.currentTime);
      refreshLayout();
      decorate(data.questions.slice(index, index + batchSize).map(row => row.japanese));
      if (frame === undefined) animation();
      renderCaptions();
      if (quizToolbar && next === "watch" && wasHoldingPlayback && media.paused) await resumePlayback();
    } catch (error) {
      if (request === requestedMode && !listeners.signal.aborted) {
        const showWarning = warning && error.code === "japanese-track-unavailable";
        showTrackWarning(showWarning ? error.message : "");
        status.textContent = showWarning ? "" : error.message;
        if (retryPending) retryTracks();
      }
    }
  }

  media.addEventListener("play", () => {
    if (review && review.phase !== "listening") { media.pause(); return; }
    chatPaused = false;
    if (frame === undefined) animation();
  }, options);
  const retryTracks = () => {
    if (listeners.signal.aborted || targetMode === "off" || currentMode !== "off") return;
    if (dataPromise) retryPending = true;
    else void setMode(targetMode);
  };
  io.onTracksAvailable?.(retryTracks);
  media.addEventListener("loadedmetadata", retryTracks, options);
  media.addEventListener("playing", retryTracks, options);
  media.addEventListener("timeupdate", tick, options);
  media.addEventListener("ended", tick, options);
  media.addEventListener("seeking", () => {
    if (nativeSeek) return;
    exposedCues = [];
    if (jumpingTo !== undefined && Math.abs(media.currentTime - jumpingTo) < 0.1) { jumpingTo = undefined; return; }
    jumpingTo = undefined;
    if (data) index = nextAt(data.questions, media.currentTime);
    watched = [];
    clearReview();
    renderCaptions();
  }, options);
  media.addEventListener("seeked", tick, options);
  if (io.recordActivity) document.addEventListener("visibilitychange", renderCaptions, options);
  if (masteryScore) document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") refreshMastery();
  }, options);
  for (const type of ["click", "pointerdown", "dblclick"]) {
    root.addEventListener(type, event => event.stopPropagation(), options);
    controls?.addEventListener(type, event => event.stopPropagation(), options);
    chatDrawer?.element.addEventListener(type, event => event.stopPropagation(), options);
  }
  document.addEventListener("pointerdown", event => {
    if (hintAnchor && !hintAnchor.contains(event.target) && !captionHint.contains(event.target)) clearHint();
    if (toolbar && controlOpen() && !controls.contains(event.target)) showToolbar(false);
  }, { ...options, capture: true });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && hintAnchor) {
      hintAnchor.focus({ preventScroll: true });
      clearHint();
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key === "Escape" && toolbar && controlOpen()) {
      showToolbar(false);
      fox.focus({ preventScroll: true });
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (review?.phase !== "question" || !/^[1-4]$/u.test(event.key) || event.altKey || event.metaKey || event.ctrlKey) return;
    event.preventDefault();
    event.stopPropagation();
    grade(Number(event.key) - 1);
  }, { ...options, capture: true });

  if (mode !== "off") void setMode(mode);
  return {
    setMode,
    refreshLayout,
    refreshMastery,
    getStats: async () => { const { ja, english, questions, paired } = await fetchData();
      return { japanese: ja.length, english: english.length, paired, questions: questions.length }; },
    close() {
      listeners.abort();
      clearTimeout(readingRetry);
      clearReview();
      layout.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
      host.classList.remove("live-quiz-active");
      io.close();
      controls?.remove();
      chatDrawer?.element.remove();
      root.remove();
    },
  };
}
