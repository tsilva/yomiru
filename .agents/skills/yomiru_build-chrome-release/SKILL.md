---
name: yomiru_build-chrome-release
description: Build and verify Yomiru's Netflix extension ZIP for the Chrome Web Store. Select and bump the Chrome manifest version for a new release, or rebuild the same candidate without another bump. Use for Chrome extension releases, independently of hosted and Stremio releases.
---

# Build a Chrome release

Read [AGENTS.md](../../../AGENTS.md), the [extension build guide](../../../experiments/live-episode-quiz/README.md#chrome-web-store-build)
and `$private-skills_release-workflow`. Work from the Yomiru repository root.
Use the hosted release skill for the website and tutor.

## Choose the version

- For inspection, report the version and available evidence without changes.
  For a test build or retry, reuse the current version. A bare invocation
  prepares a new local release candidate, including the bump.
- Inspect the branch, upstream, worktree and extension changes since the
  previous Chrome release or version change. Local candidates can include
  uncommitted changes. Identify them in the handoff. Check for an already
  prepared bump before editing. A ZIP alone does not establish publication.
- Honor an explicit bump choice. Otherwise choose patch for fixes, minor for
  new features and pre-1.0 breaking changes, major for breaking changes at
  1.0 or later. For a new candidate run
  `node experiments/live-episode-quiz/chrome-version.mjs CURRENT_VERSION BUMP`
  with the exact current version and selected level. Review the diff in
  `experiments/live-episode-quiz/netflix-manifest.json`. This is the only
  version source. If a gate fails, retain the prepared version for the retry.

## Build and verify

1. Confirm the locked web dependencies and prepared dictionary inputs in the
   guide. Run `node --test experiments/live-episode-quiz/*.test.mjs`,
   `uv run python -m unittest discover -s tests` and `uv run ruff check .`.
2. Run `node experiments/live-episode-quiz/stage-netflix.mjs --store`.
   Use only the ZIP from this successful run. Never package the installed
   directory, a research stage or a loopback chat build. The packager checks
   the worker, permissions, local-only code, dictionary assets and ZIP integrity.
3. Check the root manifest version against the source, confirm the absence of
   capture and export files, and verify the printed SHA-256 against the ZIP.
   Report the version decision, source state, path, digest, checks and any
   untested behavior. Leave the installed local extension in place.

## Publication boundary

A build request ends with the local candidate. For an explicit publication
request, verify the intended publisher, item, latest uploaded and pending
versions in the Chrome Web Store Developer Dashboard before selecting a fresh
version. Reuse an existing submission when resuming it. Check the listing,
data disclosures, permissions, asset licenses and reviewer instructions.
Follow repository approval rules. Use only a verified GitHub Actions Production
artifact for the exact authorized commit. If that route or the required
dictionary inputs are unavailable in CI, report the gap and stop before upload.
Never substitute a local ZIP. Distinguish submission, pending review and the
verified live listing with its extension ID and version.
