"""Reconcile source-first Practice proposals with lexical and alignment evidence."""

from collections import defaultdict

from yomiru.japanese import JapaneseRenderer
from yomiru.practice_context import PRACTICE_GRAMMAR, cue_readings
from yomiru.reviewed_practice import (
    MEANING_TYPES,
    bare_verb_question_gloss,
    choice_key,
    correct_readings,
    corrected_tokens,
)
from yomiru.vocabulary import digest


def discovery_comparison(source, vocabulary, discovery, matches, review):
    """Keep the original proposals and add evidence for the editorial pass."""
    words = {word["id"]: word for word in vocabulary["words"]}
    words.update((word["id"], word) for word in review.get("supplementalWords", []))
    reviewed = defaultdict(list)
    for row in review["targets"]:
        reviewed[row["cue"]].append(row)
    renderer = JapaneseRenderer()
    result = {}
    for cue in source["cues"]:
        cue_id = cue["id"]
        if cue_id not in discovery["cues"]:
            continue
        written = cue["japanese"]
        rendered = cue_readings(renderer, written, cue["reading_source"])
        corrections = review.get("readings", {}).get(cue_id, [])
        if corrections and rendered is None:
            rendered = cue_readings(renderer, written, written)
        if rendered:
            kana, romaji, offsets, _ = correct_readings(written, rendered, corrections)
            starts = {a: span for (a, _), span in offsets.items()}
            ends = {b: span for (_, b), span in offsets.items()}
        else:
            starts = ends = {}
        tokens = {(a, b): None if i is None else source["wordIds"][i] for a, b, i in cue["tokens"]}
        tokens = corrected_tokens(written, tokens, review.get("segments", {}).get(cue_id, []))
        exclusions = review.get("exclusions", {}).get(cue_id, [])
        code = matches.get(cue_id, {})
        suggestions = defaultdict(list)
        for item in code.get("candidates", []):
            suggestions[item["start"], item["end"]].append(item)
        proposals = []
        seen_by_agent = set()
        for agent in discovery["cues"][cue_id]:
            span = tuple(agent["span"] or ())
            code_spans = suggestions.get(span, [])
            item = {**agent, "matcherSuggested": bool(code_spans)}
            proposals.append(item)
            if not span:
                item["status"] = "missing-source-span"
                continue
            start, end = span
            seen_by_agent.add(span)
            peers = [r for r in reviewed[cue_id] if (r["start"], r["end"]) == span]
            answer = choice_key(agent["choices"][0])
            if any(choice_key(row["choices"][0]) == answer for row in peers):
                item["status"] = "already-reviewed"
                continue
            if peers:
                item["status"] = "review-meaning"
                continue
            first, last = starts.get(start), ends.get(end)
            covered = [(a, b) for a, b in tokens if start <= a < b <= end]
            if (not first or not last or first[0] >= last[1] or first[2] >= last[3]
                    or not covered or covered[0][0] != start or covered[-1][1] != end):
                item["status"] = "review-boundary"
                continue
            reading = kana[first[0]:last[1]].strip()
            romanized = romaji[first[2]:last[3]].strip()
            item.update(kana=reading, romaji=romanized)
            item.update(suggest_review(
                cue_id, agent, span, covered, tokens, words, code_spans, reviewed[cue_id],
                reading, romanized,
            ))
            excluded = [row for row in exclusions if start < row[1] and row[0] < end]
            if excluded:
                item["overlappingExclusions"] = excluded
                if item["status"] == "review-proposed":
                    item["status"] = "review-excluded"
        result[cue_id] = {"proposals": proposals, "matcherOnly": [
            item for item in code.get("preferred", [])
            if (item["start"], item["end"]) not in seen_by_agent
        ]}
    return result


def suggest_review(cue, agent, span, covered, tokens, words, code, reviewed, kana, romaji):
    form, choices, kind = agent["form"], agent["choices"], agent["kind"]
    start, end = span
    senses = [choice_key(choice) for choice in choices]
    if not all(senses) or len(set(senses)) != 4:
        return {"status": "review-choices"}
    target = {"cue": cue, "start": start, "end": end, "form": form, "choices": choices,
              "type": "word-meaning" if kind == "word" else "expression-meaning"}
    keys = [tokens[piece] for piece in covered]
    candidates = {item["wordId"] for item in code} | {key for key in keys if key is not None}
    for key in sorted(candidates if kind != "grammar" else ()):
        word = words.get(key)
        if not word or keys.count(key) != 1:
            continue
        aliases = {choice_key(gloss) for gloss in word.get("meanings", {}).get("eng", [])}
        part = word["pos"].split("/", 1)[0]
        if (senses[0] not in aliases or set(senses[1:]) & aliases or part in PRACTICE_GRAMMAR
                or bare_verb_question_gloss(target, word["word"], word["reading"], word["pos"])
                or len(covered) > 1 and not any(item["wordId"] == key for item in code)):
            continue
        target["wordId"] = key
        return {"status": "review-proposed", "target": target}
    status = "review-grammar" if kind == "grammar" else "review-entry"
    if (kind == "word" or len(covered) < 2 or not kana or not romaji
            or any(item.get("suggestedWord") for item in code)
            or any(start < row["end"] and row["start"] < end for row in reviewed)):
        return {"status": status}
    # Create an editable span-level proposal even when the dictionary provides no head.
    # Approval still owns the canonical identity, gloss and any overlapping questions.
    canonical = "".join(form.split())
    reading = "".join(kana.split())
    pos = "連語"
    word_id = "ja-" + digest(["reviewed-expression", canonical, reading, pos])
    if word_id in words:
        return {"status": status}
    target["wordId"] = word_id
    return {
        "status": "review-grammar" if kind == "grammar" else "review-new-expression",
        "target": target,
        "segment": {"start": start, "end": end, "form": form, "wordId": word_id},
        "word": {
            "id": word_id, "word": canonical, "reading": reading, "romaji": romaji, "pos": pos,
        },
    }


def seed_discovered_targets(comparison, review):
    """Prefill aligned proposals while leaving all cue decisions pending."""
    occupied = defaultdict(list)
    for row in review["targets"]:
        if row.get("type") in MEANING_TYPES:
            occupied[row["cue"]].append((row["start"], row["end"]))
    proposals = [proposal for cue in comparison.values() for proposal in cue["proposals"]]
    for kind in ("review-proposed", "review-new-expression"):
        for proposal in proposals:
            if proposal["status"] != kind:
                continue
            row = proposal["target"]
            spans = occupied[row["cue"]]
            start, end = row["start"], row["end"]
            if any(start < right and left < end for left, right in spans):
                continue
            if kind == "review-new-expression":
                if proposal.get("overlappingExclusions"):
                    continue
                word_id = row["wordId"]
                word = proposal["word"]
                meaning = row["choices"][0]
                meanings = review.setdefault("supplementalMeanings", {})
                if word_id in meanings and choice_key(meanings[word_id]) != choice_key(meaning):
                    continue
                if word_id not in meanings:
                    meanings[word_id] = meaning
                    review.setdefault("supplementalWords", []).append(word)
                review.setdefault("segments", {}).setdefault(row["cue"], []).append(
                    proposal["segment"],
                )
            spans.append((start, end))
            review["targets"].append(row)
            proposal["status"] = (
                "drafted-expression" if kind == "review-new-expression" else "drafted"
            )
