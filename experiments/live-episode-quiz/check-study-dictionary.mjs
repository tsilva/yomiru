// Offline integration check. Read only the frozen development split and local dictionary assets.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { readActivitySnapshot } from "../../web/lib/netflix-activity-protocol.mjs";
import { acceptedLookups } from "./lookup-benchmark.mjs";
import { activityTerm } from "../../.local/chrome-extension/quiz/player.mjs";
import { activityUpdates, mergeActivity } from "../../.local/chrome-extension/quiz/netflix-activity.mjs";
import { createStudyReview } from "../../.local/chrome-extension/quiz/study-review.mjs";
import { createSenseLookup } from "../../.local/chrome-extension/quiz/dictionary-senses.mjs";
import { episodeNames } from "../../.local/chrome-extension/quiz/cues.mjs";
import { studyDictionary, studyEntries } from "../../web/src/study-dictionary.mjs";
import { additions } from "../../web/lib/study-forms.mjs";
import { createMasteryIdentityLookup } from "../../.local/chrome-extension/quiz/mastery.mjs";
import { createReadingWindow } from "../../.local/chrome-extension/quiz/reader.mjs";

const research = new URL("../../.local/parser-research/", import.meta.url);
const json = async file => JSON.parse(await readFile(new URL(file, research), "utf8"));
const { revision, directory, spanRevision } = await json("current-lookup-benchmark.json");
assert.match(revision, /^[a-f0-9]{64}$/u);
assert.equal(directory, `lookup-benchmarks/${revision}`);
const manifest = await json(`${directory}/manifest.json`);
assert.equal(manifest.revision, revision);
assert.equal(manifest.spanRevision, spanRevision);
assert.equal(spanRevision, (await json("current-benchmark.json")).revision);
assert.equal(manifest.dictionarySha256, (await json("../chrome-extension/assets/gloss/senses/manifest.json")).archiveSha256);
const bytes = await readFile(new URL(`${directory}/development.json`, research));
assert.equal(createHash("sha256").update(bytes).digest("hex"), manifest.partitions.development.bytesSha256);
const { cases, referenceReadings } = JSON.parse(bytes);
const reviewed = cases.filter(item => item.status === "reviewed").flatMap(item => item.labels);
const load = async url => {
  assert.equal(url.protocol, "file:");
  return new Response(await readFile(url));
};
const identify = createMasteryIdentityLookup(load);
const read = createReadingWindow(undefined, load, identify);
const dictionary = await studyDictionary();
const roots = dictionary.filter(item => item.entry);
for (const item of roots) {
  const match = await identify(item.word, item.reading);
  assert.equal(match?.id, item.id, `Check JMdict entry for ${item.word}`);
}
for (const item of additions.values()) {
  assert.ok(reviewed.some(span => span.text === item.word && (!item.base || span.lemma === item.base)),
    `No reviewed development match for ${item.word}`);
  const [parsed] = await read([(item.base ? "" : "食べ") + item.word + "。"]);
  const terms = [...parsed.parts, ...(parsed.phrases ?? []).map(phrase => phrase.lookup)];
  assert.ok(terms.some(term => term.masteryIdentity?.id === item.id), `Check live mapping for ${item.word}`);
}
console.log(`Matched ${roots.length} JMdict entries and ${additions.size} reviewed additions.`);

// Replay exposures only. Compare the resulting personal cards with reviewed
// senses at the exact same boundaries. Never pass answers to the parser.
const names = new Map(manifest.singleTrackShows.map(show =>
  [show, episodeNames(cases.filter(c => c.show === show).map(c => c.row.text))]));
const stored = new Map(), targets = [];
for (const { row, show, status, labels, lookups = [] } of cases) {
  if (status !== "reviewed") continue;
  const [parsed] = await read([row.text], names.get(show));
  let offset = 0;
  const spans = parsed.parts.map(group => {
    const start = offset;
    offset += group.units.flatMap(u => u.parts).map(piece => piece.text).join("").length;
    return { start, end: offset, lookup: group };
  });
  spans.push(...parsed.phrases ?? []);
  const terms = spans.filter(s => s.lookup.lemma).map(s => activityTerm(s.lookup));
  for (const [id, delta] of activityUpdates("exposure", terms) ?? []) {
    stored.set(id, mergeActivity(stored.get(id), delta));
  }
  for (const label of lookups) {
    const sameSpan = s => s.start === label.start && s.end === label.end;
    const id = spans.find(s => sameSpan(s) && s.lookup.lemma)?.lookup.masteryIdentity?.id;
    const { pairs } = acceptedLookups(label, referenceReadings, labels.find(sameSpan));
    if (id && pairs.length) targets.push({ id, pairs });
  }
}
const review = createStudyReview(createSenseLookup(load));
const activity = readActivitySnapshot(await review([...stored.values()]));
const entries = studyEntries(dictionary, activity);
const starters = new Set(dictionary.map(item => item.id));
const candidates = [...activity.values()].filter(item => item.id.startsWith("ja-") &&
  !starters.has(item.id) && item.type !== "Proper name" && item.reading && item.dictionaryGloss);
const checked = targets.filter(t => entries.get(t.id)?.senseId);
const agreed = checked.filter(({ id, pairs }) => pairs.some(p =>
  p.senseId === entries.get(id).senseId && p.reading === entries.get(id).reading));
console.log(`Automatic cards: ${entries.size - dictionary.length} of ${candidates.length} exposure candidates. ` +
  `Reviewed reading and sense agreement: ${agreed.length}/${checked.length} comparable occurrences.`);

// Synthetic cases cover incorrect boundaries and definitions even when a
// frozen revision has no reviewed lookup at the parser's chosen boundary.
const sample = new Map();
for (const text of ["フウ…", "できそうだ。", "覚えとけ。", "結構高い。", "多分そうだ。", "急がなきゃ 無理だ。"]) {
  const [parsed] = await read([text]);
  const terms = [...parsed.parts, ...(parsed.phrases ?? []).map(p => p.lookup)].filter(g => g.lemma).map(activityTerm);
  assert.ok(!terms.some(t => t.dictionaryId === "ym:expression:なきゃ"));
  for (const [id, delta] of activityUpdates("exposure", terms) ?? []) {
    sample.set(id, mergeActivity(sample.get(id), delta));
  }
}
const cards = studyEntries(dictionary, readActivitySnapshot(await review([...sample.values()])));
const words = new Map([...cards.values()].map(item => [item.word, item]));
for (const word of ["フウ", "でき", "覚え"]) assert.ok(!words.has(word), word);
assert.equal(words.get("多分")?.pos, "副詞");
assert.equal(words.get("結構")?.meaning, "rather");
