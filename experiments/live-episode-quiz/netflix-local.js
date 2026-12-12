// Loaded before netflix.js in the unpacked extension's isolated world only.
globalThis.yomiruLocalTools = (session, io, isCurrent, wasInvalidated) => {
  const { runtime } = chrome;
  async function readCapture() {
    const { japanese, rawJapanese } = await io.japaneseTrack();
    return { version: 2, source: { provider: "netflix", watchId: session.watchId }, cues: japanese, rawJapanese };
  }

  function startAutomaticCapture() {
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

        const data = await readCapture();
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

  function addCueExport() {
    const control = document.createElement("button");
    control.type = "button";
    control.className = "live-quiz-audit-export";
    control.textContent = "Export Japanese cues";
    control.addEventListener("click", async event => {
      event.stopPropagation();
      control.disabled = true;
      try {
        const capture = await readCapture();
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
    session.host.append(control);
    session.abort.signal.addEventListener("abort", () => control.remove(), { once: true });
  }

  io.mountReferenceMode = globalThis.yomiruReferenceTools?.(globalThis.yomiruReferenceRows?.[session.watchId]);
  startAutomaticCapture();
  if (new URLSearchParams(location.search).get("yomiru-span-audit") === "1") addCueExport();
};
