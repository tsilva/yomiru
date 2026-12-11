import { createSpanMatcher } from "../live-spans/matcher.mjs";
import { ADJECTIVE, COMMON, EXPRESSION, godanPotentialBase, VERBAL_NOUN, WORD } from "../live-spans/lexicon.mjs";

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

const establishedReportingVerbs = /^(?:言う|いう|言える|いえる)$/u;
const otherReportingVerbs = /^(?:頼む|たのむ|伝える|つたえる|告げる|命じる)$/u;
const passive = token => token?.tag === "接尾" && /^(?:れる|られる)$/u.test(token.lemma);
const adjacent = (left, right) => right && left.end === right.index;

function reportingContext(text, tokens, index, boundary, afterPast, fusedPast) {
  const first = tokens[index];
  if (!first) return false;
  const gap = text.slice(boundary, first.index);
  const establishedCue = first.pos === "動詞" && establishedReportingVerbs.test(first.lemma);
  if (!(establishedCue ? /^\s*$/u : /^[^\S\r\n]*$/u).test(gap)) return false;

  // A short nominal phrase can mark the agent of a passive or the site of writing.
  let marker = index + 1;
  if (first.pos === "名詞") {
    while (marker < index + 4 && adjacent(tokens[marker - 1], tokens[marker])) {
      const part = tokens[marker], following = tokens[marker + 1];
      if (part.pos === "名詞" && (part.tag === "接尾" || tokens[marker - 1].tag === "連体化")) marker++;
      else if (part.tag === "連体化" && part.lemma === "の"
          && following?.pos === "名詞" && adjacent(part, following)) marker++;
      else break;
    }
  }
  const particle = tokens[marker];
  const nominalLead = first.pos === "名詞" && adjacent(tokens[marker - 1], particle)
    && particle.tag === "格助詞" && adjacent(particle, tokens[marker + 1]);
  const hasDative = nominalLead && particle.lemma === "に";
  const voiceSubject = nominalLead && marker === index + 1 && particle.lemma === "が"
    && /^(?:声|こえ)$/u.test(first.lemma);
  const head = hasDative || voiceSubject ? marker + 1 : index;
  const reportingNoun = tokens[head].pos === "名詞" && tokens[head].tag === "サ変接続"
    && /^(?:注意|指示|お願い)$/u.test(tokens[head].lemma);
  const verbIndex = head + Number(reportingNoun);
  const verb = tokens[verbIndex], next = tokens[verbIndex + 1], third = tokens[verbIndex + 2];
  if (verb?.pos !== "動詞" || (reportingNoun && (!adjacent(tokens[head], verb) || verb.lemma !== "する"))) return false;

  if (fusedPast) {
    // Negative reporting can leave a fused concessive reading plausible.
    for (let j = verbIndex + 1; j <= verbIndex + 4; j++) {
      const part = tokens[j];
      if (!adjacent(tokens[j - 1], part) || !attachesToPredicate(tokens[j - 1], part)) break;
      if (/^(?:ない|ぬ|ん)$/u.test(part.lemma)) return false;
    }
  }
  const passiveReport = adjacent(verb, next) && passive(next);
  const informative = afterPast && /^(?:教える|知らせる)$/u.test(verb.lemma)
    && adjacent(verb, next) && teConnector(next) && adjacent(next, third)
    && third.tag === "非自立" && /^(?:くれる|くださる)$/u.test(third.lemma);
  if (!voiceSubject && (reportingNoun || establishedReportingVerbs.test(verb.lemma)
      || otherReportingVerbs.test(verb.lemma) || informative)) {
    if (hasDative && !passiveReport) return false;
    return true;
  }
  if (!voiceSubject && /^(?:書く|かく)$/u.test(verb.lemma)) {
    return passiveReport || (adjacent(verb, next) && teConnector(next) && adjacent(next, third)
      && third.pos === "動詞" && third.tag === "非自立" && /^(?:ある|有る)$/u.test(third.lemma));
  }
  if (hasDative) return false;
  const auditory = /^(?:聞こえる|きこえる)$/u.test(verb.lemma)
    || (!voiceSubject && afterPast && /^(?:聞く|きく)$/u.test(verb.lemma));
  return auditory && (verb.conjugationForm === "基本形"
    || (adjacent(verb, next) && next.conjugationType === "特殊・タ"));
}

function explanatoryEnding(token) {
  return token && ((/^[んの]$/u.test(token.segment)
    && (token.tag === "非自立" || token.tag === "終助詞" || token.pos === "助動詞" || token.tag === "連体化"))
    || (token.segment === "だ" && token.pos === "助動詞" && token.lemma === "だ"));
}

// IPADIC can treat the quoting particle and いう as one particle. The
// construction can still introduce a clause and take a predicate ending.
export const isQuotativeExpression = token => token?.pos === "助詞" && /^(?:っていう|という)$/u.test(token.segment);
const quotePairs = new Map([["「", "」"], ["『", "』"], ["“", "”"], ['"', '"']]);

function possibleNickname(head, stem, flags) {
  if (head.tag === "固有名詞") return head.subtype === "人名";
  // An uncommon word alone is weak counterevidence inside a fused unknown noun.
  const form = flags(stem);
  if (form && !(head.segment !== stem && form === WORD)) return false;
  // Avoid pronouns, ordinary vocabulary, fragments, and repeated sounds.
  return head.tag === "一般" && !head.reading && /^(?:[ァ-ヶー]{2,5}|[ぁ-ゖー]{2,4})$/u.test(stem)
    && !/^[ぁぃぅぇぉっゃゅょんー]|[ゃゅょ][ーんっ]$|^(.+)\1+$/u.test(hiragana(stem))
    && !katakanaPronouns.has(stem);
}

function refineDialogueBoundaries(text, tokens, tokenize, flags) {
  const result = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const previous = result.at(-1);
    const next = tokens[i + 1], third = tokens[i + 2];
    const linked = previous?.end === token.index;

    // IPADIC sometimes tags the で of a final negative request as a
    // sentence particle or copula. Require a real negative verb before it.
    if (linked && token.segment === "で" && (token.tag === "終助詞" || connectiveCopula(token))
        && previous.pos === "助動詞" && previous.segment === "ない" && previous.lemma === "ない"
        && result.at(-2)?.pos === "動詞" && result.at(-2).conjugationForm === "未然形"
        && adjacent(result.at(-2), previous) && negativeUse(text.slice(token.end)) === "negativeRequest") {
      result.push({ ...token, pos: "助詞", tag: "接続助詞", lemma: "で", conjugationType: undefined, conjugationForm: undefined });
      continue;
    }

    // Locative に favors past いる + んだ over the homophonous past of いたむ.
    if (linked && previous.segment === "に" && previous.tag === "格助詞"
        && token.pos === "動詞" && token.segment.endsWith("たん") && adjacent(token, next) && next.segment === "だ") {
      const parts = tokenize(token.segment + "です");
      if (parts[0]?.lemma === "いる" && parts[1]?.lemma === "た" && parts[2]?.segment === "ん"
          && parts[2].end === token.segment.length) {
        result.push(...parts.slice(0, 3).map(t => ({ ...t, index: token.index + t.index, end: token.index + t.end })),
          { ...next, lemma: "だ", conjugationType: "特殊・ダ" });
        i++;
        continue;
      }
    }

    // A continuative verb stem can also be a noun. Require a second
    // analysis to confirm the noun before a colloquial question.
    if (linked && token.segment === "なん" && adjacent(token, next) && /^[?？]$/u.test(next.segment)
        && previous.pos === "動詞" && previous.conjugationForm === "連用形" && (flags(previous.segment) & COMMON)) {
      const [nominal] = tokenize(previous.segment);
      if (noun(nominal) && nominal.segment === previous.segment) {
        result[result.length - 1] = { ...nominal, index: previous.index, end: previous.end };
        result.push({ ...token, pos: "名詞", tag: "非自立", lemma: "ん", reading: "なん" });
        continue;
      }
    }

    // A stranded prefix before なん can belong to the preceding kana noun.
    if (linked && token.pos === "接頭詞" && adjacent(token, next) && next.segment === "なん" && copula(third)) {
      const word = previous.segment + token.segment;
      if (kana.test(word) && (flags(word) & COMMON)) {
        result[result.length - 1] = { ...previous, segment: word, reading: hiragana(word), lemma: word,
          end: token.end, pos: "名詞", tag: "一般" };
        continue;
      }
    }
    if (linked && token.segment === "なんか" && adjacent(token, next) && /^[?？]$/u.test(next.segment)
        && (previous.tag === "副助詞" || /^(?:こう|そう|どう|ああ)$/u.test(previous.segment))) {
      result.push({ ...token, segment: "なん", lemma: "ん", reading: "なん", end: token.end - 1, pos: "名詞", tag: "非自立" },
        { ...token, segment: "か", lemma: "か", reading: "か", index: token.end - 1, pos: "助詞", tag: "終助詞" });
      continue;
    }
    if (linked && token.segment === "なん" && adjacent(token, next) && copula(next)
        && (noun(previous) || previous.tag === "副助詞" || previous.pos === "接頭詞" && han.test(previous.segment))) {
      if (previous.pos === "接頭詞") result[result.length - 1] = { ...previous, pos: "名詞", tag: "一般" };
      result.push({ ...token, segment: "な", reading: "な", end: token.index + 1, pos: "助動詞", tag: "*",
        lemma: "だ", conjugationType: "特殊・ダ", conjugationForm: "体言接続" },
      { ...token, segment: "ん", reading: "ん", index: token.index + 1, lemma: "ん", pos: "名詞", tag: "非自立" });
      continue;
    }
    if (linked && token.segment === "だって" && previous.segment === "ん" && previous.tag === "非自立"
        && /^(?:動詞|形容詞|助動詞|連体詞)$/u.test(result.at(-2)?.pos)) {
      result.push({ ...token, segment: "だ", reading: "だ", end: token.index + 1, pos: "助動詞", tag: "*",
        lemma: "だ", conjugationType: "特殊・ダ", conjugationForm: "基本形" },
      { ...token, segment: "って", reading: "って", index: token.index + 1, lemma: "って", pos: "助詞", tag: "格助詞" });
      continue;
    }

    if (noun(token) && token.tag === "一般" && !token.reading && !flags(token.segment)) {
      // Require an explicit naming frame. Quotes alone can surround ordinary words.
      if (linked && next && quotePairs.get(previous.segment) === next.segment && adjacent(token, next)
          && isQuotativeExpression(third) && kana.test(token.segment)
          && /(?:名前|呼び名|あだ名|ニックネーム)[はがを]?[ \t　]*$/u.test(text.slice(0, previous.index))) {
        result.push({ ...token, tag: "固有名詞", subtype: "一般" });
        continue;
      }
      // A single unknown hiragana token can swallow the following particle too.
      const group = /^([ぁ-ゖー]{2,4})たち([はもがをにの])$/u.exec(token.segment);
      if (group && possibleNickname(token, group[1], flags) && !flags(group[1] + "たち")) {
        const segment = group[1] + "たち", particle = group[2], end = token.end - 1;
        result.push({ ...token, segment, lemma: segment, end },
          { ...token, index: end, pos: "助詞", tag: /[はも]/u.test(particle) ? "係助詞" : particle === "の" ? "連体化" : "格助詞",
            segment: particle, lemma: particle, reading: particle });
        continue;
      }
    }

    // At a fresh clause an unattached auxiliary can be a false start inside
    // a kana noun. Only reopen the boundary if the full word before って is
    // common and the apparent inflected verb is not a common reading.
    if ((!linked || !previous.isWordLike || previous.tag === "連体化") && token.pos === "助動詞" && adjacent(token, next)
        && next.pos === "動詞" && next.conjugationForm === "連用タ接続" && next.segment.endsWith("っ")
        && adjacent(next, third) && teConnector(third) && third.segment === "て" && !(flags(next.lemma) & COMMON)) {
      const boundary = next.end - 1;
      const word = text.slice(token.index, boundary);
      if (word.length >= 2 && kana.test(word) && (flags(word) & COMMON)) {
        result.push({ ...token, end: boundary, segment: word, lemma: word, reading: hiragana(word),
          pos: "名詞", tag: "一般", conjugationType: undefined, conjugationForm: undefined });
        result.push({ ...third, index: boundary, segment: "って", lemma: "って", reading: "って", tag: "格助詞" });
        i += 2;
        continue;
      }
    }

    if (token.pos === "動詞" && token.tag === "自立" && adjacent(token, next) && explanatoryEnding(next)) {
      const interrogative = linked && ((previous.pos === "副詞" && /^(?:どう|いくら)$/u.test(previous.lemma))
        || (previous.tag === "代名詞" && /^(?:何|なに|なん)$/u.test(previous.lemma)));
      const directObject = linked && previous.tag === "格助詞" && previous.lemma === "を";
      if (token.segment === "すん" && (token.lemma === "する"
          || (/^(?:すむ|済む)$/u.test(token.lemma) && (interrogative || directObject)))) {
        result.push({ ...token, lemma: "する", conjugationType: "サ変・スル",
          conjugationForm: "体言接続特殊", colloquialBase: true, separateAfter: true });
        if (next.segment === "だ" && next.conjugationType === "特殊・タ") {
          result.push({ ...next, lemma: "だ", conjugationType: "特殊・ダ" });
          i++;
        }
        continue;
      }
      // A case-marked argument supports a predicate reading of fused ～いてん.
      if (linked && previous.tag === "格助詞" && /^[がを]$/u.test(previous.lemma)
          && /^(?:つ|\p{Script=Han})いてん$/u.test(token.segment) && /いてる$/u.test(token.lemma)) {
        const [stem, connector] = tokenize(token.segment.slice(0, -1));
        if (stem?.pos === "動詞" && stem.tag === "自立" && stem.reading === "つい" && /く$/u.test(stem.lemma)
            && flags(stem.lemma) && connector && teConnector(connector)) {
          result.push({ ...token, lemma: stem.lemma, conjugationType: stem.conjugationType, colloquialBase: true });
          continue;
        }
      }
    }

    // IPADIC recognizes fused てん in some contexts, but can read the ん
    // of ～てんの as a noun. Keep ～てんだ available to explanatory lookup.
    if (linked && previous.pos === "動詞" && teConnector(token)
        && next?.index === token.end && next.segment === "ん" && next.tag === "非自立"
        && third?.index === next.end && ((third.segment === "の" && (third.pos === "助詞" || third.tag === "非自立"))
          || (third.segment === "だ" && token.segment === "て" && previous.reading === "つい"
            && /く$/u.test(previous.lemma) && tokens[i - 2]?.tag === "格助詞"
            && adjacent(tokens[i - 2], previous) && /^[がを]$/u.test(tokens[i - 2].lemma)))) {
      const segment = token.segment + next.segment;
      result.push({ ...token, end: next.end, segment, reading: segment, lemma: token.segment + "る",
        pos: "動詞", tag: "非自立", subtype: "*", conjugationType: "一段", conjugationForm: "体言接続特殊" });
      i++;
      continue;
    }

    // A completion followed by explanatory ん is sometimes tokenized as
    // ちゃ/じゃ + the interjection うん, or as the verb うむ before だ.
    const completion = linked && previous.pos === "動詞" && !previous.separateAfter
      && previous.conjugationForm?.startsWith("連用") && token.tag === "接続助詞"
      && token.segment === (/[んい]$/u.test(previous.segment) && /[ぐぬぶむ]$/u.test(previous.lemma) ? "じゃ" : "ちゃ");
    if (completion && adjacent(token, next) && next.segment === "うん"
        && (!third || (adjacent(next, third) && (explanatoryEnding(third) || /^[？！?!。]$/u.test(third.segment)
          || third.pos === "助動詞" && third.lemma === "です")))) {
      const boundary = token.end + 1;
      const segment = token.segment + "う";
      result.push({ ...token, end: boundary, segment, lemma: segment, reading: segment,
        pos: "動詞", tag: "非自立", conjugationType: "五段・ワ行促音便", conjugationForm: "基本形" });
      result.push({ ...next, index: boundary, segment: "ん", lemma: "ん", reading: "ん",
        pos: "名詞", tag: "非自立", conjugationType: undefined, conjugationForm: undefined });
      if (third?.segment === "だ" && third.conjugationType === "特殊・タ") {
        result.push({ ...third, lemma: "だ", conjugationType: "特殊・ダ" });
        i++;
      }
      i++;
      continue;
    }

    // The tags for っ＋て alone also describe contracted ～ていって.
    const splitQuote = linked && teConnector(previous) && token.segment === "っ"
      && token.pos === "動詞" && token.tag === "非自立" && token.lemma === "く"
      && next?.index === token.end && teConnector(next) && next.segment === "て";
    const separateQuote = linked && token.pos === "助詞" && token.tag === "格助詞" && token.segment === "って"
      && (previous.conjugationType === "特殊・タ" || teConnector(previous));
    const fusedPast = linked && previous.pos === "動詞" && previous.conjugationForm === "連用タ接続"
      && token.pos === "助詞" && token.tag === "接続助詞" && /^[ただ]って$/u.test(token.segment);
    const quoteEnd = splitQuote ? next.end : token.end;
    const following = splitQuote ? third : next;
    const nominalGap = following && text.slice(quoteEnd, following.index);
    const nominalQuote = !fusedPast && following && /^\s*$/u.test(nominalGap)
      && ((following.index === quoteEnd && following.segment === "ば" && following.pos === "助詞")
        || (following.tag === "非自立" && /^(?:こと|事)$/u.test(following.lemma))
        // IPADIC can tag 事 as a general noun after a line break.
        || (following.pos === "名詞" && following.tag === "一般" && following.lemma === "事" && /[\r\n]/u.test(nominalGap)));
    if ((splitQuote || separateQuote || fusedPast)
        && (nominalQuote || reportingContext(text, tokens, i + (splitQuote ? 2 : 1), quoteEnd,
          fusedPast || previous.conjugationType === "特殊・タ", fusedPast))) {
      const quoteStart = fusedPast ? token.index + 1 : token.index;
      if (fusedPast) {
        const segment = token.segment[0];
        result.push({ ...token, end: quoteStart, segment, lemma: segment, reading: segment,
          pos: "助動詞", tag: "*", subtype: "*", conjugationType: "特殊・タ", conjugationForm: "基本形" });
      }
      if (!fusedPast && teConnector(previous)) {
        const [adjective, marker, verb] = result.slice(-4, -1);
        if (adjective?.tag === "形容動詞語幹" && marker?.tag === "格助詞" && marker.lemma === "に"
            && verb?.lemma === "する" && adjacent(adjective, marker) && adjacent(marker, verb) && adjacent(verb, previous)) {
          result[result.length - 3] = { ...marker, separateAfter: true };
        }
      }
      result[result.length - 1] = { ...result.at(-1), separateAfter: true, quoteAfter: true };
      result.push({ ...token, index: quoteStart, end: quoteEnd, segment: "って", lemma: "って", reading: "って",
        pos: "助詞", tag: "格助詞", subtype: "引用", conjugationType: undefined, conjugationForm: undefined });
      if (splitQuote) i++;
      continue;
    }

    if (token.segment === "やん" && next?.index === token.end && next.segment === "ない" && next.lemma === "ない") {
      const [verb, negative] = tokenize("やらない");
      result.push({ ...verb, index: token.index, end: token.end, segment: "やん", reading: "やん",
        conjugationForm: "未然特殊" });
      result.push({ ...negative, index: next.index, end: next.end });
      i++;
      continue;
    }
    if (linked && /^[てで]ん$/u.test(previous.segment) && previous.tag === "非自立"
        && token.segment === "じゃん" && token.pos === "助動詞") {
      result[result.length - 1] = { ...previous, separateAfter: true };
    }
    result.push(token);
  }
  return result;
}

function negativeUse(after) {
  // A lengthened final vowel is common in spoken requests. A comma can
  // instead join the negative to the next action, even within one cue.
  if (/^[ー〜～]*\s*(?:$|[。！？!?…」』]|(?:ね|よ|よね)(?:$|[ー〜～。！？!?…」』])|ください|下さい|って)/u.test(after)) {
    return "negativeRequest";
  }
  if (/^(?:ほしい|欲しい|いい|もいい|は(?:いられ|おか)|い(?:る|た|て|ます))/u.test(after)) return "negativeLink";
  return "negativeConnective";
}

const negativeForms = {
  negativeRequest: "Negative request",
  negativeConnective: "Negative connective",
  negativeLink: "Negative ないで form",
};

function wordGrammar(term, covered, after) {
  if (term.spokenType) return { type: term.spokenType };
  const [head, ...tail] = covered;
  if (term.recovery === "lexicalReaction") return { type: "Interjection" };
  if (term.recovery === "name") return { type: "Proper name" };
  if (term.recovery === "honorific") return { type: "Honorific suffix" };
  if (term.recovery === "katakana") return { type: "Katakana term" };
  if (term.recovery === "abbreviation") return { type: "Abbreviation" };
  if (term.recovery === "quantity") return { type: "Number and counter" };
  if (["compound", "affix", "numberedNoun"].includes(term.recovery)) return { type: "Compound" };
  if (term.recovery === "verbalNoun") {
    const verb = covered.findIndex(token => token.pos === "動詞" && token.lemma === "する");
    const grammar = verb < 0 ? {} : wordGrammar({ lemma: "する" }, covered.slice(verb), after);
    return { ...grammar, type: "Suru verb" };
  }
  if (term.recovery === "verbChain" && !term.completePredicate) return { type: "Verb phrase" };
  if (term.recovery === "construction") return { type: "Grammar expression" };
  if (term.recovery === "adjective") return { type: "Na-adjective", form: "Attributive form" };
  if (term.recovery === "prohibition") return { type: "Grammar expression", form: "Prohibition" };
  if (term.recovery === "conditional") return { type: "Auxiliary", form: "Conditional" };
  if (term.recovery === "standaloneParticle" && term.glossContext) return { type: "Particle" };
  if (term.recovery === "particle") return { type: "Grammar expression" };
  if (term.recovery === "adnominal") return { type: "Adnominal" };
  if (term.grammar) return { type: "Grammar expression" };
  if (!head?.pos || !head.isWordLike) return term.kind === "expression" ? { type: "Expression" } : {};
  const predicate = predicates.has(head.pos);
  const final = tail.at(-1) ?? head;
  const command = head.pos === "動詞" && final.segment === "なさい" && final.tag === "非自立";
  const examples = head.pos === "動詞" && final.tag === "並立助詞" && /^[ただ]り$/u.test(final.segment);
  if (tail.length && ((!predicate || !tail.every((token, i) => i === tail.length - 1 && (command || examples)
        || attachesToPredicate(i ? tail[i - 1] : head, token)))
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
  const polite = includes("ます", "です");
  const finite = /^(?:基本形|現代基本形)$/u.test(final.conjugationForm ?? "");
  const tense = finite && final.conjugationType === "特殊・タ";
  const negative = includes("ない", "ぬ", "ん");
  const register = polite ? "Polite" : "Plain";
  const ending = tense ? (negative ? "past negative" : "past") : negative ? "negative" : "non-past";
  const inflection = tense ? (negative ? "past-negative" : "past") : negative ? "negative" : "nonpast";
  const causative = includes("せる", "させる");
  const voice = includes("れる", "られる");
  const modifiers = [];
  const glossConstructions = [];
  if (causative) modifiers.push("Causative");
  if (voice) modifiers.push(includes("られる") ? "〜られる form" : "〜れる form");
  if (causative && voice) glossConstructions.push("causativePassive");
  else if (causative) glossConstructions.push("causative");
  else if (voice) glossConstructions.push(group === "Godan" ? "passive" : "ambiguousVoice");
  if (includes("いる", "居る", "てる", "でる")) {
    modifiers.push("Te-iru form");
    glossConstructions.push("progressiveAspect");
  }

  let form, glossForm;
  if (final.lemma === "ば" || final.conjugationForm === "仮定形") {
    form = "Conditional";
    glossForm = /[ただ]ら$/u.test(final.segment ?? "") ? "if-or-when" : "if";
    if (negative) glossForm += "-not";
  } else if (command || final.conjugationForm?.startsWith("命令")) {
    form = command ? "Command (〜なさい)" : "Imperative";
    glossForm = "imperative";
  } else if (examples) {
    form = "Listing actions (〜たり)";
    glossForm = "actionExamples";
  } else if (final.lemma === "ぬ" && final.segment === "ず") {
    form = "Negative connective (〜ず)";
    glossForm = "negativeConnective";
  } else if (includes("う", "よう") || (final.lemma === "ます" && final.conjugationForm === "未然ウ接続")) {
    form = `${register} volitional`;
    glossForm = "volitional";
  } else if (teConnector(final) && final.segment === "で" && tail.at(-2)?.pos === "助動詞"
      && tail.at(-2).segment === "ない" && head.pos === "動詞") {
    const use = negativeUse(after);
    form = [...modifiers, negativeForms[use]].join(" · ");
    glossForm = use;
  } else if (teConnector(final)) {
    form = [...modifiers, negative ? "Negative te-form" : "Te-form"].join(" · ");
    glossForm = negative ? "negative-te" : /^\s*[！!]/u.test(after) ? "imperative" : "te";
  } else if (includes("たい")) {
    form = [...modifiers, `${register} desire`, (tense || negative) && ending].filter(Boolean).join(" · ");
    glossConstructions.push("want");
    glossForm = inflection;
  } else if (modifiers.length) {
    form = [...modifiers, (finite || negative || tense) && `${register.toLowerCase()} ${ending}`].filter(Boolean).join(" · ");
    glossForm = inflection;
  } else if (finite && (polite || tense || negative)) {
    form = `${register} ${ending}`;
    glossForm = inflection;
  } else if (finite && !tail.length) form = "Dictionary form";
  else if (!tail.length && head.conjugationForm === "連用形") {
    form = "Continuative stem";
    glossForm = "continuative";
  }
  return { type, form, glossForm: head.pos === "動詞" ? glossForm : undefined,
    ...(glossConstructions.length && head.pos === "動詞" && { glossConstructions }) };
}

const copula = token => token?.pos === "助動詞" && /^(?:だ|です)$/u.test(token.lemma);
const noun = token => token?.pos === "名詞";
const connectiveCopula = token => token.pos === "助動詞" && token.conjugationType === "特殊・ダ"
  && token.conjugationForm === "連用形";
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
    const head = starts.get(span.start);
    if (head?.pos === "感動詞" && head.end === span.end && span.verb && span.lemma !== head.lemma) return false;
    if (!clear(span)) return false;
    if (!span.verb || !span.inflected || span.exactLemma) return true;
    const written = text.slice(span.start, span.end);
    // Subtitle spaces can separate clauses. Do not infer a single inflected
    // verb across them when the head is a particle, adverb or conjunction.
    if (/\s/u.test(written) && ["助詞", "副詞", "接続詞"].includes(starts.get(span.start)?.pos)) return false;
    const first = starts.get(span.start);
    const next = starts.get(first?.end);
    // Keep inflected expressions such as となる when the verb agrees with the tokenization.
    return !(first?.tag === "格助詞" && next?.pos === "動詞" && next.tag === "自立"
      && next.end <= span.end && !span.lemma.startsWith(first.segment + next.lemma));
  });
  const ends = new Map(tokens.map(token => [token.end, token]));
  const compounds = candidates.filter(span => {
    const first = starts.get(span.start), last = ends.get(span.end);
    const nounPrefix = first?.pos === "接頭詞" && first.tag === "名詞接続" && han.test(first.segment)
      && last?.tag === "接尾" && last.subtype !== "人名";
    if (first === last || (!nounPrefix && first?.pos !== "名詞") || last?.pos !== "名詞" || span.inflected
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

// Reassemble only complete kana names supported by this track. A single
// swallowed case/topic marker can be restored without retokenizing the line.
function protectNames(text, tokens, names, flags) {
  // Titles in the speaker label belong to the title lookup. A hint for
  // one component of a dotted full name cannot replace the whole.
  const hints = names.map(name => name.replace(/(?:さん|くん|ちゃん|さま)$/u, ""))
    .filter(name => name.length >= 2 && text.includes(name) && !(flags(name) & COMMON));
  if (!hints.length) return tokens;
  const result = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i], start = token.index;
    const name = hints.find(n => text.startsWith(n, start));
    const end = start + (name?.length ?? 0);
    if (!name || !token.isWordLike || /[（(【･・]/u.test(text[start - 1])
        || !/^(?:$|[はもがのとにをへ、。！？!?…」』”\s]|さん|くん|ちゃん|様)/u.test(text.slice(end))) {
      result.push(token);
      continue;
    }
    let j = i;
    while (tokens[j].end < end && adjacent(tokens[j], tokens[j + 1])) j++;
    const tail = tokens[j], rest = text.slice(end, tail.end);
    if (tail.end < end || (j === i && !rest && token.tag === "固有名詞" && tokens[j + 1]?.tag === "接尾")
        || (rest && (tail.reading || !/^[はもがのとにをへ]$/u.test(rest)))
        || (j === i && rest && flags(token.segment))) {
      result.push(token);
      continue;
    }
    result.push({ index: start, end, segment: name, lemma: name, reading: hiragana(name), pos: "名詞",
      tag: "固有名詞", subtype: "人名", isWordLike: true, episodeName: true });
    if (rest) result.push({ index: end, end: tail.end, segment: rest, lemma: rest, reading: rest, pos: "助詞",
      tag: /[はも]/u.test(rest) ? "係助詞" : rest === "の" ? "連体化" : "格助詞", isWordLike: true });
    i = j;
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
  return function analyze(text, names = []) {
    const source = tokenize(text);
    const named = names.length ? protectNames(text, source, names, flags) : source;
    const dialogue = refineDialogueBoundaries(text, splitStretches(named, flags), tokenize, flags);
    const boundaries = refineLightVerbBoundaries(text, dialogue, tokenize, flags);
    const tokens = refineDestinationVerbs(text, boundaries, tokenize).map(token => {
      // Before a question mark, standalone あれ can be an expression of surprise.
      if (token.segment !== "あれ" || token.lemma !== "ある" || !token.conjugationForm?.startsWith("命令")
          || !/^[?？]/u.test(text.slice(token.end)) || !/(?:^|[\n）)】。!?！？…])[^\S\n]*$/u.test(text.slice(0, token.index))) return token;
      return { ...token, pos: "感動詞", tag: "*", lemma: token.segment, conjugationType: undefined, conjugationForm: undefined };
    });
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

function lookupLemma(term, covered, written, flags, previous, following, afterFollowing) {
  const [head, second] = covered;
  if (term.grammar) return term.lemma;
  if (head.colloquialBase && covered.every((token, i) => i === 0 || attachesToPredicate(covered[i - 1], token))) {
    return head.lemma;
  }
  if (covered.length === 1 && head.pos === "助詞" && written === head.lemma
      && term.inflected && flags(written)) return head.lemma;
  if (head.pos === "副詞" && second?.pos === "動詞" && second.lemma === "する") {
    const base = head.lemma + second.lemma;
    const mannerDeictic = /^(?:[こそど]う|ああ)$/u.test(head.lemma);
    if ((mannerDeictic || flags(base)) && !covered.some(teConnector)
        && covered.slice(2).every((token, i) => attachesToPredicate(covered[i + 1], token))) return base;
  }
  if (covered.length === 1 && head.pos === "動詞" && head.tag === "自立" && flags(head.lemma)) {
    const caseMarked = previous?.tag === "格助詞" && /^(?:が|を|に)$/u.test(previous.lemma);
    const purpose = following?.tag === "格助詞" && following.lemma === "に" && afterFollowing?.pos === "動詞";
    // An alternative inflected lemma can be a valid reading of an ambiguous stem.
    if (term.lemma === written && head.conjugationForm === "連用形"
        && (caseMarked || previous?.tag === "副詞化" || purpose)
        && (!following || !attachesToPredicate(head, following))) return head.lemma;
    if (caseMarked && head.conjugationForm?.startsWith("命令") && term.lemma === written) return head.lemma;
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

const particleSenses = new Map([
  ["は", "topic"], ["を", "objectMarker"], ["へ", "direction"], ["も", "additiveParticle"],
  ["ね", "agreement"], ["ねえ", "agreement"], ["ねぇ", "agreement"], ["よ", "assertion"],
  ["ぞ", "strongAssertion"], ["ぜ", "strongAssertion"], ["わ", "softAssertion"], ["さ", "casualEmphasis"],
  ["なあ", "reflection"], ["なぁ", "reflection"], ["っけ", "recallQuestion"], ["かい", "question"],
  ["かしら", "wonder"], ["や", "openList"], ["とか", "examples"], ["など", "examples"],
  ["より", "comparison"], ["まで", "limit"], ["だけ", "only"], ["しか", "onlyNegative"],
  ["こそ", "focus"], ["さえ", "even"], ["ほど", "extent"], ["ずつ", "distribution"],
  ["くらい", "approximate"], ["ぐらい", "approximate"], ["ばかり", "mostly"],
  ["けど", "contrast"], ["けれど", "contrast"], ["ので", "cause"], ["のに", "concession"],
  ["し", "additionalReason"], ["ながら", "simultaneous"], ["つつ", "simultaneous"],
  ["として", "role"], ["にとって", "perspective"], ["によって", "byMeans"],
  ["なんて", "emphaticExample"],
  ["なんか", "examples"], ["でも", "evenOrExample"], ["だって", "even"],
  ["かも", "possibility"], ["からには", "givenThat"], ["に対して", "toward"],
  ["に対し", "toward"], ["に対する", "toward"], ["と共に", "companion"],
]);

const reportingVerb = /^(?:言う|いう|思う|考える|聞く|書く|呼ぶ|答える|申す|伝える)$/u;

function particleSense(token, left, right, starts) {
  const { segment, pos, tag, subtype } = token;
  // IPADIC treats the nominalizer as a dependent noun.
  if (pos === "名詞" && tag === "非自立" && segment === "の") return "nominalizer";
  if (pos !== "助詞" || teConnector(token) || tag === "副詞化") return;
  const connective = tag === "接続助詞";
  switch (segment) {
    case "が": return connective ? "contrast" : "subjectMarker";
    case "から": return connective ? "cause" : "source";
    case "の":
      if (tag === "終助詞") return /^[?？]/u.test(right?.segment) ? "explanatoryQuestion" : "explanatoryCopula";
      return tag === "格助詞" && predicates.has(right?.pos) ? "subjectMarker" : "possessive";
    case "と":
      if (connective) return "condition";
      if (reportingVerb.test(right?.lemma)) return "quotation";
      if (subtype === "引用" && !/^(?:会う|遊ぶ|暮らす|住む|話す|一緒)$/u.test(right?.lemma)) return "quotation";
      return tag === "並立助詞" ? "coordination" : "companion";
    case "って":
      return subtype === "引用" || reportingVerb.test(right?.lemma) || left?.conjugationForm || /[」』”]/u.test(left?.segment)
        ? "quotation" : "casualTopic";
    case "か":
      if (/^(?:何|誰|だれ|どこ|いつ|どれ|どちら|なに)$/u.test(left?.segment)) return "indefinite";
      if (noun(left) && noun(right) && left.tag !== "非自立") return "choice";
      return right?.isWordLike && right.pos !== "助詞" ? "embeddedQuestion" : "question";
    case "に": {
      if (/^(?:時|分|秒|日|月|年|朝|夜|昼|夕方|週末|春|夏|秋|冬|頃|ころ|.*曜日|来週|明日|今日|昨日|明後日|毎日|今夜|正午)$/u.test(left?.segment)) return "timePoint";
      const next = starts.get(right?.end);
      const after = starts.get(next?.end);
      const existence = /^(?:いる|ある|居る|住む)$/u;
      if (existence.test(right?.lemma) || (noun(right) && next?.segment === "が" && existence.test(after?.lemma))) return "location";
      if (left?.pos === "動詞" && left.conjugationForm === "連用形") return "purpose";
      const verbEnding = right?.pos === "動詞" ? next : next?.pos === "動詞" && right?.tag === "サ変接続" ? after : null;
      if ((verbEnding?.pos === "助動詞" || verbEnding?.tag === "接尾") && /^(?:れる|られる)$/u.test(verbEnding.lemma)) return "passiveAgent";
      return "destination";
    }
    case "で":
    case "にて":
      if (tag === "終助詞") return "assertion";
      if (left?.subtype === "地域" || /^(?:[こそど]こ|あそこ|[こそあど]っち|うち|上|下|外|中|前|裏|屋上|島|庭|海|森|家|駅|学校|会社|公園|部屋|店|大学|図書館|教室|病院)$/u.test(left?.segment)) return "location";
      if (/(?:車|バス|飛行機|船|手|箸|鍵|筆|包丁|ペン|電話|語|方法|道具|地図|テレビ|ネット|力|鼻|これ|それ)$/u.test(left?.segment)) return "method";
      if (/^(?:みんな|全員|家族|一人|ひとり|自分|たち)$/u.test(left?.segment) || left?.segment === "人" && left.tag === "接尾") return "groupSize";
      if (/^(?:分|秒|時間|日|週間|年)$/u.test(left?.segment)) return "duration";
      return "settingOrMeans";
    case "な":
      if (left?.segment === "か") return "wonder";
      return left?.pos === "動詞" && left.conjugationForm === "基本形" ? "prohibitive" : "reflection";
    default: return particleSenses.get(segment);
  }
}

function fillParticleGaps(text, tokens, terms, starts, ends) {
  const captions = [...text.matchAll(/（[^（）\n]*）|\([^()\n]*\)|【[^【】\n]*】|\[[^\]\n]*\]/gu)];
  for (const token of tokens) {
    const { index: start, end, segment } = token;
    const left = ends.get(start);
    const right = starts.get(end);
    const quotative = isQuotativeExpression(token);
    const glossContext = particleSense(token, left, right, starts);
    if ((!quotative && !glossContext) || captions.some(m => start >= m.index && start < m.index + m[0].length)) continue;
    const i = terms.findIndex(term => term.start < end && start < term.end);
    if (i !== -1 && (terms[i].start !== start || terms[i].end !== end)) continue;
    if (quotative) {
      const before = left?.tag === "括弧閉" ? ends.get(left.index) : left;
      const clause = predicates.has(before?.pos) || before?.pos === "助動詞";
      const term = { start, end, kind: "expression", grammar: true, lemma: "という",
        glossContext: clause ? "reportedClause" : noun(before) ? "called" : "quotativeExpression" };
      if (i !== -1) terms[i] = term;
      else if (left?.isWordLike || left?.tag === "括弧閉") terms.push(term);
      continue;
    }
    if (i !== -1) {
      const term = terms[i];
      if ((term.lemma === segment && !term.glossContext)
          || (term.glossContext === "explanatoryCopula" && glossContext === "explanatoryQuestion")) {
        terms[i] = { ...term, glossContext };
      }
      continue;
    }
    if (!left?.isWordLike && !/[」』”]/u.test(left?.segment)) continue;
    // Contracted verb endings can look like independent final or quoting particles.
    if (segment === "って" && left.pos === "動詞" && /^(?:未然形|連用形)$/u.test(left.conjugationForm)) continue;
    if (/^ね[えぇ]$/u.test(segment) && /^(?:て|って|じゃ)$/u.test(left.segment)) continue;
    if (segment === "な" && left.pos === "動詞" && left.conjugationForm !== "基本形") continue;
    if (segment === "へ" && (/^[ヘへウ]$/u.test(left.segment) || /^[ッっ]/u.test(right?.segment))) continue;
    if (segment === "に" && (left.tag === "形容動詞語幹" || /^(?:相当|本当|非常|実際|単純|確か)$/u.test(left.segment) || left.conjugationForm === "連用ニ接続")) continue;
    if (segment === "わ" && /^[わうは]$/u.test(left.segment)) continue;
    terms.push({ start, end, kind: "word", lemma: segment, recovery: "standaloneParticle", glossContext });
  }
}

// Only use these dependent forms in a gap. A selected construction such as
// an explanatory ending always keeps its original boundaries and meaning.
function fillGrammarGaps(tokens, terms, starts, ends, flags) {
  for (const token of tokens) {
    const { index: start, end, pos, tag, segment } = token;
    const left = ends.get(start), right = starts.get(end);
    if (!left?.isWordLike || left.separateAfter) continue;
    const copular = pos === "助動詞" && (segment === "だ" || segment === "です")
      && token.lemma === segment && token.conjugationType !== "特殊・タ"
      && noun(left) && left.tag !== "非自立"
      && (!right?.isWordLike || right.tag === "終助詞" || right.segment === "と");
    const dependent = noun(token) && tag === "非自立" && segment.length > 1 && (flags(token.lemma) & COMMON)
      && (left.pos === "連体詞" || left.tag === "連体化" || predicates.has(left.pos) || left.pos === "助動詞")
      && (right?.pos === "助詞" || right?.pos === "助動詞" || right?.lemma === "ない");
    const suffix = pos === "名詞" && tag === "接尾" && (flags(token.lemma) & WORD)
      && terms.some(term => term.end === start && term.recovery === "abbreviation" && /[0-9０-９]$/u.test(term.lemma));
    if ((!copular && !dependent && !suffix) || terms.some(term => term.start < end && term.end > start)) continue;
    if (!terms.some(term => term.end === start)) continue;
    terms.push({ start, end, kind: "word", lemma: copular ? "だ" : token.lemma,
      ...(copular && { grammar: true, glossContext: segment === "です" ? "politeCopula" : "plainCopula" }) });
  }
}

// Optimize the complete caption after compound and grammar recovery. Keep
// selected grammar, expressions and explicit component boundaries fixed.
function selectReadingSpans(text, ranked, starts, ends, flags) {
  const edges = [], preferred = [], anchors = [];
  for (const span of ranked) {
    if (!(span.kind === "word" || span.kind === "expression") || !span.lemma || span.end <= span.start
        || !starts.has(span.start) || !ends.has(span.end) || /\n/u.test(text.slice(span.start, span.end))) continue;
    if (!preferred.some(other => overlapsReading(span, other))) {
      preferred.push(span);
      const head = starts.get(span.start);
      const weakContraction = span.recovery === "spoken" && head.pos === "助動詞";
      // A selected abbreviation owns its digits even when they also fit a following counter.
      if (!weakContraction && (span.priority === undefined || span.kind === "expression" || span.grammar
          || span.verb || span.recovery === "compound" || span.recovery === "abbreviation"
          || (span.recovery === "affix" && head.pos === "接頭詞")
          || head.pos === "助詞" || head.tag === "固有名詞")) anchors.push(span);
    }
    (edges[span.start] ??= []).push(span);
  }
  if (preferred.length === ranked.length || anchors.length === preferred.length) return preferred;
  // scores[i] is the best suffix beginning at UTF-16 offset i. Skipping
  // a character scores zero. Only tokenizer-aligned edges can be selected.
  const scores = new Float64Array(text.length + 1);
  const choices = [];
  for (let start = text.length - 1; start >= 0; start--) {
    scores[start] = scores[start + 1];
    if (!edges[start]) continue;
    const first = starts.get(start);
    for (const span of edges[start]) {
      const current = preferred.includes(span);
      const last = ends.get(span.end);
      // A connective copula alone adds no lookup to the same noun.
      if (!current && noun(first) && first.tag !== "形容動詞語幹"
          && span.kind === "word" && span.inflected && !span.verb && !span.grammar
          && connectiveCopula(last)
          && preferred.some(other => other.start === start && other.end === last.index && other.lemma === span.lemma)) continue;
      if (!current && (anchors.some(other => overlapsReading(span, other))
          || /[^\p{L}\p{M}\p{N}]/u.test(text.slice(start, span.end)) || (last.pos === "助詞" && !teConnector(last))
          || first.pos === "助詞" || first.pos === "助動詞"
          || (span.verb && first.pos === "形容詞" && last.pos === "助動詞" && !span.inflected))) continue;
      const length = span.end - start;
      const common = span.common || (flags(span.lemma) & COMMON);
      const confidence = Number.isFinite(span.probability) ? span.probability : 0.6;
      // Weight by source length, using a small coverage reward and lexical evidence.
      let value = 0.25 + confidence + (common ? 0.12 : 0);
      if (span.verb && predicates.has(first.pos) && first.lemma === span.lemma) value += 0.12;
      if (span.recovery === "spoken" && first.pos === "助動詞") value -= 0.5;
      // A prefix stranded before a particle often belongs to a longer dictionary word.
      if (last.pos === "接頭詞" && common && length > last.segment.length) value += 0.45;
      if (first.pos === "接頭詞" && !common) value -= 0.18;
      // Switching away from a known segmentation needs a clear advantage.
      const total = scores[span.end] + Math.max(0.01, value) * length + (current ? 0.5 : 0);
      if (total > scores[start]) {
        scores[start] = total;
        choices[start] = span;
      }
    }
  }
  const selected = [];
  for (let i = 0; i < text.length;) {
    const span = choices[i];
    if (span) selected.push(span);
    i = span?.end ?? i + 1;
  }
  return selected;
}

// Some tokenizers attach the following question/exclamation mark to a stretch
// as a single unknown noun. Keep both offsets available for lookup.
function splitStretches(tokens, flags) {
  const result = [];
  for (const token of tokens) {
    const previous = result.at(-1);
    if (token.segment === "ぃ" && previous?.pos === "形容詞" && adjacent(previous, token)
        && previous.lemma === previous.segment + "い" && (flags(previous.lemma) & ADJECTIVE)) {
      result[result.length - 1] = { ...previous, segment: previous.segment + token.segment, end: token.end,
        reading: previous.reading + token.segment };
      continue;
    }
    const wave = /^([〜～]+)([!?？！…。、]+)$/u.exec(token.segment);
    if (!wave || token.reading || !previous
        || (previous.segment.length === 1 && !han.test(previous.segment) && previous.segment !== "ぃ")
        || (previous.tag !== "固有名詞"
        && !(flags(previous.segment) & COMMON) && !previous.segment.endsWith("ぃ"))) {
      result.push(token);
      continue;
    }
    const boundary = token.index + wave[1].length;
    result.push(...wave.slice(1).map((segment, i) => ({ ...token, segment, lemma: segment,
      index: i ? boundary : token.index, end: i ? token.end : boundary, pos: "記号", tag: "一般", isWordLike: false, separatedStretch: i === 0 })));
  }
  return result;
}

// Preserve productive long vowels and existing lexical readings. Only infer
// a missing sound at a pause, with dictionary support for the resulting word.
function refineExpressiveForms(text, terms, starts, ends, flags) {
  if (!/[～〜ーっぃ]/u.test(text)) return;
  for (const [i, term] of terms.entries()) {
    const { start, end } = term, head = starts.get(start);
    if (term.grammar || term.glossContext || (term.verb && head.pos !== "形容詞") || term.recovery === "name" || head.episodeName) continue;
    const word = text.slice(start, end);
    if (!/^[ぁ-ゖァ-ヶー]{2,}$/u.test(word)) continue;
    const stretch = /^[～〜]+/u.exec(text.slice(end))?.[0] ?? "";
    const stop = end + stretch.length;
    if (!/^(?:$|[\s、。！？!?…」』”])/u.test(text.slice(stop))) continue;
    let lemma = word;
    if (/^([ァ-ヶ]+)\1ー+$/u.test(word) && !flags(word)) {
      lemma = word.replace(/ー+$/u, "");
    } else if (/[ゃゅょ]っ$/u.test(word) && !flags(word) && head.pos !== "動詞") {
      lemma = word + "と";
    } else if (word.endsWith("ぃ") && head.pos === "形容詞" && head.lemma === word.slice(0, -1) + "い") {
      lemma = head.lemma;
    } else if (word.endsWith("ぃ") && !(flags(word) & COMMON)) {
      // A colloquial /i/ sound can replace the final /ui/ of an adjective.
      const row = "いきぎしじちぢにひびぴみり".indexOf(word.at(-2));
      if (row < 0) continue;
      lemma = word.slice(0, -2) + "うくぐすずつづぬふぶぷむる"[row] + "い";
      if (!(flags(lemma) & ADJECTIVE)) continue;
    } else if (!stretch || term.lemma !== word || !(head.pos === "感動詞" || head.pos === "接頭詞"
        || head.tag === "形容動詞語幹" || (head.tag === "代名詞" && word.startsWith("ど"))
        || (noun(head) && starts.get(end)?.separatedStretch && /^([ァ-ヶ]+)\1$/u.test(word)))) {
      continue;
    }
    if (!(flags(lemma) & COMMON) || !ends.has(stop) || terms.some(t => t !== term && t.start < stop && t.end > start)) continue;
    terms[i] = { ...term, end: stop, lemma, recovery: "spoken", spokenType:
      flags(lemma) & ADJECTIVE ? "I-adjective" : head.tag === "代名詞" ? "Pronoun"
        : word.endsWith("っ") ? "Adverb" : noun(head) || head.pos === "接頭詞" ? "Noun" : wordTypes.get(head.pos) };
  }
}

export function readingParts(text, tokens, ranked, toRomaji, includeMasteryReading = false, flags = () => 0) {
  const starts = new Map(tokens.map(token => [token.index, token]));
  const ends = new Map(tokens.map(token => [token.end, token]));
  const terms = selectReadingSpans(text, ranked, starts, ends, flags);
  // The ranker can stop at ない before another verb such as ください.
  // Include an unclaimed connective で without absorbing the next verb.
  for (const [i, term] of terms.entries()) {
    const last = ends.get(term.end), de = starts.get(term.end);
    if (last?.segment === "ない" && last.pos === "助動詞" && de?.segment === "で" && teConnector(de)
        && starts.get(de.end)?.pos === "動詞" && !terms.some(other => other.start === de.index)) {
      terms[i] = { ...term, end: de.end };
    }
  }
  fillParticleGaps(text, tokens, terms, starts, ends);
  fillGrammarGaps(tokens, terms, starts, ends, flags);
  refineExpressiveForms(text, terms, starts, ends, flags);
  const result = [];
  let cursor = 0;
  for (const term of terms.sort((a, b) => a.start - b.start)) {
    if (term.start > cursor) result.push({ units: pronunciationUnits(tokens, text, cursor, term.start, toRomaji) });
    const covered = tokens.filter(token => token.index >= term.start && token.end <= term.end);
    const [head] = covered;
    const written = text.slice(term.start, term.end);
    const following = starts.get(term.end);
    const base = lookupLemma(term, covered, written, flags, ends.get(term.start), following, starts.get(following?.end));
    const potentialBase = !term.grammar && head.pos === "動詞" && head.conjugationType === "一段"
      && covered.every((token, i) => i === 0 || attachesToPredicate(covered[i - 1], token))
      && godanPotentialBase(head.lemma, flags);
    const potential = potentialBase && (base === head.lemma || base === potentialBase) ? potentialBase : undefined;
    const lemma = potential || base;
    const normalizedPronoun = lemma !== written && katakanaPronouns.get(written) === lemma;
    const grammar = wordGrammar(term, covered, text.slice(term.end));
    if (potential) {
      grammar.type = "Godan verb";
      if (covered.length === 1 && head.conjugationForm === "連用形" && clauseEnd(starts.get(term.end))) {
        grammar.form = "Imperative";
        grammar.glossForm = "imperative";
      } else {
        if (grammar.form === "Dictionary form" || grammar.glossForm === "nonpast") grammar.glossForm = "potential";
        else if (["negative", "past", "past-negative"].includes(grammar.glossForm)) grammar.glossForm = "potential-" + grammar.glossForm;
        else grammar.glossConstructions = ["ability"];
        grammar.form = grammar.form && grammar.form !== "Dictionary form" ? `Potential · ${grammar.form.toLowerCase()}` : "Potential";
      }
    }
    const glossContext = term.glossContext ?? (lemma === "どうする" ? "howToProceed"
      : contextualGrammar(covered, ends.get(term.start), starts.get(term.end), ends));
    const verb = (grammar.type === "Verb" || grammar.type?.endsWith(" verb")) && !glossContext;
    const stem = term.recovery === "verbalNoun" ? covered.find(t => t.pos === "動詞" && t.lemma === "する") : head;
    const stemEnd = potential && written === head.lemma && written.endsWith("る") ? term.end - 1 : stem?.end ?? term.end;
    const explainForm = verb && grammar.form && grammar.form !== "Dictionary form" && written !== lemma;
    const formation = explainForm || term.recovery === "prohibition"
      ? { role: "whole", stem: text.slice(term.start, stemEnd), ending: text.slice(stemEnd, term.end), form: grammar.form }
      : undefined;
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
      ...(formation && { formation }),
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

const nominalActivities = /^(?:探し|捜し|選び|集め|作り|巡り)$/u;
const actionNouns = /^(?:作業|練習|大会|試験|相談|発生|供給|悪化)$/u;
const compoundActions = /^(?:始める|続ける|直す|終える|終わる)$/u;
const overlapsReading = (a, b) => a.start < b.end && b.start < a.end;
const compoundNoun = token => token.pos === "名詞" && /^(?:一般|サ変接続|固有名詞)$/u.test(token.tag);

const boundAuxiliaries = new Map([
  ["くれる", ["てくれる", "receivingFavor"]], ["くださる", ["てくださる", "receivingFavor"]],
  ["もらう", ["てもらう", "requestingFavor"]], ["いただく", ["ていただく", "requestingFavor"]],
  ["あげる", ["てあげる", "givingFavor"]], ["やる", ["てやる", "givingFavor"]],
  ["みる", ["てみる", "trialAction"]], ["おく", ["ておく", "preparation"]],
  ["くる", ["てくる", "comingAction"]], ["いく", ["ていく", "goingAction"]],
  ["ゆく", ["ていく", "goingAction"]],
  ["ある", ["てある", "resultingState"]], ["いる", ["ている", "progressiveAspect"]],
  ["おる", ["ている", "progressiveAspect"]],
  ["しまう", ["てしまう", "completiveAspect"]],
]);

function boundEnding(text, tokens, i) {
  const previous = tokens[i - 1], first = tokens[i], next = tokens[i + 1];
  if (!adjacent(previous, first) || previous.separateAfter || previous.pos !== "動詞") return;
  const follows = adjacent(first, next) && !first.separateAfter;
  if (first.pos === "助動詞" && first.lemma === "ない" && previous.conjugationForm === "未然形") {
    if (first.segment === "ない" && follows && teConnector(next) && next.segment === "で") {
      return [next.end, "ないで", negativeUse(text.slice(next.end))];
    }
    const contracted = first.segment === "なきゃ";
    const conditional = first.segment === "なけれ" && follows && next.segment === "ば";
    if (!contracted && !conditional) return;
    const link = contracted ? first : next;
    const verb = tokens[i + (contracted ? 1 : 2)], negative = tokens[i + (contracted ? 2 : 3)];
    if (adjacent(link, verb) && /^(?:なら|いけ)$/.test(verb.segment) && adjacent(verb, negative)
        && negative.segment === "ない" && negative.pos === "助動詞") {
      return [negative.end, "なければならない", "obligation"];
    }
    if (contracted && (!follows || symbols.has(next.pos) || next.pos === "助詞" || next.pos === "接続詞")) {
      return [first.end, "なければならない", "obligation"];
    }
    return;
  }
  if (!previous.conjugationForm?.startsWith("連用")) return;
  const connector = teConnector(first);
  if (connector && !follows) return;
  let j = connector ? i + 1 : i;
  const aux = tokens[j];
  if (aux.pos !== "動詞" || aux.tag !== "非自立") return;
  let meaning;
  if (connector) {
    meaning = aux.segment === "ください" ? ["てください", "requestAction"] : boundAuxiliaries.get(aux.lemma);
  } else if (/^[とど]く$/.test(aux.lemma)) meaning = boundAuxiliaries.get("おく");
  else if (/^[てでとど]る$/.test(aux.lemma)) meaning = boundAuxiliaries.get("いる");
  else if (/^[ちじ][ゃま]う$/.test(aux.lemma)) meaning = boundAuxiliaries.get("しまう");
  if (!meaning) return;
  while (!tokens[j].separateAfter && adjacent(tokens[j], tokens[j + 1])) {
    const tail = tokens[j + 1];
    if (!attachesToPredicate(tokens[j], tail) || /^(?:だ|です|じゃん|なら)$/.test(tail.segment)) break;
    j++;
    if (teConnector(tail)) break;
  }
  if (tokens[j] === aux && (aux.end - first.index < 2 || /^(?:未然|連用タ)/.test(aux.conjugationForm))) return;
  return [tokens[j].end, ...meaning];
}

// Add a whole only at existing clickable boundaries. Never remove a useful
// lower lookup or displace another phrase to make room.
function layerExpressions(text, tokens, parts, phrases, flags) {
  if (tokens.length < 2) return;
  const boundaries = new Map([[0, 0]]);
  let offset = 0;
  for (const [i, part] of parts.entries()) {
    for (const unit of part.units) for (const piece of unit.parts) offset += piece.text.length;
    boundaries.set(offset, i + 1);
  }
  function add(start, end, lemma, glossContext) {
    const a = boundaries.get(start), b = boundaries.get(end);
    if (a === undefined || b === undefined || b <= a + 1 || !parts[a].lemma || !parts[b - 1].lemma
        || phrases.some(p => overlapsReading(p, { start, end }))) return;
    const units = parts.slice(a, b).flatMap(p => p.units);
    phrases.push({ start, end, lookup: { lemma, type: "Grammar expression", glossContext, units } });
  }
  for (const [i, first] of tokens.entries()) {
    const next = tokens[i + 1], third = tokens[i + 2];
    if (!next) break;
    if (first.tag === "格助詞" && first.segment === "に" && next.pos === "動詞" && adjacent(first, next)
        && adjacent(next, third) && third.tag === "非自立" && third.segment === "てる") {
      const lemma = "に" + next.segment + "ている";
      const before = tokens[i - 1];
      // A time complement normally describes a scheduled decision.
      if (before && before.tag !== "副詞可能" && before.tag !== "数" && before.subtype !== "助数詞"
          && (flags(lemma) & EXPRESSION)) add(first.index, third.end, lemma);
    }
    if (first.pos === "連体詞" && first.segment === "そんな"
        && /^(?:こと|事)$/u.test(next.segment) && adjacent(first, next)) {
      const negative = third?.segment === "は" ? tokens[i + 3] : third;
      if (negative?.lemma === "ない" && negative.pos === "形容詞"
          && !/\s/u.test(text.slice(first.index, negative.end))) {
        add(first.index, negative.end, first.segment + "ことはない", "denySuggestion");
      }
    }
    if (noun(first) && first.segment.length > 1 && next.pos === "動詞" && next.tag === "自立"
        && next.segment === next.lemma && /^[ 　]*$/u.test(text.slice(first.end, next.index))) {
      const lemma = first.segment + "を" + next.lemma;
      if (flags(lemma) & EXPRESSION) add(first.index, next.end, lemma);
    }
  }
}

// If a dictionary expression already occupies the whole lower line, lift it
// intact only when each independently useful component has a safe reading.
function exposeObjectPhrases(text, tokens, parts, phrases, flags, toRomaji, includeMasteryReading) {
  let end = 0;
  for (const [index, whole] of parts.entries()) {
    const start = end;
    for (const unit of whole.units) for (const piece of unit.parts) end += piece.text.length;
    if (whole.type !== "Expression" || !whole.lemma?.includes("を") || !(flags(whole.lemma) & EXPRESSION)
        || phrases.some(p => overlapsReading(p, { start, end }))) continue;
    const local = tokens.filter(t => t.index >= start && t.end <= end)
      .map(t => ({ ...t, index: t.index - start, end: t.end - start }));
    const [object, marker, verb] = local;
    if (local.length !== 3 || !noun(object) || marker.segment !== "を" || marker.tag !== "格助詞"
        || verb.pos !== "動詞" || verb.tag !== "自立" || !(flags(object.lemma) & COMMON)
        || !(flags(verb.lemma) & COMMON) || object.lemma + "を" + verb.lemma !== whole.lemma) continue;
    const terms = [object, verb].map(t => ({ start: t.index, end: t.end, kind: "word", lemma: t.lemma }));
    const lower = readingParts(text.slice(start, end), local, terms, toRomaji, includeMasteryReading, flags);
    if (lower.length !== 3 || lower.some(p => !p.lemma)) continue;
    phrases.push({ start, end, lookup: whole });
    parts.splice(index, 1, ...lower);
    end = start + object.end;
  }
}

function layerNamedGroups(text, tokens, parts, phrases, visible, flags, toRomaji) {
  for (const [i, head] of tokens.entries()) {
    if (!noun(head)) continue;
    const start = head.index, group = visible.get(start);
    if (!group?.lemma || group.end - start <= 2 || !text.startsWith("たち", group.end - 2)) continue;
    const { end, part } = group;
    const written = text.slice(start, end), stem = written.slice(0, -2), split = end - 2;
    const suffix = tokens[i + 1], fused = head.end === end && head.tag === "一般" && !head.reading;
    if (!fused && !(head.end === split && !head.separateAfter && suffix?.index === split
        && suffix.end === end && suffix.tag === "接尾")) continue;
    if (group.lemma !== written || flags(written) || !possibleNickname(head, stem, flags)
        || phrases.some(p => overlapsReading(group, p))) continue;
    const units = fused ? [{ parts: [{ text: stem }], romaji: toRomaji(stem) }]
      : pronunciationUnits([head], text, start, split, toRomaji);
    phrases.push({ start, end, lookup: { lemma: written, type: "Expression", glossContext: "namedGroup", units: part.units } });
    parts.splice(parts.indexOf(part), 1, { lemma: stem, type: "Proper name", units },
      { lemma: "たち", type: "Group suffix", glossContext: "groupSuffix",
        units: [{ parts: [{ text: "たち" }], romaji: toRomaji("たち") }] });
  }
}

function layerConfirmations(text, tokens, parts, phrases, visible, toRomaji) {
  for (const [i, head] of tokens.entries()) {
    if (!copula(head) || head.segment !== head.lemma || head.conjugationType === "特殊・タ") continue;
    const start = head.index, group = visible.get(start), previous = tokens[i - 1];
    // A stranded copula can still belong to an explanatory んだ or のです.
    if (!group || (previous?.tag === "非自立" && previous.end === start && /^[んの]$/u.test(previous.segment))) continue;
    const yo = tokens[i + 1], ne = tokens[i + 2], after = tokens[i + 3];
    if (yo?.segment !== "よ" || ne?.segment !== "ね" || yo.tag !== "終助詞" || ne.tag !== "終助詞"
        || !adjacent(head, yo) || !adjacent(yo, ne) || head.separateAfter || yo.separateAfter
        || (after?.isWordLike && adjacent(ne, after)) || phrases.some(p => overlapsReading({ start, end: ne.end }, p))) continue;
    const whole = group.end === ne.end;
    if (!whole && (group.end !== head.end || visible.get(yo.index)?.end !== yo.end || visible.get(ne.index)?.end !== ne.end)) continue;
    const component = (t, type, glossContext) => ({ lemma: t.segment, type, glossContext,
      units: pronunciationUnits([t], text, t.index, t.end, toRomaji) });
    const lower = [component(head, "Copula", head.segment === "です" ? "politeCopula" : "plainCopula"),
      component(yo, "Particle", "assertion"), component(ne, "Particle", "agreement")];
    phrases.push({ start, end: ne.end, lookup: { lemma: whole && group.lemma ? group.lemma : "よね", type: "Grammar expression",
      glossContext: "confirmation", units: whole ? group.part.units : lower.flatMap(p => p.units) } });
    parts.splice(parts.indexOf(group.part), whole ? 1 : 3, ...lower);
  }
}

const endingForms = {
  ...negativeForms,
  obligation: "Obligation", requestAction: "Polite request", trialAction: "Trying an action",
  requestingFavor: "Receiving a favor", receivingFavor: "Receiving a favor", givingFavor: "Giving a favor",
  preparation: "Preparation", comingAction: "てくる form", goingAction: "ていく form",
  resultingState: "Resulting state", progressiveAspect: "ている form", completiveAspect: "Completion",
};

// Keep the two lower controls and their upper lookup linked by the actual
// spelling, including contractions and voiced endings such as でみる.
function linkVerbParts(whole, base, suffix, stem, ending, tail) {
  let form = endingForms[suffix.glossContext];
  if (!form || !(base.type === "Verb" || base.type?.endsWith(" verb"))) return;
  // An auxiliary can itself be inflected, as in 読んでいました.
  const auxiliary = tail.findIndex(t => t.pos === "動詞" && t.tag === "非自立");
  const grammar = auxiliary >= 0 ? wordGrammar({}, tail.slice(auxiliary), "") : {};
  if (grammar.form && /^(?:Plain|Polite) /u.test(grammar.form)) form += ` · ${grammar.form.toLowerCase()}`;
  const formation = { stem, ending, form };
  base.formation = { ...formation, role: "stem" };
  suffix.formation = { ...formation, role: "ending" };
  whole.formation = { ...formation, role: "whole" };
  if (whole.lemma !== base.lemma) return;
  whole.type = base.type;
  if (!whole.form || whole.form === "Continuative stem" || whole.form === "Dictionary form") whole.form = form;
  if (base.lemmaParts) whole.lemmaParts = base.lemmaParts;
  if (base.masteryReading) whole.masteryReading = base.masteryReading;
  const context = suffix.glossContext;
  if (Object.hasOwn(negativeForms, context)) {
    whole.glossForm = context;
  } else if (context === "requestAction" || context === "obligation") {
    whole.glossForm = context;
  } else {
    const auxiliaryConstructions = grammar.glossConstructions ?? [];
    if (context === "progressiveAspect" && auxiliaryConstructions.includes("ambiguousVoice")) {
      whole.glossConstructions = [...(base.glossConstructions ?? []), "continuingAbility"];
    } else {
      whole.glossConstructions = [...(base.glossConstructions ?? []), context, ...auxiliaryConstructions];
    }
    whole.glossForm = grammar.glossForm ?? "nonpast";
  }
}

// Preserve a selected predicate above its lexical head and bound ending.
function layerEndings(text, tokens, parts, phrases, ranked, toRomaji, includeMasteryReading, flags, visible) {
  const groups = [...visible.values()];
  const byEnd = new Map(groups.map(group => [group.end, group]));
  const separate = [];
  for (const group of groups) {
    const { start, end, part } = group;
    const tail = visible.get(end);
    if (part.glossContext === "explanatoryCopula" && tail?.lemma === "から"
        && /^な?[んの]です$/u.test(text.slice(start, end))
        && !phrases.some(p => overlapsReading({ start, end: tail.end }, p))) {
      phrases.push({ start, end: tail.end, lookup: { lemma: "のだから", type: "Grammar expression",
        glossContext: "copularCause", units: [...part.units, ...tail.part.units] } });
    }
    if (!["explanatoryQuestion", "explanatoryCopula"].includes(part.glossContext)
        || phrases.some(phrase => overlapsReading(group, phrase))) continue;
    if (!/^(?:な?[んの]ですか|なのか|な?の[よね])$/u.test(text.slice(start, end))) continue;
    const particle = tokens.find(token => token.index === end - 1 && token.pos === "助詞");
    if (!particle) continue;
    const sense = particle.segment === "か" ? "question" : particleSenses.get(particle.segment);
    phrases.push({ start, end, lookup: part });
    parts.splice(parts.indexOf(part), 1, {
      lemma: "のだ", type: "Grammar expression", glossContext: "explanatoryCopula",
      units: pronunciationUnits(tokens, text, start, particle.index, toRomaji),
    }, {
      lemma: particle.segment, type: "Particle", glossContext: sense,
      units: pronunciationUnits(tokens, text, particle.index, end, toRomaji),
    });
  }
  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i], next = tokens[i + 1], previous = tokens[i - 1];
    // A connective copula can start a polite expression whose tail already has a lookup.
    if (connectiveCopula(token) && !token.separateAfter && adjacent(token, next) && next.pos === "助動詞") {
      const gap = visible.get(token.index), lower = visible.get(token.end);
      if (!gap || gap.lemma || gap.end !== token.end || lower?.part.type !== "Expression"
          || !tokens.some(t => t.end === lower.end && t.conjugationType === "特殊・マス")) continue;
      const whole = ranked.find(span => span.start === token.index && span.end === lower.end
        && span.kind === "expression" && (span.grammar || span.recovery === "particle"));
      if (!whole || phrases.some(phrase => overlapsReading(phrase, whole))) continue;
      phrases.push({ start: token.index, end: lower.end, lookup: { lemma: "である", type: "Grammar expression",
        glossContext: "politeCopula", units: [...gap.part.units, ...lower.part.units] } });
      continue;
    }
    if (token.segment === "の" && token.tag === "非自立" && adjacent(previous, token) && !previous.separateAfter
        && /^(?:動詞|形容詞|助動詞)$/.test(previous.pos) && adjacent(token, next)
        && /^(?:か|かい)$/.test(next.segment) && next.pos === "助詞") {
      const range = { start: token.index, end: next.end };
      const left = visible.get(token.index), right = visible.get(next.index);
      if (left?.lemma && right?.lemma && right.end === next.end && !phrases.some(phrase => overlapsReading(range, phrase))) {
        phrases.push({ ...range, lookup: { lemma: "のか", type: "Grammar expression",
          glossContext: "explanatoryQuestion", units: [...left.part.units, ...right.part.units] } });
      }
    }
    const ending = boundEnding(text, tokens, i);
    if (!ending) continue;
    const [end, lemma, glossContext] = ending;
    const start = tokens[i].index;
    const group = byEnd.get(end);
    // Some predicates are already split into a conditional and a negative.
    // Keep both and make the entire obligation available above them.
    if (glossContext === "obligation" && group?.start > start) {
      const first = byEnd.get(group.start);
      if (first?.lemma && first.start < start && group.lemma && !phrases.some(p => overlapsReading(p, { start: first.start, end }))) {
        phrases.push({ start: first.start, end, lookup: { lemma, type: "Grammar expression", glossContext,
          formation: { role: "whole", stem: text.slice(first.start, start), ending: text.slice(start, end), form: endingForms.obligation },
          glossForm: "obligation", conjugationLemma: first.lemma,
          units: [...first.part.units, ...group.part.units] } });
      }
      continue;
    }
    if (!group || group.start > start || phrases.some(phrase => overlapsReading(group, phrase))) continue;
    const lookup = { lemma, type: "Grammar expression", glossContext,
      units: pronunciationUnits(tokens, text, start, end, toRomaji) };
    const tail = [];
    for (let j = i; j < tokens.length && tokens[j].end <= end; j++) tail.push(tokens[j]);
    if (group.start === start) {
      const head = byEnd.get(start);
      if (group.part.lemma !== lemma && (group.part.lemma || !head?.lemma)) continue;
      Object.assign(group.part, lookup);
      // Aspect recovery may have produced two lower targets already.
      if (!head?.lemma || head.start !== previous.index || phrases.some(p => overlapsReading(p, head))) continue;
      separate.push({ head, group, tail });
      continue;
    }
    if (!group.part.lemma) continue;
    const head = ranked.find(span => span.start === group.start && span.end === start && span.verb);
    const first = tokens.find(token => token.index === group.start);
    if (!first) continue;
    const suru = previous.lemma === "する" && group.part.lemma.endsWith("する");
    if (!head && first.pos !== "動詞" && !suru) continue;
    const local = tokens.filter(token => token.index >= group.start && token.end <= start)
      .map(token => ({ ...token, index: token.index - group.start, end: token.end - group.start }));
    let term = head;
    if (suru) {
      term = { kind: "word", lemma: group.part.lemma, recovery: "verbalNoun" };
    } else if (first !== previous && token.lemma === "ない" && group.part.lemma.endsWith(previous.lemma)) {
      term = { kind: "expression", lemma: group.part.lemma, verb: true };
    } else if (first === previous || !head) {
      term = { kind: "word", lemma: first.lemma, verb: true };
    }
    const [base] = readingParts(text.slice(group.start, start), local,
      [{ ...term, start: 0, end: start - group.start }], toRomaji, includeMasteryReading, flags);
    if (!base?.lemma) continue;
    linkVerbParts(group.part, base, lookup, text.slice(group.start, start), text.slice(start, end), tail);
    phrases.push({ start: group.start, end, lookup: group.part });
    parts.splice(parts.indexOf(group.part), 1, base, lookup);
  }
  return separate;
}

export function readingLookups(text, { tokens, flags }, ranked, toRomaji, includeMasteryReading) {
  const compounds = [];
  for (let i = 0; i + 1 < tokens.length; i++) {
    const first = tokens[i], second = tokens[i + 1];
    if (!adjacent(first, second) || first.separateAfter || second.separateAfter
        || first.tag === "接尾" || second.tag === "接尾" || !((flags(first.lemma) & COMMON) && (flags(second.lemma) & COMMON))) continue;
    const surface = text.slice(first.index, second.end);
    const literalCompound = ranked.find(span => span.start === first.index && span.end === second.end && span.lemma === surface);
    const activity = compoundNoun(first) && nominalActivities.test(second.segment);
    const nounCompound = compoundNoun(first) && compoundNoun(second) && first.lemma !== second.lemma
      && /[\p{Script=Han}\p{Script=Katakana}]/u.test(surface)
      && ((flags(surface) & COMMON) || ((flags(surface) & WORD) && literalCompound) || actionNouns.test(second.lemma)
        || (literalCompound?.recovery === "compound" && first.segment.length > 1 && second.segment.length > 1
          && first.tag !== "固有名詞" && second.tag !== "固有名詞"
          && ranked.find(span => overlapsReading(span, literalCompound)) === literalCompound));
    const verbCompound = first.pos === "動詞" && first.tag === "自立" && first.conjugationForm === "連用形"
      && second.pos === "動詞" && compoundActions.test(second.lemma);
    if (!(activity || nounCompound || verbCompound)) continue;
    let tail = i + 1;
    while (verbCompound && adjacent(tokens[tail], tokens[tail + 1]) && !tokens[tail].separateAfter
        && (tokens[tail + 1].pos === "助動詞" || teConnector(tokens[tail + 1]))
        && attachesToPredicate(tokens[tail], tokens[tail + 1])) tail++;
    const end = tokens[tail].end;
    const range = { start: first.index, end };
    if (compounds.some(item => overlapsReading(range, item))) continue;
    if (!ranked.some(span => span.start >= range.start && span.end <= end)) continue;
    const established = ranked.find(span => span.start === range.start && span.end === end);
    const crossing = ranked.some(span => overlapsReading(range, span) && (span.start < range.start || span.end > end)
      && (span.grammar || span.common || span.quoteAfter || span.recovery === "predicatePhrase"));
    if (crossing) continue;
    const exact = { ...range, kind: "expression", lemma: verbCompound ? first.segment + second.lemma : surface,
      glossComponents: [first.lemma, second.lemma] };
    const whole = established ? { ...exact, ...established } : exact;
    const components = [
      { kind: "word", start: first.index, end: first.end, lemma: first.lemma },
      { kind: "word", start: second.index, end, lemma: second.lemma },
    ];
    const localTokens = tokens.slice(i, tail + 1).map(token => ({ ...token, index: token.index - range.start, end: token.end - range.start }));
    const lookup = readingParts(text.slice(range.start, end), localTokens,
      [{ ...whole, start: 0, end: end - range.start }], toRomaji, includeMasteryReading, flags)[0];
    compounds.push({ ...range, lookup, components });
    i = tail;
  }
  const terms = [...compounds.flatMap(item => item.components),
    ...ranked.filter(span => !compounds.some(item => overlapsReading(span, item)))];
  const parts = readingParts(text, tokens, terms, toRomaji, includeMasteryReading, flags);
  const phrases = compounds.map(({ start, end, lookup }) => ({ start, end, lookup }));
  const aspects = ranked.filter(span => span.recovery === "aspect");
  const visible = new Map();
  let start = 0, previousStart = 0;
  for (const [index, part] of parts.entries()) {
    const end = start + part.units.reduce((length, unit) =>
      length + unit.parts.reduce((size, piece) => size + piece.text.length, 0), 0);
    visible.set(start, { start, end, lemma: part.lemma, part });
    // Both words must already be selectable. Never detach も from a longer construction.
    const previous = parts[index - 1];
    if (previous?.glossContext === "additiveParticle" && (part.type === "I-adjective" || part.type === "Adverb")
        && /^(?:よし|良し)$/u.test(text.slice(start, end))) {
      const range = { start: previousStart, end };
      if (!phrases.some(phrase => overlapsReading(phrase, range))) {
        // The construction licenses an adjectival reading even if the
        // tokenizer selected the homophonous adverb.
        part.type = "I-adjective";
        phrases.push({ ...range, lookup: {
          lemma: "もよい", type: "Grammar expression", glossContext: "acceptableOption",
          units: [...previous.units, ...part.units],
        } });
      }
    }
    previousStart = start;
    start = end;
  }
  // The upper line needs boundaries shared with the visible groups.
  for (const aspect of aspects) {
    const auxiliary = visible.get(aspect.start);
    if (auxiliary?.end !== aspect.end || auxiliary.lemma !== aspect.lemma) continue;
    const whole = ranked.find(span => span.verb && span.end === aspect.end && span.start < aspect.start
      && span.kind === "expression" && span.common && visible.get(span.start)?.end === aspect.start);
    if (!whole || phrases.some(phrase => overlapsReading(phrase, whole))) continue;
    const offset = whole.start;
    const localTokens = tokens.filter(token => token.index >= offset && token.end <= whole.end)
      .map(token => ({ ...token, index: token.index - offset, end: token.end - offset }));
    const [lookup] = readingParts(text.slice(offset, whole.end), localTokens,
      [{ ...whole, start: 0, end: whole.end - offset }], toRomaji, includeMasteryReading, flags);
    phrases.push({ start: offset, end: whole.end, lookup });
  }
  const separate = layerEndings(text, tokens, parts, phrases, ranked, toRomaji, includeMasteryReading, flags, visible);
  layerNamedGroups(text, tokens, parts, phrases, visible, flags, toRomaji);
  layerConfirmations(text, tokens, parts, phrases, visible, toRomaji);
  exposeObjectPhrases(text, tokens, parts, phrases, flags, toRomaji, includeMasteryReading);
  layerExpressions(text, tokens, parts, phrases, flags);
  // Give an established expression such as に決まってる priority over
  // a generic aspect lookup on the same line.
  for (const { head, group, tail } of separate) {
    const { start, part: base } = head, { end, part: suffix } = group;
    if (phrases.some(p => overlapsReading(p, { start, end }))) continue;
    const whole = { lemma: base.lemma, units: [...base.units, ...suffix.units] };
    linkVerbParts(whole, base, suffix, text.slice(start, group.start), text.slice(group.start, end), tail);
    if (whole.formation) phrases.push({ start, end, lookup: whole });
  }
  // Transliteration of a stem ending in っ needs the next syllable.
  // The actual written kana and ruby stay on their original side of the split.
  if (text.includes("っ")) {
    const stems = new Set(tokens.filter(t => t.pos === "動詞" && t.segment.endsWith("っ")).map(t => t.end));
    let offset = 0;
    for (const [i, part] of parts.entries()) {
      for (const unit of part.units) for (const piece of unit.parts) offset += piece.text.length;
      const tail = part.units.at(-1), onset = parts[i + 1]?.units[0]?.romaji;
      if (stems.has(offset) && tail?.romaji && !tail.romaji.endsWith("t")
          && /^[てとち]/u.test(text[offset]) && /^(?:t|ch)/u.test(onset)) tail.romaji += "t";
    }
  }
  phrases.sort((a, b) => a.start - b.start);
  return { parts, ...(phrases.length && { phrases }) };
}
