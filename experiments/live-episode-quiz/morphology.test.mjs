import assert from "node:assert/strict";
import test from "node:test";
import wanakana from "./assets/vendor/wanakana.min.js";
import { COMMON, EXPRESSION, VERBAL_NOUN, WORD } from "../live-spans/lexicon.mjs";
import { grammarPeeks, loadAnalyzer, peekCandidates, readingLookups, readingParts as analyzeReading, refineDestinationVerbs,
  refineLightVerbBoundaries } from "./morphology.mjs";

const readingParts = (text, tokens, ranked) => analyzeReading(text, tokens, ranked, wanakana.toRomaji);
const partsOf = group => group.units.flatMap(unit => unit.parts);
const wordsOf = groups => groups.flatMap(group => group.units.map(unit => [
  unit.parts.map(part => part.text).join(""), unit.romaji,
]));

test("keeps independent components and an overlapping activity lookup", () => {
  const tokens = [
    { index: 0, end: 2, segment: "ママ", reading: "まま", pos: "名詞", tag: "一般", lemma: "ママ", isWordLike: true },
    { index: 2, end: 4, segment: "探し", reading: "さがし", pos: "動詞", tag: "自立", lemma: "探す", isWordLike: true },
    { index: 4, end: 5, segment: "を", pos: "助詞", tag: "格助詞", lemma: "を", isWordLike: true },
  ];
  const selection = readingLookups("ママ探しを", { tokens, flags: () => COMMON },
    [{ kind: "word", start: 0, end: 2, lemma: "ママ" }], wanakana.toRomaji);
  assert.deepEqual(selection.parts.map(part => part.lemma), ["ママ", "探す", "を"]);
  assert.deepEqual(selection.phrases.map(({ start, end, lookup }) => [start, end, lookup.lemma]), [[0, 4, "ママ探し"]]);
  assert.equal(readingLookups("ママを", { tokens: [tokens[0], { ...tokens[2], index: 2, end: 3 }], flags: () => COMMON }, [], wanakana.toRomaji).phrases, undefined);
});

function analyzerFor(tokenRows, forms = {}) {
  const index = Buffer.from(JSON.stringify({ version: 1, forms }));
  return loadAnalyzer(name => name, async () => index, {
    default: async () => {},
    loadDictionaryFromBytes: () => ({}),
    Tokenizer: class {
      tokenize(text) {
        let byteEnd = 0;
        return tokenRows.get(text).map(([surface, pos, tag, lemma, type = "*", form = "*"]) => {
          const byteStart = byteEnd;
          byteEnd += Buffer.byteLength(surface);
          return { surface, byteStart, byteEnd, details: [pos, tag, "*", "*", type, form, lemma, "*"] };
        });
      }
    },
  });
}

test("refines colloquial aspect and quotation tokens without changing unquoted verb chains", async () => {
  const te = ["て", "助詞", "接続助詞", "て"];
  const past = ["た", "助動詞", "*", "た", "特殊・タ", "基本形"];
  const call = ["呼ん", "動詞", "自立", "呼ぶ", "五段・バ行", "連用タ接続"];
  const fused = ["だって", "助詞", "接続助詞", "だって"];
  const contractedGo = ["っ", "動詞", "非自立", "く", "五段・カ行", "連用タ接続"];
  const tokenRows = new Map([
    ["読んでんの", [
      ["読ん", "動詞", "自立", "読む", "五段・マ行", "連用タ接続"],
      ["で", "助詞", "接続助詞", "で"], ["ん", "名詞", "非自立", "ん"], ["の", "助詞", "連体化", "の"],
    ]],
    ["何をすんの", [
      ["何", "名詞", "代名詞", "何"], ["を", "助詞", "格助詞", "を"],
      ["すん", "動詞", "自立", "すむ", "五段・マ行", "連用タ接続"], ["の", "助詞", "終助詞", "の"],
    ]],
    ["閉めてって言う", [
      ["閉め", "動詞", "自立", "閉める", "一段", "連用形"], te, contractedGo, te,
      ["言う", "動詞", "自立", "言う", "五段・ワ行促音便", "基本形"],
    ]],
    ["閉めてって指示された", [
      ["閉め", "動詞", "自立", "閉める", "一段", "連用形"], te, contractedGo, te,
      ["指示", "名詞", "サ変接続", "指示"], ["さ", "動詞", "自立", "する", "サ変・スル", "未然形"],
      ["れ", "動詞", "接尾", "れる", "一段", "連用形"], past,
    ]],
    ["静かてって言う", [
      ["静か", "名詞", "形容動詞語幹", "静か"], te, contractedGo, te,
      ["言う", "動詞", "自立", "言う", "五段・ワ行促音便", "基本形"],
    ]],
    ["待ってって係員に頼まれた", [
      ["待っ", "動詞", "自立", "待つ", "五段・タ行", "連用タ接続"], te, contractedGo, te,
      ["係員", "名詞", "一般", "係員"], ["に", "助詞", "格助詞", "に"],
      ["頼ま", "動詞", "自立", "頼む", "五段・マ行", "未然形"],
      ["れ", "動詞", "接尾", "れる", "一段", "連用形"], past,
    ]],
    ["呼んだって聞いた", [
      call, fused, ["聞い", "動詞", "自立", "聞く", "五段・カ行イ音便", "連用タ接続"], past,
    ]],
    ["呼んだって聞こえない", [
      call, fused, ["聞こえ", "動詞", "自立", "聞こえる", "一段", "未然形"],
      ["ない", "助動詞", "*", "ない", "特殊・ナイ", "基本形"],
    ]],
    ["笑っちゃうん？", [
      ["笑っ", "動詞", "自立", "笑う", "五段・ワ行促音便", "連用タ接続"],
      ["ちゃ", "助詞", "接続助詞", "ちゃ"], ["うん", "感動詞", "*", "うん"], ["？", "記号", "*", "？"],
    ]],
    ["笑っちゃ、うん", [
      ["笑っ", "動詞", "自立", "笑う", "五段・ワ行促音便", "連用タ接続"],
      ["ちゃ", "助詞", "接続助詞", "ちゃ"], ["、", "記号", "*", "、"], ["うん", "感動詞", "*", "うん"],
    ]],
    ["たばこって", [
      past, ["ばこっ", "動詞", "自立", "ばこる", "五段・ラ行", "連用タ接続"], te,
    ]],
    ["持ってって", [
      ["持っ", "動詞", "自立", "持つ", "五段・タ行", "連用タ接続"], te, contractedGo, te,
    ]],
  ]);
  const analyze = await analyzerFor(tokenRows, { たばこ: COMMON });

  assert.deepEqual(analyze("笑っちゃうん？").tokens.map(t => [t.segment, t.lemma]),
    [["笑っ", "笑う"], ["ちゃう", "ちゃう"], ["ん", "ん"], ["？", "？"]]);
  assert.deepEqual(analyze("笑っちゃ、うん").tokens.map(t => t.segment), ["笑っ", "ちゃ", "、", "うん"]);
  assert.deepEqual(analyze("たばこって").tokens.map(t => [t.segment, t.pos]),
    [["たばこ", "名詞"], ["って", "助詞"]]);
  const aspect = analyze("読んでんの");
  assert.deepEqual(aspect.tokens.map(({ segment, lemma }) => [segment, lemma]),
    [["読ん", "読む"], ["でん", "でる"], ["の", "の"]]);
  assert.ok(aspect.candidates.some(span => span.start === 0 && span.end === 4 && span.lemma === "読む"));
  assert.deepEqual(analyze("何をすんの").tokens.map(({ segment, lemma }) => [segment, lemma]),
    [["何", "何"], ["を", "を"], ["すん", "する"], ["の", "の"]]);

  const quote = analyze("閉めてって言う");
  assert.deepEqual(quote.tokens.map(({ segment }) => segment), ["閉め", "て", "って", "言う"]);
  assert.equal(quote.tokens[1].quoteAfter, true);
  assert.equal(quote.tokens[2].subtype, "引用");
  const instruction = analyze("閉めてって指示された").tokens;
  assert.deepEqual(instruction.slice(0, 4).map(({ segment }) => segment), ["閉め", "て", "って", "指示"]);
  assert.equal(instruction[1].quoteAfter, true);
  assert.equal(analyze("静かてって言う").tokens.map(({ segment }) => segment).join(""), "静かてって言う");
  assert.deepEqual(analyze("持ってって").tokens.map(({ segment }) => segment), ["持っ", "て", "っ", "て"]);

  const delayed = analyze("待ってって係員に頼まれた").tokens;
  assert.deepEqual(delayed.slice(0, 4).map(({ segment }) => segment), ["待っ", "て", "って", "係員"]);
  assert.equal(delayed[1].quoteAfter, true);

  const reportedPast = analyze("呼んだって聞いた").tokens;
  assert.deepEqual(reportedPast.map(({ segment }) => segment), ["呼ん", "だ", "って", "聞い", "た"]);
  assert.equal(reportedPast[1].conjugationType, "特殊・タ");
  assert.equal(reportedPast[1].quoteAfter, true);
  assert.equal(analyze("呼んだって聞こえない").tokens[1].segment, "だって");
});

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

test("keeps a dictionary-backed noun's prefix when the final token is a noun suffix", () => {
  const text = "未登録者";
  const tokens = [
    { segment: "未", pos: "接頭詞", tag: "名詞接続", index: 0, end: 1 },
    { segment: "登録", pos: "名詞", tag: "サ変接続", index: 1, end: 3 },
    { segment: "者", pos: "名詞", tag: "接尾", subtype: "一般", index: 3, end: 4 },
  ];
  const input = [
    { kind: "word", start: 1, end: 4, lemma: "登録者" },
    { kind: "word", start: 0, end: 4, lemma: "未登録者" },
  ];
  const { preferred } = peekCandidates(text, tokens, input);
  const groups = readingParts(text, tokens, preferred);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].lemma, "未登録者");
  assert.equal(partsOf(groups[0]).map(part => part.text).join(""), text);
});

test("uses the verb lemma for an ambiguous stem after an object marker", () => {
  const stem = {
    segment: "運び", pos: "動詞", tag: "自立", lemma: "運ぶ", reading: "はこび",
    conjugationType: "五段・バ行", conjugationForm: "連用形", isWordLike: true,
  };
  const flags = word => word === "運ぶ" ? COMMON : 0;
  const group = analyzeReading("箱を運び", [
    { segment: "箱", pos: "名詞", index: 0, end: 1 },
    { segment: "を", pos: "助詞", tag: "格助詞", lemma: "を", index: 1, end: 2 },
    { ...stem, index: 2, end: 4 },
  ], [{ kind: "word", start: 2, end: 4, lemma: "運び" }], wanakana.toRomaji, false, flags).at(-1);
  assert.equal(group.lemma, "運ぶ");
  assert.equal(partsOf(group).map(part => part.text).join(""), "運び");

  const [unmarked] = analyzeReading("運び", [{ ...stem, index: 0, end: 2 }],
    [{ kind: "word", start: 0, end: 2, lemma: "運び" }], wanakana.toRomaji, false, flags);
  assert.equal(unmarked.lemma, "運び");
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
  ]), ["〜られる form · plain non-past", "nonpast"]);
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

test("fills standalone particle gaps with contextual hints and keeps complete grammar lookups", () => {
  function lookups(items, ranked = []) {
    let text = "";
    const tokens = items.map(([segment, pos = "助詞", tag = "格助詞", lemma = segment]) => {
      const index = text.length;
      text += segment;
      return { index, end: text.length, segment, pos, tag, lemma, isWordLike: pos !== "記号" };
    });
    const groups = readingParts(text, tokens, ranked);
    assert.equal(groups.flatMap(partsOf).map(p => p.text).join(""), text);
    return groups.filter(g => g.lemma).map(g => [g.lemma, g.glossContext]);
  }
  const noun = word => [word, "名詞", "一般"];
  const verb = word => [word, "動詞", "自立"];
  assert.deepEqual(lookups([noun("妹"), ["は"], noun("庭"), ["で"], noun("笛"), ["を"], verb("吹く"), ["よ"]]),
    [["は", "topic"], ["で", "location"], ["を", "objectMarker"], ["よ", "assertion"]]);
  assert.deepEqual(lookups([noun("舟"), ["で"], noun("港"), ["へ"], verb("向かう"), ["か"]]),
    [["で", "settingOrMeans"], ["へ", "direction"], ["か", "question"]]);
  assert.deepEqual(lookups([noun("筆"), ["で"], verb("書く"), ["と", "助詞", "接続助詞"], verb("にじむ"), ["ね"]]),
    [["で", "method"], ["と", "condition"], ["ね", "agreement"]]);
  assert.deepEqual(lookups([noun("春"), ["に"], noun("林"), ["に"], noun("鳥"), ["が"], verb("いる")]),
    [["に", "timePoint"], ["に", "location"], ["が", "subjectMarker"]]);
  assert.deepEqual(lookups([noun("兄"), ["に"], ["呼ば", "動詞", "自立", "呼ぶ"], ["れ", "動詞", "接尾", "れる"]]),
    [["に", "passiveAgent"]]);
  assert.deepEqual(lookups([noun("雪"), ["と"], verb("答える"), ["が", "助詞", "接続助詞"]]),
    [["と", "quotation"], ["が", "contrast"]]);
  assert.deepEqual(lookups([["て", "助詞", "接続助詞"], ["も"], ["いい", "形容詞"], ["よ"]],
    [{ start: 0, end: 4, lemma: "てもいい", kind: "expression" }]), [["てもいい", undefined], ["よ", "assertion"]]);
  assert.deepEqual(lookups([["（", "記号"], noun("波"), ["の"], noun("音"), ["）", "記号"],
    noun("ヘ"), ["へ"], noun("ッ")]), []);
});

test("chooses compatible dictionary words across a caption and protects established expressions", () => {
  const tokens = [..."大学生協"].map((segment, index) => ({
    segment, index, end: index + 1, lemma: segment, pos: "名詞", tag: "一般", isWordLike: true,
  }));
  const word = (start, end, probability) => ({
    start, end, lemma: "大学生協".slice(start, end), kind: "word", probability, priority: probability,
  });
  const leading = word(0, 3, 0.94);
  const candidates = [leading, word(0, 2, 0.88), word(2, 4, 0.84)];
  const select = choices => readingParts("大学生協", tokens, choices).map(part => part.lemma);
  assert.deepEqual(select(candidates), ["大学", "生協"]);
  assert.deepEqual(select([leading, word(0, 2, 0.88)]), ["大学生", undefined]);
  assert.deepEqual(select([{ ...leading, kind: "expression" }, ...candidates]), ["大学生", undefined]);
  assert.deepEqual(select([{ ...leading, recovery: "compound" }, ...candidates]), ["大学生", undefined]);
  assert.deepEqual(select([{ ...leading, probability: NaN }]), ["大学生", undefined]);
});

test("keeps a recognized identifier intact when its digits also fit a counter", () => {
  for (const [prefix, digits, suffix] of [["XZ", "482", "型"], ["ＱＶ", "７３１", "号"]]) {
    const text = prefix + digits + suffix;
    const tokens = [prefix, digits, suffix].map((segment, i) => ({
      segment, index: [0, 2, 5][i], end: [2, 5, 6][i], lemma: segment,
      pos: "名詞", tag: ["一般", "数", "接尾"][i], isWordLike: true,
    }));
    const id = { kind: "word", start: 0, end: 5, lemma: prefix + digits, recovery: "abbreviation",
      priority: 0.82, probability: 0.67 };
    const quantity = { kind: "word", start: 2, end: 6, lemma: digits + suffix, recovery: "quantity",
      priority: 0.71, probability: 0.61 };
    const letters = { kind: "word", start: 0, end: 2, lemma: prefix, priority: 0.65, probability: 0.65 };
    const parse = spans => readingParts(text, tokens, spans).map(p => p.lemma);
    assert.deepEqual(parse([id, quantity, letters]), [prefix + digits, undefined]);
    assert.deepEqual(parse([quantity, letters]), [prefix, digits + suffix]);
    const withDictionary = readingLookups(text, { tokens, flags: value => value === suffix ? WORD | COMMON : 0 },
      [id, quantity, letters], wanakana.toRomaji);
    assert.deepEqual(withDictionary.parts.map(p => p.lemma), [prefix + digits, suffix]);
  }
});

test("keeps the noun boundary before a continuing copula and preserves complete predicates", () => {
  const text = "晴れでございます";
  const tokens = [
    { index: 0, end: 2, segment: "晴れ", lemma: "晴れ", pos: "名詞", tag: "一般" },
    { index: 2, end: 3, segment: "で", lemma: "だ", pos: "助動詞", conjugationType: "特殊・ダ", conjugationForm: "連用形" },
    { index: 3, end: 6, segment: "ござい", lemma: "ござる", pos: "助動詞", conjugationForm: "連用形" },
    { index: 6, end: 8, segment: "ます", lemma: "ます", pos: "助動詞", conjugationType: "特殊・マス", conjugationForm: "基本形" },
  ].map(token => ({ ...token, isWordLike: true }));
  const noun = { start: 0, end: 2, kind: "word", lemma: "晴れ", priority: 0.74, probability: 0.74, common: true };
  const extension = { ...noun, end: 3, priority: 0.62, probability: 0.57, inflected: true };
  const tail = { start: 3, end: 8, kind: "expression", lemma: "ございます", priority: 0.65, probability: 0.5 };
  const parse = spans => readingParts(text, tokens, spans).filter(part => part.lemma)
    .map(part => [partsOf(part).map(p => p.text).join(""), part.lemma]);
  assert.deepEqual(parse([noun, tail, extension]), [["晴れ", "晴れ"], ["ございます", "ございます"]]);
  const predicate = { ...tail, start: 2, lemma: "でございます", grammar: true };
  assert.deepEqual(parse([noun, predicate, extension, tail]), [["晴れ", "晴れ"], ["でございます", "でございます"]]);
  const layer = spans => readingLookups(text, { tokens, flags: () => WORD | COMMON }, spans, wanakana.toRomaji);
  assert.equal(layer([noun, tail, extension]).phrases, undefined);
  const layered = layer([noun, tail, extension, { ...predicate, recovery: "particle", priority: 0.48 }]);
  assert.deepEqual(layered.parts.map(p => p.lemma), ["晴れ", undefined, "ございます"]);
  assert.deepEqual(layered.phrases.map(p => [p.start, p.end, p.lookup.lemma, p.lookup.glossContext]),
    [[2, 8, "である", "politeCopula"]]);
  assert.equal(partsOf(layered.phrases[0].lookup).map(p => p.text).join(""), text.slice(2));
});

test("the verb, ending and upper lookup agree on the function of ないで", () => {
  const stem = { segment: "食べ", index: 0, end: 2, pos: "動詞", tag: "自立", lemma: "食べる",
    conjugationType: "一段", conjugationForm: "未然形", reading: "たべ", isWordLike: true };
  const negative = { segment: "ない", index: 2, end: 4, pos: "助動詞", lemma: "ない", isWordLike: true };
  const de = { segment: "で", index: 4, end: 5, pos: "助詞", tag: "接続助詞", lemma: "で", isWordLike: true };
  const whole = { start: 0, end: 5, kind: "word", lemma: "食べる", verb: true };
  for (const [after, form, context] of [
    ["ー！", "Negative request", "negativeRequest"], ["ね", "Negative request", "negativeRequest"],
    ["ください", "Negative request", "negativeRequest"], ["出かけた", "Negative connective", "negativeConnective"],
    ["、帰った", "Negative connective", "negativeConnective"], ["ほしい", "Negative ないで form", "negativeLink"],
  ]) {
    const text = "食べないで" + after;
    const tokens = [stem, negative, de, { index: 5, end: text.length, segment: after, pos: after === "ください" ? "動詞" : "記号" }];
    const { parts, phrases } = readingLookups(text, { tokens, flags: () => 0 },
      [after === "ください" ? { ...whole, end: 4 } : whole], wanakana.toRomaji, true);
    const [base, suffix] = parts, [phrase] = phrases;
    assert.deepEqual(parts.flatMap(partsOf).map(p => p.text).join(""), text);
    assert.deepEqual([phrase.start, phrase.end, phrase.lookup.lemma, phrase.lookup.form], [0, 5, "食べる", form]);
    assert.equal(phrase.lookup.glossForm, context);
    assert.deepEqual([base.lemma, base.masteryReading, suffix.glossContext], ["食べる", "たべる", context]);
    for (const [part, role] of [[base, "stem"], [suffix, "ending"], [phrase.lookup, "whole"]]) {
      assert.deepEqual(part.formation, { role, stem: "食べ", ending: "ないで", form });
    }
  }
  const joined = { ...stem, segment: "つない", lemma: "つなぐ", end: 3, conjugationForm: "連用タ接続" };
  const simple = readingLookups("つないで", { tokens: [joined, { ...de, index: 3, end: 4 }], flags: () => 0 },
    [{ ...whole, end: 4, lemma: "つなぐ" }], wanakana.toRomaji);
  assert.equal(simple.parts[0].form, "Te-form");
  assert.equal(simple.phrases, undefined);
});

test("an already separate aspect ending gains an upper lookup with the auxiliary tense", () => {
  const tokens = [
    { segment: "見", index: 0, end: 1, pos: "動詞", tag: "自立", lemma: "見る",
      conjugationType: "一段", conjugationForm: "連用形", reading: "み", isWordLike: true },
    { segment: "て", index: 1, end: 2, pos: "助詞", tag: "接続助詞", lemma: "て", isWordLike: true },
    { segment: "い", index: 2, end: 3, pos: "動詞", tag: "非自立", lemma: "いる", conjugationForm: "連用形", isWordLike: true },
    { segment: "た", index: 3, end: 4, pos: "助動詞", lemma: "た", conjugationType: "特殊・タ", conjugationForm: "基本形", isWordLike: true },
  ];
  const { parts, phrases } = readingLookups("見ていた", { tokens, flags: () => 0 }, [
    { start: 0, end: 1, kind: "word", lemma: "見る", verb: true },
    { start: 1, end: 4, kind: "expression", lemma: "ている", recovery: "aspect", glossContext: "progressiveAspect" },
  ], wanakana.toRomaji, true);
  assert.deepEqual(parts.map(p => p.formation.role), ["stem", "ending"]);
  assert.deepEqual(phrases.map(p => [p.start, p.end, p.lookup.lemma, p.lookup.form]), [[0, 4, "見る", "ている form · plain past"]]);
});

test("layers a productive auxiliary without changing the predicate, gemination, or source", () => {
  const stem = { segment: "塗っ", index: 0, end: 2, pos: "動詞", tag: "自立", lemma: "塗る",
    conjugationType: "五段・ラ行", conjugationForm: "連用タ接続", reading: "ぬっ", isWordLike: true };
  const te = { segment: "て", index: 2, end: 3, pos: "助詞", tag: "接続助詞", lemma: "て", isWordLike: true };
  const cases = [
    ["みる", "てみる", "trialAction"], ["くれる", "てくれる", "receivingFavor"],
    ["もらう", "てもらう", "requestingFavor"], ["おく", "ておく", "preparation"],
    ["いく", "ていく", "goingAction"], ["しまう", "てしまう", "completiveAspect"],
  ];
  for (const [aux, lemma, glossContext] of cases) {
    const text = "塗って" + aux;
    const tokens = [stem, te, { segment: aux, index: 3, end: text.length, pos: "動詞", tag: "非自立",
      lemma: aux, conjugationForm: "基本形", isWordLike: true }];
    const whole = { start: 0, end: text.length, kind: "word", lemma: "塗る", verb: true };
    const run = () => readingLookups(text, { tokens, flags: () => 0 }, [whole], wanakana.toRomaji, true);
    const { parts, phrases } = run();
    assert.deepEqual(parts.map(p => p.lemma), ["塗る", lemma]);
    assert.equal(parts[1].glossContext, glossContext);
    assert.deepEqual(phrases.map(p => [p.start, p.end, p.lookup.lemma]), [[0, text.length, "塗る"]]);
    assert.equal(parts.flatMap(partsOf).map(p => p.text).join(""), text);
    assert.equal(wordsOf(parts).map(([, romaji]) => romaji).join(""), wanakana.toRomaji("ぬって" + aux));
    assert.deepEqual(parts.flatMap(partsOf), partsOf(phrases[0].lookup));
    tokens[2].tag = "自立";
    assert.equal(run().phrases, undefined);
    tokens[2].tag = "非自立";
    tokens[1] = { ...te, separateAfter: true };
    assert.equal(run().phrases, undefined);
  }
});

test("only layers obligation when a contracted conditional stands alone or has its negative completion", () => {
  const verb = { index: 0, end: 2, segment: "急が", pos: "動詞", tag: "自立", lemma: "急ぐ",
    reading: "いそが", conjugationForm: "未然形", isWordLike: true };
  const conditional = { index: 2, end: 5, segment: "なきゃ", pos: "助動詞", lemma: "ない", isWordLike: true };
  const whole = { start: 0, end: 5, kind: "word", lemma: "急ぐ", verb: true };
  const parse = (tail, extra = []) => readingLookups("急がなきゃ" + tail.map(t => t.segment).join(""),
    { tokens: [verb, conditional, ...tail], flags: () => 0 }, [whole, ...extra], wanakana.toRomaji);
  assert.deepEqual(parse([]).parts.map(p => p.lemma), ["急ぐ", "なければならない"]);
  assert.equal(parse([{ index: 5, end: 8, segment: "無理だ", pos: "名詞", isWordLike: true }]).phrases, undefined);
  for (const gap of [" ", "\n"]) {
    assert.equal(parse([{ index: 5, end: 6, segment: gap, pos: "空白" },
      { index: 6, end: 9, segment: "無理だ", pos: "名詞", isWordLike: true }]).phrases, undefined);
  }
  const completed = parse([{ index: 5, end: 7, segment: "いけ", pos: "動詞", lemma: "いける", isWordLike: true },
    { index: 7, end: 9, segment: "ない", pos: "助動詞", lemma: "ない", isWordLike: true }],
  [{ start: 5, end: 9, kind: "word", lemma: "いける", verb: true }]);
  assert.deepEqual(completed.phrases.map(p => [p.start, p.end, p.lookup.glossContext]), [[0, 9, "obligation"]]);
  assert.deepEqual(completed.parts.map(p => p.lemma), ["急ぐ", "いける"]);
});

test("exposes a named group and its two parts without turning familiar plurals into names", () => {
  function parse(stem, head, flags = () => 0) {
    const text = stem + "たち", split = stem.length, end = text.length;
    const tokens = head ? [
      { index: 0, end: split, segment: stem, lemma: stem, pos: "名詞", isWordLike: true, ...head },
      { index: split, end, segment: "たち", lemma: "たち", pos: "名詞", tag: "接尾", isWordLike: true },
    ] : [{ index: 0, end, segment: text, lemma: text, pos: "名詞", tag: "一般", isWordLike: true }];
    const result = readingLookups(text, { tokens, flags }, [{ start: 0, end, lemma: text, kind: "word" }], wanakana.toRomaji);
    assert.equal(result.parts.flatMap(partsOf).map(p => p.text).join(""), text);
    return result;
  }
  const fused = parse("むにょ", null, word => word === "むにょ" ? WORD : 0);
  assert.deepEqual(fused.parts.map(p => [p.lemma, p.type, p.glossContext]), [
    ["むにょ", "Proper name", undefined], ["たち", "Group suffix", "groupSuffix"],
  ]);
  assert.deepEqual(wordsOf(fused.parts), [["むにょ", "munyo"], ["たち", "tachi"]]);
  assert.deepEqual(fused.phrases.map(p => [p.start, p.end, p.lookup.glossContext]), [[0, 5, "namedGroup"]]);
  const name = parse("花野", { tag: "固有名詞", subtype: "人名", reading: "はなの" });
  assert.equal(name.parts[0].type, "Proper name");
  assert.deepEqual(partsOf(name.parts[0]), [{ text: "花野", reading: "はなの" }]);
  assert.equal(parse("ヤロナ", { tag: "一般" }).parts[0].type, "Proper name");
  assert.equal(parse("画家", { tag: "一般", reading: "がか" }).phrases, undefined);
  assert.equal(parse("あなた", { tag: "代名詞" }).phrases, undefined);
  assert.equal(parse("くるくる").phrases, undefined);
  assert.equal(parse("おとな", null, word => word === "おとな" ? WORD | COMMON : 0).phrases, undefined);
  assert.equal(parse("わたし", null, word => word === "わたしたち" ? WORD : 0).phrases, undefined);
});

test("layers a terminal confirmation, preserving past-tense and explanatory endings", () => {
  function parse(base, ending, conjugationType, following = "") {
    const text = base + ending + "よね" + following, start = base.length, end = start + ending.length + 2;
    let offset = 0;
    const tokens = [[base, "名詞", "非自立"], [ending, "助動詞", "*"], ["よ", "助詞", "終助詞"],
      ["ね", "助詞", "終助詞"], [following, "名詞", "一般"]].filter(([s]) => s).map(([segment, pos, tag]) => {
      const index = offset;
      offset += segment.length;
      return { index, end: offset, lemma: segment, segment, pos, tag, isWordLike: true,
        ...(pos === "助動詞" && { conjugationType }) };
    });
    const whole = { start, end, kind: "expression", lemma: text.slice(start, end) };
    return readingLookups(text, { tokens, flags: () => 0 }, [whole], wanakana.toRomaji);
  }
  for (const [ending, form, sense] of [["だ", "特殊・ダ", "plainCopula"], ["です", "特殊・デス", "politeCopula"]]) {
    const result = parse("", ending, form);
    assert.deepEqual(result.parts.map(p => [p.lemma, p.type, p.glossContext]), [
      [ending, "Copula", sense], ["よ", "Particle", "assertion"], ["ね", "Particle", "agreement"],
    ]);
    const [{ start, end, lookup }] = result.phrases;
    assert.deepEqual([start, end, lookup.lemma, lookup.glossContext], [0, ending.length + 2, ending + "よね", "confirmation"]);
    assert.deepEqual(wordsOf(result.parts), wordsOf([lookup]));
  }
  assert.equal(parse("", "だ", "特殊・タ").phrases, undefined);
  assert.equal(parse("ん", "だ", "特殊・ダ").phrases, undefined);
  assert.equal(parse("", "だ", "特殊・ダ", "え").phrases, undefined);
});

test("uses a naming frame for quoted unknowns and recovers a particle absorbed by a group", async () => {
  const quoted = [["「", "記号", "括弧開"], ["むにょ", "名詞", "一般"], ["」", "記号", "括弧閉"], ["っていう", "助詞", "格助詞"]];
  const analyze = await analyzerFor(new Map([
    ["名前は「むにょ」っていう", [["名前", "名詞", "一般"], ["は", "助詞", "係助詞"], ...quoted]],
    ["「むにょ」っていう", quoted],
    ["むにょたちは", [["むにょたちは", "名詞", "一般"]]],
  ]));
  assert.equal(analyze("名前は「むにょ」っていう").tokens[3].tag, "固有名詞");
  assert.equal(analyze("「むにょ」っていう").tokens[1].tag, "一般");
  const text = "むにょたちは", analysis = analyze(text);
  const { parts } = readingLookups(text, analysis, [{ start: 0, end: 5, lemma: "むにょたち", kind: "word" }], wanakana.toRomaji);
  assert.deepEqual(wordsOf(parts), [["むにょ", "munyo"], ["たち", "tachi"], ["は", "wa"]]);
  assert.equal(parts[2].glossContext, "topic");
});

test("evidence from the current track protects the name and excludes the honorific", async () => {
  const line = "ゆらぽさん";
  const analyze = await analyzerFor(new Map([[line, [
    ["ゆら", "名詞", "一般", "ゆら"], ["ぽ", "名詞", "一般", "ぽ"], ["さん", "名詞", "接尾", "さん"],
  ]]]));
  assert.deepEqual(analyze(line, ["ゆらぽさん"]).tokens.map(t => [t.segment, !!t.episodeName]),
    [["ゆらぽ", true], ["さん", false]]);
  assert.equal(analyze(line).tokens.length, 3);
  assert.equal(analyze(line, ["ゆらぽ"]).tokens[0].tag, "固有名詞");
});

test("lifts a dictionary expression while keeping the object and predicate clickable", () => {
  const text = "腕を磨く";
  const tokens = [
    { index: 0, end: 1, segment: "腕", reading: "うで", pos: "名詞", tag: "一般", lemma: "腕", isWordLike: true },
    { index: 1, end: 2, segment: "を", reading: "を", pos: "助詞", tag: "格助詞", lemma: "を", isWordLike: true },
    { index: 2, end: 4, segment: "磨く", reading: "みがく", pos: "動詞", tag: "自立", lemma: "磨く", isWordLike: true },
  ];
  const flags = word => word === text ? EXPRESSION : COMMON;
  const result = readingLookups(text, { tokens, flags }, [{ start: 0, end: 4, lemma: text, kind: "expression" }], wanakana.toRomaji);
  assert.deepEqual(result.parts.map(p => p.lemma), ["腕", "を", "磨く"]);
  assert.deepEqual(result.phrases.map(p => [p.start, p.end, p.lookup.lemma]), [[0, 4, text]]);
});

test("a stretched call keeps the written text and leaves dictionary long vowels alone", () => {
  for (const [segment, expected] of [["パパー", "パパ"], ["スキー", "スキー"], ["えっ", "えっ"]]) {
    const tokens = [{ index: 0, end: segment.length, segment, lemma: segment, pos: "名詞", tag: "一般", isWordLike: true }];
    const flags = w => w === expected || w === "えっと" ? WORD | COMMON : 0;
    const [part] = analyzeReading(segment, tokens, [{ start: 0, end: segment.length, kind: "word", lemma: segment }],
      wanakana.toRomaji, false, flags);
    assert.equal(part.lemma, expected);
    assert.equal(partsOf(part).map(p => p.text).join(""), segment);
  }
});
