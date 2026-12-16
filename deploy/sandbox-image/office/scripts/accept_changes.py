"""Accept all tracked changes in a DOCX file, without LibreOffice.

    python accept_changes.py <input.docx> <output.docx>

Ours (decision HX51), in place of Anthropic's accept_changes.py, which drove a
LibreOffice macro (MPL, waiting on counsel). Same arguments and messages. In
every story part (the body, headers, footers, footnotes, endnotes, comments):

- an insertion (`w:ins`, `w:moveTo`) keeps its content and loses the mark;
- a deletion (`w:del`, `w:moveFrom`) goes, content and all;
- a deleted paragraph mark joins that paragraph to the next one, as Word does,
  so a paragraph whose every run was deleted disappears with it;
- a table row marked deleted goes, and an inserted one stays unmarked;
- the records of formatting changes (`w:rPrChange`, `w:pPrChange` and the
  like) go, so the current formatting stands.

Everything else in the file is copied byte for byte.
"""

import argparse
import re
import shutil
import tempfile
import zipfile
from pathlib import Path

from lxml import etree

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
STORY = re.compile(r"^word/(document|header\d*|footer\d*|footnotes|endnotes|comments)\.xml$")
CHANGE_RECORDS = ["rPrChange", "pPrChange", "sectPrChange", "tblPrChange", "trPrChange", "tcPrChange", "tblGridChange", "tblPrExChange", "numberingChange"]
MARKERS = ["moveFromRangeStart", "moveFromRangeEnd", "moveToRangeStart", "moveToRangeEnd", "customXmlInsRangeStart", "customXmlInsRangeEnd", "customXmlDelRangeStart", "customXmlDelRangeEnd"]


def q(name):
    return f"{{{W}}}{name}"


def unwrap(element):
    parent = element.getparent()
    index = parent.index(element)
    for child in list(element):
        parent.insert(index, child)
        index += 1
    remove_keep_tail(element)


def remove_keep_tail(element):
    parent = element.getparent()
    if element.tail:
        previous = element.getprevious()
        if previous is not None:
            previous.tail = (previous.tail or "") + element.tail
        else:
            parent.text = (parent.text or "") + element.tail
    parent.remove(element)


def accept(root):
    for name in CHANGE_RECORDS + MARKERS:
        for element in list(root.iter(q(name))):
            remove_keep_tail(element)
    # Rows: a deleted row goes, an inserted row stays.
    for row in list(root.iter(q("tr"))):
        properties = row.find(q("trPr"))
        if properties is None:
            continue
        if properties.find(q("del")) is not None:
            remove_keep_tail(row)
            continue
        for mark in properties.findall(q("ins")):
            properties.remove(mark)
    # Deleted content goes; inserted content stays.
    for name in ("del", "moveFrom"):
        for element in list(root.iter(q(name))):
            if element.getparent() is not None and element.getparent().tag != q("rPr"):
                remove_keep_tail(element)
    for name in ("ins", "moveTo"):
        for element in list(root.iter(q(name))):
            if element.getparent() is not None and element.getparent().tag != q("rPr"):
                unwrap(element)
    # Paragraph marks: an inserted mark simply stays; a deleted one joins the
    # paragraph to the next, which keeps its own paragraph properties.
    for mark in list(root.iter(q("ins"))):
        if mark.getparent() is not None and mark.getparent().tag == q("rPr"):
            mark.getparent().remove(mark)
    for paragraph in list(root.iter(q("p"))):
        properties = paragraph.find(q("pPr"))
        run_properties = properties.find(q("rPr")) if properties is not None else None
        deleted = run_properties.find(q("del")) if run_properties is not None else None
        if deleted is None:
            continue
        run_properties.remove(deleted)
        following = paragraph.getnext()
        while following is not None and following.tag != q("p"):
            following = following.getnext() if following.tag in (q("bookmarkStart"), q("bookmarkEnd")) else None
        if following is None:
            continue
        content = [child for child in paragraph if child.tag != q("pPr")]
        anchor = following.find(q("pPr"))
        position = 0 if anchor is None else following.index(anchor) + 1
        for child in content:
            following.insert(position, child)
            position += 1
        remove_keep_tail(paragraph)
    # Any run-level deletion mark left on a run that survived.
    for mark in list(root.iter(q("del"))):
        if mark.getparent() is not None and mark.getparent().tag == q("rPr"):
            mark.getparent().remove(mark)
    return root


def accept_changes(input_file, output_file):
    input_path, output_path = Path(input_file), Path(output_file)
    if not input_path.exists():
        return None, f"Error: Input file not found: {input_file}"
    if input_path.suffix.lower() != ".docx":
        return None, f"Error: Input file is not a DOCX file: {input_file}"
    parser = etree.XMLParser(resolve_entities=False, no_network=True, huge_tree=True)
    try:
        with zipfile.ZipFile(input_path) as source:
            changed = {}
            for name in source.namelist():
                if STORY.match(name):
                    root = etree.fromstring(source.read(name), parser)
                    changed[name] = etree.tostring(accept(root), xml_declaration=True, encoding="UTF-8", standalone=True)
            output_path.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(delete=False, dir=output_path.parent, suffix=".docx") as handle:
                temporary = Path(handle.name)
            with zipfile.ZipFile(temporary, "w") as target:
                for info in source.infolist():
                    data = changed.get(info.filename)
                    target.writestr(info, data if data is not None else source.read(info.filename))
            shutil.move(temporary, output_path)
    except (zipfile.BadZipFile, etree.XMLSyntaxError, KeyError) as error:
        return None, f"Error: Could not read {input_file}: {error}"
    return True, f"Successfully accepted all tracked changes: {input_file} -> {output_file}"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Accept all tracked changes in a DOCX file")
    parser.add_argument("input_file", help="Input DOCX file with tracked changes")
    parser.add_argument("output_file", help="Output DOCX file (clean, no tracked changes)")
    args = parser.parse_args()
    _, message = accept_changes(args.input_file, args.output_file)
    print(message)
    if "Error" in message:
        raise SystemExit(1)
