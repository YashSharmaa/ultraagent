/**
 * Monitors and standing orders (wave 4, E): "tell me when this drops below $300", "tell me when
 * Priya replies", "tell me if my 9am moves", "watch this page". A monitor is data: what to watch,
 * how often, until when and what to do, and doing is only ever telling the person. Anything that
 * would act on what it finds (buy, send, book) is a question in the alert, and their yes goes
 * through the tool that does it, which asks again bound to the exact amount. Pure, so the sweep,
 * the tools and the chat commands all read one definition. Decisions MN1 to MN9; a filed trip or
 * bill followed from the person's forwarded mail is AM14.
 *
 * Wave 7 (7C, decisions WT1 to WT14) adds what reads anything: a fare on a Google Flights leg, a
 * slot on a booking page, a price a browser has to draw, a reply watch with a deadline that turns
 * into a chaser, and the briefs at a time of theirs. Acting on a hit is still a question: the alert
 * carries an offer bound to the total it saw, and the tool that acts asks again at that amount.
 */
import { z } from "zod";
import { connectorProviders } from "../ports/connector";
import { formats } from "../ports/formats";
import {
  placeMoves,
  placeSchema,
  placeStateSchema,
} from "../presence/geofence";

export const monitorKinds = [
  "price",
  "reply",
  "calendar",
  "page",
  "filed",
  "fare",
  "slot",
  "brief",
  // Arriving at or leaving a place of theirs, with a reminder in their words (wave 8, 8B; AT9).
  // Asked for through `remind-at-place`, not `monitors-create`, so it is not in the list below.
  "place",
  // A care reminder nobody tapped, for whoever its person let be told (wave 9, 9A; CR7). Made by
  // the reminder going out, never asked for, so it is not in the list below either.
  "unconfirmed",
] as const;
export type MonitorKind = (typeof monitorKinds)[number];

/**
 * What a person asks to have watched. `filed` is never asked for: filing a trip or a bill sets it,
 * to tell them of a change or remind them before it is due (decision AM14).
 */
export const askedMonitorKinds = [
  "price",
  "reply",
  "calendar",
  "page",
  "fare",
  "slot",
] as const;

export const monitorStatuses = [
  "active",
  "paused",
  /** It said what it was for and stopped, as asked. */
  "done",
  /** They stopped it. */
  "stopped",
  /** Its time ran out. */
  "expired",
  /** What it watches could not be read for long enough that it told them and stopped. */
  "failed",
  /**
   * A chaser that fired and waits on them: [Send], [Edit] or [Later]. It is theirs to settle, so it
   * stays on their list and the board, and the sweep looks at it no more (decision WT6).
   */
  "waiting",
] as const;
export type MonitorStatus = (typeof monitorStatuses)[number];

/**
 * What a reply on an errand is (ae-r1, AE3): an acknowledgement is not an answer. Code proves a
 * `bounce` (a delivery failure placed on our own mail); every other kind is one typed question
 * over the reply's subject and first words, and unsure counts as `answer`, so they are told
 * rather than left waiting. A kind only chooses a line's words, never whether it is told, and
 * never ends a watch (ae-simplify, AE90): `answer`, `declined` and `bounce` stop that party's
 * chaser alone.
 */
export const errandReplyKinds = [
  "acknowledged",
  "answer",
  "partial",
  "needs_you",
  "declined",
  "bounce",
  "away",
] as const;
export type ErrandReplyKind = (typeof errandReplyKinds)[number];

/**
 * What a party's answer says to the errand's one question (er-r56, plan round 5): yes, no, it
 * depends on something, unclear (the typed question was sure the reply does not answer it), or
 * unsure (the typed question was below the sure line: nothing was read, er-esc, EG2). Only yes, no
 * and depends are definite; neither of the other two is ever said as an answer or earns anything.
 */
export const errandClaimStances = [
  "yes",
  "no",
  "depends",
  "unclear",
  "unsure",
] as const;
export type ErrandClaimStance = (typeof errandClaimStances)[number];

/**
 * One party a sent errand mail went to (ae-r1; core-build, AE120), as the person's own sends set
 * it and nothing a look reads: its role, from the send with the latest `roleAt`, and `askedAt`,
 * the latest send that asked them, so a reply after it answers the new question (AE83) with
 * nothing cleared. Left out (a watch made before), both are the errand's own `sentAt`.
 */
const errandPartySchema = z.strictObject({
  address: formats.email().max(254),
  role: z.enum(["to", "cc"]),
  roleAt: z.number().optional(),
  askedAt: z.number().optional(),
});

/** A reference as code checks it: letters, digits and dashes (`referenceIn`). */
const errandRefSchema = z.string().regex(/^[A-Z0-9][A-Z0-9-]{2,23}$/u);

/**
 * One placed reply as a look read it (core-build, AE121), written once and never changed: when the
 * mailbox received it, the address it came from (and, for a bounce, the address that failed), who
 * its line names, the proof that placed it, its kind and whether the typed question was sure of it,
 * whether code proves it automatic, the reference and promise read off it, and an answer's gist (120
 * characters at most, through the screen). Whose it is, a party's or someone else's, is worked out
 * from `from` and the person's sends on each read, never frozen here (AE132). `toldAt` is the one
 * field written after: when its line was known to have gone, or, for a reply the notify gate keeps
 * quiet (er-r4, EC2), when the case card or the rider of a line showed it; set once (AE133).
 * Everything a watch says or decides is worked out from these (`errandStanding`), never stored.
 */
const errandReadingSchema = z.strictObject({
  at: z.number(),
  from: z.string().max(254),
  failed: z.string().max(254).optional(),
  who: z.string().min(1).max(60),
  subject: z.string().max(100).optional(),
  /**
   * How it was placed; `claimed` (er-r4, EC3) is a mail that claims a party's name with none of
   * that proof: never theirs, shown on the case card as not theirs, and a message only if it asks.
   */
  proof: z.enum(["thread", "references", "domain", "claimed"]),
  kind: z.enum(errandReplyKinds),
  sure: z.boolean(),
  automatic: z.boolean(),
  /**
   * That its whole text, read through the screen with quoted lines left out, was read too and was
   * only an acknowledgement, at the stricter receipt line (esc, EX11): set only on an automatic
   * acknowledgement an escalation could rest on, and the only way a reading is a receipt. Left
   * out, its first words' reading stands alone and it is no receipt.
   */
  wholeAck: z.literal(true).optional(),
  ref: errandRefSchema.optional(),
  promisedBy: z.number().optional(),
  gist: z.string().max(120).optional(),
  /**
   * What an answer, part answer or refusal says to the errand's one question (er-r56, plan round
   * 5's reconcile): one typed choice over the question and the gist, read with the reading and
   * never changed; `unclear` where the question was sure the reply does not answer it, `unsure`
   * where it was below the sure line (er-esc).
   */
  claim: z.enum(errandClaimStances).optional(),
  toldAt: z.number().optional(),
});

/** The most readings a watch's log may hold (core-build, AE134): past it the oldest told go. */
export const errandReadingsHardMost = 400;

/**
 * A log's readings as stored, entry by entry (core-last, AE155): an entry that does not parse, as
 * an earlier build of this branch may have written it, is dropped alone, and every other reading
 * stands, so a stop still finds their unsent lines and nothing owed is lost. Past the hard most,
 * the oldest whose line went go, as `prunedReadings` writes it; never one still owed a line.
 */
const errandReadingsSchema = z
  .record(z.string(), z.unknown())
  .transform((stored) => {
    const kept = Object.entries(stored).flatMap(([key, value]) => {
      const reading = errandReadingSchema.safeParse(value);
      return key.length > 0 && key.length <= 100 && reading.success
        ? [[key, reading.data] as const]
        : [];
    });
    let over = kept.length - errandReadingsHardMost;
    if (over <= 0) return Object.fromEntries(kept);
    const dropped = new Set<string>();
    for (const [key, reading] of kept.toSorted(
      ([oneKey, one], [otherKey, other]) =>
        one.at - other.at || oneKey.localeCompare(otherKey)
    )) {
      if (over <= 0) break;
      if (reading.toldAt !== undefined) {
        dropped.add(key);
        over -= 1;
      }
    }
    return Object.fromEntries(kept.filter(([key]) => !dropped.has(key)));
  });

/** What it does once it has told them: stop, which is the default, or keep watching. */
export const monitorAfterHit = ["stop", "keep"] as const;

/**
 * The one thing an alert may offer to do next. Never done by the monitor: the offer is a question,
 * and a yes reaches the tool that does it, which asks with the exact amount (MN3).
 */
export const monitorOffers = ["none", "buy", "book"] as const;

/** Limits, the same in every market. A market can only turn monitors off (`features.monitors`). */
export const monitorLimits = {
  /** Hourly by default, so a site or an account sees one visit an hour (MN2). */
  defaultEveryMinutes: 60,
  /** Faster only with a yes, and never faster than this. */
  fastestWithYesMinutes: 15,
  slowestEveryMinutes: 24 * 60,
  /** Active and paused monitors one person may have at once. */
  perPerson: 10,
  defaultDays: 30,
  maxDays: 90,
  /** Reads of one site an hour, across every monitor here, whoever's (MN4). */
  perSitePerHour: 30,
  /** Page reads an hour across the deployment, so a burst cannot become a crawl. */
  pageReadsPerHour: 3000,
  /** Checks in a row that could not read, before it tells them and stops (MN6). */
  failuresBeforeStop: 6,
  /** Filed trips and bills followed at once, apart from the ten they ask for (AM14). */
  filedPerPerson: 20,
  /** The longest a filed trip is followed, however far off it is. */
  filedMaxDays: 365,
  /** A fare is read every two hours by default: a Google Flights leg is a browser's page (WT2). */
  fareEveryMinutes: 120,
  /** Dates one fare watch reads at a time, each a page of its own. */
  fareDates: 4,
  /** Briefs one person may have, apart from the ten they watch (WT9). */
  briefsPerPerson: 3,
  /** Care reminders' missed-tap watches one person may have open, apart from the rest (CR7). */
  unconfirmedPerPerson: 40,
} as const;

const httpUrl = z
  .url({ protocol: /^https?$/u })
  .max(2000)
  .refine((value) => !/\s/u.test(value), "An address has no spaces.");

/** An airport, as its three letters. */
const airport = z
  .string()
  .trim()
  .transform((code) => code.toUpperCase())
  .pipe(z.string().regex(/^[A-Z]{3}$/u, "An airport's three-letter code."));

/** A time of day on a 24-hour clock, "HH:MM". */
export const clockSchema = z
  .string()
  .regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u, "A time as HH:MM, 24-hour.");

/**
 * The same clock, checked the same way, said in a model's schema without its regex. `plan_errand`
 * and `errand_update` carry the watch target and the repeat to the model, six clocks each, about
 * 130 tokens of every turn's room; `plan_errand`'s description says the format once instead, and
 * a wrong time still comes back with this check's words (decision R3CX2).
 */
export const plannedClockSchema = clockSchema.meta({ pattern: undefined });

/** A currency's three capital letters, checked the same way and said as the clock above is. */
const plannedCurrencySchema = z
  .string()
  .regex(/^[A-Z]{3}$/u, "A currency's three-letter code, such as INR.")
  .meta({ pattern: undefined });

/**
 * Who a reply is from, as a mail search can take it: a name or an address, nothing else. Checked
 * in code and not as a pattern, because `plan_errand` carries this schema to the model vendor,
 * which refuses a pattern with Unicode classes and with it every call that offers the tool.
 */
const senderSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine(
    (value) => /^[\p{L}\p{M}\p{N}@._+' -]+$/u.test(value),
    "A name or an email address."
  );

const priceTargetSchema = z.strictObject({
  kind: z.literal("price"),
  url: httpUrl,
  /** Tell them when it is under this, in minor units. Left out, any drop from the first price. */
  belowMinor: z.number().int().positive().optional(),
  currency: plannedCurrencySchema.optional(),
  /** Tell them when it is back in stock, as the page's own markup says. */
  restock: z.boolean().default(false),
  /**
   * Price protection after a purchase (9B, MO11): what they paid and the last day of its return
   * window, so the alert says how much it dropped inside the window and how to claim.
   */
  protect: z
    .strictObject({
      paidMinor: z.number().int().positive(),
      until: formats.isoDate(),
    })
    .optional(),
});

/**
 * A deadline, which makes it a chaser (GAP-56, decision WT5): silent if they reply, and at
 * `at` with no reply, one message with a draft and [Send] [Edit] [Later].
 */
const askedChaseSchema = z.strictObject({
  /** Epoch ms, already moved off their night to 09:00 (`chaseAt`). */
  at: z.number().int().positive(),
  /** What it is about, in their words: "the PO", "the proposal". */
  about: z.string().trim().min(1).max(80).optional(),
  /**
   * Who the chaser goes to: the address their own last mail in the thread went to, read from
   * their sent mail and never from anything someone else wrote.
   */
  to: formats.email().max(254).optional(),
  /** The thread's subject and the message the chaser answers, so it lands in the thread. */
  subject: z.string().trim().min(1).max(200).optional(),
  inReplyTo: z.string().trim().min(1).max(400).optional(),
  /** When their mail went, epoch ms, for the line that says how long it has been. */
  sentAt: z.number().int().positive().optional(),
});

/**
 * A chaser as stored: what was asked, and what only code writes on an errand watch as their taps
 * and sends go (core-build), so no model can name one (ae-room, AE159).
 */
const storedChaseSchema = askedChaseSchema.extend({
  /**
   * When they named `at` themselves ([Later], "nudge me Friday"), epoch ms (core-build, AE101):
   * on an errand watch their time wins over a promise's for the send it was named after.
   */
  namedAt: z.number().optional(),
  /** The latest chase time whose chaser went on their [Send] (core-build): never again. */
  sentFor: z.number().optional(),
  /**
   * A [Send] in hand (core-build, AE137): the chase time it sends for and when it was tapped.
   * A second tap for that time is refused while it is younger than `chaserClaimMs`, so two
   * taps send one mail; it lapses by time, so a crash or a take-back leaves nothing to undo.
   */
  sendClaim: z.strictObject({ for: z.number(), at: z.number() }).optional(),
});

/**
 * A reply watch as a plan's step may ask for one (`askedMonitorTargetSchema`): mail from someone.
 * A subject watch is asked for through `monitors-create` alone, so the two plan tools every turn
 * carries stay the size they were (R3CX2).
 */
const replyTargetSchema = z.strictObject({
  kind: z.literal("reply"),
  from: senderSchema,
  /** Only a reply in this thread counts, when they named one. */
  threadId: z.string().trim().min(1).max(200).optional(),
  /**
   * Whose mailbox it is read in: their Gmail, or their Outlook (wave 9, 9E, WA13). Left out, it
   * is Gmail's, as every watch made before was.
   */
  mailbox: z.enum(["google", "microsoft"]).optional(),
  chase: askedChaseSchema.optional(),
});

/**
 * Words a subject watch looks for in a new mail's subject (the subject watch, R7-12; acceptance run
 * 20, "an email with 'Apex Printers' in the subject"): their own words, matched whole and in their
 * order, folded as a sender's name is (`subjectMatches`). Checked in code and not as a pattern, as
 * `senderSchema` is.
 */
export const subjectWordsSchema = z
  .string()
  .trim()
  .min(2)
  .max(120)
  .refine(
    (value) => /[\p{L}\p{N}]/u.test(value),
    "Words the subject has in it."
  );

/**
 * What an alert reads out of the mail that set it off (R7-13): up to four things, in their own
 * words ("price", "delivery time"). A value is told only where the mail says it word for word
 * (`groundedPull`), and the alert's words are ours. Never an address or a link.
 */
export const pullSchema = z
  .array(
    z
      .string()
      .trim()
      .min(1)
      .max(40)
      .refine(
        (value) => /\p{L}/u.test(value) && !/[@:]|www\./iu.test(value),
        "A thing to read out, in a few words."
      )
      // Checked here, and said to a model without its bounds: `monitors-create` is on every turn.
      .meta({ minLength: undefined, maxLength: undefined })
  )
  .min(1)
  .max(4);

/**
 * A watch code made from a send that asked something (ae-r1, AE1): every reply placed on
 * positive proof (in the thread, our Message-ID in In-Reply-To or References, or a party's own
 * domain with an aligned DMARC pass), read by kind, until every To party has settled.
 */
const errandRecordSchema = z.strictObject({
  /** Our sent mail's real RFC Message-IDs, read back after each send (critic medium 12). */
  ours: z.array(z.string().trim().min(3).max(400)).min(1).max(6),
  parties: z.array(errandPartySchema).min(1).max(12),
  /** The subject our mail went under, so a reference of ours is never read as theirs. */
  subject: z.string().max(200).optional(),
  sentAt: z.number().int().positive(),
  /**
   * The one question the first send asked, in their own words, cleaned as a line quotes anything
   * (er-r56): what each answer is read against, and what the close and the trip day repeat. Gone
   * when the errand closes.
   */
  question: z.string().min(1).max(200).optional(),
});

/** An escalation's digest: 16 hex of the hash over everything its [Send it] sends (esc, EX5). */
const escalationDigestSchema = z.string().regex(/^[0-9a-f]{16}$/u);

/**
 * One escalation step done (esc, EX2; esc-windows, ESW6): which step, when, and a digest. A mail
 * step's is appended only by the settle of a send that went, its digest over what went; a portal
 * step's only by their own [I've lodged it], under the row's lock while the errand still stands at
 * that step, its digest over the step, its place and the tap's moment. Each once per digest, so a
 * settle tried again never climbs twice, and a second tap is kept out by the place check. A watch's
 * place on the ladder, and the next step's window, come from these.
 */
const escalationSentSchema = z.strictObject({
  rung: z.string().min(1).max(40),
  at: z.number().int().positive(),
  digest: escalationDigestSchema,
});

/**
 * The mail step [Escalate] drafted last (esc, EX5), exactly as it will arrive: the step and the
 * window it was drafted for (`anchor`), the address read from the organisation's own page (never a
 * model's), the subject, the words, the body framed for the recipient (any introduction and label
 * in), the thread and the mail it answers, and the digest over all of it that its [Send it] names.
 * Never shown again: each [Escalate] drafts afresh, so a newer draft makes an older [Send it] out of
 * date. `claimAt` is a [Send it] in hand, which lapses by time.
 */
const escalationDraftSchema = z.strictObject({
  rung: z.string().min(1).max(40),
  anchor: z.number().int().positive(),
  to: formats.email().max(254),
  subject: z.string().trim().min(1).max(200),
  words: z.string().min(1).max(3000),
  body: z.string().min(1).max(4000),
  threadId: z.string().trim().min(1).max(200).optional(),
  inReplyTo: z.string().trim().min(3).max(400).optional(),
  digest: escalationDigestSchema,
  claimAt: z.number().optional(),
});
export type ErrandEscalationDraft = z.infer<typeof escalationDraftSchema>;

/**
 * An errand's escalation on their taps (er-r56, plan round 6; esc, EX2): the steps done, a mail
 * step's once its mail went and a portal step's once they said they lodged it (ESW6), and the mail
 * step drafted last. A portal step's card stores nothing until that tap: shown is not lodged. A
 * record that does not read as this one (an earlier build's, which no running market ever wrote)
 * reads as `unreadable`, and no step is offered on that watch again: a place on the ladder that
 * cannot be read is never guessed.
 */
const escalationRecordSchema = z
  .strictObject({
    sent: z.array(escalationSentSchema).max(8),
    draft: escalationDraftSchema.optional(),
    unreadable: z.literal(true).optional(),
  })
  .catch({ sent: [], unreadable: true });

/**
 * The close-out an errand's close drafted (er-r56): code's own words to the parties that did not
 * give the answer, kept on the closed watch for its [Send it], which alone sends it, once.
 */
const closeOutRecordSchema = z.strictObject({
  to: z.array(formats.email().max(254)).min(1).max(12),
  subject: z.string().trim().min(1).max(200),
  words: z.string().min(1).max(2000),
  /**
   * The mail exactly as [Tell them it's sorted] showed it (er-ship, EI2): the words through the
   * third-party framing (an introduction for a first-time recipient, any output label), and when
   * it was shown, which its [Send it] names. Only that text goes, and only while framing the words
   * again still gives it.
   */
  shown: z
    .strictObject({
      body: z.string().min(1).max(4000),
      at: z.number().int().positive(),
    })
    .optional(),
  sentAt: z.number().int().positive().optional(),
  sendClaim: z.strictObject({ at: z.number() }).optional(),
});
export type ErrandCloseOut = z.infer<typeof closeOutRecordSchema>;

/** Every other kind a person may ask for (`askedMonitorKinds`), as each is asked for and stored. */
const askedOtherTargetSchemas = [
  z.strictObject({
    kind: z.literal("calendar"),
    calendarId: z.string().trim().min(1).max(200).default("primary"),
    eventId: z.string().trim().min(1).max(1024),
    /**
     * Whose calendar it is read in: their Google Calendar, or their Outlook calendar (F07, CWK7).
     * Left out, it is Google's, as every calendar watch made before this was.
     */
    mailbox: z.enum(["google", "microsoft"]).optional(),
  }),
  z.strictObject({
    kind: z.literal("page"),
    url: httpUrl,
    /** Words to look for. Left out, any change to the page's words counts. */
    watchFor: z.string().trim().min(2).max(80).optional(),
    when: z.enum(["appears", "disappears", "changes"]).default("changes"),
  }),
  z.strictObject({
    /** A fare on a Google Flights leg, read by our browser off its results page (decision WT2). */
    kind: z.literal("fare"),
    from: airport,
    to: airport,
    /** The dates it reads, soonest first: one date, or the next few of a weekday. */
    dates: z.array(formats.isoDate()).min(1).max(monitorLimits.fareDates),
    /** Every week on this day, 0 Sunday to 6 Saturday, so the dates move on as each goes by. */
    weekday: z.number().int().min(0).max(6).optional(),
    /** Back on this date, for a return. Only with one date. */
    returnOn: formats.isoDate().optional(),
    adults: z.number().int().min(1).max(9).default(1),
    cabin: z
      .enum(["economy", "premium_economy", "business", "first"])
      .default("economy"),
    maxStops: z.number().int().min(0).max(2).optional(),
    /** Tell them when the cheapest is under this, in minor units. Left out, a drop of 5% or more. */
    belowMinor: z.number().int().positive().optional(),
    currency: plannedCurrencySchema,
  }),
  z.strictObject({
    /** A time opening up on a booking page: a table, a showing, an appointment (decision WT3). */
    kind: z.literal("slot"),
    url: httpUrl,
    /** The times that would do, on a 24-hour clock. Empty, any time between `from` and `until`. */
    times: z.array(plannedClockSchema).max(8).default([]),
    from: plannedClockSchema.optional(),
    until: plannedClockSchema.optional(),
    /** The day, and how many, as the page is set to show them: for the alert's words. */
    date: formats.isoDate().optional(),
    party: z.number().int().min(1).max(30).optional(),
  }),
] as const;

/**
 * The kinds made elsewhere, by code (`filed`, `unconfirmed`) or by a tool of their own (`brief`,
 * `place`), as each is stored: never one a chain's watch step may ask for (`askedMonitorKinds`).
 */
const madeTargetSchemas = [
  z.strictObject({
    kind: z.literal("filed"),
    /** The filed item it follows, in `filed_items`, and mail filed later under its reference. */
    itemId: formats.uuid(),
    /**
     * A trip's dates and places changing (and a flight's check-in the day before, WT8), a bill's
     * due date coming up, or an order's delivery day (WT8).
     */
    watch: z.enum(["trip", "bill", "order"]),
  }),
  z.strictObject({
    /** A brief at a time of theirs: the morning, the working day, or the week (decision WT9). */
    kind: z.literal("brief"),
    brief: z.enum(["morning", "day", "week"]),
    /** Where they are, as their clock reads it. */
    at: plannedClockSchema,
    /** The days it goes, 0 Sunday to 6 Saturday. */
    days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
  }),
  z.strictObject({
    /**
     * Arriving at or leaving a place of theirs (wave 8, 8B, from 8E; GAP-34, LC-03, decisions AT9
     * and AT10): judged in code against the newest point of a live share, with a time that stands in
     * when they are not sharing. It only ever tells them, as every monitor does.
     */
    kind: z.literal("place"),
    place: placeSchema,
    on: z.enum(placeMoves),
    /** What to tell them, in their own words: "pick up the dry cleaning". */
    say: z.string().trim().min(1).max(160),
    /** "HH:MM" where they are: with no live share at this time, it goes anyway (LC-03's 6 pm). */
    fallbackAt: plannedClockSchema.optional(),
    /** The days it may go on, 0 Sunday to 6 Saturday; left out, any. */
    days: z.array(z.number().int().min(0).max(6)).min(1).max(7).optional(),
  }),
  z.strictObject({
    /**
     * A care reminder's occurrence nobody tapped (wave 9, 9A; F4, CR-01, decision CR7): quiet until
     * `by`, ended by a tap or by its person taking back that this watcher is told, and at `by`
     * with no tap, one line to the watcher. Made when the reminder goes, one a watcher.
     */
    kind: z.literal("unconfirmed"),
    reminderId: formats.uuid(),
    /** The occurrence, named by when it was due, and when it went: epoch ms. */
    dueAt: z.number().int().positive(),
    sentAt: z.number().int().positive(),
    by: z.number().int().positive(),
    /** Whose tap is awaited: the person the reminder went to. */
    subjectUserId: z.string().min(1).max(200),
  }),
] as const;

export const monitorTargetSchema = z.discriminatedUnion("kind", [
  priceTargetSchema,
  replyTargetSchema
    .extend({
      /**
       * Who it is from. Left out on a subject watch (R7-12), whose mail may come from anyone, them
       * included; a chaser and an errand watch are always from someone.
       */
      from: senderSchema.optional(),
      subject: subjectWordsSchema.optional(),
      pull: pullSchema.optional(),
      chase: storedChaseSchema.optional(),
      errand: errandRecordSchema.optional(),
      escalation: escalationRecordSchema.optional(),
      closeOut: closeOutRecordSchema.optional(),
    })
    .superRefine((target, issues) => {
      if (target.from === undefined && target.subject === undefined) {
        issues.addIssue({
          code: "custom",
          path: ["from"],
          message: "Say who the mail is from, or words in its subject.",
        });
      }
      const chaserOrErrand =
        target.chase !== undefined ||
        target.errand !== undefined ||
        target.escalation !== undefined ||
        target.closeOut !== undefined;
      if (target.from === undefined && chaserOrErrand) {
        issues.addIssue({
          code: "custom",
          path: ["from"],
          message: "A chaser or an errand watch is from someone.",
        });
      }
      // A chaser closes on a reply with no word, and an errand watch says its own lines: neither
      // would ever tell what it read out (round 7's cold check), so neither reads anything out.
      if (target.pull !== undefined && chaserOrErrand) {
        issues.addIssue({
          code: "custom",
          path: ["pull"],
          message: "A chaser or an errand watch reads nothing out.",
        });
      }
    }),
  ...askedOtherTargetSchemas,
  ...madeTargetSchemas,
]);
export type MonitorTarget = z.infer<typeof monitorTargetSchema>;

/**
 * What a model may say a watch is (`plan_errand`'s and `errand_update`'s watch step): the kinds a
 * person may ask for, and none of what only code writes, an errand watch's record (ae-r1, AE1) or
 * a chaser's taps and sends, so no model can name parties, Message-IDs or a chaser as sent. Both
 * tools carry it on every turn, so what a step could never hold stays off it (ae-room, AE159).
 */
export const askedMonitorTargetSchema = z.discriminatedUnion("kind", [
  priceTargetSchema,
  replyTargetSchema,
  ...askedOtherTargetSchemas,
]);

/** An alert that could not go yet (quiet hours, the day's cap), kept until it can. */
const pendingSchema = z.strictObject({
  key: z.string().min(1).max(200),
  text: z.string().min(1).max(1200),
  /** Epoch ms, when it was found. */
  at: z.number(),
  /** What the monitor becomes once this has gone. */
  ends: z.enum(["done", "expired", "failed"]).optional(),
  /** It is an alert about what was watched, and counts as one. */
  hit: z.boolean().optional(),
  /**
   * What it offers to do, bound to what it saw, so a held alert keeps its offer (WT4). Kept as
   * data and read back through `openOfferSchema` where it is used: the control plane's types read
   * this file, so it imports nothing that reads them.
   */
  offer: z.record(z.string(), z.unknown()).optional(),
  /** Its own buttons, by kind: a chaser's (WT6), or [Stop watching] under one that goes on. */
  taps: z.enum(["chase", "stop"]).optional(),
  /** What it becomes once said, when that is not done: a chaser waits on them (WT6). */
  waits: z.boolean().optional(),
  /**
   * An answer to a question they sent, which they asked us to watch for (ae-r1, critic medium 7):
   * our daily cap never holds it; quiet hours still do.
   */
  answer: z.boolean().optional(),
  /** A page change's before-and-after card, drawn when it goes, its words already cleaned (XH4). */
  card: z
    .strictObject({
      site: z.string().min(1).max(200),
      before: z.string().max(140).optional(),
      after: z.string().max(140).optional(),
    })
    .optional(),
});

/**
 * An errand chaser's draft as its line showed it (core-fix, AE144): the words, the address and the
 * mail they answer, and when the send they chase went, so a [Send] on that line sends exactly
 * that, to whom it showed, whatever a follow-up did to the chase since. Bare words are a draft an
 * earlier build of this branch wrote, before the address was kept with them.
 */
const shownDraftSchema = z.strictObject({
  words: z.string().max(2000),
  to: formats.email().max(254).optional(),
  subject: z.string().trim().min(1).max(200).optional(),
  inReplyTo: z.string().trim().min(1).max(400).optional(),
  sentAt: z.number().int().positive().optional(),
});

const errandChaserDraftSchema = z.union([
  z.string().max(2000),
  shownDraftSchema,
]);

export type ErrandChaserDraft = z.infer<typeof errandChaserDraftSchema>;

/** A stored draft read as its line showed it: bare words have no address (AE144). */
export const chaserDraftShownSchema = z.union([
  z
    .string()
    .max(2000)
    .transform((words): z.infer<typeof shownDraftSchema> => ({ words })),
  shownDraftSchema,
]);

/**
 * What the last check saw, per kind. Facts and digests, never a mail's body. A page keeps its
 * lines as digests, and the words of only its settled lines, each cleaned as an alert quotes it
 * (`shownWords`: no link, address or long number) and short, so a change can say what it said
 * before and what it says now (XH4). They go with the monitor, and with a forget.
 */
export const monitorStateSchema = z.strictObject({
  price: z
    .strictObject({
      firstMinor: z.number().int().nonnegative(),
      lastMinor: z.number().int().nonnegative(),
      currency: z.string().optional(),
      inStock: z.boolean().optional(),
      name: z.string().max(120).optional(),
    })
    .optional(),
  reply: z
    .strictObject({
      /** Epoch ms. Only mail after this counts. */
      since: z.number(),
      seen: z.array(z.string().max(200)).max(50),
      /**
       * The mailbox's change counter a reply watch or chaser has had everything up to, where its
       * mailbox is pushed (round 7, R7-3): a push look's batch from at or before it serves it, and a
       * poll at or past the mailbox's own counter reads nothing. An errand watch keeps its own in
       * `errand.historyId`.
       */
      historyId: z
        .string()
        .regex(/^\d{1,20}$/u)
        .optional(),
      /**
       * A chaser's own record: when it fired, the words it showed them (their mail-to-be, kept
       * only until it is sent or the watch ends), and how it closed (WT5, WT6).
       */
      chase: z
        .strictObject({
          firedAt: z.number().optional(),
          words: z.string().max(2000).optional(),
          closedBy: z.enum(["replied", "sent", "stopped"]).optional(),
          closedAt: z.number().optional(),
          /**
           * An errand chaser's draft, by the chase time it was written for (core-build, AE126), as
           * its line showed it (AE144), set once each and never taken back by a tap; gone once
           * that time's chaser went or the watch ends.
           */
          drafts: z
            .record(z.string().regex(/^\d{1,16}$/u), errandChaserDraftSchema)
            .optional(),
          /**
           * The latest chase time whose chaser line went to them (core-build, AE136), written after
           * it went, so a line held by quiet hours, the cap, a meeting or a failed send is tried
           * again with the same words. An errand watch's `firedAt`.
           */
          toldFor: z.number().optional(),
        })
        .optional(),
      /**
       * An errand watch's log (core-build, AE121): one reading per placed reply, by its line's key,
       * the mailbox counter its history read starts from, the newest placed reply's time, and when
       * its reads last went through or failed. Only looks write it, and only by set-if-absent, max
       * and union, so two looks over one mail agree. Purged when the watch ends (critic low 21). An
       * entry from an earlier build is dropped alone as it parses, the rest kept (AE155).
       */
      errand: z
        .object({
          readings: errandReadingsSchema
            .optional()
            // Only a log that is not a record at all reads as no readings: its outbound keys still
            // stand, so nothing is told twice.
            .catch(undefined),
          historyId: z
            .string()
            .regex(/^\d{1,20}$/u)
            .optional(),
          /** The newest placed reply's time, so `since` moves forward (AE8). */
          newestAt: z.number().optional(),
          /**
           * A provisional, sourced reading of the question from public sources (er-r56, plan round
           * 5), set once: its words (ours, checked against the source), the page and its site, what
           * it says to the question, and when a line or the card first showed it. Labelled
           * provisional wherever shown; the party's own answer governs.
           */
          provisional: z
            .strictObject({
              text: z.string().min(1).max(240),
              url: httpUrl,
              site: z.string().min(1).max(100),
              stance: z.enum(errandClaimStances).optional(),
              at: z.number(),
              toldAt: z.number().optional(),
            })
            .optional()
            .catch(undefined),
          /**
           * Its reads (AE96, AE60): when one last went through, when one last failed and why, and
           * when the run of failures since the last good read began. Parked is `failedAt > okAt`:
           * a fact, never a status, so their own pause is never mistaken for one (AE106).
           */
          read: z
            .strictObject({
              okAt: z.number().optional(),
              failedAt: z.number().optional(),
              failedSince: z.number().optional(),
              reason: z.enum(["connection", "read"]).optional(),
            })
            .optional(),
          /**
           * The escalation step whose offer line went (esc, EX6), by its step and window, written
           * by the look after the line went, the newest window kept: so the offer is said once,
           * and a later look neither says nor counts it again.
           */
          escalationOffered: z
            .strictObject({
              rung: z.string().min(1).max(40),
              anchor: z.number(),
            })
            .optional()
            .catch(undefined),
        })
        .optional(),
    })
    .optional(),
  calendar: z
    .strictObject({
      summary: z.string().max(200),
      start: z.string().max(64),
      end: z.string().max(64),
      location: z.string().max(300).optional(),
    })
    .optional(),
  page: z
    .strictObject({
      /** The settled lines: seen on two looks running, so a line that comes and goes is not one. */
      lines: z.array(z.number().int()).max(800),
      /** The settled lines' words, cleaned, in the same order, where a line had words to show. */
      said: z.array(z.string().max(140)).max(800).optional(),
      /** Every line the last look saw, so a change counts once it holds on a second look (XH4). */
      last: z.array(z.number().int()).max(800).optional(),
      present: z.boolean().optional(),
      title: z.string().max(120).optional(),
    })
    .optional(),
  filed: z
    .strictObject({
      /** The facts it last told them by, or was filed with, as written in the mail. */
      date: z.string().max(10).optional(),
      endDate: z.string().max(10).optional(),
      from: z.string().max(60).optional(),
      to: z.string().max(60).optional(),
      amount: z.string().max(40).optional(),
      /** A trip's last day to cancel free, as the mail wrote it (F08). */
      cancelBy: z.string().max(10).optional(),
      /** The cancel-by day a reminder already went for, so one goes once a day it is moved to. */
      cancelReminded: z.string().max(10).optional(),
      /** Filed items already taken into account, so a change is said once. */
      seen: z.array(z.string().max(64)).max(50),
      /** A bill's reminder went. */
      reminded: z.boolean().optional(),
    })
    .optional(),
  fare: z
    .strictObject({
      /** Per date read: the cheapest, as minor units, first and last seen, and last told. */
      dates: z
        .array(
          z.strictObject({
            date: formats.isoDate(),
            firstMinor: z.number().int().nonnegative(),
            lastMinor: z.number().int().nonnegative(),
            toldMinor: z.number().int().nonnegative().optional(),
            /** The airline and stops of the cheapest, as the page wrote them, cleaned. */
            airline: z.string().max(80).optional(),
            stops: z.string().max(40).optional(),
          })
        )
        .max(8),
      currency: z.string().optional(),
    })
    .optional(),
  slot: z
    .strictObject({
      /** The wanted times open on the last look, "HH:MM", and every time open there. */
      open: z.array(clockSchema).max(48),
      wanted: z.array(clockSchema).max(48),
      title: z.string().max(120).optional(),
    })
    .optional(),
  brief: z
    .strictObject({
      /** The day it last went, where they are, so it goes once a day. */
      lastDay: formats.isoDate().optional(),
      /** The meetings that brief named, so a [Prep] under it knows which (WT11). */
      meetings: z
        .array(
          z.strictObject({
            eventId: z.string().max(1024),
            start: z.string().max(64),
          })
        )
        .max(6)
        .optional(),
      /**
       * The replies owed that brief named, in its order, so a [Draft n] under it knows which
       * thread, in which mailbox (F63, CWK9). Ids only: no words of anyone's.
       */
      owed: z
        .array(
          z.strictObject({
            threadId: z.string().min(1).max(400),
            mailbox: z.enum(["google", "microsoft"]),
          })
        )
        .max(6)
        .optional(),
    })
    .optional(),
  /** How the price is read, once a look found it: its own markup, or a browser's page (WT1). */
  via: z.enum(["page", "browser"]).optional(),
  /** Which side of a place's edge they were last seen on, never where (AT9). */
  place: z.strictObject(placeStateSchema.shape).optional(),
  pending: pendingSchema.optional(),
  /**
   * Parked because their connection lapsed (ae-r2, AE60): the watch is `paused`, counts no
   * failure, keeps `reply.since`, and wakes when that provider is connected again. An errand
   * watch is never parked (core-build, AE124): its reads' failures are facts on its log
   * (`reply.errand.read`), and its status stays theirs. `read` and `tries` are only ever on a row
   * an earlier build of this branch wrote, read and never written now. Codes only.
   */
  parked: z
    .strictObject({
      reason: z.enum(["connection", "read"]),
      provider: z.enum(connectorProviders),
      at: z.number().int().nonnegative(),
      tries: z.number().int().positive().optional(),
    })
    .optional(),
});
export type MonitorState = z.infer<typeof monitorStateSchema>;

/**
 * The copy a monitor speaks in. Sentence case, short and warm, like the rest (WV1). `{{name}}` is
 * the product's own name everywhere in copy (`fillName`), so a thing watched is `{{item}}`.
 */
const copyText = z.string().min(1);

export const monitorCopySchema = z.strictObject({
  priceUnder: copyText.default(
    "{{item}} is {{price}} now, under your {{below}}."
  ),
  priceDrop: copyText.default("{{item}} dropped to {{price}} (was {{was}})."),
  restock: copyText.default("{{item}} is back in stock."),
  offerBuy: copyText.default(
    "Want me to get it? I'll check the total with you before anything's paid."
  ),
  offerBook: copyText.default(
    "Want me to book it? I'll check the details and price with you first."
  ),
  reply: copyText.default('{{from}} replied: "{{subject}}".'),
  replyNoSubject: copyText.default("{{from}} just replied."),
  replyMore: copyText.default("{{from}} replied, {{count}} new emails."),
  replyOffer: copyText.default("Want the gist?"),
  /**
   * A subject watch's alert (R7-12, R7-13), in fixed words: who sent it where their mail names
   * them, its subject, and each thing it was asked to read out, as the mail says it word for word.
   */
  subjectMail: copyText.default('New email from {{from}}: "{{subject}}".'),
  subjectMailNoName: copyText.default('New email: "{{subject}}".'),
  subjectMailMore: copyText.default(
    '{{count}} new emails with "{{words}}" in the subject. The latest: "{{subject}}".'
  ),
  pulledValue: copyText.default("{{field}}: {{value}}"),
  pulledMissing: copyText.default("Couldn't find in it: {{fields}}."),
  /** What it was asked to read out where the mail could not be checked in time (TKC13). */
  pulledUnchecked: copyText.default(
    "Couldn't check it just now for: {{fields}}. It's in your inbox."
  ),
  /**
   * An errand's replies (ae-r1, AE6), made from typed fields only. The one notifying
   * acknowledgement, with its reference and its promise on their clock where it had them.
   */
  errandAck: copyText.default(
    "{{who}} got it{{ref}}. They say an answer by {{due}} your time."
  ),
  errandAckNoDue: copyText.default(
    "{{who}} got it{{ref}}. I'll keep watching for their answer."
  ),
  errandRef: copyText.default(" (ref {{ref}})"),
  errandRefEnding: copyText.default(" (ref ending {{ref}})"),
  errandAnswer: copyText.default('{{who}} answered: "{{gist}}"'),
  errandAnswerNoGist: copyText.default(
    '{{who}} answered: "{{subject}}". Want the gist?'
  ),
  errandPartial: copyText.default(
    '{{who}} answered part of it: "{{gist}}". I\'m still watching for the rest.'
  ),
  errandNeedsYou: copyText.default(
    '{{who}} needs something from you: "{{gist}}"'
  ),
  errandDeclined: copyText.default(
    '{{who}} replied that they can\'t help: "{{gist}}"'
  ),
  errandBounce: copyText.default(
    "Your mail to {{who}} didn't get through, so they don't have it."
  ),
  /** From someone on the thread who is none of the people they wrote to (ae-fix, AE81). */
  errandSomeoneElse: copyText.default(
    '{{who}} also replied on the thread: "{{gist}}"'
  ),
  errandSomeoneElseNoGist: copyText.default(
    '{{who}} also replied on the thread: "{{subject}}".'
  ),
  /**
   * A mail claiming to be a party with none of the proof that places a reply (er-r4, EC3), which
   * asks them for something: told as not theirs, never relayed.
   */
  errandClaimed: copyText.default(
    "A mail claiming to be {{who}}, from a {{domain}} address, is asking you for something. It isn't from {{who}}'s own address, so I haven't treated it as theirs. Best not to reply to it or send it anything."
  ),
  /**
   * What the notify gate kept quiet since the last message (er-r4, EC2), riding the next line as
   * one more line where the case card could not show it.
   */
  errandRider: copyText.default("Also: {{items}}."),
  /** Never with a date (er-del, EL1): a promise other than the one told has its own line (EJ2). */
  errandRiderAck: copyText.default("{{who}} got it{{ref}}"),
  errandRiderAway: copyText.default("{{who}} sent an away notice"),
  errandRiderClaimed: copyText.default(
    "a mail claiming to be {{who}} came from a {{domain}} address, and I haven't treated it as theirs"
  ),
  errandRiderMore: copyText.default("{{count}} more"),
  /** The case card (er-r4, EC1): one row per party, drawn from the watch, never stored. */
  errandCardHeading: copyText.default('Your email: "{{subject}}"'),
  errandCardHeadingNoSubject: copyText.default("Your email"),
  errandCardTo: copyText.default("{{who}} (to)"),
  errandCardCc: copyText.default("{{who}} (cc)"),
  errandCardSent: copyText.default("sent, waiting"),
  errandCardAck: copyText.default("got it{{ref}}"),
  errandCardAckDue: copyText.default("got it{{ref}}, answer due {{due}}"),
  errandCardAway: copyText.default("away notice"),
  errandCardPartial: copyText.default('answered part: "{{gist}}"'),
  errandCardNeedsYou: copyText.default('needs something from you: "{{gist}}"'),
  errandCardPartialNoGist: copyText.default("answered part of it"),
  errandCardNeedsYouNoGist: copyText.default("needs something from you"),
  errandCardAnswered: copyText.default('answered: "{{gist}}"'),
  errandCardAnsweredNoGist: copyText.default("answered"),
  errandCardDeclined: copyText.default('can\'t help: "{{gist}}"'),
  errandCardDeclinedNoGist: copyText.default("can't help"),
  errandCardBounce: copyText.default("didn't get through"),
  errandCardOther: copyText.default("{{who}} also replied on the thread."),
  errandCardClaimed: copyText.default(
    "A mail claiming to be {{who}}, from a {{domain}} address: not treated as theirs."
  ),
  errandCardEnded: copyText.default("I've stopped watching this one."),
  /**
   * The provisional reading (er-r56, plan round 5): ours, sourced and labelled, riding the send's
   * reply, the card or the first acknowledgement; never a message of its own.
   */
  errandProvisional: copyText.default(
    "For now, not yet confirmed: {{text}} ({{site}}). I'll confirm with {{who}}."
  ),
  errandCardProvisional: copyText.default(
    "For now, not yet confirmed: {{text}} ({{site}})"
  ),
  /** The plain answer (er-r56): three sentences at most, the next step, and whose word it rests on. */
  /** One party's word: `{{gist}}` is the stance and the gist where the stance holds, else the gist (er-fix). */
  errandAnswerSaysOnly: copyText.default("{{who}} says{{gist}}."),
  /**
   * Agreement and difference (er-words, EH1): each party named with its own stance and its own
   * gist (`{{gist}}`, `{{otherGist}}`), then one short clause on agreement or whose word counts.
   */
  errandAnswerAgree: copyText.default(
    "{{who}} says{{gist}}, and {{other}} says{{otherGist}}, so they agree."
  ),
  errandAnswerDiffer: copyText.default(
    "{{who}} says{{gist}}, but {{other}} says{{otherGist}}; {{governs}}'s word is the one that counts, as {{why}}."
  ),
  errandAnswerDifferOpen: copyText.default(
    "{{who}} says{{gist}}, but {{other}} says{{otherGist}}, and I can't tell whose word counts here."
  ),
  /** Two parties by their own gists, where no stance holds (a part answer, a question in parts; er-fix). */
  errandAnswerEach: copyText.default(
    "{{who}} says{{gist}}, and {{other}} says{{otherGist}}."
  ),
  errandAnswerEachGoverns: copyText.default(
    "{{who}} says{{gist}}, and {{other}} says{{otherGist}}; {{governs}}'s word is the one that counts, as {{why}}."
  ),
  errandStanceYes: copyText.default("yes"),
  errandStanceNo: copyText.default("no"),
  errandStanceDepends: copyText.default("it depends"),
  errandNextDone: copyText.default("Nothing more to do: tap Done to close it."),
  errandNextDepends: copyText.default(
    "Check the condition fits you, then tap Done to close it."
  ),
  errandNextWriting: copyText.default(
    "Tap Done to close it, or ask me to get it from {{who}} in writing."
  ),
  errandNextWhich: copyText.default("Tell me which of them to check with."),
  errandNextRest: copyText.default(
    "Tap Done to close it, or ask me to get the rest from {{who}}."
  ),
  /** Never compared with the provisional reading: whether they saw it cannot be proven (EK1). */
  errandOnWord: copyText.default("On {{who}}'s word, {{date}}."),
  /** The close (er-r56): the errand done, one line of our own words, the watch and its chaser over. */
  /** `{{said}}` is the stance and the gist where the stance holds, else the gist alone (er-fix). */
  errandResolution: copyText.default(
    '"{{question}}": {{who}} said{{said}}, {{date}}.'
  ),
  errandResolutionNoQuestion: copyText.default(
    "{{who}} said{{said}}, {{date}}."
  ),
  errandClosed: copyText.default(
    "Closed {{handle}}. {{resolution}} I've stopped watching for replies."
  ),
  errandCloseGone: copyText.default("That one's already closed."),
  errandCloseOutSubject: copyText.default("Re: {{subject}}"),
  errandCloseOutWords: copyText.default(
    "Hello,\n\nThank you. This is now sorted: {{who}} answered on {{date}}, so nothing more is needed on this.\n\nKind regards"
  ),
  /**
   * A part answer, or a reply to a question in parts (er-ship, EI4): never "answered", what they
   * said instead. `{{gist}}` is `: "their words"`, or nothing where no gist was written.
   */
  errandCloseOutWordsSaid: copyText.default(
    "Hello,\n\nThank you. This is now sorted: {{who}} replied on {{date}}{{gist}}, so nothing more is needed on this.\n\nKind regards"
  ),
  /** `{{words}}` is the mail exactly as it would go (er-ship, EI2): any introduction and label in. */
  errandCloseOutAsk: copyText.default(
    "This would go to {{to}}:\n\n{{words}}\n\nTap Send it to send exactly this."
  ),
  errandCloseOutSent: copyText.default("Sent to {{to}}."),
  /** [Send it] under a close-out shown before what would go changed, or naming none (EI2). */
  errandCloseOutOutOfDate: copyText.default(
    "What would go has changed since I showed it, so I haven't sent anything. Tap Tell them it's sorted to see it again."
  ),
  /** The close-out holds a detail they asked to keep out (EI2): nothing shown, nothing sent. */
  errandCloseOutKeptOut: copyText.default(
    "That would share something you asked me to keep out, so I haven't drafted it or sent anything."
  ),
  /** Escalation is off where the watch runs (er-ship, EI1; esc, EX7): an old tap sends nothing. */
  errandEscalationOff: copyText.default(
    "Escalating isn't available yet, so I haven't drafted or sent anything."
  ),
  /**
   * The step offered on a line of its own (esc, EX6), once per step and window, only where the
   * window passed with nothing in the log but automatic receipts and the look's own read went
   * through. `{{date}}` is the day of the email the window counts from (the proof's anchor: their
   * last send that asked it, or the last step's mail), named as that email and never as when they
   * last wrote, since a chaser or any other send that asks nothing never moves it (esc, EX12).
   * `{{receipts}}` is `errandEscalationReceipts` where any came after that email, else nothing. A
   * portal step has words of its own (`errandEscalationOfferPortal`): its tap shows a link and text
   * to paste, never a mail. The organisation is `{{organisation}}` in every escalation text, never
   * `{{name}}`, which is the product's own name in all copy and filled before these are
   * (`monitorCopyOf`; esc, EX10).
   */
  errandEscalationOffer: copyText.default(
    "I haven't seen an answer from {{organisation}} to your email of {{date}}{{receipts}}. The next step is {{who}}: tap Escalate to see the mail first, and nothing goes without your yes."
  ),
  errandEscalationOfferPortal: copyText.default(
    "I haven't seen an answer from {{organisation}} to your email of {{date}}{{receipts}}. The next step is {{who}}: tap Escalate for its link and the text to paste in, and you fill in the form and submit it yourself there."
  ),
  errandEscalationReceipts: copyText.default(", only automatic replies"),
  /**
   * The mail, in code's words (er-r56; esc, EX5): said only where the log holds nothing but receipts,
   * so "I have not had an answer" is never said after a refusal or any other reply. `{{steps}}` is
   * each earlier step whose mail went or which they lodged (`errandEscalationStep`), and
   * `{{closing}}` their own line above the sign-off (`errandEscalationClosing`, ESW12).
   */
  errandEscalationWords: copyText.default(
    'Hello,\n\nI wrote to {{organisation}} on {{first}} asking: "{{question}}"{{ref}}.{{promise}}{{steps}} I have not had an answer to it.\n\n{{rule}}I\'m raising it with you as the next step. Please reply with an answer to my question.\n\n{{closing}}\n\nKind regards'
  ),
  /**
   * With no stored question (er-words, EH4): what the mail was about, by its subject where it had
   * one, and never the subject dressed as their question.
   */
  errandEscalationWordsAbout: copyText.default(
    "Hello,\n\nI wrote to {{organisation}} on {{first}}{{about}}{{ref}}.{{promise}}{{steps}} I have not had an answer.\n\n{{rule}}I'm raising it with you as the next step. Please reply to my email with an answer.\n\n{{closing}}\n\nKind regards"
  ),
  /**
   * The person's own closing line on every escalation's words, a mail's or a portal's text to paste
   * (the founder, 2026-11-27; ESW12), in place of the opening introduction other mail to a new
   * recipient carries: true because they approve these exact words before anything goes (EX5).
   */
  errandEscalationClosing: copyText.default(
    "I wrote this with help from an AI assistant and checked it before sending."
  ),
  errandEscalationAbout: copyText.default(' about "{{subject}}"'),
  errandEscalationRef: copyText.default(" (your reference {{ref}})"),
  errandEscalationPromise: copyText.default(
    " The answer was promised by {{promised}}."
  ),
  /** An earlier step whose mail went (esc, EX2), by the step's own name and the day it went. */
  errandEscalationStep: copyText.default(
    " I raised it with {{who}} on {{date}}."
  ),
  errandEscalationRule: copyText.default("{{rule}} asks {{asks}}. "),
  /**
   * The draft card (esc, EX5): the address, the subject and the mail exactly as it will arrive, any
   * market's label in (an escalation's mail opens with no introduction, ESW12), and the one line
   * saying what code cannot see (an outside review's last risk): a reply from somewhere else is theirs to know of.
   */
  errandEscalationAsk: copyText.default(
    "Ready for {{who}}, at {{to}} (from {{site}}'s own page).\n\nSubject: {{subject}}\n\n{{body}}\n\nI only see replies in this email thread or from {{organisation}}'s own addresses, so send it only if no answer has reached you another way. Nothing goes without your yes: tap Send it to send exactly this."
  ),
  /** A portal step's card (EX2): its link and the text to paste, and its [I've lodged it] (ESW6). */
  errandEscalationPortal: copyText.default(
    "Next is {{who}}: {{url}}\n\nHere's the text to paste in:\n\n{{words}}\n\nYou fill in the form and submit it yourself there; I haven't sent anything. Once you have, tap I've lodged it."
  ),
  /**
   * Their [I've lodged it] under a portal step's card (ESW6): their word that they filed it, kept as
   * the step done on that day, from which the next step's window runs. Nothing was sent.
   */
  errandEscalationLodged: copyText.default(
    "Noted: you lodged it with {{who}} on {{date}}."
  ),
  /**
   * After a step is done, where the next one is given only on their choice (ESW7): a tribunal's or a
   * commission's, which no look ever offers. One sentence after the step's own line.
   */
  errandEscalationFurther: copyText.default(
    "If it isn't sorted and you want to take it further yourself, tap Take it further."
  ),
  /**
   * [Take it further] (ESW7; the draft's section 9, point 3): the official link and plain words only,
   * with nothing drafted for a tribunal or a commission until counsel says otherwise.
   */
  errandEscalationChoice: copyText.default(
    "The next step is {{who}}: {{url}}\n\nFiling there is yours to decide and to do yourself. I haven't drafted or sent anything for it."
  ),
  errandEscalationNoAddress: copyText.default(
    "I couldn't find {{who}}'s address on {{organisation}}'s own page, so I haven't drafted anything."
  ),
  errandEscalationGone: copyText.default(
    "There's nothing to escalate on that one now."
  ),
  /**
   * Anything but a receipt in the log, or new mail the last-moment read places on the errand (esc,
   * EX1, EX4): one line, whoever it is from and whatever it says.
   */
  errandEscalationComeIn: copyText.default(
    "Something has come in on this since, so I haven't sent anything."
  ),
  /** Their mailbox could not be read whole just now (esc, EX4): nothing is sent on a stale look. */
  errandEscalationUnchecked: copyText.default(
    "I couldn't check your mail just now, so I haven't sent anything. Try again in a little while."
  ),
  errandEscalationStopped: copyText.default(
    "I'm no longer watching that one, so I haven't sent anything."
  ),
  errandEscalationSent: copyText.default("Sent to {{to}}."),
  /**
   * [Send it] under a draft that is not the one standing, or naming none, or whose mail would no
   * longer be what it showed (er-words, EH2; esc, EX5): nothing went.
   */
  errandEscalationOutOfDate: copyText.default(
    "That draft is out of date, so I haven't sent anything. Tap Escalate to see it as it stands now."
  ),
  buttonDone: copyText.default("Done, close it"),
  buttonTellSorted: copyText.default("Tell them it's sorted"),
  buttonEscalate: copyText.default("Escalate"),
  buttonSendIt: copyText.default("Send it"),
  buttonLodged: copyText.default("I've lodged it"),
  buttonFurther: copyText.default("Take it further"),
  /** On a send's card (ae-r1, critic medium 9): the watch its yes agrees to, or why there is none. */
  errandWatchLine: copyText.default(
    "I'll watch for their replies (Spam too) until it's answered."
  ),
  errandWatchFull: copyText.default(
    "I can't watch for their replies: you have {{count}} things watched already."
  ),
  calendarMoved: copyText.default(
    "Heads up: {{summary}} moved from {{was}} to {{now}}."
  ),
  calendarPlace: copyText.default(
    "Heads up: {{summary}} is now at {{location}}."
  ),
  calendarGone: copyText.default(
    "Heads up: {{summary}} isn't on your calendar any more."
  ),
  pageAppears: copyText.default('"{{phrase}}" just showed up on {{site}}.'),
  pageDisappears: copyText.default('"{{phrase}}" is gone from {{site}}.'),
  pageChanged: copyText.default("{{site}} just changed."),
  pageChangedLine: copyText.default('{{site}} just changed: "{{line}}"'),
  /** A line that held on two looks, with the one it replaced (XH4). */
  pageChangedFrom: copyText.default(
    '{{site}} changed: it now says "{{after}}" where before it said "{{before}}".'
  ),
  /** After the first change, when more held at once. */
  pageMoreChanges: copyText.default("{{count}} more lines changed with it."),
  /** The before-and-after card's two labels (XH4). */
  cardBefore: copyText.default("Before"),
  cardNow: copyText.default("Now"),
  /** After an alert that ends it, so they know nothing more is coming. */
  doneNote: copyText.default("I've stopped watching it now."),
  cantRead: copyText.default(
    "I couldn't read {{site}} for a while, so I've stopped watching it. Send it again if you still want it watched."
  ),
  /** `{{account}}`: the account the watch reads, Google or Outlook (OLK29). */
  cantReadMail: copyText.default(
    "I couldn't check your {{what}} for a while, so I've stopped watching for {{label}}. Reconnect {{account}} and ask again if you still want it."
  ),
  expired: copyText.default(
    "I've stopped watching {{label}}, it's been {{days}} days. Say if you want me to keep going."
  ),
  listNone: copyText.default("Nothing's being watched right now."),
  listHead: copyText.default("Here's what I'm watching:"),
  listLine: copyText.default("{{n}}. {{label}} ({{every}})"),
  listFoot: copyText.default(
    'Say "stop watching" and which one to end it, or "stop all monitors".'
  ),
  hourly: copyText.default("hourly"),
  everyMinutes: copyText.default("every {{minutes}} min"),
  daily: copyText.default("daily"),
  pausedTag: copyText.default("paused"),
  stoppedAll: copyText.default("Done, I've stopped watching all {{count}}."),
  stoppedOne: copyText.default("Done, I've stopped watching {{label}}."),
  stoppedNone: copyText.default("Nothing was being watched."),
  /** A filed trip changed (AM14). `{{changes}}` is each change, in `filedChange`'s words. */
  filedChanged: copyText.default(
    "Heads up: your {{item}} changed: {{changes}}."
  ),
  filedChange: copyText.default("{{what}} {{now}} (was {{was}})"),
  filedWhatDate: copyText.default("now on"),
  filedWhatEnd: copyText.default("back on"),
  filedWhatFrom: copyText.default("from"),
  filedWhatTo: copyText.default("to"),
  /** A filed bill, the day before it is due. */
  filedBillDue: copyText.default("Reminder: your {{item}} is due {{when}}."),
  filedDueToday: copyText.default("today"),
  filedDueTomorrow: copyText.default("tomorrow, {{date}}"),
  filedDueOn: copyText.default("on {{date}}"),
  /** A flight filed from their mail, the day before it (WT8). */
  filedCheckIn: copyText.default(
    "Your {{item}} is tomorrow{{when}}. Check-in is usually open by now."
  ),
  /** A trip filed from their mail, before its last day to cancel free (F08). */
  filedCancelBy: copyText.default(
    "Heads up: you can cancel your {{item}} free until {{when}}."
  ),
  /** An order filed from their mail, on the day it is due to arrive (WT8). */
  filedArrives: copyText.default("Your {{item}} is due to arrive today."),
  /** In the list, beside a trip or bill followed from their mail. */
  filedTag: copyText.default("from your email"),
  /** In the list, beside a care reminder's missed-tap watch (9A, CR7). */
  unconfirmedTag: copyText.default("as you both agreed"),
  cantReadFiled: copyText.default(
    "I couldn't check on {{label}} for a while, so I've stopped following it."
  ),
  /** A fare under their line, or down 5% or more (WT2). `{{who}}` is `fareWho`, or nothing. */
  fareUnder: copyText.default(
    "{{route}} on {{date}} is {{price}} now{{who}}, under your {{below}}."
  ),
  fareDrop: copyText.default(
    "{{route}} on {{date}} dropped to {{price}}{{who}} (was {{was}})."
  ),
  fareWho: copyText.default(" ({{airline}}, {{stops}})"),
  fareOffer: copyText.default(
    "Want me to take it to the step before payment? I'll check the total with you first."
  ),
  /** A time opening up on a booking page (WT3). `{{for}}` is `slotFor`, or nothing. */
  slotOpen: copyText.default("{{times}} just opened up on {{site}}{{for}}."),
  slotFor: copyText.default(" ({{what}})"),
  slotParty: copyText.default("for {{count}}"),
  slotOffer: copyText.default(
    "Want me to book it? I'll check the details with you first."
  ),
  /**
   * The button under an alert that offers to act: one tap, bound to the total it saw (WT4). It
   * says a yes the offer reads in code as it reads the same words typed (CC1, LM10).
   */
  buttonGoAhead: copyText.default("Yes, go ahead"),
  buttonStop: copyText.default("Stop watching"),
  /** A chaser (GAP-56, WT5 and WT6). */
  chaseHead: copyText.default(
    "{{who}} hasn't replied{{about}} since you wrote on {{since}}."
  ),
  chaseHeadNoDate: copyText.default("{{who}} hasn't replied{{about}}."),
  chaseAbout: copyText.default(" about {{about}}"),
  chaseDraft: copyText.default("Here's a nudge, ready to go to {{to}}:"),
  chaseNoDraft: copyText.default(
    "Want me to write {{who}} a nudge? Say the word and I'll show it to you first."
  ),
  buttonSend: copyText.default("Send"),
  buttonEdit: copyText.default("Edit"),
  buttonLater: copyText.default("Later"),
  chaseSent: copyText.default("Sent to {{to}}."),
  chaseRepliedMeanwhile: copyText.default(
    "{{who}} replied after all, so I didn't send it."
  ),
  chaseEditAsk: copyText.default(
    "Sure, what should I change? I'll show you the new one before anything goes."
  ),
  chaseLaterAsk: copyText.default(
    "When should I bring it back? Tap one, or tell me a time."
  ),
  buttonTomorrow: copyText.default("Tomorrow 9am"),
  buttonInThreeDays: copyText.default("In 3 days"),
  chaseLaterSet: copyText.default("Okay, I'll bring it back {{when}}."),
  chaseGone: copyText.default("That one's already settled."),
  /** [Send] on a chaser a newer draft has replaced (core-fix, AE144): nothing went. */
  chaseOutOfDate: copyText.default(
    "That nudge is out of date, so I didn't send it. There's a newer one for {{to}}."
  ),
  /** [Send] on a chaser whose watch they stopped in its 20 s (AE150): nothing went. */
  chaseStopped: copyText.default("Stopped, so I didn't send it."),
  chaseSendFailed: copyText.default(
    "That didn't send, and nothing went to {{to}}. Want me to try again?"
  ),
  /**
   * [Send] whose answer was lost (ONP10): it may have gone. It waits on their tap again, words and
   * all, and nothing of ours sends it by itself.
   */
  chaseSendUnknown: copyText.default(
    "I couldn't tell whether that went to {{to}}, so it may have. Check your sent mail first: I won't send it again unless you tap Send."
  ),
  /** An errand's close-out whose answer was lost (ONP10): it may have gone. */
  errandCloseOutUnknown: copyText.default(
    "I couldn't tell whether that went to {{to}}, so it may have. Check your sent mail first: I won't send it again unless you tap Send it."
  ),
  /** An escalation whose answer was lost (ONP10): it may have gone. */
  errandEscalationUnknown: copyText.default(
    "I couldn't tell whether that went to {{to}}, so it may have. Check your sent mail first: I won't send it again unless you tap Send it."
  ),
  /** A brief (WT9). Each part has a heading, and a part with nothing in it is left out. */
  briefMorning: copyText.default("Good morning. Here's {{day}}:"),
  /** The morning's weather line (8B, AT8): figures only, as the weather search gave them. */
  briefWeather: copyText.default("Weather in {{city}}: {{weather}}."),
  briefDay: copyText.default("Your day, {{day}}:"),
  briefWeek: copyText.default("Your week, {{range}}:"),
  briefClear: copyText.default(
    "A clear {{day}}: no meetings, nothing owed and nothing due."
  ),
  briefMeetings: copyText.default("Meetings"),
  briefOwed: copyText.default("Replies you owe"),
  briefChasers: copyText.default("Chasers due today"),
  briefReplied: copyText.default("They replied"),
  briefDeals: copyText.default("Deals that moved"),
  briefDue: copyText.default("Due"),
  briefWatching: copyText.default("Watching"),
  briefDone: copyText.default("Done"),
  briefSlipped: copyText.default("Slipped"),
  briefMore: copyText.default("and {{count}} more"),
  buttonPrep: copyText.default("Prep {{n}}"),
  /** A reply they owe, drafted in their own voice on a tap (F63, CWK9). */
  buttonDraft: copyText.default("Draft {{n}}"),
  briefDraftTag: copyText.default("[Draft {{n}}]"),
  /** How often, in the list, for what goes every few hours and for a brief. */
  everyHours: copyText.default("every {{hours}} hours"),
  briefTag: copyText.default("{{days}} at {{time}}"),
  weekdays: copyText.default("weekdays"),
  everyDay: copyText.default("every day"),
  waitingTag: copyText.default("waiting on you"),
  /** A place reminder (AT9): arriving, leaving, or the time standing in when they aren't sharing. */
  placeArrived: copyText.default("You're at {{place}}: {{say}}"),
  placeLeft: copyText.default("Leaving {{place}}: {{say}}"),
  placeFallback: copyText.default(
    "It's {{time}} and I can't see where you are, so: {{say}}"
  ),
  placeArriveTag: copyText.default("when you get to {{place}}"),
  placeLeaveTag: copyText.default("when you leave {{place}}"),
  placeFallbackTag: copyText.default(", or at {{time}}"),
});
export type MonitorCopy = z.infer<typeof monitorCopySchema>;

/** Days a monitor runs for: what they said, inside the limits. */
export function monitorDays(asked: number | undefined) {
  if (asked === undefined || !Number.isFinite(asked)) {
    return monitorLimits.defaultDays;
  }
  return Math.min(monitorLimits.maxDays, Math.max(1, Math.round(asked)));
}

/**
 * How often, in minutes: hourly unless they asked for something else. Faster than hourly needs
 * their yes (`fasterAgreed`), and never goes under the floor. Slower is always fine.
 */
export function monitorEveryMinutes(input: {
  readonly asked?: number | undefined;
  readonly fasterAgreed: boolean;
}) {
  const asked = input.asked ?? monitorLimits.defaultEveryMinutes;
  if (!Number.isFinite(asked)) return monitorLimits.defaultEveryMinutes;
  const rounded = Math.round(asked);
  if (rounded < monitorLimits.defaultEveryMinutes && !input.fasterAgreed) {
    return monitorLimits.defaultEveryMinutes;
  }
  return Math.min(
    monitorLimits.slowestEveryMinutes,
    Math.max(monitorLimits.fastestWithYesMinutes, rounded)
  );
}

/** How often a kind looks when they asked for nothing else: a fare every two hours (WT2). */
export function defaultEveryMinutes(kind: MonitorKind) {
  return kind === "fare"
    ? monitorLimits.fareEveryMinutes
    : monitorLimits.defaultEveryMinutes;
}

/** Whether checking this often is faster than the default, and so needs their yes first. */
export function needsFasterYes(asked: number | undefined) {
  return (
    asked !== undefined &&
    Number.isFinite(asked) &&
    Math.round(asked) < monitorLimits.defaultEveryMinutes
  );
}

/** The site a fare watch reads: Google Flights' own results pages (WT2). */
const fareHost = "google.com";

/**
 * The host a monitor reads, for the per-site limit. Mail, calendar, filed mail and briefs read no
 * site; a fare reads Google Flights, under one budget with every other read of it (MN4).
 */
export function monitorHost(target: MonitorTarget) {
  if (target.kind === "fare") return fareHost;
  if (
    target.kind !== "price" &&
    target.kind !== "page" &&
    target.kind !== "slot"
  ) {
    return undefined;
  }
  try {
    return new URL(target.url).hostname.toLowerCase().replace(/^www\./u, "");
  } catch {
    return undefined;
  }
}
