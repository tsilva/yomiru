import { createSpanMatcher } from "../live-spans/matcher.mjs";
import { COMMON, EXPRESSION, godanPotentialBase, VERBAL_NOUN } from "../live-spans/lexicon.mjs";

const symbols = new Set(["補助記号", "記号", "空白"]);
const predicates = new Set(["動詞", "形容詞"]);
const nonStudy = new Set(["助詞", "助動詞", "補助記号", "記号", "空白"]);
const wordTypes = new Map([
  ["名詞", "Noun"], ["代名詞", "Pronoun"], ["動詞", "Verb"], ["形容詞", "I-adjective"],
  ["副詞", "Adverb"], ["連体詞", "Adnominal"], ["接続詞", "Conjunction"], ["感動詞", "Interjection"],
  ["助詞", "Particle"], ["助動詞", "Auxiliary"], ["接頭詞", "Prefix"],
]);
const han = /[\p{Script=Han}々〆〻]/u;
const writtenRuns = /[\p{Script=Han}々〆〻]+|[^\p{Script=Han}々〆〻]+/gu;
const kana = /^[\p{Script=Hiragana}\p{Script=Katakana}ー]+$/u;
const particleReadings = new Map([["は", "わ"], ["へ", "え"], ["を", "お"]]);
const katakanaPronouns = new Map([
  ["ジブン", "自分"], ["ワタシ", "私"], ["ワタクシ", "私"], ["ボク", "僕"], ["オレ", "俺"],
]);
const encoder = new TextEncoder();
const names = ["metadata.json", "dict.trie", "dict.valsidx", "dict.vals", "dict.wordsidx", "dict.words",
  "matrix.mtx", "char_def.bin", "unk.bin"];

function value(value) {
  return value && value !== "*" ? value : undefined;
}

const hiragana = text => text.replace(/[ァ-ヶ]/gu, char => String.fromCharCode(char.charCodeAt(0) - 0x60));

function segmentsFor(text, tokens) {
  const offsets = new Map([[0, 0]]);
  let bytes = 0, characters = 0;
  for (const point of text) {
    bytes += encoder.encode(point).length;
    characters += point.length;
    offsets.set(bytes, characters);
  }
  return tokens.map(({ byteStart, byteEnd, details, surface }) => {
    const [pos, tag, subtype, , conjugationType, conjugationForm] = details;
    const index = offsets.get(byteStart), end = offsets.get(byteEnd);
    if (index === undefined || end === undefined) throw new Error("Japanese token offsets do not align");
    const lemma = value(details[6]) ?? surface;
    const reading = hiragana(value(details[7]) ?? "");
    return { index, end, segment: text.slice(index, end), pos, tag, subtype, lemma, reading,
      conjugationType: value(conjugationType), conjugationForm: value(conjugationForm),
      isWordLike: !symbols.has(pos) && Boolean(surface.trim()) };
  });
}

function teConnector(token) {
  return token.pos === "助詞" && token.tag === "接続助詞" && /^[てで]$/u.test(token.segment);
}

export function refineLightVerbBoundaries(text, tokens, tokenize, flags) {
  const separateFromVerb = noun => {
    const form = flags(noun.lemma);
    return noun.pos === "名詞" && noun.tag !== "サ変接続" && (form & COMMON)
      && (noun.tag === "非自立" || !(form & VERBAL_NOUN));
  };
  const lightVerb = verb => verb?.pos === "動詞" && verb.lemma === "する";
  const result = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const previous = tokens[i - 1], ending = tokens[i + 1];
    const hasDeterminer = previous?.pos === "連体詞" && previous.end === token.index;
    if (hasDeterminer && separateFromVerb(token) && lightVerb(ending) && ending.index === token.end) {
      result.push({ ...token, separateAfter: true });
      continue;
    }
    // A determiner followed by a kana noun can hide the し of an adjacent する.
    if (hasDeterminer && token.pos === "名詞" && /^\p{Script=Hiragana}+し$/u.test(token.segment) && ending?.index === token.end
        && /^(?:て|た|たり)$/u.test(ending.segment)) {
      const boundary = token.end - 1;
      const noun = tokenize(text.slice(token.index, boundary));
      const verb = tokenize(text.slice(boundary, ending.end));
      if (noun.length === 1 && separateFromVerb(noun[0]) && verb.length === 2 && lightVerb(verb[0])
          && (teConnector(verb[1]) || verb[1].conjugationType === "特殊・タ" || verb[1].tag === "並立助詞")) {
        result.push({ ...noun[0], index: token.index, end: boundary, separateAfter: true });
        result.push(...verb.map(part => ({ ...part, index: part.index + boundary, end: part.end + boundary })));
        i++;
        continue;
      }
    }
    if (token.pos === "名詞" && token.tag === "接尾" && ending?.pos === "名詞" && ending.tag === "接尾"
        && token.end === ending.index) {
      const written = text.slice(token.index, ending.end);
      if (kana.test(written) && (flags(written) & EXPRESSION)) {
        const parts = tokenize(written);
        const [adverb, verb] = parts;
        if (adverb?.pos === "副詞" && lightVerb(verb)
            && parts.slice(2).every((part, j) => attachesToPredicate(parts[j + 1], part))) {
          result.push(...parts.map(part => ({ ...part, index: part.index + token.index, end: part.end + token.index })));
          i++;
          continue;
        }
      }
    }
    result.push(token);
  }
  return result;
}

export function attachesToPredicate(previous, token) {
  if (token.pos === "助動詞" || teConnector(token)) return true;
  if (token.pos === "助詞" && token.lemma === "ば") return previous.conjugationForm === "仮定形";
  if (token.pos !== "動詞") return false;
  if (token.tag === "接尾") return /^(?:させる|せる|れる|られる)$/u.test(token.lemma);
  return token.tag === "非自立" && (/^[てで]る$/u.test(token.lemma)
    || (teConnector(previous) && /^(?:いる|居る)$/u.test(token.lemma)));
}

export function refineDestinationVerbs(text, tokens, tokenize) {
  return tokens.map((token, index) => {
    const previous = tokens[index - 1];
    if (token.pos !== "動詞" || token.tag !== "自立" || previous?.end !== token.index
        || previous.pos !== "名詞") return token;
    const destination = previous.subtype === "地域" || (previous.tag === "代名詞"
      && /^(?:[こそど]こ|あそこ|[こそあど]ちら|[こそあど]っち|いずこ)$/u.test(previous.reading ?? ""));
    if (!destination) return token;

    // Test the reading with an explicit destination particle outside the source cue.
    const following = tokens[index + 1];
    const end = following?.index === token.end && attachesToPredicate(token, following) ? following.end : token.end;
    const [marker, verb] = tokenize("へ" + text.slice(token.index, end));
    if (marker?.tag !== "格助詞" || verb?.pos !== "動詞" || verb.tag !== token.tag
        || verb.segment !== token.segment || verb.lemma === token.lemma || !verb.reading) return token;
    return { ...token, lemma: verb.lemma, reading: verb.reading,
      conjugationType: verb.conjugationType, conjugationForm: verb.conjugationForm };
  });
}

function wordGrammar(term, covered) {
  const [head, ...tail] = covered;
  if (term.recovery === "name") return { type: "Proper name" };
  if (term.recovery === "honorific") return { type: "Honorific suffix" };
  if (term.recovery === "katakana") return { type: "Katakana term" };
  if (term.recovery === "abbreviation") return { type: "Abbreviation" };
  if (term.recovery === "quantity") return { type: "Number and counter" };
  if (["compound", "affix", "numberedNoun"].includes(term.recovery)) return { type: "Compound" };
  if (term.recovery === "verbalNoun") {
    const verb = covered.findIndex(token => token.pos === "動詞" && token.lemma === "する");
    const grammar = verb < 0 ? {} : wordGrammar({ lemma: "する" }, covered.slice(verb));
    return { ...grammar, type: "Suru verb" };
  }
  if (term.recovery === "verbChain" && !term.completePredicate) return { type: "Verb phrase" };
  if (term.recovery === "construction") return { type: "Grammar expression" };
  if (term.recovery === "adjective") return { type: "Na-adjective", form: "Attributive form" };
  if (term.recovery === "prohibition") return { type: "Grammar expression", form: "Prohibition" };
  if (term.recovery === "conditional") return { type: "Auxiliary", form: "Conditional" };
  if (term.recovery === "particle") return { type: "Grammar expression" };
  if (term.recovery === "adnominal") return { type: "Adnominal" };
  if (term.grammar) return { type: "Grammar expression" };
  if (!head?.pos || !head.isWordLike) return term.kind === "expression" ? { type: "Expression" } : {};
  const predicate = predicates.has(head.pos);
  if (tail.length && ((!predicate || !tail.every((token, i) => attachesToPredicate(i ? tail[i - 1] : head, token)))
      || (term.kind === "expression" && term.lemma !== head.lemma))) {
    return { type: term.recovery === "verbChain" ? "Verb phrase" : "Expression" };
  }

  const group = head.pos !== "動詞" ? undefined
    : head.conjugationType?.startsWith("一段") ? "Ichidan"
      : head.conjugationType?.startsWith("五段") ? "Godan"
        : /^[サカ]変/u.test(head.conjugationType ?? "") ? "Irregular" : undefined;
  const type = group ? `${group} verb`
    : head.tag === "形容動詞語幹" ? "Na-adjective"
      : head.pos === "名詞" && head.tag === "代名詞" ? "Pronoun" : wordTypes.get(head.pos);
  if (!predicate) return { type };

  const lemmas = new Set(tail.map(token => token.lemma));
  const includes = (...values) => values.some(value => lemmas.has(value));
  const final = tail.at(-1) ?? head;
  const polite = includes("ます", "です");
  const finite = /^(?:基本形|現代基本形)$/u.test(final.conjugationForm ?? "");
  const tense = finite && final.conjugationType === "特殊・タ";
  const negative = includes("ない", "ぬ", "ん");
  const register = polite ? "Polite" : "Plain";
  const ending = tense ? (negative ? "past negative" : "past") : negative ? "negative" : "non-past";
  const modifiers = [];
  if (includes("せる", "させる")) modifiers.push("Causative");
  if (includes("れる", "られる")) modifiers.push(includes("られる") ? "〜られる form" : "〜れる form");
  if (includes("いる", "居る", "てる", "でる")) modifiers.push("Te-iru form");

  let form, glossForm;
  if (final.lemma === "ば" || final.conjugationForm === "仮定形") form = "Conditional";
  else if (final.conjugationForm?.startsWith("命令")) form = "Imperative";
  else if (includes("う", "よう") || (final.lemma === "ます" && final.conjugationForm === "未然ウ接続")) {
    form = `${register} volitional`;
    if (!modifiers.length && head.pos === "動詞") glossForm = "volitional";
  } else if (teConnector(final)) form = "Te-form";
  else if (modifiers.length) form = [...modifiers, (finite || negative || tense) && `${register.toLowerCase()} ${ending}`].filter(Boolean).join(" · ");
  else if (includes("たい") && (finite || negative || tense)) {
    form = [`${register} desire`, (tense || negative) && ending].filter(Boolean).join(" · ");
    if (!negative && !tense) glossForm = "desire";
  } else if (finite && (polite || tense || negative)) {
    form = `${register} ${ending}`;
    if (head.pos === "動詞" && (negative || tense)) glossForm = ending.replace(" ", "-");
  } else if (finite && !tail.length) form = "Dictionary form";
  else if (!tail.length && head.conjugationForm === "連用形") form = "Continuative stem";
  return { type, form, glossForm };
}

const copula = token => token?.pos === "助動詞" && /^(?:だ|です)$/u.test(token.lemma);
const noun = token => token?.pos === "名詞";
const clauseEnd = token => !token || symbols.has(token.pos) || token.tag?.includes("終助詞");
const roleEnding = /[員者士師官]$/u;

function contextualGrammar(covered, left, right, ends) {
  const [first, second, third] = covered;
  if (covered.length === 2) {
    if (noun(left) && copula(first) && second.tag === "接続助詞") {
      if (second.lemma === "から") return "copularCause";
      if (second.lemma === "し") return "additionalReason";
    }
    if (first.tag === "代名詞" && first.segment === "なん" && copula(second)) return "interrogativeCopula";
  }
  if (covered.length === 3 && noun(left) && first.segment === "な" && copula(first)
      && second.tag === "非自立" && second.lemma === "ん" && copula(third)) return "explanatoryCopula";

  // IPADIC sometimes tags a fused copula and し as the noun だし. A person-role noun and
  // a clause boundary support the grammar reading. Leave noun compounds such as soup stocks alone.
  if (covered.length === 1 && first.pos === "名詞" && first.segment === "だし" && noun(left)
      && roleEnding.test(left.segment) && clauseEnd(right)
      && (left.segment.length > 1 || (left.tag === "接尾" && noun(ends.get(left.index))))) return "additionalReason";
  return undefined;
}

export function grammarPeeks(text, tokens, candidates) {
  const starts = new Map(tokens.map(token => [token.index, token]));
  const ends = new Map(tokens.map(token => [token.end, token]));
  return candidates.flatMap(span => {
    const { start, end, kind, exactLemma, lemma } = span;
    if (kind !== "expression" || end - start < 3 || starts.get(start)?.pos !== "助詞") return [];
    const last = ends.get(end);
    if (!last || !(last.pos === "助詞" || predicates.has(last.pos) || last.pos === "助動詞")) return [];
    const surface = text.slice(start, end).normalize("NFKC");
    if ((exactLemma ?? lemma) !== surface) return [];
    return [{ ...span, lemma: surface, grammar: true }];
  }).sort((a, b) => (b.end - b.start) - (a.end - a.start) || a.start - b.start);
}

export function peekCandidates(text, tokens, allCandidates) {
  const captions = [...text.matchAll(/(?:^|\n)[\t ]*(?:（[^（）\n!?！？。]+）|\([^()\n!?！？。]+\)|【[^【】\n!?！？。]+】)/gu)];
  const verbBoundaries = tokens.filter(token => token.separateAfter).map(token => token.end);
  const clear = span => !captions.some(caption => span.start < caption.index + caption[0].length && span.end > caption.index)
    && !verbBoundaries.some(boundary => span.start < boundary && span.end > boundary);
  const starts = new Map(tokens.map(token => [token.index, token]));
  const candidates = allCandidates.filter(span => {
    if (!clear(span)) return false;
    if (!span.verb || !span.inflected || span.exactLemma) return true;
    const first = starts.get(span.start);
    const next = starts.get(first?.end);
    // Keep inflected expressions such as となる when the verb agrees with the tokenization.
    return !(first?.tag === "格助詞" && next?.pos === "動詞" && next.tag === "自立"
      && next.end <= span.end && !span.lemma.startsWith(first.segment + next.lemma));
  });
  const ends = new Map(tokens.map(token => [token.end, token]));
  const compounds = candidates.filter(span => {
    const first = starts.get(span.start), last = ends.get(span.end);
    if (first === last || first?.pos !== "名詞" || last?.pos !== "名詞" || span.inflected
        || !(span.kind === "word" || span.kind === "expression")) return false;
    const written = text.slice(span.start, span.end);
    return written.normalize("NFKC") === span.lemma && !/\s/u.test(written)
      && tokens.filter(token => token.index >= span.start && token.end <= span.end)
        .every(token => token.pos === "名詞" || token.pos === "接頭詞");
  }).sort((a, b) => (b.end - b.start) - (a.end - a.start) || Number(b.common) - Number(a.common) || a.start - b.start);
  return { clear, candidates, preferred: [...grammarPeeks(text, tokens, candidates), ...compounds] };
}

function morphologySpans(tokens) {
  const result = [];
  for (const [i, token] of tokens.entries()) {
    if (!token.isWordLike) continue;
    const verb = predicates.has(token.pos);
    const span = { start: token.index, end: token.end, lemma: token.lemma,
      kind: "word", score: 10, boundaries: 2, verb };
    if (!nonStudy.has(token.pos) && token.tag !== "固有名詞") result.push(span);
    if (!verb) continue;
    let end = token.end;
    for (let j = i + 1; j < tokens.length; j++) {
      const next = tokens[j];
      if (next.index !== end || !attachesToPredicate(tokens[j - 1], next)) break;
      end = next.end;
    }
    if (end > token.end) result.push({ ...span, end, score: 14, inflected: true, auxiliary: true });
  }
  return result;
}

export async function loadAnalyzer(asset, load, module) {
  const { default: init, loadDictionaryFromBytes, Tokenizer } = module ?? await import(asset("wasm/lindera_wasm.js"));
  const [wasm, dictionaries, index] = await Promise.all([
    load(asset("wasm/lindera_wasm_bg.wasm")),
    Promise.all(names.map(name => load(asset(`ipadic/${name}`)))),
    load(asset("span-index.json")),
  ]);
  await init({ module_or_path: wasm });
  const tokenizer = new Tokenizer(loadDictionaryFromBytes(...dictionaries.map(bytes => new Uint8Array(bytes))));
  const dictionary = JSON.parse(new TextDecoder().decode(index));
  const match = createSpanMatcher(dictionary);
  const flags = text => {
    const written = text.normalize("NFKC");
    return Object.hasOwn(dictionary.forms, written) ? dictionary.forms[written] : 0;
  };
  const tokenize = text => segmentsFor(text, tokenizer.tokenize(text));
  return function analyze(text) {
    const boundaries = refineLightVerbBoundaries(text, tokenize(text), tokenize, flags);
    const tokens = refineDestinationVerbs(text, boundaries, tokenize);
    const lexical = match(text, tokens);
    return { tokens, selected: lexical.selected, candidates: lexical.candidates.concat(morphologySpans(tokens)), flags };
  };
}

function alignedRuby(segment, reading) {
  if (!reading || !han.test(segment)) return [{ text: segment }];
  const runs = segment.match(writtenRuns);
  const memo = new Map();
  const ambiguous = Symbol("ambiguous reading");

  function align(index, offset) {
    if (index === runs.length) return offset === reading.length ? [] : null;
    const key = `${index}:${offset}`;
    if (memo.has(key)) return memo.get(key);
    const text = runs[index];
    let result = null;
    if (han.test(text)) {
      for (let stop = offset + 1; stop <= reading.length; stop++) {
        const atom = reading.slice(offset, stop);
        if (!kana.test(atom)) break;
        const rest = align(index + 1, stop);
        if (!rest) continue;
        if (result || rest === ambiguous) { result = ambiguous; break; }
        result = [{ text, reading: atom }, ...rest];
      }
    } else {
      const literal = hiragana(text.normalize("NFKC"));
      if (reading.startsWith(literal, offset)) {
        const rest = align(index + 1, offset + literal.length);
        result = rest === ambiguous ? ambiguous : rest && [{ text }, ...rest];
      }
    }
    memo.set(key, result);
    return result;
  }

  const result = align(0, 0);
  return result && result !== ambiguous ? result : [{ text: segment }];
}

function pronunciationUnits(tokens, text, start, end, toRomaji) {
  const units = [];
  let cursor = start, previous, word = [];

  function finishWord() {
    if (!word.length) return;
    const parts = word.flatMap(token => alignedRuby(token.segment, token.reading));
    const reading = word.map(({ pos, segment, reading }) => {
      const particle = pos === "助詞" && particleReadings.get(segment);
      return particle || (han.test(segment) && reading) || segment;
    }).join("").normalize("NFKC");
    const romaji = !han.test(reading) && /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(reading)
      ? toRomaji(reading) : "";
    units.push({ parts, ...(romaji && { romaji }) });
    word = [];
  }

  for (const token of tokens) {
    if (token.index < start || token.end > end) continue;
    const attaches = token.index === cursor && previous?.isWordLike && token.isWordLike
      && (token.tag === "接尾" || previous.pos === "接頭詞" || (
        attachesToPredicate(previous, token)
        && !(token.pos === "助動詞" && previous.pos === "助詞")
        && !(copula(token) && previous.pos === "名詞")
      ));
    if (!attaches) finishWord();
    if (token.index > cursor) units.push({ parts: [{ text: text.slice(cursor, token.index) }] });
    word.push(token);
    cursor = token.end;
    previous = token;
  }
  finishWord();
  if (cursor < end) units.push({ parts: [{ text: text.slice(cursor, end) }] });
  return units;
}

function dictionaryReading(lemma, covered, written, isPotential) {
  if (kana.test(lemma)) return hiragana(lemma);
  if (written === lemma && covered.every(token => token.reading || kana.test(token.segment))) {
    const reading = covered.map(token => token.reading || hiragana(token.segment)).join("");
    return kana.test(reading) ? reading : undefined;
  }
  if (lemma.endsWith("する")) {
    const verb = covered.findIndex(token => token.pos === "動詞" && token.lemma === "する");
    const prefix = covered.slice(0, verb);
    if (verb > 0 && prefix.map(token => token.segment).join("") === lemma.slice(0, -2)
        && prefix.every(token => token.reading)) return `${prefix.map(token => token.reading).join("")}する`;
  }
  // Recover the base reading from an inflected token with the same written stem.
  const head = covered[0];
  if (lemma === "来る" && head.conjugationType?.startsWith("カ変")) return "くる";
  if ((!isPotential && head.lemma !== lemma) || !head.reading) return;
  const stem = head.segment.replace(/[\p{Script=Hiragana}\p{Script=Katakana}ー]+$/u, "");
  const ending = hiragana(head.segment.slice(stem.length));
  const baseEnding = hiragana(lemma.slice(stem.length));
  if (stem && lemma.startsWith(stem) && kana.test(baseEnding) && head.reading.endsWith(ending)) {
    const baseReading = head.reading.slice(0, head.reading.length - ending.length) + baseEnding;
    if (kana.test(baseReading)) return baseReading;
  }
}

function lookupLemma(term, covered, written, flags) {
  const [head, second] = covered;
  if (term.grammar) return term.lemma;
  if (covered.length === 1 && head.pos === "助詞" && written === head.lemma
      && term.inflected && flags(written)) return head.lemma;
  if (head.pos === "副詞" && second?.pos === "動詞" && second.lemma === "する") {
    const base = head.lemma + second.lemma;
    const mannerDeictic = /^(?:[こそど]う|ああ)$/u.test(head.lemma);
    if ((mannerDeictic || flags(base)) && !covered.some(teConnector)
        && covered.slice(2).every((token, i) => attachesToPredicate(covered[i + 1], token))) return base;
  }
  if (term.lemma !== written) return term.lemma;
  if (covered.length === 1 && head.pos === "名詞" && head.tag !== "固有名詞") {
    return katakanaPronouns.get(written) ?? term.lemma;
  }
  if (covered.length === 1 && head.pos === "形容詞"
      && head.conjugationForm === "連用テ接続" && /く$/u.test(head.segment)) return head.lemma;
  if (head.pos === "助動詞" && head.lemma === "だ" && covered.length === 2
      && second.conjugationType === "特殊・タ" && second.conjugationForm === "基本形") return head.lemma;
  if (head.pos === "動詞" && head.lemma !== head.segment
      && (covered.length > 1 || head.conjugationForm === "未然ウ接続")
      && covered.every((token, i) => i === 0 || attachesToPredicate(covered[i - 1], token))) return head.lemma;
  return term.lemma;
}

export function readingParts(text, tokens, ranked, toRomaji, includeMasteryReading = false, flags = () => 0) {
  const terms = [];
  const starts = new Map(tokens.map(token => [token.index, token]));
  const ends = new Map(tokens.map(token => [token.end, token]));
  for (const span of ranked) {
    if (!(span.kind === "word" || span.kind === "expression") || !span.lemma
        || !starts.has(span.start) || !ends.has(span.end) || /\n/u.test(text.slice(span.start, span.end))
        || terms.some(other => span.start < other.end && other.start < span.end)) continue;
    terms.push(span);
  }
  const result = [];
  let cursor = 0;
  for (const term of terms.sort((a, b) => a.start - b.start)) {
    if (term.start > cursor) result.push({ units: pronunciationUnits(tokens, text, cursor, term.start, toRomaji) });
    const covered = tokens.filter(token => token.index >= term.start && token.end <= term.end);
    const [head] = covered;
    const written = text.slice(term.start, term.end);
    const base = lookupLemma(term, covered, written, flags);
    const potential = !term.grammar && base === head.lemma && head.pos === "動詞" && head.conjugationType === "一段"
      && covered.every((token, i) => i === 0 || attachesToPredicate(covered[i - 1], token))
      && godanPotentialBase(base, flags);
    const lemma = potential || base;
    const normalizedPronoun = lemma !== written && katakanaPronouns.get(written) === lemma;
    const grammar = wordGrammar(term, covered);
    if (potential) {
      grammar.type = "Godan verb";
      if (covered.length === 1 && head.conjugationForm === "連用形" && clauseEnd(starts.get(term.end))) {
        grammar.form = "Imperative";
        grammar.glossForm = undefined;
      } else {
        grammar.glossForm = grammar.form === "Dictionary form" ? "potential" : undefined;
        grammar.form = grammar.form && grammar.form !== "Dictionary form" ? `Potential · ${grammar.form.toLowerCase()}` : "Potential";
      }
    }
    const glossContext = term.glossContext ?? (lemma === "どうする" ? "howToProceed"
      : contextualGrammar(covered, ends.get(term.start), starts.get(term.end), ends));
    const verb = (grammar.type === "Verb" || grammar.type?.endsWith(" verb")) && !glossContext;
    const dictionaryPronunciation = (includeMasteryReading || verb) && !glossContext && !term.grammar
      ? (normalizedPronoun ? hiragana(written) : dictionaryReading(lemma, covered, written, potential)) : undefined;
    let components = term.glossComponents;
    if (["compound", "affix", "quantity", "numberedNoun"].includes(term.recovery)) {
      components = [...new Set(covered.filter(token => token.isWordLike && token.tag !== "数").map(token => token.lemma))];
    } else if (term.recovery === "verbalNoun") {
      components = [term.lemma.slice(0, -2)];
    }
    result.push({
      lemma, ...grammar,
      ...(normalizedPronoun && { type: "Pronoun" }),
      ...(glossContext && { type: term.glossContext ? grammar.type : "Grammar expression", glossContext }),
      ...(components?.length && { components }),
      ...(term.recovery === "prohibition" && { prohibitionVerb: covered[0].lemma }),
      ...(includeMasteryReading && dictionaryPronunciation && { masteryReading: dictionaryPronunciation }),
      ...(verb && dictionaryPronunciation && han.test(lemma) && { lemmaParts: alignedRuby(lemma, dictionaryPronunciation) }),
      units: pronunciationUnits(covered, text, term.start, term.end, toRomaji),
    });
    cursor = term.end;
  }
  if (cursor < text.length) result.push({ units: pronunciationUnits(tokens, text, cursor, text.length, toRomaji) });
  return result;
}
