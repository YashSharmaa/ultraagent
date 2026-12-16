/**
 * Inbox filing fed by a push look (round 7, R7-2). A look hands filing its one batch of new mail in
 * memory, and code reads which of it the search would have asked for (a filing word in its subject
 * or first words, no promotion, social mail, spam or trash, the last two days): those alone are
 * read whole and filed, with no search and no slot of the search's. On a pushed mailbox read
 * through recently, filing's own search runs at most once a day, for a filing that failed;
 * elsewhere every two hours, as before. Made-up people and mail; no vendor call.
 */
import { seedRegistry } from "@tests/helpers/prompts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import type * as Batch from "@agent/lib/mail-push/batch";
import type { PushedMailbox } from "@agent/lib/mail-push/batch";
import { mailSeenOf } from "@core/monitors/check";
import type { MailMessage, MailMessageSummary } from "@core/ports/mail";
import type { db } from "@db";

/** What the stand-ins saw: each search, each thread read, each slot asked, each consumer's read. */
interface Seen {
  searches: number;
  readonly threadReads: string[];
  readonly slots: { door: string; windowMs: number }[];
  readonly consumerReads: string[];
  pushed: PushedMailbox | undefined;
}

/** The database handle a service takes, which these stand-ins never touch. */
type Handle = typeof db;

/** The gated stack's mail reads these stand-ins answer. */
interface StackStandIn {
  readonly mail: {
    readonly search: () => Promise<readonly MailMessageSummary[]>;
    readonly readThread: (request: { readonly threadId: string }) => Promise<{
      readonly id: string;
      readonly messages: readonly Pick<
        MailMessage,
        "id" | "threadId" | "subject" | "date" | "body"
      >[];
    }>;
  };
}

/** A call's control, which these stand-ins never read. */
interface CtlStandIn {
  readonly market?: string;
}

const seen = vi.hoisted((): Seen => ({
  searches: 0,
  threadReads: [],
  slots: [],
  consumerReads: [],
  pushed: undefined,
}));

vi.mock("@compose/production", () => ({
  productionComposition: {
    get prompts() {
      return seedRegistry;
    },
    stackFor: () => ({
      available: async () => true,
      // A model that proposes nothing a mail holds word for word: nothing is kept.
      llm: { complete: async () => ({ text: "{}" }) },
    }),
  },
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/agent-mail", () => ({
  wasFiled: async () => false,
  fileItem: async () => undefined,
  markFiledNotified: async () => undefined,
}));
vi.mock("@db/services/request-windows", () => ({
  takeRequestSlot: async (
    _db: Handle,
    input: { readonly door: string; readonly windowMs: number }
  ) => {
    seen.slots.push({ door: input.door, windowMs: input.windowMs });
    return true;
  },
}));
vi.mock("@agent/lib/google-workspace/client", () => ({
  onGoogleAccount: async <T>(input: {
    readonly execute: (
      stack: StackStandIn,
      access: { readonly accessToken: string },
      ctl: CtlStandIn
    ) => Promise<T>;
  }) =>
    input.execute(
      {
        mail: {
          search: async () => {
            seen.searches += 1;
            return [];
          },
          readThread: async (request: { readonly threadId: string }) => {
            seen.threadReads.push(request.threadId);
            return {
              id: request.threadId,
              messages: [
                {
                  id: request.threadId.replace(/^t-/u, ""),
                  threadId: request.threadId,
                  subject: "Your e-ticket",
                  date: new Date().toUTCString(),
                  body: "Your e-ticket for DEL to SYD, PNR K4Z9QX.",
                },
              ],
            };
          },
        },
      },
      { accessToken: "t" },
      {}
    ),
}));
vi.mock("@agent/lib/rights/keeping", () => ({
  incognitoAnywhere: async () => false,
}));
vi.mock("@agent/lib/trips/mail", () => ({
  offerTripFromMail: async () => undefined,
}));
vi.mock("@agent/lib/monitors/filed", () => ({
  followFiled: async () => undefined,
}));
vi.mock("@agent/lib/monitors/switch", () => ({ monitorsOn: () => true }));
vi.mock("@agent/lib/messaging/trace", () => ({
  auditLater: () => undefined,
  logFailure: () => undefined,
  traceMetric: () => undefined,
}));
vi.mock("@agent/lib/mail-push/batch", async (importOriginal) => ({
  ...(await importOriginal<typeof Batch>()),
  pushedMailboxOf: async () => seen.pushed,
  countConsumerRead: (consumer: string, outcome: string) => {
    seen.consumerReads.push(`${consumer}:${outcome}`);
  },
}));

const { fileFromInbox } = await import("@agent/lib/monitors/inbox");

const hourMs = 60 * 60_000;

function mail(
  input: Partial<MailMessageSummary> & { readonly id: string }
): MailMessageSummary {
  return {
    threadId: `t-${input.id}`,
    from: '"Sender" <hello@sender.test.invalid>',
    to: "pat@person.test.invalid",
    subject: undefined,
    date: new Date().toUTCString(),
    messageId: `<${input.id}@sender.test.invalid>`,
    snippet: "",
    labels: ["INBOX"],
    receivedAt: Date.now(),
    ...input,
  };
}

const person = {
  userId: "made-up-user",
  market: "us",
  conversation: { conversationId: "conversation-made-up", channel: "telegram" },
  subject: "made-up-subject",
  plane: controlPlane,
};

beforeEach(() => {
  seen.searches = 0;
  seen.threadReads.length = 0;
  seen.slots.length = 0;
  seen.consumerReads.length = 0;
  seen.pushed = undefined;
});

describe("filing fed by a push look (R7-2)", () => {
  it("reads whole only the batch's mail the search would have asked for, with no search and no slot", async () => {
    const now = Date.now();
    await fileFromInbox({
      ...person,
      now,
      mail: [
        mail({
          id: "ticket",
          subject: "Your e-ticket for DEL to SYD",
          snippet: "Booking confirmed. PNR K4Z9QX.",
        }),
        mail({
          id: "promo",
          subject: "Your flight deals this week",
          snippet: "Booking confirmed prices",
          labels: ["INBOX", "CATEGORY_PROMOTIONS"],
        }),
        mail({ id: "lunch", subject: "Re: lunch?", snippet: "Sure, 1pm." }),
        mail({
          id: "old-invoice",
          subject: "Invoice 1042",
          receivedAt: now - 3 * 24 * hourMs,
          date: new Date(now - 3 * 24 * hourMs).toUTCString(),
        }),
        mail({
          id: "spam-ticket",
          subject: "Your e-ticket",
          labels: ["SPAM"],
        }),
      ].map(mailSeenOf),
    });
    expect(seen.threadReads).toEqual(["t-ticket"]);
    expect(seen.searches).toBe(0);
    expect(seen.slots).toEqual([]);
    expect(seen.consumerReads).toEqual(["filing:batch"]);
  });

  it("searches on its own at most once a day on a pushed mailbox read through recently", async () => {
    const now = Date.now();
    seen.pushed = {
      key: { userId: "made-up-user", provider: "google" },
      historyId: "500",
      readAt: now - hourMs,
      expiresAt: now + 5 * 24 * hourMs,
      pushesCome: true,
      lookOwed: false,
      helpOwedAt: undefined,
    };
    await fileFromInbox({ ...person, now });
    expect(seen.slots).toEqual([
      { door: "inbox-filing-safety", windowMs: 24 * hourMs },
    ]);
    expect(seen.searches).toBe(1);
  });

  it("searches every two hours where the mailbox is not pushed, as before", async () => {
    await fileFromInbox({ ...person, now: Date.now() });
    expect(seen.slots).toEqual([
      { door: "inbox-filing", windowMs: 2 * hourMs },
    ]);
    expect(seen.searches).toBe(1);
    expect(seen.consumerReads).toEqual(["filing:own_read"]);
  });

  // Round 7's cold check: a mailbox whose pushes stopped looked the same as a quiet one.
  it("searches every two hours, as before, on a pushed mailbox whose pushes are not known to come", async () => {
    const now = Date.now();
    seen.pushed = {
      key: { userId: "made-up-user", provider: "google" },
      historyId: "500",
      readAt: now - hourMs,
      expiresAt: now + 5 * 24 * hourMs,
      pushesCome: false,
      lookOwed: false,
      helpOwedAt: undefined,
    };
    await fileFromInbox({ ...person, now });
    expect(seen.slots).toEqual([
      { door: "inbox-filing", windowMs: 2 * hourMs },
    ]);
    expect(seen.searches).toBe(1);
  });
});
