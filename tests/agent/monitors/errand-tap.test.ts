/**
 * A tap on an errand watch's chaser, and a look at the same moment (ae-decouple, AE99; core-build,
 * AE137), on real SQL (PGlite with the tree's schema). An errand watch stays active while its
 * chaser waits on [Send] or [Later], so a sweep's look can hold the row at the moment they tap.
 * Since the core was rebuilt, a tap writes only the person's own fields (the chase's time, that
 * they named it, a [Send] in hand) in one step under the row's lock, and a look writes only its
 * log: neither waits on the other and neither undoes the other (I3), so the busy answer of AE102
 * and its 20 s are gone. A [Send] takes its chase time in hand first, so a second tap sends nothing,
 * reads the row once more as the mail is about to go, so an answer a look placed meanwhile stops
 * it, and on a failure or a take-back lets its hold go with the words still there (AE107). And
 * (ae-last): a chaser set again, by [Later] or by name, moves only the chaser's time, the errand
 * watch looking on (AE100), the person's time winning over a promise's (AE101). The channel's
 * stores and the send itself are stand-ins at their boundaries.
 */
import { randomUUID } from "node:crypto";
import type * as Undo from "@agent/lib/messaging/undo";
import type * as Board from "@db/services/board";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import controlPlane from "@config/control-plane";
import { errandFollowUp, errandStanding } from "@core/monitors/errand";
import type { ErrandReading } from "@core/monitors/errand";
import { monitorStateSchema, monitorTargetSchema } from "@core/monitors/model";
import type { MonitorState, MonitorTarget } from "@core/monitors/model";
import { user } from "@db/schema/auth";
import { monitors } from "@db/schema/monitors";
import { workspaceMemberships, workspaces } from "@db/schema/workspaces";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { conversations } from "@db/schema/messaging";
import { errandMail } from "@config/settings";
import { applyTreeSchema } from "@tests/helpers/living-world";

interface World {
  database?: ReturnType<typeof drizzle>;
  /** Each line the tap said, in order. */
  readonly said: string[];
  /** Each chaser that went, by whom to, and for which chase time. */
  readonly chased: string[];
  readonly chasedFor: (number | undefined)[];
  /** The Message-ID each chaser that went answered, in its thread. */
  readonly inReplyTo: (string | undefined)[];
  /** A send that does not go (ae-races, AE107): it fails, or they take it back. */
  notSent?: "failed" | "taken back" | "lost" | undefined;
  /** What lands in the 20 s before the send goes: a look, a stop, or a second tap. */
  duringUndo?: (() => Promise<void>) | undefined;
  /** A line the chat refuses (AE152): it never lands, and the say throws as the channel's does. */
  refuseLine?: ((body: string) => boolean) | undefined;
  /**
   * The real 20 s (core-cold3, AE156): the hold, its countdown and its end on real SQL, in this
   * conversation of theirs, with the undo on in every market. Off, the 20 s is the moment above.
   */
  realUndo?: { readonly conversationId: string } | undefined;
  /** Marking the hold's end fails, as a write that loses its connection does (AE156). */
  holdFinishFails?: boolean | undefined;
}

const world = vi.hoisted((): World => ({
  said: [],
  chased: [],
  chasedFor: [],
  inReplyTo: [],
}));

vi.mock("@db", async () => ({
  ...(await import("@db/schema")),
  get db() {
    return world.database;
  },
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      effective: () =>
        Promise.resolve({
          plane: world.realUndo === undefined ? controlPlane : undoOn(),
        }),
    },
    telemetry: { metric: () => undefined, newTraceId: () => "b".repeat(32) },
    // The real 20 s asks the chat whether it has buttons; the countdown itself is `sendOwed`'s.
    stackFor: () =>
      world.realUndo === undefined
        ? {}
        : {
            channel: {
              capabilities: () =>
                Promise.resolve({ buttons: { callback: "inline" } }),
            },
          },
  },
}));
vi.mock("@db/services/tasks", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  conversationIdFor: () =>
    Promise.resolve(world.realUndo?.conversationId ?? "conversation-tap"),
}));
vi.mock("@db/services/board", async (importOriginal) => {
  const actual = await importOriginal<typeof Board>();
  return {
    ...actual,
    finishHeldSend: (...input: Parameters<typeof actual.finishHeldSend>) =>
      world.holdFinishFails === true
        ? Promise.reject(new Error("Connection terminated unexpectedly"))
        : actual.finishHeldSend(...input),
  };
});
vi.mock("@db/services/messaging", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  findChannelIdentity: () =>
    Promise.resolve({ userId: "tap-1", market: "au", phoneE164: null }),
}));
vi.mock("@db/services/onboarding", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  claimDoorEvent: () => Promise.resolve(true),
}));
vi.mock("@db/services/proactive", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readConversationForProactive: () => Promise.resolve(undefined),
}));
vi.mock("@agent/lib/channel-signals", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  senderMayAnswer: () => Promise.resolve(true),
}));
vi.mock("@agent/lib/messaging/delivery", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendOwed: (input: { readonly body: string }) => {
    if (world.refuseLine?.(input.body) === true) {
      return Promise.reject(new Error("Telegram answered 502"));
    }
    world.said.push(input.body);
    return Promise.resolve();
  },
}));
// The 20 s to take it back is its own test's (BD3): here it is a moment, in which a look, a stop
// or a second tap may land (`duringUndo`), and then the send goes. It answers as the real one does:
// `{ sent: true, result }` with what the send returned, or `{ sent: false, undone: true }`.
// With `realUndo`, the real one runs instead (AE156).
vi.mock("@agent/lib/messaging/undo", async (importOriginal) => {
  const actual = await importOriginal<typeof Undo>();
  return {
    withUndoIn: async (input: Parameters<typeof actual.withUndoIn>[0]) => {
      if (world.realUndo !== undefined) return actual.withUndoIn(input);
      const during = world.duringUndo;
      world.duringUndo = undefined;
      await during?.();
      if (world.notSent === "taken back") return { sent: false, undone: true };
      const result = await input.send();
      return { sent: true, result };
    },
  };
});
vi.mock("@agent/lib/monitors/chase", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendChaser: async (input: {
    readonly to: string;
    readonly chaseAt?: number;
    readonly target: { readonly chase: { readonly inReplyTo?: string } };
  }) => {
    if (world.notSent === "failed") {
      return Promise.reject(new Error("Gmail answered 503"));
    }
    if (world.notSent === "lost") {
      const { PortError } = await import("@core/ports/common");
      return Promise.reject(
        new PortError("connector.outcome_unknown", "Lost.", { retryable: true })
      );
    }
    world.chased.push(input.to);
    world.chasedFor.push(input.chaseAt);
    world.inReplyTo.push(input.target.chase.inReplyTo);
    return Promise.resolve({ id: "chaser-1" });
  },
}));

const { passMonitorTap } = await import("@agent/lib/monitors/taps");
const { updateMonitorTool } = await import("@agent/tools/monitors");
const { messagingAuth } = await import("@agent/lib/messaging/attributes");
const { toolContextFor } = await import("@tests/helpers/tool-context");
const { claimMonitorNow, finishMonitorCheck, mergeErrandWatchLook } =
  await import("@db/services/monitors");

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

/** The control plane with the 20 s on in every market, as a market that has it on stands. */
function undoOn() {
  return {
    ...controlPlane,
    markets: Object.fromEntries(
      Object.entries(controlPlane.markets).map(([market, entry]) => [
        market,
        { ...entry, features: { ...entry.features, sendUndo: true } },
      ])
    ),
  };
}

const client = new PGlite();
const database = drizzle(client);
const minute = 60_000;
const day = 24 * 60 * minute;
const scope = accessScopeForUser("better-auth:tap-1");
const ours = "<CAErrand-tap-01@mail.gmail.com>";
const later = "<CAErrand-tap-02@mail.gmail.com>";
const indigo = "customer.relations@goindigo.in";
const booking = "support@booking.com";
const subject = "Connection at Delhi: self check-in and bags at immigration";
const words = "Hello again, any word on this?";

/**
 * An errand watch whose chaser line went for its time and waits on their tap, still looking, its
 * words kept by that chase time (ae-r1; AE136); or, plain, a chaser of theirs with no errand, which
 * waits on the tap with nothing to look for (WT6). Its chase time, for the words' key.
 */
async function chaserWaiting(plain = false, shown = false) {
  const id = randomUUID();
  const now = Date.now();
  const at = now - minute;
  const parties = [{ address: indigo, role: "to" as const }];
  const target: MonitorTarget = {
    kind: "reply",
    from: indigo,
    threadId: "thread-tap",
    mailbox: "google",
    chase: {
      at,
      to: indigo,
      subject,
      inReplyTo: ours,
      sentAt: now - 3 * day,
    },
  };
  const errandTarget: MonitorTarget = {
    ...target,
    errand: { ours: [ours], parties, subject, sentAt: now - 3 * day },
  };
  const state: MonitorState = {
    reply: {
      since: now - 3 * day,
      seen: ["sent-1"],
      chase: { firedAt: at, words },
    },
  };
  const errandState: MonitorState = {
    reply: {
      since: now - 3 * day,
      seen: ["sent-1"],
      // As a look writes it (core-fix, M2): the words with the address and the mail they answer.
      chase: {
        toldFor: at,
        drafts: {
          [String(at)]: shown
            ? {
                words,
                to: indigo,
                subject,
                inReplyTo: ours,
                sentAt: now - 3 * day,
              }
            : words,
        },
      },
      errand: { historyId: "1000" },
    },
  };
  await database.insert(monitors).values({
    id,
    workspaceId: scope.workspaceId,
    createdByUserId: scope.userId,
    market: "au",
    conversationChannel: "telegram",
    conversationId: "conversation-tap",
    kind: "reply",
    label: "Replies: Connection at Delhi",
    target: plain ? target : errandTarget,
    state: plain ? state : errandState,
    host: null,
    everyMinutes: 15,
    fasterAgreed: true,
    afterHit: "keep",
    offer: "none",
    status: plain ? "waiting" : "active",
    nextCheckAt: new Date(now + 15 * minute),
    expiresAt: new Date(now + 27 * day),
  });
  return { id, at };
}

async function rowOf(id: string) {
  const [row] = await database
    .select()
    .from(monitors)
    .where(eq(monitors.id, id));
  if (!row) throw new Error("No watch.");
  return {
    ...row,
    state: monitorStateSchema.parse(row.state),
    target: monitorTargetSchema.parse(row.target),
  };
}

/** How an errand watch stands now, worked out from its row. */
async function standingOf(id: string) {
  const row = await rowOf(id);
  if (row.target.kind !== "reply" || row.target.errand === undefined) {
    throw new Error("Not an errand watch.");
  }
  return errandStanding(
    { ...row.target, errand: row.target.errand },
    row.state
  );
}

function tap(id: string, letter: string) {
  const conversation = { channel: "telegram" as const, conversationId: "8100" };
  return passMonitorTap({
    // SAFETY: the door is only handed to `senderMayAnswer`, which is stood in for above.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Never read by a monitor tap here.
    door: {} as never,
    event: {
      type: "choice.in",
      conversation,
      eventId: `ev-${letter}-${randomUUID()}`,
      occurredAt: new Date().toISOString(),
      message: { conversation, messageId: "m" },
      senderId: "8100",
      transport: "telegram",
      optionId: `m:${id.slice(0, 8)}:${letter}`,
    },
  });
}

/** [Send]: acknowledged at once, then the send itself, run here to its end; its line's time, if it has one. */
async function sendTap(id: string, at?: number) {
  const pending = await tap(id, at === undefined ? "s" : `s${String(at)}`);
  if (
    pending === "handled" ||
    pending === "not_ours" ||
    !("later" in pending)
  ) {
    throw new Error("[Send] is acknowledged first.");
  }
  await pending.later();
}

/** IndiGo's answer, as a look reads it. */
function answerReading(): ErrandReading {
  return {
    at: Date.now(),
    from: "priya.s@goindigo.in",
    who: "Priya S",
    proof: "thread",
    kind: "answer",
    sure: true,
    automatic: false,
  };
}

/**
 * A look that holds the row while the tap lands: claimed under its lease, and finished as a look
 * finishes, its reading of IndiGo's answer merged onto the row as it stands and its next look set
 * by compare and set (core-build, AE121, AE129).
 */
async function lookHolding(id: string) {
  const claim = await claimMonitorNow(database, {
    id,
    now: Date.now(),
    leaseMs: 4 * minute,
  });
  if (!claim?.monitor) throw new Error("Not claimed.");
  return {
    finish: async () => {
      await mergeErrandWatchLook(database, {
        id,
        look: {
          readings: { "answer-1": answerReading() },
          seen: ["answer-1"],
          now: Date.now(),
        },
        now: Date.now(),
      });
      return finishMonitorCheck(database, {
        id,
        token: claim.token,
        read: claim.monitor,
        now: Date.now(),
        nextCheckAt: Date.now() + 15 * minute,
      });
    },
  };
}

beforeAll(async () => {
  await applyTreeSchema(client, database);
  world.database = database;
}, 120_000);

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  world.notSent = undefined;
  world.duringUndo = undefined;
  world.refuseLine = undefined;
  world.realUndo = undefined;
  world.holdFinishFails = undefined;
  world.said.length = 0;
  world.chased.length = 0;
  world.chasedFor.length = 0;
  world.inReplyTo.length = 0;
  await database.delete(monitors);
  await database.delete(workspaceMemberships);
  await database.delete(workspaces);
  await database.delete(user);
  await database
    .insert(user)
    .values({ id: scope.userId, name: "n", email: "tap@channel.invalid" });
  await database.insert(workspaces).values({ id: scope.workspaceId });
  await database.insert(workspaceMemberships).values({
    workspaceId: scope.workspaceId,
    userId: scope.userId,
    role: "owner",
  });
});

// Replaces the AE99 tests in which a tap waited on the look holding the row: no tap waits now.
describe("a tap and a look at the same moment (ae-decouple, AE99; core-build, I3)", () => {
  it("[In 3 days] while a look holds the watch applies at once, and the look's finish keeps it", async () => {
    const { id } = await chaserWaiting();
    const look = await lookHolding(id);
    expect(await tap(id, "3")).toBe("handled");
    // Applied at once: no wait on the look.
    const tapped = await rowOf(id);
    const set =
      tapped.target.kind === "reply" ? tapped.target.chase : undefined;
    expect(set?.at).toBeGreaterThan(Date.now() + 2 * day);
    expect(set?.namedAt).toBeDefined();
    expect(world.said[0]).toContain("bring it back");
    expect(await look.finish()).toBe(true);
    const row = await rowOf(id);
    // The look's record stands: the answer read, its id never read again.
    expect(row.state.reply?.seen).toContain("answer-1");
    expect((await standingOf(id)).parties[0]?.answeredAt).toBeDefined();
    // And the tap's change stands beside it.
    const chase = row.target.kind === "reply" ? row.target.chase : undefined;
    expect(chase?.at).toBe(set?.at);
    expect(row.status).toBe("active");
  });

  it("[Send] whose party a look found answered in the 20 s sends nothing, and keeps the look's record", async () => {
    const { id } = await chaserWaiting();
    const look = await lookHolding(id);
    world.duringUndo = async () => {
      expect(await look.finish()).toBe(true);
    };
    await sendTap(id);
    expect(world.chased).toEqual([]);
    expect(world.said).toHaveLength(1);
    expect(world.said[0]).toContain("replied");
    const row = await rowOf(id);
    expect(row.status).toBe("active");
    expect(row.state.reply?.seen).toContain("answer-1");
    // Nothing went for that time: its hold let go, and no chaser marked sent.
    const chase = row.target.kind === "reply" ? row.target.chase : undefined;
    expect(chase?.sendClaim).toBeUndefined();
    expect(chase?.sentFor).toBeUndefined();
  });

  it("[Send] with no look holding it sends the chaser as shown, for its time, the watch looking on", async () => {
    const { id, at } = await chaserWaiting();
    await sendTap(id);
    expect(world.chased).toEqual([indigo]);
    expect(world.chasedFor).toEqual([at]);
    const row = await rowOf(id);
    expect(row.status).toBe("active");
    const chase = row.target.kind === "reply" ? row.target.chase : undefined;
    expect(chase?.sentFor).toBe(at);
    expect(chase?.sendClaim).toBeUndefined();
    // Its words go at the next merge of a look: that time's chaser went.
    await mergeErrandWatchLook(database, {
      id,
      look: { now: Date.now() },
      now: Date.now(),
    });
    expect((await rowOf(id)).state.reply?.chase?.drafts).toBeUndefined();
  });

  it("two taps on [Send] send one mail (AE137)", async () => {
    const { id } = await chaserWaiting();
    world.duringUndo = async () => {
      // The second tap lands while the first waits out its 20 s.
      await sendTap(id);
    };
    await sendTap(id);
    expect(world.chased).toEqual([indigo]);
    expect(world.said).toEqual([
      "That one's already settled.",
      expect.stringContaining("Sent"),
    ]);
  });
});

describe("a [Send] ends as the watch and the mail stand (core-last, AE150, AE152; ae-final, AE156, AE157)", () => {
  it("a [Stop] in the 20 s: no mail goes, it says so plainly, and the watch stays stopped (AE150)", async () => {
    const { id } = await chaserWaiting();
    world.duringUndo = async () => {
      expect(await tap(id, "x")).toBe("handled");
    };
    await sendTap(id);
    expect(world.chased).toEqual([]);
    expect(world.said.at(-1)).toBe("Stopped, so I didn't send it.");
    expect(world.said.some((line) => line.includes("Sent"))).toBe(false);
    const row = await rowOf(id);
    expect(row.status).toBe("stopped");
    const chase = row.target.kind === "reply" ? row.target.chase : undefined;
    expect(chase?.sentFor).toBeUndefined();
  });

  it("a [Send] whose watch is gone in the 20 s sends nothing (AE150)", async () => {
    const { id } = await chaserWaiting();
    world.duringUndo = async () => {
      await database.delete(monitors).where(eq(monitors.id, id));
    };
    await sendTap(id);
    expect(world.chased).toEqual([]);
    expect(world.said).toEqual(["Stopped, so I didn't send it."]);
  });

  it("an error after the mail went never says it did not send, and never frees a second send (AE152)", async () => {
    const { id, at } = await chaserWaiting();
    // The chat refuses the "Sent" line: the mail already went.
    world.refuseLine = (body) => body.startsWith("Sent");
    await sendTap(id);
    expect(world.chased).toEqual([indigo]);
    expect(world.said.some((line) => line.includes("didn't send"))).toBe(false);
    const row = await rowOf(id);
    const chase = row.target.kind === "reply" ? row.target.chase : undefined;
    expect(chase?.sentFor).toBe(at);
    expect(chase?.sendClaim).toBeUndefined();
    // A second [Send] for that time sends nothing more.
    world.refuseLine = undefined;
    await sendTap(id, at);
    expect(world.chased).toEqual([indigo]);
    expect(world.said).toEqual(["That one's already settled."]);
  });

  it("a countdown that does not land, a mail that goes, then its hold's end failing: never 'didn't send', and a second [Send] sends nothing (AE156)", async () => {
    const { id, at } = await chaserWaiting();
    const [conversation] = await database
      .insert(conversations)
      .values({
        channel: "telegram",
        providerConversationId: "8100",
        userId: scope.userId,
        market: "au",
      })
      .returning({ id: conversations.id });
    if (!conversation) throw new Error("No conversation.");
    world.realUndo = { conversationId: conversation.id };
    // The chat refuses the countdown, so the mail goes at once; then marking the hold sent fails.
    world.refuseLine = (body) => body.startsWith("Sending in");
    world.holdFinishFails = true;
    await sendTap(id, at);
    expect(world.chased).toEqual([indigo]);
    expect(world.said.some((line) => line.includes("didn't send"))).toBe(false);
    expect(world.said).toEqual([`Sent to ${indigo}.`]);
    const row = await rowOf(id);
    const chase = row.target.kind === "reply" ? row.target.chase : undefined;
    expect(chase?.sentFor).toBe(at);
    expect(chase?.sendClaim).toBeUndefined();
    // A second [Send] for that time sends nothing more.
    await sendTap(id, at);
    expect(world.chased).toEqual([indigo]);
    expect(world.said.at(-1)).toBe("That one's already settled.");
  });

  it("a [Send] whose claim lapsed and a second tap took sends nothing, and says it is settled (AE157)", async () => {
    const { id, at } = await chaserWaiting();
    const realNow = Date.now.bind(Date);
    let ahead = 0;
    const clock = vi
      .spyOn(Date, "now")
      .mockImplementation(() => realNow() + ahead);
    const secondWaits = Promise.withResolvers<undefined>();
    let second: Promise<void> | undefined;
    try {
      world.duringUndo = async () => {
        const first = await rowOf(id);
        const firstClaim =
          first.target.kind === "reply"
            ? first.target.chase?.sendClaim?.at
            : undefined;
        expect(firstClaim).toBeDefined();
        // The first [Send]'s 20 s outlast its claim: a second tap lands after `chaserClaimMs`,
        // takes the chase time, and waits out its own 20 s.
        ahead = errandMail.chaserClaimMs + minute;
        world.duringUndo = async () => {
          await secondWaits.promise;
        };
        second = sendTap(id, at);
        await expect
          .poll(async () => {
            const row = await rowOf(id);
            return row.target.kind === "reply"
              ? row.target.chase?.sendClaim?.at
              : undefined;
          })
          .not.toBe(firstClaim);
      };
      await sendTap(id, at);
      // The first sends nothing, and says so.
      expect(world.chased).toEqual([]);
      expect(world.said).toEqual(["That one's already settled."]);
      // The second still holds the time, and its mail goes once.
      secondWaits.resolve(undefined);
      await second;
      expect(world.chased).toEqual([indigo]);
      expect(world.chasedFor).toEqual([at]);
      expect(world.said.at(-1)).toBe(`Sent to ${indigo}.`);
      const row = await rowOf(id);
      const chase = row.target.kind === "reply" ? row.target.chase : undefined;
      expect(chase?.sentFor).toBe(at);
      expect(chase?.sendClaim).toBeUndefined();
    } finally {
      // Never left running into the next test, whatever failed above.
      secondWaits.resolve(undefined);
      await second?.catch(() => undefined);
      clock.mockRestore();
    }
  });
});

/** Their words in chat, as a turn hands the tool: the chaser by its id, brought back at a time. */
function chaseBy(id: string, by: string) {
  const context = toolContextFor({
    auth: {
      current: messagingAuth({
        userId: "tap-1",
        channel: "telegram",
        conversationId: "conversation-tap",
        conversation: { channel: "telegram", conversationId: "8100" },
        market: "au",
        route: "tools",
        turnKey: "turn-tap",
        inboundId: 1n,
        subjectHash: "a".repeat(32),
        traceId: "b".repeat(32),
      }),
      initiator: null,
    },
  });
  return updateMonitorTool.execute(
    { id, status: "active", chaseBy: by },
    context
  );
}

/** A time where they are (UTC here: nobody's row), `days` on, as the tool takes it. */
function daysOn(days: number) {
  return new Date(Date.now() + days * day).toISOString().slice(0, 16);
}

describe("a chaser set again moves only the chaser (ae-last, AE100, AE101)", () => {
  it("[In 3 days] on an errand watch keeps it looking at its next look as it stood", async () => {
    const { id } = await chaserWaiting();
    const before = Date.now();
    expect(await tap(id, "3")).toBe("handled");
    const row = await rowOf(id);
    const chase = row.target.kind === "reply" ? row.target.chase : undefined;
    // The chaser waits three days; the watch goes on looking for IndiGo's answer meanwhile.
    expect(chase?.at).toBeGreaterThan(Date.now() + 2 * day);
    expect(row.nextCheckAt.getTime()).toBeLessThanOrEqual(
      before + 15 * minute + 1000
    );
    expect(row.status).toBe("active");
    expect(world.said[0]).toContain("bring it back");
  });

  // Replaces "keeps it looking one interval from now, where its next look was further off": a tap
  // only ever brings a look earlier now, and a look sets the next one no further than its cadence.
  it("[In 3 days] never pushes a next look out, and brings a later one to the new chase time", async () => {
    const { id } = await chaserWaiting();
    await database
      .update(monitors)
      .set({ nextCheckAt: new Date(Date.now() + 20 * day) })
      .where(eq(monitors.id, id));
    expect(await tap(id, "3")).toBe("handled");
    const row = await rowOf(id);
    const chase = row.target.kind === "reply" ? row.target.chase : undefined;
    expect(row.nextCheckAt.getTime()).toBe(chase?.at);
  });

  it("[In 3 days] on a plain chaser still waits for the chaser's time: it has nothing to look for", async () => {
    const { id } = await chaserWaiting(true);
    expect(await tap(id, "3")).toBe("handled");
    const row = await rowOf(id);
    const chase = row.target.kind === "reply" ? row.target.chase : undefined;
    expect(row.status).toBe("active");
    expect(chase?.at).toBeGreaterThan(Date.now() + 2 * day);
    expect(row.nextCheckAt.getTime()).toBe(chase?.at);
  });

  it("[Tomorrow 9am] keeps an errand watch looking within the hour", async () => {
    const { id } = await chaserWaiting();
    expect(await tap(id, "t")).toBe("handled");
    const row = await rowOf(id);
    const chase = row.target.kind === "reply" ? row.target.chase : undefined;
    expect(chase?.at).toBeGreaterThan(Date.now());
    expect(row.nextCheckAt.getTime()).toBeLessThanOrEqual(
      Date.now() + 15 * minute
    );
  });

  it("a chaser brought back by name keeps the watch looking, at the time they said over a promise's", async () => {
    const { id } = await chaserWaiting();
    // A desk's promise sets the chase for tomorrow.
    await mergeErrandWatchLook(database, {
      id,
      look: {
        readings: {
          ack: {
            at: Date.now(),
            from: "noreply@goindigo.in",
            who: "IndiGo",
            proof: "references",
            kind: "acknowledged",
            sure: true,
            automatic: true,
            promisedBy: Date.now() + day,
          },
        },
        now: Date.now(),
      },
      now: Date.now(),
    });
    expect((await standingOf(id)).chaseAt).toBeLessThan(Date.now() + 2 * day);
    const said = await chaseBy(id, daysOn(5));
    expect(said).toMatchObject({ id, status: "active" });
    // Their five days win over the desk's tomorrow, and the watch looks on meanwhile.
    expect((await standingOf(id)).chaseAt).toBeGreaterThan(
      Date.now() + 4 * day
    );
    expect((await rowOf(id)).nextCheckAt.getTime()).toBeLessThanOrEqual(
      Date.now() + 15 * minute
    );
  });
});

describe("a [Send] that did not go waits again, whatever a look does (ae-races, AE107)", () => {
  it.each(["failed", "taken back"] as const)(
    "a send %s while a look runs leaves the chaser waiting with its words, and [Send] works again at once",
    async (how) => {
      world.notSent = how;
      const { id, at } = await chaserWaiting();
      const look = await lookHolding(id);
      await sendTap(id);
      expect(world.chased).toEqual([]);
      expect(await look.finish()).toBe(true);
      const row = await rowOf(id);
      expect(row.status).toBe("active");
      expect(row.state.reply?.chase?.drafts?.[String(at)]).toBe(words);
      const chase = row.target.kind === "reply" ? row.target.chase : undefined;
      expect(chase?.sendClaim).toBeUndefined();
      expect(chase?.sentFor).toBeUndefined();
      // And the look's record stands beside them.
      expect(row.state.reply?.seen).toContain("answer-1");
    }
  );
});

/**
 * ONP10: a [Send] whose answer was lost may have gone. It says so, never "didn't send"; it waits on
 * their tap again with its words, so nothing of ours sends it by itself and only their own next
 * [Send] does. A send that failed outright keeps today's line.
 */
describe("a [Send] whose answer was lost (ONP10)", () => {
  const unknownLine = `I couldn't tell whether that went to ${indigo}, so it may have. Check your sent mail first: I won't send it again unless you tap Send.`;
  const failedLine = `That didn't send, and nothing went to ${indigo}. Want me to try again?`;

  it.each([
    ["lost", unknownLine],
    ["failed", failedLine],
  ] as const)(
    "a plain chaser %s says its own line and waits again with its words",
    async (how, line) => {
      world.notSent = how;
      const { id } = await chaserWaiting(true);
      await sendTap(id);
      expect(world.chased).toEqual([]);
      expect(world.said.at(-1)).toBe(line);
      const row = await rowOf(id);
      expect(row.status).toBe("waiting");
      expect(row.state.reply?.chase?.words).toBe(words);
      // Only their own next [Send] sends it.
      world.notSent = undefined;
      expect(world.chased).toEqual([]);
      await sendTap(id);
      expect(world.chased).toEqual([indigo]);
    }
  );

  it.each([
    ["lost", unknownLine],
    ["failed", failedLine],
  ] as const)(
    "an errand's chaser %s says its own line, lets its hold go and keeps its words",
    async (how, line) => {
      world.notSent = how;
      const { id, at } = await chaserWaiting(false, true);
      await sendTap(id);
      expect(world.chased).toEqual([]);
      expect(world.said.at(-1)).toBe(line);
      const row = await rowOf(id);
      expect(row.status).toBe("active");
      const chase = row.target.kind === "reply" ? row.target.chase : undefined;
      expect(chase?.sendClaim).toBeUndefined();
      expect(chase?.sentFor).toBeUndefined();
      expect(row.state.reply?.chase?.drafts?.[String(at)]).toBeDefined();
      world.notSent = undefined;
      expect(world.chased).toEqual([]);
      await sendTap(id);
      expect(world.chased).toEqual([indigo]);
    }
  );
});

/**
 * A later send of theirs in the thread (core-build, AE123): Booking To and IndiGo copied, its own
 * chase to Booking three days on, and (where `drafted`) the words a look wrote for that new time.
 */
async function followUpToBooking(id: string, drafted = false) {
  const row = await rowOf(id);
  if (row.target.kind !== "reply" || row.target.errand === undefined) {
    throw new Error("Not an errand watch.");
  }
  const now = Date.now();
  const at = now + 3 * day;
  const target = errandFollowUp(
    { ...row.target, errand: row.target.errand },
    {
      messageId: later,
      parties: [
        { address: booking, role: "to" },
        { address: indigo, role: "cc" },
      ],
      subject,
      sentAt: now,
      chase: { at, to: booking, subject, inReplyTo: later, sentAt: now },
    }
  );
  await database.update(monitors).set({ target }).where(eq(monitors.id, id));
  if (drafted) {
    await mergeErrandWatchLook(database, {
      id,
      look: {
        drafts: {
          [String(at)]: {
            words: "Hello Booking, any word?",
            to: booking,
            subject,
            inReplyTo: later,
            sentAt: now,
          },
        },
        now,
      },
      now,
    });
  }
  return at;
}

describe("[Send] is bound to the draft and the address it showed (core-fix, M2)", () => {
  it("a follow-up moves the chase to Booking: [Send] on the earlier line mails IndiGo, as shown, never Booking", async () => {
    const { id, at } = await chaserWaiting(false, true);
    await followUpToBooking(id);
    await sendTap(id, at);
    expect(world.chased).toEqual([indigo]);
    expect(world.chasedFor).toEqual([at]);
    expect(world.inReplyTo).toEqual([ours]);
    expect(world.said).toEqual([`Sent to ${indigo}.`]);
    const chase = (await rowOf(id)).target;
    expect(chase.kind === "reply" ? chase.chase?.sentFor : undefined).toBe(at);
    expect(chase.kind === "reply" ? chase.chase?.to : undefined).toBe(booking);
  });

  it("[Send] on a line a newer draft replaced says plainly it is out of date, and sends nothing", async () => {
    const { id, at } = await chaserWaiting(false, true);
    const newer = await followUpToBooking(id, true);
    await sendTap(id, at);
    expect(world.chased).toEqual([]);
    expect(world.said).toHaveLength(1);
    expect(world.said[0]).toContain("out of date");
    // The newer line's [Send] still goes, to whom it showed.
    await sendTap(id, newer);
    expect(world.chased).toEqual([booking]);
    expect(world.inReplyTo).toEqual([later]);
  });
});
