---
description: "Use whenever the job reads, makes, edits or redlines a Word document (.docx or .dotx): find and replace, tracked changes, comments, tables, pictures, letterheads, headings and page numbers, or turning content into a finished Word file. Not for PDFs or spreadsheets."
license: "Apache-2.0, adapted from Anthropic's docx skill; full text at /opt/sandbox/office/LICENSE.txt"
---

<!-- Adapted from Anthropic's docx skill, anthropics/skills commit 1780c5e (Apache-2.0), changed for the sealed
code machine: the scripts live at /opt/sandbox/office/scripts; reading uses markitdown and mammoth instead of
pandoc; checking a render uses sandbox-render instead of LibreOffice and pdftoppm; accepting changes needs no
LibreOffice; .doc is not convertible here; nothing is installed at run time; design choices come from the design
skill. See /opt/sandbox/office/NOTICE.md. -->

# Word documents: create, edit, read

A `.docx` is a ZIP archive of XML files. Choose your approach by task:

| Task                          | Approach                                                                                                                                                          |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Create** a new document     | Write a script with the `docx` npm package (gotchas below). Not python-docx: its blank template carries a `w:zoom` the schema rejects, and `validate.py` fails it |
| **Edit** an existing document | unzip, edit `word/document.xml`, zip (docx-js cannot open existing files)                                                                                         |
| **Read** content              | `markitdown file.docx` for Markdown; `mammoth` (Python) for HTML                                                                                                  |

Everything named here is already on the machine. There is no network: never run `npm install` or `pip install`. The scripts below are under `/opt/sandbox/office/scripts/`.

**Design first.** Before you choose fonts, colours, spacing or the page, read the `design` skill (`$HOME/.agents/skills/design/SKILL.md`) and its documents reference (`references/design-docs.md` beside it). A brand kit they gave you beats it. Before you hand the file back, follow `references/verify.md` beside it: render, look, then ship or fix.

## Creating with docx-js: gotchas

Write the script and `require('docx')` directly. The model knows the API; these are the footguns:

- **Headings: style every level you use** (`title`, `heading1`, `heading2`…) in `styles.default`, for example `heading1: { run: { font: "Arial", size: 32, bold: true }, paragraph: { spacing: { before: 240, after: 120 }, keepNext: true } }`. Every level needs its own font (even with a document default), a `before` and an `after` (even if 0) and `keepNext`: the built-in styles set none of them, so an unstyled heading can sit alone at the foot of a page.
- **Page size defaults to A4.** For US Letter set `page: { size: { width: 12240, height: 15840 } }` (DXA; 1440 = 1 inch). Use A4 for India and Australia unless told otherwise.
- **Landscape:** pass portrait dimensions and `orientation: PageOrientation.LANDSCAPE`; docx-js swaps width and height itself.
- **Tables need both widths:** `columnWidths` on the table and `width` on every cell, both in `WidthType.DXA` (percentages break in Google Docs). The columns must add up to the table's width.
- **Table shading:** `ShadingType.CLEAR`, never `SOLID` (renders black).
- **Lists:** never type a bullet character; use a `numbering` config with `LevelFormat.BULLET`.
- **`ImageRun` needs `type:`** (`"png"`, `"jpg"` and so on).
- **`PageBreak` goes inside a `Paragraph`.**
- **Never put `\n` in text:** use separate `Paragraph` elements.
- **Table of contents:** headings must use the built-in `HeadingLevel.*`; custom heading styles need `outlineLevel` or they won't appear.
- **No table as a horizontal rule:** use a paragraph's bottom border.
- **A dot leader or text aligned right on the same line:** `PositionalTab` (`alignment: PositionalTabAlignment.RIGHT`, `leader: PositionalTabLeader.DOT`) inside a `TextRun`, not dots or spaces.

## Check the output

After writing a `.docx`, drop the ZIP's folder entries, then look at it:

```bash
zip -dq output.docx '*/' >/dev/null || true   # Word has refused a file with them when opened through Drive or SharePoint co-editing
python /opt/sandbox/office/scripts/office/validate.py output.docx
sandbox-render output.docx --out /tmp/look    # prints the PNG paths; open them with read_file
```

`unzip -Z1 output.docx | grep -c '/$'` must then print `0`.

This render is approximate: mammoth and WeasyPrint show the content, tables, pictures and headings in the document's styles, but not Word's own line and page breaks, headers, footers or columns. Use it to catch missing content, broken tables and pictures; check page layout in the XML and by reasoning, and say so when it matters. Then read it back with a second library: `markitdown output.docx`.

## Editing existing documents

A legacy `.doc` cannot be converted here (it needs LibreOffice, which this machine does not carry). Say so, and ask for a `.docx`.

```bash
unzip -q doc.docx -d unpacked/
find unpacked -type l -delete   # their file is untrusted: drop any symbolic links
python /opt/sandbox/office/scripts/merge_runs.py unpacked/   # coalesce fragmented runs so text is findable
# edit unpacked/word/document.xml in place; do not reformat or pretty-print it
(cd unpacked && rm -f ../out.docx && zip -X -D -r ../out.docx .)   # -D: no folder entries
python /opt/sandbox/office/scripts/office/validate.py out.docx --original doc.docx   # XSD checks; --auto-repair fixes common issues
# redlining? add --author "<the name you redlined under>" to check every edit is tracked
```

Then run `check_kept` with their original and your file, and put back or say plainly anything it lists as lost (comments, tracked changes, footnotes, headers).

Word splits text across many `<w:r>` runs (revision ids, spell-check marks), so a phrase you can see often isn't one contiguous string in the XML. `merge_runs.py` merges adjacent runs with the same formatting in `word/document.xml` without changing content or rendering; it also takes a `.docx` directly (`merge_runs.py doc.docx -o merged.docx`).

**Tracked changes:** when redlining, validate with `--author "<the name you redlined under>"` (it needs `--original`): it reports any text you changed without a `<w:ins>` or `<w:del>` around it, which is easy to do by accident and invisible in the accepted view. Wrap runs in `<w:ins>` or `<w:del>` with `w:id`, `w:author` and `w:date`. Inside `<w:del>`, the text element is `<w:delText>`, not `<w:t>`. A deleted paragraph mark (`<w:pPr><w:rPr><w:del w:id=".." w:author=".." w:date=".."/></w:rPr></w:pPr>`) means "join this paragraph to the next", so deleting a paragraph outright is that plus a `<w:del>` around every run. The `<w:del/>` comes before the rPr's other children; their order is set by the schema.

A clean copy with every tracked change accepted: `python /opt/sandbox/office/scripts/accept_changes.py in.docx out.docx`. It works on the XML itself: insertions stay, deletions go, a deleted paragraph mark joins its paragraph to the next (so a paragraph whose runs were all deleted disappears, as in Word), deleted table rows go, and formatting-change records go.

## Comments

Comments need six cross-linked files. Use the helper: directory mode when you will also edit `document.xml`, `.docx` mode otherwise.

```bash
python /opt/sandbox/office/scripts/comment.py unpacked/ "Fees and expenses cap is too low"
python /opt/sandbox/office/scripts/comment.py unpacked/ "Agreed" --parent 0
python /opt/sandbox/office/scripts/comment.py contract.docx "This cap is too low" -o annotated.docx
```

It writes the comment parts, the relationships and the content types, assigns ids, and prints the `<w:commentRangeStart>`, `<w:commentRangeEnd>` and `<w:commentReference>` markers to put in `word/document.xml`; until you place them, the comment exists but shows nowhere.

## Translate, keeping the layout

`python ~/.agents/skills/docx/scripts/translate.py extract in.docx --out segments.json`, translate every segment's `text` into a file `{"<id>": "<translation>"}` (in batches of about 60; keep each `<rN>...</rN>` round the words for that run, move it with them, never drop one; leave numbers, names, codes and links as they are), then `translate.py apply in.docx translated.json out.docx`. Each run keeps its own look. Fix every id in `kept_original` and apply again; say where any `overflow` is. A deck works the same with the pptx skill's `translate.py`.

## To PDF

`sandbox-convert in.docx out.pdf` makes a PDF through mammoth and WeasyPrint. It is the same approximation as the render above: tell the person it is a faithful copy of the content, not of Word's page layout, and offer the `.docx` itself when layout matters.
