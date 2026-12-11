---
name: yomiru_research-parser
description: Improve the Yomiru Netflix lookup parser through local research rounds. Invoke the benchmark skill and score frozen candidates for spans, readings and senses on isolated validation.
---

# Research the Yomiru lookup parser

Run one round per invocation. Use the actual Netflix lookup path in
`experiments/live-episode-quiz/reader.mjs`. Leave the installed extension bundle
in place during experiments. Keep the corpus, predictions and round artifacts
under the Git-ignored `.local/parser-research/` directory.

1. **Run the benchmark skill.** Start by invoking
   [$yomiru_benchmark-parser](../yomiru_benchmark-parser/SKILL.md) from the
   checkout used by the installed extension. It imports and reviews captures,
   prepares the reviewed data and scores the baseline. Use the current frozen
   three-way revision for candidate comparisons. Rebuild and freeze a revision
   when requested, and report omitted pending captures. Pin the matching reading
   and sense revision once at the start. Report when lookup coverage is missing
   or too sparse for a conclusion.
2. **Isolate the fixer.** Use the benchmark's prepared round. Use only
   `parser-research.mjs fix` to launch a fresh fixer session. It checks a
   restricted filesystem and network profile before starting the agent. The fixer
   receives the staged parser and development cues, labels and errors, plus
   `development-lookups.json` when a matching lookup revision is pinned. Keep
   validation and test examples, raw tracks, full reports, labels, and evaluator tools
   outside its context and workspace. Stop the round if isolation fails.
3. **Improve on development.** Have the fixer investigate recurring errors,
   try general changes and choose its best development candidate. Keep
   episode IDs and reference text out of runtime logic. Use exact span F1
   first. For layered lookups, also verify that the complete phrase and its
   independent components remain selectable and report both-view coverage.
   For effectively tied candidates compare total parser time and warm
   p95 across three paired development runs on the same assets, then prefer
   simpler code. Inspect the parser patch and use synthetic Japanese for
   regression cases. Complete all tuning and candidate selection before
   validation.
4. **Freeze and score.** Run `parser-research.mjs freeze` once for the selected
   candidate, then `parser-research.mjs validate`. The latter runs the frozen
   baseline and candidate with the same private labels. It reports pooled and
   per-show F1 and the equal-weight mean for unseen shows, plus the time-block
   F1 separately when a historical holdout is pinned. The parser subprocess
   receives only cue text and can read its sealed build while the evaluator keeps the labels.
   When `prepare` pins a matching lookup revision, `validate` reports both
   builds' lookup scores in the receipt. Use `lookup-benchmark.mjs` for separate
   development runs with that same revision. See the [lookup benchmark guide](../../../docs/lookup-benchmark.md).
   Report reading, sense and joint results on the reviewed subset with clickable
   coverage and sense attribution. Keep these validation results outside the fixer.
   Repeating validation returns the same saved result. Keep validation scores
   out of the fixer's iterative feedback. If validation drives further edits,
   consider the reviewed examples development exposure. Use
   `parser-research.mjs test` only at an explicit checkpoint after selecting
   and validating a frozen candidate.
5. **Keep and record.** Keep a development improvement supported by validation.
   Run `parser-research.mjs apply` for the winning candidate and verify the
   resulting repository with Python tests, Ruff, and the extension tests.
   Report development and validation exact span F1, development precision,
   recall, coverage and recurring errors, lookup results, and timing if measured. Record the
   hypothesis, frozen input identities and decision privately. Follow the
   normal extension workflow when the caller wants the winner loaded.

## Commands

From the repository root, use `experiments/live-episode-quiz/parser-research.mjs`.
The evaluator requires the local macOS Codex CLI for its sandbox. The fixer
uses Codex by default; pass `claude` to `fix` to use Claude Opus 5.5 at medium
effort, for example when running from Claude Code or when Codex is unavailable.

```sh
node experiments/live-episode-quiz/parser-research.mjs fix ROUND [codex|claude]
node experiments/live-episode-quiz/parser-research.mjs freeze ROUND
node experiments/live-episode-quiz/parser-research.mjs validate ROUND
node experiments/live-episode-quiz/parser-research.mjs apply ROUND
```

The `fix` command opens a new non-interactive Codex or Claude Code session
with its stored login and a workspace limited to the exported development data and
editable parser files. A separate local evaluator launches the sealed parser
as a read-only subprocess with network access disabled. The private round
stores input fingerprints and the validation receipt. Use
`span-audit.mjs corpus` only for private evaluator or labeling work because
its full report includes cue-level validation output.
