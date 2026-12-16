---
{
  "id": "skill/design-sheets",
  "kind": "skill",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/skills/design-sheets.ts",
    "person": "founders"
  },
  "promise": [
    "- Every assumption sits in its own labelled cell, and formulas refer to it, never to a number typed inside a formula.",
    "- Dates in the reader's own format. Years as text, never \"2,026\".",
    "- State colours (good, warning, bad) only on cells that carry a state, always with a word or symbol as well, never colour alone.",
    "Add a short legend naming which cells to edit, and one example row of realistic values in the expected format. Never add an example row to a sheet they asked you to edit."
  ]
}
---
<!-- Adapted from Impeccable skill-v4.9.1 operate (Apache-2.0, Copyright 2025 Paul Bakaus) and Anthropic's xlsx skill (anthropics/skills 1780c5e, Apache-2.0), changed for sheets made in chat. -->

# Design: sheets

Follow the core `design` skill first. A sheet is Operate: the reader works in it. Familiarity is a feature; the sheet should disappear into the task. Its failure is strangeness without purpose: decorated headers, odd colours, merged cells everywhere.

## Their spec, literally

Exact tab names, exact column headers, the formula they spelled out. When editing their sheet, its conventions override everything here: find its input cells first and write only there.

## Layout

- One table per tab, starting at the top left, with one header row. Freeze the header.
- Columns in the order the reader works: what identifies the row, then what they fill in, then what is worked out.
- Name units in the header ("Cost (USD)", "Hours"), not in each cell.
- No merged cells inside a table. No blank rows or columns as spacing.
- Density is fine here: many rows, compact type, no wasted space.

## Formulas, not pasted results

- Totals, sums and anything derived are formulas, so the sheet still works when an input changes.
- Every assumption sits in its own labelled cell, and formulas refer to it, never to a number typed inside a formula.
- The same formula across every row or period. One edited cell in the middle of a row is the commonest silent error.
- Guard any division that can be by zero.
- Document every typed-in number where the reader will see it: a note on the cell or a source line under the table. When the number came from them, say so.

## Number formats

- Money with its currency and thousands separators; negatives in brackets; zero shown as a dash.
- Percentages stored as fractions (0.15 shows as 15.0%).
- Dates in the reader's own format. Years as text, never "2,026".
- Numbers align right; text aligns left.

## Colour

Restrained by default: neutrals plus one accent from the theme.

- Inputs and levers in blue text, formulas in black. Cells they should fill in get a light yellow fill and a short legend saying so.
- State colours (good, warning, bad) only on cells that carry a state, always with a word or symbol as well, never colour alone.
- Accent for the header and the one total that matters, not for decoration.
- Type steps of 1.125 to 1.2 between header and body; one family.

## A sheet for others to fill in

Add a short legend naming which cells to edit, and one example row of realistic values in the expected format. Never add an example row to a sheet they asked you to edit.

## Before sending

Check every formula works out with no error, totals match their parts, and every number traces to a source or their words.

