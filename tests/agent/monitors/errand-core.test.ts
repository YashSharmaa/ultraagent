/**
 * The errand watch's core, rebuilt (core-build, AE120 to AE141), on real SQL (PGlite with the
 * tree's schema), the real sweep and a fake clock. Each invariant is held here by the shapes the
 * last cold checks planted:
 *
 * - I1: a watch ends only by the person or its time limit. A proven bounce of its only party, six
 *   Gmail 5xx in a row or a lapsed sign-in leave it active; a lapsed sign-in is a fact on its log,
 *   never a pause, so a reconnect brings its look forward and a pause of theirs is never woken.
 *   At its limit it says the end line every watch says and ends, a parked one too (AE108).
 * - I2: every reply placed by proof is told once, by one line whose key names the person and the
 *   mail: two watches that place the same reply, a send that failed and is tried again, a process
 *   that died between the reservation and the send, and a forget that deleted the line's row.
 * - I3: a look writes only its log, by merge, onto the row as it stands: a follow-up that lands
 *   while a look tells a reply, a tap during a look, a push during a look and their own pause or
 *   stop during a look all stand whole.
 * - I4: a follow-up in the thread adds its parties and Message-ID to the live watch, whose id never
 *   changes, so a [Stop] on any of its lines reaches it; with none live, a new watch.
 * - I5: a stop drops every line of the watch not yet gone, in the same step, and nothing queues one
 *   again.
 *
 * The one path that starts a conversation stands in at its boundary and reserves each line through
 * the real `reserveProactivePlace`, as `reachNow` does, then sends it, fails it, defers it or dies
 * with it, as a test says; the mailbox and the decision layer are stand-ins too. The real
 * connection check raises the lapse from the account's own state.
 */
import { gistRests } from "@tests/helpers/gist-rests";
import { seedRegistry } from "@tests/helpers/prompts";
import { createHash, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq, like, sql } from "drizzle-orm";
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
import type { MailMessageSummary, MailReplyHeaders } from "@core/ports/mail";
import { errandStanding } from "@core/monitors/errand";
import { monitorStateSchema, monitorTargetSchema } from "@core/monitors/model";
import type { MonitorTarget } from "@core/monitors/model";
import { conversationMessages } from "@db/schema/messaging";
import { monitors } from "@db/schema/monitors";
import type * as Connectors from "@db/services/connectors";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import type { ReachRequest } from "@agent/lib/messaging/proactive";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { applyTreeSchema } from "@tests/helpers/living-world";

/** The content screen a look hands its read to, which this stand-in never reads. */
interface ScreenStandIn {
  readonly screen?: undefined;
}

/** A metric's labels, as the trace takes them. */
type Labels = Readonly<Record<string, string | number | undefined>>;

/** What becomes of a line once it is reserved: it goes, fails, waits on the provider or dies. */
type Fate = "sent" | "failed" | "deferred" | "crash";

interface World {
  database?: ReturnType<typeof drizzle>;
  /** The fake clock. */
  now: number;
  /** Whether their Google sign-in has lapsed. */
  lapsed: boolean;
  /** Mail that has landed and the history read has not handed over yet. */
  landed: MailMessageSummary[];
  /** Every message that ever landed, for a gist's read of its thread. */
  readonly everLanded: MailMessageSummary[];
  /** Every look at the mailbox that got through. */
  reads: number;
  /** Mailbox reads still to fail as Gmail's 5xx does. */
  failing: number;
  /** Every line that went, as `reachPerson` was asked for it. */
  readonly sent: ReachRequest[];
  /** What becomes of the next lines reserved, in order; then each goes. */
  readonly fates: Fate[];
  /** Quiet hours, the cap or a meeting holding every line until then. */
  holdUntil?: number | undefined;
  /** Run once inside the next line's `reachPerson`, before or after its reservation. */
  during?:
    | {
        readonly at: "before_claim" | "after_claim" | "in_model";
        readonly run: () => Promise<void>;
      }
    | undefined;
  readonly metrics: { readonly name: string; readonly labels: Labels }[];
  conversationId: string;
  userId: string;
}

const world = vi.hoisted((): World => ({
  now: 0,
  lapsed: false,
  landed: [],
  everLanded: [],
  reads: 0,
  failing: 0,
  sent: [],
  fates: [],
  metrics: [],
  conversationId: "",
  userId: "",
}));

/** What a test planted at this point of a line's way out, once. */
async function duringAt(at: "before_claim" | "after_claim" | "in_model") {
  const during = world.during;
  if (during?.at !== at) return;
  world.during = undefined;
  await during.run();
}

// The pause gate every background claim reads first (SAF42), at its own boundary: never paused
// here. It is read on real SQL, paused and unreadable, in tests/rights/pause.test.ts.
vi.mock("@agent/lib/rights/may-run", () => ({
  mayRunFor: () => Promise.resolve({ runs: true }),
  mayRunIn: () => Promise.resolve({ runs: true }),
}));
vi.mock("@db", async () => ({
  ...(await import("@db/schema")),
  get db() {
    return world.database;
  },
}));
vi.mock("@db/services/connectors", async (original) => {
  const real = await original<typeof Connectors>();
  return {
    ...real,
    // A sealed row needs the deployment's key to open: its read stands in, by the lapse's state.
    readConnectorAccount: () =>
      Promise.resolve({
        account: "primary",
        abilities: ["mail.read"],
        status: world.lapsed ? "lapsed" : "active",
        market: "au",
        subjectHash: "f".repeat(64),
        accessToken: "ya29.fake",
        accessExpiresAt: world.now + 3_600_000,
      }),
    // The grant held for its code, saved once the code is confirmed.
    releaseHeldGrant: () =>
      Promise.resolve({
        provider: "google",
        rowKey: "google",
        account: "primary",
        market: "au",
        subjectHash: "f".repeat(64),
        abilities: ["mail.read"],
      }),
  };
});
vi.mock("@db/services/reconnect", async (original) => ({
  ...(await original<object>()),
  noteConsent: () => Promise.resolve(),
}));
vi.mock("@agent/lib/mail-push/watch", async (original) => ({
  ...(await original<object>()),
  startMailPush: () => Promise.resolve(),
}));
vi.mock("@db/services/proactive", async (original) => ({
  ...(await original<object>()),
  readConversationForProactive: () =>
    Promise.resolve({
      channel: "telegram",
      externalId: "8100",
      timezone: "Australia/Sydney",
      timezoneSource: "stated",
      timezoneUntil: null,
      country: "AU",
      phoneE164: null,
    }),
}));
vi.mock("@db/services/user-profile", async (original) => ({
  ...(await original<object>()),
  readUserProfile: () => Promise.resolve({ firstName: "Dhruv" }),
}));
vi.mock("@agent/lib/work/briefs", () => ({
  styleNoteFor: () => Promise.resolve(undefined),
}));
// Nobody is in a meeting here (WT13 is the sweep's own test's).
vi.mock("@agent/lib/proactive/busy", () => ({
  inMeetingNow: () => Promise.resolve(undefined),
}));
// The one path that starts a conversation, at its boundary: each line reserved in the one step
// `reachNow` reserves it in (`reserveProactivePlace`, with its watch), and then what a test says.
vi.mock("@agent/lib/messaging/proactive", () => ({
  mayWorkFor: () => Promise.resolve({ action: "send" }),
  reachPerson: async (request: ReachRequest) => {
    const database = world.database;
    if (!database) throw new Error("no database");
    if (world.holdUntil !== undefined && world.now < world.holdUntil) {
      return { action: "hold", until: world.holdUntil, reason: "quiet_hours" };
    }
    const { proactiveKeyPrefix, reserveProactivePlace } =
      await import("@db/services/proactive");
    const { deferOutboundMessage, finishOutboundMessage } =
      await import("@db/services/messaging");
    await duringAt("before_claim");
    const place = await reserveProactivePlace(database, {
      userIds: [world.userId],
      since: new Date(world.now - 24 * 3_600_000),
      cap: 99,
      conversationId: world.conversationId,
      channel: "telegram",
      idempotencyKey: `${proactiveKeyPrefix}${request.key}`,
      body: request.text,
      watch:
        request.watch === undefined
          ? undefined
          : { id: request.watch.id, leaseMs: 5 * 60_000 },
    });
    if (place.outcome === "stopped") return { outcome: "stopped" };
    if (place.outcome === "in_hand") return { outcome: "in_hand" };
    if (place.outcome === "already") return { outcome: "sent" };
    if (place.outcome === "full") return { outcome: "refused" };
    if (place.retaken === true) {
      world.metrics.push({ name: "errand.retold_uncertain", labels: {} });
    }
    await duringAt("after_claim");
    const fate = world.fates.shift() ?? "sent";
    if (fate === "crash") throw new Error("The process died mid-send.");
    if (fate === "failed") {
      await finishOutboundMessage(database, place.id, "failed");
      return { outcome: "refused" };
    }
    if (fate === "deferred") {
      await deferOutboundMessage(database, place.id, {
        retryAt: new Date(world.now + 60_000).toISOString(),
        firstDeferredAt: new Date(world.now).toISOString(),
        bubbles: [request.text],
        landedIds: [],
      });
      return { outcome: "deferred" };
    }
    world.sent.push(request);
    await finishOutboundMessage(database, place.id, "sent");
    return { outcome: "sent" };
  },
}));
// Keyed as the real one is: one value for one input, a different one for another.
vi.mock("@agent/lib/messaging/subject", () => ({
  subjectHash: (channel: string, id: string) =>
    createHash("sha256").update(`${channel}:${id}`).digest("hex").slice(0, 32),
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  traceMetric: (name: string, _value: number, labels: Labels = {}) => {
    world.metrics.push({ name, labels });
  },
  auditLater: () => undefined,
}));
vi.mock("@agent/lib/messaging/screen", async () => ({
  // The background reads a gist's line question screens its words with (fd-close): nothing held.
  ...(await import("@tests/helpers/background-screen")).backgroundScreen({
    held: () => false,
  }),
  readThroughScreen: (
    _screen: ScreenStandIn,
    input: { readonly text: string }
  ) =>
    Promise.resolve({
      read: { text: input.text, status: "clean", note: undefined },
      outcome: undefined,
    }),
}));
vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      // The real registry on its deployed seeds: questions are worded as production words them.
      get prompts() {
        return seedRegistry;
      },
      source: { effective: () => Promise.resolve({ plane, signoffs: [] }) },
      telemetry: { metric: () => undefined, newTraceId: () => "b".repeat(32) },
      stackFor: () => ({
        contentScreen: {},
        mail: {
          messagesAddedSince: () => {
            if (world.failing > 0) {
              world.failing -= 1;
              return Promise.reject(new Error("Gmail answered 503"));
            }
            world.reads += 1;
            const messages = world.landed;
            world.landed = [];
            return Promise.resolve({ messages, historyId: "1200" });
          },
          search: () => Promise.resolve([]),
          mailboxCounter: () => Promise.resolve("1200"),
          sentMessageId: () => Promise.resolve(later),
          readThread: (request: { readonly threadId: string }) =>
            Promise.resolve({
              id: request.threadId,
              messages: world.everLanded.map(({ id }) => ({
                id,
                threadId: request.threadId,
                body: "Hello, bags checked through to Sydney are not collected at Delhi.",
              })),
            }),
        },
        llm: {
          decide: (request: {
            readonly questions: readonly { readonly id: string }[];
            readonly input: readonly {
              readonly content: readonly { readonly text: string }[];
            }[];
          }) => {
            // A gist's line question, a careful reader's yes (fd-close, `gistRests`).
            const rests = gistRests(request);
            if (rests !== undefined) return rests;
            const text = request.input[0]?.content[0]?.text ?? "";
            return Promise.resolve({
              answers: [
                {
                  id: "errand_reply_kind",
                  value: text.includes("RECEIVED") ? "acknowledged" : "answer",
                  probability: 0.93,
                },
              ],
              usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1 },
            });
          },
          // A chaser's words or a gist, written while something else may land (`in_model`).
          complete: async () => {
            await duringAt("in_model");
            return {
              text: "Bags go through to Sydney; no collecting them at Delhi.",
            };
          },
        },
      }),
    },
  };
});

const { checkMonitors, checkMonitorNow, wakeParkedWatches } =
  await import("@agent/lib/monitors/sweep");
const {
  chasersDueBetween,
  createMonitor,
  claimMonitorNow,
  mergeErrandWatchLook,
  lowerMonitorNextCheck,
  setErrandChaseAt,
  setMonitorStatus,
} = await import("@db/services/monitors");
const { watchSentMail } = await import("@agent/lib/monitors/errand");
const { productionComposition } = await import("@compose/production");
const { releaseConfirmedGrant } =
  await import("@agent/lib/messaging/link-codes");

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const client = new PGlite();
const database = drizzle(client);
const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
// Day 1 is Tuesday 1 December 2026, 00:00 UTC (11:00 in Sydney); each day below is that time.
const dayOne = Date.parse("2026-12-01T00:00:00Z");
const onDay = (n: number) => dayOne + (n - 1) * day;
const sent = onDay(5);
const ours = "<CAErrand-core-01@mail.gmail.com>";
const later = "<CAErrand-core-02@mail.gmail.com>";
const indigo = "customer.relations@goindigo.in";
const booking = "support@booking.com";
const subject = "Connection at Delhi: self check-in and bags at immigration";
let scope = { userId: "", workspaceId: "" };

function headers(input: Partial<MailReplyHeaders>): MailReplyHeaders {
  return {
    autoSubmitted: undefined,
    autoReply: undefined,
    precedence: undefined,
    inReplyTo: undefined,
    references: undefined,
    authenticationResults: undefined,
    failedRecipients: undefined,
    cc: undefined,
    listUnsubscribe: undefined,
    listId: undefined,
    ...input,
  };
}

/** A reply in the thread, from IndiGo's desk unless said otherwise, at a time. */
function mail(
  id: string,
  at: number,
  input: Partial<MailMessageSummary> = {}
): MailMessageSummary {
  return {
    id,
    threadId: "thread-ours",
    from: '"Priya S" <priya.s@goindigo.in>',
    to: "me@example.com",
    subject: "Re: Connection at Delhi",
    date: new Date(at).toUTCString(),
    messageId: `<${id}@goindigo.in>`,
    snippet: "Hello, bags checked through are not collected at Delhi.",
    labels: ["INBOX"],
    receivedAt: at,
    replyHeaders: headers({ inReplyTo: ours, references: ours }),
    ...input,
  };
}

/** Mail that lands now, for the next look's history read. */
function land(...messages: readonly MailMessageSummary[]) {
  world.landed.push(...messages);
  world.everLanded.push(...messages);
}

/** A watch on their first send: IndiGo To, Booking CC unless said otherwise. */
async function errandWatch(
  parties: readonly {
    readonly address: string;
    readonly role: "to" | "cc";
  }[] = [
    { address: indigo, role: "to" },
    { address: booking, role: "cc" },
  ],
  id: string = randomUUID()
) {
  const target: MonitorTarget = {
    kind: "reply",
    from: indigo,
    threadId: "thread-ours",
    mailbox: "google",
    chase: {
      at: onDay(14),
      to: indigo,
      subject,
      inReplyTo: ours,
      sentAt: sent,
    },
    errand: {
      ours: [ours],
      parties: parties.map((party) => ({
        ...party,
        roleAt: sent,
        askedAt: sent,
      })),
      subject,
      sentAt: sent,
    },
  };
  const made = await createMonitor(database, {
    id,
    scope,
    market: "au",
    conversationChannel: "telegram",
    conversationId: world.conversationId,
    label: "Replies: Connection at Delhi",
    target,
    state: {
      reply: { since: sent, seen: ["sent-1"], errand: { historyId: "1000" } },
    },
    host: undefined,
    everyMinutes: 15,
    fasterAgreed: true,
    afterHit: "keep",
    offer: "none",
    nextCheckAt: sent + 15 * minute,
    expiresAt: sent + 30 * day,
    now: sent,
  });
  if (made.outcome !== "created") throw new Error("no watch");
  return id;
}

/**
 * A later send of theirs in the watch's thread, as `gmail-send` makes its watch after it went: one
 * that asks something, or (`asks: false`) one that asks nothing, which only joins a live watch.
 */
function sendInThread(
  to: readonly string[],
  cc: readonly string[] = [],
  asks = true
) {
  return watchSentMail({
    stack: productionComposition.stackFor("au"),
    scope,
    owner: {
      userId: world.userId,
      conversationId: world.conversationId,
      conversationChannel: "telegram",
      channel: "telegram",
      market: "au",
      subjectHash: "c".repeat(32),
    },
    sent: { id: `sent-${randomUUID()}`, threadId: "thread-ours" },
    mail: { to, cc, subject: "Re: Connection at Delhi" },
    now: world.now,
    askedAt: world.now - 2000,
    asks,
  });
}

async function rowOf(id: string) {
  const [row] = await database
    .select()
    .from(monitors)
    .where(eq(monitors.id, id));
  if (!row) throw new Error("no watch");
  const target = monitorTargetSchema.parse(row.target);
  if (target.kind !== "reply") throw new Error("not a reply watch");
  return { ...row, target, state: monitorStateSchema.parse(row.state) };
}

/** How the watch stands now, worked out from its sends and its log. */
async function standingOf(id: string) {
  const row = await rowOf(id);
  if (row.target.errand === undefined) throw new Error("not an errand");
  return errandStanding(
    { ...row.target, errand: row.target.errand },
    row.state
  );
}

/** The errand lines that went, by whatever watch. */
function errandLines() {
  return world.sent.filter(({ key }) => key.startsWith("errand:"));
}

/** Every outbound row of an errand line, with its status. */
async function lineRows() {
  return database
    .select({
      key: conversationMessages.idempotencyKey,
      status: conversationMessages.status,
    })
    .from(conversationMessages)
    .where(like(conversationMessages.idempotencyKey, "proactive:errand%"));
}

/** One sweep at a moment: everything due then is looked at. */
async function sweepAt(at: number) {
  world.now = at;
  await checkMonitors(at);
}

/** Every sweep from one moment to another, a quarter hour apart, as the schedule runs them. */
async function sweepsBetween(from: number, to: number) {
  for (let at = from; at < to; at += 15 * minute) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One sweep after the other, as scheduled.
    await sweepAt(at);
  }
}

/** The watch looked at now, whenever it was due. */
async function lookNow(id: string, at: number) {
  world.now = at;
  await database
    .update(monitors)
    .set({ nextCheckAt: new Date(at) })
    .where(eq(monitors.id, id));
  await checkMonitors(at);
}

beforeAll(async () => {
  await applyTreeSchema(client, database);
  world.database = database;
  vi.spyOn(Date, "now").mockImplementation(() => world.now);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId: "8100",
    market: "au",
    method: "channel_sender",
    syntheticEmail: "8100@channel.invalid",
  });
  world.userId = identity.userId;
  world.conversationId = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: "thread-8100",
    userId: identity.userId,
    market: "au",
  });
  const { userId, workspaceId } = accessScopeForUser(
    `better-auth:${identity.userId}`
  );
  scope = { userId, workspaceId };
}, 120_000);

afterAll(async () => {
  vi.restoreAllMocks();
  await client.close();
});

beforeEach(async () => {
  await database.delete(monitors);
  await database.delete(conversationMessages);
  world.now = sent;
  world.lapsed = false;
  world.landed = [];
  world.everLanded.length = 0;
  world.reads = 0;
  world.failing = 0;
  world.sent.length = 0;
  world.fates.length = 0;
  world.holdUntil = undefined;
  world.during = undefined;
  world.metrics.length = 0;
});

describe("I1: a watch ends only by the person or its time limit", () => {
  it("a proven bounce of its only party is told, and the watch goes on to tell the answer after (AE111)", async () => {
    const id = await errandWatch([{ address: indigo, role: "to" }]);
    land(
      mail("bounce-1", sent + 2 * minute, {
        from: '"Mail Delivery Subsystem" <mailer-daemon@googlemail.com>',
        subject: "Delivery Status Notification (Failure)",
        snippet: `Address not found. Your message wasn't delivered to ${indigo}.`,
        replyHeaders: headers({
          inReplyTo: ours,
          references: ours,
          autoSubmitted: "auto-replied",
          failedRecipients: indigo,
          authenticationResults:
            "mx.google.com; dkim=pass header.i=@googlemail.com; dmarc=pass (p=REJECT) header.from=googlemail.com",
        }),
      })
    );
    await sweepAt(sent + 15 * minute);
    expect(errandLines().map(({ text }) => text)).toEqual([
      "Your mail to Goindigo didn't get through, so they don't have it.",
    ]);
    expect((await rowOf(id)).status).toBe("active");
    land(mail("answer-1", sent + hour));
    await sweepsBetween(sent + hour, sent + 2 * hour);
    expect(errandLines()).toHaveLength(2);
    expect(errandLines()[1]?.text).toContain("answered:");
    expect((await rowOf(id)).status).toBe("active");
  });

  it("six Gmail 5xx in a row and more leave it active, nothing counted, a fact on its log, and a reconnect brings its look forward (AE96, AE124)", async () => {
    // A fixed id, so its place on the quarter-hour grid is the same on every run.
    const id = await errandWatch(
      undefined,
      "3c8e1f2a-5b6d-4a7e-9f0c-1d2e3f4a5b6c"
    );
    world.failing = 1000;
    await sweepsBetween(sent + 15 * minute, sent + 6 * hour);
    const parked = await rowOf(id);
    expect(parked.status).toBe("active");
    expect(parked.failures).toBe(0);
    expect(parked.state.parked).toBeUndefined();
    expect(parked.state.reply?.errand?.read?.reason).toBe("read");
    expect(parked.state.reply?.since).toBe(sent);
    expect(parked.state.reply?.errand?.historyId).toBe("1000");
    expect(world.sent).toEqual([]);
    world.failing = 0;
    land(mail("answer-1", sent + 6 * hour));
    world.now = sent + 6 * hour + minute;
    expect(
      await wakeParkedWatches({
        userId: world.userId,
        provider: "google",
        now: world.now,
      })
    ).toBe(1);
    expect(errandLines()).toHaveLength(1);
    expect(errandLines()[0]?.text).toContain("answered:");
    expect((await rowOf(id)).state.reply?.errand?.read?.reason).toBeUndefined();
  });

  it("sent day 5, lapsed day 7, answered day 8, reconnected day 9: told within 10 s, nothing else said (AE60)", async () => {
    const id = await errandWatch();
    await sweepsBetween(sent + 15 * minute, onDay(6));
    expect(world.reads).toBeGreaterThan(24);
    world.lapsed = true;
    await sweepsBetween(onDay(7), onDay(7) + hour);
    const parked = await rowOf(id);
    // A fact, never their pause: active, nothing counted, looking again only at its chase time
    // (a line needs no mailbox) or its limit.
    expect(parked.status).toBe("active");
    expect(parked.failures).toBe(0);
    expect(parked.state.reply?.errand?.read?.reason).toBe("connection");
    expect(parked.nextCheckAt.getTime()).toBe(onDay(14));
    land(mail("answer-1", onDay(8)));
    const readsBefore = world.reads;
    await sweepsBetween(onDay(7) + hour, onDay(9));
    expect(world.reads).toBe(readsBefore);
    expect(world.sent).toEqual([]);
    world.now = onDay(9);
    world.lapsed = false;
    const started = performance.now();
    // SAFETY: the held grant's row is read only by `releaseHeldGrant`, which stands in here.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only its user id is read here.
    const row = { userId: world.userId } as never;
    expect(await releaseConfirmedGrant(row, new Date(onDay(9)))).toBeDefined();
    await vi.waitFor(
      () => {
        expect(world.sent).toHaveLength(1);
      },
      { timeout: 10_000, interval: 20 }
    );
    expect(performance.now() - started).toBeLessThan(10_000);
    expect(world.sent[0]?.text).toContain(
      'answered: "Bags go through to Sydney; no collecting them at Delhi."'
    );
    expect(world.sent[0]?.answerTheyAwait).toBe(true);
    expect((await rowOf(id)).status).toBe("active");
    await sweepsBetween(onDay(9) + minute, onDay(9) + 6 * hour);
    expect(world.sent).toHaveLength(1);
  });

  it("a reconnect never wakes a watch they paused themselves, and their pause ends it at its limit (AE60, I1)", async () => {
    const lapsedOne = await errandWatch();
    const theirs = await errandWatch();
    await setMonitorStatus(database, {
      scope,
      id: theirs,
      status: "paused",
      now: sent + minute,
    });
    world.lapsed = true;
    await sweepsBetween(sent + 15 * minute, sent + 30 * minute);
    world.lapsed = false;
    expect(
      await wakeParkedWatches({
        userId: world.userId,
        provider: "google",
        now: sent + hour,
      })
    ).toBe(1);
    expect((await rowOf(lapsedOne)).status).toBe("active");
    expect((await rowOf(theirs)).status).toBe("paused");
    await sweepAt(sent + 31 * day);
    const over = await rowOf(theirs);
    expect(over.status).toBe("expired");
    expect(over.state.reply?.errand).toBeUndefined();
  });

  it("a watch whose sign-in lapsed ends at its limit with the line every watch at its end says, once, its log gone (AE108)", async () => {
    const id = await errandWatch();
    world.lapsed = true;
    await sweepsBetween(sent + 15 * minute, sent + 30 * minute);
    await sweepAt(sent + 30 * day + minute);
    const over = await rowOf(id);
    expect(over.status).toBe("expired");
    expect(over.state.reply?.errand).toBeUndefined();
    // Its chaser, due since day 14 and never looked at here, goes first; then the end line.
    expect(world.sent.map(({ key }) => key)).toEqual([
      `errand-chase:${id}:${String(onDay(14))}`,
      `monitor:${id}:expired`,
    ]);
    expect(world.sent[1]?.text).toContain("Replies: Connection at Delhi");
    await sweepsBetween(world.now + 15 * minute, world.now + hour);
    expect(world.sent).toHaveLength(2);
  });

  it("at its limit with a reply's line still held, it tells it first and then ends; a day past, it ends whatever it owes (AE131)", async () => {
    const id = await errandWatch();
    land(mail("answer-1", sent + 30 * day - hour));
    world.holdUntil = sent + 30 * day + 3 * hour;
    await lookNow(id, sent + 30 * day + minute);
    // Owed and held: not ended at the limit, and nothing went.
    expect((await rowOf(id)).status).toBe("active");
    expect(world.sent).toEqual([]);
    await lookNow(id, sent + 30 * day + 3 * hour + minute);
    expect(world.sent.map(({ key }) => key.split(":")[0])).toEqual([
      "errand",
      "monitor",
    ]);
    expect((await rowOf(id)).status).toBe("expired");
    // A watch whose line can never go is still over a day past its limit.
    const stuck = await errandWatch();
    world.sent.length = 0;
    land(mail("answer-2", sent + 30 * day - hour));
    world.holdUntil = sent + 40 * day;
    await lookNow(stuck, sent + 31 * day + minute);
    expect((await rowOf(stuck)).status).toBe("expired");
    expect(world.sent).toEqual([]);
  });
});

describe("I2: every reply placed by proof is told once", () => {
  it("two watches that place the same reply tell it once, and both know it was told", async () => {
    const one = await errandWatch();
    const two = await errandWatch([{ address: indigo, role: "to" }]);
    const answer = mail("answer-1", sent + hour);
    land(answer);
    await lookNow(one, sent + hour + minute);
    land(answer);
    await lookNow(two, sent + hour + 2 * minute);
    expect(errandLines()).toHaveLength(1);
    expect((await standingOf(one)).owed).toEqual([]);
    expect((await standingOf(two)).owed).toEqual([]);
    expect(await lineRows()).toEqual([
      { key: `proactive:${errandLines()[0]?.key ?? ""}`, status: "sent" },
    ]);
  });

  it("a failed send is tried again by the same key at the next look, and goes once", async () => {
    const id = await errandWatch();
    land(mail("answer-1", sent + hour));
    world.fates.push("failed");
    await lookNow(id, sent + hour + minute);
    expect(world.sent).toEqual([]);
    expect((await lineRows()).map(({ status }) => status)).toEqual(["failed"]);
    expect((await standingOf(id)).owed).toHaveLength(1);
    await lookNow(id, sent + hour + 20 * minute);
    expect(errandLines()).toHaveLength(1);
    expect((await lineRows()).map(({ status }) => status)).toEqual(["sent"]);
    expect((await standingOf(id)).owed).toEqual([]);
    await lookNow(id, sent + 2 * hour);
    expect(errandLines()).toHaveLength(1);
  });

  it("a process that died between the reservation and the send: in hand within its lease, then said once, and counted (AE133)", async () => {
    const id = await errandWatch();
    land(mail("answer-1", sent + hour));
    world.fates.push("crash");
    await lookNow(id, sent + hour + minute).catch(() => undefined);
    expect(world.sent).toEqual([]);
    expect((await lineRows()).map(({ status }) => status)).toEqual(["sending"]);
    // Another look inside the lease finds it in hand: nothing goes twice.
    await database
      .update(monitors)
      .set({ leaseToken: null, leaseUntil: null })
      .where(eq(monitors.id, id));
    await lookNow(id, sent + hour + 2 * minute);
    expect(world.sent).toEqual([]);
    // Past the lease: taken back and said, once.
    await database
      .update(conversationMessages)
      .set({ createdAt: sql`now() - interval '10 minutes'` })
      .where(like(conversationMessages.idempotencyKey, "proactive:errand%"));
    await lookNow(id, sent + hour + 20 * minute);
    expect(errandLines()).toHaveLength(1);
    expect(
      world.metrics.filter(({ name }) => name === "errand.retold_uncertain")
    ).toHaveLength(1);
    await lookNow(id, sent + 2 * hour);
    expect(errandLines()).toHaveLength(1);
  });

  it("a forget that deleted the line's row never tells the reply again: told is on the reading (AE133)", async () => {
    const id = await errandWatch();
    land(mail("answer-1", sent + hour));
    await lookNow(id, sent + hour + minute);
    expect(errandLines()).toHaveLength(1);
    await database.delete(conversationMessages);
    // The same mail read again (its id left the seen list) and a later look.
    await database
      .update(monitors)
      .set({
        state: sql`jsonb_set(${monitors.state}, '{reply,seen}', '[]'::jsonb)`,
      })
      .where(eq(monitors.id, id));
    land(mail("answer-1", sent + hour));
    await lookNow(id, sent + 2 * hour);
    expect(errandLines()).toHaveLength(1);
  });

  it("two answers in one look are two lines, and one held line never takes the other with it (AE125, the ninth check)", async () => {
    const id = await errandWatch();
    land(
      mail("answer-1", sent + hour),
      mail("booking-answer", sent + hour + minute, {
        from: '"Anna K" <anna.k@booking.com>',
        messageId: "<booking-answer@booking.com>",
      })
    );
    world.fates.push("sent", "failed");
    await lookNow(id, sent + hour + 5 * minute);
    expect(errandLines()).toHaveLength(1);
    expect((await standingOf(id)).owed).toHaveLength(1);
    await lookNow(id, sent + hour + 30 * minute);
    expect(errandLines()).toHaveLength(2);
    expect(errandLines()[0]?.key).not.toBe(errandLines()[1]?.key);
    expect((await standingOf(id)).owed).toEqual([]);
  });
});

describe("I3: a look writes only its log, onto the row as it stands", () => {
  it("a reply told while a follow-up lands: one watch, the follow-up's party and look-now both stand, the reply told once (AE110)", async () => {
    const id = await errandWatch([{ address: indigo, role: "to" }]);
    land(mail("answer-1", sent + hour));
    world.now = onDay(6);
    world.during = {
      at: "after_claim",
      run: async () => {
        const made = await sendInThread([indigo, booking]);
        expect(made).toEqual({ outcome: "watching", id, added: true });
      },
    };
    await lookNow(id, onDay(6));
    expect(errandLines()).toHaveLength(1);
    const row = await rowOf(id);
    expect(row.target.errand?.parties.map(({ address }) => address)).toEqual([
      indigo,
      booking,
    ]);
    expect(row.target.errand?.ours).toEqual([ours, later]);
    // The follow-up's look-now survived the look's finish.
    expect(row.nextCheckAt.getTime()).toBeLessThanOrEqual(onDay(6));
    expect(
      (await database.select({ id: monitors.id }).from(monitors)).length
    ).toBe(1);
    // Booking's answer to the follow-up is told; IndiGo's is never again.
    land(
      mail("answer-1", sent + hour),
      mail("booking-answer", onDay(6) + hour, {
        from: '"Anna K" <anna.k@booking.com>',
        messageId: "<booking-answer@booking.com>",
        replyHeaders: headers({ inReplyTo: later, references: later }),
      })
    );
    await lookNow(id, onDay(6) + 2 * hour);
    expect(errandLines()).toHaveLength(2);
    expect(errandLines()[1]?.text).toContain("Anna K");
  });

  it("a tap during a look applies at once, and the look's finish keeps it (AE99, AE100)", async () => {
    const id = await errandWatch();
    land(mail("answer-1", sent + hour));
    world.during = {
      at: "after_claim",
      run: async () => {
        expect(
          await setErrandChaseAt(database, {
            scope,
            id,
            at: onDay(20),
            now: world.now,
          })
        ).toBeDefined();
      },
    };
    await lookNow(id, sent + hour + minute);
    const row = await rowOf(id);
    expect(row.target.chase?.at).toBe(onDay(20));
    expect(row.target.chase?.namedAt).toBe(sent + hour + minute);
    expect(row.state.reply?.seen).toContain("answer-1");
    expect(errandLines()).toHaveLength(1);
  });

  it("a push during a look is looked at at once, never lost, and its reply is told once (AE129)", async () => {
    const id = await errandWatch();
    land(mail("answer-1", sent + hour));
    let pushed: string | undefined;
    world.during = {
      at: "after_claim",
      run: async () => {
        land(
          mail("booking-answer", sent + hour + minute, {
            from: '"Anna K" <anna.k@booking.com>',
            messageId: "<booking-answer@booking.com>",
          })
        );
        await lowerMonitorNextCheck(database, { id, at: world.now });
        // The push's own look is claimed at once: the running look holds nothing it needs.
        pushed = await checkMonitorNow(id, world.now, "push");
      },
    };
    await lookNow(id, sent + hour + 2 * minute);
    expect(pushed).toBe("alerted");
    expect(errandLines()).toHaveLength(2);
    // IndiGo's line was in the first look's hands: the push's look never said it again.
    await lookNow(id, sent + 2 * hour);
    expect(errandLines()).toHaveLength(2);
  });

  it("their pause during a look stays a pause, no park; its reading kept, its line told when they resume (AE106)", async () => {
    const id = await errandWatch();
    land(mail("answer-1", sent + hour));
    world.during = {
      at: "before_claim",
      run: async () => {
        await setMonitorStatus(database, {
          scope,
          id,
          status: "paused",
          now: world.now,
        });
      },
    };
    await lookNow(id, sent + hour + minute);
    expect(world.sent).toEqual([]);
    const paused = await rowOf(id);
    expect(paused.status).toBe("paused");
    expect(paused.state.parked).toBeUndefined();
    expect((await standingOf(id)).owed).toHaveLength(1);
    world.now = sent + 2 * hour;
    await setMonitorStatus(database, {
      scope,
      id,
      status: "active",
      now: world.now,
    });
    await sweepAt(sent + 2 * hour);
    expect(errandLines()).toHaveLength(1);
  });
});

describe("I4: a follow-up adds to the live watch; its id never changes", () => {
  it("a desk on CC the follow-up writes To is To; the To desk it copies keeps its answer; nothing read twice (AE118)", async () => {
    const id = await errandWatch();
    land(mail("answer-1", sent + hour));
    await lookNow(id, sent + hour + minute);
    world.now = onDay(7);
    expect(await sendInThread([booking], [indigo])).toEqual({
      outcome: "watching",
      id,
      added: true,
    });
    const row = await rowOf(id);
    expect(
      row.target.errand?.parties.map(({ address, role }) => [address, role])
    ).toEqual([
      [indigo, "cc"],
      [booking, "to"],
    ]);
    const standing = await standingOf(id);
    expect(standing.parties[0]?.answeredAt).toBe(sent + hour);
    expect(standing.parties[1]?.askedAt).toBe(onDay(7) - 2000);
    expect(row.target.chase?.to).toBe(booking);
    expect(row.target.chase?.inReplyTo).toBe(later);
    await sweepsBetween(onDay(7), onDay(7) + hour);
    expect(errandLines()).toHaveLength(1);
  });

  it("[Stop] on its first line, after two follow-ups, stops the one watch (AE116)", async () => {
    const id = await errandWatch();
    world.now = onDay(6);
    await sendInThread([indigo]);
    world.now = onDay(7);
    await sendInThread([indigo]);
    const stopped = await setMonitorStatus(database, {
      scope,
      id,
      status: "stopped",
      now: world.now,
    });
    expect(stopped?.id).toBe(id);
    expect((await rowOf(id)).status).toBe("stopped");
    expect(
      await setMonitorStatus(database, {
        scope,
        id,
        status: "stopped",
        now: world.now,
      })
    ).toBeUndefined();
  });

  it("a send into a thread whose watch's time just ran out is added to it, its limit moved on, and nothing ends it", async () => {
    const id = await errandWatch();
    world.now = sent + 30 * day + minute;
    expect(await sendInThread([indigo])).toEqual({
      outcome: "watching",
      id,
      added: true,
    });
    const row = await rowOf(id);
    expect(row.expiresAt.getTime()).toBeGreaterThan(world.now + 29 * day);
    await sweepsBetween(world.now, world.now + hour);
    expect(world.sent).toEqual([]);
    expect((await rowOf(id)).status).toBe("active");
  });

  it("a send into a thread whose watch already ended makes a new watch, said truly", async () => {
    const id = await errandWatch();
    await sweepAt(sent + 31 * day);
    expect((await rowOf(id)).status).toBe("expired");
    const made = await sendInThread([indigo]);
    expect(made.outcome).toBe("watching");
    if (made.outcome !== "watching") return;
    expect(made.id).not.toBe(id);
    expect(made).not.toHaveProperty("added");
    expect((await rowOf(made.id)).target.errand?.ours).toEqual([later]);
  });

  it("a chaser whose line went, then a follow-up: the follow-up's chaser fires at its own time, under its own key (AE117)", async () => {
    const id = await errandWatch([{ address: indigo, role: "to" }]);
    await lookNow(id, onDay(14) + minute);
    expect(world.sent.map(({ key }) => key)).toEqual([
      `errand-chase:${id}:${String(onDay(14))}`,
    ]);
    world.now = onDay(15);
    await sendInThread([indigo]);
    const chaseAt = (await standingOf(id)).chaseAt ?? 0;
    expect(chaseAt).toBeGreaterThan(onDay(15));
    await sweepsBetween(onDay(15), onDay(15) + hour);
    expect(world.sent).toHaveLength(1);
    await lookNow(id, chaseAt + minute);
    expect(world.sent.map(({ key }) => key)).toEqual([
      `errand-chase:${id}:${String(onDay(14))}`,
      `errand-chase:${id}:${String(chaseAt)}`,
    ]);
  });

  it("a chaser line held by quiet hours is tried again, words and all, and goes once (AE136)", async () => {
    const id = await errandWatch([{ address: indigo, role: "to" }]);
    world.holdUntil = onDay(14) + 2 * hour;
    await lookNow(id, onDay(14) + minute);
    expect(world.sent).toEqual([]);
    expect(
      (await rowOf(id)).state.reply?.chase?.drafts?.[String(onDay(14))]
    ).toBeDefined();
    await lookNow(id, onDay(14) + 2 * hour + minute);
    await lookNow(id, onDay(14) + 3 * hour);
    expect(world.sent.map(({ key }) => key)).toEqual([
      `errand-chase:${id}:${String(onDay(14))}`,
    ]);
  });
});

describe("I5: a stop drops every line of the watch not yet gone", () => {
  it("a line the provider held back is dropped by the stop, and never queued again", async () => {
    const id = await errandWatch();
    land(mail("answer-1", sent + hour));
    world.fates.push("deferred");
    await lookNow(id, sent + hour + minute);
    expect((await lineRows()).map(({ status }) => status)).toEqual([
      "deferred",
    ]);
    await setMonitorStatus(database, {
      scope,
      id,
      status: "stopped",
      now: world.now,
    });
    expect((await lineRows()).map(({ status }) => status)).toEqual([
      "suppressed",
    ]);
    expect((await rowOf(id)).state.reply?.errand).toBeUndefined();
    await sweepsBetween(sent + 2 * hour, sent + 3 * hour);
    expect(world.sent).toEqual([]);
  });

  it("a stop that lands just before a line's reservation: nothing goes, and its log is gone", async () => {
    const id = await errandWatch();
    land(mail("answer-1", sent + hour));
    world.during = {
      at: "before_claim",
      run: async () => {
        await setMonitorStatus(database, {
          scope,
          id,
          status: "stopped",
          now: world.now,
        });
      },
    };
    await lookNow(id, sent + hour + minute);
    expect(world.sent).toEqual([]);
    expect(await lineRows()).toEqual([]);
    const row = await rowOf(id);
    expect(row.status).toBe("stopped");
    expect(row.state.reply?.errand).toBeUndefined();
  });

  it("a line sending at the stop that the provider then holds back stays dropped (AE140)", async () => {
    const id = await errandWatch();
    land(mail("answer-1", sent + hour));
    world.during = {
      at: "after_claim",
      run: async () => {
        await setMonitorStatus(database, {
          scope,
          id,
          status: "stopped",
          now: world.now,
        });
      },
    };
    world.fates.push("deferred");
    await lookNow(id, sent + hour + minute);
    expect((await lineRows()).map(({ status }) => status)).toEqual([
      "suppressed",
    ]);
  });

  it("a stop during a look keeps its stripped log stripped (AE105)", async () => {
    const id = await errandWatch();
    land(mail("answer-1", sent + hour));
    const claim = await claimMonitorNow(database, {
      id,
      now: sent + hour,
      leaseMs: 4 * minute,
    });
    expect(claim).toBeDefined();
    await setMonitorStatus(database, {
      scope,
      id,
      status: "stopped",
      now: sent + hour,
    });
    await database
      .update(monitors)
      .set({ leaseToken: null, leaseUntil: null })
      .where(eq(monitors.id, id));
    // A look that read before the stop cannot write its log onto the stopped row.
    expect(
      await mergeErrandWatchLook(database, {
        id,
        look: { seen: ["answer-1"], historyId: "1300", now: sent + hour },
        now: sent + hour,
      })
    ).toBeUndefined();
    expect((await rowOf(id)).state.reply?.errand).toBeUndefined();
  });
});

describe("the cold check of core-build (core-fix, AE142 to AE148)", () => {
  it("two watches owe one reply, watch two's line failed, they stop watch two, watch one looks: told once (M1)", async () => {
    const one = await errandWatch();
    const two = await errandWatch([{ address: indigo, role: "to" }]);
    // Only watch two looks first: watch one is not due until it is looked at below.
    await database
      .update(monitors)
      .set({ nextCheckAt: new Date(onDay(20)) })
      .where(eq(monitors.id, one));
    const answer = mail("answer-1", sent + hour);
    land(answer);
    world.fates.push("failed");
    await lookNow(two, sent + hour + minute);
    expect(world.sent).toEqual([]);
    expect((await lineRows()).map(({ status }) => status)).toEqual(["failed"]);
    await setMonitorStatus(database, {
      scope,
      id: two,
      status: "stopped",
      now: world.now,
    });
    expect((await lineRows()).map(({ status }) => status)).toEqual([
      "suppressed",
    ]);
    // Watch one reads the same reply: its line is taken back and goes, once.
    land(answer);
    await lookNow(one, sent + hour + 2 * minute);
    expect(errandLines()).toHaveLength(1);
    expect((await lineRows()).map(({ status }) => status)).toEqual(["sent"]);
    expect((await standingOf(one)).owed).toEqual([]);
    await lookNow(one, sent + 2 * hour);
    expect(errandLines()).toHaveLength(1);
    // The stopped watch's own reserve stays barred by its status.
    expect((await rowOf(two)).status).toBe("stopped");
  });

  it("a line that went answers already: nothing is taken back over a sent row (M1)", async () => {
    const one = await errandWatch();
    const two = await errandWatch([{ address: indigo, role: "to" }]);
    // Only watch two looks first: watch one is not due until it is looked at below.
    await database
      .update(monitors)
      .set({ nextCheckAt: new Date(onDay(20)) })
      .where(eq(monitors.id, one));
    const answer = mail("answer-1", sent + hour);
    land(answer);
    await lookNow(two, sent + hour + minute);
    expect(errandLines()).toHaveLength(1);
    await setMonitorStatus(database, {
      scope,
      id: two,
      status: "stopped",
      now: world.now,
    });
    land(answer);
    await lookNow(one, sent + hour + 2 * minute);
    expect(errandLines()).toHaveLength(1);
    expect((await standingOf(one)).owed).toEqual([]);
  });

  it("the chaser line says the words as committed, where another look wrote them first (L1)", async () => {
    const id = await errandWatch([{ address: indigo, role: "to" }]);
    world.during = {
      at: "in_model",
      run: async () => {
        // Another look over the same chase time wrote its words while this one's model ran.
        await mergeErrandWatchLook(database, {
          id,
          look: {
            drafts: { [String(onDay(14))]: "Hello, any word on the bags?" },
            now: world.now,
          },
          now: world.now,
        });
      },
    };
    await lookNow(id, onDay(14) + minute);
    expect(world.sent).toHaveLength(1);
    expect(world.sent[0]?.text).toContain("Hello, any word on the bags?");
    expect(world.sent[0]?.text).not.toContain("Bags go through");
  });

  it("a send that asks nothing adds its parties and Message-ID to the live watch, and asks nobody again (L3)", async () => {
    const id = await errandWatch([{ address: indigo, role: "to" }]);
    land(mail("answer-1", sent + hour));
    await lookNow(id, sent + hour + minute);
    const before = await rowOf(id);
    world.now = onDay(7);
    expect(await sendInThread([indigo], [booking], false)).toEqual({
      outcome: "watching",
      id,
      added: true,
    });
    const row = await rowOf(id);
    expect(row.target.errand?.ours).toEqual([ours, later]);
    expect(
      row.target.errand?.parties.map(({ address, role }) => [address, role])
    ).toEqual([
      [indigo, "to"],
      [booking, "cc"],
    ]);
    // Nobody was asked anything: IndiGo's answer stands, and the chaser is as it was.
    const standing = await standingOf(id);
    expect(standing.parties[0]?.answeredAt).toBe(sent + hour);
    expect(row.target.chase).toEqual(before.target.chase);
    expect(row.expiresAt.getTime()).toBe(before.expiresAt.getTime());
    // A reply to that send is placed by its Message-ID, and told.
    land(
      mail("booking-answer", onDay(7) + hour, {
        from: '"Anna K" <anna.k@booking.com>',
        messageId: "<booking-answer@booking.com>",
        replyHeaders: headers({ inReplyTo: later, references: later }),
      })
    );
    await lookNow(id, onDay(7) + 2 * hour);
    expect(errandLines()).toHaveLength(2);
  });

  it("a send that asks nothing, in a thread with no live watch, makes none (L3)", async () => {
    const id = await errandWatch();
    await setMonitorStatus(database, {
      scope,
      id,
      status: "stopped",
      now: world.now,
    });
    world.now = onDay(7);
    expect((await sendInThread([indigo], [], false)).outcome).toBe("none");
    expect(
      (await database.select({ id: monitors.id }).from(monitors)).length
    ).toBe(1);
  });

  it("the outage line names an errand's chaser at its time as the watch stands, and not one already settled (L5)", async () => {
    const promised = await errandWatch([{ address: indigo, role: "to" }]);
    // The desk's acknowledgement promises an answer by day 9: the chase is due then, not day 14.
    await mergeErrandWatchLook(database, {
      id: promised,
      look: {
        readings: {
          "ack-1": {
            at: sent + hour,
            from: "noreply@goindigo.in",
            who: "IndiGo",
            proof: "references",
            kind: "acknowledged",
            sure: true,
            automatic: true,
            promisedBy: onDay(9),
          },
        },
        now: sent + hour,
      },
      now: sent + hour,
    });
    const chaseAt = (await standingOf(promised)).chaseAt ?? 0;
    expect(chaseAt).toBeLessThan(onDay(14));
    const answered = await errandWatch([{ address: indigo, role: "to" }]);
    await mergeErrandWatchLook(database, {
      id: answered,
      look: {
        readings: {
          "answer-x": {
            at: sent + hour,
            from: "priya.s@goindigo.in",
            who: "Priya S",
            proof: "thread",
            kind: "answer",
            sure: true,
            automatic: false,
            toldAt: sent + hour,
          },
        },
        now: sent + hour,
      },
      now: sent + hour,
    });
    const due = await chasersDueBetween(database, {
      from: chaseAt - hour,
      to: chaseAt + hour,
    });
    expect(due.map(({ monitor, at }) => [monitor.id, at])).toEqual([
      [promised, chaseAt],
    ]);
    // Its own time, day 14, is no longer when it is due, and an answered desk is never chased.
    expect(
      await chasersDueBetween(database, {
        from: onDay(14) - hour,
        to: onDay(14) + hour,
      })
    ).toEqual([]);
  });
});

describe("the cold check of core-fix (core-last, AE153, AE155)", () => {
  it("a line left sending past its lease in another chat of theirs, the watch since moved here: said once, here, and counted (AE153)", async () => {
    const id = await errandWatch();
    land(mail("answer-1", sent + hour));
    world.fates.push("crash");
    await lookNow(id, sent + hour + minute).catch(() => undefined);
    expect((await lineRows()).map(({ status }) => status)).toEqual(["sending"]);
    // The watch moves to another chat of theirs ("move #2"): its lines go there now.
    const first = world.conversationId;
    world.conversationId = await ensureConversation(database, {
      channel: "telegram",
      providerConversationId: `thread-8100-moved-${randomUUID()}`,
      userId: world.userId,
      market: "au",
    });
    try {
      await database
        .update(monitors)
        .set({
          leaseToken: null,
          leaseUntil: null,
          conversationId: world.conversationId,
        })
        .where(eq(monitors.id, id));
      // Inside the lease, it is still in hand wherever it is.
      await lookNow(id, sent + hour + 2 * minute);
      expect(world.sent).toEqual([]);
      // Past the lease: taken back from the old chat, said here, once.
      await database
        .update(conversationMessages)
        .set({ createdAt: sql`now() - interval '10 minutes'` })
        .where(like(conversationMessages.idempotencyKey, "proactive:errand%"));
      await lookNow(id, sent + hour + 20 * minute);
      expect(errandLines()).toHaveLength(1);
      expect(
        world.metrics.filter(({ name }) => name === "errand.retold_uncertain")
      ).toHaveLength(1);
      expect((await standingOf(id)).owed).toEqual([]);
      const rows = await database
        .select({
          conversationId: conversationMessages.conversationId,
          status: conversationMessages.status,
        })
        .from(conversationMessages)
        .where(like(conversationMessages.idempotencyKey, "proactive:errand%"));
      expect(rows).toHaveLength(2);
      expect(rows).toEqual(
        expect.arrayContaining([
          { conversationId: first, status: "failed" },
          { conversationId: world.conversationId, status: "sent" },
        ])
      );
      await lookNow(id, sent + 2 * hour);
      expect(errandLines()).toHaveLength(1);
    } finally {
      world.conversationId = first;
    }
  });

  it("a log with one entry an older build wrote keeps every other reading, and a stop still drops their lines (AE155)", async () => {
    const id = await errandWatch();
    land(mail("answer-1", sent + hour));
    world.fates.push("failed");
    await lookNow(id, sent + hour + minute);
    expect((await lineRows()).map(({ status }) => status)).toEqual(["failed"]);
    // One reading as an earlier build wrote it, beside the good one.
    await database
      .update(monitors)
      .set({
        state: sql`jsonb_set(${monitors.state}, '{reply,errand,readings,old-1}', '{"at": "yesterday"}'::jsonb)`,
      })
      .where(eq(monitors.id, id));
    const readings = (await rowOf(id)).state.reply?.errand?.readings ?? {};
    expect(Object.keys(readings)).toHaveLength(1);
    expect(readings["old-1"]).toBeUndefined();
    expect((await standingOf(id)).owed).toHaveLength(1);
    await setMonitorStatus(database, {
      scope,
      id,
      status: "stopped",
      now: world.now,
    });
    expect((await lineRows()).map(({ status }) => status)).toEqual([
      "suppressed",
    ]);
  });
});
