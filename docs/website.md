# Hosted support

The landing page shows **Setup** until the Yomiru extension connects in this
browser profile. The same button then opens **Practice**, even with no Netflix
history. After installing or enabling the extension, reload the page.
The Netflix extension uses `/api/netflix-chat` for contextual tutoring. Browser-local
scores at the Yomiru origin can still be read by the extension's study-progress bridge.

## Practice

Choose **Practice** and then **Start practice** for up to ten questions.
Review the introduction cards, then choose answers by clicking or pressing
the corresponding number. After each choice, Practice highlights the correct
answer. The meter below the choices shows current mastery and moves when the
score changes. Missed questions return for an unscored retry.
Japanese cards show furigana above the kanji, such as はい above 入 in 入る.
Words written entirely in kana appear on their own.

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
In **All words** and **Starred**, choose **Anime frequency** or **Drama frequency**
to see which words are most common in that kind of Japanese subtitle. Use the
arrow to show the rarest ranked words first. Unranked entries always appear
last. Open a ranked word to see its rank and source.
Star a dictionary entry to include it in Practice.
When Practice opens, the extension checks saved Netflix matches against
the local dictionary. Automatic cards need a matching entry, reading,
word type and a single supported meaning. A resolved lookup can identify
that meaning. Short kana-only nouns, fragments and uncertain matches stay
in **Seen on Netflix**. A legitimate word may therefore need an exact search.
Existing stars, scores and activity stay saved. An old score or saved
definition alone cannot put an unverified card back into Practice.
Older extensions without these checks can still report activity. Update
the extension to enable automatic cards from that activity.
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

The catalog also includes ranks from [Jiten's anime and live-action drama
subtitle lists](https://jiten.moe/frequency-dictionaries), used under
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Yomiru
matches those ranks to JMdict spellings and readings, keeping the best rank
across matched spellings. The combined data is shared under CC BY-SA 4.0.
The build requires `unzip` and verifies both archives from
[JitenKitsumi v2026.10.09](https://github.com/Olexify/JitenKitsumi/releases/tag/v2026.10.09).
For offline builds, set `YOMIRU_JITEN_FREQUENCY_DIR` to a directory containing
`jiten_freq_anime.zip` and `jiten_freq_drama.zip` from that release.

Use the [extension setup guide](../experiments/live-episode-quiz/README.md) to
point a local extension build at the development server.

The former Stremio manifest, catalogue and subtitle APIs, library, and
title-specific Practice routes return HTTP 410 once the retirement build is deployed. The
[hosted release skill](../.agents/skills/yomiru_build-release/SKILL.md) covers
Production delivery and verification.

## Production delivery

Only an owner dispatch for the approved main commit can release the web app.
CI and release builds reuse the public catalog only after checking the unpacked
SHA-256. When changing the pinned sources or generator, verify the new output
and update the digest in [release-assets.mjs](../web/scripts/release-assets.mjs).
A miss rebuilds from the pinned upstream archives.

[Prebuilt delivery](../.github/workflows/prebuilt-delivery.yml) uses the shared
Vite and Next.js staging workflow. The Yomiru adapter archives only `web/`,
reads public config after the verified configuration sync, and seals browser
maps before packaging.

The pinned broker reads the deployment token via GitHub OIDC from the
isolated `yomiru-vercel-broker` Infisical project (Production, root).
Only the broker receives the token. The web build receives the public
project link, analytics ID and Sentry DSN after the exact CI, secret scan
and configuration sync succeed. The scanner and asset publisher keep
their own reviewed pins.

Owner releases inspect the live version after sync. Incremental transfers
require a successful owner release on the same staging revision. The first
release on a new pin, missing evidence and explicit full transfers use a
complete handoff. The automatic job skips a duplicate sync only after
confirming the owner's fresh scan and sync. Otherwise it takes the production
lock before writing. Owner releases hold that lock through verification.

The publisher and Sentry upload run alongside unaliased
Vercel verification. Promotion requires matching artifact receipts, the same
live predecessor and the approved main SHA. The homepage is purged after
promotion and checked in a browser against that release. Browsers revalidate the HTML on each visit.
Cloudflare caches anonymous GET and HEAD requests to exactly `/`,
`/robots.txt` and `/sitemap.xml` for 24 hours. The public cache rule
respects the `Cloudflare-CDN-Cache-Control` headers in `web/vercel.json`.
The shared bypass covers the entire Yomiru application hostname after the
versioned file rule. The final anonymous page rule restores eligibility only
for those three HTTPS paths. A version parameter cannot override that bypass.
Keep queries, cookies, authorization, range and framework navigation headers
out of the page exception. All other routes, including the tutor, bypass
shared caching. Personalization stays in the browser.

Keep `http.request.method in {"GET" "HEAD" "PURGE"}` in the public rule.
Cloudflare evaluates [single-file purges](https://developers.cloudflare.com/cache/how-to/purge-cache/purge-by-single-file/)
against these rules with the internal `PURGE` method. Omitting it can leave
an old HIT after a successful API response. Keep all other exclusions.
This does not create an application endpoint or grant purge access.

After promotion and purge, run the following check from the repository root.
Use the original promoted run and attempt, including on retries.

```sh
YOMIRU_LIVE_RELEASE=gha-RUN_ID-ATTEMPT node --test web/tests/release-assets.test.mjs
```

The check compares the cookie bypass with the anonymous homepage, requires
the expected deployment and matching manifest and confirms a warm HIT.

Only the homepage is purged on promotion. Changes to robots or sitemap
can take up to 24 hours to propagate. On a retry with the same commit live,
verify the original release marker and repeat the purge and page probe.
Check the deployed marker and manifest on repeated anonymous GETs. Expect
`CF-Cache-Status: HIT` once warm on all three URLs. A Vercel hit alone
does not confirm edge caching. Before any rollback to origin-only bundles,
disable the public rule and purge the homepage.

Nunito Sans comes from the locked Fontsource package with its SIL Open Font
License at `/nunito-sans-license.txt`. Vite ships variable WOFF2 subsets
alongside the stylesheet. Each CSS font URL carries the SHA-256 of the file
as its final `?v=` token. Keep the font bytes and CSS together on R2.
The [browser workflow](../.github/workflows/verify-pages.yml) uses the pinned
shared collector and promotion gate, passing the asset origin without a
trailing slash for manifest matching. Full Lighthouse scoring runs independently
on a daily schedule or by hand.

The build adapter supports origin-only (empty), dictionary and artwork
(`public`), or those files plus Vite scripts, styles and media (`all`).
The production browser check requires the R2 manifest. For an origin-only
rollback, restore the matching workflow and verifier together.
Immutable files use a content digest, and relative Vite imports share a
directory identified by the digest of the complete module graph. Keep earlier
manifests and referenced objects for open tabs and rollback. Never overwrite
an existing key. Reconcile unused releases separately from publication.

Production uses `all`. After a successful delivery with the same shared
staging revision, the next release restores the live commit's manifest and
sends only changed objects. A staging revision change or a failed check on
the live release forces a full handoff. This includes a stale homepage found
after promotion. Verify the corrected purge on that full release before
measuring the next incremental release. A first MISS is normal, but even
the first response must identify the promoted build.
The publisher checks every omitted object in R2 before writing and keeps
the full public checks for this small asset set. To force a complete transfer
for a newly approved commit, add `--full-handoff` to the owner release command.
Resuming an existing run always preserves its original mode.

When timing a release, measure from creation of the main push CI run through
completion of the owner workflow, including queues and page verification.
Check the public artifact name for the actual transfer mode. Its final
`true` means incremental and `false` means full. Compare the staging and
sync job timestamps, excluding time spent waiting for sync from preparation
overlap. Confirm the settings read starts after sync succeeds. In the
automatic run, a successful owner sync check should skip the second write.

If Cloudflare challenges a hosted public check, the owner can verify the exact
manifest during the active release. From a reviewed checkout of `tsilva/.github`
at the same revision pinned for `publish-r2-assets`, run
`node .github/actions/publish-r2-assets/confirm-vite.mjs RUN_ID FULL_SHA`.
Use the Production delivery dispatch ID. Start the helper while the stage
job is building. The verifier waits for a successful storage step in the same
run and attempt before requesting any public URL. The manifest is written
first, so its availability alone cannot prove that uploads have finished.
Only a full verification receipt can authorize promotion.
A full GitHub rerun can remove the original artifact. When a live retry
encounters a manifest challenge, it still requires the original owner receipt.
It can use the exact commit's cached index only if its SHA-256 matches the
live deployment. Otherwise it requires the original artifact and checks its
digest. Missing or invalid evidence blocks verification.
It checks the public bytes, MIME types, CORS and cache policy, including relative
Vite imports, before dispatching the owner receipt. Missing files, conflicting
hashes and failed application responses still block publication.

## Public HTML verification

Production delivery checks Cloudflare's ordered cache rules and the
registered purge targets while staging. Promotion requires a warm HIT on
the canonical homepage. After the targeted purge, prefer a cache hit
for the promoted release at the original Cloudflare location before expiry.
If routing changes completely, both browser contexts must return HITs for
that release in two consecutive rounds before expiry. This verifies freshness
at the new edge. A stale response blocks this fallback. The browser revalidates HTML. Query, cookie, authorization
and range requests must bypass shared caching.
Keep the separate live bundle check enabled.

For a read-only check, run **Production delivery** on main with only
`cache_audit` enabled. The scheduled check runs daily and validates the
last promoted version even after a documentation-only change. Neither
audit publishes or purges. Inspect the cache job summary for the release,
location, cache age and bypass checks. Review provider drift against all
affected hosts before updating the shared policy. Reuse an existing rule
when the scope and exclusions match.
