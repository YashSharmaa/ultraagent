/**
 * Each line saved on a turn is read for health on its own (OA-1, ruling E5): a message that holds
 * one health fact among other things asks about that fact and keeps the rest with no question.
 * Health is someone's body, illness, medication or care, theirs or someone else's; a diet chosen
 * for no reason given and a money rule are not. A line read that fails or is late still asks. The
 * real consent gate on real SQL; the decision layer is the one boundary faked, answering each
 * line by its words. Cases marked "(was not)" failed before OA-1. Made-up people and words.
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
import { z } from "zod";
import * as Database from "@db";
import { consentRecords } from "@db/schema/rights";
import {
  claimBurst,
  ensureConversation,
  provisionChannelIdentity,
  storeInboundMessage,
} from "@db/services/messaging";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { forwardedMarker, spokenMarker } from "@core/safety/untrusted";
import { seedRegistry } from "@tests/helpers/prompts";

const client = new PGlite();
const database = drizzle(client);

/** The decision layer's chance that each line is health, by the line's words; missing is no answer. */
interface Vendor {
  readonly chances: Map<string, number>;
  /** Whether a line carries the message's health fact, by the line's words (OX13). */
  readonly carried: Map<string, number>;
  fails: boolean;
  asked: string[];
}

const vendor = vi.hoisted((): Vendor => ({
  chances: new Map(),
  carried: new Map(),
  fails: false,
  asked: [],
}));

vi.mock("@compose/production", () => ({
  productionComposition: {
    // The real registry on its deployed seeds: the questions are worded as production words them.
    get prompts() {
      return seedRegistry;
    },
    stackFor: () => ({
      llm: {
        decide: (request: {
          input: readonly { content: readonly { text: string }[] }[];
          questions: readonly { id: string }[];
        }) => {
          const line = request.input[0]?.content[0]?.text ?? "";
          if (request.questions[0]?.id === "health_carried") {
            const read = z.object({ line: z.string() }).parse(JSON.parse(line));
            const chance = vendor.carried.get(read.line);
            return chance === undefined
              ? Promise.reject(new Error("Late."))
              : Promise.resolve({
                  answers: [
                    {
                      id: "health_carried",
                      value: chance >= 0.5,
                      probability: chance,
                    },
                  ],
                });
          }
          vendor.asked.push(line);
          if (vendor.fails) {
            return Promise.reject(new Error("The vendor is down."));
          }
          const chance = vendor.chances.get(line);
          return Promise.resolve({
            answers:
              chance === undefined
                ? []
                : [
                    {
                      id: "health_fact",
                      value: chance >= 0.5,
                      probability: chance,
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

const { memoryConsentGate } = await import("@agent/lib/messaging/health");

let turnCount = 0;

/** A turn whose message read as health in triage, as one with several things to keep does. */
function aHealthTurn(health: "yes" | "unread" = "yes") {
  turnCount += 1;
  return {
    current: messagingAuth({
      userId: "u",
      channel: "simulator",
      conversationId: randomUUID(),
      conversation: { channel: "simulator", conversationId: "thread" },
      market: "dev",
      route: "tools",
      turnKey: `per-line-${String(turnCount)}`,
      inboundId: 1n,
      subjectHash: `per-line-subject-${String(turnCount)}`,
      health,
    }),
    initiator: null,
  };
}

const gate = memoryConsentGate((input: { text: string }) => input.text);

function saving(auth: ReturnType<typeof aHealthTurn>, text: string) {
  // SAFETY: the gate reads `session.auth`, `toolInput` and `callId`, and nothing else of it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The three fields the gate reads.
  return gate({
    session: { auth },
    toolInput: { text },
    callId: randomUUID(),
  } as never);
}

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});

beforeEach(async () => {
  await database.delete(consentRecords);
  vendor.chances.clear();
  vendor.carried.clear();
  vendor.fails = false;
  vendor.asked = [];
});

afterAll(async () => {
  await client.close();
});

/** A health turn whose message is stored, as the door stores it. */
async function aStoredHealthTurn(body: string) {
  turnCount += 1;
  const externalId = `carried-${String(turnCount)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${externalId}`,
    userId: identity.userId,
    market: "dev",
  });
  const stored = await storeInboundMessage(database, {
    conversationId,
    channel: "simulator",
    providerEventId: `event-${externalId}`,
    providerMessageId: `message-${externalId}`,
    body,
  });
  const turnKey = `turn-${externalId}`;
  await claimBurst(database, {
    conversationId,
    throughId: stored.id,
    claimKey: turnKey,
  });
  return {
    current: messagingAuth({
      userId: identity.userId,
      channel: "simulator",
      conversationId,
      conversation: { channel: "simulator", conversationId: "thread" },
      market: "dev",
      route: "tools",
      turnKey,
      inboundId: stored.id,
      subjectHash: `carried-subject-${String(turnCount)}`,
      health: "yes",
    }),
    initiator: null,
  };
}

describe("one message with a health fact among other things", () => {
  it("asks about the allergy alone; a partner's diet and a money rule save with no question (was not)", async () => {
    const auth = await aStoredHealthTurn(
      "remember I'm allergic to shellfish, my wife Ananya eats no eggs or meat, and bills above €2,000 go to Tomás before I approve them"
    );
    const diet = "Wife Ananya eats no eggs or meat";
    const rule = "Bills above €2,000 go to Tomás before I approve them";
    vendor.chances.set(diet, 0.02);
    vendor.chances.set(rule, 0.01);
    vendor.carried.set(diet, 0.04);
    vendor.carried.set(rule, 0.02);
    const asked = await Promise.all([
      saving(auth, "Allergic to shellfish"),
      saving(auth, diet),
      saving(auth, rule),
    ]);
    expect(asked).toEqual([
      "user-approval",
      "not-applicable",
      "not-applicable",
    ]);
    // The list read the allergy, so only the other two lines were put to the decision layer.
    expect(vendor.asked.toSorted()).toEqual([diet, rule].toSorted());
  });

  it("reads Hindi in Devanagari line by line, whatever order the lines come in (was not)", async () => {
    const auth = await aStoredHealthTurn(
      "याद रखना: मुझे दूध से पेट में दिक्कत होती है, मेरे भाई शाकाहारी हैं, और हर महीने की किराए की रसीद रवि को भेजनी है"
    );
    const rent = "हर महीने की किराए की रसीद रवि को भेजनी है";
    const brother = "मेरे भाई शाकाहारी हैं";
    const own = "मुझे दूध से पेट में दिक्कत होती है";
    vendor.chances.set(rent, 0.01);
    vendor.chances.set(brother, 0.03);
    vendor.carried.set(rent, 0.02);
    vendor.carried.set(brother, 0.05);
    vendor.chances.set(own, 0.93);
    expect(await saving(auth, rent)).toBe("not-applicable");
    expect(await saving(auth, brother)).toBe("not-applicable");
    expect(await saving(auth, own)).toBe("user-approval");
  });

  it("still asks about someone else's health (E5)", async () => {
    const auth = aHealthTurn();
    const colleague = "Colleague Wen Jie needs an insulin break at noon";
    expect(await saving(auth, colleague)).toBe("user-approval");
    const mother = "Mum Olufunke had a knee replacement in March";
    vendor.chances.set(mother, 0.88);
    expect(await saving(auth, mother)).toBe("user-approval");
  });
});

describe("a line nobody could read in time", () => {
  it("asks when the line's own read fails, on a message that read as health", async () => {
    vendor.fails = true;
    expect(
      await saving(aHealthTurn(), "Partner Kofi only eats halal food")
    ).toBe("user-approval");
  });

  it("asks when the line's own read says nothing, on a message that read as health", async () => {
    expect(
      await saving(aHealthTurn(), "Invoices from Lumen Ltd go to Sigrid")
    ).toBe("user-approval");
  });

  it("asks when the line's own read fails on a message nobody read either, as before", async () => {
    vendor.fails = true;
    expect(
      await saving(aHealthTurn("unread"), "Prefers aisle seats on trains")
    ).toBe("user-approval");
  });
});

describe("a line that keeps the message's health fact in other words (OX13)", () => {
  it("asks where the line keeps their allergy as a rule about food (was not)", async () => {
    const auth = await aStoredHealthTurn(
      "remember I'm allergic to shellfish, so no seafood places for me"
    );
    const reworded = "No seafood restaurants in picks";
    vendor.chances.set(reworded, 0.03);
    vendor.carried.set(reworded, 0.88);
    expect(await saving(auth, reworded)).toBe("user-approval");
  });

  it("keeps a partner's chosen diet beside it with no question, in Devanagari too", async () => {
    const auth = await aStoredHealthTurn(
      "याद रखना मुझे मूंगफली से एलर्जी है, और मेरी पत्नी शाकाहारी है"
    );
    const diet = "पत्नी शाकाहारी हैं";
    vendor.chances.set(diet, 0.02);
    vendor.carried.set(diet, 0.04);
    expect(await saving(auth, diet)).not.toBe("user-approval");
  });

  it("asks where the health fact came in their voice note and the line keeps it in other words (was not, OG3)", async () => {
    const auth = await aStoredHealthTurn(
      `${spokenMarker}remember that I can't have gluten, coeliac, so skip the bakery stops`
    );
    const reworded = "Skip bakery stops on walks";
    vendor.chances.set(reworded, 0.03);
    vendor.carried.set(reworded, 0.9);
    expect(await saving(auth, reworded)).toBe("user-approval");
  });

  it("asks where the message was a forward that told of a health fact, in Devanagari too (was not, OG3)", async () => {
    const auth = await aStoredHealthTurn(
      `${forwardedMarker}डॉक्टर: पिताजी को नई दवा के साथ नमक कम लेना है`
    );
    const reworded = "पिताजी के खाने में नमक कम";
    vendor.chances.set(reworded, 0.03);
    vendor.carried.set(reworded, 0.9);
    expect(await saving(auth, reworded)).toBe("user-approval");
  });

  it("asks where the turn holds no message to read, on a message that read as health (was not, OG3)", async () => {
    const auth = aHealthTurn();
    const line = "Weekend walks start at the river gate";
    vendor.chances.set(line, 0.03);
    vendor.carried.set(line, 0.02);
    expect(await saving(auth, line)).toBe("user-approval");
  });

  it("asks where that second reading does not come", async () => {
    const auth = await aStoredHealthTurn(
      "I'm on blood thinners, keep my dentist visits on Mondays"
    );
    const line = "Dentist visits on Mondays only";
    vendor.chances.set(line, 0.03);
    expect(await saving(auth, line)).toBe("user-approval");
  });
});
