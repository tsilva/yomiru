# Netflix lookup evaluation and training

This specification governs parser comparisons and training revisions for
[Yomiru](../../SPECS.md#netflix-in-player-learning). See the
[benchmark guide](../lookup-benchmark.md) for the procedure.

## Span and lookup scoring

Improve the parser against cue-by-cue reviewed references kept with the private capture
corpus. New and revised references span all spoken text. Use required labels
for essential lookups and optional labels for additional valid lookups.
Compare candidates on the accumulated corpus by exact span F1 using
source boundaries and dictionary lemma. When accuracy is comparable, prefer
speed, then simpler code.

## Data separation and comparisons

Give the fixer access only to development cues and labels. Reserve separate
validation and sealed test shows. Use validation to choose parser changes and
score a frozen candidate on test at a deliberate checkpoint. Keep the held-out
cues, labels and predictions private to the reviewer and evaluator.
Build each revision from reviewed captures. Group shows and related titles
before assigning splits, and exclude shared cue duplicates across shows.
Balance cue lengths, media types and reviewed dialogue features before scoring.
Report gaps, pooled exact F1, per-show F1 and the equal-weight mean across
shows. Score the baseline and candidate on the same sealed revision. Keep the
historical time-block holdout and its normalized cue matches outside development.
Report its exact F1 separately for continuity with historical scores.

## Reading and sense evaluation

On the frozen development and validation splits, record independently reviewed
lookup readings and senses against a pinned dictionary release. Preserve
matched reading and sense alternatives and allow explicit unknowns and custom
glosses. Keep the original subtitle text and span references. Score readings,
dictionary senses and accepted pairs separately from span F1 on the same
references for both builds. Report eligible and unreviewed spans by show.

## Training revisions

Build training revisions separately from the active development projection.
Verify the original cue identity, spoken coverage, dictionary release and
reviewed labels. Reuse unchanged occurrences across episode additions. Resolve
flagged readings and meanings in context without showing the blind reviewer
earlier answers. Require independent adjudication for conflicting interpretations.
Keep lexical pairs, surface pronunciation, grammatical form and contextual
meaning separate. Exclude masked fields from supervision and keep an audit
queue. Pending or invalid reviews must leave the active training pin unchanged.
