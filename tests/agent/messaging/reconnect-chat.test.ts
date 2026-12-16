/**
 * The reconnect line, inside the one reply (the founder's choice of 2026-11-24, decisions GPU13 to
 * GPU18, retiring RH10's day-6 message): nothing speaks first about a connection; the reply that
 * needs Google carries one short line with a fresh link, after its answer, once a consent window
 * while the sign-in runs out within a day and on every turn once it has lapsed; never in a group
 * room (GR4), and never without an address a phone can open. Help nobody asked for still goes to
 * the person's own chat (finding 137). Real SQL on PGlite; made-up people, chats and accounts. The
 * send itself stands in at `sendOwed`, whose riding is tested in `core/turn/tests/send-budget`.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import * as Database from "@db";
import { connectorAccounts, connectorAttempts } from "@db/schema/connectors";
import { monitors } from "@db/schema/monitors";
import { connectorConsents } from "@db/schema/reconnect";
import { workspaceMemberships, workspaces } from "@db/schema/workspaces";
import type * as Settings from "@config/settings";
import type * as Connectors from "@db/services/connectors";
import {
  ensureConversation,
  provisionChannelIdentity,
  storeInboundMessage,
} from "@db/services/messaging";
import { latestDirectConversationOf } from "@db/services/proactive-help";
import { createMonitor } from "@db/services/monitors";
import { noteConsent } from "@db/services/reconnect";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { applyTreeSchema } from "../../helpers/living-world";

interface Seen {
  sends: {
    key: string;
    bubbles: readonly string[];
    ride?: string;
    place?: string;
  }[];
  origin: string | undefined;
  lapsed: Set<string>;
}
const seen = vi.hoisted((): Seen => ({
  sends: [],
  origin: "https://connect.example.test",
  lapsed: new Set(),
}));
/**
 * When the Google app was published (CBT13). The cases before the last block read a grant made
 * while it was in Testing, so the moment stands a day ahead of every consent there; the last block
 * moves it to read grants made after it.
 */
const google = vi.hoisted(() => ({ publishedAt: "" }));

vi.mock("@config/settings", async (importOriginal) => {
  const real = await importOriginal<typeof Settings>();
  return {
    ...real,
    googleTesting: {
      ...real.googleTesting,
      get publishedAt() {
        return google.publishedAt;
      },
    },
  };
});

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: { effective: async () => ({ plane, signoffs: [] }) },
      telemetry: { metric: () => undefined, newTraceId: () => "b".repeat(32) },
    },
  };
});
vi.mock("@shared/environment/origin", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  publicConnectOrigin: () => seen.origin,
}));
vi.mock("@agent/lib/messaging/delivery", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendOwed: (input: Seen["sends"][number]) => {
    seen.sends.push(input);
    return Promise.resolve(input.ride === undefined ? "landed" : "deferred");
  },
}));
// A sealed row needs the deployment's key to open: its read stands in, by the same row's state.
vi.mock("@db/services/connectors", async (importOriginal) => {
  const real = await importOriginal<typeof Connectors>();
  return {
    ...real,
    readConnectorAccount: (userId: string) =>
      Promise.resolve({
        account: "primary",
        abilities: ["mail.read", "calendar.read"],
        status: seen.lapsed.has(userId) ? "lapsed" : "active",
        market: "us",
        subjectHash: "f".repeat(64),
        accessToken: "ya29.fake",
        accessExpiresAt: Date.now() + 3_600_000,
      }),
  };
});

const client = new PGlite();
const database = drizzle(client);
const { reconnectLine } = await import("@agent/lib/google-workspace/reconnect");
const { connectionLacks } = await import("@agent/lib/google-workspace/client");

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
afterAll(async () => {
  await client.close();
});
const dayMs = 24 * 3_600_000;

beforeEach(() => {
  seen.sends.length = 0;
  seen.origin = "https://connect.example.test";
  google.publishedAt = new Date(Date.now() + dayMs).toISOString();
});

let count = 0;

async function said(conversationId: string, words: string) {
  count += 1;
  await storeInboundMessage(database, {
    conversationId,
    channel: "telegram",
    providerEventId: `telegram:latest-${String(count)}`,
    providerMessageId: `m-latest-${String(count)}`,
    body: words,
  });
}

async function aPerson(
  options: {
    readonly agreedDaysAgo?: number;
    readonly status?: "active" | "lapsed";
  } = {}
) {
  count += 1;
  const externalId = String(96_000 + count);
  const { identity } = await provisionChannelIdentity(database, {
    channel: "telegram",
    externalId,
    market: "us",
    method: "channel_sender",
    syntheticEmail: `latest-${externalId}@channel.invalid`,
  });
  const direct = await ensureConversation(database, {
    channel: "telegram",
    providerConversationId: externalId,
    userId: identity.userId,
    market: "us",
  });
  await database.insert(connectorAccounts).values({
    userId: identity.userId,
    provider: "google",
    subjectHash: "f".repeat(64),
    market: "us",
    abilities: ["mail.read", "calendar.read", "mail.draft"],
    sealedKey: "sealed",
    sealedAccess: "sealed",
    accessExpiresAt: new Date(Date.now() + 3_600_000),
    status: options.status ?? "active",
  });
  if (options.status === "lapsed") seen.lapsed.add(identity.userId);
  await noteConsent({
    userId: identity.userId,
    provider: "google",
    at: new Date(Date.now() - (options.agreedDaysAgo ?? 6.5) * dayMs),
  });
  return { userId: identity.userId, externalId, direct };
}

/** A turn of theirs, in their own chat or in a room. */
function turnOf(
  person: Awaited<ReturnType<typeof aPerson>>,
  options: { readonly inGroup?: boolean; readonly turn?: string } = {}
) {
  count += 1;
  return {
    current: messagingAuth({
      userId: person.userId,
      channel: "telegram",
      conversationId: person.direct,
      conversation: { channel: "telegram", conversationId: person.externalId },
      market: "us",
      route: "tools",
      turnKey: options.turn ?? `turn-${String(count)}`,
      inboundId: BigInt(count),
      subjectHash: "f".repeat(64),
      inGroup: options.inGroup,
    }),
    initiator: null,
  };
}

/** A tool's context, as far as a connection's check reads it: the session's auth and a signal. */
function contextOf(auth: ReturnType<typeof turnOf>) {
  const context = {
    session: { auth },
    abortSignal: new AbortController().signal,
  };
  // SAFETY: `connectionLacks` reads only the session's auth and the signal, both real here.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The rest of a session is unread.
  return context as unknown as Parameters<typeof connectionLacks>[0];
}

describe("nothing speaks first about a connection (GPU13)", () => {
  it("has no schedule and no route case for a heads-up any more", () => {
    expect(existsSync("agent/schedules/reconnect-nudge.ts")).toBe(false);
    const ops = readFileSync("agent/channels/messaging-ops.ts", "utf8");
    expect(ops).not.toContain('case "reconnect"');
    expect(ops).not.toContain("nudgeReconnects");
  });
});

describe("the line inside the reply that needs Google (GPU14 to GPU17)", () => {
  it("at day 6.5 rides after the answer, with a fresh link, once a window", async () => {
    const person = await aPerson();
    const auth = turnOf(person);
    expect(
      await reconnectLine({
        auth,
        userId: person.userId,
        provider: "google",
        state: "soon",
      })
    ).toBe("rode");
    expect(seen.sends).toHaveLength(1);
    const [line] = seen.sends;
    expect(line?.ride).toBe("turn");
    expect(line?.place).toBe("after");
    expect(line?.bubbles[0]).toMatch(
      /^Your Google connection runs out within a day\. Reconnect here to keep it going: https:\/\/connect\.example\.test\/connect\/link\/[\w-]+\nGoogle will say it hasn't verified UltraAgent yet: tap Advanced, then Go to UltraAgent \(unsafe\), and tick every box\.$/u
    );
    // The link goes to Google's unverified screen, so the line says what to tap there (OB-4).
    expect(line?.bubbles[0]).toContain("tick every box");
    // The same window, another turn: nothing more.
    expect(
      await reconnectLine({
        auth: turnOf(person),
        userId: person.userId,
        provider: "google",
        state: "soon",
      })
    ).toBeUndefined();
    expect(seen.sends).toHaveLength(1);
  });

  it("asks the fresh link for everything the account allows", async () => {
    const person = await aPerson();
    await reconnectLine({
      auth: turnOf(person),
      userId: person.userId,
      provider: "google",
      state: "soon",
    });
    const [attempt] = await database
      .select({ abilities: connectorAttempts.abilities })
      .from(connectorAttempts)
      .where(eq(connectorAttempts.userId, person.userId));
    expect([...(attempt?.abilities ?? [])].toSorted()).toEqual(
      ["calendar.read", "mail.draft", "mail.read"].toSorted()
    );
  });

  it("says nothing on a sign-in with days to run", async () => {
    const person = await aPerson({ agreedDaysAgo: 2 });
    expect(
      await reconnectLine({
        auth: turnOf(person),
        userId: person.userId,
        provider: "google",
        state: "soon",
      })
    ).toBeUndefined();
    expect(seen.sends).toEqual([]);
  });

  it("says it once when two turns ask at once", async () => {
    const person = await aPerson();
    const outcomes = await Promise.all(
      [1, 2].map(() =>
        reconnectLine({
          auth: turnOf(person),
          userId: person.userId,
          provider: "google",
          state: "soon",
        })
      )
    );
    expect(outcomes.filter((outcome) => outcome === "rode")).toHaveLength(1);
    expect(seen.sends).toHaveLength(1);
  });

  it("on a lapsed account goes on every turn that needs it, and the model is told it is there", async () => {
    const person = await aPerson({ status: "lapsed", agreedDaysAgo: 8 });
    for (const turn of ["lapsed-1", "lapsed-2"]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One turn after the other.
      const words = await connectionLacks(
        contextOf(turnOf(person, { turn })),
        "google",
        ["mail.read"],
        "read their inbox"
      );
      expect(words).toContain("already in your reply");
      expect(words).not.toContain("google-connect");
    }
    expect(seen.sends.map(({ bubbles }) => bubbles[0])).toEqual([
      expect.stringMatching(
        /^Your Google connection has lapsed\. Reconnect here: https:\/\//u
      ),
      expect.stringMatching(
        /^Your Google connection has lapsed\. Reconnect here: https:\/\//u
      ),
    ]);
  });

  it("on a second Google call in the same turn, tells the model the line is there and sends no second one", async () => {
    const person = await aPerson({ status: "lapsed", agreedDaysAgo: 8 });
    for (const [ability, what] of [
      ["mail.read", "read their inbox"],
      ["calendar.read", "read their calendar"],
    ] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Two calls in one turn, in order.
      const words = await connectionLacks(
        contextOf(turnOf(person, { turn: "lapsed-twice" })),
        "google",
        [ability],
        what
      );
      expect(words).toContain("already in your reply");
      expect(words).not.toContain("google-connect");
    }
    expect(seen.sends).toHaveLength(1);
  });

  it("never goes into a group room, where the lapsed words stay as they were", async () => {
    const person = await aPerson({ status: "lapsed", agreedDaysAgo: 8 });
    const words = await connectionLacks(
      contextOf(turnOf(person, { inGroup: true })),
      "google",
      ["mail.read"],
      "read their inbox"
    );
    expect(words).toContain("google-connect");
    expect(seen.sends).toEqual([]);
    const soon = await aPerson();
    expect(
      await reconnectLine({
        auth: turnOf(soon, { inGroup: true }),
        userId: soon.userId,
        provider: "google",
        state: "soon",
      })
    ).toBeUndefined();
    expect(seen.sends).toEqual([]);
  });

  it("sends no line with no address a phone can open, and the lapsed words stay as they were", async () => {
    seen.origin = undefined;
    const person = await aPerson({ status: "lapsed", agreedDaysAgo: 8 });
    const words = await connectionLacks(
      contextOf(turnOf(person)),
      "google",
      ["mail.read"],
      "read their inbox"
    );
    expect(words).toContain("google-connect");
    expect(seen.sends).toEqual([]);
    const [consent] = await database
      .select({ nudgedAt: connectorConsents.nudgedAt })
      .from(connectorConsents)
      .where(eq(connectorConsents.userId, person.userId));
    expect(consent?.nudgedAt).toBeNull();
  });
});

describe("the line names the errand a lapse would cost them (ae-r2, AE61)", () => {
  /** An errand watch of theirs, as a send that asked IndiGo something made it. */
  async function anErrand(userId: string, status: "active" | "paused") {
    const workspaceId = `w-${userId}`;
    await database.insert(workspaces).values({ id: workspaceId });
    await database
      .insert(workspaceMemberships)
      .values({ workspaceId, userId, role: "owner" });
    const parties = [
      { address: "customer.relations@goindigo.in", role: "to" as const },
      { address: "support@booking.com", role: "cc" as const },
    ];
    const made = await createMonitor(database, {
      id: randomUUID(),
      scope: { userId, workspaceId },
      market: "us",
      conversationChannel: "telegram",
      conversationId: "c-errand",
      label: "Replies: Connection at Delhi",
      target: {
        kind: "reply",
        from: "customer.relations@goindigo.in",
        threadId: "thread-ours",
        mailbox: "google",
        errand: {
          ours: ["<CAErrand-line@mail.gmail.com>"],
          parties,
          sentAt: Date.now() - dayMs,
        },
      },
      state: { reply: { since: Date.now() - dayMs, seen: [] } },
      host: undefined,
      everyMinutes: 15,
      fasterAgreed: true,
      afterHit: "keep",
      offer: "none",
      nextCheckAt: Date.now(),
      expiresAt: Date.now() + 30 * dayMs,
      now: Date.now() - dayMs,
    });
    if (made.outcome !== "created") throw new Error("no watch");
    if (status === "paused") {
      await database
        .update(monitors)
        .set({ status })
        .where(eq(monitors.id, made.monitor.id));
    }
  }

  it("on a lapsed account with a parked errand, says whose answer it would miss, in the same one line", async () => {
    const person = await aPerson({ status: "lapsed", agreedDaysAgo: 8 });
    await anErrand(person.userId, "paused");
    await connectionLacks(
      contextOf(turnOf(person)),
      "google",
      ["mail.read"],
      "read their inbox"
    );
    expect(seen.sends.map(({ bubbles }) => bubbles)).toEqual([
      [
        expect.stringMatching(
          /^Your Google connection has lapsed, so I can't see Goindigo's answer yet\. Reconnect here and I'll catch up at once: https:\/\/connect\.example\.test\/connect\/link\/[\w-]+\nGoogle will say it hasn't verified UltraAgent yet: tap Advanced, then Go to UltraAgent \(unsafe\), and tick every box\.$/u
        ),
      ],
    ]);
  });

  it("at day 6.5 with an errand open, says so in the one heads-up", async () => {
    const person = await aPerson();
    await anErrand(person.userId, "active");
    expect(
      await reconnectLine({
        auth: turnOf(person),
        userId: person.userId,
        provider: "google",
        state: "soon",
      })
    ).toBe("rode");
    expect(seen.sends).toHaveLength(1);
    expect(seen.sends[0]?.bubbles[0]).toMatch(
      /^Your Google connection runs out within a day\. Reconnect here so I don't miss Goindigo's answer: https:\/\//u
    );
  });
});

describe("once the Google app is published (CBT13)", () => {
  it("ships unset, so every grant is taken to lapse until the operator dates their own app", async () => {
    const real = await vi.importActual<typeof Settings>("@config/settings");
    expect(real.googleTesting.publishedAt).toBeUndefined();
    expect(real.googleTesting.grantDays).toBe(7);
    expect("googleApp" in real).toBe(false);
  });

  it("never says 'runs out within a day' to a grant made after publishing", async () => {
    // Published 6.9 days ago; agreed 6.5 days ago, after it: this sign-in does not end on day 7.
    google.publishedAt = new Date(Date.now() - 6.9 * dayMs).toISOString();
    const person = await aPerson({ agreedDaysAgo: 6.5 });
    expect(
      await reconnectLine({
        auth: turnOf(person),
        userId: person.userId,
        provider: "google",
        state: "soon",
      })
    ).toBeUndefined();
    expect(seen.sends).toEqual([]);
    const [consent] = await database
      .select({ nudgedAt: connectorConsents.nudgedAt })
      .from(connectorConsents)
      .where(eq(connectorConsents.userId, person.userId));
    expect(consent?.nudgedAt).toBeNull();
  });

  it("still says it, once, to a grant made before publishing that ends within the day", async () => {
    google.publishedAt = new Date(Date.now() - 6.9 * dayMs).toISOString();
    const person = await aPerson({ agreedDaysAgo: 6.95 });
    expect(
      await reconnectLine({
        auth: turnOf(person),
        userId: person.userId,
        provider: "google",
        state: "soon",
      })
    ).toBe("rode");
    expect(seen.sends.map(({ bubbles }) => bubbles[0])).toEqual([
      expect.stringMatching(/^Your Google connection runs out within a day\./u),
    ]);
  });

  it("still sends the lapsed line when a grant made after publishing really lapsed", async () => {
    google.publishedAt = new Date(Date.now() - 6.9 * dayMs).toISOString();
    const person = await aPerson({ status: "lapsed", agreedDaysAgo: 2 });
    const words = await connectionLacks(
      contextOf(turnOf(person)),
      "google",
      ["mail.read"],
      "read their inbox"
    );
    expect(words).toContain("already in your reply");
    expect(seen.sends.map(({ bubbles }) => bubbles[0])).toEqual([
      expect.stringMatching(
        /^Your Google connection has lapsed\. Reconnect here: https:\/\//u
      ),
    ]);
  });
});

describe("where help nobody asked for goes (finding 137)", () => {
  it("is the direct chat with their newest message, whichever was made first", async () => {
    const person = await aPerson();
    const other = await ensureConversation(database, {
      channel: "imessage",
      providerConversationId: `+1202555${String(7000 + count)}`,
      userId: person.userId,
      market: "us",
    });
    await said(other, "made second, but quiet since");
    await said(person.direct, "the one they use");
    expect(await latestDirectConversationOf(database, person.userId)).toBe(
      person.direct
    );
  });
});
