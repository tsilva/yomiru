# Hosted support

The landing page introduces Yomiru for Chrome and links to its setup guide.
The Netflix extension uses `/api/netflix-chat` for contextual tutoring. Browser-local
scores at the Yomiru origin can still be read by the extension's study-progress bridge.

From `web/`, install the locked dependencies, start a loopback server, run the
tests, and build the site.

```sh
pnpm install --frozen-lockfile --ignore-scripts
npm run dev -- --port auto
pnpm test
pnpm run build
```

Use the [extension setup guide](../experiments/live-episode-quiz/README.md) to
point a local extension build at the development server.

The former Stremio manifest, catalogue and subtitle APIs, library, and hosted
Practice routes return HTTP 410 once the retirement build is deployed. The
[hosted release skill](../.agents/skills/yomiru_build-release/SKILL.md) covers
Production delivery and verification.
