"""Build reading and sense references on the open projections of a frozen span round."""

import argparse
import csv
import hashlib
import json
import os
import re
import subprocess
import sys
import tarfile
import tempfile
import unicodedata
from collections import Counter
from pathlib import Path

PARTITIONS = {
    "development": "fixer/development.json",
    "validation": "private/validation.json",
}
SENSE_ID = re.compile(r"[1-9]\d*\.[1-9]\d*\Z")
KANA_FORM = re.compile(r"[ぁ-ゖゝゞー]+\Z")
KANA_PREFIX = re.compile(r"[ぁ-ゖゝゞ]+")
SLOT_MARKS = ("ー", "〜", "~")
RUBRIC = (
    Path(__file__).resolve().parents[2]
    / ".agents/skills/yomiru_benchmark-parser/references/sense-review.md"
)


def compact(data):
    return json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read(path):
    return json.loads(path.read_bytes())


def checked(path, expected):
    data = path.read_bytes()
    if digest(data) != expected:
        raise ValueError(f"Changed frozen input: {path}")
    return json.loads(data)


def kana(reading):
    text = unicodedata.normalize("NFKC", reading)
    return "".join(chr(ord(c) - 96) if "ァ" <= c <= "ヶ" else c for c in text)


def normalize_lookup_reading(reading, span=None):
    """Canonicalize display marks without changing the pronunciation or citation."""
    normalized = kana(reading).strip().replace("・", "")
    if span and normalized.startswith(SLOT_MARKS):
        source = kana(span["text"]).strip()
        prefix = KANA_PREFIX.match(kana(span["lemma"]))
        # A leading slot marker is redundant before an explicitly written kana prefix.
        if prefix and not source.startswith(SLOT_MARKS) and normalized[1:].startswith(prefix[0]):
            return normalized[1:]
    return normalized


def target_key(span):
    return f"{span['start']}:{span['end']}"


def agrees_on_target(original, reviewed):
    a = {kana(value) for value in [original["lemma"], *original.get("aliases", [])]}
    b = {kana(value) for value in [reviewed["lemma"], *reviewed.get("aliases", [])]}
    return original["text"] == reviewed["text"] and bool(a & b)


def review_rows(path, expected, *, spans=None):
    found = {}
    with path.open(newline="") as source:
        for record in csv.reader(source, delimiter="\t", quoting=csv.QUOTE_NONE):
            if not record or record[0].startswith("#"):
                continue
            if len(record) == 3:
                record.append("")
            row_id, reading, choice, gloss = (field.strip() for field in record)
            if set(choice.split("|")) == {"custom"}:
                choice = "custom"
            if row_id in found or not reading or not choice:
                raise ValueError(f"Invalid review row: {row_id}")
            if choice in {"custom", "?"}:
                if not gloss:
                    raise ValueError(f"Missing explanation on {row_id}")
                tokens = []
            else:
                tokens = sorted(set(choice.split("|")))
                valid = all(
                    SENSE_ID.fullmatch(token.partition("/")[0]) and "/" in token for token in tokens
                )
                if not valid:
                    raise ValueError(f"Invalid dictionary sense on {row_id}")
            span = spans.get(row_id) if spans else None
            readings = sorted(
                {normalize_lookup_reading(value, span) for value in reading.split("|")} - {"?", ""}
            )
            found[row_id] = {
                "readings": readings,
                "choice": choice,
                "tokens": tokens,
                "note": gloss,
            }
    if set(found) != expected:
        raise ValueError(f"Review coverage differs from its fixed packet: {path}")
    return found


def pinned_senses(archive, wanted):
    """Read only matching public dictionary entries from the pinned archive."""
    by_entry = {}
    for value in wanted:
        sense, _, _ = value.partition("/")
        entry, ordinal = map(int, sense.split("."))
        by_entry.setdefault(entry, set()).add(ordinal)
    mapping = {}
    with tarfile.open(archive, "r:gz") as tar:
        (member,) = tar.getmembers()
        if not member.isfile() or member.size > 160 * 1024 * 1024:
            raise ValueError("Expected one bounded JMdict English archive")
        with tar.extractfile(member) as stream:
            for line in stream:
                prefix = re.match(rb'\{"id":"(\d+)"', line)
                if prefix is None or int(prefix[1]) not in by_entry:
                    continue
                entry, _ = json.JSONDecoder().raw_decode(line.decode())
                number = int(entry["id"])
                for ordinal in by_entry[number]:
                    sense = entry["sense"][ordinal - 1]
                    limit = sense["appliesToKana"]
                    readings = sorted(
                        {
                            kana(row["text"])
                            for row in entry["kana"]
                            if "*" in limit or row["text"] in limit
                        }
                    )
                    mapping[f"{number}.{ordinal}"] = readings
    for token in wanted:
        sense, _, reading = token.partition("/")
        if reading not in mapping.get(sense, []):
            raise ValueError(f"Unverified dictionary reference: {token}")
    return mapping


def paired_choices(review, span):
    output = set()
    readings = {normalize_lookup_reading(reading, span) for reading in review["readings"]}
    for token in review["tokens"]:
        sense, _, reading = token.partition("/")
        options = {reading}
        lemma = span["lemma"]
        if lemma.endswith("する"):
            options.add(reading + "する")
        if lemma[:1] in ("て", "で", "た"):
            options.add(lemma[0] + reading)
        # A dictionary sense can be filed under the spoken variant. When both forms
        # are kana, the approved expansion identifies the normalized reading.
        normalized_lemma = kana(lemma)
        if reading == kana(span["text"]) and KANA_FORM.fullmatch(normalized_lemma):
            options.add(normalized_lemma)
        if (
            lemma.endswith("する")
            and span["text"].endswith("します")
            and reading.endswith("します")
        ):
            options.add(reading.removesuffix("します") + "する")
        match = readings & {normalize_lookup_reading(option, span) for option in options}
        if not readings:
            continue
        if len(match) != 1:
            raise ValueError(f"Cannot pair the reviewed reading with {token} on {span['id']}")
        output.add((sense, match.pop()))
    if output and readings != {reading for _, reading in output}:
        raise ValueError(f"Missing matched reading and sense on {span['id']}")
    return output


def consensus(original, span, first, second, dictionary):
    left, right = (paired_choices(item, span) for item in (first, second))
    readings = first["readings"]
    a, b = [{token.partition("/")[0] for token in item["tokens"]} for item in (first, second)]
    label = {
        "readingStatus": "agreed"
        if readings and readings == second["readings"]
        else "disputed"
        if readings and second["readings"]
        else "unresolved"
    }
    if a and a == b:
        label["senseStatus"] = "agreed"
        label["senses"] = sorted(a)
    elif first["choice"] == second["choice"] == "custom":
        label["senseStatus"] = "custom"
        label["glosses"] = sorted({first["note"], second["note"]})
    elif "?" in (first["choice"], second["choice"]):
        label["senseStatus"] = "unresolved"
    else:
        label["senseStatus"] = "disputed"
    if label["readingStatus"] == "agreed":
        label["readings"] = readings
    if left and left == right:
        label["accepted"] = [
            {"senseId": sense, **({"reading": reading} if dictionary[sense] != [reading] else {})}
            for sense, reading in sorted(left)
        ]
        # The paired reference already identifies both allowed sets.
        del label["readings"]
        del label["senses"]
    label.update(start=original["start"], end=original["end"])
    return label


def relative_to_packet(packet, value):
    path = (packet.parent / value).resolve()
    if not path.is_relative_to(packet.parent.resolve()):
        raise ValueError("Packet paths must stay in the packet directory")
    return path


def load_packet(packet, span_revision, dictionary_sha, current_rubric):
    spec = read(packet)
    if spec["version"] != 1 or spec["partition"] not in PARTITIONS:
        raise ValueError("Only development and validation review packets are supported")
    if spec["spanRevision"] != span_revision or spec["dictionarySha256"] != dictionary_sha:
        raise ValueError(f"Packet uses a different span revision or dictionary: {packet}")
    paths = [relative_to_packet(packet, name) for name in spec["reviewers"]]
    if len(set(paths)) != 2 or len(paths) != 2:
        raise ValueError("Use two independent review files")
    packet_rubric = digest(relative_to_packet(packet, spec["rubric"]).read_bytes())
    if spec["rubricSha256"] != packet_rubric:
        raise ValueError("Packet review rubric changed")
    cues_path = relative_to_packet(packet, spec["cues"])
    cues = read(cues_path)
    spans = {s["id"]: s for cue in cues for s in cue["spans"]}
    expected = set(spans)
    if not expected or len(expected) != sum(len(cue["spans"]) for cue in cues):
        raise ValueError("Review packet needs unique fixed spans")
    return (
        spec,
        cues,
        [review_rows(path, expected, spans=spans) for path in paths],
        {
            "packetSha256": digest(packet.read_bytes()),
            "cuesSha256": digest(cues_path.read_bytes()),
            "rubricSha256": packet_rubric,
            "currentRubric": packet_rubric == current_rubric,
            "reviewsSha256": [digest(path.read_bytes()) for path in paths],
        },
    )


def review_fingerprint(receipt):
    """Identify unchanged review material even if a new round renumbers its cues."""
    return digest(compact([receipt[k] for k in ("cuesSha256", "rubricSha256", "reviewsSha256")]))


def coverage(rows):
    results = {}
    for row in rows:
        counts = results.setdefault(row["show"], Counter())
        annotations = row.get("lookups", [])
        counts.update(
            cues=1,
            spans=len(row["labels"]),
            pending=len(row["labels"]) - len(annotations),
            reviewed=len(annotations),
            joint=sum("accepted" in a for a in annotations),
        )
        for ref in annotations:
            counts.update(["reading_" + ref["readingStatus"], "sense_" + ref["senseStatus"]])
    total = sum(results.values(), Counter())
    for key in ("cues", "spans", "pending", "reviewed", "joint"):
        total.setdefault(key, 0)
    return {"byShow": results, "total": total}


def frozen_round(round_dir):
    pins = read(round_dir / "private/inputs.json")
    return pins, checked(round_dir / "private/benchmark.json", pins["benchmark"])


def frozen_partition(round_dir, split, pins, report):
    data = checked(round_dir / PARTITIONS[split], pins[split])
    start = 0
    for group in report["groups"]:
        if group["split"] != split:
            continue
        end = start + group["counts"]["cues"]
        for row in data[start:end]:
            if row.get("show", group["show"]) != group["show"]:
                raise ValueError("Frozen partition no longer matches its show metadata")
            row["show"] = group["show"]
        start = end
    if start != len(data):
        raise ValueError("Frozen row count no longer matches the manifest")
    return data


def source_cues(report, show, reviews):
    for source in report["sources"]:
        if source["show"] != show:
            continue
        if not str(source["id"]).isdigit():
            raise ValueError("Invalid source capture ID")
        review = checked(reviews / f"netflix-{source['id']}-review.json", source["review"])
        if review["sourceDigest"] != source["capture"]:
            raise ValueError("Source cue review disagrees with the frozen capture")
        yield from review["cues"]


def prepare(round_dir, split, show, reviews, dictionary_manifest, packet, offset, limit):
    pins, report = frozen_round(round_dir)
    dictionary_sha = read(dictionary_manifest)["archiveSha256"]
    if not any(group["show"] == show and group["split"] == split for group in report["groups"]):
        raise ValueError("The show is outside the selected review partition")
    rows = [row for row in frozen_partition(round_dir, split, pins, report) if row["show"] == show]
    if offset < 0 or offset >= len(rows) or limit < 1:
        raise ValueError("Choose a nonempty cue range within the selected show")
    raw = iter(source_cues(report, show, reviews))
    selected, row_map = [], {}
    stop = min(offset + limit, len(rows))
    for i, row in enumerate(rows[: stop + 2]):
        cue = next(
            (
                item
                for item in raw
                if item["text"] == row["row"]["text"]
                and item["status"] == row["status"]
                and item["spans"] == row["labels"]
            ),
            None,
        )
        if cue is None:
            raise ValueError(f"No source cue matches frozen row {row['row']['id']}")
        if i < offset - 2:
            continue
        cue_id = len(selected) + 1
        spans = []
        if offset <= i < stop:
            row_map[cue_id] = row["row"]["id"]
            spans = [span | {"id": f"{cue_id}.{j}"} for j, span in enumerate(row["labels"], 1)]
        selected.append(
            {key: cue[key] for key in ("text", "start", "end", "ruby") if key in cue}
            | {"id": cue_id, "spans": spans}
        )
    packet.parent.mkdir(parents=True, exist_ok=True)
    stem = packet.name.removesuffix(".pack.json")
    cues_name, rubric_name = f"{stem}-cues.json", f"{stem}-rubric.md"
    rubric = RUBRIC.read_bytes()
    spec = {
        "version": 1,
        "spanRevision": report["revision"],
        "dictionarySha256": dictionary_sha,
        "partition": split,
        "cues": cues_name,
        "rowMap": row_map,
        "rubric": rubric_name,
        "rubricSha256": digest(rubric),
        "reviewers": [f"{stem}-1.tsv", f"{stem}-2.tsv"],
    }
    inputs = {packet.parent / cues_name: compact(selected), packet.parent / rubric_name: rubric}
    for path in [*inputs, packet, *(packet.parent / name for name in spec["reviewers"])]:
        if path.exists():
            raise FileExistsError(path)
    for path, data in [*inputs.items(), (packet, compact(spec))]:
        with path.open("xb") as stream:
            stream.write(data)
    return len(row_map), sum(len(cue["spans"]) for cue in selected)


def sense_adjudications(path, span_revision, dictionary_sha):
    if path is None:
        return {}, None
    content = path.read_bytes()
    document = json.loads(content)
    if (
        document["version"] != 1
        or document["spanRevision"] != span_revision
        or document["dictionarySha256"] != dictionary_sha
    ):
        raise ValueError("Sense adjudications use a different span revision or dictionary")
    corrections = {}
    for decision in document["decisions"]:
        location = (decision["partition"], str(decision["cueId"]), target_key(decision))
        if (
            location[0] not in PARTITIONS
            or location in corrections
            or not decision["reason"].strip()
        ):
            raise ValueError(f"Invalid sense adjudication: {location}")
        corrections[location] = decision
    return corrections, digest(content)


def adjudicate_sense(label, span, first, second, dictionary, decision):
    tokens = set(first["tokens"]) | set(second["tokens"])
    chosen = decision["citation"]
    if (
        label["senseStatus"] != "disputed"
        or len(label.get("readings", [])) != 1
        or sorted(tokens) != sorted(decision["reviewedCitations"])
        or chosen not in tokens
    ):
        raise ValueError(f"Sense adjudication differs from the frozen review: {span['id']}")
    sense = chosen.partition("/")[0]
    reading = label["readings"][0]
    if (sense, reading) not in paired_choices(first, span) | paired_choices(second, span):
        raise ValueError(f"Adjudicated sense does not fit the agreed reading: {span['id']}")
    label["senseStatus"] = "adjudicated"
    label["accepted"] = [
        {"senseId": sense, **({"reading": reading} if dictionary[sense] != [reading] else {})}
    ]
    del label["readings"]


def build(round_dir, packets, archive, output, *, require_complete=False, adjudications=None):
    pins, report = frozen_round(round_dir)
    rubric_sha = digest(RUBRIC.read_bytes())
    with archive.open("rb") as source:
        archive_sha = hashlib.file_digest(source, "sha256").hexdigest()
    corrections, corrections_sha = sense_adjudications(
        adjudications, report["revision"], archive_sha
    )
    applied = set()
    rows, by_id, occupied = {}, {}, {name: set() for name in PARTITIONS}
    for split in PARTITIONS:
        data = frozen_partition(round_dir, split, pins, report)
        rows[split] = data
        by_id[split] = {str(row["row"]["id"]): row for row in data}

    reviews = [
        load_packet(path, report["revision"], archive_sha, rubric_sha)
        for path in sorted(packets.glob("*.pack.json"))
    ]
    if not reviews:
        raise ValueError("Supply at least one independently reviewed packet")
    wanted = {
        token
        for _, _, pair, _ in reviews
        for review in pair
        for value in review.values()
        for token in value["tokens"]
    }
    dictionary = pinned_senses(archive, wanted)
    skipped = Counter()
    training_evidence = {}
    for spec, cues, (first, second), receipt in reviews:
        split = spec["partition"]
        for cue in cues:
            key = spec["rowMap"].get(str(cue["id"]))
            if key is None:
                if cue["spans"]:
                    raise ValueError("Previously reviewed spans require a frozen cue identity")
                continue
            key = str(key)
            row = by_id[split][key]
            if row["row"]["text"] != cue["text"]:
                raise ValueError(f"Packet does not match the frozen cue: {key}")
            if cue.get("ruby"):
                if row["row"].get("ruby", cue["ruby"]) != cue["ruby"]:
                    raise ValueError(f"Conflicting source readings on frozen cue: {key}")
                row["row"]["ruby"] = cue["ruby"]
            source = {target_key(s): s for s in row["labels"]}
            for span in cue["spans"]:
                fixed = source.get(target_key(span))
                if not fixed or not agrees_on_target(fixed, span):
                    skipped[split] += 1
                    continue
                location = (key, target_key(span))
                if location in occupied[split]:
                    raise ValueError(f"Multiple reviews claim the same frozen lookup: {location}")
                occupied[split].add(location)
                idx = span["id"]
                label = consensus(fixed, span, first[idx], second[idx], dictionary)
                correction_key = (split, *location)
                decision = corrections.get(correction_key)
                if decision is not None:
                    adjudicate_sense(label, span, first[idx], second[idx], dictionary, decision)
                    applied.add(correction_key)
                # The scorer only needs the consensus. Keep disputed alternatives
                # out of its input, but available to the development adjudicator.
                if split == "development" and (
                    label["readingStatus"] != "agreed"
                    or label["senseStatus"] in {"disputed", "unresolved"}
                    or "senses" in label
                ):
                    training_evidence[f"{key}:{target_key(span)}"] = {
                        "packet": review_fingerprint(receipt),
                        "votes": [
                            {
                                "readings": review["readings"],
                                "pairs": sorted(paired_choices(review, span)),
                                "choice": review["choice"],
                                "note": review["note"],
                            }
                            for review in (first[idx], second[idx])
                        ],
                    }
                row.setdefault("lookups", []).append(label)

    missing = corrections.keys() - applied
    if missing:
        raise ValueError(f"Some sense adjudications have no matching review: {sorted(missing)}")

    parts = {}
    for split, data in rows.items():
        for row in data:
            if row.get("lookups"):
                row["lookups"].sort(key=lambda label: (label["start"], label["end"]))
        referenced = {
            pair["senseId"]
            for row in data
            for label in row.get("lookups", [])
            for pair in label.get("accepted", [])
            if "reading" not in pair
        }
        parts[split] = compact(
            {
                "cases": data,
                "referenceReadings": {sense: dictionary[sense][0] for sense in sorted(referenced)},
            }
        )
    manifest = {
        "version": 1,
        "spanRevision": report["revision"],
        "spanRound": round_dir.name,
        "dictionarySha256": archive_sha,
        "rubricSha256": rubric_sha,
        "singleTrackShows": sorted(
            name
            for name, count in Counter(source["show"] for source in report["sources"]).items()
            if count == 1
            and any(
                group["show"] == name and group["split"] in PARTITIONS for group in report["groups"]
            )
        ),
        "partitions": {
            split: {
                "sourceSha256": pins[split],
                "bytesSha256": digest(parts[split]),
                "coverage": coverage(data),
                "unmappedReviewedSpans": skipped[split],
            }
            for split, data in rows.items()
        },
        "reviewPackets": [pin | {"partition": spec["partition"]} for spec, _, _, pin in reviews],
    }
    if corrections_sha:
        manifest["senseAdjudications"] = {"sha256": corrections_sha, "count": len(applied)}
    if training_evidence:
        parts["development-evidence"] = compact(training_evidence)
        manifest["developmentEvidenceSha256"] = digest(parts["development-evidence"])
    if require_complete:
        pending = {
            split: info["coverage"]["total"]["pending"]
            for split, info in manifest["partitions"].items()
            if info["coverage"]["total"]["pending"]
        }
        if pending:
            raise ValueError(f"Unreviewed lookup spans remain: {pending}")
    revision = digest(compact(manifest))
    dest = output / revision
    dest.mkdir(parents=True, exist_ok=True)
    for name, value in {
        **{split + ".json": data for split, data in parts.items()},
        "manifest.json": compact({**manifest, "revision": revision}),
    }.items():
        path = dest / name
        if path.is_file():
            if path.read_bytes() != value:
                raise ValueError(f"Frozen lookup revision differs: {path}")
        else:
            with path.open("xb") as stream:
                stream.write(value)
    return dest, manifest


def activate(research, path, summary):
    if read(research / "current-benchmark.json")["revision"] != summary["spanRevision"]:
        raise ValueError("Lookup revision must use the active frozen span revision")
    relative = path.resolve().relative_to(research.resolve())
    if relative != Path("lookup-benchmarks") / path.name:
        raise ValueError("Active lookup revisions belong in RESEARCH_DIR/lookup-benchmarks")
    pin = {
        "revision": path.name,
        "spanRevision": summary["spanRevision"],
        "directory": str(relative),
    }
    with tempfile.NamedTemporaryFile(dir=research, delete=False) as stream:
        temporary = Path(stream.name)
    try:
        temporary.write_bytes(compact(pin))
        os.replace(temporary, research / "current-lookup-benchmark.json")
    finally:
        temporary.unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    rebuild = commands.add_parser("build")
    rebuild.add_argument("round", type=Path)
    rebuild.add_argument("packets", type=Path)
    rebuild.add_argument("dictionary", type=Path)
    rebuild.add_argument("output", type=Path)
    rebuild.add_argument("--activate", type=Path, metavar="RESEARCH_DIR")
    rebuild.add_argument("--require-complete", action="store_true")
    rebuild.add_argument(
        "--training",
        type=Path,
        metavar="SENSE_INDEX",
        help="Prepare development training and stage outstanding review packets",
    )
    rebuild.add_argument("--sense-adjudications", type=Path)
    export = commands.add_parser("prepare")
    export.add_argument("round", type=Path)
    export.add_argument("partition", choices=PARTITIONS)
    export.add_argument("show")
    export.add_argument("reviews", type=Path)
    export.add_argument("dictionary_manifest", type=Path)
    export.add_argument("packet", type=Path)
    export.add_argument("--offset", type=int, default=0)
    export.add_argument("--limit", type=int, required=True)
    args = parser.parse_args()
    if args.command == "prepare":
        if not args.packet.name.endswith(".pack.json"):
            parser.error("Packet filenames must end in .pack.json")
        cues, spans = prepare(
            args.round,
            args.partition,
            args.show,
            args.reviews,
            args.dictionary_manifest,
            args.packet,
            args.offset,
            args.limit,
        )
        print(f"Prepared {cues} cues and {spans} fixed spans in {args.packet}")
    else:
        if args.training and not (args.activate and args.require_complete):
            parser.error("--training requires --activate and --require-complete")
        path, summary = build(
            args.round,
            args.packets,
            args.dictionary,
            args.output,
            require_complete=args.require_complete,
            adjudications=args.sense_adjudications,
        )
        if args.activate:
            activate(args.activate, path, summary)
        brief = {"directory": str(path), "partitions": summary["partitions"]}
        print(json.dumps(brief, ensure_ascii=False, indent=2))
        if args.training:
            raise SystemExit(
                subprocess.call(
                    [
                        sys.executable,
                        Path(__file__).with_name("training-dataset.py"),
                        args.activate,
                        args.training,
                    ]
                )
            )
