BEGIN READ ONLY;

-- The baseline adopts the existing schema, including the legacy publisher.
DO $baseline$
BEGIN
  IF to_regclass('public.yomiru_incremental_head') IS NULL
    OR to_regclass('yomiru_subtitle_corpus.source_cue') IS NULL
    OR to_regclass('yomiru_subtitle_corpus.release_review') IS NULL
    OR to_regclass('yomiru_subtitle_corpus.practice_question') IS NULL
    OR to_regrole('yomiru_corpus_ingest') IS NULL
    OR NOT EXISTS (
      SELECT 1 FROM pg_proc
      WHERE oid = to_regprocedure('yomiru_corpus_publisher.prepare(jsonb)') AND prosecdef
    )
    OR to_regprocedure('yomiru_corpus_publisher.ready()') IS NULL
  THEN
    RAISE EXCEPTION 'Install the Yomiru corpus and publisher before adopting the Sqitch baseline';
  END IF;

  -- A schema-only branch is valid before it has a serving catalogue.
  IF yomiru_corpus_publisher.ready() IS DISTINCT FROM
    EXISTS (SELECT 1 FROM public.yomiru_incremental_head WHERE singleton AND serving)
    OR NOT has_schema_privilege('yomiru_corpus_ingest', 'yomiru_corpus_publisher', 'USAGE')
    OR NOT has_function_privilege('yomiru_corpus_ingest', 'yomiru_corpus_publisher.ready()', 'EXECUTE')
    OR NOT has_function_privilege('yomiru_corpus_ingest', 'yomiru_corpus_publisher.prepare(jsonb)', 'EXECUTE')
    OR NOT EXISTS (
      SELECT 1 FROM pg_trigger
      WHERE tgrelid = 'yomiru_subtitle_corpus.release_review'::regclass
        AND tgname = 'subtitle_index_practice_questions' AND tgenabled IN ('O', 'A')
    )
  THEN
    RAISE EXCEPTION 'The baseline publisher grants or Practice index differ from the expected setup';
  END IF;
END;
$baseline$;

COMMIT;
