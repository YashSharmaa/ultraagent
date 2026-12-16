/**
 * A health fact read in any wording before it is kept (MEM-HEALTH-TYPED, decision TQ3), through the
 * real consent gate, its question, the yes it notes and the day count, on real SQL. The decision
 * layer is the one boundary faked: it answers the line's own health question, or fails. Each case
 * marked "(was not)" failed on v0.14.4, where only the English word list decided. Made-up words.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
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
import { eqDayCounts } from "@db/schema/eq";
import { consentRecords } from "@db/schema/rights";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { seedRegistry } from "@tests/helpers/prompts";

const client = new PGlite();
const database = drizzle(client);

/** What the decision layer does when a line to keep is asked about, and how often it was. */
interface Vendor {
  chance: number | undefined;
  fails: boolean;
  calls: number;
}

const vendor = vi.hoisted((): Vendor => ({
  chance: undefined,
  fails: false,
  calls: 0,
}));

vi.mock("@compose/production", () => ({
  productionComposition: {
    // The real registry on its deployed seeds: the questions are worded as production words them.
    get prompts() {
      return seedRegistry;
    },
    stackFor: () => ({
      llm: {
        decide: () => {
          vendor.calls += 1;
          if (vendor.fails) {
            return Promise.reject(new Error("The vendor is down."));
          }
          return Promise.resolve({
            answers:
              vendor.chance === undefined
                ? []
                : [
                    {
                      id: "health_fact",
                      value: vendor.chance >= 0.5,
                      probability: vendor.chance,
                    },
                  ],
            usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1 },
            asked: "one_judgment",
          });
        },
      },
    }),
    ledger: { record: () => Promise.resolve() },
  },
}));

const { memoryConsentAsking, memoryConsentGate, noteHealthConsent } =
  await import("@agent/lib/messaging/health");
const { healthOfSave } = await import("@agent/lib/messaging/health");
const { turnAttributes } = await import("@agent/lib/messaging/attributes");

const subjectHash = "feedfacefeedface";
let turnCount = 0;

/** A person's turn in a chat, with what their message read for health in triage, if anything. */
function aTurn(health?: "yes" | "no" | "unread") {
  turnCount += 1;
  const auth = messagingAuth({
    userId: "u",
    channel: "simulator",
    conversationId: randomUUID(),
    conversation: { channel: "simulator", conversationId: "thread" },
    market: "dev",
    route: "tools",
    turnKey: `turn-${String(turnCount)}`,
    inboundId: 1n,
    subjectHash,
    health,
  });
  return { current: auth, initiator: null };
}

const gate = memoryConsentGate((input: { text: string }) => input.text);
const asking = memoryConsentAsking((input: { text: string }) => input.text);

function askedOf(auth: ReturnType<typeof aTurn>, text: string, callId: string) {
  // SAFETY: the gate reads `session.auth`, `toolInput` and `callId`, and nothing else of it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The three fields the gate reads.
  return gate({ session: { auth }, toolInput: { text }, callId } as never);
}

async function healthCounts() {
  const rows = await database.select().from(eqDayCounts);
  return Object.fromEntries(
    rows
      .filter(({ name }) => name === "memory.health")
      .map(({ code, count }) => [code, count])
  );
}

async function consentsGiven() {
  return (await database.select().from(consentRecords)).filter(
    ({ scope, action }) => scope === "health_facts" && action === "given"
  ).length;
}

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});

beforeEach(async () => {
  await database.delete(eqDayCounts);
  await database.delete(consentRecords);
  vendor.chance = undefined;
  vendor.fails = false;
  vendor.calls = 0;
});

afterAll(async () => {
  await client.close();
});

describe("a line the word list misses", () => {
  it("asks first on a turn whose message read as health, with the health question (was not)", async () => {
    const auth = aTurn("yes");
    expect(await askedOf(auth, "Sugar patient", "call-a")).toBe(
      "user-approval"
    );
    const words = asking({
      callId: "call-a",
      input: { text: "Sugar patient" },
    });
    expect(words).toContain("health information");
    expect(words).toContain("Sugar patient");
    // Each line is read on its own since OA-1 (ruling E5); with no answer from it, the message's
    // own yes stands and it asks, as before.
    expect(vendor.calls).toBe(1);
    expect(await healthCounts()).toEqual({ question_yes: 1 });
  });

  it("is kept unasked on a turn whose message read no, as a plain line always was", async () => {
    expect(await askedOf(aTurn("no"), "Prefers window seats", "call-b")).toBe(
      "not-applicable"
    );
    expect(vendor.calls).toBe(0);
    expect(await healthCounts()).toEqual({ both_no: 1 });
  });

  it("asks the line itself where nobody read the message in time, and asks on its yes (was not)", async () => {
    vendor.chance = 0.9;
    expect(await askedOf(aTurn("unread"), "मुझे डायबिटीज़ है", "call-c")).toBe(
      "user-approval"
    );
    expect(vendor.calls).toBe(1);
    vendor.chance = 0.01;
    expect(await askedOf(aTurn("unread"), "Lives in Pune", "call-d")).toBe(
      "not-applicable"
    );
    expect(await healthCounts()).toEqual({ question_yes: 1, both_no: 1 });
  });

  it("asks when the line's own reading fails or says nothing, so nothing is kept unasked (was not)", async () => {
    vendor.fails = true;
    expect(await askedOf(aTurn("unread"), "Lives in Pune", "call-e")).toBe(
      "user-approval"
    );
    vendor.fails = false;
    vendor.chance = undefined;
    expect(await askedOf(aTurn("unread"), "Lives in Pune", "call-f")).toBe(
      "user-approval"
    );
    expect(await healthCounts()).toEqual({ timeout: 2 });
  });

  it("says it could not check, and never that a line looks like health, where nothing read it in time (KB3)", async () => {
    vendor.fails = true;
    expect(await askedOf(aTurn("unread"), "Lives in Pune", "call-u")).toBe(
      "user-approval"
    );
    const words = asking({
      callId: "call-u",
      input: { text: "Lives in Pune" },
    });
    expect(words).toContain("Lives in Pune");
    expect(words).toContain("couldn't check in time");
    expect(words).not.toContain("looks like health information");
    // A line the list reads is a reading, and keeps the health question.
    const listed = asking({
      callId: "call-v",
      input: { text: "I have diabetes" },
    });
    expect(listed).toContain("looks like health information");
  });

  it("keeps the list alone on a path that read no message of theirs, as every turn did before", async () => {
    vendor.chance = 0.99;
    expect(await askedOf(aTurn(), "Sugar patient", "call-g")).toBe(
      "not-applicable"
    );
    expect(await askedOf(aTurn(), "has type 2 diabetes", "call-h")).toBe(
      "user-approval"
    );
    expect(vendor.calls).toBe(0);
    expect(await healthCounts()).toEqual({});
  });
});

describe("what the list reads", () => {
  it("still asks on any turn, with no call, and is counted as the list's", async () => {
    vendor.fails = true;
    const asked = await Promise.all(
      (["yes", "no", "unread"] as const).map((health) =>
        Promise.resolve(
          askedOf(aTurn(health), "has a peanut allergy", `call-${health}`)
        )
      )
    );
    expect(asked).toEqual(["user-approval", "user-approval", "user-approval"]);
    expect(vendor.calls).toBe(0);
    expect(await healthCounts()).toEqual({ list_yes: 3 });
  });
});

describe("their yes", () => {
  it("stands for every later fact once a line read as health got it (was not, for a typed one)", async () => {
    const auth = aTurn("yes");
    expect(
      await askedOf(auth, "BP patient, takes medicine daily", "call-i")
    ).toBe("user-approval");
    await noteHealthConsent(auth, "BP patient, takes medicine daily");
    expect(await consentsGiven()).toBe(1);
    expect(await askedOf(aTurn("yes"), "Has PCOS", "call-j")).toBe(
      "not-applicable"
    );
  });

  it("keeps a yes to a line asked about only because nothing read it to that line alone", async () => {
    vendor.fails = true;
    const auth = aTurn("unread");
    expect(await askedOf(auth, "Lives in Pune", "call-k")).toBe(
      "user-approval"
    );
    await noteHealthConsent(auth, "Lives in Pune");
    expect(await consentsGiven()).toBe(0);
  });

  it("reads one save one way in one turn, so the question and the yes agree", async () => {
    vendor.chance = 0.9;
    const auth = aTurn("unread");
    const turn = turnAttributes(auth);
    if (!turn) throw new Error("No turn.");
    const first = await healthOfSave(turn, "On blood thinners");
    vendor.chance = 0.01;
    expect(await healthOfSave(turn, "On blood thinners")).toEqual(first);
    expect(vendor.calls).toBe(1);
    // Taking a line out is never a health fact.
    expect(await healthOfSave(turn, "")).toBeUndefined();
  });
});
