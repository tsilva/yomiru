# Yomiru extension

Edit the extension in this source directory and rebuild from the repository
root. The default local build writes to the Git-ignored `.local/chrome-extension/`
directory.

```sh
node experiments/live-episode-quiz/stage-netflix.mjs
```

Install the web project's locked dependencies first. On a fresh checkout, put
`span-index.json`, `ranker.json`, `ipadic/`, and `wasm/` from the prepared
dictionary assets in `.local/netflix-extension-assets/`. Run `build-glosses.py`
with the pinned JMdict archive and `.local/netflix-extension-assets/gloss` as
the output directory so the glossary includes the vocabulary identity index
and part-of-speech glosses. The full build also creates the contextual lookup
index in `gloss/senses/`. To add it to an existing glossary, run the builder
with the same arguments and append `--lookup-senses-only`. Use `--senses-only`
to update just `by-pos.json`. The stage command reuses these inputs and
replaces the Chrome bundle after validation.

The popup uses the cue's context and any source furigana for the exact written
headword to select a sense when the dictionary provides sufficient evidence.
It can show a corrected dictionary reading in the popup. The subtitle text
and clickable boundaries remain as parsed. The dictionary is loaded locally
in small sections as needed. Its sense IDs and usage notes come from
JMdict, maintained by the Electronic Dictionary Research and Development
Group under its [dictionary license](https://www.edrdg.org/edrdg/licence.html).

Load `.local/chrome-extension/` once using **Load unpacked** in `chrome://extensions`.
After rebuilding, click **Reload** on that same extension and refresh Netflix.
When using separate worktrees, integrate the desired changes into the checkout
Chrome is using and rebuild there. Each build includes the current source in
that checkout, including changes to multiple features.

Start a Netflix episode or movie with Japanese and English text subtitles.
Yomiru automatically selects Japanese audio and Japanese subtitles as Netflix
makes them available for each title. The Yomiru overlay starts when both text tracks are
available and follows the current title when you move to the next episode.
The Japanese subtitle card sits close above Netflix's scrubber, with quiz
answers above the card. The text scales with the player width. Captions without
furigana skip the empty reading row. Click a word or a solid phrase line to
pause and see its meaning. The lookup stays clear of the whole caption when
space permits. Scroll inside a long lookup for more details. Press Escape to
close it and return focus to the selected word or phrase.
Hovering over or dragging the timeline temporarily hides
the caption, word lookup and quiz answers so you can see the preview thumbnails.
Clicking the caption card's background or padding leaves
playback alone. Click the white fox beside **Audio & Subtitles** in Netflix's bottom playback controls
to open the **Quiz** switch above it. The fox appears and fades with the
playback controls. **Quiz** starts off, and the episode plays with Japanese subtitles
and word lookups. English translations are used for quiz answers. Turn **Quiz**
on to answer a question as each eligible phrase ends. Playback resumes after answer
feedback. Choose an answer with the mouse or keys **1** through **4**. Feedback
identifies the correct choice in text and color. Opening a lookup keeps the
answers in place and shows the lookup above them when there is room.
Use **Replay phrase** beside the Japanese subtitle to hear the current
phrase again, or turn **Quiz** off to dismiss the question and continue
watching. The switch setting carries over as you move between episodes in the
same tab.

Choose **Chat** in the fox menu while watching or taking a quiz.
Start a conversation with a question about the current line, its grammar or
its vocabulary. Each suggestion fills the message field for you to edit.
Nothing is sent until you submit the message.
Chat fills a column beside the player on wide windows and sits below the player
on narrow windows. The whole picture fits in the remaining space. Send with the
paper-plane button in the message field or press Enter. Use Shift+Enter for a
new line. Opening chat pauses Netflix. Use the player controls to resume. Typing
in chat leaves the player shortcuts alone and keeps focus when the controls hide.
Your avatar and the playback timestamp appear beside each message you send. While Yomiru is
thinking, the fox appears beside three dots in the conversation. Yomiru can retrieve nearby
subtitle lines, including the last line when you ask during a gap, or look up
another time range when your question needs it. Subtitle files stay in the
extension. Only the requested excerpts are sent to the Yomiru chat API.
Closing the drawer keeps the current conversation. Reloading Netflix or moving
to another title starts a fresh chat. The tutor sees the complete conversation
shown in the drawer, up to 24 exchanges or the request size limit. Replies show
Markdown formatting as they arrive. A clear question about the current line
includes its short excerpt on the first request.

The staged extension uses the hosted Yomiru chat API by default. The hosted
chat model must support function calls. To develop
against the local API, run `cd web && npm run dev -- --port auto`, then stage
with `node experiments/live-episode-quiz/stage-netflix.mjs --chat-origin http://127.0.0.1:PORT`
from the repo root, using the printed port. Reload the same extension entry
and refresh the player. Local chat uses the existing AgentBridge development
route. Stage again without `--chat-origin` to restore the hosted endpoint.

Yomiru pairs and quizzes on the captions in memory. The Chrome extension service
worker uses Lindera/IPADIC for furigana and JMdict for word hints. Japanese
captions and word peeks work when the subtitle pairing produces too few
eligible quiz lines. The open lookup outlines its full subtitle span in lavender,
including the readings. Verb lookups show the known class and conjugation,
then the word with furigana and a smaller color-matched change. For example,
目指そう shows す → そ + う and “let’s aim for.” A long change can wrap below
the word. Selecting just the stem or ending highlights that part in the
combined form. The stem lookup also shows the dictionary verb.
For some する verbs the dictionary lists only noun meanings. Yomiru uses a
small set of matching English verbs to explain the conjugation. For example,
運動した can show “exercised.”
The ending てみた shows “tried doing this” and てみよう shows “let’s try doing this.”
Forms such as 食べられる explain the possible readings.
For kana-only ichidan いる, the hint defaults to the presence sense (居る).
For example, いない shows “isn’t here / there.” A kanji spelling such as 射る
keeps its own dictionary meaning.

Lookups open with one meaning. When the local rules cannot resolve a sense,
the first suitable dictionary translation is the default. Click the translation
row with a chevron to show or hide more meanings. Each gray bullet groups
translations of one sense when available. Alternatives follow the conjugation
where supported. Opening another lookup collapses the list.
Particle and grammar notes explain how the expression is used. **Word parts**
lists individual meanings when the whole compound has no definition. **Dictionary
reading** identifies a reading that differs from the original analysis.
Hover over the mastery ring to distinguish an unscored item from a recorded 0%.
If the dictionary request fails, close and reopen the lookup to retry.

Open `https://yomiru.tsilva.eu` in the same browser profile to load previously
saved mastery. The extension reads the website's progress in one local batch
when the page opens or you leave it for the player. It keeps the latest
snapshot between sessions. With a saved memory half-life and review timestamp,
the extension recalculates mastery locally when a subtitle or lookup appears
and when you return to the Netflix tab. Older snapshots keep their last score
until you reopen the site with the updated extension. The lookup
ring and dotted word underlines turn gold as each score rises. Vocabulary without
a saved score or a supported dictionary match shows **0%** with the default dots.
Proper names always use the default dots.
All progress stays in this browser profile.

Open **Practice** on the site to study vocabulary from playback. The
extension aggregates phrase quiz successes and misses, including separate
counts when a lookup or Chat was opened during the question. These counters
help select practice items and never grade the individual words. The activity
store needs no sentence text or title history. The separate developer-only
subtitle capture is described below.

The shared JMdict starter entries live in `web/src/study-dictionary.mjs`.
Add reviewed standalone forms and expressions to `web/lib/study-forms.mjs`
with stable IDs and independently written glosses. Curated conjugations
have their own mastery. Other identified verb forms use the root score.
After staging, a checkout with the private development lookup revision can
run `node experiments/live-episode-quiz/check-study-dictionary.mjs` to check
the headword IDs, reviewed forms and live parser mappings offline.
The check also replays development exposures through the activity store's
merge logic and the personal dictionary filter. Compare admitted cards and
reading and sense agreement on the same frozen revision. The denominator
counts admitted occurrences with a reviewed pair at matching boundaries.
It excludes unreviewed and unmatched spans. No browser data is changed.

With a version 2 ranker, peeks can also cover compounds, names, quantities,
and contractions that span multiple tokenizer units. For a compound without a
dictionary entry, the hint can show meanings for its individual components.
Version 3 also considers attached verb chains, verbal nouns with a light verb,
numbered labels, and expressive kana spellings with a common dictionary form.
Version 4 compares compatible word boundaries across the caption. It protects
selected expressions and inflected verbs while resolving competing matches.
Once the parser recognizes a model code such as XZ482 in XZ482型, it keeps
the digits with the letters and offers a separate lookup for the suffix 型.
In 晴れでございます, the noun 晴れ stays separate. The line above でございます
opens the polite expression, and ございます keeps its own underline.
Attached forms such as 触らないで and 連絡させていた can keep a single lookup
for the entire phrase.

When a verb ending has its own underline, click the stem to see its dictionary
verb, the ending to learn what it adds, or the line above both to see how they
combine. In 食べないで！ the upper lookup shows 食べないで with る → ないで,
a negative request (“don’t eat”). In 食べないで出かけた, the same ending
links the actions (“went out without eating”). The parser uses the local cue
to infer the meaning, so a sentence split across cues can be ambiguous.

For example, 塗ってみる
offers the whole phrase above the text, with separate underlines for 塗っ
(塗る, to paint) and てみる (try doing). The small っ still doubles the
consonant in the combined romaji. The parser distinguishes a bound auxiliary
from an independent verb and recognizes contracted endings such as ちゃう
and sentence-final なきゃ. Explanatory endings such as んです can open
the grammar lookup for のだ.

When a compound has useful component lookups, click the solid line above the
phrase for the whole expression or an underlined word for its own meaning.
Both use the same subtitle text and readings.
Standalone particles have their own underlines. Click one for a hint about
its role in the sentence. Complete constructions such as てもいい keep their
lookup, and a standalone も means “also”, “too” or “even”.
For もよし or も良し, the line above the two words opens the combined
meaning “... is fine too”.
In a sentence ending such as 休日だよね, the upper line gives the sense of
だよね (“...right?”). Underneath, だ makes the statement, よ draws attention
to it and ね invites agreement. The same pattern works with polite です.
The past-tense だ in 運んだよね stays with the verb.

The lookup labels っていう and という as grammar expressions. A noun before
the expression suggests “called” or “known as”. After a complete clause,
the expression can introduce what someone said. Longer expressions such
as っていうか keep their own meaning.

Common adverbial expressions and standalone numbers with modifiers such as
第, 約, and 計 can also stay together. The parser uses the tokenizer's
bound-verb tag to recognize more auxiliaries following a te-form.
For kana nouns after a determiner, the parser can recover a boundary when the
original token absorbs the first character of an independently verified する
form. Version 4 also groups compact, dictionary-backed adjectival nouns with
attributive の before the noun they modify.
Standalone reactions such as えっ？ and おい！ and replies such as うん and
ううん can open a vocabulary peek. Short effort sounds and fragments of
sentence endings can remain visible without one. The parser groups
explanatory endings such as んだから as a single grammar span, with a
normalized lookup form and a contextual hint. It also recovers the dictionary
form of inflected adjectives such as 強く and keeps the original subtitle
spelling and reading. Lookup can recover a dictionary form for a verb such as
泳げる when a matching base is supported, and for a pronoun written in katakana
such as ボク. Where a pronoun can refer to either a person or a thing, its hint
covers both uses.

Colloquial lookups preserve the subtitle spelling while recovering dictionary
forms, such as する for すん in 何をすんの. The parser can keep the verb ending
together before quotative って in instructions such as 閉めてって指示された.
It also offers standalone nouns in ordinary topic phrases such as 今日は雨.

An unmarked place name or directional pronoun can help the tokenizer resolve
an ambiguous verb reading. In 京都行った, the place favors 行く, while
実験を行った still uses 行う. The cue keeps its original spelling.

Names and attached honorifics can have separate lookups. The tokenizer's
name-suffix tag identifies forms such as さん, ちゃん, 君, 様, 殿, and 氏 and
provides their readings. An unfamiliar katakana word can also be recognized as
a likely name in this setting. Ordinary expressions such as 赤ちゃん and
お客さん keep their own lookups.

For a likely personal name followed by たち, the upper line covers the
person and their group. The name and the group suffix also open separately.
When the speaker uses their own name, the group can mean “we” or “us”.
The parser uses name tags, kana patterns and dictionary entries to decide
when to split. An explicit introduction such as 名前は「むにょ」っていう
can also identify an unfamiliar name. Quotation marks alone are insufficient.

The extension reads supported WebVTT or TTML text profiles offered to the
current watch session. If Yomiru cannot load Japanese text, click the sad fox
at the bottom of the player to see the message. You can also select a listed
track in **Audio & Subtitles**.
Yomiru retries as the tracks become available. Supported tracks depend on
the title and the captions Netflix makes available to that player session.

### Check popup meanings locally

Run `node experiments/live-episode-quiz/meaning-audit.mjs .local/chrome-extension`
from the repository root. Supply another staged bundle path to compare versions.
The command reads only local dictionary assets and prints JSON with overall,
per-group and individual results. Each synthetic case in `meaning-cases.json`
identifies a unique substring. It must open at that exact range on either line.
The check scores the first gloss, the contextual conjugation for a verb when
available, or the proper-name label for a name. Missing clicks count as misses.
The cases deliberately stress ambiguous lookups. Report this result separately
from corpus span F1 and avoid extrapolating it to all dialogue.

The reader can use a unique kanji reading and part of speech to select a
dictionary entry. Different senses with the same pronunciation and part of
speech can still be ambiguous. A spoken stretch can change the lookup form
while keeping the written characters. Dictionary expressions can keep a
single upper lookup over separate clickable words.

Name hints come from speaker labels, introductions and recurring honorifics in
the current Japanese track. They expire with that track. The frozen benchmark
reconstructs hints from the cues available within each single-episode group.
When episode boundaries are unavailable, including in the historical holdout,
it disables these hints to avoid mixing characters from different episodes.

### Use reviewed lookups

In the default unpacked build, open the fox menu and switch **Ground truth**
on or off, including while paused. The switch is available for episodes with
reviewed cues. With the switch on, a matching cue uses the reviewed lookups.
Other cues use the live parser.
Component lookups share a dotted underline row where they cover different
characters. Lookups that share characters use separate rows. Whole phrases
have a solid line above their components, with separate lines when phrases
overlap. Hover over a solid line to highlight the whole phrase before opening
it. Selecting a phrase outlines its full span, including when a dotted
underline opens the phrase. The Japanese
text and timing stay fixed. The review supplies lookup boundaries and
dictionary forms and can supply a gloss for a specific construction. With an
active [lookup benchmark](../../docs/lookup-benchmark.md), the local build
also uses compatible development readings and senses. Live analysis fills
gaps. When a review splits
one pronunciation unit, each part keeps its romaji if the separate readings
combine to match the live pronunciation.
Vocabulary activity is paused while the switch is on.

To enable a reviewed development episode, put its complete span-audit review
in the Git-ignored directory
`.local/parser-research/development-references/netflix-WATCHID-review.json`
and rebuild. Use the existing capture and the current frozen benchmark.
Staging checks the development show assignment and capture digest, then takes
only reviewed development cues. Playback matches episode ID, timing and exact
text. Research stages and Web Store packages omit the reviewed data and
switch.

Run `node experiments/live-episode-quiz/stage-reference.mjs --audit` from the
repository root to inspect development coverage and missing matches by cue ID
and character offsets. Counts are coverage, not accuracy. The report retains
gaps in the frozen references even after a local correction. Staging rejects
a mismatched lookup revision, development checksum or dictionary release.
Without a lookup pin, span reviews and local corrections still work.

For a cue-specific correction, put a sibling `netflix-WATCHID-context.json`
beside the private review. Use its `sourceDigest` and a `targets` array.
Each target identifies a reviewed development span by one-based `cue`,
zero-based UTF-16 `start` and exclusive `end`, exact `text` and `lemma`.
For example, a single synthetic target could be

```json
{
  "cue": 1, "start": 0, "end": 4, "text": "届かない", "lemma": "届く",
  "dictionaryReading": "とどく", "surfaceReading": "とどかない",
  "type": "Godan verb", "form": "Plain negative", "meaning": "will not arrive"
}
```

Provide only the fields being corrected. Readings use kana. Include a
contextual meaning when specifying the type or form. Stale, duplicate and
unmatched targets fail staging. Never edit a frozen partition to fix a card.

### Chrome Web Store build

Use the same locked web dependencies and prepared dictionary inputs as the
local build. Run from the repository root with Node 24.2+ and Python 3.11+.

```sh
node experiments/live-episode-quiz/stage-netflix.mjs --store
```

This builds a fresh `.local/chrome-web-store/yomiru-VERSION.zip`, verifies it,
and prints its SHA-256. The ZIP has a root manifest and uses hosted chat.
It omits the archive worker, automatic capture, export button and audit URL
handler. Captions and quizzes still use in-memory tracks. Chat can send
requested excerpts, and the extension still saves vocabulary activity and
mastery locally. Disclose these behaviors when preparing the store listing.
The store command leaves the installed directory untouched and cannot be
combined with `--research-stage` or `--chat-origin`.

Use `$yomiru_build-chrome-release` to prepare a new version and check the ZIP.
For a manual bump, run `node experiments/live-episode-quiz/chrome-version.mjs CURRENT_VERSION BUMP`
with the current `netflix-manifest.json` version and `patch`, `minor` or `major`.
The helper changes that manifest only and rejects a stale current version.
Repeat the store build without another bump to retry. Local and store builds
share this version. Neither command publishes the ZIP.

### Audit Netflix subtitle spans locally

The unpacked local and research builds store supported Japanese tracks in extension-owned
IndexedDB as they become available. Capture works with Quiz off and without
English subtitles. Each Netflix watch ID has one record in the `episodes`
store of `yomiru-netflix-captures`. Rewatching the same episode reuses that
record. Captures contain the Netflix watch ID, original Japanese text track
and parsed timed cues. Furigana is kept in `ruby` ranges with UTF-16 offsets
into the written cue.

The [parser benchmark skill](../../.agents/skills/yomiru_benchmark-parser/SKILL.md)
imports new records from this checkout's unpacked extension in Chrome's chosen
macOS profile. It keeps source captures, reviewed references and results in
`.local/parser-research/`. On macOS, the importer needs Snappy headers and
libraries for its locked dependencies. With Homebrew Snappy installed, run
from the repository root.

```sh
CPPFLAGS="-I$(brew --prefix snappy)/include" LDFLAGS="-L$(brew --prefix snappy)/lib" \
  uv run --locked --script experiments/live-episode-quiz/import-netflix-captures.py
node experiments/live-episode-quiz/span-audit.mjs prepare-corpus \
  .local/parser-research/captures .local/parser-research/reviews
node experiments/live-episode-quiz/stage-netflix.mjs --research-stage baseline
node experiments/live-episode-quiz/span-audit.mjs corpus \
  .local/parser-research/captures .local/parser-research/reviews \
  .local/parser-research/stages/baseline .local/parser-research/baseline.json
```

Pass `--profile "Profile 1"` to the importer if that directory identifies the
profile used by Yomiru. Reviewers follow the
[span elicitation rubric](../../.agents/skills/yomiru_benchmark-parser/references/span-elicitation.md)
and cover all spoken text with required or optional labels. Before building a
revision, run `node experiments/live-episode-quiz/span-audit.mjs check-coverage CAPTURE_JSON REVIEW_JSON`
for each new or revised episode review. Research stages use their own names so they can be
compared without replacing the installed extension. The report lists
predictions for all cues and scores reviewed cues by exact boundaries and
lemma. It includes precision, recall and F1 for the whole corpus and each title,
plus parser timing and reference digests. Keep that report with the reviewer
and evaluator because it includes held-out examples. For a parser change,
follow the [parser research skill](../../.agents/skills/yomiru_research-parser/SKILL.md).
Tag reviewed standalone particles with `"category": "particle"` independently
of priority. `particles.coverage` counts exact matches across required and optional
particle labels. `nonParticle.f1` measures words and expressions with those targets
and standalone particle extras excluded. Compare both builds on the same labels.
The pooled `f1` retains the full exact-span score. Untagged legacy reviews only
provide the pooled score.
It starts with the benchmark skill and uses the frozen show-disjoint revision.
A three-way revision reserves separate validation and sealed test shows.
Run `parser-research.mjs baseline ROUND` for the validation baseline. Use
`parser-research.mjs baseline ROUND test` to establish the initial sealed test
baseline and `parser-research.mjs test ROUND` for an explicit checkpoint after
candidate validation. The time-block report above remains available for historical
comparisons. The macOS fixer (Codex by default, or Claude with
`fix ROUND claude`) can access only its development
workspace and the local tooling it needs. The validation command checks the
frozen build and labels, then reports pooled and per-show F1 and the equal-weight
mean across validation shows. When a historical time-block holdout is pinned in
the private show catalog, its cues stay outside development and its F1 is
reported separately.

For reading and sense accuracy, follow the [lookup benchmark guide](../../docs/lookup-benchmark.md).
Use blind dictionary reviews against the same frozen show assignments and pin
one lookup revision for the baseline and candidate. Report its coverage and
popup scores alongside exact span F1.

To retrieve a capture locally, use the same Chrome profile and open Yomiru's
**service worker** inspector in `chrome://extensions` with Developer mode
enabled. In the Console, read the record by the numeric ID from
`netflix.com/watch/<id>`, passed as a string.

```js
const capture = await new Promise((resolve, reject) => {
  const open = indexedDB.open("yomiru-netflix-captures");
  open.onupgradeneeded = () => open.transaction.abort();
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const db = open.result;
    const read = db.transaction("episodes").objectStore("episodes").get("<id>");
    read.onsuccess = () => resolve(read.result);
    read.onerror = () => reject(read.error);
    db.close();
  };
});
```

For an explicit file export, open the Netflix title with `yomiru-span-audit=1`
and choose **Export Japanese cues**. Keep the captures in private storage and
outside tracked source.

```sh
node experiments/live-episode-quiz/span-audit.mjs prepare \
  /private/path/episode-cues.json /private/path/span-review.json
node experiments/live-episode-quiz/span-audit.mjs score \
  /private/path/episode-cues.json /private/path/span-review.json \
  /path/to/netflix-quiz /private/path/development-score.json development
node experiments/live-episode-quiz/span-audit.mjs tune \
  /private/path/episode-cues.json /private/path/span-review.json \
  /path/to/netflix-quiz /private/path/candidate-ranker.json
```

For each cue, record the source text boundaries and dictionary form of each
accepted peek. Use half-open UTF-16 offsets and save spans with `start`,
`end`, `text`, `lemma`, and `priority` set to `required` or `optional`.
Record the reading, contextual gloss, and any uncertainty during review. Set
the cue status to `reviewed` after adjudication, including for cues with no
eligible spans. Use `uncertain` when the evidence is insufficient. The score
reports coverage and exact boundary and lemma errors for the selected split.
The tuner uses reviewed development cues and writes feature weights. Copy
those weights into a separate staged build to measure the candidate.
Use validation scenes only after fixing the development candidate. Keep cue
labels and episode identity outside the parser and ranker inputs.
