import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import postgres from "postgres";
import { readPublicVocabularyQuery, readSelection } from "../api/vocabulary-selection.mjs";
import { createArchivedPhraseReader, createArchivedPracticeReader, createStoredPhraseReader, readReviewedPracticeTitles }
  from "../lib/archived-practice.mjs";
import { createRenderedPracticeReader } from "../lib/rendered-practice.mjs";
import { readPhrasePracticePage, readPostgresVocabulary, readPracticePage, readPracticeReview } from "../lib/postgres-vocabulary.mjs";
import { addLocalPracticeExamples, practiceProjectionRows } from "../lib/practice-context.mjs";
import { originalPracticeLine } from "../lib/practice-original.mjs";
import { readLocalPracticePhrases } from "../lib/practice-phrases.mjs";
import { episodePracticePhrases, packPracticeCard, practicePageSize, practicePageVersion, toPracticeCard } from "../src/practice-deck.mjs";
import { createPracticeReview } from "../src/practice-review.mjs";
import { practiceFurigana, practiceReadingHints } from "../src/practice-furigana.mjs";
import { gradePracticeCard, masteryAt, practiceCards, presentPracticeCard } from "../src/vocabulary-practice.mjs";
import { nextPhraseQuestion, quizContextSpans } from "../src/vocabulary-quiz.mjs";

test("furigana uses annotated kanji boundaries and maps nearby lookup spans", () => {
  const japanese = "♪ 木陰で鳥と休む";
  const hints = practiceReadingHints(japanese, "（歌） ♪ 木(こ)陰(かげ)で鳥と休む");
  assert.deepEqual(hints, [[2, 3, "こ"], [3, 4, "かげ"]]);
  const result = practiceFurigana(japanese, "♪こかげでとりとやすむ",
    [["shade", 1, 4], ["rest", 8, 11]], [[2, 4], [7, 9]], hints);
  assert.deepEqual(result.furigana, [
    { start: 2, end: 3, reading: "こ" }, { start: 3, end: 4, reading: "かげ" },
    { start: 5, end: 6, reading: "とり" }, { start: 7, end: 8, reading: "やす" },
  ]);
  assert.deepEqual(result.span([1, 4]), [2, 4]);
  assert.deepEqual(result.span([5, 7]), [5, 6]);
});

test("furigana keeps compound readings intact and leaves ambiguous boundaries unannotated", () => {
  const compound = practiceFurigana("明日のこと", "あしたのこと", [], []);
  assert.deepEqual(compound.furigana, [{ start: 0, end: 2, reading: "あした" }]);
  assert.equal(compound.span([1, 2]), null);
  const ambiguous = practiceFurigana("物の物", "もののもの", [], []);
  assert.deepEqual(ambiguous.furigana, []);
});

test("episode practice repeats grammar on later cues while keeping highlights and vocabulary in order", () => {
  const target = (id, type) => [id, 0, 1, 0, 1, [], [0, 1], type];
  const past = target("grammar:past", "verb-form");
  const topic = target("grammar:topic-wa", "grammar-function");
  const verb = target("run", "word-meaning");
  const closed = target("grammar:past", "verb-form");
  const phrase = (cue, targets) => ({ cue, targets, japaneseTargets: targets.map((_, i) => [i, i + 1]) });
  const phrases = [phrase("first", [past, topic, verb]), phrase("middle", [topic, verb]), phrase("later", [closed])];
  const eligible = episodePracticePhrases(phrases);
  assert.deepEqual(eligible, [
    { ...phrases[0], targets: [verb, past], japaneseTargets: [[2, 3], [0, 1]] },
    { ...phrases[1], targets: [verb, topic], japaneseTargets: [[1, 2], [0, 1]] },
    phrases[2],
  ]);
  assert.deepEqual(episodePracticePhrases(phrases.slice(1)), eligible.slice(1));
  assert.deepEqual(phrases[0].targets, [past, topic, verb]);
});

test("peeks exclude repeated target words and any span within the highlighted form", () => {
  const example = ["c00001", "いまあるいた。またあるく。", "Ima aruita. Mata aruku.", 2, 6, 4, 10, [
    ["now", "now", 0, 2, 0, 3, "今", "副詞"],
    ["walk", "to walk", 2, 5, 4, 8],
    ["past", "past tense", 5, 6, 8, 10],
    ["again", "again", 7, 9, 12, 16],
    ["walk", "to walk", 9, 12, 17, 22],
  ]];
  const target = { kana: [2, 6], romaji: [4, 10] };
  assert.deepEqual(quizContextSpans(example, "walk"), [
    { id: "now", meaning: "now", written: "今", kana: [0, 2], romaji: [0, 3], pos: "副詞" },
    target,
    { id: "again", meaning: "again", written: undefined, kana: [7, 9], romaji: [12, 16] },
  ]);
  assert.deepEqual(quizContextSpans(example.slice(0, 7), "walk"), [target]);
});

test("the longest safe peek gives way to the other component during a question inside it", () => {
  const peeks = [
    ["cat", "cat", 0, 2, 0, 4, "猫"],
    ["tower", "tower", 2, 5, 5, 10, "塔"],
    ["compound", "cat tower", 0, 5, 0, 10, "猫塔"],
    ["cat", "cat", 5, 7, 11, 15, "猫"],
  ];
  const hintIds = (id, ...positions) =>
    quizContextSpans(["cue", "", "", ...positions, peeks], id).map(span => span.id).filter(Boolean);
  assert.deepEqual(hintIds("other", 7, 9, 16, 20), ["compound", "cat"]);
  assert.deepEqual(hintIds("tower", 2, 5, 5, 10), ["cat", "cat"]);
  assert.deepEqual(hintIds("cat", 5, 7, 11, 15), ["tower"]);
  assert.deepEqual(hintIds("compound", 0, 5, 0, 10), ["cat"]);
});

test("a word lookup cannot reveal the contextual answer under a different word ID", () => {
  const example = ["cue", "はしとちょっと", "Hashi to chotto", 2, 3, 6, 8, [
    ["edge", "edge", 0, 2, 0, 5],
    ["a-little", "a little", 3, 7, 9, 15],
  ]];
  assert.deepEqual(quizContextSpans(example, "target", " A little! ").map(span => span.id),
    ["edge", undefined]);
});

test("original Practice highlights follow code-point spans and repeated occurrences", () => {
  const phrase = {
    source: { text: "𠮷！猫と猫。", tokens: [[2, 3, 0], [4, 5, 0]], ids: ["cat"] },
    readingTokens: [["cat", 3, 5, 6, 10], ["cat", 6, 8, 14, 18]],
    targets: [["cat", 6, 8, 14, 18]],
    romaji: "Yoshi neko to neko.",
  };
  const aligned = originalPracticeLine(phrase);
  assert.equal(aligned.japanese, phrase.source.text);
  assert.deepEqual(aligned.japaneseTargets, [[4, 5]]);
  assert.deepEqual(originalPracticeLine({ ...phrase, readingTokens: phrase.readingTokens.slice(1) })
    .japaneseTargets, [null]);
  assert.deepEqual(originalPracticeLine({ ...phrase, source: { text: null } }),
    { targets: phrase.targets, romaji: phrase.romaji });
});

test("reviewed Practice preserves exact phrases and aligns merged legacy forms", () => {
  const phrase = {
    source: { text: "午後 ３分", tokens: [
      [0, 2, "afternoon", "ready"], [2, 3, null, "separator"],
      [3, 4, null, "source_excluded"], [4, 5, "minutes", "ready"],
    ] },
    readingTokens: [["afternoon", 0, 2, 0, 4]],
    targets: [["afternoon", 0, 2, 0, 4], ["minutes", 2, 6, 5, 12]],
    romaji: "Gogo san pun",
  };
  assert.deepEqual(originalPracticeLine(phrase).japaneseTargets, [[0, 2], [3, 5]]);
  assert.deepEqual(originalPracticeLine({ ...phrase, readingTokens: [],
    targets: [["minutes", 2, 6, 5, 12, ["three minutes", "four minutes"], [3, 5]]] })
    .japaneseTargets, [[3, 5]]);
});

test("shared practice URLs accept only small, canonical selections", () => {
  const query = { mode: "practice-page", publication: "a".repeat(64), format: practicePageVersion };
  assert.deepEqual(readPublicVocabularyQuery({ ...query, titles: "tt1234567:1:1,tt1234567:1:2" }).episodes,
    [{ id: "tt1234567:1:1" }, { id: "tt1234567:1:2" }]);
  assert.ok(readPublicVocabularyQuery({ ...query, titles: "tt1", format: "context-v1" }));
  for (const titles of ["tt1,tt1", "tt2,tt1", "tt1,tt2,tt3,tt4,tt5", "tt1,"]) {
    assert.equal(readPublicVocabularyQuery({ ...query, titles }),null);
  }
  assert.equal(readPublicVocabularyQuery({ ...query, titles: "tt1", format: "old" }),null);
});

test("subtitle order accepts only one explicit title", () => {
  const request = { mode: "practice-page", order: "subtitle", publication: "a".repeat(64),
    scope: "titles", titles: ["tt1234567:1:1"] };
  assert.equal(readSelection(request).order, "subtitle");
  assert.equal(readSelection({ ...request, scope: "all", titles: undefined }), null);
  assert.equal(readSelection({ ...request, titles: ["tt1234567:1:1", "tt1234567:1:2"] }), null);
  assert.equal(readSelection({ ...request, mode: "page" }), null);
  assert.equal(readSelection({ ...request, order: "phrase", titles: ["tt2", "tt1"] }).episodes[0].id, "tt2");
  assert.equal(readSelection({ ...request, order: "phrase", scope: "all", titles: undefined }), null);
});

test("translation requests are limited to an exact cue and one title", () => {
  const cue = `${"b".repeat(64)}:c00001`;
  const request = { mode: "practice-translation", scope: "titles", publication: "a".repeat(64),
    titles: ["tt1234567:1:1"], cue };
  assert.equal(readSelection(request).cue, cue);
  assert.equal(readSelection({ ...request, cue: "c00001" }), null);
  assert.equal(readSelection({ ...request, titles: ["tt1", "tt2"] }), null);
  assert.equal(readSelection({ ...request, practice: {} }), null);
});

test("standalone cards preserve written katakana and keep their existing reading key", () => {
  const [card] = practiceCards([{ id: "eraser", word: "消しゴム", reading: "けしごむ",
    romaji: "keshigomu", meanings: ["eraser"], count: 3, pos: "名詞" }]);
  assert.equal(card.kana, "けしゴム");
  assert.equal(card.readingKey, "けしごむ");
  const packed = packPracticeCard(card);
  packed[1] = "けしごむ";
  assert.deepEqual(toPracticeCard(packed), card);
  assert.equal(toPracticeCard([...packed.slice(0, 11), ["消しゴムをつかう。", "消しゴム", 0]]).kana, "けしごむ");
});

test("practice hydrates only selected sources and current glosses", {
  skip: !process.env.YOMIRU_TEST_PG_SOCKET,
}, async () => {
  const options = { host: process.env.YOMIRU_TEST_PG_SOCKET, database: "postgres", max: 1, onnotice: () => {} };
  const admin = postgres(options);
  const schema = `practice_context_${process.pid}`;
  await admin`CREATE SCHEMA ${admin(schema)}`;
  const sql = postgres({ ...options, connection: { search_path: schema } });
  const previous = process.env.YOMIRU_PRACTICE_CONTEXT;
  let corpusCreated = false;
  try {
    for (const file of ["schema.sql", "incremental.sql", "serving.sql", "practice-context.sql"]) {
      await sql.file(fileURLToPath(new URL(`../db/${file}`, import.meta.url)));
    }
    const publication = "a".repeat(64), anchor = "b".repeat(64), pilot = "c".repeat(64), other = "d".repeat(64);
    const first = "tt1234567:1:1";
    const selection = "tt1234567:1:2";
    const series = { type: "series", show: "Fixture Series", season: 1 };
    const selectedTitle = { ...series, id: selection, episode: 2, title: "Second Episode" };
    await sql`INSERT INTO yomiru_publication VALUES (${publication}, ''::bytea)`;
    await sql`INSERT INTO yomiru_incremental_head VALUES (true, ${publication}, ${publication}, ${publication}, true)`;
    await sql`INSERT INTO yomiru_incremental_source_archive VALUES (${anchor}, ${pilot}, '{}'), (${anchor}, ${other}, '{}')`;
    for (const [episode, source] of [[first, pilot], [selection, other]]) {
      await sql`INSERT INTO yomiru_incremental_catalogue (id, show_id, search_text, detail)
        VALUES (${episode}, 'fixture', '', ${sql.json(episode === selection ? selectedTitle
          : { ...series, id: first, episode: 1, title: "First Episode" })})`;
      await sql`INSERT INTO yomiru_incremental_vocabulary (video_id, anchor, descriptor, header, manifest_sha256)
        VALUES (${episode}, ${anchor}, '{}', '{}', ${source})`;
      await sql`INSERT INTO yomiru_practice_context_title VALUES (${episode}, ${anchor}, ${source}, ${publication})`;
    }
    for (const [id, kana, romaji, meaning] of [["walk", "あるく", "aruku", "to walk"], ["read", "よむ", "yomu", "to read"]]) {
      await sql`INSERT INTO yomiru_incremental_dictionary (id, detail) VALUES (${id}, ${sql.json({
        word: kana, reading: kana, romaji, pos: "動詞", meanings: { eng: [meaning] },
      })})`;
      await sql`INSERT INTO yomiru_incremental_occurrence VALUES (${selection}, ${id}, '{"count":2}')`;
    }
    await sql`INSERT INTO yomiru_practice_cue (source_revision, cue_id, hiragana, romaji) VALUES
      (${pilot}, 'c00001', 'よくあるく。', 'Yoku aruku.'), (${pilot}, 'c00002', 'よくよむ。', 'Yoku yomu.'),
      (${other}, 'c00002', 'またよむ。', 'Mata yomu.')`;
    await sql`INSERT INTO yomiru_incremental_dictionary (id, detail)
      VALUES ('now', '{"word":"今","meanings":{"eng":["now"]}}')`;
    for (const [id, sourceId, reading, form, partOfSpeech, gloss] of [
      ["kyoto", 1, "きょうと", "京都", "名詞", "Kyoto"],
      ["kyoto-alternate", 2, "きょうと", "京都", "名詞", "Kyoto Prefecture"],
      ["other-spelling", 3, "きょうと", "京土", "名詞", "wrong spelling"],
      ["other-reading", 4, "おおさか", "京都", "名詞", "wrong reading"],
      ["other-part-of-speech", 5, "きょうと", "京都", "動詞", "wrong part of speech"],
    ]) {
      await sql`INSERT INTO yomiru_incremental_dictionary (id, jmdict_entry_id, detail)
        VALUES (${id}, ${sourceId}, ${sql.json({ reading,
          jmdictSenses: [{ forms: [form], pos: [partOfSpeech], eng: [gloss] }],
        })})`;
    }
    const namePeeks = [["now", 0, 2, 0, 3], [["京都", "きょうと"], 2, 6, 4, 9], [["大阪", "おおさか"], 7, 11, 13, 18]];
    const kyotoHint = ["kyoto", "Kyoto · Kyoto Prefecture", 2, 6, 4, 9, "京都"];
    const peeks = [...namePeeks, ["walk", 12, 15, 22, 27]];
    const { cueRows } = practiceProjectionRows(sql, { sourceRevision: other, examples: [],
      cues: [["c00001", "いまきょうととおおさかであるく。", "Ima Kyoto to Osaka de aruku.", peeks]] });
    await sql`INSERT INTO yomiru_practice_cue ${sql(cueRows)}`;
    await sql`INSERT INTO yomiru_practice_example VALUES
      (${pilot}, 'c00001', 'walk', 'to walk', 2, 5, 5, 10), (${pilot}, 'c00002', 'read', 'to write', 2, 4, 5, 9),
      (${other}, 'c00001', 'walk', 'to walk', 12, 15, 22, 27),
      (${other}, 'c00002', 'read', 'to write', 2, 4, 5, 9)`;
    const request = { scope: "titles", publication, episodes: [{ id: selection }], practice: { checks: [], review: [] } };
    delete process.env.YOMIRU_PRACTICE_CONTEXT;
    const baseline = await readPracticePage(sql, request, false);
    process.env.YOMIRU_PRACTICE_CONTEXT = "1";
    const page = await readPracticePage(sql, request, false);
    assert.equal(page.total, baseline.total);
    assert.deepEqual(page.cards.map(card => card.slice(0, 10)), baseline.cards.map(card => card.slice(0, 10)));
    const cards = new Map(page.cards.map(value => [value[0], toPracticeCard(value)]));
    const example = [`${other}:c00001`, "いまきょうととおおさかであるく。", "Ima Kyoto to Osaka de aruku.", 12, 15, 22, 27];
    assert.deepEqual(cards.get("walk").examples, [[...example, [["now", "now", 0, 2, 0, 3, "今"], kyotoHint]]]);
    assert.equal(cards.get("read").examples, undefined);
    const local = await addLocalPracticeExamples(sql, baseline, request, pilot);
    assert.deepEqual(local.cards.map(toPracticeCard), page.cards.map(toPracticeCard));
    const staleLocal = await addLocalPracticeExamples(sql, baseline, { ...request, publication: "f".repeat(64) }, pilot);
    assert.ok(staleLocal.cards.every(card => !toPracticeCard(card).examples));
    const legacy = await addLocalPracticeExamples(sql, baseline, { ...request, episodes: [{ id: first }] }, pilot);
    assert.deepEqual(legacy.cards.map(toPracticeCard).find(card => card.id === "walk").examples,
      [[`${pilot}:c00001`, "よくあるく。", "Yoku aruku.", 2, 5, 5, 10]]);
    await sql`UPDATE yomiru_incremental_dictionary SET detail='{"word":"今","meanings":{"eng":["right now"]}}' WHERE id='now'`;
    const corrected = await readPracticePage(sql, request, false);
    const nowHint = ["now", "right now", 0, 2, 0, 3, "今"];
    const correctedExamples = [[...example, [nowHint, kyotoHint]]];
    assert.deepEqual(corrected.cards.map(toPracticeCard).find(card => card.id === "walk").examples, correctedExamples);
    await sql`UPDATE yomiru_incremental_occurrence SET detail = ${sql.json({
      count: 15, forms: ["あるく"], examples: [{ cue: "c00001", start: 100, japanese: "よむ、あるく。" }],
    })} WHERE video_id=${selection} AND word_id='walk'`;
    await sql`UPDATE yomiru_incremental_occurrence SET detail = ${sql.json({
      count: 2, forms: ["よむ"], examples: [{ cue: "c00001", start: 100, offset: 0, japanese: "よむ、あるく。" }],
    })} WHERE video_id=${selection} AND word_id='read'`;
    await sql`INSERT INTO yomiru_practice_example VALUES (${other}, 'c00002', 'walk', 'to walk', 2, 4, 5, 9)`;
    const episode = await readPracticePage(sql, { ...request, order: "subtitle" });
    assert.deepEqual(episode.cards.map(card => card[0]), ["read", "walk"]);
    const [read, walk] = episode.cards.map(toPracticeCard);
    const alternate = [`${other}:c00002`, "またよむ。", "Mata yomu.", 2, 4, 5, 9];
    assert.deepEqual(walk.examples, [...correctedExamples, alternate]);
    assert.equal(read.examples, undefined);
    assert.deepEqual(episode.cards[0].slice(10), [null, "よむ"]);
    await sql`INSERT INTO yomiru_practice_example VALUES (${other}, 'c00002', 'read', 'to read', 2, 4, 5, 9)`;
    const later = await readPracticePage(sql, { ...request, order: "subtitle" });
    assert.deepEqual(toPracticeCard(later.cards[0]).examples,
      [[`${other}:c00002`, "またよむ。", "Mata yomu.", 2, 4, 5, 9]]);
    assert.equal(later.timeline, undefined);
    await admin`CREATE SCHEMA yomiru_subtitle_corpus`;
    corpusCreated = true;
    await sql.file(fileURLToPath(new URL("../db/subtitle-corpus.sql", import.meta.url)));
    await sql`INSERT INTO yomiru_subtitle_corpus.source VALUES
      (${other}, ${anchor}, '{walk}'), (${pilot}, ${anchor}, '{}')`;
    await sql`INSERT INTO yomiru_subtitle_corpus.source_cue VALUES
      (${other}, 'c00001', 1, 100, 900, '今京都と大阪で歩く。', '今京都と大阪で歩く。', '[[8,10,0]]'),
      (${other}, 'c00002', 2, 15_000, 16_000, 'かえる', 'かえる', '[]'),
      (${other}, 'c00003', 3, 20_000, 23_000, 'ここまで', 'ここまで', '[]'),
      (${pilot}, 'c00001', 1, 99_000, 100_000, 'いま', 'いま', '[]')`;
    const timed = await readPracticePage(sql, { ...request, order: "subtitle" });
    assert.deepEqual(timed.timeline, { duration: 23_000, source: other,
      cues: { c00001: 100, c00002: 15_000, c00003: 20_000 },
      stops: [[100, "walk", [2, "read"]], [15_000, "read", null]] });
    assert.equal((await readPracticePage(sql, request, false)).timeline, undefined);
    const roster = { cards: timed.cards.map(toPracticeCard), words: [
      { id: "read", forms: ["よむ"], examples: [{ cue: "c00001", start: 100, japanese: "よむ、あるく。" }] },
      { id: "walk", forms: ["あるく"], examples: [{ cue: "c00001", start: 100, japanese: "よむ、あるく。" }] },
    ] };
    const localTimed = await addLocalPracticeExamples(sql, later, { ...request, order: "subtitle" }, undefined,
      new Map(roster.words.map(({ id }) => [id, "c00001"])), roster);
    assert.deepEqual(localTimed.timeline, timed.timeline);
    const justWalk = await readPracticePage(sql, { ...request, order: "subtitle",
      practice: { ...request.practice, after: timed.timeline.stops[0][2] } });
    assert.deepEqual(justWalk.cards.map(card => card[0]), ["walk"]);
    assert.equal(justWalk.timeline, undefined);
    const archiveText = ["いまきょうととおおさかでよむ。", "Ima Kyoto to Osaka de yomu."];
    const archiveHighlight = [12, 14, 22, 26];
    await sql`INSERT INTO yomiru_incremental_dictionary (id, detail)
      VALUES ('again', '{"meanings":{"eng":["again"]}}')`;
    const asset = gzipSync(JSON.stringify({ version: 1, kind: "practice-cues", sourceRevision: other,
      cues: [["c00001", ...archiveText, [...namePeeks, ["read", ...archiveHighlight]]],
        ["c00002", "またよむ。", "Mata yomu.", [["again", 0, 2, 0, 4], ["read", 2, 4, 5, 9]]]],
      examples: [["c00001", "read", "to read", ...archiveHighlight]] }));
    const sha256 = createHash("sha256").update(asset).digest("hex");
    const manifest = { version: 1, sources: { [other]: { sha256, bytes: asset.length } } };
    let archiveReads = 0;
    const addArchive = createArchivedPracticeReader(async (path, limit) => {
      assert.equal(path, `analyses/${sha256}.json.gz`);
      assert.equal(limit, asset.length);
      archiveReads++;
      return { bytes: asset };
    }, manifest);
    const archived = await addArchive(sql, { ...request, order: "subtitle" }, episode);
    assert.deepEqual(toPracticeCard(archived.cards[0]).examples,
      [[`${other}:c00001`, ...archiveText, ...archiveHighlight, [nowHint, kyotoHint]]]);
    assert.equal(archiveReads, 1);
    assert.equal(await addArchive(sql, { ...request, episodes: [{ id: first }] }, episode), episode);
    assert.equal(archiveReads, 1);
    const generation = "e".repeat(64);
    await sql`INSERT INTO yomiru_incremental_track (id, detail)
      VALUES (${generation}, ${sql.json({ generation, lang: "eng" })})`;
    await sql`INSERT INTO yomiru_incremental_track_video VALUES ('series', ${selection}, ${generation})`;
    await sql`INSERT INTO yomiru_subtitle_corpus.publication VALUES (${publication})`;
    await sql`INSERT INTO yomiru_subtitle_corpus.title VALUES (${publication}, ${selection}, ${other})`;
    await sql`INSERT INTO yomiru_subtitle_corpus.translation VALUES
      (${generation}, ${other}, 'eng', 'paired', ${generation}, ${generation})`;
    await sql`INSERT INTO yomiru_subtitle_corpus.choice VALUES (${publication}, ${selection}, ${other}, 'eng', ${generation})`;
    await sql`INSERT INTO yomiru_subtitle_corpus.translation_cue VALUES
      (${generation}, 1, 'c00001', 100, 900, 'I walk in town now.'),
      (${generation}, 2, 'c00002', 15000, 16000, 'I read again.'),
      (${generation}, 4, 'c00003', 20000, 23000, 'I read here.')`;
    const rosterPage = await readPracticePage(sql, { ...request, order: "subtitle" });
    assert.deepEqual(rosterPage.lines, { [`${other}:c00001`]: ["walk"], [`${other}:c00002`]: ["read"] });
    assert.equal(rosterPage.canonicalContext, true);
    const enriched = await addArchive(sql, { ...request, order: "subtitle" }, rosterPage);
    assert.deepEqual(enriched.lines, rosterPage.lines);
    assert.deepEqual(enriched.timeline, rosterPage.timeline);
    const [enrichedRead, enrichedWalk] = enriched.cards.map(toPracticeCard);
    const againHint = ["again", "again", 0, 2, 0, 4, null];
    assert.deepEqual(enrichedRead.examples, [[...alternate, [againHint]]]);
    assert.deepEqual(enrichedWalk.examples, [...correctedExamples,
      [...alternate, [againHint, ["read", "to read", 2, 4, 5, 9, "よむ"]]]]);
    assert.ok(!JSON.stringify(rosterPage).includes("I read again."));
    await sql`INSERT INTO yomiru_practice_example VALUES (${other}, 'c00001', 'read', 'to read', 12, 14, 22, 26)`;
    const sharedCue = await readPracticePage(sql, { ...request, order: "subtitle" });
    assert.deepEqual(sharedCue.lines, { [`${other}:c00001`]: ["read", "walk"] });
    const translationRequest = { ...request, mode: "practice-translation", cue: `${other}:c00002` };
    assert.deepEqual(await readPostgresVocabulary(sql, translationRequest),
      { valid: true, revision: publication, translation: "I read again." });
    const phraseRequest = { ...request, mode: "practice-page", order: "phrase",
      episodes: [{ id: selection }, { id: first }] };
    await sql`UPDATE yomiru_incremental_dictionary SET jmdict_entry_id=6 WHERE id='walk'`;
    await sql`INSERT INTO yomiru_incremental_dictionary (id, jmdict_entry_id, detail) VALUES
      ('walk-jmdict', 6, '{"reading":"あるく","jmdictSenses":[{"forms":["あるく"],"pos":["動詞"],"verbClasses":["v5k"]}]}'),
      ('walk-unlinked', 7, '{"reading":"あるく","jmdictSenses":[{"forms":["あるく"],"pos":["動詞"],"verbClasses":["v1"]}]}'),
      ('and', NULL, '{"word":"と","pos":"助詞/格助詞","meanings":{"eng":["and"]}}')`;
    await sql`UPDATE yomiru_practice_cue SET word_peeks=word_peeks || '[["and",6,7,10,12]]'::jsonb
      WHERE source_revision=${other} AND cue_id='c00001'`;
    const phrasePage = await readPostgresVocabulary(sql, phraseRequest);
    assert.deepEqual(phrasePage.phrases.map(({ cue, translation }) => [cue, translation]), [
      [`${other}:c00001`, "I walk in town now."], [`${other}:c00002`, "I read again."],
      [`${pilot}:c00001`, null],
    ]);
    assert.deepEqual(phrasePage.phrases[0].targets, [["walk", 12, 15, 22, 27]]);
    assert.equal(phrasePage.phrases[0].japanese, "今京都と大阪で歩く。");
    assert.deepEqual(phrasePage.phrases[0].japaneseTargets, [[8, 10]]);
    assert.ok(!("source" in phrasePage.phrases[0]) && !("readingTokens" in phrasePage.phrases[0]));
    assert.deepEqual(phrasePage.phrases[0].peeks, [
      nowHint, [...kyotoHint, "名詞"], ["walk", "to walk", 12, 15, 22, 27, "あるく", "動詞", "godan"],
      ["and", "and", 6, 7, 10, 12, "と", "助詞"],
    ]);
    assert.deepEqual(phrasePage.phrases[1].targets, [["read", 2, 4, 5, 9], ["walk", 2, 4, 5, 9]]);
    assert.equal(phrasePage.phrases[1].time, 15_000);
    const localPhrases = await readLocalPracticePhrases(sql, phraseRequest, phrasePage.cards.map(toPracticeCard));
    assert.deepEqual(localPhrases.phrases[0].japaneseTargets, [[8, 10]]);
    assert.deepEqual(localPhrases.phrases[0].peeks, phrasePage.phrases[0].peeks);
    assert.deepEqual(localPhrases.phrases.map(({ cue, translation, targets }) => [cue, translation, targets]),
      phrasePage.phrases.map(({ cue, translation, targets }) => [cue, translation, targets]));
    const conjugatedPeek = ["walk", 12, 16, 22, 28, "歩いた", "walked"];
    await sql`UPDATE yomiru_practice_cue SET hiragana='いまきょうととおおさかであるいた。', romaji='Ima Kyoto to Osaka de aruita.',
      word_peeks=jsonb_set(word_peeks, '{3}', ${sql.json(conjugatedPeek)})
      WHERE source_revision=${other} AND cue_id='c00001'`;
    const contextualPeeks = (await readPostgresVocabulary(sql, phraseRequest)).phrases[0].peeks;
    assert.deepEqual(contextualPeeks.find(([id]) => id === "walk"),
      ["walk", "walked", 12, 16, 22, 28, "歩いた", "動詞", "godan", "あるく"]);
    assert.deepEqual(quizContextSpans(["cue", "", "", 0, 2, 0, 3, contextualPeeks], "now")
      .find(span => span.id === "walk"), {
      id: "walk", meaning: "walked", written: "歩いた", kana: [12, 16], romaji: [22, 28],
      pos: "動詞", verbGroup: "godan", dictionaryForm: "あるく",
    });
    await sql`UPDATE yomiru_practice_cue SET hiragana='いまきょうととおおさかであるく。', romaji='Ima Kyoto to Osaka de aruku.',
      word_peeks=jsonb_set(word_peeks, '{3}', ${sql.json(peeks[3])})
      WHERE source_revision=${other} AND cue_id='c00001'`;
    const following = await readPracticePage(sql, { ...phraseRequest, practice: { ...request.practice, after: [2, "c00002"] } });
    assert.deepEqual(following.phrases.map(({ cue }) => cue), [`${pilot}:c00001`]);
    const rebuilt = gzipSync(JSON.stringify({ version: 1, kind: "practice-cues", sourceRevision: other,
      cues: [["c00003", "いまよむ。", "Ima yomu.", [["now", 0, 2, 0, 3], ["read", 2, 4, 4, 8]]]], examples: [] }));
    const size = rebuilt.length;
    const rebuiltSha = createHash("sha256").update(rebuilt).digest("hex");
    const readArchive = createArchivedPhraseReader(async (path, limit) => {
      assert.equal(path, `analyses/${rebuiltSha}.json.gz`);
      assert.equal(limit, size);
      return { bytes: rebuilt };
    }, { version: 1, phrases: { [other]: { bytes: size, sha256: rebuiltSha } } });
    const archivedPage = await readPhrasePracticePage(sql, phraseRequest, readArchive);
    assert.deepEqual(archivedPage.phrases.map(({ cue, translation }) => [cue, translation]),
      [[`${other}:c00003`, "I read here."]]);
    assert.deepEqual(archivedPage.phrases[0].peeks[0], nowHint);
    assert.deepEqual(archivedPage.next, [1, "c00000"]);
    const remainingPage = await readPhrasePracticePage(sql, { ...phraseRequest,
      practice: { ...request.practice, after: archivedPage.next } }, readArchive);
    assert.deepEqual(remainingPage.phrases.map(({ cue }) => cue), [`${pilot}:c00001`]);
    const alternatives = ["I didn't read it", "I didn't hear it", "I didn't open it", "I didn't see it"];
    const listenChoices = ["ask again", "read", "write", "speak"];
    const listenCard = ["listen", "ききかえす", "kikikaesu", "ask again", "ききかえす", "ask again", ["ask again"],
      1, false, "動詞", null, "聞き返す"];
    const preparedReview = { version: 1, kind: "practice-cues", sourceRevision: other,
      prepared: true, examples: [], supplementalCards: [listenCard],
      coverage: { c00003: { japanese: "読みませんでした。聞き返す。",
        spans: [[0, 2, "read", "ready"], [2, 8, "past", "part_of_question"], [9, 13, "listen", "ready"]] } },
      cues: [["c00003", "よみませんでした。ききかえす。", "Yomimasen deshita. Kikikaesu.",
        [["read", 0, 2, 0, 4], ["past", 2, 8, 4, 17],
          ["alternate", 9, 11, 19, 23, "聞き", "hearing"]],
        "I didn't read it. I'll ask again.",
        [["read", 0, 8, 0, 17, alternatives, [0, 8]], ["listen", 9, 14, 19, 28, listenChoices, [9, 13]]]]] };
    const prepared = gzipSync(JSON.stringify(preparedReview));
    const preparedHash = createHash("sha256").update(prepared).digest("hex");
    const readReviewed = createArchivedPhraseReader(async () => ({ bytes: prepared }),
      { version: 1, phrases: { [other]: { bytes: prepared.length, sha256: preparedHash } } });
    const reviewedPage = await readPhrasePracticePage(sql, { ...phraseRequest, episodes: [{ id: selection }] }, readReviewed);
    assert.equal(reviewedPage.total, 2);
    assert.deepEqual(new Set(reviewedPage.playableIds), new Set(["read", "listen"]));
    assert.deepEqual(reviewedPage.supplementalCards, [listenCard]);
    assert.equal(reviewedPage.phrases[0].translation, "I didn't read it. I'll ask again.");
    assert.equal(reviewedPage.phrases[0].japanese, "読みませんでした。聞き返す。");
    assert.deepEqual(reviewedPage.phrases[0].japaneseTargets, [[0, 8], [9, 13]]);
    const reviewRequest = { scope: "all", publication, mode: "practice-review" };
    assert.deepEqual((await readPracticeReview(sql, reviewRequest, readArchive, [])).sources, []);
    assert.deepEqual((await readPracticeReview(sql, { ...reviewRequest, publication: other }, readReviewed, [other])), { valid: false });
    const { sources, next: lastReview } = await readPracticeReview(sql, reviewRequest, readReviewed, [other]);
    assert.equal(lastReview, null);
    assert.equal(sources[0].id, selection);
    assert.deepEqual(sources[0].title, selectedTitle);
    assert.equal(sources[0].phrases[0].time, 20_000);
    assert.deepEqual(sources[0].phrases[0].japaneseTargets, [[0, 8], [9, 13]]);
    assert.deepEqual(sources[0].phrases[0].targets, reviewedPage.phrases[0].targets);
    assert.deepEqual(sources[0].phrases[0].peeks, reviewedPage.phrases[0].peeks);
    assert.ok(sources[0].phrases[0].peeks.some(([id]) => id === "listen"));
    assert.equal(sources[0].phrases[0].translation, undefined);
    assert.deepEqual(new Set(sources[0].cards.map(([id]) => id)), new Set(["read", "listen"]));
    const fixtureArchive = await readReviewed(sql, { ...reviewRequest, episodes: [{ id: selection }] }, 1);
    const offPage = ["c00999", "あるく。", "Aruku.", [], "I walk.",
      [["walk", 0, 3, 0, 5, ["walk", "run", "eat", "sleep"]]]];
    const readLongEpisode = async () => ({ ...fixtureArchive, wordIds: [...fixtureArchive.wordIds, "walk"],
      cues: [...Array.from({ length: practicePageSize }, (_, index) =>
        [`c${String(index + 1).padStart(5, "0")}`, ...fixtureArchive.cues[0].slice(1)]), offPage] });
    await sql`INSERT INTO yomiru_subtitle_corpus.source_cue VALUES
      (${other}, 'c00999', 999, 99_000, 100_000, 'あるく。', 'あるく。', '[]')`;
    const episodeRequest = { ...phraseRequest, episodes: [{ id: selection }] };
    const firstReviewedPage = await readPhrasePracticePage(sql, episodeRequest, readLongEpisode);
    assert.equal(firstReviewedPage.phrases.length, practicePageSize);
    assert.ok(firstReviewedPage.phrases.every(({ targets }) => targets.every(([id]) => id !== "walk")));
    assert.ok(firstReviewedPage.cards.some(([id]) => id === "walk"));
    assert.ok(firstReviewedPage.fallbackCards.length > 0);
    assert.equal(firstReviewedPage.timeline.duration, 100_000);
    assert.ok(firstReviewedPage.phrases.every(({ duration }) => duration === 100_000));
    assert.deepEqual(firstReviewedPage.timeline.cues,
      [...firstReviewedPage.phrases.map(({ cue }) => cue.split(":").at(-1)), "c00999"]);
    assert.deepEqual(firstReviewedPage.timeline.stops, [[100, "c00001", null],
      [15_000, "c00002", [1, "c00001"]], [20_000, "c00003", [1, "c00002"]],
      [99_000, "c00999", [1, "c00024"]]]);
    const [, , cursor] = firstReviewedPage.timeline.stops.at(-1);
    const sought = await readPhrasePracticePage(sql, { ...episodeRequest,
      practice: { ...episodeRequest.practice, after: cursor } }, readLongEpisode);
    assert.deepEqual(sought.phrases.map(({ cue, time }) => [cue, time]), [[`${other}:c00999`, 99_000]]);
    assert.equal(sought.timeline, undefined);
    const readBoth = (_sql, { episodes: [episode] }) => episode.id === first
      ? { ...fixtureArchive, source: pilot } : fixtureArchive;
    const reviewFirst = await readPracticeReview(sql, reviewRequest, readBoth, [pilot, other]);
    assert.deepEqual(reviewFirst.sources.map(({ id }) => id), [first]);
    assert.equal(reviewFirst.next, first);
    const reviewSecond = await readPracticeReview(sql, { ...reviewRequest, cursor: reviewFirst.next }, readBoth, [pilot, other]);
    assert.deepEqual(reviewSecond.sources, sources);
    assert.equal(reviewSecond.next, null);
    const particleChoices = ["and", "or", "near", "instead of"];
    const particleCard = ["and", "と", "to", "and", "と", "and", ["and"], 1, false, "助詞", null, "と"];
    const { kana, romaji, translation } = phrasePage.phrases[0];
    const readWithParticle = async () => ({
      ...fixtureArchive, wordIds: [...fixtureArchive.wordIds, "and"],
      supplementalCards: [...fixtureArchive.supplementalCards, particleCard],
      cues: [["c00001", kana, romaji, [], translation, [["and", 6, 7, 10, 12, particleChoices, [3, 4]]]],
        ...fixtureArchive.cues],
    });
    const particlePage = await readPhrasePracticePage(sql, episodeRequest, readWithParticle);
    assert.ok(particlePage.playableIds.includes("and"));
    assert.ok(particlePage.reviewedWords.some(([id, reading, meanings]) =>
      id === "and" && reading === "と" && meanings.includes("and")));
    const particleQuestion = nextPhraseQuestion(particlePage.phrases, particlePage.cards.map(toPracticeCard));
    assert.equal(particleQuestion.card.id, "and");
    const attempt = presentPracticeCard(particleQuestion.card, undefined, "particle", 1000);
    const particleProgress = gradePracticeCard(attempt.word, attempt.event, {
      correct: true, choices: particleQuestion.choices.length, spaced: true, at: 1100,
    });
    assert.ok(masteryAt(particleProgress, 1100) > 0);
    const particleReview = createPracticeReview([particleProgress]);
    particleReview.addSources((await readPracticeReview(sql, reviewRequest, readWithParticle, [other])).sources);
    assert.equal(particleReview.questions()[0].card.id, "and");
    const question = nextPhraseQuestion(reviewedPage.phrases, reviewedPage.cards.map(toPracticeCard));
    assert.equal(question.card.id, "read");
    assert.equal(question.choices.find(choice => choice.id === "read").meaning, alternatives[0]);
    assert.equal(question.example[1].slice(question.example[3], question.example[4]), "よみませんでした");
    assert.equal(question.example[2].slice(question.example[5], question.example[6]), "Yomimasen deshita");
    assert.deepEqual(quizContextSpans(question.example, question.card.id), [
      { kana: [0, 8], romaji: [0, 17] },
      { id: "listen", written: "聞き返す", meaning: "ask again", kana: [9, 14], romaji: [19, 28], pos: "動詞" },
    ]);
    const supplemental = nextPhraseQuestion(reviewedPage.phrases, reviewedPage.cards.map(toPracticeCard),
      question.line, question.word + 1, false, reviewedPage.fallbackCards.map(toPracticeCard));
    assert.equal(supplemental.card.id, "listen");
    assert.equal(supplemental.card.written, "聞き返す");
    assert.ok(supplemental.choices.every(choice => choice.meaning !== "read"));
    assert.ok(!quizContextSpans(supplemental.example, supplemental.card.id).some(span => span.id === "listen"));
    const { word, event } = presentPracticeCard(question.card, undefined, "appearance", 1000);
    const progress = gradePracticeCard(word, event, {
      correct: question.choices.find(choice => choice.meaning === alternatives[0]).id === question.card.id,
      choices: question.choices.length, spaced: true, at: 1100,
    });
    assert.equal(progress.id, "read");
    assert.equal(Math.round(masteryAt(progress, 1100)), 9);
    assert.equal((await readPostgresVocabulary(sql, { ...translationRequest, cue: `${pilot}:c00002` })).translation, null);
    assert.equal((await readPostgresVocabulary(sql, { ...translationRequest, publication: generation })).valid, false);
    await sql`UPDATE yomiru_subtitle_corpus.translation SET provenance='rendered'`;
    await sql`UPDATE yomiru_subtitle_corpus.translation_cue SET cue_id=NULL`;
    assert.equal((await readPostgresVocabulary(sql, translationRequest)).translation, "I read again.");
    await sql`INSERT INTO yomiru_subtitle_corpus.translation_cue VALUES
      (${generation}, 3, NULL, 15000, 16000, 'A different line occupies the same time.')`;
    assert.equal((await readPostgresVocabulary(sql, translationRequest)).translation, null);
    await sql`DELETE FROM yomiru_subtitle_corpus.translation_cue WHERE ordinal=3`;
    await sql`UPDATE yomiru_incremental_track SET detail=detail||'{"superseded":true}'::jsonb`;
    assert.equal((await readPostgresVocabulary(sql, translationRequest)).translation, null);
    // The public database can serve timed cues without a private translation choice.
    const ass = Buffer.from([
      "[Script Info]", "[Events]", "Format: Layer,Start,End,Style,Text",
      "Dialogue: 0,0:00:00.10,0:00:00.90,Japanese,いま あるく。",
      "Dialogue: 0,0:00:00.10,0:00:00.90,English,{\\i1}I walk now, then rest.",
      "Dialogue: 0,0:00:15.00,0:00:16.00,Japanese,またよむ。",
      "Dialogue: 0,0:00:15.00,0:00:16.00,English,I read again.",
      "Dialogue: 0,0:00:15.00,0:00:16.00,English,A different line at the same time.",
    ].join("\n"));
    const digest = createHash("sha256").update(ass).digest("hex");
    const descriptor = { lang: "eng", generation, anchor, sha256: digest, bytes: ass.length,
      path: `/library/${digest}.ass`, script: "romaji" };
    await sql`DELETE FROM yomiru_subtitle_corpus.choice`;
    await sql`UPDATE yomiru_incremental_track SET detail=${sql.json(descriptor)} WHERE id=${generation}`;
    const renderedPage = await readPracticePage(sql, { ...request, order: "subtitle" });
    assert.equal(renderedPage.canonicalContext, true);
    assert.deepEqual(renderedPage.renderedPractice.timings, { [`${other}:c00001`]: [10, 90, ["read", "walk"]] });
    let trackReads = 0;
    const usePublishedTrack = createRenderedPracticeReader(async selected => {
      assert.deepEqual(selected, descriptor);
      trackReads++;
      return ass;
    });
    const playable = await usePublishedTrack({ mode: "practice-page" }, renderedPage);
    assert.deepEqual(playable.lines, { [`${other}:c00001`]: ["read", "walk"] });
    const renderedWithPeeks = await addArchive(sql, { ...request, order: "subtitle" }, playable);
    assert.deepEqual(toPracticeCard(renderedWithPeeks.cards[0]).examples,
      [toPracticeCard(renderedPage.cards[0]).examples[0], ...enrichedRead.examples]);
    const fallback = { ...translationRequest, cue: `${other}:c00001` };
    const translated = await usePublishedTrack(fallback, await readPostgresVocabulary(sql, fallback));
    assert.equal(translated.translation, "I walk now, then rest.");
    const overlap = await usePublishedTrack(translationRequest, await readPostgresVocabulary(sql, translationRequest));
    assert.equal(overlap.translation, null);
    const renderedPhrases = await usePublishedTrack(phraseRequest, await readPostgresVocabulary(sql, phraseRequest));
    assert.equal(renderedPhrases.phrases[0].translation, "I walk now, then rest.");
    assert.equal(renderedPhrases.phrases[1].translation, null);
    assert.equal(trackReads, 1);
    await sql`INSERT INTO yomiru_practice_cue (source_revision, cue_id, hiragana, romaji, word_peeks)
      SELECT ${pilot}, 'c'||lpad(n::text, 5, '0'), 'あるく', 'Aruku', '[["walk",0,3,0,5]]'::jsonb
      FROM generate_series(3, ${practicePageSize + 1}::int) AS number(n)`;
    const firstPage = await readPracticePage(sql, phraseRequest);
    assert.equal(firstPage.phrases.length, practicePageSize);
    const nextPage = await readPracticePage(sql, { ...phraseRequest,
      practice: { ...phraseRequest.practice, after: firstPage.next } });
    assert.equal(new Set([...firstPage.phrases, ...nextPage.phrases].map(({ cue }) => cue)).size, practicePageSize + 2);
    assert.equal(nextPage.phrases.at(-1).cue, `${pilot}:c${String(practicePageSize + 1).padStart(5, "0")}`);

    for (const [video, id, written, reading, romaji, meaning] of [
      [selection, "blue", "青い", "あおい", "aoi", "blue"],
      [selection, "green", "緑", "みどり", "midori", "green (colour)"],
      [first, "red", "赤い", "あかい", "akai", "red"],
      [first, "yellow", "黄色い", "きいろい", "kiiroi", "yellow"],
    ]) {
      await sql`INSERT INTO yomiru_incremental_dictionary (id, detail) VALUES (${id}, ${sql.json({
        word: written, reading, romaji, pos: "形容詞", meanings: { eng: [meaning] },
      })})`;
      await sql`INSERT INTO yomiru_incremental_occurrence VALUES (${video}, ${id}, '{"count":1}')`;
    }
    const colorArchive = { source: other, wordIds: ["blue"], cues: [
      ["c00999", "あおいいろだ。", "Aoi iro da.", [], "It's blue.",
        [["blue", 0, 3, 0, 3, ["blue", "red"]]]],
    ] };
    const colorPage = await readPhrasePracticePage(sql, { ...phraseRequest, episodes: [{ id: selection }] },
      async () => colorArchive);
    assert.deepEqual(colorPage.playableIds, ["blue"]);
    assert.ok(colorPage.cards.some(([id]) => id === "green"));
    const colorQuestion = nextPhraseQuestion(colorPage.phrases, colorPage.cards.map(toPracticeCard),
      0, 0, true, colorPage.fallbackCards.map(toPracticeCard));
    assert.equal(colorQuestion.englishTarget, undefined);
    assert.deepEqual(new Set(colorQuestion.choices.map(({ meaning }) => meaning)),
      new Set(["blue", "green (colour)", "red", "yellow"]));

    // A separate reviewed source stays playable after the original track row is purged.
    const migratedId = createHash("sha256").update(JSON.stringify(["playback", generation, digest])).digest("hex");
    await sql`ALTER TABLE yomiru_practice_context_title ADD COLUMN vocabulary_source_revision text`;
    await sql`UPDATE yomiru_practice_context_title SET vocabulary_source_revision=${pilot} WHERE video_id=${selection}`;
    await sql`UPDATE yomiru_incremental_vocabulary SET manifest_sha256=${pilot}, descriptor=${sql.json({ sha256: pilot })}
      WHERE video_id=${selection}`;
    await sql`UPDATE yomiru_subtitle_corpus.translation SET provenance='paired'`;
    await sql`UPDATE yomiru_subtitle_corpus.translation_cue SET cue_id='c00002' WHERE ordinal=2`;
    await sql`INSERT INTO yomiru_subtitle_corpus.choice VALUES (${publication}, ${selection}, ${other}, 'eng', ${generation})`;
    await sql`INSERT INTO yomiru_subtitle_corpus.release_review VALUES (${selection}, ${generation}, ${pilot}, ${other},
      ${sql.json({ ...preparedReview, translationId: generation, playbackTrackId: generation })})`;
    await sql`DELETE FROM yomiru_incremental_track_video WHERE track_id=${generation}`;
    await sql`DELETE FROM yomiru_incremental_track WHERE id=${generation}`;
    await sql`INSERT INTO yomiru_incremental_track (id, detail) VALUES (${migratedId},
      ${sql.json({ ...descriptor, generation: pilot, playbackReady: true, sha256: other })})`;
    await sql`INSERT INTO yomiru_incremental_track_video VALUES ('series', ${selection}, ${migratedId})`;
    const storedArchive = createArchivedPhraseReader(() => assert.fail("Expected a stored review"),
      { phrases: {} }, createStoredPhraseReader());
    const availableTitles = () => readReviewedPracticeTitles(sql, publication, [first, selection]);
    assert.deepEqual(await availableTitles(), new Set());
    const reviewedRequest = { ...episodeRequest, requireReviewed: true };
    assert.equal((await readPhrasePracticePage(sql, reviewedRequest, storedArchive)).practiceUnsupported, true);
    await sql`UPDATE yomiru_incremental_track SET detail=${sql.json({ ...descriptor, generation: pilot, playbackReady: true })}
      WHERE id=${migratedId}`;
    assert.deepEqual(await availableTitles(), new Set());
    assert.equal((await readPhrasePracticePage(sql, { ...reviewedRequest, questionFormat: "typed-v1" },
      storedArchive)).practiceUnsupported, true);
    assert.deepEqual((await readPhrasePracticePage(sql, reviewedRequest, storedArchive)).phrases,
      reviewedPage.phrases.map(phrase => ({ ...phrase, duration: firstReviewedPage.timeline.duration })));
    assert.equal((await readPostgresVocabulary(sql, translationRequest)).translation, "I read again.");
    await sql`UPDATE yomiru_incremental_vocabulary SET descriptor='{}' WHERE video_id=${selection}`;
    assert.deepEqual(await availableTitles(), new Set());

    await sql`DELETE FROM yomiru_practice_example WHERE source_revision=${other} AND cue_id='c00002' AND word_id='walk'`;
    await sql`UPDATE yomiru_practice_context_title SET anchor=${"e".repeat(64)} WHERE video_id=${selection}`;
    const wrongRevision = await readPracticePage(sql, request, false);
    assert.ok(wrongRevision.cards.every(card => !toPracticeCard(card).examples));
    await sql`ALTER TABLE yomiru_practice_cue DROP COLUMN word_peeks`;
    const unmigrated = await addLocalPracticeExamples(sql, baseline, request, pilot);
    assert.deepEqual(unmigrated.cards.map(toPracticeCard).find(card => card.id === "walk").examples, [example]);
  } finally {
    if (previous === undefined) delete process.env.YOMIRU_PRACTICE_CONTEXT;
    else process.env.YOMIRU_PRACTICE_CONTEXT = previous;
    await sql.end();
    try {
      if (corpusCreated) await admin`DROP SCHEMA yomiru_subtitle_corpus CASCADE`;
      await admin`DROP SCHEMA ${admin(schema)} CASCADE`;
    }
    finally { await admin.end(); }
  }
});
