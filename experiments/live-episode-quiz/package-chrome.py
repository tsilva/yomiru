"""Package the fresh store stage only. Never zip the installed extension."""

import hashlib
import json
import re
import sys
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

# Only these trees are copied recursively from prepared inputs by stage-netflix.
DICTIONARY = {
    "ipadic": {
        "char_def.bin", "dict.trie", "dict.vals", "dict.valsidx", "dict.words",
        "dict.wordsidx", "matrix.mtx", "metadata.json", "NOTICE.txt", "unk.bin",
    },
    "wasm": {"LICENSE", "lindera_wasm.js", "lindera_wasm_bg.wasm"},
}
LOCAL_ONLY = (
    b"netflix-reference", b"reference-data", b"yomiruReferenceRows",
    b"netflix-capture", b"netflix-local", b"yomiru-span-audit",
    b"live-quiz-audit-export", b"Export Japanese cues", b"ja-annotated.json",
)


def package(stage: Path, output: Path) -> None:
    manifest = json.loads((stage / "manifest.json").read_text())
    if (manifest["background"]["service_worker"] != "quiz/netflix-worker.mjs"
            or manifest["host_permissions"] != ["https://yomiru.tsilva.eu/*"]):
        raise ValueError("Expected the store worker and hosted chat permissions")
    required = {f"assets/{folder}/{name}" for folder, names in DICTIONARY.items() for name in names}
    with ZipFile(output, "x") as archive:
        for path in sorted(stage.rglob("*")):
            name = path.relative_to(stage).as_posix()
            if path.is_symlink():
                raise ValueError(f"Unexpected symlink in store build: {name}")
            if path.is_dir():
                continue
            if name.startswith(("assets/ipadic/", "assets/wasm/")) and name not in required:
                raise ValueError(f"Unexpected dictionary file: {name}")
            if name.startswith("assets/gloss/") and not re.fullmatch(
                r"assets/gloss/((mastery/|senses/)?[a-f0-9]+|by-pos|senses/manifest)\.json", name
            ):
                raise ValueError(f"Unexpected glossary file: {name}")
            if name.startswith("icons/") and name not in manifest["icons"].values():
                raise ValueError(f"Unexpected icon: {name}")
            data = path.read_bytes()
            code = path.suffix in {".js", ".mjs", ".css"} or name == "manifest.json"
            if any(marker in name.encode() or (code and marker in data) for marker in LOCAL_ONLY):
                raise ValueError(f"Local capture or export code in store build: {name}")
            archive.writestr(ZipInfo(name), data, compress_type=ZIP_DEFLATED)
    with ZipFile(output) as archive:
        missing = required.difference(archive.namelist())
        if missing or archive.testzip() or json.loads(archive.read("manifest.json")) != manifest:
            raise ValueError(f"Invalid store archive. Missing assets: {sorted(missing)}")
    with output.open("rb") as stream:
        print(f"SHA-256 {hashlib.file_digest(stream, 'sha256').hexdigest()}")


if __name__ == "__main__":
    package(Path(sys.argv[1]), Path(sys.argv[2]))
