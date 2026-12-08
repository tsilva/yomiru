import { episodeRenderedTrack, episodeTranslations, hasEpisodeTranslations,
  hasPracticeSourceTimings, hasPracticeSourceWords, practiceVocabularySource, practiceWordPeeks } from "./practice-context.mjs";
import { dictionaryVerbGroup } from "./conjugations.mjs";
import { originalPracticeLine } from "./practice-original.mjs";
import { packPracticeCard, practiceMembership, practicePageSize } from "../src/practice-deck.mjs";

export function practicePhraseBatch(sql, { episodes, publication, practice: { after } },
  { local = false, rank, archived, limit = practicePageSize } = {}) {
  const ids = episodes.map(({ id }) => id);
  const cards = local ? sql`roster` : sql`yomiru_public_practice_card`;
  const gloss = local ? sql`card.meaning_key` : sql`yomiru_practice_key(card.meaning)`;
  const cues = archived ? sql`(
    SELECT ${archived.source}::text AS source_revision, line->>0 AS cue_id,
      line->>1 AS hiragana, line->>2 AS romaji, line->3 AS word_peeks
      ${archived.wordIds ? sql`, line->>4 AS paired_translation, line->5 AS prepared_targets,
        line->>6 AS archive_japanese, line->7 AS archive_tokens` : sql``}
    FROM jsonb_array_elements(${sql.json(archived.cues)}::jsonb) AS item(line)
  )` : sql`yomiru_practice_cue`;
  return sql`
    SELECT source.rank, source.video_id, cue.source_revision, cue.cue_id,
      cue.hiragana, cue.romaji, nullif(to_jsonb(cue)->'word_peeks', 'null'::jsonb) AS word_peeks, words.targets
      ${archived?.wordIds ? sql`, cue.paired_translation, cue.archive_japanese, cue.archive_tokens` : sql``}
    FROM (
      SELECT context.video_id, context.source_revision, ${ids.length}::int + 1 - requested.position AS rank
      FROM unnest(${sql.array(ids, 25)}::text[]) WITH ORDINALITY AS requested(video_id, position)
      JOIN yomiru_practice_context_title AS context USING (video_id)
      ${local ? sql`WHERE context.publication = ${publication}` : sql`
        JOIN yomiru_incremental_vocabulary AS vocabulary USING (video_id)
        WHERE vocabulary.anchor = context.anchor AND
          (vocabulary.manifest_sha256 IS NULL OR vocabulary.manifest_sha256 = ${practiceVocabularySource(sql)})`}
    ) AS source
    JOIN ${cues} AS cue USING (source_revision)
    CROSS JOIN LATERAL (
      SELECT jsonb_agg(span ORDER BY ${archived?.questionFormat === "typed-v1" ? sql`ordinal`
        : sql`(span->>1)::int, (span->>3)::int, span->>0`}) AS targets
      FROM (
        ${archived?.wordIds ? sql`SELECT span, ordinal FROM jsonb_array_elements(cue.prepared_targets)
          WITH ORDINALITY AS token(span, ordinal)` : sql`
        SELECT span FROM jsonb_array_elements(
          nullif(to_jsonb(cue)->'word_peeks', 'null'::jsonb)
        ) AS token(span)
        WHERE jsonb_typeof(span->0) = 'string'
        UNION ALL
        -- Earlier projections only saved example offsets.
        SELECT jsonb_build_array(word_id, hiragana_start, hiragana_end, romaji_start, romaji_end)
        FROM yomiru_practice_example AS example
        WHERE nullif(to_jsonb(cue)->'word_peeks', 'null'::jsonb) IS NULL
          AND example.source_revision = cue.source_revision AND example.cue_id = cue.cue_id
          AND EXISTS (SELECT 1 FROM ${cards} AS card WHERE card.word_id = example.word_id
            AND ${gloss} = example.gloss_key)`}
      ) AS spans
      WHERE EXISTS (SELECT 1 FROM ${cards} AS card WHERE card.word_id = span->>0)
        ${archived?.supplementalCards?.length ? sql`OR (span->>0)
          = ANY(${sql.array(archived.supplementalCards.map(([id]) => id), 25)})` : sql``}
    ) AS words
    WHERE (SELECT valid FROM selection) AND words.targets IS NOT NULL
      ${rank ? sql`AND source.rank = ${rank}::bigint` : sql``}
      ${after ? sql`AND (source.rank < ${after[0]}::bigint OR
        (source.rank = ${after[0]}::bigint AND cue.cue_id COLLATE "C" > ${after[1]}))` : sql``}
    ORDER BY source.rank DESC, cue.cue_id COLLATE "C"
    ${limit === null ? sql`` : sql`LIMIT ${limit + 1}`}`;
}

export function practicePhraseTimeline(sql) {
  // Each stop carries the cursor before its phrase, including untimed predecessors.
  return sql`(
    WITH ordered AS (
      SELECT source_revision, cue_id,
        lag(cue_id) OVER (ORDER BY cue_id COLLATE "C") AS previous_cue
      FROM timed_phrases
    ), stops AS (
      SELECT DISTINCT ON (timing.start_ms) timing.start_ms, ordered.cue_id, ordered.previous_cue
      FROM ordered JOIN yomiru_subtitle_corpus.source_cue AS timing USING (source_revision, cue_id)
      ORDER BY timing.start_ms, ordered.cue_id COLLATE "C"
    )
    SELECT jsonb_build_object('duration', (
      SELECT max(end_ms) FROM yomiru_subtitle_corpus.source_cue
      WHERE source_revision IN (SELECT DISTINCT source_revision FROM timed_phrases)
    ), 'cues', (SELECT jsonb_agg(cue_id ORDER BY cue_id COLLATE "C") FROM ordered),
      'stops', jsonb_agg(jsonb_build_array(start_ms, cue_id,
      CASE WHEN previous_cue IS NOT NULL THEN jsonb_build_array(1, previous_cue) END)
      ORDER BY start_ms))
    FROM stops HAVING count(*) > 0
  )`;
}

export function practicePhraseDetails(sql, request, {
  translations, timed, sourceWords, lookups = true, local = false, prepared = false, supplemental,
}) {
  const revisions = sql`ARRAY[cue.source_revision]`;
  const title = { ...request, videoId: sql`cue.video_id` };
  const key = sql`cue.source_revision||':'||cue.cue_id`;
  const translated = prepared ? sql`cue.paired_translation` : translations
    ? sql`(SELECT translation FROM (${episodeTranslations(sql, revisions, title, key, local)}) AS line)`
    : sql`NULL::text`;
  const corpusText = timed ? sql`timing.japanese` : sql`NULL::text`;
  const corpusTokens = sourceWords ? sql`timing.tokens` : sql`NULL::jsonb`;
  const corpusIds = sourceWords ? sql`original.word_ids` : sql`NULL::text[]`;
  return sql`coalesce((
    ${timed ? sql`WITH durations AS MATERIALIZED (
      SELECT source_revision, (
        SELECT max(end_ms) FROM yomiru_subtitle_corpus.source_cue
        WHERE source_revision = sources.source_revision
      ) AS duration
      FROM (SELECT DISTINCT source_revision FROM batch) AS sources
    )` : sql``}
    SELECT jsonb_agg(jsonb_build_object('cue', ${key}, 'kana', cue.hiragana, 'romaji', cue.romaji,
      'targets', cue.targets, 'peeks', ${lookups ? sql`${practiceWordPeeks(sql, sql`NULL::text`, supplemental, true)}->0` : sql`NULL`},
      'readingTokens', cue.word_peeks, 'source', jsonb_build_object(
        'text', ${prepared ? sql`coalesce(cue.archive_japanese, ${corpusText})` : corpusText},
        'readingSource', ${timed ? sql`CASE WHEN timing.reading_source ~ '[(（]' THEN timing.reading_source END`
          : sql`NULL::text`},
        'tokens', ${prepared ? sql`coalesce(nullif(cue.archive_tokens, 'null'::jsonb), ${corpusTokens})` : corpusTokens},
        'ids', ${prepared ? sql`CASE WHEN cue.archive_japanese IS NULL THEN ${corpusIds} END` : corpusIds}),
      'translation', translated.text, 'rank', cue.rank
      ${timed ? sql`, 'time', timing.start_ms, 'duration', durations.duration` : sql``}
      ${timed && !local ? sql`, 'rendered', CASE WHEN translated.text IS NULL AND timing.start_ms IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM yomiru_subtitle_corpus.source_cue AS duplicate
          WHERE duplicate.source_revision=cue.source_revision AND duplicate.cue_id<>cue.cue_id
            AND ((duplicate.start_ms+5)/10, (duplicate.end_ms+5)/10)
              = ((timing.start_ms+5)/10, (timing.end_ms+5)/10)
        ) THEN jsonb_build_object('track', ${episodeRenderedTrack(sql, revisions, title)},
          'timings', jsonb_build_array((timing.start_ms+5)/10, (timing.end_ms+5)/10)) END` : sql``}
      ) ORDER BY cue.rank DESC, cue.cue_id COLLATE "C")
    FROM batch AS cue
    ${timed ? sql`LEFT JOIN yomiru_subtitle_corpus.source_cue AS timing USING (source_revision, cue_id)
      LEFT JOIN durations USING (source_revision)` : sql``}
    ${sourceWords ? sql`LEFT JOIN yomiru_subtitle_corpus.source AS original ON original.id = cue.source_revision` : sql``}
    CROSS JOIN LATERAL (SELECT ${translated} AS text OFFSET 0) AS translated
  ), '[]'::jsonb)`;
}

export function resolvePhrasePeeks(peeks) {
  return peeks?.map(peek => {
    const [, , , , , , written, pos, verbSources, dictionaryForm] = peek;
    const [reading, sources] = verbSources ?? [];
    const group = sources?.length && dictionaryVerbGroup(reading, sources);
    if (pos === "動詞" && dictionaryForm && dictionaryForm !== written) {
      return [...peek.slice(0, 8), group || null, dictionaryForm];
    }
    return group ? [...peek.slice(0, 8), group] : peek.slice(0, pos ? 8 : 7);
  });
}

export function finishPhrasePage(result, rank, limit = practicePageSize) {
  const { phrases } = result;
  const last = phrases[limit - 1];
  const page = phrases.slice(0, limit).map(phrase => {
    const line = originalPracticeLine(phrase);
    const peeks = resolvePhrasePeeks(line.peeks);
    return peeks ? { ...line, peeks } : line;
  });
  return { ...result, phrases: page, reviews: [],
    next: phrases.length > limit ? [last.rank, last.cue.split(":")[1]]
      : rank > 1 ? [rank - 1, "c00000"] : null };
}

export async function readLocalPracticePhrases(sql, request, cards) {
  const timed = await hasPracticeSourceTimings(sql);
  const translations = timed && await hasEpisodeTranslations(sql);
  const sourceWords = timed && await hasPracticeSourceWords(sql);
  const [{ lookups }] = await sql`SELECT to_regclass('yomiru_incremental_dictionary') IS NOT NULL AS lookups`;
  const roster = cards.map(card => [card.id, card.meaningKey]);
  const timeline = timed && request.episodes.length === 1 && !request.practice.after;
  const [{ phrases, timeline: episodeTimeline }] = await sql`
    WITH selection AS (SELECT true AS valid), roster AS MATERIALIZED (
      SELECT row->>0 AS word_id, row->>1 AS meaning_key FROM jsonb_array_elements(${sql.json(roster)}::jsonb) AS item(row)
    )
    ${timeline ? sql`, timed_phrases AS MATERIALIZED (${practicePhraseBatch(sql, request, { local: true, limit: null })})` : sql``},
    batch AS MATERIALIZED (${timeline
      ? sql`SELECT * FROM timed_phrases ORDER BY cue_id COLLATE "C" LIMIT ${practicePageSize + 1}`
      : practicePhraseBatch(sql, request, { local: true })})
    SELECT ${practicePhraseDetails(sql, request, { timed, translations, sourceWords, lookups, local: true })} AS phrases
      ${timeline ? sql`, ${practicePhraseTimeline(sql)} AS timeline` : sql``}`;
  const byId = new Map(cards.map(card => [card.id, card]));
  const checked = request.practice.checks.map(([id, reading, meaning]) => practiceMembership(byId.get(id), reading, meaning)).join("");
  const options = new Set(phrases.flatMap(phrase => phrase.targets.map(([id]) => id)));
  for (const card of cards.slice(0, 48)) options.add(card.id);
  const page = finishPhrasePage({ total: cards.length, checked, cards: [...options].map(id => packPracticeCard(byId.get(id))), phrases });
  return { ...page, ...(episodeTimeline && { timeline: episodeTimeline }),
    phrases: page.phrases.map(({ rank, ...phrase }) => phrase) };
}
