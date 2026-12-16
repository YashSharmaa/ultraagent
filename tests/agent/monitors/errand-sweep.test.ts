/**
 * The airline errand case through the sweep, on a fake clock (ae-r1, the case and
 * its twin): the person asked IndiGo, with Booking.com in CC. Booking.com's auto-reply lands first
 * and is told once, as every placed reply is (ae-simplify, AE91); IndiGo's ticket system
 * acknowledges from `noreply@` in a new thread with "[#4821]" and "24-48 business hours", and that
 * is one line with the reference and the promise, a report their quiet hours and our cap both
 * hold; a promotion from the brand costs nothing; the human answer at hour 30 is one line with its
 * gist, which our daily cap never holds, and the watch goes on (AE90). With no answer, the chaser
 * fires at the promised time and the watch keeps looking. A decision layer that fails reads a
 * reply as an answer, so it is told, and nothing closes. Since the core was rebuilt (core-build,
 * AE120 to AE141) each told reply is its own line under a key of its own, and a look writes only
 * its log, merged here as the database merges it. The database and the one path that starts a
 * conversation are stand-ins at their boundaries.
 */
import { gistRests } from "@tests/helpers/gist-rests";
import { seedRegistry } from "@tests/helpers/prompts";
import { createHash } from "node:crypto";
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import type { ControlPlane } from "@core/control-plane/types";
import type { MailMessageSummary, MailReplyHeaders } from "@core/ports/mail";
import { monitorTargetSchema } from "@core/monitors/model";
import type { MonitorState } from "@core/monitors/model";
import { errandStanding } from "@core/monitors/errand";
import type { ErrandLook } from "@core/monitors/errand";
import type { Monitor } from "@db/services/monitors";
import type { db } from "@db";
import type { ReachRequest } from "@agent/lib/messaging/proactive";
import type * as Batch from "@agent/lib/mail-push/batch";
import type { PushedMailbox } from "@agent/lib/mail-push/batch";
import { mailSeenOf } from "@core/monitors/check";
import type { MailBatch } from "@core/monitors/batch";

type Handle = typeof db;

/** A metric's labels, as the trace takes them. */
type Labels = Readonly<Record<string, string | number | undefined>>;

/** The content screen a look hands its read to, which this stand-in never reads. */
interface ScreenStandIn {
  readonly screen?: undefined;
}

/** The mailbox reads an errand watch makes, as the stand-in connection hands them over. */
interface MailStandIn {
  readonly mail: object;
}

interface World {
  readonly rows: Monitor[];
  readonly sent: ReachRequest[];
  plane: ControlPlane;
  /** What the history read hands over on the next look, then nothing. */
  added: MailMessageSummary[];
  /** Whether the history read says its counter is too old to read from. */
  expired: boolean;
  /** Everything in the mailbox the search sees, oldest first. */
  inbox: MailMessageSummary[];
  /** The mailbox calls in the order made: `counter`, `search` or `history`. */
  readonly calls: string[];
  /** The kind the decision layer answers per message id; missing, it fails. */
  readonly kinds: Map<string, string>;
  readonly metrics: { readonly name: string; readonly labels: Labels }[];
  bodyReads: number;
  /** Whether a chain would take a hit of this watch as its own, as one did before AE95. */
  chainTakes: boolean;
  /** Each look a chain's watch step was shown, as `chainSeesErrandWatch` got it. */
  readonly chainSeen: { readonly answered: boolean; readonly text: string }[];
  /** Mailbox reads still to fail as Gmail's 5xx does, one a look. */
  failing: number;
  /** What the person's chat can do with a message we sent; none, the channel is not reached. */
  capabilities: object | undefined;
  /** The errand's case card as the chat holds it (er-r4, EC1). */
  readonly card: {
    text: string | undefined;
    sends: number;
    edits: number;
    readonly quiet: (boolean | undefined)[];
  };
  /** Their mailbox's push as a watch's poll asks after it (round 7, R7-3); none, not pushed. */
  pushed: PushedMailbox | undefined;
}

const world = vi.hoisted((): World => ({
  rows: [],
  sent: [],
  // SAFETY: replaced in beforeEach with the real file's plane, before any sweep reads it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- vi.hoisted runs before imports.
  plane: undefined as never,
  added: [],
  expired: false,
  inbox: [],
  calls: [],
  kinds: new Map(),
  metrics: [],
  bodyReads: 0,
  chainTakes: false,
  chainSeen: [],
  failing: 0,
  capabilities: undefined,
  card: { text: undefined, sends: 0, edits: 0, quiet: [] },
  pushed: undefined,
}));

/** A row's errand target, as the stand-in database reads it. */
const helpers = vi.hoisted(() => ({
  errandOf: (row: Monitor) =>
    row.target.kind === "reply" && row.target.errand !== undefined
      ? { ...row.target, errand: row.target.errand }
      : undefined,
}));

// The pause gate every background claim reads first (SAF42), at its own boundary: never paused
// here. It is read on real SQL, paused and unreadable, in tests/rights/pause.test.ts.
vi.mock("@agent/lib/rights/may-run", () => ({
  mayRunFor: () => Promise.resolve({ runs: true }),
  mayRunIn: () => Promise.resolve({ runs: true }),
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/monitors", async () => {
  const errandCore = await import("@core/monitors/errand");
  const { monitorStateSchema } = await import("@core/monitors/model");
  const { errandOf } = helpers;
  return {
    // A look's log merged onto the row as the database merges it: only while it is live.
    mergeErrandWatchLook: (
      _db: Handle,
      input: { readonly id: string; readonly look: ErrandLook }
    ) => {
      const row = world.rows.find((each) => each.id === input.id);
      const errand = row && errandOf(row);
      if (
        !row ||
        !errand ||
        (row.status !== "active" && row.status !== "paused")
      ) {
        return Promise.resolve(undefined);
      }
      const before = row.state.reply?.errand?.readings ?? {};
      row.state = monitorStateSchema.parse(
        errandCore.mergeErrandLook(row.state, input.look, errand)
      );
      const after = row.state.reply?.errand?.readings ?? {};
      // Only a line that went is a hit: what the card or a rider showed is not (EC2).
      row.hits += Object.entries(after).filter(
        ([key, reading]) =>
          reading.toldAt !== undefined &&
          before[key]?.toldAt === undefined &&
          input.look.told?.[key] !== undefined
      ).length;
      return Promise.resolve(row);
    },
    monitorById: (_db: Handle, id: string) =>
      Promise.resolve(world.rows.find((row) => row.id === id)),
    endErrandAtLimit: (
      _db: Handle,
      input: { readonly id: string; readonly now: number }
    ) => {
      const row = world.rows.find((each) => each.id === input.id);
      const errand = row && errandOf(row);
      if (
        !row ||
        !errand ||
        row.expiresAt.getTime() > input.now ||
        errandCore.errandStanding(errand, row.state).owed.length > 0
      ) {
        return Promise.resolve(undefined);
      }
      row.status = "expired";
      return Promise.resolve(row);
    },
    errandChaseKeyOf: (id: string, at: number) =>
      `errand-chase:${id}:${String(at)}`,
    // No watch here is parked on a lapsed sign-in (that is errand-core.test.ts, on real SQL).
    endParkedPastExpiry: () => Promise.resolve(0),
    claimDueMonitors: (_db: Handle, input: { readonly now: number }) => {
      const due = world.rows.filter(
        (row) =>
          row.status === "active" &&
          row.nextCheckAt.getTime() <= input.now &&
          row.leaseToken === null
      );
      const token = randomUUID();
      for (const row of due) row.leaseToken = token;
      return Promise.resolve(due.map((row) => ({ row, monitor: row, token })));
    },
    finishMonitorCheck: (
      _db: Handle,
      input: {
        readonly id: string;
        readonly token: string;
        readonly nextCheckAt: number;
        readonly state?: MonitorState;
        readonly hit?: boolean;
        readonly status?: Monitor["status"];
        readonly failures?: number;
      }
    ) => {
      const row = world.rows.find((each) => each.id === input.id);
      if (!row || row.leaseToken !== input.token) return Promise.resolve(false);
      row.leaseToken = null;
      row.nextCheckAt = new Date(input.nextCheckAt);
      if (input.state) row.state = input.state;
      if (input.failures !== undefined) row.failures = input.failures;
      if (input.hit) row.hits += 1;
      if (input.status && row.status === "active") row.status = input.status;
      return Promise.resolve(true);
    },
    // A push look's check, now, under the row's own lease (GPU8, R7-2).
    claimMonitorNow: (_db: Handle, input: { readonly id: string }) => {
      const row = world.rows.find((each) => each.id === input.id);
      if (row?.status !== "active" || row.leaseToken !== null) {
        return Promise.resolve(undefined);
      }
      const token = randomUUID();
      row.leaseToken = token;
      return Promise.resolve({ row, monitor: row, token });
    },
    monitorStatusOf: (_db: Handle, id: string) =>
      Promise.resolve(world.rows.find((row) => row.id === id)?.status),
    renewMonitorLeases: (_db: Handle, input: { readonly token: string }) =>
      Promise.resolve(
        new Set(
          world.rows
            .filter((row) => row.leaseToken === input.token)
            .map((row) => row.id)
        )
      ),
  };
});
// A chain's watch step, at its boundary: one that would take any hit, and what it is shown.
vi.mock("@agent/lib/errands/chain-events", async () => {
  const { errandToAnswered } = await import("@core/monitors/errand");
  return {
    chainTakesHit: () => Promise.resolve(world.chainTakes),
    chainSeesErrandWatch: (input: {
      readonly monitor: Monitor;
      readonly text: string;
    }) => {
      const target = input.monitor.target;
      world.chainSeen.push({
        answered:
          target.kind === "reply" &&
          target.errand !== undefined &&
          errandToAnswered(
            { ...target, errand: target.errand },
            input.monitor.state
          ),
        text: input.text,
      });
      return Promise.resolve();
    },
  };
});
vi.mock("@db/services/proactive", () => ({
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
// The chat's one living message for the errand's card (er-r4, EC1), as a channel that edits in
// place keeps it: sent the first time only when it may start, edited after, and never sent again.
vi.mock("@agent/lib/messaging/living", () => ({
  showLiving: async (input: {
    readonly mayStart: boolean;
    readonly target: { readonly quiet?: boolean };
    readonly render: (row: {
      readonly providerMessageId: string | null;
    }) => Promise<{ readonly text: string } | undefined>;
  }) => {
    const { card } = world;
    const render = await input.render({
      providerMessageId: card.text === undefined ? null : "card-1",
    });
    if (render === undefined) return "unchanged";
    if (card.text === undefined) {
      if (!input.mayStart) return "waiting";
      card.text = render.text;
      card.sends += 1;
      card.quiet.push(input.target.quiet);
      return "sent";
    }
    if (render.text === card.text) return "unchanged";
    card.text = render.text;
    card.edits += 1;
    return "edited";
  },
}));
vi.mock("@db/services/living", () => ({
  readLiving: () => Promise.resolve(undefined),
}));
// Whether their mailbox is pushed and read through, as its watch row says (round 7, R7-3).
vi.mock("@agent/lib/mail-push/batch", async (importOriginal) => ({
  ...(await importOriginal<typeof Batch>()),
  pushedMailboxOf: () => Promise.resolve(world.pushed),
}));
vi.mock("@db/services/request-windows", () => ({
  takeRequestSlot: () => Promise.resolve(true),
}));
vi.mock("@db/services/user-profile", () => ({
  readUserProfile: () => Promise.resolve({ firstName: "Dhruv" }),
}));
vi.mock("@agent/lib/work/briefs", () => ({
  styleNoteFor: () => Promise.resolve(undefined),
}));
vi.mock("@agent/lib/messaging/proactive", () => ({
  mayWorkFor: () => Promise.resolve({ action: "send" }),
  reachPerson: (request: ReachRequest) => {
    world.sent.push(request);
    return Promise.resolve({ outcome: "sent" });
  },
}));
// Keyed as the real one is: one value for one input, a different one for another.
vi.mock("@agent/lib/messaging/subject", () => ({
  subjectHash: (channel: string, id: string) =>
    createHash("sha256").update(`${channel}:${id}`).digest("hex").slice(0, 32),
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  traceMetric: (name: string, _value: number, labels: Labels) => {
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
vi.mock("@compose/production", () => ({
  productionComposition: {
    // The real registry on its deployed seeds: questions are worded as production words them.
    get prompts() {
      return seedRegistry;
    },
    source: { effective: () => Promise.resolve({ plane: world.plane }) },
    stackFor: () => ({
      contentScreen: {},
      channel: {
        capabilities: () =>
          world.capabilities === undefined
            ? Promise.reject(new Error("no channel here"))
            : Promise.resolve(world.capabilities),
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
          const kind = [...world.kinds.entries()].find(([marker]) =>
            text.includes(marker)
          )?.[1];
          return kind === undefined
            ? Promise.reject(new Error("decisions down"))
            : Promise.resolve({
                answers: [
                  { id: "errand_reply_kind", value: kind, probability: 0.93 },
                ],
                usage: {
                  inputTokens: 1,
                  cachedInputTokens: 0,
                  outputTokens: 1,
                },
              });
        },
        complete: () =>
          Promise.resolve({
            text: "Bags go through to Sydney; follow the transfer signs at Delhi.",
          }),
      },
    }),
  },
}));
vi.mock("@agent/lib/google-workspace/client", () => {
  const onAccount = <T>(input: {
    readonly execute: (
      stack: MailStandIn,
      access: { readonly accessToken: string },
      ctl: Record<string, never>
    ) => Promise<T>;
  }) =>
    input.execute(
      {
        mail: {
          messagesAddedSince: () => {
            world.calls.push("history");
            if (world.failing > 0) {
              world.failing -= 1;
              return Promise.reject(
                new Error("Gmail answered 503 Service Unavailable")
              );
            }
            if (world.expired) return Promise.resolve({ expired: true });
            const messages = world.added;
            world.added = [];
            return Promise.resolve({ messages, historyId: "1200" });
          },
          // As Gmail lists them: newest first, `maxResults` a page, `after:` in seconds. Asked
          // `oldestFirst`, the oldest it has not judged, and whether any were left.
          search: (query: {
            readonly text: string;
            readonly maxResults: number;
            readonly skipIds?: readonly string[];
            readonly oldestFirst?: boolean;
          }) => {
            world.calls.push("search");
            const after = Number(/after:(\d+)/u.exec(query.text)?.[1] ?? 0);
            const matching = world.inbox.filter(
              (each) => (each.receivedAt ?? 0) >= after * 1000
            );
            const skipped = new Set(query.skipIds ?? []);
            if (query.oldestFirst === true) {
              const unread = matching.filter(({ id }) => !skipped.has(id));
              return Promise.resolve(
                Object.assign(unread.slice(0, query.maxResults), {
                  more: unread.length > query.maxResults,
                })
              );
            }
            const page = matching.toReversed().slice(0, query.maxResults);
            return Promise.resolve(
              Object.assign(
                page.filter(({ id }) => !skipped.has(id)),
                { more: matching.length > query.maxResults }
              )
            );
          },
          mailboxCounter: () => {
            world.calls.push("counter");
            return Promise.resolve("1200");
          },
          readThread: (request: { readonly threadId: string }) => {
            world.bodyReads += 1;
            return Promise.resolve({
              id: request.threadId,
              messages: [
                {
                  id: "answer-1",
                  threadId: request.threadId,
                  body: "Hello, bags checked through to Sydney are not collected at Delhi.",
                },
                {
                  id: "booking-answer",
                  threadId: request.threadId,
                  body: "Hello, your stay at the hotel is unchanged.",
                },
                {
                  id: "declined-1",
                  threadId: request.threadId,
                  body: "Hello, we can't help with this at the airport desk.",
                },
              ],
            });
          },
        },
      },
      { accessToken: "t" },
      {}
    );
  return {
    onGoogleAccount: onAccount,
    onConnectedAccount: onAccount,
    // A read these stand-ins fail is never a lapsed sign-in (that is errand-core.test.ts).
    lapsedProviderOf: () => undefined,
  };
});

const { checkMonitors, checkMonitorNow } =
  await import("@agent/lib/monitors/sweep");

const minute = 60_000;
const hour = 60 * minute;
// Tuesday 24 November 2026, 01:00 UTC: 12:00 in Sydney.
const sent = Date.parse("2026-11-24T01:00:00Z");
const ours = "<CAErrand-airline-01@mail.gmail.com>";

function errandWatch(): Monitor {
  const target = monitorTargetSchema.parse({
    kind: "reply",
    from: "customer.relations@goindigo.in",
    threadId: "thread-ours",
    mailbox: "google",
    chase: {
      at: sent + 3 * 24 * hour,
      to: "customer.relations@goindigo.in",
      subject: "Connection at Delhi: self check-in and bags at immigration",
      inReplyTo: ours,
      sentAt: sent,
    },
    errand: {
      ours: [ours],
      parties: [
        { address: "customer.relations@goindigo.in", role: "to" },
        { address: "support@booking.com", role: "cc" },
      ],
      subject: "Connection at Delhi: self check-in and bags at immigration",
      sentAt: sent,
    },
  });
  const row: Monitor = {
    id: randomUUID(),
    workspaceId: "w1",
    createdByUserId: "better-auth:user-1",
    market: "au",
    conversationChannel: "telegram",
    conversationId: "conversation-1",
    kind: "reply",
    label: "Replies: Connection at Delhi",
    target,
    state: {
      reply: {
        since: sent,
        seen: [],
        errand: { historyId: "1000" },
      },
    },
    host: null,
    everyMinutes: 15,
    fasterAgreed: true,
    atNight: false,
    afterHit: "keep",
    offer: "none",
    status: "active",
    nextCheckAt: new Date(sent),
    lastCheckedAt: null,
    lastHitAt: null,
    hits: 0,
    failures: 0,
    expiresAt: new Date(sent + 30 * 24 * hour),
    leaseToken: null,
    leaseUntil: null,
    createdAt: new Date(sent),
    updatedAt: new Date(sent),
  };
  world.rows.push(row);
  return row;
}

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

function arrived(
  input: Partial<MailMessageSummary> & {
    readonly id: string;
    readonly at: number;
  }
): MailMessageSummary {
  return {
    threadId: `thread-${input.id}`,
    from: undefined,
    to: "me@example.com",
    subject: undefined,
    date: new Date(input.at).toUTCString(),
    messageId: `<${input.id}@x.example>`,
    snippet: "",
    labels: ["INBOX"],
    receivedAt: input.at,
    ...input,
  };
}

const bookingAck = arrived({
  id: "booking-ack",
  at: sent + minute,
  from: '"Booking.com" <no-reply@booking.com>',
  subject: "Re: Connection at Delhi: self check-in and bags at immigration",
  snippet:
    "BOOKINGACK Thanks for contacting us. We'll reply as soon as we can.",
  replyHeaders: headers({ autoSubmitted: "auto-replied", references: ours }),
});
const indigoAck = arrived({
  id: "indigo-ack",
  at: sent + 20 * minute,
  from: '"IndiGo" <noreply@goindigo.in>',
  subject: "[#4821] We have received your request",
  snippet:
    "INDIGOACK Thank you for writing to IndiGo. Our team will get back to you within 24-48 business hours.",
  replyHeaders: headers({
    autoSubmitted: "auto-replied",
    inReplyTo: ours,
    references: ours,
  }),
});
const promotion = arrived({
  id: "promo",
  at: sent + 2 * hour,
  from: '"IndiGo Offers" <offers@goindigo.in>',
  subject: "Fly to Bali this weekend",
  snippet: "PROMO Fares from 4,999.",
  replyHeaders: headers({
    precedence: "bulk",
    authenticationResults: "mx.google.com; dmarc=pass header.from=goindigo.in",
  }),
});
const answer = arrived({
  id: "answer-1",
  threadId: "thread-ack",
  at: sent + 30 * hour,
  from: '"Priya S" <priya.s@goindigo.in>',
  subject: "Re: [#4821] Connection at Delhi",
  snippet: "ANSWER Hello, bags checked through are not collected at Delhi.",
  replyHeaders: headers({ inReplyTo: ours, references: ours }),
});

/** How the watch stands, worked out from its sends and its log. */
function standingOf(row: Monitor) {
  if (row.target.kind !== "reply" || row.target.errand === undefined) {
    throw new Error("Not an errand watch.");
  }
  return errandStanding(
    { ...row.target, errand: row.target.errand },
    row.state
  );
}

async function lookAt(row: Monitor, now: number) {
  row.nextCheckAt = new Date(now);
  await checkMonitors(now);
}

beforeEach(() => {
  world.rows.length = 0;
  world.sent.length = 0;
  world.plane = controlPlane;
  world.added = [];
  world.expired = false;
  world.inbox = [];
  world.calls.length = 0;
  world.kinds.clear();
  world.metrics.length = 0;
  world.bodyReads = 0;
  world.chainTakes = false;
  world.chainSeen.length = 0;
  world.failing = 0;
  world.capabilities = undefined;
  world.card.text = undefined;
  world.card.sends = 0;
  world.card.edits = 0;
  world.card.quiet.length = 0;
  world.pushed = undefined;
  world.kinds.set("BOOKINGACK", "acknowledged");
  world.kinds.set("INDIGOACK", "acknowledged");
  world.kinds.set("PROMO", "answer");
  world.kinds.set("ANSWER", "answer");
  world.kinds.set("DECLINED", "declined");
});

describe("an errand watch through the sweep", () => {
  // Was "tells each desk's automatic acknowledgement once": round 4's notify gate (er-r4, EC2)
  // keeps Booking.com's CC auto-reply off the chat as a message of its own. On a chat with no case
  // card it rides IndiGo's acknowledgement line as one more line; the answer no longer ends the
  // watch (AE90). A second proven auto-reply from either desk is still silent.
  it("tells IndiGo's acknowledgement with Booking.com's riding it, then IndiGo's answer, and goes on", async () => {
    const row = errandWatch();
    world.added = [bookingAck];
    await lookAt(row, sent + 2 * minute);
    expect(world.sent).toHaveLength(0);
    world.added = [indigoAck];
    await lookAt(row, sent + 21 * minute);
    expect(world.sent).toHaveLength(1);
    const ack = world.sent[0];
    expect(ack?.text).toContain("IndiGo got it (ref 4821).");
    expect(ack?.text).toContain("your time");
    // The CC desk's reply rides it, with no time and no follow-up of its own.
    expect(ack?.text).toContain("Also: Booking.com got it.");
    expect(ack?.kind).toBe("report");
    expect(ack?.askedForThisTime).toBe(false);
    expect(ack?.answerTheyAwait).toBeUndefined();
    world.added = [
      { ...bookingAck, id: "booking-ack-2", receivedAt: sent + hour },
      { ...indigoAck, id: "indigo-ack-2", receivedAt: sent + hour },
    ];
    await lookAt(row, sent + hour + minute);
    expect(world.sent).toHaveLength(1);
    world.added = [promotion];
    await lookAt(row, sent + 2 * hour + minute);
    expect(world.sent).toHaveLength(1);
    expect(row.status).toBe("active");
    world.added = [answer];
    await lookAt(row, sent + 30 * hour + minute);
    expect(world.sent).toHaveLength(2);
    // Booking.com's reply rode once, and never again.
    expect(world.sent[1]?.text).not.toContain("Booking.com");
    const told = world.sent[1];
    expect(told?.text).toContain(
      'answered: "Bags go through to Sydney; follow the transfer signs at Delhi."'
    );
    expect(told?.answerTheyAwait).toBe(true);
    expect(row.status).toBe("active");
    expect(world.bodyReads).toBe(1);
    // The two repeats and Booking.com's first, none a message of its own.
    const silent = world.metrics.filter(({ name }) => name === "errand.silent");
    expect(silent).toHaveLength(3);
    expect(
      world.metrics.some(({ name }) => name === "monitor.reply_latency_ms")
    ).toBe(true);
  });

  it("fires the chaser at the promised time and keeps looking", async () => {
    const row = errandWatch();
    world.added = [indigoAck];
    await lookAt(row, sent + 21 * minute);
    const at = standingOf(row).chaseAt ?? 0;
    expect(at).toBeGreaterThan(sent + 2 * 24 * hour);
    // Looks are brought to the chase time, never past it.
    expect(row.nextCheckAt.getTime()).toBeLessThanOrEqual(at);
    await lookAt(row, at - minute);
    expect(world.sent).toHaveLength(1);
    await lookAt(row, at);
    expect(world.sent).toHaveLength(2);
    expect(world.sent[1]?.key).toBe(`errand-chase:${row.id}:${String(at)}`);
    expect(world.sent[1]?.askedForThisTime).toBe(true);
    expect(row.status).toBe("active");
    world.added = [answer];
    await lookAt(row, at + hour);
    expect(world.sent).toHaveLength(3);
    // An answer never ends the watch (ae-simplify, AE90).
    expect(row.status).toBe("active");
  });

  // Was "in its one message" (AE80): each told reply is its own line now, under its own key, so
  // neither's fate hangs on the other's (core-build, AE125).
  it("tells IndiGo's and Booking.com's answers landing in one look, each its own line, in arrival order (AE80, AE125)", async () => {
    const row = errandWatch();
    const bookingAnswer = arrived({
      id: "booking-answer",
      at: sent + 30 * hour + 2 * minute,
      from: '"Anna K" <anna.k@booking.com>',
      subject: "Re: Connection at Delhi: self check-in and bags at immigration",
      snippet: "ANSWER Your stay is unchanged.",
      replyHeaders: headers({ inReplyTo: ours, references: ours }),
    });
    world.added = [bookingAnswer, answer];
    await lookAt(row, sent + 30 * hour + 5 * minute);
    expect(world.sent).toHaveLength(2);
    expect(world.sent[0]?.text).toContain(
      'Priya S answered: "Bags go through to Sydney;'
    );
    expect(world.sent[1]?.text).toContain(
      'Anna K answered: "Bags go through to Sydney;'
    );
    expect(world.sent[0]?.key).not.toBe(world.sent[1]?.key);
    // Each answer's gist read once; none counted silent; the watch goes on (AE90).
    expect(world.bodyReads).toBe(2);
    expect(
      world.metrics.filter(({ name }) => name === "errand.silent")
    ).toHaveLength(0);
    expect(row.status).toBe("active");
  });

  it("tells a reply the decision layer could not read, as an answer", async () => {
    const row = errandWatch();
    world.kinds.clear();
    world.added = [indigoAck];
    await lookAt(row, sent + 21 * minute);
    expect(world.sent).toHaveLength(1);
    expect(world.sent[0]?.answerTheyAwait).toBe(true);
    expect(row.status).toBe("active");
  });
});

describe("a watch decoupled from chains and from failed reads (ae-decouple, AE95 and AE96)", () => {
  it("tells the answer itself where its mail was a chain's, the chain's watch step only seeing it", async () => {
    // A chain that would take any hit as its own, as the step did before AE95: the answer went to
    // the chain, and nobody told them.
    world.chainTakes = true;
    const row = errandWatch();
    world.added = [indigoAck];
    await lookAt(row, sent + 21 * minute);
    world.added = [answer];
    await lookAt(row, sent + 30 * hour + minute);
    expect(world.sent).toHaveLength(2);
    expect(world.sent[1]?.text).toContain(
      'answered: "Bags go through to Sydney; follow the transfer signs at Delhi."'
    );
    expect(world.sent[1]?.answerTheyAwait).toBe(true);
    // The step is shown the watch once an answer's line went, and it moves on by the watch's log.
    expect(world.chainSeen.map(({ answered }) => answered)).toEqual([true]);
    expect(world.chainSeen[0]?.text).toContain("Bags go through to Sydney");
    expect(row.status).toBe("active");
  });

  // Was "parked" as a state on the row (AE96): a failed read is a fact on the log now, never a
  // status or a park (core-build, AE124).
  it("leaves the watch active on six Gmail 5xx in a row, never failed, and tells the answer once a read gets through", async () => {
    const row = errandWatch();
    world.failing = 8;
    let at = sent + minute;
    /* oxlint-disable eslint/no-await-in-loop -- One look after another, as the backoff sets them. */
    for (let look = 1; look <= 8; look += 1) {
      await lookAt(row, at);
      expect(row.status).toBe("active");
      expect(row.failures).toBe(0);
      expect(row.state.parked).toBeUndefined();
      expect(row.state.reply?.errand?.read?.reason).toBe("read");
      expect(row.state.reply?.errand?.read?.failedSince).toBe(sent + minute);
      // Where it reads from is kept, so nothing that lands meanwhile is skipped.
      expect(row.state.reply?.since).toBe(sent);
      expect(row.state.reply?.errand?.historyId).toBe("1000");
      expect(row.nextCheckAt.getTime()).toBeGreaterThan(at);
      at = row.nextCheckAt.getTime();
    }
    /* oxlint-enable eslint/no-await-in-loop */
    // No "can't read" line, and no line at all, after six and more.
    expect(world.sent).toEqual([]);
    expect(
      world.metrics.filter(
        ({ name, labels }) =>
          name === "monitor.parked_connection" &&
          labels.outcome === "read_failed"
      )
    ).toHaveLength(8);
    world.added = [answer];
    await lookAt(row, at);
    expect(world.sent).toHaveLength(1);
    expect(world.sent[0]?.text).toContain("answered:");
    expect(row.state.reply?.errand?.read?.reason).toBeUndefined();
    expect(row.status).toBe("active");
  });
});

describe("a watch never closes on a reading (ae-simplify, AE90 to AE93)", () => {
  it("tells both desks' auto-replies read as answers in a decisions outage, never closes, and tells IndiGo's answer after", async () => {
    const row = errandWatch();
    world.kinds.clear();
    world.added = [bookingAck, indigoAck];
    await lookAt(row, sent + 21 * minute);
    expect(world.sent).toHaveLength(2);
    expect(world.sent[0]?.text).toContain("Booking.com");
    expect(world.sent[1]?.text).toContain("IndiGo");
    // Told, and neither counted as an answer: the question was not sure (AE132).
    expect(standingOf(row).toAnswered).toBe(false);
    expect(row.status).toBe("active");
    world.kinds.set("ANSWER", "answer");
    world.added = [answer];
    await lookAt(row, sent + 30 * hour + minute);
    expect(world.sent).toHaveLength(3);
    expect(world.sent[2]?.text).toContain(
      'answered: "Bags go through to Sydney; follow the transfer signs at Delhi."'
    );
    expect(row.status).toBe("active");
  });

  it("tells IndiGo's refusal and then its answer", async () => {
    const row = errandWatch();
    world.added = [
      arrived({
        id: "declined-1",
        threadId: "thread-ours",
        at: sent + 3 * hour,
        from: '"Priya S" <priya.s@goindigo.in>',
        subject:
          "Re: Connection at Delhi: self check-in and bags at immigration",
        snippet: "DECLINED We can't help with this at the airport desk.",
      }),
    ];
    await lookAt(row, sent + 3 * hour + minute);
    expect(world.sent).toHaveLength(1);
    expect(world.sent[0]?.text).toContain(
      "Priya S replied that they can't help"
    );
    world.added = [answer];
    await lookAt(row, sent + 30 * hour + minute);
    expect(world.sent).toHaveLength(2);
    expect(world.sent[1]?.text).toContain('Priya S answered: "Bags go through');
    expect(row.status).toBe("active");
  });

  it("tells IndiGo's correction after its answer", async () => {
    const row = errandWatch();
    world.added = [answer];
    await lookAt(row, sent + 30 * hour + minute);
    expect(world.sent).toHaveLength(1);
    world.added = [
      arrived({
        id: "correction-1",
        threadId: "thread-ack",
        at: sent + 32 * hour,
        from: '"Priya S" <priya.s@goindigo.in>',
        subject: "Re: [#4821] Connection at Delhi",
        snippet:
          "ANSWER Correction: at Delhi you do collect your bags and check them in again.",
        replyHeaders: headers({ inReplyTo: ours, references: ours }),
      }),
    ];
    await lookAt(row, sent + 32 * hour + minute);
    expect(world.sent).toHaveLength(2);
    expect(world.sent[1]?.key).not.toBe(world.sent[0]?.key);
    expect(row.status).toBe("active");
  });

  it("places IndiGo's 'web check-in open ... ref XK4821' nowhere, after its ticket gave 4821", async () => {
    const row = errandWatch();
    world.added = [indigoAck];
    await lookAt(row, sent + 21 * minute);
    expect(world.sent).toHaveLength(1);
    expect(standingOf(row).parties[0]?.ref).toBe("4821");
    world.added = [
      arrived({
        id: "web-check-in",
        at: sent + 20 * hour,
        from: '"IndiGo" <noreply@goindigo.in>',
        subject: "Web check-in is open for 6E 1043, ref XK4821",
        snippet:
          "ANSWER Web check-in is now open for your flight to Sydney. Booking ref XK4821.",
        replyHeaders: headers({
          authenticationResults:
            "mx.google.com; dkim=pass header.i=@goindigo.in; dmarc=pass (p=REJECT) header.from=goindigo.in",
        }),
      }),
    ];
    await lookAt(row, sent + 20 * hour + minute);
    expect(world.sent).toHaveLength(1);
    expect(
      world.metrics.filter(
        ({ name, labels }) =>
          name === "monitor.reply_kind" && labels.kind === "answer"
      )
    ).toHaveLength(0);
  });
});

describe("a delivery notice that proves no failure of a party's (ae-fix, AE85)", () => {
  const gmailStamp =
    "mx.google.com; dkim=pass header.i=@googlemail.com; dmarc=pass (p=QUARANTINE) header.from=googlemail.com";
  const daemon = '"Mail Delivery Subsystem" <mailer-daemon@googlemail.com>';

  it.each([
    [
      "(a) a mistyped address later in the thread",
      daemon,
      "Delivery Status Notification (Failure)",
      "Address not found. Your message wasn't delivered to typo@gmial.com.",
      "typo@gmial.com",
      true,
    ],
    [
      "(b) a delay, while Gmail is still retrying",
      daemon,
      "Delivery Status Notification (Delay)",
      "There was a temporary problem delivering your message to customer.relations@goindigo.in. Gmail will retry for 47 more hours.",
      undefined,
      true,
    ],
    [
      "(c) anyone named 'Mail Delivery System'",
      '"Mail Delivery System" <jo@acmetravel.example>',
      "Undeliverable: Connection at Delhi",
      "Delivery has failed to these recipients or groups.",
      undefined,
      false,
    ],
  ])(
    "%s ends nothing, closes no desk, and IndiGo's later answer is told",
    async (_case, from, subject, snippet, failed, silent) => {
      const row = errandWatch();
      world.added = [
        arrived({
          id: "notice-1",
          threadId: "thread-ours",
          at: sent + 5 * minute,
          from,
          subject,
          snippet,
          replyHeaders: headers({
            autoSubmitted: "auto-replied",
            failedRecipients: failed,
            authenticationResults: from.includes("acmetravel")
              ? "mx.google.com; dmarc=pass header.from=acmetravel.example"
              : gmailStamp,
          }),
        }),
      ];
      await lookAt(row, sent + 6 * minute);
      expect(row.status).toBe("active");
      // A delivery system's notice is set aside; a person on the thread under that name is
      // someone else, told at most as that, and settles nobody.
      const before = silent ? 0 : 1;
      expect(
        world.sent.map(({ text }) =>
          text.includes("also replied on the thread")
        )
      ).toEqual(silent ? [] : [true]);
      expect(
        standingOf(row).parties.every(
          ({ answeredAt }) => answeredAt === undefined
        )
      ).toBe(true);
      world.added = [answer];
      await lookAt(row, sent + 30 * hour + minute);
      expect(world.sent).toHaveLength(before + 1);
      expect(world.sent[before]?.text).toContain(
        'answered: "Bags go through to Sydney; follow the transfer signs at Delhi."'
      );
      // An answer never ends the watch (ae-simplify, AE90).
      expect(row.status).toBe("active");
    }
  );
});

describe("the search a watch falls back to reads every message (ae-fix, AE86)", () => {
  /** Forty new messages a minute apart from the send: IndiGo's acknowledgement fifth, its answer 33rd. */
  function inboxOfForty() {
    return Array.from({ length: 40 }, (_, index) => {
      const at = sent + (index + 1) * minute;
      if (index === 4)
        return {
          ...indigoAck,
          receivedAt: at,
          date: new Date(at).toUTCString(),
        };
      if (index === 32)
        return { ...answer, receivedAt: at, date: new Date(at).toUTCString() };
      return arrived({
        id: `news-${String(index + 1)}`,
        at,
        from: '"Newsletter" <news@unrelated.example>',
        subject: "This week's reading",
        snippet: "NEWS Five stories we liked.",
      });
    });
  }

  it("with the counter gone, reads 40 new messages oldest first over two looks, and tells both", async () => {
    const row = errandWatch();
    world.expired = true;
    world.inbox = inboxOfForty();
    await lookAt(row, sent + 41 * minute);
    // The counter is read before the search, so nothing between the two is skipped.
    expect(world.calls.slice(0, 3)).toEqual(["history", "counter", "search"]);
    expect(world.sent).toHaveLength(1);
    expect(world.sent[0]?.text).toContain("IndiGo got it (ref 4821).");
    expect(row.status).toBe("active");
    await lookAt(row, sent + 56 * minute);
    expect(world.sent).toHaveLength(2);
    expect(world.sent[1]?.text).toContain(
      'answered: "Bags go through to Sydney; follow the transfer signs at Delhi."'
    );
    expect(row.status).toBe("active");
  });

  it("goes on from the counter read before the search once the window is read through", async () => {
    const row = errandWatch();
    world.expired = true;
    world.inbox = inboxOfForty().slice(0, 10);
    // Past the 2 minutes in which mail that places on nobody is not final (AE135).
    await lookAt(row, sent + 13 * minute);
    expect(world.sent).toHaveLength(1);
    expect(row.state.reply?.errand?.historyId).toBe("1200");
  });

  it("keeps no new counter from a window it has not read through, and reads on from where it stopped", async () => {
    const row = errandWatch();
    world.expired = true;
    world.inbox = inboxOfForty();
    await lookAt(row, sent + 41 * minute);
    expect(row.state.reply?.errand?.historyId).toBe("1000");
    // Read through the 25th message: the next look's search starts there, less its slack.
    expect(row.state.reply?.since).toBe(sent + 25 * minute);
  });
});

/**
 * Round 4, one case and every party (er-r4, EC1 to EC4; plan section 3 round 4 and script 1, critic
 * highs 2 and 3): on the replay, the messages that notify after the send are IndiGo's first
 * acknowledgement and its answer, with a chase only where its promise lapses; Booking.com's CC
 * auto-replies and IndiGo's promotion cost none. Where the chat edits a message in place with no
 * limit (Telegram) every party's state is on one case card, sent quietly beside the first message
 * that notifies and changed in place after; where it cannot keep one (iMessage through Linq: 15
 * minutes and 5 edits), there is no card, and the quiet replies ride the next line.
 */
describe("one case card, every party (er-r4, EC1 to EC4)", () => {
  const telegram = { edit: { support: "native", minGapMs: 3000 } };
  const imessage = {
    edit: { support: "native", windowMs: 15 * 60_000, maxEdits: 5 },
  };

  /** The airline errand case replayed, Booking.com's auto-reply first as it lands in life (critic high 3). */
  async function replay(row: Monitor) {
    world.added = [bookingAck];
    await lookAt(row, sent + 2 * minute);
    world.added = [indigoAck];
    await lookAt(row, sent + 21 * minute);
    world.added = [
      { ...bookingAck, id: "booking-ack-2", receivedAt: sent + hour },
      { ...indigoAck, id: "indigo-ack-2", receivedAt: sent + hour },
    ];
    await lookAt(row, sent + hour + minute);
    world.added = [promotion];
    await lookAt(row, sent + 2 * hour + minute);
    world.added = [answer];
    await lookAt(row, sent + 30 * hour + minute);
  }

  it("on Telegram: two messages that notify after the send, the CC desk's replies none, every party on one card", async () => {
    world.capabilities = telegram;
    const row = errandWatch();
    world.added = [bookingAck];
    await lookAt(row, sent + 2 * minute);
    // A CC desk's auto-reply alone: no message, and no card goes up without news.
    expect(world.sent).toHaveLength(0);
    expect(world.card.sends).toBe(0);
    world.added = [indigoAck];
    await lookAt(row, sent + 21 * minute);
    expect(world.sent).toHaveLength(1);
    expect(world.sent[0]?.text).toContain("IndiGo got it (ref 4821).");
    // The card shows Booking.com, so nothing rides the line.
    expect(world.sent[0]?.text).not.toContain("Booking.com");
    expect(world.card.sends).toBe(1);
    expect(world.card.quiet).toEqual([true]);
    expect(world.card.text).toContain(
      "IndiGo (to): got it (ref 4821), answer due"
    );
    expect(world.card.text).toContain("Booking.com (cc): got it");
    world.added = [
      { ...bookingAck, id: "booking-ack-2", receivedAt: sent + hour },
      { ...indigoAck, id: "indigo-ack-2", receivedAt: sent + hour },
    ];
    await lookAt(row, sent + hour + minute);
    world.added = [promotion];
    await lookAt(row, sent + 2 * hour + minute);
    expect(world.sent).toHaveLength(1);
    world.added = [answer];
    await lookAt(row, sent + 30 * hour + minute);
    expect(world.sent).toHaveLength(2);
    expect(world.sent[1]?.answerTheyAwait).toBe(true);
    expect(world.card.sends).toBe(1);
    expect(world.card.text).toContain(
      '✓ IndiGo (to): answered: "Bags go through to Sydney; follow the transfer signs at Delhi."'
    );
    expect(world.card.text).toContain("Booking.com (cc): got it");
    // Past the promise, IndiGo has answered: no chase.
    await lookAt(row, sent + 6 * 24 * hour);
    expect(world.sent).toHaveLength(2);
    // Every reply shown once: the lines and the card; nothing owed or unshown.
    const standing = standingOf(row);
    expect(standing.owed).toEqual([]);
    expect(standing.unshown).toEqual([]);
    expect(world.sent.some(({ text }) => /promo|Bali/iu.test(text))).toBe(
      false
    );
  });

  it("on iMessage: no card, the same two messages, and Booking.com's reply rides IndiGo's line once", async () => {
    world.capabilities = imessage;
    const row = errandWatch();
    await replay(row);
    expect(world.card.sends).toBe(0);
    expect(world.sent).toHaveLength(2);
    expect(world.sent[0]?.text).toContain("IndiGo got it (ref 4821).");
    expect(world.sent[0]?.text).toContain("Also: Booking.com got it.");
    expect(world.sent[1]?.text).toContain('answered: "Bags go through');
    expect(world.sent[1]?.text).not.toContain("Also:");
    expect(standingOf(row).unshown).toEqual([]);
  });

  it("with IndiGo first, still two messages: Booking.com's later auto-reply waits for the answer's line", async () => {
    world.capabilities = imessage;
    const row = errandWatch();
    world.added = [indigoAck];
    await lookAt(row, sent + 21 * minute);
    world.added = [{ ...bookingAck, receivedAt: sent + 25 * minute }];
    await lookAt(row, sent + 26 * minute);
    expect(world.sent).toHaveLength(1);
    world.added = [answer];
    await lookAt(row, sent + 30 * hour + minute);
    expect(world.sent).toHaveLength(2);
    expect(world.sent[1]?.text).toContain("Also: Booking.com got it.");
  });

  it("when the promise lapses: the chase is the one more message, Booking.com's reply riding it", async () => {
    world.capabilities = imessage;
    const row = errandWatch();
    world.added = [indigoAck];
    await lookAt(row, sent + 21 * minute);
    world.added = [{ ...bookingAck, receivedAt: sent + 25 * minute }];
    await lookAt(row, sent + 26 * minute);
    const at = standingOf(row).chaseAt ?? 0;
    await lookAt(row, at);
    expect(world.sent).toHaveLength(2);
    expect(world.sent[1]?.key).toBe(`errand-chase:${row.id}:${String(at)}`);
    expect(world.sent[1]?.text).toContain("Also: Booking.com got it.");
    expect(standingOf(row).unshown).toEqual([]);
  });

  it("never notifies for a CC desk's acknowledgement, on either channel (critic high 3)", async () => {
    /* oxlint-disable eslint/no-await-in-loop -- One channel after the other, on one fake clock. */
    for (const capabilities of [telegram, imessage]) {
      world.sent.length = 0;
      world.capabilities = capabilities;
      const row = errandWatch();
      world.added = [bookingAck];
      await lookAt(row, sent + 2 * minute);
      world.added = [
        { ...bookingAck, id: "booking-ack-2", receivedAt: sent + hour },
      ];
      await lookAt(row, sent + hour + minute);
      expect(world.sent).toEqual([]);
    }
    /* oxlint-enable eslint/no-await-in-loop */
  });

  it("COLD2: a quiet reply past the card's four notes is never marked shown, and rides the next line (er-fix, I2)", async () => {
    world.capabilities = telegram;
    world.kinds.set("OTHERACK", "acknowledged");
    const row = errandWatch();
    world.added = [indigoAck];
    await lookAt(row, sent + 21 * minute);
    expect(world.card.sends).toBe(1);
    // Five people at the airport each acknowledge on the thread: someone else's, all quiet.
    const names = ["Ravi M", "Meera J", "Arjun P", "Sana K", "Tara V"];
    world.added = names.map((name, index) =>
      arrived({
        id: `other-${String(index)}`,
        at: sent + hour + index * minute,
        from: `"${name}" <${name.split(" ")[0]?.toLowerCase() ?? "x"}@delhiairport.example>`,
        subject: "Re: Connection at Delhi",
        snippet: "OTHERACK Noted, thank you.",
        replyHeaders: headers({ inReplyTo: ours, references: ours }),
      })
    );
    await lookAt(row, sent + hour + 10 * minute);
    expect(world.sent).toHaveLength(1);
    // The card has room for four notes: the fifth is not on it, and is not marked shown.
    for (const name of names.slice(0, 4)) {
      expect(world.card.text).toContain(`${name} also replied on the thread.`);
    }
    expect(world.card.text).not.toContain("Tara V");
    expect(standingOf(row).unshown.map(({ reading }) => reading.who)).toEqual([
      "Tara V",
    ]);
    // IndiGo's answer is the next line: the fifth rides it, once, and nothing is left unshown.
    world.added = [answer];
    await lookAt(row, sent + 30 * hour + minute);
    expect(world.sent).toHaveLength(2);
    expect(world.sent[1]?.text).toContain("Also: Tara V got it.");
    expect(world.sent[1]?.text).not.toContain("Ravi M");
    expect(standingOf(row).unshown).toEqual([]);
  });

  it("EI3: a rider marks shown only the readings it names; its '2 more' stay owed and ride the next line (er-ship)", async () => {
    world.capabilities = imessage;
    world.kinds.set("OTHERACK", "acknowledged");
    const row = errandWatch();
    world.added = [indigoAck];
    await lookAt(row, sent + 21 * minute);
    expect(world.sent).toHaveLength(1);
    // Five people at the airport each acknowledge on the thread: quiet, and no card on iMessage.
    const names = ["Ravi M", "Meera J", "Arjun P", "Sana K", "Tara V"];
    world.added = names.map((name, index) =>
      arrived({
        id: `other-${String(index)}`,
        at: sent + hour + index * minute,
        from: `"${name}" <${name.split(" ")[0]?.toLowerCase() ?? "x"}@delhiairport.example>`,
        subject: "Re: Connection at Delhi",
        snippet: "OTHERACK Noted, thank you.",
        replyHeaders: headers({ inReplyTo: ours, references: ours }),
      })
    );
    await lookAt(row, sent + hour + 10 * minute);
    expect(world.sent).toHaveLength(1);
    // IndiGo's answer is the next line: its rider names three and counts two more.
    world.added = [answer];
    await lookAt(row, sent + 30 * hour + minute);
    expect(world.sent).toHaveLength(2);
    expect(world.sent[1]?.text).toContain(
      "Also: Ravi M got it; Meera J got it; Arjun P got it; 2 more."
    );
    // Only the three it named are shown; the two it counted are still owed a line.
    expect(standingOf(row).unshown.map(({ reading }) => reading.who)).toEqual([
      "Sana K",
      "Tara V",
    ]);
    // The watch's end line is the next line: the two ride it, and nothing is left unshown.
    await lookAt(row, row.expiresAt.getTime() + minute);
    const end = world.sent.at(-1)?.text ?? "";
    expect(end).toContain("Also: Sana K got it; Tara V got it.");
    expect(end).not.toContain("Ravi M");
  });

  describe("a mail claiming to be IndiGo from a gmail.com address (EC3, script 5)", () => {
    const spoof = (snippet: string) =>
      arrived({
        id: "spoof",
        at: sent + 3 * hour,
        from: '"IndiGo Refunds" <indigo.refunds.desk@gmail.com>',
        subject: "Refund pending for your booking",
        snippet,
        replyHeaders: headers({
          authenticationResults:
            "mx.google.com; dmarc=pass header.from=gmail.com",
        }),
      });

    it("asking for card details: one warning that relays none of it, never IndiGo's, and noted on the card", async () => {
      world.capabilities = telegram;
      world.kinds.set("SPOOFASK", "needs_you");
      const row = errandWatch();
      world.added = [indigoAck];
      await lookAt(row, sent + 21 * minute);
      world.added = [
        spoof(
          "SPOOFASK Reply with your card number and expiry to get the refund."
        ),
      ];
      await lookAt(row, sent + 3 * hour + 5 * minute);
      expect(world.sent).toHaveLength(2);
      const warning = world.sent[1]?.text ?? "";
      expect(warning).toContain(
        "A mail claiming to be IndiGo, from a gmail.com address, is asking you for something."
      );
      expect(warning).not.toMatch(/card number|expiry|refunds\.desk/iu);
      // No body read for it, nothing credited to IndiGo, the chase still due.
      expect(world.bodyReads).toBe(0);
      const standing = standingOf(row);
      expect(
        standing.parties.every(({ answeredAt }) => answeredAt === undefined)
      ).toBe(true);
      expect(standing.chaseAnswered).toBe(false);
      expect(world.card.text).toContain(
        "A mail claiming to be IndiGo, from a gmail.com address: not treated as theirs."
      );
      expect(world.card.text).toContain("IndiGo (to): got it (ref 4821)");
    });

    it("asking nothing: no message, only the card's note", async () => {
      world.capabilities = telegram;
      world.kinds.set("SPOOFSAYS", "answer");
      const row = errandWatch();
      world.added = [indigoAck];
      await lookAt(row, sent + 21 * minute);
      world.added = [spoof("SPOOFSAYS Your refund has been processed.")];
      await lookAt(row, sent + 3 * hour + 5 * minute);
      expect(world.sent).toHaveLength(1);
      expect(world.card.text).toContain("not treated as theirs");
    });

    it("is not read as a claim while it is under two minutes old", async () => {
      world.capabilities = telegram;
      world.kinds.set("SPOOFASK", "needs_you");
      const row = errandWatch();
      world.added = [spoof("SPOOFASK Reply with your card number.")];
      await lookAt(row, sent + 3 * hour + minute);
      expect(world.sent).toHaveLength(0);
      expect(Object.keys(row.state.reply?.errand?.readings ?? {})).toHaveLength(
        0
      );
    });
  });
});

describe("one history read feeds every errand watch (round 7, R7-2 and R7-3)", () => {
  /** Their mailbox pushed at this counter and read through an hour before `now`, its pushes coming. */
  function pushedAt(historyId: string, now: number): PushedMailbox {
    return {
      key: { userId: "user-1", provider: "google" },
      historyId,
      readAt: now - hour,
      expiresAt: now + 5 * 24 * hour,
      pushesCome: true,
      lookOwed: false,
      helpOwedAt: undefined,
    };
  }

  it("takes its mail from a push look's batch, only what came after its own counter, and reads nothing itself", async () => {
    const row = errandWatch();
    const batch: MailBatch = {
      from: "1000",
      through: "1300",
      mail: [
        // Added at its own counter: its own history read would never have read this one.
        mailSeenOf({ ...bookingAck, addedIn: "1000" }),
        mailSeenOf({ ...indigoAck, addedIn: "1100" }),
      ],
    };
    // What its own read would have found, were it to read: nothing must come from here.
    world.added = [promotion];
    await checkMonitorNow(row.id, sent + 21 * minute, "push", batch);
    expect(world.calls).toEqual([]);
    expect(world.sent).toHaveLength(1);
    expect(world.sent[0]?.text).toContain("IndiGo got it (ref 4821).");
    expect(world.sent[0]?.text).not.toContain("Booking.com");
    expect(row.state.reply?.errand?.historyId).toBe("1300");
    expect(
      world.metrics.some(
        ({ name, labels }) =>
          name === "mail.consumer_read" &&
          labels.kind === "errand" &&
          labels.outcome === "batch"
      )
    ).toBe(true);
  });

  it("reads on its own where it missed a look: the batch starts after its counter", async () => {
    const row = errandWatch();
    world.added = [indigoAck];
    await checkMonitorNow(row.id, sent + 21 * minute, "push", {
      from: "1100",
      through: "1300",
      mail: [mailSeenOf({ ...answer, addedIn: "1200" })],
    });
    expect(world.calls).toEqual(["history"]);
    expect(world.sent[0]?.text).toContain("IndiGo got it (ref 4821).");
  });

  it("reads nothing on a poll while its pushed mailbox has handed it everything up to the mailbox's counter", async () => {
    const row = errandWatch();
    const now = sent + 21 * minute;
    world.pushed = pushedAt("1000", now);
    world.added = [indigoAck];
    await lookAt(row, now);
    expect(world.calls).toEqual([]);
    expect(world.sent).toHaveLength(0);
    expect(row.state.reply?.errand?.historyId).toBe("1000");
    // Its mailbox's next push brings what landed: the poll costs the mailbox no call.
    expect(
      world.metrics.some(
        ({ name, labels }) =>
          name === "mail.consumer_read" && labels.outcome === "covered"
      )
    ).toBe(true);
  });

  it("reads on a poll where the mailbox's counter is past its own", async () => {
    const row = errandWatch();
    const now = sent + 21 * minute;
    world.pushed = pushedAt("1100", now);
    world.added = [indigoAck];
    await lookAt(row, now);
    expect(world.calls).toEqual(["history"]);
    expect(world.sent).toHaveLength(1);
  });

  // Round 7's cold check: while pushes are down an errand's reply waited for the safety read.
  it.each<[string, Partial<PushedMailbox>]>([
    ["its mailbox's pushes are not known to come", { pushesCome: false }],
    ["a ping waits on a look", { lookOwed: true }],
  ])(
    "reads on a poll, every 15 minutes as before, where %s",
    async (_name, change) => {
      const row = errandWatch();
      const now = sent + 21 * minute;
      world.pushed = { ...pushedAt("1000", now), ...change };
      world.added = [indigoAck];
      await lookAt(row, now);
      expect(world.calls).toEqual(["history"]);
      expect(world.sent).toHaveLength(1);
    }
  );

  it("reads nothing on a poll through looks that found no new mail, from the last hand-out (cold check)", async () => {
    const row = errandWatch();
    const now = sent + 21 * minute;
    world.pushed = { ...pushedAt("1100", now), handedThrough: "1000" };
    world.added = [indigoAck];
    await lookAt(row, now);
    expect(world.calls).toEqual([]);
    expect(row.state.reply?.errand?.historyId).toBe("1000");
  });

  it("reads fresh when its chase is due, however its mailbox is pushed", async () => {
    const row = errandWatch();
    world.added = [indigoAck];
    await lookAt(row, sent + 21 * minute);
    const at = standingOf(row).chaseAt ?? 0;
    world.calls.length = 0;
    // Pushed and read through, with the watch at the mailbox's counter: the chase still reads.
    world.pushed = pushedAt(row.state.reply?.errand?.historyId ?? "1200", at);
    await lookAt(row, at);
    expect(world.calls).toEqual(["history"]);
    expect(world.sent[1]?.key).toBe(`errand-chase:${row.id}:${String(at)}`);
  });
});
