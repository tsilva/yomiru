"""Build shared JMdict lookup shards from a general-purpose dictionary archive."""

import argparse
import hashlib
import json
from collections import defaultdict
from pathlib import Path
from unicodedata import normalize

import jaconv

from yomiru.vocabulary import digest, simplified_entries


def sense_classes(tags):
    for tag in tags:
        if tag.startswith("v5"):
            yield "Godan verb"
        elif tag.startswith("v1"):
            yield "Ichidan verb"
        elif tag in {"adj-i", "adj-ix", "adj-ku", "adj-shiku"}:
            yield "I-adjective"
        elif tag in {"pn", "adj-na", "int"}:
            yield {"pn": "Pronoun", "adj-na": "Na-adjective", "int": "Interjection"}[tag]


def build_senses(archive, output):
    """Keep distinct POS readings only for ambiguous kana forms."""
    candidates = defaultdict(dict)
    seen = set()
    ambiguous = set()
    for entry in simplified_entries(archive):
        for variant in entry["kana"]:
            word = variant["text"]
            if word in seen:
                ambiguous.add(word)
            seen.add(word)
            for sense in entry["sense"]:
                scope = sense["appliesToKana"]
                if "*" not in scope and word not in scope:
                    continue
                glosses = [g["text"] for g in sense["gloss"] if g["lang"] == "eng"][:3]
                if not glosses:
                    continue
                for kind in sense_classes(sense["partOfSpeech"]):
                    if kind.endswith("verb") and not glosses[0].startswith("to "):
                        continue
                    choices = candidates[word]
                    common = bool(variant.get("common"))
                    if kind not in choices or (common and not choices[kind][0]):
                        choices[kind] = common, glosses
    index = {
        word: {kind: glosses for kind, (_, glosses) in choices.items()}
        for word, choices in candidates.items() if word in ambiguous
    }
    (output / "by-pos.json").write_text(
        json.dumps(index, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
    )


def build_lookup_senses(archive, output):
    """Preserve each qualified sense, including the dictionary's usage conditions."""
    target = output / "senses"
    target.mkdir()
    shards = defaultdict(dict)
    for entry in simplified_entries(archive):
        entry_id = int(entry["id"])
        kanji_forms = [form["text"] for form in entry["kanji"]]
        parts_of_speech = []
        for ordinal, sense in enumerate(entry["sense"], 1):
            parts_of_speech = sense["partOfSpeech"] or parts_of_speech
            glosses = list(dict.fromkeys(gloss["text"] for gloss in sense["gloss"]
                                         if gloss["lang"] == "eng" and gloss["text"]))
            if not glosses:
                continue
            kana_scope = sense["appliesToKana"]
            kanji_scope = sense["appliesToKanji"]
            for variant in entry["kana"]:
                kana = variant["text"]
                if not kana or ("*" not in kana_scope and kana not in kana_scope):
                    continue
                reading = jaconv.kata2hira(normalize("NFKC", kana))
                restrictions = variant["appliesToKanji"]
                forms = [kana, *(form for form in kanji_forms
                                 if ("*" in restrictions or form in restrictions)
                                 and ("*" in kanji_scope or form in kanji_scope))]
                row = [f"{entry_id}.{ordinal}", reading, ",".join(parts_of_speech), glosses[:3],
                       sense["info"], sense["field"], sense["misc"], sense["dialect"]]
                for form in forms:
                    spelling = jaconv.kata2hira(normalize("NFKC", form))
                    if spelling:
                        shards[ord(spelling[0])].setdefault(spelling, {})[(row[0], reading)] = row
    for code, values in shards.items():
        (target / f"{code:x}.json").write_text(
            json.dumps({word: list(rows.values()) for word, rows in values.items()},
                       ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
        )
    with archive.open("rb") as stream:
        sha256 = hashlib.file_digest(stream, "sha256").hexdigest()
    (target / "manifest.json").write_text(json.dumps({
        "version": 1, "archiveSha256": sha256, "source": "JMdict / EDRDG",
        "license": "https://www.edrdg.org/edrdg/licence.html",
    }) + "\n", encoding="utf-8")


def build(archive, output):
    output.mkdir()
    build_senses(archive, output)
    build_lookup_senses(archive, output)
    (output / "mastery").mkdir()
    shards = defaultdict(dict)
    identities = defaultdict(dict)
    for entry in simplified_entries(archive):
        entry_id = int(entry["id"])
        for field in ("kana", "kanji"):
            restriction = "appliesToKana" if field == "kana" else "appliesToKanji"
            for form in entry[field]:
                text = form["text"]
                if not text:
                    continue
                terms = shards[ord(text[0])].setdefault(text, [])
                for sense in entry["sense"]:
                    limit = sense[restriction]
                    if "*" not in limit and text not in limit:
                        continue
                    for gloss in sense["gloss"][:2]:
                        meaning = gloss["text"]
                        if len(terms) < 4 and len(meaning) <= 120 and meaning not in terms:
                            terms.append(meaning)
        for variant in entry["kana"]:
            kana = variant["text"]
            reading = jaconv.kata2hira(normalize("NFKC", kana))
            restrictions = variant["appliesToKanji"]
            word_id = "ja-" + digest(["jmdict", entry_id, reading])
            forms = [kana, *(form["text"] for form in entry["kanji"]
                              if "*" in restrictions or form["text"] in restrictions)]
            for form in forms:
                if not form or not reading:
                    continue
                written = normalize("NFKC", form)
                readings = identities[ord(written[0])].setdefault(written, {})
                qualified = readings.setdefault(reading, {})
                for sense in entry["sense"]:
                    kanji_scope = sense["appliesToKanji"]
                    kana_scope = sense["appliesToKana"]
                    if ("*" not in kana_scope and kana not in kana_scope) or (
                        form != kana and "*" not in kanji_scope and form not in kanji_scope
                    ):
                        continue
                    glosses = [gloss["text"] for gloss in sense["gloss"] if gloss["lang"] == "eng"]
                    if glosses:
                        qualified.setdefault(word_id, {}).update(dict.fromkeys(glosses))
    for code, values in shards.items():
        (output / f"{code:x}.json").write_text(
            json.dumps(values, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
        )
    for code, values in identities.items():
        index = {}
        for written, readings in values.items():
            for reading, candidates in readings.items():
                if len(candidates) == 1:
                    word_id, glosses = next(iter(candidates.items()))
                    index.setdefault(written, {})[reading] = [word_id, list(glosses)]
        (output / "mastery" / f"{code:x}.json").write_text(
            json.dumps(index, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("output", type=Path)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--senses-only", action="store_true")
    modes.add_argument("--lookup-senses-only", action="store_true")
    args = parser.parse_args()
    if args.lookup_senses_only:
        build_lookup_senses(args.archive, args.output)
    else:
        (build_senses if args.senses_only else build)(args.archive, args.output)
