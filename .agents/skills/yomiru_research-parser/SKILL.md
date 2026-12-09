---
name: yomiru_research-parser
description: Improve the Yomiru Netflix Japanese lookup parser through local research rounds. Import captures, review clickable spans, and test a frozen candidate against isolated validation cues.
---

# Research the Yomiru lookup parser

Run one round per invocation. Use the actual Netflix lookup path in
`experiments/live-episode-quiz/reader.mjs`. Leave the installed extension bundle
in place during experiments. Keep the corpus, predictions and round artifacts
under the Git-ignored `.local/parser-research/` directory.

1. **Import.** Work from the checkout used by the installed extension. Run the
   locked [capture importer](../../../experiments/live-episode-quiz/README.md#audit-netflix-subtitle-spans-locally).
   It copies only new Netflix IDs. Pass the selected Chrome profile when it
   differs from `Default`. Report import failures and continue with the
   existing corpus when it supports the requested comparison.
2. **Prepare the baseline and labels.** Run `span-audit.mjs prepare-corpus`
   and stage the current parser with `stage-netflix.mjs --research-stage NAME`.
   Use parser suggestions for development when helpful. Give validation
   reviewers the Japanese, source furigana and nearby dialogue with parser
   predictions hidden. Complete the reviews before starting the fixer. Existing
   reviewed labels can be reused. If the caller explicitly requests a comparison
   on an existing frozen subset, report any omitted pending captures.
3. **Isolate the fixer.** Use `parser-research.mjs prepare` to snapshot the
   baseline and export separate development and validation inputs. Use only
   `parser-research.mjs fix` to launch a fresh fixer session. It checks a
   restricted filesystem and network profile before starting Codex. The fixer
   receives the staged parser and development cues, labels and errors. Keep
   validation examples, raw tracks, full reports, labels, and evaluator tools
   outside its context and workspace. Stop the round if isolation fails.
4. **Improve on development.** Have the fixer investigate recurring errors,
   try general changes and choose its best development candidate. Keep
   episode IDs and reference text out of runtime logic. Use exact span F1
   first. For effectively tied candidates compare total parser time and warm
   p95 across three paired development runs on the same assets, then prefer
   simpler code. Inspect the parser patch and use synthetic Japanese for
   regression cases. Complete all tuning and candidate selection before
   validation.
5. **Freeze and score.** Run `parser-research.mjs freeze` once for the selected
   candidate, then `parser-research.mjs validate`. The latter runs the frozen
   baseline and candidate locally with the same private labels and prints
   only their aggregate validation F1. The parser subprocess receives only
   cue text and can read its sealed build while the evaluator keeps the labels.
   Repeating validation returns the same saved result. Keep validation scores
   out of the fixer's iterative feedback. If validation drives further edits,
   use a fresh held-out set to verify the next candidate, preferably an unseen
   reviewed title.
6. **Keep and record.** Keep a development improvement supported by validation.
   Run `parser-research.mjs apply` for the winning candidate and verify the
   resulting repository with Python tests, Ruff, and the extension tests.
   Report development and validation exact span F1, development precision,
   recall, coverage and recurring errors, and timing if measured. Record the
   hypothesis, frozen input identities and decision privately. Follow the
   normal extension workflow when the caller wants the winner loaded.

## Labeling rules

- Review every new cue in context, including cues with no useful click target.
  Save missing spans, correct boundaries and dictionary forms, and mark empty
  cues as reviewed. Use `uncertain` with a reason when evidence cannot resolve
  a cue. Report reviewed, pending, uncertain and unsupported counts.
- Choose broad useful coverage. Keep conventional compounds and constructions
  together when their meaning depends on their parts. For `帰るわけにはいかない`,
  consider separate lookups for `帰る` and `わけにはいかない`. Preserve
  independent words and mark independently valid optional targets.
- Use exact UTF-16 offsets, source spelling, the context-appropriate lemma,
  and readings or glosses where helpful. Preserve cue IDs and timing in the
  canonical reviews. Exact F1 requires matching boundaries and lemma. Optional
  exact spans count toward precision and never count as missing. Pending and
  uncertain cues stay outside the accuracy denominators. If reference evidence
  changes, document it and score both builds on a new frozen reference.

## Commands

From the repository root, use `experiments/live-episode-quiz/parser-research.mjs`.
The isolated fixer and evaluator require the local macOS Codex CLI.

```sh
node experiments/live-episode-quiz/parser-research.mjs prepare ROUND CAPTURES REVIEWS BASELINE_STAGE
node experiments/live-episode-quiz/parser-research.mjs fix ROUND
node experiments/live-episode-quiz/parser-research.mjs freeze ROUND
node experiments/live-episode-quiz/parser-research.mjs validate ROUND
node experiments/live-episode-quiz/parser-research.mjs apply ROUND
```

The `fix` command opens a new non-interactive Codex session with the stored
Codex login and a workspace limited to the exported development data and
editable parser files. A separate local evaluator launches the sealed parser
as a read-only subprocess with network access disabled. The private round
stores input fingerprints and the validation receipt. Use
`span-audit.mjs corpus` only for private evaluator or labeling work because
its full report includes cue-level validation output.
