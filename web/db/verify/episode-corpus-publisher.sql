BEGIN READ ONLY;

DO $verify$
BEGIN
  IF to_regclass('yomiru_subtitle_corpus.release_review_revision') IS NULL
    OR to_regprocedure('yomiru_corpus_publisher.prepare_practice_update(jsonb)') IS NULL
    OR NOT EXISTS (
      SELECT 1 FROM pg_proc
      WHERE oid = to_regprocedure('yomiru_corpus_publisher.prepare(jsonb)')
        AND strpos(prosrc, 'yomiru_corpus_publisher.prepare_practice_update(document)') > 0
    )
  THEN
    RAISE EXCEPTION 'The Practice-only corpus publisher is incomplete';
  END IF;

  IF has_function_privilege('yomiru_corpus_ingest',
      'yomiru_corpus_publisher.prepare_practice_update(jsonb)', 'EXECUTE')
    OR has_table_privilege('yomiru_corpus_ingest', 'yomiru_subtitle_corpus.release_review_revision',
      'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
  THEN
    RAISE EXCEPTION 'The corpus ingest role has direct access to private Practice revision objects';
  END IF;
END;
$verify$;

COMMIT;
