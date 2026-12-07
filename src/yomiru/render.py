"""Generate separate ASS language styles while preserving both source timelines."""

import re
import unicodedata
from dataclasses import dataclass
from itertools import groupby

from yomiru.captions import Cue, coalesce
from yomiru.japanese import JapaneseRenderer, Script


@dataclass(frozen=True)
class Appearance:
    width: int = 1440
    height: int = 1080
    japanese_colour: str = "#FFEAB5"
    english_colour: str = "#A8E6FF"

    def __post_init__(self):
        if not (320 <= self.width <= 7680 and 240 <= self.height <= 4320):
            raise ValueError("Unsupported subtitle canvas dimensions")
        for colour in (self.japanese_colour, self.english_colour):
            if not re.fullmatch(r"#[0-9A-Fa-f]{6}", colour):
                raise ValueError("Colours must use #RRGGBB")


def ass_colour(colour: str) -> str:
    return f"&H00{colour[5:7]}{colour[3:5]}{colour[1:3]}".upper()


def timestamp(ms: int) -> str:
    cs = (ms + 5) // 10
    return f"{cs // 360000}:{cs // 6000 % 60:02}:{cs // 100 % 60:02}.{cs % 100:02}"


def language_margins(height: int) -> tuple[int, int]:
    """Anchor Japanese upward and English downward around a compact shared gap."""
    japanese_bottom = round(height * 0.17)
    english_top = height - japanese_bottom + max(2, round(height * 0.004))
    return japanese_bottom, english_top


def wrap_text(text: str, columns: int) -> list[str]:
    """Conservatively wrap wide Japanese glyphs as well as Latin words."""
    lines, current = [], ""

    def length(value):
        return sum(2 if unicodedata.east_asian_width(c) in "WF" else 1 for c in value)

    for word in text.split():
        if current and length(current + " " + word) > columns:
            lines.append(current)
            current = ""
        for char in word:
            if length(current + char) > columns:
                lines.append(current)
                current = ""
            current += char
        current += " "
    if current.strip():
        lines.append(current.strip())
    return [line.strip() for line in lines]


def ass_text(text):
    # Braces and backslashes introduce executable formatting in ASS dialogue.
    return text.replace("{", "〔").replace("}", "〕").replace("\\", "/")


def ruby_cells(text, annotations, size, reading_size):
    readings = {start: (end, reading) for (start, end), reading in annotations}
    cells = []
    offset = 0
    while offset < len(text):
        end, reading = readings.get(offset, (offset + 1, ""))
        written = text[offset:end]
        advance = sum(1 if unicodedata.east_asian_width(char) in "WFA" else 0.6 for char in written)
        # ASS font sizes use the full line height. Comparable Japanese fonts
        # advance about three quarters of that height for a full-width glyph.
        width = 0.76 * max(advance * size, len(reading) * reading_size)
        cells.append((written, reading, width))
        offset = end
    return cells


def furigana_events(japanese, renderer, overrides, kana_overrides, *, width, bottom, margin, size,
                    reading_size):
    # ASS has no ruby element. Draw each annotated base and reading at an
    # identical horizontal center, keeping the base on the main line baseline.
    layouts = []
    keys = {}
    timed = []
    for i, cue in enumerate(japanese):
        text, readings = renderer.furigana(cue.text, overrides.get(i, ()))
        if not text:
            continue
        kana = kana_overrides.get(i) or renderer.render(cue.text, Script.KANA)
        layout = (text, tuple(sorted(readings.items())), kana)
        if layout not in keys:
            keys[layout] = str(len(layouts))
            layouts.append((text, kana, ruby_cells(text, layout[1], size, reading_size)))
        timed.append(Cue(cue.start, cue.end, keys[layout]))
    gap = (" / ", "", 1.8 * size)
    for cue in coalesce(timed):
        start, end = timestamp(cue.start), timestamp(cue.end)
        if start == end:
            continue
        cells = []
        editions = [layouts[int(key)] for key in cue.text.split(" / ")]
        # Comment events keep the complete text available to the web companion
        # even though its visible ASS counterpart uses several positioned events.
        for field, column in (("YomiruWritten", 0), ("YomiruKana", 1)):
            text = ass_text(" / ".join(edition[column] for edition in editions))
            yield cue.start, "Japanese", f"Comment: 0,{start},{end},Japanese,{field},0,0,0,,{text}"
        for _, _, pieces in editions:
            if cells:
                cells.append(gap)
            cells.extend(pieces)
        lines, line, used = [], [], 0
        for cell in cells:
            if line and used + cell[2] > width - 2 * margin:
                while line and line[-1][0].isspace():
                    line.pop()
                if line:
                    lines.append(line)
                line, used = [], 0
            if line or not cell[0].isspace():
                line.append(cell)
                used += cell[2]
        if line:
            lines.append(line)
        scale = min(1, 3 / max(1, len(lines)),
                    (width - 2 * margin) / max(cell[2] for cell in cells))
        for index, line in enumerate(lines):
            y = bottom - (len(lines) - index - 1) * (size + reading_size + 2) * scale
            left = (width - sum(cell[2] for cell in line) * scale) / 2
            # Keep runs of unannotated glyphs together. Annotated words get
            # separate positions so font fallback cannot shift the reading.
            runs = groupby(enumerate(line), key=lambda entry: entry[0] if entry[1][1] else -1)
            for _, group in runs:
                run = [cell for _, cell in group]
                span = sum(cell[2] for cell in run) * scale
                x = left + span / 2
                left += span
                for style, layer, position, font, text in (
                    ("Japanese", 0, y, size, "".join(cell[0] for cell in run)),
                    ("Furigana", 1, y - size * scale, reading_size, run[0][1]),
                ):
                    if text.strip():
                        pixels = max(1, round(font * scale))
                        settings = f"{{\\pos({x:.2f},{position:.2f})\\q2\\fs{pixels}}}"
                        yield cue.start, style, (
                            f"Dialogue: {layer},{start},{end},{style},,0,0,0,,"
                            f"{settings}{ass_text(text)}"
                        )


def render_ass(
    japanese: list[Cue],
    english: list[Cue],
    script: Script,
    appearance: Appearance,
    *,
    base_label: str | None = "English",
    learning_overrides: dict[int, str] | None = None,
    furigana_overrides: dict[int, list[dict]] | None = None,
    playback_ready: bool = False,
) -> str:
    renderer = JapaneseRenderer()
    overrides = learning_overrides or {}
    learning = [] if script == Script.FURIGANA else [
        Cue(c.start, c.end, overrides[i] if i in overrides else renderer.render(c.text, script))
        for i, c in enumerate(japanese)
    ]
    learning = [cue for cue in learning if cue.text]
    height, width = appearance.height, appearance.width
    main_size, english_size = round(height * 0.054), round(height * 0.039)
    japanese_bottom, english_top = language_margins(height)
    margin = round(width * 0.065)
    font = "Arial" if script == Script.ROMAJI else "sans-serif"
    style_format = (
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, "
        "BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, "
        "BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding"
    )
    japanese_style = (
        f"Style: Japanese,{font},{main_size},{ass_colour(appearance.japanese_colour)},"
        "&H000000FF,&H00101010,&H80000000,-1,0,0,0,100,100,0,0,1,3,1,2,"
        f"{margin},{margin},{japanese_bottom},1"
    )
    english_style = (
        f"Style: English,Arial,{english_size},{ass_colour(appearance.english_colour)},"
        "&H000000FF,&H00101010,&H80000000,0,0,0,0,100,100,0,0,1,2.5,1,8,"
        f"{margin},{margin},{english_top},1"
    )
    title = script.value
    layout_resolution = ""
    styles = japanese_style
    timelines = [("Japanese", learning, main_size)]
    reading_size = round(main_size * 0.48)
    if script == Script.FURIGANA:
        # Keep glyph advances and explicit ruby positions on the same canvas.
        layout_resolution = f"LayoutResX: {width}\nLayoutResY: {height}\n"
        styles += (
            f"\nStyle: Furigana,{font},{reading_size},{ass_colour('#E6BC59')},"
            "&H000000FF,&H00101010,&H80000000,-1,0,0,0,100,100,0,0,1,1.5,1,2,"
            f"{margin},{margin},{japanese_bottom},1"
        )
    if base_label is not None:
        title += f" + {base_label}"
        styles += f"\n{english_style}"
        timelines.append(("English", english, english_size))
    header = f"""[Script Info]
Title: Yomiru - {title}
ScriptType: v4.00+
PlayResX: {width}
PlayResY: {height}
{layout_resolution}WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
{style_format}
{styles}

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
    events = []
    vertical_positions = {"Japanese": height - japanese_bottom, "English": english_top}
    if script == Script.FURIGANA:
        events.extend(furigana_events(
            japanese, renderer, furigana_overrides or {}, overrides, width=width,
            bottom=vertical_positions["Japanese"], margin=margin, size=main_size,
            reading_size=reading_size,
        ))
    for style, cues, size in timelines:
        position = f"{{\\pos({width / 2:g},{vertical_positions[style]})}}" if playback_ready else ""
        columns = max(10, int((width - 2 * margin) / (size * 0.62)))
        for cue in coalesce(cues):
            safe = ass_text(cue.text)
            lines = wrap_text(safe, columns)
            text = r"\N".join(lines)
            # Keep unusually long captions within their vertical language region.
            if len(lines) > 3:
                text = f"{{\\fs{max(12, round(size * 3 / len(lines)))}}}" + text
            if timestamp(cue.start) == timestamp(cue.end):
                continue
            event = (
                f"Dialogue: 0,{timestamp(cue.start)},{timestamp(cue.end)},{style},,0,0,0,,"
                f"{position}{text}"
            )
            events.append((cue.start, style, event))
    return header + "\n".join(event for _, _, event in sorted(events)) + "\n"
