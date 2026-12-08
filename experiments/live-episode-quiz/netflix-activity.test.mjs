import assert from "node:assert/strict";
import test from "node:test";
import { activityUpdates, netflixActivityListener } from "./netflix-activity.mjs";
import { activityChannel, readActivitySnapshot } from "./netflix-activity-protocol.mjs";

test("exposures aggregate aliases with a dictionary ID and retain full grammar spans", () => {
  const id = `ja-${"a".repeat(64)}`;
  const word = { dictionaryId: id, word: "山", reading: "やま", meaning: "mountain" };
  const expression = { word: "てもいい", type: "Grammar expression", sense: "permission", romaji: "te mo ii" };
  const updates = activityUpdates("exposure", [word, { ...word, word: "やま" }, expression], 2);
  assert.equal(updates.get(id).exposures, 4);
  assert.equal(updates.get(id).dictionaryGloss, "mountain");
  const [key, full] = [...updates].at(-1);
  assert.equal(full.term.word, "てもいい");
  assert.equal(full.exposures, 2);
  assert.equal(activityUpdates("peek", [{ ...expression, romaji: "temo ii" }]).get(key).peeks, 1);
  assert.equal(activityUpdates("peek", [{ ...expression, sense: "concession" }]).has(key), false);
  assert.equal(activityUpdates("meaning", [expression], 1, "may").get(key).meaning, "may");
  assert.equal(readActivitySnapshot([{ ...full.term, exposures: 2, peeks: 1 }]).get(key).peeks, 1);
});

test("only the top-frame extension scripts can cross the activity boundary", () => {
  const storage = { open() { throw new Error("Untrusted sender opened the local database"); } };
  const listen = netflixActivityListener("ext", storage);
  const base = { id: "ext", tab: { id: 1 }, frameId: 0 };
  const sender = origin => ({ ...base, origin });
  const msg = { channel: activityChannel, type: "read" };
  assert.equal(listen(msg, sender("https://www.netflix.com")), undefined);
  assert.equal(listen(msg, sender("https://other.example")), undefined);
  assert.equal(listen(msg, { ...sender("https://yomiru.tsilva.eu"), frameId: 2 }), undefined);
  assert.equal(listen({ ...msg, type: "peek", terms: [{ word: "山" }] }, sender("https://yomiru.tsilva.eu")), undefined);
});
