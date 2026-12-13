const root = new URL("../assets/gloss/senses/", import.meta.url);

const kana = value => String(value ?? "").normalize("NFKC")
  .replace(/[ァ-ヶ]/gu, char => String.fromCodePoint(char.codePointAt(0) - 0x60));

export function createSenseLookup(load = fetch) {
  const shards = new Map();
  return async function candidates(lemma) {
    const written = kana(lemma);
    const code = written.codePointAt(0);
    if (!code || written.length > 512) return [];
    if (!shards.has(code)) {
      shards.set(code, Promise.resolve().then(() => load(new URL(code.toString(16) + ".json", root)))
        .then(reply => reply.ok ? reply.json() : {}).catch(() => ({})));
    }
    const pending = shards.get(code);
    shards.delete(code);
    shards.set(code, pending);
    if (shards.size > 64) shards.delete(shards.keys().next().value);
    const shard = await pending;
    if (!Object.hasOwn(shard, written)) return [];
    return shard[written].map(([id, reading, pos, glosses, notes, fields, tags, dialects]) =>
      ({ id, reading, pos: pos.split(","), glosses, notes, fields, tags, dialects }));
  };
}

function matchesType(candidate, type, nounVerb) {
  const { pos } = candidate;
  if (type === "Adverb") return pos.includes("adv") || pos.includes("adv-to");
  if (type === "Particle") return pos.includes("prt");
  if (type === "Interjection") return pos.includes("int");
  if (type === "Pronoun") return pos.includes("pn");
  if (type === "I-adjective") return pos.some(tag => tag.startsWith("adj-i") || ["adj-ku", "adj-shiku"].includes(tag));
  if (type === "Na-adjective") return pos.includes("adj-na");
  if (type === "Noun") return pos.includes("n") || pos.includes("n-adv");
  if (nounVerb || type === "Suru verb") return pos.some(tag => tag.startsWith("vs"));
  if (type?.endsWith(" verb") || type === "Verb") return pos.some(tag => /^v\d|^vk$|^vs/u.test(tag));
  return true;
}

const sentenceEnd = /^[\sー～〜]*[。！？!?…」』]*(?:\s*$)/u;
const clauseBreak = /^[\sー～〜]*[、，,]/u;
function requestsAction(before, previousType) {
  return /(?:ください|なさい)[\sー～〜]*$/u.test(before) ||
    ((previousType === "Verb" || (typeof previousType === "string" && previousType.endsWith(" verb"))) && /[てで][\sー～〜]*$/u.test(before));
}

function usageScore(candidate, { before, after, previousType }, grammar) {
  // Usage conditions can differ even when the English gloss is identical.
  const note = candidate.notes.join(" ").toLowerCase();
  const address = previousType === "Proper name" && clauseBreak.test(after);
  if (/calling out to someone/u.test(note)) return address ? 8 : -8;
  if (/in mid-sentence|end of a non-final clause/u.test(note)) {
    return clauseBreak.test(after) && !address ? 5 : -8;
  }
  if (/at sentence.end|used at sentence end/u.test(note)) {
    if (!sentenceEnd.test(after) || address) return -8;
    if (/informal request/u.test(note)) return requestsAction(before, previousType) ? 8 : -3;
    if (/confirmation or agreement|request for confirmation/u.test(note)) {
      return (grammar === "agreement" || grammar === "confirmation") && !requestsAction(before, previousType) ? 7 : -1;
    }
    if (/certainty|adds force to a statement|indicates assertion/u.test(note) &&
        ["assertion", "strongAssertion", "casualEmphasis", "softAssertion"].includes(grammar)) return 8;
    return 2;
  }
  if (/after (?:a noun|the question marker|an interrogative)|with a negative/u.test(note)) return -2;
  return 0;
}

// A refrigerated-storage or food-preparation cue is independent evidence
// when a kanji spelling has separate readings for food and a living thing.
function foodReading(candidates, cue) {
  if (!/(?:冷蔵|冷凍|調理|加熱|解凍|食材)/u.test(cue) ||
      !/(?:入れ|保存|保管|冷や|調理|加熱|解凍|食べ)/u.test(cue)) return;
  if (new Set(candidates.map(candidate => candidate.reading)).size < 2) return;
  const food = candidates.filter(candidate => candidate.glosses.some(gloss =>
    /\b(?:raw food|perishables|perishable food|foodstuff)\b/iu.test(gloss)));
  if (!food.length || !candidates.some(candidate => candidate.glosses.some(gloss =>
    /\b(?:living thing|organism)\b/iu.test(gloss)))) return;
  const readings = new Set(food.map(candidate => candidate.reading));
  if (readings.size === 1) return food;
}

function equivalent(candidate, other) {
  return candidate.id.split(".")[0] === other.id.split(".")[0] &&
    candidate.reading === other.reading &&
    JSON.stringify([candidate.pos, candidate.notes, candidate.fields, candidate.tags, candidate.dialects]) ===
    JSON.stringify([other.pos, other.notes, other.fields, other.tags, other.dialects]) &&
    (candidate.glosses.every(gloss => other.glosses.includes(gloss)) ||
      other.glosses.every(gloss => candidate.glosses.includes(gloss)));
}

export async function lookupSenses(lookup, hint) {
  const { lemma, type, glossContext, context } = hint;
  if (typeof lemma !== "string" || !context || typeof context.before !== "string" ||
      typeof context.after !== "string" || typeof context.surface !== "string" ||
      context.before.length + context.after.length + context.surface.length > 512 ||
      type === "Proper name" || hint.prohibitionVerb || hint.conjugationLemma) return;
  let candidates = await lookup(lemma);
  let nounVerb = false;
  if (!candidates.length && type === "Suru verb" && lemma.endsWith("する")) {
    candidates = await lookup(lemma.slice(0, -2));
    nounVerb = true;
  }
  // A nominal token can serve adverbially. A noun tag alone is weak
  // evidence when the vocabulary also has a productive adverb sense.
  if (type === "Noun" && candidates.some(candidate => candidate.pos.includes("adv")) &&
      candidates.some(candidate => candidate.pos.includes("n") && !candidate.pos.includes("adv")) &&
      /^[\s　]*[\p{L}]/u.test(context.after) &&
      !/^[\s　]*(?:が|を|は|の|に|で|も|から|まで|と)/u.test(context.after)) return;
  candidates = candidates.filter(candidate => matchesType(candidate, type, nounVerb));
  if (!candidates.length) return;
  const typed = candidates.map(candidate => ({ ...candidate, usage: usageScore(candidate, context, glossContext) }));
  if (type === "Particle") {
    const highest = Math.max(...typed.map(candidate => candidate.usage));
    // Keep contextual particle explanations, and attach provenance only when
    // the cited dictionary notes actually identify the function.
    candidates = typed.filter(candidate => candidate.usage === highest && highest >= 5);
  } else {
    candidates = typed.filter(candidate => candidate.usage >= 0);
    const source = kana(context.sourceReading);
    const reported = kana(hint.reading);
    const observed = nounVerb ? reported.replace(/する$/u, "") : reported;
    const storage = type === "Noun" && !source
      ? foodReading(candidates, context.before + context.surface + context.after) : undefined;
    if (storage) candidates = storage;
    else if (source) candidates = candidates.filter(candidate => candidate.reading === source);
    else if (observed) {
      const match = candidates.filter(candidate => candidate.reading === observed);
      if (match.length) candidates = match;
      else return;
    }
    if (glossContext && type !== "Particle") return;
  }
  if (!candidates.length) return;
  const first = candidates[0];
  // Keep the eligible groups for display without assigning a sense ID to a guess.
  const groups = candidates.map(candidate => candidate.glosses);
  if (!candidates.every(candidate => equivalent(candidate, first))) return { groups };
  const found = candidates.reduce((earlier, choice) =>
    Number(choice.id.split(".")[1]) < Number(earlier.id.split(".")[1]) ? choice : earlier, first);
  const note = found.notes.join(" ").toLowerCase();
  const contextualGloss = type === "Particle"
    ? /calling out to someone/u.test(note) ? ["used to call out to someone"]
      : /informal request/u.test(note) ? ["please… (makes a casual request)"]
        : /in mid-sentence|end of a non-final clause/u.test(note) ? ["draws attention to what the speaker says next"]
          : undefined
    : undefined;
  const sense = { senseId: found.id, reading: found.reading + (nounVerb ? "する" : ""), glosses: found.glosses,
    ...(contextualGloss && { contextualGloss }) };
  return { sense, groups };
}

export async function resolveSense(lookup, hint) {
  return (await lookupSenses(lookup, hint))?.sense;
}
