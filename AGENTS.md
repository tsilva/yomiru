# Yomiru

Yomiru provides Japanese learning subtitle tracks to Stremio. Read `SPECS.md`
before substantive work; use the shared `private-skills_specs-author` skill for
specification changes. Treat its future direction separately from implemented features.

- Keep source text, pronunciation readings and rendered display separate. Original
  Japanese preserves kanji and kana; reading modes must not overwrite the source.
- Keep episode/release identity, script and appearance in generated-track identity.
  Displaying two subtitle timelines does not establish audio synchronization.
- Preserve ASS styling, 4:3/16:9 geometry, escaping and overlap handling.
- Keep downloaded subtitles, generated tracks, provider credentials and personal
  configuration outside tracked source. Examples and tests use original synthetic text.
- Provider integrations must expose missing coverage and uncertain release matching;
  do not reconstruct Japanese dialogue from English translations.
- Keep dependencies locked through uv with the seven-day release cutoff.
- Verify changes with `uv run python -m unittest discover -s tests` and
  `uv run ruff check .`; update the relevant usage guide for behavior changes.

Automatic discovery uses anonymous public sources; do not add credential retrieval
or copy another add-on's private API key. Keep provider requests bounded and cached,
archive handling in memory, and missing coverage explicit. Verify title/season/episode
identity before accepting a candidate. Never label filename heuristics as verified sync.

The optional macOS launch agent belongs to Yomiru. Never replace an existing job
or occupy another service's port. Preserve unrelated pilot services.

Yomiru is a Stremio add-on, with no browser extension dependency. Offer explicit
source-specific merged tracks in Stremio's subtitle picker. Never silently switch
away from a chosen base source when its download fails. The add-on cannot wrap
another add-on's currently selected track or access the player's internal state.

## Local Chrome extension

Edit the Netflix extension source in `experiments/live-episode-quiz/`. After
changes, run `node experiments/live-episode-quiz/stage-netflix.mjs` in the
checkout used by Chrome. Keep Chrome pointed at the Git-ignored
`.local/chrome-extension/` bundle and reload the same extension entry after each
build. See the [local Chrome workflow](experiments/live-episode-quiz/README.md#yomiru-extension)
for dictionary inputs and worktree use.

Use [yomiru_research-parser](.agents/skills/yomiru_research-parser/SKILL.md) for
Netflix lookup parser research rounds that import captures, review reference
spans, and compare candidates on the accumulated private corpus.

## Neon compute

Minimize Neon compute usage whenever changing a database-backed path. Prefer
precomputing shared data at publication and serving it from a versioned cache
or object storage. Give shared caches an explicit freshness policy and keep
personalized requests out of them. Reuse shared data for browser-local work
such as mastery checks.

When Neon is needed, keep queries bounded, use indexes for hot lookups, and
avoid repeated scans, unnecessary round trips, and routine requests that wake
or keep compute active. Take practical improvements when they preserve
correctness and freshness. Verify cache behavior or query plans when changing
a hot path, and measure Neon active time or CU-hours before claiming savings.

## Hosted release versioning

Use [yomiru_build-release](.agents/skills/yomiru_build-release/SKILL.md) to build,
publish, and verify hosted app and staged library releases.

Compare `web/public/manifest.json` with the live Stremio manifest at
`https://yomiru.tsilva.eu/manifest.json`. Website-only releases keep the entire
manifest unchanged and are identified by the deployed commit and deployment ID.
Production delivery classifies the candidate against the exact live deployment
commit using the Stremio manifest, routing, and tracked runtime inputs. Bump the
add-on version for detected add-on changes, including mixed releases. The
version field alone never counts as an add-on change.
The classifier excludes only the reviewed website-only function and method
bodies in the shared browse and storage files. Keep its scope current when
moving code into or out of the Stremio request path.
Compare dependency changes using the resolved pnpm graph of packages imported
by the Stremio inputs, including their transitive and resolved peer dependencies.
Website-only dependency changes keep the add-on version.
Use a patch for fixes, a minor for features or pre-1.0 breaking changes, and a
major for breaking changes once stable. Choose the bump without separate approval.
Include an add-on bump in the release diff. Keep the manifest URL and add-on ID
stable. Retry the same commit and manifest version. Verify the exact live
deployment and public manifest after promotion.

For subtitle-only releases, use `vercel-library-production` to update the
library listing, subtitle assets, and associated vocabulary under a new library
revision. Keep the add-on version for these publications. Verify the live
library listing and Stremio subtitle discovery after activation.

An explicit owner request to push live includes pending app changes and the
validated library package in `.local/release/pending-library.json`, unless
the request narrows the scope. Dispatch GitHub Actions **Production delivery**
with the exact approved `main` SHA in `release_sha` only after an explicit
push-live request. Ordinary pushes sync configuration after CI. Use the approved
`vercel-library-production` Runbox profile for subtitle packages. If both are
pending, release and verify the app first, then publish and verify the library.
Follow the Yomiru exception to draft approval and the existing credential policy.

## Subtitle generation and audits

When the owner asks to add an episode or movie, first provide a numbered plan
for that release and name the skills that will be used. For a new Grand Blue
episode, show the plan in chat before starting episode work. Make it specific
to the requested episode and cover how you will confirm the source and timing,
prepare both subtitle variants and artwork, review Practice and Verb Trainer,
and stage, publish, and verify the release as authorized.

Use [yomiru_manage-episodes](.agents/skills/yomiru_manage-episodes/SKILL.md) for
episode and movie additions and maintenance. Generate exactly two tracks for
each title, Furigana + English and Romaji + English, from the same paired
translation and source timings. Use the approved Eva 01 appearance as the
reference and keep the original Japanese spelling for Furigana. Prepare
original artwork where needed.
For a bilingual episode release, use `web/scripts/release-episode.mjs` with the
approved corpus and library executors. Prepare and complete the
[episode release review](docs/subtitle-quality.md#episode-release-review)
before activation. Render the ASS from database cues and replay the full
reviewed English exercise before activation and from production afterward.

Generate new administrative subtitle tracks with `uv run --extra translation
yomiru translate`. The CLI defaults to AgentBridge `codex/gpt-6.2-sol` at `low`
reasoning and one worker. Use one chunk whenever it fits the safe token budget,
and let the CLI split larger outputs. Keep the full annotated Japanese script
ahead of the target IDs. See the [translation guide](docs/translation-trial.md)
and record explicit overrides for controlled experiments.

Use [yomiru_audit-subtitles](.agents/skills/yomiru_audit-subtitles/SKILL.md) for
requested generated-subtitle audits and semantic regression-case curation.
Keep generation, corrected revisions, evaluation references and publication separate.
