# Development

Follow the [extension setup guide](../experiments/live-episode-quiz/README.md)
for dictionary inputs, local builds, and Netflix testing. Keep captured material
and staged bundles under the Git-ignored `.local/` directory.

From the repository root, run the Python and Chrome extension checks.

```sh
uv run --locked python -m unittest discover -s tests
uv run --locked ruff check .
node --test experiments/live-episode-quiz/*.test.mjs
```

For the Chrome setup page and tutor, see the [hosted support guide](website.md).
