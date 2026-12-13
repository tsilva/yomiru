import assert from "node:assert/strict";
import test from "node:test";
import { createMasteryIdentityLookup, createMasteryScores } from "./mastery.mjs";

test("mastery identities share one in-flight shard read and cache missing terms", async () => {
  let loads = 0;
  const lookup = createMasteryIdentityLookup(async () => {
    loads++;
    return { ok: true, json: async () => ({ 山: { やま: ["mountain", ["Mountain."]] } }) };
  });
  const first = lookup("山", "やま");
  assert.equal(first, lookup("山", "やま"));
  const missing = lookup("山", "さん");
  assert.deepEqual(await first, { id: "mountain", key: "山\nやま", meanings: ["mountain"], glosses: ["Mountain."] });
  assert.equal(await missing, undefined);
  assert.equal(lookup("山", "さん"), missing);
  assert.equal(loads, 1);
});

test("saved scores prefer the stable ID and require unambiguous exact matches for older IDs", () => {
  const mountain = { id: "mountain", key: "山\nやま", meanings: ["mountain"] };
  const library = { id: "library", key: "図書館\nとしょかん", meanings: ["library"] };
  const vocabulary = [["other", "山", "やま", "mountain", 48], ["older", "図書館", "としょかん", "library", 25]];
  const score = createMasteryScores([["mountain", "", "やま", "mountain", 0], ...vocabulary]);
  assert.equal(score(mountain), 0);
  assert.equal(score(library), 25);
  assert.equal(score({ ...library, key: "図書館\nずしょかん" }), undefined);
  assert.equal(score(undefined), undefined);

  const ambiguous = createMasteryScores([...vocabulary, ["other-library", "図書館", "としょかん", "library", 80]]);
  assert.equal(ambiguous(library), undefined);
});

test("mastery decays from the last review without another website visit", () => {
  const updatedAt = Date.UTC(2026, 0, 1);
  const week = 7 * 86_400_000;
  const mountain = { id: "mountain", key: "山\nやま", meanings: ["mountain"] };
  const score = createMasteryScores([["mountain", "山", "やま", "mountain", 50, 7, updatedAt]]);
  for (const term of [mountain, { ...mountain, id: "new-id" }]) {
    assert.equal(score(term, updatedAt), 50);
    assert.equal(score(term, updatedAt + week), 25);
    assert.equal(score(term, updatedAt + 2 * week), 13);
    assert.equal(score(term, updatedAt - week), 50);
  }
});

test("incomplete recall data preserves the last saved percentage", () => {
  const score = createMasteryScores([
    ["legacy", "", "", "", 48],
    ["missing-time", "", "", "", 32, 7, null],
    ["unscored", "", "", "", 0, 0, 123],
  ]);
  assert.equal(score({ id: "legacy" }), 48);
  assert.equal(score({ id: "missing-time" }), 32);
  assert.equal(score({ id: "unscored" }), 0);
});

test("website headword requests and live lookups share local data and IDs", async () => {
  let loads = 0;
  const identify = createMasteryIdentityLookup(async () => {
    loads++;
    return { ok: true, json: async () => ({ 本: { ほん: ["book", ["book"]], もと: ["base", ["origin"]] } }) };
  });
  const result = await identify.lookup("本");
  assert.equal(result.length, 2);
  for (const { id, word, reading } of result) assert.equal((await identify(word, reading)).id, id);
  assert.equal(loads, 1);
});

test("verified snapshots preserve a full ring and decay after the last review", () => {
  const at = Date.UTC(2026, 0, 1);
  const score = createMasteryScores([["base", "", "", "", 100, 100, at, true]]);
  assert.equal(score({ id: "base" }, at), 100);
  assert.equal(score({ id: "base" }, at + 100 * 86400000), 50);
});
