# Hosted support

The landing page shows **Setup** until the Yomiru extension connects in this
browser profile. The same button then opens **Practice**, even with no Netflix
history. After installing or enabling the extension, reload the page.
The Netflix extension uses `/api/netflix-chat` for contextual tutoring. Browser-local
scores at the Yomiru origin can still be read by the extension's study-progress bridge.

## Practice

Choose **Practice** and then **Start practice** for up to ten questions.
Review the introduction cards, then choose answers by clicking or pressing
the corresponding number. The buttons highlight the correct answer. The
meter below them shows current mastery and moves up or down when the score
changes. Use **Show answer** to see a solution without earning credit.
Misses and reveals return for an unscored retry.

The starter set works without Netflix. With the extension installed in the
same profile, the site also uses local exposures, peeks and phrase quiz
results. **Browse dictionary** shows personal scores, due dates and stars.
Use **All words** to browse the full English JMdict catalog. Search by
spelling, reading, romaji or English with any category selected. **Verb**
shows dictionary forms and **Conjugation** shows Yomiru's practice forms.
**Sort by Verb type** groups classified verbs. The first dictionary visit
loads the catalog in the background.
Alternate spellings such as 青い and 蒼い appear together and share a
star, Netflix counts and a review schedule. Search by either spelling.
When Practice opens, the extension's local dictionary checks older saved
words by spelling, reading and meaning. A unique match carries the saved
progress forward. If both records have progress, the current dictionary
record keeps its schedule and mastery. Original records remain in the
browser. Uncertain matches stay separate.
Open a word to see its source, additional meanings and related verb forms
where available. For example, open 会う to compare 会った, 会いたい and 会える.
Use **Sort by** to order words by mastery or next review. In **Seen on
Netflix**, you can also sort by exposures or lookups.
Star a dictionary entry to include it in Practice. Ambiguous or unresolved
Netflix lookups can appear in **Seen on Netflix** without becoming graded cards.
The extension bridge is restricted to the Yomiru site. A loopback development
server normally shows **Setup**. The bridge tests cover the extension's ready
message and a matching activity response when the initial message was missed.

The scheduler selects due items first and alternates question direction
across attempts. Successful reviews normally advance through 1, 3, 7, 14,
30 and 60 day intervals. Memory strength determines the score between reviews.
Full credit requires at least four correct answers in the last five qualifying
checks, including both directions and a successful gap of at least 60 days.
A failed review lowers memory strength and shortens the next interval.
The website and extension use the same time-dependent calculation.

## Development

From `web/`, install the locked dependencies, start a loopback server, run the
tests, and build the site.

```sh
pnpm install --frozen-lockfile --ignore-scripts
npm run dev -- --port auto
pnpm test
pnpm run build
```

The website build downloads the pinned English JMdict release from
[jmdict-simplified](https://github.com/scriptin/jmdict-simplified/releases/tag/3.6.2%2B20261208010459)
and verifies its SHA-256. For offline builds, point `YOMIRU_JMDICT_ARCHIVE`
at a local copy of that exact archive. The generated catalog uses
[JMdict / EDRDG data under CC BY-SA 4.0](https://www.edrdg.org/edrdg/licence.html).

Use the [extension setup guide](../experiments/live-episode-quiz/README.md) to
point a local extension build at the development server.

The former Stremio manifest, catalogue and subtitle APIs, library, and
title-specific Practice routes return HTTP 410 once the retirement build is deployed. The
[hosted release skill](../.agents/skills/yomiru_build-release/SKILL.md) covers
Production delivery and verification.
