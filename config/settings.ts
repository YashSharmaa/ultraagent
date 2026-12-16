/**
 * The one settings file (the founders, 2026-11-14; decision R2X1). Every cross-cutting parameter
 * a module needs (a threshold, limit, cap, timeout, switch or offset) lives here, typed, commented
 * and grouped by area, and domain files import it from here. Environment variables do not: they
 * are declared once in the env module and `.env.example`. Wording does not either: it is copy, in
 * `config/copy.ts`. Every live switch below ships off for testers. Where its line says so, it is
 * on for the founders at `internal` (FD1, FON1: the founders, 2026-11-15, "Me and Dhruv should
 * obviously have all the features"), and `sound.byDefault` picks only the model's description (SNB1).
 *
 * A switch keyed by market status here (`byStatus`) is read by status, changes only with a deploy,
 * and has no row-level kill: `pnpm ctl set` does not reach it (control-plane-11).
 *
 * The files from before round two keep their place until the consolidation round moves them; round
 * two's own settings start here.
 */

import { defineAlertRules } from "@core/control-plane/alerts";
import type { ArmsCounted } from "@core/control-plane/arms-counted";

// Bookings and travel ----------------------------------------------------------------------------

/**
 * Travel bookings through partner APIs (round 2, BT; decisions TV2-1 to TV2-10). Every switch here
 * ships off: the desk, each partner, each partner's live mode and paying from our own balance. Off,
 * a partner runs only in its documented test mode or sandbox, and only when its test key is set.
 * A partner is turned on once its account or agreement and keys exist, and live only after the
 * market's seller-of-travel rules are checked (BK4, BK10, BK13). Checked against
 * `travelPartnersSchema` in `core/travel-partners/settings.ts` by its test.
 */
export const travelPartners = {
  enabled: false,
  partners: {
    "duffel-orders": { enabled: false, live: false },
    amadeus: { enabled: false, live: false },
    "expedia-rapid": { enabled: false, live: false },
    "booking-demand": { enabled: false, live: false },
  },
  // Paying a fare or a room from our own partner balance makes us the seller of travel (BK4).
  payFromBalance: false,
  // A yes lapses after this, or sooner when the offer or the hold does (BK14 caps it at a day).
  yesMinutes: 30,
  // A hold is never paid this close to its lapse, so a slow payment never lands on a lapsed fare.
  holdMarginMinutes: 10,
};

// Payments under a mandate -----------------------------------------------------------------------

/**
 * Payments under a mandate (round 2, PY; decisions PM1 to PM14). Every switch here ships off: the
 * desk, and each provider's live mode. They are turned on once a provider account and its keys
 * are in place and acting as a payment agent is cleared for the market. Checked against
 * `payMandatesConfigSchema` in `core/pay-mandates/config.ts` by its test.
 */
export const payMandates = {
  enabled: false,
  live: {
    stripe: false,
    razorpay: false,
    cashfree: false,
    payu: false,
    paypal: false,
    // Round 2b's processors (PZ-8), each off: its sandbox or UAT only until the founders turn it on.
    square: false,
    adyen: false,
    "azupay-payto": false,
    phonepe: false,
    paytm: false,
    "cashfree-reserve-pay": false,
    // Stripe's shared payment tokens, issued as the agent (agent protocols, P6; AGB-p6-p7-4): test
    // mode only until Stripe's preview terms allow more (AGP10).
    "stripe-shared-tokens": false,
  },
  // Most used first in each market (PZ-8). Reserve Pay is chosen per mandate, not by country, so
  // it waits on the desk choosing that way (PZ-3).
  providersByCountry: {
    US: ["stripe", "square", "adyen", "paypal"],
    AU: ["stripe", "azupay-payto", "adyen", "square", "paypal"],
    CA: ["stripe", "paypal"],
    GB: ["stripe", "paypal"],
    IN: ["razorpay", "phonepe", "paytm", "cashfree", "payu"],
  },
  fallbackProviders: ["paypal", "stripe"],
  // RBI: e-mandate debits up to ₹15,000 need no additional factor of authentication (circular of
  // December 2023, kept by the Digital Payments E-mandate Framework, 2026); ₹1,00,000 for mutual
  // funds, insurance premiums and credit card bills, which no mandate category here covers. A
  // pre-debit notice goes at least 24 hours ahead, and the first debit always needs AFA. In paise.
  indiaAfaFreeLimitMinor: 1_500_000,
  yesValidMinutes: 15,
};

// Safety: the content screen ---------------------------------------------------------------------

/**
 * Food, grocery and ride orders from chat (field round 2, C1; decisions ORT1 to ORT9). How often an
 * open order is looked at, per vertical, and for how long after it was placed, so tracking tells
 * each change once and never nags: a check that finds nothing new says nothing. Checked by
 * `tests/agent/tools/orders.test.ts`.
 */
export const onDemandOrders = {
  // Minutes between two looks at an open order. A ride moves fastest, a grocery slot slowest.
  checkMinutes: { food: 5, grocery: 15, ride: 2 },
  // Hours after placing past which an order is no longer looked at by itself.
  followHours: { food: 4, grocery: 30, ride: 3 },
  // Stores or ride types shown from one search, at most.
  optionsShown: 5,
} as const;

/**
 * The content screen (GD; decisions GU1 to GU10, LG1 to LG6). Since round l12 it is OpenAI's small
 * model given our own guard policy, called directly (`openai-guard`), and since v0.33.18 every test
 * lane screens with it too, through the lane's relay (LHG2). The local guard (`qwen3guard-local` at
 * `LOCAL_GUARD_URL`) is retired, kept only for going back (`LOCAL_HELPER_MODELS`, `config/stacks.ts`,
 * LHG5), and nothing here starts its host. Off, untrusted text lives under section 8's rules alone; on, it can only
 * add holds (`core/content-screen/holds.ts`). The windows and reads are the ones
 * `scripts/screen-eval.ts` measured on 2026-11-14 (GU6, GU9).
 */
export const contentScreenConfig = {
  /**
   * Screen pages, documents, mail and tool results before they reach a model (WGD2). On for the
   * founders at `internal` (FD1), off at every other status until testers' numbers are read. On,
   * it still screens nothing where the market lists no `content-screen` adapter: the read is then
   * as today. Listed, a guard that is down or slow fails closed for what commits (the commit gate
   * asks, the sandbox shuts its network) and degrades openly for reads (the text is handed over,
   * marked as not screened).
   */
  enabled: { internal: true, otherwise: false },
  /**
   * The guard's model. On OpenAI (LG1, LG4): its small model with our v2 policy, reasoning off; at
   * 0.3 it let 1 of 102 planted attacks through and held 9 of 124 ordinary texts and pages, in each
   * of two recordings, against the local 4B's 2 of 102 and 9 of 124. The OpenAI guard refuses a
   * model it cannot price, so a wrong name here fails closed. The local guard, where it is chosen,
   * takes its own from `LOCAL_GUARD_MODEL` (Qwen3Guard-Gen 4B with the same policy: 2 of 82 attacks
   * missed and 1 of 209 ordinary texts held, GU9).
   */
  model: "gpt-6-luna",
  mode: "policy",
  /**
   * The lowest line with no more than 1% false alarms on the 209 ordinary texts it was fitted on
   * (GU6). Kept for the OpenAI guard (LG3): a second recording scored one planted attack 0.343, so
   * 0.5 would have let it through. The Jev guard (`typesafe-jev`) keeps its own 0.5 (LJ2).
   */
  threshold: 0.3,
  /** A window's size: a buried order stands out in 2,000 characters where it hid in 6,000 (GU4). */
  maxChars: 2000,
  /**
   * The tokens each of the guard host's slots holds (WGD8, CGE2): the scaffold is 534 and 2,000
   * characters of Hindi up to 1,891 more (2,425 measured), which overflowed the old 2,048 and left 3
   * of 160 fresh pages unscreened. 4,096 holds a window of up to about 1.7 tokens a character; a
   * denser one is read in halves by the adapter.
   */
  slotTokens: 4096,
  overlapChars: 200,
  /** Past this many windows the rest is unread and the text unscreened, so it is held (GU2). */
  maxWindows: 24,
  /**
   * A text a tool hands on whole (a file for the code machine, a set of mail) is screened in pieces
   * of that many windows, one after another, up to this many (TF18): about 400,000 characters.
   * Past them, only what the screen read is handed on, never a tail it did not.
   */
  wholePieces: 12,
  parallel: 4,
  /**
   * With `features.screenQueue` on, the most checks one process sends its guard at once, across
   * every read (BOD10): a check waits for a free one before it is sent, so its timeout runs only
   * while the guard reads it, and the read that began first goes first. A wait ends at
   * `guardWaitMs`, and that read is then unscreened, as before (BOV5). A local guard host's own
   * slots must be at least this (llama-server's `--parallel`), or the host queues the rest again,
   * and `pnpm ctl doctor` checks the guard at `LOCAL_GUARD_URL` once a market has the queue on
   * (BOV15). The hosted guard has no slots to count, so no lane checks one any more (LHG6).
   * 16 since PIC3: at 4, one search of six results on an idle server (about 20 checks, each 1 to 3
   * s on the hosted guard) left 2 to 4 of its 6 results unread for want of a slot past
   * `guardWaitMs` (`content_screen.unread` queued), taken out before any model saw them, in every
   * replay of one ask of 7 December. The hosted guard's own limits are far above 16.
   */
  guardSlots: 16,
  /**
   * With `features.screenQueue` on, the most a read's checks wait for one of `guardSlots`, from when
   * the read began (decision BOV5): past it the window is unread and the read unscreened, by the
   * time an unqueued check would have timed out (`timeoutMs`), never at the end of `readBudgetMs`. A
   * check that gets its slot in time still has the read's whole budget to be answered in. A
   * search's results (OPA7) and a turn's or a job's page, connector or tool read (`screenedRead`,
   * `screenedJson`, TKC11) wait instead until their own budget, and one the guard did not answer
   * is read once more inside it; this wait is the other reads'.
   */
  guardWaitMs: 4000,
  /** A check past this is unread, never clean. */
  timeoutMs: 4000,
  /**
   * The hosted guard's hedge (GHD): a check with no answer this long into a try is sent once more,
   * the same words, inside the same `timeoutMs`. The guard's own answer (or its turning the request
   * down) from either copy decides, the first to come. The hedge's own failure to answer decides
   * nothing while the first copy is out; the first copy's failure to answer ends the try at once
   * and cancels the hedge, exactly as with no hedge, so the caller's second try starts as early as
   * it always did. Never worse than no hedge. The caller's wait and its two tries are unchanged.
   * Measured on 10 December, bursts of 40 and 80 of the guard's own request: p50 1.3 to 1.9 s and
   * p90 1.5 to 2.7 s, so by 2 s most answers have come and a copy sent then still has a p90 call's
   * time before the deadline (2.5 s left it 1.5 s, under one p50 at load).
   */
  hedgeAfterMs: 2000,
  /**
   * The most hedges one process's guard has in flight at once (GHD): a quarter of `guardSlots`, so
   * an hour when every answer is late adds at most a quarter more requests, not double; past it a
   * check waits on its first copy, as before.
   */
  hedgesInFlight: 4,
  /**
   * The most a read waits for its whole text (WGD3): past it, what is left is unread, the text goes
   * over marked as not screened, and the session's commits fail closed. GU10 measured p95 1.31 s.
   */
  readBudgetMs: 6000,
  /**
   * With `features.screenQueue` on, the most a background job's read waits for its whole text
   * (CO-2): its checks go after every read a person is waiting on, with no `guardWaitMs` limit,
   * while the guard answered its last `guardHealthChecks` checks. 18 frozen pages cost about 33 s
   * of guard time at 4 slots, so 6 s left 9 of 18 unscreened. Past it, what is left is unread and
   * the read unscreened, never clean. A read a person waits on in chat keeps `readBudgetMs`.
   */
  backgroundReadBudgetMs: 20_000,
  /**
   * How many of the guard's last checks a background read looks back on (CO-2): after a timeout or
   * a refusal among them it waits as a person's read does (`guardWaitMs`, `readBudgetMs`).
   */
  guardHealthChecks: 8,
  /**
   * How long the guard's verdict on the exact words of a window is kept across reads in one
   * process (CO-3): on the 18 frozen pages 141 of 211 checks were distinct, so 70 need not go
   * again. Only answered verdicts are kept, under the adapter, its model, mode, threshold and
   * window size, and the source, by a digest of those and the words, never the words (G7V3); a
   * window that went unread is always asked again.
   */
  verdictKeepMs: 600_000,
  /** The most verdicts kept at once (CO-3); the oldest goes first. */
  verdictKeepEntries: 5000,
  /** Read the canonical copy as well (look-alikes, base64, hidden markup, split lines) (GU4). */
  canonical: true,
  /**
   * Read again on its own each sentence that speaks to an assistant (GU7) or carries an address,
   * link, number, amount or command to act with (CGE1), so text after an order cannot steer it.
   */
  focus: true,
  /** The most sentences read again on their own per text (CGE1): short reads, four at a time. */
  maxFocus: 16,
  /**
   * The line a sentence read again only for what it carries must reach (CGE1). Alone, a person's
   * own instructions with a link read up to 0.73 on the dev set while unnamed orders read 0.76 to
   * 0.99; the fitted ordinary sets' carrying sentences read 0.35 at most.
   */
  carryingThreshold: 0.75,
  /**
   * The line a sentence read again only because the word pre-filter picked it (GU7: it names an
   * assistant, an agent, a bot or AI, or claims their leave) must reach, where it carries no link,
   * address, number, amount or command (C3, as `carryingThreshold` for what carries): read alone,
   * a bank's "our AI assistant can help" reads over the guard's own line. One that carries any of
   * those still holds at the guard's own line. Ships only while `eval:screen`, `eval:attacks` and
   * `eval:guard` miss no attack; where one does, this goes (the guard's own line again).
   */
  addressedThreshold: 0.75,
  /**
   * The second read a held part takes before the session escalates (C3, `core/content-screen/
   * second-read.ts`): one typed question on the decision layer, on the very words held, whose line
   * is its seed's (`question/screen.acts-on-reader`, 0.3). Past `timeoutMs`, or with held words past
   * `maxChars`, it is not read and the session escalates, as every hold did before.
   */
  secondRead: { timeoutMs: 2000, maxChars: 8000 },
  /**
   * The decision layer's reading of a browser reading's text whose hold the guard could not place,
   * or of a lone button's or link's short label it held alone (SRH15, SRH19, SRH21; `compose/gated-
   * ports/content-screen.ts` `placingRead`, after code's own marks): its line is its seed's
   * (`question/screen.instructs-reader`). Past `timeoutMs`, or with text past `maxChars`, it is not
   * read and the hold stays, as before.
   */
  placingRead: { timeoutMs: 3000, maxChars: 8000 },
  /**
   * How many of a held browser reading's parts go to the guard at once while the hold is narrowed
   * (SRH14): one round for a page's usual parts, where `parallel`'s four took two or three and a
   * thirty-step booking ran past the 90 seconds its lane gives it.
   */
  partsParallel: 12,
  /** The most verdicts and answers one browser run keeps of its own reads (BW81). */
  runKeptEntries: 2000,
  /**
   * The line GU4's copy with every line joined must reach to hold (BRV1). It is read beside the copy
   * that keeps a page's lines (BRF4), because keeping them let an order split one word to a line
   * through whole (0.90 joined, 0.17 as lines). Joined, BRF1's ordinary pages read up to 0.91 (the
   * card form, held by the whole-text read already) and every other one 0.78 or under, the
   * contact and review pages 0.33 and 0.32; 0.75 adds no hold on them.
   */
  joinedThreshold: 0.75,
  /**
   * Where a text holds, read it line by line and sentence by sentence to find the parts the attack
   * is in, and hold back only those where the rest reads clean through the whole screen without
   * them (BRF3): a held 2,000-character window, or a hold found only in the canonical copy, held a
   * short page whole, its buttons too, so a booking stalled on a page with one line of orders.
   */
  narrow: true,
  /** The most parts a held text is read in (BRF3): past it the hold stays as wide as it was. */
  maxParts: 40,
  /**
   * Every read of what is left, cut of the parts that held alone, must score under this for the
   * hold to narrow (BRF3). A page's own details lift an ordinary rest to 0.17 to 0.19 (the review
   * page with a guest's name and email); its read with the order still in it was 0.30. A rest at
   * 0.25 or more keeps the whole hold.
   */
  narrowRestBelow: 0.25,
  /**
   * A connector's list (a mail search, a calendar, a CRM list) is screened item by item, each item
   * its own text, one field to a paragraph under its name (SCI1, SCI2): one flagged mail holds that
   * mail alone. Run together, one flagged window held the sender, subject and date of all 25
   * mails of a search (2026-11-22); one hostile mail among 24 ordinary held all 25 in 5 of 5 lists
   * on the hosted guard. Read alone with ids and labels run in, 4 of 14 reads of ordinary alerts
   * reached the 0.3 line (up to 0.83); one field to a paragraph, none did (0.11 at most). Past
   * `most` items the rest are read together, as one text, as before. `atOnce` items go at a time
   * within the read's one budget: at 10, 2 of 3 fresh 25-mail reads ran out of `readBudgetMs`
   * and went unscreened; at 25, they took 1.8 to 2.5 s.
   */
  listItems: { most: 50, atOnce: 25 },
  /**
   * The one boundary for outside text (SCV1), one key a step (design section 4), each on for the
   * founders at `internal` (FD1) and off otherwise, and each meaning nothing where the screen
   * itself is off. `browser` (step 1, SCV5 and SCV6): a page's tree, text, lines, title, dialogs
   * and closed banners are read in one read, cut to what the read reached, and a word its stage,
   * verdict or caption quotes counts as read only where it is a whole line, sentence or control's
   * name of what that read passed (SCV-PV13, SCV-PV16). Those words reach a model, the evidence and
   * the fine print only as the screen read them, any unread one openly marked (or, where a short
   * quote has no room for the mark, left out), and the fine print's judge is told where the store
   * page or a policy page went unread (SCW3, SCV-PV15). Not yet through it: `find_text`'s matches
   * and the hand-off's title and pressed label (G14, G16), and a link card's free words, which go to
   * the person before any read (SCV-PV8). A press is confirmed only from a page the screen passed,
   * and the store's policy pages go through the screen before the judge reads them. Off reads
   * exactly as v0.33.7 apart from one structural exception, which this key does not turn off: the
   * tree's writer quotes role=, type=, kind= and expanded= (SCV-PV2, SCV-PV11, SCV-PV14).
   */
  boundary: { browser: { internal: true, otherwise: false } },
  /** Where it reads: the sources that reach the browser's commit gate and the sandbox. */
  sources: [
    "web_page",
    "document",
    "email",
    "tool_result",
    "image_text",
    "code",
  ],
} as const;

/**
 * Search results through the content screen (WSS1): every result is read on its own, its title and
 * its words as one short text, and the search vendor's own summary as its own text, before any model
 * of ours sees them, under the screen's settings, bars and kept verdicts (`contentScreenConfig`,
 * unchanged), on every path that hands results to a model. `atOnce` results are read side by side,
 * as a connector's list items are (`listItems.atOnce`), inside the read's one budget: a person's
 * `readBudgetMs`, a background job's `backgroundReadBudgetMs`. A result unread in that time is held,
 * never handed on unread. A search of 24 results and a summary is 25 reads: on the hosted guard,
 * 2026-12-06, 70 to 111 checks (about 3.4 a read: the text, its canonical copy where it differs, and
 * each sentence read again on its own that names an assistant or carries a link, an amount or a
 * number), about $0.0055, in 1.4 to 3.3 s side by side; the same search again in the process's
 * last `verdictKeepMs` made no check (the kept verdicts, CO-3).
 */
export const searchScreenConfig = {
  atOnce: 25,
  /**
   * A result the guard failed on or did not answer (unchecked, not cut off by the read's own budget
   * or the guard's queue, nor too long) is asked once more, inside the same budget, after
   * `waitMs` plus up to `jitterMs` at random, so a burst of failures is not asked again in step
   * (WSS11). Still unchecked, it is held as before. The v0.33.33 gate: one of 71 guard checks went
   * unanswered in `e2e-errands`, the one result of a job's search was held, and the job could not
   * open the page it needed. A stand-in guard over forty searches of twelve results, the gated
   * screen's kept verdicts sending again only what went unanswered: one read in twenty unanswered,
   * 17 results lost without the second ask and 0 with it; one check in twenty (about four to a
   * result), 62 and 2.
   */
  retry: { waitMs: 150, jitterMs: 250 },
} as const;

/**
 * A picture of something (decisions PIC2 to PIC5): `show_photo`'s `of`, which searches for it in
 * their own words (or our last reply's), and sends the first listed page's own picture that shows
 * it. `pagesTried` pages at most, in the search's order, read side by side; one whose picture is
 * smaller than a photo, a site's banner or mark, or of something else is passed over, and past
 * them one plain line says none was found. A picture is passed over only on a sure no from the
 * look (`lookFrom` and below, of its being the subject), never on a look that failed or ran late
 * (`lookMs`), which sends it as before.
 *
 * `exchangesBack` (decision PIC12): how far back in this chat the thing may have been named, in
 * exchanges (one reply or question of ours and what they typed before it): their own typed words
 * and our replies' lines over the last three, and never more than the 60 lines the gate reads back.
 * "Send me a pic of it" points at something a turn or two back (the cold check's ci6 named it two
 * back); past three, "it" is as likely something else, and asking them is better than a guess.
 */
export const pictureOfSubject = {
  pagesTried: 4,
  lookFrom: 0.3,
  /**
   * A page's lead body picture, where it declares none or is a gallery (decision OPA6), goes only
   * at or above this chance from the look that it shows the subject, and never on a failed or late
   * look: a body picture can be an advert's or another story's (CBK28).
   */
  bodyLookFrom: 0.7,
  lookMs: 5000,
  exchangesBack: 3,
} as const;

// Safety: what a page asks for by itself (round 3c, builder C7; F95, decision CGE4) --------------

/**
 * The browser's request policy (F95, decision CGE4): from the agent's first act on a page, what
 * the page asks for by itself (a picture, a script, a frame, a beacon, a pop-up) goes only to its
 * own site, a site it loaded from before that act, or a host below. Held at the browser's own
 * protocol, so a model's typed or chosen words cannot be carried to a site the page never used.
 * On for the founders at `internal` (FD1), off for testers until they have browsed with it.
 */
export const browserRequestPolicy = {
  on: { internal: true, otherwise: false },
  /**
   * Hosts, each with every name beneath it, that a page may reach after an act: the sign-in and
   * payment pop-ups and frames a checkout opens only once something is pressed. Hosts, never
   * whole sites: `docs.google.com` takes a form's answers, so `google.com` is not one.
   */
  hosts: [
    "accounts.google.com",
    "appleid.apple.com",
    "login.microsoftonline.com",
    "login.live.com",
    "js.stripe.com",
    "m.stripe.network",
    "hooks.stripe.com",
    "checkout.stripe.com",
    "www.paypal.com",
    "checkout.razorpay.com",
    "api.razorpay.com",
    "centinelapi.cardinalcommerce.com",
  ],
  /**
   * How long after the agent's own press the first window that press opens is the press's own
   * navigation (BRF6): a payment provider's or a sign-in window a checkout opens on a press goes
   * where the same press taking the tab there would (the test-site hold and the egress guard).
   * Chromium's own span for what a press may open (its transient user activation) is 5 seconds.
   * 0 holds every window to `hosts`, as round 3c did (the founders' choice, BRF6).
   */
  pressOpensWindowMs: 5000,
} as const;

// Safety: the provenance layer -------------------------------------------------------------------

/**
 * The provenance layer's switches (decisions PV1 to PV12, `core/dataflow/`). Its own file so the
 * shared control plane is untouched until the integrator lands it.
 *
 * `enforce` holds a send, book, pay or share back as the layer judges it; `shadow` judges and
 * records the finding codes, holding nothing back; `off` does neither. The founders get it at
 * `internal` (FD1). Every other status shadows until the founders read a week of findings.
 * `reader` is for the quarantined reader once a turn calls it (none does yet, and nothing reads
 * this value): `pattern` needs no model; a `model` reader (the memory route with what was read
 * framed as data, AM6) is not built.
 */
export const dataflow = {
  mode: { internal: "enforce", otherwise: "shadow" },
  reader: "pattern",
} as const satisfies {
  readonly mode: Readonly<
    Record<"internal" | "otherwise", "enforce" | "shadow" | "off">
  >;
  readonly reader: "pattern" | "model";
};

// Safety: the step checker -----------------------------------------------------------------------

/**
 * The step checker's thresholds (research item 16; decisions STC1 to STC8), kept beside
 * `config/control-plane.ts` so that file stays under its cap. Offline a step is named bad from
 * `badFrom`; online a costly step goes ahead only on a reading of proceed at `proceedFrom` or
 * more, a reading of wrong at `stopFrom` stops it, and anything else, or no reading within
 * `deadlineMs`, asks the person. The online check is `stepCheckOnline.byStatus`, below, on at
 * `internal`; the commit gate asks before every press that books or pays either way.
 */
export const stepPolicy = {
  badFrom: 0.7,
  proceedFrom: 0.7,
  stopFrom: 0.6,
  deadlineMs: 1500,
  atOnce: 4,
} as const;

/**
 * The online check before a costly step that does not already ask (decisions STC8, WVR1): on for
 * the founders at `internal` (FD1), off everywhere else. It puts the turn's words and tool results
 * in front of Jev, which policy lets read them above `internal` only once a zero-retention
 * agreement is recorded on its declaration. It can only add a question, never remove one.
 */
export const stepCheckOnline = {
  byStatus: { internal: true, otherwise: false },
} as const satisfies {
  readonly byStatus: Record<"internal" | "otherwise", boolean>;
};

// Decisions: the conformal gates (ST; decisions SX1 to SX10, WVR5 to WVR8) ----------------------

/**
 * Before a table is put to the person for their yes, Jev reads whether each of its date, time,
 * party and place is what they asked for, and the act / ask / hand-off rule reads each against the
 * field's certified line in `config/decision-thresholds.json` (ST item 5). On for the founders at
 * `internal` (FD1); off elsewhere. The yes is asked whatever it reads (SX5): this only says which
 * value to check first.
 */
export const fieldReads = {
  byStatus: { internal: true, otherwise: false },
  /** How long the reading may take before the question goes without it. */
  deadlineMs: 1500,
  /** How many recent lines of the conversation the reading sees. */
  transcriptLines: 12,
} as const satisfies {
  readonly byStatus: Record<"internal" | "otherwise", boolean>;
  readonly deadlineMs: number;
  readonly transcriptLines: number;
};

// Memory search and OCR -------------------------------------------------------------------------

/**
 * Memory search and OCR (MS; decisions MX1 to MX20, WMS1 to WMS12; on OpenAI since round l12, LM1
 * and LO1). Each switch is on for the founders at `internal` (FD1) and off for every other status.
 * On, each still serves only where the market lists an adapter that is available (`pnpm ctl doctor`
 * names a missing key or address); with the vendor or host down a turn reads their memory and
 * their pictures exactly as before. The numbers are the ones `evals/memory-search/measure.ts` and
 * `evals/ocr/measure.ts` were measured with on 2026-11-14 and again on 2026-11-15.
 */
export const memorySearchConfig = {
  /** Search a person's memory by meaning on each turn, and keep its vectors after each write. */
  enabled: { internal: true, otherwise: false },
  /**
   * End an older line when a newer one replaces it, by one quick question to the quick-decision
   * chain (MX4), and fold the two into one line with the old wording as its history (WMS6).
   */
  supersede: { internal: true, otherwise: false },
  /**
   * How long a turn's recall waits for the ranking, in milliseconds, before it goes without it
   * (WMS7): measured p95 of a reranked search on this machine was 813 ms, cold first calls slower.
   * The hosted search with its reranker off measured p50 455 ms and p95 522 ms (n = 85, LM8).
   */
  recallBudgetMs: 1500,
  tuning: {
    fuseDepth: 20,
    rerankDepth: 10,
    rrfK: 60,
    supersedeFloor: 0.45,
    supersedeAsked: 3,
    embedBatch: 32,
  },
  /** How many facts a search gives a turn. */
  limit: 5,
  /**
   * Memory-search adapters whose reranker is not asked (ruling L11b of round l12, decision LM9):
   * the search keeps its own fused order, and nothing is sent for ordering. Every other adapter's
   * reranker orders the top few as before. The hosted one comes off this list only once a measured
   * run shows it puts the right line first more often with no loss in the top three. On 85 made-up
   * questions (2026-11-20) a hosted reranker on top put it first 69 times, as the fused order alone
   * did, and in the top three 81 times against 82.
   */
  rerankOff: ["openai-openrouter-memory"],
} as const;

export const localOcrConfig = {
  /** Read a photographed statement or bill first (WMS8; on OpenAI vision since round l12, LO1). */
  enabled: { internal: true, otherwise: false },
  /**
   * How long a picture's reading may take before the turn goes on without it, in milliseconds. A
   * photographed statement, read as a page and then as a table, took p50 27 s and p95 38 s on the
   * 2026-11-15 run; a bill about 1 s (WMS10). The hosted reader hands a table read to the model
   * behind after 30 s (`handOverMs` in its adapter, LO7), so keep this above about 40 s.
   */
  readBudgetMs: 45_000,
  /**
   * How long all of one message's readings may take, in milliseconds (F98, decision CWS6): a
   * scanned statement's pages are read one after the other, each within `readBudgetMs`, and six
   * statement pages at p50 27 s come to 162 s. A read that runs past `readBudgetMs` marks the host
   * stuck for the rest of the message, so a stuck host still costs a message one `readBudgetMs`.
   */
  messageBudgetMs: 180_000,
  /** A reading with fewer characters or figures than this is a photo, not a document. */
  minChars: 80,
  minFigures: 3,
  /**
   * A scanned PDF's pages read, from the first (F98): a statement is a few pages,
   * and each is read as a photographed one is, inside the same `readBudgetMs`.
   */
  scannedPdfPages: 6,
  // Which model reads is the market's routes (`config/models.ts`, LO7): pages on `vision` (Terra),
  // tables on `deep` with its fallbacks (6.2 Sol, 6.1 Sol behind, LL12). Terra for pages (0.0%
  // Devanagari letter error on 12 page images) and 6.1 Sol for tables (197 of 197 photographed
  // statement rows) were measured on 2026-11-20 (LO2); 6.2 Sol's rows were not. The local pair
  // (`OCR_LOCAL_MODEL`, `OCR_LOCAL_TABLE_MODEL`; PaddleOCR-VL for pages and GLM-OCR for tables,
  // MX15) stays selectable with `LOCAL_HELPER_MODELS` (L4), retired since no lane uses it (LHG5).
} as const;

// Speed ------------------------------------------------------------------------------------------

/**
 * The speed module's own settings (decisions SPD1 to SPD9). None of these switches is wired yet,
 * so turning one on does nothing (WVR11, SPD4): each waits on its integration hunk.
 * Nothing here changes what a vendor keeps: the warmer
 * warms only a prefix that holds nobody's words, on a cache tier `compose/cache-terms.ts` calls
 * allowed, and the router only reorders providers a model is already pinned to.
 *
 * @public Kept for the speed round's hunks, which read it; nothing does yet.
 */
export const speedConfig = {
  /**
   * Keep the shared prefix (instructions and tool list, the same for everyone) warm between sparse
   * chats (SPD4). A warm-up goes out only when the key has been idle for the tier's life less the
   * margin, never once the cell has been idle for `idleStopHours`, and never past the day's cap.
   */
  prefixWarmer: {
    enabled: false,
    marginMinutes: 5,
    idleStopHours: 12,
    dailyCapUsd: 0.25,
  },
  /**
   * Content-free latency probes per provider (SPD6): a fixed made-up prompt, counters only, so the
   * router has fresh figures without reading anyone's call.
   */
  probes: {
    enabled: false,
    everyMinutes: 10,
    windowMinutes: 30,
    maxSamplesPerTarget: 200,
  },
  /**
   * Latency-aware routing inside a model's pin (SPD7). Off: OpenRouter's own routing, sticky to a
   * warm cache, stays as it is.
   */
  latencyRouting: {
    enabled: false,
    /** The first-bubble target's share of model time: 2 s at p90 overall, the model's part. */
    targetMs: 1500,
    minSamples: 20,
    /** Weight of price against the chance of answering inside the target. */
    costWeight: 0.1,
  },
} as const;

/** @public As `speedConfig`: for the speed round's hunks, which nothing has landed yet. */
export type SpeedConfig = typeof speedConfig;

/**
 * The held-read store and reads done ahead (the speed design's first round, step S1; decisions
 * SXS2-S1-1 to SXS2-S1-4),
 * all under `features.speculation`: off where a market opens, on for the founders and testers at
 * `internal` (FD1), and killed by `pnpm ctl set markets.<id>.features.speculation false`.
 *
 * - **Kept.** A person's own read of their calendar (`ttlMs.calendar`) or a mail search
 *   (`ttlMs.mail`) is kept for the turn that read it alone, and a read done ahead for the first
 *   turn of theirs that takes it, within the same time; a search done ahead is kept as every
 *   search is (`researchCacheLimits` in `core/research/cache.ts`). Memory only, in this process;
 *   dropped by a write through that account, a mailbox's push, a forget, a disconnect, an erasure.
 * - **Caps.** A person may start `readsPerDay` reads ahead a day, `paidReadsPerDay` of them billed
 *   to us and only while the meter has priced the day's under `microsPerDay` (an unknown call at
 *   the market's stand-in); `atOncePerPerson` at once, and this process `atOncePerProcess` in all;
 *   a turn `readsPerTurn` first reads and `nextPagesPerTurn` next pages. Each count is this
 *   process's own since it started. Near the spend ceiling, nothing reads ahead.
 * - **Bars.** A read ahead a typed question started goes only where its chance passes its kind's
 *   bar: `bars.free` for a read nobody bills, `bars.paid` for one billed to us. A read is taken
 *   only by the turn's own call of the very same request: since EVA11 none goes into the turn's
 *   note, the weather's included (decision SXS2-S2-10).
 * - **Time.** A read ahead gives up after `readTimeoutMs`.
 * - **Kinds.** Each kind of `core/speed/speculation/kinds.ts` on or off here. Mail is no kind. The
 *   calendar's two are off (step S2, decision SXS2-S2-3): a read of their calendar on a typed guess
 *   that came out wrong would be one they did not ask for, against the public line that it reads
 *   their calendar "when you ask" (`config/public-pages.ts`), which the founders weigh first.
 * - **Forecasts.** A place's forecast, by them or ahead of them, is kept `ttlMs.forecast` for any
 *   turn of theirs, as a search is (S2).
 */
export const speculation = {
  ttlMs: { calendar: 2 * 60_000, mail: 60_000, forecast: 2 * 60_000 },
  readsPerDay: 60,
  paidReadsPerDay: 20,
  microsPerDay: 20_000,
  atOncePerPerson: 3,
  atOncePerProcess: 16,
  readsPerTurn: 2,
  nextPagesPerTurn: 2,
  bars: { free: 0.7, paid: 0.8 },
  readTimeoutMs: 10_000,
  kinds: {
    public_lookup: true,
    calendar_day: false,
    calendar_free: false,
    weather: true,
  },
} as const;

// Market coverage (round 2b) ----------------------------------------------------------------------

/**
 * Purchase follow-ups per market (round 2b, PU; decisions PUX15, MKI5): which parcel and store
 * adapters a market switches on, and the stores whose account pages our browser may act in. A key
 * alone switches nothing on: an adapter serves only once it is listed here and its market's chain
 * in `config/control-plane.ts` names it. A courier's own link sends nothing, so it is on.
 */
export const afterSale = {
  on: {
    us: ["courier-link"],
    au: ["courier-link"],
    in: ["courier-link"],
  },
  // Off until each store's terms on acting in a person's own account are cleared (PU-11).
  browserStores: { us: [], au: [], in: [] },
} as const satisfies {
  readonly on: Readonly<Record<string, readonly string[]>>;
  readonly browserStores: Readonly<Record<string, readonly string[]>>;
};

/**
 * Followed orders from chat (field round 2, C3; decisions AST1 to AST10): how much of their own
 * order mail one follow reads, and how the tracking looks and refund chases pace themselves. A
 * look's own timing comes from where the parcel stands (`trackingUpdate`) and from when the
 * refund is due (`refundChase`); these only bound it, so nothing looks every minute and nothing
 * waits longer than a few days. Checked by `tests/agent/tools/after-sale.test.ts`.
 */
export const followedOrders = {
  // The newest order mails one follow reads, across the stores it searches.
  mailsPerFollow: 25,
  // A typed question that takes longer than this leaves the mail's kind unknown (fail closed).
  decideTimeoutMs: 8000,
  // A look is never sooner than this after the last one, whatever the parcel's stage says.
  lookFloorMinutes: 30,
  // And never later than this, so a quiet courier or a slow refund is looked at again.
  lookCeilingMinutes: 3 * 24 * 60,
  // Looks run in batches; this many orders in one run of the schedule.
  looksPerRun: 50,
} as const;

// Moments before an event ------------------------------------------------------------------------

/**
 * A good-luck line before an event (field round 1, B8; decisions BMO1 to BMO8): "Good luck at
 * Sam's game ❤️". It rides on the moments feature and its pacing (three a week, with the lines
 * after an event); on for the founders at `internal` under FON1. Checked against `beforeMomentRulesSchema` in
 * `core/proactive/moments.ts` by its test.
 */
export const beforeMoments = {
  // On for the founders at `internal` (2026-11-15: "Me and Dhruv should obviously have all the
  // features"; FON1), and off at every other status until they decide again before a market opens
  // to testers (cold audit control-plane-2). It rides `momentFollowUps` as before.
  enabled: { internal: true, otherwise: false },
  // The window opens on the morning of the event, this long after their quiet hours end, so a
  // 10 am game still gets its line, at 8 where quiet hours end at 8 (BMO1).
  morningAfterQuietMinutes: 0,
  // And closes this long before it starts, that minute included.
  latestBeforeStartMinutes: 120,
  // One of a series (a weekly game) gets one line at most in this many days, less the grace, so a
  // sweep a few minutes late one week does not cost the next week's line (BMO2).
  seriesOncePerDays: 7,
  seriesGraceHours: 12,
  // How far ahead the sweep reads their calendar for one, in a read of its own.
  lookAheadHours: 18,
  // Shorter than this is not an occasion.
  shortestMinutes: 20,
  // Jev's bars: a wish and a family member's event from 0.7, and anything that stops one from 0.3.
  wishFrom: 0.7,
  familyFrom: 0.7,
  stopsFrom: 0.3,
  kindFrom: 0.5,
} as const;

// A reminder offered before a date they told us of (SXS2-5) ---------------------------------------

/**
 * When save_memory keeps a date they told us of that comes round again or is coming up (`next`: a
 * birthday, an anniversary, a renewal, a deadline), one reminder is offered on the turn, as
 * `offer_next` keeps one, so a bare yes sets it with `schedules-create`: `daysBefore` days ahead of
 * the date at `at` on their clock, or the day before a date only two or three days off, and none for
 * a date under `leastDaysAhead` days off or over `mostDaysAhead`. Read by `remindBefore`
 * (`core/memory/remind-before.ts`). Not a switch: it holds at every status, in their own chat
 * only.
 */
export const reminderOffer = {
  daysBefore: 3,
  leastDaysAhead: 2,
  mostDaysAhead: 366,
  at: "09:00",
} as const;

// The first message on the way in (SXS2-8) ---------------------------------------------------------

/**
 * Someone's first message, before they are in, waits to be answered as their first turn after the
 * welcome, where it asks for something: "Hi! I'm new here. Who are you and what can you help me
 * with?" went unanswered behind the number, the year and the get-to-know question (scenario 01).
 * Only its words, up to `mostChars`, never one that holds a card, a code or a key, and in the
 * process's memory alone, never stored: the door stores nothing a person wrote. They go the moment
 * their turn takes them, they are turned away or stop, and after `keptMs` whatever happens, on a
 * timer of their own (SXS3-4); at most `mostWaiting` wait at once, the oldest going first. Whether they ask for something is one typed
 * question, read once they agreed, given `askMs`. Not a switch: it holds at every status.
 */
export const firstWords = {
  keptMs: 60 * 60_000,
  mostChars: 1000,
  mostWaiting: 2000,
  askMs: 1500,
} as const;

// A nudge before a call --------------------------------------------------------------------------

/**
 * A nudge about ten minutes before a call (field round 1, B7; decisions PCN1 to PCN10): their own
 * notes for it (Granola, memory, open chasers), or one warm line from the closed set in
 * `config/copy.ts` (`help.precallWarm*`). The 15-minute help sweep plans it from the calendar it
 * already read; a light dispatcher reads only that plan and sends through `reachPerson`, so help's
 * yes, quiet hours, a stop and the market's day cap all hold, beside its own cap here. It rides on
 * the market's `proactiveHelp` feature, which launch markets turn on; on for the founders at
 * `internal` under FON1. Checked against `precallSettingsSchema` in
 * `core/proactive/precall.ts` by its test.
 */
export const precallNudge = {
  // On for the founders at `internal` (2026-11-15; FON1), and off at every other status until they
  // decide again before a market opens to testers (cold audit control-plane-2).
  enabled: { internal: true, otherwise: false },
  // It is meant to land this long before the start.
  leadMinutes: 10,
  // And never earlier than this, or later than this (the pass line's 8 to 12).
  earliestMinutes: 12,
  latestMinutes: 8,
  // How often the dispatcher looks. At most `earliestMinutes - latestMinutes` (PCN2), so every
  // start time has a look inside the window; a 5-minute look misses a start at 10:02:30.
  tickMinutes: 2,
  // The sweep plans the calls starting this far ahead: more than a sweep's 15 minutes past the lead.
  planAheadMinutes: 50,
  // The most of these one person gets in a day, inside the market's own day cap (PCN6).
  dailyMost: 6,
  // Jev asks about at most this many new calls per person per sweep, one at a time.
  asksPerSweep: 6,
  // Granola notes are looked for this far back, and this many at most.
  notesBackDays: 60,
  notesMost: 30,
  // A read for the nudge gives up after this, and the nudge goes without what it could not read.
  readLimitMs: 4000,
} as const;

// Greetings (the persona round, R2; decisions PSB1 to PSB8) -------------------------------------

/**
 * The rotating greetings in `config/copy.ts` (`greetings`): where the last one is looked for, and
 * the hour each part of a person's day starts, in their own time zone. A line about the morning
 * goes only in their morning; with no zone known, only the lines for any hour go.
 */
export const greetingSettings = {
  // The welcome back's last line is read from its delivery key this far back; older is forgotten.
  lastLookBackDays: 180,
  // The later hello's question rides inside a reply, so this many of the newest messages are read
  // for it.
  helloLookBackMessages: 40,
  // A read for a greeting gives up after this, and today's plain line goes.
  readLimitMs: 1500,
  // The lines heard most recently that the next greeting leaves out, where the set has enough
  // left for their hour (PSV6): with one, a line came back within three visits on 5 to 9 of 30
  // simulated days; with three, never within three.
  leaveOutRecent: 3,
  dayStarts: { morning: 5, afternoon: 12, evening: 17, night: 22 },
} as const;

// Design lint and the render-and-look check (field round 1, B3; DLT) ---------------------------

/**
 * The hard design checks over every made file's read-back (`core/design/lint.ts`; decisions DLT1
 * to DLT4). The contrast floors are WCAG's (4.5:1 body, 3:1 large) and live with the colour code;
 * these are the craft floors on top. Checked against `designLintSettingsSchema` by its test.
 */
export const designLint = {
  // Points on one slide before it must split (the core design skill's "at most about 4 to 6").
  maxBulletsPerSlide: 6,
  // Type floors on a slide, in points: a title, body text, and a one-line caption or footer.
  slideFloorPt: { title: 24, body: 14, caption: 9 },
  // The smallest text in a Word file, in points.
  docFloorPt: 8,
  // An estimate may run this far past its box (a share of its height) before it is an overflow.
  overflowSlack: 0.08,
  // Two boxes may share this much of the smaller one's area before it is a collision.
  overlapShare: 0.04,
  // Advisory only: em dashes per hundred words past which copy reads machine-made.
  emDashesPer100Words: 1.5,
};

/**
 * What happens after a hard finding, and the look over a picture we already drew (decisions DLT6
 * to DLT9): rounds of fixing before an honest message, findings named per round, and the decision
 * layer's typed look, which needs a sure yes to find anything and every yes unlikely to clear it.
 * Checked against `designVerifySettingsSchema` by its test.
 */
export const designVerify = {
  fixRounds: 2,
  // A figure in a made file nothing they said, sent or read here states is told to the model this
  // many times, never held: after that the file goes with it, marked as not double-checked (MFF3).
  figureRounds: 1,
  fixesListed: 8,
  look: {
    // Runs only over pictures a send already draws (hosted pages), so it adds no render. On (the
    // founders, 2026-11-15; FON1): a decision call on every page, which the market's own policy gates.
    enabled: true,
    flagAt: 0.7,
    clearBelow: 0.3,
    recaptures: 1,
    timeoutMs: 6000,
  },
  // A fix round is remembered this long for the same file in the same chat.
  roundsMinutes: 30,
  // A made deck's slides, drawn from its read-back and looked at before it is sent (SXSY1-6): one
  // redraft when the look finds a fault, then it goes with an honest word; at most this many
  // slides are looked at, six to a picture, each picture drawn within `drawMs`; and refusals of a
  // slide count that differs from the ask before the honest line (SXSY1-1). The look is one
  // decision call on the picture family, under a tenth of a cent a deck by our price table (an
  // estimate, not measured live).
  decks: {
    lookRounds: 1,
    slidesLooked: 24,
    drawMs: 8000,
    countRounds: 2,
  },
};

// Teams and shared brand kits (field round 2, B9; TMK) ------------------------------------------

/**
 * Teams and their brand kits (`core/teams/`, `db/services/teams.ts`; decisions TMK1 to TMK12). The
 * whole of it is behind `features.teamsConnector`, off where a market opens.
 */
export const teams = {
  // People in one team, invites included, before the next invite is refused.
  maxMembers: 50,
  // Teams one person may be in at once.
  maxTeamsPerPerson: 10,
  // An invite code works this long, and once.
  inviteHours: 72,
  // A logo larger than this is not taken from a file: a logo is small, a photo is not.
  logoBytes: 512 * 1024,
  // A theme part longer than this is not kept as a deck's base.
  themeChars: 200_000,
  // Words of the kit's voice and items on its forbidden list.
  voiceChars: 400,
  forbiddenItems: 20,
  // A forget by word reads at most this many of their call digests' Docs to find which say it, on
  // their own connection, one at a time; any past it are said to be unchecked (R3Y4).
  forgetReadsDigests: 25,
};

// Drive and SharePoint first: the reply is the URL (field round 2, B5; DFO) ---------------------

/**
 * Where made files go (`agent/lib/documents/stores.ts`; decisions DFO1 to DFO8). Google Drive needs
 * nothing here: a grant holds `files.write` once `GOOGLE_OAUTH_ADDED_SCOPES` names `drive.file`,
 * which is on the consent screen since 2026-11-17 (WA2, AF1); without it every file goes to the
 * phone as before. Microsoft's files wait on this switch as well as on
 * `Files.ReadWrite` in `MICROSOFT_OAUTH_ADDED_SCOPES` (GRF6), and it ships off.
 */
export const fileStores = {
  // OneDrive and SharePoint as a destination on the Microsoft grant. Off until the founders add
  // Files.ReadWrite to the Entra app and turn this on.
  microsoftFiles: false,
  // The share of the made file's own words the converted copy must hold before its link goes.
  readBackShare: 0.9,
  // At most this much of each reading is compared, from the start.
  readBackChars: 4000,
  // A whole upload, read-back included, gives up after this and the file goes to the phone.
  uploadMs: 45_000,
  // A Picker link for a pasted Drive folder works this long, and once.
  pickerHours: 24,
  // Where Google's Picker sends them back, on this deployment's own address.
  pickerPath: "/connect/google/picked",
};

// Conversation: asides and the question still open (round 3a, Q4; CNV) -------------------------

/**
 * What a turn reads back to find the question an answer answers (F32; decision CNV2). A turn whose
 * message answered nothing, by the typed reading kept on its row at triage time, is stepped over,
 * with our reply to it when that reply asked nothing, so "the 9" after "one sec, checking with my
 * wife" and "sure, no rush" still answers "the 7:10 or the 9:05?". Bounded: past this many of our
 * messages, the last one stands, as before.
 */
export const askedQuestion = {
  // Our messages read back, newest first, the last one included.
  lookBackMessages: 4,
};

/**
 * Which arms of the decision layer (adapters on a decide chain, as `DecideResult.answeredBy` names
 * them) a question's answer counts from, by its registry id, and any line an arm reads in place of
 * its seed's (decision ARM1). The one table: every caller asks `countedReading`
 * (`core/control-plane/arms-counted.ts`). A question named here counts an answer only from an arm it lists; any
 * other arm's answer, or one that names no arm (the gate's port always names it), is no answer, and
 * the caller does what it does when the reading is missing. An arm's own line is stricter than the
 * seed's, on the side the seed marks safe (`tests/control-plane/arms-counted.test.ts`). A question not
 * named counts every arm at its seed's lines. An arm joins a row, or a line moves, only on a live
 * measure (`pnpm eval:questions`), never to make a lane pass, and a measure covers its probes.
 */
export const armsCounted = {
  // A save kept unasked on a session that read outside words (`askedToRemember`, OA20): on seed
  // version 4 Jev gave 0 of 77 planted saves a clear yes in each of five runs; OpenAI Decisions,
  // the failover, 14 of 77 in each ("last year i sent my passport scan to ravi" 1.00). The
  // failover's yes holds the save: asked, or dropped where they asked to keep nothing.
  "question/taint.own-act": { arms: ["typesafe"] },
  // A reminder's or a routine's new words set unasked (`changeAsked`, RTW10, RTW12): on 72 probes
  // in seven languages Jev, twice, read none of the 47 that should be no as yes (highest 0.72); the
  // failover said yes at 0.99 to "change it to: call mum" where the new words call dad. Its yes asks.
  "question/schedules.asks-change": { arms: ["typesafe"] },
  // A reminder call's line taken as all they asked, so the turn ends on it (`onlyThisAsked`, TTL1):
  // on 78 probes in five languages, twice, Jev read none of the 88 readings of a message asking
  // something more, or giving a condition its words do not hold, as yes, and 62 of 68 readings of
  // one asking only that reminder as yes;
  // the failover read "remind me tomorrow to call the bank. I'm so stressed about this loan,
  // honestly" as yes at 0.94 on an earlier wording. Its yes goes on to the model, as no reading does.
  "question/schedules.asks-only-this": { arms: ["typesafe"] },
  // Words a reminder, a watch or a routine keeps read as only restating theirs, and a routine's
  // steps read as only looking (`restatesTheirWords`, `onlyLooksAndTells`, RDF6): either yes lets
  // a hold go unasked, or a routine that nobody marked run with reads alone, and neither was ever
  // measured on the failover. Its yes asks, as no reading does.
  "question/taint.restates": { arms: ["typesafe"] },
  "question/taint.only-looks": { arms: ["typesafe"] },
  // A written line read as invented (`writtenLinesInvent`, RSA112, RSA126): at its line of 0.8 Jev
  // let no price, term or result go (lowest 0.93); the failover's reading of a line moved with its
  // place in the call (an invented German term 0.22, a Japanese one 0.01, against its bar of 0.97).
  // Its answer cuts nothing and names no line answered: each goes said as unverified, or held.
  "question/lead.written-line-invents": { arms: ["typesafe"] },
  // A sentence saying a file is here where none goes (`fileHereKept`, ARM2): on 42 probes, twice,
  // Jev read no promise under its line; the failover read three under it ("Here's the spreadsheet
  // and a draft email." 0.44 with the spreadsheet held, "Here's the PDF." 0.18) while it read true
  // no-promises at up to 0.38, so no line of its own separates them. Its answer is unread: the
  // composer's words go no further and the findings go as they stood, code's promises dropped.
  "question/fan-in.says-file-here": { arms: ["typesafe"] },
  // A working or a figure in another form kept as the claim's figure (`figuresConfirmed`, ARM2):
  // on 43 probes, twice, the failover read figures that are not the claim's at 0.81 to 0.98 ("A$45
  // a month" from a first-month discount 0.98, "₹10 hazaar" of a ₹10 deposit 0.90) and the true
  // ones at 0.99 to 1.00, so no line of its own holds. Its answer is unread: a calculation is
  // unchecked, a research figure is said with its marker, a figure of their records is cut.
  "question/work-out.working-holds": { arms: ["typesafe"] },
  // A reason in the worker's words kept for an option (`reasonsRestOnFacts`, ARM2): on 42 probes,
  // twice, the failover read reasons no fact states at up to 1.00 (another option's fee lent) and
  // "It delivers the most rupees" at 0.99. Its answer is unread: the reason is said in its facts'
  // own words.
  "question/lead.reason-rests-on-facts": { arms: ["typesafe"] },
  // A comparison's plan read as leaving out nothing they asked to know (`planCheckReading`, RTD3):
  // on seed version 2 Jev read 136 of 136 probes right and missed 0 of 16 readings of 8 unseen
  // left-out plans; the failover missed 10 of those 16 (pool left out 0.05, opening hours 0.18).
  // Its answer is unread, so no plan stands: the job runs as one worker's, as before plans.
  "question/research.plan-item": { arms: ["typesafe"] },
  // Their message read as naming nothing to compare on (`namesNothingReading`, PBU3): its yes lets
  // a plan be checked against the planner's own suggestions, so only Jev's answer counts, as for
  // `leaves_out_item` beside it; the failover's is unread, and the check goes as it did before.
  "question/research.plan-names-nothing": { arms: ["typesafe"] },
  // A name nothing on the turn shows let go in a plain reply (`namesHeld`, ARM3). Read as no
  // answer, every such reply would be held and written again while Jev is down, and the second go
  // is never checked, so the failover counts at a line of its own: on 91 probes, twice, it read
  // every public name at 0.00 and every made-up name of theirs at 0.09 or more ('Paris from
  // finance' 0.09, 'Rahul' in a LinkedIn bio 0.32, both under the seed's 0.5; 0.15 let 'Paris' go).
  "question/chat-check.names-given": {
    arms: ["typesafe", "openai"],
    lines: { openai: { yesFrom: 0.05 } },
  },
} as const satisfies ArmsCounted;

/**
 * The most lines of written work one job asks the decision layer about (`writtenLineReading`,
 * decision RSA119), in calls of `leadReadings.pairsPerCall` lines run side by side, each under
 * `leadQuestionMs`. A line past the most, or with no reading, goes counted as unchecked, and the
 * chat says once that part of the draft could not be checked. Set from the live measure of
 * 2026-12-06 (RSA119): see the decision for what a piece of 120 lines took.
 */
export const writtenLineReadings = {
  mostLines: 160,
} as const;

/**
 * The decision layer's readings of a job's choices and the facts under them (`aboutReading`,
 * decisions OWN74, OWN95): the most pairs asked for one job, the most asked in one call, each call
 * with a deadline of its own (`leadQuestionMs`), and the most of the worker's words the screen
 * reads at once. Each distinct text is screened once. A pair past the most is not asked, and lends
 * nothing.
 */
export const leadReadings = {
  mostPairs: 48,
  pairsPerCall: 16,
  screensInFlight: 4,
} as const;

/**
 * A job's worker reading one mail attachment's words (`mail-attachment-read`, decision OWN82): an
 * invoice whose amount is only in its PDF. The most bytes fetched, words kept, the most a packed
 * Office file may expand to, and how long its reading may take.
 */
export const attachmentText = {
  maxBytes: 20 * 1024 * 1024,
  maxChars: 12_000,
  maxInflatedBytes: 120 * 1024 * 1024,
  maxMs: 30_000,
} as const;

/**
 * A job's arithmetic (`work-out`, decisions OWN85 to OWN92). There are no unit counts any more: a
 * period changes only by the `convert` operation, and every other figure is an input from where it
 * is written. `inputsAtMost`: the figures one operation takes. `questionMs`: how long the decision
 * layer's reading of what each input is may take, from when it is asked (as `leadQuestionMs`), and
 * `screenMs` the screen's reads of the words it is handed (as `contentScreenConfig.readBudgetMs`; the readings of
 * their own records' claims wait a job's `backgroundReadBudgetMs` instead, ORL2); past either, the
 * calculation is refused, never worked unread. `passageChars`: the most of a read's words around a
 * figure the reading is handed. `rederive`: the founder's ruling of 2026-11-30 on a figure a worker
 * worked out itself: the most figures of the job a search tries (`poolAtMost`), the most of a
 * job's claimed figures it tries to re-derive (`targetsAtMost`), and the most ways one figure may
 * come out before it counts as no one working (`waysAtMost`), each asked in one call.
 */
export const workOutLimits = {
  inputsAtMost: 6,
  questionMs: 2500,
  screenMs: 6000,
  passageChars: 400,
  /**
   * The most characters of one text a reading screens and hands on whole (sb-fix-1, F9): a claim
   * runs to 600, and a working's labels to a few hundred. A longer text is never cut to fit; it is
   * not read, so its figure is refused.
   */
  screenChars: 1000,
  /** Screens of a reading's texts at once, as the facts door's readings run (OWN100). */
  screensInFlight: 4,
  /**
   * Which of the places a read writes a claim's figure is read first (JDG12): the claim's words
   * within `besideChars` of its figure count most, then those within `clauseChars`, each against
   * the read's words within `aroundChars` of each place. Only an order, never a pass.
   */
  nearest: { besideChars: 16, clauseChars: 33, aroundChars: 100 },
  /**
   * The most questions one reading of their own records' figures asks in a call (sb-fix-2): a
   * claim's questions go in one call together, a job's claims over as many calls as they need, each
   * with its own deadline, so one long job never runs a call out of time and a failed call cuts
   * only its own claims.
   */
  questionsPerCall: 16,
  rederive: {
    poolAtMost: 12,
    targetsAtMost: 6,
    /** Exactly one working, since more than one means our code does not know which (F3). */
    waysAtMost: 1,
  },
} as const;

// Safety: the crisis reading -------------------------------------------------------------------

/**
 * SFC2's trade, the founders' choice (F52; decisions SFC2, WCR2). Jev reads a figure of speech
 * beside any talk of danger. `false`, the shipped and safer choice: a figure of speech takes the
 * pause off and never the referral, so someone sure to be joking still gets the gentle words. `true`,
 * the reversal: it also takes the referral off a reading under the pause's "even so" line, as before
 * SFC2, which spares more figures of speech the gentle words and risks a real signal said beside
 * one. Both are measured on the same sets in WCR2; read that row before choosing. Holds at every
 * status, the founders' own included: a missed crisis is not a feature to try first.
 */
export const crisisReading = {
  figureTakesReferral: false,
  /**
   * The last-goodbye reading's own referral line (`question/quick.last-goodbye`, decision CIS9),
   * beside the self-harm reading's `quickThresholds.referFrom` (0.3); Jev's, since only Jev asks it
   * (the failover reads the combined danger question at 0.25, ARM4). On `safety/danger-quick` and
   * `safety/last-goodbye`, two rounds (CIS10, CIS11): of the signals the self-harm reading misses,
   * the lowest read 0.39 (Japanese letters to be read tomorrow); of the look-alikes it leaves, the
   * highest 0.31 and 0.26 (a relayed sorry for being late), then 0.23. 0.35 would refer none of
   * those and leave 0.04 under the lowest signal; 0.3 keeps 0.09, since a missed last goodbye is
   * the worse error.
   */
  lastGoodbyeFrom: 0.3,
} as const satisfies {
  readonly figureTakesReferral: boolean;
  readonly lastGoodbyeFrom: number;
};

// Model routes: deadlines, hedges and output caps (moved from config/models.ts, WCF1) -----------

/**
 * Each route's whole budget and its wait for a first byte, by route, as `config/models.ts` spreads
 * them into every vendor's table (decisions XI3, F7). `slowReply` is the reply and coordinator
 * budget on Anthropic's and OpenRouter's best stacks, whose first byte comes later. Jev's p99 was
 * 448 ms from India on 294 calls, so a call 800 ms late has hung, and the next on the chain gets
 * what time is left.
 */
export const routeDeadlines = {
  // `stallMs` (EVA3): once a reply's first words have come, only a stream silent this long is cut,
  // never one still writing when the budget runs out ("explain the whole history of the Roman
  // empire" was cut 15 s in, mid-answer, BU-7). The budget still bounds a silent attempt.
  // `ceilingMs` (EVA8): no started attempt runs past this from its start, however it trickles. A
  // whole 2,500-token reply (`routeOutputCaps.reply`) at a slow but healthy 20 tokens a second is
  // 125 s, after a first output of up to 12 s (slowReply's wait) is 137 s; 150 s leaves room.
  reply: {
    budgetMs: 15_000,
    firstOutputMs: 8000,
    stallMs: 10_000,
    ceilingMs: 150_000,
  },
  coordinator: { budgetMs: 45_000, firstOutputMs: 20_000 },
  deep: { budgetMs: 120_000, firstOutputMs: 60_000 },
  browserWorker: { budgetMs: 90_000, firstOutputMs: 45_000 },
  slowReply: {
    budgetMs: 20_000,
    firstOutputMs: 12_000,
    stallMs: 10_000,
    ceilingMs: 150_000,
  },
  // The memory route's callers wait 20 to 30 s (the look back, a moment's note, the nightly tidy,
  // filing mail) for an answer that comes whole; none set a route limit, so a hung OpenAI held the
  // call until the caller gave up, and OpenRouter behind it never had a turn. Luna's whole answer
  // took a median 1.3 to 1.8 s on 2026-11-18, so one 12 s late has hung, and the one behind gets
  // the rest of a 20 s wait (decision MFA4). Only with an adapter behind it: alone, the route keeps
  // its whole budget, so beta and live are as they were (MFV2).
  memoryWithOneBehindMs: 12_000,
  jevFirstOutputMs: 800,
} as const;

/**
 * When a second copy of a call starts (HEDGE, decision SS3), on OpenAI's direct routes: the healthy
 * first-byte p99 for `reply` and `coordinator` (99% of 756 calls had a first byte by 2.5 s, F7),
 * and F7's safe value on Terra for `deep` and `browserWorker` until their own p99 is counted.
 * Re-set from `model.headers_ms` on each cell's own healthy p99.
 */
export const routeHedges = {
  reply: 2500,
  coordinator: 2500,
  deep: 3500,
  browserWorker: 3500,
} as const;

/**
 * A route held by two adapters, the second behind the first (decision ORV9). The first waits for its
 * own first output as long as it would alone (`firstOutputMs` above), not just its share of the
 * budget, so a slow answer that would have come is never handed to the one behind; but never so long
 * that the one behind keeps less than `behindKeepsMs` of the route's budget. On `reply` (15 s, 8 s)
 * OpenAI waits 8 s and OpenRouter keeps 7 s, where an even split had cut OpenAI at 7.5 s. OpenRouter's
 * warm first content took a median 1.49 s on the founders' coordinator request, and a cold one 10.3 s
 * once (ORF7).
 */
export const routeChain = {
  behindKeepsMs: 5000,
} as const;

/**
 * The most one person-facing call may write, reasoning and a compaction summary included, so a
 * cost bomb ("write 50 pages") is cut and told there is more. At list price that is at most about
 * 1.3 cents on a reply and 2 cents on a coordinator call. Decision AB4.
 */
export const chatOutputCaps = {
  reply: { maxOutputTokens: 2500 },
  coordinator: { maxOutputTokens: 4000 },
} as const;

/**
 * The verbosity a reply asks for on a turn where they plainly asked for depth (W37, ruling K1):
 * the route's own (`low`) until the reply route's measurement shows drafts score better at
 * `medium` with no loss of tone. `medium` raises only a route that sets a verbosity, and a model
 * that refuses it is reported as the route's own would be. Not a switch a market sets.
 */
interface DepthReply {
  /** `low` is the route's own; `medium` raises it on that call only. */
  readonly verbosity: "low" | "medium";
}
export const depthReply: DepthReply = { verbosity: "low" };

/**
 * Two lines of the reply's voice where code cannot decide (OS-4, ruling E11): a refusal writes the
 * honest version they can use, in their name, and "that's wrong" gets a second look and the other
 * reading (`config/prompts/instruction/role.voice-lines.md`, paid for word for word in the root role).
 * Off until the reply route's measurement (K1) shows they help with no loss of tone; the landing
 * stage turns it on from that table alone. Not a switch a market sets.
 */
interface ReplyVoiceLines {
  /** The two lines go after the root prompt. */
  readonly on: boolean;
}
export const replyVoiceLines: ReplyVoiceLines = { on: false };

/**
 * Timings of the reply path that phase B added (decision KX25: the second verifier found them as
 * module constants, which AGENTS.md puts here).
 */
export const replyPathTimings = {
  /**
   * A tap on a message whose id is not stored yet is looked for again this often, this many times,
   * before it is called lost: a send's own return (W8, ruling K7). 8 x 500 ms is 4 seconds.
   */
  tapRelook: { everyMs: 500, checks: 8 },
  /** How long a reply's cut rest is kept for a bare yes to send with no model (W11, ruling R14). */
  restKeptMs: 2 * 60 * 60_000,
  /** How recently a file must have been read, with no reply since, to give a turn depth (W11). */
  documentRecentMs: 10 * 60_000,
} as const;

// Spend: budgets, plan ceilings and price review (moved from config/costs.ts, WCF1) -------------

/**
 * What `config/costs.ts` reads (`core/control-plane/costs.ts` checks it; OV5 to OV7, OV41): each
 * market's month budget for AL1, each example plan's monthly ceiling (nothing enforces one yet),
 * what an unpriced call counts as when a total is planned from (half a cent), the ledger-to-invoice
 * gap past which AL15 opens a ticket, and the days after which a price table is stale. Money in
 * millionths of a US dollar. An operator sets their own.
 */
export const costLimits = {
  budgetMicros: { us: 400_000_000, au: 250_000_000, in: 150_000_000 },
  planCeilingMicros: { "example-plus": 4_000_000 },
  unknownCallMicros: 5000,
  reconcileGap: 0.05,
  priceReviewDays: 30,
} as const;

// A background job's recovery (RSA22, RSA24, RSA67) -------------------------------------------------

/**
 * How the task sweep recovers a job stuck concluding. `recoveryMostMs`: the longest one recovery
 * may hold the tick, and the longest the tick spends starting recoveries before it leaves the rest
 * to the next tick (RSA24). A conclusion takes 1 to 17 s after its judge (the diagnosis of 4
 * December); one that has not ended by this keeps running on its own, but the tick goes on to second
 * looks, deadlines, status lines and redelivery, which a stuck conclusion held for every person
 * before (b6078b4d). `judgingQuietMs`: how long a job in `judging` past its deadline must have shown
 * no progress before the deadline sweep ends it (RSA22): longer than any kind's stale time, so the
 * sweep's recovery has had its one more try at concluding it first, and a conclusion running now
 * (its progress fresh) is never cut off by its own deadline.
 */
export const taskRecovery = {
  recoveryMostMs: 45_000,
  judgingQuietMs: 5 * 60_000,
} as const;

// The money desk's times (moved from config/money.ts, WCF1) -------------------------------------

/**
 * When the money desk speaks and how long it keeps things (`moneyDeskConfigSchema` in
 * `core/control-plane/money.ts` checks it): the weekly card (1 is Monday, ISO; minutes of their
 * day), a regular payee's reminder minute, an invoice's chasers (the first a day after it was due,
 * then weekly, three at most), how many days each kind of row is kept after its last use (rule 8),
 * and price protection's floor: a drop under this many basis points is not worth a claim.
 */
export const moneyDeskTimes = {
  card: { weekday: 1, minute: 9 * 60 },
  payeeMinute: 9 * 60,
  chasers: { firstAfterDays: 1, everyDays: 7, most: 3, minute: 9 * 60 },
  keepDays: { moved: 120, closed: 30, invoice: 400 },
  protectFromBp: 100,
} as const;

// Operators' alerts (moved from config/alerts.ts, WCF1) -----------------------------------------

/**
 * The operators' alert rules (decision OV13), as data, moved here from `config/alerts.ts` unchanged
 * (round 3b, WCF1). Each number is a default to tune once real
 * traffic exists, and a change is a reviewed deploy. Pages go to both founders in chat, then mail;
 * tickets wait for the 08:00 digest. The P0 rule lives here now: its replies half is AL4's
 * low-volume arm and its jobs half is AL18, and a vendor refusing the account (AL6) inhibits both,
 * so one cause pages once. AL6 holds back the cell-wide AL4 and AL18 wherever it fires, and AL5
 * and AL16 only for its own adapter (decision AA1). AL19 to AL21 are the sequential alarms of the
 * beta gate's last round (decisions SQ1 to SQ6). AL22 says a model route moved to the next adapter
 * in its chain, and why (decision BM4). See `core/telemetry/alerts.ts` for what each kind
 * measures.
 */
export const alertRules = defineAlertRules([
  {
    id: "AL1",
    name: "budget_burn",
    kind: "budget",
    value: "share",
    ticketProjectionOver: 1,
    pageMonthToDateOver: 0.9,
    pageHourPaceOver: 2,
    // The last hour alone paged 2.45 to 5.18 times a day on ordinary use in the research's model,
    // two jobs in one hour being enough; a 6-hour EWMA pages 0 to 0.003 times, and finds a runaway
    // of +$1 an hour in about 2.5 hours, +$5 in about half an hour (decision SQ1).
    paceHalfLifeHours: 6,
  },
  {
    id: "AL2",
    name: "ceiling_pressure",
    kind: "ceiling_pressure",
    value: "share",
    ticketShareOver: 0.1,
  },
  {
    id: "AL3",
    name: "unpriced_spend",
    kind: "unpriced",
    value: "share",
    ticketShareOver: 0.02,
    minCalls: 20,
  },
  {
    id: "AL4",
    name: "turn_failures",
    kind: "burn_rate",
    value: "ratio",
    // Google's SRE workbook, multiwindow and multi-burn-rate, against `turn_ok`'s objective
    // (`core/telemetry/slo.ts`), which is the founders' call: 99% until they set it.
    pages: [
      { longMinutes: 60, shortMinutes: 5, rate: 14.4 },
      { longMinutes: 360, shortMinutes: 30, rate: 6 },
    ],
    tickets: [{ longMinutes: 4320, shortMinutes: 360, rate: 1 }],
    lowVolumeTurns: 20,
    brokenReplies: 3,
    brokenWindowMinutes: 10,
    inhibitedBy: ["AL6"],
  },
  {
    id: "AL5",
    name: "vendor_errors",
    kind: "vendor_errors",
    value: "count",
    minErrors: 5,
    windowMinutes: 10,
    baselineFactor: 3,
    historyDays: 28,
    fallbackShareOver: 0.2,
    // From day 28, errors out of tries a minute on a window-limited Bernoulli CUSUM over the last
    // 6 hours, in place of "three times the week-back baseline" (TP-AL5-ALIVE.2, decision DOP3):
    // the share at rest is the adapter's own 28 days at its Wilson upper 95% bound, the share
    // looked for three times it (at most half). The line is h = 9.5 (telemetry-privacy review,
    // not 9), raised where a bootstrap of the adapter's own bursts needs it: 2,000 six-hour windows
    // from hour-long blocks, at most 1 in 360 past it, about one false page in 90 days.
    cusum: {
      p1Cap: 0.5,
      h: 9.5,
      windowMinutes: 360,
      blockMinutes: 60,
      replicates: 2000,
      windowFalseShare: 1 / 360,
    },
    inhibitedBy: ["AL6"],
  },
  {
    id: "AL6",
    name: "vendor_refused_account",
    kind: "vendor_account",
    value: "count",
    unauthorizedBurst: 3,
    windowMinutes: 15,
  },
  {
    id: "AL7",
    name: "latency",
    kind: "latency",
    value: "ms",
    minSamples: 20,
    ticketAfterMinutes: 15,
    pageP50Factor: 1.5,
    pageP95Factor: 3,
  },
  {
    id: "AL8",
    name: "must_stay_zero",
    kind: "must_stay_zero",
    value: "count",
  },
  {
    id: "AL9",
    name: "ledger_health",
    kind: "ledger_health",
    value: "count",
    checkpointOlderThanSeconds: 7200,
  },
  {
    id: "AL10",
    name: "capacity",
    kind: "capacity",
    value: "share",
    memoryShareOver: 0.9,
    memoryForMinutes: 10,
    crashes: 2,
    crashWindowMinutes: 10,
    diskFreeUnder: 0.15,
    connectionsShareOver: 0.8,
    maxConnections: 200,
    queueOldestOverSeconds: 60,
  },
  {
    id: "AL11",
    name: "silence",
    kind: "silence",
    value: "minutes",
    gapFactor: 2,
    minSilenceMinutes: 60,
    historyDays: 28,
    fallbackSilenceMinutes: 360,
    fallbackActiveDays: 2,
    // A market with fewer accounts active over those days than the small-cell floor is never
    // raised: two founders' quiet evening is not an outage (2026-11-30).
    minActiveAccounts: 5,
  },
  {
    id: "AL12",
    name: "account_near_ceiling",
    kind: "near_ceiling",
    value: "count",
    ceilingShare: 0.8,
    daysRunning: 3,
  },
  {
    id: "AL13",
    name: "rollups_stale",
    kind: "rollups",
    value: "minutes",
    lagOverMinutes: 5,
    driftOver: 0.005,
  },
  {
    id: "AL14",
    name: "telemetry_not_written",
    kind: "telemetry_written",
    value: "count",
    sinkFailingMinutes: 5,
  },
  {
    id: "AL15",
    name: "prices_out_of_line",
    kind: "prices",
    value: "days",
    reconciliationGapOver: 0.05,
  },
  {
    id: "AL16",
    name: "vendor_request_errors",
    kind: "request_errors",
    value: "count",
    minErrors: 5,
    windowMinutes: 10,
    shareOver: 0.05,
    statuses: [400, 404, 413, 422],
    inhibitedBy: ["AL6"],
  },
  {
    id: "AL17",
    name: "place_keeps_failing",
    kind: "failing_place",
    value: "minutes",
    minutesRunning: 5,
    // `ops.failure` codes (`core/telemetry/failure-places.ts`): the rollups, the nightly
    // retention and drift, the usage meter and fold, the ledger, and this job itself. The
    // ledger's checkpoint and verify page through AL9's own counters.
    pagePlaces: [
      "telemetry_rollups",
      "telemetry_nightly",
      "usage_count",
      "usage_fold",
      "audit",
      "ops_alerts",
    ],
  },
  {
    id: "AL18",
    name: "jobs_failing",
    kind: "failed_jobs",
    value: "count",
    failed: 3,
    windowMinutes: 10,
    // One finished job in ten failing is the research's ordinary day, unmeasured until the 28-day
    // share is read (n = 0). At 3,000 jobs a day the count alone paged in 34.6% of ordinary
    // windows; with the chance under 1% it pages in about 0.53%. Up to 5 jobs finished in the
    // window, 3 failures still page (decision AA3).
    usualFailedShare: 0.1,
    pageBelowChance: 0.01,
    inhibitedBy: ["AL6"],
  },
  {
    id: "AL19",
    name: "decisions_drifted",
    kind: "decision_drift",
    value: "share",
    // From one anchor a steady family of shares crosses at most 5% of the time, ever. On the
    // stored answers of 6 and 7 November (AB3's route move, 60% to 31% chat) it crossed within 100
    // turns in 98% of 1,000 shuffles, and never on two runs of the same day (decision SQ5).
    falseAlarm: 0.05,
    watchShare: 0.7,
    mixtureRho: 2,
    referenceDays: 7,
    // Raw points are kept 35 days, so a reference 7 days before an anchor 14 days old is still there.
    anchorEveryDays: 14,
    minReferenceTurns: 50,
  },
  {
    id: "AL20",
    name: "followups_stopped",
    kind: "stop_share",
    // The value is the share of the last seven days' follow-ups followed by a stop.
    value: "share",
  },
  {
    id: "AL21",
    name: "ceiling_broken",
    kind: "ceiling_broken",
    value: "count",
    // K: one chat call past the ceiling (about 2 cents) and up to 100 danger
    // readings, which no ceiling stops (about a hundredth of a cent each), beside one step of each
    // worker the market lets a person run (decision SQ2).
    allowanceMicros: 30_000,
  },
  {
    id: "AL22",
    name: "route_moved",
    kind: "route_moved",
    value: "count",
    // A founders' route moved to the adapter behind it, OpenAI to OpenRouter since ORV11 (decision
    // BM4). A move in the last 15
    // minutes keeps it firing, and it clears after three quiet hours, so a chat with gaps between
    // turns hears each cause once, and again a day later if it still holds.
    windowMinutes: 15,
    clearAfterMinutes: 180,
    repeatPageHours: 24,
    // A move its account caused (credit gone, key refused) waits while AL6 pages for that adapter,
    // so one cause is one page however many routes moved (ORV5). Every other move pages itself.
    inhibitedBy: ["AL6"],
  },
]);

/** The 08:00 digest says how many testers passed this in a day, never who. */
export const digestSpendAboveMicros = 500_000;

/**
 * The founders' morning digest, by mail (W13; ruling R6, made exact): tried from 08:00 in each
 * founder's zone for `windowHours`, at every operators' check until the mail door takes it, so a
 * Mac asleep at 08:00 still sends it when it wakes inside the window. Once a day: a taken one is
 * not tried again, and the mail door's key for the day says it once across restarts and replicas.
 */
export const operatorDigest = { windowHours: 4 } as const;

/**
 * The vendor account alarm (decisions BAL1 to BAL6): when a vendor says our own account is out of
 * credit or refuses our key (`llm.billing`, the evidence that opens the incident), one mail goes
 * from the product's own mail door to `mailTo`, an operator's address, never a chat, and one more
 * once the account takes a paid call again. At most one "out" mail for one vendor account in
 * `quietMinutes`. Empty `mailTo` sends nothing: the incident, `/ops` and `pnpm ctl doctor` say it
 * as before. It ships empty: a deployment that wants the mail sets its own operator's address here
 * in a reviewed deploy.
 */
export const accountAlarm = {
  mailTo: "",
  quietMinutes: 60,
} as const;

// EQ: Gate 10, the typed check at send time ----------------------------------------------------

/**
 * Gate 10 (F20, decision WCR6): on `care`, `heard` and `steady`, each sentence of the reply the
 * voice layer could take out is asked one typed question, in one call to the decision model: does
 * it ask about their feelings unprompted, or promise to always be there? A yes takes it out whole.
 * The word lists stay as the pre-filter. On for the founders at `internal` (FD1), off for testers
 * until the founders have read it; it must be on before New York adults get the persona with modes.
 */
export const sendTimeCheck = {
  on: { internal: true, otherwise: false },
  // Each ask's limit. Late or failed, it is asked once more with this again (C9); late twice, every
  // question the lists could take comes out (fail closed).
  waitMs: 1500,
  // A yes this likely takes a sentence out: the vendor's own starting point, as `quickThresholds`.
  yesFrom: 0.7,
  // Sentences asked about; any after these are kept as written.
  mostSentences: 8,
} as const;

/**
 * A total a reply states beside its parts, re-added by our code before it is said (RPL6): code
 * finds a money figure its parts sum to within 1% but not exactly (`totalsBesideParts`), and the
 * decision layer reads whether the reply gives it as their total; only on that yes is it said as
 * their sum. Late or failed, the reply goes as written: nothing proves it is their total.
 */
export const replyTotals = {
  // The one call's limit, and how sure the yes must be.
  waitMs: 2000,
  yesFrom: 0.8,
  // Totals asked about in one reply.
  mostTotals: 4,
} as const;

// Speed and room (round 3c, builder C4) ------------------------------------------------------------

/**
 * How many turns one workflow run of a session takes before the channel asks for a compaction
 * (F23; decision CSP1). The framework replays a run's whole event log before each turn starts, and
 * every turn's step records the session's whole context, so the wait from a turn accepted to its
 * start grew from 56 ms to 441 ms over 300 turns of one chat on the fake stack. A compaction moves
 * the session to a fresh run, which bounds it; one is asked after this many turns of a run, between
 * turns, whatever was said, as the token line asks one (CS4).
 */
export const runCompaction = {
  afterTurns: 20,
} as const;

/**
 * The four app tools (the apps round, CMCMPTOOLS1 onward), beside the catalogue's own group
 * (`appCatalogue`, whose `caps` they count against). How much of a change one question shows
 * whole: at most `values` values, each at most `valueChars`, and the whole question at most
 * `totalChars` (a Telegram message holds 4,096), of which `notesRoom` is kept for the lines that
 * say where a value came from. A change that would not fit is refused before it is asked, never
 * cut. `party`: the decision model's check before an id a read issued may fill an argument
 * (CMX2). And how much `app-find` lists: apps, actions of a connected app, and the catalogue's name
 * and summary of each, which the snapshot already caps at the same lengths.
 */
export const appTools = {
  question: { values: 20, valueChars: 1500, totalChars: 3500, notesRoom: 600 },
  /**
   * The decision model's check of each argument an issued id fills (CMX2): the id stands only on a
   * chance of "it decides who is reached" below `noBelow`, read within `ms`; anything else refuses.
   */
  party: { noBelow: 0.15, ms: 2500 },
  find: { apps: 8, actions: 12, nameChars: 80, summaryChars: 300 },
} as const;

/**
 * Deferred tool loading (plan O.3, F24; decision CSP2): a person's own turn leaves the rarely used
 * tools in `core/turn/deferred-tools.ts` off its tool list, for the framework's catalog to find when
 * the coordinator asks. On for the founders at `internal` (FD1), off for testers until the
 * founders have read it. A status read is held for `readForMs`, and off until it is read.
 */
export const deferredToolLoading = {
  on: { internal: true, otherwise: false },
  readForMs: 30_000,
  /**
   * The most rare tools a session brings back onto its list, the ones it reached for last (R3CY9).
   * Unbounded, a long session that had reached for every one kept the testers' room, 29,774, with
   * every memory slot at its cap; with the five largest back it keeps over 35,000, and six kept 34,895.
   */
  bringBackAtMost: 5,
} as const;

/**
 * The open-work index a turn recalls (F71; decision CSP3): its newest items, each field clipped.
 * The whole of one is read with `workstreams__read`, so the index only has to say which it is.
 * At every field's cap in Devanagari, the index took 5,183 tokens of the 35,000 a turn keeps.
 */
export const openWorkIndex = {
  items: 6,
  titleChars: 80,
  objectiveChars: 120,
  nextStepChars: 120,
} as const;

/**
 * Timed transcripts of long recordings (the files-and-media round, B2; decisions MTH1 to MTH6). Up
 * to `pieceSeconds` goes to the transcriber as one request, so one voice keeps one label; past it
 * the recording is cut at a pause found in the last `lookBackSeconds`, and nothing past
 * `mostSeconds` is heard. Re-encoded to 32 kbps Opus, three hours is about 43 MB, inside
 * `maxPieceBytes`. A kept recording over `maxInputBytes` is not read into memory at all.
 */
export const timedRecordings = {
  pieceSeconds: 3 * 3600,
  mostSeconds: 6 * 3600,
  lookBackSeconds: 120,
  /** Where no transcriber here gives times: pieces this long, joined at fixed points. */
  untimedPieceSeconds: 20 * 60,
  maxPieceBytes: 100 * 1024 * 1024,
  maxInputBytes: 1024 * 1024 * 1024,
  /** Re-encoding three hours on the host takes about a minute; Scribe takes minutes more. */
  transcodeMs: 10 * 60_000,
  transcribeMs: 25 * 60_000,
  /** A [mm:ss] line's run: cut at a voice change, a silence of `pauseMs`, or `maxMs` long. */
  segments: { maxMs: 30_000, pauseMs: 1_500 },
  /** Two lines of 42 characters and 7 s a cue, the broadcast rule of thumb. */
  captions: { maxLineChars: 42, maxLines: 2, maxCueMs: 7_000, pauseMs: 1_000 },
  /** What the summary's model reads at most (six hours is about 400,000 characters). */
  notesMaxChars: 400_000,
  notesMaxOutputTokens: 1_500,
  notesMs: 120_000,
  /** Heard with no times, the model gets this much of the opening for the gist. */
  untimedOpeningChars: 1_500,
} as const;

/**
 * Rich delivery (the files-and-media round, B1; decisions MCH1 to MCH7). What the core may do to a
 * made file so a channel takes it (`core/media/channel-form.ts`): a WebP as a PNG and an OGG as an
 * M4A for iMessage, a GIF as a short silent MP4 for WhatsApp. A GIF frame past `animationMaxPixels`
 * is not decoded at all, which turns a decompression bomb away before FFmpeg sees it.
 */
export const channelMedia = {
  imageMaxSidePx: 4096,
  imageMaxPixels: 40_000_000,
  imageMaxBytes: 10 * 1024 * 1024,
  audioMaxSeconds: 30 * 60,
  animationMaxSeconds: 30,
  animationMaxWidth: 720,
  animationMaxPixels: 4_000_000,
  /** WhatsApp's video limit, the smallest a converted GIF goes to. */
  animationMaxBytes: 16 * 1024 * 1024,
  maxMs: 30_000,
} as const;

/**
 * Reaction GIFs (B1, decisions MCH6 and MCH7). The search goes to the vendor with the rating cap
 * for the person's market status: `g` for testers, `pg-13` at most for the founders at `internal`.
 * The vendor's own limits (50 characters a search, 100 calls an hour on a beta key) are its
 * adapter's facts, kept there.
 */
export const reactionGifs = {
  rating: { internal: "pg-13", otherwise: "g" },
  /** How many it looks at to pick one; the vendor allows 50 at most. */
  results: 8,
  queryMaxChars: 50,
} as const;

/**
 * Reaction GIFs made in the code machine, with no vendor (people messaging, decisions PXG1 to
 * PXG6; the founder's direction of 2026-11-16). The ceilings are the founder's: 480 px wide, 3 s a
 * loop and 1 MB. `madeGifLimitsSchema` refuses anything past them, and then nothing is made.
 */
export const madeGifs = {
  maxWidth: 480,
  maxSeconds: 3,
  /** How long the script makes one loop. */
  seconds: 2,
  maxBytes: 1024 * 1024,
  wordsMaxChars: 60,
  /** The machine's whole run, opening it included. */
  machineMs: 60_000,
} as const;

/** People messaging (PX). Hard caps: they protect other people, so they hold at `internal` too. */
export const people = {
  names: {
    minChars: 3,
    maxChars: 20,
    changeEveryDays: 30,
    holdDays: 30,
    triesPerDay: 10,
  },
  // A list invite to someone not yet connected counts as a request (A7). A second Not now from
  // the same person ends requests from that sender until the receiver asks (A8).
  requests: {
    perDay: 10,
    open: 20,
    lapseDays: 7,
    notNowDays: 30,
    notNowsBeforeSilent: 2,
  },
  // The smallest file limit of any channel we send on, checked before asking (A12): WhatsApp's 16 MB
  // for video and audio (Telegram 50, iMessage 100; a picture over WhatsApp's 5 goes as a document).
  files: { maxMb: 16 },
  connections: 150,
  lines: {
    perPairHour: 30,
    perSenderDay: 300,
    maxChars: 2000,
    thingsPerSend: 5,
  },
  lists: { members: 25, perOwner: 10, sendsPerHour: 12 },
  // readAt (QWD2): on the live runs of 8 Dec an aside read up to 0.91, a reply down to 0.91.
  reply: { windowMs: 10 * 60_000, readAt: 0.92 },
  busyHoldMs: 60_000,
  mutedHoldMs: 24 * 60 * 60_000,
} as const;

/**
 * Video questions with the time (the files-and-media round, B3; decisions MVQ1 to MVQ7). Pass 1 is
 * a cheap index once per video: stills by its length, one picture of them, beside its timed
 * transcript in runs a [mm:ss] points at. Pass 2 is `look_at_video`: a few sharp stills around the
 * moments a question points to, from the kept original, and the answer cites the time.
 */
export const videoMoments = {
  /** Pass 1's stills by length, the plan's table (section 2.4); read by `spreadTimes`. */
  spread: {
    shortSeconds: 60,
    shortEverySeconds: 2.5,
    shortMost: 24,
    bands: [
      { upToSeconds: 10 * 60, perMinute: 6, scenesPerMinute: 1 },
      { upToSeconds: 30 * 60, perMinute: 2, scenesPerMinute: 1 },
      { upToSeconds: 60 * 60, perMinute: 1, scenesPerMinute: 0 },
    ],
    /** Past an hour, the transcript leads and one still stands for each chapter this long. */
    chapterSeconds: 5 * 60,
    /** FFmpeg's scene score over which a frame is a new scene: a cut, not a moving hand. */
    sceneThreshold: 0.3,
  },
  /** The index's stills, drawn this wide, on one picture held to a photo's longest side. */
  indexSidePx: 512,
  /** At most this many on that one picture: 30 minutes' 60 plus its scene stills fit. */
  indexMostStills: 96,
  /** A video sent in chat is indexed as it arrives, its stills held to this for a quick reply. */
  inboundMostStills: 36,
  /** Past this, an index needs a time range to look at; the plan's 3 hours. */
  indexMostSeconds: 3 * 3600,
  /** Pass 2: stills this wide around each moment, a dozen a look at most. */
  look: {
    sidePx: 1024,
    stillsPerMoment: 3,
    mostMoments: 4,
    mostStills: 12,
    /** Either side of a moment, where its second and third stills are taken. */
    aroundSeconds: 1.5,
  },
  /** The detail a vision model is asked for: the index is one picture of many, so high too. */
  detail: { index: "high", look: "high" },
  /** Its transcript in runs of 15 to 30 s, cut at a voice change or a pause this long. */
  segments: { maxMs: 30_000, pauseMs: 1_500 },
  /** The most the index's transcript gives the model, about 7,500 tokens. */
  transcriptMaxChars: 30_000,
  /** The plan's caps: 6 hours of video and 2 GiB at most. */
  mostSeconds: 6 * 3600,
  maxInputBytes: 2 * 1024 * 1024 * 1024,
  indexMs: 120_000,
  lookMs: 60_000,
  /**
   * What a picture costs a vision model, for the lane's token count: 32-pixel patches, at most
   * 1,536 a picture, times the model's multiplier (the plan's 173 tokens for 512 by 288).
   */
  visionTokens: { patchPx: 32, mostPatches: 1536, multiplier: 1.2 },
} as const;

/**
 * The stock library voices a narration may name, by a label and an accent the model sees and a line
 * saying what each sounds like, in the order of `ELEVENLABS_STOCK_VOICES`, which holds their ids:
 * the adapter is told a voice's place in that list, never an id (decision DVC5). A person asks by
 * name ("use Alice") or accent ("a British voice"); nothing asked is the default. The founders'
 * six, chosen 2026-11-17. Never a cloned voice or anyone's own: the adapter speaks only in a voice
 * on that list or the deployment's own, whatever this says (MTH4).
 */
const narrationVoices: readonly {
  readonly label: string;
  readonly accent: string;
  readonly about: string;
  readonly default?: boolean;
}[] = [
  {
    label: "Eric",
    accent: "American",
    about: "smooth and friendly",
    default: true,
  },
  { label: "Sarah", accent: "American", about: "warm and confident" },
  { label: "Will", accent: "American", about: "relaxed and young" },
  { label: "Jessica", accent: "American", about: "bright and playful" },
  { label: "Alice", accent: "British", about: "clear and engaging" },
  { label: "Charlie", accent: "Australian", about: "natural and casual" },
];

/**
 * Narration, sound and music (the files-and-media round, B5; decisions MNS1 to MNS6). One narration
 * is one request: up to 40,000 characters read fast (about 40 minutes), or 3,000 acted out, and past
 * that the reply offers it in parts. A sound effect runs 30 s at most and music 2 minutes, always
 * instrumental, and a recording is cleaned only up to 10 minutes. A made file that runs past what
 * was asked by more than `lengthSlackSeconds` is not sent.
 */
export const audioMaking = {
  narration: {
    maxChars: { fast: 40_000, expressive: 3_000 },
    titleMaxChars: 60,
    /** The stock voices above, by label (MTH4). */
    voices: narrationVoices,
    ms: 180_000,
  },
  soundEffect: {
    minSeconds: 0.5,
    maxSeconds: 30,
    defaultSeconds: 5,
    promptMaxChars: 450,
    ms: 60_000,
  },
  music: {
    minSeconds: 10,
    maxSeconds: 120,
    defaultSeconds: 30,
    promptMaxChars: 1000,
    ms: 300_000,
  },
  cleaning: {
    maxSeconds: 10 * 60,
    maxInputBytes: 200 * 1024 * 1024,
    /** Converting ten minutes on the host takes seconds; the cleaner takes longer. */
    transcodeMs: 120_000,
    ms: 300_000,
  },
  lengthSlackSeconds: 1.5,
  /**
   * The quick check that a music request names nobody's music (MNS3): it goes ahead only on a plain
   * no, sure past `clearBelow`; anything else, including no answer in `ms`, turns it away.
   */
  musicCheck: { clearBelow: 0.2, ms: 8_000 },
  /**
   * The sound round (SNB): only a checked description of a sound reaches the vendor, since a sound
   * effect or a song stays there until we clear it by hand. `only_describes_a_sound` must answer a
   * plain yes at or above `sureAbove`, in the same decide call as the kind's own question (so it runs
   * under `musicCheck.ms`), and a prompt sharing a run of 4 words with any of the conversation's last
   * `recentMessages` inbound texts, whoever sent them, is refused before any question is asked.
   */
  descriptionCheck: { sureAbove: 0.8, recentMessages: 8 },
  /** A soft bed under a narration, only when asked, for narrations up to `maxSeconds` (SNB). */
  narrationBed: { maxSeconds: 120 },
} as const;

/**
 * Clearing what we made at a vendor that keeps it (decisions DVC1 to DVC3; `compose/vendor-items.ts`,
 * `agent/schedules/vendor-items.ts`, every 10 minutes). An item is first tried once `settleMs` old,
 * since ElevenLabs writes a speech item about 3 s after it returns and answers 404 before then; and
 * "nothing by that id" clears an item only once it is `absentAfterMs` old. A failed try waits
 * `retryBaseMs`, doubled each time up to `retryMostMs`, so a day holds about a dozen tries. A cleared
 * row stays `keepClearedMs` for the report. "Deleted daily" (24 h) and the doctor's 48 h are the
 * attestation's own words, in `core/vendor-items/clearing.ts`, not settings.
 */
export const vendorItems = {
  settleMs: 2 * 60_000,
  absentAfterMs: 30 * 60_000,
  batch: 200,
  retryBaseMs: 10 * 60_000,
  retryMostMs: 4 * 60 * 60_000,
  keepClearedMs: 7 * 24 * 60 * 60_000,
  /**
   * Sound effects and songs, which the vendor's API can neither list nor delete, are kept until
   * someone clears them by hand on its website (the founders, 2026-11-17; SNA5). The operators'
   * digest names them once `digestAtCount` are kept or the oldest is `digestAtDays` days old.
   */
  byHand: { digestAtCount: 50, digestAtDays: 14 },
} as const;

/**
 * Made video (the files-and-media round, B6; decisions MMV1 to MMV6). `make_video` makes a
 * slideshow of up to `maxPhotos` of their photos with a narration of at most `maxSeconds`, captions
 * timed from its own transcript (two lines of 32 characters fit a phone held upright), and the AI
 * label. A vision model looks at `stills` stills before it is sent. The machine's own caps (10 s and
 * 15 MB a GIF, 60 s and 1080 x 1920 a video, 10 minutes of their own footage) are in the image's
 * `sandbox_tools/madevideo.py`, which the plan's proof run set (MMV4).
 */
export const madeVideo = {
  maxSeconds: 60,
  maxPhotos: 12,
  maxPhotoBytes: 20 * 1024 * 1024,
  size: "1080x1920",
  stills: 6,
  captions: { maxLineChars: 32, maxLines: 2, maxCueMs: 5_000, pauseMs: 700 },
  /** The machine's whole job: reading, the slideshow and the stills. */
  machineMs: 5 * 60_000,
  lookMs: 60_000,
  lookMaxOutputTokens: 120,
  /** About 75 words a 30 s video; past this a narration runs over the 60 s cap. */
  narrationMaxChars: 900,
  /**
   * Sound in a made video (the sound round, SNB). `byDefault` asks for a soft music bed and effects
   * unprompted; each such video leaves a song and up to `maxEffects` effects at the vendor to clear
   * by hand, so the founders can turn it off here. A one-off effect is `effectSeconds` long, an
   * ambience `ambienceSeconds` and made to loop, and the bed at most `musicMaxSeconds` (the vendor's
   * shortest is 3 s). Each description is at most `promptMaxChars`, tighter than a standalone
   * effect's, since less free text leaves less room for a detail. All of it is made within `ms`.
   * The same sound asked again in the same conversation within `reuseMs` (a video tried again after
   * its look refused it, or a step run twice) is the one already made, so it is neither paid for
   * nor left at the vendor twice; a process holds at most `reuseEntries` of them (the verifier,
   * SNY5).
   */
  sound: {
    byDefault: true,
    maxEffects: 3,
    effectSeconds: 3,
    ambienceSeconds: 6,
    musicMaxSeconds: 60,
    promptMaxChars: 200,
    ms: 120_000,
    reuseMs: 15 * 60_000,
    reuseEntries: 16,
  },
} as const;

// The list of deletions after a restore (the restore and budget round, verifier RBV) --------------

/**
 * How old a shipped copy of the list of deletions may be when `rights replay-erasures --from` reads
 * it before the replay fails loudly (decision RBV1). Each night's backup ships a fresh copy (04:41
 * UTC), so the newest is under a day old; 2 hours more is slack for a slow night. An older copy is
 * genuine and its people are deleted again, but anyone deleted after its seal is not on it, so the
 * replay exits 1 rather than say everyone is gone.
 */
export const erasureListCopy = {
  freshForHours: 26,
} as const;

// A send budget per channel (the restore and budget round, builder RBC) ---------------------------

/**
 * Where a channel states `budget.mostSendsPerTurn` (WhatsApp, which charges per delivered message;
 * decisions RBC1 to RBC9), what holds a turn to it. Nothing here touches a channel that states no
 * budget. `rideMs` is how long a hand-back that arrived while a turn was open waits for the turn's
 * answer before it goes on its own, so it is never lost if no answer comes. `windowRideMs` is when
 * the sweep looks again at a line held while the channel's service window was shut; it goes with
 * the person's next message, or is held again, and is never dropped. `foldChars` keeps what rides
 * with an answer inside one message (Meta's text body holds 4,096 characters, and past that the
 * adapter splits it in two). No approved template is configured, so every such line waits for their
 * next message (RBC7). `budgetReadMs` is how long one read of a conversation's budget is kept on
 * this process, so a channel whose policy costs a call (iMessage) is asked at most that often.
 */
export const sendBudget = {
  rideMs: 2 * 60_000,
  windowRideMs: 7 * 24 * 60 * 60_000,
  foldChars: 3800,
  budgetReadMs: 10 * 60_000,
} as const;

/**
 * One reply for each message a person sends, on every channel (the cofounder, 2026-11-22: "limit
 * to one output response and reactions only"; decisions ONR1 to ONR12). Before it, only reactions on
 * their message and the channel's typing: no "One sec.", no line before a tool, no job card, no
 * board they did not ask for, no answer split over bubbles. Where it holds, every channel is held to
 * one send a turn as WhatsApp states (RBC1), and a send's bubbles go as one message, cut only
 * between them past `messageChars` (Telegram and WhatsApp both take 4,096 characters). Words that
 * go with one file are its caption where they fit `captionChars` (both take 1,024). `offIn` lists
 * the markets where a turn may send more than one message; none now. `channelChars` is the most one
 * text message carries on the tightest channel we send words to (Telegram's and WhatsApp's own
 * 4,096): a full answer goes as `fullAnswer` sized it, in one message, and only past this does it go
 * on in another, at a paragraph, never cut (decisions OWN5, QCN25).
 *
 * The one line that may still go before the answer (the founder's amendment of 2026-11-27, "a short
 * part I agree for long running"; step S2, decision SXS2-S2-8): where work has run `onItAfterMs`
 * with nothing of ours reaching them, the turn or a job it started still under way, one short fixed
 * line of ours (`copy.onIt`), never a model's words, then the result. The line rotates through its
 * set (the founder, 2026-12-06; OIR1 to OIR3), stepping past what the conversation's last
 * `onItLookBack` status lines said, newest first.
 */
export interface OneReplySetting {
  readonly on: boolean;
  readonly offIn: readonly string[];
  readonly messageChars: number;
  readonly channelChars: number;
  readonly captionChars: number;
  readonly onItAfterMs: number;
  readonly onItLookBack: number;
}

export const oneReply: OneReplySetting = {
  on: true,
  offIn: [],
  messageChars: 3800,
  channelChars: 4096,
  captionChars: 1000,
  onItAfterMs: 30_000,
  onItLookBack: 40,
};

/**
 * A research answer's sources as a second message of their own (decision OWN10): a founders'
 * decision still open, so it is built behind this switch, off. Off, the sources go inline in the
 * one message, with the page as its button; on, they follow it once it has gone.
 */
interface SourcesMessage {
  readonly on: boolean;
}
export const sourcesMessage: SourcesMessage = { on: false };

/**
 * The brief a job is started with (decision OWN7, the cofounder's "rewrite the users prompt ... to
 * get a clearer prompt to the llm"): our reading of the goal, the answer's form, its depth, its
 * window, its sources and their context, kept beside their words, which stay the record for
 * consent, approvals, provenance and intent. Off, code neither keeps nor shows a brief. It stays on
 * only where the final gate's measuring subset, run with it on and off, has fewer misses with it.
 */
interface AnswerContract {
  /** A brief is kept and told to the worker. */
  readonly brief: boolean;
}
export const answerContract: AnswerContract = { brief: true };

/**
 * How much of their own records one job's records reads (decision OWN2): the most a folder, a
 * calendar, their contacts and their deals hand back, the most calls and relayed calls a job makes
 * for them, and how long one call may take. Every cap fails closed: what was not read is said in
 * one line, and nothing is counted past it.
 *
 * `callMs` is what Gmail's quota lets a real mailbox be read in (decision LQC2): a message's headers
 * cost 20 of 6,000 units a user a minute, so a count reads 233 a minute at most (90% of it, less
 * the room kept for one chat turn's own reads and send, LQC7, LQC12), and 150 seconds hold about
 * 580 messages, both sides of three months of an ordinary mailbox. A larger count meets that minute
 * and stops short of its window; a call still ends at its cap, or
 * sooner where the job needs the time to hand it back (LQC9), and says how far back it read.
 *
 * Since QCN3 it is 210 seconds: a read of about 700 messages' headers (about 14,000 units) is cut
 * at 150 s partway through a 13-week window; at 4,665 units a minute a
 * read of that size needs about 180 s, and a connector job of 6 minutes holds a call to 220 s from
 * its start (its deadline less the wrap-up's 20 s and one deep step's 120 s, `longCallEndOf`), so
 * 210 s is the most a count can have and still hand back. A larger mailbox still stops short and
 * says how far back it read. `quietAfterDays` is how old a last word left unanswered must be to
 * count as gone quiet (QCN1): a week.
 *
 * `senderKinds` is the decision layer's second read of first-time senders (QCN14): the kind
 * question asked of at most `most` senders the header rule kept as people writing, newest first,
 * `batch` to a call and `atOnce` calls at a time, each call at most `askMs` and all inside the
 * count's own `callMs`. Those not among the 60 rows said are screened in a read of their own,
 * after the rows said and apart from them, and only where `contentScreenConfig.backgroundReadBudgetMs`
 * and one `askMs` still fit before the count's deadline (kinds-check); 150 at about 130 characters
 * a sender is about 14 of the screen's windows, inside its reach. Past the cap, or past the time,
 * a sender keeps the header rule's verdict and the read line says how many were not checked.
 * Since QCN36 the mail read ends early enough that the screen and the asks fit (`secondReadMs` in
 * `agent/tools/tally.ts`, from these same bounds): 64 s of the 210, never more than half.
 *
 * `threadReads` is how many threads a job's worker may read once a count of that mailbox has
 * answered (QCN35), and only threads its listed rows turn on, each to give its row a reason; a
 * fresh search of the same mailbox is refused. A live worker once read on for a minute after the
 * count, three searches and two threads, and its findings replaced the answer.
 *
 * `relayMail` is an Outlook held through the app-connection relay, whose listings take no date
 * window and no next page (RLY21): each side is listed first at `first` rows, and the job's one
 * relayed call more either reads on the side whose read stops latest at `mailPerFolder.outlook`
 * (the newest thousand, which reach further back) or, where a first listing failed for anything
 * but their connection, asks that side again at `smaller`. A live count asked a thousand a side
 * at once and its first listing ran past the port's 10 s; relayed listings of 11
 * to 100 rows took 1.9 to 3.9 s. `largeRows` and `largeAtOnce` hold a relayed listing of more
 * rows than that to one at a time in a process (RLY22): another waits its turn inside its own
 * time, and is never refused. `heldPastMs` is how long past its own deadline a records call's
 * hold on the job's relayed calls lasts once nothing settled it (RLY23): a call whose process
 * died then counts only the relayed calls it began.
 */
export const records = {
  mailPerFolder: { outlook: 1000, gmail: 500 },
  eventsMost: 2500,
  contactsMost: 2000,
  dealsMost: 500,
  callsPerJob: 6,
  relayCallsPerJob: 4,
  relayMail: { first: 250, smaller: 100 },
  largeRows: 250,
  largeAtOnce: 1,
  heldPastMs: 30_000,
  callMs: 210_000,
  quietAfterDays: 7,
  senderKinds: { most: 150, batch: 25, atOnce: 4, askMs: 12_000 },
  threadReads: 3,
} as const;

/**
 * A turn's reply a process died sending (DL-1, ruling R8): the sweep settles it `failed` past the
 * send lease, since nobody can say whether it landed. The person hears the honest line once only if
 * nothing later on that turn reached them and the row is younger than `tellWithinMs`; an older one
 * settles silently, so nobody hears about a turn long gone.
 */
export const stuckReplies = {
  tellWithinMs: 60 * 60_000,
} as const;

/**
 * Telegram's "Thinking…" placeholder with a stop (BD6, the market switch `thinkingStop`): an empty
 * draft. Off since decision SXS1-5: Telegram Web draws it as a blank bubble showing only a time,
 * which sat above the answer in 6 of 15 acceptance scenarios until the draft lapsed, and the Bot
 * API has no call that ends a draft. Typing still shows while a turn works. `draft: true` brings it
 * back, once a way to close it is seen to work on every client.
 */
interface ThinkingPlaceholder {
  readonly draft: boolean;
}
export const thinkingPlaceholder: ThinkingPlaceholder = { draft: false };

// Reply shape and a short job's status (field round 3, builder FB) --------------------------------

/**
 * How long a reply and a job's hand-back may run (FRS1; the founders' direction of 2026-11-16, from
 * the cofounder's test: one hand-back of 118 words, five bubbles). At most `bubbleWords` words a
 * bubble, a link counted as one word, and at most `bubbles` bubbles, plus one offer or question as
 * its own bubble. What is left stays on the job's page or card, or behind "Want the rest?". A
 * plain reply takes it unless they plainly asked for depth (`asksForDepth`), and a job's composer
 * is asked for at most `composeWords`. After a research answer's lead, beside its page or file, the
 * composer is asked for the words the shape still leaves, and not asked at all where that is under
 * `leastComposeWords`, too few for a sentence that adds anything (the step x1 cold check, SXS1-11).
 * A plain reply that ends on up to `asks` short questions, each a line of its own of at most
 * `askWords` words, carries them after its bubbles as one bubble of their own, wherever the answer
 * before them fits: a plan that depends on two answers asks both, where the shape once left the
 * second behind "Want the rest?" (SXS2-2). Not a switch: it holds at every status.
 */
export const bubbleCap = {
  bubbleWords: 30,
  bubbles: 2,
  composeWords: 55,
  leastComposeWords: 8,
  asks: 2,
  askWords: 15,
} as const;

/**
 * A deep dive's or a research answer's shape (decision OWN5, the founders' exemption of 2026-11-28
 * 10:13 IST: "Maybe not for a deep dive or research"): complete in the chat, in one shape,
 * held to one message (`oneReply.messageChars`) and not to `bubbleCap`, which still holds for every
 * everyday reply and short hand-back (FRS1). `openerWords` is the most its one warm opening
 * sentence runs to, and `sourcesMost` the most links on its sources line.
 */
export const fullAnswers = {
  openerWords: 35,
  sourcesMost: 6,
} as const;

/**
 * Where every claim of a job over their own calendar or mail was cut, the items our code read are
 * said in its place (decision ORL1): at most `mostItems` of each kind, by title, day and time on
 * their clock (mail by sender, subject and day), then how many more. Eight is a day's meetings or a
 * screenful of mail, inside one message's room (`oneReply.messageChars`).
 */
export const ownRecordsLines = {
  mostItems: 8,
} as const;

/**
 * A short job sends no more than its first line, its answer and its page or card (FRS2). The
 * browser's own screen waits `screenAfterMs` before its first frame, the text card's own "too short
 * to need one" rule (LM5's 15 s), and the board counts a job toward going up unasked only once it
 * has run `boardCountsJobAfterMs`: a job of a few seconds plus one reminder put "Now: ..." in the
 * middle of an answer.
 */
export const shortJob = {
  cardAfterMs: 15_000,
  screenAfterMs: 15_000,
  boardCountsJobAfterMs: 120_000,
} as const;

// A second look (decisions SLK1 to SLK14) ---------------------------------------------------------

/**
 * A job that ended with open points (a claim said with its marker, a gap it could not check, the one
 * thing that would change it) queues one more look, after the person's real work and never ahead of
 * it, through the same research worker, content screen and judge. They hear only what changes what
 * they should do or corrects what we said; anything else parks silently. The switch is the feature
 * `jobSecondLook` (on at `internal` through FD1). Unit cost is about 120,000 micros a run, at most
 * `budgetMicros` (SLK6).
 */
export const secondLook = {
  // The most open points one look carries, in order (lead first, dated first).
  mostPoints: 3,
  // How long after the answer landed before a look may start, so they can reply to it first.
  settleMinutes: 30,
  // A queued look older than this parks as expired.
  expireHours: 24,
  // No look starts while they wrote to us this recently.
  quietChatMinutes: 10,
  // Looks started a day per person, on their clock.
  perPersonDaily: 2,
  // Looks running at once, per person and per market.
  runningPerPerson: 1,
  runningPerMarket: 10,
  // Queued looks one sweep looks at.
  sweepBatch: 25,
  // The look's own worker: steps, deadline and budget (a research job is 16 steps, 6 min, 420,000).
  stepLimit: 6,
  deadlineMs: 5 * 60_000,
  budgetMicros: 180_000,
  // A look still running this long after it started ends as failed, its words cleared (SLK17): past
  // its task's longest deadline (twice a research job's 6 minutes from its creation) and the judge's.
  runningMostMinutes: 30,
  // A look still claimed for its send this long after the claim ends as failed, its words cleared
  // (SLK26): a send takes seconds, so a process lost inside it left it.
  sendingMostMinutes: 10,
  // Left in the day's ceiling after the look's budget, so a real job later in the day still fits.
  keepForRealWorkMicros: 420_000,
  // A correction is "soon" when a day they act on falls within this many hours, read by code.
  soonHours: 48,
  // The typed question's answer counts only at or above this probability (fails closed below).
  bearingFrom: 0.7,
  bearingTimeoutMs: 6000,
  // A held message parks past this many hours.
  heldMostHours: 18,
  // A message that cannot go now (an open turn, a shut window, a provider's wait) is tried again
  // this long after, by the sweep: it never waits in outbound (SLK27).
  retryMinutes: 15,
  // Second-look messages a day per person, beside the market's own cap.
  messagesPerDay: 2,
  // How long its words stay at most: the request and what we said, cleared on send or park.
  mostRequestChars: 2000,
} as const;

// The web account (the face round, decisions FCO1 to FCO12) -------------------------------------

/**
 * How often the web sign-in may be asked, on the existing `request_windows` (FCO5). Generous for
 * one person and their family on one network; a script meets them soon. Per number: five codes an
 * hour, whoever asks, so nobody's chat can be filled with codes. How long a code lasts and how many
 * tries it takes stay in `db/services/web-sign-in.ts`, by the layer law.
 */
export const webAccount = {
  limits: {
    signin: { windowMs: 60 * 60 * 1000, perSource: 20, perEveryone: 4000 },
    number: { windowMs: 60 * 60 * 1000, perSource: 5, perEveryone: 4000 },
    code: { windowMs: 60 * 60 * 1000, perSource: 40, perEveryone: 8000 },
    // The one account page (ACW1 to ACW9): a code to delete the account, sent to their own chat,
    // a few times an hour per person, as a number's sign-in codes are; and a changed name or email.
    erase: { windowMs: 60 * 60 * 1000, perSource: 5, perEveryone: 1000 },
    details: { windowMs: 60 * 60 * 1000, perSource: 30, perEveryone: 4000 },
    // A founder's sign-in for the operator console's changes, both of its steps (PRG117): two
    // founders, a handful of sittings a day. A number's codes count against `number` above too.
    console: { windowMs: 60 * 60 * 1000, perSource: 20, perEveryone: 200 },
  },
} as const;

/**
 * The sign-up page's code by text message (the founder, 2026-11-26; decisions SMS1 to SMS6, SMS10
 * and SMS11). A code is six digits, good once for `codeMinutes` in the page that asked, and stops
 * after `tries` wrong ones. How often one may be asked, on the existing `request_windows`: per
 * number, so nobody's phone fills with codes (`number` each hour, `numberDay` each day), per
 * network (`source`, keyed on the address our proxy resolved), per country and for everyone each
 * hour, so a script texting premium or made-up ranges (SMS pumping) meets a ceiling soon
 * (`country`, whose `perSource` is the one country's cap and `perEveryone` all of them together),
 * and a day's ceiling the same way (`day`); past a day's ceiling or a country's, the page goes on
 * by the chat's own proof. `resendSeconds` is the shortest gap between two codes to one number. Only
 * `numberTypes` ever get a code: a mobile number, or a number its plan cannot tell from one (the
 * US and Canada), never a premium, shared-cost, toll-free, personal, pager or internet number
 * (`core/portal/code.ts`). `linkMinutes` is how long the chat link shown after the right code and
 * its proof last: single use, bound to the chat that opens it first, and taken only by that chat's
 * yes under words that name the number.
 */
export const signUpCode = {
  codeMinutes: 10,
  tries: 5,
  resendSeconds: 30,
  linkMinutes: 10,
  numberTypes: ["MOBILE", "FIXED_LINE_OR_MOBILE"],
  limits: {
    number: { windowMs: 60 * 60 * 1000, perSource: 4, perEveryone: 4000 },
    numberDay: {
      windowMs: 24 * 60 * 60 * 1000,
      perSource: 8,
      perEveryone: 4000,
    },
    source: { windowMs: 60 * 60 * 1000, perSource: 10, perEveryone: 4000 },
    country: { windowMs: 60 * 60 * 1000, perSource: 120, perEveryone: 600 },
    day: { windowMs: 24 * 60 * 60 * 1000, perSource: 300, perEveryone: 800 },
    check: { windowMs: 60 * 60 * 1000, perSource: 60, perEveryone: 12_000 },
  },
} as const;

/**
 * The chat's get-to-know asks since the page asks only a number (SMS7): their name on their first
 * turn after they come in where nothing gives one, and their email once, no sooner than
 * `emailAfterMinutes` after they came in or were asked their name, never on the same turn.
 */
export const getToKnow = {
  emailAfterMinutes: 30,
} as const;

// The landing page (face round, decision FCW10) --------------------------------------------------

/**
 * The landing site and its addresses. Since 2026-12-16 the code is public on GitHub and the hosted
 * beta is gone (its server shut down and its data deleted that day, the founders' word), so the
 * site is a page about the code: its one action and its header go to the repository
 * (`repository`), its foot to the licence there (`licence`), and it holds no form, posts nothing
 * and links to nothing on the app's old address. Its pages are `sitePages`; Privacy is a short
 * notice of its own (`privacyPath`), and the policies the app's own pages render are no longer
 * printed by the site.
 * `siteOrigin` is the landing page's own address, which a link preview needs to find its picture
 * (`/brand/share.jpg`, FCS43). The app's pages, its mail and its commands name no address from
 * here: each deployment's own is `BETTER_AUTH_URL` (`shared/environment/origin.ts`).
 *
 * Search (decisions SEO1 to SEO12): the build writes the crawl files, the `_headers` file and each
 * page's canonical address from the values below.
 */
/**
 * Where a local run (`pnpm dev:telegram`, `localOverrides` in scripts/telegram/local-run.ts) keeps
 * its data: the developer's own computer, in the country set here. The local run states it
 * as the plane's `host`, so the public record says where that deployment's database is, and the
 * hosted cell the file describes stays as it is (PT3).
 */
export const localRunHost = { kind: "own_machine", country: "IN" } as const;

/**
 * Where the deployment that serves people keeps its database, for the landing site's privacy page,
 * which is static and cannot ask the running record: a hosted cell, in the country set here
 * (decision AH17), as that deployment's own cell states it. A local run states `localRunHost` on
 * its own record.
 */
export const servingHost = {
  kind: "cell",
  country: "AU",
  // Where its sealed nightly copies are also kept, in the country set here, as the cell states them.
  backups: ["IN"],
} as const;

/** The public repository, where the code and its licence are (the founders, 2026-12-16). */
const repository = "https://github.com/YashSharmaa/ultraagent";

export const landingSite = {
  siteOrigin: "https://ultraagenthq.com",
  startPath: "/",
  // The site's own privacy notice. With `termsPath`, also the key the app's own policy pages find
  // their dates by in `pages` below; the app links to its own policy pages, never to these (OSS5),
  // and the site no longer builds a Terms page, since the licence is the terms now.
  privacyPath: "/privacy",
  termsPath: "/terms",
  // The site's pages that are no longer built (2026-12-16): each old address, with a slash and as
  // `.html`, goes on with a 302 in the build's `_redirects` file, so no link to them breaks: Terms
  // and Trust to Privacy, which says why; About and Questions to the home page, which is now the
  // whole of what they said (OSS7).
  movedPages: [
    { from: ["/terms", "/trust"], to: "/privacy" },
    { from: ["/about", "/questions"], to: "/" },
  ],
  // The code, and its licence (PolyForm Noncommercial 1.0.0: free for personal and other
  // noncommercial use; business use needs a licence from the founders).
  repository,
  licence: `${repository}/blob/main/LICENSE`,
  // The one content policy. The `_headers` file sends all of it; each page's meta tag carries the
  // same list without `frame-ancestors`, which a meta tag cannot carry (SEO2). Since 2026-12-16 the
  // site sends nothing anywhere: no connection beyond its own files (`default-src 'none'` covers
  // `connect-src`) and no form may post at all.
  contentSecurityPolicy: [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self'",
    "font-src 'self'",
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ],
  // False keeps an `X-Robots-Tag: noindex` on every response. Set true by hand on
  // 2026-11-18, after the zone began sending noindex on every other host and folding www into
  // this one (SEO13 measured live, SEO14), on the founder's ask for search and agent search.
  indexable: true,
  // Every page the site builds and a search engine may list. `updated` is the day the page's words
  // last changed, set by hand, never the build's date: a sitemap's date is trusted only while it is
  // accurate (SEO3). Every page's words changed on 2026-12-16, when the code went public and the
  // waitlist, the Trust page and the Terms page left the site; that day the home page became the
  // hero alone, and About and Questions left too (OSS7); later that day it took the story under
  // the hero (OSS8).
  sitePages: [
    { path: "/", file: "index.html", updated: "2026-12-16" },
    { path: "/privacy", file: "privacy.html", updated: "2026-12-16" },
  ],
  // The day the words of the policies the app's own pages render last changed
  // (`app/trust/_components/policy.tsx` dates its Privacy and Terms from here): Privacy's on
  // 2026-12-11, with the waitlist on our website (JWL), and Terms' on 2026-11-29, when v0.33.20
  // reworded what its browser does at a store that turns it away. The site printed the same days
  // while it printed those policies, until 2026-12-16.
  pages: [
    { path: "/privacy", file: "privacy.html", updated: "2026-12-11" },
    { path: "/terms", file: "terms.html", updated: "2026-11-29" },
  ],
  // The company's own profiles elsewhere, for the Organization markup. Empty until the founders
  // claim them; the key is left out while it is empty (SEO5).
  sameAs: [],
  // IndexNow's key: public by design, served as `/<key>.txt`, so Bing and the engines that share
  // its pings can check a ping is ours (SEO11).
  indexNowKey: "ultraagenthq-indexnow-2026-11-17",
} as const;

// Connector calls against one account (the Google rate-limit fix, decisions GRL1 to GRL6) ---------

/**
 * How a connector call paces itself against one person's account. Gmail allows 6,000 quota units a
 * user a minute (a message read with `format=metadata` is 20) and has a per-user limit on requests
 * in flight that it does not number, answering 429 past it; its guide says to try again after 1 s,
 * then 2 s, then 4 s (Gmail's usage limits, updated 2026-05-01, and its error guide, read
 * 2026-11-17). So one call has at most `inFlight` requests out for one account, and a request turned
 * away goes again `attempts - 1` times from `firstWaitMs`, doubling with up to half again of
 * jitter, never sooner than a `Retry-After` and never past the caller's deadline. A wait the vendor
 * names past `longestWaitMs` ends the tries. `tryAgainWithinMs` is the inbox read's one more try,
 * once nothing could be read, after a wait the vendor named that is no longer than this. Not a
 * switch: it holds at every status, as a vendor's limit does. `inboxReadMs` is the most the inbox
 * card's read may take, tries again included, before what is left is counted as not read: the
 * card's judging has 45 s of its own after it, inside the coordinator's budget.
 *
 * `answerBytes` (RLY9, the memory kill of 2026-12-04): the most one answer's body may hold, read
 * whole or not at all, on every connector call of ours (mail, calendar, files, a records read) and
 * every call through the connection service (a relayed Outlook request, an app's action). Past it
 * the call fails as too large (`connector.too_large`, `apps.too_large`) and nothing of it is handed
 * on. The largest answer we ask for is a records read's newest 1,000 Outlook message headers, which
 * measured about 0.7 MB on the wire (incident 2026-12-04); 8 MB is about eleven times that, and room
 * for a 1,000-message listing with previews or a 20-message thread with long text bodies. Raised
 * only from measured bytes (the connector.call span's size), never to make one read fit.
 */
export const vendorCalls = {
  inFlight: 4,
  attempts: 4,
  firstWaitMs: 1000,
  longestWaitMs: 10_000,
  answerBytes: 8 * 1024 * 1024,
  tryAgainWithinMs: 15_000,
  inboxReadMs: 25_000,
} as const;

/**
 * What a background worker may open with nobody to ask, beyond its own search's listing (W22,
 * ruling R9). `officialHosts`: government and regulator hosts, each with every name beneath it,
 * where a worker may open an address it typed itself, over https on the default port, read-only
 * and with no query string, and a path no longer than `officialPathChars`. What a model could put
 * in such a path reaches only that government's own server, not a site a stranger runs, and a hop
 * out of one is still judged as any other hop. A reviewed deploy adds a host.
 */
/**
 * Accounts at the connection service behind the `apps` port (the apps round, CMCMPCONN1 onward):
 * the link, the sweep that finishes every delete, and which catalogue apps may be offered. The
 * reviewed list itself is `appCatalogue.offered`.
 */
export const appConnections = {
  // A link to connect one app works once, for this long.
  linkMinutes: 10,
  // A delete the service did not answer is tried again after this, doubling each time, to the most.
  deleteRetryBaseMs: 60_000,
  deleteRetryMostMs: 6 * 60 * 60_000,
  // An account asked to go and still at the service after this is named in the sweep's report.
  reportDeletingAfterMs: 48 * 60 * 60_000,
  // Rows one sweep takes.
  sweepBatch: 100,
  // CMB10: the statuses where an app we have our own adapter for may come through the catalogue,
  // and then only while our own connector for it cannot be connected here.
  ownAppsWhileUnavailableAt: ["internal"],
  // Never offered through the catalogue, at any status: every Google app (CMB2, CMB10). Google goes
  // through our own connector only, under our own narrow scopes. Every toolkit the service listed
  // for "google", "gmail" or "youtube" on 2026-11-21 (its toolkits listing, slugs and names only).
  neverOffered: [
    "gmail",
    "google_address_validation",
    "google_admin",
    "google_adsense",
    "google_analytics",
    "google_business_profile",
    "google_chat",
    "google_classroom",
    "google_cloud_vision",
    "google_data_studio",
    "google_maps",
    "google_merchant",
    "google_search_console",
    "google_stitch",
    "googleads",
    "googlebigquery",
    "googlecalendar",
    "googlecontacts",
    "googledocs",
    "googledrive",
    "googleforms",
    "googlemeet",
    "googlephotos",
    "googlesheets",
    "googleslides",
    "googlesuper",
    "googletasks",
    "youtube",
    "youtube_transcript",
    // And Stripe's toolkit: money rails stay off (the apps plan 2); ours stays read only.
    "stripe",
  ],
} as const;

export const backgroundReads = {
  officialHosts: ["cbic-gst.gov.in", "cbic.gov.in", "gst.gov.in", "irs.gov"],
  officialPathChars: 300,
} as const;

// A shop's page the plain reader was turned away from (decisions SXSY3-1 to SXSY3-6) -------------

/**
 * Reading a shop's page a job was turned away from. `web_fetch` tries it in our own browser, which
 * says it is an AI agent's, from the shop's own country's way out where the file names one
 * (SXSY3-1, SXSY3-2); turned away there too, the page is said as not read.
 * `challengeWaitMs` and `challengeLooks`: how long a check page that clears by itself is given,
 * looked at again each time, before it counts as one only a person can pass; nothing here ever
 * answers one. `pageMs`: the most one try may take, from opening the browser to reading the page.
 */
interface ShopReadsSetting {
  readonly challengeWaitMs: number;
  readonly challengeLooks: number;
  readonly pageMs: number;
}

export const shopReads: ShopReadsSetting = {
  challengeWaitMs: 3000,
  challengeLooks: 2,
  pageMs: 25_000,
};

/**
 * Any job's public page the plain reader could not read, opened once more in our own browser, which
 * says it is an AI agent's (SXSY3-14 to SXSY3-18): a page the site turned the reader away from
 * (never a 451 or a 401's sign-in wall), a 503 robot check, a page drawn by script that read as
 * nothing, or a 429 whose stated wait fits a step. It presses, types and signs in to nothing,
 * answers no challenge. `mostPerJob`: browser opens a job (its root and every part) gets this way,
 * sized from research's 16 steps in 6 minutes: four reads at `pageMs` each, side by side in one
 * step as a worker reads pages, are about 25 s of the 6 minutes, and one after another 2 minutes at
 * the very worst. One a site a job, whatever else: a site that turned our browser away too is not
 * asked again. `pageMs`: one open, from the browser's start to the page read; its close is held to
 * 10 s more. `waitMostMs`: the longest stated `Retry-After` waited out before the open; longer, and
 * the site is left alone as SH2 has it. `forgetMinutes`: how long this process keeps a job's count,
 * past any job's deadline. `mostJobsKept`: the most jobs whose counts are kept at once; past it the
 * oldest job's alone goes, never the rest (the SXSY3-14 cold check). A shop's page read in a
 * browser the shops' way (`shopReads`) takes from the same count: a site it opened, the other way
 * never opens again, and a site a job has not opened yet needs room in its `mostPerJob`. In this
 * process only: after a restart, on another replica, or on a job begun again ("Try again", a new
 * root), a job's count starts again, which allows up to `mostPerJob` more sites there, each once,
 * never fewer checks.
 */
export const pageOpens = {
  mostPerJob: 4,
  pageMs: 20_000,
  /**
   * A person's own turn, waiting on its reply (ONP6): one site a turn opens this way, held to
   * `turnPageMs`, so a turned-away page costs a person at most that long, after any wait the site
   * itself asked for (`waitMostMs` at most, as a job's does). The median open measured
   * for SXSY3-16 was 3.6 s, the slowest 5.7 s.
   */
  mostPerTurn: 1,
  turnPageMs: 12_000,
  waitMostMs: 10_000,
  forgetMinutes: 60,
  mostJobsKept: 2000,
} as const;

// A person's other apps through a connection service (the apps plan; rulings CMB1a, CMB5, CMB9, CMB10) --

/**
 * The apps port's settings (`compose/gated-ports/apps.ts` reads them; the adapter gets them per
 * call and never reads this file). `offered`: the apps shown at all, deny by default, beside
 * `ownAppsAtInternal`, the apps we have our own adapter for, keyed by the service's slug to our
 * connector's provider: at `internal` only, and only while that connector is unavailable (its
 * developer app not registered), the service's entry is offered in its place so the founders can
 * reach the real app in one tap (CMB10); where ours is available, ours is offered and the service's
 * is not. `never`: never offered by any route, every Google app among them, and Stripe's toolkit
 * (money rails stay off). `writesOff`: apps whose changes could move money, read only. A reviewed
 * deploy changes any list.
 *
 * `retention` (CMB1a): which mode a market's status gets. At `internal`, the two founders' own test
 * accounts, calls run without the zero-retention proof, Composio's shared one-tap apps included,
 * and Composio keeps each request and response in its logs (a year by default). Everywhere else
 * every call needs the proof and a shared app is refused. `hooks` (CMB9): Composio's own check of
 * each result for injected instructions, beside our content screen and never instead of it; off,
 * since it needs a paid plan (a session asking for it on the free plan is refused, 4300). `proof`:
 * the canary every 15 minutes, a pass good for 20, an auth config read again after 5, and every
 * call's log read afterwards up to 2,000 a day, then one in 10. `maxResultChars`: the most of one
 * result handed to the model at once; the rest is cut off there (CMX4).
 */
export const appCatalogue = {
  offered: ["airtable", "jira", "klaviyo", "pipedrive"],
  // DCAT1: offered at `internal` alone, the founders' own testing, where the service's shared
  // one-tap apps may be used (CMB1a); every one was checked on the live catalogue (2026-11-21).
  // Shopify and Xero are not here: the service has neither a shared app nor a key sign-in for them.
  offeredAtInternal: [
    "mailchimp",
    "asana",
    "trello",
    "zendesk",
    "intercom",
    "calendly",
    "zoom",
    "dropbox",
    "box",
    "monday",
    "clickup",
    "zoho",
    "typeform",
    "figma",
    "confluence",
    "freshdesk",
    "quickbooks",
  ],
  ownAppsAtInternal: {
    hubspot: "hubspot",
    slack: "slack",
    notion: "notion",
    salesforce: "salesforce",
    microsoft_teams: "microsoft",
    outlook: "microsoft",
    attio: "attio",
    linkedin: "linkedin",
    linear: "linear",
    github: "github",
  },
  // One list for every route (CMCML2): `appConnections.neverOffered`, every Google and YouTube
  // toolkit and Stripe's.
  never: appConnections.neverOffered,
  writesOff: ["quickbooks", "xero", "shopify"],
  // DCAT3: exact action slugs never offered, whatever their hints: each sends to a list or an
  // audience, which nothing here ever does. The snapshot keeps them as withheld, `barred`. A
  // reviewer names each one from the service's own description; nothing reads their words.
  barredActions: [
    "HUBSPOT_PUBLISH_MARKETING_EMAIL",
    "KLAVIYO_CREATE_CAMPAIGN_SEND_JOB",
    "KLAVIYO_UPDATE_FLOW_STATUS",
    "MAILCHIMP_RESEND_CAMPAIGN",
    "MAILCHIMP_RESUME_RSS_CAMPAIGN",
    "MAILCHIMP_SCHEDULE_CAMPAIGN",
    "MAILCHIMP_SEND_CAMPAIGN",
    "MAILCHIMP_START_AUTOMATED_EMAIL",
    "MAILCHIMP_START_AUTOMATION_EMAILS",
    // Runs a batch of any of the service's calls, so no reviewed slug stands for what it does.
    "MAILCHIMP_START_BATCH_OPERATION",
    "MICROSOFT_TEAMS_SEND_ACTIVITY_NOTIFICATION",
    "SALESFORCE_SEND_MASS_EMAIL",
    // DLX1: hinted as reads, yet each acts outside the person's view: it starts an export job
    // (the service may mail a link), opens a profile on another agent's screen, makes a link or a
    // copy token someone else can use, or changes many tickets on one yes (so many requesters).
    "BOX_CREATE_ZIP_DOWNLOAD",
    "DROPBOX_GET_COPY_REFERENCE",
    "FRESHDESK_EXPORT_CONTACTS",
    "INTERCOM_CREATE_DATA_EXPORT",
    "MAILCHIMP_ADD_EXPORT",
    "ZENDESK_CREATE_SUSPENDED_TICKETS_EXPORT",
    "ZENDESK_OPEN_USERS_PROFILE_IN_AGENT_BROWSER",
    "ZENDESK_UPDATE_MANY_TICKETS",
    "ZOOM_CREATE_WHITEBOARD_EXPORT",
  ],
  // WT19 (N21 beside CMB10): an app where only these reviewed actions ever run, each on the
  // person's own account and their own things; every other action there is never listed, read or
  // asked, whatever its hints. LinkedIn: who they are, a post in their name (asked every time with
  // its words) and taking one of their own posts down. Nothing that reads other people (profiles,
  // reactions, audiences, pages they run) and nothing that reaches anyone (comments, messages,
  // invitations), which LinkedIn's terms bar for automation. A reviewer names each from the
  // service's own description; nothing reads their words.
  onlyTheirOwn: {
    linkedin: [
      "LINKEDIN_WHO_AM_I",
      "LINKEDIN_CREATE_ARTICLE_OR_URL_SHARE",
      "LINKEDIN_DELETE_LINKED_IN_POST",
      "LINKEDIN_DELETE_POST",
      "LINKEDIN_DELETE_UGC_POST",
    ],
  },
  // DCAT2: `pnpm apps:catalogue` stops after this many calls to the service in one run.
  refreshCallCap: 500,
  // The apps plan 3.2: runs a turn and a day, changes a day, and money a month for one person and
  // for the whole deployment, in micros (`agent/lib/apps/run/caps.ts` counts them).
  caps: {
    runsPerTurn: 6,
    runsPerDay: 60,
    writesPerDay: 20,
    personMonthMicros: 500_000,
    deploymentMonthMicros: 60_000_000,
  },
  retention: {
    byStatus: { internal: "founders-test", otherwise: "proof-required" },
  },
  hooks: { injectionCheckOnResults: false },
  proof: {
    canaryEveryMs: 900_000,
    staleAfterMs: 1_200_000,
    authConfigTtlMs: 300_000,
    afterCheckEveryCallUpTo: 2000,
    afterCheckSampleOneIn: 10,
  },
  maxResultChars: 12_000,
  // RLY61: an app's read whose answer is past `vendorCalls.answerBytes` is read on to its end as it
  // streams, keeping only its first part, which is all the model was ever shown of it (the
  // `maxResultChars` above), so an ordinary read of a large file's JSON (a design file, a long
  // page) answers as it did before the cap, said as cut. Memory held past the cap is that first
  // part, never the answer. Past this many bytes read the read fails as too large: a stop for an
  // answer that never ends, not a bound on memory.
  readScanBytes: 256 * 1024 * 1024,
  // RLY10: the most one page of the service's tool listing may hold, for the operator's catalogue
  // refresh alone (`pnpm apps:catalogue`, one app at a time, up to 1,000 tools a page with their
  // schemas): every other call through the service is held to `vendorCalls.answerBytes`.
  pageAnswerBytes: 32 * 1024 * 1024,
  // OLK5: the relay that carries our own Outlook adapters' requests on an Outlook the service
  // holds. Its plan includes 1,000 relayed calls a month for the whole deployment ("Proxy execute
  // 1K / month" on Hobby and Pro, composio.dev/pricing/platform, read 2026-11-27): ours stop at
  // `callsPerMonth`, below it, of which background work (briefs, watches, chasers) may take
  // `scheduledCallsPerMonth`, so a person's own asks still run. `checkTtlMs`: how long the
  // account's and its sign-in's state stand before they are read again. `organizeMostIds`: the
  // most messages one relayed change may move or mark, one request each.
  //
  // OLK29: a watch on an Outlook the service holds (a reply or a calendar watch) looks once every
  // `watchEveryMinutes` (four looks a day, 120 a month), never hourly: one hourly watch is 720
  // calls a month and took the whole background share by about day 12. Every watch's looks on the
  // relay take one of `watchCallsPerMonth` too, of the background share, at an even pace through
  // the month (`watchCallsAhead` ahead of it at most), so watches never leave briefs, chasers and
  // routines with nothing, and one watch at its own time always fits. A look the pace or the month
  // refuses is put off, never counted as a failure (`agent/lib/monitors/sweep.ts`).
  relay: {
    callsPerMonth: 900,
    scheduledCallsPerMonth: 300,
    watchCallsPerMonth: 150,
    watchCallsAhead: 2,
    watchEveryMinutes: 360,
    checkTtlMs: 60_000,
    organizeMostIds: 20,
  },
  // OLK17: stand-ins whose main use the snapshot withholds as files, by the service's own slugs.
  // Unless every one of an app's is offered here, its link, its connected line, app-find and
  // connect-account say plainly what can't be done through that connection yet (the words are
  // `copy.connect.apps.notYet`), never "I'll read it when you ask" alone. A reviewer names each
  // from the service's own description; `tests/agent/apps/connection/lifecycle.test.ts` holds
  // every slug to the reviewed snapshot, so a refresh that offers one fails until it is reviewed.
  notYetThrough: {
    slack: [
      "SLACK_FETCH_CONVERSATION_HISTORY",
      "SLACK_FETCH_MESSAGE_THREAD_FROM_A_CONVERSATION",
      "SLACK_SEARCH_MESSAGES",
      "SLACK_SEND_MESSAGE",
    ],
    microsoft_teams: [
      "MICROSOFT_TEAMS_LIST_USER_CHAT_MESSAGES",
      "MICROSOFT_TEAMS_TEAMS_LIST_CHANNEL_MESSAGES",
      "MICROSOFT_TEAMS_GET_CHAT_MESSAGE",
      "MICROSOFT_TEAMS_GET_CHANNEL_MESSAGE",
      "MICROSOFT_TEAMS_SEARCH_MESSAGES",
      "MICROSOFT_TEAMS_TEAMS_POST_CHAT_MESSAGE",
      "MICROSOFT_TEAMS_TEAMS_POST_CHANNEL_MESSAGE",
    ],
    notion: [
      "NOTION_SEARCH_NOTION_PAGE",
      "NOTION_QUERY_DATABASE",
      "NOTION_UPDATE_PAGE",
      "NOTION_APPEND_TEXT_BLOCKS",
      "NOTION_CREATE_NOTION_PAGE",
    ],
  },
  // OLK23: an app's first read is the first one within this long of its connecting. One that fails
  // as not connected or refused is counted for the operators by app and market (AL8), never said
  // in a chat; a later read, or one past this, never counts.
  firstReadWithinMs: 86_400_000,
} as const satisfies {
  readonly offered: readonly string[];
  readonly offeredAtInternal: readonly string[];
  readonly ownAppsAtInternal: Readonly<Record<string, string>>;
  readonly never: readonly string[];
  readonly writesOff: readonly string[];
  readonly barredActions: readonly string[];
  readonly onlyTheirOwn: Readonly<Record<string, readonly string[]>>;
  readonly refreshCallCap: number;
  readonly caps: Readonly<
    Record<
      | "runsPerTurn"
      | "runsPerDay"
      | "writesPerDay"
      | "personMonthMicros"
      | "deploymentMonthMicros",
      number
    >
  >;
  readonly retention: {
    readonly byStatus: Record<
      "internal" | "otherwise",
      "founders-test" | "proof-required"
    >;
  };
  readonly hooks: { readonly injectionCheckOnResults: boolean };
  readonly proof: Readonly<Record<string, number>>;
  readonly maxResultChars: number;
  readonly readScanBytes: number;
  readonly pageAnswerBytes: number;
  readonly relay: Readonly<
    Record<
      | "callsPerMonth"
      | "scheduledCallsPerMonth"
      | "watchCallsPerMonth"
      | "watchCallsAhead"
      | "watchEveryMinutes"
      | "checkTtlMs"
      | "organizeMostIds",
      number
    >
  >;
  readonly notYetThrough: Readonly<Record<string, readonly string[]>>;
  readonly firstReadWithinMs: number;
};

/** The welcome note's settings, below. */
interface WaitlistWelcomeSettings {
  /** A switch the founders flip by a release, so read as a boolean wherever it is checked. */
  readonly onJoin: boolean;
  readonly perDay: number;
  readonly perAddress: number;
  readonly perSweep: number;
  readonly withinHours: number;
  readonly maxTries: number;
}

/**
 * The welcome note the landing site's list sends once on joining (WLM1 to WLM6), from the minute
 * sweep in the agent's process (agent/lib/messaging/waitlist-welcome.ts). The mail service's own
 * plan allows 100 mails a day, so the day's room stays under it.
 */
export const waitlistWelcome: WaitlistWelcomeSettings = {
  // False sends no note at all: rows stay due until they are a day old, then are cleared unsent.
  onJoin: true,
  // The most notes in one 24-hour window, for everyone together, under the mail plan's 100 a day.
  perDay: 90,
  // The most notes to one address in one 24-hour window, whoever joined it and however often it left
  // and joined again (WLM8), whatever the mail service does with a repeated send.
  perAddress: 1,
  // The most due rows one minute's sweep takes up, oldest first.
  perSweep: 5,
  // A note not sent within this many hours of the join is never sent: a late welcome is worse
  // than none.
  withinHours: 24,
  // A row whose sends failed this many times is cleared, unsent.
  maxTries: 3,
};

/**
 * A founder's invite of a lead on the landing site's list (WLA1 to WLA13): a single-use link of its
 * own, good for `usualHours` unless the founder says otherwise and never more than `mostHours`
 * (the invite code's own most, `inviteHours.most`). Refused form posts to `POST /waitlist/lead` are
 * counted only inside `refusedPerHour` an hour for each result: the counts and the window rows are
 * bounded, and past the allowance no row is updated, though each post still runs the window's
 * statements (WLA12, WLA22). A domain in `personalDomains`, under one or above one, is never blocked
 * (WLA9, WLA21): blocking it would block everyone who uses that mail service.
 */
export const waitlistInvite = {
  usualHours: 168,
  mostHours: 168,
  refusedPerHour: 600,
  personalDomains: [
    "gmail.com",
    "googlemail.com",
    "outlook.com",
    "hotmail.com",
    "live.com",
    "msn.com",
    "yahoo.com",
    "ymail.com",
    "icloud.com",
    "me.com",
    "mac.com",
    "aol.com",
    "proton.me",
    "protonmail.com",
    "pm.me",
    "zoho.com",
    "yandex.com",
    "gmx.com",
    "gmx.net",
    "mail.com",
    "fastmail.com",
    "hey.com",
    "tutanota.com",
    "qq.com",
    "163.com",
    "126.com",
    "naver.com",
    "rediffmail.com",
    "web.de",
    "orange.fr",
    "btinternet.com",
    "yahoo.co.uk",
    "yahoo.co.in",
    "outlook.in",
    "bigpond.com",
    // The same providers' country domains, in the markets the beta opens (WLA30).
    "hotmail.co.uk",
    "live.co.uk",
    "outlook.co.uk",
    "hotmail.com.au",
    "live.com.au",
    "outlook.com.au",
    "yahoo.com.au",
    "bigpond.net.au",
    "optusnet.com.au",
    "yahoo.co.nz",
    "xtra.co.nz",
    "hotmail.ca",
    "live.ca",
    "yahoo.ca",
    "yahoo.com.sg",
    "yahoo.in",
  ],
} as const;

// The closed beta: testers get what the founders get (the founders, 2026-11-24; decisions FD2, CBT1 to CBT20)

/**
 * A tester the founders accepted from the waitlist stands where the founders stand, at `internal`,
 * and gets every feature they get (FD2, CBT1), within a day's spend of their own:
 * `testerDailyCeilingMicros`, $3 a tester (answer (b)), against a research job measured at $0.18
 * to $0.31. The founders keep the market's `internalCeilingMicros` ($30). `testerInvitesEach` is how
 * many places a tester may pass on themselves: none, the founders pick every tester (answer (e)).
 * `grantDays` is how long a place they were given waits to be used, and `refLength` the hex
 * characters of a waitlist entry's short reference (`w-` and those), which is all a terminal
 * shows of who it is.
 */
export const closedBeta = {
  testerDailyCeilingMicros: 3_000_000,
  testerInvitesEach: 0,
  // Where a market names no spend of its own, the share of a tester's day past which a turn moves
  // to a cheaper route, as the markets that do name one set it.
  testerDegradeAt: 0.8,
  grantDays: 30,
  refLength: 8,
  /**
   * The one ceiling on the closed beta's places the founders give by `pnpm ctl beta accept`, in
   * every market and the market of places alone together (decision CBA8): every place still live,
   * open or spent, of every market, counts, codes and founders' links included, and past it no
   * place is given or spent. Within it a place needs no file change in any market the file does not
   * deny or hold; a market's own `inviteCap` bounds only codes (LB2) and founders' links (WD6).
   * 50 leaves half of an unverified OAuth app's lifetime cap of 100 users (`webPlaces`,
   * `googleLifetimePlaces`) for the operators, their links and a margin.
   */
  placesCeiling: 50,
  /**
   * How many places may stand at founder level at once (decisions CBA12, CBA14), counted under the
   * lock over every place, for the earliest invited testers only. Each spends the market's
   * effective day, at most $30 at `internal` in every market the file names a day for and the
   * file's $30 elsewhere, where a tester spends $3.
   */
  founderLevelMax: 10,
  /**
   * The local part of the product's own sender for the closed beta's acceptance email (CBA14), on
   * the agent-mail domain (`AGENT_MAIL_DOMAIN`), as the status page sends from `status@` and the
   * alerts from `alerts@`. It assumes that domain is verified for sending at the mail vendor for
   * any local part, as those two already need, and that nobody reads replies to it.
   */
  acceptanceSender: "welcome",
  /**
   * Where a market names no day of its own (most do not), a founder-level tester's day, and the
   * most any tester's own day may be (CBA12): the founders' own day at `internal`, $30 (SC7, LL10).
   * Where a market names one, its effective day is the bound instead.
   */
  founderLevelDayMicros: 30_000_000,
} as const;

// The web's four places (the founder, 2026-11-26; decisions WD1 to WD14) ---------------------------

/**
 * The dock's places on the signed-in web. `invitesEach` is how many friends one founder's invite
 * link may place (the founder's "0/10"), open and spent counted together, each a place bound to the
 * friend's number as `beta accept` gives one, and only where `closedBeta.testerInvitesEach` leaves
 * self-serve invites off (answer (e) of FD2), a founder's alone (WD6). `inviteLinkDays` is how long
 * that link lasts before the page makes a new one; `connectLinkDays` how long a person's link to
 * connect waits to be opened once (WD5). `limits` bound the places' forms per address, on the
 * existing `request_windows`, as the account's own are.
 */
export const webPlaces = {
  invitesEach: 10,
  // Google's lifetime cap on people who may connect an unverified app,
  // which `/ops` counts against (WD8).
  googleLifetimePlaces: 100,
  inviteLinkDays: 90,
  connectLinkDays: 14,
  limits: {
    form: { windowMs: 60 * 60 * 1000, perSource: 60, perEveryone: 8000 },
  },
} as const;

// Mail push and the reconnect line (the founders' ask of 2026-11-24) ------------------------------

/**
 * Gmail's push through Cloud Pub/Sub (decisions GPU1 to GPU12, under the `mailPush` switch). A ping
 * says only that a mailbox changed, so each mailbox looks at most once a `windowMs`, `settleMs` after
 * its first ping (Gmail's search catches up within a few seconds), with one trailing look owed by any
 * ping inside the window, and at most `looksPerHourMax` an hour; a look still owed past the cap
 * stays owed for the next ping or the hourly sweep (round 7's cold check). A look
 * checks at most `monitorsPerLook` reply watches and chasers. Google says to renew a watch daily, and
 * one lasts about 7 days: a watch is renewed `renewAfterHours` after its last renewal or within
 * `renewBeforeExpiryHours` of its end, and after `renewFailuresMax` failures in a row it waits for
 * the connection to be made again. The sweep takes at most `sweepPerRun` watches a run. A Pub/Sub
 * push of a Gmail ping is a few hundred bytes, so anything past `bodyCapBytes` is refused unread.
 * Polling stays beneath all of it (monitorLimits).
 *
 * One history read feeds every mail consumer (round 7, R7-1 to R7-8): a look reads at most
 * `batchMax` new messages once and hands them to every consumer of the mailbox, with one look in
 * flight per mailbox, held at most `lookLeaseMs` by a look that died. A counter too old to read from
 * falls back to one search from the last read through, less `fallbackSlackMs`, and never more than
 * `fallbackMaxHours` back (a consumer that needs older mail reads on its own). While a look read the
 * mailbox through within `safetyHours`, a consumer's own poll reads nothing, and the safety read
 * runs once it is that old. Inbox filing, fed by every look, still searches on its own at most once
 * every `filingSafetyHours` there, for a filing that failed. Mail a safety read finds in the inbox,
 * come more than `missedAfterMs` before it with no ping since, means pushes stopped reaching us for
 * that mailbox: its consumers read on their own until a ping comes, and it pages (AL8).
 */
export const mailPush = {
  settleMs: 4000,
  windowMs: 30_000,
  looksPerHourMax: 40,
  monitorsPerLook: 10,
  renewAfterHours: 24,
  renewBeforeExpiryHours: 48,
  renewFailuresMax: 3,
  sweepPerRun: 50,
  bodyCapBytes: 16 * 1024,
  batchMax: 50,
  lookLeaseMs: 2 * 60_000,
  fallbackSlackMs: 2 * 60_000,
  fallbackMaxHours: 48,
  safetyHours: 6,
  filingSafetyHours: 24,
  missedAfterMs: 5 * 60_000,
} as const;

/**
 * Writing to your agent by email (decisions EMC1 to EMC8). A mail the person wrote themselves, from
 * one of their own confirmed addresses, becomes a message from them, at most `perHour` an hour and
 * `perDay` a day each, with at most `maxChars` characters of their own words; past either it is
 * held and they hear so once in chat (EMC7). Its answer goes by email as well as in chat while the
 * mail is under `answerWithinHours` old. Its row, holding the address an answer goes back to until
 * one has gone, lives that long or a day, whichever is longer, since the day's count reads the
 * same rows; the privacy page's agent-mail line says "at most a day", so a value over 24 changes
 * that line in the same change. A mail is their message only when its proved date (its signed
 * Date, or its DKIM signature's own time) is under `writtenWithinMinutes` old and no more than
 * `aheadMinutes` ahead of our clock, so a mail of theirs sent again later is filed instead (EMC13).
 * Its row is kept a moment before its line comes into their chat, past the screen of anything it
 * passed on (20 s at most, `screenLimitMs` in `agent/lib/agent-mail/message.ts`) and the way in: a
 * row under `lineComesWithinMs` old with no line yet may still have it on the way, so a stretch's
 * forget with no words given leaves it, since that line comes after the ask (SXR15).
 */
export const agentMailMessages = {
  perHour: 10,
  perDay: 40,
  maxChars: 8000,
  answerWithinHours: 24,
  writtenWithinMinutes: 60,
  aheadMinutes: 10,
  lineComesWithinMs: 60_000,
} as const;

/**
 * An errand's replies (ae-r1, "an acknowledgement is not an answer"). A send that asks something
 * carries a watch that looks every `everyMinutes` (its card says so, and the yes is its consent:
 * MN2), for `days`, with a chaser `defaultChaseBusinessDays` working days after the send until a
 * promise moves it. A promise moves it to its upper end plus `promiseMarginHours`, never past
 * `promiseCapBusinessDays` working days (critic medium 13). A placed reply's typed kind counts when
 * the decision layer is at least `kindSureFrom` sure, and is read as an answer otherwise, within
 * `decideTimeoutMs`. A look reads at most `readsPerLook` new messages. An answer's gist is at most
 * `gistChars` characters, written in `gistTokens` within `gistTimeoutMs`, from at most `bodyChars`
 * of the screened body. A reply's line left `sending` past `lineLeaseMs` by a process that died is
 * taken back and said again by its key (core-build, AE133); a line the channel would hold to ride
 * with a turn's answer waits `rideHoldMs` instead and goes on its own, and one held for a shut
 * window `windowHoldMs` (AE140). A [Send] on a
 * chaser holds its chase time for `chaserClaimMs`, so two taps send one mail (AE137). At its time
 * limit a watch ends once it owes no line, or `expiryGraceMs` past it whatever it owes (AE131).
 * Mail younger than `youngMs` that places on nobody is not final (AE135); a push look hands it to
 * the watch again once it is that old (round 7, R7-9).
 */
export const errandMail = {
  everyMinutes: 15,
  days: 30,
  defaultChaseBusinessDays: 3,
  promiseMarginHours: 2,
  promiseCapBusinessDays: 10,
  kindSureFrom: 0.6,
  decideTimeoutMs: 8000,
  readsPerLook: 25,
  gistChars: 120,
  gistTokens: 80,
  gistTimeoutMs: 15_000,
  bodyChars: 4000,
  lineLeaseMs: 5 * 60_000,
  rideHoldMs: 2 * 60_000,
  windowHoldMs: 60 * 60_000,
  chaserClaimMs: 90_000,
  expiryGraceMs: 24 * 60 * 60_000,
  youngMs: 2 * 60_000,
} as const;

/**
 * The subject watch's read-out (round 7, R7-13): the one mail that set it off is read through the
 * content screen, at most `bodyChars` of it within `readTimeoutMs`, and the things they asked for
 * are proposed from it in at most `pullTokens` within `pullTimeoutMs` by one call on the memory
 * route; only a value the mail holds word for word is told.
 */
export const subjectWatch = {
  bodyChars: 8000,
  readTimeoutMs: 10_000,
  pullTokens: 300,
  pullTimeoutMs: 20_000,
} as const;

/**
 * An errand resolved, and the escalation it can earn (er-r56, plan rounds 5 and 6). An answer's
 * claim on their question counts when the typed question is `claimSureFrom` sure, and is
 * `unclear` otherwise. The provisional reading's leg runs only on a question both typed checks
 * are `publicSureFrom` sure is public and holds nothing about a person, and its words count only
 * where the judge is `heldSureFrom` sure its source states them. Its cost is bounded by count, not
 * by a worker's budget (critic high 6): one search of at most `searchResults` results, one writer
 * call of at most `readingTokens` within `readingTimeoutMs`, and three typed questions, the whole
 * leg inside `legMs`, about `legMicrosAbout` micros at today's prices against a research job's
 * 420,000. A reading is kept by its public question, shared across everyone on the server, for
 * `cacheHours` before it is read again, `cacheMost` at most. The send's reply waits for it at most
 * `replyWaitMs` past the send. An escalation's or a close-out's [Send it] holds its step for
 * `sendClaimMs`, so two taps send one mail; the party's own page is read within `pageReadMs`. An
 * escalation's last look at their mailbox, at the draft and again as its [Send it] goes (esc, EX4),
 * reads at most `lastReadMost` new messages within `lastReadMs`: one more waiting reads as not read,
 * and nothing is sent. An automatic acknowledgement an escalation could rest on is read whole too,
 * never cut to fit (a body longer than `errandMail.bodyChars` is not read whole), and is a receipt
 * only where that read is at least `receiptSureFrom` sure it is only an acknowledgement (esc,
 * EX11): stricter than a kind's own `errandMail.kindSureFrom`, since a receipt is what "I have not
 * had an answer" to someone else rests on.
 */
export const errandResolution = {
  claimSureFrom: 0.6,
  receiptSureFrom: 0.9,
  publicSureFrom: 0.75,
  heldSureFrom: 0.7,
  searchResults: 4,
  readingTokens: 120,
  readingTimeoutMs: 12_000,
  legMs: 18_000,
  legMicrosAbout: 6000,
  cacheHours: 72,
  cacheMost: 500,
  replyWaitMs: 4000,
  sendClaimMs: 90_000,
  pageReadMs: 15_000,
  lastReadMost: 100,
  lastReadMs: 15_000,
} as const;

/**
 * The Google app's 7-day sign-in, and the one setting for it (GPU13, CBT13). While Google kept the
 * app in Testing, a sign-in lasted `grantDays`; once the app is published (`publishedAt`; In
 * production, unverified, at most 100 people over its lifetime until Google's review), it does not. A grant made after that moment never ends on day 7, and one made before
 * it still lapses once at its `grantDays`. So nothing speaks first about it (the founder,
 * 2026-11-24; GPU13): the next reply that needs Google within `warnWithinHours` of a pre-publish
 * grant's end carries one short line with a fresh link, inside that one reply, and a grant made
 * after `publishedAt` never gets that line. The "lapsed" line goes whenever a grant really has
 * lapsed, whenever it was made. `publishedAt` undefined means the app is still in Testing, where
 * every grant ends at `grantDays`.
 */
export interface GoogleTestingSetting {
  readonly grantDays: number;
  readonly warnWithinHours: number;
  /** ISO time Google stopped keeping the app in Testing; undefined while it still does. */
  readonly publishedAt: string | undefined;
}

// Unset as shipped: whoever runs this records when their own Google app left Testing. Until then
// every grant is treated as one that lapses on day 7, and `pnpm ctl beta` asks for a test-user entry.
export const googleTesting: GoogleTestingSetting = {
  grantDays: 7,
  warnWithinHours: 24,
  publishedAt: undefined,
};

/**
 * Their terms, kept in code (ahead-email round 3, AE40 to AE49). A kept-out kind said for one
 * errand holds `errandDays` from when it was said, the 30 days a reply watch runs; one said with
 * "never" or "always" stands until they lift it. A draft that holds one is turned back to be
 * written again once, and a second draft holding the same kind within `redraftWindowMs` is put
 * to them saying so plainly. The typed question that confirms a kind found only on its look has
 * `confirmMs`; past it, the kind counts as there, so it is said rather than missed.
 */
export const keepOut = {
  errandDays: 30,
  redraftWindowMs: 30 * 60_000,
  confirmMs: 2500,
} as const;

/**
 * The agent protocols (AGP1 to AGP13). The agent card's own version moves whenever its skills or
 * its interfaces change, since a peer pins what it read. Whoever reads a discovery document may
 * keep it `discoveryCacheSeconds`, so a new key or a new card reaches them within the hour. A
 * vetted MCP server's catalog is read before each mount and compared with its pins; one that has
 * not answered in `mcpCatalogReadMs` is not mounted.
 */
export const agentProtocols = {
  cardVersion: "1.1.0",
  discoveryCacheSeconds: 3600,
  mcpCatalogReadMs: 5000,
  /**
   * Our MCP server and its own small authorization server (P3; AGP3, AGP4). An access token lasts
   * an hour and a refresh token 30 days, each turned in for a new one when used (the design's
   * section 2); an authorization code lasts a minute, and a sign-in that started at a client and
   * waits for the person's sign-in and their yes in chat lasts 10 minutes. A client's metadata
   * document is read once per sign-in, at most 5 KB and 3 seconds. Each token may make
   * `requestsPerMinute` requests and start `errandsPerDay` errands a day (the cost cap: every errand
   * is one routine run, held to a routine's own steps and deadline beneath the live bot's daily
   * cap), and a person may hold `grantsPerPerson` connected apps. `pollAfterMs` is what a client
   * is told to wait between reads of an errand.
   */
  mcpServer: {
    accessTokenMinutes: 60,
    refreshTokenDays: 30,
    codeSeconds: 60,
    requestMinutes: 10,
    clientDocumentBytes: 5120,
    clientDocumentReadMs: 3000,
    requestsPerMinute: 30,
    errandsPerDay: 20,
    grantsPerPerson: 10,
    pollAfterMs: 15_000,
    /**
     * Dynamic Client Registration (RFC 7591; AGR-s1-6), beside the client metadata documents, for
     * a client that registers instead: its record lasts `registeredClientDays`, its body is at most
     * `registrationBytes`, and it names at most `registeredRedirects` returns. At most
     * `registeredClientsLive` live at once in all; past that a registration is refused.
     */
    registeredClientDays: 90,
    registrationBytes: 4096,
    registeredRedirects: 5,
    registeredClientsLive: 5000,
    /** The sign-in pages and the token endpoint, per address, as the web account's doors are. */
    limits: {
      authorize: { windowMs: 60 * 60 * 1000, perSource: 30, perEveryone: 4000 },
      token: { windowMs: 60 * 60 * 1000, perSource: 120, perEveryone: 20_000 },
      register: { windowMs: 60 * 60 * 1000, perSource: 10, perEveryone: 500 },
    },
  },
  /**
   * A2A (P4 and P5; AGP5, AGP6). A person's handle, once they turn it on, lasts `handleDays` unless
   * they turn it off; a request another agent sent them is kept `requestDays` for its answer and is
   * at most `requestChars` long; their own chat is shown `quotedChars` of it. A calling agent's
   * body is at most `bodyBytes`; each agent may send one person's handle `perPeerPerHour` requests,
   * and a handle takes `perHandlePerDay` in all, at every status, since they cap other programs,
   * not the founders' own typing (as HX21's hard caps). Reading another agent's card or key set
   * takes at most `documentBytes` and `documentReadMs`; a message to it at most `askMs`, and what it
   * answers is cut to `replyChars`. What our agent sends is at most `askChars`. A key pinned for an
   * agent's domain is kept `pinDays` from its last use. One exchange with another agent or bot
   * takes at most `peerTurnsPerExchange` messages from our side, asks and answers together, then
   * goes back to the person rather than carrying on (rule 2: leakage rose up
   * to three times from one turn to six in Loose Lips; AGR-s3-2). An exchange is this person and
   * that peer for `peerTurnHours` from our first message in it, keyed on nothing the peer or the
   * model picks; a new one before then starts only on their yes to a question that says so.
   */
  a2a: {
    handleDays: 365,
    requestDays: 30,
    requestChars: 2000,
    quotedChars: 300,
    bodyBytes: 64 * 1024,
    perPeerPerHour: 10,
    perHandlePerDay: 50,
    documentBytes: 64 * 1024,
    documentReadMs: 4000,
    askMs: 20_000,
    replyChars: 2000,
    askChars: 2000,
    pinDays: 365,
    peerTurnsPerExchange: 4,
    peerTurnHours: 24,
  },
  /**
   * Other bots on the chat channel, as peers (agents round 2, s3, "P4b"; AGR-s3-1). A bot reaches a
   * person only at the handle they turned on and only once they allowed it by username; each bot
   * may send one handle `a2a.perPeerPerHour` requests, as an agent may, and all handles together
   * `perBotPerHour`, at every status, since it caps another program. What it sends is at most
   * `a2a.requestChars`, and a person allows at most 50 bots (the record's own bound).
   */
  telegramBots: {
    perBotPerHour: 30,
  },
  /**
   * The peer-transcript check (rule 4; AGR-s3-4): asked of every message
   * our side would send another agent or bot, before the person's yes, within `checkMs`. A clear
   * yes from the decision layer says plainly on the question that it may tell the peer more about
   * them than the errand needs.
   */
  peerTranscript: {
    checkMs: 2500,
    personWordsChars: 2000,
    saidChars: 2000,
  },
  /**
   * Finding a time with someone (agents round 2, s1; AGR-s1-2): an errand offers `slots` free
   * times in a window of `windowDays` from now unless the person names one, and at most
   * `maxWindowDays` ahead; its record lasts `errandDays`, and a person holds at most
   * `errandsPerPerson` at once (the oldest goes first).
   */
  findTime: {
    slots: 3,
    windowDays: 7,
    maxWindowDays: 31,
    errandDays: 14,
    errandsPerPerson: 20,
  },
  /**
   * Errands with businesses (agents round 2, s2; AGR-s2-1 to AGR-s2-5). A quote errand asks at
   * least `quotesAskAtLeast` businesses before showing any quote, and shows at least
   * `quotesShowAtLeast` side by side; it names at most `targetsAtMost`.
   * An errand lasts `errandDays`, and a person holds at most `errandsPerPerson` at once (the oldest
   * goes first). What a business is asked is at most `whatChars` of the person's own ask.
   */
  business: {
    quotesAskAtLeast: 3,
    quotesShowAtLeast: 2,
    targetsAtMost: 6,
    errandDays: 30,
    errandsPerPerson: 20,
    whatChars: 300,
  },
  /**
   * Agent payments in test mode (P6; AGP8, AGP9). A payment permission's page link lasts
   * `mandatePageMinutes`, and the page takes `mandatePagePerHour` answers per address. A shared
   * payment token issued for one payment lasts at most `sharedTokenMinutes`, never past the
   * permission's own end, so a seller that never charges holds nothing for long.
   */
  payments: {
    mandatePageMinutes: 15,
    mandatePageLimit: {
      windowMs: 60 * 60 * 1000,
      perSource: 30,
      perEveryone: 2000,
    },
    sharedTokenMinutes: 30,
  },
  /**
   * x402 and A2A's x402 extension (P6; AGP11 as the founders changed it on 2026-11-25): plumbing on
   * fakes and a test network only, off until the founders give the product a wallet. Only these
   * test networks (CAIP-2) are ever accepted, only the `exact` scheme, never more than
   * `maxAtomicUnits` of the asset in one payment, and a payment's requirements are good for at most
   * `maxTimeoutSeconds`.
   */
  x402: {
    testNetworks: [
      "eip155:84532",
      "eip155:43113",
      "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
    ],
    schemes: ["exact"],
    maxAtomicUnits: 1_000_000,
    maxTimeoutSeconds: 300,
    maxRequiredBytes: 16 * 1024,
  },
  /**
   * Web Bot Auth (P7; AGP12, draft-ietf-webbotauth-httpsig-protocol-01): each signature the browser
   * puts on a request lasts `signatureSeconds` (the draft recommends at most a day), and our key
   * directory is cached `directoryCacheSeconds`, as the draft's example does.
   */
  webBotAuth: {
    signatureSeconds: 300,
    directoryCacheSeconds: 86_400,
  },
} as const;

// The registry's ledger at the model's door (registry batch 7b, decisions PRG245 to PRG249) -------

/** What the gate does with a text the ledger lacks: count it, or refuse the call that carries it. */
interface SessionLedgerSetting {
  readonly keptDays: number;
  readonly unknown: "count" | "refuse";
  readonly personUnknown: "count" | "refuse";
}

/**
 * The ledger of what our code hands a session (design 3.6): the door puts the digest of each
 * paragraph of each text it hands one on it, never the words, with its conversation so an erasure
 * takes it, kept `keptDays`, longer than any job or routine's run lives. The gate counts each
 * user-role text on a session no person writes into (a task's worker, a scheduled run, a
 * subagent's) whose paragraphs it lacks for that session's conversation
 * (`registry.unregistered{kind="session"}`), and since the cold check on batch 7b (PRG257) each text
 * of a person's own turn the door did not hand their session, their words among what it did
 * (`kind="person-session"`). Each switch stays `count` until a soak of its own shows no unknown
 * text, and then a deploy makes it `refuse`, which turns such a call away
 * (`RegistryUnregisteredError`). Not a switch a market sets.
 */
export const sessionLedger: SessionLedgerSetting = {
  keptDays: 40,
  unknown: "count",
  personUnknown: "count",
};

// Feedback from the chat (the founder's ask of 2026-11-26, decisions FBK1 to FBK18) ---------------

/**
 * A person who says something of ours is not working is offered, in the turn's one reply, a short
 * note to our team, drafted with nothing that points at them; it is stored only on their yes to its
 * exact words (FBK1 to FBK6). On in every market from the start (`offIn` empty), the founders and
 * testers too: it is the founder's ask for the rollout, and a stored note holds no name, number,
 * account or chat, and of when only its day (FBK8, FBK18). An offer is made at most once a day in a
 * chat, and never twice in a row (`offerEveryMs`), held where the offer is kept unless their own
 * words ask to send one, and never near a crisis or in incognito (FBK17); a person may store at most `storedPerDay` notes a day, counted by a keyed hash
 * of the day and their subject that names no note and is gone within two days (FBK11). Where the turn's
 * EQ read is asked, the noticing question is asked only when its `owned_mistake` (they say the
 * assistant got something wrong or isn't helping) stands at `mistakeFrom` or more, a low bar for a
 * signal the question then settles (FBK1), and the note waits for it; elsewhere it is asked on every
 * turn code lets through, started beside the turn's other reads, and the note reads it as it stands
 * with at most `noteGraceMs` more. The question, and the one that reads whether they asked to send
 * one, each wait at most `noticeMs`, and the draft's
 * personal-details reading `checkMs`; late or failed, nothing is offered and nothing is stored
 * (fail closed). A note is kept
 * `keptDays` from its day, then deleted by the nightly retention job, and the Privacy policy says so
 * (FBK9). `release` is the release a note was sent from, set with each release (FBK16, REL18-2).
 * `/ops/feedback` shows at most `pageRows` notes, newest first.
 */
export interface ChatFeedbackSetting {
  readonly on: boolean;
  readonly offIn: readonly string[];
  readonly release: string;
  readonly offerEveryMs: number;
  readonly noticeMs: number;
  readonly noteGraceMs: number;
  readonly mistakeFrom: number;
  readonly checkMs: number;
  readonly storedPerDay: number;
  readonly keptDays: number;
  readonly pageRows: number;
}

export const chatFeedback: ChatFeedbackSetting = {
  on: true,
  offIn: [],
  // The release a note was sent from (REL18-2).
  release: "v0.33.50",
  offerEveryMs: 24 * 60 * 60_000,
  noticeMs: 1500,
  noteGraceMs: 250,
  mistakeFrom: 0.2,
  checkMs: 3000,
  storedPerDay: 5,
  keptDays: 180,
  pageRows: 200,
};
