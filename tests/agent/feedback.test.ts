/**
 * Feedback from the chat, from a turn's side, on real SQL (decisions FBK1 to FBK7, FBK10, FBK11):
 *
 * - Noticing: code decides first whether an offer may be made at all, so nothing is asked in a
 *   crisis, a group, incognito, on someone else's words, on an answer to our offer, on the reply
 *   route or within a day of the last offer; then one registered question, and only its clear yes
 *   puts the registered note in the turn's note.
 * - The draft: scrubbed in code, then read by the decision layer, and kept only on a clear no; the
 *   words the offer shows are the words its slot keeps.
 * - The store: `send_feedback` always asks, never on words that still point at someone, and stores
 *   exactly the words of the call it asked about, with nothing that names anyone.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type * as EveTools from "eve/tools";
import type { ApprovalPolicy } from "eve/tools/approval";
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
import controlPlane from "@config/control-plane";
import { promptSeeds } from "@config/prompts/seeds";
import { chatFeedback as feedbackSetting } from "@config/settings";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";
import type { DecideAnswer, DecideRequest } from "@core/ports/llm";
import { user } from "@db/schema/auth";
import { offers } from "@db/schema/errands";
import { chatFeedback, feedbackMarks } from "@db/schema/feedback";
import { conversationMessages, conversations } from "@db/schema/messaging";
import { messagingAuth, turnAttributes } from "@agent/lib/messaging/attributes";
import { dynamicContextFor, evaluateDynamic } from "@tests/helpers/dynamic";
import { toolContextFor } from "@tests/helpers/tool-context";

interface World {
  database?: ReturnType<typeof drizzle>;
  /** What the decision layer says to each question id, as a chance of yes, or a failure. */
  answers: Record<string, number | "fails" | "slow">;
  asked: DecideRequest[];
}

const world = vi.hoisted((): World => ({ answers: {}, asked: [] }));

vi.mock("@db", async () => ({
  ...(await import("@db/schema")),
  get db() {
    return world.database;
  },
}));
vi.mock("eve/tools", async (importOriginal) => ({
  ...(await importOriginal<typeof EveTools>()),
  defineDynamic: <T>(definition: T) => definition,
}));
vi.mock("@agent/lib/registry/turn", () => ({
  turnPrompts: (turn: { readonly market: string }) =>
    Promise.resolve(seedSnapshot(promptSeeds).view({ market: turn.market })),
}));
vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      telemetry: { metric: () => undefined },
      source: { effective: () => Promise.resolve({ plane }) },
      stackFor: () => ({
        llm: {
          decide: async (
            request: DecideRequest,
            ctl: { readonly signal: AbortSignal }
          ) => {
            world.asked.push(request);
            const said = new Set(
              request.questions.map((question) => world.answers[question.id])
            );
            if (said.has("fails")) throw new Error("decide failed");
            if (said.has("slow")) {
              await new Promise((resolve, reject) => {
                ctl.signal.addEventListener("abort", () => {
                  reject(new Error("late"));
                });
                setTimeout(resolve, 60_000).unref();
              });
            }
            const answers: DecideAnswer[] = request.questions.flatMap(
              (question) => {
                const chance = z.number().safeParse(world.answers[question.id]);
                return chance.success
                  ? [
                      {
                        id: question.id,
                        value: chance.data >= 0.5,
                        probability: chance.data,
                      },
                    ]
                  : [];
              }
            );
            return {
              answers,
              usage: { inputTokens: 1, outputTokens: 1 },
            };
          },
        },
      }),
    },
  };
});

const { feedbackNoteFor } = await import("@agent/lib/feedback/notice");
const { draftReading } = await import("@agent/lib/feedback/draft");
const { offerFeedback } = await import("@agent/lib/feedback/offer");
const { default: feedbackTools } = await import("@agent/tools/feedback");

const client = new PGlite();
const aboutUs = "says_assistant_not_working";
const personal = "feedback_points_at_someone";
const seedOf = (id: string) =>
  promptSeeds.find((seed) => seed.id === id)?.body ?? "";

let userId = "";
let conversationId = "";
let turnKey = "";

/** What a turn's auth may say about it here: as a person's own message states it, by default. */
type TurnSays = Partial<
  Pick<
    Parameters<typeof messagingAuth>[0],
    "inGroup" | "crisis" | "referred" | "incognito" | "warmthHeld"
  >
>;

function authFor(extra: TurnSays = {}) {
  return {
    current: messagingAuth({
      userId,
      channel: "telegram",
      conversationId,
      conversation: { channel: "telegram", conversationId: "chat-1" },
      market: "au",
      route: "tools",
      turnKey,
      inboundId: 1n,
      subjectHash: "a".repeat(32),
      traceId: "b".repeat(32),
      referred: false,
      ...extra,
    }),
    initiator: null,
  };
}

function turnOf(extra: TurnSays = {}) {
  const turn = turnAttributes(authFor(extra));
  if (!turn) throw new Error("No turn.");
  return turn;
}

const noticing = () => ({
  market: "au",
  channel: "telegram" as const,
  conversationId,
  turnKey,
  subjectHash: "a".repeat(32),
  words: "this isn't working, it never shows my meetings",
  inGroup: false,
  crisis: false,
  incognito: () => Promise.resolve(false),
  carriesForward: false,
  answersOffer: false,
  toolsOn: true,
  now: Date.now(),
});

beforeAll(async () => {
  const { applyTreeSchema } = await import("@tests/helpers/living-world");
  const database = drizzle(client);
  await applyTreeSchema(client, database);
  world.database = database;
}, 120_000);

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  const database = world.database;
  if (!database) throw new Error("No database.");
  world.answers = {};
  world.asked = [];
  await database.delete(chatFeedback);
  await database.delete(feedbackMarks);
  userId = randomUUID();
  turnKey = `turn-${randomUUID()}`;
  await database
    .insert(user)
    .values({ id: userId, name: "n", email: `${userId}@channel.invalid` });
  const [made] = await database
    .insert(conversations)
    .values({
      channel: "telegram",
      providerConversationId: randomUUID(),
      userId,
      market: "au",
    })
    .returning({ id: conversations.id });
  conversationId = made?.id ?? "";
});

describe("noticing that something of ours is not working (FBK1, FBK2)", () => {
  it("puts the registered note in the turn's note on a clear yes", async () => {
    world.answers[aboutUs] = 0.92;
    expect((await feedbackNoteFor(noticing()))?.text).toBe(
      seedOf("note/feedback-offer")
    );
    expect(world.asked).toHaveLength(1);
    // Their words go as data, beside the registered question, and nothing else of theirs.
    expect(JSON.stringify(world.asked[0]?.input)).toContain(
      "it never shows my meetings"
    );
  });

  it.each([
    ["unsure", 0.55],
    ["a no", 0.1],
  ] as const)("offers nothing on %s", async (_label, chance) => {
    world.answers[aboutUs] = chance;
    expect(await feedbackNoteFor(noticing())).toBeUndefined();
  });

  it("offers nothing when the question fails or comes back late (fails closed)", async () => {
    world.answers[aboutUs] = "fails";
    expect(await feedbackNoteFor(noticing())).toBeUndefined();
    world.answers[aboutUs] = "slow";
    const started = Date.now();
    expect(await feedbackNoteFor(noticing())).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(feedbackSetting.noticeMs + 1000);
  });

  it.each([
    ["a crisis", { crisis: true }],
    ["a group", { inGroup: true }],
    ["incognito", { incognito: () => Promise.resolve(true) }],
    [
      "a chat whose incognito cannot be read",
      { incognito: () => Promise.reject(new Error("down")) },
    ],
    ["an EQ read that says nothing went wrong", { mistake: 0.05 }],
    ["an EQ read that did not land", { mistake: undefined }],
    ["someone else's words", { carriesForward: true }],
    ["an answer to our offer", { answersOffer: true }],
    ["the reply route, which has no tools", { toolsOn: false }],
    ["nothing said", { words: "  " }],
  ] as const)("asks nothing at all in %s", async (_label, change) => {
    world.answers[aboutUs] = 0.99;
    expect(await feedbackNoteFor({ ...noticing(), ...change })).toBeUndefined();
    expect(world.asked).toEqual([]);
  });

  it("asks where the turn's EQ read says the assistant got something wrong", async () => {
    world.answers[aboutUs] = 0.9;
    expect(
      (
        await feedbackNoteFor({
          ...noticing(),
          mistake: feedbackSetting.mistakeFrom,
        })
      )?.text
    ).toBe(seedOf("note/feedback-offer"));
    expect(world.asked).toHaveLength(1);
  });

  it("never offers twice in a row: not again in this chat within the day", async () => {
    world.answers[aboutUs] = 0.95;
    world.answers[personal] = 0.02;
    const kept = await offerFeedback(turnOf(), {
      words: "The calendar shows no meetings when asked for today.",
      area: "calendar",
    });
    expect(kept.kept).toBe(true);
    world.asked = [];
    expect(await feedbackNoteFor(noticing())).toBeUndefined();
    expect(world.asked).toEqual([]);
    // A day on, it may be offered again.
    expect(
      (
        await feedbackNoteFor({
          ...noticing(),
          now: Date.now() + feedbackSetting.offerEveryMs + 1000,
        })
      )?.text
    ).toBe(seedOf("note/feedback-offer"));
  });
});

describe("reading a draft for anything that points at someone (FBK4)", () => {
  const clean = "The calendar shows no meetings when asked for today.";

  it("is clear only on code's clean read and the decision layer's clear no", async () => {
    world.answers[personal] = 0.03;
    expect(await draftReading(turnOf(), clean)).toBe("clear");
    world.answers[personal] = 0.3;
    expect(await draftReading(turnOf(), clean)).toBe("unchecked");
    world.answers[personal] = 0.9;
    expect(await draftReading(turnOf(), clean)).toBe("detail");
    world.answers[personal] = "fails";
    expect(await draftReading(turnOf(), clean)).toBe("unchecked");
  });

  it("asks no model about words code already sees a detail in", async () => {
    world.answers[personal] = 0.01;
    expect(
      await draftReading(turnOf(), "It emailed sarah.k@gmail.com instead.")
    ).toBe("detail");
    expect(world.asked).toEqual([]);
  });
});

describe("the offer (FBK3)", () => {
  it("keeps the scrubbed words, and shows exactly those under the fixed line", async () => {
    world.answers[personal] = 0.02;
    const kept = await offerFeedback(turnOf(), {
      words:
        "It never shows my meetings, like the one with my boss Tom Reilly on 12/03/2026.",
      area: "calendar",
    });
    const scrubbed =
      "It never shows my meetings, like the one with my boss [a name] on [a date].";
    expect(kept).toEqual({
      kept: true,
      offer: `${controlPlane.copy.feedback.offer}\n\n“${scrubbed}”`,
      note: seedOf("note/feedback-offered"),
    });
    const [row] =
      (await world.database
        ?.select()
        .from(offers)
        .where(eq(offers.conversationId, conversationId))) ?? [];
    expect(row?.tool).toBe("send_feedback");
    expect(row?.slots).toEqual({ words: scrubbed, area: "calendar" });
    // The decision layer read the scrubbed words, never the name or the date.
    expect(JSON.stringify(world.asked)).not.toContain("Tom Reilly");
  });

  it("keeps nothing the decision layer does not read as clear", async () => {
    world.answers[personal] = 0.8;
    const kept = await offerFeedback(turnOf(), {
      words: "It keeps mixing up Priya's flights with mine.",
      area: "bookings",
    });
    expect(kept).toEqual({
      kept: false,
      note: seedOf("note/feedback-redraft"),
    });
    expect(
      await world.database
        ?.select()
        .from(offers)
        .where(eq(offers.conversationId, conversationId))
    ).toEqual([]);
  });

  it("offers nothing in a group", async () => {
    const kept = await offerFeedback(turnOf({ inGroup: true }), {
      words: "The calendar shows no meetings when asked for today.",
      area: "calendar",
    });
    expect(kept).toEqual({ kept: false, note: seedOf("note/feedback-off") });
  });
});

/**
 * The cold check (2026-11-26): "never in a crisis, never twice in a row" lived only in what the turn
 * was told, so a model that called `offer_next` on its own could offer again on "still broken", or
 * in a crisis inside the window. Code now holds it where the offer is kept.
 */
describe("code holds the offer itself, whatever the model calls (FBK2, FBK17)", () => {
  const draft = {
    words: "The calendar shows no meetings when asked for today.",
    area: "calendar",
  };
  const asked = "asks_to_send_feedback";

  const offersHere = async () =>
    (await world.database
      ?.select()
      .from(offers)
      .where(eq(offers.conversationId, conversationId))) ?? [];

  /** Their own words on a new turn, as the inbound path records them. */
  async function nextTurnSaying(body: string) {
    turnKey = `turn-${randomUUID()}`;
    await world.database?.insert(conversationMessages).values({
      conversationId,
      channel: "telegram",
      direction: "in",
      body,
      status: "received",
      claimKey: turnKey,
    });
  }

  it.each([
    ["a crisis pause", { crisis: true }],
    ["a crisis referral", { referred: true }],
    [
      "a turn that states no crisis read, such as an answer to a question",
      { referred: undefined },
    ],
    ["the days after a referral or grave news", { warmthHeld: true }],
    ["incognito", { incognito: true }],
  ] as const)("keeps none on %s", async (_label, change) => {
    world.answers[personal] = 0.01;
    expect(await offerFeedback(turnOf(change), draft)).toEqual({
      kept: false,
      note: seedOf("note/feedback-not-now"),
    });
    expect(await offersHere()).toEqual([]);
    expect(world.asked).toEqual([]);
  });

  it("keeps no second one within the window when they only say it is still broken", async () => {
    world.answers[personal] = 0.01;
    expect((await offerFeedback(turnOf(), draft)).kept).toBe(true);
    await nextTurnSaying("still broken, it shows nothing again");
    world.answers[asked] = 0.1;
    expect(await offerFeedback(turnOf(), draft)).toEqual({
      kept: false,
      note: seedOf("note/feedback-not-now"),
    });
    expect(await offersHere()).toHaveLength(1);
    // Their own words went to the registered question as data.
    expect(JSON.stringify(world.asked.at(-1)?.input)).toContain(
      "still broken, it shows nothing again"
    );
  });

  it.each([
    ["unsure", 0.55],
    ["a failure", "fails"],
  ] as const)(
    "keeps no second one when the question is %s (fails closed)",
    async (_label, answer) => {
      world.answers[personal] = 0.01;
      expect((await offerFeedback(turnOf(), draft)).kept).toBe(true);
      await nextTurnSaying("can you tell the developers about this as well");
      world.answers[asked] = answer;
      expect((await offerFeedback(turnOf(), draft)).kept).toBe(false);
      expect(await offersHere()).toHaveLength(1);
    }
  );

  it("keeps a second one within the window when their own words ask to send one", async () => {
    world.answers[personal] = 0.01;
    expect((await offerFeedback(turnOf(), draft)).kept).toBe(true);
    await nextTurnSaying(
      "can you send that to the developers as feedback too?"
    );
    world.answers[asked] = 0.93;
    expect((await offerFeedback(turnOf(), draft)).kept).toBe(true);
    expect(await offersHere()).toHaveLength(2);
  });

  it("asks no question about asking outside the window", async () => {
    world.answers[personal] = 0.01;
    expect((await offerFeedback(turnOf(), draft)).kept).toBe(true);
    expect(
      world.asked.flatMap((request) => request.questions.map((one) => one.id))
    ).not.toContain(asked);
  });
});

/** What a test reads of the store tool: its approval and its execution, as eve holds them. */
const sendDefinition = z.looseObject({
  approval: z.looseObject({
    request: z.custom<ApprovalPolicy<{ words: string; area: string }>>(),
    prompt:
      z.custom<
        (call: {
          callId: string;
          input: { words: string; area: string };
        }) => string
      >(),
  }),
  execute:
    z.custom<
      (
        input: { words: string; area: string },
        context: ReturnType<typeof toolContextFor>
      ) => Promise<{ readonly sent: boolean; readonly note: string }>
    >(),
});

/** The store's approval, asked the way the framework asks it. */
function askAbout(
  tool: z.infer<typeof sendDefinition> | undefined,
  input: { readonly words: string; readonly area: string },
  callId: string,
  says: TurnSays = {}
) {
  const call = {
    session: { auth: authFor(says), id: "session" },
    toolName: "send_feedback",
    toolInput: input,
    callId,
    abortSignal: new AbortController().signal,
  };
  // SAFETY: a slot approval reads only the session, the tool's name, its input and the call's id.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- What a policy reads.
  return tool?.approval.request(call as never);
}

async function sendTool() {
  const resolved: unknown = await evaluateDynamic(
    // SAFETY: the mock above makes the dynamic definition its own resolver.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- eve keeps the sentinel opaque.
    feedbackTools as never,
    dynamicContextFor({ auth: authFor() })
  );
  const map = z.record(z.string(), z.unknown()).parse(resolved ?? {});
  return map.send_feedback === undefined
    ? undefined
    : sendDefinition.parse(map.send_feedback);
}

describe("sending it, on their yes to its exact words (FBK5 to FBK8)", () => {
  const words = "The calendar shows no meetings when asked for today.";

  it("is carried only while they hold a note they were offered (F2X3)", async () => {
    expect(await sendTool()).toBeUndefined();
    world.answers[personal] = 0.02;
    await offerFeedback(turnOf(), { words, area: "calendar" });
    expect(await sendTool()).toBeDefined();
  });

  it("asks every time, with the fixed line and the exact words", async () => {
    world.answers[personal] = 0.02;
    await offerFeedback(turnOf(), { words, area: "calendar" });
    const tool = await sendTool();
    const verdict = await askAbout(tool, { words, area: "calendar" }, "call-1");
    expect(verdict).toBe("user-approval");
    const asked = tool?.approval.prompt({
      callId: "call-1",
      input: { words, area: "calendar" },
    });
    expect(asked).toContain(controlPlane.copy.feedback.ask);
    expect(asked?.endsWith(`“${words}”`)).toBe(true);
  });

  it("puts no words to them that still point at someone, and asks again only once they're clear", async () => {
    world.answers[personal] = 0.02;
    await offerFeedback(turnOf(), { words, area: "calendar" });
    const tool = await sendTool();
    const call = (said: string) =>
      askAbout(tool, { words: said, area: "email" }, "call-2");
    expect(
      await call("It sent my reminder to sarah.k@gmail.com instead.")
    ).toEqual({
      type: "denied",
      reason: seedOf("note/feedback-redraft"),
    });
    world.answers[personal] = "fails";
    expect(await call("It sent my reminder to the wrong person.")).toEqual({
      type: "denied",
      reason: seedOf("note/feedback-redraft"),
    });
  });

  it("stores exactly the words it asked about, and nothing that names them", async () => {
    world.answers[personal] = 0.02;
    await offerFeedback(turnOf(), { words, area: "calendar" });
    const tool = await sendTool();
    const corrected =
      "It was the calendar, not email: it shows no meetings for today.";
    const result = await tool?.execute(
      { words: corrected, area: "calendar" },
      toolContextFor({ auth: authFor(), toolName: "send_feedback" })
    );
    expect(result).toEqual({
      sent: true,
      note: seedOf("note/feedback-stored"),
    });
    const rows = await world.database?.select().from(chatFeedback);
    expect(rows).toHaveLength(1);
    expect(rows?.[0]?.words).toBe(corrected);
    expect(rows?.[0]).toMatchObject({
      area: "calendar",
      market: "au",
      channel: "telegram",
      release: feedbackSetting.release,
    });
    const stored = JSON.stringify(rows);
    for (const who of [
      userId,
      conversationId,
      "a".repeat(32),
      "b".repeat(32),
      turnKey,
    ]) {
      expect(stored).not.toContain(who);
    }
  });

  // The cold check (2026-11-26): for the offer's life its slots held the note's words beside the
  // person's account and chat. Once the note is stored, the offer is ended and its words go.
  it("takes the words off the offer once the note is stored", async () => {
    world.answers[personal] = 0.02;
    await offerFeedback(turnOf(), { words, area: "calendar" });
    const tool = await sendTool();
    expect(
      await tool?.execute(
        { words, area: "calendar" },
        toolContextFor({ auth: authFor(), toolName: "send_feedback" })
      )
    ).toMatchObject({ sent: true });
    const held =
      (await world.database
        ?.select()
        .from(offers)
        .where(eq(offers.conversationId, conversationId))) ?? [];
    expect(held).toHaveLength(1);
    expect(held[0]?.slots).toEqual({});
    expect(held[0]?.state).toBe("withdrawn");
    expect(JSON.stringify(held)).not.toContain(words);
    // So the store is no longer carried: nothing of theirs is open to send.
    expect(await sendTool()).toBeUndefined();
  });

  it("stores nothing in incognito, where nothing of the chat is kept", async () => {
    world.answers[personal] = 0.02;
    await offerFeedback(turnOf(), { words, area: "calendar" });
    const tool = await sendTool();
    expect(
      await tool?.execute(
        { words, area: "calendar" },
        toolContextFor({
          auth: authFor({ incognito: true }),
          toolName: "send_feedback",
        })
      )
    ).toEqual({ sent: false, note: seedOf("note/feedback-not-now") });
    expect(
      await askAbout(tool, { words, area: "calendar" }, "call-3", {
        incognito: true,
      })
    ).toEqual({ type: "denied", reason: seedOf("note/feedback-not-now") });
    expect(await world.database?.select().from(chatFeedback)).toEqual([]);
  });

  it("stops at the day's limit, and says so", async () => {
    world.answers[personal] = 0.02;
    await offerFeedback(turnOf(), { words, area: "calendar" });
    const tool = await sendTool();
    const send = () =>
      tool?.execute(
        { words, area: "calendar" },
        toolContextFor({ auth: authFor(), toolName: "send_feedback" })
      );
    for (let sent = 0; sent < feedbackSetting.storedPerDay; sent += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time, as a person sends them.
      expect(await send()).toMatchObject({ sent: true });
    }
    expect(await send()).toEqual({
      sent: false,
      note: seedOf("note/feedback-limit"),
    });
    expect(await world.database?.select().from(chatFeedback)).toHaveLength(
      feedbackSetting.storedPerDay
    );
  });
});
