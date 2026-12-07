"""Preserve source spelling separately from pronunciation-based display modes."""

import re
import unicodedata
from enum import StrEnum
from functools import cache

import cutlet
import jaconv


class Script(StrEnum):
    ROMAJI = "romaji"
    FURIGANA = "furigana"
    KANA = "kana"
    JAPANESE = "japanese"


RUBY = re.compile(r"([一-龯々]+)[（(]([ぁ-ゖァ-ヺー]+)[）)]")
PARENTHESES = re.compile(r"[（(][^）)]*[）)]")
KANJI = re.compile(r"[々〆〇〻㐀-䶿一-鿿豈-﫿\U00020000-\U0003FFFF]+")
KANA_RUN = re.compile(r"([ぁ-ゖゝゞァ-ヺヽヾー]+)")
KATAKANA = re.compile(r"[ァ-ヺヽヾ]")


def source_forms(text: str) -> tuple[str, str]:
    written = RUBY.sub(r"\1", text)
    reading = RUBY.sub(r"\2", text)

    def clean(value: str) -> str:
        value = PARENTHESES.sub("", value)
        value = unicodedata.normalize("NFKC", value)
        return re.sub(r"\s+", " ", value).strip()

    return clean(written), clean(reading)


def source_ruby_spans(text: str) -> dict[tuple[int, int], str]:
    written, _ = source_forms(text)
    marker = "\0"
    spans = {}
    if marker not in text:
        for match in RUBY.finditer(text):
            marked, _ = source_forms(
                text[:match.start()] + marker + match[1] + marker + text[match.end():]
            )
            parts = marked.split(marker)
            if len(parts) != 3:
                # The annotation was inside a parenthetical removed from the subtitle.
                continue
            prefix, base, suffix = parts
            if prefix + base + suffix == written:
                spans[len(prefix), len(prefix) + len(base)] = match[2]
    return spans


def aligned_ruby(surface: str, reading: str) -> dict[tuple[int, int], str]:
    """Place readings over Han runs only when the written kana align uniquely."""
    reading = jaconv.kata2hira(reading)
    if not reading or len(surface) > 160 or len(reading) > 160 or not KANJI.search(surface):
        return {}
    parts = [(part.start(), part.end(), part[0])
             for part in re.finditer(rf"{KANJI.pattern}|.", surface)]

    @cache
    def align(index, offset):
        if index == len(parts):
            return ((),) if offset == len(reading) else ()
        start, end, written = parts[index]
        if not KANJI.fullmatch(written):
            literal = jaconv.kata2hira(written)
            if reading.startswith(literal, offset):
                return align(index + 1, offset + len(literal))
            return ()
        results = []
        for stop in range(offset + 1, len(reading) + 1):
            if not KANA_RUN.fullmatch(reading[offset:stop]):
                break
            for tail in align(index + 1, stop):
                results.append(((start, end, reading[offset:stop]), *tail))
            if len(results) >= 2:
                break
        return tuple(results[:2])

    results = align(0, 0)
    return {(start, end): kana for start, end, kana in results[0]} if len(results) == 1 else {}


def mixed_kana(surface: str, reading: str | None) -> str:
    if not reading or not KANJI.search(surface):
        return surface
    hiragana = jaconv.kata2hira(reading)
    if not KATAKANA.search(surface):
        return hiragana

    # Align the written kana within the dictionary reading of a mixed token.
    parts = KANA_RUN.split(surface)
    pattern = "".join(re.escape(jaconv.kata2hira(part)) if index % 2 else "(.+?)" if part else ""
                      for index, part in enumerate(parts))
    if match := re.fullmatch(pattern, hiragana):
        gaps = iter(match.groups())
        return "".join(part if index % 2 or not part else next(gaps)
                       for index, part in enumerate(parts))
    return hiragana


class JapaneseRenderer:
    def __init__(self):
        self.romanizer = cutlet.Cutlet(use_foreign_spelling=False, ensure_ascii=False)
        self.romanizer.use_wo = False

    def render(self, text: str, script: Script) -> str:
        written, reading = source_forms(text)
        if script in (Script.JAPANESE, Script.FURIGANA):
            return written
        if script == Script.ROMAJI:
            return KANJI.sub("□", self.romanizer.romaji(reading))
        tokens = self.romanizer.tagger(reading)
        kana = "".join(mixed_kana(token.surface, token.feature.kana) for token in tokens)
        return KANJI.sub("□", kana)

    def furigana(self, text: str, overrides=()) -> tuple[str, dict[tuple[int, int], str]]:
        written, _ = source_forms(text)
        annotations = {span: jaconv.kata2hira(kana)
                       for span, kana in source_ruby_spans(text).items()}
        reviewed = [(edit["start"], edit["end"]) for edit in overrides]

        def overlaps(start, end, ranges):
            return any(first < end and start < last for first, last in ranges)

        annotations = {span: kana for span, kana in annotations.items()
                       if not overlaps(*span, reviewed)}
        for edit in overrides:
            start, end = edit["start"], edit["end"]
            if not 0 <= start < end <= len(written) or written[start:end] != edit["form"]:
                raise ValueError("Reviewed furigana does not match the written source span")
            for (first, last), kana in aligned_ruby(written[start:end], edit["kana"]).items():
                annotations[start + first, start + last] = kana

        offset = 0
        for token in self.romanizer.tagger(written):
            start = written.index(token.surface, offset)
            offset = start + len(token.surface)
            if not token.feature.kana or overlaps(start, offset, [*annotations, *reviewed]):
                continue
            for (first, last), kana in aligned_ruby(token.surface, token.feature.kana).items():
                annotations[start + first, start + last] = kana
        return written, annotations
