/**
 * Help's bill finder on a pushed mailbox (round 7, R7-4). Every push look runs the bill finder over
 * its one batch in memory and marks help owed when a bill or a deadline landed, so help's own
 * quarter-hourly mail search, the biggest share of a person's background mail calls, runs only
 * when owed: a mailbox read through recently with nothing owed costs the help sweep no mail call,
 * and its calendar is read as before. After help reads its own mail, a bill it found and did not
 * say keeps it owed until the bill may be asked about again; none found clears it. A mailbox that
 * is not pushed, or not read through for six hours, is searched every sweep, as before. Made-up
 * people and mail; no vendor call.
 */
import { seedRegistry } from "@tests/helpers/prompts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Batch from "@agent/lib/mail-push/batch";
import type { PushedMailbox } from "@agent/lib/mail-push/batch";
import type { MailMessageSummary } from "@core/ports/mail";

/** What the stand-ins saw: each read, how each consumer came by its mail, and each failure. */
interface Seen {
  readonly reads: string[];
  readonly consumerReads: string[];
  readonly settled: { readAt: number; next: number | null }[];
  pushed: PushedMailbox | undefined;
  mail: MailMessageSummary[];
  readonly failures: string[];
}

/** The gated stack's reads these stand-ins answer. */
interface StackStandIn {
  readonly calendar: { readonly listEvents: () => Promise<readonly never[]> };
  readonly mail: {
    readonly search: () => Promise<readonly MailMessageSummary[]>;
  };
}

/** A call's control, which these stand-ins never read. */
interface CtlStandIn {
  readonly market?: string;
}

const seen = vi.hoisted((): Seen => ({
  reads: [],
  consumerReads: [],
  settled: [],
  pushed: undefined,
  mail: [],
  failures: [],
}));

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      // The real registry on its deployed seeds, as production words help's question.
      get prompts() {
        return seedRegistry;
      },
      source: { effective: async () => ({ plane }) },
      stackFor: () => ({
        available: async () => true,
        // The worth-it question says no: nothing is said, and the bill waits.
        llm: {
          decide: async () => ({
            answers: [
              {
                id: "worth_interrupting_now",
                value: "yes",
                probability: 0.1,
              },
            ],
          }),
        },
      }),
    },
  };
});
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/proactive", () => ({
  readConversationForProactive: async () => undefined,
}));
vi.mock("@db/services/proactive-help", () => ({
  helpSaidTo: async () => new Set<string>(),
  latestDirectConversationOf: async () => "conversation-made-up",
  takeConnectedForHelp: async () => [{ userId: "made-up-user", market: "us" }],
  listNudgeCandidates: async () => [],
  listWithMoments: async () => [],
}));
vi.mock("@db/services/mail-push", () => ({
  settleHelpOwed: async (
    _key: { readonly userId: string; readonly provider: string },
    input: { readonly readAt: Date; readonly next: Date | null }
  ) => {
    seen.settled.push({
      readAt: input.readAt.getTime(),
      next: input.next?.getTime() ?? null,
    });
  },
}));
vi.mock("@agent/lib/mail-push/batch", async (importOriginal) => ({
  ...(await importOriginal<typeof Batch>()),
  pushedMailboxOf: async () => seen.pushed,
  countConsumerRead: (consumer: string, outcome: string) => {
    seen.consumerReads.push(`${consumer}:${outcome}`);
  },
}));
// Their calendar and their mail, as the gated stack reads them: which was read, and what it held.
vi.mock("@agent/lib/google-workspace/client", () => ({
  googleProvider: "google",
  onGoogleAccount: async <T>(input: {
    readonly execute: (
      stack: StackStandIn,
      access: { readonly accessToken: string },
      ctl: CtlStandIn
    ) => Promise<T>;
  }) =>
    input.execute(
      {
        calendar: {
          listEvents: async () => {
            seen.reads.push("calendar");
            return [];
          },
        },
        mail: {
          search: async () => {
            seen.reads.push("mail");
            return seen.mail;
          },
        },
      },
      { accessToken: "t" },
      {}
    ),
}));
vi.mock("@agent/lib/messaging/proactive", () => ({
  mayOfferHelp: async () => ({
    decision: { action: "send" },
    market: "us",
    zone: "UTC",
    saidToday: new Set(),
    subject: "made-up-subject",
  }),
  reachPerson: async () => ({ action: "drop", reason: "test" }),
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: (where: string, cause: unknown) => {
    seen.failures.push(`${where}: ${String(cause)}`);
  },
  traceMetric: () => undefined,
}));
vi.mock("@agent/lib/monitors/inbox", () => ({
  fileFromInbox: async () => undefined,
}));
vi.mock("@agent/lib/proactive/busy", () => ({ inMeetingNow: () => false }));
vi.mock("@agent/lib/proactive/follow-ups", () => ({
  followUpOne: async () => "none",
}));
vi.mock("@agent/lib/proactive/prep", () => ({
  prepBriefFor: async () => undefined,
}));
vi.mock("@agent/lib/proactive/switch", () => ({
  helpIsOn: () => true,
  nudgeIsOn: () => false,
}));
vi.mock("@agent/lib/proactive/precall", () => ({
  planPrecall: async () => undefined,
  precallReadsThroughHold: () => false,
}));

const { offerHelp } = await import("@agent/lib/proactive/help");

const hourMs = 60 * 60_000;

const bill: MailMessageSummary = {
  id: "bill-1",
  threadId: "t-bill-1",
  from: '"Power Co" <billing@power.test.invalid>',
  to: "pat@person.test.invalid",
  subject: "Final notice: your electricity bill is overdue",
  date: new Date().toUTCString(),
  messageId: "<bill-1@power.test.invalid>",
  snippet: "Your bill of $84.20 is past due. Please pay to avoid a late fee.",
  labels: ["INBOX"],
};

/** Their mailbox, pushed and read through this long ago, owed help a read from `owedAt`. */
function pushedAs(input: {
  readonly readAgoMs: number;
  readonly owedAt?: number | undefined;
  readonly pushesCome?: boolean | undefined;
}): PushedMailbox {
  const now = Date.now();
  return {
    key: { userId: "made-up-user", provider: "google" },
    historyId: "500",
    readAt: now - input.readAgoMs,
    expiresAt: now + 5 * 24 * hourMs,
    pushesCome: input.pushesCome ?? true,
    lookOwed: false,
    helpOwedAt: input.owedAt,
  };
}

const dayMs = 24 * hourMs;
const months = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
/** A day as a bill names it, in UTC, their zone here: "6 December". */
const named = (at: number) => {
  const day = new Date(at);
  return `${String(day.getUTCDate())} ${months[day.getUTCMonth()] ?? ""}`;
};
/** Midnight UTC, `days` from today. */
const midnightIn = (days: number) => {
  const today = new Date();
  return (
    Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()) +
    days * dayMs
  );
};

/** A phone bill that landed just now, due nine days on: past help's week. */
const laterBill: MailMessageSummary = {
  ...bill,
  id: "bill-9",
  threadId: "t-bill-9",
  from: '"Phone Co" <billing@phone.test.invalid>',
  subject: "Your phone bill is ready",
  snippet: `Your bill of $42.10 is due on ${named(midnightIn(9))}. Pay by then.`,
  messageId: "<bill-9@phone.test.invalid>",
};

beforeEach(() => {
  seen.reads.length = 0;
  seen.consumerReads.length = 0;
  seen.settled.length = 0;
  seen.failures.length = 0;
  seen.pushed = undefined;
  seen.mail = [bill];
});

describe("help's bill finder on a pushed mailbox (R7-4)", () => {
  it("reads no mail while the looks keep it and nothing is owed, and the calendar as before", async () => {
    seen.pushed = pushedAs({ readAgoMs: hourMs });
    await offerHelp();
    expect(seen.reads).toEqual(["calendar"]);
    expect(seen.consumerReads).toEqual(["help:covered"]);
    expect(seen.settled).toEqual([]);
  });

  it("reads its own mail once a look owed it one, and stays owed while the bill it found waits", async () => {
    const before = Date.now();
    seen.pushed = pushedAs({ readAgoMs: hourMs, owedAt: before - 1000 });
    await offerHelp();
    expect(seen.failures).toEqual([]);
    expect(seen.reads.toSorted()).toEqual(["calendar", "mail"]);
    expect(seen.consumerReads).toEqual(["help:own_read"]);
    // The bill was not said (nothing was worth saying here): asked about again after its hold.
    expect(seen.settled).toHaveLength(1);
    const [settled] = seen.settled;
    expect(settled?.readAt).toBeGreaterThanOrEqual(before);
    expect(settled?.next).toBe((settled?.readAt ?? 0) + 6 * hourMs);
  });

  it("owes nothing more once its own read found no bill", async () => {
    seen.pushed = pushedAs({ readAgoMs: hourMs, owedAt: Date.now() - 1000 });
    seen.mail = [];
    await offerHelp();
    expect(seen.reads.toSorted()).toEqual(["calendar", "mail"]);
    expect(seen.settled.map(({ next }) => next)).toEqual([null]);
  });

  it("waits for a later mark it was set to ask again at", async () => {
    seen.pushed = pushedAs({
      readAgoMs: hourMs,
      owedAt: Date.now() + 3 * hourMs,
    });
    await offerHelp();
    expect(seen.reads).toEqual(["calendar"]);
  });

  it("reads its own mail every sweep where no look read the mailbox for six hours", async () => {
    seen.pushed = pushedAs({ readAgoMs: 7 * hourMs });
    await offerHelp();
    expect(seen.reads.toSorted()).toEqual(["calendar", "mail"]);
    expect(seen.consumerReads).toEqual(["help:own_read"]);
  });

  it("reads its own mail every sweep where the mailbox is not pushed, as before, and settles nothing", async () => {
    seen.pushed = undefined;
    await offerHelp();
    expect(seen.reads.toSorted()).toEqual(["calendar", "mail"]);
    expect(seen.settled).toEqual([]);
  });

  // Round 7's cold check: a bill landing 8 to 10 days before it is due was never raised.
  it("after its own read, owes another for the day a bill due past its week comes inside it", async () => {
    seen.pushed = pushedAs({ readAgoMs: hourMs, owedAt: Date.now() - 1000 });
    seen.mail = [laterBill];
    await offerHelp();
    expect(seen.failures).toEqual([]);
    expect(seen.reads.toSorted()).toEqual(["calendar", "mail"]);
    // Due in nine days: inside the week from midnight two days on, where they are.
    expect(seen.settled.map(({ next }) => next)).toEqual([midnightIn(2)]);
  });

  it("owes the sooner of a declined bill's hold and the day a later one comes inside its week", async () => {
    seen.pushed = pushedAs({ readAgoMs: hourMs, owedAt: Date.now() - 1000 });
    seen.mail = [bill, laterBill];
    await offerHelp();
    const [settled] = seen.settled;
    expect(settled?.next).toBe(
      Math.min((settled?.readAt ?? 0) + 6 * hourMs, midnightIn(2))
    );
  });

  it("reads its own mail every sweep where its mailbox's pushes are not known to come", async () => {
    seen.pushed = pushedAs({ readAgoMs: hourMs, pushesCome: false });
    await offerHelp();
    expect(seen.reads.toSorted()).toEqual(["calendar", "mail"]);
    expect(seen.consumerReads).toEqual(["help:own_read"]);
  });
});
