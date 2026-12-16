---
{
  "id": "skill/design-charts",
  "kind": "skill",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/skills/design-charts.ts",
    "person": "founders"
  },
  "promise": [
    "- Part of a whole: a single stacked bar, or a pie with at most 5 slices. Never a pie to compare across groups.",
    "The title states what the chart shows (\"Sales doubled in Q3\"), and one line of commentary beside it says why it matters. On a slide, a chart with commentary is one layout; never a chart with nothing to read.",
    "- Colour is never the only code: label lines directly at their ends, label bars with values, add patterns or markers where series sit close."
  ]
}
---
<!-- Adapted from Impeccable skill-v4.9.1 colorize and craft floor (Apache-2.0, Copyright 2025 Paul Bakaus) and Anthropic's pptx skill (anthropics/skills 1780c5e, Apache-2.0), changed for charts in files made in chat. -->

# Design: charts

Follow the core `design` skill first. A chart earns its place when it shows a shape that a sentence or a table cannot. Otherwise use the sentence.

## Pick the chart from the question

- Change over time: a line (a bar when there are few periods).
- Comparing items: horizontal bars, sorted, when labels are long; vertical bars otherwise.
- Part of a whole: a single stacked bar, or a pie with at most 5 slices. Never a pie to compare across groups.
- One number that matters: no chart. Say the number.

Charts stay native in decks and sheets, so the reader can edit them.

## Say the point

The title states what the chart shows ("Sales doubled in Q3"), and one line of commentary beside it says why it matters. On a slide, a chart with commentary is one layout; never a chart with nothing to read.

## Colour roles

- One series in the theme's accent; the rest in neutrals, unless each series truly matters equally.
- When one bar or line is the point, it alone takes the accent; everything else recedes.
- Series colours differ in lightness as well as hue, so they survive grey print and colour-blind eyes.
- Colour is never the only code: label lines directly at their ends, label bars with values, add patterns or markers where series sit close.
- State colours (good, bad) only for values that are good or bad.

## Honest scales

- Bars start at zero. Lines may start elsewhere, with the axis clearly marked.
- No 3D, no shadows, no gradient fills, no doubled axes unless the reader truly needs both.
- Units in the axis title or the chart title, once.
- Real data only. A chart made to show a layout says "Illustrative data" on it.

## Look the same everywhere

Within one file, every chart uses the same font, label colour and size, gridline weight and series order. Light gridlines or none; the data is the darkest thing on the chart.

