import json
import runpy
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

HERE = Path(__file__).resolve().parents[1] / "experiments/live-episode-quiz"
with patch.object(sys, "path", [str(HERE), *sys.path]):
    pipeline = runpy.run_path(HERE / "training-dataset.py")
    import training_rules as rules

build = pipeline["build"]
read = pipeline["read"]
compact = pipeline["compact"]
digest = pipeline["digest"]


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(compact(data))
    return digest(compact(data))


def label(text, lemma=None, start=0):
    return dict(
        text=text,
        lemma=lemma or text,
        start=start,
        end=start + len(text.encode("utf-16-le")) // 2,
        priority="required",
    )


def custom(span, reading, *glosses):
    return dict(
        start=span["start"],
        end=span["end"],
        readingStatus="agreed",
        senseStatus="custom",
        readings=[reading],
        glosses=glosses,
    )


class TrainingTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.senses = self.root / "senses"
        write(self.senses / "manifest.json", dict(archiveSha256="dictionary"))
        self.pin = self.root / "current-training.json"
        self.freeze()

    def freeze(self, extra=False):
        root = self.root
        folder = root / "sealed-rounds/example"
        shows, sources, cases, projected = [], [], [], []
        for _watch, text, labels in [
            ("12", "２人", [label("２"), label("人", start=1)]),
            ("12", "走らない", [label("走らない", "走る")]),
            ("12", "木", [label("木")]),
        ] + ([("13", "木", [label("木")])] if extra else []):
            index = len(cases) + 1
            cases.append(dict(row=dict(id=index, text=text), labels=labels, status="reviewed"))
            if text == "走らない":
                refs = [custom(labels[0], "はしる", "run", "sprint")]
            elif text == "木":
                refs = [
                    dict(
                        start=0,
                        end=1,
                        readingStatus="agreed",
                        senseStatus="agreed",
                        accepted=[{"senseId": "1.1"}],
                    )
                ]
            else:
                refs = [
                    custom(t, rd, g)
                    for t, rd, g in zip(labels, ["に", "にん"], ["two", "counter"], strict=True)
                ]
            projected.append(dict(**cases[-1], show="synthetic", lookups=refs))
        write(self.senses / "6728.json", {"木": [["1.1", "き", "n", ["tree"], [], [], [], []]]})
        for watch, items in [("12", cases[:3]), ("13", cases[3:])]:
            if not items:
                continue
            rows = [
                dict(id=i, start=i, end=i + 1, text=item["row"]["text"])
                for i, item in enumerate(items, 1)
            ]
            source = dict(watchId=watch, provider="netflix")
            write(
                root / f"captures/netflix-{watch}-ja-annotated.json",
                dict(version=2, source=source, rawJapanese="synthetic", cues=rows),
            )
            sha = digest(
                json.dumps(
                    [watch, "synthetic", rows], ensure_ascii=False, separators=(",", ":")
                ).encode()
            )
            review = write(
                root / f"reviews/netflix-{watch}-review.json",
                dict(
                    sourceDigest=sha,
                    cues=[
                        dict(**r, status="reviewed", split="development", spans=c["labels"])
                        for r, c in zip(rows, items, strict=True)
                    ],
                ),
            )
            sources.append(dict(id=watch, show="synthetic", capture=sha, review=review))
        shows.append(dict(show="synthetic", split="development", counts=dict(cues=len(cases))))
        # The held-out group has no accessible capture, review or reference files.
        shows.append(dict(show="sealed", split="test", counts=dict(cues=1)))
        sources.append(dict(id="99", show="sealed"))
        sha = write(folder / "fixer/development.json", cases)
        benchmark = write(
            folder / "private/benchmark.json", dict(revision="span", groups=shows, sources=sources)
        )
        write(folder / "private/inputs.json", dict(benchmark=benchmark, development=sha))
        write(
            root / "current-benchmark.json",
            dict(revision="span", round="example", reviews="reviews"),
        )
        data = dict(cases=projected, referenceReadings={"1.1": "き"})
        meta = dict(
            spanRevision="span",
            dictionarySha256="dictionary",
            spanRound="example",
            partitions=dict(development=dict(sourceSha256=sha, bytesSha256=digest(compact(data)))),
        )
        rev = digest(compact(meta))
        self.base = root / "lookup-benchmarks" / rev
        write(self.base / "manifest.json", dict(meta, revision=rev))
        write(self.base / "development.json", data)
        write(root / "current-lookup-benchmark.json", dict(revision=rev, spanRevision="span"))

    def runner(self, name, gloss):
        path = self.root / name
        path.write_text(
            f"""#!/usr/bin/env python3
import json,sys
q=json.load(sys.stdin)
assert len(q["items"])==1
item=q["items"][0]
assert item["before"]==["２人"] and item["after"]==["木"]
if q["phase"]=="blind":
    assert "evidence" not in item and "glosses" not in item["span"]
else:
    assert item["evidence"]["original"]["glosses"]==["run","sprint"]
answer=dict(readings=["はしる"],glosses=[{gloss!r}],reason="The verb describes running.",
            polarity="negative",form="plain negative",meaningInContext="does not run",
            surfaceReading="はしらない")
print(json.dumps(dict(packet=q["packet"],reviewer={name!r},answers={{item["id"]:answer}})))
"""
        )
        path.chmod(0o700)
        return path

    def test_blind_vote_activation_idempotence_and_added_episode(self):
        self.assertEqual(build(self.root, self.senses, check_only=True)["reviewTargets"], 1)
        self.assertFalse((self.root / "training-reviews").exists())
        report = build(self.root, self.senses, reviewer=self.runner("first", "run"), activate=True)
        self.assertEqual(report["status"], "activated")
        path = self.root / read(self.pin)["directory"]
        rows = [json.loads(line) for line in (path / "development.jsonl").read_bytes().splitlines()]
        self.assertEqual(rows[0]["text"], "２人")
        self.assertEqual(rows[0]["targets"][0]["readings"], ["ふたり"])
        verb = rows[1]["targets"][0]
        self.assertEqual(verb["review"], "corroborated")
        self.assertEqual(verb["meaningInContext"], "does not run")
        self.assertEqual(verb["glosses"], ["run"])
        self.assertEqual(read(path / "dictionary.json")["1.1"]["glosses"], ["tree"])
        self.assertEqual(build(self.root, self.senses)["status"], "unchanged")
        self.freeze(extra=True)
        new = build(self.root, self.senses, activate=True)
        self.assertEqual((new["reusedCues"], new["cues"], new["reviewTargets"]), (3, 4, 0))
        self.assertNotEqual(report["revision"], new["revision"])
        self.assertTrue(path.is_dir())

    def test_adjudicate_conflict_and_reject_same_reviewer(self):
        runner = self.runner("first", "move quickly")
        report = build(self.root, self.senses, reviewer=runner, activate=True)
        self.assertEqual(report["status"], "pending")
        self.assertFalse(self.pin.exists())
        with self.assertRaisesRegex(ValueError, "independent reviewer"):
            build(self.root, self.senses, adjudicator=runner, activate=True)
        self.assertFalse(self.pin.exists())
        result = build(
            self.root, self.senses, adjudicator=self.runner("second", "run"), activate=True
        )
        self.assertEqual(result["status"], "activated")

    def test_stale_answers_and_changed_source_block_activation(self):
        report = build(self.root, self.senses, activate=True)
        self.assertFalse(self.pin.exists())
        path = next((Path(report["directory"]) / "blind").glob("*.json"))
        write(path.with_suffix(".answers.json"), dict(packet="wrong", reviewer="one", answers={}))
        with self.assertRaisesRegex(ValueError, "Stale or incomplete"):
            build(self.root, self.senses, activate=True)
        write(self.base / "development.json", {})
        with self.assertRaisesRegex(ValueError, "Changed frozen input"):
            build(self.root, self.senses, activate=True)
        self.assertFalse(self.pin.exists())

    def test_rule_preserves_utf16_and_larger_counts(self):
        parts = [label("１", start=2), label("人", start=3)]
        [(whole, _, reading)] = rules.units(dict(text="🌸１人"), parts)
        self.assertEqual((whole["start"], whole["end"], reading[0]), (2, 4, "ひとり"))
        self.assertEqual(len(list(rules.units(dict(text="１１１人"), parts))), 2)
        t = label("取り消す")
        row = dict(
            text=t["text"],
            ruby=[dict(start=0, end=1, reading="と"), dict(start=2, end=3, reading="け")],
        )
        self.assertEqual(rules.source_reading(row, t), "とりけす")
        self.assertIn(
            "context-dependent construction",
            rules.inspect_target(dict(text="とおりに"), label("とおり")),
        )

    def test_cannot_mix_votes_drop_negation_or_guess_unknown(self):
        t = label("走らない", "走る")
        row = dict(id=1, text=t["text"])
        reasons = rules.inspect_target(row, t)
        task = (row, t, reasons)
        decision = pipeline["decision"]
        with self.assertRaisesRegex(ValueError, "Dropped negative"):
            decision(task, dict(readings=["はしる"], glosses=["run"], reason="test"), [])
        votes = [dict(pairs=[["1.1", "き"]]), dict(pairs=[["2.1", "もく"]])]
        with self.assertRaisesRegex(ValueError, "Unreviewed dictionary pairing"):
            decision(
                task, dict(accepted=[dict(senseId="1.1", reading="もく")], reason="test"), votes
            )
        masked = decision(
            task,
            dict(
                maskMeaning=True,
                readings=["はしる"],
                reason="unclear",
                polarity="negative",
                form="negative",
            ),
            [],
        )
        self.assertFalse(pipeline["corroborated"](task, masked, votes))
        with self.assertRaisesRegex(ValueError, "Invalid meaning mask"):
            decision(task, dict(maskMeaning=True, maskReading=True, reason="unclear"), [])

    def test_new_citation_needs_exact_dictionary_match_and_adjudication(self):
        task = (dict(id=1, text="木"), label("木"), ["unsettled lookup"])
        answer = dict(reason="A tree", accepted=[dict(senseId="1.1", reading="き")])
        target = pipeline["decision"](task, answer, [], self.senses)
        self.assertFalse(pipeline["corroborated"](task, target, []))
        answer["accepted"][0]["reading"] = "もく"
        with self.assertRaisesRegex(ValueError, "Unreviewed dictionary pairing"):
            pipeline["decision"](task, answer, [], self.senses)

    def test_ruby_and_negative_inflections(self):
        for text, lemma in [
            ("歩かなかったら", "歩く"),
            ("見てねえ", "見ている"),
            ("せず", "する"),
            ("話せなく", "話す"),
            ("読まん", "読む"),
        ]:
            t = label(text, lemma)
            self.assertIn(
                "inflected meaning or pronunciation", rules.inspect_target(dict(text=text), t)
            )
        row = dict(id=1, text="木", ruby=[dict(start=0, end=1, reading="き")])
        t = dict(label("木"), readings=["もく"])
        reasons = rules.inspect_target(row, t)
        self.assertIn("source ruby conflicts with lookup", reasons)
        with self.assertRaisesRegex(ValueError, "Contradicts source ruby"):
            pipeline["decision"](
                (row, t, reasons), dict(reason="tree", glosses=["tree"], readings=["もく"]), []
            )

    def test_negative_ending_survives_spelling_change_and_new_lemma(self):
        for text, lemma in [("よまぬ", "読む"), ("走らなくって", "走る"), ("せぬ", "する")]:
            t = label(text, lemma)
            row = dict(id=1, text=text)
            reasons = rules.inspect_target(row, t)
            self.assertEqual(t["polarity"], "negative")
            with self.assertRaisesRegex(ValueError, "Dropped negative"):
                pipeline["decision"](
                    (row, t, reasons),
                    dict(lemma=text, readings=["よむ"], glosses=["read"], reason="changed"),
                    [],
                )
        for text, lemma in [("しぬ", "死ぬ"), ("いぬ", "犬"), ("ねー", "ね")]:
            t = label(text, lemma)
            rules.inspect_target(dict(text=text), t)
            self.assertNotIn("polarity", t)

    def test_ambiguous_negative_needs_independent_context_even_on_lexical_agreement(self):
        for text, lemma in [
            ("取れねー", "取る"),
            ("取れねぇ", "取る"),
            ("取らん", "取る"),
            ("ほかならない", "ほかならない"),
            ("見なくちゃ", "見る"),
        ]:
            t = label(text, lemma)
            reasons = rules.inspect_target(dict(text=text), t)
            self.assertIn("verify negative construction", reasons)
            self.assertNotIn("polarity", t)
        row = dict(id=1, text="取れねー")
        t = dict(label(row["text"], "取る"), readings=["とる"], glosses=["take"])
        task = (row, t, rules.inspect_target(row, t))
        lexical = dict(readings=["とる"], glosses=["take"], reason="verb")
        with self.assertRaisesRegex(ValueError, "Missing meaning in context"):
            pipeline["decision"](task, lexical, [])
        resolved = pipeline["decision"](
            task,
            dict(
                lexical,
                polarity="negative",
                form="casual negative potential",
                meaningInContext="cannot take",
            ),
            [],
        )
        self.assertFalse(pipeline["corroborated"](task, resolved, []))

    def test_repeated_expression_across_episodes(self):
        rows = [
            dict(
                id=i,
                watchId=str(i),
                show="same",
                text="木",
                targets=[dict(label("木"), readings=["き"], glosses=[g])],
            )
            for i, g in enumerate(["tree", "wood"])
        ]
        self.assertEqual(len(list(rules.conflicts(rows))), 2)
        rows[0]["show"] = "other"
        self.assertFalse(list(rules.conflicts(rows)))

    def test_compound_readings_checked_in_different_sentences(self):
        rows = [
            dict(
                id=i,
                watchId=str(i),
                show="same",
                text=text,
                targets=[dict(label("人気"), readings=[rd], glosses=[gloss])],
            )
            for i, (text, rd, gloss) in enumerate(
                [("人気がある", "にんき", "popularity"), ("人気がない", "ひとけ", "presence")]
            )
        ]
        flagged = list(rules.conflicts(rows))
        self.assertEqual(len(flagged), 2)
        self.assertEqual(len(flagged[0][2]), 2)

    def test_legacy_reuse_requires_the_same_review_material(self):
        same = pipeline["same_reviews"]
        before = [("label", "ref", None)]
        current = [("label", "ref", {"packet": "hash", "votes": ["a", "b"]})]
        self.assertTrue(same(before, current, {"hash"}))
        self.assertFalse(same(before, current, {"different"}))
        self.assertFalse(same(current, [("label", "ref", {"votes": ["a", "c"]})], set()))
