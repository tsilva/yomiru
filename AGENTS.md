# Yomiru

Yomiru develops Japanese learning tools for Netflix through its Chrome extension.
Read `SPECS.md` before substantive work. Use the shared
`private-skills_specs-author` skill for specification changes.

- Keep source text, pronunciation readings, and rendered display separate.
  Preserve the original Japanese spelling and cue timings.
- Keep captured dialogue, private dictionary inputs, generated bundles, provider
  credentials, and personal configuration outside tracked source. Tests use
  original synthetic text.
- Keep dependencies locked and preserve the 24-hour release cutoff.
- Run the applicable checks in the [development guide](docs/development.md).

## Chrome extension

Edit the Netflix extension source in `experiments/live-episode-quiz/`. After
changes, run `node experiments/live-episode-quiz/stage-netflix.mjs` in the
checkout used by Chrome. Keep Chrome pointed at the Git-ignored
`.local/chrome-extension/` bundle and reload the same extension entry after each
build. See the [local Chrome workflow](experiments/live-episode-quiz/README.md)
for dictionary inputs and worktree use.

Use [yomiru_build-chrome-release](.agents/skills/yomiru_build-chrome-release/SKILL.md)
for a Chrome Web Store release. Build with `stage-netflix.mjs --store` from
the extension source directory. Keep capture and cue export in local and research
builds only. Version the Netflix extension in `netflix-manifest.json`. Chrome Web
Store publication requires an explicit request.

Use [yomiru_benchmark-parser](.agents/skills/yomiru_benchmark-parser/SKILL.md) to
review Netflix captures and build or score a show-disjoint benchmark. Start
[yomiru_research-parser](.agents/skills/yomiru_research-parser/SKILL.md) rounds
with that benchmark and compare both parsers on the same frozen span and lookup
revisions. Follow the [lookup benchmark guide](docs/lookup-benchmark.md) for
independent reading and sense review. Keep validation references outside the
fixer workspace and leave the sealed test for an explicit checkpoint.

## Hosted support

Keep the Chrome setup page, Netflix tutor, and browser-local study progress
compatible with released extension builds. Legacy subtitle routes report
retirement with HTTP 410.

Use [yomiru_build-release](.agents/skills/yomiru_build-release/SKILL.md) for
explicitly requested hosted releases. GitHub Actions builds and promotes the
prebuilt deployment for the exact approved `main` SHA. Ordinary pushes run CI
and sync Production configuration.

## Private development log

<!-- private-devlogs:enabled -->
During authorized work on the in-player tutor, subtitle parsing and evaluation,
silently record meaningful decisions, setbacks and verified outcomes as they happen.
Follow the sibling checkout's `../private-devlogs/AGENTS.md` from this Git root.
Skip read-only and routine work. If the private checkout is absent, skip capture.
Keep logs out of this project's Git history.
