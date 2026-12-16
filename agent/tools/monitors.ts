/**
 * Monitors and standing orders, as the model sets them up, lists them and stops them (wave 4, E,
 * decisions MN1 to MN9; wave 7, 7C, WT1 to WT14). Setting one up looks once, now, through the same
 * gated read the sweep uses, so the person hears what it sees today ("it's $349 now", "from ₹42,021
 * on Fri, Dec 4", "6:30 and 10:15 are open") and a page with no price, a fare page that will not
 * read, or an event that is not there is said at once and not found out in six hours. A monitor
 * only ever tells them: an offer to buy or book is a question in its alert, bound to what it saw,
 * and their yes reaches the job that does it, which asks again bound to the exact amount. A chaser
 * (a reply watch with a deadline) drafts a nudge when its time comes and sends it only on their tap.
 */
import { randomUUID } from "node:crypto";
import { defineDynamic } from "eve/tools";
import type { ToolContext } from "eve/tools";
import { z } from "zod";
import { formats } from "@core/ports/formats";
import { currencyOfCountry } from "@core/browser/market-search";
import { BrowserRefusedError } from "@core/ports/browser";
import {
  expiresAtFor,
  firstCheckAt,
  localDay,
  nextBriefAt,
} from "@core/monitors/cadence";
import { addressIn, chaseAt, nameIn, unansweredOf } from "@core/monitors/chase";
import type { ThreadMessage } from "@core/monitors/chase";
import {
  calendarBaseline,
  fromMatches,
  judgePage,
  judgePrice,
  shownWords,
} from "@core/monitors/check";
import { appCatalogue } from "@config/settings";
import { fareDatesFrom, judgeFare, nextWeekdays } from "@core/monitors/fare";
import {
  askedMonitorKinds,
  clockSchema,
  defaultEveryMinutes,
  monitorDays,
  monitorEveryMinutes,
  monitorHost,
  monitorLimits,
  monitorTargetSchema,
  needsFasterYes,
  plannedClockSchema,
  pullSchema,
  subjectWordsSchema,
} from "@core/monitors/model";
import type { MonitorState, MonitorTarget } from "@core/monitors/model";
import { judgeSlot } from "@core/monitors/slot";
import {
  briefShown,
  clockShown,
  everyShown,
  listText,
  siteOf,
  timeShown,
} from "@core/monitors/words";
import { helpCopySchema } from "@core/proactive/help";
import { priceText } from "@core/turn/disclosure";
import { fillName } from "@core/turn/entry";
import { personZone } from "@core/turn/timezone/person";
import { scanForCards } from "@core/safety/card-guard";
import { asUntrustedData } from "@core/safety/untrusted";
import { db } from "@db";
import {
  createMonitor,
  listMonitors,
  setErrandChaseAt,
  setMonitorStatus,
  settleMonitor,
  stopAllMonitors,
} from "@db/services/monitors";
import { readConversationForProactive } from "@db/services/proactive";
import { ensureScope } from "@db/services/scope";
import { productionComposition } from "@compose/production";
import { readHeldBack } from "@core/browser/domains";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { turnPrompts } from "@agent/lib/registry/turn";
import { sendOwed } from "@agent/lib/messaging/delivery";
import {
  noteConnectorRead,
  notePageRead,
  slotApproval,
} from "@agent/lib/messaging/taint";
import { noteScreen } from "@agent/lib/messaging/screen";
import { auditLater, logFailure } from "@agent/lib/messaging/trace";
import { scheduleOwner } from "@agent/lib/schedules/tools";
import { holdsOrUnknown } from "@agent/lib/tool-scope";
import { resolveTurnRouting } from "@agent/lib/turn-routing";
import { turnStack } from "@agent/lib/turn-stack";
import {
  connectionOwner,
  heldConnectionOf,
  withConnectedAccount,
} from "@agent/lib/google-workspace/client";
import { asConnectorRead } from "@agent/lib/google-workspace/read";
import { searchTerm, within, workMailboxOf } from "@agent/lib/work/mailbox";
import { isErrandWatch } from "@agent/lib/monitors/errand";
import { monitorCopyOf } from "@agent/lib/monitors/switch";
import {
  priceSeenInBrowser,
  priceSeenOf,
  readFareDate,
  readSlotPage,
  readWatchedPage,
  watchedMailQuery,
} from "@agent/lib/monitors/read";
import { prepBriefFor } from "@agent/lib/proactive/prep";
import {
  pushedMailboxOf,
  wakesWithinSeconds as wakesWithin,
} from "@agent/lib/mail-push/batch";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

const monitorsUpdateWords = toolWords("tool/monitors-update");
const briefsSetWords = toolWords("tool/briefs-set");
const prepBriefWords = toolWords("tool/prep-brief");
const chasersFindWords = toolWords("tool/chasers-find");

const isoDate = formats.isoDate();
const dayMs = 24 * 60 * 60_000;
/** The words `monitors-create` and its parameters are given in, from its seed (R7-14). */
const createWords = toolWords("tool/monitors-create");

const createInputSchema = z
  .object({
    kind: z.enum(askedMonitorKinds).describe(createWords.parameter("kind")),
    label: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .describe(createWords.parameter("label")),
    url: z.url().max(2000).optional().describe(createWords.parameter("url")),
    belowMinor: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(createWords.parameter("belowMinor")),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/u)
      .optional(),
    restock: z.boolean().optional().describe(createWords.parameter("restock")),
    from: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .optional()
      .describe(createWords.parameter("from")),
    // Checked as stored, and said to the model without the bounds its words give (R3CX2, R7-14):
    // every turn carries this tool.
    subject: subjectWordsSchema
      .meta({ minLength: undefined, maxLength: undefined })
      .optional()
      .describe(createWords.parameter("subject")),
    pull: pullSchema
      .meta({ minItems: undefined, maxItems: undefined })
      .optional()
      .describe(createWords.parameter("pull")),
    threadId: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe(createWords.parameter("threadId")),
    chaseBy: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/u)
      .meta({ pattern: undefined })
      .optional()
      .describe(createWords.parameter("chaseBy")),
    chaseAfterDays: z
      .number()
      .min(0.5)
      .max(30)
      .optional()
      .describe(createWords.parameter("chaseAfterDays")),
    about: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .optional()
      .describe(createWords.parameter("about")),
    eventId: z
      .string()
      .trim()
      .min(1)
      .max(1024)
      .optional()
      .describe(createWords.parameter("eventId")),
    calendarId: z.string().trim().min(1).max(200).optional(),
    watchFor: z
      .string()
      .trim()
      .min(2)
      .max(80)
      .optional()
      .describe(createWords.parameter("watchFor")),
    when: z.enum(["appears", "disappears", "changes"]).optional(),
    origin: z
      .string()
      .regex(/^[A-Za-z]{3}$/u)
      .meta({ pattern: undefined })
      .optional()
      .describe(createWords.parameter("origin")),
    destination: z
      .string()
      .regex(/^[A-Za-z]{3}$/u)
      .meta({ pattern: undefined })
      .optional()
      .describe(createWords.parameter("destination")),
    dates: z
      .array(isoDate)
      .min(1)
      .max(monitorLimits.fareDates)
      .optional()
      .describe(createWords.parameter("dates")),
    weekday: z
      .number()
      .int()
      .min(0)
      .max(6)
      .optional()
      .describe(createWords.parameter("weekday")),
    weeks: z
      .number()
      .int()
      .min(1)
      .max(monitorLimits.fareDates)
      .optional()
      .describe(createWords.parameter("weeks")),
    returnOn: isoDate.optional().describe(createWords.parameter("returnOn")),
    adults: z.number().int().min(1).max(9).optional(),
    cabin: z
      .enum(["economy", "premium_economy", "business", "first"])
      .optional(),
    maxStops: z.number().int().min(0).max(2).optional(),
    times: z
      .array(plannedClockSchema)
      .max(8)
      .optional()
      .describe(createWords.parameter("times")),
    fromTime: plannedClockSchema
      .optional()
      .describe(createWords.parameter("fromTime")),
    untilTime: plannedClockSchema
      .optional()
      .describe(createWords.parameter("untilTime")),
    date: isoDate.optional().describe(createWords.parameter("date")),
    party: z.number().int().min(1).max(30).optional(),
    everyMinutes: z
      .number()
      .int()
      .min(1)
      .max(1440)
      .optional()
      .describe(createWords.parameter("everyMinutes")),
    days: z
      .number()
      .int()
      .min(1)
      .max(monitorLimits.maxDays)
      .optional()
      .describe(createWords.parameter("days")),
    keepGoing: z
      .boolean()
      .optional()
      .describe(createWords.parameter("keepGoing")),
    evenAtNight: z
      .boolean()
      .optional()
      .describe(createWords.parameter("evenAtNight")),
    offer: z
      .enum(["none", "buy", "book"])
      .optional()
      .describe(createWords.parameter("offer")),
  })
  .superRefine((input, issues) => {
    const need = (field: keyof typeof input, why: string) => {
      if (input[field] === undefined) {
        issues.addIssue({ code: "custom", path: [field], message: why });
      }
    };
    if (
      input.kind === "price" ||
      input.kind === "page" ||
      input.kind === "slot"
    ) {
      need("url", "This monitor needs the page's address.");
    }
    // An email from someone, or with words in its subject (R7-12); a chaser is always someone's.
    if (input.kind === "reply" && input.subject === undefined) {
      need("from", "Say whose email to watch for, or words in its subject.");
    }
    if (
      input.kind === "reply" &&
      (input.chaseBy !== undefined || input.chaseAfterDays !== undefined)
    ) {
      need("from", "Say who to chase.");
      // A chaser closes on their reply with no word, so it would never tell what it read out
      // (round 7's cold check): refused in the seed's own words for pull.
      if (input.pull !== undefined) {
        issues.addIssue({
          code: "custom",
          path: ["pull"],
          message: createWords.parameter("pull"),
        });
      }
    }
    if (input.kind === "calendar") {
      need("eventId", "List their events first and pass the event's id.");
    }
    if (input.kind === "fare") {
      need("origin", "Say the airport they fly from.");
      need("destination", "Say the airport they fly to.");
      if (input.dates === undefined && input.weekday === undefined) {
        issues.addIssue({
          code: "custom",
          path: ["dates"],
          message: "Give the dates, or the weekday for 'every Friday'.",
        });
      }
    }
  });

type CreateInput = z.infer<typeof createInputSchema>;

/** Who a turn is for and where, for the zone a chaser's time and a fare's dates are in. */
async function zoneOf(context: ToolContext, now: number) {
  const turn = turnAttributes(context.session.auth);
  if (!turn) return "UTC";
  const row = await readConversationForProactive(db, turn.conversationId);
  return (row && personZone(row, now).zone) ?? "UTC";
}

function targetOf(
  input: CreateInput,
  market: string,
  zone: string,
  now: number
): MonitorTarget {
  if (input.kind === "fare") {
    const weekday = input.weekday;
    const dates =
      weekday === undefined
        ? [...new Set(input.dates ?? [])].toSorted()
        : nextWeekdays({
            weekday,
            from: localDay(zone, now).day,
            count: input.weeks ?? 2,
          });
    return monitorTargetSchema.parse({
      kind: "fare",
      from: input.origin,
      to: input.destination,
      dates,
      weekday,
      returnOn: dates.length === 1 ? input.returnOn : undefined,
      adults: input.adults ?? 1,
      cabin: input.cabin ?? "economy",
      maxStops: input.maxStops,
      belowMinor: input.belowMinor,
      // Google Flights shows fares in the currency its link asks for, the market's (RR8).
      currency: currencyOfCountry(market) ?? input.currency ?? "USD",
    });
  }
  if (input.kind === "slot") {
    return monitorTargetSchema.parse({
      kind: "slot",
      url: input.url,
      times: input.times ?? [],
      from: input.fromTime,
      until: input.untilTime,
      date: input.date,
      party: input.party,
    });
  }
  if (input.kind === "reply") {
    const at = chaseAt({
      by: input.chaseBy,
      afterDays: input.chaseAfterDays,
      zone,
      now,
    });
    return monitorTargetSchema.parse({
      kind: "reply",
      from: input.from,
      // A subject watch (R7-12), and what its alert reads out of the mail (R7-13).
      subject: input.subject,
      pull: input.pull,
      threadId: input.threadId,
      chase: at === undefined ? undefined : { at, about: input.about },
    });
  }
  const fields = {
    price: {
      url: input.url,
      belowMinor: input.belowMinor,
      currency: input.currency,
      restock: input.restock ?? false,
    },
    page: {
      url: input.url,
      watchFor: input.watchFor,
      when:
        input.when ?? (input.watchFor === undefined ? "changes" : "appears"),
    },
    calendar: {
      eventId: input.eventId,
      calendarId: input.calendarId ?? "primary",
    },
  }[input.kind];
  return monitorTargetSchema.parse({ kind: input.kind, ...fields });
}

/** What they are asked, built here from the call and never by a model. */
function createAsked(input: CreateInput, notes: string) {
  const what =
    input.kind === "price" || input.kind === "page" || input.kind === "slot"
      ? `${input.label} on ${siteOf(input.url ?? "")}`
      : input.kind === "fare"
        ? `${input.label} (${(input.origin ?? "").toUpperCase()} to ${(input.destination ?? "").toUpperCase()}) on Google Flights`
        : input.label;
  const below =
    input.belowMinor === undefined
      ? ""
      : `, under ${priceText({ amountMinor: input.belowMinor, currency: input.currency ?? "USD" })}`;
  if (needsFasterYes(input.everyMinutes)) {
    const minutes = monitorEveryMinutes({
      asked: input.everyMinutes,
      fasterAgreed: true,
    });
    return `Okay to watch ${what}${below} every ${String(minutes)} minutes? Checking that often can get a site or an account to flag it, so hourly is the default. ${notes}`.trim();
  }
  return `Okay to watch ${what}${below}? ${notes}`.trim();
}

const createSlots = slotApproval<CreateInput>("monitors-create", {
  ask: (input, notes) => createAsked(input, notes),
  // It only ever tells them, in our own words, so it sets with no question unless something in
  // it is not theirs (decision Y1, the same as a reminder). A watch's runs only look, so what it
  // checks may be their order in other words (QY3).
  reach: () => "back_to_them",
  ordersAsSteps: () => true,
});

/** Said to the model when a monitor cannot be set, so it can tell them why in a line. */
function notSet(message: string) {
  return { set: false, message };
}

/** Words from a page, as a model may be handed them. */
function shown(text: string | undefined) {
  return text === undefined
    ? undefined
    : scanForCards(asUntrustedData(text)).scrubbed;
}

type FirstLook =
  | {
      readonly state: MonitorState;
      readonly seen: unknown;
      readonly target?: MonitorTarget | undefined;
    }
  | { readonly refused: string };

/** A price: its markup through the plain reader, and our browser where that states none (WT1). */
async function lookAtPrice(
  input: CreateInput,
  target: Extract<MonitorTarget, { kind: "price" }>,
  context: ToolContext,
  market: string
): Promise<FirstLook> {
  const { stack, ctl } = await turnStack(context);
  const page = await readWatchedPage(
    stack,
    target.url,
    ctl(context.abortSignal)
  ).catch(() => undefined);
  if (page) {
    await notePageRead(
      context.session.auth,
      target.url,
      [page.title, page.media?.name].filter(Boolean).join("\n")
    );
  }
  let judged = page
    ? judgePrice({ target, state: {}, seen: priceSeenOf(page) })
    : undefined;
  let via: MonitorState["via"] = "page";
  if (judged?.outcome !== "quiet") {
    // A page drawn by scripts: our browser reads it, as the sweep will from then on.
    const currency = target.currency ?? currencyOfCountry(market) ?? "USD";
    const scope = scheduleOwner(context).scope;
    const seen = await priceSeenInBrowser({
      stack,
      url: target.url,
      workspaceId: scope.workspaceId,
      currency,
      ctl: { ...ctl(context.abortSignal), signal: AbortSignal.timeout(40_000) },
    }).catch((cause: unknown) => {
      logFailure("monitor browser price", cause);
      return undefined;
    });
    if (seen) {
      judged = judgePrice({ target, state: {}, seen });
      via = "browser";
      await notePageRead(context.session.auth, target.url, seen.name ?? "");
    }
  }
  const price = judged?.outcome === "quiet" ? judged.state.price : undefined;
  if (judged?.outcome !== "quiet" || !price) {
    return {
      refused:
        "That page shows no price that can be read, even in a browser, so a price can't be watched there. Offer to watch the page for words instead, such as 'In stock'.",
    };
  }
  return {
    state: { ...judged.state, via },
    seen: {
      name: shown(shownWords(price.name ?? page?.title)),
      price: priceText({
        amountMinor: price.lastMinor,
        currency: price.currency ?? input.currency ?? "USD",
      }),
      inStock: price.inStock ?? null,
      readWith: via === "browser" ? "our browser" : "the page",
      alreadyUnder:
        target.belowMinor !== undefined && price.lastMinor < target.belowMinor,
    },
  };
}

async function lookAtPage(
  target: Extract<MonitorTarget, { kind: "page" }>,
  context: ToolContext
): Promise<FirstLook> {
  const { stack, ctl } = await turnStack(context);
  const page = await readWatchedPage(
    stack,
    target.url,
    ctl(context.abortSignal)
  ).catch(() => undefined);
  if (!page) {
    return {
      refused:
        "That page could not be read just now, so nothing is being watched. Tell them, and offer to try again.",
    };
  }
  await notePageRead(
    context.session.auth,
    target.url,
    [page.title, page.media?.name].filter(Boolean).join("\n")
  );
  const judged = judgePage({ target, state: {}, page });
  if (judged.outcome !== "quiet") {
    return {
      refused:
        "That page came back empty or blocked, so it can't be watched. Tell them in a line.",
    };
  }
  return {
    state: judged.state,
    seen: {
      title: shown(shownWords(page.title)),
      wordsThereNow: judged.state.page?.present ?? null,
    },
  };
}

/** A fare: Google Flights read in our browser for the first dates now, so they hear today's (WT2). */
async function lookAtFare(
  target: Extract<MonitorTarget, { kind: "fare" }>,
  context: ToolContext,
  zone: string,
  now: number
): Promise<FirstLook> {
  const { stack, ctl } = await turnStack(context);
  const scope = scheduleOwner(context).scope;
  const watching = fareDatesFrom({
    target,
    today: localDay(zone, now).day,
    most: monitorLimits.fareDates,
  });
  if (watching.length === 0) {
    return {
      refused: "Those dates have already gone by. Ask which dates they mean.",
    };
  }
  // The first two dates now, so the answer comes in seconds; the sweep reads the rest.
  const reads = await Promise.all(
    watching.slice(0, 2).map(async (date) => {
      const looked = await readFareDate({
        stack,
        target,
        date,
        workspaceId: scope.workspaceId,
        ctl: {
          ...ctl(context.abortSignal),
          signal: AbortSignal.timeout(40_000),
        },
      }).catch((cause: unknown) => {
        logFailure("monitor fare read", cause);
        return {
          read: { outcome: "unreadable", reason: "not_results" } as const,
          link: undefined,
        };
      });
      return { date, read: looked.read, link: looked.link };
    })
  );
  const judged = judgeFare({ target, state: {}, watching, reads });
  if (judged.outcome !== "quiet" || !judged.state.fare) {
    return {
      refused:
        "Google Flights didn't show fares for that search just now, so nothing is being watched. Check the airports and dates with them, or offer to try again.",
    };
  }
  const read = reads.find(({ read: page }) => page.outcome === "read");
  return {
    state: judged.state,
    seen: {
      route: read?.read.outcome === "read" ? read.read.route : undefined,
      cheapest: judged.state.fare.dates.map((each) => ({
        date: each.date,
        from: priceText({
          amountMinor: each.lastMinor,
          currency: target.currency,
        }),
        airline: each.airline ?? null,
        stops: each.stops ?? null,
      })),
      googleSays:
        read?.read.outcome === "read" && read.read.insight
          ? `prices are ${read.read.insight}`
          : null,
      alreadyUnder:
        target.belowMinor !== undefined &&
        judged.state.fare.dates.some(
          (each) => each.lastMinor < (target.belowMinor ?? 0)
        ),
      datesWatched: watching,
    },
  };
}

/** A booking page: what is open now, read in our browser (WT3). */
async function lookAtSlot(
  target: Extract<MonitorTarget, { kind: "slot" }>,
  context: ToolContext
): Promise<FirstLook> {
  const { stack, ctl } = await turnStack(context);
  const scope = scheduleOwner(context).scope;
  const page = await readSlotPage({
    stack,
    url: target.url,
    workspaceId: scope.workspaceId,
    ctl: { ...ctl(context.abortSignal), signal: AbortSignal.timeout(40_000) },
  }).catch((cause: unknown) => {
    logFailure("monitor slot read", cause);
    return cause instanceof BrowserRefusedError
      ? ("refused" as const)
      : undefined;
  });
  if (page === "refused") {
    // A reservation platform that is link-only (`browser.domains`): our browser does not go there.
    return {
      refused:
        "That site doesn't let our browser in, so its times can't be watched. Offer them its link to check themselves, or a reminder to look.",
    };
  }
  if (!page) {
    return {
      refused:
        "That booking page couldn't be opened just now, so nothing is being watched. Offer to try again.",
    };
  }
  await notePageRead(context.session.auth, target.url, page.title);
  const judged = judgeSlot({ target, state: {}, page });
  if (judged.outcome !== "quiet" || !judged.state.slot) {
    return {
      refused:
        "That page shows no times that can be booked, so a slot can't be watched there. Check it's the booking page, set to their day and party size.",
    };
  }
  return {
    state: judged.state,
    seen: {
      openNow: judged.state.slot.open.map(clockShown),
      wantedOpenNow: judged.state.slot.wanted.map(clockShown),
    },
  };
}

/**
 * A reply watch, and a chaser's thread: their newest sent mail to that person, which a chaser
 * answers in the same thread, to the address it went to (WT5). Asked now so a missing or narrow
 * connection is said at once, with the link to fix it.
 */
async function lookAtMail(
  target: Extract<MonitorTarget, { kind: "reply" }>,
  context: ToolContext,
  now: number
): Promise<FirstLook> {
  // Their Gmail, or their Outlook where that is the mailbox they have (WA13).
  const owner = connectionOwner(context.session.auth);
  const mailbox =
    target.mailbox ??
    (owner === undefined ? "google" : await workMailboxOf(owner));
  await withConnectedAccount(
    context,
    mailbox,
    "mail",
    "mail.read",
    (stack, access, ctl) =>
      stack.mail.search(
        {
          access,
          text: watchedMailQuery(target, mailbox, now),
          maxResults: 1,
        },
        ctl
      )
  );
  // Where their Gmail is pushed, the watch starts at the counter its looks have read through, so
  // the next look's one batch serves it and its poll reads nothing meanwhile (R7-15).
  const { plane } = await productionComposition.source.effective();
  const pushed =
    mailbox === "google" && owner !== undefined
      ? await pushedMailboxOf(owner, plane)
      : undefined;
  const reply = { since: now, seen: [], historyId: pushed?.historyId };
  // A new mail wakes it within seconds while Google's watch on the mailbox runs and its pushes are
  // known to come (GPU8; round 7's cold check): never said of one whose pushes stopped.
  const wakesWithinSeconds = wakesWithin(pushed, now);
  const chased = target.from;
  if (target.chase === undefined || chased === undefined) {
    return {
      state: { reply },
      target: { ...target, mailbox },
      seen: { wakesWithinSeconds },
    };
  }
  const named = searchTerm(chased);
  const query = target.threadId
    ? undefined
    : mailbox === "google"
      ? `in:sent to:${named} newer_than:30d`
      : `to:${named}`;
  const sent = await withConnectedAccount(
    context,
    mailbox,
    "mail",
    "mail.read",
    async (stack, access, ctl) => {
      if (target.threadId) {
        const thread = await stack.mail.readThread(
          { access, threadId: target.threadId },
          ctl
        );
        // Their own last mail in the thread: the newest not from the one they are chasing.
        return thread.messages.findLast(
          (message) => !fromMatches(message.from, chased)
        );
      }
      if (mailbox === "google") {
        const [found] = await stack.mail.search(
          { access, text: query ?? "", maxResults: 1 },
          ctl
        );
        return found;
      }
      // Outlook's sent folder searched in KQL, the last 30 days held here (WA13).
      const [found] = within(
        await stack.mail.search(
          { access, text: query ?? "", folder: "sent", maxResults: 10 },
          ctl
        ),
        { from: now - 30 * 86_400_000 }
      );
      return found;
    }
  );
  const to = addressIn(sent?.to);
  const sentAt = Date.parse(sent?.date ?? "");
  const chase = {
    ...target.chase,
    to,
    subject: shownWords(sent?.subject, 200),
    inReplyTo: sent?.messageId,
    sentAt: Number.isNaN(sentAt) ? undefined : sentAt,
  };
  return {
    state: { reply },
    target: {
      ...target,
      mailbox,
      threadId: target.threadId ?? sent?.threadId,
      chase,
    },
    seen: {
      chaserGoesTo: to ?? null,
      thread: chase.subject ?? null,
      noSentMailFound: sent === undefined,
      wakesWithinSeconds,
    },
  };
}

async function lookAtCalendar(
  target: Extract<MonitorTarget, { kind: "calendar" }>,
  context: ToolContext,
  now: number
): Promise<FirstLook> {
  // Their Google Calendar, or their Outlook calendar where that is what they have (F07, CWK7).
  const owner = connectionOwner(context.session.auth);
  const mailbox =
    target.mailbox ??
    (owner === undefined ? "google" : await workMailboxOf(owner));
  const events = await withConnectedAccount(
    context,
    mailbox,
    "calendar",
    "calendar.read",
    (stack, access, ctl) =>
      stack.calendar.listEvents(
        {
          access,
          calendarId: target.calendarId,
          timeMin: new Date(now - 24 * 60 * 60_000).toISOString(),
          timeMax: new Date(now + 60 * 24 * 60 * 60_000).toISOString(),
          maxResults: 250,
        },
        ctl
      )
  );
  const event = events.find((each) => each.id === target.eventId);
  if (!event) {
    return {
      refused:
        "No event with that id in the next two months. List their events and use the id it gives.",
    };
  }
  return {
    state: { calendar: calendarBaseline(event) },
    target: { ...target, mailbox },
    seen: await asConnectorRead(
      context,
      JSON.stringify({ summary: event.summary, start: event.start })
    ),
  };
}

/** Look once now, as the sweep will, and start from what is there. */
function firstLook(input: {
  readonly create: CreateInput;
  readonly target: MonitorTarget;
  readonly context: ToolContext;
  readonly market: string;
  readonly zone: string;
  readonly now: number;
}): Promise<FirstLook> {
  const { target, context, now } = input;
  switch (target.kind) {
    case "reply":
      return lookAtMail(target, context, now);
    case "calendar":
      return lookAtCalendar(target, context, now);
    case "price":
      return lookAtPrice(input.create, target, context, input.market);
    case "page":
      return lookAtPage(target, context);
    case "fare":
      return lookAtFare(target, context, input.zone, now);
    case "slot":
      return lookAtSlot(target, context);
    // Filing a trip or a bill sets one of these, and a brief has its own tool (AM14, WT9).
    default:
      return Promise.resolve({ refused: "That can't be watched this way." });
  }
}

/**
 * Whether a watch looks through the relay of an Outlook the connection service holds (OLK29): a
 * reply or a calendar watch on their Outlook, where the service holds it in place of a grant of
 * ours. Such a watch looks at most every `appCatalogue.relay.watchEveryMinutes`.
 */
async function onTheRelay(target: MonitorTarget, context: ToolContext) {
  if (target.kind !== "reply" && target.kind !== "calendar") return false;
  if (target.mailbox !== "microsoft") return false;
  const userId = connectionOwner(context.session.auth);
  if (userId === undefined) return false;
  return (await heldConnectionOf(userId, "microsoft")) !== undefined;
}

/**
 * Said to the model when a watch faster than hourly is asked of an Outlook the connection service
 * holds (OLK29): nothing was asked or set, and how often it can look. Written to move into the
 * prompt registry unchanged.
 */

/**
 * Before anything is asked: whether a reply or a calendar watch would look through the relay of an
 * Outlook the connection service holds (OLK29), from the mailbox they have. A look that fails says
 * no, and the call goes on as asked.
 */
async function relayWatchAsked(
  context: Pick<ToolContext, "session"> & {
    readonly toolInput?: { readonly kind?: string } | undefined;
  }
) {
  const kind = context.toolInput?.kind;
  if (kind !== "reply" && kind !== "calendar") return false;
  const userId = connectionOwner(context.session.auth);
  if (userId === undefined) return false;
  try {
    return (
      (await workMailboxOf(userId)) === "microsoft" &&
      (await heldConnectionOf(userId, "microsoft")) !== undefined
    );
  } catch {
    return false;
  }
}

/** How long it runs: what they asked, or to just after its last date, or a chaser's two weeks. */
function expiresFor(target: MonitorTarget, input: CreateInput, now: number) {
  const asked = expiresAtFor(now, monitorDays(input.days));
  if (target.kind === "fare" && target.weekday === undefined) {
    const last = target.dates.at(-1);
    const after = last ? Date.parse(`${last}T00:00:00Z`) + 2 * dayMs : asked;
    return Math.min(asked, Math.max(now + dayMs, after));
  }
  if (target.kind === "slot" && target.date !== undefined) {
    return Math.min(asked, Date.parse(`${target.date}T00:00:00Z`) + 2 * dayMs);
  }
  if (target.kind === "reply" && target.chase !== undefined) {
    return Math.max(asked, target.chase.at + 14 * dayMs);
  }
  return asked;
}

// Its words are its seed's, `config/prompts/tool/monitors-create.md` (R7-14).
export const createMonitorTool = registeredTool("tool/monitors-create", {
  inputSchema: createInputSchema,
  approval: {
    // Faster than hourly is their call every time, whatever else is in it (MN2). On an Outlook the
    // connection service holds no watch looks that often, so none is asked for (OLK29).
    request: async (context) => {
      if (!needsFasterYes(context.toolInput?.everyMinutes)) {
        return createSlots.request(context);
      }
      if (await relayWatchAsked(context)) {
        // In the registry's words, from the turn's own view (OLK29; the merge, PRG297).
        const turn = turnAttributes(context.session.auth);
        const prompts = await turnPrompts({
          turnKey: turn?.turnKey,
          market: turn?.market ?? "",
        });
        const reason = prompts.text("note/monitors.relay-not-faster", {
          hours: appCatalogue.relay.watchEveryMinutes / 60,
        }).text;
        return { type: "denied" as const, reason };
      }
      return "user-approval";
    },
    prompt: createSlots.prompt,
  },
  async execute(input, context) {
    const owner = scheduleOwner(context);
    const routing = await resolveTurnRouting(context.session.auth);
    const now = Date.now();
    const zone = await zoneOf(context, now);
    let target: MonitorTarget;
    try {
      target = targetOf(input, routing.market, zone, now);
    } catch {
      return notSet(
        "That can't be set as asked: check the dates, the times or the chaser's time are ahead of now, and the airports are three-letter codes."
      );
    }
    if (
      target.kind === "fare" &&
      input.belowMinor !== undefined &&
      input.currency !== undefined &&
      input.currency !== target.currency
    ) {
      return notSet(
        `Google Flights shows their fares in ${target.currency}. Ask for their line in ${target.currency}.`
      );
    }
    if (
      input.kind === "reply" &&
      (input.chaseBy !== undefined || input.chaseAfterDays !== undefined) &&
      target.kind === "reply" &&
      target.chase === undefined
    ) {
      return notSet(
        "That chaser's time has already gone by. Ask them when to nudge."
      );
    }
    // A page nothing automated reads is refused before anything looks at it (XD3).
    if (
      target.kind === "price" ||
      target.kind === "page" ||
      target.kind === "slot"
    ) {
      const { plane } = await productionComposition.source.effective();
      if (readHeldBack(target.url, plane.browser)) {
        return notSet(
          "Nothing automated reads that site: its terms bar it (LinkedIn among them). Tell them in a line that you can't watch it, and that they can open it themselves."
        );
      }
    }
    const looked = await firstLook({
      create: input,
      target,
      context,
      market: routing.market,
      zone,
      now,
    });
    if ("refused" in looked) return notSet(looked.refused);
    target = looked.target ?? target;
    // Asked for faster than hourly, this call runs only once they said yes to it: the policy above
    // asks every time, whatever else the session holds (MN2).
    const fasterAgreed = needsFasterYes(input.everyMinutes);
    const asked = monitorEveryMinutes({
      asked: input.everyMinutes ?? defaultEveryMinutes(target.kind),
      fasterAgreed,
    });
    // On an Outlook the connection service holds, a watch looks every few hours at most, as its
    // relay's month allows (OLK29), and what they are told says so.
    const everyMinutes = (await onTheRelay(target, context))
      ? Math.max(asked, appCatalogue.relay.watchEveryMinutes)
      : asked;
    const id = randomUUID();
    const expiresAt = expiresFor(target, input, now);
    await ensureScope(owner.scope);
    const made = await createMonitor(db, {
      id,
      scope: owner.scope,
      market: routing.market,
      conversationChannel: owner.conversation.conversationChannel,
      conversationId: owner.conversation.conversationId,
      label: scanForCards(input.label).scrubbed,
      target,
      state: looked.state,
      host: monitorHost(target),
      everyMinutes,
      fasterAgreed: everyMinutes < monitorLimits.defaultEveryMinutes,
      atNight: input.evenAtNight === true,
      afterHit: input.keepGoing === true ? "keep" : "stop",
      offer: input.offer ?? "none",
      nextCheckAt:
        target.kind === "reply" && target.chase !== undefined
          ? Math.min(
              firstCheckAt({ id, now, everyMinutes }) + everyMinutes * 60_000,
              target.chase.at
            )
          : firstCheckAt({ id, now, everyMinutes }) + everyMinutes * 60_000,
      expiresAt,
      now,
    });
    if (made.outcome === "full") {
      return notSet(
        `They already have ${String(monitorLimits.perPerson)} things being watched, the most at once. Ask which one to stop first (monitors-list).`
      );
    }
    // Their own instruction is the consent for it, as for a reminder.
    auditLater({
      type: "consent.recorded",
      actor: { kind: "user" },
      subject: routing.correlationHash,
      market: routing.market,
      channel: routing.channel,
      target: { kind: "monitor", id },
      traceId: routing.traceId,
      reasonCode: "monitor_requested",
    });
    const { plane } = await productionComposition.source.effective();
    const chase =
      target.kind === "reply" && target.chase !== undefined
        ? {
            nudgeAt: timeShown(
              new Date(target.chase.at).toISOString(),
              zone,
              now
            ),
            goesTo: target.chase.to ?? null,
          }
        : undefined;
    return {
      set: true,
      id,
      label: made.monitor.label,
      every: everyShown(everyMinutes, monitorCopyOf(plane)),
      until: new Date(expiresAt).toISOString(),
      stopsAfterTelling: input.keepGoing !== true,
      now: looked.seen,
      chaser: chase ?? null,
      sayBack:
        chase === undefined
          ? "In your reply, say in one line what you're watching, how often, and what it is now if you know. If it is already past their line, say so."
          : "In your reply, say in one line who you'll chase and when, and that you'll stay quiet if they reply. If goesTo is null, say you'll show them a draft to send when it comes.",
    };
  },
});

export const listMonitorsTool = registeredTool("tool/monitors-list", {
  inputSchema: z.object({}),
  async execute(_input, context) {
    const owner = scheduleOwner(context);
    const { plane } = await productionComposition.source.effective();
    const copy = monitorCopyOf(plane);
    const watched = await listMonitors(db, owner.scope);
    return {
      monitors: watched.map((monitor) => ({
        id: monitor.id,
        label: monitor.label,
        kind: monitor.kind,
        status: monitor.status,
        every:
          monitor.target.kind === "brief"
            ? briefShown(monitor.target, copy)
            : everyShown(monitor.everyMinutes, copy),
        ends: monitor.expiresAt.toISOString(),
        lastAlert: monitor.lastHitAt?.toISOString() ?? null,
      })),
      asTheyWouldSeeIt: listText(watched, copy),
    };
  },
});

/** What they would say themselves to stop, pause or restart one. */
const statusWords = {
  stopped:
    /\b(?:stop|cancel|end|delete|remove|forget|drop|clear|no longer|don't need|dont need|hatao|band)\b|हटा|बंद/iu,
  paused: /\b(?:pause|hold|mute|snooze|stop for now|roko)\b|रोक/iu,
  active:
    /\b(?:resume|restart|start|unpause|continue|back on|again|chalu|later|tomorrow|bring it back|remind)\b|चालू/iu,
} as const;

const updateInputSchema = z
  .object({
    id: formats.uuid().optional(),
    all: z.boolean().optional().describe(monitorsUpdateWords.parameter("all")),
    status: z.enum(["stopped", "paused", "active"]),
    chaseBy: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/u)
      .optional()
      .describe(monitorsUpdateWords.parameter("chaseBy")),
  })
  .refine((input) => input.id !== undefined || input.all === true, {
    message: "Give the monitor's id, or all.",
  });

export const updateMonitorTool = registeredTool("tool/monitors-update", {
  inputSchema: updateInputSchema,
  // A real id does not show who decided to stop it, so it has to be something they said.
  approval: slotApproval<z.infer<typeof updateInputSchema>>("monitors-update", {
    ask: (input, notes) =>
      `Okay to ${input.status === "active" ? "restart" : input.status === "paused" ? "pause" : "stop"} ${input.all === true ? "all your monitors" : "that monitor"}? ${notes}`.trim(),
    theirVerb: ({ status }) => statusWords[status],
  }),
  async execute(input, context) {
    const owner = scheduleOwner(context);
    const now = Date.now();
    if (input.all === true && input.status === "stopped") {
      const stopped = await stopAllMonitors(db, { scope: owner.scope, now });
      return { stopped: stopped.map(({ label }) => label) };
    }
    if (input.id === undefined) {
      throw new Error("Only stopping can be done to all of them at once.");
    }
    if (input.chaseBy !== undefined && input.status === "active") {
      const watched = await listMonitors(db, owner.scope);
      const monitor = watched.find((each) => each.id === input.id);
      const zone = await zoneOf(context, now);
      const at = chaseAt({ by: input.chaseBy, zone, now });
      if (
        monitor?.target.kind !== "reply" ||
        monitor.target.chase === undefined ||
        at === undefined
      ) {
        throw new Error(
          "No chaser of theirs with that id, or that time has gone by."
        );
      }
      // An errand watch's chase is theirs alone to set (AE101): its time and that they named it, in
      // one step; a look running meanwhile changes nothing of it, so this never waits (AE100).
      if (isErrandWatch(monitor.target)) {
        const set = await setErrandChaseAt(db, {
          scope: owner.scope,
          id: monitor.id,
          at,
          now,
        });
        if (!set) throw new Error("That chaser changed just now; list again.");
        return {
          id: set.id,
          label: set.label,
          status: set.status,
          nudgeAt: timeShown(new Date(at).toISOString(), zone, now),
        };
      }
      const reply = monitor.state.reply ?? { since: now, seen: [] };
      const rearmed = await settleMonitor(db, {
        scope: owner.scope,
        id: monitor.id,
        from: monitor.status,
        to: "active",
        target: { ...monitor.target, chase: { ...monitor.target.chase, at } },
        state: { ...monitor.state, reply: { ...reply, chase: {} } },
        nextCheckAt: at,
        now,
      });
      if (!rearmed)
        throw new Error("That chaser changed just now; list again.");
      return {
        id: rearmed.id,
        label: rearmed.label,
        status: rearmed.status,
        nudgeAt: timeShown(new Date(at).toISOString(), zone, now),
      };
    }
    const changed = await setMonitorStatus(db, {
      scope: owner.scope,
      id: input.id,
      status: input.status,
      now,
    });
    if (!changed) throw new Error("No monitor of theirs with that id is live.");
    return { id: changed.id, label: changed.label, status: changed.status };
  },
});

// Briefs (WT9), prep (WT12) and the week's unanswered mail (W-17) ---------------------------------

const briefInputSchema = z.object({
  brief: z
    .enum(["morning", "day", "week"])
    .describe(briefsSetWords.parameter("brief")),
  at: clockSchema.describe(briefsSetWords.parameter("at")),
  days: z
    .array(z.number().int().min(0).max(6))
    .min(1)
    .max(7)
    .optional()
    .describe(briefsSetWords.parameter("days")),
  label: z.string().trim().min(1).max(120).optional(),
});
type BriefInput = z.infer<typeof briefInputSchema>;

const briefSlots = slotApproval<BriefInput>("briefs-set", {
  ask: (input, notes) =>
    `Okay to send you a ${input.brief === "week" ? "weekly" : "daily"} brief at ${clockShown(input.at)}? ${notes}`.trim(),
  reach: () => "back_to_them",
});

export const setBriefTool = registeredTool("tool/briefs-set", {
  inputSchema: briefInputSchema,
  approval: {
    request: (context) => briefSlots.request(context),
    prompt: briefSlots.prompt,
  },
  async execute(input, context) {
    const owner = scheduleOwner(context);
    const routing = await resolveTurnRouting(context.session.auth);
    const now = Date.now();
    const zone = await zoneOf(context, now);
    const days =
      input.days ??
      (input.brief === "morning"
        ? [0, 1, 2, 3, 4, 5, 6]
        : input.brief === "day"
          ? [1, 2, 3, 4, 5]
          : [5]);
    const target = monitorTargetSchema.parse({
      kind: "brief",
      brief: input.brief,
      at: input.at,
      days: [...new Set(days)].toSorted((one, other) => one - other),
    });
    if (target.kind !== "brief") throw new Error("Not a brief.");
    const id = randomUUID();
    const { plane } = await productionComposition.source.effective();
    const copy = monitorCopyOf(plane);
    const label =
      input.label ??
      (input.brief === "week"
        ? "Your week"
        : input.brief === "day"
          ? "Your work day"
          : "Morning brief");
    await ensureScope(owner.scope);
    const made = await createMonitor(db, {
      id,
      scope: owner.scope,
      market: routing.market,
      conversationChannel: owner.conversation.conversationChannel,
      conversationId: owner.conversation.conversationId,
      label: scanForCards(label).scrubbed,
      target,
      state: {},
      host: undefined,
      everyMinutes: 24 * 60,
      fasterAgreed: false,
      afterHit: "keep",
      offer: "none",
      nextCheckAt: nextBriefAt({ target, zone, now }),
      expiresAt: now + monitorLimits.filedMaxDays * dayMs,
      now,
    });
    if (made.outcome === "full") {
      return {
        set: false,
        message: `They already have ${String(monitorLimits.briefsPerPerson)} briefs, the most. Ask which to stop first (monitors-list).`,
      };
    }
    auditLater({
      type: "consent.recorded",
      actor: { kind: "user" },
      subject: routing.correlationHash,
      market: routing.market,
      channel: routing.channel,
      target: { kind: "monitor", id },
      traceId: routing.traceId,
      reasonCode: "brief_requested",
    });
    const first = nextBriefAt({ target, zone, now });
    return {
      set: true,
      id,
      label: made.monitor.label,
      when: briefShown(target, copy),
      first: timeShown(new Date(first).toISOString(), zone, now),
      zone,
    };
  },
});

const prepInputSchema = z.object({
  eventId: z
    .string()
    .trim()
    .min(1)
    .max(1024)
    .optional()
    .describe(prepBriefWords.parameter("eventId")),
  at: clockSchema.optional().describe(prepBriefWords.parameter("at")),
});

export const prepBriefTool = registeredTool("tool/prep-brief", {
  inputSchema: prepInputSchema,
  async execute(input, context) {
    const turn = turnAttributes(context.session.auth);
    const userId = connectionOwner(context.session.auth);
    if (!turn || !userId) {
      return { sent: false, note: "This only works in a chat with them." };
    }
    const now = Date.now();
    const zone = await zoneOf(context, now);
    const { plane } = await productionComposition.source.effective();
    const helpCopy = helpCopySchema.parse(
      Object.fromEntries(
        Object.entries(plane.copy.help).map(([key, text]) => [
          key,
          fillName(plane, text),
        ])
      )
    );
    // In their Google Calendar, or their Outlook calendar where that is what they have, an Outlook
    // the connection service holds included, and its mail read the same way (OLK24): never a
    // Google link for someone whose calendar is Outlook.
    const mailbox = await workMailboxOf(userId);
    const events = await withConnectedAccount(
      context,
      mailbox,
      "calendar",
      "calendar.read",
      (stack, access, ctl) =>
        stack.calendar.listEvents(
          {
            access,
            calendarId: "primary",
            timeMin: new Date(now - 60 * 60_000).toISOString(),
            timeMax: new Date(now + 2 * dayMs).toISOString(),
            maxResults: 50,
          },
          ctl
        )
    );
    const timed = events.filter(
      (event) => event.status !== "cancelled" && event.start.includes("T")
    );
    const wanted =
      input.eventId !== undefined
        ? timed.find((event) => event.id === input.eventId)
        : input.at !== undefined
          ? timed.find((event) => {
              const local = new Intl.DateTimeFormat("en-GB", {
                timeZone: zone,
                hour: "2-digit",
                minute: "2-digit",
                hourCycle: "h23",
              }).format(Date.parse(event.start));
              return (
                local === input.at &&
                localDay(zone, Date.parse(event.start)).day ===
                  localDay(zone, now).day
              );
            })
          : timed
              .filter(
                (event) =>
                  Date.parse(event.end) > now &&
                  event.attendees.some((who) => who !== event.organizer)
              )
              .toSorted(
                (one, other) => Date.parse(one.start) - Date.parse(other.start)
              )[0];
    if (!wanted) {
      return {
        sent: false,
        note: helpCopy.prepNotFound.replaceAll(
          "{{when}}",
          input.at === undefined
            ? "coming up"
            : `at ${clockShown(input.at)} today`
        ),
      };
    }
    const brief = await prepBriefFor({
      userId,
      market: turn.market,
      subject: turn.subjectHash,
      event: wanted,
      zone,
      now,
      copy: helpCopy,
      mailbox,
      asked: true,
    });
    // What it quotes, an invite's, a mail's and a CRM's words, was read here as a tool's read of
    // their accounts is (SBD1): the screen's verdict on it is this session's, and the turn has read
    // someone else's words, so what commits asks.
    await noteScreen(context.session.auth, brief.screened);
    await noteConnectorRead(context.session.auth, brief.text, {
      via: "calendar",
    });
    await sendOwed({
      conversationId: turn.conversationId,
      conversation: turn.conversation,
      market: turn.market,
      subjectHash: turn.subjectHash,
      key: `${turn.turnKey}:prep:${context.callId}`,
      turnKey: turn.turnKey,
      inboundId: turn.inboundId,
      body: brief.text,
      bubbles: [brief.text],
    });
    return {
      sent: true,
      note: "The prep brief is with them. Say nothing more about it unless they ask.",
    };
  },
});

const chasersInputSchema = z.object({
  since: isoDate.optional().describe(chasersFindWords.parameter("since")),
  quietDays: z
    .number()
    .min(1)
    .max(14)
    .optional()
    .describe(chasersFindWords.parameter("quietDays")),
});

export const findUnansweredTool = registeredTool("tool/chasers-find", {
  inputSchema: chasersInputSchema,
  async execute(input, context) {
    const now = Date.now();
    const zone = await zoneOf(context, now);
    const today = localDay(zone, now);
    const monday = new Date(
      Date.parse(`${today.day}T00:00:00Z`) - ((today.weekday + 6) % 7) * dayMs
    )
      .toISOString()
      .slice(0, 10);
    const since = Date.parse(`${input.since ?? monday}T00:00:00Z`);
    const quietMs = (input.quietDays ?? 3) * dayMs;
    // Their Gmail, or their Outlook where that is the mailbox they have (WA13).
    const owner = connectionOwner(context.session.auth);
    const mailbox = owner === undefined ? "google" : await workMailboxOf(owner);
    const { threads, mine } = await withConnectedAccount(
      context,
      mailbox,
      "mail",
      "mail.read",
      async (stack, access, ctl) => {
        const sent =
          mailbox === "google"
            ? await stack.mail.search(
                {
                  access,
                  text: `in:sent after:${String(Math.floor(since / 1000))}`,
                  maxResults: 40,
                },
                ctl
              )
            : within(
                await stack.mail.search(
                  { access, text: "", folder: "sent", maxResults: 40 },
                  ctl
                ),
                { from: since }
              );
        const own = new Set(
          sent.flatMap((message) => addressIn(message.from) ?? [])
        );
        const ids = [...new Set(sent.map(({ threadId }) => threadId))].slice(
          0,
          25
        );
        const read: { id: string; messages: ThreadMessage[] }[] = [];
        for (const id of ids) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- 25 threads at most, one at a time.
          const thread = await stack.mail.readThread(
            { access, threadId: id },
            ctl
          );
          read.push({
            id,
            messages: thread.messages.map((message) => ({
              from: message.from,
              to: message.to,
              date: message.date,
              subject: message.subject,
              messageId: message.messageId,
              snippet: message.snippet,
            })),
          });
        }
        return { threads: read, mine: own };
      }
    );
    const found = unansweredOf({
      threads,
      mine,
      since,
      quietMs,
      now,
      most: 20,
    });
    return {
      unanswered: await asConnectorRead(
        context,
        JSON.stringify(
          found.kept.map((each) => ({
            to: nameIn(each.to),
            address: each.to,
            subject: each.subject ?? null,
            sent: timeShown(new Date(each.sentAt).toISOString(), zone, now),
            threadId: each.threadId,
          }))
        )
      ),
      more: found.more,
      leftOut: {
        listsAndNewsletters: found.left.list,
        saidNoReplyNeeded: found.left.fyi,
        answered: found.left.answered,
      },
    };
  },
});

export default defineDynamic(async (context) => {
  const turn = turnAttributes(context.session.auth);
  const any =
    turn === undefined
      ? true
      : await context.memo(["monitors", context.turn?.id ?? null], () =>
          holdsOrUnknown(async () => {
            const { scope } = scheduleOwner(context);
            return (await listMonitors(db, scope)).length > 0;
          })
        );
  const always = {
    "monitors-create": createMonitorTool,
    "monitors-list": listMonitorsTool,
    "briefs-set": setBriefTool,
    "prep-brief": prepBriefTool,
    "chasers-find": findUnansweredTool,
  };
  return resolveModeTools(context, {
    interactive: any
      ? { ...always, "monitors-update": updateMonitorTool }
      : always,
    "scheduled-report": {},
  });
});
