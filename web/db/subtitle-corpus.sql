BEGIN;

-- This schema is admin-only. Public exercise reads use the practice tables.
CREATE SCHEMA IF NOT EXISTS yomiru_subtitle_corpus;
REVOKE ALL ON SCHEMA yomiru_subtitle_corpus FROM PUBLIC;

CREATE TABLE IF NOT EXISTS yomiru_subtitle_corpus.publication (
  revision text PRIMARY KEY CHECK (revision ~ '^[a-f0-9]{64}$')
);

CREATE TABLE IF NOT EXISTS yomiru_subtitle_corpus.source (
  id text PRIMARY KEY CHECK (id ~ '^[a-f0-9]{64}$'),
  anchor text NOT NULL CHECK (anchor ~ '^[a-f0-9]{64}$'),
  word_ids text[] NOT NULL
);

CREATE TABLE IF NOT EXISTS yomiru_subtitle_corpus.source_cue (
  source_revision text NOT NULL REFERENCES yomiru_subtitle_corpus.source,
  cue_id text NOT NULL CHECK (cue_id ~ '^c[0-9]{5}$'),
  ordinal integer NOT NULL CHECK (ordinal > 0),
  start_ms integer NOT NULL CHECK (start_ms >= 0),
  end_ms integer NOT NULL CHECK (end_ms > start_ms),
  japanese text NOT NULL,
  reading_source text NOT NULL,
  tokens jsonb NOT NULL CHECK (jsonb_typeof(tokens) = 'array'),
  PRIMARY KEY (source_revision, cue_id),
  UNIQUE (source_revision, ordinal)
);

CREATE TABLE IF NOT EXISTS yomiru_subtitle_corpus.title (
  publication text NOT NULL REFERENCES yomiru_subtitle_corpus.publication,
  video_id text NOT NULL,
  source_revision text NOT NULL REFERENCES yomiru_subtitle_corpus.source,
  PRIMARY KEY (publication, video_id),
  UNIQUE (publication, video_id, source_revision)
);

CREATE TABLE IF NOT EXISTS yomiru_subtitle_corpus.translation (
  id text PRIMARY KEY CHECK (id ~ '^[a-f0-9]{64}$'),
  source_revision text NOT NULL REFERENCES yomiru_subtitle_corpus.source,
  language text NOT NULL CHECK (language ~ '^[a-z]{3}$'),
  provenance text NOT NULL CHECK (provenance IN ('paired', 'rendered')),
  generation text NOT NULL,
  track_id text NOT NULL,
  UNIQUE (id, source_revision, language)
);

CREATE TABLE IF NOT EXISTS yomiru_subtitle_corpus.translation_cue (
  translation_id text NOT NULL REFERENCES yomiru_subtitle_corpus.translation,
  ordinal integer NOT NULL CHECK (ordinal > 0),
  cue_id text,
  start_ms integer NOT NULL CHECK (start_ms >= 0),
  end_ms integer NOT NULL CHECK (end_ms > start_ms),
  text text NOT NULL CHECK (text <> ''),
  PRIMARY KEY (translation_id, ordinal)
);

CREATE TABLE IF NOT EXISTS yomiru_subtitle_corpus.release_review (
  video_id text NOT NULL,
  translation_id text NOT NULL REFERENCES yomiru_subtitle_corpus.translation,
  vocabulary_revision text NOT NULL CHECK (vocabulary_revision ~ '^[a-f0-9]{64}$'),
  review_id text NOT NULL CHECK (review_id ~ '^[a-f0-9]{64}$'),
  practice jsonb CHECK (jsonb_typeof(practice) = 'object'),
  PRIMARY KEY (video_id, translation_id, vocabulary_revision)
);
CREATE INDEX IF NOT EXISTS subtitle_release_review_translation
  ON yomiru_subtitle_corpus.release_review (translation_id);

CREATE TABLE IF NOT EXISTS yomiru_subtitle_corpus.practice_question (
  video_id text NOT NULL,
  translation_id text NOT NULL,
  vocabulary_revision text NOT NULL,
  source_revision text NOT NULL,
  cue_id text NOT NULL,
  ordinal integer NOT NULL,
  target_id text NOT NULL,
  answer text NOT NULL,
  target jsonb NOT NULL CHECK ((jsonb_array_length(target -> 5) = 4
    AND target ->> 7 IN ('word-meaning', 'expression-meaning', 'verb-form', 'grammar-function')) IS TRUE),
  line jsonb NOT NULL,
  supplemental_card jsonb,
  PRIMARY KEY (video_id, translation_id, vocabulary_revision, cue_id, ordinal),
  FOREIGN KEY (video_id, translation_id, vocabulary_revision)
    REFERENCES yomiru_subtitle_corpus.release_review ON DELETE CASCADE,
  FOREIGN KEY (source_revision, cue_id)
    REFERENCES yomiru_subtitle_corpus.source_cue
);
CREATE INDEX IF NOT EXISTS subtitle_practice_question_target
  ON yomiru_subtitle_corpus.practice_question (target_id, video_id);

CREATE OR REPLACE FUNCTION yomiru_subtitle_corpus.index_practice_questions() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, yomiru_subtitle_corpus AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    DELETE FROM practice_question
    WHERE (video_id, translation_id, vocabulary_revision) =
      (OLD.video_id, OLD.translation_id, OLD.vocabulary_revision);
  END IF;
  IF NEW.practice ->> 'questionFormat' = 'typed-v1' AND NEW.practice -> 'prepared' = 'true'::jsonb THEN
    INSERT INTO practice_question
      (video_id, translation_id, vocabulary_revision, source_revision, cue_id,
       ordinal, target_id, answer, target, line, supplemental_card)
    SELECT NEW.video_id, NEW.translation_id, NEW.vocabulary_revision,
      NEW.practice ->> 'sourceRevision', cue ->> 0, position, item ->> 0, item -> 5 ->> 0, item,
      jsonb_build_object('cue', (NEW.practice ->> 'sourceRevision') || ':' || (cue ->> 0),
        'kana', cue ->> 1, 'romaji', cue ->> 2, 'translation', cue ->> 4,
        'japanese', NEW.practice -> 'coverage' -> (cue ->> 0) ->> 'japanese', 'rawPeeks', cue -> 3),
      extra.card
    FROM jsonb_array_elements(NEW.practice -> 'cues') AS cues(cue)
    CROSS JOIN LATERAL jsonb_array_elements(cue -> 5) WITH ORDINALITY AS targets(item, position)
    LEFT JOIN LATERAL (
      SELECT card FROM jsonb_array_elements(NEW.practice -> 'supplementalCards') AS packed(card)
      WHERE card ->> 0 = item ->> 0 LIMIT 1
    ) AS extra ON true;
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER subtitle_index_practice_questions
  AFTER INSERT OR UPDATE OF practice ON yomiru_subtitle_corpus.release_review
  FOR EACH ROW EXECUTE FUNCTION yomiru_subtitle_corpus.index_practice_questions();

CREATE TABLE IF NOT EXISTS yomiru_subtitle_corpus.choice (
  publication text NOT NULL,
  video_id text NOT NULL,
  source_revision text NOT NULL,
  language text NOT NULL,
  translation_id text NOT NULL,
  PRIMARY KEY (publication, video_id, language),
  FOREIGN KEY (publication, video_id, source_revision)
    REFERENCES yomiru_subtitle_corpus.title (publication, video_id, source_revision),
  FOREIGN KEY (translation_id, source_revision, language)
    REFERENCES yomiru_subtitle_corpus.translation (id, source_revision, language)
);

-- Exact published bytes are reproducible from the style header and ordered lines.
CREATE TABLE IF NOT EXISTS yomiru_subtitle_corpus.rendition (
  sha256 text PRIMARY KEY CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  bytes integer NOT NULL CHECK (bytes > 0),
  header text NOT NULL,
  events text[] NOT NULL,
  CHECK (bytes = octet_length(header || array_to_string(events, E'\n')))
);

CREATE TABLE IF NOT EXISTS yomiru_subtitle_corpus.track (
  publication text NOT NULL REFERENCES yomiru_subtitle_corpus.publication,
  id text NOT NULL CHECK (id ~ '^[a-f0-9]{64}$'),
  sha256 text NOT NULL REFERENCES yomiru_subtitle_corpus.rendition,
  translation_id text REFERENCES yomiru_subtitle_corpus.translation,
  descriptor jsonb NOT NULL,
  PRIMARY KEY (publication, id)
);

COMMIT;
