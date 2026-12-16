/**
 * Every Graph request our own Outlook adapters make, made on fakes (OLK3): a mailbox and a
 * calendar in Graph's wire format, every method of each adapter called with the inputs that reach
 * every request they send, and a relay that records what it was handed. The relay's route table
 * is held to these both ways (`tests/compose/outlook-relay.test.ts`), and each adapter's contract
 * test runs them through a relay and by token and compares the two. Nothing here reaches Microsoft.
 */
import type { Ctl } from "@core/ports/common";
import type { CalendarPort } from "@core/ports/calendar";
import type {
  ConnectorAccess,
  ConnectorRelay,
  ConnectorRelayRequest,
} from "@core/ports/connector";
import type { MailOutgoing, MailPort } from "@core/ports/mail";

const message = {
  id: "AAMk1",
  conversationId: "conv-1",
  from: { emailAddress: { name: "Ana", address: "ana@example.com" } },
  toRecipients: [{ emailAddress: { address: "me@example.com" } }],
  subject: "lunch",
  receivedDateTime: "2026-11-08T10:00:00Z",
  internetMessageId: "<a1@example.com>",
  bodyPreview: "Lunch on Friday?",
  categories: [],
  isRead: false,
  isDraft: false,
  flag: { flagStatus: "notFlagged" },
  hasAttachments: true,
  body: { contentType: "text", content: "Lunch on Friday?" },
};

const event = {
  id: "EV1",
  subject: "Dentist",
  start: { dateTime: "2026-11-10T15:00:00.0000000", timeZone: "UTC" },
  end: { dateTime: "2026-11-10T16:00:00.0000000", timeZone: "UTC" },
  isAllDay: false,
  attendees: [{ emailAddress: { address: "ana@example.com" } }],
  organizer: { emailAddress: { address: "me@example.com" } },
  showAs: "busy",
  isCancelled: false,
};

/** One request as a fake Graph saw it, by token or through a relay. */
export interface SeenRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | undefined;
}

/** Graph's mailbox: a thread, one key already sent under (`sent-key`), drafts made on demand. */
export function graphMail(request: SeenRequest): Response {
  const url = new URL(request.url);
  const path = url.pathname.replace("/v1.0/me", "");
  const filter = url.searchParams.get("$filter") ?? "";
  if (
    path === "/messages" &&
    filter.startsWith("singleValueExtendedProperties")
  ) {
    return Response.json({
      value: filter.includes("'sent-key'")
        ? [{ id: "SENT1", conversationId: "conv-1", isDraft: false }]
        : [],
    });
  }
  if (path.endsWith("/attachments")) {
    return Response.json({
      value: [{ id: "att1", name: "menu.pdf", size: 12 }],
    });
  }
  if (/^\/messages\/[^/]+$/u.test(path) && request.method === "GET") {
    return Response.json({
      id: "AAMk1",
      from: message.from,
      internetMessageHeaders: [
        { name: "List-Unsubscribe", value: "<https://example.com/off>" },
      ],
    });
  }
  if (request.method === "GET") return Response.json({ value: [message] });
  if (path.endsWith("/createReply")) {
    return Response.json({ id: "DRAFT1", conversationId: "conv-1" });
  }
  if (path.endsWith("/send")) return new Response(null, { status: 202 });
  if (path.endsWith("/move")) return Response.json({ id: "moved" });
  if (request.method === "DELETE") return new Response(null, { status: 204 });
  return Response.json({ id: "DRAFT1", conversationId: "conv-1" });
}

/** Graph's calendar: two events in the window, another's busy time, and an event to change. */
export function graphCalendar(request: SeenRequest): Response {
  const { pathname } = new URL(request.url);
  if (pathname.endsWith("/calendarView")) {
    return Response.json({
      value: [event, { ...event, id: "EV2", showAs: "free" }],
    });
  }
  if (pathname.endsWith("/getSchedule")) {
    return Response.json({
      value: [
        {
          scheduleId: "ben@example.com",
          scheduleItems: [
            {
              status: "busy",
              start: {
                dateTime: "2026-11-10T17:00:00.0000000",
                timeZone: "UTC",
              },
              end: { dateTime: "2026-11-10T18:00:00.0000000", timeZone: "UTC" },
            },
          ],
        },
      ],
    });
  }
  if (request.method === "DELETE") return new Response(null, { status: 204 });
  return Response.json(event);
}

const headersOf = (headers: Headers) =>
  Object.fromEntries([...headers].map(([name, value]) => [name, value]));

/** A fetch that records each request a token adapter sends, answered by `respond`. */
export function recordingFetch(respond: (request: SeenRequest) => Response) {
  const seen: SeenRequest[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const text = await request.text();
    const entry = {
      method: request.method,
      url: request.url,
      headers: headersOf(request.headers),
      body: text === "" ? undefined : text,
    };
    seen.push(entry);
    return respond(entry);
  };
  return { fetch, seen };
}

/** A relay that records what the adapter handed it, answered by `respond`, as the gate's would be. */
export function recordingRelay(respond: (request: SeenRequest) => Response) {
  const handed: ConnectorRelayRequest[] = [];
  const seen: SeenRequest[] = [];
  const relay: ConnectorRelay = {
    send: (request) => {
      handed.push(request);
      const entry = {
        method: request.method,
        url: request.url,
        headers: { ...request.headers },
        body:
          request.body === undefined ? undefined : JSON.stringify(request.body),
      };
      seen.push(entry);
      return Promise.resolve(respond(entry));
    },
  };
  return { relay, handed, seen };
}

const outgoing = (overrides: Partial<MailOutgoing> = {}): MailOutgoing => ({
  to: ["ana@example.com"],
  cc: [],
  bcc: [],
  subject: "Re: lunch",
  body: "Friday works.",
  threadId: "conv-1",
  inReplyTo: "<a1@example.com>",
  idempotencyId: "abc123",
  ...overrides,
});

/** Every mail method, with the inputs that reach every request the adapter sends. */
export async function everyMailCall(
  port: MailPort,
  access: ConnectorAccess,
  ctl: Ctl
) {
  await port.search({ access, text: "lunch", maxResults: 5 }, ctl);
  await port.search({ access, text: " ", maxResults: 3 }, ctl);
  await port.search({ access, text: "", folder: "sent", maxResults: 50 }, ctl);
  // A records read's listings: who and when alone, with whom they copied (OWN60).
  await port.search(
    { access, text: "", folder: "sent", maxResults: 1000, headersOnly: true },
    ctl
  );
  await port.search(
    { access, text: "", maxResults: 1000, headersOnly: true },
    ctl
  );
  await port.search(
    { access, text: "invoice", folder: "sent", maxResults: 10 },
    ctl
  );
  await port.readThread({ access, threadId: "conv-1" }, ctl);
  for (const action of [
    "archive",
    "move_to_inbox",
    "trash",
    "mark_read",
    "mark_unread",
    "star",
    "unstar",
  ] as const) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Each change in order, as asked.
    await port.organize({ access, messageIds: ["AAMk1"], action }, ctl);
  }
  await port.unsubscribeHeaders?.({ access, messageIds: ["AAMk1"] }, ctl);
  // A new draft, a reply in its conversation, a send of each, and a send already made.
  await port.draft(
    {
      access,
      mail: outgoing({ threadId: undefined, idempotencyId: "new-key" }),
    },
    ctl
  );
  await port.draft({ access, mail: outgoing() }, ctl);
  await port.send({ access, mail: outgoing() }, ctl);
  await port.send(
    { access, mail: outgoing({ idempotencyId: "sent-key" }) },
    ctl
  );
  await port.discardDraft?.({ access, draftId: "DRAFT1" }, ctl);
}

const range = {
  timeMin: "2026-11-10T00:00:00Z",
  timeMax: "2026-11-11T00:00:00Z",
};

/** Every calendar method, with the inputs that reach every request the adapter sends. */
export async function everyCalendarCall(
  port: CalendarPort,
  access: ConnectorAccess,
  ctl: Ctl
) {
  await port.listEvents(
    { access, calendarId: "primary", maxResults: 10, ...range },
    ctl
  );
  await port.listEvents(
    { access, calendarId: "AAMkCal2", maxResults: 10, ...range },
    ctl
  );
  await port.freeBusy(
    {
      access,
      calendars: ["primary", "ben@example.com"],
      timeZone: "UTC",
      ...range,
    },
    ctl
  );
  const made = {
    summary: "Dentist",
    start: "2026-11-10T10:00:00-05:00",
    end: "2026-11-10T11:00:00-05:00",
    timeZone: "America/New_York",
    attendees: [],
  };
  await port.createEvent(
    { access, calendarId: "primary", idempotencyId: "key-1", event: made },
    ctl
  );
  await port.createEvent(
    { access, calendarId: "AAMkCal2", idempotencyId: "key-2", event: made },
    ctl
  );
  await port.updateEvent(
    {
      access,
      calendarId: "primary",
      eventId: "EV1",
      changes: { summary: "Dentist, moved", attendees: ["ben@example.com"] },
    },
    ctl
  );
  await port.deleteEvent(
    { access, calendarId: "primary", eventId: "EV1" },
    ctl
  );
}
