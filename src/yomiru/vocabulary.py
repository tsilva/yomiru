"""Build Japanese vocabulary identities and read the JMdict source."""

import hashlib
import json
import re
import tarfile
from pathlib import Path

import cutlet
import jaconv
import unidic_lite

from yomiru.japanese import source_forms
from yomiru.study_vocabulary import excluded_use, speaker_names

ANALYSIS = "unidic-lite-1.0.8-words-v4"
ATTRIBUTION = {
    "name": "JMdict / EDRDG", "url": "https://www.edrdg.org/edrdg/licence.html",
    "copyright": "James William BREEN and the Electronic Dictionary Research and Development Group",
    "license": "CC BY-SA 4.0", "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0/",
}


def simplified_entries(path):
    """Stream the publisher's line-oriented JSON archive without extracting files."""
    if path.is_symlink() or not path.is_file() or path.stat().st_size > 32 * 1024 * 1024:
        raise ValueError("Supply a regular JMdict archive below 32 MiB")
    with tarfile.open(path, "r:gz") as archive:
        members = archive.getmembers()
        if len(members) != 1 or not members[0].isfile() or members[0].size > 160 * 1024 * 1024:
            raise ValueError("Expected one bounded JMdict simplified JSON file")
        with archive.extractfile(members[0]) as stream:
            for line in stream:
                if len(line) > 2 * 1024 * 1024:
                    raise ValueError("JMdict entry exceeds 2 MiB")
                if not line.startswith(b'{"id":'):
                    continue
                entry, _ = json.JSONDecoder().raw_decode(line.decode())
                yield entry


def digest(value) -> str:
    return hashlib.sha256(json.dumps(
        value, ensure_ascii=False, sort_keys=True, separators=(",", ":")
    ).encode()).hexdigest()


def extract_words(rows: list[dict]) -> list[dict]:
    return analyze_words(rows)[0]


def analyze_words(
    rows: list[dict], *, capture_positions: bool = False, excluded_spans=None,
) -> tuple[list[dict], list[dict]]:
    """Use the same token identities for vocabulary and archived cue positions."""
    def valid(value):
        return value if value and value != "*" else None

    dictionary = Path(unidic_lite.DICDIR)
    romanizer = cutlet.Cutlet(
        use_foreign_spelling=False, ensure_ascii=False,
        mecab_args=f'-d "{dictionary}" -r "{dictionary / "mecabrc"}"',
    )
    romanizer.use_wo = False
    words = {}
    cues = []
    speakers = speaker_names(rows)
    # Speaker annotations also contain roles and sound labels. Only use those
    # spellings for automatic disambiguation when dialogue corroborates a name.
    recurring_names = set()
    if speakers:
        for row in rows:
            written, _ = source_forms(row["japanese"])
            if any(label in written for label in speakers - recurring_names):
                recurring_names.update(
                    token.surface for token in romanizer.tagger(written)
                    if token.surface in speakers and token.feature.pos2 == "固有名詞"
                )
    pending = {cue: set(spans) for cue, spans in (excluded_spans or {}).items()}
    for row in rows:
        written, _ = source_forms(row["japanese"])
        # Romanization parses again with the same tagger. Snapshot all features
        # first: its next parse invalidates the previous native token nodes.
        tokens = [(token.surface, token.feature) for token in romanizer.tagger(written)]
        positions = []
        cursor = 0
        reviewed = pending.get(row["id"])
        for surface, feature in tokens:
            start = written.find(surface, cursor)
            if start < 0:
                raise ValueError(f"Token does not match source cue {row['id']}")
            cursor = start + len(surface)
            if capture_positions:
                positions.append([start, cursor, None])
            span = (start, cursor)
            if reviewed and span in reviewed:
                reviewed.remove(span)
                continue
            if feature.pos1 in {"補助記号", "記号", "空白"} or not re.search(
                r"[\w一-龯ぁ-ヿ]", surface
            ):
                continue
            if excluded_use(surface, feature, written, start, cursor, recurring_names):
                continue
            lemma = valid(feature.lemma) or valid(feature.orthBase) or surface
            # UniDic distinguishes lexemes such as パン-pao; keep that identity,
            # while showing the ordinary written dictionary form to the learner.
            word = lemma.split("-")[0]
            reading = jaconv.kata2hira(
                valid(feature.lForm) or valid(feature.kanaBase) or valid(feature.kana) or surface
            )
            pos = "/".join(p for p in (feature.pos1, feature.pos2) if p and p != "*")
            key = "ja-" + digest([lemma, valid(feature.lForm) or reading, pos])
            if capture_positions:
                positions[-1][2] = key
            if key not in words:
                words[key] = {
                    "id": key, "word": word, "reading": reading,
                    "romaji": romanizer.romaji(reading), "pos": pos,
                    "aliases": list(dict.fromkeys([word, valid(feature.orthBase) or surface])),
                    "forms": [], "count": 0, "meanings": {}, "examples": [],
                }
            entry = words[key]
            for alias in (word, valid(feature.orthBase) or surface):
                if alias not in entry["aliases"]:
                    entry["aliases"].append(alias)
            entry["count"] += 1
            if surface not in entry["forms"]:
                entry["forms"].append(surface)
            if kana := valid(feature.kana):
                form_reading = jaconv.kata2hira(kana)
                # Kana spellings already supply a reading in the browser.
                if form_reading != jaconv.kata2hira(surface):
                    form_readings = entry.setdefault("formReadings", [])
                    if form_reading not in form_readings:
                        form_readings.append(form_reading)
            if len(entry["examples"]) < 2 and not any(
                e["cue"] == row["id"] for e in entry["examples"]
            ):
                entry["examples"].append({
                    "cue": row["id"], "start": row["start"], "offset": start, "japanese": written,
                })
        if capture_positions:
            cues.append({"id": row["id"], "start": row["start"], "end": row["end"],
                         "text": written, "tokens": positions,
                         **({"japanese": row["japanese"]} if row["japanese"] != written else {})})
    if any(pending.values()):
        raise ValueError("A reviewed exclusion did not match the exact source token")
    return sorted(words.values(), key=lambda w: w["id"]), cues
