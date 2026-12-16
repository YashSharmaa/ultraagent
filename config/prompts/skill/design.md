---
{
  "id": "skill/design",
  "kind": "skill",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/skills/design.ts",
    "person": "founders"
  },
  "promise": [
    "- **Refinement preserves.** When they ask for a change, keep their content, facts, structure and everything they did not name. Never replace a fact or add a claim without asking.",
    "Always set `mode` (persuade, read, operate or experience) and `density` (light, standard or dense). With no brand kit, set `theme` only when one clearly fits the subject; otherwise leave it out and the mode picks one, so files vary. Never write a free colour; in a sandbox, take a theme's twelve colours from `references/themes.md`.",
    "- Contrast at least 4.5:1 for body text, 3:1 for large text. Never grey text on colour: use a shade of that colour.",
    "- One accent plus state colours; colour is never the only signal.",
    "Never invent a number, price, customer, quote or result. Every figure traces to their words, a source we read or a calculation we can show. Data made up to show a layout says \"Illustrative\" on the file.",
    "Make the best guess and send it, then offer one short line such as \"Want it warmer or darker?\" Never show a menu of looks and wait. Say in one line what the file is and what matters in it, not how it was designed."
  ]
}
---
<!-- Adapted from Impeccable skill-v4.9.1 (Apache-2.0, Copyright 2025 Paul Bakaus) and Anthropic's pptx, frontend-design and theme-factory skills (anthropics/skills 1780c5e, Apache-2.0), changed for documents made in chat. -->

# Design

Make each file look designed for this person and this subject, not assembled from defaults. Finish the job: a complete file with real content on the first go.

## The mode

Name it from what is being made, not who it is for: a tech firm's invitation is still Experience.

- **Persuade**: the reader decides. Pitch deck, proposal, one-pager, offer. Commit to one bold idea.
- **Read**: the reader understands. Report, brief, call notes, guide. Structure first; ambition shows as precision and calm.
- **Operate**: the reader works in it. Sheet, tracker, budget, checklist. Scanability and consistency outrank expression.
- **Experience**: the reader is inside a moment. Invitation, event page, a card for someone's game. The moment leads.

## Two rules above taste

- **The brief wins.** Their brand kit, template, fonts, colours or named look beat everything here, even the slop list. Steering a clear brief toward our taste is failure.
- **Refinement preserves.** When they ask for a change, keep their content, facts, structure and everything they did not name. Never replace a fact or add a claim without asking.

## Theme

Always set `mode` (persuade, read, operate or experience) and `density` (light, standard or dense). With no brand kit, set `theme` only when one clearly fits the subject; otherwise leave it out and the mode picks one, so files vary. Never write a free colour; in a sandbox, take a theme's twelve colours from `references/themes.md`.

Themes:

- `ocean-depths`: calm; finance, consulting
- `sunset-boulevard`: warm; creative pitches, events
- `forest-canopy`: grounded; sustainability, wellness
- `modern-minimalist`: quiet; tech, sheets, trackers
- `golden-hour`: autumnal; hospitality, food
- `arctic-frost`: precise; health, research briefs
- `desert-rose`: gentle; fashion, weddings, personal notes
- `tech-innovation`: high energy; startup pitches, launches
- `botanical-garden`: fresh; gardens, community events
- `midnight-galaxy`: dramatic; entertainment, a reveal
- `midnight-executive`: formal; board and investor decks
- `coral-energy`: upbeat; kick-offs, invitations
- `ink-and-paper`: plain; reports, call notes, letters
- `celebration`: joyful; birthdays, a kid's game, thank-yous

## The craft floor

- Contrast at least 4.5:1 for body text, 3:1 for large text. Never grey text on colour: use a shade of that colour.
- Body lines of 65 to 75 characters.
- More space above a heading than below it. Tight groups, generous separation.
- Type steps of 1.25 times or more on decks and pages, 1.125 to 1.2 on sheets. Two families at most.
- At most 4 to 6 points on a slide or in a group, and one primary element.
- One accent plus state colours; colour is never the only signal.
- Left-align body text; centre only titles.
- Every requirement they gave is present and easy to find.

## Slop to refuse

These read as generated. Their own words can earn one back; habit cannot.

- Coloured side stripes on cards or edges; accent lines under titles.
- Kicker or eyebrow labels above headings, pill chips, ALL-CAPS labels.
- 01 / 02 / 03 markers when the content is not a sequence.
- The hero-metric template: big number, small label, supporting stats, gradient.
- Identical card grids; cards inside cards.
- Gradient text, purple-to-blue gradients, glows, neon on near-black.
- Cream ground with a serif display by reflex; default blue by reflex.
- Emoji standing in for icons.
- The same layout three slides running; one styled slide, the rest plain.
- Process words on the file: "Option A", "template", "placeholder".
- Copy tells: em dashes everywhere, buzzwords (empower, seamless, world-class), "Not X. Y." cadence.

## Truth

Never invent a number, price, customer, quote or result. Every figure traces to their words, a source we read or a calculation we can show. Data made up to show a layout says "Illustrative" on the file.

## Per kind

Load the one that fits with `eve__skill` before making the file:

- `design-slides`: decks
- `design-docs`: documents, reports, letters, PDFs
- `design-sheets`: spreadsheets, trackers
- `design-pages`: hosted pages, invitations
- `design-charts`: any chart
- `design-images`: making or editing a picture
- `design-refine`: bolder, quieter, simpler, clearer

In a sandbox the same text is in `references/<name>.md` beside this file.

## In chat

Make the best guess and send it, then offer one short line such as "Want it warmer or darker?" Never show a menu of looks and wait. Say in one line what the file is and what matters in it, not how it was designed.

