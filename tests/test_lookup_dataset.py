import importlib.util
import io
import json
import tarfile
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "experiments/live-episode-quiz/lookup-dataset.py"
SPEC = importlib.util.spec_from_file_location("lookup_dataset", SCRIPT)
dataset = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(dataset)


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    data = dataset.compact(value)
    path.write_bytes(data)
    return dataset.digest(data)


class LookupDatasetTest(unittest.TestCase):
    def test_normalizes_display_marks_in_reviewed_readings(self):
        examples = [
            ("ｶｰﾗ･ｽﾐｽ", "カーラ・スミス", "カーラ・スミス", "かーらすみす"),
            ("ーにたよらず", "に頼らず", "旧式の機器に頼らず", "にたよらず"),
            ("ーほしの", "ーほしの", "ーほしの", "ーほしの"),
            ("ーことり", "青い鳥", "青い鳥", "ーことり"),
        ]
        for reading, lemma, text, expected in examples:
            with self.subTest(reading=reading, lemma=lemma):
                self.assertEqual(
                    dataset.normalize_lookup_reading(reading, {"lemma": lemma, "text": text}),
                    expected,
                )
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "review.tsv"
            path.write_text("1.1\tひかり・いえ\t123.1/ひかりいえ\n", encoding="utf-8")
            reviewed = dataset.review_rows(path, {"1.1"})["1.1"]
            self.assertEqual(reviewed["readings"], ["ひかりいえ"])
            self.assertEqual(reviewed["tokens"], ["123.1/ひかりいえ"])

    def test_dictionary_citation_can_preserve_the_spoken_variant(self):
        examples = [
            ("駄目なんじゃ", "駄目なのだ", "だめなのだ", "だめなのだ"),
            ("何してんだ", "何しているのだ", "なにしているのだ", "なにしているのだ"),
            ("やるんだ", "やるのだ", "やるんだ", "やるのだ"),
            ("電話します", "電話する", "でんわします", "でんわする"),
        ]
        for surface, lemma, citation_reading, lookup_reading in examples:
            with self.subTest(lemma=lemma):
                span = {"id": "1.1", "text": surface, "lemma": lemma}
                review = {"tokens": ["123.1/" + citation_reading], "readings": [lookup_reading]}
                self.assertEqual(dataset.paired_choices(review, span), {("123.1", lookup_reading)})

    def test_conflicting_pairs_keep_only_independently_agreed_axes(self):
        span = {"id": "1.1", "start": 0, "end": 1, "lemma": "例", "text": "例"}
        left = {"readings": ["あ", "い"], "tokens": ["123.1/あ", "123.2/い"], "choice": "citation"}
        right = left | {"tokens": ["123.1/い", "123.2/あ"]}
        result = dataset.consensus(
            span, span, left, right, {"123.1": ["あ", "い"], "123.2": ["あ", "い"]}
        )
        self.assertEqual(result["readings"], ["あ", "い"])
        self.assertEqual(result["senses"], ["123.1", "123.2"])
        self.assertNotIn("accepted", result)

    def test_build_only_open_partitions_and_pin_identity(self):
        with tempfile.TemporaryDirectory() as directory:
            research = Path(directory)
            frozen = research / "round"
            packets = research / "packets"
            packets.mkdir()
            span = {"lemma": "山", "text": "山", "start": 0, "end": 1}
            cases = [{"row": {"id": 1, "text": "山"}, "status": "reviewed", "labels": [span]}]
            report = {
                "revision": "spans",
                "groups": [
                    {"split": split, "show": split, "counts": {"cues": 1}}
                    for split in (*dataset.PARTITIONS, "test")
                ],
                "sources": [{"show": split} for split in (*dataset.PARTITIONS, "test")],
            }
            pins = {
                split: write_json(frozen / projection, cases)
                for split, projection in dataset.PARTITIONS.items()
            }
            pins["benchmark"] = write_json(frozen / "private/benchmark.json", report)
            pins["test"] = "untouched"
            write_json(frozen / "private/inputs.json", pins)
            archive = research / "dictionary.tgz"
            entry = dataset.compact(
                {
                    "id": "123",
                    "kana": [{"text": "やま"}],
                    "sense": [{"appliesToKana": ["*"]}, {"appliesToKana": ["*"]}],
                }
            )
            with tarfile.open(archive, "w:gz") as tar:
                member = tarfile.TarInfo("dictionary.json")
                member.size = len(entry)
                tar.addfile(member, io.BytesIO(entry))
            write_json(
                packets / "cues.json", [{"id": 1, "text": "山", "spans": [span | {"id": "1.1"}]}]
            )
            for lane in ["one.tsv", "two.tsv"]:
                (packets / lane).write_text("1.1\tやま\t123.1/やま\n", encoding="utf-8")
            rubric = dataset.RUBRIC.read_bytes()
            (packets / "rubric.md").write_bytes(rubric)
            pack = {
                "version": 1,
                "spanRevision": "spans",
                "dictionarySha256": dataset.digest(archive.read_bytes()),
                "partition": "validation",
                "cues": "cues.json",
                "rowMap": {"1": 1},
                "rubric": "rubric.md",
                "rubricSha256": dataset.digest(rubric),
                "reviewers": ["one.tsv", "two.tsv"],
            }
            path = packets / "example.pack.json"
            write_json(path, pack)
            output = research / "lookup-benchmarks"
            built, manifest = dataset.build(frozen, packets, archive, output)
            self.assertEqual(dataset.build(frozen, packets, archive, output)[0], built)
            self.assertFalse((built / "test.json").exists())
            dev = json.loads((built / "development.json").read_bytes())
            validation = json.loads((built / "validation.json").read_bytes())
            self.assertEqual(dev["cases"][0]["labels"], [span])
            self.assertEqual(dev["referenceReadings"], {})
            self.assertEqual(
                validation["cases"][0]["lookups"][0]["accepted"], [{"senseId": "123.1"}]
            )
            self.assertEqual(validation["referenceReadings"], {"123.1": "やま"})
            self.assertEqual(
                manifest["partitions"]["development"]["coverage"]["total"]["pending"], 1
            )
            with self.assertRaisesRegex(ValueError, "Unreviewed lookup spans"):
                dataset.build(frozen, packets, archive, output, require_complete=True)
            # Only the development adjudicator gets the original disputed pairs.
            self.assertFalse((built / "development-evidence.json").exists())
            write_json(path, pack | {"partition": "development"})
            (packets / "two.tsv").write_text("1.1\tやま\t123.2/やま\n", encoding="utf-8")
            dev_path, meta = dataset.build(frozen, packets, archive, output)
            evidence = dataset.checked(
                dev_path / "development-evidence.json", meta["developmentEvidenceSha256"]
            )
            votes = evidence["1:0:1"]["votes"]
            self.assertEqual(
                [v["pairs"] for v in votes], [[["123.1", "やま"]], [["123.2", "やま"]]]
            )
            write_json(path, pack)
            (packets / "two.tsv").write_text("1.1\tやま\t123.1/やま\n", encoding="utf-8")
            # A cue can be reviewed in parts when each packet owns different lookup boundaries.
            second = {"lemma": "道", "text": "道", "start": 1, "end": 2}
            pair = [
                {"row": {"id": 1, "text": "山道"}, "status": "reviewed", "labels": [span, second]}
            ]
            pins["validation"] = write_json(frozen / dataset.PARTITIONS["validation"], pair)
            write_json(frozen / "private/inputs.json", pins)
            write_json(
                packets / "cues.json", [{"id": 1, "text": "山道", "spans": [span | {"id": "1.1"}]}]
            )
            write_json(
                packets / "other.json",
                [{"id": 1, "text": "山道", "spans": [second | {"id": "1.1"}]}],
            )
            for lane in ["three.tsv", "four.tsv"]:
                (packets / lane).write_text("1.1\tみち\tcustom\tA path.\n", encoding="utf-8")
            other = packets / "other.pack.json"
            write_json(other, pack | {"cues": "other.json", "reviewers": ["three.tsv", "four.tsv"]})
            built, manifest = dataset.build(frozen, packets, archive, output)
            self.assertEqual(
                manifest["partitions"]["validation"]["coverage"]["total"]["pending"], 0
            )
            write_json(other, pack | {"reviewers": ["three.tsv", "four.tsv"]})
            with self.assertRaisesRegex(ValueError, "same frozen lookup"):
                dataset.build(frozen, packets, archive, output)
            other.unlink()
            write_json(research / "current-benchmark.json", {"revision": "new-span-revision"})
            with self.assertRaisesRegex(ValueError, "active frozen span revision"):
                dataset.activate(research, built, manifest)
            write_json(research / "current-benchmark.json", {"revision": "spans"})
            dataset.activate(research, built, manifest)
            self.assertEqual(
                dataset.read(research / "current-lookup-benchmark.json")["revision"], built.name
            )
            (packets / "two.tsv").write_text("1.1\tやま\t123.2/やま\n", encoding="utf-8")
            correction = {
                "partition": "validation",
                "cueId": 1,
                "start": 0,
                "end": 1,
                "reviewedCitations": ["123.1/やま", "123.2/やま"],
                "citation": "123.2/やま",
                "reason": "The second sense fits the cue.",
            }
            adjudications = research / "adjudications.json"
            document = {
                "version": 1,
                "spanRevision": "spans",
                "dictionarySha256": pack["dictionarySha256"],
                "decisions": [correction],
            }
            digest = write_json(adjudications, document)
            resolved, receipt = dataset.build(
                frozen, packets, archive, output, adjudications=adjudications
            )
            ref = dataset.read(resolved / "validation.json")["cases"][0]["lookups"][0]
            self.assertEqual(ref["accepted"], [{"senseId": "123.2"}])
            self.assertEqual(ref["senseStatus"], "adjudicated")
            self.assertEqual(receipt["senseAdjudications"], {"sha256": digest, "count": 1})
            self.assertNotEqual(resolved, built)
            self.assertEqual((packets / "two.tsv").read_text(), "1.1\tやま\t123.2/やま\n")
            write_json(
                adjudications, document | {"decisions": [correction | {"citation": "123.3/やま"}]}
            )
            with self.assertRaisesRegex(ValueError, "differs from the frozen review"):
                dataset.build(frozen, packets, archive, output, adjudications=adjudications)
            write_json(
                adjudications, document | {"decisions": [correction | {"partition": "test"}]}
            )
            with self.assertRaisesRegex(ValueError, "Invalid sense adjudication"):
                dataset.build(frozen, packets, archive, output, adjudications=adjudications)
            write_json(path, pack | {"dictionarySha256": "wrong"})
            with self.assertRaisesRegex(ValueError, "different span revision or dictionary"):
                dataset.build(frozen, packets, archive, output)
