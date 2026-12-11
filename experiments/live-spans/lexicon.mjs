export const WORD = 1;
export const COMMON = 2;
export const EXPRESSION = 4;
const FUNCTION = 8;
const ICHIDAN = 16;
const GODAN = 32;
const IKU = 64;
const SURU = 128;
const KURU = 256;
export const ADJECTIVE = 512;
export const VERBAL_NOUN = 1024;
const COUNTER = 2048;
const PREFIX = 4096;
const SUFFIX = 8192;
export const ADJECTIVAL_NOUN = 16384;
const kana = /^[\p{Script=Hiragana}ー]+$/u;

const verb = ICHIDAN | GODAN | IKU | SURU | KURU;
const content = WORD | EXPRESSION | VERBAL_NOUN | verb | ADJECTIVE;
const polite = ["ます", "ました", "ません", "ませんでした", "まして", "ましょう"];
const negative = ["ない", "なかった", "なく", "なくて", "なければ", "ず", "ぬ", "ん", "なきゃ"];
const ichidan = ["る", "て", "た", "たら", "たり", "れば", "よう", "ろ", ...polite, ...negative];
const adjective = ["く", "くて", "かった", "かったら", "ければ", "さ", ...negative.map(form => `く${form}`)];
const nominalEndings = ["に", "な", "で", "だった", "ではない", "じゃない", "じゃなかった", "なら"];
const godan = [
  ["う", "わ", "い", "え", "お", "って", "った"],
  ["く", "か", "き", "け", "こ", "いて", "いた"],
  ["ぐ", "が", "ぎ", "げ", "ご", "いで", "いだ"],
  ["す", "さ", "し", "せ", "そ", "して", "した"],
  ["つ", "た", "ち", "て", "と", "って", "った"],
  ["ぬ", "な", "に", "ね", "の", "んで", "んだ"],
  ["ぶ", "ば", "び", "べ", "ぼ", "んで", "んだ"],
  ["む", "ま", "み", "め", "も", "んで", "んだ"],
  ["る", "ら", "り", "れ", "ろ", "って", "った"],
];
const potentialEndings = new Map(godan.map(([base, , , potential]) => [potential + "る", base]));

export function godanPotentialBase(lemma, flags) {
  const ending = potentialEndings.get(lemma.slice(-2));
  if (!ending || lemma.length < 3 || (flags(lemma) & COMMON)) return undefined;
  const base = lemma.slice(0, -2) + ending;
  return flags(base) & (GODAN | IKU) ? base : undefined;
}

function endings() {
  const byLastCharacter = new Map();
  const add = (suffix, base, mask, extra = {}) => {
    const last = suffix.at(-1);
    if (!byLastCharacter.has(last)) byLastCharacter.set(last, []);
    byLastCharacter.get(last).push({ suffix, base, mask, ...extra });
  };
  const teForms = (te, past, base, mask) => {
    for (const suffix of [te, past, `${past}ら`, `${past}り`]) add(suffix, base, mask);
    for (const tail of ichidan) add(te + "い" + tail, base, mask, { auxiliary: true });
    for (const tail of ["る", "た", "ない", "なかった"]) add(te + tail, base, mask, { auxiliary: true });
    for (const tail of ["おく", "おいた", "おいて", "しまう", "しまった", "しまって",
      "も", "ください", "下さい", "おります", "おりました"]) {
      add(te + tail, base, mask, { auxiliary: true });
    }
    const contracted = te.endsWith("て") ? "ちゃ" : "じゃ";
    for (const tail of ["う", "った", "って", "わない"]) {
      add(te.slice(0, -1) + contracted + tail, base, mask, { auxiliary: true });
    }
  };
  for (const suffix of [...polite, ...negative, "れば", "よう", "ろ", "よ"]) add(suffix, "る", ICHIDAN);
  for (const prefix of ["られ", "させ", "させられ", "れ", "たく"]) {
    const tails = prefix === "たく" ? negative : ichidan;
    for (const suffix of tails) add(prefix + suffix, "る", ICHIDAN, { auxiliary: true });
  }
  add("たい", "る", ICHIDAN, { auxiliary: true });
  add("たかった", "る", ICHIDAN, { auxiliary: true });
  teForms("て", "た", "る", ICHIDAN);
  for (const [base, a, i, e, o, te, past] of godan) {
    const regular = GODAN | (base === "く" ? IKU : 0);
    for (const suffix of negative) add(a + suffix, base, regular);
    for (const suffix of polite) add(i + suffix, base, regular);
    for (const suffix of ["たい", "たかった", ...negative.map(form => `たく${form}`)]) {
      add(i + suffix, base, regular, { auxiliary: true });
    }
    for (const suffix of ["", "ば", "る", "た", "ない", "なかった"]) add(e + suffix, base, regular);
    for (const prefix of ["れ", "せ", "せられ"]) {
      for (const suffix of ichidan) add(a + prefix + suffix, base, regular, { auxiliary: true });
    }
    add(o + "う", base, regular);
    teForms(te, past, base, GODAN);
  }
  teForms("って", "った", "く", IKU);
  for (const suffix of adjective) add(suffix, "い", ADJECTIVE);
  for (const suffix of nominalEndings) add(suffix, "", ADJECTIVAL_NOUN);
  for (const suffix of [...polite, ...negative]) add("し" + suffix, "する", SURU);
  for (const suffix of ["せず", "せぬ", "すれば", "しよう", "せよ", "しろ"]) add(suffix, "する", SURU);
  teForms("して", "した", "する", SURU);
  for (const prefix of ["され", "させ", "させられ"]) {
    for (const suffix of ichidan) add(prefix + suffix, "する", SURU, { auxiliary: true });
  }
  for (const prefix of ["でき", "出来", "いたし", "致し"]) {
    const tails = prefix.endsWith("し") ? [...polite, ...negative, "て", "た"] : ichidan;
    for (const suffix of tails) add(prefix + suffix, "する", SURU, { auxiliary: true, needsVerbalNoun: true });
  }
  for (const suffix of [...polite, ...negative, "れば", "よう", "い"]) {
    add(suffix, "る", KURU, { stem: "来" });
  }
  teForms("て", "た", "る", KURU);
  for (const suffix of [...polite, "よう", "て", "た", "たら", "たり"]) add("き" + suffix, "くる", KURU);
  for (const suffix of negative) add("こ" + suffix, "くる", KURU);
  return new Map([...byLastCharacter].map(([last, rules]) => {
    const single = rules.filter(({ suffix }) => suffix.length === 1);
    const previousCharacters = new Set(rules.map(({ suffix }) => suffix.at(-2)));
    previousCharacters.delete(undefined);
    // Include one-character suffixes in each bucket and preserve precedence on ties.
    const byPrevious = new Map([...previousCharacters].map(previous => [
      previous, rules.filter(({ suffix }) => suffix.length === 1 || suffix.at(-2) === previous),
    ]));
    return [last, { single, byPrevious }];
  }));
}

const rules = endings();

function vocabularyKind(flags) {
  if (flags & EXPRESSION) return "expression";
  if (flags & content) return "word";
  return "function";
}

export function createLexicon(index) {
  if (index?.version !== 1 || !index.forms || Object.getPrototypeOf(index.forms) !== Object.prototype) {
    throw new TypeError("Expected a version 1 JMdict span index");
  }
  const forms = index.forms;
  const flagsFor = spelling => Object.hasOwn(forms, spelling) ? forms[spelling] : 0;
  function lookup(surface) {
    const spelling = surface.normalize("NFKC").replaceAll(" ", "");
    const flags = flagsFor(spelling);
    const functionLike = Boolean(flags & FUNCTION) && spelling.length <= 2 && kana.test(spelling);
    let best = flags ? {
      lemma: spelling,
      kind: functionLike ? "function" : vocabularyKind(flags),
      common: Boolean(flags & COMMON),
      frequency: flags >>> 15,
      verb: Boolean(flags & verb),
      inflected: false,
      auxiliary: false,
    } : undefined;
    if (best?.common && !functionLike && flags & (verb | ADJECTIVE)) return best;
    let bestEvidence = best?.kind === "expression" ? (best.common ? 9 : 5)
      : best?.kind === "word" ? (best.common ? 7 : 4) : 0;
    const endings = rules.get(spelling.at(-1));
    for (const rule of endings?.byPrevious.get(spelling.at(-2)) ?? endings?.single ?? []) {
      if (!spelling.endsWith(rule.suffix)) continue;
      const stem = spelling.slice(0, -rule.suffix.length);
      if (rule.stem && !stem.endsWith(rule.stem)) continue;
      if (rule.mask & (ADJECTIVE | ADJECTIVAL_NOUN) && flags & WORD) continue;
      const lemma = stem + rule.base;
      const base = flagsFor(lemma);
      const stemFlags = rule.mask === SURU ? flagsFor(stem) : 0;
      const verbalNoun = Boolean(stemFlags & VERBAL_NOUN);
      if (rule.needsVerbalNoun && !verbalNoun) continue;
      if (!(base & rule.mask) && !verbalNoun) continue;
      const readingFlags = verbalNoun ? stemFlags : base;
      const common = Boolean(readingFlags & COMMON);
      const frequency = readingFlags >>> 15;
      const evidence = (common ? 6 : 3) + Number(Boolean(base & EXPRESSION)) * 4 + frequency / 4;
      if (evidence <= bestEvidence) continue;
      best = {
        lemma, kind: vocabularyKind(verbalNoun ? WORD : base), common, frequency,
        verb: Boolean(rule.mask & verb), inflected: true, auxiliary: Boolean(rule.auxiliary),
        predicateEnding: rule.mask === ADJECTIVAL_NOUN,
        ...(flags & (WORD | EXPRESSION) ? { exactLemma: spelling } : {}),
      };
      bestEvidence = evidence;
    }
    return best;
  }
  return {
    lookup,
    isCounter: text => Boolean(flagsFor(text) & (COUNTER | SUFFIX)),
    isPrefix: text => Boolean(flagsFor(text) & PREFIX),
    isSuffix: text => Boolean(flagsFor(text) & SUFFIX),
  };
}
