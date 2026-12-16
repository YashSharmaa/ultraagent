/**
 * Operator lines and the founder's own chat (W13; ruling R6 of the acceptance round, 2026-11-20,
 * which replaces FCV4's "wait for a pause"), on real SQL: an alert page and the morning digest
 * never land in the chat a founder talks to the product in, held or not, and a page's row is left
 * unsaid for the console and the mail path. A vendor-account incident leaves it too (SX15): AL6
 * pages it by mail and on /ops. `reachPerson` is stood in for by the real decision
 * (`decideInitiate`) over the chat's activity, and a key that went says nothing more, as the real
 * send's reserved row does.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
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
import type * as Compliance from "@db/services/compliance";
import type * as Messaging from "@db/services/messaging";
import type { InitiateInput } from "@core/proactive/decide";
import { opsAlertEvents, opsAlertStates } from "@db/schema/alerts";

const operator = "c".repeat(64);

interface Seen {
  mailed: { idempotencyKey: string; subject: string; text: string }[];
  /** The mail door is down, or names no confirmed operator: nothing is taken. */
  mailRefuses: boolean;
  /** Epoch ms of the founder's last message in their own chat. */
  lastInboundAt: number | undefined;
  turnOpen: boolean;
  incidents: { id: string; adapter: string | null; noticedAt: Date }[];
  sent: { key: string; text: string; at: number }[];
  held: { key: string; until: number }[];
}
const out = vi.hoisted((): Seen => ({
  mailed: [],
  mailRefuses: false,
  lastInboundAt: undefined,
  turnOpen: false,
  incidents: [],
  sent: [],
  held: [],
}));

const pglite = new PGlite();
const database = drizzle(pglite);
vi.mock("@db", () => ({
  get db() {
    return database;
  },
}));

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    alertJobs: {
      mailOperators: async (message: {
        idempotencyKey: string;
        subject: string;
        text: string;
      }) => {
        if (out.mailRefuses) return false;
        out.mailed.push(message);
        return true;
      },
    },
    productionComposition: {
      source: { effective: async () => ({ plane }) },
      internalSubjects: () => ({
        subjects: [{ channel: "telegram", externalId: "2002", hash: operator }],
        hashes: new Set([operator]),
        issues: [],
      }),
      ledger: { require: async () => undefined },
    },
  };
});
vi.mock("@db/services/messaging", async (original) => ({
  ...(await original<typeof Messaging>()),
  findChannelIdentity: async () => ({ userId: "user-2" }),
}));
vi.mock("@db/services/compliance", async (original) => ({
  ...(await original<typeof Compliance>()),
  openVendorAccountIncidents: async () => out.incidents,
}));
vi.mock("@db/services/agent-mail", () => ({
  directChatOf: async () => ({ conversationId: "conversation-2" }),
}));
// No zone on record: the founder's clock is UTC.
vi.mock("@db/services/proactive", () => ({
  readConversationForProactive: async () => undefined,
}));
vi.mock("@agent/lib/messaging/proactive", async () => {
  const { decideInitiate } = await import("@core/proactive/decide");
  return {
    reachPerson: async (request: {
      kind: InitiateInput["kind"];
      key: string;
      text: string;
      askedForThisTime: boolean;
      urgent?: boolean;
      holdWhileTalking?: InitiateInput["holdWhileTalking"];
    }) => {
      const now = Date.now();
      const decision = decideInitiate({
        kind: request.kind,
        now,
        askedForThisTime: request.askedForThisTime,
        urgent: request.urgent,
        quietHours: { start: "22:00", end: "08:00" },
        timezone: "UTC",
        withdrawn: false,
        proactiveStopped: false,
        helpConsented: false,
        promotionalOptIn: false,
        promotional: "off",
        sentToday: 0,
        dailyCap: 8,
        lastInboundAt: out.lastInboundAt,
        turnOpen: out.turnOpen,
        holdWhileTalking: request.holdWhileTalking,
      });
      if (decision.action === "hold") {
        out.held.push({ key: request.key, until: decision.until });
        return decision;
      }
      if (decision.action === "drop") return decision;
      // The real send reserves its row under the key: a second try says nothing more.
      if (!out.sent.some((each) => each.key === request.key)) {
        out.sent.push({ key: request.key, text: request.text, at: now });
      }
      return { outcome: "sent" };
    },
  };
});
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
}));

const { tellOperators } = await import("@agent/lib/proactive/operators");

const minute = 60_000;
const hour = 60 * minute;
// 03:00 UTC: outside the digest's morning, so a tick says pages and incidents only.
const night = Date.parse("2026-11-14T03:00:00Z");

async function owedPage(at: number) {
  await database.insert(opsAlertStates).values({
    rule: "AL9",
    scope: "metric:audit.unrecorded",
    firing: "page",
    since: new Date(at - hour),
    evaluatedAt: new Date(at),
  });
  const [event] = await database
    .insert(opsAlertEvents)
    .values({
      rule: "AL9",
      scope: "metric:audit.unrecorded",
      kind: "fired",
      severity: "page",
      at: new Date(at),
      value: 3,
    })
    .returning({ id: opsAlertEvents.id });
  if (!event) throw new Error("No event.");
  return event.id;
}

async function chatSentAt(id: string) {
  const [row] = await database
    .select({ chatSentAt: opsAlertEvents.chatSentAt })
    .from(opsAlertEvents)
    .where(eq(opsAlertEvents.id, id));
  return row?.chatSentAt ?? null;
}

/** One dispatcher tick at that time. */
async function tick(at: number) {
  vi.setSystemTime(at);
  return tellOperators(at);
}

const digests = () => out.sent.filter((each) => each.key.includes("digest:"));

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

afterAll(async () => {
  await pglite.close();
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: night });
  out.lastInboundAt = undefined;
  out.turnOpen = false;
  out.incidents = [];
  out.sent.length = 0;
  out.held.length = 0;
  out.mailed.length = 0;
  out.mailRefuses = false;
  await database.delete(opsAlertEvents);
  await database.delete(opsAlertStates);
});

describe("an alert page never lands in the founder's own chat (W13, ruling R6)", () => {
  it("is not said there while they talk, nor after the pause, nor at its old latest time", async () => {
    const id = await owedPage(night);
    out.lastInboundAt = night - minute;
    for (const after of [0, 9, 10, 30, 60]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One tick after another, in order.
      await tick(night + after * minute);
    }
    expect(out.sent).toEqual([]);
    expect(out.held).toEqual([]);
    // Its row is left as it was: the console and the mail path read it, and nothing marks it said.
    expect(await chatSentAt(id)).toBeNull();
  });

  it("is not said there when the chat is quiet either", async () => {
    const id = await owedPage(night);
    out.lastInboundAt = night - 2 * hour;
    await tick(night);
    expect(out.sent).toEqual([]);
    expect(await chatSentAt(id)).toBeNull();
  });
});

// Ruling R6 holds the incident too: an operator line in operator words is not "a real pause that
// stops the bot for that person, in the product's own words", and the cold verifier v2 found it
// still said in the founder's chat. AL6 pages an open incident on the alert job's next minute, by
// mail and on /ops, as every other page (decision SX15, which amends WT14 and SA2).
describe("a vendor-account incident leaves the founder's own chat too (R6)", () => {
  it("is not said there, mid-conversation or quiet", async () => {
    out.incidents = [
      { id: "incident-1", adapter: "openai", noticedAt: new Date(night) },
    ];
    out.turnOpen = true;
    out.lastInboundAt = night - minute;
    await tick(night + minute);
    out.turnOpen = false;
    out.lastInboundAt = undefined;
    await tick(night + 30 * minute);
    expect(out.sent).toEqual([]);
    expect(out.held).toEqual([]);
  });
});

describe("the morning digest never lands in the founder's own chat (W13, ruling R6)", () => {
  const eight = Date.parse("2026-11-14T08:00:00Z");

  it("is not said there at any time of the morning, busy or quiet", async () => {
    for (const after of [0, 20, 75, 179, 180]) {
      out.turnOpen = after < 75;
      out.lastInboundAt = out.turnOpen ? eight + after * minute : undefined;
      // oxlint-disable-next-line eslint/no-await-in-loop -- One tick after another, in order.
      await tick(eight + after * minute);
    }
    expect(digests()).toEqual([]);
    expect(out.sent).toEqual([]);
  });

  // Ruling R6, made exact: the digest keeps a four-hour window, so a machine asleep at 08:00 still
  // sends it at its first check after; and once a day (cold verifier v2 #10, decision SX25).
  it("goes by mail instead, once, at the first check within four hours of 08:00", async () => {
    const morning = Date.parse("2026-11-15T08:00:00Z");
    out.turnOpen = true;
    out.lastInboundAt = morning;
    // Asleep until 10:30: the first check is then, and the ones after it send nothing more.
    for (const after of [150, 151, 200, 239]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One tick after another, in order.
      await tick(morning + after * minute);
    }
    expect(out.mailed.map((each) => each.idempotencyKey)).toEqual([
      "ops-digest-2026-11-15-UTC",
    ]);
    expect(out.mailed[0]?.text).toContain("Operator digest");
    expect(out.sent).toEqual([]);
  });

  it("is not mailed before 08:00 or from 12:00, when no check fell in the window", async () => {
    const morning = Date.parse("2026-11-16T08:00:00Z");
    for (const at of [
      morning - minute,
      morning + 4 * hour,
      morning + 5 * hour,
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One tick after another, in order.
      await tick(at);
    }
    expect(out.mailed).toEqual([]);
  });

  it("is tried again in the window when the mail door did not take it", async () => {
    const morning = Date.parse("2026-11-17T08:00:00Z");
    out.mailRefuses = true;
    await tick(morning + 10 * minute);
    out.mailRefuses = false;
    await tick(morning + 11 * minute);
    await tick(morning + 12 * minute);
    expect(out.mailed.map((each) => each.idempotencyKey)).toEqual([
      "ops-digest-2026-11-17-UTC",
    ]);
  });
});
