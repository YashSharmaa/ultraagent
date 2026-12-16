/**
 * `split_bill` as the model calls it (W6, acceptance test S27). "Sam only had the butter chicken, 2
 * naan and a lassi. Rhea and I shared everything else equally": the tool takes who had how many of
 * a line, gives each share with the items in it and a total code has checked, and in a person's
 * own chat it asks nothing (ruling R11), since a split there sends nothing to anyone. In a group,
 * where a card goes to the room, it is checked as before. Real SQL for the turn's words and tags, a
 * fake decision model that never answers, made-up people only.
 */
import { seedRegistry } from "@tests/helpers/prompts";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type * as EveTools from "eve/tools";
import { z } from "zod";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { DecideRequest, LlmPort } from "@core/ports/llm";
import {
  claimBurst,
  ensureConversation,
  openConversationTurn,
  provisionChannelIdentity,
  storeInboundMessage,
} from "@db/services/messaging";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import {
  dynamicContextFor,
  dynamicTool,
  evaluateDynamic,
  withEvaluableDynamic,
} from "@tests/helpers/dynamic";

const client = new PGlite();
const database = drizzle(client);

interface Wiring {
  database?: typeof database;
  asked: DecideRequest[];
}
const wiring = vi.hoisted((): Wiring => ({ asked: [] }));

vi.mock("eve/tools", async (importOriginal) =>
  withEvaluableDynamic(await importOriginal<typeof EveTools>())
);

vi.mock("@db", () => ({
  get db() {
    return wiring.database;
  },
}));

vi.mock("@agent/lib/messaging/trace", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  traceMetric: () => undefined,
  auditLater: () => undefined,
  logFailure: () => undefined,
}));

vi.mock("@compose/production", () => {
  // The step check's model never answers: wherever the check runs, it asks (fail closed).
  const llm: LlmPort = {
    decide: (asked) => {
      wiring.asked.push(asked);
      return Promise.reject(new Error("down"));
    },
    complete: () => Promise.reject(new Error("not used")),
    runtimeModel: () => Promise.reject(new Error("not used")),
  };
  return {
    productionComposition: {
      // The real registry on its deployed seeds: questions are worded as production words them.
      get prompts() {
        return seedRegistry;
      },
      source: {
        effective: () =>
          Promise.resolve({
            plane: { markets: { dev: { status: "internal" } } },
          }),
      },
      stackFor: () => ({ llm }),
    },
  };
});

const { default: groupTools } = await import("@agent/tools/groups");

let conversationId = "";
let people = 0;

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  wiring.database = database;
});
afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  wiring.asked = [];
  people += 1;
  const externalId = `split-${String(people)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${externalId}`,
    userId: identity.userId,
    market: "dev",
  });
});

/** The scenario's own made-up words. */
const asked =
  "split this between me, Rhea and Sam. Sam only had the butter chicken, 2 naan and a lassi. Rhea and I shared everything else equally. split service and GST in proportion";

async function aTurn(inGroup: boolean) {
  const turnKey = `turn-split-${String(people)}`;
  const stored = await storeInboundMessage(database, {
    conversationId,
    channel: "simulator",
    providerEventId: `${turnKey}-event`,
    providerMessageId: `${turnKey}-message`,
    body: asked,
  });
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
      userId: "u",
      channel: "simulator",
      conversationId,
      conversation: { channel: "simulator", conversationId: "thread" },
      market: "dev",
      route: "tools",
      turnKey,
      inboundId: 1n,
      subjectHash: "abcdefabcdefabcd",
      inGroup,
    }),
    initiator: null,
  };
}

/** The S27 bill as printed, with Sam's part as the person said it. */
const saffron = {
  label: "Saffron Table bill",
  currency: "INR",
  total: 2725.5,
  lines: [
    { description: "Paneer Tikka", quantity: 1, amount: 380 },
    { description: "Dal Makhani", quantity: 1, amount: 340 },
    { description: "Butter Chicken", quantity: 1, amount: 460 },
    { description: "Butter Naan", quantity: 4, amount: 280 },
    { description: "Jeera Rice", quantity: 1, amount: 220 },
    { description: "Mango Lassi", quantity: 3, amount: 450 },
    { description: "Gulab Jamun (2 pc)", quantity: 2, amount: 240 },
  ],
  charges: [
    { label: "Service charge 10%", amount: 237 },
    { label: "GST 5%", amount: 118.5 },
  ],
  people: [
    { name: "me" },
    { name: "Rhea" },
    {
      name: "Sam",
      had: [{ line: 3 }, { line: 4, quantity: 2 }, { line: 6, quantity: 1 }],
    },
  ],
  paid_by: "me",
};

async function splitTool(auth: Awaited<ReturnType<typeof aTurn>>) {
  const context = dynamicContextFor({
    auth,
    channel: { kind: "channel:simulator", metadata: {} },
  });
  const resolved = await evaluateDynamic(groupTools, context);
  return { tool: dynamicTool(resolved, "split_bill"), context };
}

function approvalOf(
  tool: Awaited<ReturnType<typeof splitTool>>["tool"],
  auth: Awaited<ReturnType<typeof aTurn>>
) {
  const approval = z
    .looseObject({
      request: z.custom<(context: never) => Promise<string | object>>(
        (value) => value instanceof Function
      ),
    })
    .parse(tool.approval);
  return approval.request(
    // SAFETY: the policy reads `session.auth`, `toolInput` and `callId`, and nothing else of it.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields a gate reads.
    { session: { auth }, toolInput: saffron, callId: "call-split" } as never
  );
}

describe("split_bill in their own chat (W6, S27)", () => {
  it("asks nothing: a split here sends nothing to anyone (ruling R11)", async () => {
    const auth = await aTurn(false);
    const { tool } = await splitTool(auth);
    expect(await approvalOf(tool, auth)).toBe("not-applicable");
    expect(wiring.asked).toHaveLength(0);
  });

  it("gives 862.50 / 931.50 / 931.50, each person's items, and a total code checked", async () => {
    const auth = await aTurn(false);
    const { tool, context } = await splitTool(auth);
    const result = await tool.execute(
      z.instanceof(z.ZodType).parse(tool.inputSchema).parse(saffron),
      // SAFETY: the tool reads the session's auth alone in a person's own chat.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields the tool reads.
      context as never
    );
    expect(result).toMatchObject({
      done: true,
      total: "₹2,725.50",
      check: "Total checks out: ₹2,725.50",
      shares: [
        {
          amount: "₹931.50",
          items:
            "half the Paneer Tikka, half the Dal Makhani, 1 Butter Naan, half the Jeera Rice, 1 Mango Lassi, 1 Gulab Jamun (2 pc)",
        },
        { name: "Rhea", amount: "₹931.50" },
        {
          name: "Sam",
          amount: "₹862.50",
          items: "Butter Chicken, 2 Butter Naan, 1 Mango Lassi",
        },
      ],
    });
  });

  it("says what is wrong with a count that does not fit the bill, and splits nothing", async () => {
    const auth = await aTurn(false);
    const { tool, context } = await splitTool(auth);
    const result = await tool.execute(
      z
        .instanceof(z.ZodType)
        .parse(tool.inputSchema)
        .parse({
          ...saffron,
          people: [
            { name: "me" },
            { name: "Sam", had: [{ line: 4, quantity: 5 }] },
          ],
        }),
      // SAFETY: the tool reads the session's auth alone in a person's own chat.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields the tool reads.
      context as never
    );
    expect(result).toMatchObject({ done: false });
    expect(JSON.stringify(result)).toContain("line 4");
  });
});

describe("split_bill in a group", () => {
  it("is still checked before a card goes to the room", async () => {
    const auth = await aTurn(true);
    const { tool } = await splitTool(auth);
    expect(await approvalOf(tool, auth)).toBe("user-approval");
    expect(wiring.asked).toHaveLength(1);
  });
});

// Cold verifier v1: the private split's own refusal inside a group stayed green with it taken out.
// The direct split asks nothing, so it must never run where a group would see it (decision SX22).
describe("the split that asks nothing, run in a group turn", () => {
  it("refuses, and posts nothing to the room", async () => {
    const direct = await aTurn(false);
    const { tool } = await splitTool(direct);
    const inGroup = await aTurn(true);
    const result = await tool.execute(
      z.instanceof(z.ZodType).parse(tool.inputSchema).parse(saffron),
      // SAFETY: the tool reads the session's auth alone before it refuses.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields the tool reads.
      dynamicContextFor({
        auth: inGroup,
        channel: { kind: "channel:simulator", metadata: {} },
      }) as never
    );
    expect(result).toMatchObject({ done: false });
    expect(JSON.stringify(result)).toContain("direct chat");
  });
});

// The bill-split ruling: "Sam only had a lassi" with no count, on a line of three, goes back to the
// model for the count from their words; nothing is split on a guess (decision SX21).
describe("a counted line had with no quantity, in their own chat", () => {
  it("goes back to the model for the count, and splits nothing", async () => {
    const auth = await aTurn(false);
    const { tool, context } = await splitTool(auth);
    const result = await tool.execute(
      z
        .instanceof(z.ZodType)
        .parse(tool.inputSchema)
        .parse({
          ...saffron,
          people: [
            { name: "me" },
            { name: "Rhea" },
            { name: "Sam", had: [{ line: 3 }, { line: 6 }] },
          ],
        }),
      // SAFETY: the tool reads the session's auth alone in a person's own chat.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields the tool reads.
      context as never
    );
    expect(result).toMatchObject({ done: false });
    expect(JSON.stringify(result)).toMatch(/line 6.*from their own words/u);
  });
});
