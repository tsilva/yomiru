import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { createResetHandler } from "../api/catalogue-reset.mjs";
import { applyCatalogueReset, catalogueResetScope, finalizeCatalogueReset, planCatalogueReset } from "../lib/catalogue-reset.mjs";
import { protectSubtitleUpload } from "../lib/subtitle-cleanup.mjs";

const hash = value => createHash("sha256").update(value).digest("hex");
const key = value => `library/${hash(value)}.ass`;
const keep = ["tt0112159:1:1", "tt4083422:1:1", "tt8086718:1:1"];
const legacy = [keep[0]];
const retired = "tt1234567:1:1";
const track = (id, videos, path = key(id), attributes = {}) => ({
  id: hash(id), path: `/${path}`, videoIds: videos, lang: "eng", ...attributes,
});

test("reset protects shared bytes and all retained reference tracks", () => {
  const protectedReference = track("reference", legacy, undefined, { superseded: true });
  const oldPremiere = track("old premiere", [keep[1]], undefined, { superseded: true });
  const shared = track("shared file", [retired], protectedReference.path.slice(1));
  const plan = catalogueResetScope([protectedReference, oldPremiere, shared], keep, legacy);
  assert.deepEqual(plan.keys, [oldPremiere.path.slice(1)]);
  assert.deepEqual(plan.ids, [oldPremiere.id, shared.id].sort());
  assert.deepEqual(plan.titles, [retired]);
  assert.throws(() => catalogueResetScope([track("alias", [keep[0], retired])], keep, legacy), /shares video IDs/);
});

test("reset endpoint requires production and its dedicated workflow identity", async () => {
  const handler = createResetHandler({ environment: { VERCEL_ENV: "production" }, authorize: async () => false,
    getDatabase: () => assert.fail("An unauthenticated request reached the database") });
  const request = { method: "POST", headers: { host: "yomiru.tsilva.eu" }, body: { action: "apply" } };
  const codes = [];
  const response = { setHeader() {}, status(code) { codes.push(code); return this; }, end() {} };
  await handler({ ...request, method: "GET" }, response);
  await handler(request, response);
  assert.deepEqual(codes, [404, 401]);
});

test("reset withdraws scoped tracks and reviews atomically and resumes deletion by receipt", {
  skip: !process.env.YOMIRU_TEST_PG_SOCKET,
}, async () => {
  const sql = postgres({ host: process.env.YOMIRU_TEST_PG_SOCKET, database: "postgres",
    max: 2, onnotice: () => {} });
  const database = `catalogue_reset_${process.pid}`;
  await sql`CREATE DATABASE ${sql(database)}`;
  const scoped = postgres({ host: process.env.YOMIRU_TEST_PG_SOCKET, database, max: 2, onnotice: () => {} });
  const previous = hash("previous");
  try {
    const connection = await scoped.reserve();
    try {
      for (const name of ["schema", "incremental", "serving", "practice-context", "subtitle-uploads", "subtitle-corpus"]) {
        await connection.file(fileURLToPath(new URL(`../db/${name}.sql`, import.meta.url)));
      }
    } finally { connection.release(); }
    await scoped`INSERT INTO yomiru_publication VALUES (${previous}, ''::bytea)`;
    await scoped`INSERT INTO yomiru_incremental_head (baseline, revision, catalogue_revision, serving)
      VALUES (${previous}, ${previous}, ${previous}, true)`;
    await scoped`INSERT INTO yomiru_incremental_dictionary (id, detail) VALUES ('word', '{"word":"読む"}')`;
    await scoped`INSERT INTO yomiru_incremental_word_coverage VALUES ('word', 4)`;
    for (const id of [...keep, retired]) {
      const source = hash(`source ${id}`), vocabulary = hash(`vocabulary ${id}`);
      const translation = hash(`translation ${id}`), generation = hash(`generation ${id}`);
      const tracks = (id === retired ? ["romaji"] : ["romaji", legacy.includes(id) ? "kana" : "furigana"])
        .map(script => track(`${id} ${script}`, [id], undefined, { script, generation }));
      const detail = { id, title: `Title ${id}`, translations: ["English"], preview: false };
      await scoped`INSERT INTO yomiru_incremental_catalogue (id, show_id, search_text, detail)
        VALUES (${id}, ${id.split(":")[0]}, 'title english', ${scoped.json(detail)})`;
      await scoped`INSERT INTO yomiru_incremental_vocabulary (video_id, anchor, descriptor, header)
        VALUES (${id}, ${source}, ${scoped.json({ sha256: vocabulary })}, '{}')`;
      await scoped`INSERT INTO yomiru_incremental_occurrence VALUES (${id}, 'word', '{"count":2}')`;
      await scoped`INSERT INTO yomiru_practice_context_title (video_id, anchor, source_revision)
        VALUES (${id}, ${source}, ${source})`;
      await scoped`INSERT INTO yomiru_subtitle_corpus.source VALUES (${source}, ${source}, ARRAY[]::text[])`;
      await scoped`INSERT INTO yomiru_subtitle_corpus.translation VALUES
        (${translation}, ${source}, 'eng', 'paired', ${generation}, ${tracks[0].id})`;
      const practice = { prepared: true, sourceRevision: source, translationId: translation,
        questionFormat: "typed-v1", cues: [], supplementalCards: [] };
      await scoped`INSERT INTO yomiru_subtitle_corpus.release_review
        VALUES (${id}, ${translation}, ${vocabulary}, ${hash(id)}, ${scoped.json(practice)})`;
      for (const row of tracks) {
        await scoped`INSERT INTO yomiru_incremental_track (id, detail) VALUES (${row.id}, ${scoped.json(row)})`;
        await scoped`INSERT INTO yomiru_incremental_track_video VALUES ('series', ${id}, ${row.id})`;
      }
    }

    const plan = await planCatalogueReset(scoped, { previous, keep, legacy });
    const keyToRemove = key(`${retired} romaji`);
    assert.deepEqual(plan.titles.map(({ id }) => id), [retired]);
    assert.deepEqual(plan.keys, [keyToRemove]);
    const input = { previous, keep, legacy, fingerprint: plan.fingerprint };
    await assert.rejects(applyCatalogueReset(scoped, { ...input, fingerprint: hash("stale") }), /changed/);
    await protectSubtitleUpload(scoped, keyToRemove);
    await assert.rejects(applyCatalogueReset(scoped, input), /upload still protects/);
    await scoped`DELETE FROM yomiru_subtitle_upload WHERE key = ${keyToRemove}`;
    const receipt = await applyCatalogueReset(scoped, input);
    assert.equal(receipt.unchanged, false);
    assert.deepEqual(await applyCatalogueReset(scoped, input), { ...receipt, unchanged: true });
    const [preview] = await scoped`SELECT detail, search_text FROM yomiru_incremental_catalogue WHERE id = ${retired}`;
    assert.equal(preview.detail.preview, true);
    assert.deepEqual(preview.detail.translations, []);
    assert.doesNotMatch(preview.search_text, /english/);
    assert.deepEqual((await scoped`SELECT video_id FROM yomiru_subtitle_corpus.release_review ORDER BY video_id`)
      .map(row => row.video_id), keep);
    assert.equal((await scoped`SELECT titles FROM yomiru_incremental_word_coverage`)[0].titles, 3);

    const files = new Set([keyToRemove, key(`${legacy[0]} romaji`)]);
    const objects = { deleteSubtitle: async path => files.delete(path) };
    const finalize = keys => finalizeCatalogueReset(scoped, objects, null, { revision: receipt.revision, keys });
    await assert.rejects(finalize([key(`${legacy[0]} romaji`)]), /must belong/);
    for (let attempt = 0; attempt < 2; attempt++) await finalize([keyToRemove]);
    assert.deepEqual([...files], [key(`${legacy[0]} romaji`)]);
  } finally {
    await scoped.end();
    await sql`DROP DATABASE ${sql(database)}`;
    await sql.end();
  }
});
