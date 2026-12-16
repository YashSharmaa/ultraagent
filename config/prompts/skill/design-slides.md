---
{
  "id": "skill/design-slides",
  "kind": "skill",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/skills/design-slides.ts",
    "person": "founders"
  },
  "promise": [
    "- When content is more than the density allows, split the slide. Never shrink type to fit.",
    "A deck of dense slides tires; a deck of breathing slides says nothing. Never use the same layout three times in a row. Use the layouts the tool offers (title, section, two-column, stat, chart with commentary, table, closing) for what they are for.",
    "- One colour dominates (60 to 70 percent of the visual weight), one or two support, one sharp accent. Never give colours equal weight.",
    "- One motif, repeated: a framing for pictures, a shape behind numbers, a way of setting quotes. Never a colour bar or edge stripe as the motif.",
    "- Commit fully or keep it simple throughout. Never style one slide and leave the rest plain.",
    "Fonts are drawn by the reader's PowerPoint or Slides, not by us: use the theme's pair, which is safe in Office and Google. Never default to Aptos."
  ]
}
---
<!-- Adapted from Anthropic's pptx skill (anthropics/skills 1780c5e, Apache-2.0) and Impeccable skill-v4.9.1 (Apache-2.0, Copyright 2025 Paul Bakaus), changed for decks made in chat; deck modes and density ideas from ppt-master and frontend-slides (MIT), in our own words. -->

# Design: slides

Follow the core `design` skill first. A deck is Persuade when it asks for a decision, Read when it reports.

## Decide before the first slide

Write down, for yourself, in one pass: who it is for, what it is for (a decision, agreement, a celebration, a discussion), the one message, the theme, and how it will be used. Every slide then follows that plan; none drifts from it.

- **How it is used sets the density.**
  - Speaker-led (a live pitch, a talk): one idea per slide, 1 to 3 short points, highly visual. About 1.5 to 2 minutes per slide.
  - Reading-first (a pre-read sent by link, a Drive deck, a leave-behind): the slides carry the whole story alone, 4 to 6 points or a table, full sentences allowed.
  - When content is more than the density allows, split the slide. Never shrink type to fit.
- **Pick a shape for the story.**
  - Briefing: the answer, then the three things that support it.
  - Pyramid: the main message first, an executive summary that previews the sections, the sections, then a conclusion with next steps.
  - Narrative: situation, tension, turn, resolution. For a pitch or a case study.
  - Instructional: steps in order, one per slide, with what done looks like.
  - Showcase: the work leads, words support. For a portfolio, a product, an event.
- **Match the structure to the size.** A five-slide deck needs no agenda or dividers; a thirty-slide one needs section breaks.

## One message per slide

The title says the message as a short sentence ("Churn fell after the March pricing change"), not a topic ("Churn"). No full stop at the end of a title.

## Rhythm

Give each slide a role and vary them:

- **Anchor**: a cover, a section break or a closing. Dark ground, one big line.
- **Dense**: a table, a chart with commentary, a comparison.
- **Breathing**: one statement, one number, one picture, lots of space.

A deck of dense slides tires; a deck of breathing slides says nothing. Never use the same layout three times in a row. Use the layouts the tool offers (title, section, two-column, stat, chart with commentary, table, closing) for what they are for.

## Colour and motif

- One colour dominates (60 to 70 percent of the visual weight), one or two support, one sharp accent. Never give colours equal weight.
- A dark and light sandwich works: dark for the cover and the close, light for content. Or commit to dark throughout.
- One motif, repeated: a framing for pictures, a shape behind numbers, a way of setting quotes. Never a colour bar or edge stripe as the motif.
- Commit fully or keep it simple throughout. Never style one slide and leave the rest plain.

## Type floors

| Element        | Size               |
| -------------- | ------------------ |
| Slide title    | 36 to 44 pt bold   |
| Section header | 20 to 24 pt bold   |
| Body           | 14 to 16 pt        |
| Captions       | 10 to 12 pt, muted |

These are floors. At the floor, cut words, enlarge the box or split the slide. When editing their own deck or template, match its sizes instead.

Fonts are drawn by the reader's PowerPoint or Slides, not by us: use the theme's pair, which is safe in Office and Google. Never default to Aptos.

## Layout

- Margins of at least 0.5 inch; gaps of 0.3 or 0.5 inch, one of them, used throughout.
- Titles sit at the same place, size and alignment on every slide of the same type.
- Charts look the same deck-wide: same label colour, font and size.
- Every content slide has something to look at: a chart, a table, a number, a picture or a shape that carries meaning. Plain title plus bullets is the last resort.
- Big numbers at 60 to 72 pt with a small label below, only when the number is the message.

## Avoid

- Accent lines under titles, and colour bars or stripes on edges, headers or cards.
- Centred body text.
- Cream or beige grounds by reflex; default blue by reflex.
- Text that overflows its box, or sits on a ground with weak contrast.
- Words about the making on a slide: "Option A", "template", "insert chart here", "lorem".

## Before sending

Read every slide's text back once: nothing missing, nothing in the wrong order, no leftover placeholder, no typo in a name or number. Every number traces to a source or their words.

