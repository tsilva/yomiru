import { createLocalIO } from "./io.mjs";
import { mountEpisodeQuiz } from "./player.mjs";

class PreviewClock extends EventTarget {
  duration = 2646;
  paused = true;
  seeking = false;
  #position = 0;
  #started = 0;

  get currentTime() {
    return Math.min(this.duration, this.#position + (this.paused ? 0 : (performance.now() - this.#started) / 1000));
  }

  set currentTime(value) {
    this.#position = Math.max(0, Math.min(this.duration, value));
    this.#started = performance.now();
    this.seeking = true;
    this.dispatchEvent(new Event("seeking"));
    this.seeking = false;
    this.dispatchEvent(new Event("seeked"));
  }

  async play() {
    if (!this.paused) return;
    this.#started = performance.now();
    this.paused = false;
    this.dispatchEvent(new Event("play"));
  }

  pause() {
    if (this.paused) return;
    this.#position = this.currentTime;
    this.paused = true;
    this.dispatchEvent(new Event("pause"));
  }
}

const host = document.querySelector(".screen");
const video = host.querySelector("video");
const seek = document.querySelector("input[type=range]");
const time = document.querySelector(".time");
const play = document.querySelector(".play");
const notice = document.querySelector(".preview-note");
const modes = [...document.querySelectorAll("[data-mode]")];
let media = new PreviewClock();
let mode = "quiz", fileUrl, frame;
let quiz = mountEpisodeQuiz({ host, media, io: createLocalIO(), mode });

function renderTime() {
  frame = undefined;
  const second = Math.floor(media.currentTime);
  time.textContent = `${Math.floor(second / 60)}:${String(second % 60).padStart(2, "0")}`;
  seek.value = media.currentTime;
  play.textContent = media.paused ? "▶" : "❚❚";
  play.setAttribute("aria-label", media.paused ? "Play episode" : "Pause episode");
  if (!media.paused && media instanceof PreviewClock && media.currentTime >= media.duration) media.pause();
  if (!media.paused) scheduleTime();
}

function scheduleTime() {
  if (frame === undefined) frame = requestAnimationFrame(renderTime);
}

for (const player of [media, video]) {
  for (const event of ["play", "pause", "seeked", "timeupdate"]) {
    player.addEventListener(event, () => { if (media === player) scheduleTime(); });
  }
}

for (const control of modes) control.addEventListener("click", () => {
  mode = control.dataset.mode;
  for (const other of modes) other.setAttribute("aria-pressed", String(other === control));
  void quiz.setMode(mode);
});

seek.addEventListener("input", () => { media.currentTime = Number(seek.value); });
play.addEventListener("click", () => {
  if (media.paused) void media.play().catch(() => { notice.textContent = "Playback could not start"; });
  else media.pause();
});

document.querySelector("input[type=file]").addEventListener("change", event => {
  const [file] = event.target.files;
  if (!file) return;
  media.pause();
  if (fileUrl) URL.revokeObjectURL(fileUrl);
  fileUrl = URL.createObjectURL(file);
  video.src = fileUrl;
});

video.addEventListener("loadedmetadata", () => {
  quiz.close();
  media = video;
  video.hidden = false;
  seek.max = Number.isFinite(video.duration) ? video.duration : 2646;
  notice.textContent = "Local episode video";
  quiz = mountEpisodeQuiz({ host, media, io: createLocalIO(), mode });
  scheduleTime();
});
video.addEventListener("error", () => { notice.textContent = "This video could not be opened in Brave"; });

renderTime();
