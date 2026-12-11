# Product intent

Help viewers learn Japanese while watching Netflix through the Yomiru Chrome
extension, with in-player subtitle readings, contextual lookups, quizzes, and
practice grounded in the dialogue they encounter.

## Netflix in-player learning

In the experimental in-player quiz, keep furigana above the kanji and center
smaller romaji directly below each word or particle with a known pronunciation.
Keep the subtitle card compact and preserve the existing clickable lookup spans.
Outline the selected span in lavender. Keep its readings in the subtitle and
put the contextual meaning in prominent text at the bottom of the lookup.
Place the quieter word type or verb class at the top beside a small mastery
ring. Give the dictionary verb form a separate wrapping line. Show **0%**
in the mastery ring when the extension has no score. For proper names, show
only the **Proper name** label in the lookup and keep the readings in the subtitle.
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
Cache the browser-local snapshot and reuse scores across repeated subtitle
words. Use saved scores only for identifiable vocabulary. As mastery rises, tint
the filled tooltip ring and the dotted subtitle underline from violet to gold.
Count exposures to visible Netflix subtitle cues and openings of their word or
full-expression lookups. Count each visible cue appearance once, including a
replay. Keep the two totals and the encountered vocabulary in the browser
profile, including words and expressions with no dictionary entry.
Automatically save Japanese Netflix text tracks in the extension's IndexedDB.
Capture the current episode ID, original Japanese track and timed cues with
source furigana when available. Keep one record per Netflix episode ID for
local retrieval. Capture works independently of English subtitles and Quiz,
without download permissions or prompts.

For Netflix lookups, cover as much meaningful Japanese as possible. Keep
compounds and constructions together when the combined expression is the useful
lookup, and retain separate targets for independently meaningful words. Offer
separate lookups for confidently recognized names and their attached honorifics,
while preserving ordinary words and expressions with the same endings. In verb
lookups, show the known class and conjugation beside the mastery ring. Show the
dictionary form with furigana and up to three dictionary meanings. Put the
meaning of the subtitle form below a divider when available. Improve
the parser against cue-by-cue reviewed references kept with the private capture
corpus. Compare candidates on the accumulated corpus by exact span F1 using
source boundaries and dictionary lemma. When accuracy is comparable, prefer
speed, then simpler code.
Give the fixer access only to development cues and labels. Keep validation cues,
labels and predictions private to the reviewer and evaluator. Compare the
baseline and the frozen candidate before sharing aggregate validation F1.

## Hosted support

The website presents Yomiru for Chrome and links to the extension setup guide.
Keep the cinematic landing page, violet action, responsive artwork, staged
Japanese and English captions, and keyboard and reduced-motion support.

The hosted Netflix tutor accepts requests from the authorized extension or local
test origin. Keep the existing browser-local study progress readable from the
Yomiru origin so Chrome can reuse scores saved before the transition.

Keep the website Practice and Review flows available with a bundled sample
session while extension-based Practice is developed. The sample uses original
dialogue and requires no hosted database, object store, or tutoring API.
Keep dictionary lookups in the extension and preserve the website vocabulary
browser for sample words and locally saved vocabulary. Keep existing mastery
and stars in the browser, including the bridge to the extension.

The Stremio add-on, published subtitle library, subtitle assembly and publishing,
and catalogue maintenance are retired. Old catalogue and title-specific
Practice entry points return HTTP 410 after deployment.
