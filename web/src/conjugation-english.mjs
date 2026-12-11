import { Inflectors } from "en-inflectors";

function verbPhrase(phrase, formId) {
  const match = phrase?.match(/^([a-z]+(?:-[a-z]+)*)(?=$|[\s(])(.*)$/iu);
  if (!match) return null;
  const [, verb, rest] = match;
  const base = verb.toLowerCase();
  const kind = formId.replace(/^(plain|polite)-/u, "");
  const present = base === "be" ? "am" : base;
  const inflection = new Inflectors(base.endsWith("ic") ? `${base}k` : base);
  const gerund = () => inflection.toGerund() + rest;
  const pastParticiple = () => inflection.toPastParticiple() + rest;
  switch (kind) {
    case "negativeRequest": return `don’t ${base}${rest.replace(/\s*\([^()]*\)$/u, "")}`;
    case "negativeConnective": return `without ${inflection.toGerund()}${rest.replace(/\s*\([^()]*\)$/u, "")}`;
    case "base": return phrase;
    case "continuative": return `${phrase} (stem used to connect to another word)`;
    case "nonpast": return `${present}${rest}`;
    case "past": return `${base === "be" ? "was" : inflection.toPast()}${rest}`;
    case "negative": return `${base === "be" ? "am not" : `do not ${base}`}${rest}`;
    case "past-negative": return `${base === "be" ? "was not" : `did not ${base}`}${rest}`;
    case "ongoing": return `am ${inflection.toGerund()}${rest}`;
    case "potential": return `can ${base}${rest}`;
    case "potential-negative": return `can’t ${phrase}`;
    case "potential-past": return `could ${phrase}`;
    case "potential-past-negative": return `couldn’t ${phrase}`;
    case "volitional": return `let’s ${base}${rest}`;
    case "desire": return `want to ${base}${rest}`;
    case "conditional": return `if I ${present}${rest}`;
    case "te": return `${base}${rest} and …`;
    case "if": return `if you ${base === "be" ? "are" : base}${rest}`;
    case "if-not": return `if you ${base === "be" ? "aren’t" : "don’t " + base}${rest}`;
    case "if-or-when": return `if or when you ${base === "be" ? "are" : base}${rest}`;
    case "if-or-when-not": return `if or when you ${base === "be" ? "aren’t" : "don’t " + base}${rest}`;
    case "imperative": return `${phrase}!`;
    case "negative-te": return `not ${gerund()} (links to what follows)`;
    case "actionExamples": return `doing things like ${gerund()}`;
    case "negativeLink": return `not ${gerund()} (part of a larger construction)`;
    case "requestAction": return `please ${phrase}`;
    case "obligation": return `have to ${phrase}`;
    case "trialAction": return `try ${gerund()}`;
    case "preparation": return `${phrase} in advance`;
    case "completiveAspect": return `finish ${gerund()}`;
    case "progressiveAspect": return `be ${gerund()}`;
    case "resultingState": return `be left ${pastParticiple()}`;
    case "receivingFavor": return `${phrase} for me or someone on my side`;
    case "requestingFavor": return `have someone ${phrase} for you`;
    case "givingFavor": return `${phrase} for someone else`;
    case "comingAction": return `${phrase} and come back`;
    case "goingAction": return `${phrase} and go on`;
    case "want": return `want to ${phrase}`;
    case "ability": return `be able to ${phrase}`;
    case "continuingAbility": return `be able to keep ${gerund()}`;
    case "causative": return `make or let someone ${phrase}`;
    case "passive": return `be ${pastParticiple()}`;
    case "causativePassive": return `be made to ${phrase}`;
    default: return null;
  }
}

export function conjugationMeaning(meaning, formId, constructions = []) {
  // Keep the first dictionary alternative and its parenthesized details.
  const gloss = meaning?.trim().match(/^(?:\([^()]*\)|[^();/,])*/u)[0].trim();
  if (!/^to\s+/iu.test(gloss ?? "")) return null;
  let phrase = gloss.replace(/^to\s+/iu, "");
  for (const construction of constructions) {
    if (construction === "ambiguousVoice") {
      const finite = ["nonpast", "past", "negative", "past-negative"].includes(formId);
      const ability = finite ? verbPhrase(phrase, formId === "nonpast" ? "potential" : `potential-${formId}`)
        : verbPhrase(`be able to ${phrase}`, formId);
      const passive = verbPhrase(verbPhrase(phrase, "passive"), formId === "nonpast" ? "base" : formId);
      return ability && passive ? `${ability} or ${passive}, depending on context. It can also show respect.` : null;
    }
    phrase = verbPhrase(phrase, construction);
    if (!phrase) return null;
  }
  return verbPhrase(phrase, formId);
}
