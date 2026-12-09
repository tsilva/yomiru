import assert from "node:assert/strict";
import test from "node:test";
import { fitReferenceModel, referenceScore } from "../live-spans/ranker.mjs";
import { ADJECTIVAL_NOUN, COMMON } from "../live-spans/lexicon.mjs";
import { readingParts } from "./morphology.mjs";
import { createQuizPeekRanker, quizPeekExamples } from "./peek-recovery.mjs";

test("adds anchored candidates for a counter, noun compound and prohibition", () => {
  const surfaces = [
    ["（", "記号"], ["係員", "名詞", "一般"], ["）", "記号"],
    ["3", "名詞", "数"], ["人", "名詞", "接尾"], ["が", "助詞"],
    ["金属", "名詞", "一般"], ["加工", "名詞", "サ変接続"], ["。", "記号"],
    ["触っ", "動詞", "自立"], ["ちゃ", "助詞", "接続助詞"], ["ダメ", "名詞", "形容動詞語幹"], ["だ", "助動詞"],
  ];
  let end = 0;
  const tokens = surfaces.map(([segment, pos, tag]) => {
    const index = end;
    end += segment.length;
    return { index, end, segment, pos, tag, lemma: segment, isWordLike: pos !== "記号" };
  });
  const text = surfaces.map(([surface]) => surface).join("");
  const { examples } = quizPeekExamples(text, {
    tokens, flags: () => 0,
    candidates: [
      { kind: "word", start: tokens[1].index, end: tokens[1].end, lemma: "係員" },
      { kind: "grammar", pattern: "prohibition", start: tokens[9].index, end },
    ],
  });
  assert.ok(examples.every(({ features }) => features.length === 97));
  assert.ok(examples.every(({ span }) => span.lemma !== "係員"));
  const rescued = Object.fromEntries(examples.map(({ span }) => [span.recovery, span.lemma]));
  assert.equal(rescued.quantity, "3人");
  assert.equal(rescued.compound, "金属加工");
  assert.equal(rescued.prohibition, "触ってはだめだ");
});

test("the fitted ranker uses features beyond the original feature count", () => {
  const repeated = Array(40).fill(0);
  const positive = [...repeated, 1], negative = [...repeated, -1];
  const rows = [{ features: positive, matched: 1 }, { features: negative, matched: 0 }];
  const model = fitReferenceModel(rows, { version: 2, epochs: 10 });
  assert.ok(referenceScore(positive, model.weights) > referenceScore(negative, model.weights));
  assert.equal(model.weights.length, 41);
});

test("keeps a dictionary-backed auxiliary conditional above the model cutoff", () => {
  const text = "庭がなければ";
  const tokens = [
    { index: 0, end: 1, segment: "庭", pos: "名詞", lemma: "庭" },
    { index: 1, end: 2, segment: "が", pos: "助詞", tag: "格助詞", lemma: "が" },
    { index: 2, end: 5, segment: "なけれ", pos: "助動詞", conjugationForm: "仮定形", lemma: "ない" },
    { index: 5, end: 6, segment: "ば", pos: "助詞", lemma: "ば" },
  ];
  const rank = createQuizPeekRanker({ version: 2, weights: [-100, ...Array(96).fill(0)] });
  const candidate = { start: 2, end: 6, kind: "word", lemma: "ない", score: 30, common: true, inflected: true };
  assert.equal(rank(text, { tokens, candidates: [candidate], flags: () => 1 })[0].recovery, "conditional");
  assert.deepEqual(rank(text, { tokens, candidates: [{ ...candidate, common: false }], flags: () => 1 }), []);
  const attached = [{ ...tokens[0], segment: "咲か", end: 2, pos: "動詞", lemma: "咲く" }, ...tokens.slice(2)];
  assert.deepEqual(rank("咲かなければ", { tokens: attached, candidates: [candidate], flags: () => 1 }), []);
});

test("version 3 proposes complete verb chains and numbered labels at token boundaries", () => {
  const surfaces = [
    ["第", "接頭詞", "数接続"], ["４", "名詞", "数"], ["次", "名詞", "接尾"],
    ["調査", "名詞", "サ変接続"], ["を", "助詞", "格助詞"],
    ["手配", "名詞", "サ変接続"], ["し", "動詞", "自立", "する"],
    ["とい", "動詞", "非自立", "とく"], ["て", "助詞", "接続助詞"],
    ["。", "記号"], ["送っ", "動詞", "自立", "送る"], ["て", "助詞", "接続助詞"],
    ["くれ", "動詞", "非自立", "くれる"], ["まし", "助動詞"], ["た", "助動詞"],
  ];
  let end = 0;
  const tokens = surfaces.map(([segment, pos, tag, lemma = segment]) => {
    const index = end;
    end += segment.length;
    return { index, end, segment, pos, tag, lemma, isWordLike: pos !== "記号" };
  });
  const text = tokens.map(({ segment }) => segment).join("");
  const analysis = { tokens, candidates: [], flags: () => 0 };
  const { examples } = quizPeekExamples(text, analysis, 3);
  const bySurface = new Map(examples.map(({ span }) => [text.slice(span.start, span.end), span]));
  assert.ok(examples.length && examples.every(({ features }) => features.length === 117));
  assert.equal(bySurface.get("第４次調査").recovery, "numberedNoun");
  assert.equal(bySurface.get("手配しといて").lemma, "手配する");
  assert.equal(bySurface.get("送ってくれました").lemma, "送る");
  assert.ok(!bySurface.has("調査を手配"));
});

test("version 3 only offers a normalized expressive spelling with dictionary support", () => {
  const text = "すっごい";
  const tokens = [
    { index: 0, end: 2, segment: "すっ", pos: "副詞", lemma: "すっ" },
    { index: 2, end: 4, segment: "ごい", pos: "名詞", lemma: "ごい" },
  ];
  const rank = createQuizPeekRanker({ version: 3, weights: [-100, ...Array(116).fill(0)] });
  const candidates = [];
  assert.deepEqual(rank(text, { tokens, candidates, flags: () => 0 }), []);
  assert.equal(rank(text, { tokens, candidates, flags: form => form === "すごい" ? 2 : 0 })[0].lemma, "すごい");
});

test("extends a te-form verb through a bound auxiliary without swallowing independent verbs", () => {
  const text = "待っていただいた";
  const tokens = [
    { index: 0, end: 2, segment: "待っ", lemma: "待つ", pos: "動詞", tag: "自立" },
    { index: 2, end: 3, segment: "て", lemma: "て", pos: "助詞", tag: "接続助詞" },
    { index: 3, end: 7, segment: "いただい", lemma: "いただく", pos: "動詞", tag: "非自立" },
    { index: 7, end: 8, segment: "た", lemma: "た", pos: "助動詞" },
  ];
  const hasFullChain = input => quizPeekExamples(text, { tokens: input, candidates: [], flags: () => 0 }, 4)
    .examples.some(({ span }) => span.recovery === "verbChain" && span.start === 0 && span.end === text.length && span.lemma === "待つ");
  assert.ok(hasFullChain(tokens));
  assert.ok(!hasFullChain(tokens.map(token => token.index === 3 ? { ...token, tag: "自立" } : token)));
});

test("version 4 keeps grammar spans and dotted initials anchored to the source", () => {
  const surfaces = [
    ["駅", "名詞", "一般"], ["の", "助詞", "連体化"], ["はず", "名詞", "非自立"],
    ["。", "記号"], ["買っ", "動詞", "自立", "買う"],
    ["た", "助動詞", "*", "た", "特殊・タ"], ["こと", "名詞", "非自立"], ["も", "助詞", "係助詞"],
    ["使っ", "動詞", "自立", "使う"], ["た", "助動詞", "*", "た", "特殊・タ"],
    ["こと", "名詞", "非自立"], ["も", "助詞", "係助詞"], ["ない", "形容詞", "自立"],
    ["。", "記号"], ["Ｕ", "記号", "アルファベット"], [".", "名詞", "サ変接続"],
    ["Ｋ", "記号", "アルファベット"], [".", "名詞", "サ変接続"],
  ];
  let end = 0;
  const tokens = surfaces.map(([segment, pos, tag, lemma = segment, conjugationType]) => {
    const index = end;
    end += segment.length;
    return { index, end, segment, pos, tag, lemma, conjugationType, isWordLike: pos !== "記号" };
  });
  const text = tokens.map(({ segment }) => segment).join("");
  const { examples } = quizPeekExamples(text, { tokens, candidates: [], flags: () => 0 }, 4);
  const bySurface = new Map(examples.map(({ span }) => [text.slice(span.start, span.end), span]));
  assert.ok(examples.length && examples.every(({ features }) => features.length === 126));
  assert.equal(bySurface.get("のはず").lemma, "はず");
  assert.equal(bySurface.get("買ったことも").lemma, "買う");
  assert.equal(bySurface.get("Ｕ.Ｋ.").recovery, "abbreviation");
  assert.ok(!bySurface.has("Ｕ."));
});

test("groups dictionary-backed compact attributive forms without joining ordinary possession", () => {
  const rank = createQuizPeekRanker({ version: 4, weights: [-100, ...Array(125).fill(0)] });
  const flags = form => form === "別" ? ADJECTIVAL_NOUN | COMMON : COMMON;
  function parse(head, tag = "連体化", nextIndex = 2) {
    const text = head + "の" + " ".repeat(nextIndex - 2) + "写真";
    const tokens = [
      { index: 0, end: 1, segment: head, lemma: head, pos: "名詞", tag: "一般" },
      { index: 1, end: 2, segment: "の", lemma: "の", pos: "助詞", tag },
      { index: nextIndex, end: nextIndex + 2, segment: "写真", lemma: "写真", pos: "名詞", tag: "一般" },
    ];
    return rank(text, { tokens, candidates: [], flags });
  }
  assert.equal(parse("別")[0].lemma, "別の");
  assert.deepEqual(parse("別")[0].glossComponents, ["別"]);
  assert.deepEqual(parse("国"), []);
  assert.deepEqual(parse("別", "終助詞"), []);
  assert.deepEqual(parse("別", "連体化", 3), []);
});

test("keeps attached name honorifics clickable and preserves ordinary words", () => {
  const rank = createQuizPeekRanker({ version: 4, weights: [0, ...Array(125).fill(0)] });
  const flags = written => ["しずか", "モカ", "赤ちゃん", "お客さん"].includes(written) ? COMMON : 0;
  function parse(surfaces, dictionaryWord) {
    let end = 0;
    const tokens = surfaces.map(([segment, tag, reading, subtype]) => {
      const index = end;
      end += segment.length;
      return { index, end, segment, pos: "名詞", tag, subtype, reading, lemma: segment, isWordLike: true };
    });
    const text = tokens.map(({ segment }) => segment).join("");
    const candidates = tokens.map(({ index: start, end, lemma }) => ({ kind: "word", start, end, lemma }));
    if (dictionaryWord) candidates.push({ kind: "word", start: 0, end, lemma: text, common: true });
    return readingParts(text, tokens, rank(text, { tokens, candidates, flags }), () => "", true, flags)
      .filter(group => group.lemma).map(({ lemma, type, glossContext, units }) => [
        units.flatMap(unit => unit.parts).map(part => part.text).join(""), lemma, type, glossContext,
      ]);
  }
  for (const [written, reading] of [
    ["ちゃん", "ちゃん"], ["君", "くん"], ["くん", "くん"], ["さん", "さん"], ["様", "さま"], ["さま", "さま"],
    ["殿", "どの"], ["氏", "し"],
  ]) {
    assert.deepEqual(parse([["スネ", "一般", ""], [written, "接尾", reading, "人名"]]), [
      ["スネ", "スネ", "Proper name", "nameWithHonorific"],
      [written, reading, "Honorific suffix", "nameSuffix"],
    ]);
  }
  assert.deepEqual(parse([["しずか", "固有名詞", "しずか"], ["君", "接尾", "くん", "人名"]]), [
    ["しずか", "しずか", "Proper name", "nameWithHonorific"],
    ["君", "くん", "Honorific suffix", "nameSuffix"],
  ]);
  assert.deepEqual(parse([["赤ちゃん", "一般", "あかちゃん"]]), [
    ["赤ちゃん", "赤ちゃん", "Noun", undefined],
  ]);
  assert.deepEqual(parse([["お客", "一般", "おきゃく"], ["さん", "接尾", "さん", "人名"]], true), [
    ["お客さん", "お客さん", "Expression", undefined],
  ]);
  assert.deepEqual(parse([["君", "代名詞", "きみ"]]), [["君", "君", "Pronoun", undefined]]);
  assert.ok(parse([["モカ", "一般", "もか"], ["くん", "接尾", "くん", "人名"]])
    .every(([, , type]) => type !== "Proper name" && type !== "Honorific suffix"));
  assert.ok(parse([["スネ", "一般", ""], ["さん", "接尾", "さん", "一般"]])
    .every(([, , type]) => type !== "Proper name" && type !== "Honorific suffix"));
});

test("filters reaction sounds and ending fragments while retaining useful words and grammar", () => {
  const rank = createQuizPeekRanker({ version: 4, weights: [10, ...Array(125).fill(0)] });
  const surfaces = [
    ["ハッ", "副詞"], ["！", "記号"], ["え", "フィラー"], ["え", "フィラー"], ["…", "記号"],
    ["あの", "フィラー"], ["そうですね", "フィラー"], ["。", "記号"],
    ["まっ", "動詞", "自立", "待つ", "五段・タ行"], ["た", "助動詞"], ["よ", "助詞", "終助詞"],
    ["ね", "助詞", "終助詞"], ["。", "記号"], ["雨", "名詞"], ["です", "助動詞"],
    ["か", "助詞", "副助詞／並立助詞／終助詞"], ["？", "記号"], ["かしら", "助詞", "終助詞"],
  ];
  let end = 0;
  const tokens = surfaces.map(([segment, pos, tag, lemma = segment, conjugationType]) => {
    const index = end;
    end += segment.length;
    return { index, end, segment, pos, tag, lemma, conjugationType, isWordLike: pos !== "記号" };
  });
  const text = tokens.map(({ segment }) => segment).join("");
  const candidates = [[0], [2, 3], [5], [6], [8, 9], [10, 11], [14, 15], [17]].map(([i, j = i]) => ({
    start: tokens[i].index, end: tokens[j].end, kind: "word", lemma: tokens[i].lemma, score: 20,
  }));
  const offered = rank(text, { tokens, candidates, flags: () => COMMON }).map(span => text.slice(span.start, span.end));
  assert.deepEqual(new Set(offered), new Set(["あの", "そうですね", "まった", "かしら"]));
});

function protectedPeeks(surfaces, flags = () => 0) {
  const rank = createQuizPeekRanker({ version: 4, weights: [-100, ...Array(125).fill(0)] });
  let end = 0;
  const tokens = surfaces.map(([segment, pos, tag, lemma = segment]) => {
    const index = end;
    end += segment.length;
    return { index, end, segment, pos, tag, lemma, isWordLike: pos !== "記号" && pos !== "空白" };
  });
  const text = tokens.map(({ segment }) => segment).join("");
  const ranked = rank(text, { tokens, candidates: [], flags });
  return readingParts(text, tokens, ranked, () => "").filter(group => group.lemma).map(group => [
    group.units.flatMap(unit => unit.parts).map(part => part.text).join(""), group.lemma, group.glossContext,
  ]);
}

test("keeps complete explanatory endings and restrictions at token boundaries", () => {
  const parse = protectedPeeks;
  assert.deepEqual(parse([
    ["橋", "名詞"], ["が", "助詞"], ["揺れ", "動詞", "自立", "揺れる"], ["た", "助動詞"],
    ["ん", "名詞", "非自立"], ["だ", "助動詞"], ["から", "助詞", "接続助詞"],
  ]), [["んだから", "のだから", "copularCause"]]);
  assert.deepEqual(parse([
    ["先生", "名詞"], ["な", "助動詞"], ["ん", "名詞", "非自立"],
    ["です", "助動詞"], ["か", "助詞", "終助詞"], ["？", "記号"],
  ]), [["なんですか", "なのですか", "explanatoryQuestion"]]);
  assert.deepEqual(parse([
    ["本物", "名詞"], ["じゃ", "助詞"], ["ない", "助動詞"], ["か", "助詞", "終助詞"],
  ]), [["じゃないか", "ではないか", undefined]]);
  assert.deepEqual(parse([
    ["これ", "名詞"], ["だけ", "助詞", "副助詞"],
  ], word => word === "だけ" ? COMMON : 0), [["だけ", "だけ", undefined]]);
  assert.deepEqual(parse([["飲ん", "動詞", "自立", "飲む"], ["だ", "助動詞"]]), []);
  assert.deepEqual(parse([["なん", "名詞", "代名詞"], ["だ", "助動詞"]]), []);
});

test("keeps bound verb endings and light-verb inflections in the same peek", () => {
  assert.deepEqual(protectedPeeks([
    ["連絡", "名詞", "サ変接続"], ["さ", "動詞", "自立", "する"], ["せ", "動詞", "接尾", "せる"],
    ["て", "助詞", "接続助詞"], ["い", "動詞", "非自立", "いる"], ["た", "助動詞"],
  ]), [["連絡させていた", "連絡する", undefined]]);
  assert.deepEqual(protectedPeeks([
    ["触ら", "動詞", "自立", "触る"], ["ない", "助動詞"], ["で", "助詞", "接続助詞"],
  ]), [["触らないで", "触る", undefined]]);
  assert.deepEqual(protectedPeeks([
    ["鳴っ", "動詞", "自立", "鳴る"], ["てる", "動詞", "非自立"],
  ]), [["鳴ってる", "鳴る", undefined]]);
  assert.deepEqual(protectedPeeks([
    ["折っ", "動詞", "自立", "折る"], ["て", "助詞", "接続助詞"], ["\n", "空白"], ["ある", "動詞", "自立"],
  ]), []);
});

test("keeps numeric prefixes and dictionary adverbs with their complements", () => {
  for (const prefix of ["第", "約", "計"]) {
    assert.deepEqual(protectedPeeks([
      [prefix, "接頭詞", "数接続"], ["４", "名詞", "数"], ["２", "名詞", "数"],
    ]), [[`${prefix}４２`, `${prefix}４２`, undefined]]);
  }
  const adverb = [["相当", "名詞", "副詞可能"], ["に", "助詞", "格助詞"]];
  assert.deepEqual(protectedPeeks(adverb, word => word === "相当に" ? COMMON : 0), [["相当に", "相当に", undefined]]);
  assert.deepEqual(protectedPeeks(adverb), []);
  assert.deepEqual(protectedPeeks([["会社", "名詞", "一般"], ["に", "助詞", "格助詞"]]), []);
});

test("offers affirmative and negative replies while skipping effort sounds", () => {
  const rank = createQuizPeekRanker({ version: 4, weights: [10, ...Array(125).fill(0)] });
  function parse(segment, mark) {
    const end = segment.length;
    const tokens = [
      { index: 0, end, segment, pos: "感動詞", lemma: segment },
      { index: end, end: end + mark.length, segment: mark, pos: "記号", lemma: mark },
    ];
    const candidates = [{ start: 0, end, kind: "word", lemma: segment, score: 20 }];
    return rank(segment + mark, { tokens, candidates, flags: () => COMMON }).map(span => span.lemma);
  }
  assert.deepEqual(parse("うん", "。"), ["うん"]);
  assert.deepEqual(parse("ううん", "。"), ["ううん"]);
  assert.deepEqual(parse("うう", "…"), []);
  assert.deepEqual(parse("うん", "？"), []);
});
