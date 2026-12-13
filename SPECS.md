# Product intent

Help viewers learn Japanese while watching Netflix through the Yomiru Chrome
extension, with in-player subtitle readings, contextual lookups, quizzes, and
practice grounded in the dialogue they encounter.

## Netflix in-player learning

In the experimental in-player quiz, keep furigana above the kanji and center
smaller romaji below each clickable word or expression. Join compact forms
such as だから (dakara) and preserve meaningful spaces as in てもいい (temo ii).
Keep partial readings aligned with the text they cover.
Keep the subtitle card compact and preserve the existing clickable lookup spans.
Outline the selected span in lavender. Keep its readings in the subtitle and
put the contextual meaning in prominent text at the bottom of the lookup.
Place the quieter word type or verb class at the top beside a small mastery
ring. Give the dictionary verb form a separate wrapping line. Show **0%**
in the mastery ring when the extension has no score. For proper names, show
only the **Proper name** label in the lookup and keep the readings in the subtitle.
Use the cue's wording, dictionary usage restrictions, and source furigana
when available to choose a contextual dictionary sense in the local lookup.
Preserve existing fallback definitions when the evidence cannot resolve a
choice. Leave the subtitle spelling and boundaries intact.
Keep the Japanese caption anchored as the quiz opens, shows answer feedback,
and closes. Show the answer choices above it and place replay beside it.
Clicks within visible caption cards, including their padding, leave playback alone.
In Yomiru on Netflix, align a white fox icon with the native icons beside
Audio & Subtitles in the bottom playback controls. Open the Quiz toggle
above the fox. Match the native playback controls' visibility and keep the
fox and toggle available during interaction. Keep Japanese captions close
above the scrubber in both watch and quiz modes.
Automatically select Japanese audio and full Japanese subtitles when Netflix
offers them for the current title. When Yomiru cannot load the Japanese text
track, show a sad fox at the bottom of the player. Reveal the track message
above the fox when the viewer clicks it.
Start with Quiz off and show Japanese captions with word lookups. Keep English
translations available for quiz answers and out of the caption overlay. With
Quiz on, pause as each eligible phrase ends and ask about that phrase. Resume at
the current position after answer feedback, or immediately when Quiz is switched off.
Replay the current phrase only when the viewer requests it.
Offer **Chat** alongside the Quiz toggle in the Netflix fox menu. Pause when
chat opens from watch or quiz mode. Keep chat keystrokes out of player shortcuts
and preserve typing focus when Netflix hides its controls.
Let the viewer resume with the playback controls. Put chat
in a full-height sidebar on wide windows and below the player on narrow windows.
Fit the whole picture in the remaining space. Put the send icon inside the
rounded message field. Keep the conversation across drawer opens for the current
title in the page. Start a fresh conversation when the page reloads or the title
changes. Give the tutor all completed turns visible in that conversation. Attach
the playback timestamp at submission to each learner message
and show it in the transcript. Identify both speakers by their avatars. While a
reply is pending, show the fox beside a three-dot bubble in the transcript and
announce the wait to screen readers. Keep the dots still with reduced motion.
Show Markdown formatting in replies as they stream. Answer clear current-line
questions in one model call using the short excerpt at the submitted timestamp.
Give the tutor a read-only subtitle lookup
tool for the episode's timed text. Query short excerpts only when needed.
When the timestamp falls in a gap, prefer the most recent prior subtitle
and report its actual timing. Let the tutor request another time range when
needed. Avoid showing later dialogue unless the viewer asks about it.
Read personal mastery from Yomiru's website in the same browser profile.
Cache the browser-local snapshot and use the website's retention calculation
to update mastery as time passes, even between website visits. Keep older
scores readable until the website supplies the review history needed for decay.
Use saved scores only for identifiable vocabulary. As mastery rises, tint
the filled tooltip ring and the dotted subtitle underline from violet to gold.
Count exposures to visible Netflix subtitle cues and openings of their word or
full-expression lookups. Count each visible cue appearance once, including a
replay. Keep the two totals and the encountered vocabulary in the browser
profile, including words and expressions with no dictionary entry.
Record aggregate phrase quiz results and whether help was used. Keep quiz
activity separate from word grades. Use the same stable identifiers for
recognized vocabulary, expressions and supported verb forms in the player
and on the site.
In local and research builds, automatically save Japanese Netflix text tracks
in the extension's IndexedDB and retain manual cue export.
Capture the current episode ID, original Japanese track and timed cues with
source furigana when available. Keep one record per Netflix episode ID for
local retrieval. Capture works independently of English subtitles and Quiz,
without download permissions or prompts.
In the unpacked development build, offer a Ground truth switch in the fox menu
for episodes with reviewed cues. Default to live parser lookups and use them
when the current cue lacks a matching review. Keep mode labels and discrepancy
indicators out of the captions and lookup details. Keep sealed test labels out
of the extension and all reference data out of store builds.
The Chrome Web Store build must omit subtitle archiving and export, including
on the local audit URL. Keep in-memory captions, lookups, Quiz, Chat, mastery
and vocabulary activity available in both builds. Version Chrome releases in the extension manifest.

For Netflix lookups, cover as much meaningful Japanese as possible. Keep
compounds and constructions together when the combined expression is the useful
lookup, and retain separate targets for independently meaningful words. Offer
both views for supported compounds when the components and the phrase each
make sense in context. Underline the component lookups and place a separate
solid clickable line above the whole phrase. When reviewed component lookups
share characters, place their dotted underlines on separate rows under the
same text. Underline every spoken character in a reviewed lookup. Where only
a whole phrase covers a character, the underline opens that phrase. Give
nested or crossing whole phrases separate solid overlines. Keep the written
caption and readings intact. When a verb stem and ending have separate
lookups, identify the stem
and its dictionary verb, explain what the ending adds, and show how the two
combine in the upper lookup. Name the form in context, distinguishing a
negative request from “without doing” for ないで.
Accept verified spellings of the same dictionary entry at the same
boundaries when scoring.
Make independently meaningful particles clickable and explain their function
in context. Keep larger expressions selectable. Report standalone particle
coverage and exact word and expression F1 separately alongside overall F1.
Offer separate lookups for confidently recognized names and their attached honorifics,
while preserving ordinary words and expressions with the same endings. In verb
lookups, show the known class and conjugation beside the mastery ring. Show the
dictionary form with furigana and up to three dictionary meanings. In a
whole-word conjugation lookup, use one divider between the dictionary form
and its meaning above and the conjugated spelling and its meaning below.
Use the same Japanese type size in both sections and show furigana where
available. Color and underline the stem and ending separately with labels
when the split preserves the reading. Put the contextual meaning directly
under the conjugated form. Show plausible readings when the conjugation is
ambiguous. Improve
the parser against cue-by-cue reviewed references kept with the private capture
corpus. New and revised references span all spoken text. Use required labels
for essential lookups and optional labels for additional valid lookups.
Compare candidates on the accumulated corpus by exact span F1 using
source boundaries and dictionary lemma. When accuracy is comparable, prefer
speed, then simpler code.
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
On the frozen development and validation splits, record independently reviewed
lookup readings and senses against a pinned dictionary release. Preserve
matched reading and sense alternatives and allow explicit unknowns and custom
glosses. Keep the original subtitle text and span references. Score readings,
dictionary senses and accepted pairs separately from span F1 on the same
references for both builds. Report eligible and unreviewed spans by show.

## Hosted support

The website presents Yomiru for Chrome with one primary action. Show **Setup**
linking to the extension guide until the site detects the extension in this
profile. Then show **Practice** in the same button, even before the first episode.
Keep the cinematic landing page, violet action, responsive artwork, staged
Japanese and English captions, and keyboard and reduced-motion support.

The hosted Netflix tutor accepts requests from the authorized extension or local
test origin. Keep the existing browser-local study progress readable from the
Yomiru origin so Chrome can reuse scores saved before the transition.

## Website Practice

Offer a personalized Practice session and searchable vocabulary browser on
the site. Keep scores and stars from retired sample sessions accessible in
the dictionary. In **All words**, browse and search the full English
JMdict catalog. Apply category filters to both browsing and search, and
show JMdict verb classes when available. Classify saved and starred entries
by their dictionary identity and retain their personal activity and progress.
Practice works with a shared starter vocabulary before the first Netflix
session. Distinguish JMdict entries from Yomiru's curated additions. Promote
only standalone forms and expressions verified against development references.
Keep private dialogue, annotations and held-out material out of the shared
dictionary.

Prioritize due reviews, missed questions, starred words, lookups, challenging
quiz material and repeated encounters. Introduce related forms together and
mix them with other items during recall. Test meanings and Japanese words in
both directions, including understanding a conjugation and selecting a
requested form. Use dictionary choices without generating sentences or
requiring a tutoring service.

Show current mastery below the choices. Let the buttons show the answer and
animate the mastery meter up or down only when the score changes.

Keep personal activity, stars and progress in the browser profile. Grade roots
and supported variants such as conjugations independently. Group verified spellings of the
same dictionary entry and reading in one searchable row. Share its star,
activity, mastery and review schedule across spellings, including compatible
older Practice records. Keep unrelated homophones separate.
Watching, peeking, assisted answers and immediate retries cannot increase
mastery. Space reviews over time and reserve
100% for sustained independent success in both directions after long delays.
Preserve the existing progress bridge and let current scores fade between reviews.

## Retired services

The Stremio add-on, published subtitle library, subtitle assembly and publishing,
and catalogue maintenance are retired. Old catalogue and title-specific
Practice entry points return HTTP 410 after deployment.
