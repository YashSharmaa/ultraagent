/**
 * The work brief's replies owed and the week's count (F63, decision CWK9). Each reply owed keeps
 * its thread and mailbox, so a [Draft n] under it drafts that very email; one whose words say no
 * answer is wanted ("FYI, no need to reply") is owed nothing, as a chaser's word check already
 * says; and the week counts emails, so three drafts sent on one yes are three. Their mailbox is
 * stood in for at `onConnectedAccount`, the account boundary every brief read goes through, and
 * the ledger and the monitors at their service boundary.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CalendarEvent } from "@core/ports/calendar";
import type { MailMessage, MailThread } from "@core/ports/mail";
import type { Monitor } from "@db/services/monitors";

vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

interface World {
  mailbox: "google" | "microsoft";
  threads: Partial<Record<string, MailMessage[]>>;
  ledger: {
    type: string;
    reasonCode: string | null;
    itemCount: number | null;
  }[];
}
const world = vi.hoisted((): World => ({
  mailbox: "google",
  threads: {},
  ledger: [],
}));

vi.mock("@agent/lib/google-workspace/client", () => {
  // Their mailbox and calendar, under either name, as every brief read reaches them.
  const onAccount = <T>(input: {
    readonly execute: (
      stack: {
        readonly mail: {
          search: () => Promise<MailMessage[]>;
          readThread: (request: {
            readonly threadId: string;
          }) => Promise<MailThread>;
        };
        readonly calendar: { listEvents: () => Promise<CalendarEvent[]> };
      },
      access: { readonly accessToken: string },
      ctl: Record<string, never>
    ) => Promise<T>;
  }) =>
    input.execute(
      {
        mail: {
          search: () =>
            Promise.resolve(
              Object.values(world.threads).flatMap((messages) =>
                (messages ?? []).slice(0, 1)
              )
            ),
          readThread: (request) =>
            Promise.resolve({
              id: request.threadId,
              messages: world.threads[request.threadId] ?? [],
            }),
        },
        calendar: { listEvents: () => Promise.resolve([]) },
      },
      { accessToken: "t" },
      {}
    );
  return { onGoogleAccount: onAccount, onConnectedAccount: onAccount };
});
vi.mock("@compose/production", () => ({
  productionComposition: {
    stackFor: () => ({ available: () => Promise.resolve(true) }),
  },
}));
vi.mock("@agent/lib/work/mailbox", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  workMailboxOf: () => Promise.resolve(world.mailbox),
}));
vi.mock("@agent/lib/proactive/busy", () => ({
  ownAddressOf: () => Promise.resolve("me@acme.example"),
}));
vi.mock("@agent/lib/work/briefs", () => ({
  dealsMovedSince: () => Promise.resolve([]),
}));
vi.mock("@db/services/monitors", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listMonitors: () => Promise.resolve([]),
  replyWatchesSince: () => Promise.resolve([]),
}));
vi.mock("@db/services/agent-mail", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listFiled: () => Promise.resolve([]),
}));
vi.mock("@db/services/audit/ledger", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listAuditEventsForSubject: () => Promise.resolve(world.ledger),
}));

const { gatherBrief } = await import("@agent/lib/monitors/brief");

afterEach(() => {
  world.mailbox = "google";
  world.threads = {};
  world.ledger = [];
});

const now = Date.parse("2026-11-16T09:00:00Z");
const hour = 60 * 60_000;

function mail(
  threadId: string,
  from: string,
  hoursAgo: number,
  words: { subject: string; body: string }
): MailMessage {
  return {
    id: `${threadId}-m`,
    threadId,
    from,
    to: "me@acme.example",
    subject: words.subject,
    date: new Date(now - hoursAgo * hour).toUTCString(),
    messageId: undefined,
    snippet: words.body.slice(0, 80),
    labels: [],
    body: words.body,
    attachments: [],
  };
}

const monitor: Monitor = {
  id: "3f2a9c1b-0000-4000-8000-000000000000",
  workspaceId: "ws-1",
  createdByUserId: "better-auth:user-1",
  market: "us",
  conversationChannel: "telegram",
  conversationId: "conv-1",
  kind: "brief",
  label: "Work brief",
  target: { kind: "brief", brief: "day", at: "08:00", days: [1, 2, 3, 4, 5] },
  state: {},
  host: null,
  everyMinutes: 1440,
  fasterAgreed: false,
  atNight: false,
  afterHit: "keep",
  offer: "none",
  status: "active",
  nextCheckAt: new Date(now),
  lastCheckedAt: null,
  lastHitAt: null,
  hits: 0,
  failures: 0,
  expiresAt: new Date(now + 30 * 24 * hour),
  leaseToken: null,
  leaseUntil: null,
  createdAt: new Date(now - 24 * hour),
  updatedAt: new Date(now - 24 * hour),
};

function gather(kind: "day" | "week") {
  return gatherBrief({
    monitor,
    kind,
    subject: "a".repeat(32),
    zone: "UTC",
    now,
    since: now - 24 * hour,
  });
}

describe("replies owed on the work brief (F63)", () => {
  it("keeps each one's thread and mailbox, and owes nothing on a mail that says no reply is wanted", async () => {
    world.mailbox = "microsoft";
    world.threads = {
      "t-q4": [
        mail("t-q4", '"Sarah Chen" <sarah@northwind.example>', 50, {
          subject: "Q4 numbers",
          body: "Could you send the Q4 numbers by Friday?",
        }),
      ],
      "t-fyi": [
        mail("t-fyi", '"Neha Rao" <neha@northwind.example>', 40, {
          subject: "Deck",
          body: "FYI, the deck is attached. No need to reply.",
        }),
      ],
      "t-mine": [
        mail("t-mine", '"Ben" <ben@acme.example>', 60, {
          subject: "Lunch",
          body: "Lunch Thursday?",
        }),
        mail("t-mine", "me@acme.example", 30, {
          subject: "Re: Lunch",
          body: "Yes!",
        }),
      ],
    };
    const parts = await gather("day");
    expect(parts.owed).toEqual([
      {
        from: "Sarah Chen",
        subject: "Q4 numbers",
        receivedAt: Date.parse(new Date(now - 50 * hour).toUTCString()),
        threadId: "t-q4",
        mailbox: "microsoft",
      },
    ]);
  });
});

describe("the week's count of emails sent (F63)", () => {
  it("counts a batch sent on one yes as each email in it, and a chaser apart", async () => {
    world.ledger = [
      // `mail-send-drafts` sent three drafts on one yes: one row that says three.
      {
        type: "send.third_party",
        reasonCode: "mail-send-drafts",
        itemCount: 3,
      },
      { type: "send.third_party", reasonCode: "gmail-send", itemCount: null },
      { type: "send.third_party", reasonCode: "chaser", itemCount: null },
      { type: "connector.write", reasonCode: "crm-update", itemCount: null },
      {
        type: "connector.write",
        reasonCode: "notion-add-row",
        itemCount: null,
      },
    ];
    const parts = await gather("week");
    expect(parts.week).toEqual({
      mailSent: 4,
      chasersSent: 1,
      crmChanges: 1,
      meetingsHeld: 0,
    });
  });

  // A send that is not an email is not counted as one: a message to a friend through us, a post
  // to Slack or LinkedIn, a reply in their own Telegram (AFV, after AF14 gave people-say a row).
  it("counts no email for a message, a post or a Telegram reply, and a chain's email as one", async () => {
    world.ledger = [
      { type: "send.third_party", reasonCode: "people-say", itemCount: null },
      { type: "send.third_party", reasonCode: "slack-post", itemCount: null },
      {
        type: "send.third_party",
        reasonCode: "linkedin-post",
        itemCount: null,
      },
      {
        type: "send.third_party",
        reasonCode: "on-behalf-reply",
        itemCount: null,
      },
      { type: "send.third_party", reasonCode: "upload_file", itemCount: null },
      { type: "send.third_party", reasonCode: "chain_mail", itemCount: null },
    ];
    const parts = await gather("week");
    expect(parts.week).toEqual({
      mailSent: 1,
      chasersSent: 0,
      crmChanges: 0,
      meetingsHeld: 0,
    });
  });
});
