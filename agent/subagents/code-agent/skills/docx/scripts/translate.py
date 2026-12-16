"""Translates a Word file or a deck and keeps its layout (decision MOF10): every paragraph's words
go out with their runs marked, you translate them, and they come back into the same runs, so each
run keeps its own font, size, colour, bold, italic and link. Nothing else in the file changes.

    python ~/.agents/skills/docx/scripts/translate.py extract /workspace/in/file.docx --out /workspace/segments.json
    # translate every "text" in segments.json into a file {"<id>": "<translation>", ...}, keeping
    # each <rN>...</rN> tag around the words that belong in that run (move them, never drop them)
    python ~/.agents/skills/docx/scripts/translate.py apply /workspace/in/file.docx /workspace/translated.json \
        /workspace/out/file-fr.docx

The same works for a .pptx. `extract` prints `outcome`, `segments` and `characters`; translate in
batches of about 60 segments, and leave numbers, codes, names and links as they are. `apply`
prints `outcome`, `file`, `translated`, `kept_original` (each segment whose tags did not come back
whole, left in the original language: fix and apply again), and `overflow`: each box the longer
words no longer fit, after shrinking its text to no less than 70%. On a slide that is a text box
of fixed size; in a Word file, a table row of exact height. Hand back nothing with an overflow
without saying where.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import shutil
import sys
import zipfile
from pathlib import Path

from docx.oxml.ns import nsmap
from lxml import etree
from pptx.oxml.ns import qn as deck_name

# The Office namespaces, as python-docx and python-pptx name them (MX13).
W = nsmap["w"]
A = nsmap["a"]
P = deck_name("p:sp")[1:].split("}")[0]
XML_SPACE = f"{{{nsmap['xml']}}}space"
PARSER = etree.XMLParser(resolve_entities=False, no_network=True, huge_tree=False)
TAG = re.compile(r"<r(\d+)>(.*?)</r\1>", re.S)
MOST_SEGMENTS = 20_000
MOST_PART_BYTES = 50 * 1024 * 1024
#: Every part together, pictures and media included, as a phone's document runs (decision MY5).
MOST_PACKAGE_BYTES = 512 * 1024 * 1024
MOST_PARTS = 10_000
#: Text shrinks to no less than this share of its size before a box is said to overflow.
LEAST_SCALE = 0.7


def emit(payload: dict) -> None:
    print(json.dumps(payload, ensure_ascii=False))


def kind_of(path: Path) -> str:
    suffix = path.suffix.lower()
    if suffix not in (".docx", ".pptx"):
        raise ValueError("Give a .docx or a .pptx.")
    return suffix[1:]


def text_parts(names: list[str], kind: str) -> list[str]:
    if kind == "docx":
        pattern = re.compile(r"^word/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$")
    else:
        pattern = re.compile(r"^ppt/(slides/slide\d+|notesSlides/notesSlide\d+)\.xml$")
    return sorted((name for name in names if pattern.match(name)), key=lambda name: [int(n) if n.isdigit() else n for n in re.split(r"(\d+)", name)])


def read_parts(path: Path, kind: str) -> tuple[zipfile.ZipFile, dict[str, etree._Element]]:
    archive = zipfile.ZipFile(path)
    # The whole package is held to its limits before a byte is inflated: a part a translation does
    # not touch is still copied, so a bomb among the pictures would fill the disk (MY5). A part that
    # inflates past the size it declares fails its CRC in zipfile, so a lie cannot pass.
    every = archive.infolist()
    if len(every) > MOST_PARTS or sum(info.file_size for info in every) > MOST_PACKAGE_BYTES:
        archive.close()
        raise ValueError("It expands to more than a document needs (a decompression bomb?).")
    total = 0
    parts = {}
    for name in text_parts(archive.namelist(), kind):
        info = archive.getinfo(name)
        total += info.file_size
        if info.file_size > MOST_PART_BYTES or total > 4 * MOST_PART_BYTES:
            raise ValueError("It expands to more than a document needs (a decompression bomb?).")
        parts[name] = etree.fromstring(archive.read(name), PARSER)
    return archive, parts


def paragraphs(root: etree._Element, kind: str):
    ns = W if kind == "docx" else A
    return list(root.iter(f"{{{ns}}}p"))


def runs_of(paragraph: etree._Element, kind: str) -> list[list[etree._Element]]:
    """Each run's text nodes, for the runs that belong to this paragraph and not to one nested in it."""
    ns = W if kind == "docx" else A
    runs: dict[int, list[etree._Element]] = {}
    order: list[int] = []
    for node in paragraph.iter(f"{{{ns}}}t"):
        owner = next(ancestor for ancestor in node.iterancestors(f"{{{ns}}}p"))
        if owner is not paragraph:
            continue
        run = node.getparent()
        key = id(run)
        if key not in runs:
            runs[key] = []
            order.append(key)
        runs[key].append(node)
    return [runs[key] for key in order]


def run_text(nodes: list[etree._Element]) -> str:
    return "".join(node.text or "" for node in nodes)


def worth_translating(text: str) -> bool:
    return bool(re.search(r"[^\W\d_]", text))


def segments_of(parts: dict[str, etree._Element], kind: str):
    for name, root in parts.items():
        for index, paragraph in enumerate(paragraphs(root, kind)):
            runs = runs_of(paragraph, kind)
            texts = [run_text(nodes) for nodes in runs]
            if not worth_translating("".join(texts)):
                continue
            yield f"{name}#{index}", paragraph, runs, texts


def marked_text(texts: list[str]) -> str:
    filled = [(number, text) for number, text in enumerate(texts, start=1) if text]
    if len(filled) == 1:
        return filled[0][1]
    return "".join(f"<r{number}>{text}</r{number}>" for number, text in filled)


def extract(source: Path, out: Path) -> dict:
    kind = kind_of(source)
    archive, parts = read_parts(source, kind)
    archive.close()
    segments = [{"id": sid, "text": marked_text(texts)} for sid, _, _, texts in segments_of(parts, kind)]
    if len(segments) > MOST_SEGMENTS:
        return {"outcome": "refused", "why": f"It has more than {MOST_SEGMENTS} paragraphs to translate."}
    out.write_text(json.dumps({"segments": segments}, ensure_ascii=False, indent=1), encoding="utf-8")
    return {"outcome": "ok", "file": str(out), "segments": len(segments), "characters": sum(len(s["text"]) for s in segments)}


def placed(texts: list[str], translated: str) -> list[str] | None:
    """The translation split back into the runs, or None when its tags did not come back whole."""
    filled = [number for number, text in enumerate(texts, start=1) if text]
    if len(filled) == 1:
        if TAG.search(translated):
            return None
        out = list(texts)
        out[filled[0] - 1] = translated
        return out
    found = TAG.findall(translated)
    numbers = [int(number) for number, _ in found]
    if sorted(numbers) != filled or TAG.sub("", translated).strip():
        return None
    out = [""] * len(texts)
    # Each run gets the words tagged with its number, so every word keeps its run's look.
    for number, words in found:
        out[int(number) - 1] = words
    return out


def write_runs(runs: list[list[etree._Element]], texts: list[str]) -> None:
    for nodes, text in zip(runs, texts):
        first, *rest = nodes
        first.text = text
        if text != text.strip():
            first.set(XML_SPACE, "preserve")
        for node in rest:
            node.text = ""


# Fit -------------------------------------------------------------------------------------------

EMU_PER_PT = 12_700


def estimated_height(paragraph_texts: list[tuple[str, float]], width_pt: float, scale: float) -> float:
    """Points the words take in a box this wide: about half an em a character, 1.2 lines."""
    height = 0.0
    for text, size in paragraph_texts:
        size *= scale
        per_line = max(1, int(width_pt / (size * 0.5)))
        lines = max(1, math.ceil(len(text) / per_line))
        height += lines * size * 1.2
    return height


def run_size(nodes: list[etree._Element], kind: str, default: float) -> float:
    run = nodes[0].getparent()
    if kind == "docx":
        size = run.find(f"{{{W}}}rPr/{{{W}}}sz")
        return int(size.get(f"{{{W}}}val")) / 2 if size is not None else default
    props = run.find(f"{{{A}}}rPr")
    return int(props.get("sz")) / 100 if props is not None and props.get("sz") else default


def scale_runs(runs: list[list[etree._Element]], kind: str, scale: float, default: float) -> None:
    for nodes in runs:
        run = nodes[0].getparent()
        size = run_size(nodes, kind, default)
        new = size * scale
        if kind == "docx":
            props = run.find(f"{{{W}}}rPr")
            if props is None:
                props = etree.SubElement(run, f"{{{W}}}rPr")
                run.remove(props)
                run.insert(0, props)
            node = props.find(f"{{{W}}}sz")
            if node is None:
                node = etree.SubElement(props, f"{{{W}}}sz")
            node.set(f"{{{W}}}val", str(max(2, round(new * 2))))
        else:
            props = run.find(f"{{{A}}}rPr")
            if props is None:
                props = etree.Element(f"{{{A}}}rPr", lang="en-US")
                run.insert(0, props)
            props.set("sz", str(max(100, round(new * 100))))


def boxes(root: etree._Element, kind: str):
    """(name, width pt, height pt, paragraphs) for each box of fixed size whose words could spill."""
    if kind == "pptx":
        for shape in root.iter(f"{{{P}}}sp"):
            ext = shape.find(f"{{{P}}}spPr/{{{A}}}xfrm/{{{A}}}ext")
            body = shape.find(f"{{{P}}}txBody")
            if ext is None or body is None or body.find(f"{{{A}}}bodyPr/{{{A}}}spAutoFit") is not None:
                continue
            name = shape.find(f"{{{P}}}nvSpPr/{{{P}}}cNvPr")
            width = int(ext.get("cx")) / EMU_PER_PT - 14.4
            height = int(ext.get("cy")) / EMU_PER_PT - 7.2
            yield (name.get("name") if name is not None else "a box"), width, height, body.findall(f"{{{A}}}p")
        return
    for row in root.iter(f"{{{W}}}tr"):
        exact = row.find(f"{{{W}}}trPr/{{{W}}}trHeight")
        if exact is None or exact.get(f"{{{W}}}hRule") != "exact":
            continue
        height = int(exact.get(f"{{{W}}}val")) / 20 - 4
        for cell in row.findall(f"{{{W}}}tc"):
            width_node = cell.find(f"{{{W}}}tcPr/{{{W}}}tcW")
            if width_node is None or width_node.get(f"{{{W}}}type") != "dxa":
                continue
            width = int(width_node.get(f"{{{W}}}w")) / 20 - 10.8
            yield "a table cell", width, height, cell.findall(f"{{{W}}}p")


def fit(parts: dict[str, etree._Element], kind: str) -> list[dict]:
    default = 18.0 if kind == "pptx" else 11.0
    overflow = []
    for name, root in parts.items():
        for label, width, height, paras in boxes(root, kind):
            runs = [runs_of(paragraph, kind) for paragraph in paras]
            texts = [("".join(run_text(nodes) for nodes in rs), run_size(rs[0], kind, default) if rs else default) for rs in runs]
            if estimated_height(texts, width, 1.0) <= height:
                continue
            scale = 1.0
            while scale > LEAST_SCALE and estimated_height(texts, width, scale) > height:
                scale = round(scale - 0.05, 2)
            for rs in runs:
                scale_runs(rs, kind, scale, default)
            if estimated_height(texts, width, scale) > height:
                overflow.append({"part": name, "box": label, "shrunk_to": scale})
    return overflow


def apply(source: Path, translations_path: Path, target: Path) -> dict:
    kind = kind_of(source)
    if target.resolve() == source.resolve():
        return {"outcome": "refused", "why": "Write the translation beside the original, never over it."}
    translations = json.loads(translations_path.read_text(encoding="utf-8"))
    if isinstance(translations, dict) and "segments" in translations:
        translations = {s["id"]: s["text"] for s in translations["segments"]}
    archive, parts = read_parts(source, kind)
    done, kept = 0, []
    for sid, _paragraph, runs, texts in segments_of(parts, kind):
        translated = translations.get(sid)
        if not isinstance(translated, str):
            kept.append(sid)
            continue
        split = placed(texts, translated)
        if split is None:
            kept.append(sid)
            continue
        write_runs(runs, split)
        done += 1
    overflow = fit(parts, kind)
    target.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as out:
        for info in archive.infolist():
            if info.filename in parts:
                out.writestr(info, etree.tostring(parts[info.filename], xml_declaration=True, encoding="UTF-8", standalone=True))
            else:
                # Copied in pieces, never whole in memory (MY5).
                with archive.open(info) as part, out.open(info, "w", force_zip64=True) as copy:
                    shutil.copyfileobj(part, copy, 1024 * 1024)
    archive.close()
    return {
        "outcome": "ok" if not kept and not overflow else "partly",
        "file": str(target),
        "translated": done,
        "kept_original": kept[:200],
        "overflow": overflow,
    }


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="Translate a Word file or a deck, keeping its layout.")
    commands = parser.add_subparsers(dest="command", required=True)
    one = commands.add_parser("extract")
    one.add_argument("source", type=Path)
    one.add_argument("--out", type=Path, required=True)
    two = commands.add_parser("apply")
    two.add_argument("source", type=Path)
    two.add_argument("translations", type=Path)
    two.add_argument("target", type=Path)
    args = parser.parse_args(argv)
    try:
        result = extract(args.source, args.out) if args.command == "extract" else apply(args.source, args.translations, args.target)
    except (ValueError, KeyError, zipfile.BadZipFile, etree.XMLSyntaxError, json.JSONDecodeError) as error:
        result = {"outcome": "refused", "why": f"{type(error).__name__}: {error}"}
    emit(result)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
