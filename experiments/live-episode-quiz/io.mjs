import { conjugationMeaning } from "../assets/conjugation-english.mjs";

const assets = new URL("../assets/", import.meta.url);
const contextualGlosses = {
  copularCause: ["because", "since"],
  additionalReason: ["because", "and besides…"],
  interrogativeCopula: ["what is it?", "what is this about?"],
  explanatoryCopula: ["adds an explanation or emphasis"],
  explanatoryQuestion: ["asks for an explanation or confirmation"],
  explanatoryConjecture: ["expresses a guess or seeks confirmation"],
  recallQuestion: ["checks something the speaker is trying to remember"],
  howToProceed: ["asks what to do or how to handle something"],
  nameWithHonorific: ["used here as a name or nickname"],
};
const honorificGlosses = new Map([
  ["ちゃん", "affectionate suffix used with names and nicknames"],
  ["さん", "polite suffix used with names and titles"],
  ["くん", "familiar suffix often used for boys or younger colleagues"],
  ["さま", "formal suffix showing a high degree of respect"],
]);
const personGloss = /^(?:fellow|guy|person|chap|somebody|someone)$/iu;
const thingGloss = /^(?:thing|object|item|something)$/iu;
const presenceForms = new Map([
  ["negative", "isn’t here / there"],
  ["past", "was here / there"],
  ["past-negative", "wasn’t here / there"],
]);

async function load(path) {
  const response = await fetch(new URL(path, assets));
  if (!response.ok) throw new Error(`Could not load the local ${path} file`);
  return response;
}

export function createGlossLookup(identify) {
  const dictionaries = new Map();
  async function findGlosses(lemma) {
    const initial = typeof lemma === "string" && lemma.length <= 512 && lemma.codePointAt(0);
    if (!initial) return [];
    const key = initial.toString(16);
    if (!dictionaries.has(key)) {
      dictionaries.set(key, fetch(new URL(`gloss/${key}.json`, assets))
        .then(value => value.ok ? value.json() : {}));
    }
    const index = await dictionaries.get(key);
    return Object.hasOwn(index, lemma) ? index[lemma] : [];
  }
  return async function hint({ lemma, reading, type, glossContext, glossForm, components, prohibitionVerb } = {}) {
    if (glossContext === "nameSuffix") {
      return { glosses: [honorificGlosses.get(lemma) ?? "title used after a name"] };
    }
    if (typeof glossContext === "string" && Object.hasOwn(contextualGlosses, glossContext)) {
      return { glosses: contextualGlosses[glossContext] };
    }
    // The usual kana spelling いる shares an unqualified index with unrelated verbs.
    const dictionaryLemma = lemma === "いる" && type === "Ichidan verb" ? "居る" : lemma;
    const identity = typeof dictionaryLemma === "string" && dictionaryLemma.length > 0 && dictionaryLemma.length <= 512
      && typeof reading === "string" && reading.length > 0 && reading.length <= 512
      && await identify?.(dictionaryLemma.normalize("NFKC"), reading);
    const glosses = identity?.glosses ?? await findGlosses(dictionaryLemma);
    if (type === "Pronoun" && glosses.some(gloss => personGloss.test(gloss)) && glosses.some(gloss => thingGloss.test(gloss))) {
      return { glosses: ["one (person or thing)"] };
    }
    if (glosses.length) {
      const presenceGloss = dictionaryLemma === "居る" ? presenceForms.get(glossForm) : undefined;
      return { glosses, ...(typeof glossForm === "string" && { formGloss: presenceGloss ?? conjugationMeaning(glosses[0], glossForm) }) };
    }
    if (typeof prohibitionVerb === "string") {
      const base = (await findGlosses(prohibitionVerb)).find(gloss => /^to [a-z]/iu.test(gloss));
      return { glosses, formGloss: base ? `must not ${base.slice(3)}` : "must not do the preceding action" };
    }
    if (!Array.isArray(components)) return { glosses };
    const componentGlosses = await Promise.all(components.slice(0, 4).map(async written => ({
      written, gloss: (await findGlosses(written))[0],
    })));
    return { glosses, componentGlosses: componentGlosses.filter(part => part.gloss) };
  };
}

export function createLocalIO() {
  let worker, sequence = 0;
  const pending = new Map();
  function fail(error) {
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
    worker?.terminate();
    worker = undefined;
  }
  return {
    async tracks() {
      const [japanese, english] = await Promise.all(["ja.srt", "en.srt"].map(path => load(path).then(value => value.text())));
      return { japanese, english };
    },
    analyze(texts) {
      if (!worker) {
        worker = new Worker(new URL("./reading-worker.mjs", import.meta.url), { type: "module" });
        worker.onmessage = ({ data: { id, parts, error } }) => {
          const item = pending.get(id);
          pending.delete(id);
          if (error) item?.reject(new Error(error));
          else item?.resolve(parts);
        };
        worker.onerror = event => fail(new Error(event.message || "Japanese readings could not start"));
      }
      return new Promise((resolve, reject) => {
        const id = ++sequence;
        pending.set(id, { resolve, reject });
        worker.postMessage({ id, texts });
      });
    },
    hint: createGlossLookup(),
    close() { fail(new Error("Episode closed")); },
  };
}
