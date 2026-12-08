import "../assets/wanakana.min.js";
import { loadAnalyzer, readingParts } from "./morphology.mjs";
import { createQuizPeekRanker } from "./peek-recovery.mjs";

const asset = path => new URL(`../assets/${path}`, import.meta.url);

async function response(url) {
  const reply = await fetch(url);
  if (!reply.ok) throw new Error(`Reading data unavailable (${reply.status})`);
  return reply;
}

export function createReadingWindow(wasmModule, load = response, identifyMastery) {
  let ready;
  return async function read(texts) {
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
      const analysis = analyze(text);
      return { parts: readingParts(
        text, analysis.tokens, rank(text, analysis), globalThis.wanakana.toRomaji, Boolean(identifyMastery), analysis.flags,
      ) };
    });
    if (identifyMastery) await Promise.all(rows.flatMap(({ parts }) => parts.map(async term => {
      if (!term.masteryReading) return;
      const { lemma, masteryReading } = term;
      const identity = await identifyMastery(lemma.normalize("NFKC"), masteryReading);
      if (identity) {
        const { id, key, meanings, glosses } = identity;
        term.masteryIdentity = { id, key, meanings };
        if (glosses?.length) term.dictionaryGloss = glosses[0];
      }
    })));
    return rows;
  };
}
