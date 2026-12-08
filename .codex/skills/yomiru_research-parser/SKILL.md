---
name: yomiru_research-parser
description: Improve the Yomiru Netflix Japanese lookup parser through local research rounds. Import new extension captures, review exact clickable spans against Japanese, and compare parser candidates on the full corpus before keeping a change.
---

# Research the Yomiru lookup parser

Run a full baseline, reference review, candidate and comparison round when
invoked. Repeat when the caller requests more rounds. Use the actual Netflix
lookup path in `experiments/live-episode-quiz/reader.mjs`, including its
tokenizer, grouping rules and ranker. Leave the installed extension bundle
in place during experiments. Keep capture text, references, predictions and
results under the Git-ignored `.local/parser-research/` directory.

## Import and establish the baseline

1. Work from the checkout used by the installed Yomiru extension. Run the locked
   [capture importer](../../../experiments/live-episode-quiz/README.md#audit-netflix-subtitle-spans-locally).
   It reads Yomiru's IndexedDB and copies only new Netflix IDs into
   `.local/parser-research/captures/`. Pass the selected Chrome profile when
   it differs from `Default`. Keep previously imported titles in the corpus.
   If import fails, report it and determine whether the existing corpus can
   still support the round.
2. Run `span-audit.mjs prepare-corpus` over the corpus and create a named
   `stage-netflix.mjs --research-stage NAME` baseline. Run
   `span-audit.mjs corpus` against every capture. The report includes predicted
   offsets, spans and lemmas for every cue, even while the reference is pending.
   Keep the run outputs separate from the references.

## Review and freeze the reference

- Review every new cue in context, including cues with no useful click target.
  Treat parser predictions as suggestions. Check the original spelling, source
  furigana and nearby dialogue. Add omitted eligible spans and correct boundaries
  and lemmas. Mark reviewed empty cues explicitly. Use `uncertain` with a
  reason only when the evidence cannot resolve a cue. Report reviewed, pending,
  uncertain and unsupported counts. Resume from pending rows after interruptions.
- Prefer broad useful click coverage. A conventional compound, inflected
  expression or grammatical construction should be clickable as a unit when
  its meaning depends on its parts together. For example, in
  `帰るわけにはいかない`, consider the construction `わけにはいかない`
  as a span instead of splitting it into standalone pieces. Keep adjacent,
  independently meaningful words separate. Avoid arbitrary long merges and
  meaningless fragments. Mark independently valid optional targets explicitly.
- Use the existing review format with UTF-16 offsets, the exact source
  substring, the context-appropriate dictionary lemma, and the reading and
  gloss where they help explain a judgment. Preserve cue IDs and timings.
  Work from development scenes when identifying error patterns or tuning.
  Reserve validation scenes for checking the frozen candidate. Freeze all
  labels before comparing. If a later reference correction is warranted,
  record why and score both builds against the corrected version.

## Improve and compare

1. Pick a repeatable error pattern from the reviewed development reports.
   Implement a general change and, when needed, a regression test with fresh
   synthetic Japanese. Keep episode IDs and reference text out of runtime logic
   and ranker inputs. Run repository checks and the extension tests.
2. Stage the candidate under a different research name. Score both builds
   against all captures. Run `span-audit.mjs compare BASELINE CANDIDATE`
   to check that both reports used the same captures and frozen reviews.
   Report corpus exact
   span F1 first, with exact precision and recall, per-title results,
   development and validation, character coverage, and wrong-lemma,
   missing, extra and too-short examples. A span matches when both its
   boundaries and dictionary lemma match. Optional exact spans can count
   toward precision and never count as missing. Pending and uncertain rows
   are parsed and remain outside the accuracy denominators. Finish pending
   reviews before selecting a winner.
3. Prefer higher exact span F1 supported by validation. When results are
   effectively tied, compare elapsed parser time and warm p95 batch latency
   over at least three paired whole-corpus runs on the same machine and assets.
   Report initialization separately. If speed is also tied within run
   variation, prefer the implementation with fewer rules, passes or models.
   Explain any material per-title regression before retaining a candidate.
4. Retain the winning source change and record the hypothesis, corpus and
   reference fingerprint, scores, timing and decision in the private run
   directory. Restore only the round's own rejected edits. Follow the normal
   extension workflow when the caller wants the winning version loaded.
