import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { checkMeaning } from "./meaning-audit.mjs";

const part = (text, type = "Noun") => ({ lemma: text, type, units: [{ parts: [{ text }] }] });

test("first meaning must match at the selected range on the correct text", async () => {
  const parsed = { parts: [part("星"), part("空")],
    phrases: [{ start: 0, end: 2, lookup: part("星空", "Expression") }] };
  const fixture = { text: "星空", target: "星空", expect: "starry" };
  const hint = async ({ lemma }) => ({ glosses: lemma === "星空" ? ["starry sky"] : ["planet", "star"] });
  assert.equal((await checkMeaning(fixture, parsed, hint)).pass, true);
  assert.equal((await checkMeaning({ ...fixture, target: "星", expect: "star" }, parsed, hint)).pass, false);
  assert.equal((await checkMeaning(fixture, { parts: parsed.parts }, hint)).reason, "missing");
  await assert.rejects(checkMeaning({ ...fixture, text: "星空 星空" }, parsed, hint), /unique/);
});

test("proper names bypass glosses and the contextual verb meaning wins", async () => {
  const named = { text: "ナビル", target: "ナビル", type: "Proper name" };
  assert.ok((await checkMeaning(named, { parts: [part(named.text, named.type)] }, assert.fail)).pass);
  const verb = { text: "泳いだ", target: "泳いだ", expect: "swam" };
  const parsed = { parts: [{ ...part(verb.text, "Godan verb"), masteryReading: "およぐ" }] };
  assert.ok((await checkMeaning(verb, parsed, async ({ reading }) => {
    assert.equal(reading, "およぐ");
    return { glosses: ["to swim"], formGloss: "swam" };
  })).pass);
});

test("every meaning case has a unique target and a nonempty answer", async () => {
  const fixtures = JSON.parse(await readFile(new URL("meaning-cases.json", import.meta.url)));
  const seen = new Set();
  for (const fixture of fixtures) {
    const key = JSON.stringify([fixture.context, fixture.text, fixture.target]);
    assert.ok(!seen.has(key));
    seen.add(key);
    assert.equal((await checkMeaning(fixture, { parts: [] }, assert.fail)).reason, "missing");
    if (fixture.expect) assert.equal(new RegExp(fixture.expect, "iu").test(""), false);
  }
});
