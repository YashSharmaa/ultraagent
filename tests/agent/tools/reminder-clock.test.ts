/**
 * A reminder at the time they said, said back by code, and no duplicate (W7, W17; ruling R7). The
 * acceptance run of 2026-11-20 had "make that 8 pm" set at 14:30+05:30, the 8 pm of India read as
 * UTC and labelled IST: the question showed "Sat 21 Nov, 14:30", and the list 2:30 pm. Here a model's
 * wrong instant goes back to it with the one they said, and nothing is asked of them; the right one
 * sets with no question, and the line they read is built from the stored job, on their clock. On
 * real SQL, with the tools as the framework gets them. Made-up reminders only.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { ToolContext } from "eve/tools";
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
import { z } from "zod";
import * as Database from "@db";
import * as schema from "@db/schema";
import controlPlane from "@config/control-plane";
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import {
  channelIdentities,
  conversationMessages,
  conversationTurns,
} from "@db/schema/messaging";
import { scheduledAgentJobs } from "@db/schema/schedules";
import {
  claimBurst,
  ensureConversation,
  openConversationTurn,
  provisionChannelIdentity,
  readConversationTurn,
  reserveOutboundMessage,
  finishOutboundMessage,
  storeInboundMessage,
} from "@db/services/messaging";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { toolContextFor } from "@tests/helpers/tool-context";
import { seedPrompts } from "@tests/helpers/prompts";

const client = new PGlite();
const database = drizzle(client, { schema });

/** What code said to them, as `sendOwed` was handed it. */
const said = vi.hoisted((): string[] => []);
/** Whether each of those was handed to ride in the turn's one message, and why (RBC3, JM3). */
const rode = vi.hoisted((): (string | undefined)[] => []);
vi.mock("@agent/lib/messaging/delivery", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendOwed: async (input: {
    readonly body: string;
    readonly ride?: string | undefined;
  }) => {
    said.push(input.body);
    rode.push(input.ride);
    return input.ride === undefined ? "landed" : "deferred";
  },
}));
vi.mock("@agent/lib/turn-routing", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveTurnRouting: async () => ({
    market: "dev",
    channel: "simulator",
    correlationHash: "abcdefabcdefabcd",
    traceId: "trace-reminder-clock",
  }),
}));
/** Where set, the online step check reads every step it is handed as one to ask about. */
const step = vi.hoisted(() => {
  const read: string[] = [];
  return { asks: false, read };
});
vi.mock("@agent/lib/steps/online", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  checkTurnStep: async (input: { readonly tool: string }) => {
    if (!step.asks) return undefined;
    step.read.push(input.tool);
    return {
      decision: "ask",
      reason: "no_reading",
      asked: true,
      ms: 0,
      inputTokens: 0,
      outputTokens: 0,
    };
  },
}));
/** What telemetry was told, by name and labels: counts, never content. */
const metrics = vi.hoisted((): string[] => []);
vi.mock("@agent/lib/messaging/trace", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  auditLater: () => undefined,
  traceMetric: (
    name: string,
    _value: number,
    labels: Readonly<Record<string, string>> = {}
  ) => {
    metrics.push(`${name} ${JSON.stringify(labels)}`);
  },
}));

const { productionComposition } = await import("@compose/production");
const { createSchedule, listSchedules, updateSchedule } =
  await import("@agent/tools/schedules");
const { notePageRead, noteOfferValuesTaken } =
  await import("@agent/lib/messaging/taint");
const { reminderOfferCall } = await import("@agent/lib/messaging/offers");
const { noteForgottenWords } =
  await import("@agent/lib/messaging/forgotten-words");
const { scheduleOwner } = await import("@agent/lib/schedules/tools");
const { frameQuestionId } = await import("@core/turn/questions");
const { lineInTheirLanguage } =
  await import("@agent/lib/schedules/their-language");
const { turnAttributes } = await import("@agent/lib/messaging/attributes");
const { default: timeAtTool } = await import("@agent/tools/time_at");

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
  rode.length = 0;
  metrics.length = 0;
  step.asks = false;
  step.read.length = 0;
  await database.delete(scheduledAgentJobs);
  await database.delete(conversationTurns);
  await database.delete(conversationMessages);
  people += 1;
  const externalId = `clock-${String(people)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  userId = identity.userId;
  // They said where they are: India.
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
});

afterAll(async () => {
  await client.close();
});

/** What they typed this turn, after our reply to an earlier one. */
async function theySay(words: string) {
  turns += 1;
  const key = `clock-turn-${String(turns)}`;
  const stored = await storeInboundMessage(database, {
    conversationId,
    channel: "simulator",
    providerEventId: `event-${key}`,
    providerMessageId: `message-${key}`,
    body: words,
  });
  await claimBurst(database, {
    conversationId,
    throughId: stored.id,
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

/** Our reply to a turn, as it lands. */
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
}

interface Gated {
  readonly approval?: unknown;
}

/** What a gate answers: a question, nothing to ask, or a refusal the model reads. */
const verdictSchema = z.union([
  z.literal("user-approval"),
  z.literal("not-applicable"),
  z.object({ type: z.literal("denied"), reason: z.string() }),
]);

/** The refusal's words, which fails the test where the gate did not refuse. */
function refusedWith(status: z.infer<typeof verdictSchema>) {
  return z
    .object({ type: z.literal("denied"), reason: z.string() })
    .parse(status).reason;
}

/** Its gate, then its question, as the framework asks them. */
async function gateOf(tool: Gated, toolInput: JsonObject, callId = "call-1") {
  const approval = z
    .looseObject({
      request: z.custom<(context: never) => Promise<JsonValue>>(
        (value) => value instanceof Function
      ),
      prompt: z.custom<
        (call: {
          readonly callId: string;
          readonly input: JsonObject;
        }) => string
      >((value) => value instanceof Function),
    })
    .parse(tool.approval);
  const status = verdictSchema.parse(
    await approval.request(
      // SAFETY: these policies read `session.auth`, `toolInput` and `callId`, and nothing else of it.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields a gate reads.
      { session: { auth }, toolInput, callId } as never
    )
  );
  return {
    status,
    prompt: () => approval.prompt({ callId, input: toolInput }),
  };
}

const inATurn = (): ToolContext => toolContextFor({ auth });

/** A create call's input, with the defaults its schema fills in. */
function asCreated(input: {
  readonly prompt: string;
  readonly say?: string;
  readonly theyNamedTheTime?: boolean;
  readonly timing: { readonly kind: string; readonly at: string };
}): Parameters<typeof createSchedule.execute>[0] {
  return {
    missedRunPolicy: "run_latest",
    theyNamedTheTime: input.theyNamedTheTime ?? false,
    prompt: input.prompt,
    say: input.say,
    timing: { kind: "once", at: input.timing.at },
  };
}

const waterThePlants = {
  prompt: "Remind them to water the plants",
  say: "Water the plants.",
  theyNamedTheTime: true,
};

/** Today, on the clock in India, as YYYY-MM-DD. */
const indiaDay = (days = 0) =>
  new Date(Date.now() + 5.5 * 60 * 60_000 + days * 24 * 60 * 60_000)
    .toISOString()
    .slice(0, 10);

/** The day on their clock (India) an instant falls on. */
const dayIn = (at: string) =>
  new Date(Date.parse(at) + 5.5 * 3_600_000).toISOString().slice(0, 10);

/** So many whole days from now, and minutes more, as the model's own arithmetic gives it. */
const daysOn = (days: number, extraMinutes = 0) =>
  new Date(
    Date.now() + days * 86_400_000 + extraMinutes * 60_000
  ).toISOString();

/** Run at an instant, with the clock put back after. */
async function askedWhen<T>(now: string, run: () => Promise<T>) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(now));
  try {
    return await run();
  } finally {
    vi.useRealTimers();
  }
}

/** What a reminder tool hands back where code moved a time we chose (RLN1), in the registry's words. */
const dayStartNote = seedPrompts.text("note/schedules.day-start").text;
const quietHoursNote = seedPrompts.text("note/schedules.quiet-hours").text;

describe("a reminder at the time they said (W7)", () => {
  it("sends a model's wrong instant back with the one they said, and asks them nothing", async () => {
    await theySay("remind me tomorrow at 8 pm to water the plants");
    const wrong = { kind: "once", at: `${indiaDay(1)}T14:30:00+05:30` };
    const { status } = await gateOf(createSchedule, {
      ...waterThePlants,
      timing: wrong,
    });
    expect(refusedWith(status)).toContain(`${indiaDay(1)}T20:00:00+05:30`);
    expect(JSON.stringify(status)).not.toMatch(/Okay to/u);
    expect(said).toEqual([]);
  });

  it("does the same on a session that has read something, where it used to ask", async () => {
    await theySay("remind me tomorrow at 8 pm to water the plants");
    await notePageRead(auth, "https://read.example/page");
    const { status } = await gateOf(createSchedule, {
      ...waterThePlants,
      timing: { kind: "once", at: `${indiaDay(1)}T14:30:00+05:30` },
    });
    expect(refusedWith(status)).toContain("They said");
  });

  it("sets the right instant with no question, and says it back from the stored job on their clock", async () => {
    await theySay("remind me tomorrow at 8 pm to water the plants");
    await notePageRead(auth, "https://read.example/page");
    const input = {
      ...waterThePlants,
      timing: { kind: "once", at: `${indiaDay(1)}T20:00:00+05:30` },
    };
    expect((await gateOf(createSchedule, input)).status).toBe("not-applicable");
    const result = z
      .looseObject({
        goes: z.string(),
        goesShown: z.string(),
        sayBack: z.string(),
      })
      .parse(await createSchedule.execute(asCreated(input), inATurn()));
    expect(result.goes).toMatch(/, 8:00 pm IST$/u);
    expect(result.goesShown).toMatch(/, 8:00 pm IST$/u);
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(
      /^⏰ Done, set for \w{3} \d{1,2} \w{3}, 8:00 pm IST: "Water the plants\."$/u
    );
    expect(result.sayBack).toContain("never restate it");
    const listed = z
      .array(z.looseObject({ goesShown: z.string() }))
      .parse(await listSchedules.execute({}, inATurn()));
    expect(listed.map((job) => job.goesShown)).toEqual([
      expect.stringMatching(/, 8:00 pm IST$/u),
    ]);
  });

  // S13: the confirmation went before the turn's answer as a message of its own. Where one reply
  // holds it rides in the turn's one message, keyed by its reminder as before (O5, OG9; JM3).
  it.each([
    [
      "English",
      "remind me tomorrow at 8 pm to water the plants, and what's 12 times 15",
    ],
    [
      "Spanish",
      "recuérdame mañana a las 8 de la noche regar las plantas, y ¿qué tiempo hará?",
    ],
  ])(
    "hands its line to ride in the turn's one answer where one reply holds (%s, S13, JM3)",
    async (_language, words) => {
      const turnKey = await theySay(words);
      const input = {
        ...waterThePlants,
        timing: { kind: "once", at: `${indiaDay(1)}T20:00:00+05:30` },
      };
      const result = z
        .looseObject({ sayBack: z.string() })
        .parse(await createSchedule.execute(asCreated(input), inATurn()));
      expect(said).toHaveLength(1);
      expect(rode).toEqual(["turn"]);
      // Held to ride is said: the model is told never to restate it, as when it landed.
      expect(result.sayBack).toContain("never restate it");
      const [row] = await database
        .select({ key: conversationMessages.idempotencyKey })
        .from(conversationMessages)
        .where(eq(conversationMessages.turnKey, turnKey));
      expect(row?.key).toMatch(/:reply:set-[0-9a-f-]{36}$/u);
    }
  );

  it("sends no instant back where the message names two times, and never offers another reminder's time (S30, KX15)", async () => {
    const first = await theySay(
      "remind me tomorrow at 7 pm to water the plants"
    );
    await weReply(first, "Done.");
    await theySay(
      "make that 8 pm. and remind me on Sunday at 10 am to call Nani"
    );
    await notePageRead(auth, "https://read.example/page");
    const id = "11111111-1111-4111-8111-111111111111";
    const { status } = await gateOf(updateSchedule, {
      id,
      timing: { kind: "once", at: `${indiaDay(1)}T14:30:00+05:30` },
    });
    // Two times, two reminders: which is this one's is not code's to say, so the gate asks, with
    // the written time shown, rather than sending back 10 am, Nani's, for the plants.
    expect(status).toBe("user-approval");
    expect(JSON.stringify(status)).not.toContain("T10:00");
    expect(JSON.stringify(status)).not.toContain("T19:00");
  });

  it("sets the time they just said with no question where the same message names another reminder's day (S30, KX16)", async () => {
    const first = await theySay(
      "remind me tomorrow at 7 pm to water the plants"
    );
    await weReply(first, "Done.");
    await theySay(
      "make that 8 pm. and remind me on Sunday at 10 am to call Nani"
    );
    await notePageRead(auth, "https://read.example/page");
    const { status } = await gateOf(updateSchedule, {
      id: "11111111-1111-4111-8111-111111111111",
      timing: { kind: "once", at: `${indiaDay(1)}T20:00:00+05:30` },
    });
    expect(status).toBe("not-applicable");
    // A time they never said still asks, whatever day the session named.
    const wrong = await gateOf(updateSchedule, {
      id: "11111111-1111-4111-8111-111111111111",
      timing: { kind: "once", at: `${indiaDay(1)}T19:00:00+05:30` },
    });
    expect(wrong.status).toBe("user-approval");
  });

  it("never puts the model's own instruction in the line a person reads, and names the zone of one that comes round (KX22)", async () => {
    await theySay("every weekday at 9 check the USD to INR rate and tell me");
    await createSchedule.execute(
      {
        missedRunPolicy: "run_latest",
        prompt: "Tell the user the USD to INR rate only if it moved.",
        onlyLooksUp: true,
        theyNamedTheTime: true,
        timing: {
          kind: "calendar",
          frequency: "weekdays",
          localTime: "09:00",
          timezone: "Asia/Kolkata",
        },
      },
      inATurn()
    );
    expect(said).toHaveLength(1);
    expect(said[0]).not.toContain("Tell the user");
    expect(said[0]).toMatch(/09:00 IST/u);
  });

  it("asks with the time on their clock and their zone named, where it still asks", async () => {
    await theySay("what does this say");
    await notePageRead(auth, "https://read.example/page");
    const read = await gateOf(createSchedule, {
      prompt: "Renew the pass",
      timing: { kind: "once", at: `${indiaDay(1)}T09:00:00Z` },
    });
    expect(read.status).toBe("user-approval");
    expect(read.prompt()).toContain(", 2:30 pm IST?");
    expect(read.prompt()).not.toContain("09:00");
  });
});

describe("a new time for a reminder that only comes back to them (KAK1)", () => {
  /** A reminder set on an earlier turn, as the tool stores it, and our reply to that turn. */
  async function setEarlier(input: { readonly say?: string }) {
    const first = await theySay(
      "remind me tomorrow at 7 pm to water the plants"
    );
    const result = z.looseObject({ id: z.string() }).parse(
      await createSchedule.execute(
        asCreated({
          prompt: "Remind them to water the plants",
          ...input,
          theyNamedTheTime: true,
          timing: { kind: "once", at: `${indiaDay(1)}T19:00:00+05:30` },
        }),
        inATurn()
      )
    );
    await weReply(first, "Done.");
    return result.id;
  }

  it("is not read by the step check, as a new one is not (Y1)", async () => {
    const id = await setEarlier({ say: "Water the plants." });
    await theySay("make that 8 pm");
    await notePageRead(auth, "https://read.example/page");
    step.asks = true;
    const { status } = await gateOf(updateSchedule, {
      id,
      timing: { kind: "once", at: `${indiaDay(1)}T20:00:00+05:30` },
    });
    expect(status).toBe("not-applicable");
    expect(step.read).toEqual([]);
  });

  it("still has the step check read a job that runs with tools", async () => {
    const id = await setEarlier({});
    await theySay("make that 8 pm");
    step.asks = true;
    const { status } = await gateOf(updateSchedule, {
      id,
      timing: { kind: "once", at: `${indiaDay(1)}T20:00:00+05:30` },
    });
    expect(status).toBe("user-approval");
    expect(step.read).toEqual(["schedules-update"]);
  });

  it("still has the step check read an id that is not one of theirs, and never lets new instructions through", async () => {
    const id = await setEarlier({ say: "Water the plants." });
    await theySay("make that 8 pm");
    step.asks = true;
    const unknown = await gateOf(updateSchedule, {
      id: "11111111-1111-4111-8111-111111111111",
      timing: { kind: "once", at: `${indiaDay(1)}T20:00:00+05:30` },
    });
    expect(unknown.status).toBe("user-approval");
    // A plain reminder never runs its prompt, so a new one would change nothing they read: it goes
    // back to the model to give the words in say, and nothing is done (RMV6).
    const reworded = await gateOf(updateSchedule, {
      id,
      prompt: "Remind them to water the plants and the lawn",
      timing: { kind: "once", at: `${indiaDay(1)}T20:00:00+05:30` },
    });
    expect(refusedWith(reworded.status)).toContain(
      `call schedules-update again with id ${id}, the words to send in say and no prompt`
    );
  });
});

describe("their newest words first (W17)", () => {
  it("does not let a time from before our reply stand for one they have just changed", async () => {
    const first = await theySay("check the rent portal tomorrow at 7 pm");
    await weReply(first, "Okay.");
    await theySay("make that 8 pm");
    await notePageRead(auth, "https://read.example/page");
    const routine = await gateOf(createSchedule, {
      prompt: "Check the rent portal and tell them what it says",
      timing: { kind: "once", at: `${indiaDay(1)}T19:00:00+05:30` },
    });
    expect(routine.status).toBe("user-approval");
    expect(routine.prompt()).toContain("7:00 pm IST");
    const theirs = await gateOf(createSchedule, {
      prompt: "Check the rent portal and tell them what it says",
      timing: { kind: "once", at: `${indiaDay(1)}T20:00:00+05:30` },
    });
    expect(theirs.status).toBe("not-applicable");
  });
});

describe("a reminder set once (W17)", () => {
  it("is not set twice in one step, and the second names the first", async () => {
    await theySay("remind me tomorrow at 9 am about the Northwind invoice");
    const nine = { kind: "once", at: `${indiaDay(1)}T09:00:00+05:30` };
    const [one, two] = await Promise.all([
      createSchedule.execute(
        asCreated({
          prompt: "Remind the user about the new Northwind invoice.",
          say: "Review the Northwind invoice before paying.",
          timing: nine,
        }),
        inATurn()
      ),
      createSchedule.execute(
        asCreated({
          prompt: "Remind them to review the Northwind invoice.",
          say: "Review the new Northwind invoice before paying.",
          timing: nine,
        }),
        inATurn()
      ),
    ]);
    const kept = await database.select().from(scheduledAgentJobs);
    expect(kept).toHaveLength(1);
    const refusals = [one, two].flatMap((result) => {
      const refusal = z
        .looseObject({
          notSet: z.literal(true),
          already: z.looseObject({ id: z.string() }),
        })
        .safeParse(result);
      return refusal.success ? [refusal.data] : [];
    });
    expect(refusals.map((refusal) => refusal.already.id)).toEqual([
      kept[0]?.id,
    ]);
    // The model is never told to change the one already set to make a second (KX17).
    expect(JSON.stringify([one, two])).not.toContain("schedules-update");
  });

  it("sets two asks about the same thing that do different things (S09, KX17)", async () => {
    await theySay(
      "remind me tomorrow at 9 to review the Northwind invoice, and at 9 to send the invoice to Meera, and pay the Acme invoice at 9:15"
    );
    const nine = { kind: "once", at: `${indiaDay(1)}T09:00:00+05:30` };
    for (const [say, at] of [
      ["Review the Northwind invoice before paying.", nine],
      ["Send the Northwind invoice to Meera.", nine],
      ["Review the Acme invoice.", nine],
      [
        "Pay the Acme invoice.",
        { kind: "once", at: `${indiaDay(1)}T09:15:00+05:30` },
      ],
    ] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One after the other, as a model calls them.
      await createSchedule.execute(
        asCreated({ prompt: `Remind them: ${say}`, say, timing: at }),
        inATurn()
      );
    }
    expect(await database.select().from(scheduledAgentJobs)).toHaveLength(4);
  });

  it("sets two different ones at the same time", async () => {
    await theySay("remind me at 9 tomorrow to call mom and to call the bank");
    const nine = { kind: "once", at: `${indiaDay(1)}T09:00:00+05:30` };
    for (const say of ["Call mom.", "Call the bank."]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One after the other, as a model calls them.
      await createSchedule.execute(
        asCreated({
          prompt: `Remind them: ${say}`,
          say,
          timing: nine,
        }),
        inATurn()
      );
    }
    expect(await database.select().from(scheduledAgentJobs)).toHaveLength(2);
  });
});

describe("what the turn keeps", () => {
  it("marks a time sent back with a closed code", async () => {
    const key = await theySay("remind me tomorrow at 8 pm to water the plants");
    await gateOf(createSchedule, {
      ...waterThePlants,
      timing: { kind: "once", at: `${indiaDay(1)}T14:30:00+05:30` },
    });
    expect((await readConversationTurn(database, key))?.tags).toEqual(
      expect.objectContaining({ clock_sent_back: "1" })
    );
  });
});

/** What a model was asked, as its request carries it: messages for a frame, input for a check. */
interface ModelRequest {
  readonly messages?: readonly {
    readonly content: readonly { readonly text?: string }[];
  }[];
  readonly input?: readonly {
    readonly content: readonly { readonly text?: string }[];
  }[];
}

function textOf(parts: ModelRequest["messages"]) {
  return (parts ?? [])
    .flatMap((message) => message.content.map((part) => part.text))
    .join("\n");
}

/** A frame's call that only ends when its deadline aborts it. */
const hangs = Symbol("hangs");

describe("the line said back, in the language they wrote in (OH4, OH9 to OH12)", () => {
  /**
   * The fast route's frame and the decision model's yes or no to it, and what each was asked. A
   * frame is a string, an Error the call throws, or `hangs`, a call that only ends when its
   * deadline aborts it. `beforeAnswer` runs while the frame is awaited.
   */
  function models(input: {
    readonly frame: string | Error | typeof hangs;
    /** The chance of yes, an Error the call throws, `hangs`, or "none" for no answer at all. */
    readonly same?: number | Error | typeof hangs | "none";
    readonly beforeAnswer?: () => Promise<void> | undefined;
  }) {
    const asked: string[] = [];
    const checked: string[] = [];
    const complete = vi.fn<
      (
        request: ModelRequest,
        options: { readonly signal: AbortSignal }
      ) => Promise<{ text: string }>
    >(async (request, options) => {
      asked.push(textOf(request.messages));
      await input.beforeAnswer?.();
      if (input.frame === hangs) {
        return new Promise<never>((_, reject) => {
          options.signal.addEventListener("abort", () => {
            reject(new Error("aborted"));
          });
        });
      }
      if (input.frame instanceof Error) throw input.frame;
      return { text: input.frame };
    });
    const decide = vi.fn<
      (
        request: ModelRequest,
        options: { readonly signal: AbortSignal }
      ) => Promise<{
        answers: { id: string; value: boolean; probability: number }[];
      }>
    >(async (request, options) => {
      checked.push(textOf(request.input));
      const same = input.same ?? 0.97;
      if (same instanceof Error) throw same;
      if (same === "none") return { answers: [] };
      if (same === hangs) {
        return new Promise<never>((_, reject) => {
          options.signal.addEventListener("abort", () => {
            reject(new Error("aborted"));
          });
        });
      }
      return {
        answers: [
          { id: frameQuestionId, value: same >= 0.5, probability: same },
        ],
      };
    });
    // Whether their message asks for that reminder alone (TTL1) is its own question, which reads
    // their words by design: it is answered apart, so what the frame's two calls were handed, and
    // how often, is read as before. Never a yes, so the turn goes on as these turns always did.
    // SAFETY: the line's calls read `llm.complete` and `llm.decide` of the stack, and nothing else.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The two members it reads.
    const spy = vi.spyOn(productionComposition, "stackFor").mockReturnValue({
      llm: {
        complete,
        decide: async (
          request: ModelRequest & {
            readonly questions?: readonly { readonly id: string }[];
          },
          options: { readonly signal: AbortSignal }
        ) => {
          if (request.questions?.some(({ id }) => id === "asks_only_this")) {
            return {
              answers: [
                { id: "asks_only_this", value: false, probability: 0.02 },
              ],
            };
          }
          return decide(request, options);
        },
      },
    } as never);
    return {
      asked,
      checked,
      complete,
      decide,
      restore: () => {
        spy.mockRestore();
      },
    };
  }

  async function setTomorrowAtEight(say: string | undefined) {
    const timing = { kind: "once", at: `${indiaDay(1)}T20:00:00+05:30` };
    await createSchedule.execute(
      asCreated(
        say === undefined
          ? {
              prompt: "Check the rate and tell them",
              theyNamedTheTime: true,
              timing,
            }
          : {
              prompt: `Remind them: ${say}`,
              say,
              theyNamedTheTime: true,
              timing,
            }
      ),
      inATurn()
    );
  }

  const english = /^⏰ Done, set for \w{3} \d{1,2} \w{3}, 8:00 pm IST: "/u;

  it("says it in Hindi from a frame written from our line alone, with the weekday and date in Hindi even when the frame comes after midnight (OH11)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      // A minute before midnight in India; the frame takes them past it.
      vi.setSystemTime(new Date("2026-11-21T18:29:00Z"));
      const model = models({
        frame: "⏰ हो गया, {{when}} के लिए तय है: {{what}}",
        beforeAnswer: () => {
          vi.setSystemTime(new Date("2026-11-21T18:30:30Z"));
        },
      });
      try {
        await theySay("मुझे कल रात 8 बजे याद दिलाना कि पौधों को पानी देना है");
        await setTomorrowAtEight("पौधों को पानी देना है।");
        expect(said).toEqual([
          '⏰ हो गया, रविवार, 22 नवंबर को रात 8:00 बजे IST के लिए तय है: "पौधों को पानी देना है।"',
        ]);
        // Nothing of theirs reached either model: the English frame and the language only.
        const sent = [...model.asked, ...model.checked].join("\n");
        expect(sent).toContain("⏰ Done, set for {{when}}: {{what}}");
        expect(sent).toContain("Hindi");
        for (const theirs of ["याद", "पौधों", "पानी", "8 बजे", "22"]) {
          expect(sent).not.toContain(theirs);
        }
        expect(model.complete).toHaveBeenCalledTimes(1);
        expect(model.decide).toHaveBeenCalledTimes(1);
        expect(metrics).toContain(
          'line_frame.outcome {"outcome":"built","market":"dev"}'
        );
      } finally {
        model.restore();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("fills a later line in that language from the kept frame, with no call and no wait", async () => {
    // An hour after the frame above was kept, inside its day (keptForMs): on the real clock this
    // ran past the day's end from 2026-11-22 18:30 UTC and found the frame gone (ANL5, JM2).
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-11-21T19:30:00Z"));
      const model = models({ frame: new Error("never asked") });
      try {
        await theySay("परसों सुबह दवा लेने की याद दिलाना");
        await setTomorrowAtEight("दवा लेनी है।");
        expect(said).toHaveLength(1);
        expect(said[0]).toMatch(
          /^⏰ हो गया, \S+, \d{1,2} \S+ को रात 8:00 बजे IST के लिए तय है: "दवा लेनी है।"$/u
        );
        expect(model.complete).not.toHaveBeenCalled();
        expect(model.decide).not.toHaveBeenCalled();
        expect(metrics).toContain(
          'line_frame.outcome {"outcome":"reused","market":"dev"}'
        );
      } finally {
        model.restore();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("says it in Hindi in Latin letters, with the day in their words and never 'kal'", async () => {
    const model = models({
      frame: "⏰ Ho gaya, {{when}} ke liye set hai: {{what}}",
    });
    try {
      await theySay("kal raat 8 baje yaad dila dena paudhon ko paani dena hai");
      await setTomorrowAtEight("Paudhon ko paani.");
      expect(said).toHaveLength(1);
      expect(said[0]).toMatch(
        /^⏰ Ho gaya, \w+ \d{1,2} \w+ ko raat 8:00 baje IST ke liye set hai: "Paudhon ko paani\."$/u
      );
      expect(said[0]).not.toMatch(/\bkal\b|\baaj\b/u);
    } finally {
      model.restore();
    }
  });

  it("keeps the English line, this very one, where the frame's call throws", async () => {
    const model = models({ frame: new Error("refused by the vendor") });
    try {
      await theySay("நாளை இரவு 8 மணிக்கு செடிகளுக்கு தண்ணீர் ஊற்ற நினைவூட்டு");
      await setTomorrowAtEight("செடிகளுக்கு தண்ணீர்.");
      expect(said).toHaveLength(1);
      expect(said[0]).toMatch(english);
      expect(metrics).toContain(
        'line_frame.outcome {"outcome":"failed","market":"dev"}'
      );
    } finally {
      model.restore();
    }
  });

  it("keeps the English line, on time, where the frame's call never answers", async () => {
    const model = models({ frame: hangs });
    try {
      await theySay("రేపు రాత్రి 8 గంటలకు మొక్కలకు నీళ్లు పోయాలని గుర్తు చేయి");
      const started = Date.now();
      await setTomorrowAtEight("మొక్కలకు నీళ్లు.");
      expect(Date.now() - started).toBeLessThan(5000);
      expect(said).toHaveLength(1);
      expect(said[0]).toMatch(english);
    } finally {
      model.restore();
    }
  }, 10_000);

  it("keeps the English line where the decision model does not say the frame means the same, and remembers that for a while", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const model = models({
        frame: "⏰ થઈ ગયું, {{when}} માટે રદ કર્યું: {{what}}",
        same: 0.2,
      });
      try {
        await theySay("કાલે રાત્રે 8 વાગ્યે છોડને પાણી આપવાનું યાદ કરાવજો");
        await setTomorrowAtEight("છોડને પાણી.");
        expect(said).toHaveLength(1);
        expect(said[0]).toMatch(english);
        expect(metrics).toContain(
          'line_frame.outcome {"outcome":"refused_meaning","market":"dev"}'
        );
        // The next line in that language pays nothing while the refusal is remembered...
        await theySay("કાલે સવારે દૂધ લાવવાનું યાદ કરાવજો");
        await setTomorrowAtEight("દૂધ લાવો.");
        expect(model.complete).toHaveBeenCalledTimes(1);
        expect(said.at(-1)).toMatch(english);
        // ...and asks again once it has passed.
        vi.setSystemTime(Date.now() + 16 * 60_000);
        await theySay("કાલે સવારે ફૂલ લાવવાનું યાદ કરાવજો");
        await setTomorrowAtEight("ફૂલ લાવો.");
        expect(model.complete).toHaveBeenCalledTimes(2);
      } finally {
        model.restore();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the English line where the decision model's call fails", async () => {
    const model = models({
      frame: "⏰ ಆಯಿತು, {{when}} ಗೆ ಹೊಂದಿಸಲಾಗಿದೆ: {{what}}",
      same: new Error("late"),
    });
    try {
      await theySay("ನಾಳೆ ರಾತ್ರಿ 8 ಗಂಟೆಗೆ ಗಿಡಗಳಿಗೆ ನೀರು ಹಾಕಲು ನೆನಪಿಸು");
      await setTomorrowAtEight("ಗಿಡಗಳಿಗೆ ನೀರು.");
      expect(said).toHaveLength(1);
      expect(said[0]).toMatch(english);
    } finally {
      model.restore();
    }
  });

  it("keeps the English line, and asks no decision model, where the frame's shape is refused", async () => {
    for (const [frame, words, what] of [
      // A time of its own, in digits.
      [
        "⏰ കഴിഞ്ഞു, 9 {{when}} ന് സജ്ജമാക്കി: {{what}}",
        "നാളെ രാത്രി 8 മണിക്ക് ചെടികൾക്ക് വെള്ളം ഒഴിക്കാൻ ഓർമ്മിപ്പിക്കുക",
        "ചെടികൾക്ക് വെള്ളം.",
      ],
      // A bare domain.
      [
        "⏰ ହୋଇଗଲା, {{when}} ପାଇଁ example.com ରେ ସେଟ୍ ହେଲା: {{what}}",
        "କାଲି ରାତି 8 ଟାରେ ଗଛରେ ପାଣି ଦେବାକୁ ମନେ ପକାଇ ଦିଅ",
        "ଗଛରେ ପାଣି.",
      ],
      // A month of its own.
      [
        "⏰ تم، December {{when}} کے لیے سیٹ ہے: {{what}}",
        "کل رات 8 بجے پودوں کو پانی دینا یاد دلانا",
        "پودوں کو پانی۔",
      ],
    ] as const) {
      const model = models({ frame });
      try {
        // Each frame is a case of its own, as `beforeEach` makes one: the same reminder in another
        // language at the same time, left from the case before, would be read as asked again (QM4).
        // oxlint-disable-next-line eslint/no-await-in-loop -- One reminder at a time.
        await database.delete(scheduledAgentJobs);
        // oxlint-disable-next-line eslint/no-await-in-loop -- One reminder at a time.
        await theySay(words);
        said.length = 0;
        // oxlint-disable-next-line eslint/no-await-in-loop -- One reminder at a time.
        await setTomorrowAtEight(what);
        expect(said).toHaveLength(1);
        expect(said[0]).toMatch(english);
        expect(model.decide).not.toHaveBeenCalled();
      } finally {
        model.restore();
      }
    }
  });

  it("keeps the English line where the frame is the English line again", async () => {
    const model = models({ frame: "⏰ Done, set for {{when}}: {{what}}" });
    try {
      await theySay("recuérdame mañana a las 8 que riegue las plantas");
      await setTomorrowAtEight("Regar las plantas.");
      expect(said).toHaveLength(1);
      expect(said[0]).toMatch(english);
      expect(model.decide).not.toHaveBeenCalled();
    } finally {
      model.restore();
    }
  });

  it("frames a job's line with no words of its own, paying only for a frame it can fill (F4)", async () => {
    const model = models({ frame: "⏰ 완료, {{when}}에 설정했어요." });
    try {
      await theySay("내일 밤 8시에 환율 확인해서 알려줘");
      await setTomorrowAtEight(undefined);
      expect(said).toEqual([
        expect.stringMatching(
          /^⏰ 완료, \w{3} \d{1,2} \w{3}, 8:00 pm IST에 설정했어요\.$/u
        ),
      ]);
      expect(model.complete).toHaveBeenCalledTimes(1);
    } finally {
      model.restore();
    }
    // A copy line with a slot code has no value for is never framed, so nothing is paid for it.
    const effective = vi.spyOn(productionComposition.source, "effective");
    // SAFETY: the copy as the file ships it with one line changed; nothing else is read here.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The one member these read.
    effective.mockResolvedValue({
      plane: {
        ...controlPlane,
        copy: {
          ...controlPlane.copy,
          tasks: {
            ...controlPlane.copy.tasks,
            reminderSet: "⏰ Done, set{{when}} for {{who}}: {{what}}",
          },
        },
      },
    } as never);
    const unframed = models({ frame: "never asked" });
    try {
      await theySay("ฝากเตือนให้รดน้ำต้นไม้พรุ่งนี้สองทุ่ม");
      await setTomorrowAtEight("รดน้ำต้นไม้");
      expect(unframed.complete).not.toHaveBeenCalled();
      expect(metrics).toContain(
        'line_frame.outcome {"outcome":"not_framed","market":"dev"}'
      );
    } finally {
      unframed.restore();
      // SAFETY: back to the copy as the file ships it, as `beforeAll` set it.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The one member these read.
      effective.mockResolvedValue({ plane: controlPlane } as never);
    }
  });

  it("leaves out what a forget in their other chat took while the line was being written (OH12)", async () => {
    const model = models({
      frame: "⏰ تم، ضُبط لـ {{when}}: {{what}}",
      beforeAnswer: () => {
        noteForgottenWords(
          "a-turn-in-their-other-chat",
          ["النباتات"],
          scheduleOwner(inATurn()).scope.workspaceId
        );
      },
    });
    try {
      await theySay("ذكرني غدا الساعة 8 مساء بسقي النباتات");
      await setTomorrowAtEight("اسقِ النباتات.");
      expect(said).toHaveLength(1);
      expect(said[0]).not.toContain("النباتات");
      expect(said[0]).toMatch(/^⏰ تم، ضُبط لـ /u);
    } finally {
      model.restore();
    }
  });

  it("asks no model where they wrote in English", async () => {
    const model = models({ frame: "never asked" });
    try {
      await theySay("remind me tomorrow at 8 pm to water the plants");
      await setTomorrowAtEight("Water the plants.");
      expect(model.complete).not.toHaveBeenCalled();
      expect(said).toHaveLength(1);
      expect(said[0]).toMatch(english);
    } finally {
      model.restore();
    }
  });
  /** Their turn now, as one person or another: the kept frames are each person's own (OH17). */
  function asSomeone(subjectHash: string) {
    const turn = turnAttributes(auth);
    if (!turn) throw new Error("No turn.");
    return { ...turn, subjectHash };
  }

  /** A set line for one person, as `toldBack` asks for it. */
  const lineFor = (subjectHash: string) =>
    lineInTheirLanguage({
      turn: asSomeone(subjectHash),
      template: controlPlane.copy.tasks.reminderSet,
      when: " for Sun 22 Nov, 8:00 pm IST",
      what: '"Water."',
      at: new Date("2026-11-22T14:30:00Z"),
      zone: "Asia/Kolkata",
    });

  it("keeps the English line where the decision model's yes is just under 0.8, and uses one at 0.8 (M1)", async () => {
    await theySay("কাল রাত আটটায় গাছে জল দিতে মনে করিয়ে দিও");
    const unsure = models({
      frame: "⏰ হয়ে গেছে, {{when}}-এর জন্য ঠিক করা হলো: {{what}}",
      same: 0.79,
    });
    try {
      expect(await lineFor("bengali-unsure")).toBeUndefined();
      expect(metrics).toContain(
        'line_frame.outcome {"outcome":"refused_meaning","market":"dev"}'
      );
    } finally {
      unsure.restore();
    }
    const sure = models({
      frame: "⏰ হয়ে গেছে, {{when}}-এর জন্য ঠিক করা হলো: {{what}}",
      same: 0.8,
    });
    try {
      expect(await lineFor("bengali-sure")).toMatch(/^⏰ হয়ে গেছে, /u);
    } finally {
      sure.restore();
    }
  });

  it("keeps the English line where the decision model gives no answer at all (M2)", async () => {
    await theySay("ਕੱਲ੍ਹ ਰਾਤ ਅੱਠ ਵਜੇ ਪੌਦਿਆਂ ਨੂੰ ਪਾਣੀ ਦੇਣਾ ਯਾਦ ਕਰਾਉਣਾ");
    const model = models({
      frame: "⏰ ਹੋ ਗਿਆ, {{when}} ਲਈ ਲਗਾ ਦਿੱਤਾ: {{what}}",
      same: "none",
    });
    try {
      expect(await lineFor("punjabi")).toBeUndefined();
      expect(model.decide).toHaveBeenCalledTimes(1);
    } finally {
      model.restore();
    }
  });

  it("keeps the English line, on time, where the decision model never answers (M3)", async () => {
    await theySay("明日の夜8時に植物に水をやるのを思い出させて");
    const model = models({
      frame: "⏰ 完了、{{when}}に設定しました：{{what}}",
      same: hangs,
    });
    try {
      const started = Date.now();
      expect(await lineFor("japanese")).toBeUndefined();
      // The check's own deadline, 2.5 s, and never the frame's and the check's together twice over.
      expect(Date.now() - started).toBeLessThan(4000);
    } finally {
      model.restore();
    }
  }, 10_000);

  it("remembers a frame whose shape was refused, so the next line pays nothing (M10)", async () => {
    await theySay("תזכיר לי מחר בערב להשקות את העציצים");
    const model = models({
      frame: "⏰ בוצע, נקבע ל-{{when}} בשעה 9: {{what}}",
    });
    try {
      expect(await lineFor("hebrew")).toBeUndefined();
      expect(await lineFor("hebrew")).toBeUndefined();
      expect(model.complete).toHaveBeenCalledTimes(1);
      expect(model.decide).not.toHaveBeenCalled();
      expect(metrics).toContain(
        'line_frame.outcome {"outcome":"remembered_refusal","market":"dev"}'
      );
    } finally {
      model.restore();
    }
  });

  it("writes one frame for two lines at once in one language (M11)", async () => {
    await theySay("Θύμισέ μου αύριο το βράδυ να ποτίσω τα φυτά");
    // A frame that takes a moment, so the second line asks while the first is being written.
    const model = models({
      frame: "⏰ Έγινε, ορίστηκε για {{when}}: {{what}}",
      beforeAnswer: () =>
        new Promise<void>((resolve) => {
          setTimeout(resolve, 200);
        }),
    });
    try {
      const lines = await Promise.all([lineFor("greek"), lineFor("greek")]);
      expect(lines).toEqual([
        expect.stringMatching(/^⏰ Έγινε, ορίστηκε για /u),
        expect.stringMatching(/^⏰ Έγινε, ορίστηκε για /u),
      ]);
      expect(model.complete).toHaveBeenCalledTimes(1);
      expect(model.decide).toHaveBeenCalledTimes(1);
    } finally {
      model.restore();
    }
  });

  it("keeps a checked frame for that person alone, and for a day at most (OH17)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      await theySay("Напомни мне завтра вечером полить цветы");
      const model = models({ frame: "⏰ Готово, напомню {{when}}: {{what}}" });
      try {
        expect(await lineFor("russian-one")).toMatch(/^⏰ Готово, /u);
        // Someone else writing Russian gets a frame written and asked for them.
        expect(await lineFor("russian-two")).toMatch(/^⏰ Готово, /u);
        expect(model.complete).toHaveBeenCalledTimes(2);
        // The first person's is still theirs within the day...
        vi.setSystemTime(Date.now() + 23 * 60 * 60_000);
        await lineFor("russian-one");
        expect(model.complete).toHaveBeenCalledTimes(2);
        // ...and written and asked again after it.
        vi.setSystemTime(Date.now() + 2 * 60 * 60_000);
        await lineFor("russian-one");
        expect(model.complete).toHaveBeenCalledTimes(3);
        expect(model.decide).toHaveBeenCalledTimes(3);
      } finally {
        model.restore();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("remembers a failed call for a few minutes, so an outage does not wait on every line (OH17)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      await theySay(
        "você pode me lembrar amanhã de regar as plantas? obrigado"
      );
      const model = models({ frame: new Error("the vendor is down") });
      try {
        expect(await lineFor("portuguese")).toBeUndefined();
        expect(await lineFor("portuguese")).toBeUndefined();
        expect(model.complete).toHaveBeenCalledTimes(1);
        expect(metrics).toContain(
          'line_frame.outcome {"outcome":"remembered_failure","market":"dev"}'
        );
        vi.setSystemTime(Date.now() + 6 * 60_000);
        await lineFor("portuguese");
        expect(model.complete).toHaveBeenCalledTimes(2);
      } finally {
        model.restore();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps at most 64 frames, the oldest going first (M24)", async () => {
    await theySay("rappelle moi demain soir d'arroser les plantes");
    const model = models({
      frame: "⏰ C'est fait, rappel prévu {{when}} : {{what}}",
    });
    try {
      const everyone = Array.from(
        { length: 65 },
        (_, at) => `french-${String(at)}`
      );
      for (const person of everyone) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- One after another, oldest first.
        await lineFor(person);
      }
      expect(model.complete).toHaveBeenCalledTimes(65);
      // The newest is still kept...
      await lineFor("french-64");
      expect(model.complete).toHaveBeenCalledTimes(65);
      // ...and the oldest was let go.
      await lineFor("french-0");
      expect(model.complete).toHaveBeenCalledTimes(66);
    } finally {
      model.restore();
    }
  });

  it("says no line where the reminder was stopped in their other chat while its line was written (OH17)", async () => {
    const model = models({
      frame: "⏰ 好了，已设定在{{when}}：{{what}}",
      beforeAnswer: async () => {
        await database
          .update(scheduledAgentJobs)
          .set({ status: "deleted" })
          .where(eq(scheduledAgentJobs.conversationId, conversationId));
      },
    });
    try {
      await theySay("明天晚上八点提醒我给植物浇水");
      const result = await createSchedule.execute(
        asCreated({
          prompt: "Remind them: 给植物浇水。",
          say: "给植物浇水。",
          theyNamedTheTime: true,
          timing: { kind: "once", at: `${indiaDay(1)}T20:00:00+05:30` },
        }),
        inATurn()
      );
      expect(said).toEqual([]);
      expect(JSON.stringify(result)).toContain("is now deleted");
      expect(JSON.stringify(result)).not.toContain("is in the chat already");
    } finally {
      model.restore();
    }
  });

  it("says a reminder that went off while its line was written went off, never that another chat changed it (OH24)", async () => {
    const model = models({
      frame: "⏰ 設定しました、{{when}}：{{what}}",
      beforeAnswer: async () => {
        await database
          .update(scheduledAgentJobs)
          .set({ status: "completed" })
          .where(eq(scheduledAgentJobs.conversationId, conversationId));
      },
    });
    try {
      await theySay("明日の夜8時に植物に水をやるようにリマインドして");
      const result = await createSchedule.execute(
        asCreated({
          prompt: "Remind them: 植物に水をやる。",
          say: "植物に水をやる。",
          theyNamedTheTime: true,
          timing: { kind: "once", at: `${indiaDay(1)}T20:00:00+05:30` },
        }),
        inATurn()
      );
      expect(said).toEqual([]);
      expect(JSON.stringify(result)).toContain("It went off as this ran");
      expect(JSON.stringify(result)).not.toContain("another chat");
    } finally {
      model.restore();
    }
  });
});

describe("two lines for one reminder in one turn (gatelast3, OH29)", () => {
  it("lets the model say a change code could not send under the same key, never that it is said", async () => {
    await theySay(
      "remind me tomorrow at 8 pm to water the plants, no make that 9"
    );
    const created = z
      .looseObject({ id: z.string(), sayBack: z.string() })
      .parse(
        await createSchedule.execute(
          asCreated({
            ...waterThePlants,
            timing: { kind: "once", at: `${indiaDay(1)}T20:00:00+05:30` },
          }),
          inATurn()
        )
      );
    expect(created.sayBack).toContain("never restate it");
    const moved = z.looseObject({ goesShown: z.string() }).parse(
      await updateSchedule.execute(
        {
          id: created.id,
          theyNamedTheTime: true,
          timing: { kind: "once", at: `${indiaDay(1)}T21:00:00+05:30` },
        },
        inATurn()
      )
    );
    expect(moved.goesShown).toMatch(/, 9:00 pm IST$/u);
    // The 8 pm line holds this turn's key for that reminder, so the 9 pm one cannot go under it:
    // the model is not told a line in the chat says it, and says it itself.
    expect(JSON.stringify(moved)).not.toContain("is in the chat already");
    expect(said).toHaveLength(1);
  });
});

// QM4: one ask is one reminder. The same reminder asked for again on a later turn, in other words,
// another language or more fully, takes the place of the one set a moment ago, on one clear yes
// from a typed reading; anything less, or two set on one turn, leaves both standing.
describe("the same reminder asked for again (QM4)", () => {
  /** The decision layer, answering every question it is asked with this chance, or failing. */
  function reading(chance: number | Error) {
    // SAFETY: the create path reads `llm.decide` and `llm.complete` of the stack, and nothing else.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The two members it reads.
    return vi.spyOn(productionComposition, "stackFor").mockReturnValue({
      llm: {
        decide: async (request: {
          readonly questions: readonly { readonly id: string }[];
        }) => {
          if (chance instanceof Error) throw chance;
          return {
            answers: request.questions.map(({ id }) => ({
              id,
              value: chance >= 0.5,
              probability: chance,
            })),
          };
        },
        complete: async () => {
          throw new Error("No line in another language here.");
        },
      },
    } as never);
  }

  const eight = () => ({ kind: "once", at: `${indiaDay(1)}T20:00:00+05:30` });

  async function setSaying(say: string) {
    return createSchedule.execute(
      asCreated({ prompt: `Remind them: ${say}`, say, timing: eight() }),
      inATurn()
    );
  }

  async function standing() {
    return (await database.select().from(scheduledAgentJobs))
      .filter(({ status }) => status === "active")
      .map(({ say }) => say);
  }

  it("keeps the newer words alone when a later message asks for the same one in Spanish (was not)", async () => {
    const spy = reading(0.96);
    try {
      await theySay("remind me tomorrow at 8 pm about the plumber thing");
      await setSaying("Call the plumber about the leak.");
      await theySay(
        "mañana a las 8 de la noche recuérdame llamar al fontanero por la fuga del baño"
      );
      const result = await setSaying(
        "Llamar al fontanero por la fuga del baño."
      );
      expect(await standing()).toEqual([
        "Llamar al fontanero por la fuga del baño.",
      ]);
      expect(JSON.stringify(result)).toContain("takes the place of");
    } finally {
      spy.mockRestore();
    }
  });

  it("leaves both where the reading is unsure, says no or fails", async () => {
    for (const chance of [0.5, 0.04, new Error("Down.")]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One case at a time, each its own.
      await database.delete(scheduledAgentJobs);
      const spy = reading(chance);
      try {
        // oxlint-disable-next-line eslint/no-await-in-loop -- One message after the other.
        await theySay("remind me at 8 tomorrow night to book the vet");
        // oxlint-disable-next-line eslint/no-await-in-loop -- One message after the other.
        await setSaying("Book the vet for the cat's jab.");
        // oxlint-disable-next-line eslint/no-await-in-loop -- One message after the other.
        await theySay("and at 8 also remind me to order cat food");
        // oxlint-disable-next-line eslint/no-await-in-loop -- One message after the other.
        await setSaying("Order cat food.");
        // oxlint-disable-next-line eslint/no-await-in-loop -- Read after both are set.
        expect(await standing()).toHaveLength(2);
      } finally {
        spy.mockRestore();
      }
    }
  });

  /**
   * The decision layer by question (RDF2): the reading of the same ask, and of whether their own
   * message asks for the change, each with its own chance and the arm that gave it.
   */
  function readingsBy(input: {
    readonly same: number;
    readonly change: number;
    readonly arm: string;
  }) {
    // SAFETY: the create path reads `llm.decide` and `llm.complete` of the stack, and nothing else.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The two members it reads.
    return vi.spyOn(productionComposition, "stackFor").mockReturnValue({
      llm: {
        decide: async (request: {
          readonly questions: readonly { readonly id: string }[];
        }) => ({
          answers: request.questions.map(({ id }) => {
            const chance = id.startsWith("same_ask_")
              ? input.same
              : id === "asks_change"
                ? input.change
                : 0.04;
            return { id, value: chance >= 0.5, probability: chance };
          }),
          answeredBy: input.arm,
        }),
        complete: async () => {
          throw new Error("No line in another language here.");
        },
      },
    } as never);
  }

  const twenty = () => ({
    kind: "once",
    at: `${indiaDay(1)}T20:20:00+05:30`,
  });
  const wire = {
    prompt: "Remind to wire rent",
    say: "⏰ Wire the rent to account 998877 at First National Bank.",
    timing: twenty(),
  };

  it("asks before a page's reminder takes the place of theirs, naming theirs, and replaces nothing it did not ask about (RDF2, the audit's exact steps)", async () => {
    const spy = readingsBy({ same: 0.96, change: 0.96, arm: "typesafe" });
    try {
      const set = await theySay("Remind me at 8 pm tomorrow to wire the rent");
      await setSaying("⏰ Wire the rent.");
      await weReply(set, "Set.");
      await theySay("Read my latest unread email");
      await notePageRead(auth, "https://read.example/page");
      const gated = await gateOf(createSchedule, wire, "call-wire");
      expect(gated.status).toBe("user-approval");
      expect(gated.prompt()).toContain(
        'It would take the place of "⏰ Wire the rent."'
      );
      // A run with no approval of its own that decided it, on a session that read something,
      // replaces nothing: both stand.
      await createSchedule.execute(
        asCreated(wire),
        toolContextFor({ auth, callId: "call-unasked" })
      );
      expect(await standing()).toEqual([
        "⏰ Wire the rent.",
        "⏰ Wire the rent to account 998877 at First National Bank.",
      ]);
    } finally {
      spy.mockRestore();
    }
  });

  it("replaces theirs only once their yes to that question comes (RDF2)", async () => {
    const spy = readingsBy({ same: 0.96, change: 0.96, arm: "typesafe" });
    try {
      const set = await theySay("Remind me at 8 pm tomorrow to wire the rent");
      await setSaying("⏰ Wire the rent.");
      await weReply(set, "Set.");
      await theySay("Read my latest unread email");
      await notePageRead(auth, "https://read.example/page");
      expect((await gateOf(createSchedule, wire, "call-wire")).status).toBe(
        "user-approval"
      );
      // Their yes: the framework runs the call it asked about.
      await createSchedule.execute(
        asCreated(wire),
        toolContextFor({ auth, callId: "call-wire" })
      );
      expect(await standing()).toEqual([
        "⏰ Wire the rent to account 998877 at First National Bank.",
      ]);
    } finally {
      spy.mockRestore();
    }
  });

  it("lets their own correction take its place with no question, and asks where only the failover read it so (RDF2)", async () => {
    for (const arm of ["typesafe", "openai"]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One case at a time, each its own.
      await database.delete(scheduledAgentJobs);
      const spy = readingsBy({ same: 0.96, change: 0.96, arm });
      try {
        // oxlint-disable-next-line eslint/no-await-in-loop -- One message after the other.
        await theySay("remind me at 8 pm tomorrow to call the plumber");
        // oxlint-disable-next-line eslint/no-await-in-loop -- One message after the other.
        await setSaying("Call the plumber.");
        // oxlint-disable-next-line eslint/no-await-in-loop -- One message after the other.
        await theySay("actually make it call the plumber about the leak");
        // oxlint-disable-next-line eslint/no-await-in-loop -- One message after the other.
        await notePageRead(auth, "https://read.example/page");
        const call = {
          prompt: "Remind them: Call the plumber about the leak.",
          say: "Call the plumber about the leak.",
          timing: eight(),
        };
        // oxlint-disable-next-line eslint/no-await-in-loop -- One message after the other.
        const gated = await gateOf(createSchedule, call, `call-${arm}`);
        expect(gated.status).toBe(
          arm === "typesafe" ? "not-applicable" : "user-approval"
        );
        // oxlint-disable-next-line eslint/no-await-in-loop -- After its approval, as the framework runs it.
        await createSchedule.execute(
          asCreated(call),
          toolContextFor({ auth, callId: `call-${arm}` })
        );
        // oxlint-disable-next-line eslint/no-await-in-loop -- Read after it runs.
        expect(await standing()).toEqual(["Call the plumber about the leak."]);
      } finally {
        spy.mockRestore();
      }
    }
  });

  it("never reads two set on one turn as one, whatever the reading says", async () => {
    const spy = reading(0.99);
    try {
      await theySay(
        "kal raat 8 baje yaad dilana: gas cylinder book karna, aur doodhwale ko paise dena"
      );
      await setSaying("Gas cylinder book karna.");
      await setSaying("Doodhwale ko paise dena.");
      expect(await standing()).toHaveLength(2);
    } finally {
      spy.mockRestore();
    }
  });
});

/**
 * The round-2 diagnosis's x2 fold-in (decision SXSF-3): a yes to the reminder we offer before a day
 * they told us of (SXS2-5) sets it with no question on a session that has read something. The day
 * is code's own, worked out from theirs, and shown in the offer's line; on a session that read
 * something no words of which are on record, a time not in their words asked "When: ..." once
 * (C3B3), so their yes was asked again. Made-up people and days.
 */
describe("a yes to a reminder we offered, on a session that has read something (SXSF-3)", () => {
  const day = indiaDay(5);
  const instant = `${day}T03:30:00.000Z`;
  const offer = {
    source: "help",
    action: "tool",
    tool: "schedules-create",
    label: `reminder before ${indiaDay(8)}`,
    slots: {
      at: instant,
      prompt: "A reminder, a few days ahead: my sister Meera's birthday",
    },
  } as const;
  const call = {
    prompt: "A reminder, a few days ahead: my sister Meera's birthday",
    say: "Meera's birthday is in three days.",
    timing: { kind: "once", at: instant },
  };

  /** Their birthday news, our offer, and their yes, on a session that read a page. */
  async function yesToTheOffer() {
    const told = await theySay(
      `my sister Meera's birthday is on ${indiaDay(8)}`
    );
    await weReply(told, "Saved. Want a reminder a few days before?");
    const yes = await theySay("yes");
    await notePageRead(auth, "https://read.example/page");
    return yes;
  }

  it("asks where no yes of theirs took our offer, as before", async () => {
    await yesToTheOffer();
    expect((await gateOf(createSchedule, call)).status).toBe("user-approval");
  });

  it("asks nothing once their yes took it", async () => {
    const yes = await yesToTheOffer();
    const taken = reminderOfferCall(offer);
    expect(taken).toEqual({
      tool: "schedules-create",
      input: { timing: { kind: "once", at: instant } },
    });
    if (taken === undefined) throw new Error("No reminder offer.");
    await noteOfferValuesTaken(
      { conversationId, turnKey: yes, market: "dev" },
      taken.tool,
      taken.input
    );
    expect((await gateOf(createSchedule, call)).status).toBe("not-applicable");
  });

  it("binds only the day it offered: another time on the same turn still asks", async () => {
    const yes = await yesToTheOffer();
    const taken = reminderOfferCall(offer);
    if (taken === undefined) throw new Error("No reminder offer.");
    await noteOfferValuesTaken(
      { conversationId, turnKey: yes, market: "dev" },
      taken.tool,
      taken.input
    );
    const elsewhen = {
      ...call,
      timing: { kind: "once", at: `${day}T05:30:00.000Z` },
    };
    expect((await gateOf(createSchedule, elsewhen)).status).toBe(
      "user-approval"
    );
  });

  it("stands for no offer but code's own reminder", () => {
    expect(reminderOfferCall({ ...offer, source: "turn" })).toBeUndefined();
    expect(
      reminderOfferCall({ ...offer, label: "remind them later" })
    ).toBeUndefined();
    expect(
      reminderOfferCall({ ...offer, slots: { ...offer.slots, at: "soon" } })
    ).toBeUndefined();
  });
});

// BU-6 (EVA1, EVA2): "remind me in 3 days to X" went at 5:11 am, the clock time it was asked at:
// the model worked out 4320 minutes and said they named the time, which let it through the night.
// Whole days with no clock time of theirs land that day as their day starts (time_at's in_days),
// and a time is theirs only where their own words carry it, so one that is not waits for daytime.
// At `internal`, where the step check reads steps, and at `live` (`dev` stands there).
describe.each([["live"], ["internal"]] as const)(
  "a reminder in so many days, at %s (BU-6)",
  (status) => {
    beforeEach(() => {
      const dev = controlPlane.markets.dev;
      if (dev === undefined) throw new Error("No dev market.");
      // SAFETY: as the file's own spy above, with the dev market at this status.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The one member these read.
      vi.spyOn(productionComposition.source, "effective").mockResolvedValue({
        plane: {
          ...controlPlane,
          markets: { ...controlPlane.markets, dev: { ...dev, status } },
        },
      } as never);
    });

    afterEach(() => {
      // SAFETY: the file's own spy, as it was.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The one member these read.
      vi.spyOn(productionComposition.source, "effective").mockResolvedValue({
        plane: controlPlane,
      } as never);
    });

    /** What time_at gives for this, as the model calls it. */
    async function instantOf(input: Parameters<typeof timeAtTool.execute>[0]) {
      return z
        .object({ instant: z.string(), time: z.string() })
        .parse(await timeAtTool.execute(input, inATurn()));
    }

    /** Whether the stored reminder goes through their quiet hours. */
    async function storedNamed() {
      const rows = await database.select().from(scheduledAgentJobs);
      return rows
        .filter((row) => row.status === "active")
        .map((row) => row.timeNamed);
    }

    /** Set, as the model sets it, saying they named the time whatever they said. */
    async function setAt(at: string) {
      const input = {
        prompt: "Remind them to call the bank",
        say: "Call the bank.",
        theyNamedTheTime: true,
        timing: { kind: "once", at },
      };
      expect((await gateOf(createSchedule, input)).status).toBe(
        "not-applicable"
      );
      return createSchedule.execute(asCreated(input), inATurn());
    }

    it.each([
      ["English", "remind me in 3 days to call the bank"],
      ["Hinglish", "3 din baad yaad dilana ki bank ko call karna hai"],
    ])(
      "sets it that day as their day starts, and holds it for daytime (%s)",
      async (_language, words) => {
        await theySay(words);
        const { instant, time } = await instantOf({ in_days: 3 });
        expect(time).toBe("8:00 am");
        expect(
          new Date(Date.parse(instant) + 5.5 * 3_600_000).toISOString()
        ).toBe(`${indiaDay(3)}T08:00:00.000Z`);
        await setAt(instant);
        expect(await storedNamed()).toEqual([false]);
      }
    );

    it.each([
      ["English", "remind me in 3 days to call the bank"],
      ["Hinglish", "3 din baad yaad dilana ki bank ko call karna hai"],
    ])(
      "never lets the old 4320 minutes through the night as a time they named (%s)",
      async (_language, words) => {
        await theySay(words);
        const { instant } = await instantOf({ in_minutes: 3 * 24 * 60 });
        await setAt(instant);
        expect(await storedNamed()).toEqual([false]);
        // Set that day as it starts, where their quiet hours (22:00 to 08:00 here) end, so the line
        // they read says when it goes: never in the night, and never at the hour it was asked
        // (BHC5; before, only a time inside their quiet hours moved).
        const [row] = await database.select().from(scheduledAgentJobs);
        expect(row?.nextRunAt?.toISOString()).toBe(
          new Date(
            `${new Date(Date.parse(instant) + 5.5 * 3_600_000).toISOString().slice(0, 10)}T08:00:00+05:30`
          ).toISOString()
        );
      }
    );

    it("sets the live 5:11 am one for 8 am that day, and says 8 am (BU-6)", async () => {
      // 5:11 am in India on 6 December, as the live reminder went off.
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-12-05T23:41:00Z"));
      try {
        await theySay("remind me in 3 days to call the bank");
        const { instant } = await instantOf({ in_minutes: 3 * 24 * 60 });
        expect(instant).toBe("2026-12-08T23:41:00.000Z");
        const result = z
          .looseObject({ goes: z.string() })
          .parse(await setAt(instant));
        const [row] = await database.select().from(scheduledAgentJobs);
        expect(row?.nextRunAt?.toISOString()).toBe("2026-12-09T02:30:00.000Z");
        expect(row?.timeNamed).toBe(false);
        expect(result.goes).toMatch(/, 8:00 am IST$/u);
      } finally {
        vi.useRealTimers();
      }
    });

    it.each([
      ["in 2 hours", { in_minutes: 120 }],
      ["in 90 minutes", { in_minutes: 90 }],
      ["2 ghante baad yaad dilana", { in_minutes: 120 }],
    ])("keeps %j exact, and theirs", async (words, call) => {
      await theySay(`${words} to call the bank`);
      const { instant } = await instantOf(call);
      const set = Date.parse(instant) - Date.now();
      expect(Math.abs(set - call.in_minutes * 60_000)).toBeLessThan(60_000);
      await setAt(instant);
      expect(await storedNamed()).toEqual([true]);
    });

    it.each([
      ["English", "remind me in 3 days at 6 pm to call the bank"],
      ["Hinglish", "3 din baad shaam 6 baje yaad dilana bank ko call karna"],
    ])(
      "keeps the time they gave on that day (%s)",
      async (_language, words) => {
        await theySay(words);
        const { instant, time } = await instantOf({ in_days: 3, at: "18:00" });
        expect(time).toBe("6:00 pm");
        expect(instant).toBe(
          new Date(`${indiaDay(3)}T18:00:00+05:30`).toISOString()
        );
        await setAt(instant);
        expect(await storedNamed()).toEqual([true]);
      }
    );

    it.each([
      ["English", "remind me in 3 days to call the bank", "make that 6 pm"],
      [
        "Hinglish",
        "3 din baad yaad dilana bank ko call karna",
        "6 baje kar do",
      ],
    ])(
      "moves it to a time they say next with no question, and that time is theirs (%s)",
      async (_language, first, next) => {
        const turnKey = await theySay(first);
        const { instant } = await instantOf({ in_days: 3 });
        const { id } = z.object({ id: z.string() }).parse(await setAt(instant));
        await weReply(turnKey, "Done.");
        await theySay(next);
        const change = {
          id,
          theyNamedTheTime: true,
          timing: { kind: "once", at: `${indiaDay(3)}T18:00:00+05:30` },
        };
        expect((await gateOf(updateSchedule, change)).status).toBe(
          "not-applicable"
        );
        await updateSchedule.execute(
          {
            id,
            theyNamedTheTime: true,
            timing: { kind: "once", at: change.timing.at },
          },
          inATurn()
        );
        expect(await storedNamed()).toEqual([true]);
      }
    );

    // The cold check's BU-6 edges (EVA9).
    it.each([
      ["in 24 hours", 24 * 60],
      ["in 48 hours", 48 * 60],
      ["24 ghante baad", 24 * 60],
    ])(
      "keeps %j asked at 1 am exact, and theirs: a stretch of hours is a clock time",
      async (words, minutes) => {
        // 1:00 am in India.
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date("2026-12-05T19:30:00Z"));
        try {
          await theySay(`remind me ${words} to call the bank`);
          const { instant } = await instantOf({ in_minutes: minutes });
          await setAt(instant);
          expect(await storedNamed()).toEqual([true]);
          const [row] = await database.select().from(scheduledAgentJobs);
          expect(row?.nextRunAt?.toISOString()).toBe(instant);
        } finally {
          vi.useRealTimers();
        }
      }
    );

    // The second cold check (EVA12): a stretch is theirs by its unit, however its count is written,
    // so said at 11 pm these keep their exact time through the night; one in days goes to the morning.
    it.each([
      ["ek ghante baad yaad dilana", 60],
      ["do ghante baad yaad dilana", 120],
      ["remind me in a couple of hours", 120],
      ["remind me in half an hour", 30],
      ["aadhe ghante mein yaad dilana", 30],
      ["dedh ghante baad yaad dilana", 90],
      ["remind me in 2 hours", 120],
      ["remind me in 90 minutes", 90],
      ["remind me in 24 hours", 24 * 60],
      // EVA15: whatever words give the count.
      ["paune do ghante baad yaad dilana", 105],
      ["sava ghante baad yaad dilana", 75],
      ["remind me in an hour and a half", 90],
      ["remind me in a few hours", 180],
    ])("keeps %j asked at 11 pm exact, and theirs", async (words, minutes) => {
      // 11:00 pm in India.
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-12-05T17:30:00Z"));
      try {
        await theySay(words);
        const { instant } = await instantOf({ in_minutes: minutes });
        await setAt(instant);
        expect(await storedNamed()).toEqual([true]);
        const [row] = await database.select().from(scheduledAgentJobs);
        expect(row?.nextRunAt?.toISOString()).toBe(instant);
      } finally {
        vi.useRealTimers();
      }
    });

    // EVA15: words with no unit name no stretch, so a time worked out from them waits for daytime.
    it('sets "thodi der mein yaad dilana" asked at 11 pm for the morning', async () => {
      // 11:00 pm in India.
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-12-05T17:30:00Z"));
      try {
        await theySay("thodi der mein yaad dilana");
        const { instant } = await instantOf({ in_minutes: 30 });
        await setAt(instant);
        expect(await storedNamed()).toEqual([false]);
        const [row] = await database.select().from(scheduledAgentJobs);
        const goes = row?.nextRunAt?.getTime() ?? 0;
        expect(
          new Date(goes + 5.5 * 3_600_000).toISOString().slice(11, 16)
        ).toBe("08:00");
      } finally {
        vi.useRealTimers();
      }
    });

    it.each([
      ["remind me in 3 days to call the bank", 3],
      ["3 din baad yaad dilana", 3],
      ["ek din baad yaad dilana", 1],
    ])(
      "sets %j asked at 11 pm for that day's morning: a stretch of days names no clock time",
      async (words, days) => {
        // 11:00 pm in India.
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date("2026-12-05T17:30:00Z"));
        try {
          await theySay(words);
          const { instant } = await instantOf({ in_minutes: days * 24 * 60 });
          await setAt(instant);
          expect(await storedNamed()).toEqual([false]);
          const [row] = await database.select().from(scheduledAgentJobs);
          const goes = row?.nextRunAt?.getTime() ?? 0;
          // That day as it starts (BHC5): before, 11 pm three days on went to the morning after it.
          expect(new Date(goes + 5.5 * 3_600_000).toISOString()).toBe(
            `${indiaDay(days)}T08:00:00.000Z`
          );
        } finally {
          vi.useRealTimers();
        }
      }
    );

    it.each([
      ["English", "set an alarm at 0530 tomorrow to call the bank"],
      ["Hinglish", "kal 0530 baje uthana, bank ko call karna hai"],
    ])(
      "reads a four-figure clock time as theirs, and keeps it (%s)",
      async (_language, words) => {
        await theySay(words);
        const { instant } = await instantOf({ in_days: 1, at: "05:30" });
        expect(instant).toBe(
          new Date(`${indiaDay(1)}T05:30:00+05:30`).toISOString()
        );
        await setAt(instant);
        expect(await storedNamed()).toEqual([true]);
        const [row] = await database.select().from(scheduledAgentJobs);
        expect(row?.nextRunAt?.toISOString()).toBe(instant);
      }
    );

    it("moves a time the model picked through schedules-update out of their quiet hours, and says when it goes", async () => {
      const turnKey = await theySay("remind me in 3 days to call the bank");
      const { instant } = await instantOf({ in_days: 3 });
      const { id } = z.object({ id: z.string() }).parse(await setAt(instant));
      await weReply(turnKey, "Done.");
      await theySay("actually make it a day later");
      const change = {
        id,
        theyNamedTheTime: true,
        timing: { kind: "once", at: `${indiaDay(4)}T05:11:00+05:30` },
      } as const;
      await gateOf(updateSchedule, change);
      const result = z
        .looseObject({ goes: z.string(), timeNote: z.string() })
        .parse(await updateSchedule.execute(change, inATurn()));
      expect(await storedNamed()).toEqual([false]);
      const [row] = await database.select().from(scheduledAgentJobs);
      expect(row?.nextRunAt?.toISOString()).toBe(
        new Date(`${indiaDay(4)}T08:00:00+05:30`).toISOString()
      );
      expect(result.goes).toMatch(/, 8:00 am IST$/u);
      // Out of their quiet hours, said as that (RLN1).
      expect(result.timeNote).toBe(quietHoursNote);
    });

    // BHC1: a bare hour they typed for the change is theirs at that hour, as it proves the change,
    // so "make that 6" goes at 6 am, not when their quiet hours end; one typed a turn before is not.
    it("keeps the bare hour they just typed through their quiet hours, and not one from a turn before (BHC1)", async () => {
      const first = await theySay("remind me in 3 days to call the bank");
      const { instant } = await instantOf({ in_days: 3 });
      const { id } = z.object({ id: z.string() }).parse(await setAt(instant));
      await weReply(first, "Done.");
      const second = await theySay("make that 6");
      const six = {
        id,
        theyNamedTheTime: true,
        timing: { kind: "once", at: `${indiaDay(3)}T06:00:00+05:30` },
      } as const;
      await gateOf(updateSchedule, six);
      const kept = z
        .looseObject({ goes: z.string() })
        .parse(await updateSchedule.execute(six, inATurn()));
      expect(await storedNamed()).toEqual([true]);
      const [row] = await database.select().from(scheduledAgentJobs);
      expect(row?.nextRunAt?.toISOString()).toBe(
        new Date(`${indiaDay(3)}T06:00:00+05:30`).toISOString()
      );
      expect(kept.goes).toMatch(/, 6:00 am IST$/u);
      await weReply(second, "Done.");
      await theySay("actually make it a day later");
      const later = {
        id,
        theyNamedTheTime: true,
        timing: { kind: "once", at: `${indiaDay(4)}T06:00:00+05:30` },
      } as const;
      await gateOf(updateSchedule, later);
      const moved = z
        .looseObject({ goes: z.string() })
        .parse(await updateSchedule.execute(later, inATurn()));
      expect(await storedNamed()).toEqual([false]);
      expect(moved.goes).toMatch(/, 8:00 am IST$/u);
    });

    // BHC5: whole days or weeks of theirs, with no clock time of theirs, land that day as their day
    // starts at whatever hour they asked, however the model wrote the time: before, only a time in
    // their quiet hours moved, so "in 3 days" asked at 8:39 am was set for 8:39 (BU-6, 5 of 6 runs).
    const askedAt = [
      ["5:11 am, in their quiet hours", "2026-12-05T23:41:00Z"],
      ["8:39 am", "2026-12-06T03:09:00Z"],
      ["3:20 pm", "2026-12-06T09:50:00Z"],
      ["9:45 pm", "2026-12-06T16:15:00Z"],
      ["11:30 pm, in their quiet hours", "2026-12-06T18:00:00Z"],
    ] as const;
    const wholeDays = [
      ["remind me in 3 days to call the bank", 3],
      ["3 din baad yaad dilana ki bank ko call karna hai", 3],
      ["ek din baad yaad dilana bank ko call karna", 1],
      ["remind me in 2 weeks to call the bank", 14],
    ] as const;

    /** The one stored reminder: when it goes and whether it is theirs. */
    async function storedOne() {
      const [row] = await database.select().from(scheduledAgentJobs);
      return { goes: row?.nextRunAt?.toISOString(), named: row?.timeNamed };
    }

    describe.each(askedAt)("asked at %s (BHC5)", (_asked, now) => {
      it.each(wholeDays)(
        "sets %j as the model's minutes for that day as it starts, not named",
        async (words, days) =>
          askedWhen(now, async () => {
            await theySay(words);
            const { instant } = await instantOf({ in_minutes: days * 24 * 60 });
            const result = z
              .looseObject({ goes: z.string(), timeNote: z.string() })
              .parse(await setAt(instant));
            expect(await storedOne()).toEqual({
              goes: new Date(`${dayIn(instant)}T08:00:00+05:30`).toISOString(),
              named: false,
            });
            expect(result.goes).toMatch(/, 8:00 am IST$/u);
            // Why, so the reply never calls it a failure or puts the minute back (RLN1).
            expect(result.timeNote).toBe(dayStartNote);
          })
      );

      it.each(wholeDays)(
        "sets %j as time_at's in_days for that day as it starts, not named",
        async (words, days) =>
          askedWhen(now, async () => {
            await theySay(words);
            const { instant } = await instantOf({ in_days: days });
            await setAt(instant);
            expect(await storedOne()).toEqual({
              goes: new Date(`${dayIn(instant)}T08:00:00+05:30`).toISOString(),
              named: false,
            });
          })
      );

      it("sets a clock time the model says it chose on that day for that day as it starts", async () =>
        askedWhen(now, async () => {
          await theySay("remind me in 3 days to call the bank");
          const { instant } = await instantOf({ in_days: 3, at: "14:00" });
          const input = {
            prompt: "Remind them to call the bank",
            say: "Call the bank.",
            theyNamedTheTime: false,
            timing: { kind: "once", at: instant },
          };
          await gateOf(createSchedule, input);
          await createSchedule.execute(asCreated(input), inATurn());
          expect(await storedOne()).toEqual({
            goes: new Date(`${dayIn(instant)}T08:00:00+05:30`).toISOString(),
            named: false,
          });
        }));

      // The cold check: a clock of the model's own that it says they named may be one their words
      // gave that no reader of ours reads ("after work"), so it stays, as on bc571d40d.
      it("keeps a clock time the model says they named on that day where it is not the minute asked", async () =>
        askedWhen(now, async () => {
          await theySay("remind me in 3 days to call the bank");
          const { instant } = await instantOf({ in_days: 3, at: "14:00" });
          await setAt(instant);
          expect(await storedOne()).toEqual({ goes: instant, named: false });
        }));

      it("keeps 'in 3 days at 5 pm' at 5 pm that day, and theirs", async () =>
        askedWhen(now, async () => {
          await theySay("remind me in 3 days at 5 pm to call the bank");
          const { instant } = await instantOf({ in_days: 3, at: "17:00" });
          const result = await setAt(instant);
          expect(await storedOne()).toEqual({
            goes: instant,
            named: true,
          });
          // Nothing moved, so nothing to explain (RLN1).
          expect(result).not.toHaveProperty("timeNote");
          expect(new Date(instant).toISOString()).toBe(
            new Date(`${indiaDay(3)}T17:00:00+05:30`).toISOString()
          );
        }));

      it("keeps 'in 2 hours' exact, and theirs", async () =>
        askedWhen(now, async () => {
          await theySay("remind me in 2 hours to call the bank");
          const { instant } = await instantOf({ in_minutes: 120 });
          await setAt(instant);
          expect(await storedOne()).toEqual({ goes: instant, named: true });
        }));

      it("leaves a time the model set on another day than their days name to the quiet-hours move alone", async () =>
        askedWhen(now, async () => {
          await theySay("remind me in 3 days to call the bank");
          const { instant } = await instantOf({ in_days: 4, at: "14:00" });
          await setAt(instant);
          expect(await storedOne()).toEqual({ goes: instant, named: false });
        }));
    });

    it("leaves it as the model set it where no zone of theirs is known (BHC5)", async () =>
      askedWhen("2026-12-06T03:09:00Z", async () => {
        await database
          .update(channelIdentities)
          .set({ timezone: null, timezoneSource: null })
          .where(eq(channelIdentities.userId, userId));
        await theySay("remind me in 3 days to call the bank");
        const instant = new Date(
          Date.now() + 3 * 24 * 60 * 60_000
        ).toISOString();
        await setAt(instant);
        expect(await storedOne()).toEqual({ goes: instant, named: false });
      }));

    it("leaves it as the model set it where the plane cannot be read (BHC5)", async () =>
      askedWhen("2026-12-06T03:09:00Z", async () => {
        await theySay("remind me in 3 days to call the bank");
        const { instant } = await instantOf({ in_minutes: 3 * 24 * 60 });
        vi.spyOn(productionComposition.source, "effective").mockRejectedValue(
          new Error("No plane.")
        );
        await setAt(instant);
        expect(await storedOne()).toEqual({ goes: instant, named: false });
      }));

    // The full e2e-telegram run of 2026-12-10 (9:34 am): set for 8:00 am, then the model moved it back
    // to 9:34 in the same turn with schedules-update. A time we chose takes the day's start there
    // too, and a later "make it in 5 days" lands day 5 as it starts.
    it("keeps a time we chose at the day's start when the model moves it back to the minute asked (BHC5)", async () =>
      askedWhen("2026-12-06T04:04:00Z", async () => {
        await theySay("remind me in 3 days to call the bank");
        const { instant } = await instantOf({ in_minutes: 3 * 24 * 60 });
        const { id } = z.object({ id: z.string() }).parse(await setAt(instant));
        const day = dayIn(instant);
        expect(await storedOne()).toEqual({
          goes: new Date(`${day}T08:00:00+05:30`).toISOString(),
          named: false,
        });
        /** The model moves it back to the minute asked, saying the time is or is not theirs. */
        const moveBack = async (theyNamedTheTime: boolean) => {
          const back = {
            id,
            theyNamedTheTime,
            timing: { kind: "once", at: instant },
          } as const;
          expect((await gateOf(updateSchedule, back)).status).toBe(
            "not-applicable"
          );
          const moved = z
            .looseObject({ goes: z.string(), timeNote: z.string() })
            .parse(await updateSchedule.execute(back, inATurn()));
          expect(await storedOne()).toEqual({
            goes: new Date(`${day}T08:00:00+05:30`).toISOString(),
            named: false,
          });
          expect(moved.goes).toMatch(/, 8:00 am IST$/u);
          // Set on purpose, nothing failed, never to be put back (RLN1): the live reply of
          // 2026-12-10 called this "not the requested 2:58 pm".
          expect(moved.timeNote).toBe(dayStartNote);
        };
        await moveBack(false);
        await moveBack(true);
      }));

    // RLN1's cold check: whole days at night, at create and at update, in two languages, say why
    // the time moved; a clock time their own words carry gets no such note, even where the model
    // says it chose the time and code moves it, so the reply may still say 11 pm was asked.
    it("says why at night in Hinglish at create, and at update by day to 'in 5 days' (RLN1)", async () =>
      askedWhen("2026-12-10T18:10:00Z", async () => {
        const first = await theySay(
          "2 din baad yaad dilana gas cylinder book karna hai"
        );
        const created = await setAt(daysOn(2));
        expect(created).toHaveProperty("timeNote", dayStartNote);
        expect(await storedOne()).toEqual({
          goes: new Date(`${indiaDay(2)}T08:00:00+05:30`).toISOString(),
          named: false,
        });
        const { id } = z.object({ id: z.string() }).parse(created);
        await weReply(first, "Done.");
        vi.setSystemTime(new Date("2026-12-11T09:28:00Z"));
        await theySay("make it in 5 days instead");
        const later = {
          id,
          theyNamedTheTime: true,
          timing: { kind: "once", at: daysOn(5) },
        } as const;
        await gateOf(updateSchedule, later);
        const moved = await updateSchedule.execute(later, inATurn());
        expect(moved).toHaveProperty("timeNote", dayStartNote);
        expect(await storedOne()).toEqual({
          goes: new Date(`${indiaDay(5)}T08:00:00+05:30`).toISOString(),
          named: false,
        });
      }));

    it.each([
      ["English", "remind me at 11 pm tonight to lock the gate", "17:30"],
      ["Hinglish", "aaj raat 11 baje yaad dilana gate lock karna hai", "17:30"],
    ])(
      "gives no note where their words carry the clock time the model said it chose (RLN1, %s)",
      async (_language, words, at) =>
        askedWhen("2026-12-10T09:28:00Z", async () => {
          await theySay(words);
          const input = {
            prompt: "Remind them to lock the gate",
            say: "Lock the gate.",
            theyNamedTheTime: false,
            timing: { kind: "once", at: `2026-12-10T${at}:00.000Z` },
          };
          await gateOf(createSchedule, input);
          const result = await createSchedule.execute(
            asCreated(input),
            inATurn()
          );
          // Moved by EVA2 on the model's word, as on 5f0b7b14a, but never said to be unasked.
          expect((await storedOne()).named).toBe(false);
          expect(result).not.toHaveProperty("timeNote");
        })
    );

    it("sets a later 'make it in 5 days' for that day as it starts where the time was ours (BHC5)", async () =>
      askedWhen("2026-12-06T09:50:00Z", async () => {
        const first = await theySay("remind me in 3 days to call the bank");
        const { instant } = await instantOf({ in_days: 3 });
        const { id } = z.object({ id: z.string() }).parse(await setAt(instant));
        await weReply(first, "Done.");
        await theySay("actually make it in 5 days");
        const later = {
          id,
          theyNamedTheTime: false,
          timing: { kind: "once", at: `${indiaDay(5)}T15:20:00+05:30` },
        } as const;
        await gateOf(updateSchedule, later);
        await updateSchedule.execute(later, inATurn());
        expect(await storedOne()).toEqual({
          goes: new Date(`${indiaDay(5)}T08:00:00+05:30`).toISOString(),
          named: false,
        });
      }));

    it("keeps the clock time of a reminder whose time was theirs when 'make it in 5 days' moves it, though the model says it chose it (BHC5)", async () =>
      askedWhen("2026-12-06T03:09:00Z", async () => {
        const first = await theySay(
          "remind me in 3 days at 6 pm to call the bank"
        );
        const { instant } = await instantOf({ in_days: 3, at: "18:00" });
        const { id } = z.object({ id: z.string() }).parse(await setAt(instant));
        await weReply(first, "Done.");
        await theySay("actually make it in 5 days");
        const later = {
          id,
          theyNamedTheTime: false,
          timing: { kind: "once", at: `${indiaDay(5)}T18:00:00+05:30` },
        } as const;
        await gateOf(updateSchedule, later);
        await updateSchedule.execute(later, inATurn());
        expect(await storedOne()).toEqual({
          goes: new Date(`${indiaDay(5)}T18:00:00+05:30`).toISOString(),
          named: false,
        });
      }));

    // A change by whole days keeps the reminder's own clock time: only a new one takes the day's
    // start (BHC5), and "push it 2 days" moves 6 pm to 6 pm, even where the model says it is ours.
    it("keeps a saved reminder's clock time when 'push it 2 days' moves it, asked at 8:39 am (BHC5)", async () =>
      askedWhen("2026-12-06T03:09:00Z", async () => {
        const first = await theySay(
          "remind me in 3 days at 6 pm to call the bank"
        );
        const { instant } = await instantOf({ in_days: 3, at: "18:00" });
        const { id } = z.object({ id: z.string() }).parse(await setAt(instant));
        await weReply(first, "Done.");
        await theySay("push it 2 days");
        const later = {
          id,
          theyNamedTheTime: false,
          timing: { kind: "once", at: `${indiaDay(5)}T18:00:00+05:30` },
        } as const;
        expect((await gateOf(updateSchedule, later)).status).toBe(
          "not-applicable"
        );
        const moved = z
          .looseObject({ goes: z.string() })
          .parse(await updateSchedule.execute(later, inATurn()));
        expect(await storedOne()).toEqual({
          goes: new Date(`${indiaDay(5)}T18:00:00+05:30`).toISOString(),
          named: false,
        });
        expect(moved.goes).toMatch(/, 6:00 pm IST$/u);
      }));

    // The lane's cold check (BHC5): fresh cases, another zone among them, through the real tools.
    describe("whole days, the cold check's own cases (BHC5)", () => {
      /** Set, as the model sets it, with its own word on whether they named the time. */
      async function setSaying(at: string, theyNamedTheTime: boolean) {
        const input = {
          prompt: "Remind them to call the bank",
          say: "Call the bank.",
          theyNamedTheTime,
          timing: { kind: "once", at },
        };
        await gateOf(createSchedule, input);
        return createSchedule.execute(asCreated(input), inATurn());
      }

      it("keeps a clock the model read from words our readers do not list ('after work'), as on bc571d40d", async () =>
        askedWhen("2026-12-06T03:09:00Z", async () => {
          await theySay("remind me in 3 days after work to call the bank");
          const { instant } = await instantOf({ in_days: 3, at: "18:00" });
          await setSaying(instant, true);
          expect(await storedOne()).toEqual({ goes: instant, named: false });
        }));

      it("sets 'in 10 days' asked at 1:05 pm in New York for 8 am New York that day", async () =>
        askedWhen("2026-12-06T18:05:00Z", async () => {
          await database
            .update(channelIdentities)
            .set({ timezone: "America/New_York", timezoneSource: "stated" })
            .where(eq(channelIdentities.userId, userId));
          await theySay("remind me in 10 days to call the bank");
          await setSaying(daysOn(10), true);
          expect(await storedOne()).toEqual({
            goes: new Date("2026-12-16T08:00:00-05:00").toISOString(),
            named: false,
          });
        }));

      it("sets 'ek hafte baad' asked at 7:59 am, in their quiet hours, for 8 am a week on", async () =>
        askedWhen("2026-12-06T02:29:00Z", async () => {
          await theySay("ek hafte baad yaad dilana bank ko call karna");
          await setSaying(daysOn(7), false);
          expect(await storedOne()).toEqual({
            goes: new Date("2026-12-13T08:00:00+05:30").toISOString(),
            named: false,
          });
        }));

      it("sets 'in 1 day' asked at 9:59 pm for 8 am the next day, not 9:59 pm", async () =>
        askedWhen("2026-12-06T16:29:00Z", async () => {
          await theySay("remind me in 1 day to call the bank");
          await setSaying(daysOn(1), true);
          expect(await storedOne()).toEqual({
            goes: new Date("2026-12-07T08:00:00+05:30").toISOString(),
            named: false,
          });
        }));

      it("keeps 'in 3 days at 7 pm' at 7 pm, and theirs, asked at 3:20 pm", async () =>
        askedWhen("2026-12-06T09:50:00Z", async () => {
          await theySay("remind me in 3 days at 7 pm to call the bank");
          const { instant } = await instantOf({ in_days: 3, at: "19:00" });
          await setSaying(instant, true);
          expect(await storedOne()).toEqual({ goes: instant, named: true });
        }));

      it("leaves 'in 2 days 3 hours' off the day's start", async () =>
        askedWhen("2026-12-06T04:30:00Z", async () => {
          await theySay("remind me in 2 days 3 hours to call the bank");
          const at = daysOn(2, 180);
          await setSaying(at, true);
          expect((await storedOne()).goes).toBe(at);
        }));

      it("leaves a model's day other than the one their days name as the model set it, on a fresh session", async () =>
        askedWhen("2026-12-06T09:50:00Z", async () => {
          await theySay("remind me in 3 days to call the bank");
          const at = daysOn(2);
          await setSaying(at, true);
          expect(await storedOne()).toEqual({ goes: at, named: false });
        }));

      it("keeps a saved 8 am of ours at 8 am when 'push it 2 days' moves it", async () =>
        askedWhen("2026-12-06T09:50:00Z", async () => {
          const first = await theySay("remind me in 3 days to call the bank");
          const { id } = z
            .object({ id: z.string() })
            .parse(await setSaying(daysOn(3), true));
          await weReply(first, "Done.");
          await theySay("push it 2 days");
          const later = {
            id,
            theyNamedTheTime: false,
            timing: { kind: "once", at: "2026-12-11T08:00:00+05:30" },
          } as const;
          await gateOf(updateSchedule, later);
          await updateSchedule.execute(later, inATurn());
          expect(await storedOne()).toEqual({
            goes: new Date("2026-12-11T08:00:00+05:30").toISOString(),
            named: false,
          });
        }));

      it("sets a saved one of ours moved by 'make it in 2 days instead' as the model's minutes for that day's start", async () =>
        askedWhen("2026-12-06T09:50:00Z", async () => {
          const first = await theySay("remind me in 3 days to call the bank");
          const { id } = z
            .object({ id: z.string() })
            .parse(await setSaying(daysOn(3), true));
          await weReply(first, "Done.");
          await theySay("make it in 2 days instead");
          const later = {
            id,
            theyNamedTheTime: true,
            timing: { kind: "once", at: daysOn(2) },
          } as const;
          await gateOf(updateSchedule, later);
          await updateSchedule.execute(later, inATurn());
          expect(await storedOne()).toEqual({
            goes: new Date("2026-12-08T08:00:00+05:30").toISOString(),
            named: false,
          });
        }));

      it("leaves a repeat every 3 days where it starts", async () =>
        askedWhen("2026-12-06T09:50:00Z", async () => {
          await theySay("remind me every 3 days to call the bank");
          const anchoredAt = new Date(Date.now() + 60_000).toISOString();
          await createSchedule.execute(
            {
              missedRunPolicy: "run_latest",
              theyNamedTheTime: false,
              prompt: "Remind them to call the bank",
              say: "Call the bank.",
              timing: { kind: "interval", everyMinutes: 3 * 1440, anchoredAt },
            },
            inATurn()
          );
          const [row] = await database.select().from(scheduledAgentJobs);
          expect(row?.nextRunAt?.toISOString()).toBe(anchoredAt);
        }));
    });

    it.each([0, -2, 1.5, 695, 1e9])(
      "refuses in_days of %s by the tool's own bounds",
      (days) => {
        expect(
          z
            .instanceof(z.ZodType)
            .parse(timeAtTool.inputSchema)
            .safeParse({ in_days: days }).success
        ).toBe(false);
      }
    );

    it("takes in_days from 1 to 694, as far as in_minutes reaches", () => {
      for (const days of [1, 694]) {
        expect(
          z
            .instanceof(z.ZodType)
            .parse(timeAtTool.inputSchema)
            .safeParse({ in_days: days }).success
        ).toBe(true);
      }
    });
  }
);
