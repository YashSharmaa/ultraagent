---
description: "Use whenever a deck is involved (.pptx or .potx) as input, output or both: make slides or a pitch deck, read or summarise one, edit or fix slides in their own template, combine or split decks, speaker notes, layouts."
license: "Apache-2.0, adapted from Anthropic's pptx skill; full text at /opt/sandbox/office/LICENSE.txt"
---

<!-- Adapted from Anthropic's pptx skill, anthropics/skills commit 1780c5e (Apache-2.0), changed for the sealed
code machine: the scripts live at /opt/sandbox/office/scripts; slides are checked with sandbox-render and
thumbnail.py, our own approximate drawing, instead of LibreOffice and pdftoppm; no icon packages or sharp; .ppt
is not convertible here; nothing is installed at run time; design choices come from the design skill. See
/opt/sandbox/office/NOTICE.md. -->

# Decks: create, edit, read

A `.pptx` is a ZIP archive of XML files. Choose your approach by task:

| Task                                          | Approach                                                                                                                              |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| **Create** a new deck                         | Write a `pptxgenjs` script (gotchas below), built as a [structured deck](#structured-decks) unless they ask for a quick throwaway     |
| **Edit** a deck, or build from their template | unzip, edit `ppt/slides/slideN.xml`, zip                                                                                              |
| **Read** content                              | `slide_text.py deck.pptx` (one block per slide under `<!-- Slide number: N -->`); a picture of each slide: `sandbox-render deck.pptx` |

Everything named here is on the machine already, and there is no network: never `npm install` or `pip install`.

**Design first.** Before you choose a palette, fonts or layouts, read the `design` skill (`$HOME/.agents/skills/design/SKILL.md`) and its slides reference (`references/design-slides.md` beside it). A brand kit they gave you beats both it and the Design section below. Before you hand the file back, follow `references/verify.md` beside it: render, look, then ship or fix.

## Scripts

All under `/opt/sandbox/office/scripts/`.

| Script                                                                                                                                  | What it does                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `slide_text.py deck.pptx`                                                                                                               | Every slide's title, text, tables, chart data (scatter and bubble charts: series names only), picture alt text and speaker notes, as markdown, top to bottom. Reads `.potx` too                                                                                                                                                                                                                      |
| `apply_theme.js`                                                                                                                        | Writes a deck's own 12 theme colours and theme name into `ppt/theme/theme1.xml` after `pres.writeFile()`, mends `crossesAt="autoZero"`, refuses a bad hex or dash style, and drops the ZIP's folder entries. Node module (`const { applyTheme } = require("/opt/sandbox/office/scripts/apply_theme.js")`) or CLI (`node /opt/sandbox/office/scripts/apply_theme.js deck.pptx theme.json [out.pptx]`) |
| `thumbnail.py deck.pptx <prefix>`                                                                                                       | A labelled grid of every slide, for picking template layouts, plus any overflow or overlap it sees. `.pptx` only. Always pass a prefix named after the deck: the default, `thumbnails`, overwrites another deck's grids                                                                                                                                                                              |
| `add_slide.py unpacked/ slide2.xml [--after slideN.xml]`                                                                                | Duplicates a slide (or a `slideLayoutN.xml`) with all the package bookkeeping. Also takes a `.pptx` with `-o out.pptx`                                                                                                                                                                                                                                                                               |
| `clean.py unpacked/`                                                                                                                    | Deletes slides, media and relationships nothing references. Run it **after** `<p:sldIdLst>` is final                                                                                                                                                                                                                                                                                                 |
| `~/.agents/skills/pptx/scripts/translate.py extract deck.pptx --out segments.json`, then `apply deck.pptx translated.json deck-fr.pptx` | Translates a deck keeping every run's look (the docx skill says how to fill `translated.json`). A fixed box its longer words overflow is shrunk to no less than 70%; one still too small is named in `overflow`: fix that slide by hand                                                                                                                                                              |
| `office/validate.py deck.pptx [--original src.pptx]`                                                                                    | Schema, relationship, content-type, chart and slide checks; each failure names its fix. Pass `--original` for any deck made from a template, so the template's own schema errors don't read as yours                                                                                                                                                                                                 |

## Creating with pptxgenjs: gotchas

Write the script and `require('pptxgenjs')` directly. The model knows the API; these are the footguns:

- **Set `pres.layout` before adding slides.** The default canvas is `LAYOUT_16x9`, 10 by 5.625 inches, not 13.3 wide. Coordinates past the edge are written, not clamped: the shape just isn't on the slide. (`LAYOUT_WIDE` is 13.3 by 7.5.)
- **Hex colours: never `#`, never 8 digits.** `color: "FF0000"`. Both `"#FF0000"` and alpha in the hex (`"00000020"`) **corrupt the file**. For translucency, `transparency: 0-100` on fills and images, `opacity: 0.0-1.0` on shadows; each is silently ignored on the other.
- **pptxgenjs changes option objects in place** (to EMU on first use). Never share one `shadow` or options object across two `add*` calls: build a fresh one each time.
- **A shadow's `offset` must be at least 0**; a negative one corrupts the file. To cast it upward, use `angle: 270` with a positive offset.
- **`letterSpacing` is silently ignored**; the real option is `charSpacing`.
- **Lists:** `bullet: true` on each item, never a typed bullet (it renders twice). `breakLine: true` on every array item but the last. Space bulleted paragraphs with `paraSpaceAfter`, not `lineSpacing` (huge gaps).
- **One `new pptxgen()` per output file**; never reuse an instance.
- **`rectRadius` works only on `ROUNDED_RECTANGLE`**, not `RECTANGLE`.
- **No gradient fills**: use a gradient picture as the background (draw one with Pillow).
- **Text boxes have padding inside them**: `margin: 0` whenever text must line up with a shape or line at the same x.
- **Speaker notes go in `slide.addNotes("...")`**, once per slide, never in a text box.
- **Every `addText` without a `placeholder` needs `isTextBox: true`**, or screen readers announce the text as a "graphic". No visual change.
- **Keep charts native.** `addChart()` for everything PowerPoint can chart (an array of `{type, data, options}` for combos). For what the library doesn't expose (trendlines, error bars), compute the extra series yourself or post-process the OOXML; don't fall back to a picture. Only charts PowerPoint has no form for (Sankey, network, chord) go in as pictures, drawn with matplotlib.
- **Default charts render bare.** Set `showTitle` and `title`, `showValue: true` and `dataLabelPosition`, `chartColors: [...]` from your palette, and quiet the frame (`catAxisLabelColor`, `valAxisLabelColor`, `valGridLine: { color, size }`, `catGridLine: { style: "none" }`, `showLegend: false` for one series).
- **On a stacked bar or column chart, `dataLabelPosition` must be `ctr`, `inEnd` or `inBase`.** `outEnd` **corrupts the file**.
- **A combo series on `secondaryValAxis` or `secondaryCatAxis` needs both `valAxes` and `catAxes`, two entries each.** Without them pptxgenjs writes axis ids it never declares, and PowerPoint **drops that chart** and calls the file corrupt.
- **After `writeFile()` and `applyTheme()`, run `python /opt/sandbox/office/scripts/office/validate.py deck.pptx`.** It reports many of the chart and slide faults PowerPoint refuses or repairs (the two above, a repeated `<c:order>`, a dash that is not a dash style, a non-numeric decimal, a NaN or Infinity position, an animation pointing at a shape that is gone), and names the fix. Fix them in your generator, not by editing the packed XML.
- **`defineSlideMaster()` makes a slide _layout_, not a master**: one `slideLayoutN.xml` per call, under one master you cannot change. Call them layouts when you talk to the person.
- **`pres.company` and a `defineSlideMaster()` `title` go into the XML unescaped**: an `&` there (`"Harrow & Sons"`) breaks `docProps/app.xml` or the layout, and `validate.py` fails. Write `&amp;` there and in the matching `masterName`. Everything else (`title`, `author`, section titles, `objectName`, notes, slide text) is escaped for you.
- **Never reorder the children of `<p:presentation>`.** pptxgenjs writes `<p:notesMasterIdLst>` right after `<p:sldIdLst>` and points both masters at one theme; move it and the deck no longer opens.
- **Icons:** there is no icon package here. Use simple shapes (a circle with a letter or a number), or draw a symbol with matplotlib or Pillow at 256 px or more and `addImage({ data: "image/png;base64," + data })`; the `image/png;base64,` prefix is required. An SVG can become a PNG through WeasyPrint and `sandbox-render`.

### Structured decks

A deck built on a theme, layouts, placeholders and sections can be restyled in one place and edited in PowerPoint without a fight. Build every new deck this way unless they ask for a quick throwaway.

1. **Theme first:** `const THEME = { name, headFontFace, bodyFontFace, colors: { dk1, lt1, dk2, lt2, accent1, accent2, accent3, accent4, accent5, accent6, hlink, folHlink } }`, colours in hex. With a brand kit, its colours fill these slots; without one, take a theme from the design skill. `pres.theme = { headFontFace, bodyFontFace }` takes the two fonts and nothing else. Name no font after that (titles get the heading font, other text the body font), except on chart text, which pptxgenjs hard-codes to Arial: give its `*FontFace` options `"+mn-lt"` (the body font; `"+mj-lt"` is the heading font).
2. **`const C = pres.SchemeColor` for every colour**: `C.text1` and `C.text2` are `dk1` and `dk2`, `C.background1` and `C.background2` are `lt1` and `lt2`, `C.accent1` to `C.accent6` the accents. A few options take **hex only**, read from `THEME`: `valGridLine.color`, `catGridLine.color`, `shadow.color`, and on a one-series bar chart `invertedColors` or more than one `chartColors`. A scheme colour there is written as `<a:srgbClr val="bg2"/>` without complaint (`applyTheme` then refuses the deck), and being hex, these won't follow a later change of theme.
3. **Sections:** `pres.addSection({ title })` just before that section's first slide, then `sectionTitle` on every `addSlide`. A slide without one, or a table's auto-paged continuation slides when the sections were all declared up front, lands in a stray "Default-N" section.
4. **One layout per slide frame** (`defineSlideMaster()`): title, section divider, title only, chart plus commentary, table; dark and light variants if the design alternates. Text regions are named placeholders carrying position, size, weight and `color`; chart, image and table placeholders need a `color` too, or prompt text and arrays of runs come out hard-coded `000000`. Footer text, logo and `slideNumber` go on the layout, never on a slide.
5. **Fill by name:** `addSlide({ masterName, sectionTitle })`, then `addText("…", { placeholder: "title" })` with no position, size or colour; anything the placeholder doesn't set (italic, `align`) still applies. A misspelt `placeholder` or `masterName` fails silently (a stray box at 0,0; the blank layout). Only `title`, `body` and `chart` placeholders fill by name alone: `addImage({ placeholder })` takes its x and y but not its size, so pass `w` and `h`; `addTable({ placeholder })` takes its x and y only, so always pass `w`, and when it auto-pages also pass `x`, `y` and `autoPageSlideStartY`, give the layout a bottom `margin` that clears the footer, and fill the continuation slides' titles through `slide.newAutoPagedSlides`.
6. **A layout is the frame, not the composition.** Cards, icons, stat callouts and pictures are still composed slide by slide on top of it, in scheme colours, each with an `objectName`; most content slides sit on the title-only layout.
7. **Write, then apply the theme:** `await pres.writeFile({ fileName: "deck.pptx" })`, then `await applyTheme("deck.pptx", THEME)`. pptxgenjs cannot write theme colours: until this runs, scheme colours resolve to Office's stock blue and orange. It throws, changing nothing, on a scheme colour in a hex-only option or a bad dash style: fix what it names and rebuild. It also drops the ZIP's folder entries, which have stopped files opening or co-editing in Drive and SharePoint.

## Editing existing decks and templates

Pick layouts first: `python /opt/sandbox/office/scripts/thumbnail.py template.pptx template-thumbs` writes `template-thumbs.jpg` (split into `template-thumbs-N.jpg` past 12 slides) and prints what it made. Use it with `slide_text.py` to map each part of the content onto a template slide, and vary the layouts. It only takes `.pptx`, so copy a `.potx` to a `.pptx` name first.

```bash
python3 -c "import sys,zipfile; zipfile.ZipFile(sys.argv[1]).extractall('unpacked')" deck.pptx
find unpacked -type l -delete                                          # their file is untrusted
python /opt/sandbox/office/scripts/add_slide.py unpacked/ slide2.xml --after slide2.xml
# reorder or delete slides: edit <p:sldIdLst> in ppt/presentation.xml
python /opt/sandbox/office/scripts/clean.py unpacked/                  # after deletions
# edit slide content in ppt/slides/slideN.xml
(cd unpacked && rm -f ../out.pptx && zip -X -D -r ../out.pptx .)      # from inside the folder; rm first; -D: no folder entries
python /opt/sandbox/office/scripts/office/validate.py out.pptx --original deck.pptx
```

Then run `check_kept` with their original and your file: our code compares them part by part and lists what of theirs was lost. `changed_parts` should name only the slides you were asked to change. Put back anything in `lost`, or say plainly what is gone and why.

- **Do all structural work (add, delete, reorder) before editing any slide's content.** `add_slide.py` copies a slide verbatim, so duplicating after you edit clones the edit; `clean.py` deletes any slide missing from `<p:sldIdLst>`, including one you just wrote.
- **Never copy a slide file by hand**: `add_slide.py` does every registration and says what it made. On a `.pptx`, **pass `-o`, or it rewrites the input in place.** A duplicated slide still references its source's chart, SmartArt and embedded parts, so editing one slide's chart changes the other's.
- **With python-pptx**, three things it won't do: duplicate a slide, keep formatting through `text_frame.text = "..."` (assign `run.text` instead), or read the SVG and EMF most template art uses.
- A legacy `.ppt` cannot be converted here (it needs LibreOffice, which this machine does not carry): say so and ask for a `.pptx`. A `.potx` unpacks and packs the same way; keep its extension.
- To reuse a template's icon or picture, duplicate a slide or layout that already holds it.
- When filling in a template: parse XML with `defusedxml.minidom` (ElementTree rewrites namespace prefixes and corrupts the deck); if the template has 4 slots and you have 3 items, delete the 4th item's whole group, not just its text; one `<a:p>` per list item, copying the sibling `<a:pPr>`, with `b="1"` on titles and inline labels; let bullets inherit from the layout; `xml:space="preserve"` on any `<a:t>` with leading or trailing spaces.
- Keep every slide of theirs you were not asked to change byte for byte: edit only the slide files the job names.
- **Delete an animated shape from a template slide, and delete that slide's `<p:timing>` too** (its animations go with it), or PowerPoint offers to repair the deck. `validate.py` names a stranded animation target, but a pass is not proof: it does not catch everything PowerPoint repairs.

## Deck content and flow

- **One message per slide.** A deck goes theme by theme, message by message.
- **A common structure is the pyramid:** the main message up front, a summary that previews the sections, the sections, then a conclusion, usually with next steps that act on the findings.
- **Match the structure to the size of the deck.** A short deck may need no introduction or conclusion; a long one may need dividers between topics.
- **Build toward what the deck is for:** a decision, agreement, a celebration, settling a disagreement, or opening a discussion.
- **Build for how it will be used.** A live deck gets narration, so few words and highly visual slides; a pre-read (a file shared in Drive or SharePoint) has to carry the whole story itself. Word-heavy slides suit subject experts reading offline; analytical reports lean on charts and tables.
- **Size a live deck to the talk:** about 1.5 to 2 minutes a slide, with time left for questions.

## Design

Plain bullets on white won't impress anyone. Pick a palette that fits the topic (one colour dominant, one or two supporting, one sharp accent); dark backgrounds for the title and closing slides and light ones for content, or dark throughout; one visual motif repeated on every slide. Every slide needs a visual element: a picture, a chart, a shape or a big number. Layouts: two columns, icon-and-text rows, a 2 by 2 grid, a half-bleed picture; big stat callouts (60 to 72 pt numbers with small labels), comparison columns, a timeline.

Typography: titles 36 to 44 pt bold, section headers 20 to 24 pt, body 14 to 16 pt, captions 10 to 12 pt. **These are floors in a deck you make:** once text reaches 14 pt body or 10 pt captions, cut words, enlarge the box or split the slide; never shrink further. When editing their deck or template, match its sizes. Margins at least 0.5 inch, gaps of 0.3 or 0.5 inch used consistently.

Avoid: the same layout twice in a row; centred body text; weak size contrast; generic blue; text-only slides; accent lines under titles; decorative colour bars or edge stripes; cream or beige backgrounds unasked; low-contrast text or icons; text that overflows its shape; a title ending in a full stop; titles that drift in position, font, size or alignment between slides of the same type; chart labels that change colour, font or size from chart to chart.

**Fonts.** The person's PowerPoint renders the fonts you name, not this machine. The preview here draws Calibri with Carlito, Cambria with Caladea, Arial with Liberation Sans, Times New Roman with Liberation Serif and Courier New with Liberation Mono: the same widths, so overflow checks hold. Prefer those for anything where fit matters. Any other font is drawn with Noto Sans, so leave about 10% slack in its boxes and don't trust the preview's fit. Never default to Aptos.

## QA (required)

Your first draft usually has a few real issues. Find and fix them, re-check only the slides you changed, and stop.

- **Content:** `python /opt/sandbox/office/scripts/slide_text.py output.pptx`, for missing content, typos and order. With a template, also `python /opt/sandbox/office/scripts/slide_text.py output.pptx | grep -iE "\bx{3,}\b|lorem|ipsum|\bTODO|\[insert|this.*(page|slide).*layout"`, and fix whatever it finds.
- **File:** `python /opt/sandbox/office/scripts/office/validate.py output.pptx` (and `--original src.pptx` for a template). Every failure names its fix; fix it in the generator.
- **Visual:** `sandbox-render output.pptx --out /tmp/slides` prints one PNG per slide and an `issues` list: text that runs past its box, shapes off the slide, text boxes that overlap. Fix every issue it lists, then open the PNGs with `read_file` and look for what it cannot see: crowding, uneven gaps, margins under 0.5 inch, misaligned columns, low contrast, leftover placeholders. Compare slides of the same type with each other: titles at different heights, a word split mid-word, or a figure parted from its unit ("26" on one line, "M" on the next).
- **Package:** `unzip -Z1 output.pptx | grep -c '/$'` must print `0`. A folder entry in the ZIP has stopped files opening or co-editing in Drive and SharePoint; `applyTheme` drops them, and so does `zip -dq output.pptx '*/'`.

**The preview is approximate, and you must say what it can't show.** It draws positions, sizes, fills, pictures, tables and text in the deck's fonts or their twins; charts, SmartArt, gradients and effects appear as labelled boxes. So check charts with `validate.py` and by reading their data back with python-pptx, and never tell the person a chart "looks right" from this preview.
