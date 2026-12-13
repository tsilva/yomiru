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

test("quiz evidence is per phrase and per distinct term, never a vocabulary grade or an exposure", () => {
  const item = { word: "飲んだ", dictionaryId: "ym:form:飲む:past", reading: "のんだ" };
  const updates = activityUpdates("assistedMissed", [item, item]);
  assert.equal(updates.size, 2);
  assert.equal(updates.get("quiz-summary").outcome, "assistedMissed");
  assert.equal(updates.get(item.dictionaryId).exposures, 0);
  assert.equal(updates.get(item.dictionaryId).peeks, 0);
  assert.equal(updates.get(item.dictionaryId).outcome, "assistedMissed");
  assert.equal(activityUpdates("correct", []).size, 1);
  assert.equal(activityUpdates("passed", [item]), null);
  const snapshot = readActivitySnapshot([{ id: "quiz-summary", correct: 7 },
    { ...updates.get(item.dictionaryId).term, exposures: 0, peeks: 0, assistedMissed: 1 }]);
  assert.equal(snapshot.size, 1);
  assert.equal(snapshot.get(item.dictionaryId).assistedMissed, 1);
});

test("only the top-level Yomiru origin can request a Japanese headword", async () => {
  const lookup = async word => [{ word }];
  const listener = netflixActivityListener("ext", {}, lookup);
  const sender = { id: "ext", tab: { id: 1 }, frameId: 0, origin: "https://yomiru.tsilva.eu" };
  const message = { channel: activityChannel, type: "lookup", word: "山" };
  assert.equal(listener(message, { ...sender, frameId: 2 }), undefined);
  assert.equal(listener(message, { ...sender, origin: "https://www.netflix.com" }), undefined);
  assert.equal(listener({ ...message, word: "../invalid" }, sender), undefined);
  const reply = await new Promise(resolve => listener(message, sender, resolve));
  assert.deepEqual(reply.result, [{ word: "山" }]);
});
