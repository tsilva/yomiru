const kinds = ["word", "expression", "grammar", "function", "unresolved", "counter"];
const featureCount = 40;

export function spanExamples(text, candidates, segments) {
  const starts = new Map(segments.map(segment => [segment.index, segment]));
  const ends = new Map(segments.map(segment => [segment.index + segment.segment.length, segment]));
  const peers = new Map();
  for (const span of candidates) peers.set(span.start, (peers.get(span.start) ?? 0) + 1);

  return candidates.map(span => {
    const surface = text.slice(span.start, span.end);
    const length = span.end - span.start;
    const before = ends.get(span.start);
    const after = starts.get(span.end);
    const segment = starts.get(span.start);
    const boundary = span.boundaries ?? 0;
    const features = [
      1, ...kinds.map(kind => Number(span.kind === kind)),
      span.score / 20, Math.min(length, 10) / 10, Number(length === 1), Number(length >= 4),
      boundary / 2, Number(boundary === 2),
      Number(Boolean(span.common)), (span.frequency ?? 0) / 3,
      Number(Boolean(span.verb)), Number(Boolean(span.inflected)), Number(Boolean(span.auxiliary)),
      Number(Boolean(span.predicateEnding)), Number(Boolean(span.exactLemma)),
      Number(/^[\p{Script=Hiragana}ー]+$/u.test(surface)),
      Number(/^[\p{Script=Katakana}ー]+$/u.test(surface)),
      Number(/^\p{Script=Han}+$/u.test(surface)), Number(/\p{Script=Han}/u.test(surface)),
      Number(/\s/u.test(surface)),
      Number(Boolean(segment?.isWordLike && segment.index + segment.segment.length === span.end)),
      Number(Boolean(segment?.isWordLike)), Number(Boolean(after)),
      Number(span.start === 0), Number(span.end === text.length),
      Number(before?.isWordLike === false), Number(after?.isWordLike === false),
      Number(before?.segment.length === 1), Number(after?.segment.length === 1),
      peers.get(span.start) / 15, Number(surface === span.lemma),
      Number(Boolean(span.verb && span.inflected)), Number(Boolean(span.verb && length >= 4)),
      Number(span.kind === "word" && boundary === 2), Number(span.kind === "expression" && boundary === 2),
    ];
    return { span, features };
  });
}

export function referenceScore(features, weights) {
  let score = 0;
  for (let i = 0; i < weights.length; i++) score += features[i] * weights[i];
  return 1 / (1 + Math.exp(-score));
}

export function fitReferenceModel(rows, { epochs = 1600, rate = 0.55, penalty = 0.0015, positiveWeight = 1, version = 1 } = {}) {
  if (!rows.length) throw new Error("Cannot fit a span ranker without reviewed candidates");
  const weights = new Float64Array(rows[0].features.length);
  for (let epoch = 0; epoch < epochs; epoch++) {
    const gradient = new Float64Array(weights.length);
    for (const { features, matched } of rows) {
      const difference = (matched - referenceScore(features, weights)) * (matched ? positiveWeight : 1);
      for (let i = 0; i < weights.length; i++) gradient[i] += difference * features[i];
    }
    for (let i = 0; i < weights.length; i++) weights[i] += rate * (gradient[i] / rows.length - penalty * weights[i]);
  }
  return { version, weights: [...weights] };
}

export function createRanker(model) {
  if (model?.version !== 1 || !Array.isArray(model.weights) || model.weights.length !== featureCount
      || !model.weights.every(Number.isFinite)) {
    throw new TypeError("Expected a version 1 span ranker");
  }
  const weights = model.weights.slice();
  return function rank(text, candidates, segments) {
    const bySpan = new Map();
    for (const { span, features } of spanExamples(text, candidates, segments)) {
      const score = referenceScore(features, weights);
      if (score < 0.35) continue;
      const key = `${span.start}:${span.end}`;
      if (!bySpan.has(key) || bySpan.get(key).referenceScore < score) {
        bySpan.set(key, { ...span, referenceScore: score });
      }
    }
    return [...bySpan.values()].sort((a, b) => b.referenceScore - a.referenceScore || a.start - b.start);
  };
}
