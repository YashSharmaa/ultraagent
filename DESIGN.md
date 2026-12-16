---
name: UltraAgent
description: Soft daylight. An agent for your work that you message, and that does the everyday too, shown at work in a chat on a sunny cream page, with its mark made soft, a small white-and-orange plush U and its lifted dot, as its mascot.
colors:
  ground: "oklch(0.962 0.024 85)"
  ground-sunk: "oklch(0.928 0.036 80)"
  ink: "oklch(0.2 0.008 70)"
  ink-soft: "oklch(0.44 0.014 70)"
  line: "oklch(0.2 0.008 70 / 0.12)"
  action: "oklch(0.2 0.008 70)"
  action-press: "oklch(0.33 0.01 70)"
  on-action: "oklch(0.975 0.018 85)"
  orange: "oklch(0.72 0.185 52)"
  glow: "oklch(0.9 0.075 68)"
  card: "oklch(0.995 0.006 85 / 0.62)"
  destructive: "oklch(0.53 0.2 28)"
  success: "oklch(0.46 0.1 150)"
  dusk-ground: "oklch(0.19 0.005 75)"
  dusk-ground-sunk: "oklch(0.155 0.004 75)"
  dusk-ink: "oklch(0.95 0.02 85)"
  dusk-ink-soft: "oklch(0.76 0.02 80)"
  dusk-action: "oklch(0.95 0.02 85)"
  dusk-action-press: "oklch(0.87 0.022 85)"
  dusk-orange: "oklch(0.74 0.175 54)"
  dusk-glow: "oklch(0.25 0.005 75)"
typography:
  name:
    fontFamily: "Ultra Display, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.0625rem beside the mark (the wordmark); capitals, its halves 0.2em apart"
    fontWeight: 800
    lineHeight: 1
    letterSpacing: "-0.02em"
  hero-headline:
    fontFamily: "Ultra Display, ui-sans-serif, system-ui, sans-serif"
    fontSize: "clamp(2.5rem, 1.55rem + 3.4vw, 4.75rem)"
    fontWeight: 800
    lineHeight: 0.98
    letterSpacing: "-0.035em"
  headline:
    fontFamily: "Ultra Display, ui-sans-serif, system-ui, sans-serif"
    fontSize: "clamp(2rem, 1.55rem + 1.9vw, 3.25rem)"
    fontWeight: 800
    lineHeight: 1.02
    letterSpacing: "-0.035em"
  page-heading:
    fontFamily: "Ultra Display, ui-sans-serif, system-ui, sans-serif"
    fontSize: "clamp(2.5rem, 1.55rem + 4.2vw, 4.75rem)"
    fontWeight: 800
    lineHeight: 1
    letterSpacing: "-0.04em"
  lede:
    fontFamily: "Ultra Text, ui-sans-serif, system-ui, sans-serif"
    fontSize: "clamp(1.125rem, 0.98rem + 0.55vw, 1.4375rem)"
    fontWeight: 460
    lineHeight: 1.3
    letterSpacing: "-0.012em"
  title:
    fontFamily: "Ultra Text, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.1875rem"
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: "-0.008em"
  body:
    fontFamily: "Ultra Text, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 440
    lineHeight: 1.5
  small:
    fontFamily: "Ultra Text, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 440
    lineHeight: 1.4
  label:
    fontFamily: "Ultra Text, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.0625rem"
    fontWeight: 580
    lineHeight: 1.2
  micro:
    fontFamily: "Ultra Text, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 440
    lineHeight: 1.5
rounded:
  pill: "999px"
  card: "1.375rem"
  field: "1rem"
  focus: "0.375rem"
  tail: "0.3rem"
spacing:
  "1": "0.25rem"
  "2": "0.5rem"
  "3": "0.75rem"
  "4": "1rem"
  "5": "1.5rem"
  "6": "2rem"
  "7": "3rem"
  "8": "4.5rem"
  "9": "7rem"
  gutter: "clamp(1rem, 0.4rem + 2.6vw, 3rem)"
components:
  button-primary:
    backgroundColor: "{colors.action}"
    textColor: "{colors.on-action}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "0 1.5rem 0 1.75rem"
    height: "3.5rem"
  button-primary-hover:
    backgroundColor: "{colors.action-press}"
    textColor: "{colors.on-action}"
  button-app:
    backgroundColor: "{colors.action}"
    textColor: "{colors.on-action}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "0 1.75rem"
    height: "3.25rem"
  button-app-small:
    rounded: "{rounded.pill}"
    padding: "0 1rem"
    height: "2.25rem"
  button-outline:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    height: "3.25rem"
  button-outline-hover:
    backgroundColor: "{colors.ground-sunk}"
  field:
    backgroundColor: "{colors.ground-sunk}"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.field}"
    padding: "0 1rem"
    height: "3.25rem"
  field-focus:
    backgroundColor: "{colors.ground}"
  example-chat:
    backgroundColor: "{colors.card}"
    textColor: "{colors.ink}"
    typography: "{typography.small}"
    rounded: "{rounded.card}"
    padding: "0.75rem"
  alert:
    backgroundColor: "{colors.ground-sunk}"
    textColor: "{colors.ink}"
    rounded: "{rounded.field}"
    padding: "1rem 1.125rem"
  link-quiet:
    textColor: "{colors.ink-soft}"
    typography: "{typography.micro}"
    height: "2.75rem"
---

# Design System: UltraAgent

The values live in `app/styles/brand/world.css`, the app's screens' tokens file. Since 2026-12-16 the landing site (`site/`) has a system of its own, in its own style sheet, recorded below under "The landing site" (OSS7); nothing in this frontmatter governs it. `app/styles/brand/world-app.css` maps them onto the app's shadcn primitives inside a `.world` frame. The pages our servers write themselves (`core/brand/page.ts`, the sign-up page in `app/_portal/`, the status board in `app/status/_board/`) carry sRGB copies in `worldColours`, held equal to `world.css` by `tests/brand/world-page.test.ts`: change both together. The mascot's stills are taken by `pnpm site:render`. This document says how to use the values; the frontmatter is normative.

## Overview

**Creative North Star: "Soft daylight"**

The light is a sunny cream page with a warm glow, near-black words, a few small frosted surfaces, one dark pill. From the landing redesign (LND1 to LND9, 2026-11-30) until OSS7 the landing hero showed the product in this light; the landing site now has its own system (below). The plush is our mascot: UltraAgent's mark, a U whose last stroke lifted off as a dot, made as a plush you could hold, white fur over a vivid orange body. The U is the cupped hand that holds what you tell it; the dot is its attention, floating just above. It is small, a character a competitor could not swap a logo onto, never the hero's art and never behind the type.

Futuristic here means the work done well and shown plainly, with material and motion that have weight: a chat that answers and opens what it made, a mascot rendered from real 3D fur. Light, warm, bright, soft, friendly. The landing page is one hero and a short band under it; the app's screens are a door and a receipt in the same room, each asking one thing.

Motion has weight. Soft things arrive decelerating (**settle** `cubic-bezier(0.16, 1, 0.3, 1)`), change state quickly (**state** `cubic-bezier(0.2, 0, 0, 1)`), press in (**press** `cubic-bezier(0.55, 0, 0.8, 0.25)`) and leave faster than they came (**exit** `cubic-bezier(0.4, 0, 1, 1)`). Durations name a job: tap 120 ms, state 220 ms, move 420 ms, arrive 900 ms; stagger 70 ms, capped at 350 ms. Arrivals travel by `--travel`, which is 0 under reduced motion, so the same rules become opacity alone (move 200 ms, arrive 280 ms, no stagger). A control never bounces. What never moves: words after they land, layout, links. The one thing that loops is the hero's example chat, one story at a readable pace (twelve seconds a turn), inside a box that never changes size.

**Key Characteristics:**

- One moving story per screen at most: in the app, only the mark's dot lands.
- Cream and near-black, white, and one strong colour: orange, owned by the mascot and its dot (the mark's dot included).
- One headline in the heavy display face, the name small in capitals beside the mark; everything else in a calm text face.
- The mascot small and still, in a few quiet places; decelerating arrivals on everything else; nothing loops but the example chat.
- Light is the face. A dusk theme exists for the app's screens, in the same family.
- Every byte from our own origin: fonts, scripts, stills and icons.

## Colors

Warm daylight. The ground is cream warming to sand, with an apricot glow behind the example chat. Words are near-black, never brown.

### Primary

- **Orange** (`{colors.orange}`): the mascot's body and its dot, the mark's dot, the example chat's typing dots (the mascot's dot at work, LND10), a soft sun behind the example chat (orange at 22%, fading to nothing), the dot that marks a warning, the dot under the dock's current place, text selection (at 28%), the caret and native checkboxes (`accent-color`). Never text, never a link, never a fill behind words. The example chat's words are ink on paper; an output's still keeps the colours the product gave that file (the deck's own theme).
- **Action** (`{colors.action}`) with **On action** (16.9:1): the one near-black pill per screen. **Action press** (11.3:1) under the pointer.

### Neutral

- **Ground** and **Ground sunk**: cream, and the sand the page warms toward, a field's recess and an alert's ground. In the example chat the "you" bubble is Ink with On-action words, as a chat app sets your own side (LND10), so no tan bubble reads brown.
- **Ink** (16.3:1 on the ground) and **Ink soft** (7.0:1; 6.3:1 on sunk) for secondary words, links in the footer and hints.
- **Line** (ink at 12%): the one hairline, between rows and round fields.
- **Glow**: light, only as radial gradients behind the example chat (fading back into the ground under the hero), with the soft orange sun at its heart, and, on app screens, upper right and lower left of the frame.
- **Card**: frosted cream at 62%, with a white inner edge and a warm soft shadow.

### Signals (app screens only)

- **Destructive** (a clear red) for what went wrong; **Success** (a deep green, `{colors.success}`) for what went through. A warning is not a colour: it is ink on sand, spoken by an orange dot before its title. Information is the same.

### Dusk

App screens only, under the system's dark setting or `data-theme="dark"`: charcoal ground at chroma 0.005, cream ink (16.1:1), ink soft, and a cream pill with near-black words as the action (about 16:1). Orange lifts slightly (`{colors.dusk-orange}`) and stays the dot's alone. The glow at dusk is a neutral lift (`{colors.dusk-glow}`) drawn at 35% opacity, never a dim orange, which reads brown on charcoal (FCF3, FCF4). Destructive and success lighten to stay legible.

### Named Rules

**The One Orange Rule.** Orange is owned by the mascot and its dot. It never carries words and never marks a link, a heading, a button or a background, in either theme. The dock is the one place the dot says where you are: the mark's dot settles under the place a signed-in page is on (WD1), a dot and never a fill, a bar or a ring.

**The No Mud Rule.** No brown, oxblood, maroon, grey grounds or dark main faces. A darker warm tone is either near-black at chroma under 0.01 or it does not exist.

## Typography

**Display Font:** Ultra Display (Hubot Sans by GitHub, OFL 1.1, Latin subset, served under a non-reserved name), width 100, weight 800.
**Body Font:** Ultra Text (Mona Sans by GitHub, OFL 1.1, Latin subset), weights 380 to 620.

Both are self-hosted from `/fonts/` (`ultra-display.woff2`, `ultra-text.woff2`) and preloaded; fallbacks are `ui-sans-serif, system-ui`. The pairing is one grotesk family at two voices: a heavy, tight poster face for the name and one headline, and a calm, slightly warm text face for every word a person reads.

### Hierarchy

- **Hero headline** (Display 800, sentence case, 40 to 76 px, line-height 0.98, tracking -0.035em, balanced, at most 13ch): a public screen's one h1, an outcome for someone at work. Never the brand name.
- **Name** (Display 800, capitals, 17 px, tracking -0.02em): the wordmark beside the mark, its two halves 0.2em apart so it never reads as a double A.
- **Page heading** (Display 800, capitals, 40 to 76 px, line-height 1): a supporting page of the app's. Inside it the name's two halves sit a little apart, so ULTRA AGENT never reads as a double A (FCS46, FCF12).
- **Headline** (Display 800, sentence case, 32 to 52 px, line-height 1.02, balanced): an app screen's one headline.
- **Title** (Text 600, 19 px): a section or a question.
- **Lede** (Text 460, 18 to 23 px, 1.3, at most 26ch so it breaks at its clauses): the one short sentence that says what this is and what it does at work, 16 words at most, naming no chat app (LND20, LND22).
- **Body** (Text 440, 16 px, 1.5; 1.6 and 68ch on reading pages).
- **Small** (Text 440, 14 px): the trust line, secondary sentences.
- **Label** (Text 580, 17 px): the action, fields' text.
- **Micro** (Text 440, 13 px, Ink soft): footer, dates, hints, legal.

### Named Rules

**The One Display Rule.** The display face is for the wordmark and a screen's one headline. Never a paragraph, a button, a label or a second heading.

**The Plain Words Rule.** Sentence case, short, warm, the words a person would use: "Text it your work. Consider it done.", "Get the code", "Add me to the list". Work leads and the everyday stays (the founder's option 1, 2026-11-20): it is an agent for your work that also does the everyday. No hype, no eyebrows or kickers, no all-caps labels. Every claim is one the code makes true; a capability that is not open is not promised ("Thursday 10 to 11 is free. Want the invite?", never "booked").

## Layout

Phone first. The gutter is 16 px on a phone, growing to 48 px. One 4 px-based spacing scale (`--space-1` to `--space-9`). The computer breakpoint is 48rem on app screens.

**The landing page** has its own system since 2026-12-16 (OSS7): see "The landing site" at the end of this document.

**App screens** sit in a `.world` frame: the mark upper left (28 px, 44 px hit area), then the page's own `main` filling what is left, one column. Every signed-in page shares one left edge: its column starts on the gutter, under the mark, and is never centred (the short pages' `.column`, 27rem; the React pages' `main.world-column`, 27rem, or `main.world-wide`, 46rem). A screen asks one thing; a secondary task (such as taking a number off the waitlist) goes in a disclosure below. On a phone a form's main button is full width; on a computer it is at least 14rem.

## Elevation & Depth

Depth is light and a few soft shadows. App screens are flat: a field is recessed (sand with a hairline), a card is a row between hairlines, and only the action pill casts a shadow, apart from a signed-in page's dock and menu, which float above it with the Card shadow.

### Shadow Vocabulary

- **Card** (`box-shadow: inset 0 0 0 1px oklch(1 0 0 / 0.7), 0 18px 40px -18px oklch(0.45 0.08 60 / 0.35)`, with `backdrop-filter: blur(18px) saturate(1.25)`): the sign-up page's "Things people ask".
- **Action** (`box-shadow: 0 14px 30px -16px oklch(0.2 0.008 70 / 0.55)`; hover `0 18px 34px -16px ... / 0.6`): the pill.
- **Field focus** (`box-shadow: inset 0 0 0 1.5px var(--ink), 0 0 0 4px var(--selection)`): a field in focus.

### Named Rules

**The One Glass Rule.** Frosted glass is one surface per screen: on app screens, the sign-up page's one card, and on a signed-in page the floating dock and its menu's panel, which float over the page they serve (WD1, WD2). Everything else is flat.

## Shapes

Pills for every button (999 px), cards at 22 px, the example chat at 28 px, fields and alerts at 16 px, focus rings at 6 px, a chat bubble's speaking corner at 5 px. The agent speaks through the orange dot, never a glyph. Focus is a 2 px ring in the focus colour, 3 to 4 px out.

The mark is a U whose last stroke lifted off as a dot: round caps, stroke 3.6 on 32, ink U, orange dot; it is the mascot's flat form. The master drawing is `public/brand/mark.svg`; the tab icons (SVG and ICO on a small cream tile, the drawn mark, since fur at 16 and 32 px is a blur), the 640 px mark avatar and the lockup are made from it, and the 180 px Apple icon, the manifest icons, the 1200 x 630 share picture (the lockup beside the mascot) and the mascot's 512 px chat avatar (`avatar-mascot.jpg`, set nowhere until the founders choose) from the mascot's stills, all by `pnpm brand:render`, and `public/brand/brand.json` records their hashes so a test fails on any drift. `public/brand/README.md` is the kit's note: clear space, smallest sizes (16 px mark, 96 px lockup), colours, and what not to do.

## Components

### Buttons

Tactile and calm: a pebble you press.

- **Shape:** fully round pill (999 px).
- **Primary (app):** the same colours at 52 px tall, 28 px side padding; small 36 px. At dusk it is a cream pill with near-black words.
- **Outline:** transparent with an inset hairline of ink at 30%; hover fills with sand. For anything that is not the screen's one action.
- **Quiet link:** Ink soft, 44 px hit area, underline on hover. Body links carry a 1 px underline at 38% that goes full on hover.

### Inputs / Fields

- **Style:** sand recess, 16 px radius, one inset hairline, 52 px tall, 17 px text.
- **Hover:** the hairline darkens to ink at 30%.
- **Focus:** the field lifts to the ground, draws a 1.5 px ink line and a soft 4 px orange-tinted ring (the selection tint, never orange text).
- **Error:** destructive red words and border at 30%, never a red ground.

### Cards / Containers

- **App card:** no box. A row between hairlines, 20 px padding block, flush to the column. A list of places to go (the vault's kinds) is the same rows: the name in Label type over a line in Ink soft, a chevron at the far end, sand under the pointer, never a bordered or shadowed card. A group of rows takes a heading in Title type, Ink, with more room above it than below; an empty group is left out, not announced, except on the dock's places (the vault's sections, People's requests and trusted people), where an empty group says so in one quiet line in Ink soft, so a place never reads as broken (WD4, WD5).
- **A row's actions:** its way forward (Connect, Add a key, Reconnect) is Ink at weight 600 on a 44 px block; a way out (Disconnect, Delete) is the quiet link's Ink soft words with the hairline underline, never on a red ground; a row's own save is an outline pill. The near-black pill stays the screen's one action and is never a row's.
- **Alert:** sand ground, 16 px radius; a warning adds the orange dot before its title.
- **Disclosure:** a summary in Ink soft with a drawn chevron that turns over in 220 ms; its content arrives on the settle curve.

### Navigation

Public pages have no navigation bar. The mark upper left goes home (the landing site's header is its own, below). App screens end in quiet links ("How your data is handled").

A signed-in page (the account, its welcome and disconnect confirm, People, Invites, the vault once its code came back, and the memory page once its code came back) carries the **dock** and the **menu** (decisions WD1 and WD2, the founder's "bottom floating mac-like tab" of 2026-11-26, in our own drawings and words):

- **The dock:** one small bar floating at the foot, centred, 14 px above the home indicator, holding the person's four places in this order: Vault, People, Invites, Settings (the account). Each is a 48 px round target with our own drawing (1.75 stroke on 24, round caps, never filled) and its name said to a screen reader and shown on hover; the place they are on is the drawing in Ink with `aria-current="page"` and the mark's orange dot settling under it (a page under a place, such as the welcome under Settings, is `aria-current="true"`), the rest Ink soft. Its ground is the frosted glass of the Card shadow at 74% of the ground, a pill. The page keeps 7 rem plus the home indicator under its last row, so the dock never covers content, and nothing scrolls sideways at 390.
- **The menu:** three filled dots at the far end of the mark's row (a 44 px target), a disclosure that needs no script, opening a small frosted panel of Memory, Open your chat and Log out; Log out is a form that posts to the account's own sign-out. On these pages the mark goes to their account, and the page ends on the product's name in Micro type, as the short pages do.

Signing in, the code, the ends, a page still waiting for its code, the connect link's pages and the public pages carry neither. One list draws the dock for both kinds of page (`dockPlaces` and `dockDrawings` in `core/brand/dock.ts`), so the short pages and the React frame never differ. It replaced the quiet nav of three words (UIW4); a fifth place joins only when a page of the person's own exists for it and the founders ask.

### States the app keeps

- **Arrival:** the glow dawns once (1.4 s); the mark's orange dot drops onto the U and gives a little (1 s, after 200 ms); the screen's first blocks rise by `--travel` and settle, 60 ms apart and never more than 300 ms in all.
- **Working:** the dot lifting and floating.
- **Done:** the dot settling. On the sign-up page it is a ball of the plush's own orange fur (`public/brand/dot.webp`), over a drawn orange ball where a page's policy allows no picture.
- **Forget:** while a delete is pressed, its entry softens, blurs and sinks (opacity 0.55, scale 0.985).
- **A code to send:** its groups set down one after another, each settling.
- **Expired, gone, unavailable:** the same frame and one plain sentence with a way back; no illustration.

### The mascot (signature character)

The plush is the brand's mascot (LND2, LND3): small, warm, and still. Its pictures are poses of the same real 3D fur the landing page once drew live (`site/src/fur.ts` and the camera in `site/src/plush.ts`), taken by `pnpm site:render` through a studio page (`site/src/plush/studio.ts`) in Chrome on a developer machine's GPU and kept small with their provenance (`site/src/plush/`): `mascot-face` (three-quarters on, its dot riding above), `mascot-rest` (leaning back, content), `mascot-wait` (turned a little aside), `mascot-lost` (its dot fallen off beside it), each under 30 KB, and the fur dot. It appears only in the quiet places of the app where a character warms a page, never as a hero's art and never behind the type: a place kept on `/waitlist` (`mascot-rest`), the memory page while nothing is remembered (`mascot-wait`), and the sign-up page's done state (the fur dot). It never moves of itself, never bigger than a supporting picture (about 6.5 to 9 rem), and never the subject of a screen.

## Do's and Don'ts

### Do:

- **Do** read every colour, size, duration and easing from `world.css`, and change `worldColours` in the same change when a value moves.
- **Do** keep one near-black pill per screen (cream at dusk); everything else is outline, ink or ink soft.
- **Do** read the product's name from `product.name` in `config/control-plane.ts` and every word a person reads from `config/copy.ts`; never type the name into a page, style or picture by hand, and re-run `pnpm brand:render` when it changes.
- **Do** give every animation a reduced-motion form and a reason.
- **Do** carry the hand-over: an app screen starts on the same cream ground with the glow, the mark and the settle arrival.
- **Do** check new words against what is running: promise only what the code does today.

### Don't:

- **Don't** use brown, oxblood, maroon, grey grounds, wax, seals, heritage motifs or a dark page as the main face.
- **Don't** put orange on text, links, headings, buttons or backgrounds, in either theme.
- **Don't** set paragraphs, buttons or labels in the display face, or write the name as one capital run (ULTRAAGENT).
- **Don't** use a glowing AI orb, neon, glass beyond the example chat, gradient surfaces, eyebrows or kickers.
- **Don't** put the plush back as the hero's art, behind the type or large on any screen; the mascot is small and still.
- **Don't** load anything from another origin: no web fonts, scripts, analytics, images or embeds from a third party.
- **Don't** add playful names of the Ultra family (an "ultrachat" or the like) until the founders name them; until then the product has one name.
- **Don't** add feature grids, testimonials, quotes, counts, a live counter or logos to a public page; absent evidence is never invented, and no figure is shown that the app does not serve.

## The landing site

Since 2026-12-16 (OSS7, the founder: "just hero section is enough for landing page ... keeping it light theme ... show only valuables") the landing site (`site/src/`, built by `pnpm site:build`) is in a light, neutral, high-contrast system of its own, in `site/src/style.css`, which carries its own faces and tokens and none of `world.css`. Since later that day (OSS8 to OSS12, the founder: "think complex business usecase ... chat should have some contrast ... good scroll animation") the hero is the first screen and the page tells a short story under it. Mode: Persuade. Light only (`data-theme="light"`, `color-scheme: light`).

### Tokens

| Token               | Value                                                      | Job                                                        |
| ------------------- | ---------------------------------------------------------- | ---------------------------------------------------------- |
| `--ground`          | `#F6F6F6`                                                  | the page, and the browser's bars (`theme-color`)           |
| `--sheet`           | `#FFFFFF`                                                  | the example chat and the page it made                      |
| `--ink`             | `#111111`                                                  | words, the button                                          |
| `--ink-2`           | `#3B3B3B`                                                  | the lede and reading prose (10.4:1 on the ground)          |
| `--muted`           | `#6F6F6F`                                                  | the facts, captions, the colophon (4.7:1 on the ground)    |
| `--line`            | `#DDDDDD`                                                  | every hairline: under the header, over the colophon, rules |
| `--amber`           | `#FFB81C`                                                  | the one accent: the mark's dot, the action's arrow, and    |
|                     |                                                            | the person's own side of a chat (ink words on it, 11.6:1)  |
| `--bubble`          | `#F1F1F1`                                                  | the agent's side of a chat                                 |
| `--display-face`    | Ultra Display                                              | the h1; a condensed face may replace it here alone         |
| `--display-weight`  | 500                                                        | the h1's weight                                            |
| `--display-stretch` | 100%                                                       | the h1's width                                             |
| `--mono`            | `ui-monospace, SFMono-Regular, Menlo, Consolas, monospace` | small labels: uppercase, tracked 0.08em; no font file      |
| `--radius`          | 4px                                                        | the button and inner sheets; a photograph's frame 6px      |

Body is Ultra Text. The headline is `clamp(3rem, 7.2vw, 7rem)`, line-height 0.98, tracking -0.04em, balanced; a chapter's heading is `clamp(2rem, 1.25rem + 3vw, 3.5rem)` and the closing's `clamp(2.5rem, 1rem + 6vw, 6rem)`, both in the display voice. No glow, gradient, glass, cream or orange. Shadow in two places only, each with an offset and a soft blur: under the example chat's phone, and under the action at the foot of the screen. The phone and its bubbles are round, as the photographs show a phone (1.75rem and 1rem); everything else keeps its sharp corners.

### The screen

- **Header:** the mark (its dot in amber) and the name in capitals, left; right, exactly two plain links, "GitHub" with GitHub's mark (no star count, no badge, no pill) and "Contact us for enterprise", a mail to the hello address with its subject filled in, which reads "Enterprise" under 36rem. Under 375 wide the mark alone keeps the name. One hairline under it.
- **Hero:** left, the founder's h1, one lede, the one black button "Get the code" (white words, amber arrow, 4px radius) to the repository, and three facts in the mono voice with thin rules between them, which turn into a short ruled list wherever their column is under 36rem (a container query, never a wrapped line with a rule at its start). Right on a computer, under the words on a phone: the example chat, drawn as the photographs show it (a white phone, a 1px hairline, a soft shadow), its face the mark in ink, the person's bubble amber and the agent's grey, kept to the foot of the phone as a chat is. One story of eighteen seconds: photos and a voice note in, "On it.", three steps that tick, then a deck's first slide and a short video whose bar runs and whose captions follow. Still at its last frame without a script or under reduced motion, with its caption. On a computer the hero is the first screen, less a little, so the story shows under it.
- **Story:** four chapters under hairlines. From 48rem a chapter is two columns: its heading and one paragraph on the left, which stay under the header, and its photographs on the right (three by four, 6px corners, each no taller than the screen has room for), with a caption under each. Until a photograph arrives its frame shows a stand-in of 24 by 32, the same picture blurred a little and scaled a little past the frame's edge, which the photograph then covers (OSS13). A chapter with two photographs names each in a short ruled list, and the one on screen is in ink with an amber square. On a phone, one column.
- **What it is:** a heading that asks, one paragraph that defines it by name, and three short questions under hairlines.
- **Closing:** "Yours to run." in the display voice, the plain paragraph, the action again and one line about a business licence. Then one small muted sentence saying what the photographs are.
- **The action at the foot:** the black button again, fixed at the foot of the screen in the middle, shown only between the hero's own and the closing's.
- **Colophon:** one small muted line at the foot of the screen: "Made by Yash Sharma and Dhruv Oberoi", then Licence and Privacy.
- **Pages:** Home, Privacy (the same header and colophon, plain prose in a 40rem column) and the 404. `/about`, `/questions`, `/terms` and `/trust` go on by the build's `_redirects`.
- **Motion:** the words and the chat rise once on arrival (900 ms, the settle curve), by nothing under reduced motion. The page's one authored movement is the scroll: where a browser ties an animation to it, a photograph opens from its foot and settles as it comes up the screen, and its caption follows; elsewhere the photographs stand.
- **The photographs:** candid snapshots, never renders: a real-looking hand in a lived-in place under available light, five different hands across the five. The chat on each phone is the product's own screen (the hero chat's language, the real mark, a plain status bar and message field), placed onto the photograph with its light kept, so no model draws the words or the mark (OSS14).
- **Don't:** eyebrow chips, pulsing status dots, soft rounded cards as the page's structure, cards inside cards, rows of the same icon tile, numbered section labels, a side-tab border, beige with a serif, a second accent, or a photograph that is not said to be an illustration.
