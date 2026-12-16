/**
 * A test lane's made-up people are never sent operator lines (decision DLN3). Every lane lists its
 * people in `INTERNAL_SUBJECTS`, which is who the operators are, and a fresh lane server sent each
 * an overdue morning digest about 15 minutes in: 33 in one second, two into `e2e-gate`'s counted
 * scenarios. Every lane starts its server through `ownGuardEnv` (`scripts/lib/own-guard.ts`), which
 * sets `OPERATOR_LINES_OFF`; `scripts/lib/tests/own-guard.test.ts` holds every lane to it. Here, on
 * real SQL, one tick with an open incident, an owed page and the digest's morning sends nothing at
 * all with it set; the same tick without it sends the digest by mail and nothing to the chat (an
 * owed page and an open incident go by the alert job's mail, never to the chat: W13, ruling R6,
 * decision SX15), so the test can fail; and in production it is ignored, so no environment can silence the founders.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type * as Compliance from "@db/services/compliance";
import type * as Messaging from "@db/services/messaging";
import { opsAlertEvents, opsAlertStates } from "@db/schema/alerts";

const operator = "d".repeat(64);

interface Seen {
  incidents: { id: string; adapter: string | null; noticedAt: Date }[];
  sent: { key: string; text: string }[];
  mailed: { idempotencyKey: string; text: string }[];
}
const out = vi.hoisted((): Seen => ({ incidents: [], sent: [], mailed: [] }));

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
        text: string;
      }) => {
        out.mailed.push(message);
        return true;
      },
    },
    productionComposition: {
      source: { effective: async () => ({ plane }) },
      internalSubjects: () => ({
        subjects: [{ channel: "telegram", externalId: "6001", hash: operator }],
        hashes: new Set([operator]),
        issues: [],
      }),
      ledger: { require: async () => undefined },
    },
  };
});
vi.mock("@db/services/messaging", async (original) => ({
  ...(await original<typeof Messaging>()),
  findChannelIdentity: async () => ({ userId: "made-up-person" }),
}));
vi.mock("@db/services/compliance", async (original) => ({
  ...(await original<typeof Compliance>()),
  openVendorAccountIncidents: async () => out.incidents,
}));
vi.mock("@db/services/agent-mail", () => ({
  directChatOf: async () => ({ conversationId: "made-up-chat" }),
}));
// No zone on record: the clock is UTC.
vi.mock("@db/services/proactive", () => ({
  readConversationForProactive: async () => undefined,
}));
// Whatever reaches the send goes: this is about who is asked, not about holding.
vi.mock("@agent/lib/messaging/proactive", () => ({
  reachPerson: async (request: { key: string; text: string }) => {
    if (!out.sent.some((each) => each.key === request.key)) {
      out.sent.push({ key: request.key, text: request.text });
    }
    return { outcome: "sent" };
  },
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
}));

const { tellOperators } = await import("@agent/lib/proactive/operators");

const hour = 60 * 60_000;
// 08:02 UTC: inside the digest's first minutes, past nothing else.
const morning = Date.parse("2026-11-16T08:02:00Z");

async function owedPage(at: number) {
  await database.insert(opsAlertStates).values({
    rule: "AL9",
    scope: "metric:audit.unrecorded",
    firing: "page",
    since: new Date(at - hour),
    evaluatedAt: new Date(at),
  });
  await database.insert(opsAlertEvents).values({
    rule: "AL9",
    scope: "metric:audit.unrecorded",
    kind: "fired",
    severity: "page",
    at: new Date(at),
    value: 3,
  });
}

/**
 * One dispatcher tick with an incident open, a page owed and the morning's digest due. A digest the
 * mail door took is not tried again that morning (SX25), so each case that mails has a day of its own.
 */
async function tickWithEverythingDue(at = morning) {
  out.incidents = [
    {
      id: "incident-1",
      adapter: "openai",
      noticedAt: new Date(morning - hour),
    },
  ];
  await owedPage(at - 5 * 60_000);
  vi.setSystemTime(at);
  return tellOperators(at);
}

const kinds = () =>
  out.sent
    .map((each) =>
      ["incident:", "alert:", "digest:"].find((kind) => each.key.includes(kind))
    )
    .toSorted((a = "", b = "") => a.localeCompare(b));

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
});

afterAll(async () => {
  await pglite.close();
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: morning });
  out.incidents = [];
  out.sent.length = 0;
  out.mailed.length = 0;
  await database.delete(opsAlertEvents);
  await database.delete(opsAlertStates);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("a lane's server sends no operator line to anyone (DLN3)", () => {
  it("with OPERATOR_LINES_OFF, nothing goes: no incident, no page, no digest", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("OPERATOR_LINES_OFF", "1");
    expect(await tickWithEverythingDue()).toEqual({ told: 0 });
    expect(out.sent).toEqual([]);
    expect(out.mailed).toEqual([]);
  });

  it("without it, the same tick mails the digest and says nothing in chat, so this can fail", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("OPERATOR_LINES_OFF", "");
    const result = await tickWithEverythingDue();
    // No incident, page or digest in the chat (R6, decisions SA2 and SX15).
    expect(kinds()).toEqual([]);
    expect(out.mailed.map((each) => each.idempotencyKey)).toEqual([
      "ops-digest-2026-11-16-UTC",
    ]);
    expect(result.told).toBe(1);
  });

  it("in production it is ignored, so no environment silences the founders", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("OPERATOR_LINES_OFF", "1");
    await tickWithEverythingDue(morning + 24 * hour);
    expect(kinds()).toEqual([]);
    expect(out.mailed).toHaveLength(1);
  });
});
