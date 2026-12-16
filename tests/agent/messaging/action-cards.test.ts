/**
 * Anything in becomes an action, on real SQL (decisions AC1 to AC9; AN-01, VO-03). A forward of the
 * landlord's rent message comes back as one card read right, with our own buttons; a tap on
 * [Remind me on the 4th] sets the reminder with no question and ticks the card; a tap from someone
 * else does nothing; a button's words never carry the forward's values; "forget" reaches the card.
 * A voice note of four things becomes one checklist with the reminder set and the search started as
 * its own errand. Made-up people, numbers and payees.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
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
import { actionCards } from "@db/schema/action-cards";
import { scheduledAgentJobs } from "@db/schema/schedules";
import { backgroundTasks } from "@db/schema/tasks";
import {
  actionCardsForExport,
  forgetInActionCards,
} from "@db/services/action-cards";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import type { DecideRequest } from "@core/ports/llm";
import { applyTreeSchema } from "../../helpers/living-world";
import { seedRegistry } from "@tests/helpers/prompts";

/** What the decision layer is told to answer: an option and its chance, or a yes's chance. */
type Told =
  | { readonly kind: "choice"; readonly value: string; readonly chance: number }
  | { readonly kind: "yes"; readonly chance: number };

interface Seen {
  readonly said: { body: string; buttons: string[] }[];
  readonly armed: string[];
  ticks: number;
  answers: Record<string, Told>;
  split: string;
}
const out = vi.hoisted((): Seen => ({
  said: [],
  armed: [],
  ticks: 0,
  answers: {},
  split: "",
}));

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      // The real registry on its deployed seeds: the questions are worded as production words them.
      get prompts() {
        return seedRegistry;
      },
      source: { effective: async () => ({ plane }) },
      // The day the meter holds a person to: the market's, for these people (PRG212, PRG214).
      spendFor: (market: string) => plane.markets[market]?.spend,
      stackFor: () => ({
        // What a job started from a tap asks of its market, as a turn's stack would answer.
        authorize: async () => ({ outcome: "allow", reasons: [] }),
        available: async () => true,
        channel: {
          // A chat with buttons that does not change a message in place: each tick is a line.
          capabilities: async () => ({
            buttons: { callback: "native" },
            edit: { support: "none" },
          }),
        },
      }),
    },
  };
});
vi.mock("@agent/lib/messaging/delivery", () => ({
  // Nothing rides these turns: no line goes to them from elsewhere while one is answered.
  sendRiders: async () => undefined,
  sendOwed: async (input: {
    body: string;
    buttons?: readonly (readonly { label: string }[])[];
  }) => {
    out.said.push({
      body: input.body,
      buttons: (input.buttons ?? []).flat().map(({ label }) => label),
    });
    return "landed";
  },
  noticeDue: async () => undefined,
}));
vi.mock("@agent/lib/schedules/exact", () => ({
  armReminder: (job: { id: string }) => {
    out.armed.push(job.id);
  },
}));
vi.mock("@agent/lib/orchestration/control", () => ({
  tickSoon: () => {
    out.ticks += 1;
  },
}));
vi.mock("@agent/lib/orchestration/status", () => ({
  silenceLaterFor: () => undefined,
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  auditLater: () => undefined,
  logFailure: () => undefined,
  newTraceId: () => "trace-card",
  traceMetric: () => undefined,
}));

const client = new PGlite();
const database = drizzle(client);
const { answerWithActionCard, passActionCardTap } =
  await import("@agent/lib/messaging/action-cards");
const { answerWithChecklist } =
  await import("@agent/lib/messaging/voice-checklist");

/**
 * The decision layer says what it is told; the model splits a note as it is told.
 * SAFETY: the card and checklist modules read `authorize`, `available`, `llm.decide` and
 * `llm.complete` alone, and each is here.
 */
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The members these modules read.
const stack = {
  authorize: async () => ({ outcome: "allow" as const, reasons: [] }),
  available: async () => true,
  pageRead: {
    read: async ({ url }: { url: string }) => ({
      url,
      title: "Cuddle Up Wooden Cot",
      text: "Cuddle Up Wooden Cot ₹12,999 In stock. Free delivery.",
      media: {
        kind: "product",
        url,
        name: "Cuddle Up Wooden Cot",
        price: { amount: 12_999, currency: "INR" },
        store: "Cots Example",
        images: [],
        logos: [],
      },
    }),
  },
  llm: {
    decide: async (request: DecideRequest) => ({
      answers: request.questions.map(({ id }) => {
        const answer = out.answers[id];
        if (answer === undefined) return { id, value: false, probability: 0 };
        return answer.kind === "yes"
          ? { id, value: true, probability: answer.chance }
          : {
              id,
              value: answer.value,
              options: { [answer.value]: answer.chance },
            };
      }),
      usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
    }),
    complete: async () => ({
      text: out.split,
      toolCalls: [],
      finishReason: "stop",
      usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
    }),
  },
} as never;
const ctl = { market: "dev", signal: new AbortController().signal };
const zone = "Asia/Kolkata";
const rent = "Rent ₹32,000 due on the 5th, UPI landlord@okhdfc";

let conversationId = "";
let userId = "";
let count = 0;
const thread = () => `thread-card-${String(count)}`;
const sender = () => `person-card-${String(count)}`;

beforeAll(async () => {
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
  vi.useFakeTimers({ toFake: ["Date"] });
  // 10 November 2026, 11:00 in India.
  vi.setSystemTime(new Date(Date.UTC(2026, 10, 10, 5, 30)));
});
afterAll(async () => {
  vi.useRealTimers();
  await client.close();
});
beforeEach(async () => {
  out.said.length = 0;
  out.armed.length = 0;
  out.ticks = 0;
  out.answers = {};
  count += 1;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: sender(),
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `${sender()}@channel.invalid`,
  });
  userId = identity.userId;
  conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: thread(),
    userId,
    market: "dev",
  });
});

const burst = (
  extra: {
    readonly forwarded?: string;
    readonly ownWords?: string;
    readonly shared?: string;
  } = {}
) => ({
  conversationId,
  conversation: { channel: "simulator" as const, conversationId: thread() },
  userId,
  market: "dev",
  subject: "subject-card",
  turnKey: `turn-card-${String(count)}-${String(Math.random())}`,
  inboundId: 1n,
  stages: {},
  zone,
  stack,
  ctl,
  ownWords: "",
  ...extra,
});

const tap = (optionId: string, from = sender()) =>
  passActionCardTap({
    // SAFETY: a card's tap reads nothing of the door; the event says who and which button.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Never read by a card's tap.
    door: {} as never,
    event: {
      type: "choice.in",
      conversation: { channel: "simulator", conversationId: thread() },
      eventId: `tap-${String(Math.random())}`,
      occurredAt: new Date().toISOString(),
      message: {
        conversation: { channel: "simulator", conversationId: thread() },
        messageId: "card-message",
      },
      senderId: from,
      transport: "simulator",
      optionId,
    },
  });

describe("a forward becomes a card of next steps (AN-01)", () => {
  beforeEach(() => {
    out.answers = {
      forward_kind: {
        kind: "choice",
        value: "bill_or_payment_request",
        chance: 0.93,
      },
      forward_has_next_step: { kind: "yes", chance: 0.95 },
      forward_asks_assistant: { kind: "yes", chance: 0.02 },
    };
  });

  it("comes back as one card read right, with our buttons, and no model", async () => {
    const outcome = await answerWithActionCard(burst({ forwarded: rent }));
    expect(outcome).toBe("answered");
    const [card] = out.said;
    expect(card?.body).toContain("Rent, ₹32,000, due Sat 5 Dec");
    expect(card?.body).toContain(
      "From the forward: UPI ID landlord@okhdfc, check it against the bill before you pay"
    );
    expect(card?.buttons).toEqual([
      "Remind me on the 4th",
      "Add to calendar",
      "Draft a reply",
    ]);
  });

  it("sets the reminder on a tap with no question, and ticks the card", async () => {
    await answerWithActionCard(burst({ forwarded: rent }));
    const [row] = await database
      .select()
      .from(actionCards)
      .where(eq(actionCards.conversationId, conversationId));
    expect(row).toBeDefined();
    out.said.length = 0;
    const handled = await tap(`c:${row?.tag ?? ""}:1:1`);
    expect(handled).toBe("handled");
    const [job] = await database
      .select()
      .from(scheduledAgentJobs)
      .where(eq(scheduledAgentJobs.conversationId, conversationId));
    expect(job?.say).toBe("⏰ Reminder: Rent, ₹32,000, due Sat 5 Dec.");
    expect(job?.nextRunAt?.toISOString()).toBe("2026-12-04T03:30:00.000Z");
    expect(out.armed).toEqual([job?.id]);
    const [ticked] = await database
      .select()
      .from(actionCards)
      .where(eq(actionCards.id, row?.id ?? ""));
    expect(ticked?.card.rows[0]).toMatchObject({
      state: "done",
      tick: "set for Fri 4 Dec, 9 am",
    });
    expect(out.said.at(-1)?.body).toBe("I'll remind you Fri 4 Dec, 9 am.");
    // A second tap on the same row sets nothing more.
    await tap(`c:${row?.tag ?? ""}:1:1`);
    expect(
      await database
        .select()
        .from(scheduledAgentJobs)
        .where(eq(scheduledAgentJobs.conversationId, conversationId))
    ).toHaveLength(1);
  });

  it("does nothing for someone else's tap, and a reply's words hold none of the forward's values", async () => {
    await answerWithActionCard(burst({ forwarded: rent }));
    const [row] = await database
      .select()
      .from(actionCards)
      .where(eq(actionCards.conversationId, conversationId));
    expect(await tap(`c:${row?.tag ?? ""}:1:1`, "a-stranger")).toBe("handled");
    expect(
      await database
        .select()
        .from(scheduledAgentJobs)
        .where(eq(scheduledAgentJobs.conversationId, conversationId))
    ).toHaveLength(0);
    const reply = await tap(`c:${row?.tag ?? ""}:3:1`);
    expect(reply).toEqual({
      words:
        "Draft a reply to the message I just forwarded, for me to send myself.",
    });
  });

  it("leaves a forward the decision layer is unsure of to a model, and a request of their own too", async () => {
    out.answers.forward_kind = {
      kind: "choice",
      value: "bill_or_payment_request",
      chance: 0.4,
    };
    expect(await answerWithActionCard(burst({ forwarded: rent }))).toBe(
      "not_mine"
    );
    out.answers.forward_kind = {
      kind: "choice",
      value: "bill_or_payment_request",
      chance: 0.93,
    };
    expect(
      await answerWithActionCard(
        burst({ forwarded: rent, ownWords: "can you check if this is right?" })
      )
    ).toBe("not_mine");
    expect(out.said).toEqual([]);
  });

  it("is forgotten with what it holds, and is in their export until then", async () => {
    await answerWithActionCard(burst({ forwarded: rent }));
    const exported = await actionCardsForExport(database, userId);
    expect(exported[0]).toMatchObject({
      source: "forward",
      heading: "Rent, ₹32,000, due Sat 5 Dec",
    });
    expect(
      await forgetInActionCards(database, { userId, terms: ["landlord"] })
    ).toBe(1);
    expect(await actionCardsForExport(database, userId)).toEqual([]);
  });
});

describe("a voice note of four things becomes one checklist (VO-03)", () => {
  it("sets the reminder, starts the search as its own errand, and waits for the bill", async () => {
    out.answers = {
      voice_lists_several_things: { kind: "yes", chance: 0.96 },
      row_1_kind: { kind: "choice", value: "call_someone", chance: 0.9 },
      row_2_kind: { kind: "choice", value: "pay_a_bill", chance: 0.9 },
      row_3_kind: { kind: "choice", value: "reminder", chance: 0.92 },
      row_4_kind: { kind: "choice", value: "book_something", chance: 0.88 },
    };
    out.split = JSON.stringify({
      rows: [
        {
          text: "kal plumber ko call karna",
          english: "Call the plumber tomorrow",
          when: "kal",
        },
        { text: "bijli ka bill bharna", english: "Pay the electricity bill" },
        {
          text: "mummy ko 7 baje yaad dilana",
          english: "Remind me to call Mum at 7 pm",
          when: "7 baje",
        },
        {
          text: "Saturday 4 logon ka table",
          english: "Find a table for 4 people on Saturday evening",
          when: "Saturday",
        },
      ],
    });
    const outcome = await answerWithChecklist({
      ...burst(),
      heard:
        "kal plumber ko call karna hai, bijli ka bill bharna hai, mummy ko 7 baje yaad dilana, aur Saturday ke liye 4 logon ka table book kar do",
      unsure: false,
    });
    expect(outcome).toBe("answered");
    const [list] = out.said;
    expect(list?.body).toContain("From your voice note:");
    expect(list?.body).toContain(
      "3. ✓ mummy ko 7 baje yaad dilana: set for Tue 10 Nov, 7 pm"
    );
    expect(list?.body).toMatch(
      /4\. Saturday 4 logon ka table: looking now, #\d+/u
    );
    expect(list?.body).toContain(
      "2. bijli ka bill bharna: send me the bill, a photo or a forward"
    );
    expect(list?.buttons).toEqual([
      "1 · Remind me",
      "1 · Find one nearby",
      "2 · Remind me",
    ]);
    const jobs = await database
      .select()
      .from(scheduledAgentJobs)
      .where(eq(scheduledAgentJobs.conversationId, conversationId));
    expect(jobs.map(({ say }) => say)).toEqual([
      "⏰ Reminder: Remind me to call Mum at 7 pm.",
    ]);
    const tasks = await database
      .select()
      .from(backgroundTasks)
      .where(eq(backgroundTasks.conversationId, conversationId));
    expect(tasks.map(({ kind, request }) => [kind, request])).toEqual([
      ["research", "Find a table for 4 people on Saturday evening"],
    ]);
    expect(out.ticks).toBe(1);
  });

  it("leaves one request, or a note the transcriber was unsure of, to a model", async () => {
    out.answers = { voice_lists_several_things: { kind: "yes", chance: 0.3 } };
    expect(
      await answerWithChecklist({
        ...burst(),
        heard: "book me a table for four",
        unsure: false,
      })
    ).toBe("not_mine");
    out.answers = { voice_lists_several_things: { kind: "yes", chance: 0.96 } };
    expect(
      await answerWithChecklist({
        ...burst(),
        heard: "call the plumber and pay the bill",
        unsure: true,
      })
    ).toBe("not_mine");
  });
});

describe("a link shared with no words becomes its own card (S-32)", () => {
  it("reads the page, offers [Watch the price] and [Find it cheaper], and a tap starts the search", async () => {
    const shared = "https://cots.example/wooden-cot";
    expect(await answerWithActionCard(burst({ shared }))).toBe("answered");
    const [card] = out.said;
    expect(card?.body).toContain("Cuddle Up Wooden Cot, ₹12,999");
    expect(card?.buttons).toEqual(["Watch the price", "Find it cheaper"]);
    const [row] = await database
      .select()
      .from(actionCards)
      .where(eq(actionCards.conversationId, conversationId));
    expect(await tap(`c:${row?.tag ?? ""}:2:1`)).toBe("handled");
    const tasks = await database
      .select()
      .from(backgroundTasks)
      .where(eq(backgroundTasks.conversationId, conversationId));
    expect(tasks.map(({ request }) => request)).toEqual([
      `Find the product at ${shared} for less at other stores, with a link to each.`,
    ]);
  });

  // Finding 214 (cold audit, 2026-11-18): the job started before the row was marked running, so
  // two taps at once started two jobs.
  it("starts one job for two taps at once on the same row", async () => {
    const shared = "https://cots.example/wooden-cot";
    expect(await answerWithActionCard(burst({ shared }))).toBe("answered");
    const [row] = await database
      .select()
      .from(actionCards)
      .where(eq(actionCards.conversationId, conversationId));
    await Promise.all([
      tap(`c:${row?.tag ?? ""}:2:1`),
      tap(`c:${row?.tag ?? ""}:2:1`),
    ]);
    const tasks = await database
      .select()
      .from(backgroundTasks)
      .where(eq(backgroundTasks.conversationId, conversationId));
    expect(tasks).toHaveLength(1);
  });
});
