import { defineDynamic } from "eve/tools";
import type { ToolContext } from "eve/tools";
import { z } from "zod";
import { formats } from "@core/ports/formats";
import { readWhen } from "@core/safety/when-said";
import type { When } from "@core/safety/when-said";
import { noteEventLengths, slotApproval } from "@agent/lib/messaging/taint";
import {
  askedOnTheirClock,
  rangeShownIn,
  rangeShownToThem,
} from "@agent/lib/google-workspace/zone";
import {
  connectionFirst,
  yesWaitsForGrant,
} from "@agent/lib/google-workspace/client";
import {
  calendarDeleteSchema,
  calendarEventSchema,
  calendarUpdateSchema,
  checkCalendarAvailability,
  createCalendarEvent,
  deleteCalendarEvent,
  listCalendarRead,
  updateCalendarEvent,
} from "@agent/lib/google-workspace/calendar";
import { asConnectorRead } from "@agent/lib/google-workspace/read";
import { accountField, onAccount } from "@agent/lib/google-workspace/accounts";
import { resolveConnectedTools } from "@agent/lib/tool-scope";
import { findMeetingTimes, meetingTimesSchema } from "@agent/lib/work/schedule";
import { registeredTool } from "@agent/lib/registry/define";

export const calendarListEvents = registeredTool("tool/calendar-list-events", {
  inputSchema: z.object({
    calendarId: z.string().default("primary"),
    maxResults: z.number().int().min(1).max(50).default(20),
    timeMax: formats.isoDatetime({ offset: true }),
    timeMin: formats.isoDatetime({ offset: true }),
    account: accountField,
  }),
  async execute(input, ctx) {
    const { read, whole } = await onAccount(input.account, () =>
      listCalendarRead(ctx, input)
    );
    // Each event's own length, so a move that keeps it asks nothing of its end (SXS2-C2-5).
    await noteEventLengths(ctx.session.auth, read.events);
    // Their own events' ids, so a monitor on one of them (MN1) names an id this read gave. The
    // lists Google's own answer proves whole go beside it, for a count of them (OWN217).
    return asConnectorRead(
      ctx,
      JSON.stringify(read),
      { issued: read.events.map((event) => event.id) },
      whole
    );
  },
});

export const calendarCheckAvailability = registeredTool(
  "tool/calendar-check-availability",
  {
    inputSchema: z.object({
      calendars: z.array(z.string()).min(1).max(10).default(["primary"]),
      timeMax: formats.isoDatetime({ offset: true }),
      timeMin: formats.isoDatetime({ offset: true }),
      timezone: z.string().min(1).default("UTC"),
      account: accountField,
    }),
    async execute(input, ctx) {
      return asConnectorRead(
        ctx,
        JSON.stringify(
          await onAccount(input.account, () =>
            checkCalendarAvailability(ctx, input)
          )
        )
      );
    },
  }
);

export const calendarFindTimes = registeredTool("tool/calendar-find-times", {
  inputSchema: meetingTimesSchema.extend({ account: accountField }),
  async execute(input, ctx) {
    const found = await onAccount(input.account, () =>
      findMeetingTimes(ctx, "google", {
        people: input.people,
        from: input.from,
        to: input.to,
        minutes: input.durationMinutes,
        count: input.count,
        proposed: input.proposed,
      })
    );
    return asConnectorRead(ctx, JSON.stringify(found));
  },
});

/** A start and an end as a question or a link shows them: on their clock, both ends named. */
type RangeShown = (start: When, end: When | undefined) => string;

/** Who it reaches: guests by address, or "just you" for a hold nobody is invited to (SXS2-C2-6). */
function guestsShown(attendees: readonly string[], videoLink: boolean) {
  const meet = videoLink ? " with a Google Meet link" : "";
  return attendees.length === 0
    ? `, just you${meet}`
    : ` with ${attendees.join(", ")}${meet}`;
}

/**
 * What adding this event does, in our words after "I'll" or "Okay to": its name, its day and both
 * ends on their clock, and who it reaches, so the question shows the length and that nobody is
 * invited ("3:00-4:00 pm IST, just you") and never only a start (scenario 17, SXS2-C2-6).
 */
function addWords(
  input: z.infer<typeof calendarEventSchema>,
  shown: RangeShown
) {
  const start = readWhen(input.start);
  const end = readWhen(input.end);
  return `add "${input.summary.slice(0, 180)}"${start ? ` on ${shown(start, end)}` : ""}${guestsShown(input.attendees, input.videoLink)}`;
}

/** What changing an event does, in the same words: only what changes. */
function changeWords(
  input: z.infer<typeof calendarUpdateSchema>,
  shown: RangeShown
) {
  const start = input.start ? readWhen(input.start) : undefined;
  const end = input.end ? readWhen(input.end) : undefined;
  const changes = [
    input.summary ? `call it "${input.summary.slice(0, 180)}"` : "",
    start ? `move it to ${shown(start, end)}` : "",
    input.location ? `set the place to ${input.location.slice(0, 120)}` : "",
    input.attendees ? `invite ${input.attendees.join(", ")}` : "",
    input.description ? "change its notes" : "",
  ].filter(Boolean);
  return `change that event: ${changes.join(", ") || "as asked"}`;
}

const deleteWords = "delete that event from your calendar";

const createInputSchema = calendarEventSchema.extend({ account: accountField });
const updateInputSchema = calendarUpdateSchema.extend({
  account: accountField,
});
const deleteInputSchema = calendarDeleteSchema.extend({
  account: accountField,
});

/** What a calendar change needs of their Google connection, checked before any question (OQ5). */
const calendarWrite = {
  provider: "google",
  ability: "calendar.write",
  why: "add, change or delete events on their calendar",
} as const;

/**
 * The same words for a link, which says them before any question is built (MZ1): their zone is
 * read first, so the stretch reads as the question would show it.
 */
async function linkWords(
  ctx: Pick<ToolContext, "session">,
  words: (shown: RangeShown) => string,
  start: When | undefined,
  end: When | undefined
) {
  const shown =
    start === undefined ? "" : await rangeShownIn(ctx.session.auth, start, end);
  return words(() => shown);
}

export const calendarCreateEvent = registeredTool(
  "tool/calendar-create-event",
  {
    inputSchema: createInputSchema,
    // It reaches other people in their name, so they say yes to this one, having seen it. A
    // connection that cannot add events gets the link first, never a question it cannot then keep:
    // where the permission is the one reason, the link names the event and their OK there is its
    // yes, so it is not asked again once they are connected (OQ5, MZ1, SXS2-C2-1).
    approval: connectionFirst(
      askedOnTheirClock(
        slotApproval<z.infer<typeof createInputSchema>>(
          "calendar-create-event",
          {
            always: true,
            ask: (input, notes) =>
              `Okay to ${addWords(input, rangeShownToThem)}? ${notes}`.trim(),
          }
        )
      ),
      {
        ...calendarWrite,
        account: (input) => input?.account,
        shown: async (call) => {
          const input = createInputSchema.parse(call.toolInput);
          return linkWords(
            call,
            (shown) => addWords(input, shown),
            readWhen(input.start),
            readWhen(input.end)
          );
        },
      }
    ),
    async execute(input, ctx) {
      // A yes spent on a call their connection turned out not to allow waits for the link it needs,
      // which then runs it with no second question (SXS2-C2-1).
      return yesWaitsForGrant(
        ctx,
        {
          tool: "calendar-create-event",
          input,
          words: () =>
            linkWords(
              ctx,
              (shown) => addWords(input, shown),
              readWhen(input.start),
              readWhen(input.end)
            ),
        },
        async () => ({
          created: true,
          event: await onAccount(input.account, () =>
            createCalendarEvent(ctx, input)
          ),
        })
      );
    },
  }
);

export const calendarUpdateEvent = registeredTool(
  "tool/calendar-update-event",
  {
    inputSchema: updateInputSchema,
    approval: connectionFirst(
      askedOnTheirClock(
        slotApproval<z.infer<typeof updateInputSchema>>(
          "calendar-update-event",
          {
            always: true,
            ask: (input, notes) =>
              `Okay to ${changeWords(input, rangeShownToThem)}? ${notes}`.trim(),
          }
        )
      ),
      {
        ...calendarWrite,
        account: (input) => input?.account,
        shown: async (call) => {
          const input = updateInputSchema.parse(call.toolInput);
          return linkWords(
            call,
            (shown) => changeWords(input, shown),
            input.start ? readWhen(input.start) : undefined,
            input.end ? readWhen(input.end) : undefined
          );
        },
      }
    ),
    async execute(input, ctx) {
      return yesWaitsForGrant(
        ctx,
        {
          tool: "calendar-update-event",
          input,
          words: () =>
            linkWords(
              ctx,
              (shown) => changeWords(input, shown),
              input.start ? readWhen(input.start) : undefined,
              input.end ? readWhen(input.end) : undefined
            ),
        },
        async () => ({
          updated: true,
          event: await onAccount(input.account, () =>
            updateCalendarEvent(ctx, input)
          ),
        })
      );
    },
  }
);

export const calendarDeleteEvent = registeredTool(
  "tool/calendar-delete-event",
  {
    inputSchema: deleteInputSchema,
    approval: connectionFirst(
      slotApproval<z.infer<typeof deleteInputSchema>>("calendar-delete-event", {
        always: true,
        ask: (_input, notes) =>
          `Okay to ${deleteWords}? Anyone invited will be told. ${notes}`.trim(),
      }),
      {
        ...calendarWrite,
        account: (input) => input?.account,
        shown: () => Promise.resolve(deleteWords),
      }
    ),
    async execute(input, ctx) {
      return yesWaitsForGrant(
        ctx,
        {
          tool: "calendar-delete-event",
          input,
          words: () => Promise.resolve(deleteWords),
        },
        () => onAccount(input.account, () => deleteCalendarEvent(ctx, input))
      );
    },
  }
);

export default defineDynamic((context) =>
  resolveConnectedTools(context, ["google"], {
    interactive: {
      "calendar-check-availability": calendarCheckAvailability,
      "calendar-create-event": calendarCreateEvent,
      "calendar-delete-event": calendarDeleteEvent,
      "calendar-find-times": calendarFindTimes,
      "calendar-list-events": calendarListEvents,
      "calendar-update-event": calendarUpdateEvent,
    },
    "scheduled-worker": {
      "calendar-check-availability": calendarCheckAvailability,
      "calendar-find-times": calendarFindTimes,
      "calendar-list-events": calendarListEvents,
    },
    // A connector worker reads their calendar and writes nothing (8A, CH9), and finds free times
    // on it, kept as a read, so a time it names stands (OWN65).
    "task-worker": {
      "calendar-find-times": calendarFindTimes,
      "calendar-list-events": calendarListEvents,
    },
  })
);
