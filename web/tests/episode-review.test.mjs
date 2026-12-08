import assert from "node:assert/strict";
import { test } from "node:test";
import { release, verifyLivePractice, verifyPreparedPractice } from "../scripts/release-episode.mjs";
import { artworkDescriptor, validateArtworkAsset, validateArtworkIndex } from "../lib/episode-artwork.mjs";

const artworkBytes = Buffer.from("UklGRi4AAABXRUJQVlA4TCEAAAAvf8JZAAdQk140p/8BIUHi//FWIvqf8Z///Oc///nP/wsA", "base64");

const videoId = "tt1234567:1:1";
const artwork = artworkDescriptor(videoId, artworkBytes);
const publication = "d".repeat(64);
const sourceRevision = "a".repeat(64);
const word = "ja-" + "c".repeat(64);
const translationId = "b".repeat(64);
const vocabulary = { words: [{ id: word, word: "猫", reading: "ねこ", romaji: "neko",
  meanings: { eng: ["cat"] }, pos: "名詞", count: 2 }] };
const card = [word, "ねこ", "neko", "cat", "ねこ", "cat", ["cat"], 1, false, "名詞", null, "猫"];
const cueIds = ["c00001", "c00002"];
const target = [word, 0, 2, 0, 4, ["cat", "dog", "rabbit", "horse"], [0, 1]];
const peek = [word, "cat", 0, 2, 0, 4, "猫"];
const source = { id: sourceRevision, cues: cueIds.map((id, index) => ({ id, start: 1000 * index })) };
const practice = { sourceRevision, translationId,
  cues: cueIds.map(id => [id, "ねこ", "Neko", [target.slice(0, 5)], "A cat.", [target]]),
  coverage: Object.fromEntries(cueIds.map(id => [id, { japanese: "猫", spans: [[0, 1, word, "ready"]] }])) };

test("episode artwork is bound to a covered episode and verified by hash and dimensions", () => {
  const index = { artwork: [artwork], tracks: [{ type: "series", videoIds: [videoId] }] };
  assert.doesNotThrow(() => validateArtworkIndex(index));
  assert.doesNotThrow(() => validateArtworkAsset(artwork, artworkBytes));
  assert.throws(() => validateArtworkIndex({ ...index, artwork: [artwork, artwork] }), /descriptor/);
  assert.throws(() => validateArtworkIndex({ ...index, tracks: [] }), /descriptor/);
  assert.throws(() => validateArtworkAsset({ ...artwork, sha256: "a".repeat(64) }, artworkBytes), /integrity/);
  const malformed = Buffer.from(artworkBytes);
  malformed[21] = 0;
  assert.throws(() => artworkDescriptor(videoId, malformed), /640 × 360/);
});

function livePage(index) {
  return { valid: true, revision: publication, total: 1, playableIds: [word], cards: [card],
    next: index === 0 ? [1, "c00001"] : null,
    phrases: [{ cue: `${sourceRevision}:${cueIds[index]}`, time: 1000 * index,
      kana: "ねこ", romaji: "Neko", translation: "A cat.", targets: [target],
      japanese: "猫", japaneseTargets: [[0, 1]], peeks: [peek] }] };
}

test("completed review is required before staging a release", async () => {
  await assert.rejects(release({ "dry-run": true }), /Choose --prepare-review/);
  await assert.rejects(release({ "prepare-review": "/draft", executor: "/uploader" }), /private draft/);
  await assert.rejects(release({ review: "/review", "practice-parent": "a".repeat(64) }), /Practice-only/);
});

test("full practice replay validates all occurrences and mastery links", async () => {
  assert.equal(verifyPreparedPractice(practice, vocabulary), 2);
  assert.throws(() => verifyPreparedPractice(practice, { words: [] }), /cannot be reproduced/);
  let page = 0;
  const read = async (_, { body }) => {
    assert.deepEqual(JSON.parse(body).practice.after, page === 0 ? undefined : [1, "c00001"]);
    return livePage(page++);
  };
  assert.equal(await verifyLivePractice(videoId, publication, practice, source, read), 2);
  await assert.rejects(verifyLivePractice(videoId, publication, practice, source, async () =>
    ({ ...livePage(0), next: null })), /ended before the last reviewed cue/);
  await assert.rejects(verifyLivePractice(videoId, publication, practice, source, async () =>
    livePage(1)), /differs from the reviewed cue/);
});

test("episode verification catches missing peeks in the compiled and served exercise", async () => {
  const incomplete = structuredClone(practice);
  incomplete.cues[0][3] = [];
  assert.throws(() => verifyPreparedPractice(incomplete, vocabulary), /Missing Practice word peek in c00001/);
  const live = livePage(0);
  live.phrases[0].peeks = [];
  await assert.rejects(verifyLivePractice(videoId, publication, practice, source, async () => live),
    /Missing Practice word peek/);
});

test("episode verification catches a reviewed distractor that matches a word peek", () => {
  const conflicting = structuredClone(practice);
  const [cue, , , peeks] = conflicting.cues[0];
  conflicting.cues[0] = [cue, "ねこといぬ", "Neko to inu", [...peeks, ["dog", 3, 5, 8, 11, "犬", "dog"]],
    "A cat and a dog.", [target]];
  conflicting.coverage[cue].japanese = "猫と犬";
  assert.throws(() => verifyPreparedPractice(conflicting, vocabulary), /cannot be reproduced/);
});

test("live Practice replay reads the publication from the public response header", async t => {
  let page = 0;
  t.mock.method(globalThis, "fetch", async () => {
    const { revision, valid, ...body } = livePage(page++);
    return Response.json(body, { headers: { "X-Yomiru-Publication": revision } });
  });
  assert.equal(await verifyLivePractice(videoId, publication, practice, source), 2);
});

test("activation requires the exact staged review and serves its reviewed Practice", {
  skip: !process.env.YOMIRU_TEST_PG_SOCKET,
}, async t => {
  const previousContext = process.env.YOMIRU_PRACTICE_CONTEXT;
  process.env.YOMIRU_PRACTICE_CONTEXT = "1";
  t.after(() => {
    if (previousContext === undefined) delete process.env.YOMIRU_PRACTICE_CONTEXT;
    else process.env.YOMIRU_PRACTICE_CONTEXT = previousContext;
  });
  const { createHash } = await import("node:crypto");
  const { fileURLToPath } = await import("node:url");
  const { default: postgres } = await import("postgres");
  const { createArchivedPhraseReader, createStoredPhraseReader, readReviewedPracticeTitles } =
    await import("../lib/archived-practice.mjs");
  const { readPostgresCatalogue } = await import("../lib/postgres-catalogue.mjs");
  const { readPostgresPracticeProgress } = await import("../lib/postgres-practice-progress.mjs");
  const { createIncrementalStore } = await import("../lib/incremental-publication.mjs");
  const { readPhrasePracticePage, readPracticeReview } = await import("../lib/postgres-vocabulary.mjs");
  const { readIndexedPracticeReview } = await import("../lib/indexed-practice-review.mjs");
  const connection = { host: process.env.YOMIRU_TEST_PG_SOCKET, max: 1, onnotice: () => {} };
  const manager = postgres({ ...connection, database: "postgres" });
  const database = `review_test_${process.pid}`;
  await manager`CREATE DATABASE ${manager(database)}`;
  const sql = postgres({ ...connection, database });
  try {
    for (const schema of ["schema", "incremental", "serving", "practice-context", "subtitle-corpus",
      "episode-corpus-publisher"]) await sql.file(fileURLToPath(new URL(`../db/${schema}.sql`, import.meta.url)));

    const anchor = "e".repeat(64);
    const vocabularyRevision = "f".repeat(64);
    const generation = "1".repeat(64);
    const stagedRevision = "2".repeat(64);
    const reviewId = "3".repeat(64);
    const document = Buffer.from("synthetic subtitle");
    const sha256 = createHash("sha256").update(document).digest("hex");
    const track = { id: "4".repeat(64), generation, anchor, lang: "eng", script: "romaji",
      type: "series", videoIds: [videoId], sha256, path: `/library/${sha256}.ass`, bytes: document.length,
      source: { label: "Synthetic" } };
    const sourceDocument = { ...source, anchor, wordIds: [word], cues: source.cues.map(cue => ({ ...cue,
      end: cue.start + 900, japanese: "猫", reading_source: "猫(ねこ)", tokens: [[0, 1, 0]] })) };
    const title = { videoId, sourceRevision, anchor };
    const packageWithoutReview = { version: 1, publication: stagedRevision, titles: [title], sources: [sourceDocument],
      translations: [{ id: translationId, sourceRevision, provenance: "paired", generation, language: "eng",
        trackId: track.id, cues: sourceDocument.cues.map(({ id, start, end }) => ({ id, start, end, text: "A cat." })) }],
      choices: [{ videoId, language: "eng", translationId }],
      contexts: [{ sourceRevision, examples: [], cues: [] }],
      tracks: [{ descriptor: track, translationId }],
      renditions: [{ sha256, bytes: document.length, header: document.toString(), events: [] }],
    };
    const descriptor = { sha256: vocabularyRevision, anchor };
    const episode = { revision: stagedRevision, tracks: [track], metadata: [],
      catalogue: [{ id: videoId, artwork, vocabulary: descriptor, translations: [{ code: "eng", label: "English" }] }],
      source: { anchor, manifest: { sha256: sourceRevision }, original: { sha256: sourceRevision } },
      vocabulary: [{ id: videoId, descriptor,
        header: { anchor }, words: [{ id: word, count: 2 }] }], dictionary: vocabulary.words,
    };
    const typedTarget = [...target, "word-meaning"];
    const typedPractice = { ...practice, questionFormat: "typed-v1",
      cues: practice.cues.map(cue => [...cue.slice(0, 5), [typedTarget]]) };
    const releaseReview = { version: 1, videoId, sourceRevision, translationId, reviewId,
      vocabularyRevision, vocabularyDigest: vocabularyRevision, practice: { ...typedPractice, anchor,
        version: 1, prepared: true, kind: "practice-cues", examples: [],
        coverage: Object.fromEntries(cueIds.map(id => [id, { japanese: "猫", spans: [[0, 1, word, "ready"]] }])) } };
    await sql`INSERT INTO yomiru_publication VALUES (${publication}, ${Buffer.from("baseline")})`;
    await sql`INSERT INTO yomiru_incremental_head (baseline, revision, catalogue_revision, serving)
      VALUES (${publication}, ${publication}, ${publication}, true)`;
    const store = createIncrementalStore(sql);
    const storeReview = payload => sql`SELECT yomiru_corpus_publisher.prepare(${sql.json(payload)}) AS receipt`;
    await assert.rejects(store.publishEpisode(episode, publication), /reviewed episode release/);
    assert.equal(await store.current(), publication);
    await assert.rejects(storeReview(packageWithoutReview), /completed subtitle and Practice release review/);
    const mismatched = structuredClone(releaseReview);
    mismatched.practice.cues[1][4] = "An unrelated line.";
    await assert.rejects(storeReview({ ...packageWithoutReview, releaseReview: mismatched }), /do not match/);

    const [{ receipt }] = await storeReview({ ...packageWithoutReview, releaseReview });
    assert.equal(receipt.reviewId, reviewId);
    await storeReview({ ...packageWithoutReview, releaseReview });
    await assert.rejects(store.publishEpisode({ ...episode, tracks: [{ ...track, generation: "5".repeat(64) }] },
      publication), /reviewed episode release/);
    const ambiguous = structuredClone(episode);
    ambiguous.dictionary[0].meanings.eng.push("dog");
    const checked = await store.publishEpisode(ambiguous, publication, { preflight: true, reviewId });
    assert.deepEqual(checked, { checked: true, previous: publication, snapshot: stagedRevision, reviewId,
      conflicts: cueIds.map(cue => ({ videoId, wordId: word, cue, position: 1, reason: "distractor-is-dictionary-meaning" })) });
    await assert.rejects(store.publishEpisode(ambiguous, publication), /staged Practice dictionary/);
    assert.equal(await store.current(), publication);
    assert.equal((await sql`SELECT id FROM yomiru_incremental_catalogue`).length, 0);
    assert.equal((await sql`SELECT id FROM yomiru_incremental_dictionary`).length, 0);
    assert.deepEqual((await store.publishEpisode(episode, publication, { preflight: true, reviewId })).conflicts, []);
    assert.deepEqual((await store.publishEpisode(episode, publication, { preflight: true, reviewId: "6".repeat(64) })).conflicts,
      [{ videoId, reason: "missing-matching-review" }]);

    const readArchive = createArchivedPhraseReader(() => assert.fail("unexpected static archive"), {}, createStoredPhraseReader());
    const request = { scope: "titles", episodes: [{ id: videoId }], mode: "practice-page", order: "phrase" };
    const reviewRequest = { scope: "all", mode: "practice-review", publication };
    assert.equal(await readArchive(sql, { ...request, publication }, 1), null);
    assert.deepEqual(await readReviewedPracticeTitles(sql, publication, [videoId]), new Set());
    assert.deepEqual((await readPracticeReview(sql, reviewRequest, readArchive, [])).sources, []);
    assert.deepEqual((await readIndexedPracticeReview(sql, { publication, targets: [{ id: word }] })).sources, []);
    const { revision } = await store.publishEpisode(episode, publication, { reviewId });
    assert.equal((await store.publishEpisode(episode, publication)).unchanged, true);
    const served = await readPhrasePracticePage(sql, { ...request, publication: revision,
      requireReviewed: true, practice: { after: null, checks: [] } }, readArchive);
    assert.equal(await verifyLivePractice(videoId, revision, typedPractice, source, async () => served), 2);
    const [published] = (await readPostgresCatalogue(sql, {})).page.rows;
    assert.equal(published.practiceSupported, true);
    assert.deepEqual(published.artwork, artwork);
    assert.deepEqual((await store.library(revision)).index.artwork, [artwork]);
    await assert.rejects(store.publishEpisode(episode, publication, { preflight: true, reviewId }), /catalogue changed/);
    const scopesFor = result => new Map(result.scopes.map(([kind, id, words]) => [`${kind}:${id}`, [...words]]));
    const progress = scopesFor(await readPostgresPracticeProgress(sql, revision));
    assert.deepEqual(progress.get(`title:${videoId}`), served.reviewedWords);
    assert.deepEqual(progress.get("selection:"), served.reviewedWords);
    const review = await readPracticeReview(sql, { ...reviewRequest, publication: revision }, readArchive, []);
    assert.deepEqual(review.sources.map(({ id }) => id), [videoId]);
    assert.deepEqual(review.sources[0].phrases.map(phrase => phrase.targets), [[typedTarget], [typedTarget]]);
    assert.deepEqual(review.sources[0].phrases[0].readingHints, [[0, 1, "ねこ"]]);
    assert.equal(review.next, null);
    const indexed = await readIndexedPracticeReview(sql, { publication: revision, targets: [
      { id: word, reading: "ねこ", meaning: "cat", answer: "cat", cue: `${sourceRevision}:${cueIds[0]}` },
      { id: "grammar:past" },
    ] });
    assert.equal(indexed.valid, true);
    assert.equal(indexed.sources.length, 1);
    assert.equal(indexed.sources[0].phrases[0].cue, `${sourceRevision}:${cueIds[1]}`);
    assert.deepEqual(indexed.sources[0].phrases[0].targets, [typedTarget]);
    assert.deepEqual(indexed.sources[0].phrases[0].readingHints, [[0, 1, "ねこ"]]);
    assert.deepEqual(indexed.sources[0].phrases[0].peeks, [[...peek, "名詞"]]);
    assert.equal((await readIndexedPracticeReview(sql, { publication, targets: [{ id: word }] })).valid, false);

    await sql`UPDATE yomiru_incremental_vocabulary SET descriptor = jsonb_set(descriptor, '{sha256}',
      to_jsonb(${"6".repeat(64)}::text)) WHERE video_id = ${videoId}`;
    const { page: { rows: [stale] } } = await readPostgresCatalogue(sql, {});
    assert.equal(stale.practiceSupported, undefined);
    assert.deepEqual((await readIndexedPracticeReview(sql, {
      publication: revision, targets: [{ id: word }],
    })).sources, []);
    assert.ok(stale.translations.some(({ code }) => code === "eng"));
    const staleProgress = scopesFor(await readPostgresPracticeProgress(sql, revision));
    assert.equal(staleProgress.has(`title:${videoId}`), false);
    assert.deepEqual(staleProgress.get("selection:"), []);
    const unsupported = await readPhrasePracticePage(sql, { ...request, publication: revision,
      requireReviewed: true, practice: { after: null, checks: [] } }, async () => null);
    assert.deepEqual(unsupported, { revision, valid: true, practiceUnsupported: true });

    const following = "tt1234567:1:2";
    const unreviewed = "tt1234567:1:3";
    const hidden = "tt1234567:1:4";
    await sql`INSERT INTO yomiru_incremental_catalogue (id, show_id, search_text, detail)
      VALUES (${following}, 'tt1234567', '', '{}'), (${unreviewed}, 'tt1234567', '', '{}'),
        (${hidden}, 'tt1234567', '', '{"unlisted": true}')`;
    const extra = ["supplemental", "なみ", "nami", "wave", "なみ", "wave", ["wave"]];
    const aggregated = scopesFor(await readPostgresPracticeProgress(sql, revision, {
      readTitles: async (_sql, _publication, ids) => new Set(ids.filter(id => id !== unreviewed)),
      readArchive: async (_sql, { episodes: [{ id }] }) => ({
        wordIds: [word, extra[0]], supplementalCards: id === videoId ? [card] : [card, extra],
      }),
    }));
    assert.deepEqual(aggregated.get(`title:${following}`), [
      [word, "ねこ", ["cat"]], ["supplemental", "なみ", ["wave"]],
    ]);
    assert.equal(aggregated.has(`title:${unreviewed}`), false);
    assert.equal(aggregated.has(`title:${hidden}`), false);
    assert.deepEqual(aggregated.get("group:tt1234567"), aggregated.get(`title:${following}`));
    assert.deepEqual(aggregated.get("selection:"), aggregated.get(`title:${following}`));
    await sql`UPDATE yomiru_incremental_vocabulary SET descriptor = ${sql.json(descriptor)}
      WHERE video_id = ${videoId}`;
    const updated = structuredClone(releaseReview);
    updated.reviewId = "7".repeat(64);
    updated.practice.cues[0][5] = [[...typedTarget.slice(0, 5),
      ["feline", "dog", "rabbit", "horse"], ...typedTarget.slice(6)]];
    const baseRequest = { previousPublication: revision, previousReviewId: reviewId };
    const requestUpdate = (action, changes = {}, review = updated) => sql.begin(async tx => {
      await tx`SET LOCAL ROLE yomiru_corpus_ingest`;
      const [row] = await tx`SELECT yomiru_corpus_publisher.prepare(${tx.json({
        ...packageWithoutReview, releaseReview: review,
        practiceUpdate: { ...baseRequest, action, ...changes },
      })}) AS receipt`;
      return row.receipt.practiceUpdate;
    });
    await assert.rejects(requestUpdate("activate"), /Stage the exact Practice review/);
    await assert.rejects(requestUpdate("stage", { previousPublication: publication }), /active Practice review changed/);
    await assert.rejects(requestUpdate("stage", { previousReviewId: "8".repeat(64) }), /active Practice review changed/);
    assert.deepEqual(await requestUpdate("stage"), { revision, unchanged: false });
    assert.deepEqual(await requestUpdate("stage"), { revision, unchanged: true });
    assert.equal(await store.current(), revision);
    assert.equal((await sql`SELECT count(*)::int AS n FROM yomiru_subtitle_corpus.release_review_revision`)[0].n, 2);
    assert.equal((await sql`SELECT review_id FROM yomiru_subtitle_corpus.release_review`)[0].review_id, reviewId);
    const altered = structuredClone(updated);
    altered.practice.cues[0][5][0][5][0] = "kitty";
    await assert.rejects(requestUpdate("activate", {}, altered), /staged Practice review differs/);
    const interveningRevision = "9".repeat(64);
    await sql`UPDATE yomiru_incremental_head SET revision = ${interveningRevision} WHERE singleton`;
    await assert.rejects(requestUpdate("activate"), /active Practice review changed/);
    const baseChanged = { previousPublication: interveningRevision };
    await assert.rejects(requestUpdate("activate", baseChanged), /Stage the exact Practice review/);
    assert.deepEqual(await requestUpdate("stage", baseChanged), { revision: interveningRevision, unchanged: false });
    const result = await requestUpdate("activate", baseChanged);
    assert.notEqual(result.revision, interveningRevision);
    assert.equal(result.unchanged, false);
    assert.deepEqual(await requestUpdate("activate", baseChanged), { revision: result.revision, unchanged: true });
    assert.equal(await store.current(), result.revision);
    const [head] = await sql`SELECT catalogue_revision FROM yomiru_incremental_head WHERE singleton`;
    assert.equal(head.catalogue_revision, revision);
    assert.equal((await sql`SELECT count(*)::int AS n FROM yomiru_incremental_track`)[0].n, 1);
    const refreshed = await readPhrasePracticePage(sql, { ...request, publication: result.revision,
      requireReviewed: true, practice: { after: null, checks: [] } }, readArchive);
    assert.equal(await verifyLivePractice(videoId, result.revision, updated.practice, source, async () => refreshed), 2);
    const indexedAfter = await sql`SELECT answer FROM yomiru_subtitle_corpus.practice_question ORDER BY cue_id`;
    assert.deepEqual(indexedAfter.map(row => row.answer), ["feline", "cat"]);
  } finally {
    await sql.end({ timeout: 1 });
    await manager`DROP DATABASE ${manager(database)}`;
    await manager.end({ timeout: 1 });
  }
});
