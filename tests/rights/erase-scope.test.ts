/**
 * The whole-account erase is asked about only where the person's own words ask for it (LPA5). On
 * 2026-11-21 a founder asked to forget his reminders, set-ups and history, and the model chose the
 * erase of his account, connections and consents. Here the tool's own approval is asked on real SQL
 * with the decision model faked: what it is given (their words and the line they answered, never
 * the model's), and that every way the reading can fail ends at the narrower tools. What the real
 * decision model reads in each far variant is not proved here: that takes a live run.
 */
import { seedRegistry } from "@tests/helpers/prompts";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type * as EveTools from "eve/tools";
import type { Approval } from "eve/tools/approval";
import { z } from "zod";
import * as Database from "@db";
import { conversationMessages } from "@db/schema/messaging";
import {
  claimBurst,
  ensureConversation,
  openConversationTurn,
  provisionChannelIdentity,
  storeInboundMessage,
} from "@db/services/messaging";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { dynamicContextFor, evaluateDynamic } from "@tests/helpers/dynamic";
import { freshDatabase } from "./fixtures";

const context = freshDatabase();
const { client, database } = context;

interface Reading {
  /** What the next reading answers: a chance of yes, a refusal, or a failure. */
  next: number | "refused" | "fails";
  readonly asked: string[];
}
const reading = vi.hoisted((): Reading => ({ next: 0, asked: [] }));

vi.mock("eve/tools", async (importOriginal) => ({
  ...(await importOriginal<typeof EveTools>()),
  defineDynamic: <T>(definition: T) => definition,
}));

vi.mock("@compose/production", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  productionComposition: {
    // The real registry on its deployed seeds: questions are worded as production words them.
    get prompts() {
      return seedRegistry;
    },
    source: {
      effective: async () => {
        const { default: plane } = await import("@config/control-plane");
        return { plane };
      },
    },
    telemetry: { metric: () => undefined, span: () => undefined },
    stackFor: () => ({
      llm: {
        decide: async (request: {
          readonly input: readonly {
            readonly content: readonly { readonly text: string }[];
          }[];
        }) => {
          reading.asked.push(
            request.input
              .flatMap(({ content }) => content.map(({ text }) => text))
              .join("\n")
          );
          if (reading.next === "fails")
            throw new Error("The reading timed out.");
          return {
            answers: [
              reading.next === "refused"
                ? { id: "asks_whole_erase", value: false, refused: true }
                : {
                    id: "asks_whole_erase",
                    value: true,
                    probability: reading.next,
                  },
            ],
          };
        },
      },
    }),
  },
  ledgerJobs: {},
  ledgerKeyring: () => undefined,
}));

const { default: rightsTools } = await import("@agent/tools/rights");
const { narrowerFirst } = await import("@agent/lib/rights/erase-scope");

let personCount = 0;

/** A person whose message this turn says `said`, after a line of ours saying `weSaid`. */
async function turnSaying(said: string, weSaid?: string) {
  personCount += 1;
  const externalId = `scope-${String(personCount)}`;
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
  if (weSaid !== undefined) {
    await database.insert(conversationMessages).values({
      conversationId,
      direction: "out",
      channel: "simulator",
      body: weSaid,
      status: "sent",
      idempotencyKey: `earlier-${externalId}:reply`,
    });
  }
  const stored = await storeInboundMessage(database, {
    conversationId,
    channel: "simulator",
    providerEventId: `event-${externalId}`,
    providerMessageId: `message-${externalId}`,
    body: said,
  });
  const turnKey = `turn-scope-${String(personCount)}`;
  await claimBurst(database, {
    conversationId,
    throughId: stored.id,
    claimKey: turnKey,
  });
  await openConversationTurn(database, {
    turnKey,
    conversationId,
    market: "dev",
    stages: {},
    tags: {},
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
      subjectHash: `subject-${externalId}`,
    }),
    initiator: null,
  };
}

const eraseTool = z.object({ approval: z.custom<Approval<never>>() });

/** The erase's own approval, asked as the framework asks it. */
async function eraseAsked(
  auth: Awaited<ReturnType<typeof turnSaying>>,
  callId = `call-${String(personCount)}`
) {
  const tools = z
    .record(z.string(), z.unknown())
    .parse(await evaluateDynamic(rightsTools, dynamicContextFor({ auth })));
  const { approval } = eraseTool.parse(tools.delete_everything);
  if (!("request" in approval)) throw new Error("It asks nothing.");
  // SAFETY: this policy reads `session.auth` alone.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The field a gate reads.
  return approval.request({
    session: { auth },
    toolInput: {},
    callId,
  } as never);
}

beforeAll(async () => {
  await context.migrated();
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
beforeEach(() => {
  reading.next = 0;
  reading.asked.length = 0;
});
afterAll(async () => {
  await client.close();
});

const morning =
  "Forget all reminders or anything that I have set up or any historical transaction or history, I want to keep this account fresh";

describe("the whole-account erase, from their own words (LPA5)", () => {
  it("is refused for the morning's words, read as asking for less, with the narrower tools named", async () => {
    reading.next = 0.1;
    expect(await eraseAsked(await turnSaying(morning))).toEqual(narrowerFirst);
    expect(reading.asked).toHaveLength(1);
    expect(reading.asked[0]).toContain("historical transaction");
    expect(narrowerFirst.reason).toContain("one question");
  });

  it("is asked about where their words read as asking for it", async () => {
    reading.next = 0.95;
    expect(await eraseAsked(await turnSaying("delete my account"))).toBe(
      "user-approval"
    );
  });

  it("gives the reading the line they answered, so a yes to our own question can count", async () => {
    reading.next = 0.9;
    const asked =
      "Do you want me to delete your whole account and everything I hold?";
    expect(await eraseAsked(await turnSaying("yes", asked))).toBe(
      "user-approval"
    );
    expect(reading.asked[0]).toContain(asked);
  });

  it.each([
    ["unsure", 0.79],
    ["refused", "refused"],
    ["failed", "fails"],
  ] as const)(
    "is refused when the reading is %s (fail closed)",
    async (_why, next) => {
      reading.next = next;
      expect(await eraseAsked(await turnSaying("delete my account"))).toEqual(
        narrowerFirst
      );
    }
  );

  it("is refused with no reading at all when nothing of theirs is in the turn", async () => {
    reading.next = 0.99;
    expect(await eraseAsked(await turnSaying("   "))).toEqual(narrowerFirst);
    expect(reading.asked).toEqual([]);
  });

  it.each([
    "मेरा अकाउंट और सब कुछ डिलीट कर दो",
    "borra mi cuenta",
    "wipe my reminders",
    "start fresh",
    "delete everything",
  ])("hands the reading their own words, as written: %s", async (said) => {
    reading.next = 0.1;
    await eraseAsked(await turnSaying(said));
    expect(reading.asked[0]).toContain(JSON.stringify(said).slice(1, -1));
  });
});

// The framework asks the same policy again once they have answered, and a denial then stands
// (eve's approval recheck). The yes they typed to the erase's own prompt is not read a second time.
describe("the erase they confirmed, asked about again after their DELETE (LPX5)", () => {
  it("is not refused by a second reading that fails or reads them otherwise", async () => {
    const auth = await turnSaying("delete my account and everything you hold");
    reading.next = 0.95;
    expect(await eraseAsked(auth, "call-confirmed")).toBe("user-approval");
    expect(reading.asked).toHaveLength(1);
    reading.next = "fails";
    expect(await eraseAsked(auth, "call-confirmed")).toBe("user-approval");
    reading.next = 0.1;
    expect(await eraseAsked(auth, "call-confirmed")).toBe("user-approval");
    expect(reading.asked).toHaveLength(1);
  });

  it("still reads a new call afresh, and refuses it on their words asking for less", async () => {
    const auth = await turnSaying(morning);
    reading.next = 0.1;
    expect(await eraseAsked(auth, "call-new")).toEqual(narrowerFirst);
    expect(await eraseAsked(auth, "call-new")).toEqual(narrowerFirst);
    expect(reading.asked).toHaveLength(2);
  });
});
