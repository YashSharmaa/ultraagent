/**
 * Gmail's push inside the agent (decisions GPU1, GPU6 to GPU8): the real route, the real Google mail
 * adapter over HTTP to a fake Gmail and a fake key set (a local key pair stands in for Google's
 * signer), the real watch, ping and debounce code on real SQL (PGlite). Stood in for at their own
 * boundaries: the composition root (its door and stack hand over the real adapter), the sealed
 * connection rows' reads (no key to open them here), and a monitor's own check, which has tests of
 * its own. The settle and window are shortened so nothing waits seconds. Every person, address and
 * id is made up, and nothing leaves the process.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq, ne, sql } from "drizzle-orm";
import type * as EveChannels from "eve/channels";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type * as Settings from "@config/settings";
import { vendorCalls } from "@config/settings";
import type { MailBatch } from "@core/monitors/batch";
import type { MailPort } from "@core/ports/mail";
import type * as Proactive from "@agent/lib/messaging/proactive";
import type { MetricLabels } from "@core/ports/telemetry";
import type * as Connectors from "@db/services/connectors";
import { user } from "@db/schema/auth";
import { connectorAccounts } from "@db/schema/connectors";
import { followedOrders } from "@db/schema/after-sale";
import { mailPushWatches } from "@db/schema/mail-push";
import { monitors } from "@db/schema/monitors";
import { workspaceMemberships, workspaces } from "@db/schema/workspaces";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { mailGoogleDefinition } from "@adapters/mail/google-mail/definition";
import {
  keySetFetch,
  pushAudience,
  pushBody,
  pushEnv,
  pushSigningKeys,
} from "@tests/helpers/pubsub-push";
import { applyTreeSchema } from "../helpers/living-world";

interface HeldAccount {
  readonly userId: string;
  readonly account: string;
  status: "active" | "lapsed";
  readonly abilities: readonly string[];
}

/** A message the fake mailbox added, at its own change. */
interface FakeMail {
  readonly id: string;
  readonly counter: number;
  readonly from: string;
  readonly subject: string;
  readonly snippet?: string;
  readonly labels?: readonly string[];
  /** When the mailbox received it, epoch ms: as it is read, unless a case says. */
  readonly receivedAt?: number;
}

interface World {
  database?: ReturnType<typeof drizzle>;
  port?: MailPort;
  pushOn: boolean;
  /** The market's `speculation`: where a turn's reads are kept, a ping drops their mail's. */
  keptOn: boolean;
  /** What the composition was asked to drop of a person's kept reads. */
  forgot: (readonly unknown[])[];
  doorOpen: boolean;
  helpOn: boolean;
  may:
    | {
        decision: { action: "send" | "hold" | "drop" };
        zone: string;
        subject: string;
      }
    | undefined;
  accounts: HeldAccount[];
  checked: string[];
  /** The batch each check was handed, by the monitor's id (round 7). */
  batches: Map<string, MailBatch | undefined>;
  /** What filing was handed, each look. */
  filed: (readonly string[] | undefined)[];
  metrics: { name: string; value: number; labels: MetricLabels }[];
  /** What reached the ledger, as the composition's ledger was handed it. */
  recorded: { readonly type: string; readonly adapter?: string }[];
  gmail: {
    address: string;
    added: boolean;
    expired: boolean;
    calls: string[];
    mail: FakeMail[];
    /** The mailbox's counter now. */
    counter: string;
    /** How long a history read takes. */
    historyMs: number;
    historyInFlight: number;
    historyMostInFlight: number;
  };
}

const world = vi.hoisted((): World => ({
  pushOn: true,
  keptOn: false,
  forgot: [],
  doorOpen: true,
  helpOn: false,
  may: undefined,
  accounts: [],
  checked: [],
  batches: new Map(),
  filed: [],
  metrics: [],
  recorded: [],
  gmail: {
    address: "",
    added: true,
    expired: false,
    calls: [],
    mail: [],
    counter: "120",
    historyMs: 0,
    historyInFlight: 0,
    historyMostInFlight: 0,
  },
}));

/** The one message a test's mailbox gets unless it says otherwise. */
const firstMail: FakeMail = {
  id: "m1",
  counter: 110,
  from: '"Ana" <ana@sender.test.invalid>',
  subject: "Re: the quote",
};

vi.mock("eve/channels", async (importOriginal) => ({
  ...(await importOriginal<typeof EveChannels>()),
  defineChannel: <T>(definition: T) => definition,
}));
vi.mock("@db", async () => ({
  ...(await import("@db/schema")),
  get db() {
    return world.database;
  },
}));
// A ping's settle and window, short, so a test waits milliseconds and not seconds.
vi.mock("@config/settings", async (importOriginal) => {
  const real = await importOriginal<typeof Settings>();
  return {
    ...real,
    mailPush: { ...real.mailPush, settleMs: 30, windowMs: 250 },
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
            speculation: world.keptOn,
            proactiveHelp: world.helpOn,
          },
        },
      },
    };
  };
  const composition = {
    source: {
      effective: () => Promise.resolve({ plane: planeNow(), signoffs: [] }),
      get latest() {
        return { plane: planeNow() };
      },
    },
    openMailPushDoor: () => {
      const { port } = world;
      return Promise.resolve(
        world.doorOpen && world.pushOn && port?.receivePush
          ? {
              adapter: "google-mail",
              receive: port.receivePush.bind(port),
            }
          : undefined
      );
    },
    stackFor: () => ({ mail: world.port, connectorFor: () => ({}) }),
    forgetResearchOf: (...asked: readonly unknown[]) => {
      world.forgot.push(asked);
    },
    telemetry: {
      metric: (name: string, value: number, labels: MetricLabels) => {
        world.metrics.push({ name, value, labels });
      },
      newTraceId: () => "a".repeat(32),
      span: () => undefined,
    },
    ledger: {
      record: (event: { readonly type: string; readonly adapter?: string }) => {
        world.recorded.push(event);
        return Promise.resolve();
      },
    },
  };
  return { productionComposition: composition };
});
// The sealed rows need the deployment's key to open; their reads stand in here, by the same rows.
vi.mock("@db/services/connectors", async (importOriginal) => {
  const real = await importOriginal<typeof Connectors>();
  return {
    ...real,
    readConnectorAccount: (
      userId: string,
      _provider: string,
      account?: string
    ) => {
      const theirs = world.accounts.filter((row) => row.userId === userId);
      const row =
        account === undefined
          ? theirs[0]
          : theirs.find((each) => each.account === account);
      return Promise.resolve(
        row
          ? {
              account: row.account,
              abilities: row.abilities,
              status: row.status,
              market: "us",
              subjectHash: "f".repeat(64),
              accessToken: "ya29.push-fake",
              refreshToken: "1//push-fake",
              accessExpiresAt: Date.now() + 3_600_000,
            }
          : undefined
      );
    },
    // A held grant as its release hands it back, where the test put one on the row.
    releaseHeldGrant: (row: { readonly released?: unknown }) =>
      Promise.resolve(row.released),
    listConnectorAccounts: (userId: string) =>
      Promise.resolve(
        world.accounts
          .filter((row) => row.userId === userId)
          .map((row) => ({
            provider: "google",
            account: row.account,
            status: row.status,
            abilities: row.abilities,
          }))
      ),
  };
});
vi.mock("@agent/lib/monitors/sweep", () => ({
  checkMonitorNow: (
    id: string,
    _now: number,
    _via: string,
    batch?: MailBatch
  ) => {
    world.checked.push(id);
    world.batches.set(id, batch);
    return Promise.resolve("quiet");
  },
}));
// Filing has tests of its own: here, what a look hands it.
vi.mock("@agent/lib/monitors/inbox", () => ({
  fileFromInbox: (input: { readonly mail?: readonly { id: string }[] }) => {
    world.filed.push(input.mail?.map(({ id }) => id));
    return Promise.resolve(0);
  },
}));
// Whether help may be offered, as its own tests decide it.
vi.mock("@agent/lib/messaging/proactive", async (importOriginal) => ({
  ...(await importOriginal<typeof Proactive>()),
  mayOfferHelp: () => Promise.resolve(world.may),
}));

const client = new PGlite();
const database = drizzle(client);
world.database = database;
const signing = pushSigningKeys();
const keys = keySetFetch(() => signing.keySet);
const logged: string[] = [];

/** One message as Gmail's metadata read gives it. */
function gmailMessage(mail: FakeMail) {
  return {
    id: mail.id,
    threadId: `t-${mail.id}`,
    labelIds: mail.labels ?? ["INBOX"],
    snippet: mail.snippet ?? "Thanks, here it is.",
    internalDate: String(mail.receivedAt ?? Date.now()),
    payload: {
      headers: [
        { name: "From", value: mail.from },
        { name: "To", value: "pat@push.test.invalid" },
        { name: "Subject", value: mail.subject },
        { name: "Date", value: new Date().toUTCString() },
        { name: "Message-ID", value: `<${mail.id}@sender.test.invalid>` },
      ],
    },
  };
}

/** Gmail's watch, stop, profile, history, search and message reads, as the adapter calls them. */
const gmailFetch: typeof globalThis.fetch = async (input, init) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  if (url.host === "www.googleapis.com") return keys.fetch(input, init);
  const path = url.pathname.replace("/gmail/v1/users/me", "");
  world.gmail.calls.push(`${init?.method ?? "GET"} ${path}`);
  // The mailbox as it stood when the request came, however long the answer takes.
  const mailbox = world.gmail.added ? world.gmail.mail : [];
  const counterNow = world.gmail.counter;
  if (path === "/profile") {
    return Response.json({
      emailAddress: world.gmail.address,
      historyId: world.gmail.counter,
    });
  }
  if (path === "/watch") {
    return Response.json({
      historyId: "100",
      expiration: String(Date.now() + 7 * 24 * 3_600_000),
    });
  }
  if (path === "/stop") return new Response(null, { status: 204 });
  if (path === "/history") {
    world.gmail.historyInFlight += 1;
    world.gmail.historyMostInFlight = Math.max(
      world.gmail.historyMostInFlight,
      world.gmail.historyInFlight
    );
    try {
      if (world.gmail.historyMs > 0) await sleep(world.gmail.historyMs);
      if (world.gmail.expired) return new Response(null, { status: 404 });
      const start = Number(url.searchParams.get("startHistoryId"));
      return Response.json({
        history: mailbox
          .filter(({ counter }) => counter > start)
          .map((mail) => ({
            id: String(mail.counter),
            messagesAdded: [
              {
                message: { id: mail.id, labelIds: mail.labels ?? ["INBOX"] },
              },
            ],
          })),
        historyId: counterNow,
      });
    } finally {
      world.gmail.historyInFlight -= 1;
    }
  }
  // A search lists every message; each is then read on its own.
  if (path === "/messages") {
    return Response.json({ messages: mailbox.map(({ id }) => ({ id })) });
  }
  const id = /^\/messages\/([^/]+)$/u.exec(path)?.[1];
  const found = mailbox.find((mail) => mail.id === id);
  if (found) return Response.json(gmailMessage(found));
  return new Response(null, { status: 404 });
};

const { default: pushChannel } = await import("@agent/channels/mail-push");
const { owedLooks, safetyLooks, sweepMailPush, takePing } =
  await import("@agent/lib/mail-push/ping");
const { coveredBy, pushedMailboxOf, wakesWithinSeconds } =
  await import("@agent/lib/mail-push/batch");
const { productionComposition } = await import("@compose/production");
const { mailboxHashOf, renewMailPush, startMailPush, stopMailPushFor } =
  await import("@agent/lib/mail-push/watch");
const { releaseConfirmedGrant } =
  await import("@agent/lib/messaging/link-codes");
const { disconnectAccounts } =
  await import("@agent/lib/google-workspace/connect");

interface Route {
  readonly path: string;
  handler(
    request: Request,
    args: { readonly waitUntil: (task: Promise<unknown>) => void }
  ): Promise<Response>;
}
// SAFETY: `defineChannel` is mocked above to return its definition unchanged.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The channel value is opaque by design.
const routes = (pushChannel as unknown as { readonly routes: readonly Route[] })
  .routes;

beforeAll(async () => {
  await applyTreeSchema(client, database);
  vi.spyOn(console, "error").mockImplementation((line: string) => {
    logged.push(line);
  });
});
afterAll(async () => {
  await client.close();
});
beforeEach(() => {
  world.pushOn = true;
  world.keptOn = false;
  world.forgot.length = 0;
  world.doorOpen = true;
  world.helpOn = false;
  world.may = undefined;
  world.checked.length = 0;
  world.batches.clear();
  world.filed.length = 0;
  world.metrics.length = 0;
  world.recorded.length = 0;
  world.gmail.calls.length = 0;
  world.gmail.added = true;
  world.gmail.expired = false;
  world.gmail.mail = [firstMail];
  world.gmail.counter = "120";
  world.gmail.historyMs = 0;
  world.gmail.historyInFlight = 0;
  world.gmail.historyMostInFlight = 0;
  logged.length = 0;
  world.port = mailGoogleDefinition.create({
    env: pushEnv,
    now: () => Date.now(),
    routeFor: () => ({ model: "none" }),
    fetch: gmailFetch,
  });
});

let count = 0;

/** A made-up person with a Google account here, its row as a connection makes it. */
async function aPerson(
  options: {
    readonly rowKey?: string;
    readonly account?: string;
    readonly status?: "active" | "lapsed";
    readonly address?: string;
  } = {}
) {
  count += 1;
  const userId = randomUUID();
  await database.insert(user).values({
    id: userId,
    name: "Pat",
    email: `${userId}@person.test.invalid`,
  });
  const scope = accessScopeForUser(`better-auth:${userId}`);
  await database.insert(workspaces).values({ id: scope.workspaceId });
  await database.insert(workspaceMemberships).values({
    role: "owner",
    userId: scope.userId,
    workspaceId: scope.workspaceId,
  });
  const address = options.address ?? `pat${String(count)}@push.test.invalid`;
  await anAccount(userId, {
    rowKey: options.rowKey ?? "google",
    account: options.account ?? "primary",
    status: options.status ?? "active",
  });
  return { userId, scope, address };
}

async function anAccount(
  userId: string,
  options: {
    readonly rowKey: string;
    readonly account: string;
    readonly status: "active" | "lapsed";
  }
) {
  await database.insert(connectorAccounts).values({
    userId,
    provider: options.rowKey,
    account: options.account,
    subjectHash: "f".repeat(64),
    market: "us",
    abilities: ["mail.read"],
    sealedKey: "sealed",
    sealedAccess: "sealed",
    accessExpiresAt: new Date(Date.now() + 3_600_000),
    status: options.status,
  });
  world.accounts.push({
    userId,
    account: options.account,
    status: options.status,
    abilities: ["mail.read"],
  });
}

/** Their inbox watched, as a connection starts it: by the real start, on the fake Gmail. */
async function watched(
  person: Awaited<ReturnType<typeof aPerson>>,
  rowKey = "google",
  account = "primary"
) {
  world.gmail.address = person.address;
  const outcome = await startMailPush({
    userId: person.userId,
    rowKey,
    account,
    market: "us",
    subjectHash: "f".repeat(64),
    abilities: ["mail.read"],
  });
  expect(outcome).toBe("started");
  world.gmail.calls.length = 0;
}

async function aReplyWatch(person: Awaited<ReturnType<typeof aPerson>>) {
  const [row] = await database
    .insert(monitors)
    .values({
      workspaceId: person.scope.workspaceId,
      createdByUserId: person.scope.userId,
      market: "us",
      conversationChannel: "telegram",
      conversationId: "conversation-1",
      kind: "reply",
      label: "Ana's reply",
      target: { kind: "reply", from: "ana@sender.test.invalid" },
      // Due in 50 minutes: the hourly poll would read it then.
      nextCheckAt: new Date(Date.now() + 50 * 60_000),
      expiresAt: new Date(Date.now() + 7 * 24 * 3_600_000),
    })
    .returning({ id: monitors.id });
  if (!row) throw new Error("No monitor.");
  return row.id;
}

const ping = (address: string, historyId = "110") => ({
  address,
  historyId,
  publishedAt: Date.now(),
});

function route() {
  const found = routes.find(
    ({ path }) => path === "/webhooks/mail-push/google"
  );
  if (!found) throw new Error("No push route.");
  return found;
}

function pushRequest(
  authorization: string | undefined,
  body: Uint8Array<ArrayBuffer> = pushBody({
    emailAddress: "nobody@push.test.invalid",
    historyId: 5,
  })
) {
  return new Request(pushAudience, {
    method: "POST",
    headers:
      authorization === undefined
        ? { "content-type": "application/json" }
        : { "content-type": "application/json", authorization },
    body,
  });
}

const sleep = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

describe("the push route (GPU1, GPU2)", () => {
  it("acks a signed push at once and does its work after the answer", async () => {
    const person = await aPerson();
    await watched(person);
    const replyWatch = await aReplyWatch(person);
    const tasks: Promise<unknown>[] = [];
    const response = await route().handler(
      pushRequest(
        `Bearer ${signing.token()}`,
        pushBody({ emailAddress: person.address, historyId: 110 })
      ),
      { waitUntil: (task) => tasks.push(task) }
    );
    expect(response.status).toBe(204);
    // Answered before any look: the work is queued, and nothing has been read yet.
    expect(tasks).toHaveLength(1);
    expect(world.checked).toEqual([]);
    await Promise.all(tasks);
    expect(world.checked).toEqual([replyWatch]);
  });

  it.each<[string, () => string | undefined, number]>([
    ["a bad signature", () => `Bearer ${pushSigningKeys().token()}`, 401],
    [
      "a wrong audience",
      () => `Bearer ${signing.token({ aud: "https://x.test/hook" })}`,
      403,
    ],
    [
      "a wrong signer",
      () => `Bearer ${signing.token({ email: "x@y.iam.gserviceaccount.com" })}`,
      403,
    ],
    [
      "an expired token",
      () =>
        `Bearer ${signing.token({ exp: Math.floor(Date.now() / 1000) - 600 })}`,
      401,
    ],
    ["no token", () => undefined, 401],
  ])(
    "refuses %s, with nothing queued",
    async (_name, authorization, status) => {
      const tasks: Promise<unknown>[] = [];
      const response = await route().handler(pushRequest(authorization()), {
        waitUntil: (task) => tasks.push(task),
      });
      expect(response.status).toBe(status);
      expect(tasks).toEqual([]);
    }
  );

  it("is closed with the switch off, and refuses past 16 KB unread", async () => {
    world.pushOn = false;
    const tasks: Promise<unknown>[] = [];
    const closed = await route().handler(
      pushRequest(`Bearer ${signing.token()}`),
      {
        waitUntil: (task) => tasks.push(task),
      }
    );
    expect(closed.status).toBe(404);
    world.pushOn = true;
    const big = await route().handler(
      pushRequest(`Bearer ${signing.token()}`, new Uint8Array(17 * 1024)),
      { waitUntil: (task) => tasks.push(task) }
    );
    expect(big.status).toBe(413);
    expect(tasks).toEqual([]);
  });

  it("acks and drops an unknown mailbox, writing nothing and logging no address", async () => {
    const before = await database.select().from(mailPushWatches);
    const tasks: Promise<unknown>[] = [];
    const response = await route().handler(
      pushRequest(
        `Bearer ${signing.token()}`,
        pushBody({ emailAddress: "stranger@push.test.invalid", historyId: 9 })
      ),
      { waitUntil: (task) => tasks.push(task) }
    );
    expect(response.status).toBe(204);
    await Promise.all(tasks);
    expect(await database.select().from(mailPushWatches)).toEqual(before);
    expect(world.gmail.calls).toEqual([]);
    expect(
      world.metrics.some(
        ({ name, labels }) =>
          name === "mail_push.ping" && labels.outcome === "unknown_mailbox"
      )
    ).toBe(true);
    const everything = JSON.stringify([logged, world.metrics]);
    expect(everything).not.toContain("stranger@push.test.invalid");
    expect(everything).not.toContain(
      mailboxHashOf("stranger@push.test.invalid")
    );
  });
});

describe("a ping, to the look that waits on it (GPU8)", () => {
  it("checks a reply watch due in 50 minutes within moments, through its own check", async () => {
    const person = await aPerson();
    await watched(person);
    const replyWatch = await aReplyWatch(person);
    await takePing(ping(person.address));
    expect(world.checked).toEqual([replyWatch]);
    // One history read and one metadata read of the one new message (R7-1).
    expect(world.gmail.calls).toEqual(["GET /history", "GET /messages/m1"]);
  });

  it("looks once for a burst of pings on one mailbox", async () => {
    const person = await aPerson();
    await watched(person);
    await aReplyWatch(person);
    await Promise.all(
      Array.from({ length: 5 }, (_, at) =>
        takePing(ping(person.address, String(110 + at)))
      )
    );
    expect(world.gmail.calls).toEqual(["GET /history", "GET /messages/m1"]);
    expect(world.checked).toHaveLength(1);
  });

  it("gives a ping after the look has read exactly one trailing look", async () => {
    const person = await aPerson();
    await watched(person);
    await aReplyWatch(person);
    const first = takePing(ping(person.address));
    await sleep(80);
    // A second mail lands after the first look read the mailbox through.
    world.gmail.mail = [
      firstMail,
      { ...firstMail, id: "m2", counter: 125, subject: "Re: the quote, again" },
    ];
    world.gmail.counter = "125";
    await takePing(ping(person.address, "125"));
    await takePing(ping(person.address, "125"));
    await first;
    // The trailing look reads on from where the first stopped: m2 alone.
    expect(world.gmail.calls).toEqual([
      "GET /history",
      "GET /messages/m1",
      "GET /history",
      "GET /messages/m2",
    ]);
    expect(world.checked).toHaveLength(2);
  });

  it("does nothing with the switch off", async () => {
    const person = await aPerson();
    await watched(person);
    await aReplyWatch(person);
    world.pushOn = false;
    await takePing(ping(person.address));
    expect(world.gmail.calls).toEqual([]);
    expect(world.checked).toEqual([]);
  });

  it("drops what a turn of theirs kept of its mail, a debounced ping's included, only where reads are kept (SXS2-S1-1)", async () => {
    const person = await aPerson();
    await watched(person);
    await takePing(ping(person.address));
    expect(world.forgot).toEqual([]);
    world.keptOn = true;
    await Promise.all([
      takePing(ping(person.address, "111")),
      takePing(ping(person.address, "112")),
    ]);
    // Under the hash the connection was made with; they have no chat rows here to add others.
    expect(world.forgot).toEqual([
      ["f".repeat(64), "ping", ["mail"]],
      ["f".repeat(64), "ping", ["mail"]],
    ]);
  });

  it("asks Gmail nothing when nothing waits on the mailbox", async () => {
    const person = await aPerson();
    await watched(person);
    await takePing(ping(person.address));
    expect(world.gmail.calls).toEqual([]);
  });

  it("checks no monitor when no message reached the inbox", async () => {
    const person = await aPerson();
    await watched(person);
    await aReplyWatch(person);
    world.gmail.added = false;
    await takePing(ping(person.address));
    expect(world.gmail.calls).toEqual(["GET /history"]);
    expect(world.checked).toEqual([]);
  });

  it("falls back to one search and a fresh counter when the counter is too old to read from (R7-6)", async () => {
    const person = await aPerson();
    await watched(person);
    const replyWatch = await aReplyWatch(person);
    world.gmail.expired = true;
    world.gmail.counter = "200";
    await takePing(ping(person.address, "150"));
    // The fresh counter first, then one search, so nothing landing between the two is skipped.
    expect(world.gmail.calls).toEqual([
      "GET /history",
      "GET /profile",
      "GET /messages",
      "GET /messages/m1",
    ]);
    expect(world.checked).toEqual([replyWatch]);
    // A search's batch: no watch's counter can be checked against it, so each reads on its own.
    expect(world.batches.get(replyWatch)?.from).toBeUndefined();
    const [row] = await database
      .select({ historyId: mailPushWatches.historyId })
      .from(mailPushWatches)
      .where(eq(mailPushWatches.userId, person.userId));
    expect(row?.historyId).toBe("200");
  });

  it("checks no reply watch for a ping on an account they do not prefer", async () => {
    const person = await aPerson();
    await anAccount(person.userId, {
      rowKey: "google#work",
      account: "work",
      status: "active",
    });
    world.gmail.address = "work@push.test.invalid";
    await startMailPush({
      userId: person.userId,
      rowKey: "google#work",
      account: "work",
      market: "us",
      subjectHash: "f".repeat(64),
      abilities: ["mail.read"],
    });
    world.gmail.calls.length = 0;
    await aReplyWatch(person);
    await takePing(ping("work@push.test.invalid"));
    expect(world.checked).toEqual([]);
    expect(world.gmail.calls).toEqual([]);
  });

  it("checks nothing on a lapsed account", async () => {
    const person = await aPerson();
    await watched(person);
    await aReplyWatch(person);
    const held = world.accounts.find((row) => row.userId === person.userId);
    if (held) held.status = "lapsed";
    await takePing(ping(person.address));
    expect(world.gmail.calls).toEqual([]);
    expect(world.checked).toEqual([]);
  });

  it("brings followed orders' next look forward to now", async () => {
    const person = await aPerson();
    await watched(person);
    const later = new Date(Date.now() + 6 * 3_600_000);
    // A made-up order with a look set for later; its record is the store's and unread here.
    await database.execute(
      sql`insert into followed_orders (id, user_id, market, store, country, order_id, stage, record, look_for, next_look_at) values (${randomUUID()}, ${person.userId}, 'us', 'made-up-store', 'US', 'order-1', 'placed', '{}'::jsonb, 'shipped', ${later.toISOString()}::timestamptz)`
    );
    await takePing(ping(person.address));
    const [order] = await database
      .select({ nextLookAt: followedOrders.nextLookAt })
      .from(followedOrders)
      .where(eq(followedOrders.userId, person.userId));
    expect(order?.nextLookAt?.getTime()).toBeLessThan(later.getTime());
    expect(order?.nextLookAt?.getTime()).toBeLessThanOrEqual(Date.now());
  });

  it("maps two of our people on one mailbox to both", async () => {
    const shared = "shared@push.test.invalid";
    const first = await aPerson({ address: shared });
    const second = await aPerson({ address: shared });
    await watched(first);
    await watched(second);
    const one = await aReplyWatch(first);
    const two = await aReplyWatch(second);
    await takePing(ping(shared));
    expect(world.checked.toSorted()).toEqual([one, two].toSorted());
  });
});

/** A made-up followed order with a look set for later, at this store. */
async function anOrder(
  person: Awaited<ReturnType<typeof aPerson>>,
  store: string,
  country: "US" | "IN"
) {
  const id = randomUUID();
  const later = new Date(Date.now() + 6 * 3_600_000);
  await database.execute(
    sql`insert into followed_orders (id, user_id, market, store, country, order_id, stage, record, look_for, next_look_at) values (${id}, ${person.userId}, 'us', ${store}, ${country}, ${`order-${id.slice(0, 8)}`}, 'placed', '{}'::jsonb, 'shipped', ${later.toISOString()}::timestamptz)`
  );
  return { id, later };
}

async function lookOf(id: string) {
  const [order] = await database
    .select({ nextLookAt: followedOrders.nextLookAt })
    .from(followedOrders)
    .where(eq(followedOrders.id, id));
  return order?.nextLookAt?.getTime();
}

async function rowOf(userId: string) {
  const [row] = await database
    .select()
    .from(mailPushWatches)
    .where(eq(mailPushWatches.userId, userId));
  return row;
}

/** Their own chat, where help speaks, and help may be offered there now. */
async function helpedIn(
  person: Awaited<ReturnType<typeof aPerson>>,
  action: "send" | "hold" | "drop" = "send"
) {
  world.helpOn = true;
  world.may = { decision: { action }, zone: "UTC", subject: "s".repeat(64) };
  await database.execute(
    sql`insert into conversations (channel, provider_conversation_id, user_id, market) values ('telegram', ${randomUUID()}, ${person.userId}, 'us')`
  );
}

const billMail: FakeMail = {
  id: "b1",
  counter: 115,
  from: '"Power Co" <billing@power.test.invalid>',
  subject: "Final notice: your electricity bill is overdue",
  snippet: "Your bill of $84.20 is past due. Please pay to avoid a late fee.",
};

describe("one history read feeds every mail consumer (round 7, R7-1 to R7-8)", () => {
  it("reads the mailbox once and hands the one batch to every reply watch", async () => {
    const person = await aPerson();
    await watched(person);
    const one = await aReplyWatch(person);
    const two = await aReplyWatch(person);
    world.gmail.mail = [firstMail, { ...firstMail, id: "m2", counter: 118 }];
    await takePing(ping(person.address));
    expect(world.gmail.calls).toEqual([
      "GET /history",
      "GET /messages/m1",
      "GET /messages/m2",
    ]);
    expect(world.checked.toSorted()).toEqual([one, two].toSorted());
    const first = world.batches.get(one);
    expect(first).toBe(world.batches.get(two));
    expect(first?.from).toBe("100");
    expect(first?.through).toBe("120");
    expect(first?.mail.map(({ id, addedIn }) => [id, addedIn])).toEqual([
      ["m1", "110"],
      ["m2", "118"],
    ]);
  });

  it("moves the mailbox's counter on, and notes the read, only once every consumer had the batch", async () => {
    const person = await aPerson();
    await watched(person);
    await aReplyWatch(person);
    const before = Date.now();
    await takePing(ping(person.address));
    const row = await rowOf(person.userId);
    expect(row?.historyId).toBe("120");
    expect(row?.readAt?.getTime()).toBeGreaterThanOrEqual(before);
    expect(row?.lookingUntil).toBeNull();
  });

  it("moves nothing when the read fails, so the next look reads the same mail again", async () => {
    const person = await aPerson();
    await watched(person);
    const replyWatch = await aReplyWatch(person);
    world.port = mailGoogleDefinition.create({
      env: pushEnv,
      now: () => Date.now(),
      routeFor: () => ({ model: "none" }),
      fetch: async (input, init) => {
        const url = new URL(
          String(input instanceof Request ? input.url : input)
        );
        return url.pathname.endsWith("/history")
          ? new Response(null, { status: 500 })
          : gmailFetch(input, init);
      },
      vendorCalls: { ...vendorCalls, attempts: 1 },
    });
    await takePing(ping(person.address));
    expect(world.checked).not.toContain(replyWatch);
    const row = await rowOf(person.userId);
    expect(row?.historyId).toBe("100");
    expect(row?.readAt).toBeNull();
    // The mailbox is let go whatever the look came to.
    expect(row?.lookingUntil).toBeNull();
  });

  it("keeps one look in flight per mailbox: a ping during a slow look owes a trailing look, never a second read at once (R7-5)", async () => {
    const person = await aPerson();
    await watched(person);
    await aReplyWatch(person);
    // Slower than the debounce window, so the window alone would let a second look start.
    world.gmail.historyMs = 400;
    const first = takePing(ping(person.address));
    await sleep(320);
    world.gmail.mail = [firstMail, { ...firstMail, id: "m2", counter: 125 }];
    world.gmail.counter = "125";
    await takePing(ping(person.address, "125"));
    await first;
    expect(world.gmail.historyMostInFlight).toBe(1);
    expect(
      world.gmail.calls.filter((call) => call === "GET /history")
    ).toHaveLength(2);
    expect(world.checked).toHaveLength(2);
  });

  it("brings forward only the followed orders whose store's own domain sent the mail", async () => {
    const person = await aPerson();
    await watched(person);
    const amazon = await anOrder(person, "amazon", "US");
    const flipkart = await anOrder(person, "flipkart", "IN");
    world.gmail.mail = [
      {
        id: "o1",
        counter: 112,
        from: '"Amazon.com" <shipment-tracking@amazon.com>',
        subject: "Your package has shipped",
      },
    ];
    await takePing(ping(person.address));
    expect(await lookOf(amazon.id)).toBeLessThanOrEqual(Date.now());
    expect(await lookOf(flipkart.id)).toBe(flipkart.later.getTime());
  });

  it("marks help owed when the batch holds a bill, and hands filing the batch in memory (R7-4)", async () => {
    const person = await aPerson();
    await watched(person);
    await helpedIn(person);
    // Made at the watch's start: help reads once, then the looks keep it.
    await database
      .update(mailPushWatches)
      .set({ helpOwedAt: null })
      .where(eq(mailPushWatches.userId, person.userId));
    world.gmail.mail = [firstMail, billMail];
    const before = Date.now();
    await takePing(ping(person.address));
    // Nothing else waits on the mailbox: help and filing alone make the look read it.
    expect(world.gmail.calls).toEqual([
      "GET /history",
      "GET /messages/m1",
      "GET /messages/b1",
    ]);
    expect(world.filed).toEqual([["m1", "b1"]]);
    expect(
      (await rowOf(person.userId))?.helpOwedAt?.getTime()
    ).toBeGreaterThanOrEqual(before);
  });

  it("owes help nothing for a batch with no bill in it", async () => {
    const person = await aPerson();
    await watched(person);
    await helpedIn(person);
    await database
      .update(mailPushWatches)
      .set({ helpOwedAt: null })
      .where(eq(mailPushWatches.userId, person.userId));
    await takePing(ping(person.address));
    expect(world.filed).toEqual([["m1"]]);
    expect((await rowOf(person.userId))?.helpOwedAt).toBeNull();
  });

  it("reads nothing for help that may not be offered now, and owes it a read of its own instead", async () => {
    const person = await aPerson();
    await watched(person);
    await helpedIn(person, "drop");
    await database
      .update(mailPushWatches)
      .set({ helpOwedAt: null })
      .where(eq(mailPushWatches.userId, person.userId));
    await takePing(ping(person.address));
    expect(world.gmail.calls).toEqual([]);
    expect(world.filed).toEqual([]);
    expect((await rowOf(person.userId))?.helpOwedAt).not.toBeNull();
  });

  it("owes help one read of its own when a watch starts: what came before it is in no batch", async () => {
    const person = await aPerson();
    const before = Date.now();
    await watched(person);
    expect(
      (await rowOf(person.userId))?.helpOwedAt?.getTime()
    ).toBeGreaterThanOrEqual(before);
  });

  it("keeps the counter the looks read through when the watch is renewed (R7-8)", async () => {
    const person = await aPerson();
    await watched(person);
    await aReplyWatch(person);
    await takePing(ping(person.address));
    expect((await rowOf(person.userId))?.historyId).toBe("120");
    await database
      .update(mailPushWatches)
      .set({ renewedAt: new Date(Date.now() - 25 * 3_600_000) })
      .where(eq(mailPushWatches.userId, person.userId));
    world.gmail.address = person.address;
    // Google's renewal answers with its own newer counter, 100 here; mail since 120 is not skipped.
    await renewMailPush();
    const row = await rowOf(person.userId);
    expect(row?.renewedAt.getTime()).toBeGreaterThan(Date.now() - 60_000);
    expect(row?.historyId).toBe("120");
  });

  it("reads a mailbox no look has read for six hours, and no other (the safety read, R7-6)", async () => {
    // Every mailbox earlier tests watched was read just now, so only this test's stale one is due.
    await database.update(mailPushWatches).set({ readAt: new Date() });
    const stale = await aPerson();
    await watched(stale);
    const staleWatch = await aReplyWatch(stale);
    const fresh = await aPerson();
    await watched(fresh);
    await aReplyWatch(fresh);
    await database
      .update(mailPushWatches)
      .set({ readAt: new Date(Date.now() - 7 * 3_600_000) })
      .where(eq(mailPushWatches.userId, stale.userId));
    await database
      .update(mailPushWatches)
      .set({ readAt: new Date(Date.now() - 3_600_000) })
      .where(eq(mailPushWatches.userId, fresh.userId));
    world.gmail.calls.length = 0;
    const looked = await safetyLooks();
    expect(looked).toBe(1);
    expect(world.checked).toEqual([staleWatch]);
    expect(
      world.gmail.calls.filter((call) => call === "GET /history")
    ).toHaveLength(1);
    expect((await rowOf(stale.userId))?.readAt?.getTime()).toBeGreaterThan(
      Date.now() - 60_000
    );
    expect(
      world.metrics.some(
        ({ name, labels }) =>
          name === "mail_push.look" &&
          labels.via === "safety" &&
          labels.outcome === "looked"
      )
    ).toBe(true);
  });

  it("takes no safety read with the switch off", async () => {
    await database.update(mailPushWatches).set({ readAt: null });
    const person = await aPerson();
    await watched(person);
    await aReplyWatch(person);
    world.pushOn = false;
    world.gmail.calls.length = 0;
    expect(await safetyLooks()).toBe(0);
    expect(world.gmail.calls).toEqual([]);
  });

  // SAF42's look held by a pause read nothing and was counted nowhere: it is counted as paused.
  it("reads nothing of a paused account's mailbox, and counts the look as paused (SAF42)", async () => {
    await database.update(mailPushWatches).set({ readAt: new Date() });
    const paused = await aPerson();
    await watched(paused);
    await aReplyWatch(paused);
    await database
      .update(mailPushWatches)
      .set({ readAt: new Date(Date.now() - 7 * 3_600_000) })
      .where(eq(mailPushWatches.userId, paused.userId));
    await database.execute(
      sql`INSERT INTO account_pauses (user_id, paused_from_channel, paused_from_subject) VALUES (${paused.userId}, 'telegram', 'the chat that paused it')`
    );
    world.gmail.calls.length = 0;
    world.metrics.length = 0;
    await safetyLooks();
    expect(world.gmail.calls).toEqual([]);
    expect(
      world.metrics.some(
        ({ name, labels }) =>
          name === "mail_push.look" && labels.outcome === "paused"
      )
    ).toBe(true);
  });
});

/** The plane the looks read, as the composition hands it over. */
async function planeOf() {
  return (await productionComposition.source.effective()).plane;
}

/** Whether a consumer at `counter` reads nothing on its poll now, as every consumer asks it. */
async function covered(userId: string, counter: string) {
  return coveredBy(
    await pushedMailboxOf(userId, await planeOf()),
    counter,
    Date.now()
  );
}

const day = 24 * 3_600_000;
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
/** Midnight UTC, `days` from today, and the day as a bill names it ("6 December"). */
const midnightIn = (days: number) => {
  const today = new Date();
  return (
    Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()) +
    days * day
  );
};
const named = (at: number) =>
  `${String(new Date(at).getUTCDate())} ${monthNames[new Date(at).getUTCMonth()] ?? ""}`;

describe("round 7's cold check: the cover fails closed, a read keeps it, help keeps later bills", () => {
  it("keeps every consumer covered through a look that read no new mail, and serves them the next batch from the last hand-out", async () => {
    const person = await aPerson();
    await watched(person);
    const replyWatch = await aReplyWatch(person);
    await takePing(ping(person.address));
    expect((await rowOf(person.userId))?.historyId).toBe("120");
    // They read a mail: the mailbox's counter moves and nothing is added.
    world.gmail.counter = "130";
    await sleep(300);
    await takePing(ping(person.address, "130"));
    const read = await rowOf(person.userId);
    expect(read?.historyId).toBe("130");
    expect(read?.handedThrough).toBe("120");
    // A consumer that had the first batch, through 120, reads nothing on its poll.
    expect(await covered(person.userId, "120")).toBe(true);
    expect(await covered(person.userId, "119")).toBe(false);
    // The next mail's batch still serves it: from the hand-out, with only the new mail.
    world.gmail.mail = [firstMail, { ...firstMail, id: "m2", counter: 135 }];
    world.gmail.counter = "135";
    world.batches.clear();
    await sleep(300);
    await takePing(ping(person.address, "135"));
    expect(world.batches.get(replyWatch)?.from).toBe("120");
    expect(world.batches.get(replyWatch)?.mail.map(({ id }) => id)).toEqual([
      "m2",
    ]);
    expect((await rowOf(person.userId))?.handedThrough).toBeNull();
  });

  it("owes a look for a ping past the hour's cap, covers nobody meanwhile, and the hourly sweep takes it", async () => {
    const person = await aPerson();
    await watched(person);
    const replyWatch = await aReplyWatch(person);
    await takePing(ping(person.address));
    expect(await covered(person.userId, "120")).toBe(true);
    await database
      .update(mailPushWatches)
      .set({ looksInHour: 40, looksHourStart: new Date() })
      .where(eq(mailPushWatches.userId, person.userId));
    world.gmail.mail = [firstMail, { ...firstMail, id: "m2", counter: 125 }];
    world.gmail.counter = "125";
    world.checked.length = 0;
    world.gmail.calls.length = 0;
    await sleep(300);
    await takePing(ping(person.address, "125"));
    // Past the cap: no look, and never dropped.
    expect(world.gmail.calls).toEqual([]);
    expect((await rowOf(person.userId))?.lookOwed).toBe(true);
    expect(await covered(person.userId, "120")).toBe(false);
    // The hour ends; nothing else takes it, so the hourly sweep does.
    await database
      .update(mailPushWatches)
      .set({ lookOwed: false })
      .where(ne(mailPushWatches.userId, person.userId));
    await database
      .update(mailPushWatches)
      .set({ looksHourStart: new Date(Date.now() - 2 * 3_600_000) })
      .where(eq(mailPushWatches.userId, person.userId));
    expect(await owedLooks()).toBe(1);
    expect(world.checked).toEqual([replyWatch]);
    expect(world.gmail.calls).toEqual(["GET /history", "GET /messages/m2"]);
    expect((await rowOf(person.userId))?.lookOwed).toBe(false);
    expect(await covered(person.userId, "125")).toBe(true);
  });

  it("keeps taking the looks pings owe while they keep owing one, past three trailing looks", async () => {
    const person = await aPerson();
    await watched(person);
    await aReplyWatch(person);
    // Each read is slow, and a ping comes during each of the first five: each owes a look after it.
    world.gmail.historyMs = 100;
    const owing: Promise<void>[] = [];
    let pingsLeft = 5;
    const port = mailGoogleDefinition.create({
      env: pushEnv,
      now: () => Date.now(),
      routeFor: () => ({ model: "none" }),
      fetch: async (input, init) => {
        const url = new URL(
          String(input instanceof Request ? input.url : input)
        );
        if (url.pathname.endsWith("/history") && pingsLeft > 0) {
          pingsLeft -= 1;
          owing.push(
            sleep(30).then(() => takePing(ping(person.address, "120")))
          );
        }
        return gmailFetch(input, init);
      },
    });
    world.port = port;
    await takePing(ping(person.address));
    await Promise.all(owing);
    expect(
      world.gmail.calls.filter((call) => call === "GET /history")
    ).toHaveLength(6);
    expect((await rowOf(person.userId))?.lookOwed).toBe(false);
  });

  it("covers nobody after a push look that failed, until a look reads the mailbox through", async () => {
    const person = await aPerson();
    await watched(person);
    await aReplyWatch(person);
    await takePing(ping(person.address));
    expect(await covered(person.userId, "120")).toBe(true);
    world.port = mailGoogleDefinition.create({
      env: pushEnv,
      now: () => Date.now(),
      routeFor: () => ({ model: "none" }),
      fetch: async (input, init) => {
        const url = new URL(
          String(input instanceof Request ? input.url : input)
        );
        return url.pathname.endsWith("/history")
          ? new Response(null, { status: 500 })
          : gmailFetch(input, init);
      },
      vendorCalls: { ...vendorCalls, attempts: 1 },
    });
    world.gmail.mail = [firstMail, { ...firstMail, id: "m2", counter: 125 }];
    world.gmail.counter = "125";
    await sleep(300);
    await takePing(ping(person.address, "125"));
    // The mail it announced is unread: a consumer at 120 must read on its own.
    expect(await covered(person.userId, "120")).toBe(false);
  });

  it("ends the cover until a ping comes where a safety read finds mail no ping announced, and counts it", async () => {
    // Every mailbox earlier tests watched was read just now, so only this test's is due.
    await database.update(mailPushWatches).set({ readAt: new Date() });
    const person = await aPerson();
    await watched(person);
    const replyWatch = await aReplyWatch(person);
    await takePing(ping(person.address));
    expect(
      wakesWithinSeconds(
        await pushedMailboxOf(person.userId, await planeOf()),
        Date.now()
      )
    ).toBe(true);
    // Eight hours with no ping, though a mail came in three hours ago.
    await database
      .update(mailPushWatches)
      .set({
        readAt: new Date(Date.now() - 7 * 3_600_000),
        pingedAt: new Date(Date.now() - 8 * 3_600_000),
      })
      .where(eq(mailPushWatches.userId, person.userId));
    world.gmail.mail = [
      firstMail,
      {
        ...firstMail,
        id: "m2",
        counter: 125,
        receivedAt: Date.now() - 3 * 3_600_000,
      },
    ];
    world.gmail.counter = "125";
    world.checked.length = 0;
    world.metrics.length = 0;
    expect(await safetyLooks()).toBe(1);
    // The mail still goes to what waits on it.
    expect(world.checked).toEqual([replyWatch]);
    expect((await rowOf(person.userId))?.pingedAt).toBeNull();
    expect(
      world.metrics.filter(({ name }) => name === "mail_push.missed")
    ).toHaveLength(1);
    expect(await covered(person.userId, "125")).toBe(false);
    // Nothing tells the model a mail wakes the watch in seconds while its pushes do not come.
    expect(
      wakesWithinSeconds(
        await pushedMailboxOf(person.userId, await planeOf()),
        Date.now()
      )
    ).toBe(false);
    // A ping comes: its pushes come again.
    world.gmail.counter = "126";
    await sleep(300);
    await takePing(ping(person.address, "126"));
    expect((await rowOf(person.userId))?.pingedAt).not.toBeNull();
    expect(await covered(person.userId, "125")).toBe(true);
  });

  it("covers a new watch's mailbox only once a ping proved its pushes come", async () => {
    const person = await aPerson();
    await watched(person);
    await aReplyWatch(person);
    const pushed = await pushedMailboxOf(person.userId, await planeOf());
    expect(pushed?.pushesCome).toBe(false);
    expect(wakesWithinSeconds(pushed, Date.now())).toBe(false);
    await takePing(ping(person.address));
    expect(await covered(person.userId, "120")).toBe(true);
  });

  it("hands the sweep's owed looks back in its tally", async () => {
    await database
      .update(mailPushWatches)
      .set({ lookOwed: false, readAt: new Date() });
    world.doorOpen = true;
    const swept = await sweepMailPush();
    expect(swept.owed).toBe(0);
  });

  it("owes help a read for the day a bill due past its week comes inside it, and never puts off one owed sooner", async () => {
    const person = await aPerson();
    await watched(person);
    await helpedIn(person);
    await database
      .update(mailPushWatches)
      .set({ helpOwedAt: null })
      .where(eq(mailPushWatches.userId, person.userId));
    world.gmail.mail = [
      firstMail,
      {
        id: "b9",
        counter: 116,
        from: '"Phone Co" <billing@phone.test.invalid>',
        subject: "Your phone bill is ready",
        snippet: `Your bill of $42.10 is due on ${named(midnightIn(9))}. Pay by then.`,
      },
    ];
    await takePing(ping(person.address));
    // Nine days out: inside help's week from midnight two days on, in their zone (UTC here).
    expect((await rowOf(person.userId))?.helpOwedAt?.getTime()).toBe(
      midnightIn(2)
    );
    // A read owed sooner stands, whatever a later look finds.
    const sooner = new Date(Date.now() - 1000);
    await database
      .update(mailPushWatches)
      .set({ helpOwedAt: sooner })
      .where(eq(mailPushWatches.userId, person.userId));
    world.gmail.mail = [
      ...world.gmail.mail,
      {
        id: "b10",
        counter: 125,
        from: '"Water Co" <billing@water.test.invalid>',
        subject: "Your water bill is ready",
        snippet: `Your bill of $18.00 is due on ${named(midnightIn(10))}. Pay by then.`,
      },
    ];
    world.gmail.counter = "125";
    await sleep(300);
    await takePing(ping(person.address, "125"));
    expect((await rowOf(person.userId))?.helpOwedAt?.getTime()).toBe(
      sooner.getTime()
    );
  });
});

describe("a watch's life (GPU7)", () => {
  it("starts only for Google that reads mail, with the switch on", async () => {
    const person = await aPerson();
    world.gmail.address = person.address;
    const base = {
      userId: person.userId,
      account: "primary",
      market: "us",
      subjectHash: "f".repeat(64),
    };
    expect(
      await startMailPush({
        ...base,
        rowKey: "microsoft",
        abilities: ["mail.read"],
      })
    ).toBe("not_google");
    expect(
      await startMailPush({
        ...base,
        rowKey: "google",
        abilities: ["calendar.read"],
      })
    ).toBe("no_read");
    world.pushOn = false;
    expect(
      await startMailPush({
        ...base,
        rowKey: "google",
        abilities: ["mail.read"],
      })
    ).toBe("off");
    expect(world.gmail.calls).toEqual([]);
    world.pushOn = true;
    expect(
      await startMailPush({
        ...base,
        rowKey: "google",
        abilities: ["mail.read"],
      })
    ).toBe("started");
    expect(world.gmail.calls).toEqual(["GET /profile", "POST /watch"]);
    const [row] = await database
      .select()
      .from(mailPushWatches)
      .where(eq(mailPushWatches.userId, person.userId));
    expect(row?.addressHash).toBe(mailboxHashOf(person.address));
    expect(JSON.stringify(row)).not.toContain(person.address);
  });

  it("starts when a connection comes in, and only for Google with the switch on", async () => {
    const person = await aPerson();
    world.gmail.address = person.address;
    const released = {
      provider: "google",
      account: "primary",
      rowKey: "google",
      renamed: false,
      subjectHash: "f".repeat(64),
      market: "us",
      abilities: ["mail.read", "calendar.read"],
    };
    const held = (extra: { readonly abilities?: readonly string[] }) =>
      // SAFETY: a made-up held row; its release stands in above.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only what the release reads.
      ({ userId: person.userId, released: { ...released, ...extra } }) as never;
    world.pushOn = false;
    await releaseConfirmedGrant(held({}), new Date());
    await sleep(50);
    expect(world.gmail.calls).toEqual([]);
    world.pushOn = true;
    await releaseConfirmedGrant(
      held({ abilities: ["calendar.read"] }),
      new Date()
    );
    await sleep(50);
    expect(world.gmail.calls).toEqual([]);
    await releaseConfirmedGrant(held({}), new Date());
    await vi.waitFor(() => {
      expect(world.gmail.calls).toEqual(["GET /profile", "POST /watch"]);
    });
  });

  it("puts the service on the ledger's connected row in the clear, so Google's connections can be counted (WD17)", async () => {
    const person = await aPerson();
    world.pushOn = false;
    const released = {
      provider: "google",
      account: "primary",
      rowKey: "google",
      renamed: false,
      subjectHash: "f".repeat(64),
      market: "us",
      abilities: ["calendar.read"],
    };
    // SAFETY: a made-up held row; its release stands in above.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only what the release reads.
    const held = { userId: person.userId, released } as never;
    await releaseConfirmedGrant(held, new Date());
    await vi.waitFor(() => {
      expect(
        world.recorded.filter((event) => event.type === "connector.connected")
      ).toEqual([expect.objectContaining({ adapter: "google" })]);
    });
  });

  it("renews a day after its last renewal, and drops a lapsed one", async () => {
    const person = await aPerson();
    await watched(person);
    await database
      .update(mailPushWatches)
      .set({ renewedAt: new Date(Date.now() - 25 * 3_600_000) })
      .where(eq(mailPushWatches.userId, person.userId));
    const lapsed = await aPerson({ status: "lapsed" });
    await database.insert(mailPushWatches).values({
      userId: lapsed.userId,
      provider: "google",
      addressHash: mailboxHashOf(lapsed.address),
      market: "us",
      historyId: "1",
      expiresAt: new Date(Date.now() + 3_600_000),
      renewedAt: new Date(),
    });
    world.gmail.address = person.address;
    const tally = await renewMailPush();
    expect(tally.renewed).toBeGreaterThanOrEqual(1);
    const kept = await database
      .select({
        userId: mailPushWatches.userId,
        renewedAt: mailPushWatches.renewedAt,
      })
      .from(mailPushWatches);
    expect(kept.some((row) => row.userId === lapsed.userId)).toBe(false);
    const mine = kept.find((row) => row.userId === person.userId);
    expect(mine?.renewedAt.getTime()).toBeGreaterThan(Date.now() - 60_000);
  });

  it("starts a watch for a connection made before push, and ends watches where the switch went off", async () => {
    const before = await aPerson();
    world.gmail.address = before.address;
    await renewMailPush();
    const [started] = await database
      .select()
      .from(mailPushWatches)
      .where(eq(mailPushWatches.userId, before.userId));
    expect(started?.addressHash).toBe(mailboxHashOf(before.address));
    world.doorOpen = true;
    world.pushOn = false;
    await renewMailPush();
    expect(await database.select().from(mailPushWatches)).toEqual([]);
  });

  it("stops at Google before a disconnect deletes the rows, and not where another of ours shares it", async () => {
    const shared = "pair@push.test.invalid";
    const first = await aPerson({ address: shared });
    const second = await aPerson({ address: shared });
    await watched(first);
    await watched(second);
    await stopMailPushFor({ userId: first.userId });
    expect(world.gmail.calls).toEqual([]);
    await stopMailPushFor({ userId: second.userId });
    expect(world.gmail.calls).toEqual(["POST /stop"]);
    expect(
      await database
        .select()
        .from(mailPushWatches)
        .where(eq(mailPushWatches.addressHash, mailboxHashOf(shared)))
    ).toEqual([]);
  });

  it("stops on a disconnect and on an erasure, through the one disconnect path", async () => {
    /* oxlint-disable eslint/no-await-in-loop -- One after the other, each from its own start. */
    for (const reason of ["asked", "erased"] as const) {
      const person = await aPerson();
      await watched(person);
      await disconnectAccounts({
        userId: person.userId,
        subjectHash: undefined,
        reason,
        provider: reason === "asked" ? "google" : undefined,
      });
      expect(world.gmail.calls[0]).toBe("POST /stop");
      world.gmail.calls.length = 0;
      expect(
        await database
          .select()
          .from(mailPushWatches)
          .where(eq(mailPushWatches.userId, person.userId))
      ).toEqual([]);
    }
    /* oxlint-enable eslint/no-await-in-loop */
  });

  it("drops what a turn of theirs kept of a calendar or a mailbox with the account (SXS2-S1-1)", async () => {
    const person = await aPerson();
    await disconnectAccounts({
      userId: person.userId,
      subjectHash: "e".repeat(64),
      reason: "asked",
      provider: "google",
    });
    expect(world.forgot).toEqual([
      ["e".repeat(64), "disconnect", ["calendar", "mail"]],
    ]);
    world.forgot.length = 0;
    // An account whose provider keeps no calendar or mailbox here drops nothing.
    await disconnectAccounts({
      userId: person.userId,
      subjectHash: "e".repeat(64),
      reason: "asked",
      provider: "hubspot",
    });
    expect(world.forgot).toEqual([]);
  });

  it("goes with the connection row (a cascade)", async () => {
    const person = await aPerson();
    await watched(person);
    await database
      .delete(connectorAccounts)
      .where(eq(connectorAccounts.userId, person.userId));
    expect(
      await database
        .select()
        .from(mailPushWatches)
        .where(eq(mailPushWatches.userId, person.userId))
    ).toEqual([]);
  });
});
