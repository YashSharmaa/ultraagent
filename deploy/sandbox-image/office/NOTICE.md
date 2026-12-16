# The Office helpers in the code machine

Installed at `/opt/sandbox/office` in the sandbox image (decision HX51).

## Where they come from

Adapted from Anthropic's Office skills, `anthropics/skills` at commit
`1780c5e5a552fd4d1c9d6a7b0cab26b0c2bef064` (1780c5e, "Update docx, pptx, xlsx, and
pdf skills (#2217)", 2026-11-14), folders `skills/docx`, `skills/pptx`, `skills/xlsx`
and `skills/pdf`. They were first taken at `2c5958ecac7cee2b583967a2c4981d0f4a75c579`
(2026-11-06, the commit that moved the Office skills to Apache 2.0, decision HX51)
and re-pinned to 1780c5e in field round 1 (decision SBX1). They are under the Apache License 2.0, whose text is
`LICENSE.txt` beside this file. Copyright Anthropic, PBC. The OOXML schema files
under `scripts/office/schemas` came with them unchanged: they are the ECMA-376 and
ISO/IEC 29500 schemas and Microsoft's published extension schemas.

## What we changed

- **One copy of the shared `office` package.** Upstream ships the same
  `scripts/office` in the docx, pptx and xlsx skills (identical, checked); here it
  is `scripts/office`, and the docx, pptx and xlsx scripts sit beside it in
  `scripts/`. The pdf skill's scripts are in `pdf/scripts`.
- **`scripts/office/soffice.py` is left out.** It configured LibreOffice (MPL-2.0,
  with LGPL and GPL parts), which waits on counsel and is not in the image.
- **`scripts/accept_changes.py` is ours.** Upstream drove a LibreOffice macro;
  this one accepts the changes in the XML itself, with the same arguments.
- **`scripts/thumbnail.py` is ours.** Upstream rendered through LibreOffice and
  `pdftoppm` (poppler, GPL); this one draws each slide approximately from its
  shapes (`sandbox_tools.render`), with the same arguments and output names.
- **`scripts/recalc.py` is ours.** Upstream recalculated through LibreOffice; this
  one runs `sandbox-recalc`, which evaluates with IronCalc (Apache-2.0 or MIT) and
  prints the same JSON fields (decision HX52).
- **`pdf/scripts/convert_pdf_to_images.py`**: pages are drawn with pypdfium2
  instead of `pdf2image`, which needs poppler (GPL). Marked at the top.

Every other file is as upstream wrote it at 1780c5e, the two it added among them:
`scripts/apply_theme.js` (a deck's own theme colours, the dash and `crossesAt`
checks, and dropping the ZIP's folder entries, which cloud co-editing in Drive and
SharePoint has refused) and `scripts/slide_text.py` (a deck as markdown, through
python-pptx). Upstream's `redlining.py` now makes its word diff with `difflib`
itself, so our earlier change to it is gone. Upstream's `scripts/thumbnail.py`,
`scripts/accept_changes.py` and `scripts/recalc.py` at 1780c5e still drive
LibreOffice, so ours stay; `recalc.py` prints the same JSON fields. The procedures that call these scripts
are the code agent's skills, in `agent/subagents/code-agent/skills/`, also adapted
from the same commit and marked there.
