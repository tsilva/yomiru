import assert from "node:assert/strict";
import { test } from "node:test";
import { acceptedLookups, auditLookups, normalizeLookupReading } from "./lookup-benchmark.mjs";

test("paired readings and senses stay paired", () => {
  const expected = acceptedLookups({ accepted: [
    { senseId: "123.1" },
    { senseId: "123.2", reading: "よみ" },
  ] }, { "123.1": "おと" });
  assert.deepEqual(expected, {
    readings: ["おと", "よみ"],
    senses: ["123.1", "123.2"],
    pairs: [{ senseId: "123.1", reading: "おと" }, { senseId: "123.2", reading: "よみ" }],
  });
  assert.throws(() => acceptedLookups({ accepted: [{ senseId: "123.1" }] }, {}), /Missing pinned reading/u);
});

test("disputed senses and custom glosses can still have an agreed reading", () => {
  const stats = acceptedLookups({ readings: ["やま"], senseStatus: "custom", glosses: ["mountain"] }, {});
  assert.deepEqual(stats, { readings: ["やま"], senses: [], pairs: [] });
});

test("lookup scoring disregards visual marks and preserves spoken vowel length", () => {
  const span = { lemma: "に頼らず", text: "旧式の機器に頼らず" };
  assert.equal(normalizeLookupReading("ｶｰﾗ･ｽﾐｽ"), "かーらすみす");
  assert.equal(normalizeLookupReading("ーにたよらず", span), "にたよらず");
  assert.equal(normalizeLookupReading("ーほしの", { lemma: "ーほしの", text: "ーほしの" }), "ーほしの");
  assert.deepEqual(acceptedLookups({ accepted: [{ senseId: "123.1", reading: "ーにたよらず" }] }, {}, span), {
    readings: ["にたよらず"], senses: ["123.1"], pairs: [{ senseId: "123.1", reading: "にたよらず" }],
  });
});

test("the lookup evaluator rejects the sealed split before accessing its inputs", async () => {
  await assert.rejects(auditLookups("unavailable", "unavailable", "test"), /development and validation only/u);
});
