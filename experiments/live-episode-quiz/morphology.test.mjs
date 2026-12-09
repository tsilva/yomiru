import assert from "node:assert/strict";
import test from "node:test";
import wanakana from "../../stremio-web-extension/vendor/wanakana.min.js";
import { COMMON, EXPRESSION, VERBAL_NOUN } from "../live-spans/lexicon.mjs";
import { grammarPeeks, peekCandidates, readingParts as analyzeReading, refineDestinationVerbs,
  refineLightVerbBoundaries } from "./morphology.mjs";

const readingParts = (text, tokens, ranked) => analyzeReading(text, tokens, ranked, wanakana.toRomaji);
const partsOf = group => group.units.flatMap(unit => unit.parts);
const wordsOf = groups => groups.flatMap(group => group.units.map(unit => [
  unit.parts.map(part => part.text).join(""), unit.romaji,
]));

test("furigana aligns to the kanji on each side of written kana", () => {
  const text = "受け取った";
  const tokens = [{ index: 0, end: text.length, segment: text, reading: "うけとった" }];
  const [group] = readingParts(text, tokens, []);
  assert.deepEqual(partsOf(group), [
    { text: "受", reading: "う" },
    { text: "け" },
    { text: "取", reading: "と" },
    { text: "った" },
  ]);
  const ambiguous = "真中な川";
  const [uncertain] = readingParts(ambiguous, [
    { index: 0, end: ambiguous.length, segment: ambiguous, reading: "まなななかわ" },
  ], []);
  assert.deepEqual(partsOf(uncertain), [{ text: ambiguous }]);
});

test("romaji uses dictionary readings, particle pronunciation and source line breaks", () => {
  const text = "鳥は飛んだ。\n海へ";
  const tokens = [
    { segment: "鳥", reading: "とり", index: 0, end: 1, isWordLike: true },
    { segment: "は", pos: "助詞", index: 1, end: 2, isWordLike: true },
    { segment: "飛ん", reading: "とん", index: 2, end: 4, isWordLike: true },
    { segment: "だ", pos: "助動詞", index: 4, end: 5, isWordLike: true },
    { segment: "。", index: 5, end: 6 },
    { segment: "海", reading: "うみ", index: 7, end: 8, isWordLike: true },
    { segment: "へ", pos: "助詞", index: 8, end: 9, isWordLike: true },
  ];
  assert.deepEqual(wordsOf(readingParts(text, tokens, [])), [
    ["鳥", "tori"], ["は", "wa"], ["飛んだ", "tonda"], ["。", undefined],
    ["\n", undefined], ["海", "umi"], ["へ", "e"],
  ]);
  assert.deepEqual(wordsOf(readingParts("鳥は", tokens.slice(0, 2).map(token => ({ ...token, reading: undefined })), [])),
    [["鳥", undefined], ["は", "wa"]]);
});

test("keeps a noun, copula and sentence particle in distinct stacks within one lookup", () => {
  const text = "猫だぞ";
  const tokens = [
    { segment: "猫", reading: "ねこ", pos: "名詞", index: 0, end: 1, isWordLike: true },
    { segment: "だ", lemma: "だ", pos: "助動詞", index: 1, end: 2, isWordLike: true },
    { segment: "ぞ", pos: "助詞", tag: "終助詞", index: 2, end: 3, isWordLike: true },
  ];
  const parts = readingParts(text, tokens, [{ kind: "expression", start: 0, end: 3, lemma: text }]);
  assert.equal(parts.length, 1);
  assert.equal(parts[0].lemma, text);
  assert.deepEqual(wordsOf(parts), [["猫", "neko"], ["だ", "da"], ["ぞ", "zo"]]);
});

test("romaji separates a preceding particle and keeps the conditional in its clicked span", () => {
  const text = "本もなければ";
  const tokens = [
    { segment: "本", reading: "ほん", pos: "名詞", index: 0, end: 1, isWordLike: true },
    { segment: "も", pos: "助詞", index: 1, end: 2, isWordLike: true },
    { segment: "なけれ", pos: "助動詞", conjugationForm: "仮定形", index: 2, end: 5, isWordLike: true },
    { segment: "ば", pos: "助詞", lemma: "ば", index: 5, end: 6, isWordLike: true },
  ];
  const parts = readingParts(text, tokens, [{ kind: "word", start: 2, end: 6, lemma: "ない" }]);
  assert.deepEqual(wordsOf(parts), [["本", "hon"], ["も", "mo"], ["なければ", "nakereba"]]);
});

test("romaji keeps auxiliaries attached inside a span and separates text outside it", () => {
  const text = "聞かせた";
  const tokens = [
    { segment: "聞か", pos: "動詞", reading: "きか", index: 0, end: 2, isWordLike: true },
    { segment: "せ", pos: "動詞", tag: "接尾", lemma: "せる", index: 2, end: 3, isWordLike: true },
    { segment: "た", pos: "助動詞", index: 3, end: 4, isWordLike: true },
  ];
  const together = readingParts(text, tokens, [{ kind: "word", start: 0, end: 4, lemma: "聞く" }]);
  const separate = readingParts(text, tokens, [{ kind: "word", start: 0, end: 2, lemma: "聞く" }]);
  assert.deepEqual(wordsOf(together), [["聞かせた", "kikaseta"]]);
  assert.deepEqual(wordsOf(separate), [["聞か", "kika"], ["せた", "seta"]]);
});

test("normalizes dictionary forms while preserving the original pronunciation", () => {
  const adjective = [{
    segment: "強く", reading: "つよく", lemma: "強い", pos: "形容詞", conjugationForm: "連用テ接続",
    index: 0, end: 2, isWordLike: true,
  }];
  const strength = readingParts("強く", adjective, [{ kind: "word", start: 0, end: 2, lemma: "強く" }]);
  assert.equal(strength[0].lemma, "強い");
  assert.deepEqual(wordsOf(strength), [["強く", "tsuyoku"]]);

  const existential = [
    { segment: "い", lemma: "いる", pos: "動詞", index: 0, end: 1, isWordLike: true },
    { segment: "ない", lemma: "ない", pos: "助動詞", index: 1, end: 3, isWordLike: true },
  ];
  const [presence] = readingParts("いない", existential, [{ kind: "word", start: 0, end: 3, lemma: "いない" }]);
  assert.equal(presence.lemma, "いる");
  assert.equal(partsOf(presence).map(part => part.text).join(""), "いない");
});

test("uses morphological dictionary forms for exact-looking inflections and pronoun spellings", () => {
  const [picked] = readingParts("選んで", [
    { segment: "選ん", lemma: "選ぶ", reading: "えらん", pos: "動詞", index: 0, end: 2, isWordLike: true },
    { segment: "で", lemma: "で", pos: "助詞", tag: "接続助詞", index: 2, end: 3, isWordLike: true },
  ], [{ kind: "expression", start: 0, end: 3, lemma: "選んで" }]);
  assert.equal(picked.lemma, "選ぶ");
  assert.deepEqual(wordsOf([picked]), [["選んで", "erande"]]);

  function copulaLookup(tail, conjugationForm) {
    const text = "だっ" + tail;
    const [group] = readingParts(text, [
      { segment: "だっ", lemma: "だ", pos: "助動詞", index: 0, end: 2, isWordLike: true },
      { segment: tail, lemma: "た", pos: "助動詞", conjugationType: "特殊・タ", conjugationForm,
        index: 2, end: text.length, isWordLike: true },
    ], [{ kind: "expression", start: 0, end: text.length, lemma: text }]);
    return group.lemma;
  }
  assert.equal(copulaLookup("た", "基本形"), "だ");
  assert.equal(copulaLookup("たら", "仮定形"), "だったら");

  const [pronoun] = readingParts("ボク", [
    { segment: "ボク", lemma: "ボク", pos: "名詞", tag: "一般", index: 0, end: 2, isWordLike: true },
  ], [{ kind: "word", start: 0, end: 2, lemma: "ボク" }]);
  assert.equal(pronoun.lemma, "僕");
  assert.equal(pronoun.type, "Pronoun");
  assert.deepEqual(wordsOf([pronoun]), [["ボク", "boku"]]);
});

test("recovers a potential verb's base while preserving common standalone entries", () => {
  const godan = 1 << 5;
  const flags = word => ["泳ぐ", "売る"].includes(word) ? godan : word === "売れる" ? COMMON : 0;
  function parse(text, reading) {
    const [group] = analyzeReading(text, [{
      index: 0, end: text.length, segment: text, lemma: text, reading, pos: "動詞",
      conjugationType: "一段", conjugationForm: "基本形", isWordLike: true,
    }], [{ kind: "word", start: 0, end: text.length, lemma: text }], wanakana.toRomaji, true, flags);
    return group;
  }
  const swim = parse("泳げる", "およげる");
  assert.equal(swim.lemma, "泳ぐ");
  assert.equal(swim.glossForm, "potential");
  assert.equal(swim.masteryReading, "およぐ");
  assert.deepEqual(wordsOf([swim]), [["泳げる", "oyogeru"]]);
  assert.equal(parse("売れる", "うれる").lemma, "売れる");
  assert.equal(parse("避ける", "さける").lemma, "避ける");
});

test("keeps an attested particle and handles the inflected question about what to do", () => {
  const literalParticle = "ゆえに";
  const [particle] = analyzeReading(literalParticle, [
    { segment: literalParticle, lemma: literalParticle, pos: "助詞", index: 0, end: 3, isWordLike: true },
  ], [{ kind: "word", start: 0, end: 3, lemma: "ゆえる", inflected: true }],
  wanakana.toRomaji, false, word => word === literalParticle ? COMMON : 0);
  assert.equal(particle.lemma, literalParticle);

  const prefix = [
    { segment: "どう", lemma: "どう", pos: "副詞", index: 0, end: 2, isWordLike: true },
    { segment: "し", lemma: "する", pos: "動詞", index: 2, end: 3, isWordLike: true },
  ];
  const [question] = readingParts("どうした", [...prefix,
    { segment: "た", lemma: "た", pos: "助動詞", index: 3, end: 4, isWordLike: true },
  ], [{ kind: "word", start: 0, end: 4, lemma: "どうした" }]);
  assert.equal(question.lemma, "どうする");
  assert.equal(question.glossContext, "howToProceed");
  const [volitional] = readingParts("どうしよう", [prefix[0],
    { ...prefix[1], segment: "しよ", end: 4 },
    { segment: "う", lemma: "う", pos: "助動詞", index: 4, end: 5, isWordLike: true },
  ], [{ kind: "word", start: 0, end: 5, lemma: "どうしよう" }]);
  assert.equal(volitional.lemma, "どうする");
  const [manner] = readingParts("こうした", [
    { ...prefix[0], segment: "こう", lemma: "こう" }, prefix[1],
    { segment: "た", lemma: "た", pos: "助動詞", index: 3, end: 4, isWordLike: true },
  ], [{ kind: "word", start: 0, end: 4, lemma: "こうした" }]);
  assert.equal(manner.lemma, "こうする");
  const [why] = readingParts("どうして", [...prefix,
    { segment: "て", lemma: "て", pos: "助詞", tag: "接続助詞", index: 3, end: 4, isWordLike: true },
  ], [{ kind: "word", start: 0, end: 4, lemma: "どうして" }]);
  assert.equal(why.lemma, "どうして");
});

test("full dictionary expressions beginning with a particle get one peek", () => {
  const text = "資料によると変わる";
  const tokens = [
    { segment: "資料", pos: "名詞", index: 0, end: 2 },
    { segment: "に", pos: "助詞", index: 2, end: 3 },
    { segment: "よる", pos: "動詞", index: 3, end: 5 },
    { segment: "と", pos: "助詞", index: 5, end: 6 },
    { segment: "変わる", pos: "動詞", index: 6, end: 9 },
  ];
  const candidates = [
    { kind: "expression", start: 2, end: 5, lemma: "による" },
    { kind: "expression", start: 2, end: 6, lemma: "によると" },
    { kind: "expression", start: 2, end: 4, lemma: "によ" },
    { kind: "word", start: 3, end: 5, lemma: "よる" },
  ];
  const preferred = grammarPeeks(text, tokens, candidates);
  assert.deepEqual(preferred.map(span => span.lemma), ["によると", "による"]);
  const [, expression] = readingParts(text, tokens, [...preferred, candidates[3]]);
  assert.equal(expression.type, "Grammar expression");
  assert.equal(partsOf(expression).map(piece => piece.text).join(""), "によると");
  assert.deepEqual(grammarPeeks("によって", [{ segment: "によって", pos: "助詞", index: 0, end: 4 }], [
    { kind: "expression", start: 0, end: 4, lemma: "による", exactLemma: "によって" },
  ]).map(span => span.lemma), ["によって"]);
});

test("peek selection skips speaker labels and keeps dictionary-backed noun compounds together", () => {
  const text = "（声）入場券を買う";
  const tokens = [
    { segment: "声", pos: "名詞", index: 1, end: 2 },
    { segment: "入場", pos: "名詞", index: 3, end: 5 },
    { segment: "券", pos: "名詞", index: 5, end: 6 },
    { segment: "を", pos: "助詞", index: 6, end: 7 },
    { segment: "買う", pos: "動詞", index: 7, end: 9 },
  ];
  const input = [
    { kind: "word", start: 1, end: 2, lemma: "声" },
    { kind: "word", start: 3, end: 5, lemma: "入場" },
    { kind: "word", start: 3, end: 6, lemma: "入場券" },
    { kind: "word", start: 5, end: 6, lemma: "券" },
    { kind: "word", start: 7, end: 9, lemma: "買う" },
  ];
  const { candidates, preferred } = peekCandidates(text, tokens, input);
  assert.deepEqual(preferred.map(span => span.lemma), ["入場券"]);
  const groups = readingParts(text, tokens, [...preferred, ...candidates]);
  assert.deepEqual(groups.map(group => group.lemma).filter(Boolean), ["入場券", "買う"]);
  assert.equal(groups.flatMap(partsOf).map(part => part.text).join(""), text);
});

test("peek selection checks a particle-led inflection against the independent verb", () => {
  const particle = { segment: "に", lemma: "に", pos: "助詞", tag: "格助詞", index: 0, end: 1 };
  const ending = [
    { segment: "なっ", lemma: "なる", pos: "動詞", tag: "自立", index: 1, end: 3 },
    { segment: "た", lemma: "た", pos: "助動詞", index: 3, end: 4 },
  ];
  const verb = { kind: "word", start: 1, end: 4, lemma: "なる", verb: true, inflected: true };
  const falseMatch = { ...verb, start: 0, lemma: "になう" };
  const expression = { ...verb, start: 0, lemma: "となる" };

  assert.deepEqual(peekCandidates("になった", [particle, ...ending], [falseMatch, verb]).candidates, [verb]);
  assert.deepEqual(peekCandidates("となった", [{ ...particle, segment: "と", lemma: "と" }, ...ending],
    [expression]).candidates, [expression]);
});

test("rechecks an absorbed suru stem after a determiner and protects the independent noun", () => {
  const det = { index: 2, end: 4, segment: "その", lemma: "その", pos: "連体詞" };
  const fused = { index: 4, end: 8, segment: "はなしし", lemma: "はなしし", pos: "名詞" };
  const suffix = { index: 8, end: 9, segment: "て", lemma: "て", pos: "助詞", tag: "格助詞" };
  const tokenize = text => ({
    はなし: [{ index: 0, end: 3, segment: "はなし", lemma: "はなし", pos: "名詞", tag: "一般" }],
    して: [
      { index: 0, end: 1, segment: "し", lemma: "する", pos: "動詞" },
      { index: 1, end: 2, segment: "て", lemma: "て", pos: "助詞", tag: "接続助詞" },
    ],
  })[text];
  const text = "📖そのはなしして";
  const original = [det, fused, suffix];
  const tokens = refineLightVerbBoundaries(text, original, tokenize, form => form === "はなし" ? COMMON : 0);
  assert.deepEqual(tokens.map(t => [t.index, t.end, t.segment]), [
    [2, 4, "その"], [4, 7, "はなし"], [7, 8, "し"], [8, 9, "て"],
  ]);
  const noun = { start: 4, end: 7, kind: "word", lemma: "はなし" };
  const verb = { start: 7, end: 9, kind: "word", lemma: "する" };
  const joined = { start: 4, end: 9, kind: "word", lemma: "はなしする" };
  assert.deepEqual(peekCandidates(text, tokens, [noun, verb, joined]).candidates, [noun, verb]);
  assert.deepEqual(refineLightVerbBoundaries(text, original, tokenize, () => COMMON | VERBAL_NOUN), original);
  assert.deepEqual(refineLightVerbBoundaries(text, [fused, suffix], tokenize, () => COMMON), [fused, suffix]);
  assert.deepEqual(refineLightVerbBoundaries(text, original, () => [], () => COMMON), original);
});

test("rechecks a dictionary expression when tokenized as two noun suffixes", () => {
  const expression = "どうしよう";
  const original = [
    { index: 2, end: 5, segment: "どうし", pos: "名詞", tag: "接尾" },
    { index: 5, end: 7, segment: "よう", pos: "名詞", tag: "接尾" },
  ];
  const parsed = [
    { index: 0, end: 2, segment: "どう", lemma: "どう", pos: "副詞" },
    { index: 2, end: 4, segment: "しよ", lemma: "する", pos: "動詞" },
    { index: 4, end: 5, segment: "う", lemma: "う", pos: "助動詞" },
  ];
  const tokenize = text => {
    assert.equal(text, expression);
    return parsed;
  };
  const cue = "💡" + expression;
  const refined = refineLightVerbBoundaries(cue, original, tokenize, form => form === expression ? EXPRESSION : 0);
  assert.deepEqual(refined.map(t => [t.index, t.end, t.lemma]), [[2, 4, "どう"], [4, 6, "する"], [6, 7, "う"]]);
  assert.deepEqual(refineLightVerbBoundaries(cue, original, tokenize, () => 0), original);
  assert.deepEqual(refineLightVerbBoundaries(cue, original, () => original, () => EXPRESSION), original);
});

test("rechecks a verb reading after an unmarked destination and preserves its source span", () => {
  const verb = { index: 2, end: 4, segment: "行っ", lemma: "行う", reading: "おこなっ", pos: "動詞", tag: "自立" };
  const past = { index: 4, end: 5, segment: "た", lemma: "た", pos: "助動詞" };
  function tokenize(text) {
    assert.equal(text, "へ行った");
    const marker = { index: 0, end: 1, segment: "へ", lemma: "へ", pos: "助詞", tag: "格助詞" };
    return [marker, { ...verb, index: 1, end: 3, lemma: "行く", reading: "いっ" }];
  }
  const destinations = [
    { index: 0, end: 2, segment: "そこ", pos: "名詞", tag: "代名詞", reading: "そこ" },
    { index: 0, end: 2, segment: "京都", pos: "名詞", tag: "固有名詞", subtype: "地域" },
  ];
  for (const destination of destinations) {
    const tokens = refineDestinationVerbs(destination.segment + "行った", [destination, verb, past], tokenize);
    assert.deepEqual(tokens[1], { ...verb, lemma: "行く", reading: "いっ",
      conjugationType: undefined, conjugationForm: undefined });
  }
  const object = { ...destinations[0], segment: "実験", tag: "サ変接続", reading: "じっけん" };
  const tokens = [object, verb, past];
  assert.deepEqual(refineDestinationVerbs("実験行った", tokens, tokenize), tokens);
});

test("word peeks expose the verb group and the conjugation of the whole span", () => {
  const grammar = (verbGroup, lemma, terms) => {
    let offset = 0;
    const tokens = terms.map(([segment, conjugationType, conjugationForm, auxiliary]) => {
      const index = offset;
      offset += segment.length;
      return {
        index, end: offset, segment, conjugationType, conjugationForm, lemma: auxiliary ?? lemma,
        pos: index && auxiliary !== "られる" ? "助動詞" : "動詞", tag: auxiliary === "られる" ? "接尾" : undefined,
        isWordLike: true,
      };
    });
    const [word] = readingParts(tokens.map(token => token.segment).join(""), tokens, [
      { kind: "word", start: 0, end: offset, lemma },
    ]);
    assert.equal(word.type, `${verbGroup} verb`);
    return [word.form, word.glossForm];
  };
  assert.deepEqual(grammar("Godan", "歩く", [
    ["歩い", "五段・カ行イ音便", "連用タ接続"], ["た", "特殊・タ", "基本形", "た"],
  ]), ["Plain past", "past"]);
  assert.deepEqual(grammar("Ichidan", "見る", [
    ["見", "一段", "連用形"], ["ませ", "特殊・マス", "未然形", "ます"], ["ん", "不変化型", "基本形", "ん"],
    ["でし", "特殊・デス", "連用形", "です"], ["た", "特殊・タ", "基本形", "た"],
  ]), ["Polite past negative", "past-negative"]);
  assert.deepEqual(grammar("Ichidan", "食べる", [
    ["食べ", "一段", "未然形"], ["られる", "一段", "基本形", "られる"],
  ]), ["〜られる form · plain non-past", undefined]);
});

test("dictionary furigana uses the base reading of an irregular verb", () => {
  const [word] = readingParts("来た", [
    { index: 0, end: 1, segment: "来", reading: "き", lemma: "来る", pos: "動詞",
      conjugationType: "カ変・来ル", conjugationForm: "連用形", isWordLike: true },
    { index: 1, end: 2, segment: "た", reading: "た", lemma: "た", pos: "助動詞",
      conjugationType: "特殊・タ", conjugationForm: "基本形", isWordLike: true },
  ], [{ kind: "word", start: 0, end: 2, lemma: "来る" }]);
  assert.deepEqual(word.lemmaParts, [{ text: "来", reading: "く" }, { text: "る" }]);
  assert.equal(word.units[0].romaji, "kita");
});

test("recognizes bound grammar and keeps similarly spelled lexical uses distinct", () => {
  function peek(source, start, end) {
    let offset = 0;
    const tokens = source.map(([segment, pos, tag, lemma = segment]) => {
      const index = offset;
      offset += segment.length;
      return { index, end: offset, segment, pos, tag, lemma, isWordLike: true };
    });
    const text = tokens.map(token => token.segment).join("");
    const span = { kind: "word", start: tokens[start].index, end: tokens[end].end };
    span.lemma = text.slice(span.start, span.end);
    return readingParts(text, tokens, [span]).find(part => part.lemma);
  }
  const da = ["だ", "助動詞"];
  const kara = ["から", "助詞", "接続助詞"];
  assert.equal(peek([["雨", "名詞"], da, kara, ["帰る", "動詞"]], 1, 2).glossContext, "copularCause");
  assert.equal(peek([["だから", "接続詞"], ["帰る", "動詞"]], 0, 0).glossContext, undefined);

  const dashi = ["だし", "名詞"];
  const ne = ["ね", "助詞", "終助詞"];
  const reason = peek([["技術", "名詞"], ["者", "名詞", "接尾"], dashi, ne], 2, 2);
  assert.equal(reason.type, "Grammar expression");
  assert.equal(reason.glossContext, "additionalReason");
  assert.equal(peek([["昆布", "名詞"], dashi, ne], 1, 1).glossContext, undefined);

  const question = peek([["急に", "副詞"], ["なん", "名詞", "代名詞"], da], 1, 2);
  assert.equal(question.glossContext, "interrogativeCopula");
  assert.equal(peek([["何", "名詞", "代名詞"], da], 0, 1).glossContext, undefined);
  const explanation = peek([["学生", "名詞"], ["な", "助動詞", "*", "だ"], ["ん", "名詞", "非自立"], da], 1, 3);
  assert.equal(explanation.glossContext, "explanatoryCopula");
});
