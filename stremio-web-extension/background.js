importScripts("episode.js");

const { episodeId, episodeCaches, assetOrigin, isTrackPath, captionsMessage, playbackMessage, publicResponse,
  parseSubtitles, playbackCues } = yomiruEva;
const site = "https://yomiru.tsilva.eu";
const pending = new Map();

function once(key, load) {
  if (!pending.has(key)) {
    pending.set(key, load().catch(error => {
      pending.delete(key);
      throw error;
    }));
  }
  return pending.get(key);
}

async function library(id) {
  const { index, revision } = await once("library", async () => {
    const response = await publicResponse(`${site}/library/index.json`);
    const index = await response.json();
    const revision = response.headers.get("X-Yomiru-Publication") ?? index.revision;
    return { index, revision };
  });
  const anchor = index.vocabulary?.find(item => item.videoIds.includes(id))?.anchor;
  const english = index.tracks.filter(track => track.videoIds.includes(id) && track.lang === "eng"
    && !track.superseded && isTrackPath(track.path));
  const tracks = ["furigana", "romaji"].map(script => english.filter(track => track.script === script && track.anchor === anchor));
  if (id === episodeId && !tracks[0].length) {
    tracks[0] = english.filter(track => track.script === "kana" && track.anchor === anchor);
  }
  if (!/^[a-f0-9]{64}$/.test(revision ?? "") || !anchor || tracks.some(matches => matches.length !== 1)) {
    throw new Error("The two reviewed English tracks are unavailable.");
  }
  const [[furigana], [romaji]] = tracks;
  const original = english.find(track => track.script === "japanese" && track.anchor === anchor)
    ?? english.find(track => track.script === "japanese" && track.anchor);
  return { revision, furigana: furigana.path, romaji: romaji.path, original: original?.path };
}

function subtitles(path) {
  return once(path, async () => {
    const response = await publicResponse(`${assetOrigin}${path}`);
    const cues = parseSubtitles(await response.text());
    if (!cues.length) throw new Error("The selected subtitle track is empty.");
    return cues;
  });
}

async function localPractice(id, revision) {
  try {
    const url = chrome.runtime.getURL(`local/${episodeCaches[id]}-practice.json`);
    const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
    if (!response.ok) return null;
    const data = await response.json();
    if (data.version !== 1 || data.episode !== id || data.revision !== revision
      || !Array.isArray(data.phrases) || !data.phrases.length || !Array.isArray(data.cards)) return null;
    return { phrases: data.phrases, cards: new Map(data.cards.map(card => [card[0], card])) };
  } catch {
    return null;
  }
}

function practice(id, revision) {
  return once(`practice:${id}:${revision}`, async () => {
    const cached = await localPractice(id, revision);
    if (cached) return cached;
    const deadline = AbortSignal.timeout(45000);
    const query = new URLSearchParams({ mode: "practice-page", publication: revision, format: "typed-v1",
      titles: id, order: "phrase" });
    const phrases = [], cards = new Map(), cursors = new Set();
    // One request per public Practice page. Both subtitle modes reuse these pages.
    for (let page = 0; page < 32; page++) {
      const response = await publicResponse(`${site}/api/vocabulary-selection?${query}`, deadline);
      const publication = response.headers.get("X-Yomiru-Publication");
      if (publication && publication !== revision) break;
      const data = await response.json();
      if (!data.phrases?.length) break;
      phrases.push(...data.phrases);
      for (const card of data.cards ?? []) cards.set(card[0], card);
      if (!data.next) return { phrases, cards };
      const [rank, cursor] = data.next;
      if (rank !== 1 || !/^c[0-9]{5}$/.test(cursor) || cursors.has(cursor)) break;
      cursors.add(cursor);
      query.set("cursor", cursor);
    }
    throw new Error("The reviewed Practice subtitles are unavailable.");
  });
}

async function loadPlayback(id, mode, reviewed) {
  const edition = await library(id);
  const path = edition[mode];
  const furigana = mode === "furigana";
  if (!reviewed) {
    const track = await subtitles(path);
    return { cues: track.map(cue => ({ ...cue, parts: [{ words: [], parts: [{ text: cue.written ?? cue.japanese }] }] })) };
  }
  const [track, reading, original, { phrases, cards }] = await Promise.all([
    subtitles(path), subtitles(edition.furigana),
    furigana && edition.original ? subtitles(edition.original).catch(() => []) : [],
    practice(id, edition.revision),
  ]);
  return { cues: playbackCues(track, reading, original, phrases, cards, furigana ? "japanese" : "romaji") };
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  const fromStremio = sender.origin === undefined
    ? sender.url?.startsWith("https://web.stremio.com/")
    : sender.origin === "https://web.stremio.com";
  if (sender.frameId !== 0 || !fromStremio) return;
  const { type, mode, id } = message ?? {};
  if ((type !== captionsMessage && type !== playbackMessage) || (mode !== "furigana" && mode !== "romaji")) return;
  if (!Object.hasOwn(episodeCaches, id)) return;
  loadPlayback(id, mode, type === playbackMessage).then(reply, error => reply({ error: error.message }));
  return true;
});
