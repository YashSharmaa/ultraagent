/**
 * A send that asks something carries its own watch (ae-r1, AE1; critic mediums 8, 9 and 12): made
 * from what the send returned, with the Message-ID Gmail really sent it with read back after the
 * send (never Gmail's own id), every To and CC party, a look every 15 minutes the card's yes
 * agreed to, a chaser three working days on, and an errand row with its own #n; a later send in
 * the same thread is added to the live watch there, which keeps its id and its errand row
 * (core-build, AE123), never doubled; its questions dated from just before it went (AE135); and
 * named on the card, or why there is none.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MonitorState, MonitorTarget } from "@core/monitors/model";
import { accessScopeForUser } from "@shared/identity/access-scope";

/** The database handle a service takes, which these stand-ins never touch. */
type Handle = Readonly<Record<string, never>>;

/** The reads a send's watch makes after it went, as the stand-in connection hands them over. */
interface MailStandIn {
  readonly mail: {
    readonly sentMessageId: () => Promise<string | undefined>;
    readonly mailboxCounter: () => Promise<string>;
  };
}

interface World {
  readonly made: {
    target: MonitorTarget;
    state: MonitorState;
    everyMinutes: number;
    fasterAgreed: boolean;
  }[];
  /** Each time the mailbox's counter was read. */
  counterReads: number;
  readonly errands: { kind: string; sourceId: string; label: string }[];
  /** Each send added to a live watch, as the service was asked. */
  readonly adding: {
    readonly to: string;
    readonly messageId: string;
    readonly sentAt: number;
    readonly threadId: string | undefined;
  }[];
  readonly audits: string[];
  full: boolean;
  standing: { id: string } | undefined;
  messageId: string | undefined;
}

const world = vi.hoisted((): World => ({
  made: [],
  errands: [],
  adding: [],
  audits: [],
  full: false,
  standing: undefined,
  messageId: "<CA+real-1@mail.gmail.com>",
  counterReads: 0,
}));

vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/monitors", () => ({
  // One transaction in the real service: the send is added to the live watch of its thread, or
  // this one is made as it is.
  watchErrandSend: (
    _db: Handle,
    input: {
      readonly fresh: {
        readonly id: string;
        readonly target: MonitorTarget;
        readonly state: MonitorState;
        readonly everyMinutes: number;
        readonly fasterAgreed: boolean;
      };
      readonly send: { readonly messageId: string; readonly sentAt: number };
    }
  ) => {
    if (world.full) return Promise.resolve({ outcome: "full" });
    const { fresh } = input;
    if (world.standing !== undefined) {
      world.adding.push({
        to: world.standing.id,
        messageId: input.send.messageId,
        sentAt: input.send.sentAt,
        threadId:
          fresh.target.kind === "reply" ? fresh.target.threadId : undefined,
      });
      return Promise.resolve({
        outcome: "added",
        monitor: { id: world.standing.id },
      });
    }
    world.made.push(fresh);
    return Promise.resolve({ outcome: "created", monitor: { id: fresh.id } });
  },
  listMonitors: () =>
    Promise.resolve(
      Array.from({ length: world.full ? 10 : 2 }, () => ({ kind: "price" }))
    ),
}));
vi.mock("@db/services/errands", () => ({
  createErrand: (
    _db: Handle,
    input: {
      readonly kind: string;
      readonly sourceId: string;
      readonly label: string;
    }
  ) => {
    world.errands.push(input);
    return Promise.resolve({});
  },
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  traceMetric: () => undefined,
  auditLater: (event: { readonly reasonCode: string }) => {
    world.audits.push(event.reasonCode);
  },
}));
vi.mock("@agent/lib/google-workspace/client", () => ({
  onConnectedAccount: <T>(input: {
    readonly execute: (
      stack: MailStandIn,
      access: { readonly accessToken: string },
      ctl: Record<string, never>
    ) => Promise<T>;
  }) =>
    input.execute(
      {
        mail: {
          sentMessageId: () => Promise.resolve(world.messageId),
          // The counter after the send: a reply or a bounce may already be older than it.
          mailboxCounter: () => {
            world.counterReads += 1;
            return Promise.resolve("4400");
          },
        },
      },
      { accessToken: "t" },
      {}
    ),
}));

const { watchSentMail } = await import("@agent/lib/monitors/errand");
const { carriesWatch, watchLine } =
  await import("@agent/lib/monitors/errand-send");

const now = Date.parse("2026-11-24T01:00:00Z");
const scope = accessScopeForUser("better-auth:user-1");
const owner = {
  userId: "user-1",
  conversationId: "conversation-1",
  conversationChannel: "telegram",
  channel: "telegram",
  market: "au",
  subjectHash: "c".repeat(32),
};
const mail = {
  to: ["IndiGo <customer.relations@goindigo.in>"],
  cc: ["support@booking.com"],
  subject: "Connection at Delhi: self check-in and bags at immigration",
};

function send(historyFrom?: string, askedAt?: number) {
  return watchSentMail({
    // SAFETY: the reads go through the mocked connection, which never touches the stack.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A stand-in at its boundary.
    stack: {} as never,
    scope,
    owner,
    sent: { id: "gmail-id-17", threadId: "thread-1" },
    mail,
    now,
    askedAt,
    historyFrom,
  });
}

beforeEach(() => {
  world.made.length = 0;
  world.errands.length = 0;
  world.adding.length = 0;
  world.audits.length = 0;
  world.full = false;
  world.standing = undefined;
  world.messageId = "<CA+real-1@mail.gmail.com>";
  world.counterReads = 0;
});

describe("the watch a send carries", () => {
  it("is made from the send, with the Message-ID Gmail sent it with, and an errand row", async () => {
    const watched = await send();
    expect(watched).toMatchObject({ outcome: "watching" });
    expect(watched).not.toHaveProperty("added");
    const [made] = world.made;
    if (made?.target.kind !== "reply") throw new Error("No reply watch.");
    expect(made.target.errand?.ours).toEqual(["<CA+real-1@mail.gmail.com>"]);
    expect(made.target.errand?.ours).not.toContain("gmail-id-17");
    expect(made.target.errand?.parties).toEqual([
      {
        address: "customer.relations@goindigo.in",
        role: "to",
        roleAt: now,
        askedAt: now,
      },
      { address: "support@booking.com", role: "cc", roleAt: now, askedAt: now },
    ]);
    expect(made.target.threadId).toBe("thread-1");
    expect(made.target.chase?.to).toBe("customer.relations@goindigo.in");
    // Three working days on: Tuesday to Friday.
    expect(made.target.chase?.at).toBe(now + 3 * 24 * 60 * 60_000);
    expect(made.everyMinutes).toBe(15);
    expect(made.fasterAgreed).toBe(true);
    expect(world.errands).toHaveLength(1);
    expect(world.errands[0]?.kind).toBe("watch");
    expect(world.errands[0]?.label).toContain("Replies:");
    expect(world.audits).toEqual(["errand_watch_on_send"]);
  });

  // The cold check of esc-windows (ESW22): a state's own market read the generic three zones, from
  // UTC-8 to UTC+8, since its id names no country, where ESW9 says every zone its country spans.
  it("counts a state's own market's first chaser over every zone its country spans", async () => {
    // Saturday 28 November 2026, 09:00 UTC, is still Friday 23:00 in Honolulu: three working days on
    // there is Wednesday 2 December, 23:00, Thursday 09:00 UTC. The generic zones end it on Wednesday
    // 2 December, 09:00 UTC, while it is Tuesday night in Hawaii.
    const saturday = Date.parse("2026-11-28T09:00:00Z");
    const chaseIn = async (market: string) => {
      world.made.length = 0;
      await watchSentMail({
        // SAFETY: the reads go through the mocked connection, which never touches the stack.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A stand-in at its boundary.
        stack: {} as never,
        scope,
        owner: { ...owner, market },
        sent: { id: "gmail-id-18", threadId: "thread-2" },
        mail,
        now: saturday,
      });
      const [made] = world.made;
      if (made?.target.kind !== "reply") throw new Error("No reply watch.");
      return made.target.chase?.at;
    };
    const thursday = Date.parse("2026-12-03T09:00:00Z");
    expect(await chaseIn("us-ny")).toBe(thursday);
    // The country's own market reads the same zones.
    expect(await chaseIn("us")).toBe(thursday);
  });

  it("reads its history from the counter read before the send, never one read after (ae-fix, AE87)", async () => {
    await send("4390");
    expect(world.made[0]?.state.reply?.errand?.historyId).toBe("4390");
    expect(world.made[0]?.state.reply?.since).toBe(now);
    expect(world.counterReads).toBe(0);
  });

  it("with no counter from before the send, keeps none, so its first look searches from the send", async () => {
    await send();
    expect(world.made[0]?.state.reply?.errand?.historyId).toBeUndefined();
    expect(world.made[0]?.state.reply?.seen).toEqual(["gmail-id-17"]);
    expect(world.counterReads).toBe(0);
  });

  // Replaces "takes the place of the live watch" (AE110): no watch is replaced now; the send is
  // added to the live one, which keeps its id (core-build, AE123).
  it("is added to the live watch of the same thread, which keeps its id and its errand row, and says watching for it (AE123)", async () => {
    world.standing = { id: "watch-1" };
    const watched = await send(undefined, now - 1500);
    expect(watched).toEqual({
      outcome: "watching",
      id: "watch-1",
      added: true,
    });
    expect(world.adding).toEqual([
      {
        to: "watch-1",
        messageId: "<CA+real-1@mail.gmail.com>",
        // When they asked: the time taken before the mail went (AE135).
        sentAt: now - 1500,
        threadId: "thread-1",
      },
    ]);
    // Its #n is the old one's, which the service moved to it: no second errand.
    expect(world.errands).toEqual([]);
    expect(world.audits).toEqual(["errand_watch_on_send"]);
  });

  it("says so when ten are watched already, and makes no errand", async () => {
    world.full = true;
    expect(await send()).toEqual({ outcome: "full" });
    expect(world.errands).toEqual([]);
  });

  it("is not made without the sent mail's real Message-ID", async () => {
    world.messageId = undefined;
    expect(await send()).toEqual({
      outcome: "not_watched",
      why: "no_message_id",
    });
    expect(world.made).toEqual([]);
  });
});

describe("the card's line", () => {
  const asking = {
    to: ["customer.relations@goindigo.in"],
    cc: [],
    bcc: [],
    subject: "Connection at Delhi",
    body: "Does my connection at Delhi need self check-in?",
  };

  it("names the watch on a send that asks something, and nothing on one that does not", () => {
    expect(carriesWatch(asking)).toBe(true);
    expect(watchLine(asking)).toBe(
      "I'll watch for their replies (Spam too) until it's answered."
    );
    const thanks = { ...asking, body: "Thank you, all sorted." };
    expect(watchLine(thanks)).toBe("");
  });

  it("carries no watch from an account their watches do not read", () => {
    expect(carriesWatch({ ...asking, account: "work" })).toBe(false);
    expect(watchLine({ ...asking, account: "work" })).toBe("");
  });
});
