---
description: "Use to change a file's format: anything to PDF (HEIC photos, Word, EPUB, Apple Numbers, Excel, CSV, text, PowerPoint), HEIC to JPEG, Numbers to Excel, CSV to Excel and back, pictures to PDF. Says plainly when a format (Keynote, Pages, old Office) cannot be converted here."
---

# Converting files

## Anything to PDF

```bash
python ~/.agents/skills/convert/scripts/to_pdf.py /workspace/in/<file> [--out /workspace/out/<name>.pdf]
```

It makes the PDF, checks it opens, counts its pages and draws **page 1 as a picture** (`picture`, at most 1,400 pixels wide), which you open with `read_file` and look at before handing anything back. It prints one JSON object: `outcome` (`ok` or `could_not_convert`), `wrote`, `pages`, `approximate`, `lost` (what the PDF does not keep) and `says`.

| From                      | How, and how faithful                                                                                            |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `.heic` `.heif`, pictures | libheif and Pillow. Exact, turned upright, location and camera data left out                                     |
| `.docx`                   | mammoth and WeasyPrint. Approximate: the text, tables, pictures and headings, not Word's own page layout. Say so |
| `.epub`                   | Its chapters in the spine's reading order, with their styles and pictures                                        |
| `.numbers`                | numbers-parser, every table laid out. Values only: Numbers' formulas arrive as their results. Say so             |
| `.xlsx` `.csv` `.tsv`     | The values laid out as tables; a sheet over 3,000 rows is cut, and the PDF says so                               |
| `.pptx`                   | Each slide drawn as a picture: approximate, and its text cannot be selected. Say so                              |
| `.html` `.txt` `.md`      | WeasyPrint, loading only files beside it                                                                         |

**Not here**: Keynote (`.key`) and Pages need Apple's apps; `.doc`, `.ppt`, `.xls`, OpenDocument and `.rtf` need LibreOffice, which this machine does not carry. The script writes nothing and `says` what to send instead (an export to PDF, Word or PowerPoint). Pass that on; never send a file that "mostly" converted without saying what was lost.

## Other conversions

`sandbox-convert <input> <output>`: the output's extension says what to make. It prints JSON, and writes nothing when it cannot do the job.

| From            | To                               | How                                                                    |
| --------------- | -------------------------------- | ---------------------------------------------------------------------- |
| `.heic` `.heif` | `.jpg` `.png` `.pdf`             | libheif. Exact, upright, metadata dropped (`--keep-metadata` keeps it) |
| `.docx`         | `.pdf` `.html`                   | mammoth and WeasyPrint, approximate                                    |
| `.numbers`      | `.xlsx`                          | numbers-parser. Every table to a sheet; values only                    |
| pictures        | `.pdf` or another picture format | Pillow, one page per picture                                           |
| `.csv`          | `.xlsx`                          | pandas, every column kept as text, as written                          |
| `.xlsx`         | `.csv`                           | pandas, the first sheet's values                                       |

After converting, open the result the way they will (`sandbox-render out.pdf --pages 1`, then `read_file`) before handing it back.
