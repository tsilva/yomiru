"""Conservative Japanese training rules. Never consult a parser prediction."""

import re
import unicodedata
from collections import defaultdict

KANA = re.compile(r"[ぁ-ゖゝゞー]+")
COUNTS = {
    "1人": ("一人", "ひとり", "one person"),
    "2人": ("二人", "ふたり", "two people"),
    "3日": ("三日", "みっか", None),  # Calendar date or duration requires context.
}
# These clauses can have different functions even with identical endings.
CONSTRUCTIONS = re.compile(
    r"(?:んじゃな(?:い|かった)|んじゃねえ|じゃないか|てくんない|たこと\s*ない|"
    r"てらんない|て来れん|だもん|なきゃ|てしまった|ちゃった|ておかないと|"
    r"ないで(?:ください)?|てもないです|ていられない|どうした|(?:とおり|通り)に)$"
)
NEGATIVE = re.compile(
    r"(?:ませんでした|ません|なかったら?|なくって|なくて?|なければ|ないで(?:ください)?ー?|"
    r"ないです|ない|ねえ|ず|ぬ)$"
)
COPULA = {"だ", "です", "である"}
REDUNDANT = {("その", "の"), ("この", "の"), ("もの", "の"), ("かわいい", "いい")}


def kana(text):
    text = unicodedata.normalize("NFKC", text)
    return "".join(chr(ord(c) - 96) if "ァ" <= c <= "ヶ" else c for c in text)


def cut(text, start, end=None):
    """Offsets in review files count UTF-16 code units, even after emoji."""
    return text.encode("utf-16-le")[start * 2 : None if end is None else end * 2].decode(
        "utf-16-le"
    )


def key(target):
    return target["start"], target["end"]


def source_reading(row, target):
    """Fill a surface only if every non-kana character has explicit ruby."""
    start, end = key(target)
    value = ""
    for part in sorted(row.get("ruby", []), key=key):
        if part["end"] <= start or part["start"] >= end:
            continue
        if not start <= part["start"] < part["end"] <= end:
            return None
        value += cut(row["text"], start, part["start"]) + part["reading"]
        start = part["end"]
    value = kana(value + cut(row["text"], start, end)).replace("~", "ー").replace("〜", "ー")
    return value if KANA.fullmatch(value) else None


def units(row, labels):
    """Yield targets and the reviewed boundaries they replace, without breaking choices."""
    spans = {key(t): t for t in labels}
    consumed = set()
    for hit in re.finditer(
        r"(?<![\d一二三四五六七八九十百千万])(?:[12１２]人(?!称|前)|[3３]日)", row["text"]
    ):
        start = len(row["text"][: hit.start()].encode("utf-16-le")) // 2
        end = start + 2
        parts = {(start, start + 1), (start + 1, end)}
        if not parts <= spans.keys() or not all(spans[p]["priority"] == "required" for p in parts):
            continue
        old = parts | ({(start, end)} & spans.keys())
        groups = {spans[k]["choice"] for k in old if "choice" in spans[k]}
        if any(t.get("choice") in groups and k not in old for k, t in spans.items()):
            continue
        lemma, rd, gloss = COUNTS[kana(hit[0])]
        target = dict(start=start, end=end, text=hit[0], lemma=lemma, priority="required")
        yield target, sorted(old), (rd, gloss)
        consumed.update(old)

    for k, label in spans.items():
        if k in consumed:
            continue
        if "choice" not in label and any(
            (whole["text"], label["text"]) in REDUNDANT
            and whole["start"] < label["start"]
            and whole["end"] == label["end"]
            and whole["priority"] == "required"
            and "choice" not in whole
            for whole in labels
        ):
            yield None, [k], None
            continue
        yield label.copy(), [k], None


def readings(target):
    return target.get("readings") or sorted({p["reading"] for p in target.get("accepted", [])})


def inflection(target):
    """Recognize local forms, never infer truth value from a negative-looking suffix."""
    text, lemma = target["text"], target["lemma"]
    if lemma == text or lemma in COPULA or not lemma.endswith(tuple("うくぐすつぬぶむるい")):
        return
    if lemma.endswith(("ない", "なく")) or text == "どない":
        return
    if text.endswith("ない") and lemma.endswith("たい") and not text.endswith("たくない"):
        return
    negative = NEGATIVE.search(text)
    if negative and not text.endswith(("死ぬ", "おまじない", "危ない")):
        suffix = negative[0]
        if suffix == "ぬ" and lemma.endswith("ぬ"):
            return
        if suffix in ("ず", "ねえ") and not (
            text.startswith(lemma[:-1]) or text.endswith(("せず", "できず", "てねえ", "でねえ"))
        ):
            return
        target["form"] = {
            "ませんでした": "polite past negative",
            "ません": "polite negative",
            "なかった": "past negative",
            "なかったら": "negative conditional",
            "なければ": "negative conditional",
            "なく": "negative connective",
            "ないです": "polite negative",
            "なくて": "negative connective",
            "なくって": "negative connective",
            "ず": "negative connective",
        }.get(suffix, "plain negative")
        target["polarity"] = "negative"
    elif text.endswith(("ました", "かった", "だった", "した")):
        target["form"] = "polite past" if text.endswith("ました") else "plain past"
    elif text.endswith("ます"):
        target["form"] = "polite nonpast"
    elif text.endswith(("った", "んだ", "いた", "いだ", "えた", "けた", "べた", "めた", "れた")):
        target["form"] = "past"


def inspect_target(row, target):
    """Derive reliable fields and return reasons for an independent contextual review."""
    text = target["text"]
    reasons = []
    target["lemma"] = lemma = target["lemma"].removesuffix("^")
    surface = source_reading(row, target)
    if surface and text not in {"は", "へ", "を"}:
        target["surfaceReading"] = surface
        if text == lemma and any(key(u) == key(target) for u in row.get("ruby", [])):
            if readings(target) != [surface]:
                reasons.append("source ruby conflicts with lookup")
    if kana(text) in COUNTS and not target.get("choice"):
        normalized, rd, gloss = COUNTS[kana(text)]
        if lemma == text:
            target["lemma"] = lemma = normalized
        if not gloss:
            reasons.append("date or duration")
        if readings(target) != [rd] or surface and surface != rd:
            reasons.append("irregular counter")
        elif not surface:
            target["surfaceReading"] = rd
    after = cut(row["text"], target["end"])
    if (
        CONSTRUCTIONS.search(text)
        or text in ("通り", "とおり", "生", "どうしよう", "せっかく", "られる", "なって")
        or text.endswith(("ふうに", "すぎ", "ましょう"))
        or "～" in text
        or (text in ("って", "もの", "もん", "みたく") and text != lemma)
    ):
        reasons.append("context-dependent construction")
    inflection(target)
    # A casual ねー can be a negative or an elongated final particle.
    # Fixed phrases can also have negative morphology and positive intent.
    # Keep these judgments separate from automatic lexical agreement.
    if not target.get("polarity") and (
        (
            text.endswith(("ねー", "ねぇ", "ねえ", "へん", "ん"))
            and text != lemma
            and lemma.endswith(tuple("うくぐすつぬぶむるい"))
        )
        or (len(text) > 2 and text.endswith(("ない", "なく")) and lemma.endswith(("ない", "なく")))
        or text.endswith(("なきゃ", "なくちゃ"))
    ):
        reasons.append("verify negative construction")
    if (
        target.get("form")
        or text in {"いない", "せず"}
        or (lemma.endswith(("ない", "なく")) and text != lemma)
        or (
            text.endswith(("ん", "へん", "ない"))
            and lemma.endswith(tuple("うくぐすつぬぶむるい"))
            and (text != lemma or text.endswith("わない"))
        )
    ):
        reasons.append("inflected meaning or pronunciation")
    if text != lemma and after.startswith(("…", "⸺")):
        reasons.append("possible interrupted fragment")
    if text in ("や", "です", "だった") and lemma in COPULA and lemma != text:
        reasons.append("copula form")
    if (
        "glosses" in target
        and not surface
        and re.search(
            r"\b(?:surname|given name|family name|full name|nickname)\b",
            " ".join(target["glosses"]),
            re.I,
        )
    ):
        reasons.append("verify name reading")
    return reasons


def conflicts(rows):
    """Compare exact repetitions and compound readings within a show, across episodes."""
    occurrences = defaultdict(lambda: defaultdict(list))
    for row in rows:
        for t in row["targets"]:
            if not t.get("accepted") and not t.get("glosses"):
                continue
            signature = (
                t["lemma"],
                tuple(readings(t)),
                tuple(sorted((p["senseId"], p["reading"]) for p in t.get("accepted", []))),
                tuple(g.casefold() for g in t.get("glosses", [])),
            )
            occurrences["cue", row["show"], row["text"], key(t)][signature].append((row, t))
            if (
                not t.get("maskReading")
                and len(t["text"]) > 1
                and re.search(r"[一-龯々]", t["text"])
            ):
                group = ("compound", row["show"], t["text"], t["lemma"])
                occurrences[group][tuple(sorted(readings(t)))].append((row, t))
    for variants in occurrences.values():
        if len(variants) > 1:
            examples = [matches[0] for matches in variants.values()]
            for matches in variants.values():
                for row, t in matches:
                    yield row, t, examples
