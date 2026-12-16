/**
 * A reminder call whose own line said it all ends the turn (TTL1). On the live bot of 2026-12-10,
 * "delete that reminder" took a second model call of 50,775 input tokens and 5.3 s to say nothing
 * after `schedules-update` had told them itself. Here, through the tools as the framework gets them,
 * on real SQL: the turn ends only where the line landed, the result holds nothing more for the model
 * to say, the turn held one message, and a counted typed reading said their message asked for
 * nothing else; anything less, a late, failed, unsure or uncounted reading among them, goes on as
 * before, and the result the model reads then is as it was. Made-up reminders only.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import type { ToolContext } from "eve/tools";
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
import * as schema from "@db/schema";
import controlPlane from "@config/control-plane";
import {
  channelIdentities,
  conversationMessages,
  conversationTurns,
} from "@db/schema/messaging";
import { scheduledAgentJobs } from "@db/schema/schedules";
import {
  claimBurst,
  ensureConversation,
  finishOutboundMessage,
  openConversationTurn,
  provisionChannelIdentity,
  reserveOutboundMessage,
  settleConversationTurn,
  storeInboundMessage,
} from "@db/services/messaging";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { toolContextFor } from "@tests/helpers/tool-context";

const client = new PGlite();
const database = drizzle(client, { schema });

/** What code said to them, as `sendOwed` was handed it. */
const said = vi.hoisted((): string[] => []);
vi.mock("@agent/lib/messaging/delivery", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendOwed: async (input: {
    readonly body: string;
    readonly ride?: string | undefined;
  }) => {
    said.push(input.body);
    return input.ride === undefined ? "landed" : "deferred";
  },
}));
vi.mock("@agent/lib/turn-routing", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveTurnRouting: async () => ({
    market: "dev",
    channel: "simulator",
    correlationHash: "abcdefabcdefabcd",
    traceId: "trace-ends-turn",
  }),
}));
vi.mock("@agent/lib/messaging/trace", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  auditLater: () => undefined,
}));

const { productionComposition } = await import("@compose/production");
const { createSchedule, updateSchedule } =
  await import("@agent/tools/schedules");

let conversationId = "";
let userId = "";
let people = 0;
let turns = 0;
let auth: ReturnType<typeof asTurn>;

function asTurn(turnKey: string) {
  return {
    current: messagingAuth({
      userId,
      channel: "simulator",
      conversationId,
      conversation: { channel: "simulator", conversationId: "thread" },
      market: "dev",
      route: "tools",
      turnKey,
      inboundId: 1n,
      subjectHash: "abcdefabcdefabcd",
    }),
    initiator: null,
  };
}

/** How the decision layer answers the question of TTL1, and which arm gives it. */
interface Reading {
  /** The chance of yes, or an Error the call throws. */
  chance: number | Error;
  /** The arm the answer names, as `answeredBy`. */
  arm: string;
  /** How long the answer takes. */
  delayMs: number;
}
const reading: Reading = {
  chance: 0.97,
  arm: "typesafe",
  delayMs: 0,
};
/** What that question was handed, each time it was asked. */
const asked: unknown[] = [];

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
  // SAFETY: the copy as the file ships it; nothing else of the composition is read on these paths.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The one member these read.
  vi.spyOn(productionComposition.source, "effective").mockResolvedValue({
    plane: controlPlane,
  } as never);
});

beforeEach(async () => {
  said.length = 0;
  asked.length = 0;
  reading.chance = 0.97;
  reading.arm = "typesafe";
  reading.delayMs = 0;
  await database.delete(scheduledAgentJobs);
  await database.delete(conversationTurns);
  await database.delete(conversationMessages);
  people += 1;
  const externalId = `ends-${String(people)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  userId = identity.userId;
  await database
    .update(channelIdentities)
    .set({ timezone: "Asia/Kolkata", timezoneSource: "stated" })
    .where(eq(channelIdentities.userId, identity.userId));
  conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${externalId}`,
    userId: identity.userId,
    market: "dev",
  });
  // SAFETY: these paths read `llm.decide` and `llm.complete` of the stack, and nothing else.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The two members they read.
  vi.spyOn(productionComposition, "stackFor").mockReturnValue({
    llm: {
      decide: async (
        request: {
          readonly questions: readonly { readonly id: string }[];
          readonly input: readonly {
            readonly content: readonly { readonly text: string }[];
          }[];
        },
        _options: { readonly signal?: AbortSignal | undefined }
      ) => {
        const ours = request.questions.some(
          ({ id }) => id === "asks_only_this"
        );
        if (ours) {
          asked.push(JSON.parse(request.input[0]?.content[0]?.text ?? "null"));
          if (reading.delayMs > 0) {
            await new Promise((resolve) => {
              setTimeout(resolve, reading.delayMs);
            });
          }
          if (reading.chance instanceof Error) throw reading.chance;
        }
        const chance = ours ? Number(reading.chance) : 0.04;
        return {
          answers: request.questions.map(({ id }) => ({
            id,
            value: chance >= 0.5,
            probability: chance,
          })),
          answeredBy: reading.arm,
        };
      },
      complete: async () => {
        throw new Error("No line in another language here.");
      },
    },
  } as never);
});

afterAll(async () => {
  await client.close();
});

/** What they sent this turn, after our reply to an earlier one: one message, or a burst. */
async function theySay(...words: readonly string[]) {
  turns += 1;
  const key = `ends-turn-${String(turns)}`;
  let last = 0n;
  for (const [at, body] of words.entries()) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- In the order they were sent.
    const stored = await storeInboundMessage(database, {
      conversationId,
      channel: "simulator",
      providerEventId: `event-${key}-${String(at)}`,
      providerMessageId: `message-${key}-${String(at)}`,
      body,
    });
    last = stored.id;
  }
  await claimBurst(database, {
    conversationId,
    throughId: last,
    claimKey: key,
  });
  await openConversationTurn(database, {
    turnKey: key,
    conversationId,
    market: "dev",
    stages: {},
    tags: {},
  });
  auth = asTurn(key);
  return key;
}

/** Our reply to a turn, as it lands, and the turn settled. */
async function weReply(turnKey: string, body: string) {
  const reserved = await reserveOutboundMessage(database, {
    conversationId,
    channel: "simulator",
    idempotencyKey: `${turnKey}:reply:0`,
    turnKey,
    body,
  });
  if (reserved !== undefined) {
    await finishOutboundMessage(database, reserved, "sent", [`out-${turnKey}`]);
  }
  await settleConversationTurn(database, {
    turnKey,
    conversationId,
    outcome: "completed",
    settledAt: Date.now(),
  });
}

const inATurn = (): ToolContext => toolContextFor({ auth });

/** Today, on the clock in India, as YYYY-MM-DD, so many days on. */
const indiaDay = (days = 0) =>
  new Date(Date.now() + 5.5 * 60 * 60_000 + days * 24 * 60 * 60_000)
    .toISOString()
    .slice(0, 10);

/** At 5 pm in India, so many days on: a time they named, in nobody's quiet hours. */
const fivePm = (days: number) => ({
  kind: "once" as const,
  at: `${indiaDay(days)}T17:00:00+05:30`,
});

const callTheBank = {
  missedRunPolicy: "run_latest" as const,
  prompt: "Remind them to call the bank",
  say: "Call the bank.",
  theyNamedTheTime: true,
  timing: fivePm(3),
};

/** Whether eve ends the turn on this result, as it asks the tool's own `endsTurn`. */
async function ends<TOutput>(
  tool: {
    readonly endsTurn?:
      | boolean
      | ((output: TOutput) => boolean | Promise<boolean>)
      | undefined;
  },
  result: TOutput
) {
  const rule = tool.endsTurn;
  return rule instanceof Function ? await rule(result) : rule === true;
}

const idSchema = z.object({ id: z.string() });

describe("a reminder whose own line said it all ends the turn (TTL1)", () => {
  it("ends on a new reminder they asked for alone, its line said once, and was asked their words, what it does and its words", async () => {
    await theySay("remind me in 3 days at 5 pm to call the bank");
    const result = await createSchedule.execute(callTheBank, inATurn());
    expect(await ends(createSchedule, result)).toBe(true);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("Call the bank.");
    expect(asked).toEqual([
      {
        message: "remind me in 3 days at 5 pm to call the bank",
        done: "set it",
        reminder: "Call the bank.",
      },
    ]);
  });

  it("goes on, with the result the model reads as before, where their message asks for more", async () => {
    reading.chance = 0.03;
    await theySay(
      "remind me in 3 days at 5 pm to call the bank and tell me a joke"
    );
    const result = await createSchedule.execute(callTheBank, inATurn());
    expect(await ends(createSchedule, result)).toBe(false);
    expect(result).not.toHaveProperty("alone");
    expect(JSON.stringify(result)).toContain("is in the chat already");
  });

  it.each([
    ["unsure", 0.7, "typesafe", 0],
    ["the failover's yes, which nothing measured counts", 0.99, "openai", 0],
    ["a reading that fails", new Error("Down."), "typesafe", 0],
    ["a yes after its deadline", 0.99, "typesafe", 1700],
  ] as const)(
    "goes on with %s",
    async (_case, chance, arm, delayMs) => {
      reading.chance = chance;
      reading.arm = arm;
      reading.delayMs = delayMs;
      await theySay("remind me in 3 days at 5 pm to call the bank");
      const result = await createSchedule.execute(callTheBank, inATurn());
      expect(await ends(createSchedule, result)).toBe(false);
      expect(said).toHaveLength(1);
    },
    5000
  );

  it("goes on where the turn holds two messages of theirs, and asks nothing (S10)", async () => {
    await theySay(
      "remind me in 3 days at 5 pm to call the bank",
      "also what's the weather like there"
    );
    const result = await createSchedule.execute(callTheBank, inATurn());
    expect(await ends(createSchedule, result)).toBe(false);
    expect(asked).toEqual([]);
  });

  it("goes on where code moved the time it was given, note or none, so the reply can say so", async () => {
    await theySay("remind me tomorrow to stretch");
    const result = await createSchedule.execute(
      {
        ...callTheBank,
        say: "Stretch.",
        prompt: "Remind them to stretch",
        theyNamedTheTime: false,
        timing: { kind: "once", at: `${indiaDay(1)}T03:10:00+05:30` },
      },
      inATurn()
    );
    expect(await ends(createSchedule, result)).toBe(false);
  });

  it("goes on, and asks nothing, where their words run past what the reading is handed", async () => {
    // A second ask past the cut is one no reading saw: it would read the reminder alone as yes.
    await theySay(
      `remind me in 3 days at 5 pm to call the bank. ${"So much is going on this week with work and the kids. ".repeat(20)}and tell me a joke`
    );
    const result = await createSchedule.execute(callTheBank, inATurn());
    expect(await ends(createSchedule, result)).toBe(false);
    expect(asked).toEqual([]);
    expect(said).toHaveLength(1);
  });

  it("goes on for a routine, whose line is no plain reminder's, and asks nothing", async () => {
    await theySay("every morning at 9 look up the weather and tell me");
    const result = await createSchedule.execute(
      {
        missedRunPolicy: "run_latest",
        prompt: "Look up the weather and tell them.",
        onlyLooksUp: true,
        theyNamedTheTime: true,
        timing: {
          kind: "calendar",
          frequency: "daily",
          localTime: "09:00",
          timezone: "Asia/Kolkata",
        },
      },
      inATurn()
    );
    expect(await ends(createSchedule, result)).toBe(false);
    expect(asked).toEqual([]);
  });

  it("ends on a delete, a pause and a new time they asked for alone, each read with the stored reminder's words", async () => {
    const set = await theySay("remind me in 3 days at 5 pm to call the bank");
    const id = idSchema.parse(
      await createSchedule.execute(callTheBank, inATurn())
    ).id;
    await weReply(set, "Done, set.");
    asked.length = 0;
    const moved = await theySay("make that 6 pm");
    const change = {
      id,
      theyNamedTheTime: true,
      timing: { kind: "once" as const, at: `${indiaDay(3)}T18:00:00+05:30` },
    };
    const movedResult = await updateSchedule.execute(change, inATurn());
    expect(await ends(updateSchedule, movedResult)).toBe(true);
    await weReply(moved, "Done, moved.");
    const paused = await theySay("pause it");
    expect(
      await ends(
        updateSchedule,
        await updateSchedule.execute({ id, status: "paused" }, inATurn())
      )
    ).toBe(true);
    await weReply(paused, "Paused.");
    await theySay("delete that reminder");
    expect(
      await ends(
        updateSchedule,
        await updateSchedule.execute({ id, status: "deleted" }, inATurn())
      )
    ).toBe(true);
    expect(asked).toEqual([
      {
        message: "make that 6 pm",
        done: "move it to a new time",
        reminder: "Call the bank.",
      },
      { message: "pause it", done: "pause it", reminder: "Call the bank." },
      {
        message: "delete that reminder",
        done: "delete it",
        reminder: "Call the bank.",
      },
    ]);
  });

  it("goes on after a delete with a question beside it", async () => {
    const set = await theySay("remind me in 3 days at 5 pm to call the bank");
    const id = idSchema.parse(
      await createSchedule.execute(callTheBank, inATurn())
    ).id;
    await weReply(set, "Done, set.");
    reading.chance = 0.02;
    await theySay("delete that reminder. did they email me back?");
    const result = await updateSchedule.execute(
      { id, status: "deleted" },
      inATurn()
    );
    expect(await ends(updateSchedule, result)).toBe(false);
    expect(result).not.toHaveProperty("alone");
  });
});
