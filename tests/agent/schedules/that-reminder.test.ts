/**
 * A bare "that" changes the reminder our last reply spoke of (ruling O5, item OA-4). Phase B's last
 * live run set a 5 am reminder to call someone, then one for the plants at 8 pm (said back by code),
 * then "make that 9 pm": the model moved the call and left the plants at 8 pm. Code knows which
 * stored reminder its own last confirmation line was built from (its key names it), so a model's
 * change to another one, where nothing they said since names any, goes back to the model naming the
 * one our reply spoke of; where their words name one, that one stands; where neither can be told, it
 * asks which. On real SQL, with the tools as the framework gets them. Made-up reminders only, far
 * from the live run: other names, three reminders, a delete, Devanagari.
 *
 * Whether their words name a reminder is a typed reading, never shared words (OG9, ruling O1): the
 * decision layer is the one boundary faked, answering yes for each reminder `names` lists. A
 * reminder set by code's own plain path and one that just went off tie "that" too (OG9).
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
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
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import {
  channelIdentities,
  conversationMessages,
  conversationTurns,
} from "@db/schema/messaging";
import { scheduledAgentJobs, scheduledAgentRuns } from "@db/schema/schedules";
import {
  claimBurst,
  ensureConversation,
  finishOutboundMessage,
  openConversationTurn,
  provisionChannelIdentity,
  reserveOutboundMessage,
  storeInboundMessage,
} from "@db/services/messaging";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { toolContextFor } from "@tests/helpers/tool-context";

const client = new PGlite();
const database = drizzle(client, { schema });

/** Our line, kept as it lands, under the key the sender was handed. */
async function landed(input: {
  readonly conversationId: string;
  readonly turnKey: string;
  readonly key: string;
  readonly body: string;
}) {
  const reserved = await reserveOutboundMessage(database, {
    conversationId: input.conversationId,
    channel: "simulator",
    idempotencyKey: input.key,
    turnKey: input.turnKey,
    body: input.body,
  });
  if (reserved !== undefined) {
    await finishOutboundMessage(database, reserved, "sent", [
      `out-${input.key}`,
    ]);
  }
}

/** Each time what rode a turn was sent on, and whether that turn was over by then (LNM3). */
const riders: { conversationId: string; turnOpen: boolean }[] = [];

// Code's own "set" line lands as the channel would keep it, so the next turn reads its key.
vi.mock("@agent/lib/messaging/delivery", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendRiders: async (input: { readonly conversationId: string }) => {
    const open = await database
      .select({ outcome: conversationTurns.outcome })
      .from(conversationTurns)
      .where(eq(conversationTurns.conversationId, input.conversationId));
    riders.push({
      conversationId: input.conversationId,
      turnOpen: open.some(({ outcome }) => outcome === null),
    });
  },
  sendOwed: async (input: {
    readonly conversationId: string;
    readonly turnKey: string;
    readonly key: string;
    readonly body: string;
    readonly reserved?: bigint;
  }) => {
    // A row the caller reserved itself (OH29) is the one that lands, as `sendOwed` sends it.
    if (input.reserved === undefined) await landed(input);
    else {
      await finishOutboundMessage(database, input.reserved, "sent", [
        `out-${input.key}`,
      ]);
    }
    return "landed";
  },
}));
vi.mock("@agent/lib/turn-routing", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveTurnRouting: async () => ({
    market: "dev",
    channel: "simulator",
    correlationHash: "abcdefabcdefabcd",
    traceId: "trace-that-reminder",
  }),
}));
vi.mock("@agent/lib/steps/online", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  checkTurnStep: async () => undefined,
}));
vi.mock("@agent/lib/messaging/trace", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  auditLater: () => undefined,
  traceMetric: () => undefined,
}));

const { productionComposition } = await import("@compose/production");
const { createSchedule, updateSchedule } =
  await import("@agent/tools/schedules");
const { setPlainReminder } = await import("@agent/lib/messaging/reminders");

/** What the faked decision layer reads their words as naming: a piece of each reminder named. */
interface Reading {
  names: readonly string[];
  fails: boolean;
  asked: number;
}
const reading: Reading = { names: [], fails: false, asked: 0 };

const evidenceSchema = z.object({
  message: z.string(),
  reminders: z.array(
    z.object({ says: z.string().nullable(), about: z.string() })
  ),
});

/** The decision layer, faked: yes for each reminder whose words hold a piece `names` lists. */
function decide(request: {
  readonly input: readonly { content: readonly { text: string }[] }[];
  readonly questions: readonly { id: string }[];
}) {
  reading.asked += 1;
  if (reading.fails) return Promise.reject(new Error("Late."));
  const text = request.input[0]?.content[0]?.text ?? "";
  const evidence = evidenceSchema.parse(
    JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1))
  );
  return Promise.resolve({
    answers: request.questions.map(({ id }, at) => {
      const reminder = evidence.reminders[at];
      const words = `${reminder?.says ?? ""} ${reminder?.about ?? ""}`;
      const yes = reading.names.some((piece) => words.includes(piece));
      return { id, value: yes, probability: yes ? 0.95 : 0.03 };
    }),
  });
}

let conversationId = "";
let userId = "";
let senderId = "";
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
  const stackFor = productionComposition.stackFor.bind(productionComposition);
  vi.spyOn(productionComposition, "stackFor").mockImplementation((market) => {
    const stack = stackFor(market);
    // SAFETY: only the decision layer's `decide` is faked; every other member is the market's own.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- One member of the stack faked.
    return { ...stack, llm: { ...stack.llm, decide } } as never;
  });
});

beforeEach(async () => {
  reading.names = [];
  reading.fails = false;
  reading.asked = 0;
  await database.delete(scheduledAgentJobs);
  await database.delete(conversationTurns);
  await database.delete(conversationMessages);
  people += 1;
  const externalId = `that-${String(people)}`;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${externalId}@channel.invalid`,
  });
  userId = identity.userId;
  senderId = externalId;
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

/** What they typed this turn. */
async function theySay(words: string) {
  turns += 1;
  const key = `that-turn-${String(turns)}`;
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

/** Our reply to a turn, written by the model, about nothing code keeps. */
async function weReply(turnKey: string, body: string) {
  await landed({
    conversationId,
    turnKey,
    key: `${turnKey}:reply:0`,
    body,
  });
}

/** Tomorrow on the clock in India at a time, as the model writes it. */
const tomorrowAt = (time: string) => ({
  kind: "once" as const,
  at: `${new Date(Date.now() + 5.5 * 60 * 60_000 + 24 * 60 * 60_000)
    .toISOString()
    .slice(0, 10)}T${time}:00+05:30`,
});

const inATurn = (): ToolContext => toolContextFor({ auth });

/** A reminder set on its own turn, said back by code, as the tool does it. Its id. */
async function setOnItsOwnTurn(asked: string, say: string, time: string) {
  await theySay(asked);
  const result = z.looseObject({ id: z.string() }).parse(
    await createSchedule.execute(
      {
        missedRunPolicy: "run_latest",
        prompt: `Remind them: ${say}`,
        say,
        theyNamedTheTime: true,
        timing: tomorrowAt(time),
      },
      inATurn()
    )
  );
  return result.id;
}

const verdictSchema = z.union([
  z.literal("user-approval"),
  z.literal("not-applicable"),
  z.object({ type: z.literal("denied"), reason: z.string() }),
]);

/** Its gate, as the framework asks it. */
async function gateOf(toolInput: JsonObject) {
  const approval = z
    .looseObject({
      request: z.custom<(context: never) => Promise<JsonValue>>(
        (value) => value instanceof Function
      ),
    })
    .parse(updateSchedule.approval);
  return verdictSchema.parse(
    await approval.request(
      // SAFETY: these policies read `session.auth`, `toolInput` and `callId`, and nothing else of it.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields a gate reads.
      { session: { auth }, toolInput, callId: "call-1" } as never
    )
  );
}

function refusedWith(status: z.infer<typeof verdictSchema>) {
  return z
    .object({ type: z.literal("denied"), reason: z.string() })
    .parse(status).reason;
}

describe('a bare "that" changes the reminder our last reply spoke of (O5)', () => {
  // The live run's shape, phase B's last run of e2e-telegram: red before O5.
  it("moves the plants, not the call, on a bare make that 9 pm", async () => {
    const call = await setOnItsOwnTurn(
      "remind me at 5 am to call Asha",
      "Call Asha.",
      "05:00"
    );
    const plants = await setOnItsOwnTurn(
      "remind me tomorrow at 8 pm to water the plants",
      "Water the plants.",
      "20:00"
    );
    await theySay("make that 9 pm");
    expect(
      refusedWith(await gateOf({ id: call, timing: tomorrowAt("21:00") }))
    ).toContain(plants);
    expect(await gateOf({ id: plants, timing: tomorrowAt("21:00") })).toBe(
      "not-applicable"
    );
  });

  it("sends a change to another reminder back, naming the one our line was built from", async () => {
    const dentist = await setOnItsOwnTurn(
      "remind me at 6 am to ring the dentist",
      "Ring the dentist.",
      "06:00"
    );
    const passport = await setOnItsOwnTurn(
      "remind me tomorrow at 7 pm to renew the passport",
      "Renew the passport.",
      "19:00"
    );
    await theySay("make that 10 pm");
    const wrong = await gateOf({ id: dentist, timing: tomorrowAt("22:00") });
    const reason = refusedWith(wrong);
    expect(reason).toContain(passport);
    expect(reason).toContain("Renew the passport.");
    expect(reason).not.toContain(dentist);
    // The one our reply spoke of goes as before: nothing to ask.
    expect(await gateOf({ id: passport, timing: tomorrowAt("22:00") })).toBe(
      "not-applicable"
    );
  });

  it("does the same with three reminders, and for a delete", async () => {
    const gym = await setOnItsOwnTurn(
      "remind me tomorrow at 7 am to pack the gym bag",
      "Pack the gym bag.",
      "07:00"
    );
    const vitamins = await setOnItsOwnTurn(
      "remind me tomorrow at noon to take the vitamins",
      "Take the vitamins.",
      "12:00"
    );
    const bins = await setOnItsOwnTurn(
      "remind me tomorrow at 9 pm to put the bins out",
      "Put the bins out.",
      "21:00"
    );
    await theySay("actually delete that");
    const reasons = (
      await Promise.all(
        [gym, vitamins].map((other) => gateOf({ id: other, status: "deleted" }))
      )
    ).map(refusedWith);
    for (const reason of reasons) {
      expect(reason).toContain(bins);
      expect(reason).toContain("Put the bins out.");
    }
  });

  it("reads Devanagari as it reads English", async () => {
    const call = await setOnItsOwnTurn(
      "सुबह 5 बजे सुनीता को फ़ोन करने की याद दिलाना",
      "सुनीता को फ़ोन करना।",
      "05:00"
    );
    const plants = await setOnItsOwnTurn(
      "कल रात 8 बजे पौधों में पानी डालने की याद दिलाना",
      "पौधों में पानी डालना।",
      "20:00"
    );
    await theySay("उसे 9 बजे कर दो");
    const reason = refusedWith(
      await gateOf({ id: call, timing: tomorrowAt("21:00") })
    );
    expect(reason).toContain(plants);
  });

  it("lets a change stand where their own words name that reminder", async () => {
    const dentist = await setOnItsOwnTurn(
      "remind me at 6 am to ring the dentist",
      "Ring the dentist.",
      "06:00"
    );
    await setOnItsOwnTurn(
      "remind me tomorrow at 7 pm to renew the passport",
      "Renew the passport.",
      "19:00"
    );
    await theySay("move the dentist one to 6:30 am");
    reading.names = ["dentist"];
    expect(await gateOf({ id: dentist, timing: tomorrowAt("06:30") })).toBe(
      "not-applicable"
    );
  });

  it("sends a change back to the one their words name, in Devanagari too", async () => {
    const call = await setOnItsOwnTurn(
      "सुबह 5 बजे सुनीता को फ़ोन करने की याद दिलाना",
      "सुनीता को फ़ोन करना।",
      "05:00"
    );
    const plants = await setOnItsOwnTurn(
      "कल रात 8 बजे पौधों में पानी डालने की याद दिलाना",
      "पौधों में पानी डालना।",
      "20:00"
    );
    const gym = await setOnItsOwnTurn(
      "remind me tomorrow at 7 am to pack the gym bag",
      "Pack the gym bag.",
      "07:00"
    );
    await theySay("सुनीता वाला 6 बजे कर दो");
    reading.names = ["सुनीता"];
    // The model picked neither the one named nor the one our reply spoke of.
    const reason = refusedWith(
      await gateOf({ id: plants, timing: tomorrowAt("06:00") })
    );
    expect(reason).toContain(call);
    expect(reason).not.toContain(gym);
  });

  it("asks which where our last reply spoke of two and their words name neither", async () => {
    await theySay(
      "remind me tomorrow at 8 am to feed the cat and at 8 pm to lock the shed"
    );
    const ids = [];
    for (const [say, time] of [
      ["Feed the cat.", "08:00"],
      ["Lock the shed.", "20:00"],
    ] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One after the other, as a model calls them.
      const made = await createSchedule.execute(
        {
          missedRunPolicy: "run_latest",
          prompt: `Remind them: ${say}`,
          say,
          theyNamedTheTime: true,
          timing: tomorrowAt(time),
        },
        inATurn()
      );
      ids.push(z.looseObject({ id: z.string() }).parse(made).id);
    }
    await theySay("make that 9");
    const reason = refusedWith(
      await gateOf({ id: ids[0] ?? "", timing: tomorrowAt("09:00") })
    );
    expect(reason).toContain("Feed the cat.");
    expect(reason).toContain("Lock the shed.");
    expect(reason).toMatch(/ask them which/iu);
  });

  it("leaves the model's call to the gate as before where our last reply spoke of something else", async () => {
    const dentist = await setOnItsOwnTurn(
      "remind me at 6 am to ring the dentist",
      "Ring the dentist.",
      "06:00"
    );
    await setOnItsOwnTurn(
      "remind me tomorrow at 7 pm to renew the passport",
      "Renew the passport.",
      "19:00"
    );
    const chat = await theySay("how far is the airport from the old town");
    await weReply(chat, "About 40 minutes by road at this hour.");
    await theySay("make that 10 pm");
    expect(await gateOf({ id: dentist, timing: tomorrowAt("22:00") })).toBe(
      "not-applicable"
    );
  });
});

/** A reminder set by code's own plain path (FI13), as the live run's plants were. */
async function setByCode(words: string) {
  const key = await theySay(words);
  const set = await setPlainReminder({
    words,
    channel: "simulator",
    senderId,
    userId,
    conversationId,
    conversation: { channel: "simulator", conversationId: "thread" },
    market: "dev",
    subject: "abcdefabcdefabcd",
    turnKey: key,
    inboundId: 1n,
    stages: {},
    stack: productionComposition.stackFor("dev"),
    ctl: { market: "dev", signal: new AbortController().signal },
  });
  const [job] = await database
    .select({ id: scheduledAgentJobs.id })
    .from(scheduledAgentJobs)
    .where(eq(scheduledAgentJobs.conversationId, conversationId))
    .orderBy(scheduledAgentJobs.createdAt);
  return { set, newest: job?.id };
}

/** A reminder going off, as dispatch sends it: keyed by its run (OG9). */
async function goesOff(jobId: string, body: string) {
  const [run] = await database
    .insert(scheduledAgentRuns)
    .values({ jobId, scheduledFor: new Date() })
    .returning({ id: scheduledAgentRuns.id });
  await landed({
    conversationId,
    turnKey: `fired-${run?.id ?? ""}`,
    key: `reminder:${run?.id ?? ""}`,
    body,
  });
}

describe("a line that rode the turn code answered goes as that turn ends (LNM3)", () => {
  it("sends on what rode the turn once code's own reminder line has settled it", async () => {
    riders.length = 0;
    const { set } = await setByCode("remind me to stretch in an hour");
    expect(set).toBe(true);
    // A reminder that went off while the line was going rode this turn; nothing else ends it.
    expect(riders).toEqual([{ conversationId, turnOpen: false }]);
  });
});

describe("the reminder code's own line spoke of, however it was said (OG9)", () => {
  it("ties a bare that to a reminder set by the plain path in code, the live run's real shape (was not)", async () => {
    const call = await setOnItsOwnTurn(
      "remind me at 6 am to phone Kwame",
      "Phone Kwame.",
      "06:00"
    );
    const byCode = await setByCode(
      "remind me tomorrow at 8 pm to feed the goldfish"
    );
    expect(byCode.set).toBe(true);
    const jobs = await database
      .select({ id: scheduledAgentJobs.id, say: scheduledAgentJobs.say })
      .from(scheduledAgentJobs)
      .where(eq(scheduledAgentJobs.conversationId, conversationId));
    const fish = jobs.find((job) => job.id !== call)?.id ?? "";
    await theySay("make that 9 pm");
    expect(
      refusedWith(await gateOf({ id: call, timing: tomorrowAt("21:00") }))
    ).toContain(fish);
    expect(await gateOf({ id: fish, timing: tomorrowAt("21:00") })).toBe(
      "not-applicable"
    );
  });

  it("ties it to the reminder that just went off, not the newer one set before it (was not)", async () => {
    const call = await setOnItsOwnTurn(
      "remind me tomorrow at 6 pm to call Farid",
      "Call Farid.",
      "18:00"
    );
    const ferns = await setOnItsOwnTurn(
      "remind me tomorrow at 8 pm to water the ferns",
      "Water the ferns.",
      "20:00"
    );
    await goesOff(call, "Call Farid.");
    await theySay("snooze that to 7 pm");
    expect(await gateOf({ id: call, timing: tomorrowAt("19:00") })).toBe(
      "not-applicable"
    );
    expect(
      refusedWith(await gateOf({ id: ferns, timing: tomorrowAt("19:00") }))
    ).toContain(call);
  });

  it("never reads the change's own words or its time as naming a reminder (was not)", async () => {
    const dinner = await setOnItsOwnTurn(
      "remind me tomorrow at 6 pm to make the dinner booking",
      "Make the dinner booking.",
      "18:00"
    );
    const tablets = await setOnItsOwnTurn(
      "remind me tomorrow at 9 pm to take the tablets",
      "Take the 9pm tablets.",
      "21:00"
    );
    const rent = await setOnItsOwnTurn(
      "kal subah 10 baje rent bhejne ki yaad dilana",
      "Kal ka rent bhejo.",
      "10:00"
    );
    // Their words name none of them: "make", "9 pm" and "kal" are the change, not a subject.
    await theySay("usko kal 9 baje shift karo, make that 9 pm");
    for (const wrong of [dinner, tablets]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One gate at a time.
      const verdict = await gateOf({ id: wrong, timing: tomorrowAt("21:00") });
      expect(refusedWith(verdict)).toContain(rent);
    }
  });

  it("lets the one they name in other words stand, in Hinglish and Devanagari too (was not)", async () => {
    for (const [said, piece] of [
      ["move the plant one to 9 pm", "plants"],
      ["paudhon wala reminder 9 baje kar do", "plants"],
      ["पौधों वाला 9 बजे कर दो", "plants"],
      ["push the watering to 9", "plants"],
    ] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One person's reminders at a time.
      await database.delete(scheduledAgentJobs);
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const plants = await setOnItsOwnTurn(
        "remind me tomorrow at 8 pm to water the plants",
        "Water the plants.",
        "20:00"
      );
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await setOnItsOwnTurn(
        "remind me tomorrow at 7 am to call Ravi",
        "Call Ravi.",
        "07:00"
      );
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await theySay(said);
      reading.names = [piece];
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const verdict = await gateOf({ id: plants, timing: tomorrowAt("21:00") });
      expect({ said, verdict }).toEqual({ said, verdict: "not-applicable" });
    }
  });

  it("sends the one our line spoke of back where their words name another (was not)", async () => {
    const ravi = await setOnItsOwnTurn(
      "remind me tomorrow at 7 am to call Ravi",
      "Call Ravi.",
      "07:00"
    );
    const plants = await setOnItsOwnTurn(
      "remind me tomorrow at 8 pm to water the plants",
      "Water the plants.",
      "20:00"
    );
    await theySay("actually move the Ravi call to 7:30");
    reading.names = ["Ravi"];
    expect(
      refusedWith(await gateOf({ id: plants, timing: tomorrowAt("07:30") }))
    ).toContain(ravi);
  });

  it("asks which where the reading does not come and the model chose another, and lets ours stand", async () => {
    const lamp = await setOnItsOwnTurn(
      "remind me tomorrow at 5 pm to fix the lamp",
      "Fix the lamp.",
      "17:00"
    );
    const post = await setOnItsOwnTurn(
      "remind me tomorrow at 6 pm to post the parcel",
      "Post the parcel.",
      "18:00"
    );
    await theySay("make that 7");
    reading.fails = true;
    const reason = refusedWith(
      await gateOf({ id: lamp, timing: tomorrowAt("19:00") })
    );
    expect(reason).toMatch(/ask them which/iu);
    expect(reason).toContain(lamp);
    expect(reason).toContain(post);
    expect(await gateOf({ id: post, timing: tomorrowAt("19:00") })).toBe(
      "not-applicable"
    );
  });

  it("lets a change to one of two they name stand, and asks which where the model chose neither", async () => {
    const ravi = await setOnItsOwnTurn(
      "remind me tomorrow at 7 am to call Ravi",
      "Call Ravi.",
      "07:00"
    );
    const plants = await setOnItsOwnTurn(
      "remind me tomorrow at 8 pm to water the plants",
      "Water the plants.",
      "20:00"
    );
    const bins = await setOnItsOwnTurn(
      "remind me tomorrow at 9 pm to put the bins out",
      "Put the bins out.",
      "21:00"
    );
    await theySay("move both the Ravi call and the plants to 9");
    reading.names = ["Ravi", "plants"];
    expect(await gateOf({ id: plants, timing: tomorrowAt("21:00") })).toBe(
      "not-applicable"
    );
    const reason = refusedWith(
      await gateOf({ id: bins, timing: tomorrowAt("21:00") })
    );
    expect(reason).toMatch(/ask them which/iu);
    expect(reason).toContain(ravi);
    expect(reason).toContain(plants);
  });
});
