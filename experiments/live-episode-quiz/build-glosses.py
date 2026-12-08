"""Build shared JMdict lookup shards from a general-purpose dictionary archive."""

import argparse
import json
from collections import defaultdict
from pathlib import Path
from unicodedata import normalize

import jaconv

from yomiru.translation import digest
from yomiru.vocabulary import simplified_entries


def build(archive, output):
    output.mkdir()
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
    args = parser.parse_args()
    build(args.archive, args.output)
