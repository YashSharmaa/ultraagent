/**
 * The health question asked in every market (QZ7, replacing QM6), through the real consent gate on
 * real SQL: no regime file says a market needs no yes first, so none is read as needing none. The
 * decision layer is the one boundary faked. Made-up words, in several languages.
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

const { memoryConsentAsking, memoryConsentGate } =
  await import("@agent/lib/messaging/health");

const subjectHash = "feedfacefeedface";
let turnCount = 0;

/** A person's turn in a chat, with what their message read for health in triage, if anything. */
function aTurn(health?: "yes" | "no" | "unread", market = "dev") {
  turnCount += 1;
  const auth = messagingAuth({
    userId: "u",
    channel: "simulator",
    conversationId: randomUUID(),
    conversation: { channel: "simulator", conversationId: "thread" },
    market,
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

describe("asked in every market until a reviewed reading says otherwise (QZ7)", () => {
  // No regime file records that a market needs no yes first: one that names no consent step has
  // not been read for one. So a health fact is asked about everywhere, as the public pages say.
  it.each([
    ["in", "I'm allergic to sesame", "call-in"],
    ["au", "Mujhe sugar hai, type 2", "call-au"],
    ["jp", "Tengo asma desde niño", "call-jp"],
    ["za", "I'm on blood pressure tablets", "call-za"],
    ["ca", "J'ai de l'asthme", "call-ca"],
    ["ke", "Nina kisukari", "call-ke"],
    ["kr", "I take insulin at night", "call-kr"],
    ["us", "I have a shellfish allergy", "call-us"],
    ["dev", "My asthma flares up in winter", "call-dev"],
  ])("asks in market %s before keeping %s", async (market, text, callId) => {
    vendor.chance = 0.95;
    expect(await askedOf(aTurn("yes", market), text, callId)).toBe(
      "user-approval"
    );
    expect(await consentsGiven()).toBe(0);
    expect(asking({ callId, input: { text } })).toContain("health information");
  });
});
