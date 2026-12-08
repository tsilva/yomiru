# Live Japanese subtitle spans

This experiment takes raw Japanese cues and returns exact highlights for words,
inflected expressions, and grammar. It keeps the original text intact and uses
UTF-16 offsets for slicing and browser highlights. An episode can be new to the
matcher. The shared dictionary and optional ranker load once, then inference
runs locally with standard JavaScript and `Intl.Segmenter`.

## Run the experiment

Generate a shared index from a JMdict Simplified English archive. Keep the
generated index and any subtitle or review material outside tracked source.

```sh
uv run --frozen python experiments/live-spans/build-lexicon.py \
  /path/to/jmdict-eng.json.tgz /path/to/span-index.json \
  --frequency web/lib/vocabulary-data/ja-frequency-2026.tsv

node --test experiments/live-spans/matcher.test.mjs
node experiments/live-spans/benchmark.mjs \
  /path/to/span-index.json /path/to/source-or-corpus.json /path/to/review.json
```

The optional frequency bands come from the Shiberu Japanese Word Frequency
List 2026. Preserve attribution when redistributing a generated index.
[JMdict and EDRDG license](https://www.edrdg.org/edrdg/licence.html) ·
[Shiberu attribution](../../web/lib/vocabulary-data/ja-frequency-2026-README.txt)

## Evaluate ranked spans

Fit the optional ranker once on reviewed development material. It learns
weights for general features such as ambiguity, inflection, boundary support,
and script. The artifact contains coefficients. The matcher never reads the
reference cues or an episode ID at runtime. Benchmark the frozen weights on
different titles or episodes. The calibration command accepts additional
source and review pairs after the first pair.

```sh
node experiments/live-spans/calibrate.mjs \
  /path/to/span-index.json /path/to/span-ranker.json \
  /path/to/development-source.json /path/to/development-review.json

node experiments/live-spans/benchmark.mjs \
  /path/to/span-index.json /path/to/test-source.json /path/to/test-review.json \
  /path/to/span-ranker.json
```

The benchmark verifies every reference highlight against its Japanese source.
It reports exact matches for the built-in segmenter, the preferred sequence,
near-best alternatives, the full candidate set, and optional ranker cutoffs.
Use the number of emitted suggestions alongside recall. An extra suggestion
needs independent review because approved exercises can omit valid spans.
Ranker scores estimate agreement with the reference examples. Scored Practice
also requires contextual meanings, readings, and checked answer choices.

## Use the worker

Load `worker.mjs` as a module worker. The caller can queue two or three
available cues ahead and discard replies made stale by a seek. Initialize the
worker once and send raw Japanese cue text in playback order.

```js
const worker = new Worker(new URL("./worker.mjs", import.meta.url), { type: "module" });
worker.onmessage = ({ data }) => {
  if (data.type === "ready") {
    worker.postMessage({ id: 2, type: "analyze", cues: ["遅いから気をつけてね。", "まだ帰るわけにはいかない。"] });
  }
  if (data.type === "spans") console.log(data.results);
};
worker.postMessage({ id: 1, type: "init", indexUrl: "./span-index.json" });
```

Pass `rankerUrl` on initialization to also receive `practiceCandidates`.
Each result includes `selected`, `alternatives`, `grammar`, and `candidates`.
The `selected` spans form a non-overlapping lexical analysis. Grammar and
alternate lookups can overlap it. Workers accept one to three cues per request
and cap each cue at 512 UTF-16 code units. This experiment runs independently of
the shipped Stremio overlay and the reviewed Practice pipeline.
