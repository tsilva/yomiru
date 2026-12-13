import assert from "node:assert/strict";
import test from "node:test";
import { dictionaryHint } from "./cues.mjs";
import { lookupSenses, resolveSense } from "./dictionary-senses.mjs";
import { shortGloss, tooltipMeanings } from "./tooltip-meanings.mjs";
import { conjugationMeaning } from "../../web/src/conjugation-english.mjs";

const sense = (id, reading, pos, gloss, notes = []) =>
  ({ id, reading, pos: [pos], glosses: [gloss], notes, fields: [], tags: [], dialects: [] });
const look = (...items) => async () => items;
const context = (before, surface, after, more = {}) => ({ before, surface, after, ...more });

test("usage notes distinguish an assertion from calling out when glosses overlap", async () => {
  const lemma = "よ";
  const lookup = look(sense("1.1", lemma, "prt", "hey", ["at sentence-end; indicates certainty, emphasis, request"]),
    sense("1.2", lemma, "prt", "hey", ["after a noun; used when calling out to someone"]));
  const common = { lemma, type: "Particle", glossContext: "assertion" };
  assert.equal((await resolveSense(lookup, {
    ...common, context: context("灯りを消す", lemma, "。", { previousType: "Godan verb" }),
  })).senseId, "1.1");
  const address = await resolveSense(lookup, {
    ...common, context: context("源太", lemma, "、受信機を見て", { previousType: "Proper name" }),
  });
  assert.equal(address.senseId, "1.2");
  assert.deepEqual(address.contextualGloss, ["used to call out to someone"]);
});

test("source furigana for an exact written headword can override the analyzer", async () => {
  const lemma = "市場";
  const text = "市場で包丁を買う。";
  const row = { text, ruby: [{ start: 0, end: 2, reading: "いちば" }] };
  const group = { lemma, type: "Noun", lookupReading: "しじょう",
    units: [{ parts: [{ text: lemma }] }] };
  const lookup = look(sense("1.1", "しじょう", "n", "market"),
    sense("2.1", "いちば", "n", "marketplace"));
  const hint = dictionaryHint(group, { text, start: 0, cues: [row] });
  assert.equal(hint.context.sourceReading, "いちば");
  assert.equal((await resolveSense(lookup, hint)).senseId, "2.1");
  assert.equal(dictionaryHint(group, { text, start: 0, cues: [{ ...row, text: text + " " }] })
    .context.sourceReading, undefined);
});

test("explicit food storage can outweigh a weak tokenizer reading", async () => {
  const lemma = "生物";
  const lookup = look(sense("1.1", "せいぶつ", "n", "organism"),
    sense("2.1", "なまもの", "n", "perishables"));
  const query = { lemma, type: "Noun", reading: "せいぶつ" };
  assert.equal((await resolveSense(lookup, { ...query, context: context("",
    lemma, "を保管するなら冷蔵庫に入れて。") })).reading, "なまもの");
  assert.equal((await resolveSense(lookup, { ...query, context: context("池の",
    lemma, "を調べた。") })).reading, "せいぶつ");
});

test("a nominal token before a predicate does not override its adverb gloss", async () => {
  const lemma = "必然";
  const lookup = look(sense("1.1", "ひつぜん", "adv", "necessarily"),
    sense("1.2", "ひつぜん", "n", "necessity"));
  assert.equal(await resolveSense(lookup, { lemma, type: "Noun", reading: "ひつぜん",
    context: context("これは", lemma, "起きる。") }), undefined);
});

test("distinct equally plausible senses stay unresolved while equivalent uses are stable", async () => {
  const interchangeable = [sense("1.1", "えん", "n", "edge"), sense("1.2", "えん", "n", "edge")];
  const query = { lemma: "縁", type: "Noun", reading: "えん", context: context("机の", "縁", "を直した。") };
  assert.equal((await resolveSense(look(...interchangeable), query)).senseId, "1.1");
  assert.equal(await resolveSense(look(interchangeable[0], sense("1.2", "えん", "n", "fate")), query), undefined);
});

test("an ambiguous dictionary lookup keeps matching sense groups without claiming a winner", async () => {
  const hint = { lemma: "目指す", type: "Godan verb", reading: "めざす", context: context("記録を", "目指そう", "！") };
  const glosses = ["to aim at (for, to do, to become)", "to try for"];
  const lookup = look({ ...sense("1.1", "めざす", "v5s"), glosses },
    sense("1.2", "めざす", "v5s", "to head for"),
    sense("2.1", "めさす", "v5s", "wrong reading"), sense("3.1", "めざす", "n", "wrong type"));
  const { groups, sense: selected } = await lookupSenses(lookup, hint);
  assert.equal(selected, undefined);
  const inflect = gloss => conjugationMeaning(shortGloss(gloss), "volitional");
  assert.deepEqual(tooltipMeanings(glosses, groups, "let’s aim for", inflect), {
    primary: "let’s aim for", meaningGroups: [["let’s aim for", "let’s try for"], ["let’s head for"]],
  });
  assert.equal(glosses[0], "to aim at (for, to do, to become)");
  assert.deepEqual(tooltipMeanings(["other"], groups).meaningGroups, [["other"]]);
  assert.equal(shortGloss("to open (e.g. a window)"), "to open");
  assert.equal(shortGloss("to open (a meeting)"), "to open (a meeting)");
});
