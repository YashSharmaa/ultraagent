/**
 * The trip copilot, from a model's side (decisions TR1 to TR10). `trips-add` takes on a trip from a
 * ticket they sent: the model passes no flight, since our code reads the ticket itself from our own
 * rows and keeps only what it says word for word. `trips-watch` sets the page a flight's status is
 * read from on the day and how often, faster than hourly only after asking (MN2). `trips-leave-by`
 * works out the time to leave from where they are. `trips-expenses` sends their receipts as an album
 * or starts the workbook's code job. `trips-share` pins the itinerary in a group of theirs, asked
 * every time with the group named. `trips-update` takes up a trip offered from their mail, pauses,
 * resumes or stops one. Each answers with a line of code's own for the model to say. Direct chats
 * only: a group's turn holds none of these.
 */
import { defineDynamic } from "eve/tools";
import type { ToolContext } from "eve/tools";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import { airportOf, airportWords, crossesBorder } from "@core/trips/airports";
import { flightOf, tripIsOpen } from "@core/trips/model";
import { nextLegIndex } from "@core/trips/itinerary";
import { departsAt, zoneAt } from "@core/trips/time";
import { leaveByFor } from "@core/trips/leave-by";
import { aboutDistance } from "@core/presence/latest";
import { isForwardedBody } from "@core/turn/inbound-body";
import { forwardedMarker } from "@core/safety/untrusted";
import { personZone } from "@core/turn/timezone/person";
import {
  clockWords,
  fillTrip,
  instantClock,
  legListed,
  tripWords,
} from "@core/trips/words";
import { db } from "@db";
import { errandByHandle } from "@db/services/errands";
import { conversationUserId } from "@db/services/files";
import { recentTranscript } from "@db/services/messaging";
import { presenceOf } from "@db/services/presence";
import { readConversationForProactive } from "@db/services/proactive";
import {
  legsOf,
  readTrip,
  setTripStatus,
  setTripWatch,
  tripOfShort,
  tripsOfUser,
} from "@db/services/trips";
import type { TripRow } from "@db/services/trips";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { slotApproval } from "@agent/lib/messaging/taint";
import { logFailure } from "@agent/lib/messaging/trace";
import { listOriginals, readOriginal } from "@agent/lib/media/originals";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { ownerOf, siteOf, tripsOn } from "@agent/lib/trips/context";
import { sendExpenses, startExpensesWorkbook } from "@agent/lib/trips/expenses";
import { groupNamedBy, pinTripInGroup } from "@agent/lib/trips/group";
import { takeUpTrip, tripFromTicket } from "@agent/lib/trips/intake";
import { showTrip } from "@agent/lib/trips/pinned";
import { lookAtTripNow } from "@agent/lib/trips/sweep";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

const tripsWatchWords = toolWords("tool/trips-watch");
const tripsShareWords = toolWords("tool/trips-share");

const minuteMs = 60_000;
/** A forward or a file older than this is not the one they mean now. */
const sourceLooksBackMs = 60 * minuteMs;
const onlyHere = {
  done: false,
  note: "Trips are looked after in their own chat with you, never in a group. Say so in a line.",
};

async function directTurn(context: ToolContext) {
  const turn = turnAttributes(context.session.auth);
  if (!turn || turn.inGroup === true) return undefined;
  const userId = await conversationUserId(db, turn.conversationId);
  if (!userId) return undefined;
  const chat = await readConversationForProactive(db, turn.conversationId);
  const zone = (chat && personZone(chat, Date.now()).zone) ?? "UTC";
  return { turn, userId, zone };
}

/** A trip of theirs: by its #n, its id, or the one they have open that flies soonest. */
async function tripNamed(userId: string, ref: string | undefined) {
  const wanted = ref?.trim().replace(/^#/u, "");
  if (wanted !== undefined && wanted !== "") {
    if (/^\d{1,6}$/u.test(wanted)) {
      const errand = await errandByHandle(db, {
        userId,
        handle: Number(wanted),
      });
      if (errand?.kind !== "trip") return undefined;
      const trip = await readTrip(db, errand.sourceId);
      return trip?.userId === userId ? trip : undefined;
    }
    const short = wanted.replaceAll("-", "").slice(0, 8).toLowerCase();
    return tripOfShort(db, { userId, short });
  }
  const open = await tripsOfUser(db, { userId, open: true });
  return open.toSorted(
    (one, other) => one.startsAt.getTime() - other.startsAt.getTime()
  )[0];
}

const tripRef = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .optional()
  .describe(tripsWatchWords.parameter("trip"));

// trips-add -------------------------------------------------------------------------------------

/** The newest forward they sent here in the last hour, as its words. */
async function newestForward(conversationId: string, now: number) {
  const rows = await recentTranscript(db, conversationId, 30);
  // Their own forwards only: another person's line is never a trip of theirs (A2).
  const forwards = rows.filter(
    (row) =>
      !row.fromPerson &&
      row.direction === "in" &&
      isForwardedBody(row.body) &&
      now - row.createdAt.getTime() <= sourceLooksBackMs
  );
  const newest = forwards.at(-1);
  if (!newest) return undefined;
  // A forward that came in several parts is read together.
  const together = forwards.filter(
    (row) =>
      Math.abs(row.createdAt.getTime() - newest.createdAt.getTime()) <
      2 * minuteMs
  );
  return together
    .map((row) => row.body.slice(forwardedMarker.length).trim())
    .join("\n");
}

/** The newest PDF or document they sent here in the last hour, as its words, where it is kept. */
async function newestFile(conversationId: string, market: string, now: number) {
  const stack = productionComposition.stackFor(market);
  const ctl = { market, signal: AbortSignal.timeout(20_000) };
  const kept = await listOriginals(conversationId, stack.blob, ctl, now).catch(
    () => []
  );
  const file = kept.find(
    (each) =>
      (each.kind === "pdf" ||
        each.kind === "document" ||
        each.kind === "text") &&
      now - each.keptAt <= sourceLooksBackMs
  );
  if (!file) return undefined;
  const bytes = await readOriginal(file, stack.blob, ctl).catch(
    () => undefined
  );
  if (!bytes) return undefined;
  if (file.kind === "pdf") {
    const read = await stack.media
      .checkPdf({ bytes, maxMs: 10_000, maxTextChars: 20_000 }, ctl)
      .catch(() => undefined);
    return read?.text;
  }
  const read = await stack.media
    .extractText(
      {
        bytes,
        format: file.kind === "text" ? "text" : "zip",
        maxChars: 20_000,
        maxInflatedBytes: 20_000_000,
        maxMs: 10_000,
      },
      ctl
    )
    .catch(() => undefined);
  return read?.text;
}

const addTrip = registeredTool("tool/trips-add", {
  availableInSubagents: false,
  inputSchema: z.object({ from: z.enum(["forward", "file"]) }),
  async execute({ from }, context) {
    const here = await directTurn(context);
    if (!here) return onlyHere;
    const now = Date.now();
    if (!(await tripsOn(here.turn.market))) {
      return {
        done: false,
        note: "Trips are not looked after here yet. Say so in a line.",
      };
    }
    const text =
      from === "forward"
        ? await newestForward(here.turn.conversationId, now)
        : await newestFile(here.turn.conversationId, here.turn.market, now);
    if (text === undefined || text.trim() === "") {
      return {
        done: false,
        line: from === "file" ? tripWords.fileNotKept : tripWords.nothingToRead,
      };
    }
    const stack = productionComposition.stackFor(here.turn.market);
    const made = await tripFromTicket({
      maker: {
        conversationId: here.turn.conversationId,
        conversation: here.turn.conversation,
        userId: here.userId,
        market: here.turn.market,
        subjectHash: here.turn.subjectHash,
        zone: here.zone,
      },
      text,
      source: from,
      status: "active",
      stack,
      ctl: {
        market: here.turn.market,
        signal: AbortSignal.timeout(40_000),
        correlationHash: here.turn.subjectHash,
      },
      now,
    });
    if (made.outcome === "off") {
      return {
        done: false,
        note: "Trips are not looked after here yet. Say so in a line.",
      };
    }
    return {
      done: made.outcome === "made" || made.outcome === "existing",
      line: made.line,
      note: "Say the line as it is. The itinerary is pinned already: do not repeat the flights.",
    };
  },
});

// trips-list ------------------------------------------------------------------------------------

const listTrips = registeredTool("tool/trips-list", {
  availableInSubagents: false,
  inputSchema: z.object({}),
  async execute(_input, context) {
    // Their own direct chat only, so their booking reference stays in it (XJ10).
    const here = await directTurn(context);
    if (!here) return onlyHere;
    const trips = await tripsOfUser(db, { userId: here.userId, open: true });
    return {
      trips: trips.map((trip) => ({
        id: trip.id.replaceAll("-", "").slice(0, 8),
        title: trip.title,
        status: trip.status,
        reference: trip.reference ?? undefined,
        airline: trip.airline ?? undefined,
        flights: legsOf(trip).map(
          (leg) =>
            `${legListed(leg)}${leg.statusPage ? ` (status read on ${siteOf(leg.statusPage) ?? "its page"})` : ""}`
        ),
        statusEvery: trip.everyMinutes < 60 ? "15 minutes" : "hour",
      })),
    };
  },
});

// trips-watch -----------------------------------------------------------------------------------

const watchSchema = z.object({
  trip: tripRef,
  status_page: z
    .url()
    .max(500)
    .optional()
    .describe(tripsWatchWords.parameter("status_page")),
  every: z
    .union([z.literal(15), z.literal(60)])
    .optional()
    .describe(tripsWatchWords.parameter("every")),
});
type WatchInput = z.infer<typeof watchSchema>;

const watchSlots = slotApproval<WatchInput>("trips-watch", {
  ask: (input, notes) =>
    `${input.every === 15 ? "Check that flight's status every 15 minutes on the day? Hourly is the default, since a site can flag fast checks." : `Read ${input.status_page ?? "that page"} for the flight's status on the day?`}${notes ? ` ${notes}` : ""}`,
});

const watchTrip = registeredTool("tool/trips-watch", {
  availableInSubagents: false,
  inputSchema: watchSchema,
  approval: {
    // Faster than hourly is their call every time, whatever else is in it (MN2).
    request: async (context) =>
      context.toolInput?.every === 15
        ? "user-approval"
        : watchSlots.request(context),
    prompt: watchSlots.prompt,
  },
  async execute(input, context) {
    const here = await directTurn(context);
    if (!here) return onlyHere;
    const trip = await tripNamed(here.userId, input.trip);
    if (!trip || !tripIsOpen(trip.status))
      return { done: false, line: tripWords.gone };
    const now = Date.now();
    const legs = legsOf(trip);
    const index = nextLegIndex(legs, now, trip.zone);
    const leg = legs[index];
    if (!leg) return { done: false, line: tripWords.gone };
    let page = input.status_page;
    if (
      page !== undefined &&
      (!page.startsWith("https://") || siteOf(page) === undefined)
    ) {
      return {
        done: false,
        note: "Only an https page they gave can be read. Ask them for its link.",
      };
    }
    const changedLegs =
      page === undefined
        ? undefined
        : legs.map((each, at) =>
            // The same airline's flights that day read the same page.
            at === index ||
            (each.carrier === leg.carrier &&
              each.departs.slice(0, 10) === leg.departs.slice(0, 10))
              ? Object.assign({}, each, { statusPage: page })
              : each
          );
    await setTripWatch(db, {
      id: trip.id,
      legs: changedLegs,
      everyMinutes: input.every,
      fasterAgreed: input.every === 15 ? true : undefined,
      nextCheckAt: now,
      now,
    });
    await lookAtTripNow(trip.id, now);
    page ??= leg.statusPage;
    return {
      done: true,
      line:
        input.every === 15
          ? fillTrip(tripWords.fasterSet, { flight: flightOf(leg) })
          : page === undefined
            ? fillTrip(tripWords.hourlySet, { flight: flightOf(leg) })
            : fillTrip(tripWords.pageSet, {
                flight: flightOf(leg),
                site: siteOf(page) ?? "that page",
              }),
    };
  },
});

// trips-leave-by --------------------------------------------------------------------------------

const leaveBy = registeredTool("tool/trips-leave-by", {
  availableInSubagents: false,
  inputSchema: z.object({ trip: tripRef }),
  async execute({ trip: ref }, context) {
    const here = await directTurn(context);
    if (!here) return onlyHere;
    const trip = await tripNamed(here.userId, ref);
    const now = Date.now();
    const legs = trip ? legsOf(trip) : [];
    const leg = trip ? legs[nextLegIndex(legs, now, trip.zone)] : undefined;
    const leaves = leg && trip ? departsAt(leg, trip.zone) : undefined;
    if (
      !trip ||
      !leg ||
      leaves === undefined ||
      leaves < now ||
      leaves - now > 24 * 60 * minuteMs
    ) {
      return { done: false, line: tripWords.noTripToday };
    }
    const airport = airportOf(leg.from);
    const flight = flightOf(leg);
    if (!airport) return { done: false, line: tripWords.noTripToday };
    const point = await presenceOf(db, { userId: here.userId, now }).catch(
      () => undefined
    );
    if (!point) {
      return {
        done: false,
        line: fillTrip(tripWords.leaveByNoPoint, { flight }),
        askLocation: true,
      };
    }
    const result = leaveByFor({
      point: {
        latitude: point.latitude,
        longitude: point.longitude,
        at: point.at.getTime(),
        until: point.until.getTime(),
      },
      airport,
      departsAt: leaves,
      abroad: crossesBorder(leg.from, leg.to),
      now,
    });
    if (!result) {
      return {
        done: false,
        line: fillTrip(tripWords.leaveByFar, {
          flight,
          airport: airportWords(leg.from),
        }),
      };
    }
    const zone = zoneAt(leg.from, trip.zone);
    return {
      done: true,
      line: fillTrip(result.late ? tripWords.leaveByLate : tripWords.leaveBy, {
        flight,
        departs: clockWords(leg.departs.slice(11, 16)),
        time: instantClock(result.leaveAt, zone),
        distance: aboutDistance(result.distanceM).replace(/^about /u, ""),
        airport: airportWords(leg.from),
      }),
    };
  },
});

// trips-expenses --------------------------------------------------------------------------------

const expensesSchema = z.object({
  trip: tripRef,
  action: z.enum(["show", "workbook"]),
});
type ExpensesInput = z.infer<typeof expensesSchema>;

const expensesTool = registeredTool("tool/trips-expenses", {
  availableInSubagents: false,
  inputSchema: expensesSchema,
  approval: slotApproval<ExpensesInput>("trips-expenses", {
    ask: (input, notes) =>
      `${input.action === "workbook" ? "Make that trip's receipts into a workbook?" : "Show that trip's receipts?"}${notes ? ` ${notes}` : ""}`,
  }),
  async execute(input, context) {
    const here = await directTurn(context);
    if (!here) return onlyHere;
    const trip = await tripNamed(here.userId, input.trip);
    const now = Date.now();
    const owner = trip ? await ownerOf(trip, now) : undefined;
    if (!trip || !owner) return { done: false, line: tripWords.gone };
    if (input.action === "show") {
      const shown = await sendExpenses({
        trip,
        owner,
        key: `trip-expenses:${here.turn.turnKey}`,
        now,
      });
      return {
        done: true,
        note: "The receipts and their total are in the chat already. Add nothing.",
        count: shown.count,
      };
    }
    const started = await startExpensesWorkbook({ trip, owner, now });
    return { done: started.started, line: started.line };
  },
});

// trips-share -----------------------------------------------------------------------------------

const shareSchema = z.object({
  trip: tripRef,
  group: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .describe(tripsShareWords.parameter("group")),
});
type ShareInput = z.infer<typeof shareSchema>;

const shareTrip = registeredTool("tool/trips-share", {
  availableInSubagents: false,
  inputSchema: shareSchema,
  approval: slotApproval<ShareInput>("trips-share", {
    always: true,
    ask: (input, notes) =>
      `${fillTrip(tripWords.groupAsk, { title: input.trip === undefined ? "the trip that flies soonest" : `trip ${input.trip}`, group: input.group })}${notes ? ` ${notes}` : ""}`,
  }),
  async execute(input, context) {
    const here = await directTurn(context);
    if (!here) return onlyHere;
    const trip = await tripNamed(here.userId, input.trip);
    const now = Date.now();
    const owner = trip ? await ownerOf(trip, now) : undefined;
    if (!trip || !owner || trip.status !== "active")
      return { done: false, line: tripWords.gone };
    const found = await groupNamedBy(here.userId, input.group);
    if (!found.matched) {
      return {
        done: false,
        line:
          found.choices.length === 0
            ? tripWords.groupNone
            : fillTrip(tripWords.groupWhich, {
                groups: found.choices.join(", "),
              }),
      };
    }
    // Their yes named the group as they typed it: one found by part of its name is asked again
    // with its full name, never pinned (cold audit 251).
    if (!found.exact) {
      return {
        done: false,
        line: fillTrip(tripWords.groupCalled, { group: found.name }),
      };
    }
    const line = await pinTripInGroup({ trip, owner, group: found.group, now });
    return { done: true, line };
  },
});

// trips-update ----------------------------------------------------------------------------------

const updateSchema = z.object({
  trip: tripRef,
  action: z.enum(["follow", "pause", "resume", "stop"]),
});
type UpdateInput = z.infer<typeof updateSchema>;

const updateWords: Readonly<Record<UpdateInput["action"], string>> = {
  follow: "look after",
  pause: "pause",
  resume: "resume",
  stop: "stop",
};

/** Their own word for what a call does, so a stop the turn read elsewhere never stops a trip. */
const updateVerbs: Readonly<Record<UpdateInput["action"], RegExp>> = {
  follow:
    /\b(?:yes|yeah|yep|sure|ok|okay|follow|look after|track|watch|take it on)\b|हाँ|हां/iu,
  pause: /\b(?:pause|hold|mute|snooze|stop for now|roko)\b|रोक/iu,
  resume:
    /\b(?:resume|restart|start|unpause|continue|back on|again|chalu)\b|चालू/iu,
  stop: /\b(?:stop|cancel|end|delete|remove|forget|drop|no longer|don't need|dont need|hatao|band)\b|हटा|बंद/iu,
};

async function updateTrip(trip: TripRow, input: UpdateInput) {
  const now = Date.now();
  const owner = await ownerOf(trip, now);
  if (!owner) return { done: false, line: tripWords.gone };
  if (input.action === "follow") {
    if (trip.status !== "offered") {
      return {
        done: true,
        line: fillTrip(tripWords.madeAgain, { title: trip.title }),
      };
    }
    await takeUpTrip(trip, owner, now);
    await lookAtTripNow(trip.id, now);
    return {
      done: true,
      line: fillTrip(tripWords.offerTaken, { title: trip.title }),
    };
  }
  if (trip.status === "offered") {
    await setTripStatus(db, {
      id: trip.id,
      status: "cancelled",
      from: ["offered"],
      now,
    });
    return {
      done: true,
      line: fillTrip(tripWords.offerDeclined, { title: trip.title }),
    };
  }
  const changed = await setTripStatus(db, {
    id: trip.id,
    status:
      input.action === "stop"
        ? "cancelled"
        : input.action === "pause"
          ? "paused"
          : "active",
    from: input.action === "resume" ? ["paused"] : ["active", "paused"],
    nextCheckAt:
      input.action === "resume"
        ? now
        : input.action === "pause"
          ? null
          : undefined,
    now,
  });
  if (!changed) return { done: false, line: tripWords.gone };
  await showTrip(trip.id, { now });
  const template =
    input.action === "stop"
      ? tripWords.stopped
      : input.action === "pause"
        ? tripWords.paused
        : tripWords.resumed;
  return { done: true, line: fillTrip(template, { title: trip.title }) };
}

const updateTool = registeredTool("tool/trips-update", {
  availableInSubagents: false,
  inputSchema: updateSchema,
  approval: slotApproval<UpdateInput>("trips-update", {
    ask: (input, notes) =>
      `Okay to ${updateWords[input.action]} that trip?${notes ? ` ${notes}` : ""}`,
    theirVerb: ({ action }) => updateVerbs[action],
  }),
  async execute(input, context) {
    const here = await directTurn(context);
    if (!here) return onlyHere;
    const trip = await tripNamed(here.userId, input.trip);
    if (!trip || !tripIsOpen(trip.status))
      return { done: false, line: tripWords.gone };
    return updateTrip(trip, input).catch((cause: unknown) => {
      logFailure("trip update", cause);
      return { done: false, line: tripWords.gone };
    });
  },
});

export default defineDynamic(async (context) => {
  const turn = turnAttributes(context.session.auth);
  if (turn?.inGroup === true)
    return resolveModeTools(context, { interactive: {} });
  const always = { "trips-add": addTrip };
  // The rest only once they have a trip, so a turn with none carries one tool, not seven.
  const any =
    turn === undefined
      ? true
      : await context.memo(["trips", context.turn?.id ?? null], async () => {
          const userId = await conversationUserId(
            db,
            turn.conversationId
          ).catch(() => undefined);
          if (!userId) return false;
          const open = await tripsOfUser(db, { userId, open: true }).catch(
            () => []
          );
          return open.length > 0;
        });
  return resolveModeTools(context, {
    interactive: any
      ? {
          ...always,
          "trips-list": listTrips,
          "trips-watch": watchTrip,
          "trips-leave-by": leaveBy,
          "trips-expenses": expensesTool,
          "trips-share": shareTrip,
          "trips-update": updateTool,
        }
      : always,
  });
});
