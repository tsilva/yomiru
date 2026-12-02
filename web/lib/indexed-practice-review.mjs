import { currentStoredPractice } from "./archived-practice.mjs";
import { practiceWordPeeks } from "./practice-context.mjs";
import { resolvePhrasePeeks } from "./practice-phrases.mjs";
import { practiceReadingHints } from "../src/practice-furigana.mjs";

export async function readIndexedPracticeReview(sql, { publication, targets }) {
  const [result] = await sql`
    WITH head AS MATERIALIZED (
      SELECT revision, revision = ${publication} AS valid
      FROM yomiru_incremental_head WHERE singleton AND serving
    ), requested AS MATERIALIZED (
      SELECT entry, ordinal FROM jsonb_array_elements(${sql.json(targets)}::jsonb)
        WITH ORDINALITY AS item(entry, ordinal)
    ), titles AS MATERIALIZED (
      SELECT DISTINCT q.video_id FROM requested
      CROSS JOIN LATERAL (
        SELECT DISTINCT question.video_id FROM yomiru_subtitle_corpus.practice_question question
        WHERE question.target_id = requested.entry ->> 'id'
      ) q
      WHERE (SELECT valid FROM head)
    ), active AS MATERIALIZED (
      SELECT title.video_id, published_context.source_revision, review.translation_id, review.vocabulary_revision,
        jsonb_build_object('id', title.video_id, 'type', catalogue.detail ->> 'type',
          'title', catalogue.detail ->> 'title', 'show', catalogue.detail ->> 'show',
          'season', catalogue.detail -> 'season', 'episode', catalogue.detail -> 'episode') AS title
      FROM titles AS title
      JOIN yomiru_incremental_catalogue catalogue ON catalogue.id = title.video_id
      JOIN yomiru_practice_context_title published_context ON published_context.video_id = title.video_id
      JOIN yomiru_incremental_vocabulary vocabulary ON vocabulary.video_id = title.video_id
      CROSS JOIN LATERAL (${currentStoredPractice(sql, sql`title.video_id`,
        sql`published_context.source_revision`)}) review
      WHERE catalogue.detail ->> 'unlisted' IS DISTINCT FROM 'true'
        AND vocabulary.anchor = published_context.anchor
        AND review.prepared AND review.question_format = 'typed-v1'
        AND review.vocabulary_revision = review.active
    )
    SELECT revision, valid, ARRAY(
      SELECT jsonb_build_object('id', candidate.video_id, 'title', candidate.title,
        'cards', jsonb_build_array(candidate.card), 'phrases', jsonb_build_array(
          (candidate.line - 'rawPeeks') || jsonb_build_object('time', timing.start_ms,
            'targets', jsonb_build_array(candidate.target),
            'japaneseTargets', jsonb_build_array(candidate.target -> 6),
            'peeks', coalesce(${practiceWordPeeks(sql, sql`NULL::text`, sql`supplemental.cards`, true)} -> 0,
              '[]'::jsonb)) || CASE WHEN timing.reading_source ~ '[(（]'
                THEN jsonb_build_object('readingSource', timing.reading_source) ELSE '{}'::jsonb END))
      FROM requested
      CROSS JOIN LATERAL (
        SELECT q.*, active.title, packed.card
        FROM yomiru_subtitle_corpus.practice_question q
        JOIN active USING (video_id, source_revision, translation_id, vocabulary_revision)
        LEFT JOIN yomiru_public_practice_card card ON card.word_id = q.target_id
        LEFT JOIN yomiru_incremental_dictionary dictionary ON dictionary.id = q.target_id
        CROSS JOIN LATERAL (SELECT CASE WHEN card.word_id IS NULL THEN q.supplemental_card ELSE
          jsonb_build_array(q.target_id, card.kana, card.romaji, card.meaning,
            card.reading_key, yomiru_practice_key(card.meaning), card.meaning_keys, 1, card.lower_priority,
            split_part(dictionary.detail ->> 'pos', '/', 1), NULL, dictionary.detail ->> 'word')
          END AS card OFFSET 0) packed
        WHERE q.target_id = requested.entry ->> 'id' AND packed.card IS NOT NULL
          AND (requested.entry ->> 'reading' IS NULL OR
            (packed.card ->> 4 = requested.entry ->> 'reading' AND packed.card -> 6 ? (requested.entry ->> 'meaning')))
        ORDER BY (regexp_replace(yomiru_practice_key(q.answer), '^to ', '') =
          coalesce(requested.entry ->> 'answer', '')) DESC,
          (q.video_id = coalesce(requested.entry ->> 'titleId', '')),
          (q.line ->> 'cue' = coalesce(requested.entry ->> 'cue', '')),
          q.video_id, q.cue_id, q.ordinal
        LIMIT 1
      ) AS candidate
      JOIN yomiru_subtitle_corpus.source_cue timing USING (source_revision, cue_id)
      CROSS JOIN LATERAL (SELECT candidate.line -> 'rawPeeks' AS word_peeks) cue
      CROSS JOIN LATERAL (
        SELECT coalesce(jsonb_object_agg(q.target_id,
          jsonb_build_array(q.supplemental_card -> 3, q.supplemental_card -> 11,
            q.supplemental_card -> 9, q.supplemental_card -> 1)), '{}'::jsonb) AS cards
        FROM yomiru_subtitle_corpus.practice_question q
        WHERE (q.video_id, q.translation_id, q.vocabulary_revision, q.cue_id) =
          (candidate.video_id, candidate.translation_id, candidate.vocabulary_revision, candidate.cue_id)
          AND q.supplemental_card IS NOT NULL
      ) supplemental
      ORDER BY requested.ordinal
    ) AS sources FROM head`;
  if (!result) return { valid: false };
  for (const source of result.sources) {
    const [{ readingSource, ...phrase }] = source.phrases;
    const readingHints = practiceReadingHints(phrase.japanese, readingSource);
    source.phrases = [{ ...phrase, peeks: resolvePhrasePeeks(phrase.peeks), ...(readingHints.length && { readingHints }) }];
  }
  return result;
}
