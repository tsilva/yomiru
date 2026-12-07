globalThis.yomiruEva = (() => {
  const episodeId = "tt0112159:1:1";
  const episodeCaches = {
    [episodeId]: "eva01",
    "tt8086718:1:1": "grand-blue-s01e01",
    "tt4083422:1:1": "doraemon-s01e01",
  };
  const assetOrigin = "https://assets.yomiru.tsilva.eu";
  const captionsMessage = "yomiru-evangelion-01-captions";
  const playbackMessage = "yomiru-evangelion-01-playback";
  const captionComments = new Map([["YomiruKana", "kana"], ["YomiruWritten", "written"]]);

  function isTrackPath(path) {
    return typeof path === "string" && /^\/library\/[a-f0-9]{64}\.ass$/.test(path);
  }

  async function publicResponse(url, deadline) {
    const timeout = AbortSignal.timeout(12000);
    const response = await fetch(url, { credentials: "omit", signal: deadline ? AbortSignal.any([timeout, deadline]) : timeout });
    if (!response.ok) throw new Error(`Public Yomiru request failed (${response.status}).`);
    return response;
  }

  function episodeFor(url) {
    const { hash, pathname } = new URL(url);
    const path = (hash.startsWith("#/") ? hash.slice(1) : pathname).split("?")[0];
    const parts = path.replace(/\/$/, "").split("/");
    if (parts.length !== 8 || parts[1] !== "player" || parts[5] !== "series") return null;
    try {
      const id = decodeURIComponent(parts[7]);
      return id.startsWith(`${parts[6]}:`) && Object.hasOwn(episodeCaches, id) ? id : null;
    }
    catch { return null; }
  }

  function assSeconds(value) {
    const parts = /^(\d+):([0-5]\d):([0-5]\d)\.(\d{2})$/.exec(value);
    return parts ? (Number(parts[1]) * 360000 + Number(parts[2]) * 6000 + Number(parts[3]) * 100 + Number(parts[4])) / 100 : NaN;
  }

  function parseSubtitles(ass) {
    const cues = new Map();
    for (const line of ass.split(/\r?\n/)) {
      // Separate the nine ASS event fields from dialogue, which can contain commas.
      const event = /^(Dialogue|Comment):\s*[^,]*,([^,]+),([^,]+),(Japanese|English),([^,]*),(?:[^,]*,){4}(.*)$/.exec(line);
      if (!event) continue;
      const [, type, from, to, style, name, text] = event;
      const field = type === "Dialogue" ? style : captionComments.get(name);
      if (!field) continue;
      const start = assSeconds(from), end = assSeconds(to);
      if (!(start < end)) continue;
      const key = `${from},${to}`;
      if (!cues.has(key)) cues.set(key, { start, end, Japanese: [], English: [], kana: [], written: [] });
      const plain = text.replace(/\{\\[^}]*\}/g, "").replace(/\\[Nn]/g, "\n").replace(/\\h/g, " ").trim();
      if (plain) cues.get(key)[field].push(plain);
    }
    return [...cues.values()].sort((a, b) => a.start - b.start || a.end - b.end).map(cue => ({
      start: cue.start, end: cue.end, japanese: (cue.kana.length ? cue.kana : cue.Japanese).join("\n"),
      english: cue.English.join("\n"), ...(cue.written.length && { written: cue.written.join("\n") }),
    }));
  }

  function activeCue(cues, time) {
    // The pinned track has non-overlapping lines. Use a display interval of [start, end).
    let low = 0, high = cues.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (cues[mid].start <= time) low = mid + 1;
      else high = mid;
    }
    const cue = cues[low - 1];
    return cue && time < cue.end ? cue : null;
  }

  function parseNativeDelay(text) {
    const seconds = /^([+−-]?\d+(?:[.,]\d+)?)\s*s$/i.exec(text.trim());
    if (!seconds) return null;
    const delay = Number(seconds[1].replace("−", "-").replace(",", "."));
    return Number.isFinite(delay) ? delay : null;
  }

  function isYomiruTrack(label, origin) {
    return /^🦊\s+(?:Romaji|Kana|Japanese|Furigana)$/.test(label.trim()) && /\bYomiru$/.test(origin.trim());
  }

  const kanaSurface = /^[\p{Script=Hiragana}\p{Script=Katakana}ー]+$/u;
  const kanji = /[\p{Script=Han}々〆〻]/u;
  const hiragana = text => text.normalize("NFKC").replace(/[ァ-ヶ]/gu, char =>
    String.fromCharCode(char.charCodeAt(0) - 0x60));

  function wordFurigana(written, reading, hints = []) {
    if (!reading || !kanji.test(written)) return null;
    const characters = Array.from(reading);
    const source = Array.from(written);
    const explicit = new Map(hints.filter(([start, end]) => isSpan([start, end], source.length))
      .map(([start, end, ruby]) => [start, { end, ruby }]));
    const annotated = [];
    for (let start = 0; start < source.length;) {
      const hint = explicit.get(start);
      let end = hint?.end ?? start + 1;
      if (!hint && kanji.test(source[start])) {
        while (end < source.length && kanji.test(source[end]) && !explicit.has(end)) end++;
      }
      annotated.push({ text: source.slice(start, end).join(""), ruby: hint?.ruby });
      start = end;
    }
    const ambiguous = Symbol("ambiguous reading");
    const visited = new Map();

    function align(index, offset) {
      if (index === annotated.length) return offset === characters.length ? [] : null;
      const key = `${index}:${offset}`;
      if (visited.has(key)) return visited.get(key);
      const { text, ruby } = annotated[index];
      const available = characters.slice(offset);
      let aligned = null;
      if (kanji.test(text)) {
        for (let length = 1; length <= available.length && kanaSurface.test(available[length - 1]); length++) {
          const kana = available.slice(0, length).join("");
          if (ruby && hiragana(ruby) !== hiragana(kana)) continue;
          const rest = align(index + 1, offset + length);
          if (!rest) continue;
          if (aligned || rest === ambiguous) {
            aligned = ambiguous;
            break;
          }
          aligned = [{ text, reading: kana }, ...rest];
        }
      } else {
        const remaining = available[0] ?? "";
        const consume = /^\s$/u.test(text) ? Number(/\s/u.test(remaining))
          : remaining && hiragana(text) === hiragana(remaining) ? 1 : null;
        const rest = consume === null ? null : align(index + 1, offset + consume);
        if (rest === ambiguous) aligned = rest;
        else if (rest) aligned = [{ text }, ...rest];
      }
      visited.set(key, aligned);
      return aligned;
    }

    const aligned = align(0, 0);
    return aligned === ambiguous ? null : aligned;
  }

  const categories = new Map([
    ["名詞", "Noun"], ["代名詞", "Pronoun"], ["動詞", "Verb"], ["形容詞", "Adjective"], ["形状詞", "Adjective"],
    ["連体詞", "Adnominal"], ["副詞", "Adverb"], ["助詞", "Particle"], ["助動詞", "Auxiliary"],
    ["感動詞", "Interjection"], ["接続詞", "Conjunction"], ["接頭辞", "Prefix"], ["接尾辞", "Suffix"],
  ]);
  const verbGroups = new Map([["godan", "Godan"], ["ichidan", "Ichidan"], ["irregular", "Irregular"]]);
  function lookupCategory(word) {
    const category = categories.get(word.pos?.split("/")[0]);
    const group = verbGroups.get(word.verbGroup);
    return category === "Verb" && group ? `Verb · ${group}` : category;
  }

  const compact = text => text.normalize("NFKC").replace(/\s/gu, "");
  const slice = (characters, start, end) => characters.slice(start, end).join("");
  const isSpan = (span, length) => Array.isArray(span) && span.length === 2
    && span.every(Number.isSafeInteger) && span[0] >= 0 && span[0] < span[1] && span[1] <= length;

  function furiganaParts(written, kana, spans, hints = []) {
    const source = Array.from(written), reading = Array.from(kana);
    const points = [[0, 0], ...spans.flatMap(({ japanese: [start, end], kana: [from, to] }) =>
      [[start, from], [end, to]]), [source.length, reading.length]];
    points.sort(([a, x], [b, y]) => a - b || x - y);
    const parts = points.slice(1).flatMap(([end, to], index) => {
      const [start, from] = points[index];
      if (end === start) return [];
      const text = slice(source, start, end);
      const kana = slice(reading, from, to);
      const localHints = hints.map(([a, b, ruby]) => [a - start, b - start, ruby]);
      return wordFurigana(text, kana, localHints) ?? wordFurigana(text, kana) ?? [{ text }];
    });
    const annotations = new Map();
    let offset = 0;
    for (const { text, reading } of parts) {
      const end = offset + Array.from(text).length;
      if (reading) annotations.set(offset, { end, reading });
      offset = end;
    }
    // Use the rendered reading at this occurrence, including across split buttons.
    for (const { japanese: [start, end], word } of spans) {
      let inlineReading = "";
      let annotated = false;
      for (let at = start; at < end;) {
        const ruby = annotations.get(at);
        if (ruby && ruby.end <= end) {
          inlineReading += ruby.reading;
          annotated = true;
          at = ruby.end;
        } else {
          inlineReading += source[at++];
        }
      }
      if (annotated && compact(hiragana(inlineReading)) === compact(hiragana(word.reading))) {
        word.inlineFurigana = true;
      }
    }
    return parts;
  }

  function reviewedSpans(phrase, cards) {
    const japanese = Array.from(phrase.japanese), kana = Array.from(phrase.kana), romaji = Array.from(phrase.romaji);
    return phrase.targets.flatMap(([id, hs, he, rs, re, answers, writtenSpan], index) => {
      const written = phrase.japaneseTargets?.[index] ?? writtenSpan;
      if (!isSpan(written, japanese.length) || !isSpan([hs, he], kana.length) || !isSpan([rs, re], romaji.length)
        || !answers?.[0]) return [];
      const peek = phrase.peeks?.find(([key, , a, b, c, d]) => key === id && a === hs && b === he && c === rs && d === re);
      const card = cards.get(id);
      return [{ id, japanese: written, kana: [hs, he], romaji: [rs, re], word: {
        word: slice(japanese, ...written), reading: slice(kana, hs, he), romaji: slice(romaji, rs, re),
        meanings: [answers[0]], pos: peek?.[7] ?? card?.[9], verbGroup: peek?.[8],
      } }];
    });
  }

  function clickableParts(parts, spans, script) {
    const boundaries = [...new Set(spans.flatMap(span => span[script]))].sort((a, b) => a - b);
    const result = [];
    let position = 0;
    for (const part of parts) {
      const chars = Array.from(part.text);
      const end = position + chars.length;
      const cuts = part.reading ? [end] : [...boundaries.filter(cut => position < cut && cut < end), end];
      let from = position;
      for (const cut of cuts) {
        const words = spans.filter(span => span[script][0] < cut && from < span[script][1]).map(span => span.word);
        const text = slice(chars, from - position, cut - position);
        const previous = result.at(-1);
        if (previous?.words.length === words.length && words.every((word, i) => previous.words[i] === word)) {
          previous.parts.push({ text, reading: part.reading });
        } else {
          result.push({ words, parts: [{ text, reading: part.reading }] });
        }
        from = cut;
      }
      position = end;
    }
    return result;
  }

  function playbackCues(track, readingTrack, originalTrack, phrases, cards, script) {
    const byCue = new Map();
    const kana = new Map(readingTrack.map(cue => [`${cue.start}:${cue.end}`, cue]));
    const original = new Map(originalTrack.map(cue => [`${cue.start}:${cue.end}`, cue]));
    for (const phrase of phrases) {
      if (!Number.isFinite(phrase.time) || !phrase.japanese || !phrase.kana || !phrase.romaji) continue;
      const time = Math.round(phrase.time / 10) / 100;
      const written = compact(phrase.kana);
      const timed = track.filter(cue => cue.start <= time && time < cue.end);
      // ASS flattens overlaps and can advance the beginning of a shortened cue.
      // Recover those matches only when the reviewed reading agrees with the asset.
      const sameText = timed.filter(cue => compact(kana.get(`${cue.start}:${cue.end}`)?.japanese ?? "") === written);
      const exactStart = timed.filter(cue => cue.start === time);
      const cue = sameText.length === 1 ? sameText[0] : exactStart.length === 1 ? exactStart[0] : null;
      if (!cue) continue;
      if (!byCue.has(cue)) byCue.set(cue, []);
      byCue.get(cue).push(phrase);
    }
    return track.map(cue => {
      const reviewed = byCue.get(cue);
      if (reviewed) {
        const parts = reviewed.flatMap((phrase, index) => {
          const spans = reviewedSpans(phrase, cards);
          const text = script === "romaji" ? [{ text: phrase.romaji }]
            : furiganaParts(phrase.japanese, phrase.kana, spans, phrase.readingHints);
          const groups = clickableParts(text, spans, script);
          return index ? [{ words: [], parts: [{ text: " /\n" }] }, ...groups] : groups;
        });
        return { ...cue, parts };
      }
      const plain = [{ text: cue.written ?? cue.japanese }];
      const legacy = cue.written ?? original.get(`${cue.start}:${cue.end}`)?.japanese;
      const ruby = script === "japanese" && legacy && wordFurigana(legacy, cue.japanese);
      return { ...cue, parts: [{ words: [], parts: ruby || plain }] };
    });
  }

  return { episodeId, episodeCaches, episodeFor, assetOrigin, isTrackPath, captionsMessage, playbackMessage, publicResponse,
    parseSubtitles, activeCue, parseNativeDelay, isYomiruTrack, wordFurigana, lookupCategory, playbackCues };
})();
