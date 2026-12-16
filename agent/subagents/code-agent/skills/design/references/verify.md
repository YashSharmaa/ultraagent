---
description: "Use before handing back any deck, document, sheet or chart you made: render it, look at the pictures, and decide ship, fix, rebuild or recapture."
deferred: true
---

<!-- Adapted from Impeccable skill-v4.9.1 finish reviewer and craft floor (Apache-2.0, Copyright 2025 Paul Bakaus), changed for files the code agent makes in its sandbox. -->

# Design: verify before you hand it back

Follow the core `design` skill first. A file is not done when the script exits. It is done when you have looked at it drawn and it passes the checks below. Our own read-back runs the same hard checks on every file before it reaches anyone, so a file that fails here will be sent back to you anyway.

## 1. Render it, then look

- Decks: `python /opt/sandbox/office/scripts/thumbnail.py deck.pptx deck-thumbs`, then `read_file` each `deck-thumbs*.jpg`. Read what `thumbnail.py` prints too: it names any overflow or overlap it sees.
- Text: `python /opt/sandbox/office/scripts/slide_text.py deck.pptx` for what each slide really says.
- Documents and sheets: read them back with the parser you did not write them with, and render a picture where your tools can.
- Charts: open the image you saved, at the size it will be shown.

Judge only what the pictures and the read-back show. Your memory of what you meant to draw is not evidence.

## 2. The hard checks

Any one of these is a fix:

- **Contrast.** Body text at least 4.5:1 against what is behind it; text of 18 pt or more (14 pt bold) and chart marks at least 3:1. Never grey words on a coloured fill.
- **Type floors.** Slide titles at least 24 pt, body text at least 14 pt, a one-line caption or footer at least 9 pt. Split the slide rather than shrink below these.
- **Density.** At most 6 bullets on a slide. More means two slides, or keep the strongest.
- **Overflow.** No words running past their box, and no box past the slide's edge.
- **Overlap.** No text on top of other text, a chart or a table.
- **Leftovers.** No lorem ipsum, `[Insert …]`, `{{field}}`, "Click to add", "Your text here", `TODO`, or `XX%` placeholder figures.
- **Headings.** Levels go down one step at a time: an h2 is never followed by an h4.
- **Template tells.** No coloured stripe down the side of a block, no accent line under a title, and no small upper-case kicker label above it.
- **Numbers.** Every figure on a slide or sheet is in what the person said, in something you read for this task, or worked out from those. Otherwise look it up, take it out, or label the slide "illustrative".

These are advice, never a reason on their own to redo a file: em dashes everywhere, buzzwords (leverage, seamless, unlock, elevate, robust), and the "It's not X. It's Y." turn. Fix them when you are already changing the slide.

## 3. Decide: one word

Derive the verdict from the evidence, never from how it feels:

- **recapture**: the pictures are blank, half drawn, the wrong file or missing. Render again before judging anything.
- **rebuild**: the structure is wrong (the wrong format, slides in the wrong order, a layout that cannot hold the content). Start that part again.
- **fix**: any hard check above fails. List at most 8 fixes, most important first, each with the slide, page or cell it is on.
- **ship**: the pictures are valid and every hard check passes.

## 4. Rounds

- After a fix round, render again and check each earlier fix: resolved, partial or unresolved. A partial or unresolved fix is not a ship.
- At most 2 rounds of fixes. If it still fails after the second, stop. Hand back the best version with one honest line saying what is still wrong and where ("slide 4's table is still too dense to read on a phone"), so the person can choose.
- Never loop for polish once every hard check passes. Best guess, not loops.
