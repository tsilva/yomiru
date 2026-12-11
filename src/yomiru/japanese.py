"""Normalize Japanese source spelling and reading annotations."""

import re
import unicodedata

RUBY = re.compile(r"([一-龯々]+)[（(]([ぁ-ゖァ-ヺー]+)[）)]")
PARENTHESES = re.compile(r"[（(][^）)]*[）)]")


def source_forms(text: str) -> tuple[str, str]:
    written = RUBY.sub(r"\1", text)
    reading = RUBY.sub(r"\2", text)

    def clean(value: str) -> str:
        value = PARENTHESES.sub("", value)
        value = unicodedata.normalize("NFKC", value)
        return re.sub(r"\s+", " ", value).strip()

    return clean(written), clean(reading)
