(() => {
  const runtime = globalThis.chrome?.runtime;
  const extensionId = runtime?.id;
  if (!extensionId) return;
  const extensionVersion = runtime.getManifest().version;
  const foxUrl = runtime.getURL("icons/32.png");
  const pageListeners = new AbortController();
  const { activeCue, episodeFor, captionsMessage, playbackMessage, parseNativeDelay, isYomiruTrack,
    wordFurigana, lookupCategory } = yomiruEva;
  const nativeSubtitleMenus = '[class*="subtitles-menu-container"], [class*="subtitles-menu-compact"]';
  const nativeVariant = '[class*="variant-option"]';
  const nativeLanguage = '[class*="language-option"]';
  const nativeLabel = '[class*="variant-label"]';
  const nativeOrigin = '[class*="variant-origin"], [class*="variant-source"]';
  const displayNames = { furigana: "🦊 Furigana", romaji: "🦊 Romaji" };
  const nativeDelayReadouts = '[class*="subtitles-menu-"] [class*="stepper-"] [class*="value-"], ' +
    '[class*="delay-control-"] [class*="delay-value-"]';
  let session;

  function stop() {
    observer.disconnect();
    pageListeners.abort();
    session?.close();
    session = undefined;
  }

  function isActive() {
    if (pageListeners.signal.aborted) return false;
    if (globalThis.chrome?.runtime?.id === extensionId) return true;
    // Chrome can leave content scripts in open pages after reloading the extension.
    stop();
    return false;
  }

  async function sendMessage(message) {
    if (!isActive()) return;
    try {
      return await runtime.sendMessage(message);
    } catch (error) {
      if (!isActive()) return;
      if (error?.message?.startsWith("Extension context invalidated")) {
        stop();
        return;
      }
      throw error;
    }
  }

  function node(tag, name, text = "") {
    const element = document.createElement(tag);
    element.className = `yomiru-eva-${name}`;
    element.textContent = text;
    return element;
  }

  function button(name, text) {
    const element = node("button", name, text);
    element.type = "button";
    return element;
  }

  function labelIcon(element, text) {
    element.setAttribute("aria-label", text);
    element.title = text;
  }

  function lookupCard(word, mode) {
    const card = node("li", "word-card");
    const header = node("div", "word-card-header");
    let reading;
    if (mode === "romaji") {
      const written = word.word || word.reading || "";
      if (written) {
        const title = node("strong", "word-card-title");
        title.lang = "ja";
        const parts = wordFurigana(written, word.reading);
        for (const part of parts ?? [{ text: written }]) {
          if (part.reading) {
            const ruby = node("ruby", "word-card-ruby", part.text);
            ruby.append(node("rt", "word-card-furigana", part.reading));
            title.append(ruby);
          } else {
            title.append(document.createTextNode(part.text));
          }
        }
        header.append(title);
        if (!parts && word.reading && written !== word.reading && /\p{Script=Han}/u.test(written)) {
          reading = node("span", "word-card-reading", word.reading);
          reading.lang = "ja";
        }
      }
    } else {
      const spelling = word.romaji?.trim();
      if (spelling) {
        const title = node("strong", "word-card-title", spelling.toLowerCase());
        title.lang = "ja-Latn";
        header.append(title);
      }
    }
    const category = lookupCategory(word);
    if (category) header.append(node("small", "word-card-category", category));
    if (header.children.length) card.append(header);
    if (reading) card.append(reading);
    const meaning = node("span", "word-card-meaning", word.meanings.slice(0, 3).join(", ") || "Meaning unavailable");
    meaning.lang = "en";
    card.append(meaning);
    return card;
  }

  function restorePickerOption(option, decoration) {
    option.removeAttribute("data-yomiru-eva-excluded");
    delete option.dataset.yomiruEvaMode;
    const { name, title, aria, text, original } = decoration;
    if (!name) return;
    if (text?.data === name) text.data = original;
    if (option.title === name) option.title = title;
    if (option.getAttribute("aria-label") === name) {
      if (aria === null) option.removeAttribute("aria-label");
      else option.setAttribute("aria-label", aria);
    }
  }

  function labelPickerOption(option, decoration, name) {
    decoration.name = name;
    if (option.title !== name) {
      decoration.title = option.title;
      option.title = name;
    }
    const aria = option.getAttribute("aria-label");
    if (aria !== name) {
      decoration.aria = aria;
      option.setAttribute("aria-label", name);
    }
    const text = option.querySelector(nativeLabel)?.firstChild;
    if (text?.nodeType === Node.TEXT_NODE && text.data !== name) {
      decoration.text = text;
      decoration.original = text.data;
      text.data = name;
    }
  }

  function readPickerSelection(decorated) {
    let selection;
    let furigana;
    for (const menu of document.querySelectorAll(nativeSubtitleMenus)) {
      if (!menu.getClientRects().length) continue;
      const tracks = Array.from(menu.querySelectorAll(nativeVariant));
      const selected = tracks.find(track => track.classList.contains("selected"));
      const selectedLanguage = menu.querySelector(`${nativeLanguage}.selected`);
      const language = selectedLanguage?.dataset.lang;
      const entries = tracks.flatMap(option => {
        const origin = option.querySelector(nativeOrigin)?.textContent ?? "";
        const label = option.title || option.querySelector(nativeLabel)?.textContent || "";
        if (!isYomiruTrack(label, origin)) {
          if (decorated.has(option)) restorePickerOption(option, decorated.get(option));
          decorated.delete(option);
          return [];
        }
        const mode = label.trim().endsWith("Romaji") ? "romaji" : /(?:Kana|Furigana)$/.test(label.trim()) ? "furigana" : null;
        return [{ option, mode }];
      });
      // Stremio can show two English Romaji rows with identical text. They act as
      // a single display mode backed by the reviewed episode in the worker.
      const english = language ? /^en(?:g|[-_][a-z]+)?$/i.test(language) : entries.some(({ mode }) => mode === "furigana");
      const visible = new Map();
      if (english) {
        for (const { option, mode } of entries) {
          if (mode && (!visible.has(mode) || option === selected)) visible.set(mode, option);
        }
      }
      for (const { option, mode } of entries) {
        const name = mode && visible.get(mode) === option ? displayNames[mode] : null;
        let decoration = decorated.get(option);
        if (decoration?.name && decoration.name !== name) {
          restorePickerOption(option, decoration);
          decoration = undefined;
        }
        if (!decoration) {
          decoration = { title: option.title, aria: option.getAttribute("aria-label") };
          decorated.set(option, decoration);
        }
        option.toggleAttribute("data-yomiru-eva-excluded", !name);
        if (name) {
          labelPickerOption(option, decoration, name);
          option.dataset.yomiruEvaMode = mode;
          if (option === selected) selection = mode;
          if (mode === "furigana") furigana ??= option;
        }
      }
      if (selection === undefined && (selected || (selectedLanguage && !language) || menu.querySelector('[class*="no-variants"]'))) {
        selection = null;
      }
    }
    return { selection, furigana };
  }

  function attach(video, id) {
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    const player = video.parentElement;
    const playerView = player.closest('[class*="player-container-"]') ?? document;
    const root = node("section", "overlay");
    root.dataset.yomiruVersion = extensionVersion;
    root.setAttribute("aria-label", "Yomiru subtitles");
    const panel = node("div", "panel");
    const words = node("ul", "lookup");
    words.id = "yomiru-eva-word-meanings";
    words.setAttribute("aria-label", "Word meanings");
    words.setAttribute("aria-live", "polite");
    const japanese = node("div", "japanese");
    japanese.lang = "ja";
    const english = node("div", "english");
    english.lang = "en";
    const controls = node("div", "controls");
    const toggle = button("control");
    labelIcon(toggle, "Enable Yomiru");
    toggle.setAttribute("aria-expanded", "false");
    const fox = node("img", "fox-icon");
    fox.src = foxUrl;
    fox.alt = "";
    toggle.append(fox);
    const replay = button("control");
    labelIcon(replay, "Replay line");
    const arrow = node("span", "replay-icon", "↺");
    arrow.setAttribute("aria-hidden", "true");
    replay.append(arrow);
    const status = node("span", "status");
    status.setAttribute("role", "status");
    controls.append(toggle, replay);
    panel.append(words, japanese, english);
    root.append(panel, controls, status);
    words.hidden = panel.hidden = replay.hidden = status.hidden = true;

    let displayMode = null;
    let pickerMode;
    let defaultPickerPending = true;
    let lastMode = "furigana";
    let loadId = 0;
    let cues = [];
    const decorated = new Map();
    const cueRequests = new Map();
    let current;
    let replayStart;
    let replayEnd;
    let replayFrame;
    let lookupButton;
    let delaySeconds = 0;
    let nativeControls;
    const layoutObserver = new ResizeObserver(placeOverlay);
    layoutObserver.observe(panel);
    layoutObserver.observe(words);

    function placeToolbar() {
      if (!isActive()) return;
      const bar = nativeControls?.row.getBoundingClientRect();
      const space = nativeControls?.spacer.getBoundingClientRect();
      const scrubber = nativeControls?.scrubber.getBoundingClientRect();
      const width = controls.offsetWidth;
      const fits = Boolean(bar?.height && scrubber?.height && width && space.width >= width + 8);
      root.classList.toggle("yomiru-eva-toolbar-below", fits);
      if (!fits) return;
      const half = width / 2 + 4;
      const center = Math.max(space.left + half, Math.min(space.right - half, bar.left + bar.width / 2));
      root.style.setProperty("--yomiru-eva-toolbar-left", `${center}px`);
      root.style.setProperty("--yomiru-eva-toolbar-top", `${bar.top + bar.height / 2}px`);
      root.style.setProperty("--yomiru-eva-caption-bottom", `${Math.max(0, innerHeight - scrubber.top) + 3}px`);
    }

    function placeLookup() {
      if (!lookupButton || words.hidden) return;
      const bounds = lookupButton.getBoundingClientRect();
      const edge = 8, gap = 5;
      const roomAbove = Math.max(0, bounds.top - gap - edge);
      const roomBelow = Math.max(0, innerHeight - bounds.bottom - gap - edge);
      const above = words.scrollHeight <= roomAbove || roomAbove >= roomBelow;
      words.style.setProperty("--yomiru-eva-lookup-room", `${above ? roomAbove : roomBelow}px`);
      const width = words.offsetWidth;
      const centered = bounds.left + (bounds.width - width) / 2;
      const left = Math.max(edge, Math.min(centered, innerWidth - width - edge));
      const top = above ? Math.max(edge, bounds.top - gap - words.offsetHeight) : bounds.bottom + gap;
      words.style.setProperty("--yomiru-eva-lookup-left", `${left}px`);
      words.style.setProperty("--yomiru-eva-lookup-top", `${top}px`);
    }

    function placeOverlay() {
      placeToolbar();
      placeLookup();
    }

    function findToolbarSlot() {
      if (nativeControls?.row.isConnected && nativeControls.spacer.isConnected && nativeControls.scrubber.isConnected) return;
      const bar = playerView.querySelector('[class*="control-bar-container-"]');
      const row = bar?.querySelector('[class*="control-bar-buttons-container-"]');
      const spacer = row?.querySelector(':scope > [class*="spacing-"]');
      const scrubber = bar?.querySelector('[class*="seek-bar-container-"]');
      if (!nativeControls && !(row && spacer && scrubber)) return;
      nativeControls = row && spacer && scrubber ? { row, spacer, scrubber } : undefined;
      layoutObserver.disconnect();
      layoutObserver.observe(controls);
      layoutObserver.observe(panel);
      layoutObserver.observe(words);
      if (nativeControls) {
        layoutObserver.observe(row);
        layoutObserver.observe(spacer);
        layoutObserver.observe(scrubber);
      }
      placeOverlay();
    }

    function mount() {
      if (!isActive()) return;
      const fullscreen = document.fullscreenElement;
      const videoOnly = fullscreen === video || video.webkitDisplayingFullscreen === true || document.pictureInPictureElement === video;
      const container = fullscreen && !videoOnly ? fullscreen : document.body;
      if (root.parentNode !== container) container.append(root);
      root.hidden = videoOnly;
      placeOverlay();
      // The selected native ASS can display missing glyphs while the overlay loads.
      player.classList.toggle("yomiru-eva-replacing", Boolean(displayMode && !videoOnly));
    }

    function showStatus(text = "") {
      status.textContent = text;
      status.hidden = !text;
    }

    function closeLookup(restoreFocus = false) {
      words.hidden = true;
      if (lookupButton) {
        lookupButton.setAttribute("aria-expanded", "false");
        if (restoreFocus) lookupButton.focus();
      }
      lookupButton = undefined;
    }

    function lookup(trigger, candidates) {
      if (!isActive()) return;
      if (lookupButton === trigger) {
        closeLookup();
        return;
      }
      cancelReplay();
      video.pause();
      closeLookup();
      lookupButton = trigger;
      trigger.setAttribute("aria-expanded", "true");
      words.replaceChildren(...candidates.map(word => lookupCard(word, displayMode)));
      words.hidden = false;
      placeLookup();
    }

    function render() {
      if (!isActive()) return;
      const cue = displayMode ? activeCue(cues, video.currentTime - delaySeconds) : null;
      if (cue === current) return;
      current = cue;
      closeLookup();
      panel.hidden = !cue;
      replay.disabled = !cue;
      if (!cue) return;
      japanese.replaceChildren(...cue.parts.flatMap(({ parts, words: targets }) => {
        const contents = parts.map(({ text, reading }) => {
          if (!reading) return document.createTextNode(text);
          const ruby = node("ruby", "subtitle-ruby", text);
          ruby.append(node("rt", "subtitle-furigana", reading));
          return ruby;
        });
        if (!targets.length) return contents;
        const trigger = button("term");
        trigger.append(...contents);
        trigger.setAttribute("aria-controls", words.id);
        trigger.setAttribute("aria-expanded", "false");
        trigger.addEventListener("pointerdown", event => {
          // Keep the cue in place between pressing and releasing the button.
          if (event.button === 0) video.pause();
        });
        trigger.addEventListener("click", () => lookup(trigger, targets));
        return trigger;
      }));
      english.textContent = cue.english;
    }

    function syncNativeDelay() {
      // Stremio exposes the effective timing adjustment in its subtitle menus.
      for (const readout of document.querySelectorAll(nativeDelayReadouts)) {
        if (!readout.getClientRects().length) continue;
        const delay = parseNativeDelay(readout.textContent);
        if (delay === null) continue;
        if (delay !== delaySeconds) {
          delaySeconds = delay;
          cancelReplay();
          render();
        }
        return;
      }
    }

    function syncPlayer() {
      findToolbarSlot();
      syncNativeDelay();
      const { selection, furigana } = readPickerSelection(decorated);
      for (const option of decorated.keys()) {
        if (!option.isConnected) decorated.delete(option);
      }
      const previous = pickerMode;
      if (selection !== undefined) pickerMode = selection;
      if (defaultPickerPending) {
        // The overlay can start before Stremio has rendered its subtitle picker.
        // Once the English row is available, sync the native selection for Delay.
        if (furigana && displayMode === "furigana") {
          defaultPickerPending = false;
          if (selection !== "furigana") furigana.click();
        }
      } else if (selection !== undefined && selection !== previous && previous !== undefined) {
        void setOverlayTrack(selection);
      }
    }

    function cancelReplay() {
      replayStart = undefined;
      replayEnd = undefined;
      cancelAnimationFrame(replayFrame);
    }

    function watchReplay() {
      if (replayEnd === undefined) return;
      if (video.currentTime >= replayEnd) {
        const lastFrame = replayEnd - Math.min(0.035, (replayEnd - replayStart) / 2);
        cancelReplay();
        video.pause();
        // Keep the replayed subtitle available for another lookup or replay.
        video.currentTime = lastFrame;
      } else {
        replayFrame = requestAnimationFrame(watchReplay);
      }
    }

    function replayLine() {
      if (!isActive() || !current) return;
      cancelReplay();
      closeLookup();
      const start = Math.max(0, current.start + delaySeconds);
      const end = current.end + delaySeconds;
      if (end <= start) return;
      replayStart = start;
      replayEnd = end;
      video.currentTime = start + Math.min(0.005, (end - start) / 2);
      void video.play().catch(() => {
        cancelReplay();
        showStatus("Playback could not start. Try Replay line again.");
      });
      watchReplay();
    }

    function setDisplayMode(mode) {
      displayMode = mode;
      cues = [];
      toggle.setAttribute("aria-expanded", String(Boolean(mode)));
      labelIcon(toggle, mode ? "Hide Yomiru" : "Enable Yomiru");
      replay.hidden = !mode;
      cancelReplay();
      mount();
      render();
      showStatus();
    }

    function cuesFor(type, mode) {
      const key = `${type}:${mode}`;
      if (!cueRequests.has(key)) {
        const pending = sendMessage({ type, mode, id }).then(result => {
          if (!result?.cues?.length) throw new Error(result?.error ?? "Could not load subtitles. Try again.");
          return result.cues;
        }).catch(error => {
          cueRequests.delete(key);
          throw error;
        });
        cueRequests.set(key, pending);
      }
      return cueRequests.get(key);
    }

    async function setOverlayTrack(mode) {
      if (!isActive() || mode === displayMode) return;
      const request = ++loadId;
      const isCurrent = () => !listeners.signal.aborted && request === loadId && isActive();
      setDisplayMode(mode);
      if (!mode) return;
      lastMode = mode;
      japanese.lang = mode === "romaji" ? "ja-Latn" : "ja";
      syncNativeDelay();
      showStatus("Loading subtitles…");
      const reviewed = cuesFor(playbackMessage, mode).then(cues => ({ cues }), error => ({ error }));
      try {
        const parsed = await cuesFor(captionsMessage, mode);
        if (!isCurrent()) return;
        cues = parsed;
        render();
        showStatus("Loading Practice spans…");
      } catch (error) {
        if (!isCurrent()) return;
        setDisplayMode(null);
        labelIcon(toggle, "Retry Yomiru");
        showStatus(error.message || "Could not load subtitles. Try again.");
        return;
      }
      const result = await reviewed;
      if (!isCurrent()) return;
      if (result.error) {
        showStatus("Practice lookups unavailable. Toggle Yomiru to retry.");
        return;
      }
      cues = result.cues;
      render();
      showStatus();
    }

    toggle.addEventListener("click", () => {
      defaultPickerPending = false;
      void setOverlayTrack(displayMode ? null : lastMode);
    }, options);
    document.addEventListener("click", event => {
      const target = event.target;
      if (!target.closest?.(nativeSubtitleMenus)) return;
      const variant = target.closest(nativeVariant);
      const language = target.closest(nativeLanguage);
      // Stremio may unmount the menu during a click. Capture the user's choice
      // before React processes it, including a click on the already selected row.
      if (variant || (language && !language.dataset.lang)) {
        if (variant && !variant.dataset.yomiruEvaMode) readPickerSelection(decorated);
        defaultPickerPending = false;
        void setOverlayTrack(variant?.dataset.yomiruEvaMode ?? null);
      }
    }, { ...options, capture: true });
    replay.addEventListener("click", replayLine, options);
    document.addEventListener("pointerdown", event => {
      if (lookupButton && !lookupButton.contains(event.target) && !words.contains(event.target)) closeLookup();
    }, { ...options, capture: true });
    for (const event of ["pointerdown", "mousedown", "click", "dblclick"]) {
      root.addEventListener(event, event => event.stopPropagation(), options);
    }
    root.addEventListener("keydown", event => {
      // Stremio also handles the spacebar and arrows as player shortcuts.
      event.stopPropagation();
      if (event.key === "Escape" && !words.hidden) closeLookup(true);
    }, options);
    for (const event of ["timeupdate", "seeked", "loadedmetadata"]) video.addEventListener(event, render, options);
    video.addEventListener("seeking", () => {
      if (replayStart !== undefined && Math.abs(video.currentTime - replayStart) > 0.06) cancelReplay();
    }, options);
    video.addEventListener("pause", cancelReplay, options);
    for (const event of ["enterpictureinpicture", "leavepictureinpicture", "webkitbeginfullscreen", "webkitendfullscreen"]) {
      video.addEventListener(event, mount, options);
    }
    document.addEventListener("fullscreenchange", mount, options);
    addEventListener("resize", placeOverlay, options);
    void setOverlayTrack("furigana");
    return {
      syncPlayer,
      close() {
        listeners.abort();
        layoutObserver.disconnect();
        cancelReplay();
        for (const [option, label] of decorated) restorePickerOption(option, label);
        player.classList.remove("yomiru-eva-replacing");
        root.remove();
      },
    };
  }

  function updatePlayer() {
    if (!isActive()) return;
    const route = location.hash || location.pathname;
    const id = episodeFor(location.href);
    const video = id ? document.querySelector("video") : null;
    if (session?.video === video && session.route === route) {
      session.syncPlayer();
      return;
    }
    session?.close();
    session = video ? { video, route, ...attach(video, id) } : undefined;
    session?.syncPlayer();
  }

  // Stremio replaces the video node as streams change and navigates in the same tab.
  const observer = new MutationObserver(updatePlayer);
  observer.observe(document.body, {
    childList: true, characterData: true, attributes: true, attributeFilter: ["class"], subtree: true,
  });
  addEventListener("hashchange", updatePlayer, { signal: pageListeners.signal });
  addEventListener("popstate", updatePlayer, { signal: pageListeners.signal });
  updatePlayer();
})();
