(() => {
  const runtime = globalThis.chrome?.runtime;
  const extensionId = runtime?.id;
  if (!extensionId) return;

  const listeners = new AbortController();
  const observer = new MutationObserver(schedule);
  let attached, frame;
  let quizEnabled = false;
  let mastery;
  let chatWatchId, chatHistory;
  const chatKeys = new Set();

  function protectChatKeys(event) {
    const drawer = attached?.chatDrawer;
    const inChat = drawer && !drawer.element.hidden && event.target?.nodeType && drawer.element.contains(event.target);
    const key = event.code || event.key;
    const captured = event.type === "keyup" ? chatKeys.delete(key) : chatKeys.has(key);
    if ((!inChat && !captured) || !isActive()) return;
    // Run before Netflix's capture handlers and leave native text editing enabled.
    event.stopImmediatePropagation();
    if (inChat && event.type === "keydown") {
      chatKeys.add(key);
      drawer.handleKeydown(event);
    }
  }

  function loadMastery() {
    if (!chrome.storage?.local) return;
    mastery ??= import(runtime.getURL("quiz/mastery.mjs")).then(({ createMasteryScores }) => {
      let score = createMasteryScores();
      let receivedChange = false;
      const { local, onChanged } = chrome.storage;
      function update(rows) {
        score = createMasteryScores(rows);
        attached?.quiz?.refreshMastery?.();
      }
      function changed(changes, area) {
        if (area !== "local" || !changes.yomiruMastery) return;
        receivedChange = true;
        update(changes.yomiruMastery.newValue);
      }
      onChanged.addListener(changed);
      listeners.signal.addEventListener("abort", () => onChanged.removeListener(changed), { once: true });
      void local.get("yomiruMastery").then(({ yomiruMastery }) => {
        if (!receivedChange) update(yomiruMastery);
      }).catch(wasInvalidated);
      return identity => score(identity);
    });
    return mastery;
  }

  function watchId() { return /^\/watch\/(\d{1,20})\/?$/u.exec(location.pathname)?.[1]; }
  function isCurrent(session) { return isActive() && attached === session && session.watchId === watchId(); }

  function requestChat(session, value, onDelta) {
    return new Promise((resolve, reject) => {
      if (!isCurrent(session)) return reject(new Error("Episode changed."));
      const { signal } = session.abort;
      const port = runtime.connect({ name: "yomiru-netflix-chat" });
      function finish(error, action) {
        signal.removeEventListener("abort", cancel);
        port.onDisconnect.removeListener(interrupted);
        port.disconnect();
        if (error) reject(new Error(error));
        else resolve(action);
      }
      function cancel() { finish("Episode changed."); }
      function interrupted() {
        const error = runtime.lastError?.message;
        finish(error || "The reply was interrupted. Try again.");
      }
      signal.addEventListener("abort", cancel, { once: true });
      port.onDisconnect.addListener(interrupted);
      port.onMessage.addListener(({ delta, action, error }) => {
        if (!isCurrent(session)) cancel();
        else if (error || action) finish(error, action);
        else if (typeof delta === "string") onDelta(delta);
      });
      try {
        port.postMessage({ watchId: session.watchId, value });
      } catch (error) {
        finish(error.message);
      }
    });
  }

  function detach() {
    attached?.abort.abort();
    if (attached?.quiz) attached.quiz.close();
    else attached?.io?.close();
    attached?.exportButton?.remove();
    attached = undefined;
  }

  function stop() {
    listeners.abort();
    observer.disconnect();
    if (frame !== undefined) cancelAnimationFrame(frame);
    detach();
  }

  function isActive() {
    if (listeners.signal.aborted) return false;
    if (globalThis.chrome?.runtime?.id === extensionId) return true;
    stop();
    return false;
  }

  function wasInvalidated(error) {
    if (!isActive()) return true;
    if (!error?.message?.startsWith("Extension context invalidated")) return false;
    stop();
    return true;
  }

  function subtitleControlPlacement(player) {
    const subtitles = player.querySelector('[data-uia="control-audio-subtitle"]');
    if (!subtitles) return null;
    const buttonSelector = 'button, [role="button"]';
    const controlButton = element => element.closest(buttonSelector) ?? element.querySelector(buttonSelector) ?? element;
    const controlIcon = button => button.querySelector("svg") ?? button;
    const button = controlButton(subtitles);
    const icon = controlIcon(button);
    // Netflix may wrap the button in its own tooltip or sizing container.
    const nativeControl = '[data-uia^="control-"]';
    for (let item = button; item.parentElement && item.parentElement !== player; item = item.parentElement) {
      const siblings = Array.from(item.parentElement.children);
      const peer = sibling => sibling.matches(nativeControl) ? sibling : sibling.querySelector(nativeControl);
      if (siblings.some(sibling => sibling !== item && peer(sibling))) {
        const nextControl = siblings.slice(siblings.indexOf(item) + 1).map(peer).find(Boolean);
        const nextIcon = nextControl && controlIcon(controlButton(nextControl));
        return { slot: item, icon, nextIcon };
      }
    }
    return { slot: button, icon };
  }

  async function readCapture(session, io) {
    const { japanese, rawJapanese } = await io.japaneseTrack();
    return { version: 2, source: { provider: "netflix", watchId: session.watchId }, cues: japanese, rawJapanese };
  }

  function startAutomaticCapture(session, io) {
    let running = false, retry = false, done = false;
    const send = (type, capture) => runtime.sendMessage({ channel: "yomiru-netflix-capture", type, watchId: session.watchId, capture });

    async function capture() {
      if (done || !isCurrent(session)) return;
      if (running) { retry = true; return; }
      running = true;
      try {
        const status = await send("status");
        if (!status || status.error || !isCurrent(session)) return;
        done = !status.needed;
        if (done) return;

        const data = await readCapture(session, io);
        if (!isCurrent(session)) return;
        const result = await send("save", data);
        done = result?.saved === true;
        if (result?.error) console.warn("Yomiru could not save the Japanese subtitle capture", result.error);
      } catch (error) {
        // Captions may arrive after playback starts. The availability event retries the current title.
        wasInvalidated(error);
      } finally {
        running = false;
        if (retry) { retry = false; void capture(); }
      }
    }

    io.onJapaneseAvailable(() => void capture());
    session.video.addEventListener("playing", capture, { signal: session.abort.signal });
    void capture();
  }

  function addCueExport(player, session, io) {
    const control = document.createElement("button");
    control.type = "button";
    control.className = "live-quiz-audit-export";
    control.textContent = "Export Japanese cues";
    control.addEventListener("click", async event => {
      event.stopPropagation();
      control.disabled = true;
      try {
        const capture = await readCapture(session, io);
        if (!isCurrent(session)) return;
        const url = URL.createObjectURL(new Blob([JSON.stringify(capture, null, 2) + "\n"], { type: "application/json" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = `netflix-${session.watchId}-ja-annotated.json`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        control.textContent = "Export Japanese cues";
      } catch {
        if (isCurrent(session)) control.textContent = "Export failed. Try again";
      } finally {
        control.disabled = false;
      }
    }, { signal: session.abort.signal });
    player.append(control);
    session.exportButton = control;
  }

  async function check() {
    if (!isActive()) return;
    const id = watchId();
    const player = id ? document.querySelector('[data-uia="player"]') : null;
    const video = player?.querySelector("video");
    if (attached && attached.watchId === id && attached.host === player && attached.video === video) {
      attached?.quiz?.refreshLayout();
      return;
    }
    detach();
    if (!player || !video) return;
    const session = { watchId: id, host: player, video, abort: new AbortController() };
    attached = session;
    const playerUrl = runtime.getURL("quiz/player.mjs");
    const adapterUrl = runtime.getURL("quiz/netflix-adapter.mjs");
    const [{ mountEpisodeQuiz }, { netflixTrackIO }, { createNetflixChat }, { netflixChatDrawer }, masteryScore] = await Promise.all([
      import(playerUrl),
      import(adapterUrl),
      import(runtime.getURL("quiz/netflix-chat.mjs")),
      import(runtime.getURL("quiz/netflix-chat-drawer.mjs")),
      loadMastery(),
    ]);
    if (isCurrent(session) && video.isConnected) {
      async function dictionary(type, value) {
        if (!isCurrent(session)) return [];
        try {
          const reply = await runtime.sendMessage({ channel: "yomiru-netflix-dictionary", watchId: session.watchId, type, value });
          if (!isCurrent(session)) return [];
          if (!reply || reply.error) throw new Error(reply?.error ?? "Netflix dictionary worker unavailable");
          return reply.result;
        } catch (error) {
          if (wasInvalidated(error)) return [];
          throw error;
        }
      }
      const io = netflixTrackIO(session.watchId, { analyze: texts => dictionary("analyze", texts), hint: word => dictionary("hint", word) });
      io.recordActivity = (type, terms, appearances, meaning) => {
        if (!isCurrent(session)) return;
        void runtime.sendMessage({ channel: "yomiru-netflix-activity", type, terms, appearances, meaning }).catch(wasInvalidated);
      };
      if (chatWatchId !== session.watchId) {
        chatWatchId = session.watchId;
        chatHistory = [];
      }
      const chat = createNetflixChat((value, onDelta) => requestChat(session, value, onDelta),
        io.subtitleTracks, session.abort.signal, chatHistory);
      const getScrubber = () => player.querySelector('[data-uia="timeline-bar"]') ?? player.querySelector('[data-uia="timeline"]');
      session.io = io;
      startAutomaticCapture(session, io);
      session.quiz = mountEpisodeQuiz({
        host: player, media: video, io, playback: io.playback, mode: quizEnabled ? "quiz" : "watch",
        masteryScore,
        showEnglishInWatch: false,
        mountChat(options) {
          session.chatDrawer = netflixChatDrawer({
            ...options, chat, player, avatarUrl: runtime.getURL("assets/practice-chat-fox.webp"),
            learnerAvatarUrl: runtime.getURL("assets/practice-chat-student.webp"),
            sendIconUrl: runtime.getURL("assets/send-fill.svg"),
          });
          return session.chatDrawer;
        },
        quizToolbar: {
          iconUrl: runtime.getURL("assets/fox-outline.svg"),
          unavailableIconUrl: runtime.getURL("assets/fox-sad.svg"),
          getPlacement: () => subtitleControlPlacement(player),
          onToggle(enabled) { quizEnabled = enabled; },
        },
        getScrubber,
      });
      session.quiz.refreshLayout?.();
      if (new URLSearchParams(location.search).get("yomiru-span-audit") === "1") addCueExport(player, session, io);
    }
  }

  function schedule() {
    if (!isActive() || frame !== undefined) return;
    if (!watchId() && !attached) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      void check().catch(error => {
        if (!wasInvalidated(error)) console.error("Yomiru quiz could not start", error);
      });
    });
  }

  function routeChanged() {
    if (attached && attached.watchId !== watchId()) detach();
    schedule();
  }

  observer.observe(document, { childList: true, subtree: true });
  for (const type of ["keydown", "keypress", "keyup"]) {
    addEventListener(type, protectChatKeys, { capture: true, signal: listeners.signal });
  }
  addEventListener("blur", () => chatKeys.clear(), { signal: listeners.signal });
  addEventListener("popstate", routeChanged, { signal: listeners.signal });
  globalThis.navigation?.addEventListener("currententrychange", routeChanged, { signal: listeners.signal });
  schedule();
})();
