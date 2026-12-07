import { createHash } from "node:crypto";
import { currentStoredPractice } from "./archived-practice.mjs";
import { episodeSearchText } from "./browse.mjs";
import practiceArchive from "./practice-archive.json" with { type: "json" };
import { reviewedPracticeKey } from "./source-archive.mjs";
import { canonicalSubtitleKey, subtitleCleanupBatchSize } from "./subtitle-cleanup.mjs";

const hash = /^[a-f0-9]{64}$/;
const videoId = /^tt\d+(?::\d+:\d+)?$/;
const kind = "reset-subtitle-catalogue";
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function resetRequest({ previous, keep, legacy = [] } = {}) {
  if (!hash.test(previous ?? "") || !Array.isArray(keep) || !keep.length || keep.length > 50
    || keep.some(id => typeof id !== "string" || !videoId.test(id)) || new Set(keep).size !== keep.length
    || !Array.isArray(legacy) || legacy.some(id => !keep.includes(id)) || new Set(legacy).size !== legacy.length) {
    throw new Error("Supply the exact retained title IDs and the expected publication revision");
  }
  return { keep: [...keep].sort(), legacy: [...legacy].sort() };
}

export function catalogueResetScope(tracks, keep, legacy) {
  const retained = new Set(keep);
  const protectedTitles = new Set(legacy);
  const protectedKeys = new Set();
  const ids = [], titles = new Set(), keys = new Set();
  for (const track of tracks) {
    if (!hash.test(track.id ?? "") || !track.path?.startsWith("/")
      || !canonicalSubtitleKey.test(track.path.slice(1)) || !Array.isArray(track.videoIds)
      || !track.videoIds.length || track.videoIds.some(id => !videoId.test(id))) {
      throw new Error("Catalogue reset encountered an invalid track identity");
    }
    const path = track.path.slice(1);
    if (track.videoIds.some(id => retained.has(id))) {
      if (track.videoIds.some(id => !retained.has(id))) {
        throw new Error("A track shares video IDs with a retained title; review that track separately");
      }
      if (!track.superseded || track.videoIds.some(id => protectedTitles.has(id))) {
        protectedKeys.add(path);
      } else {
        ids.push(track.id);
        keys.add(path);
      }
    } else {
      ids.push(track.id);
      keys.add(path);
      for (const id of track.videoIds) titles.add(id);
    }
  }
  return { ids: ids.sort(), titles: [...titles].sort(), keys: [...keys].filter(key => !protectedKeys.has(key)).sort(),
    protectedKeys: [...protectedKeys].sort() };
}

async function checkRetained(tx, keep) {
  const rows = await tx`
    SELECT requested.id, active_context.source_revision,
      COALESCE(review.prepared AND review.active = review.vocabulary_revision
      AND review.question_format = 'typed-v1', false) AS practice
    FROM unnest(${tx.array(keep, 25)}::text[]) AS requested(id)
    LEFT JOIN yomiru_practice_context_title AS active_context ON active_context.video_id = requested.id
    LEFT JOIN LATERAL (${currentStoredPractice(tx, tx`requested.id`, tx`active_context.source_revision`)}) AS review ON true
    ORDER BY requested.id`;
  if (rows.length !== keep.length || rows.some(row => !row.practice)) {
    throw new Error(`Checked Practice is required for every retained title: ${rows.filter(row => !row.practice).map(row => row.id).join(", ")}`);
  }
  return rows;
}

async function inspect(tx, head, { keep, legacy }) {
  const tracks = (await tx`SELECT id, detail FROM yomiru_incremental_track ORDER BY id`)
    .map(({ id, detail }) => ({ ...detail, id }));
  const scope = catalogueResetScope(tracks, keep, legacy);
  for (const id of keep) {
    const active = tracks.filter(track => track.videoIds.includes(id) && !track.superseded);
    const restored = !legacy.includes(id);
    const modes = restored ? ["furigana"] : ["furigana", "kana"];
    if ((restored && active.length !== 2) || !active.some(track => track.lang === "eng" && track.script === "romaji")
      || !active.some(track => track.lang === "eng" && modes.includes(track.script))) {
      throw new Error(`The retained title ${id} is missing the reviewed English tracks`);
    }
  }
  const retained = await checkRetained(tx, keep);
  const [{ history }] = await tx`SELECT to_regclass('yomiru_subtitle_corpus.release_review_revision') IS NOT NULL AS history`;
  const titles = Array.from(await tx`WITH affected AS (
      SELECT unnest(${tx.array(scope.titles, 25)}::text[]) AS id
      UNION SELECT video_id FROM yomiru_incremental_vocabulary
      UNION SELECT video_id FROM yomiru_practice_context_title
      UNION SELECT video_id FROM yomiru_subtitle_corpus.release_review
      ${history ? tx`UNION SELECT video_id FROM yomiru_subtitle_corpus.release_review_revision` : tx``}
    ) SELECT affected.id, catalogue.detail ->> 'title' AS title FROM affected
      LEFT JOIN yomiru_incremental_catalogue AS catalogue USING (id)
      WHERE NOT (affected.id = ANY(${tx.array(keep, 25)})) ORDER BY affected.id`);
  if (titles.some(({ title }) => !title)) throw new Error("Every targeted title must have a catalogue card");
  const affected = tx.array(titles.map(({ id }) => id), 25);
  const reviews = await tx`SELECT video_id, review_id FROM yomiru_subtitle_corpus.release_review
    WHERE video_id = ANY(${affected}) ORDER BY video_id, review_id`;
  const revisions = history ? await tx`SELECT video_id, review_id FROM yomiru_subtitle_corpus.release_review_revision
    WHERE video_id = ANY(${affected}) ORDER BY video_id, review_id` : [];
  const privateKeys = await archivedReviewKeys(tx, affected);
  const journal = { previous: head.revision, keep, legacy, titles, tracks: scope.ids, keys: scope.keys,
    protectedKeys: scope.protectedKeys, retained, reviews, revisions, privateKeys };
  return { ...journal, fingerprint: digest(journal), history };
}

async function archivedReviewKeys(tx, affected) {
  const packed = Object.entries(practiceArchive.phrases)
    .filter(([, descriptor]) => descriptor.prepared)
    .map(([source, descriptor]) => ({ source, key: `analyses/${descriptor.sha256}.json.gz` }));
  const rows = await tx`WITH bindings AS (
      SELECT source_revision, video_id FROM yomiru_subtitle_corpus.title
      UNION SELECT source_revision, video_id FROM yomiru_practice_context_title
    ) SELECT descriptor.key, count(bindings.video_id) AS bindings,
      bool_and(bindings.video_id = ANY(${affected})) AS removable
    FROM jsonb_to_recordset(${tx.json(packed)}::jsonb) AS descriptor(source text, key text)
    LEFT JOIN bindings ON bindings.source_revision = descriptor.source GROUP BY descriptor.key
    HAVING bool_and(bindings.video_id = ANY(${affected}))
      AND count(bindings.video_id) >= count(DISTINCT descriptor.source)
      AND count(DISTINCT descriptor.source) = count(DISTINCT bindings.source_revision) ORDER BY descriptor.key`;
  return rows.map(({ key }) => key);
}

async function publication(tx, previous, lock = false) {
  const [head] = await tx`SELECT revision, serving FROM yomiru_incremental_head WHERE singleton ${lock ? tx`FOR UPDATE` : tx``}`;
  if (!head?.serving || head.revision !== previous) throw new Error("Active publication changed; review a new reset plan");
  return head;
}

export async function planCatalogueReset(sql, input) {
  const scope = resetRequest(input);
  return sql.begin("isolation level repeatable read read only", async tx =>
    inspect(tx, await publication(tx, input.previous), scope));
}

export async function applyCatalogueReset(sql, input) {
  const scope = resetRequest(input);
  const { previous, fingerprint } = input;
  if (!hash.test(fingerprint ?? "")) throw new Error("Supply the reviewed catalogue reset fingerprint");
  const requestKey = digest([kind, previous, scope, fingerprint]);
  return sql.begin(async tx => {
    await tx`SELECT 1 FROM yomiru_incremental_head WHERE singleton FOR UPDATE`;
    const [saved] = await tx`SELECT revision, payload FROM yomiru_incremental_change WHERE request_key = ${requestKey}`;
    if (saved) return { revision: saved.revision, fingerprint, keep: scope.keep,
      titles: saved.payload.titles, keys: saved.payload.keys, privateKeys: saved.payload.privateKeys, unchanged: true };
    const plan = await inspect(tx, await publication(tx, previous), scope);
    if (plan.fingerprint !== fingerprint) throw new Error("Catalogue reset candidates changed; review a new plan");
    const ids = plan.titles.map(({ id }) => id);
    if (!ids.length && !plan.tracks.length) return {
      revision: previous, fingerprint, keep: scope.keep, titles: [], keys: [], privateKeys: [], unchanged: true,
    };
    const titles = tx.array(ids, 25), tracks = tx.array(plan.tracks, 25), keys = tx.array(plan.keys, 25);
    const [{ staged }] = await tx`SELECT EXISTS (SELECT 1 FROM yomiru_subtitle_upload
      WHERE key = ANY(${keys}) AND expires_at > clock_timestamp()) AS staged`;
    if (staged) throw new Error("An upload still protects a subtitle in the reset plan");

    if (plan.history) {
      await tx`DELETE FROM yomiru_subtitle_corpus.release_review_revision WHERE video_id = ANY(${titles})`;
    }
    await tx`DELETE FROM yomiru_subtitle_corpus.release_review WHERE video_id = ANY(${titles})`;
    await tx`WITH removed AS (
        DELETE FROM yomiru_practice_context_title WHERE video_id = ANY(${titles}) RETURNING source_revision
      ) DELETE FROM yomiru_practice_cue AS cue WHERE cue.source_revision IN (SELECT source_revision FROM removed)
        AND NOT EXISTS (SELECT 1 FROM yomiru_practice_context_title AS context
          WHERE context.source_revision = cue.source_revision AND NOT (context.video_id = ANY(${titles})))`;
    const renditions = await tx`DELETE FROM yomiru_subtitle_corpus.track WHERE id = ANY(${tracks}) RETURNING sha256`;
    await tx`DELETE FROM yomiru_subtitle_corpus.rendition AS rendition
      WHERE rendition.sha256 = ANY(${tx.array([...new Set(renditions.map(row => row.sha256))], 25)})
        AND NOT EXISTS (SELECT 1 FROM yomiru_subtitle_corpus.track AS track WHERE track.sha256 = rendition.sha256)`;
    await tx`DELETE FROM yomiru_incremental_track_video WHERE track_id = ANY(${tracks})`;
    await tx`DELETE FROM yomiru_incremental_track WHERE id = ANY(${tracks})`;
    const coverage = await tx`SELECT word_id, count(*)::int AS titles FROM yomiru_incremental_occurrence
      WHERE video_id = ANY(${titles}) GROUP BY word_id`;
    if (coverage.length) {
      const payload = tx.json(coverage);
      await tx`DELETE FROM yomiru_incremental_word_coverage AS coverage
        USING jsonb_to_recordset(${payload}::jsonb) AS removed(word_id text, titles integer)
        WHERE coverage.word_id = removed.word_id AND coverage.titles = removed.titles`;
      await tx`UPDATE yomiru_incremental_word_coverage AS coverage SET titles = coverage.titles - removed.titles
        FROM jsonb_to_recordset(${payload}::jsonb) AS removed(word_id text, titles integer)
        WHERE coverage.word_id = removed.word_id`;
    }
    await tx`DELETE FROM yomiru_incremental_occurrence WHERE video_id = ANY(${titles})`;
    await tx`DELETE FROM yomiru_incremental_vocabulary WHERE video_id = ANY(${titles})`;
    const previews = await tx`SELECT id, (detail - ARRAY['vocabulary', 'readingModes', 'practiceSupported', 'unlisted'])
      || '{"preview":true,"translations":[]}'::jsonb AS detail
      FROM yomiru_incremental_catalogue WHERE id = ANY(${titles})`;
    if (previews.length) await tx`UPDATE yomiru_incremental_catalogue AS catalogue
      SET detail = previews.detail, search_text = previews.search_text
      FROM jsonb_to_recordset(${tx.json(previews.map(({ id, detail }) => ({
        id, detail, search_text: episodeSearchText(detail),
      })))}::jsonb) AS previews(id text, detail jsonb, search_text text)
      WHERE catalogue.id = previews.id`;

    const revision = digest([previous, requestKey]);
    await tx`INSERT INTO yomiru_incremental_change (revision, previous, request_key, payload)
      VALUES (${revision}, ${previous}, ${requestKey}, ${tx.json({ kind, fingerprint, keep: scope.keep,
        titles: plan.titles, tracks: plan.tracks, keys: plan.keys, privateKeys: plan.privateKeys })})`;
    await tx`UPDATE yomiru_incremental_head SET revision = ${revision}, catalogue_revision = ${revision} WHERE singleton`;
    return { revision, fingerprint, keep: scope.keep, titles: plan.titles, keys: plan.keys,
      privateKeys: plan.privateKeys, unchanged: false };
  });
}

export async function finalizeCatalogueReset(sql, store, privateStore, { revision, keys }) {
  if (!hash.test(revision ?? "") || !Array.isArray(keys) || !keys.length || keys.length > subtitleCleanupBatchSize
    || keys.some(key => typeof key !== "string" || (!canonicalSubtitleKey.test(key) && !reviewedPracticeKey.test(key)))
    || new Set(keys).size !== keys.length) {
    throw new Error("Supply a reset receipt revision and a batch of its exact subtitle object keys");
  }
  const removed = await sql.begin(async tx => {
    await tx`SELECT 1 FROM yomiru_incremental_head WHERE singleton FOR UPDATE`;
    const [receipt] = await tx`SELECT payload FROM yomiru_incremental_change WHERE revision = ${revision}`;
    if (receipt?.payload.kind !== kind
      || keys.some(key => !receipt.payload.keys.includes(key) && !receipt.payload.privateKeys.includes(key))) {
      throw new Error("Subtitle keys must belong to the catalogue reset receipt");
    }
    const [{ protectedKey }] = await tx`SELECT EXISTS (SELECT 1 FROM yomiru_incremental_track
      WHERE detail ->> 'path' = ANY(${tx.array(keys.map(key => `/${key}`), 25)}))
      OR EXISTS (SELECT 1 FROM yomiru_subtitle_upload WHERE key = ANY(${tx.array(keys, 25)})
      AND expires_at > clock_timestamp()) AS "protectedKey"`;
    if (protectedKey) throw new Error("Subtitle object is retained or staged; reset cleanup stopped");
    const privateKeys = keys.filter(key => reviewedPracticeKey.test(key));
    if (privateKeys.length) {
      const [head] = await tx`SELECT revision FROM yomiru_incremental_head WHERE singleton`;
      if (head.revision !== revision) throw new Error("The publication changed before private Practice cleanup");
    }
    const results = await Promise.allSettled(keys.map(key => reviewedPracticeKey.test(key)
      ? privateStore().deleteReviewedPractice(key) : store.deleteSubtitle(key)));
    if (results.some(result => result.status === "rejected")) throw new Error("Reset storage cleanup incomplete; retry the same keys");
    return keys;
  });
  return { revision, removed };
}
