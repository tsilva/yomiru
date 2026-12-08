BEGIN;

-- Run as the database owner. Set the login password separately on first install.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'yomiru_corpus_ingest') THEN
    CREATE ROLE yomiru_corpus_ingest LOGIN NOINHERIT NOCREATEDB NOCREATEROLE
      NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 2;
  END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS yomiru_corpus_publisher;
REVOKE ALL ON SCHEMA yomiru_corpus_publisher FROM PUBLIC;

-- release_review remains the active projection for existing readers and the question index.
CREATE TABLE IF NOT EXISTS yomiru_subtitle_corpus.release_review_revision (
  video_id text NOT NULL,
  translation_id text NOT NULL REFERENCES yomiru_subtitle_corpus.translation,
  vocabulary_revision text NOT NULL CHECK (vocabulary_revision ~ '^[a-f0-9]{64}$'),
  review_id text NOT NULL CHECK (review_id ~ '^[a-f0-9]{64}$'),
  practice jsonb NOT NULL CHECK (jsonb_typeof(practice) = 'object'),
  parent_review_id text CHECK (parent_review_id ~ '^[a-f0-9]{64}$'),
  base_publication text CHECK (base_publication ~ '^[a-f0-9]{64}$'),
  PRIMARY KEY (video_id, translation_id, vocabulary_revision, review_id),
  CHECK ((parent_review_id IS NULL) = (base_publication IS NULL))
);
REVOKE ALL ON TABLE yomiru_subtitle_corpus.release_review_revision FROM PUBLIC, yomiru_corpus_ingest;

CREATE OR REPLACE FUNCTION yomiru_corpus_publisher.prepare_practice_update(document jsonb)
-- The installed Practice normalizer resolves its whitespace helper in public.
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $practice$
DECLARE
  operation jsonb := document -> 'practiceUpdate';
  review jsonb := document -> 'releaseReview';
  practice jsonb := review -> 'practice';
  action text := operation ->> 'action';
  previous text := operation ->> 'previousPublication';
  parent text := operation ->> 'previousReviewId';
  candidate text := review ->> 'reviewId';
  video text := review ->> 'videoId';
  translation text := review ->> 'translationId';
  vocabulary text := review ->> 'vocabularyRevision';
  source text := review ->> 'sourceRevision';
  current_review record;
  head_revision text;
  next_revision text;
  staged yomiru_subtitle_corpus.release_review_revision%ROWTYPE;
BEGIN
  IF NOT coalesce(jsonb_typeof(operation) = 'object'
    AND operation - ARRAY['action', 'previousPublication', 'previousReviewId'] = '{}'::jsonb
    AND action IN ('stage', 'activate')
    AND previous ~ '^[a-f0-9]{64}$' AND parent ~ '^[a-f0-9]{64}$' AND parent <> candidate
    AND practice ->> 'questionFormat' = 'typed-v1', false)
  THEN
    RAISE EXCEPTION 'Invalid Practice-only publication request';
  END IF;

  SELECT revision INTO head_revision FROM public.yomiru_incremental_head
    WHERE singleton AND serving FOR UPDATE;
  -- Match the active Practice reader, including compatibility bindings for migrated tracks.
  SELECT r.review_id, r.practice, r.translation_id, r.vocabulary_revision INTO current_review
  FROM public.yomiru_practice_context_title ctx
  JOIN public.yomiru_incremental_vocabulary v USING (video_id, anchor)
  JOIN public.yomiru_incremental_track_video b USING (video_id)
  JOIN public.yomiru_incremental_track t ON t.id = b.track_id
  JOIN yomiru_subtitle_corpus.translation tr ON tr.source_revision = ctx.source_revision
  JOIN yomiru_subtitle_corpus.release_review r ON r.translation_id = tr.id AND r.video_id = ctx.video_id
  WHERE ctx.video_id = video AND ctx.source_revision = source
    AND tr.language = 'eng' AND t.detail ->> 'lang' = 'eng'
    AND t.detail ->> 'superseded' IS DISTINCT FROM 'true'
    AND (t.detail ->> 'generation' = tr.generation OR (
      to_jsonb(ctx) ->> 'vocabulary_source_revision' = v.manifest_sha256
      AND r.practice ->> 'playbackTrackId' = tr.track_id
      AND (t.id = tr.track_id OR (t.detail -> 'playbackReady' = 'true'::jsonb
        AND t.id = encode(sha256(convert_to(
          format('["playback","%s","%s"]', tr.track_id, t.detail ->> 'sha256'), 'UTF8')), 'hex')))
    ))
  ORDER BY t.ordinal DESC, (r.vocabulary_revision = v.descriptor ->> 'sha256') DESC, r.review_id
  LIMIT 1;
  IF NOT FOUND OR head_revision IS NULL
    OR current_review.translation_id <> translation OR current_review.vocabulary_revision <> vocabulary
    OR NOT EXISTS (SELECT 1 FROM public.yomiru_incremental_vocabulary v
      WHERE v.video_id = video AND v.descriptor ->> 'sha256' = vocabulary)
    OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(document -> 'tracks') AS incoming(track)
      WHERE NOT EXISTS (
        SELECT 1 FROM public.yomiru_incremental_track_video b
        JOIN public.yomiru_incremental_track t ON t.id = b.track_id
        WHERE b.video_id = video AND t.id = track #>> '{descriptor,id}'
          AND t.detail ->> 'superseded' IS DISTINCT FROM 'true'
          AND (t.detail ->> 'path', t.detail ->> 'sha256', t.detail ->> 'generation')
            = (track #>> '{descriptor,path}', track #>> '{descriptor,sha256}',
              track #>> '{descriptor,generation}')
      )
    )
    OR (current_review.practice -> 'subtitleReadings') IS DISTINCT FROM (practice -> 'subtitleReadings')
  THEN
    RAISE EXCEPTION 'Active subtitles or vocabulary changed; prepare a new Practice review';
  END IF;
  IF current_review.practice ? 'playbackTrackId' THEN
    practice := jsonb_set(practice, '{playbackTrackId}', current_review.practice -> 'playbackTrackId');
  ELSE
    practice := practice - 'playbackTrackId';
  END IF;

  next_revision := encode(sha256(convert_to(jsonb_build_array(
    'practice-review', previous, video, translation, vocabulary, parent, candidate)::text, 'UTF8')), 'hex');
  SELECT * INTO staged FROM yomiru_subtitle_corpus.release_review_revision r
    WHERE (r.video_id, r.translation_id, r.vocabulary_revision, r.review_id)
      = (video, translation, vocabulary, candidate);
  IF FOUND AND (staged.parent_review_id, staged.practice) IS DISTINCT FROM (parent, practice)
  THEN
    RAISE EXCEPTION 'The staged Practice review differs';
  END IF;
  IF current_review.review_id = candidate AND current_review.practice = practice
    AND staged.review_id = candidate AND staged.base_publication = previous AND EXISTS (
      SELECT 1 FROM public.yomiru_incremental_change change
      WHERE change.revision = next_revision AND change.previous = staged.base_publication
    )
  THEN
    RETURN jsonb_build_object('revision', head_revision, 'unchanged', true);
  END IF;
  IF head_revision <> previous OR current_review.review_id <> parent THEN
    RAISE EXCEPTION 'The active Practice review changed; stage again';
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(practice -> 'cues') AS cue(line)
    CROSS JOIN LATERAL jsonb_array_elements(cue.line -> 5) AS prompt(target)
    LEFT JOIN public.yomiru_incremental_occurrence word
      ON word.video_id = video AND word.word_id = prompt.target ->> 0
    LEFT JOIN public.yomiru_public_practice_card card ON card.word_id = word.word_id
    WHERE (card.word_id IS NULL AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(practice -> 'supplementalCards') AS extra(packed)
      WHERE extra.packed ->> 0 = prompt.target ->> 0
    )) OR EXISTS (
      SELECT 1 FROM jsonb_array_elements_text(prompt.target -> 5) WITH ORDINALITY AS option(label, position)
      WHERE option.position > 1 AND public.yomiru_practice_key(option.label) = ANY(card.meaning_keys)
    ) OR (jsonb_array_length(prompt.target -> 5) = 4
      AND prompt.target ->> 7 IN ('word-meaning', 'expression-meaning', 'verb-form', 'grammar-function')) IS NOT TRUE
  ) THEN
    RAISE EXCEPTION 'Reviewed questions conflict with the current Practice dictionary';
  END IF;

  IF action = 'stage' THEN
    INSERT INTO yomiru_subtitle_corpus.release_review_revision
      (video_id, translation_id, vocabulary_revision, review_id, practice, parent_review_id, base_publication)
    VALUES (video, translation, vocabulary, parent, current_review.practice, NULL, NULL),
      (video, translation, vocabulary, candidate, practice, parent, previous)
    ON CONFLICT DO NOTHING;
    IF staged.review_id IS NOT NULL AND staged.base_publication <> previous THEN
      UPDATE yomiru_subtitle_corpus.release_review_revision r SET base_publication = previous
        WHERE (r.video_id, r.translation_id, r.vocabulary_revision, r.review_id)
          = (video, translation, vocabulary, candidate);
    END IF;
    RETURN jsonb_build_object('revision', head_revision,
      'unchanged', coalesce(staged.base_publication = previous, false));
  END IF;
  IF staged.review_id IS NULL OR staged.base_publication <> previous THEN
    RAISE EXCEPTION 'Stage the exact Practice review before activation';
  END IF;
  UPDATE yomiru_subtitle_corpus.release_review r SET review_id = candidate, practice = staged.practice
    WHERE (r.video_id, r.translation_id, r.vocabulary_revision, r.review_id)
      = (video, translation, vocabulary, parent);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The active Practice review changed; stage again';
  END IF;
  INSERT INTO public.yomiru_incremental_change (revision, previous, payload)
  VALUES (next_revision, previous, jsonb_build_object('kind', 'practice-review',
    'videoId', video, 'previousReviewId', parent, 'reviewId', candidate));
  UPDATE public.yomiru_incremental_head SET revision = next_revision WHERE singleton;
  RETURN jsonb_build_object('revision', next_revision, 'unchanged', false);
END;
$practice$;

CREATE OR REPLACE FUNCTION yomiru_corpus_publisher.ready() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
RETURN to_regclass('yomiru_subtitle_corpus.source_cue') IS NOT NULL
  AND EXISTS (SELECT 1 FROM public.yomiru_incremental_head WHERE singleton AND serving);

CREATE OR REPLACE FUNCTION yomiru_corpus_publisher.prepare(document jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $corpus$
DECLARE
  title_record jsonb := document #> '{titles,0}';
  source_record jsonb := document #> '{sources,0}';
  translation_record jsonb := document #> '{translations,0}';
  choice_record jsonb := document #> '{choices,0}';
  context_record jsonb := document #> '{contexts,0}';
  review_record jsonb := document -> 'releaseReview';
  reviewed_practice jsonb := nullif(review_record -> 'practice', 'null'::jsonb);
  practice_only boolean := document ? 'practiceUpdate';
  publication_id text := document ->> 'publication';
  video_id_value text := title_record ->> 'videoId';
  source_id text := source_record ->> 'id';
  anchor_value text := source_record ->> 'anchor';
  translation_id_value text := translation_record ->> 'id';
  generation_value text := translation_record ->> 'generation';
  language_value text := translation_record ->> 'language';
  source_cues jsonb;
  translation_cues jsonb;
  hash_pattern constant text := '^[0-9a-f]{64}$';
BEGIN
  IF NOT coalesce(
    document ->> 'version' = '1'
    AND jsonb_array_length(document -> 'titles') = 1
    AND jsonb_array_length(document -> 'sources') = 1
    AND jsonb_array_length(document -> 'translations') = 1
    AND jsonb_array_length(document -> 'choices') = 1
    AND jsonb_array_length(document -> 'contexts') = 1
    AND jsonb_array_length(document -> 'tracks') BETWEEN 1 AND 4
    AND jsonb_array_length(document -> 'renditions') BETWEEN 1 AND 4
    AND publication_id ~ hash_pattern
    AND video_id_value ~ '^tt[0-9]{5,12}(:[0-9]{1,5}:[0-9]{1,5})?$'
    AND source_id ~ hash_pattern AND anchor_value ~ hash_pattern
    AND generation_value ~ hash_pattern AND translation_id_value ~ hash_pattern
    AND title_record ->> 'sourceRevision' = source_id AND title_record ->> 'anchor' = anchor_value
    AND translation_record ->> 'sourceRevision' = source_id AND translation_record ->> 'provenance' = 'paired'
    AND context_record ->> 'sourceRevision' = source_id AND language_value IN ('eng', 'por')
    AND choice_record ->> 'videoId' = video_id_value AND choice_record ->> 'language' = language_value
    AND choice_record ->> 'translationId' = translation_id_value
    AND jsonb_array_length(source_record -> 'cues') BETWEEN 1 AND 15000
    AND jsonb_array_length(source_record -> 'cues') = jsonb_array_length(translation_record -> 'cues')
    AND jsonb_array_length(context_record -> 'examples') BETWEEN 0 AND 100000, false)
  THEN
    RAISE EXCEPTION 'Expected one validated episode corpus';
  END IF;

  IF NOT coalesce(
    review_record ->> 'version' = '1' AND review_record ->> 'reviewId' ~ hash_pattern
    AND review_record ->> 'vocabularyRevision' ~ hash_pattern AND review_record ->> 'vocabularyDigest' ~ hash_pattern
    AND review_record ->> 'videoId' = video_id_value AND review_record ->> 'sourceRevision' = source_id
    AND review_record ->> 'translationId' = translation_id_value
    AND CASE WHEN language_value = 'eng' THEN
      reviewed_practice ->> 'version' = '1' AND reviewed_practice ->> 'kind' = 'practice-cues'
      AND reviewed_practice ->> 'prepared' = 'true' AND reviewed_practice ->> 'anchor' = anchor_value
      AND reviewed_practice ->> 'sourceRevision' = source_id
      AND reviewed_practice ->> 'translationId' = translation_id_value
      AND jsonb_array_length(reviewed_practice -> 'cues') = jsonb_array_length(source_record -> 'cues')
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(reviewed_practice -> 'cues') AS p(cue)
        WHERE jsonb_array_length(cue -> 5) > 0)
    ELSE reviewed_practice IS NULL END, false)
  THEN
    RAISE EXCEPTION 'Expected a completed subtitle and Practice release review';
  END IF;

  IF language_value = 'eng' AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(reviewed_practice -> 'cues') WITH ORDINALITY AS p(cue, position)
    JOIN jsonb_array_elements(source_record -> 'cues') WITH ORDINALITY AS s(source, position) USING (position)
    JOIN jsonb_array_elements(translation_record -> 'cues') WITH ORDINALITY AS t(line, position) USING (position)
    WHERE (cue ->> 0, cue ->> 4, reviewed_practice -> 'coverage' -> (cue ->> 0) ->> 'japanese')
      IS DISTINCT FROM (source ->> 'id', line ->> 'text', source ->> 'japanese')
  ) THEN
    RAISE EXCEPTION 'Reviewed Practice cues do not match the paired release';
  END IF;

  -- Prevent concurrent changes to the episode archive while checking the active source.
  PERFORM pg_advisory_xact_lock(hashtextextended('yomiru-subtitle-corpus', 0));
  PERFORM 1 FROM public.yomiru_incremental_head WHERE singleton AND serving FOR UPDATE;
  IF NOT FOUND OR EXISTS (
    SELECT 1 FROM public.yomiru_incremental_vocabulary AS v
    WHERE v.video_id = video_id_value
      AND (v.anchor <> anchor_value OR (NOT practice_only
        AND v.manifest_sha256 IS NOT NULL AND v.manifest_sha256 <> source_id))
  ) OR EXISTS (
    SELECT 1 FROM public.yomiru_practice_context_title AS c WHERE c.video_id = video_id_value
      AND (c.anchor <> anchor_value OR c.source_revision <> source_id)
  ) THEN
    RAISE EXCEPTION 'The episode source changed';
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(document -> 'tracks') AS t(track)
    WHERE NOT coalesce(
      track ->> 'translationId' = translation_id_value
      AND track #>> '{descriptor,anchor}' = anchor_value
      AND track #>> '{descriptor,generation}' = generation_value
      AND track #>> '{descriptor,lang}' = language_value
      AND track #> '{descriptor,videoIds}' = jsonb_build_array(video_id_value)
      AND track #>> '{descriptor,type}' = CASE WHEN strpos(video_id_value, ':') > 0 THEN 'series' ELSE 'movie' END
      AND track #>> '{descriptor,superseded}' IS DISTINCT FROM 'true'
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(document -> 'renditions') AS r(asset)
        WHERE asset ->> 'sha256' = track #>> '{descriptor,sha256}'
          AND asset ->> 'bytes' = track #>> '{descriptor,bytes}'), false)
  ) OR NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(document -> 'tracks') AS t(track)
    WHERE track #>> '{descriptor,id}' = translation_record ->> 'trackId'
  ) THEN
    RAISE EXCEPTION 'Staged tracks must belong to the requested episode and translation';
  END IF;

  IF NOT practice_only THEN
    INSERT INTO yomiru_subtitle_corpus.publication VALUES (publication_id) ON CONFLICT DO NOTHING;
    INSERT INTO yomiru_subtitle_corpus.source (id, anchor, word_ids)
    VALUES (source_id, anchor_value, ARRAY(SELECT jsonb_array_elements_text(source_record -> 'wordIds')))
    ON CONFLICT DO NOTHING;
    INSERT INTO yomiru_subtitle_corpus.source_cue
      (source_revision, cue_id, ordinal, start_ms, end_ms, japanese, reading_source, tokens)
    SELECT source_id, cue ->> 'id', position, (cue ->> 'start')::int, (cue ->> 'end')::int,
      cue ->> 'japanese', cue ->> 'reading_source', cue -> 'tokens'
    FROM jsonb_array_elements(source_record -> 'cues') WITH ORDINALITY AS row(cue, position)
    ON CONFLICT DO NOTHING;
    INSERT INTO yomiru_subtitle_corpus.translation (id, source_revision, language, provenance, generation, track_id)
    VALUES (translation_id_value, source_id, language_value, 'paired', generation_value, translation_record ->> 'trackId')
    ON CONFLICT DO NOTHING;
    INSERT INTO yomiru_subtitle_corpus.translation_cue (translation_id, ordinal, cue_id, start_ms, end_ms, text)
    SELECT translation_id_value, position, cue ->> 'id', (cue ->> 'start')::int, (cue ->> 'end')::int, cue ->> 'text'
    FROM jsonb_array_elements(translation_record -> 'cues') WITH ORDINALITY AS row(cue, position)
    ON CONFLICT DO NOTHING;
  END IF;

  -- Return the stored, ordered cues for rendering and detect conflicting immutable rows.
  SELECT jsonb_agg(jsonb_build_object('id', cue_id, 'start', start_ms, 'end', end_ms,
    'japanese', japanese, 'reading_source', reading_source, 'tokens', tokens) ORDER BY ordinal)
  INTO source_cues FROM yomiru_subtitle_corpus.source_cue WHERE source_revision = source_id;
  SELECT jsonb_agg(jsonb_build_object('id', cue_id, 'start', start_ms, 'end', end_ms, 'text', text) ORDER BY ordinal)
  INTO translation_cues FROM yomiru_subtitle_corpus.translation_cue WHERE translation_id = translation_id_value;
  IF source_cues IS DISTINCT FROM source_record -> 'cues'
    OR translation_cues IS DISTINCT FROM translation_record -> 'cues'
    OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(source_cues) WITH ORDINALITY AS s(cue, position)
      JOIN jsonb_array_elements(translation_cues) WITH ORDINALITY AS t(cue, position) USING (position)
      WHERE (s.cue -> 'id', s.cue -> 'start', s.cue -> 'end')
        IS DISTINCT FROM (t.cue -> 'id', t.cue -> 'start', t.cue -> 'end')
    ) OR NOT EXISTS (
      SELECT 1 FROM yomiru_subtitle_corpus.translation
      WHERE id = translation_id_value AND source_revision = source_id AND language = language_value
        AND provenance = 'paired' AND generation = generation_value
        AND track_id = translation_record ->> 'trackId'
    ) OR NOT EXISTS (
      SELECT 1 FROM yomiru_subtitle_corpus.source
      WHERE id = source_id AND anchor = anchor_value AND to_jsonb(word_ids) = source_record -> 'wordIds'
    ) THEN
    RAISE EXCEPTION 'Canonical subtitle cue rows differ';
  END IF;

  IF practice_only THEN
    RETURN jsonb_build_object('videoId', video_id_value, 'reviewId', review_record ->> 'reviewId',
      'source', jsonb_build_object('cues', source_cues),
      'translation', jsonb_build_object('cues', translation_cues),
      'practiceUpdate', yomiru_corpus_publisher.prepare_practice_update(document));
  END IF;

  INSERT INTO yomiru_subtitle_corpus.title VALUES (publication_id, video_id_value, source_id) ON CONFLICT DO NOTHING;
  INSERT INTO yomiru_subtitle_corpus.choice
    VALUES (publication_id, video_id_value, source_id, language_value, translation_id_value) ON CONFLICT DO NOTHING;
  INSERT INTO yomiru_subtitle_corpus.rendition
  SELECT * FROM jsonb_populate_recordset(NULL::yomiru_subtitle_corpus.rendition, document -> 'renditions')
  ON CONFLICT DO NOTHING;
  INSERT INTO yomiru_subtitle_corpus.track (publication, id, sha256, translation_id, descriptor)
  SELECT publication_id, track #>> '{descriptor,id}', track #>> '{descriptor,sha256}',
    translation_id_value, track -> 'descriptor' FROM jsonb_array_elements(document -> 'tracks') AS t(track)
  ON CONFLICT DO NOTHING;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(document -> 'tracks') AS t(track)
    WHERE NOT EXISTS (
      SELECT 1 FROM yomiru_subtitle_corpus.track AS stored JOIN yomiru_subtitle_corpus.rendition AS asset USING (sha256)
      WHERE stored.publication = publication_id AND stored.id = track #>> '{descriptor,id}'
        AND stored.descriptor = track -> 'descriptor' AND stored.translation_id = translation_id_value
        AND asset.bytes::text = track #>> '{descriptor,bytes}'
        AND asset.sha256 = encode(sha256(convert_to(asset.header || array_to_string(asset.events, E'\n'), 'UTF8')), 'hex')
    )
  ) OR NOT EXISTS (
    SELECT 1 FROM yomiru_subtitle_corpus.choice c WHERE c.publication = publication_id AND c.video_id = video_id_value
      AND c.language = language_value AND c.source_revision = source_id AND c.translation_id = translation_id_value
  ) THEN
    RAISE EXCEPTION 'Subtitle rendition or translation selection differs';
  END IF;

  -- Keep existing reviewed contexts for a current English track when adding another language.
  IF language_value = 'eng' THEN
    IF EXISTS (
      SELECT 1 FROM public.yomiru_practice_context_title
      WHERE source_revision = source_id AND video_id <> video_id_value
    ) THEN
      RAISE EXCEPTION 'A shared Practice source requires explicit alias handling';
    END IF;
    INSERT INTO public.yomiru_practice_context_title (video_id, anchor, source_revision, publication)
    VALUES (video_id_value, anchor_value, source_id, publication_id) ON CONFLICT (video_id) DO NOTHING;
    INSERT INTO public.yomiru_practice_cue (source_revision, cue_id, hiragana, romaji, word_peeks)
    SELECT source_id, cue ->> 0, cue ->> 1, cue ->> 2, cue -> 3
    FROM jsonb_array_elements(context_record -> 'cues') AS c(cue)
    JOIN yomiru_subtitle_corpus.source_cue AS stored
      ON stored.source_revision = source_id AND stored.cue_id = cue ->> 0
    ON CONFLICT DO NOTHING;
    INSERT INTO public.yomiru_practice_example
      (source_revision, cue_id, word_id, gloss_key, hiragana_start, hiragana_end, romaji_start, romaji_end)
    SELECT source_id, example ->> 0, example ->> 1, example ->> 2,
      (example ->> 3)::smallint, (example ->> 4)::smallint, (example ->> 5)::smallint, (example ->> 6)::smallint
    FROM jsonb_array_elements(context_record -> 'examples') AS e(example)
    JOIN jsonb_array_elements(context_record -> 'cues') AS c(cue) ON cue ->> 0 = example ->> 0
    JOIN public.yomiru_practice_cue AS stored ON stored.source_revision = source_id
      AND stored.cue_id = cue ->> 0 AND stored.hiragana = cue ->> 1 AND stored.romaji = cue ->> 2
    WHERE (source_record -> 'wordIds') ? (example ->> 1)
    ON CONFLICT DO NOTHING;
  END IF;

  INSERT INTO yomiru_subtitle_corpus.release_review
    (video_id, translation_id, vocabulary_revision, review_id, practice)
  VALUES (video_id_value, translation_id_value, review_record ->> 'vocabularyRevision',
    review_record ->> 'reviewId', reviewed_practice)
  ON CONFLICT DO NOTHING;
  IF NOT EXISTS (SELECT 1 FROM yomiru_subtitle_corpus.release_review AS r
    WHERE r.video_id = video_id_value AND r.translation_id = translation_id_value
      AND r.vocabulary_revision = review_record ->> 'vocabularyRevision'
      AND r.review_id = review_record ->> 'reviewId' AND r.practice IS NOT DISTINCT FROM reviewed_practice)
  THEN
    RAISE EXCEPTION 'Stored episode review differs';
  END IF;

  RETURN jsonb_build_object('videoId', video_id_value, 'reviewId', review_record ->> 'reviewId',
    'source', jsonb_build_object('cues', source_cues),
    'translation', jsonb_build_object('cues', translation_cues));
END;
$corpus$;

REVOKE ALL ON FUNCTION yomiru_corpus_publisher.ready(), yomiru_corpus_publisher.prepare(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION yomiru_corpus_publisher.prepare_practice_update(jsonb) FROM PUBLIC;
GRANT USAGE ON SCHEMA yomiru_corpus_publisher TO yomiru_corpus_ingest;
GRANT EXECUTE ON FUNCTION yomiru_corpus_publisher.ready(), yomiru_corpus_publisher.prepare(jsonb) TO yomiru_corpus_ingest;
COMMIT;
