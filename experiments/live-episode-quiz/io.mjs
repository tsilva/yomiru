import { conjugationMeaning } from "../assets/conjugation-english.mjs";
import { createSenseLookup, lookupSenses } from "./dictionary-senses.mjs";
import { shortGloss, tooltipMeanings } from "./tooltip-meanings.mjs";

const assets = new URL("../assets/", import.meta.url);
const contextualGlosses = {
  additiveParticle: ["also, too", "even"],
  topic: ["as for… (marks the topic or a contrast)"],
  subjectMarker: ["marks the subject"],
  objectMarker: ["marks the direct object or a route taken"],
  direction: ["toward, to"],
  destination: ["to, at, in (a target, place, recipient or result)"],
  passiveAgent: ["by (who performed the action in a passive sentence)"],
  timePoint: ["at, on (a point in time)"],
  location: ["at, in (a place)"],
  purpose: ["in order to"],
  method: ["by, using, with"],
  groupSize: ["marks who acts together or alone"],
  duration: ["in, within (a length of time)"],
  settingOrMeans: ["at, in (where an action happens)", "by, using"],
  possessive: ["of, ’s (links a modifier to a noun)"],
  nominalizer: ["the one that…", "the act or fact of…"],
  quotation: ["marks what someone says or thinks"],
  coordination: ["and (joins items in a list)"],
  condition: ["if, when, whenever"],
  companion: ["with, together with"],
  casualTopic: ["as for… (casual)", "speaking of…"],
  question: ["marks a question"],
  embeddedQuestion: ["whether…", "marks an embedded question"],
  choice: ["or (marks alternatives)"],
  indefinite: ["some… (makes a question word indefinite)"],
  agreement: ["right?", "invites agreement or shared understanding"],
  assertion: ["you know (draws attention to a point)"],
  strongAssertion: ["adds force to a statement or warning"],
  softAssertion: ["adds a personal, often gentle emphasis"],
  casualEmphasis: ["you know (casual emphasis)"],
  reflection: ["expresses a feeling or seeks agreement"],
  prohibitive: ["don’t…"],
  wonder: ["I wonder…"],
  openList: ["and, among others"],
  examples: ["such as, things like"],
  comparison: ["than, compared with"],
  limit: ["until, as far as"],
  only: ["only, just"],
  onlyNegative: ["nothing but, only (with a negative)"],
  focus: ["precisely, especially (adds emphasis)"],
  even: ["even"],
  extent: ["to the extent of, as much as"],
  distribution: ["each, at a time"],
  approximate: ["about, approximately"],
  mostly: ["only, nothing but"],
  contrast: ["but, although"],
  source: ["from, starting at"],
  cause: ["because, since"],
  concession: ["even though, despite"],
  simultaneous: ["while doing…"],
  role: ["as, in the role of"],
  perspective: ["for, from the standpoint of"],
  byMeans: ["by, depending on"],
  denySuggestion: ["that’s not true", "that’s not the case"],
  called: ["called, known as"],
  reportedClause: ["that… (introduces what is said or reported)"],
  quotativeExpression: ["to say that…", "to call something…"],
  confirmation: ["…right? (seeks confirmation)", "I know, right? (in reply)"],
  groupSuffix: ["and the others with this person"],
  emphaticExample: ["something like… (often conveys surprise or dismissal)"],
  evenOrExample: ["even", "something like…"],
  possibility: ["maybe, might"],
  givenThat: ["now that, since"],
  toward: ["toward, in relation to"],
  acceptableOption: ["… is fine too", "… is another option"],
  plainCopula: ["is, am, are (plain statement)"],
  politeCopula: ["is, am, are (polite statement)"],
  copularCause: ["because", "since"],
  additionalReason: ["because", "and besides…"],
  interrogativeCopula: ["what is it?", "what is this about?"],
  receivingFavor: ["someone does this for me or someone on my side"],
  requestingFavor: ["have someone do this for you"],
  givingFavor: ["do this for someone else", "expresses determination with てやる"],
  requestAction: ["please do this"],
  trialAction: ["try doing this"],
  preparation: ["do this in advance or leave it done"],
  comingAction: ["do this and come back", "develop up to now or toward the speaker"],
  goingAction: ["do this and go on", "continue or develop from here on"],
  resultingState: ["marks a state resulting from a deliberate action"],
  obligation: ["have to, must"],
  negativeRequest: ["don’t do this"],
  negativeConnective: ["without doing this"],
  negativeLink: ["links the negative verb to what follows"],
  negativeQuestion: ["isn’t that so?", "seeks agreement or reminds the listener"],
  negativeExplanation: ["it isn’t that…", "isn’t it the case that…?"],
  progressiveAspect: ["marks an ongoing action, habitual action, or resulting state"],
  completiveAspect: ["marks completion, sometimes with a sense of regret or an unintended result"],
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
// Some する entries have only noun glosses. Inflect a known equivalent of
// the leading sense without replacing the dictionary's own definitions.
const suruActions = new Map([
  ["study", "study"], ["exercise", "exercise"], ["practice", "practice"],
  ["walk", "take a walk"], ["telephone call", "call"], ["phone call", "call"],
  ["reservation", "make a reservation"], ["observation", "observe"],
  ["imagination", "imagine"], ["preparation", "prepare"], ["departure", "leave"],
  ["explanation", "explain"], ["confirmation", "confirm"], ["invitation", "invite"],
  ["participation", "participate"], ["discussion", "discuss"], ["translation", "translate"],
]);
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
  const sensesFor = createSenseLookup();
  const dictionaries = new Map();
  let senses;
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
  return async function hint({ lemma, reading, type, glossContext, glossForm, glossConstructions, conjugationLemma,
    components, prohibitionVerb, context } = {}) {
    if (glossContext === "namedGroup" && typeof lemma === "string" && lemma.endsWith("たち")) {
      return { glosses: [`${lemma.slice(0, -2)} and their group`, "we, us (if the speaker uses their own name)"] };
    }
    if (glossContext === "nameSuffix") {
      return { glosses: [honorificGlosses.get(lemma) ?? "title used after a name"] };
    }
    if (typeof conjugationLemma === "string" && typeof glossForm === "string") {
      const base = (await findGlosses(conjugationLemma)).find(gloss => /^to [a-z]/iu.test(gloss));
      const noun = !base && conjugationLemma.endsWith("する") && (await findGlosses(conjugationLemma.slice(0, -2)))[0];
      const glosses = contextualGlosses[glossContext] ?? [];
      return { glosses, formGloss: conjugationMeaning(base ?? (noun ? `to do this (${noun})` : undefined), glossForm) ?? glosses[0] };
    }
    const { sense, groups } = await lookupSenses(sensesFor, {
      lemma, reading, type, glossContext, context, prohibitionVerb, conjugationLemma,
    }) ?? {};
    const trace = sense && { senseId: sense.senseId, lookupReading: sense.reading };
    if (glossContext === "trialAction" && glossForm) {
      const formGloss = conjugationMeaning("to try doing this", glossForm);
      return { glosses: contextualGlosses.trialAction, formGloss, ...trace };
    }
    if (typeof glossContext === "string" && Object.hasOwn(contextualGlosses, glossContext)) {
      return { glosses: sense?.contextualGloss ?? contextualGlosses[glossContext], ...trace };
    }
    // The usual kana spelling いる shares an unqualified index with unrelated verbs.
    const dictionaryLemma = lemma === "いる" && type === "Ichidan verb" ? "居る" : lemma;
    const identityReading = sense?.reading ?? reading;
    const identity = typeof dictionaryLemma === "string" && dictionaryLemma.length > 0 && dictionaryLemma.length <= 512
      && typeof identityReading === "string" && identityReading.length > 0 && identityReading.length <= 512
      && await identify?.(dictionaryLemma.normalize("NFKC"), identityReading);
    let glosses = sense?.glosses ?? identity?.glosses ?? await findGlosses(dictionaryLemma);
    if (!sense && !identity && /^[ぁ-ゖァ-ヶー]+$/u.test(dictionaryLemma) && typeof type === "string"
        && !(type.endsWith(" verb") && glosses[0]?.startsWith("to "))) {
      senses ??= fetch(new URL("gloss/by-pos.json", assets)).then(r => r.ok ? r.json() : {}).catch(() => ({}));
      const entry = (await senses)[dictionaryLemma];
      if (entry && Object.hasOwn(entry, type)) glosses = entry[type];
    }
    if (type === "Pronoun" && glosses.some(gloss => personGloss.test(gloss)) && glosses.some(gloss => thingGloss.test(gloss))) {
      return { glosses: ["one (person or thing)"] };
    }
    let actionNoun;
    if (!glosses.length && type === "Suru verb" && dictionaryLemma?.endsWith("する")) {
      glosses = await findGlosses(dictionaryLemma.slice(0, -2));
      actionNoun = glosses[0];
    }
    if (typeof prohibitionVerb === "string") {
      const base = (await findGlosses(prohibitionVerb)).find(gloss => /^to [a-z]/iu.test(gloss));
      return { glosses, formGloss: base ? `must not ${base.slice(3)}` : "must not do the preceding action" };
    }
    const constructions = Array.isArray(glossConstructions) ? glossConstructions : [];
    const presenceGloss = dictionaryLemma === "居る" && !constructions.length ? presenceForms.get(glossForm) : undefined;
    const inflect = gloss => conjugationMeaning(shortGloss(gloss), glossForm, constructions);
    let formGloss = presenceGloss;
    if (!formGloss && typeof glossForm === "string") {
      for (const gloss of glosses) {
        formGloss = inflect(gloss);
        if (formGloss) break;
      }
      if (!formGloss && type === "Suru verb" && dictionaryLemma?.endsWith("する")) {
        const action = suruActions.get(glosses[0]);
        if (action) formGloss = conjugationMeaning(`to ${action}`, glossForm, constructions);
      }
      if (!formGloss) {
        formGloss = conjugationMeaning("to do this", glossForm, constructions);
        if (formGloss && actionNoun) formGloss += ` (${actionNoun})`;
      }
    }
    if (glosses.length || !Array.isArray(components)) {
      return { glosses, ...tooltipMeanings(glosses, groups, formGloss, inflect), ...trace,
        ...(sense && identity && { dictionaryId: identity.id }),
        ...(formGloss && { formGloss }) };
    }
    const componentGlosses = await Promise.all(components.slice(0, 4).map(async written => ({
      written, gloss: (await findGlosses(written))[0],
    })));
    return { glosses, ...(formGloss && { formGloss }), componentGlosses: componentGlosses.filter(part => part.gloss) };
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
