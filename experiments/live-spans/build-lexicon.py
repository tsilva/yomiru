"""Compile a browser lookup index from a general JMdict Simplified archive."""

import argparse
import csv
import json
import unicodedata
from collections import defaultdict
from pathlib import Path

from yomiru.vocabulary import simplified_entries

# Keep in sync with the positional constants in lexicon.mjs.
(
    WORD, COMMON, EXPRESSION, FUNCTION, ICHIDAN, GODAN, IKU, SURU, KURU,
    ADJECTIVE, VERBAL_NOUN, COUNTER, PREFIX, SUFFIX, ADJECTIVAL_NOUN,
) = (1 << bit for bit in range(15))


def classes(tags):
    flags = 0
    for tag in tags:
        if tag == "exp":
            flags |= EXPRESSION
        elif tag in {"prt", "aux", "aux-v", "aux-adj", "pref", "suf", "cop", "ctr"}:
            flags |= FUNCTION
        else:
            flags |= WORD
        if tag.startswith("v1"):
            flags |= ICHIDAN
        elif tag == "v5k-s":
            flags |= IKU
        elif tag.startswith("v5"):
            flags |= GODAN
        elif tag in {"vs-i", "vs-s"}:
            flags |= SURU
        elif tag == "vs":
            flags |= VERBAL_NOUN
        elif tag == "vk":
            flags |= KURU
        elif tag == "adj-i":
            flags |= ADJECTIVE
        elif tag == "ctr":
            flags |= COUNTER
        elif tag == "pref":
            flags |= PREFIX
        elif tag == "suf":
            flags |= SUFFIX
        elif tag in {"adj-na", "adj-no"}:
            flags |= ADJECTIVAL_NOUN
    return flags


def compile_index(entries, frequencies=None):
    forms = defaultdict(int)
    for entry in entries:
        senses = []
        tags = []
        for sense in entry["sense"]:
            tags = sense["partOfSpeech"] or tags
            senses.append((classes(tags), sense["appliesToKanji"], sense["appliesToKana"]))
        for field in ("kanji", "kana"):
            for form in entry[field]:
                spelling = form["text"]
                flags = 0
                for category, kanji, kana in senses:
                    applicable = kanji if field == "kanji" else kana
                    if "*" in applicable or spelling in applicable:
                        flags |= category
                if flags:
                    forms[unicodedata.normalize("NFKC", spelling)] |= flags | (
                        COMMON if form["common"] else 0
                    )
    for form, flags in forms.items():
        forms[form] = flags | ((frequencies or {}).get(form, 0) << 15)
    return {"version": 1, "forms": dict(forms)}


def frequency_bands(path):
    with path.open(encoding="utf-8", newline="") as source:
        rows = csv.DictReader(source, delimiter="\t")
        return {
            unicodedata.normalize("NFKC", row["lemma"]): (
                3 if rank <= 500 else 2 if rank <= 3000 else 1
            )
            for row in rows
            if (rank := int(row["rank"])) <= 12_000
        }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dictionary", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--frequency", type=Path, help="Optional Shiberu lemma frequency TSV")
    args = parser.parse_args()
    frequencies = frequency_bands(args.frequency) if args.frequency else None
    index = compile_index(simplified_entries(args.dictionary), frequencies)
    with args.output.open("x", encoding="utf-8") as output:
        json.dump(index, output, ensure_ascii=False, separators=(",", ":"))


if __name__ == "__main__":
    main()
