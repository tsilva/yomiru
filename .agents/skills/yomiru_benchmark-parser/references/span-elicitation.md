# Elicit Japanese lookup spans

Give reviewers the cue, surrounding dialogue and source readings. Keep parser
predictions and other reviewers' answers hidden. Use the same rubric and
calibration examples for everyone.

1. Cover the entire spoken cue with natural lookup units, including particles,
   interjections, names, written numbers, counters and foreign words. Use the
   exact source slice and UTF-16 offsets. Never fill gaps by marking an
   arbitrary substring or the entire sentence as one lookup.
2. Mark a span `required` when a learner would lose useful vocabulary, grammar
   or contextual meaning without that lookup. Keep useful idioms and
   constructions intact. Mark additional valid lookups `optional`, including
   ordinary standalone particles and independently understandable components
   of a required phrase. Optional spans count toward annotation coverage and
   earn precision credit when predicted. They carry no recall penalty when absent.
   Mark independently meaningful standalone particles with `"category": "particle"`.
   Include sentence-ending particles. Keep the existing priority decision. Leave
   bound inflections, copulas, homographs, and parts of a single construction
   outside this category. Preserve whole expressions and their choice groups.
   The evaluator measures exact particle coverage across both priorities and
   reports word and expression F1 separately.
3. Keep the full spoken inflection in the word span. Include attributive な in
   an adjective span. If a distinct grammar lookup starts at the word's
   connective ending, keep that ending in both spans. When a contraction absorbs
   the connector, start the grammar lookup at the spoken contraction. In an
   explanatory construction after a noun or na-adjective, include the copular な
   in the construction span. After a verb, begin that span at ん.
4. When a whole expression and its complete parts are each adequate lookups,
   put the whole and at least two disjoint parts in the same cue-local `choice`.
   Set each row's priority to `required` and use the `whole` or `parts` variant.
   The parts must reach both ends of the whole and may leave an internal particle
   covered by its own optional span. Either complete variant earns one recall
   credit. Report how often the parser offers both. If the learner needs both
   levels, use separate overlapping required spans without a `choice`.
   Keep misleading literal components inside opaque expressions.
5. Apply the [lookup form defaults](#lookup-form-defaults) to required and
   optional spans. Choose one reference spelling and record verified spellings
   of the same entry and reading in `aliases`.

Skip whitespace and incidental punctuation. For textual speaker labels, sound
descriptions, and editorial notes, list the exact UTF-16 range and source slice
in the cue's `nonSpoken` array with `start`, `end`, `text`, and `kind`
(`speaker`, `sound`, or `editorial`). Spoken words in parentheses, quoted dialogue,
and spoken background text still need spans. A fully nonspoken cue can be
`reviewed` with an empty `spans` array. Use `uncertain` with a `reason` if
the dialogue or its lookup cannot be resolved from context.

On each reviewed cue, add `benchmarkTags` for applicable `colloquial`,
`quotation` or `expression` coverage. Use `[]` for reviewed absence.
An expression tag denotes a useful multiword or grammar lookup.

## Lookup form defaults

- **Normalize register.** Use the plain, uncontracted form for the same
  construction. Use `てしまう` for the contracted auxiliary, and `のだ` and
  `のだから` for the corresponding explanatory forms. Retain the spoken text
  and its offsets. For a productive polite お or ご that adds only register,
  keep the prefix in the word's surface span and use the unprefixed lemma.
  Keep the prefix in the lemma when it belongs to the lexical entry.
- **Preserve grammatical meaning.** Choose the most specific established
  construction that explains the cue. Keep a modifier, particle or auxiliary
  in the lemma when it contributes a distinct meaning or emphasis. For
  example, an established rule uses `ことになっている` as its lookup form.
  Keep ordinary tense and other inflections in the spoken span and use the
  uninflected lookup form.
- **Resolve the construction using context.** Check surrounding dialogue and
  who or what the predicate describes before choosing among expansions of a
  spoken ending. If one interpretation explains the cue, use it consistently.
  Mark an unresolved meaning `uncertain` with a reason. Keep contractions,
  alternate segmentations and competing senses out of the spelling aliases.

## Calibration examples

- In `靴を玄関で脱いでね。`, keep `脱いで` as one word span with lemma
  `脱ぐ`. Cover `を`, `で` and `ね` with optional spans.
- In `配達票をなくしちまった。`, give `ちまった` the lookup form `てしまう`.
  In `転送手数料は別なんですよ。`, use `なんです` as the surface of
  `のだ`. In `お返事は青い封筒に入れてください。`, label `お返事` with
  lemma `返事`.
- In `丈夫なかごを編んだ。`, label `丈夫な` as `丈夫`. In
  `狭くてもいいから、奥の部屋を借りよう。`, select both `狭くて` for
  `狭い` and `てもいい` for acceptability.
- In `二つ目の鐘が鳴ったら、受付を閉めることになっています。`, use
  `ことになっている` because the line gives an existing rule. In
  `遠回りして届けることもないよ。`, retain `も` in the lemma
  `こともない`.
- In `箱のふたに目印が描いてないね。`, use `てある` for the resulting
  state of the box lid. In `私、まだ似顔絵を描いてないよ。`, use
  `ている` for the speaker's unfinished action.
- In `宿泊券番号を台帳に書いて。`, accept the lookup `宿泊券番号` or the two
  lookups `宿泊券` and `番号` when either answers the learner's question.
  In `予算の件は先方に釘を刺しておいた。`, keep `釘を刺して` together
  because the speaker means giving a warning.
- In `まな板を乾かしておいて。`, accept a verified spelling variant such as
  `俎板` at the same boundaries as `まな板`.

Run `span-audit.mjs check-coverage CAPTURE_JSON REVIEW_JSON` before accepting
new or revised reviews. It reports unspanned letters, marks and numerals,
pending cues and missing uncertainty reasons. Verify natural unit boundaries
and lookup priorities in review. To test a guidance change, freeze fresh cues
and compare independent reviews under both guides before adjudication. Give
both groups the same context and keep other reviews hidden. Use newly written
calibration examples and check them against the subtitle corpus and the study
sample. Save revised labels in a new benchmark revision and preserve frozen
labels and receipts.
