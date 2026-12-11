---
name: yomiru_benchmark-parser
description: Import and review Netflix subtitle captures, build show-disjoint span, reading and sense references, and score a frozen Yomiru parser. Use before parser research or for benchmark maintenance and scoring.
---

# Benchmark the Yomiru lookup parser

Own the reviewed data, split, and score. Keep parser changes in `yomiru_research-parser`. Store captures, reviews, show mappings, revisions and scores under the Git-ignored `.local/parser-research/` directory.

1. Import new captures with the [local capture command](../../../experiments/live-episode-quiz/README.md#audit-netflix-subtitle-spans-locally). Pass the Chrome profile when it differs from `Default`. Run `span-audit.mjs prepare-corpus`. Keep existing labels and report import failures or captures that could not be reviewed.
2. Verify each watch ID's parent show and assign a stable show key in `.local/parser-research/shows.json`. The capture carries the watch ID only. Group seasons, related films and episodes that share dialogue. Leave unverified mappings out and report them. Record pre-existing parser development exposure in `developmentOnlyWatchIds`, including the seven original Netflix captures. Later rounds record exposure when they prepare a development workspace.
3. Give reviewers each cue with nearby dialogue and source furigana, with parser predictions hidden. Follow the [span elicitation rubric](references/span-elicitation.md). Cover all spoken text with exact spans and assign required or optional status based on lookup value. Run `check-coverage` on every new or revised review before it enters the benchmark. Report pending cues, justified uncertainties and legacy reviews carried forward from previous revisions.
4. Run `benchmark-build` for a new revision. It uses whole shows, removes normalized cue matches shared across shows or reserved in the historical holdout, and balances cue counts, lengths, media types and reviewed dialogue features before parser scoring. For a three-way revision, use a catalog with `threeWay.freshShows` (verified show keys eligible for sealed test) and `threeWay.media` (each mapped show classified as `animation`, `live-action`, or `mixed`). The search aims for one fifth of shows in each holdout and includes new material in development. Keep previously sealed test shows out of other splits. Report gaps, exclusions, split sizes and whether the search was exhaustive.
5. Pin reading and sense references with the [lookup benchmark workflow](../../../docs/lookup-benchmark.md). Prepare fixed-span packets with nearby dialogue and source furigana for development and validation. Give two independent reviewers the same pinned dictionary and rubric. Keep predictions and prior answers hidden. Use `lookup-dataset.py build` to validate citations and freeze the accepted references. Report reading and sense agreement, the separate joint count, and pending, custom, disputed, and nontransferable spans by show. Preserve raw reviews and rubric provenance.
6. To score spans, stage the parser and use `prepare` with the frozen span revision. Run `baseline ROUND` before tuning and use `validate` for day-to-day decisions. Use `baseline ROUND test` and `test ROUND` only at explicit sealed-test checkpoints. Report pooled F1, per-show F1, equal-weight mean across shows and the historical time-block score separately.
7. Score readings, senses and paired accuracy with `lookup-benchmark.mjs` on development and validation. Start from the lookup revision pinned by `current-lookup-benchmark.json` and verify it matches the span revision for the round. Freeze that lookup revision for both builds. Keep validation packets, references and evaluator outputs in the coordinator workspace. Report exact sense attribution and clickable coverage with the denominators. When the span revision changes, rebuild or report that a matching lookup revision is pending.

The [reading and sense rubric](references/sense-review.md) governs fixed-span
review. Prioritize unreviewed shows and underrepresented lookup types. Include
short contiguous cue blocks for meaning and record the coverage of each batch.
For a full rebuild, use `build --require-complete` to verify every frozen
development and validation span has been reviewed independently twice.
When rebuilding a span revision with adjudicated senses, carry forward its
private `sense-adjudications/SPAN_REVISION.json` with `--sense-adjudications`.
Report those decisions separately from independent reviewer agreement.
For a rubric pilot, compare both versions on the same fresh fixed targets
from verified Netflix captures. Check the original capture with `sourceRows`
and record its digest before exporting cues for review. Use independent blind
sessions for each version. Freeze the cue packet, dictionary and rubric
versions in advance.
Report exact reading and sense agreement, shared alternatives, and
dictionary-versus-custom disagreements.
During iteration, compare each candidate on a disjoint scored packet. Report
replays of known disagreements as diagnosis. Recheck a selected rubric against
the original on fresh cues before claiming a general gain.

## Commands

Set paths relative to the repository root. The private show catalog maps watch IDs in `captures` and records prior exposure in `developmentOnlyWatchIds`. Its `historicalHoldout` has `round` and `sha256` fields that identify an existing sealed round and its original `private/validation.json` digest. Use `null` for a new corpus without a historical holdout.

```sh
research=.local/parser-research
quiz=experiments/live-episode-quiz
reviews="$research/reviews"
catalog="$research/shows.json"
node "$quiz/span-audit.mjs" prepare-corpus "$research/captures" "$reviews"
node "$quiz/span-audit.mjs" check-coverage CAPTURE_JSON REVIEW_JSON
node "$quiz/parser-research.mjs" benchmark-build "$research/captures" "$reviews" "$catalog"
node "$quiz/stage-netflix.mjs" --research-stage NAME
node "$quiz/parser-research.mjs" prepare ROUND BENCHMARK_JSON "$research/stages/NAME"
node "$quiz/parser-research.mjs" baseline ROUND
```

Set `reviews` and `catalog` to the new review and catalog paths for a rebase. For routine comparisons use the frozen revision referenced by `.local/parser-research/current-benchmark.json` when present. The reviewer and evaluator retain validation and test cues, labels and per-show metadata. Give the fixer only its exported development cues, labels and diagnostics.
