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
