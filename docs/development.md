# Development

Follow the [extension setup guide](../experiments/live-episode-quiz/README.md)
for dictionary inputs, local builds, and Netflix testing. Keep captured material
and staged bundles under the Git-ignored `.local/` directory.
For frozen parser comparisons, see the [Netflix lookup benchmark](lookup-benchmark.md)
for cue packets, dictionary review and reading and sense scoring.

From the repository root, run the Python and Chrome extension checks.

```sh
uv run --locked python -m unittest discover -s tests
uv run --locked ruff check .
node --test experiments/live-episode-quiz/*.test.mjs
```

For the Chrome setup page and tutor, see the [hosted support guide](website.md).

In Production the tutor reports configuration, provider and timeout failures to
Sentry. Both web handlers also report unexpected exceptions. Only a fixed error
category, endpoint and filtered frames accompany SDK and release metadata.
Never forward chat text, subtitles, headers or provider responses. Normal client
errors, disconnects and retired-route responses are excluded. In `web/`, run
`pnpm build` then `pnpm test`. The build bundles the Node SDK into
`server-build/` outside the public directory. The transport test sends a
synthetic exception to a temporary loopback receiver and verifies its ID
and privacy filters.
