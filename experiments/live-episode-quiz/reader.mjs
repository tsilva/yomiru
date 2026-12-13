import "../assets/wanakana.min.js";
import { loadAnalyzer, readingLookups } from "./morphology.mjs";
import { createQuizPeekRanker } from "./peek-recovery.mjs";
import { studyAddition } from "./study-forms.mjs";

const asset = path => new URL(`../assets/${path}`, import.meta.url);

async function response(url) {
  const reply = await fetch(url);
  if (!reply.ok) throw new Error(`Reading data unavailable (${reply.status})`);
  return reply;
}

export function createReadingWindow(wasmModule, load = response, identifyMastery) {
  let ready;
  return async function read(texts, names = []) {
    if (!Array.isArray(names) || names.length > 256 || names.some(n => typeof n !== "string" || !/^[ぁ-ゖァ-ヶー]{2,12}$/u.test(n))) {
      throw new TypeError("Invalid episode name hints");
    }
    if (!Array.isArray(texts) || texts.length < 1 || texts.length > 3
        || texts.some(text => typeof text !== "string" || text.length > 512)) {
      throw new TypeError("Expected one to three Japanese cues");
    }
    ready ??= Promise.all([
      loadAnalyzer(asset, async url => (await load(url)).arrayBuffer(), wasmModule),
      load(asset("ranker.json")).then(reply => reply.json()).then(createQuizPeekRanker),
    ]).catch(error => { ready = undefined; throw error; });
    const [analyze, rank] = await ready;
    const rows = texts.map(text => {
      const analysis = analyze(text, names);
      const protectedNames = analysis.tokens.filter(t => t.episodeName).map(t => ({
        start: t.index, end: t.end, kind: "word", lemma: t.segment, recovery: "name",
      }));
      return readingLookups(text, analysis, [...protectedNames, ...rank(text, analysis)], globalThis.wanakana.toRomaji, Boolean(identifyMastery));
    });
    if (identifyMastery) await Promise.all(rows.flatMap(({ parts, phrases = [] }) => [...parts, ...phrases.map(phrase => phrase.lookup)].map(async term => {
      if (!term.lemma) return;
      const addition = studyAddition(term);
      if (addition) {
        term.studyItem = addition;
        term.masteryIdentity = { id: addition.id, key: addition.word + "\n" + addition.reading, meanings: [addition.meaning] };
        return;
      }
      if (!term.masteryReading) return;
      const { lemma, masteryReading } = term;
      const identity = await identifyMastery(lemma.normalize("NFKC"), masteryReading);
      if (identity) {
        const { id, key, meanings, glosses } = identity;
        // For a uniquely identified kanji noun the pronunciation can
        // distinguish otherwise identical spellings in the popup.
        if (term.type === "Noun" && /\p{Script=Han}/u.test(lemma)) term.lookupReading = masteryReading;
        term.masteryIdentity = { id, key, meanings };
        if (glosses?.length) term.dictionaryGloss = glosses[0];
      }
    })));
    return rows;
  };
}
