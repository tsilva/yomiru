import { createRanker, referenceScore, spanExamples } from "../live-spans/ranker.mjs";
import { ADJECTIVAL_NOUN, COMMON } from "../live-spans/lexicon.mjs";
import { attachesToPredicate, peekCandidates } from "./morphology.mjs";

const kinds = ["particle", "compound", "affix", "name", "katakana", "quantity", "prohibition", "adjective", "grammar"];
const positions = ["名詞", "動詞", "助動詞", "助詞", "副詞", "形容詞", "感動詞", "接続詞", "連体詞", "接頭詞"];
const tags = ["一般", "固有名詞", "非自立", "代名詞", "サ変接続", "形容動詞語幹", "接尾", "数", "接続助詞"];
const katakana = /^[\p{Script=Katakana}ー]+$/u;
const textual = /[\p{L}\p{N}]/u;
const quantity = /[0-9０-９]+(?:[.．][0-9０-９]+)?(?:パーセント|[%％])|[0-9０-９]+時(?:[0-9０-９]+分)?(?:[0-9０-９]+秒)?|[0-9０-９]+(?:年|か月|カ月|時間|日|分|秒|人|回)(?:ぶり)?/gu;
const abbreviation = /(?:[A-ZＡ-Ｚ][.．]){2,}|[A-ZＡ-Ｚ]{1,4}[0-9０-９]+/gu;
const noun = token => token?.pos === "名詞" && !["数", "代名詞", "非自立", "接尾"].includes(token.tag);
const nameSuffix = token => token?.pos === "名詞" && token.tag === "接尾" && token.subtype === "人名";
const nounSuffix = token => token?.pos === "名詞" && token.tag === "接尾" && !nameSuffix(token) && token.segment !== "め";
const key = ({ start, end }) => `${start}:${end}`;

const predicate = token => token?.pos === "動詞" && token.tag === "自立";
const numeral = token => token?.tag === "数" && /^\p{Nd}+$/u.test(token.segment);
const lightVerb = token => token?.pos === "動詞" && /^(?:する|なさる|くださる)$/u.test(token.lemma);
const teForm = token => token?.tag === "接続助詞" && /^[てで]$/u.test(token.segment);
const aspectAuxiliary = token => token?.pos === "動詞" && token.tag === "非自立" && /^(?:いる|居る|ある|有る)$/u.test(token.lemma);
const contractedAspect = token => token?.pos === "動詞" && token.tag === "非自立" && /^(?:[てで]る|[ちじ][ゃま]う)$/u.test(token.lemma);
const imperativeSuffix = token => token?.segment === "なさい" && token.pos === "動詞" && token.tag === "非自立";
const attachedVerb = token => token?.pos === "動詞" && token.tag === "非自立"
  && !aspectAuxiliary(token) && !contractedAspect(token) && !imperativeSuffix(token);
const nominalizer = token => token?.tag === "非自立" && /^(?:の|こと|事)$/u.test(token.lemma);
const kana = /^[\p{Script=Hiragana}ー]+$/u;
const endsClause = token => !token || ["記号", "空白"].includes(token.pos) || token.tag === "終助詞";
const terminalParticle = token => token?.pos === "助詞" && token.tag?.includes("終助詞");
const copularConjunction = /^(?:だし|ですし|だが|ですが|だから|だけど|ですけど|なのに)$/u;
const dottedInitialism = /^(?:[A-ZＡ-Ｚ][.．]){2,}$/u;
const copulaForms = new Map([
  ["だ", "だ"], ["です", "です"], ["だろ", "だろう"], ["だろう", "だろう"],
  ["でしょ", "でしょう"], ["でしょう", "でしょう"],
]);
const copulaContinuations = new Map([
  ["だ:から", "copularCause"], ["だ:か", "explanatoryQuestion"],
  ["だ:っけ", "recallQuestion"], ["です:か", "explanatoryQuestion"],
]);
const effortVocalization = /^(?:[うぅウゥ]{2,}|[あぁアァ]{3,}|[えぇエェ]{3,}|[おぉオォ]{3,})[っッー]*$/u;

function recoverClauseEnding(token, previous, after, offer) {
  const withNa = token.segment === "な" && token.pos === "助動詞" && previous?.pos === "名詞";
  const linker = withNa ? after(token) : token;
  const followsPredicate = /^(?:動詞|形容詞|助動詞)$/u.test(previous?.pos ?? "") || teForm(previous);
  if ((withNa || followsPredicate) && /^[んの]$/u.test(linker?.segment ?? "")
      && (linker.tag === "非自立" || terminalParticle(linker))) {
    const tail = after(linker);
    const copula = tail?.pos === "助動詞" && copulaForms.get(tail.segment);
    const prefix = withNa ? "なの" : "の";
    if (copula) {
      const particle = after(tail);
      const continuation = copulaContinuations.get(`${copula}:${particle?.segment}`);
      const lemma = prefix + copula + (continuation ? particle.segment : "");
      const hint = continuation ?? (copula.endsWith("う") ? "explanatoryConjecture" : "explanatoryCopula");
      offer(token, continuation ? particle : tail, "clauseEnding", lemma, undefined, hint);
    } else if (terminalParticle(tail) && (/^[よね]$/u.test(tail.segment) || (withNa && tail.segment === "か"))) {
      const lemma = tail.segment === "よ" ? prefix + "だ" : prefix + tail.segment;
      offer(token, tail, "clauseEnding", lemma, undefined,
        tail.segment === "か" ? "explanatoryQuestion" : "explanatoryCopula");
    } else if (withNa && endsClause(tail)) {
      offer(token, linker, "clauseEnding", "なのだ", undefined, "explanatoryCopula");
    }
  }
  if (token.pos === "助動詞" && /^(?:でしょ|だろ)う?$/u.test(token.segment)) {
    offer(token, token, "clauseEnding", copulaForms.get(token.segment));
  }
  const negative = token.pos === "助詞" && token.segment === "じゃ" && after(token);
  if (negative?.pos === "助動詞" && negative.segment === "ない"
      && !/^[のん]$/u.test(previous?.segment ?? "")) {
    const particle = after(negative);
    if (terminalParticle(particle) && particle.segment === "か") {
      offer(token, particle, "clauseEnding", "ではないか");
    } else {
      offer(token, negative, "clauseEnding", "ではない");
    }
  }
}

function recoverGrammar(text, tokens, starts, ends, flags, add) {
  const after = token => token && starts.get(token.end);
  const before = token => token && ends.get(token.index);
  function offer(first, last, recovery, lemma, parts, glossContext) {
    const written = text.slice(first.index, last.end);
    add(first.index, last.end, recovery, {
      kind: "expression", grammar: true, lemma: lemma ?? written,
      ...(parts && { glossComponents: parts }), ...(glossContext && { glossContext }),
    });
  }
  for (const token of tokens) {
    const next = after(token), third = after(next);
    recoverClauseEnding(token, before(token), after, offer);
    if (token.pos === "助詞" && token.tag === "副助詞" && token.segment.length > 1 && (flags(token.lemma) & COMMON)) {
      offer(token, token, "adverbialParticle", token.lemma);
    }
    if (!next) continue;
    if (token.pos === "接頭詞" && token.tag === "数接続" && numeral(next)) {
      let last = next;
      while (numeral(after(last))) last = after(last);
      if (!nounSuffix(after(last))) offer(token, last, "grammarMarker", undefined, [token.lemma]);
    }
    if (token.lemma === "の" && next.tag === "非自立" && /^(?:はず|筈)$/u.test(next.lemma)) {
      offer(token, next, "grammarMarker", next.lemma);
    }
    if (next.lemma === "に" && ((next.tag === "副詞化"
        && (token.pos === "副詞" || token.tag === "形容動詞語幹"))
        || (next.pos === "助詞" && (token.pos === "副詞" || token.tag === "副詞可能")
          && (flags(text.slice(token.index, next.end)) & COMMON))
        || (token.tag === "非自立" && /^(?:ため|為|よう|様|とおり|通り)$/u.test(token.lemma)))) {
      offer(token, next, "grammarMarker", undefined, [token.lemma]);
    }
    // Group short dictionary-backed adjectival nouns with the attributive marker.
    if (token.pos === "名詞" && /^\p{Script=Han}$/u.test(token.segment) && next.lemma === "の"
        && next.tag === "連体化" && noun(third) && (flags(token.lemma) & (ADJECTIVAL_NOUN | COMMON)) === (ADJECTIVAL_NOUN | COMMON)) {
      add(token.index, next.end, "adnominal", { glossComponents: [token.lemma] });
    }
    if (token.tag === "代名詞" && next.lemma === "だ" && third?.lemma === "から" && third.tag === "接続助詞") {
      offer(token, third, "grammarMarker", undefined, [token.lemma, "だから"]);
    }
    if (token.tag === "非自立" && /^(?:ん|の)$/u.test(token.lemma) && next.segment === "じゃ"
        && third?.lemma === "ない" && third.pos === "助動詞") {
      const last = after(third)?.conjugationType === "特殊・タ" ? after(third) : third;
      offer(token, last, "grammarMarker", "のでは" + text.slice(third.index, last.end), ["のだ", "ではない"]);
    }
    if (/^(?:ばっか(?:り)?|ばかり|許り)$/u.test(token.segment) && token.pos === "助詞" && next.lemma === "だ") {
      const last = third?.conjugationType === "特殊・タ" ? third : next;
      offer(token, last, "grammarMarker", "ばかり");
    }
    if ((token.pos === "副詞" || (token.pos === "形容詞" && token.conjugationForm?.startsWith("連用")))
        && next.lemma === "する" && next.conjugationForm?.startsWith("命令")) {
      offer(token, next, "predicatePhrase", `${token.segment}する`, [token.lemma, next.lemma]);
    }
    if (predicate(token) && next.conjugationType === "特殊・タ" && nominalizer(third)) {
      const particle = after(third), paired = after(particle);
      if (particle?.lemma === "も" && predicate(paired)) {
        const past = after(paired), nominal = after(past), scope = after(nominal);
        if (past?.conjugationType === "特殊・タ" && nominalizer(nominal) && scope?.lemma === "も" && after(scope)?.lemma === "ない") {
          offer(token, particle, "predicatePhrase", token.lemma);
        }
      }
    }
    if ((noun(token) || nounSuffix(token)) && next.pos === "助詞"
        && ((next.lemma === "が" && third?.lemma === "ない" && third.pos === "形容詞")
          || (next.lemma === "に" && /^(?:欠ける|かける|乏しい|とぼしい)$/u.test(third?.lemma ?? "")))) {
      const head = nounSuffix(token) && noun(before(token)) ? before(token) : token;
      const subject = text.slice(head.index, token.end);
      if (flags(subject)) offer(head, third, "predicatePhrase", undefined, [subject, third.lemma]);
    }
  }
}

function recoverConstructions(text, tokens, all, starts, ends, flags, add, version) {
  function linked(index) {
    return tokens[index]?.end === tokens[index + 1]?.index ? tokens[index + 1] : undefined;
  }
  function verbEnd(index) {
    while (linked(index)?.pos === "助動詞") index++;
    return index;
  }
  function predicateEnd(index) {
    let tail;
    while ((tail = linked(index))) {
      const last = tokens[index];
      if (!(attachesToPredicate(last, tail) || imperativeSuffix(tail) || contractedAspect(tail)
          || (teForm(last) && (attachedVerb(tail) || aspectAuxiliary(tail))))) break;
      index++;
    }
    return index;
  }
  for (const [i, token] of tokens.entries()) {
    const next = linked(i), third = next && linked(i + 1);
    if (token.tag === "サ変接続" && lightVerb(next)) {
      let end = version >= 4 ? predicateEnd(i + 1) : verbEnd(i + 1);
      if (linked(end)?.lemma === "とく" && teForm(linked(end + 1))) end += 2;
      const prefix = ends.get(token.index);
      let head = token;
      while (katakana.test(head.segment) && katakana.test(ends.get(head.index)?.segment ?? "")) head = ends.get(head.index);
      const start = prefix?.pos === "接頭詞" && /^[おご御]$/u.test(prefix.segment) ? prefix.index : head.index;
      const stem = head === token ? token.lemma : text.slice(head.index, token.end);
      add(start, tokens[end].end, "verbalNoun", {
        lemma: `${stem}する`, verb: true, inflected: true, completePredicate: version >= 4 && end > i + 1,
      });
    }
    if (token.pos === "記号" && /^[A-ZＡ-Ｚ]$/u.test(token.segment) && noun(next) && textual.test(next.segment)) {
      add(token.index, next.end, "numberedNoun", { lemma: text.slice(token.index, next.end) });
    }
    if (predicate(token) && next) {
      if (version >= 4) {
        const end = predicateEnd(i);
        const tail = tokens[end];
        const request = imperativeSuffix(tail) || (teForm(tail) && ends.get(tail.index)?.lemma === "ない");
        let auxiliary = end;
        while (auxiliary > i && tokens[auxiliary].pos === "助動詞") auxiliary--;
        const aspect = auxiliary > i && (contractedAspect(tokens[auxiliary])
          || (aspectAuxiliary(tokens[auxiliary]) && teForm(tokens[auxiliary - 1])));
        if (request || aspect) {
          add(token.index, tail.end, "verbChain", { lemma: token.lemma, verb: true, inflected: true, completePredicate: true });
        }
      }
      if (teForm(next) && attachedVerb(third)) {
        add(token.index, tokens[verbEnd(i + 2)].end, "verbChain", { lemma: token.lemma, verb: true, inflected: true });
      }
      if (teForm(next) && third?.lemma === "ない" && teForm(linked(i + 2))) {
        add(token.index, linked(i + 2).end, "verbChain", { lemma: token.lemma, verb: true, inflected: true });
      }
      if (next.tag === "非自立" && /^(?:づらい|にくい|やすい)$/u.test(next.lemma)) {
        add(token.index, next.end, "verbChain", { lemma: `${token.segment}${next.lemma}`, verb: true, inflected: true });
      }
      const end = verbEnd(i);
      const nominal = linked(end), particle = nominal && linked(end + 1), following = particle && linked(end + 2);
      if (end > i && nominalizer(nominal) && particle?.lemma === "も" && following?.lemma === "ない") {
        add(token.index, following.end, "construction", { lemma: token.lemma, verb: true, inflected: true });
      }
    }
    if (token.pos === "連体詞" && nominalizer(next) && next.lemma === "の") {
      add(token.index, next.end, "construction", { kind: "expression", grammar: true });
    }
    if (token.lemma === "まで" && next?.lemma === "だ" && token.pos === "助詞") {
      add(token.index, tokens[verbEnd(i + 1)].end, "construction", { kind: "expression", grammar: true, lemma: "までだ" });
    }
    if (noun(token) && next?.lemma === "ない" && next.segment === "なし" && flags(token.lemma)) {
      add(token.index, next.end, "construction", { kind: "expression", grammar: true });
    }
    if (token.pos === "接頭詞" && /^\p{Script=Han}+$/u.test(token.segment) && noun(next) && noun(third)) {
      add(token.index, third.end, "compound");
    }
    if (token.tag === "固有名詞" && katakana.test(next?.segment ?? "")) {
      let end = i + 1;
      while (katakana.test(linked(end)?.segment ?? "") && linked(end).pos === "名詞") end++;
      add(token.index, tokens[end].end, "name");
    }
    if (numeral(token) && (nounSuffix(next) || next?.tag === "一般" && /^[\p{Script=Han}]$/u.test(next.segment))) {
      const ordinalStart = ends.get(token.index);
      const start = ordinalStart?.tag === "数接続" ? ordinalStart.index : token.index;
      add(start, next.end, "quantity", { lemma: text.slice(start, next.end) });
      if (nounSuffix(third) && third.lemma === "ぶり") add(start, third.end, "quantity");
      if (ordinalStart?.tag === "数接続" && noun(third)) {
        add(start, third.end, "numberedNoun", { lemma: text.slice(start, third.end) });
        if (noun(linked(i + 2))) {
          const end = linked(i + 2).end;
          add(start, end, "numberedNoun", { lemma: text.slice(start, end) });
        }
      }
      const suffix = ends.get(start), head = suffix && ends.get(suffix.index);
      if (nounSuffix(next) && nounSuffix(suffix) && noun(head)) {
        add(head.index, next.end, "numberedNoun", { lemma: text.slice(head.index, next.end) });
      }
    }
  }
  for (const { index, 0: spelling } of text.matchAll(abbreviation)) {
    const end = index + spelling.length;
    if (starts.has(index) && ends.has(end)) add(index, end, "abbreviation", { lemma: spelling });
  }
  // Expressive lengthening can split a familiar kana word into several tokens.
  for (const { index, 0: spelling } of text.matchAll(/(?=[\p{Script=Hiragana}ー]{4,8})[\p{Script=Hiragana}ー]+/gu)) {
    const end = index + spelling.length;
    for (let start = index; start < end; start++) {
      if (!starts.has(start)) continue;
      for (let stop = start + 4; stop <= Math.min(end, start + 8); stop++) {
        if (!ends.has(stop)) continue;
        const written = text.slice(start, stop);
        if (flags(written)) continue;
        const lemma = written.replace(/(?<=.)[ーっ](?=.)/u, "");
        if (written !== lemma && (flags(lemma) & COMMON) && starts.get(start).end < stop) {
          add(start, stop, "spoken", { lemma });
        }
      }
    }
  }
  for (const span of all) {
    const first = starts.get(span.start);
    if (span.kind === "grammar" && span.pattern === "implausibility" && predicate(first) && ends.has(span.end)) {
      add(span.start, span.end, "construction", { lemma: first.lemma, verb: true, inflected: true });
    }
  }
}

function recover(text, tokens, all, starts, ends, flags, clear, version) {
  const result = [];
  function add(start, end, recovery, extra = {}) {
    const surface = text.slice(start, end);
    if (!textual.test(surface) || /\n/u.test(surface) || !clear({ start, end })) return;
    result.push({ start, end, lemma: surface.normalize("NFKC"), kind: "word", score: 10, boundaries: 2, recovery, ...extra });
  }
  for (const [i, token] of tokens.entries()) {
    const next = tokens[i + 1];
    const properName = token.pos === "名詞" && token.tag === "固有名詞";
    const hasNameSuffix = version >= 4 && nameSuffix(next) && next.reading && token.end === next.index;
    if (hasNameSuffix
        && (properName || (noun(token) && !token.reading && token.segment.length >= 2
          && katakana.test(token.segment) && !flags(token.segment)))
        && !flags(text.slice(token.index, next.end)) && clear({ start: token.index, end: next.end })) {
      add(token.index, token.end, "name", { glossContext: "nameWithHonorific" });
      add(next.index, next.end, "honorific", { lemma: next.reading, glossContext: "nameSuffix" });
    } else if (properName) {
      add(token.index, token.end, "name");
      if (next?.pos === "名詞" && next.tag === "固有名詞" && token.end === next.index) add(token.index, next.end, "name");
    }
    if (token.pos === "名詞" && token.tag === "形容動詞語幹" && next?.lemma === "だ" && next.segment === "な" && token.end === next.index) {
      add(token.index, next.end, "adjective", { lemma: token.lemma, inflected: true });
    }
    if (token.pos === "接頭詞" && noun(next) && token.end === next.index) add(token.index, next.end, "affix");
    if (!noun(token)) continue;
    if (nounSuffix(next) && token.end === next.index) add(token.index, next.end, "affix");
    for (let j = i + 1; j < tokens.length && j <= i + 3; j++) {
      const current = tokens[j], tail = tokens[j + 1];
      if (!noun(current) || tokens[j - 1].end !== current.index) break;
      add(token.index, current.end, "compound");
      if (nounSuffix(tail) && current.end === tail.index) add(token.index, tail.end, "affix");
    }
  }
  for (const span of all) {
    const first = starts.get(span.start);
    if (!first || !ends.has(span.end) || !clear(span)) continue;
    const written = text.slice(span.start, span.end);
    if (span.kind === "unresolved" && written.length >= 3 && katakana.test(written)) add(span.start, span.end, "katakana");
    if (span.kind === "function" && written.length >= 2 && flags(written)
        && (first.pos === "助詞" || first.pos === "助動詞" || first.tag === "非自立")) {
      add(span.start, span.end, "particle", { kind: "expression", lemma: span.lemma });
    }
    if (span.kind === "grammar" && span.pattern === "prohibition" && written === written.trim()) {
      const lemma = written.replace(/ちゃ(?=(?:だめ|ダメ|駄目))/u, "ては")
        .replace(/じゃ(?=(?:だめ|ダメ|駄目))/u, "では").replace(/ダメ|駄目/u, "だめ");
      add(span.start, span.end, "prohibition", { kind: "expression", grammar: true, lemma });
    }
  }
  for (const match of text.matchAll(quantity)) {
    const end = match.index + match[0].length;
    if (starts.has(match.index) && ends.has(end)) add(match.index, end, "quantity");
  }
  if (version >= 3) recoverConstructions(text, tokens, all, starts, ends, flags, add, version);
  if (version >= 4) recoverGrammar(text, tokens, starts, ends, flags, add);
  return result;
}

export function quizPeekExamples(text, { tokens, candidates: all, flags }, version = 2) {
  const extended = version >= 3;
  const grammar = version >= 4;
  const { candidates, preferred, clear } = peekCandidates(text, tokens, all);
  const starts = new Map(tokens.map(token => [token.index, token]));
  const ends = new Map(tokens.map(token => [token.end, token]));
  const tokenIndices = new Map(tokens.map(({ index }, i) => [index, i]));
  const conditionals = [];
  const extra = recover(text, tokens, all, starts, ends, flags, clear, version);
  const particles = extra.filter(span => span.recovery === "adverbialParticle");
  const eligible = [...candidates, ...extra].filter(span => span.recovery !== "adverbialParticle"
    && starts.has(span.start) && ends.has(span.end)
    && (span.kind === "word" || span.kind === "expression") && (extended
      ? /^[\p{L}\p{N}]/u.test(text.slice(span.start, span.end)) : textual.test(text.slice(span.start, span.end))));
  const examples = spanExamples(text, eligible, tokens).map(({ span, features }) => {
    const first = starts.get(span.start), last = ends.get(span.end), written = text.slice(span.start, span.end);
    const covered = tokens.slice(tokenIndices.get(first.index), tokenIndices.get(last.index) + 1);
    const previous = ends.get(span.start);
    if (span.common && span.inflected && span.lemma === first.lemma && covered.length === 2
        && first.pos === "助動詞" && first.conjugationForm === "仮定形" && last.lemma === "ば"
        && first.end === last.index && (!previous || (previous.pos === "助詞" && previous.tag !== "接続助詞"))) {
      conditionals.push({ ...span, recovery: "conditional" });
    }
    const featuresForSpan = [
      ...features,
      ...kinds.map(kind => Number(span.recovery === kind)),
      ...positions.map(pos => Number(first.pos === pos)),
      ...positions.map(pos => Number(last.pos === pos)),
      ...tags.map(tag => Number(first.tag === tag)),
      ...tags.map(tag => Number(last.tag === tag)),
      Number(Boolean(flags(span.lemma))), Number(Boolean(flags(written))), Number(katakana.test(written)),
      Number(covered.length === 1), Math.min(4, covered.length) / 4,
      Number(covered.some(token => token.pos === "助詞")), Number(covered.some(token => token.pos === "接尾")),
      Number(covered.every(token => token.pos === "名詞")), Number(covered.some(token => token.tag === "固有名詞")),
      Number(first.lemma === span.lemma),
    ];
    if (extended) featuresForSpan.push(
      ...["verbalNoun", "verbChain", "construction", "numberedNoun", "abbreviation", "spoken"].map(kind => Number(span.recovery === kind)),
      Number(first.tag === "副詞可能"), Number(last.tag === "副詞可能"),
      Number(Boolean(flags(written) & COMMON)), Number(Boolean(flags(span.lemma) & COMMON)),
      Number(/^[\p{Script=Han}々]+$/u.test(written)), Number(/^[\p{Script=Katakana}ー]+\p{Script=Han}/u.test(written)),
      Number(/\p{Nd}/u.test(written)), Number(covered.some(token => token.tag === "数")),
      Number(covered.some(token => token.pos === "動詞" && token.tag === "非自立")),
      Number(covered.some(token => token.pos === "名詞" && token.tag === "サ変接続")),
      Number(covered.some(token => token.pos === "接頭詞")),
      Number(first.tag === "接尾"), Number(last.tag === "接尾"),
      Number(all.some(item => item.start === span.start && item.end === span.end && item.kind === "grammar")),
    );
    if (grammar) {
      const following = starts.get(span.end);
      featuresForSpan.push(
        Number(span.recovery === "grammarMarker"), Number(span.recovery === "predicatePhrase"),
        Number(covered.length > 1 && kana.test(last.segment) && /\p{Script=Han}/u.test(written)),
        Number(endsClause(following)),
        Number(covered.length > 1 && covered.every(token => token.pos === "名詞" && Boolean(flags(token.lemma) & COMMON))),
        Number(last.tag === "副詞化"), Number(covered.some(token => token.conjugationForm?.startsWith("命令"))),
        Number(covered.every(token => token.pos === "名詞") && covered.some(token => katakana.test(token.segment))),
        Number(previous?.pos === "記号" && /^[A-ZＡ-Ｚ]$/u.test(previous.segment)),
      );
    }
    return { span, features: featuresForSpan, covered };
  });
  const completePredicates = extra.filter(span => span.completePredicate)
    .sort((a, b) => (b.end - b.start) - (a.end - a.start));
  return {
    examples,
    particles,
    preferred: [...extra.filter(span => span.recovery === "clauseEnding"), ...preferred,
      ...extra.filter(span => span.recovery === "honorific" || span.glossContext === "nameWithHonorific"),
      ...completePredicates, ...conditionals],
  };
}

function ambiguityPenalty(span, written, first, last, following, flags) {
  if (span.recovery === "compound" && !flags(written)) {
    // The tokenizer may read a copula plus conjunction as a homographic noun.
    if (copularConjunction.test(last.segment)) return 0.4;
    const nominalPredicate = following?.tag === "終助詞"
      || (last.tag === "サ変接続" && katakana.test(first.segment) && endsClause(following));
    if (first.end === last.index && nominalPredicate
        && katakana.test(first.segment) !== katakana.test(last.segment)
        && (flags(first.lemma) & COMMON) && (flags(last.lemma) & COMMON)) return 0.32;
  }
  if (!span.recovery && !span.common && !span.inflected && first.pos === "名詞"
      && first.end === last.index && last.tag === "格助詞" && (flags(first.lemma) & COMMON)) return 0.1;
  return 0;
}

function studyPeekFilter(text, { tokens, flags }, starts, ends) {
  return (span, covered) => {
    if (span.recovery === "clauseEnding") return true;
    const first = starts.get(span.start), last = ends.get(span.end);
    if (!first || !last) return true;
    covered ??= tokens.filter(token => token.index >= span.start && token.end <= span.end);
    const previous = ends.get(span.start), following = starts.get(span.end);
    const written = text.slice(span.start, span.end);
    if (effortVocalization.test(written) && endsClause(following)) return false;
    if (written.length <= 3) {
      const pronunciation = written.replace(/[ァ-ヶ]/gu, char => String.fromCharCode(char.charCodeAt(0) - 0x60));
      if (first === last && first.pos === "感動詞" && /^(?:うん|ううん)$/u.test(pronunciation)) {
        return !/^[?？]/u.test(text[span.end] ?? "");
      }
      // Short cries can be tagged as adverbs or as stems with no inflection to attach to.
      if (kana.test(pronunciation) && first === last && pronunciation.endsWith("っ") && (!first.conjugationType || !flags(first.lemma)
          || (endsClause(previous) && endsClause(following) && first.conjugationForm === "連用タ接続"))) return false;
      if (covered.every(token => token.pos === "感動詞" || token.pos === "フィラー")
          && (/^[あいうえおん]{1,3}$/u.test(pronunciation)
            || (pronunciation.length <= 2 && kana.test(pronunciation) && /[…‥]/u.test(text[span.end] ?? "")))) return false;
      if (endsClause(following) && (/^ん{2,3}$/u.test(pronunciation) || /^[はふ][ぁぅー]$/u.test(pronunciation))) return false;
    }
    if (covered.length > 1 && covered.every(terminalParticle)) return false;
    if (first.pos === "助動詞" && first.lemma === "です" && covered.length > 1 && covered.slice(1).every(terminalParticle)) return false;
    const afterPredicate = previous && ["動詞", "形容詞", "助動詞"].includes(previous.pos);
    if (afterPredicate && first.tag === "非自立" && /^[のん]$/u.test(first.lemma)
        && covered.slice(1).every(token => token.pos === "助動詞" || terminalParticle(token))) return false;
    if (first === last && first.tag === "非自立" && written === "もの" && previous?.pos === "動詞"
        && terminalParticle(following)) return false;
    if (previous?.pos === "助動詞" && /^(?:だ|です)$/u.test(previous.lemma)
        && first.tag === "接続助詞" && first.lemma === "から" && covered.slice(1).every(terminalParticle)) return false;
    return true;
  };
}

export function createQuizPeekRanker(model) {
  const extended = model.version === 3 || model.version === 4;
  const grammar = model.version === 4;
  if (!extended && model.version !== 2) {
    const rank = createRanker(model);
    return (text, { tokens, candidates: all }) => {
      const { candidates, preferred } = peekCandidates(text, tokens, all);
      return [...preferred, ...rank(text, candidates, tokens)];
    };
  }
  if (!Array.isArray(model.weights) || model.weights.length !== (grammar ? 126 : extended ? 117 : 97) || !model.weights.every(Number.isFinite)) {
    throw new TypeError(`Invalid version ${model.version} quiz ranker`);
  }
  return (text, analysis) => {
    const { examples, particles, preferred } = quizPeekExamples(text, analysis, model.version);
    const starts = new Map(analysis.tokens.map(token => [token.index, token]));
    const ends = new Map(analysis.tokens.map(token => [token.end, token]));
    const accepts = grammar ? studyPeekFilter(text, analysis, starts, ends) : () => true;
    const best = new Map();
    const spoken = [];
    const connectives = [];
    const extensions = [];
    for (const { span, features, covered } of examples) {
      if (!accepts(span, covered)) continue;
      if (extended && span.recovery === "spoken") spoken.push(span);
      const first = starts.get(span.start), last = ends.get(span.end);
      if (extended && span.recovery === "particle" && first === last && first.tag === "接続助詞") connectives.push(span);
      const probability = referenceScore(features, model.weights);
      const written = text.slice(span.start, span.end);
      if (grammar && ((probability >= 0.6 && ["verbalNoun", "numberedNoun"].includes(span.recovery))
          || ["grammarMarker", "adnominal"].includes(span.recovery) || (span.recovery === "predicatePhrase" && probability >= 0.33)
          || span.recovery === "spoken" || (span.recovery === "abbreviation" && dottedInitialism.test(written)))) {
        extensions.push({ ...span, probability });
      }
      const id = key(span);
      const cutoff = grammar ? 0.23 : extended ? 0.25 : 0.30;
      if (probability < cutoff || (best.has(id) && best.get(id).probability >= probability)) continue;
      // Among overlapping candidates, a modest length bonus helps keep complete phrases together.
      const lengthBonus = (grammar ? 0.05 : extended ? 0.04 : 0) * (span.end - span.start - 2);
      const penalty = grammar ? ambiguityPenalty(span, written, first, last, starts.get(span.end), analysis.flags) : 0;
      const priority = probability + lengthBonus - penalty;
      best.set(id, { ...span, probability, priority });
    }
    const ranked = [...best.values()].sort((a, b) => b.priority - a.priority);
    if (!extended) return [...preferred, ...ranked];
    const replacements = [...ranked, ...extensions].filter(candidate => (
      (candidate.probability >= 0.6 && ["verbalNoun", "quantity", "abbreviation"].includes(candidate.recovery))
      || (grammar && candidate.recovery === "predicatePhrase" && candidate.glossComponents && candidate.probability >= 0.55)
    ));
    const protectedSpans = preferred.filter(span => accepts(span) && !replacements.some(candidate => (
      candidate.start <= span.start && candidate.end >= span.end
      && (candidate.start < span.start || candidate.end > span.end)
    )));
    return [...protectedSpans, ...extensions.sort((a, b) => b.probability - a.probability),
      ...ranked, ...particles.filter(span => accepts(span)), ...connectives, ...spoken];
  };
}
