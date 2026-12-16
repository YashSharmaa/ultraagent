/**
 * Outlook mail and calendar on a Microsoft account, as Gmail and Google Calendar are on a Google
 * one: the same port, the same reads through `read.ts`, and every write asked about, bound to
 * exactly what it does. Each call goes on the person's Microsoft grant to the Outlook adapters
 * and nowhere else, or, for an Outlook they connected through the app-connection service while
 * our own Microsoft app is not registered here, to the same adapters through that service's relay
 * on their account (OLK2), with the same questions. Off unless the market turns on
 * `outlookConnector`, and the relay unless it turns on `outlookThroughApps` too.
 */
import { defineDynamic } from "eve/tools";
import type { ToolContext } from "eve/tools";
import { z } from "zod";
import { formats } from "@core/ports/formats";
import controlPlane from "@config/control-plane";
import { thirdPartyAsk } from "@core/turn/disclosure";
import { readWhen } from "@core/safety/when-said";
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
import {
  draftGmail,
  GMAIL_UPDATE_ACTIONS,
  gmailSendSchema,
  mailActionHash,
  mailUpdateWords,
  readGmailThread,
  searchGmail,
  withEveryMatch,
  withMoreMatched,
  sendGmail,
  updateGmail,
  draftWords,
} from "@agent/lib/google-workspace/gmail";
import { connectionFirst } from "@agent/lib/google-workspace/client";
import {
  mailMovedShown,
  movedWords,
} from "@agent/lib/google-workspace/unsubscribe";
import { asConnectorRead } from "@agent/lib/google-workspace/read";
import { checkWorkInbox } from "@agent/lib/google-workspace/work-inbox";
import { slotApproval } from "@agent/lib/messaging/taint";
import { undoneNote, withUndo } from "@agent/lib/messaging/undo";
import {
  askedOnTheirClock,
  shownToThem,
} from "@agent/lib/google-workspace/zone";
import { asThirdPartyMessage } from "@agent/lib/messaging/third-party";
import {
  isKeptOutStop,
  keptOutFirst,
  keptOutShown,
  ownMailboxSend,
  unlessKeptOut,
} from "@agent/lib/messaging/keep-out";
import { resolveConnectedTools } from "@agent/lib/tool-scope";
import { findMeetingTimes, meetingTimesSchema } from "@agent/lib/work/schedule";
import { heldAfterCount } from "@agent/lib/work/mailbox";
import { scopeFromPrincipal } from "@agent/lib/principal-scope";
import { resolveTurnRouting } from "@agent/lib/turn-routing";
import { readUserProfile } from "@db/services/user-profile";
import { registeredTool } from "@agent/lib/registry/define";

const microsoft = "microsoft" as const;

/** The ids and senders Outlook handed over, which only this code can vouch for. */
function fieldsOf(
  messages: readonly {
    readonly id?: string | undefined;
    readonly threadId?: string | undefined;
    readonly from?: string | undefined;
  }[]
) {
  return {
    issued: messages.flatMap(({ id, threadId }) =>
      [id, threadId].flatMap((value) => value ?? [])
    ),
    senders: messages.flatMap(({ from }) => (from ? [from] : [])),
  };
}

export const outlookSearch = registeredTool("tool/outlook-search", {
  inputSchema: z.object({
    maxResults: z.number().int().min(1).max(25).default(10),
    query: z.string().min(1).max(1_000),
  }),
  async execute(input, ctx) {
    // A job's count of this mailbox already answered: no fresh search of it (QCN35).
    const held = await heldAfterCount(ctx.session.auth, microsoft, {});
    if (held !== undefined) return { messages: [], note: held };
    const messages = await searchGmail(
      ctx,
      input.query,
      input.maxResults,
      microsoft
    );
    // A clinic's or a practice's mailbox is a sign of work on patients, as in Gmail (A2B8).
    void checkWorkInbox(ctx, messages, microsoft);
    // Our own lines beside the screened read, never inside it as if a mail had said it: all that
    // matched (SF5), or more matched and how to see more (SXS3-12).
    return withMoreMatched(
      withEveryMatch(
        await asConnectorRead(
          ctx,
          JSON.stringify({ messages }),
          fieldsOf(messages),
          // Our own word that the list is all that matched (fd-close, OWN196): a count of it.
          messages.whole ? ["messages"] : []
        ),
        messages
      ),
      messages,
      input.query,
      microsoft
    );
  },
});

export const outlookReadThread = registeredTool("tool/outlook-read-thread", {
  inputSchema: z.object({ threadId: z.string().min(1).max(400) }),
  async execute(input, ctx) {
    // After a count, a listed row's own thread alone, a few a job (QCN35).
    const held = await heldAfterCount(ctx.session.auth, microsoft, {
      thread: input.threadId,
    });
    if (held !== undefined) return { read: false, note: held };
    const thread = await readGmailThread(ctx, input.threadId, microsoft);
    void checkWorkInbox(ctx, thread.messages, microsoft);
    return asConnectorRead(
      ctx,
      JSON.stringify({ thread }),
      fieldsOf(thread.messages)
    );
  },
});

const updateInputSchema = z.object({
  messageIds: z.array(z.string().min(1).max(400)).min(1).max(100),
  update: z.enum(GMAIL_UPDATE_ACTIONS),
});

export const outlookUpdate = registeredTool("tool/outlook-update", {
  inputSchema: updateInputSchema,
  // Nothing is asked that their connection cannot then do: the link comes first (OQ5).
  approval: connectionFirst(
    slotApproval<z.infer<typeof updateInputSchema>>("outlook-update", {
      ask: ({ messageIds, update }, notes) =>
        `Okay to ${mailUpdateWords[update].asked(mailMovedShown(messageIds, "microsoft"))} in Outlook? ${notes}`.trim(),
      theirVerb: ({ update }) => mailUpdateWords[update].said,
    }),
    {
      provider: "microsoft",
      ability: "mail.organize",
      why: "move, archive or mark their mail",
      shown: (call) => movedWords(call, "microsoft"),
    }
  ),
  async execute(input, ctx) {
    const updated = await updateGmail(
      ctx,
      input.messageIds,
      input.update,
      microsoft
    );
    return { update: updated.action, updatedCount: updated.updatedCount };
  },
});

export const outlookDraft = registeredTool("tool/outlook-draft", {
  inputSchema: gmailSendSchema,
  // The link first where Outlook cannot save drafts yet, and its OK the one yes (PW5, as gmail-draft).
  approval: connectionFirst(
    keptOutFirst(
      slotApproval<z.infer<typeof gmailSendSchema>>("outlook-draft", {
        ask: (input, notes) =>
          `Okay to save a draft to ${[...input.to, ...input.cc, ...input.bcc].join(", ")} in your Outlook? It won't send. ${notes}`.trim(),
      }),
      ownMailboxSend
    ),
    {
      provider: "microsoft",
      ability: "mail.draft",
      why: "save a draft in their mail",
      shown: async (call) =>
        draftWords(gmailSendSchema.parse(call.toolInput), "Outlook"),
    }
  ),
  async execute(input, ctx) {
    const saved = await draftGmail(ctx, input, microsoft);
    return { drafted: true, draftId: saved.draftId, threadId: saved.threadId };
  },
});

/** As it should reach someone who is not the person: who it is from, the first time. */
async function labelledForThirdParty(
  ctx: ToolContext,
  input: z.infer<typeof gmailSendSchema>
) {
  const auth = ctx.session.auth.current;
  if (!auth) throw new Error("An authenticated user is required to send mail.");
  const scope = scopeFromPrincipal(auth);
  const [{ market }, profile] = await Promise.all([
    resolveTurnRouting(ctx.session.auth),
    readUserProfile(scope),
  ]);
  return asThirdPartyMessage({
    market,
    userId: scope.userId.replace(/^better-auth:/u, ""),
    recipients: [...input.to, ...input.cc, ...input.bcc],
    body: input.body,
    userName: profile.firstName,
    subject: input.subject,
    shown: keptOutShown(ctx.callId),
  });
}

export const outlookSend = registeredTool("tool/outlook-send", {
  availableInSubagents: false,
  inputSchema: gmailSendSchema,
  approval: keptOutFirst(
    slotApproval<z.infer<typeof gmailSendSchema>>("outlook-send", {
      always: true,
      ask: (input, notes) =>
        [
          notes,
          thirdPartyAsk(
            {
              to: input.to,
              cc: input.cc,
              bcc: input.bcc,
              subject: input.subject,
              body: input.body,
            },
            controlPlane.copy.thirdPartyAsk
          ),
        ]
          .filter((part) => part !== "")
          .join("\n\n"),
    }),
    ownMailboxSend
  ),
  async execute(input, ctx) {
    const message = await unlessKeptOut(() =>
      labelledForThirdParty(ctx, input)
    );
    if (isKeptOutStop(message)) return message;
    // 20 s to take it back after their yes, as for Gmail (BD3).
    const held = await withUndo({
      auth: ctx.session.auth,
      kind: "mail",
      signal: ctx.abortSignal,
      send: () => sendGmail(ctx, { ...input, body: message.body }, microsoft),
    });
    if (!held.sent) return { sent: false, undone: true, note: undoneNote };
    const sent = held.result;
    await message.delivered();
    return {
      messageId: sent.id,
      sent: true,
      threadId: sent.threadId,
      approvedAs: mailActionHash(ctx.callId, input).slice(0, 16),
    };
  },
});

const listSchema = z.object({
  calendarId: z.string().default("primary"),
  maxResults: z.number().int().min(1).max(50).default(20),
  timeMax: formats.isoDatetime({ offset: true }),
  timeMin: formats.isoDatetime({ offset: true }),
});

export const outlookCalendarListEvents = registeredTool(
  "tool/outlook-calendar-list-events",
  {
    inputSchema: listSchema,
    async execute(input, ctx) {
      // The view Graph's own answer proves whole goes beside it, for a count of it (OWN217).
      const { read, whole } = await listCalendarRead(ctx, input, microsoft);
      return asConnectorRead(ctx, JSON.stringify(read), undefined, whole);
    },
  }
);

export const outlookCalendarCheckAvailability = registeredTool(
  "tool/outlook-calendar-check-availability",
  {
    inputSchema: z.object({
      calendars: z.array(z.string()).min(1).max(10).default(["primary"]),
      timeMax: formats.isoDatetime({ offset: true }),
      timeMin: formats.isoDatetime({ offset: true }),
      timezone: z.string().min(1).default("UTC"),
    }),
    async execute(input, ctx) {
      return asConnectorRead(
        ctx,
        JSON.stringify(await checkCalendarAvailability(ctx, input, microsoft))
      );
    },
  }
);

export const outlookCalendarFindTimes = registeredTool(
  "tool/outlook-calendar-find-times",
  {
    inputSchema: meetingTimesSchema,
    async execute(input, ctx) {
      const found = await findMeetingTimes(ctx, microsoft, {
        people: input.people,
        from: input.from,
        to: input.to,
        minutes: input.durationMinutes,
        count: input.count,
        proposed: input.proposed,
      });
      return asConnectorRead(ctx, JSON.stringify(found));
    },
  }
);

export const outlookCalendarCreateEvent = registeredTool(
  "tool/outlook-calendar-create-event",
  {
    inputSchema: calendarEventSchema,
    approval: askedOnTheirClock(
      slotApproval<z.infer<typeof calendarEventSchema>>(
        "outlook-calendar-create-event",
        {
          always: true,
          ask: (input, notes) => {
            const start = readWhen(input.start);
            const guests =
              input.attendees.length === 0
                ? ""
                : ` with ${input.attendees.join(", ")}`;
            const teams = input.videoLink ? " with a Teams link" : "";
            return `Okay to add "${input.summary.slice(0, 180)}" to your Outlook calendar${start ? ` on ${shownToThem(start)}` : ""}${guests}${teams}? ${notes}`.trim();
          },
        }
      )
    ),
    async execute(input, ctx) {
      return {
        created: true,
        event: await createCalendarEvent(ctx, input, microsoft),
      };
    },
  }
);

export const outlookCalendarUpdateEvent = registeredTool(
  "tool/outlook-calendar-update-event",
  {
    inputSchema: calendarUpdateSchema,
    approval: askedOnTheirClock(
      slotApproval<z.infer<typeof calendarUpdateSchema>>(
        "outlook-calendar-update-event",
        {
          always: true,
          ask: (input, notes) => {
            const start = input.start ? readWhen(input.start) : undefined;
            const changes = [
              input.summary ? `call it "${input.summary.slice(0, 180)}"` : "",
              start ? `move it to ${shownToThem(start)}` : "",
              input.location
                ? `set the place to ${input.location.slice(0, 120)}`
                : "",
              input.attendees ? `invite ${input.attendees.join(", ")}` : "",
              input.description ? "change its notes" : "",
            ].filter(Boolean);
            return `Okay to change that Outlook event: ${changes.join(", ") || "as asked"}? ${notes}`.trim();
          },
        }
      )
    ),
    async execute(input, ctx) {
      return {
        updated: true,
        event: await updateCalendarEvent(ctx, input, microsoft),
      };
    },
  }
);

export const outlookCalendarDeleteEvent = registeredTool(
  "tool/outlook-calendar-delete-event",
  {
    inputSchema: calendarDeleteSchema,
    approval: slotApproval<z.infer<typeof calendarDeleteSchema>>(
      "outlook-calendar-delete-event",
      {
        always: true,
        ask: (_input, notes) =>
          `Okay to delete that event from your Outlook calendar? Anyone invited will be told. ${notes}`.trim(),
      }
    ),
    async execute(input, ctx) {
      return deleteCalendarEvent(ctx, input, microsoft);
    },
  }
);

export default defineDynamic((context) =>
  // Our own Microsoft grant, or an Outlook the connection service holds, read through the relay.
  resolveConnectedTools(context, ["microsoft", "app:outlook"], {
    interactive: {
      "outlook-calendar-check-availability": outlookCalendarCheckAvailability,
      "outlook-calendar-create-event": outlookCalendarCreateEvent,
      "outlook-calendar-delete-event": outlookCalendarDeleteEvent,
      "outlook-calendar-find-times": outlookCalendarFindTimes,
      "outlook-calendar-list-events": outlookCalendarListEvents,
      "outlook-calendar-update-event": outlookCalendarUpdateEvent,
      "outlook-draft": outlookDraft,
      "outlook-read-thread": outlookReadThread,
      "outlook-search": outlookSearch,
      "outlook-send": outlookSend,
      "outlook-update": outlookUpdate,
    },
    "scheduled-worker": {
      "outlook-calendar-check-availability": outlookCalendarCheckAvailability,
      "outlook-calendar-find-times": outlookCalendarFindTimes,
      "outlook-calendar-list-events": outlookCalendarListEvents,
      "outlook-read-thread": outlookReadThread,
      "outlook-search": outlookSearch,
    },
    // A connector worker reads their Outlook mail and calendar and writes nothing (8A, CH9).
    "task-worker": {
      // Free times on their calendar, kept as a read (OWN65).
      "outlook-calendar-find-times": outlookCalendarFindTimes,
      "outlook-calendar-list-events": outlookCalendarListEvents,
      "outlook-read-thread": outlookReadThread,
      "outlook-search": outlookSearch,
    },
  })
);
