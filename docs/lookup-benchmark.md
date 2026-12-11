# Netflix lookup benchmark

Each revision pairs two measurements. The span benchmark checks exact clickable
boundaries and dictionary forms across every reviewed cue. The lookup benchmark
checks normalized readings, contextual JMdict senses, and accepted reading and
sense pairs on independently reviewed spans. Both use the same frozen show
assignments. The lookup workflow reads development and validation only. The
existing historical holdout and sealed test keep their own evaluation procedures.

## Prepare and review a batch

Run the [benchmark skill](../.agents/skills/yomiru_benchmark-parser/SKILL.md) to
prepare the frozen span round. Use source reviews matching that round. Create
packs in manageable cue batches. Offset and limit count cues in the chosen
show's frozen projection. The pack includes neighboring dialogue for context
and preserves source furigana where available.

```sh
quiz=experiments/live-episode-quiz
research=.local/parser-research
round="$research/sealed-rounds/ROUND"
stage="$research/stages/BASELINE"
senses="$stage/assets/gloss/senses"
packets="$research/lookup-packets/ROUND"

uv run --locked python "$quiz/lookup-dataset.py" prepare \
  "$round" development SHOW "$research/PINNED_REVIEWS_DIR" \
  "$senses/manifest.json" "$packets/BATCH.pack.json" --offset 0 --limit 24
```

Give each of two independent reviewers only a copy of the cue JSON, the pinned
rubric and access to the matching local dictionary. Keep predictions, prior
answers and the other review outside each reviewer workspace. For validation,
the coordinator creates the packet and keeps both reviewers and their outputs
separate from the fixer. The local dictionary tool can run from a reviewer
workspace containing `lookup-dictionary.mjs`, `dictionary-senses.mjs` and the
public sense index. It returns candidate readings, glosses, usage notes and
citable sense IDs on demand.

```sh
node lookup-dictionary.mjs SENSE_INDEX_DIRECTORY HEADWORD [HEADWORD ...]
```

Follow the [reading and sense rubric](../.agents/skills/yomiru_benchmark-parser/references/sense-review.md).
Return one tab-separated row per numbered span, with no header. The columns in
order are the span ID, normalized reading, citation and optional note. A citation
has the form `entryId.senseOrdinal/dictionaryReading`, where the ordinal is
one-based and belongs to the pinned release. When the normalized lookup is
longer, such as a noun plus productive する, record its full reading in the
reading column and cite the dictionary's own reading after the slash. Use
`entryId.senseOrdinal/dictionaryReading` for the spoken dictionary variant
when it covers the same complete construction and the normalized lookup is
expanded in the reading column. Use
`|` between genuine reading alternatives or between complete citations. Use
`custom` plus a contextual gloss for a meaning missing from the dictionary,
and `?` plus a reason for unresolved values. For a known reading with a custom
gloss, enter the known reading as usual. Context-only cues have no scored spans.

Import and scoring normalize unspoken middle dots in readings. They also
remove a leading slot marker when the written source omits the mark and the
rest of the reading begins with the explicit kana prefix of the lookup form.
The source spelling, pronounced vowel length, and dictionary citations are
preserved.

Bring the TSVs together only after both reviewers finish. Use the two filenames
declared in the pack. Preserve the original decisions and rubric hashes. An
agreement on a reading can be scored even if the sense is unsettled. Two custom
glosses stay available for adjudication. Interpret the custom count as agreement
that a dictionary citation was unsuitable. For a disputed target, preserve the
two original decisions and review the reasoning privately before promoting a new
answer.

## Build and pin the revision

Use the original JMdict English archive for the staged sense index. The build
checks all cited readings against that archive, verifies packet and frozen
projection identities, and writes immutable development, validation and
manifest files under the revision ID. It only transfers existing judgments
whose cue, boundaries and lookup target match the frozen span reference.
Unique readings can be derived from a pinned sense, while alternate readings
are stored with their matching senses. The original source surface and span
labels remain available for the span score.

```sh
uv run --locked python "$quiz/lookup-dataset.py" build \
  "$round" "$packets" JMDICT_ENGLISH_ARCHIVE "$research/lookup-benchmarks" \
  --activate "$research"
```

The optional activation updates `current-lookup-benchmark.json` only when the
lookup revision belongs to the active span benchmark. Keep the revision ID
fixed for a baseline and candidate. When the span corpus changes, align and
review packets against the new frozen revision before pinning another lookup
revision. Carry forward valid previous reviews with their original rubric and
dictionary provenance. Report spans with missing or nontransferable reviews by
show. Use `--require-complete` for a full rebuild. It requires two valid
reviews for every fixed span in development and validation and permits explicit
disagreements, unresolved meanings, and custom glosses.

Carry forward adjudicated dictionary senses with
`--sense-adjudications OPEN_DECISIONS.json`. Store the file with the private
packets. Its version 1 document pins `spanRevision` and `dictionarySha256`. Each
item in `decisions` gives the open `partition`, `cueId`, `start`, `end`,
`reviewedCitations`, selected `citation`, and the evidence in `reason`.
The builder checks that the original sense is disputed, the reviewers agree
on one reading, and the selected citation was reviewed with that reading.
It marks the accepted sense as adjudicated and preserves the reviewer packets.
Keep genuinely distinct interpretations open.

## Score a frozen build

```sh
revision="$research/lookup-benchmarks/LOOKUP_REVISION"
node "$quiz/lookup-benchmark.mjs" "$revision" "$stage" development
node "$quiz/lookup-benchmark.mjs" "$revision" "$stage" validation
```

The CLI also accepts `--current` in place of the revision directory and checks
that the active span and lookup pins agree. Resolve the pin once at the start of
a comparison and use its explicit revision directory for both stages. Normal
research rounds pin the matching revision during `prepare`, share only its
development references with the fixer, and include the paired validation scores
in the `validate` receipt. The parser and popup code
run in the local Codex sandbox with network disabled and receive only subtitle
text, source readings and available episode text context. The coordinator
retains the answers and evaluates them outside that process.

Report the following counts for each split and show.

| Measure | Denominator | What qualifies |
| --- | --- | --- |
| Reading | Spans with an agreed lookup reading | An exact clickable span whose resolved reading is accepted |
| Sense | Spans with an agreed or adjudicated dictionary sense | An exact clickable span with an accepted sense ID, traced or uniquely attributable from its first dictionary gloss and reading |
| Joint | Spans with accepted reading and sense pairs | An exact clickable span with one accepted pair |
| Coverage | All frozen spans | Reviewed targets, pending spans, unsupported transfers, and unresolved or custom references |

The report includes clickable totals, explicit sense traces and first-gloss
compatibility counts. A missing span also fails an end-to-end lookup check.
Partial coverage limits what the score says about the full show. Custom glosses
and meaning disputes do not enter the exact sense denominator. Exact sense
scores describe agreement with the dictionary reference, with a separate
attribution count for popup results lacking a trace. Use contextual meaning
audits for free-form explanations.
