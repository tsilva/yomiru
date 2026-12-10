# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["dfindexeddb==20260210"]
# [tool.uv]
# exclude-newer = "24 hours"
# ///

"""Import fresh captures from Yomiru's unpacked extension into a private corpus."""

import argparse
import hashlib
import json
import os
import re
import subprocess
import tempfile
from pathlib import Path

from dfindexeddb.indexeddb.chromium import blink, record, v8
from dfindexeddb.indexeddb.types import JSArray
from dfindexeddb.leveldb.record import FolderReader, LevelDBRecord

ROOT = Path(__file__).resolve().parents[2]
CAPTURES = ROOT / ".local/parser-research/captures"
CHROME = Path.home() / "Library/Application Support/Google/Chrome"


def local_database(profile):
    extension = ROOT / ".local/chrome-extension"
    manifest = json.loads((extension / "manifest.json").read_text())
    if manifest.get("name") != "Yomiru" or "key" in manifest:
        raise ValueError("Expected the path-identified unpacked Yomiru bundle")
    digest = hashlib.sha256(os.fsencode(extension)).hexdigest()[:32]
    extension_id = digest.translate(str.maketrans("0123456789abcdef", "abcdefghijklmnop"))
    data = CHROME / profile / "IndexedDB"
    path = data / f"chrome-extension_{extension_id}_0.indexeddb.leveldb"
    if not path.is_dir() or path.resolve() != path:
        raise ValueError("Yomiru IndexedDB is missing in the selected Chrome profile")
    return path


def file_stamp(path):
    stat = path.stat()
    return stat.st_ino, stat.st_size, stat.st_mtime_ns


def manifest_snapshot(path):
    current = path / "CURRENT"
    current_stamp = file_stamp(current)
    manifest = path / current.read_text().strip()
    manifest_stamp = file_stamp(manifest)
    version = FolderReader(path).GetLatestVersion()
    tables = [path / name for level in version.active_files.values() for name in level]
    logs = [path / name for name in (version.current_log,) if name]
    return {
        current: current_stamp,
        manifest: manifest_stamp,
        **{entry: file_stamp(entry) for entry in (*tables, *logs)},
    }


def current_records(files):
    records = {}
    for path in files:
        if path.suffix not in {".ldb", ".log", ".sst"}:
            continue
        for item in LevelDBRecord.FromFile(path):
            entry = item.record
            old = records.get(entry.key)
            if old is None or old.sequence_number < entry.sequence_number:
                records[entry.key] = entry
    return [
        (record.IndexedDbKey.FromBytes(key), entry.value)
        for key, entry in records.items()
        if entry.record_type == 1
    ]


def store_records(records):
    (database,) = (
        key.ParseValue(value)
        for key, value in records
        if isinstance(key, record.DatabaseNameKey)
        and key.database_name == "yomiru-netflix-captures"
    )
    (store,) = (
        key.ParseValue(value)
        for key, value in records
        if isinstance(key, record.ObjectStoreNamesKey)
        and key.key_prefix.database_id == database
        and key.object_store_name == "episodes"
    )
    return database, [
        (key, value)
        for key, value in records
        if (key.key_prefix.database_id, key.key_prefix.object_store_id) == (database, store)
    ]


def json_value(value):
    if isinstance(value, JSArray) and not value.properties:
        return [json_value(item) for item in value.values]
    if isinstance(value, dict):
        return {key: json_value(item) for key, item in value.items()}
    if value is None or isinstance(value, (str, bool, int, float)):
        return value
    raise ValueError("Capture contains an unsupported value type")


def checked_capture(value, watch_id):
    capture = json_value(value)
    if (
        not isinstance(capture, dict)
        or capture.get("version") != 2
        or capture.get("source") != {"provider": "netflix", "watchId": watch_id}
        or not isinstance(capture.get("rawJapanese"), str)
        or not capture["rawJapanese"].strip()
        or not isinstance(capture.get("cues"), list)
        or not capture["cues"]
    ):
        raise ValueError(f"Invalid capture for Netflix watch ID {watch_id}")
    return capture


def read_missing(path, files):
    database, records = store_records(current_records(files))
    blobs = {
        key.user_key.value: key.ParseValue(raw)
        for key, raw in records
        if isinstance(key, record.BlobEntryKey)
    }
    skipped = 0
    pending = {}
    for key, raw in records:
        if not isinstance(key, record.ObjectStoreDataKey):
            continue
        watch_id = key.encoded_user_key.value
        if not isinstance(watch_id, str) or not re.fullmatch(r"[0-9]{1,20}", watch_id):
            raise ValueError("Invalid Netflix watch ID in IndexedDB")
        target = CAPTURES / f"netflix-{watch_id}-ja-annotated.json"
        if target.is_symlink():
            raise ValueError(f"Unexpected symlink at capture destination: {target.name}")
        if target.exists():
            existing = json.loads(target.read_text())
            if existing.get("source") != {"provider": "netflix", "watchId": watch_id}:
                raise ValueError(f"Existing capture does not match {target.name}")
            skipped += 1
            continue
        row = key.ParseValue(raw)
        value = row.value
        if row.blob_offset is not None:
            entry = blobs[watch_id].entries[row.blob_offset]
            reader = record.BlobFolderReader(path.with_suffix(".blob"))
            _, payload = reader.ReadBlob(database, entry.blob_number)
            if len(payload) != row.blob_size:
                raise ValueError(f"Incomplete subtitle capture blob for {watch_id}")
            value = blink.V8ScriptValueDecoder.FromBytes(payload)
        pending[target] = checked_capture(value, watch_id)
    return pending, skipped


def read_stable(path):
    for _ in range(3):
        try:
            before = manifest_snapshot(path)
            captures = read_missing(path, before)
            if before == manifest_snapshot(path):
                return captures
        except FileNotFoundError:
            continue  # Chrome may rotate the write log or compact a table.
    raise ValueError("Yomiru IndexedDB changed during import. Retry after playback settles.")


def write_new(path, capture):
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent) as temp:
        json.dump(capture, temp, ensure_ascii=False, indent=2, allow_nan=False)
        temp.write("\n")
        temp.flush()
        try:
            os.link(temp.name, path)
        except FileExistsError:
            return False
    return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--profile", default="Default", help="Chrome directory name, such as Default or Profile 1"
    )
    args = parser.parse_args()
    if not re.fullmatch(r"Default|Profile [0-9]+", args.profile):
        parser.error("Choose Default or a specific Profile <number> directory")
    if CAPTURES.resolve() != CAPTURES:
        parser.error("Capture directory must be inside this checkout without symlinks")

    subprocess.run(
        ["git", "check-ignore", "-q", "--", str(CAPTURES / "probe.json")], cwd=ROOT, check=True
    )
    tracked = subprocess.check_output(["git", "ls-files", "--", str(CAPTURES)], cwd=ROOT)
    if tracked:
        parser.error("The capture directory contains tracked files")

    # V8 v16 changed buffer lengths, while Yomiru stores plain JSON-compatible data.
    # The pinned decoder understands the types used here but rejects this header by default.
    v8.ValueDeserializer.LATEST_VERSION = max(v8.ValueDeserializer.LATEST_VERSION, 16)
    pending, skipped = read_stable(local_database(args.profile))
    CAPTURES.mkdir(parents=True, exist_ok=True, mode=0o700)
    for path, capture in sorted(pending.items()):
        if write_new(path, capture):
            print(f"Imported Netflix {capture['source']['watchId']} ({len(capture['cues'])} cues)")
        else:
            skipped += 1
    print(f"Already present: {skipped}")


if __name__ == "__main__":
    main()
