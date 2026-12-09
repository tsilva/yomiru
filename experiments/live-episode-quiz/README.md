# Doraemon in-player quiz prototype

The local preview plays Japanese and English captions in **Watch**. In quiz
mode, the player pauses after three eligible Japanese phrases. Press **Quiz**
to rewind and hear the first phrase. The question appears when the phrase
finishes. The replay icon plays the current phrase again before you answer.
Green marks the correct answer and red marks an incorrect selection. After two
seconds, the quiz plays the next phrase or resumes the episode from the saved
point after the last answer. The last batch can have fewer than three phrases.
The subtitles stay above the scrubber. Kana readings sit above their kanji.
Smaller romaji sits
directly under each word or particle with a known pronunciation. The compact
answer grid appears above the Japanese subtitle, with replay beside the line.
The Japanese subtitle stays anchored as the question opens and closes. Click
an underlined word or expression to see its meaning. The lookup places the
word type or verb class above the meaning, with a separate section for the
verb's dictionary form and meanings. Proper-name lookups show only the
**Proper name** label. For other lookups, the mastery ring shows **0%**
when no score is available. The extension currently keeps website Practice
history separate. Click the word again or click outside to close the lookup.
The quiz includes short dialogue and prefers answer choices of the
same sentence type. It can use other nearby lines when three choices of the
same type are unavailable.

The same player code runs in the local preview and in the experimental Stremio
Web companion. The subtitle-only preview has a playback clock, the episode
artwork, and an **Open episode video** control for a compatible local video file.
The Stremio variant starts automatically on the Doraemon (2005) episode 1 video
route. These sources use the EX-CS1 cut's
timings. Use a matching release for media playback.

## Stage a local copy

Keep the staged directory and its episode inputs outside tracked source.
Install the web project's locked dependencies to reuse its English inflector.
The prototype uses the upstream Lindera WASM and IPADIC packages at matching
versions, a shared JMdict span index, and the episode's original Japanese and
paired English SRTs. The quiz choices and cue pairings are created at session
startup. The worker analyzes full Japanese cues as the viewer approaches them.

```sh
node experiments/live-episode-quiz/stage.mjs \
  /path/to/preview /path/to/lindera-ipadic /path/to/lindera-wasm \
  /path/to/span-index.json /path/to/ja.srt /path/to/en.srt /path/to/artwork.webp

node /path/to/preview/quiz/calibrate.mjs \
  /path/to/development-source.json /path/to/development-review.json \
  /path/to/preview/assets/ranker.json

uv run --frozen python experiments/live-episode-quiz/build-glosses.py \
  /path/to/jmdict-eng.json.tgz /path/to/preview/assets/gloss

cd /path/to/preview
npm run dev -- --port auto
```

The stage directory also contains an unpacked extension manifest for the
prototype. Test the browser extension as an optional companion. The local
bridge keeps dictionary work in a worker and scopes this prototype to the one
episode. The independent experimental quiz uses heuristically sampled choices.

[Lindera](https://github.com/lindera/lindera) ·
[JMdict and EDRDG license](https://www.edrdg.org/edrdg/licence.html)

## Yomiru extension

Edit the extension in this source directory and rebuild from the repository
root. The build always writes to the Git-ignored `.local/chrome-extension/`
directory.

```sh
node experiments/live-episode-quiz/stage-netflix.mjs
```

Install the web project's locked dependencies first. On a fresh checkout, put
`span-index.json`, `ranker.json`, `ipadic/`, and `wasm/` from the prepared
dictionary assets in `.local/netflix-extension-assets/`. Run `build-glosses.py`
with the pinned JMdict archive and `.local/netflix-extension-assets/gloss` as
the output directory so the glossary includes the vocabulary identity index.
The build reuses these inputs and replaces the Chrome bundle after validation.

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
answers above the card. Clicking the caption card's background or padding leaves
playback alone. Click the white fox beside **Audio & Subtitles** in Netflix's bottom playback controls
to open the **Quiz** switch above it. The fox appears and fades with the
playback controls. **Quiz** starts off, and the episode plays with Japanese subtitles
and word lookups. English translations are used for quiz answers. Turn **Quiz**
on to answer a question as each eligible phrase ends. Playback resumes after answer
feedback. Use **Replay phrase** beside the Japanese subtitle to hear the current
phrase again, or turn **Quiz** off to dismiss the question and continue
watching. The switch setting carries over as you move between episodes in the
same tab.

Choose **Chat** in the fox menu while watching or taking a quiz.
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
including the readings. Verb lookups show the known class and conjugation, the
dictionary form with furigana where available, and up to three dictionary
meanings. When the dictionary can supply a gloss for the conjugated form, it
appears below the divider under **In this line**.
For kana-only ichidan いる, the hint defaults to the presence sense (居る).
For example, いない shows “isn’t here / there.” A kanji spelling such as 射る
keeps its own dictionary meaning.

Open `https://yomiru.tsilva.eu` in the same browser profile to load previously
saved mastery. The extension reads the website's progress in one local batch
when the page opens or you leave it for the player. It keeps the latest
snapshot between sessions and reuses it across cues and episodes. The lookup
ring and dotted word underlines turn gold as each score rises. Vocabulary without
a saved score or a supported dictionary match shows **0%** with the default dots.
Proper names always use the default dots.
All progress stays in this browser profile.

With a version 2 ranker, peeks can also cover compounds, names, quantities,
and contractions that span multiple tokenizer units. For a compound without a
dictionary entry, the hint can show meanings for its individual components.
Version 3 also considers attached verb chains, verbal nouns with a light verb,
numbered labels, and expressive kana spellings with a common dictionary form.
Version 4 recognizes more multiword grammar expressions and weighs evidence for
keeping adjacent dictionary words separate. It keeps attached verb forms such
as 触らないで and light-verb inflections such as 連絡させていた in one lookup.
Common adverbial expressions and standalone numbers with modifiers such as
第, 約, and 計 can also stay together. The parser uses the tokenizer's
bound-verb tag to recognize more auxiliaries following a te-form.
For kana nouns after a determiner, the parser can recover a boundary when the
original token absorbs the first character of an independently verified する
form. Version 4 also groups compact, dictionary-backed adjectival nouns with
attributive の before the noun they modify.
Short reaction sounds and fragments of sentence endings can remain visible in
the subtitles without opening a vocabulary peek. Affirmative and negative
replies such as うん and ううん can still be clicked. The parser groups
explanatory endings such as んだから as a single grammar span, with a
normalized lookup form and a contextual hint. It also recovers the dictionary
form of inflected adjectives such as 強く and keeps the original subtitle
spelling and reading. Lookup can recover a dictionary form for a verb such as
泳げる when a matching base is supported, and for a pronoun written in katakana
such as ボク. Where a pronoun can refer to either a person or a thing, its hint
covers both uses.

An unmarked place name or directional pronoun can help the tokenizer resolve
an ambiguous verb reading. In 京都行った, the place favors 行く, while
実験を行った still uses 行う. The cue keeps its original spelling.

Names and attached honorifics can have separate lookups. The tokenizer's
name-suffix tag identifies forms such as さん, ちゃん, 君, 様, 殿, and 氏 and
provides their readings. An unfamiliar katakana word can also be recognized as
a likely name in this setting. Ordinary expressions such as 赤ちゃん and
お客さん keep their own lookups.

The extension reads supported WebVTT or TTML text profiles offered to the
current watch session. If Yomiru cannot load Japanese text, click the sad fox
at the bottom of the player to see the message. You can also select a listed
track in **Audio & Subtitles**.
Yomiru retries as the tracks become available. Supported tracks depend on
the title and the captions Netflix makes available to that player session.

### Audit Netflix subtitle spans locally

Yomiru silently stores supported Japanese tracks in its extension-owned
IndexedDB as they become available. Capture works with Quiz off and without
English subtitles. Each Netflix watch ID has one record in the `episodes`
store of `yomiru-netflix-captures`. Rewatching the same episode reuses that
record. Captures contain the Netflix watch ID, original Japanese text track
and parsed timed cues. Furigana is kept in `ruby` ranges with UTF-16 offsets
into the written cue.

The [parser research skill](../../.agents/skills/yomiru_research-parser/SKILL.md)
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
profile used by Yomiru. Research stages use their own names so they can be
compared without replacing the installed extension. The report lists
predictions for all cues and scores reviewed cues by exact boundaries and
lemma. It includes precision, recall and F1 for the whole corpus and each title,
plus parser timing and reference digests. Keep that report with the reviewer
and evaluator because it includes held-out examples. For a parser change,
follow the skill's `parser-research.mjs prepare`, `fix`, `freeze`, and
`validate` workflow. The macOS Codex fixer can access only its development
workspace and the local tooling it needs. The validation command checks the
frozen build and labels, then prints just the two aggregate F1 scores.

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
