"""The code machine's own tools (decisions HX50 to HX58).

Small programs the code agent's skills call inside the machine: recalculating
a workbook, rendering pages to look at, converting files, cutting media, OCR,
cut-outs and the Office helpers. Each prints one JSON object whose `outcome`
comes from the closed list in `common.OUTCOMES`, so whatever reads the result
can count it without reading a person's file names or words.

The `office` package is adapted from Anthropic's Office skills (Apache-2.0);
see office/LICENSE.txt and office/NOTICE. Everything else here is ours.
"""
