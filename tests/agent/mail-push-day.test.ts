/**
 * The background mail calls of one active person's day, before and after round 7 (R7-7), counted
 * by the code's own counter. Every mail call passes the gate's call watch (`compose/watch.ts`),
 * which emits `mail.calls` with the requests the call put on the wire and the consumer it served;
 * here each call of the real Google mail adapter, over a fake Gmail, runs inside that same watch,
 * and the real hub collects the points. The day runs the real consumers on their own schedules on
 * real SQL (PGlite): the monitor sweep (two errand watches every 15 minutes, a chaser and a reply
 * watch hourly), help every 15 minutes (its bill finder and inbox filing), the hourly push sweep,
 * and, with push on, one ping per arriving mail and one per mail they read or archive. Their night
 * (23:00 to 07:00) holds every read, as quiet hours do. The day runs from noon to noon, so a bill
 * that lands due eight days on comes inside help's week at midnight, within it.
 *
 * The mailbox is a model, stated here: 40 mails over the day, one every 36 minutes; 10 of them
 * receipts, statements and newsletters whose words match help's bill search (Gmail matches the
 * body too, so a real mailbox matches at least as many), 2 a filing search matches (an e-ticket and
 * a delivery), 1 overdue bill, 1 phone bill due eight days after it lands, 1 reply from Lee, whom
 * the reply watch waits for, the rest from people; and 6 times they read or archive mail, each a
 * ping that adds nothing (round 7's cold check). Stood in for at their boundaries: the sealed
 * connection rows, whether anything may go to them now, the chat (what help said there is what it
 * remembers saying), and the model (it says only the phone bill is worth interrupting for, and
 * proposes nothing to file). So what is said is the same both days only where every consumer still
 * tells what it should. Every person, address and id is made up.
 */
import { randomUUID } from "node:crypto";
import { seedRegistry } from "@tests/helpers/prompts";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type * as Settings from "@config/settings";
import { vendorCalls } from "@config/settings";
import type * as Connectors from "@db/services/connectors";
import type * as Proactive from "@db/services/proactive";
import type * as ProactiveHelp from "@db/services/proactive-help";
import type { DecideRequest } from "@core/ports/llm";
import type { MailPort } from "@core/ports/mail";
import type { Ctl } from "@core/ports/common";
import type { MetricPoint } from "@core/ports/telemetry";
import { monitorTargetSchema } from "@core/monitors/model";
import type { MonitorState } from "@core/monitors/model";
import type { z } from "zod";
import { user } from "@db/schema/auth";
import { connectorAccounts } from "@db/schema/connectors";
import { conversations } from "@db/schema/messaging";
import { monitors } from "@db/schema/monitors";
import { requestWindows } from "@db/schema/request-windows";
import { workspaceMemberships, workspaces } from "@db/schema/workspaces";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { mailGoogleDefinition } from "@adapters/mail/google-mail/definition";
import { createComposition } from "@compose/stack";
import { adapterRegistry } from "@compose/registry";
import { createCallWatches, watchedFetch } from "@compose/watch";
import type { Meter } from "@compose/metering";
import controlPlane from "@config/control-plane";
import { pushEnv } from "@tests/helpers/pubsub-push";
import { applyTreeSchema } from "../helpers/living-world";

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const start = Date.parse("2026-11-26T12:00:00Z");
/**
 * The half day before the measured one, run the same way and not counted, so the measured day is a
 * running person's: their watch, help's first read and filing's first search are behind them.
 */
const warmFrom = start - 12 * hour;
/** When they read or archive mail: a ping with nothing new, each moving the mailbox's counter. */
const readsAt = new Set(
  [2, 4, 6.5, 8, 21, 23].map((hours) => start + hours * hour)
);

interface FakeMail {
  readonly id: string;
  readonly from: string;
  readonly subject: string;
  readonly snippet: string;
  readonly labels: readonly string[];
  readonly at: number;
  counter: number;
}

interface World {
  database?: ReturnType<typeof drizzle>;
  pushOn: boolean;
  stack?: object;
  accounts: { userId: string; account: string; status: "active" }[];
  mailbox: FakeMail[];
  counter: number;
  address: string;
  sent: string[];
  /** What help said in the chat, by its key, as help reads back what it said. */
  helpSaid: string[];
}

const world = vi.hoisted((): World => ({
  pushOn: false,
  accounts: [],
  mailbox: [],
  counter: 1000,
  address: "",
  sent: [],
  helpSaid: [],
}));

/** Their night, as quiet hours hold it: 23:00 to 07:00 UTC, every read held to the morning. */
const asleep = (now: number) => {
  const at = new Date(now).getUTCHours();
  return at >= 23 || at < 7;
};
const morningOf = (now: number) => {
  const date = new Date(now);
  const morning = Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate(),
    7
  );
  return morning > now ? morning : morning + day;
};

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
// A ping's settle and window, and how long mail stays too young to judge, short, so a day of pings
// runs in seconds.
vi.mock("@config/settings", async (importOriginal) => {
  const real = await importOriginal<typeof Settings>();
  return {
    ...real,
    mailPush: { ...real.mailPush, settleMs: 5, windowMs: 20 },
    errandMail: { ...real.errandMail, youngMs: 30 },
  };
});
vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  const planeNow = () => {
    const us = plane.markets.us;
    if (!us) throw new Error("No US market.");
    return {
      ...plane,
      markets: {
        ...plane.markets,
        us: {
          ...us,
          features: {
            ...us.features,
            mailPush: world.pushOn,
            proactiveHelp: true,
            monitors: true,
          },
        },
      },
    };
  };
  return {
    productionComposition: {
      get prompts() {
        return seedRegistry;
      },
      source: {
        effective: () => Promise.resolve({ plane: planeNow(), signoffs: [] }),
        get latest() {
          return { plane: planeNow() };
        },
      },
      openMailPushDoor: () =>
        Promise.resolve(
          world.pushOn
            ? { adapter: "google-mail", receive: () => undefined }
            : undefined
        ),
      stackFor: () => world.stack,
      telemetry: {
        metric: () => undefined,
        newTraceId: () => "a".repeat(32),
        span: () => undefined,
      },
      ledger: { record: () => Promise.resolve() },
    },
  };
});
vi.mock("@db/services/connectors", async (importOriginal) => {
  const real = await importOriginal<typeof Connectors>();
  return {
    ...real,
    readConnectorAccount: (userId: string) => {
      const row = world.accounts.find((each) => each.userId === userId);
      return Promise.resolve(
        row
          ? {
              account: row.account,
              abilities: ["mail.read", "calendar.read"],
              status: row.status,
              market: "us",
              subjectHash: "f".repeat(64),
              accessToken: "ya29.day-fake",
              refreshToken: "1//day-fake",
              accessExpiresAt: Date.now() + 2 * day,
            }
          : undefined
      );
    },
    listConnectorAccounts: (userId: string) =>
      Promise.resolve(
        world.accounts
          .filter((row) => row.userId === userId)
          .map((row) => ({
            provider: "google",
            account: row.account,
            status: row.status,
            abilities: ["mail.read", "calendar.read"],
          }))
      ),
  };
});
vi.mock("@db/services/proactive", async (importOriginal) => ({
  ...(await importOriginal<typeof Proactive>()),
  readConversationForProactive: () =>
    Promise.resolve({
      channel: "telegram",
      providerConversationId: "8100",
      externalId: "8100",
      timezone: "UTC",
      timezoneSource: "stated",
      timezoneUntil: null,
      country: "US",
      phoneE164: null,
      market: "us",
      group: false,
    }),
}));
// Whether anything may go to them now: never in their night, as quiet hours hold it.
vi.mock("@agent/lib/messaging/proactive", () => ({
  mayWorkFor: () =>
    Promise.resolve(
      asleep(Date.now())
        ? { action: "hold", until: morningOf(Date.now()) }
        : { action: "send" }
    ),
  mayLookFor: () => Promise.resolve({ action: "send" }),
  mayOfferHelp: () =>
    Promise.resolve({
      decision: asleep(Date.now())
        ? {
            action: "hold",
            until: morningOf(Date.now()),
            reason: "quiet_hours",
          }
        : { action: "send" },
      market: "us",
      zone: "UTC",
      saidToday: new Set(),
      subject: "s".repeat(64),
    }),
  reachPerson: (request: { readonly text: string; readonly key: string }) => {
    world.sent.push(request.text);
    if (request.key.startsWith("help:")) {
      world.helpSaid.push(request.key.slice("help:".length));
    }
    return Promise.resolve({ outcome: "sent" });
  },
}));
// What help said, as the chat's rows would hold it: so it says each thing once.
vi.mock("@db/services/proactive-help", async (importOriginal) => ({
  ...(await importOriginal<typeof ProactiveHelp>()),
  helpSaidTo: () => Promise.resolve(new Set(world.helpSaid)),
}));
vi.mock("@agent/lib/monitors/errand-card", () => ({
  errandCardPlace: () => Promise.resolve(undefined),
  refreshErrandCard: () => Promise.resolve("unchanged"),
  refreshErrandCardSoon: () => undefined,
}));
vi.mock("@agent/lib/proactive/busy", () => ({
  inMeetingNow: () => Promise.resolve(undefined),
  ownAddressOf: () => Promise.resolve(undefined),
}));
vi.mock("@agent/lib/proactive/precall", () => ({
  planPrecall: () => Promise.resolve(),
  precallReadsThroughHold: () => false,
}));
vi.mock("@agent/lib/proactive/follow-ups", () => ({
  followUpOne: () => Promise.resolve("none"),
}));
vi.mock("@agent/lib/rights/keeping", () => ({
  incognitoAnywhere: () => Promise.resolve(false),
}));
vi.mock("@agent/lib/trips/mail", () => ({
  offerTripFromMail: () => Promise.resolve(),
}));
vi.mock("@agent/lib/monitors/filed", () => ({
  followFiled: () => Promise.resolve(),
}));
vi.mock("@agent/lib/errands/chain-events", () => ({
  chainTakesHit: () => Promise.resolve(false),
  chainSeesErrandWatch: () => Promise.resolve(),
}));

// The gate's own count, through the real hub: every call watched as a gated call is.
const points: MetricPoint[] = [];
const hub = createComposition({
  file: controlPlane,
  registry: adapterRegistry,
  readEnv: () => undefined,
  production: false,
  onObservabilityError: () => undefined,
  telemetrySink: {
    writeSpans: () => Promise.resolve(),
    writeMetrics: (written) => {
      points.push(...written);
      return Promise.resolve();
    },
  },
}).telemetry;
const meter: Meter = {
  account: () => undefined,
  spendState: () => Promise.reject(new Error("Not read here.")),
  aheadMicros: () => {
    throw new Error("Not read here.");
  },
  flush: () => Promise.resolve(),
};
const watches = createCallWatches({
  telemetry: hub,
  meter,
  now: Date.now,
  cell: () => undefined,
});

/** A mail port each of whose calls runs inside the gate's call watch, as the gated port's do. */
function metered(port: MailPort): MailPort {
  const watched =
    <Request, Result>(
      call: ((request: Request, ctl: Ctl) => Promise<Result>) | undefined
    ) =>
    (request: Request, ctl: Ctl): Promise<Result> => {
      if (!call) return Promise.reject(new Error("Not on this port."));
      const watch = watches.watch({
        span: "connector.call",
        port: "mail",
        adapter: "google-mail",
        ctl,
        policyVersion: "day",
        billed: false,
      });
      return watch
        .run(() => call(request, watch.ctl))
        .then(
          (result) => {
            watch.finish();
            return result;
          },
          (cause: unknown) => {
            watch.fail(cause);
            throw cause;
          }
        );
    };
  return {
    ...port,
    search: watched(port.search.bind(port)),
    readThread: watched(port.readThread.bind(port)),
    watchInbox: watched(port.watchInbox?.bind(port)),
    stopWatch: watched(port.stopWatch?.bind(port)),
    mailboxCounter: watched(port.mailboxCounter?.bind(port)),
    messagesAddedSince: watched(port.messagesAddedSince?.bind(port)),
    sentMessageId: watched(port.sentMessageId?.bind(port)),
  };
}

// The fake Gmail ---------------------------------------------------------------------------------

function messageJson(mail: FakeMail, full: boolean) {
  return {
    id: mail.id,
    threadId: `t-${mail.id}`,
    labelIds: mail.labels,
    snippet: mail.snippet,
    internalDate: String(mail.at),
    payload: {
      mimeType: "text/plain",
      headers: [
        { name: "From", value: mail.from },
        { name: "To", value: world.address },
        { name: "Subject", value: mail.subject },
        { name: "Date", value: new Date(mail.at).toUTCString() },
        { name: "Message-ID", value: `<${mail.id}@day.test.invalid>` },
      ],
      body: full
        ? { data: Buffer.from(mail.snippet).toString("base64url") }
        : undefined,
    },
  };
}

/** Gmail's search as far as these consumers ask it: from, the time, folders, and an OR of terms. */
function matches(mail: FakeMail, q: string, now: number) {
  if (mail.at > now) return false;
  if (/\bin:sent\b/u.test(q) && !/-in:sent\b/u.test(q)) return false;
  const from = /\bfrom:(?:"([^"]+)"|(\S+))/u.exec(q);
  const named = from?.[1] ?? from?.[2];
  if (
    named !== undefined &&
    !mail.from.toLowerCase().includes(named.toLowerCase())
  ) {
    return false;
  }
  const after = /\bafter:(\d+)/u.exec(q)?.[1];
  if (after !== undefined && mail.at < Number(after) * 1000) return false;
  const newer = /\bnewer_than:(\d+)d/u.exec(q)?.[1];
  if (newer !== undefined && mail.at < now - Number(newer) * day) return false;
  if (
    /-category:promotions/u.test(q) &&
    mail.labels.includes("CATEGORY_PROMOTIONS")
  ) {
    return false;
  }
  const group = /\(([^)]*)\)/u.exec(q)?.[1];
  if (group !== undefined) {
    const terms = group
      .split(" OR ")
      .map((term) => term.trim().replaceAll('"', "").toLowerCase());
    const text = `${mail.subject}\n${mail.snippet}`.toLowerCase();
    if (!terms.some((term) => term !== "" && text.includes(term))) return false;
  }
  return true;
}

const gmailFetch: typeof globalThis.fetch = async (input, init) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  const path = url.pathname.replace("/gmail/v1/users/me", "");
  const now = Date.now();
  const delivered = world.mailbox.filter(({ at }) => at <= now);
  if (path === "/profile") {
    return Response.json({
      emailAddress: world.address,
      historyId: String(world.counter),
    });
  }
  if (path === "/watch" && init?.method === "POST") {
    return Response.json({
      historyId: String(world.counter),
      expiration: String(now + 7 * day),
    });
  }
  if (path === "/stop") return new Response(null, { status: 204 });
  if (path === "/history") {
    const from = Number(url.searchParams.get("startHistoryId"));
    return Response.json({
      history: delivered
        .filter(({ counter }) => counter > from)
        .map((mail) => ({
          id: String(mail.counter),
          messagesAdded: [
            {
              message: {
                id: mail.id,
                threadId: `t-${mail.id}`,
                labelIds: mail.labels,
              },
            },
          ],
        })),
      historyId: String(world.counter),
    });
  }
  if (path === "/messages") {
    const q = url.searchParams.get("q") ?? "";
    const most = Number(url.searchParams.get("maxResults") ?? "100");
    const found = delivered
      .filter((mail) => matches(mail, q, now))
      .toReversed()
      .slice(0, most);
    return Response.json({ messages: found.map(({ id }) => ({ id })) });
  }
  const message = /^\/messages\/([^/]+)$/u.exec(path)?.[1];
  const mail = delivered.find(({ id }) => id === message);
  if (mail) return Response.json(messageJson(mail, false));
  const thread = /^\/threads\/t-([^/]+)$/u.exec(path)?.[1];
  const inThread = delivered.find(({ id }) => id === thread);
  if (inThread) {
    return Response.json({
      id: `t-${inThread.id}`,
      messages: [messageJson(inThread, true)],
    });
  }
  return new Response(null, { status: 404 });
};

/** The words of a quick question's request, as the model reads them. */
const requestWords = (request: DecideRequest) =>
  request.input
    .flatMap(({ content }) =>
      content.map((part) => (part.type === "text" ? part.text : ""))
    )
    .join("\n");

/**
 * The model's day: only the phone bill is worth interrupting for, nothing to file, and no reply to
 * read.
 */
function stackOf(port: MailPort) {
  return {
    mail: port,
    calendar: {
      listEvents: () => Promise.resolve([]),
      freeBusy: () => Promise.resolve([]),
    },
    llm: {
      decide: (request: DecideRequest) =>
        Promise.resolve({
          answers: [
            {
              id: "worth_interrupting_now",
              value: "yes",
              probability: requestWords(request).includes("Phone Co")
                ? 0.95
                : 0.05,
            },
          ],
          usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1 },
        }),
      complete: () => Promise.resolve({ text: "{}" }),
    },
    available: () => Promise.resolve(true),
    contentScreen: {},
    channel: {
      capabilities: () => Promise.reject(new Error("No chat here.")),
    },
    connectorFor: () => ({}),
  };
}

const monthNames = [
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
/** A day as a bill names it, in UTC, their zone here: "4 December". */
const named = (at: number) =>
  `${String(new Date(at).getUTCDate())} ${monthNames[new Date(at).getUTCMonth()] ?? ""}`;

/**
 * A day's mail, as the model above states it: 40 mails, one every 36 minutes from `from`. The two
 * days before the measured one are in the mailbox already, as anyone's are; only the measured day
 * holds the phone bill and Lee's reply.
 */
function daysMail(
  from: number,
  prefix: string,
  measured = false
): Omit<FakeMail, "counter">[] {
  return Array.from({ length: 40 }, (_, at) => {
    const base = {
      id: `${prefix}${String(at)}`,
      at: from + at * 36 * minute,
      labels: ["INBOX"],
    };
    if (measured && at === 2) {
      // Due eight days after it lands: past help's week, and inside it from midnight.
      return {
        ...base,
        from: '"Phone Co" <billing@phone.test.invalid>',
        subject: "Your phone bill is ready",
        snippet: `Your bill of $42.10 is due on ${named(base.at + 8 * day)}. Pay by then.`,
      };
    }
    if (measured && at === 10) {
      return {
        ...base,
        from: '"Lee Park" <lee@venue.test.invalid>',
        subject: "Re: the venue",
        snippet: "The hall is free that Saturday.",
      };
    }
    if (at % 4 === 1) {
      return {
        ...base,
        from: '"Card Services" <statements@bank.test.invalid>',
        subject: "Your statement is ready",
        snippet:
          "Thank you for your payment. Your receipt and statement are attached.",
      };
    }
    if (at === 6) {
      return {
        ...base,
        from: '"Air Test" <tickets@air.test.invalid>',
        subject: "Your e-ticket for SYD to DEL",
        snippet: "Booking confirmed. Your e-ticket is attached.",
      };
    }
    if (at === 18) {
      return {
        ...base,
        from: '"Parcel Test" <track@parcel.test.invalid>',
        subject: "Your order is out for delivery",
        snippet: "Your order is out for delivery today.",
      };
    }
    if (at === 25) {
      return {
        ...base,
        from: '"Power Co" <billing@power.test.invalid>',
        subject: "Final notice: your electricity bill is overdue",
        snippet:
          "Your bill of $84.20 is past due. Please pay to avoid a late fee.",
      };
    }
    return {
      ...base,
      from: `"Colleague ${String(at)}" <c${String(at)}@work.test.invalid>`,
      subject: `Notes from today ${String(at)}`,
      snippet: "See you at the next one.",
    };
  });
}

const client = new PGlite();
const database = drizzle(client);
world.database = database;

const { checkMonitors } = await import("@agent/lib/monitors/sweep");
const { offerHelp } = await import("@agent/lib/proactive/help");
const { sweepMailPush, takePing } = await import("@agent/lib/mail-push/ping");
const { startMailPush } = await import("@agent/lib/mail-push/watch");

beforeAll(async () => {
  await applyTreeSchema(client, database);
});
afterAll(async () => {
  await client.close();
  vi.useRealTimers();
});

/** One made-up person: a Google connection, their own chat, two errand watches and a chaser. */
async function aPerson() {
  const userId = randomUUID();
  await database
    .insert(user)
    .values({ id: userId, name: "Pat", email: `${userId}@day.test.invalid` });
  const scope = accessScopeForUser(`better-auth:${userId}`);
  await database.insert(workspaces).values({ id: scope.workspaceId });
  await database.insert(workspaceMemberships).values({
    role: "owner",
    userId: scope.userId,
    workspaceId: scope.workspaceId,
  });
  await database.insert(connectorAccounts).values({
    userId,
    provider: "google",
    account: "primary",
    subjectHash: "f".repeat(64),
    market: "us",
    abilities: ["mail.read", "calendar.read"],
    sealedKey: "sealed",
    sealedAccess: "sealed",
    accessExpiresAt: new Date(start + 2 * day),
    status: "active",
  });
  world.accounts.push({ userId, account: "primary", status: "active" });
  await database.insert(conversations).values({
    channel: "telegram",
    providerConversationId: randomUUID(),
    userId,
    market: "us",
  });
  const sentAt = warmFrom - hour;
  const watch = (
    target: z.input<typeof monitorTargetSchema>,
    everyMinutes: number,
    state: MonitorState
  ) => ({
    workspaceId: scope.workspaceId,
    createdByUserId: scope.userId,
    market: "us",
    conversationChannel: "telegram",
    conversationId: "conversation-day",
    kind: "reply" as const,
    label: "Replies",
    target: monitorTargetSchema.parse(target),
    state,
    everyMinutes,
    fasterAgreed: everyMinutes < 60,
    afterHit: "keep" as const,
    nextCheckAt: new Date(warmFrom),
    expiresAt: new Date(start + 30 * day),
  });
  const errand = (n: number) =>
    watch(
      {
        kind: "reply",
        from: `desk${String(n)}@airline.test.invalid`,
        threadId: `ours-${String(n)}`,
        mailbox: "google",
        chase: {
          at: start + 5 * day,
          to: `desk${String(n)}@airline.test.invalid`,
          subject: "A question about my booking",
          sentAt,
        },
        errand: {
          ours: [`<ours-${String(n)}@mail.gmail.com>`],
          parties: [
            { address: `desk${String(n)}@airline.test.invalid`, role: "to" },
          ],
          subject: "A question about my booking",
          sentAt,
        },
      },
      15,
      { reply: { since: sentAt, seen: [], errand: { historyId: "1000" } } }
    );
  await database.insert(monitors).values([
    errand(1),
    errand(2),
    watch(
      {
        kind: "reply",
        from: "ana@sender.test.invalid",
        chase: { at: start + 3 * day, about: "the quote", sentAt },
      },
      60,
      { reply: { since: sentAt, seen: [] } }
    ),
    // "Tell me when Lee replies", set with the rest: where pushed, at the looks' counter (R7-15).
    {
      ...watch(
        { kind: "reply", from: "lee@venue.test.invalid", mailbox: "google" },
        60,
        { reply: { since: warmFrom, seen: [], historyId: "1000" } }
      ),
      label: "Lee's reply",
      afterHit: "stop" as const,
    },
  ]);
  return { userId };
}

/**
 * One day, every consumer on its own schedule, after the half day before it run the same way and
 * not counted; the gate's `mail.calls` summed by consumer, and what was said that day. `reads`:
 * they read or archive mail six times that day, each a ping that adds nothing.
 */
async function runDay(input: {
  readonly push: boolean;
  readonly reads: boolean;
}) {
  // The day's clock is set at each step and runs on with real time within one, as a server's does.
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
  vi.setSystemTime(warmFrom);
  world.pushOn = input.push;
  world.counter = 1000;
  world.mailbox = [];
  world.sent.length = 0;
  world.helpSaid.length = 0;
  points.length = 0;
  world.address = `pat-${randomUUID().slice(0, 8)}@day.test.invalid`;
  const port = metered(
    mailGoogleDefinition.create({
      env: pushEnv,
      now: () => Date.now(),
      routeFor: () => ({ model: "none" }),
      fetch: watchedFetch({
        fetch: gmailFetch,
        adapter: "google-mail",
        telemetry: () => hub,
      }),
      vendorCalls,
    })
  );
  world.stack = stackOf(port);
  // Every row an earlier day left is gone: this day's person is the only one, and no door's window
  // an earlier day took (filing's, by the same made-up subject) holds this day's reads back.
  await database.delete(monitors);
  await database.delete(connectorAccounts);
  await database.delete(requestWindows);
  world.accounts.length = 0;
  // The two days before, in the mailbox already up to the half day before the measured one, each
  // at a change before the watches' own; the rest of it lands during that half day, as it came.
  const earlier = [
    ...daysMail(start - 2 * day, "p"),
    ...daysMail(start - day, "q"),
  ];
  for (const [at, kept] of earlier
    .filter((each) => each.at < warmFrom)
    .entries()) {
    world.mailbox.push({ ...kept, counter: at + 1 });
  }
  const person = await aPerson();
  // A pushed day starts Google's watch first; a polled one has none to start.
  const started = input.push
    ? await startMailPush({
        userId: person.userId,
        rowKey: "google",
        account: "primary",
        market: "us",
        subjectHash: "f".repeat(64),
        abilities: ["mail.read"],
        now: warmFrom,
      })
    : "started";
  expect(started).toBe("started");
  const mail = [
    ...earlier.filter((each) => each.at >= warmFrom),
    ...daysMail(start, "d", true),
  ];
  let next = 0;
  /* oxlint-disable eslint/no-await-in-loop -- One step of the day after another, as the clock runs. */
  for (let now = warmFrom; now < start + day; now += 15 * minute) {
    if (now === start) {
      // The measured day begins: what the half day before it did is not counted.
      await hub.flush();
      points.length = 0;
      world.sent.length = 0;
    }
    vi.setSystemTime(now);
    // What landed since the last step, each at its own change; a ping for each where pushed.
    while (next < mail.length && (mail[next]?.at ?? Infinity) <= now) {
      const landed = mail[next];
      next += 1;
      if (!landed) break;
      world.counter += 1;
      // It lands as its ping comes, seconds apart, so a look reads it young (AE135).
      world.mailbox.push({ ...landed, at: Date.now(), counter: world.counter });
      if (input.push) {
        await takePing({
          address: world.address,
          historyId: String(world.counter),
          publishedAt: now,
        });
      }
    }
    if (input.reads && readsAt.has(now)) {
      // They read or archive a mail: the mailbox changes, pings, and adds nothing.
      world.counter += 1;
      if (input.push) {
        await takePing({
          address: world.address,
          historyId: String(world.counter),
          publishedAt: now,
        });
      }
    }
    await checkMonitors(now);
    await offerHelp();
    if (new Date(now).getUTCMinutes() === 45) await sweepMailPush(now);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  await hub.flush();
  vi.useRealTimers();
  const byConsumer: Record<string, number> = {};
  for (const point of points) {
    if (point.name !== "mail.calls") continue;
    const kind = String(point.labels.kind);
    byConsumer[kind] = (byConsumer[kind] ?? 0) + point.value;
  }
  const total = Object.values(byConsumer).reduce((sum, each) => sum + each, 0);
  return { byConsumer, total, sent: [...world.sent] };
}

describe("one active person's background mail calls a day (round 7, R7-7)", () => {
  it("falls from polling to one history read a push, to under 150, each read or archive costing its one look and no more, with nothing more or less said", async () => {
    const before = await runDay({ push: false, reads: true });
    const after = await runDay({ push: true, reads: true });
    // The same pushed day with no read or archive: what the reads cost, and the bound without them.
    const unread = await runDay({ push: true, reads: false });
    // The measure, printed for the record: the counts by consumer, before and after.
    console.info(
      `mail calls a day, before: ${JSON.stringify(before)}; after: ${JSON.stringify(after)}; after, with no reads: ${JSON.stringify(unread)}`
    );
    expect(before.total).toBeGreaterThan(900);
    expect(unread.total).toBeLessThanOrEqual(150);
    // A read or an archive pings and adds nothing: its look's one history read, and no consumer
    // reads on its own for it (round 7's cold check).
    expect(after.total - unread.total).toBeLessThanOrEqual(readsAt.size);
    expect(after.byConsumer.push ?? 0).toBe(
      (unread.byConsumer.push ?? 0) + readsAt.size
    );
    // What goes to them is the same, and is something: Lee's reply as it lands, and the phone bill
    // the morning it comes inside help's week (round 7's cold check).
    expect(before.sent).toEqual([
      'Lee Park replied: "Re: the venue". Want the gist? I\'ve stopped watching it now.',
      expect.stringContaining("Phone Co sent a bill for $42.10"),
    ]);
    expect(after.sent).toEqual(before.sent);
    expect(unread.sent).toEqual(before.sent);
    // Help's quarter-hourly search, most of the day before, is gone after.
    expect(after.byConsumer.help ?? 0).toBeLessThan(
      (before.byConsumer.help ?? 0) / 10
    );
  }, 600_000);
});
