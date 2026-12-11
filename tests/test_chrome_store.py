import json
import runpy
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

SOURCE = Path(__file__).resolve().parents[1] / "experiments" / "live-episode-quiz"
PACKAGER = runpy.run_path(str(SOURCE / "package-chrome.py"))


class ChromeStoreTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.stage = Path(temp.name) / "stage"
        self.archive = Path(temp.name) / "candidate.zip"
        self.manifest = json.loads((SOURCE / "netflix-manifest.json").read_text())
        self.put("manifest.json", json.dumps(self.manifest))
        self.put("quiz/netflix-worker.mjs")
        self.put("quiz/netflix.js")
        for folder, files in PACKAGER["DICTIONARY"].items():
            for name in files:
                self.put(f"assets/{folder}/{name}")

    def put(self, name, data="fixture"):
        path = self.stage / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(data)

    def test_root_manifest_and_reproducible_zip(self):
        self.put("assets/gloss/mastery/1234.json", "{}")
        self.put("assets/gloss/senses/manifest.json", '{"version":1}')
        self.put("assets/gloss/senses/4e00.json", "{}")
        PACKAGER["package"](self.stage, self.archive)
        with ZipFile(self.archive) as archive:
            self.assertEqual(json.loads(archive.read("manifest.json")), self.manifest)
            self.assertIn("assets/gloss/mastery/1234.json", archive.namelist())
            self.assertIn("assets/gloss/senses/manifest.json", archive.namelist())
            self.assertIn("assets/gloss/senses/4e00.json", archive.namelist())
        second = self.archive.with_name("second.zip")
        PACKAGER["package"](self.stage, second)
        self.assertEqual(self.archive.read_bytes(), second.read_bytes())

    def test_rejects_local_worker_or_loopback_permissions(self):
        self.manifest["background"]["service_worker"] = "quiz/netflix-local-worker.mjs"
        self.put("manifest.json", json.dumps(self.manifest))
        with self.assertRaisesRegex(ValueError, "store worker"):
            PACKAGER["package"](self.stage, self.archive)
        self.manifest["background"]["service_worker"] = "quiz/netflix-worker.mjs"
        self.manifest["host_permissions"] = ["http://127.0.0.1/*"]
        self.put("manifest.json", json.dumps(self.manifest))
        with self.assertRaisesRegex(ValueError, "hosted chat"):
            PACKAGER["package"](self.stage, self.archive)

    def test_rejects_archive_export_and_stray_files_even_when_unreferenced(self):
        for name, content in (
            ("quiz/netflix-capture.mjs", ""),
            ("quiz/netflix-local.js", ""),
            ("quiz/netflix-reference.js", ""),
            ("quiz/reference-data.js", ""),
            ("quiz/other.js", "globalThis.yomiruReferenceRows = {}"),
            ("quiz/other.js", "const flag = 'yomiru-span-audit'"),
            ("quiz/other.js", "indexedDB.open('yomiru-netflix-captures')"),
            ("assets/gloss/notes.json", "{}"),
        ):
            with self.subTest(name=name, content=content):
                self.put(name, content)
                with self.assertRaisesRegex(ValueError, "Local capture|Unexpected glossary"):
                    PACKAGER["package"](self.stage, self.archive)
                (self.stage / name).unlink()
                self.archive.unlink(missing_ok=True)
