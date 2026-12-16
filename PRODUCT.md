# Product

The design brief, written 2026-11-17 (decision FCW1) from the founders' brief, README.md, AGENTS.md, docs/ and the running app. Lines marked _(inferred)_ are a reading of those sources rather than a stated decision.

## Platform

web

## Stack

Two surfaces. The app is the existing Next.js 16 / React 19 / Tailwind 4 codebase on eve, and its hand-written server pages (`app/_portal`, the web account at `/account`, `/trust`, `/waitlist`, `/vault`, `/memory`, `/status`). The marketing site is a static folder, `site/`, built by one small script into plain files, with no framework runtime and no server (the face round's brief). The site lives on ultraagenthq.com. Since 2026-12-16 the hosted beta is over: people run the app themselves from the public code, and the site is one hero screen about it (OSS1 to OSS7).

## Users

People who already live in their messaging apps and want a capable assistant without another app: busy working people first (founders, operators, sales, admin; the founders' "work focus, breadth kept"), with every consumer job kept (family care circles, money, trips, groups). They meet the product on a phone, often from a link someone sent them, and decide in seconds whether to message it. _(inferred: the phone-first, link-first arrival; the README names the jobs.)_

## Product Purpose

UltraAgent is an AI agent for people's work that also does the everyday, with no app of its own: people use it only by messaging it (Telegram today; iMessage and WhatsApp built). Work leads (the founder's choice of 2026-11-20, option 1: "Text it your work. Consider it done."), and the everyday is kept, never dropped. It reads and drafts email, manages the calendar, books and browses with the person's yes, makes files, images, GIFs and voice, remembers and follows up warmly, and lets people message each other through it. Success is a person who sends a first message and keeps talking to it.

## Positioning

Trust is the moat: it never trains on people's data, keeps data in their country where a market needs it, and forgets anything on request, scoped or all, with no sign-off. Disconnecting deletes. A neighbouring assistant cannot truthfully copy those three together.

## Operating Context

- The only door is the sign-up page at the app's `/` (and `/i/<invite>`): the mobile number alone (SMS1, superseding OBW1's three required fields); a name and an email are asked in chat (SMS7), and no chat link comes before the number; a number whose market is not open to it joins the waitlist on the page instead (OBW2). The person's own first message proves the number.
- Everything after that happens in chat. The web pages that exist are support pages: `/trust` (what runs, what each vendor sees, and the policies, in plain words, each true sentence by sentence and dated), the web account at `/account` (sign in with a code sent to your own chat, then see, connect and disconnect services), `/waitlist`, the vault, the memory page, the status page, one-time grant pages.
- Markets open one by one through the control plane; as shipped, every country's market stands at waitlist, hold or deny.

## Capabilities and Constraints

- The product's name lives in one value, `product.name` in `config/control-plane.ts` (the founder, 2026-11-17). `scripts/check-brand.ts` guards it. Copy a person reads lives in `config/copy.ts`; settings in `config/settings.ts`.
- A playful family of names is planned later ("ultrachat, ultrabro for funny parts... a whole universe around it. With only limited options initially"). Not built now.
- No third-party requests from any page a person opens: fonts, scripts and assets are served from our own origin. Every font and asset ships under a licence compatible with ours.

## Brand Commitments

- Name: UltraAgent (written without "HQ"); domain ultraagenthq.com.
- The founder's first brief for the landing page (2026-11-17, superseded for the landing site by OSS7 below): one hero and almost nothing else; minimal; a 3D object moving in the background; good colours; calm and plenty of empty space; "impeccable" for the landing page and UI; "proper animations, good movement, futuristic, design masterpiece".
- The look: a light, sunny cream ground with a warm glow, one soft 3D object of dense white fur over a vivid orange plush body turning through a real rotation, very large near-black grotesk capitals split round it, a few small frosted cards, one dark pill. Stay close to this in palette, material, light and scale; be original in the object's shape, the composition, the type and every word. Never again: brown, oxblood, maroon, mud, grey grounds, wax, seals, heritage motifs, or a dark page as the main face.
- Since 2026-11-30 (the landing redesign, decisions LND1 to LND9; the founder: the landing redesign "with no plushy", then "Let's do the mascots"): the hero shows the product at work, one example chat, and the plush is the brand's mascot, small, never the hero's art. Cream, the warm glow, near-black words, one dark pill and the voice stay. The founders appear by name alone ("Yash Sharma" and "Dhruv Oberoi"), with no photos and no links.
- Since 2026-12-16 (OSS7; the founder: "just hero section is enough for landing page ... keeping it light theme ... a GitHub link at the top right, very bare minimum, and a contact us ... for enterprise ... show only valuables"): the landing site is the hero alone, in a light neutral system of its own (near-white ground, near-black ink, hairlines, one amber accent; DESIGN.md, "The landing site"). Its header carries GitHub and "Contact us for enterprise" and nothing else; its one action is "Get the code"; no cream, glow, plush or orange there. The app's screens keep the world above.
- Since later that day (OSS8 to OSS12; the founder: "think complex business usecase, video generation for presentation ... chat should have some contrast ... use openai env to generate such images ... good scroll animation"): under the hero the page tells a short story in the same system, four chapters whose words stay put while photographs of example chats pass, then what it is in plain words and the closing. The hero's chat plays a real job for work (photos and a voice note in, a deck and a short video out), and the person's side of a chat is amber. The photographs are illustrations made with the image model the product uses, and the page says so.
- Voice: sentence case, warm, short, plain words a person would use; never hype (the founders' bot voice rule).

## Evidence on Hand

- Real: the feature list in README.md, the trust pages' generated statements, the public policies (Privacy and Terms, read as finished for the invite-only beta, ruling R10).
- Real: the code itself, public on GitHub under PolyForm Noncommercial 1.0.0, free for personal use (OSS2, OSS3).
- Absent, and never to be fabricated: customers, user counts, testimonials, press, logos of partners, benchmarks, ratings, prices.

## Product Principles

1. Chat is the product; the web is a door and a receipt, never a second app.
2. Trust is shown by what runs, not by adjectives.
3. Fewer taps than anyone: a number, then a message.
4. Warm, brief, human; the bot and the pages speak the same way.
5. Every claim is one the code makes true.

## Accessibility & Inclusion

WCAG 2.2 AA for text contrast and focus; full use at 390 px wide; motion honours `prefers-reduced-motion`; the pages work without JavaScript or WebGL, apart from the sign-up page, which with script off says only that signing up there needs JavaScript (OBW7). Markets include India, Australia, the US and Europe, so copy stays plain and translatable. _(inferred from the existing pages' standards and the market list)_
