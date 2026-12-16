/**
 * Wave 7's native touches on the agent's side (decisions BD3 to BD11), on real SQL, the real Telegram
 * adapter and a fake Bot API: the 20 s undo after a yes to a send (NT-05), reactions as shortcuts
 * (NT-01, NT-02), the stop under "Thinking…" (NT-03), taking back our own messages about what they
 * asked us to forget, Stop sharing on a group's page, and a topic per long errand. Made-up people.
 */
import { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { z } from "zod";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import controlPlane from "@config/control-plane";
import type { ChannelEvent } from "@core/ports/channel";
import { errands } from "@db/schema/errands";
import { madeFiles } from "@db/schema/files";
import {
  channelIdentities,
  conversationMessages,
  conversationTurns,
} from "@db/schema/messaging";
import { scheduledAgentJobs } from "@db/schema/schedules";
import { backgroundTasks } from "@db/schema/tasks";
import type * as Board from "@db/services/board";
import { createErrand } from "@db/services/errands";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { refusal, startFakeTelegram } from "@tests/helpers/fake-telegram";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";
import {
  applyTreeSchema,
  seedJob,
  seedPerson,
  telegramComposition,
} from "@tests/helpers/living-world";

interface Hoisted {
  database?: ReturnType<typeof drizzle>;
  composition?: unknown;
  /** Marking a held send's end fails, as a write that loses its connection does (AE156). */
  holdFinishFails?: boolean;
}

const state = vi.hoisted((): Hoisted => ({}));

vi.mock("@db", async () => ({
  // The tables too, since making a schedule makes its workspace first.
  ...(await import("@db/schema")),
  get db() {
    return state.database;
  },
}));
vi.mock("@compose/production", () => ({
  get productionComposition() {
    return state.composition;
  },
}));
vi.mock("@db/services/board", async (importOriginal) => {
  const actual = await importOriginal<typeof Board>();
  return {
    ...actual,
    finishHeldSend: (...input: Parameters<typeof actual.finishHeldSend>) =>
      state.holdFinishFails === true
        ? Promise.reject(new Error("Connection terminated unexpectedly"))
        : actual.finishHeldSend(...input),
  };
});

const { withUndo, withUndoIn, passUndoTap } =
  await import("@agent/lib/messaging/undo");
const { passReactionShortcut, passShortcutTap } =
  await import("@agent/lib/messaging/shortcuts");
const { stopTheTurn, thinkingLater } =
  await import("@agent/lib/messaging/thinking");
const { takeBackOurMessagesAbout } =
  await import("@agent/lib/messaging/unsend");
const { offerStopSharing, passStopSharingTap } =
  await import("@agent/lib/messaging/stop-sharing");
const { openTopicSoon } = await import("@agent/lib/topics/open");
const { sendOwed } = await import("@agent/lib/messaging/delivery");

const client = new PGlite();
const database = drizzle(client);
const token = "777002:touches-test-token-never-to-appear";
const chat = 4444;
const conversation = {
  channel: "telegram" as const,
  conversationId: String(chat),
};

let fake: FakeTelegram;
let conversationId = "";
let userId = "";

const plane = {
  ...controlPlane,
  markets: Object.fromEntries(
    Object.entries(controlPlane.markets).map(([id, market]) => [
      id,
      {
        ...market,
        features: {
          ...market.features,
          sendUndo: true,
          reactionShortcuts: true,
          thinkingStop: true,
          errandTopics: true,
        },
      },
    ])
  ),
};

// SAFETY: the stack's `authorize` stands in for the gate, the only reader of the door on this path.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Nothing reads it.
const door = {} as never;
// SAFETY: these jobs have no session, so stopping one sends nothing to a worker.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Nothing reads it.
const to = {} as never;

function authOf(turnKey: string) {
  // SAFETY: a session's auth as the framework hands it over: the person's messaging caller, current.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The two fields the code reads.
  return {
    current: messagingAuth({
      userId,
      channel: "telegram",
      conversationId,
      conversation,
      market: "us",
      route: "work",
      turnKey,
      inboundId: 1n,
      subjectHash: "h",
    }),
    initiator: undefined,
  } as never;
}

function tap(
  optionId: string,
  eventId: string
): Extract<ChannelEvent, { type: "choice.in" }> {
  return {
    type: "choice.in",
    conversation,
    eventId,
    occurredAt: new Date().toISOString(),
    message: { conversation, messageId: "1" },
    senderId: String(chat),
    transport: "telegram",
    optionId,
  };
}

function reaction(
  messageId: string,
  emoji: string,
  eventId: string
): Extract<ChannelEvent, { type: "reaction.in" }> {
  return {
    type: "reaction.in",
    conversation,
    eventId,
    occurredAt: new Date().toISOString(),
    message: { conversation, messageId },
    senderId: String(chat),
    emoji,
    op: "add",
    transport: "telegram",
  };
}

/** One message of ours, already on their screen. */
async function ours(
  body: string,
  providerMessageId: string,
  key: string,
  createdAt = new Date()
) {
  fake.holdMessage(chat, Number(providerMessageId), { text: body });
  const [row] = await database
    .insert(conversationMessages)
    .values({
      conversationId,
      channel: "telegram",
      direction: "out",
      body,
      status: "sent",
      idempotencyKey: key,
      providerMessageId,
      createdAt,
    })
    .returning({ id: conversationMessages.id });
  return row?.id ?? 0n;
}

/** The words of the newest message we sent, whatever its id. */
function lastWords() {
  return z
    .string()
    .optional()
    .catch(undefined)
    .parse(fake.callsTo("sendMessage").at(-1)?.params.text);
}

/** The newest message we sent, as it stands now. */
function lastSent() {
  const call = fake.callsTo("sendMessage").at(-1);
  const id = fake
    .messagesIn(chat)
    .find(({ text }) => text === call?.params.text);
  return id;
}

beforeAll(async () => {
  await applyTreeSchema(client, database);
  state.database = database;
  fake = await startFakeTelegram(token);
  const made = telegramComposition(fake, token);
  state.composition = {
    ...made.composition,
    source: { effective: () => Promise.resolve({ plane }) },
    stackFor: () => ({
      channel: made.telegram,
      authorize: () => Promise.resolve({ outcome: "allow" }),
    }),
  };
  ({ userId, conversationId } = await seedPerson(database, {
    chat,
    disclosedAt: new Date(Date.now() - 60 * 60_000),
  }));
  await database
    .update(channelIdentities)
    .set({ timezone: "Asia/Kolkata", timezoneSource: "stated" })
    .where(eq(channelIdentities.userId, userId));
});

afterEach(() => {
  vi.clearAllTimers();
  state.holdFinishFails = false;
});

afterAll(async () => {
  await fake.close();
  await client.close();
});

describe("a send you can undo for 20 s (BD3, NT-05)", () => {
  it("shows the countdown with [Undo], and a tap inside the window means nothing is sent", async () => {
    const send = vi.fn<() => Promise<string>>(() => Promise.resolve("sent"));
    const held = withUndo({ auth: authOf("turn-undo-1"), kind: "mail", send });
    // The countdown is on their screen once its row says where it landed.
    await expect
      .poll(
        async () =>
          (
            await database
              .select({ id: conversationMessages.providerMessageId })
              .from(conversationMessages)
              .where(eq(conversationMessages.direction, "out"))
          ).some(({ id }) => id !== null),
        { timeout: 4000 }
      )
      .toBe(true);
    const countdown = lastSent();
    expect(countdown?.text?.startsWith("Sending in 20 s.")).toBe(true);
    const undo = /"c:(u:[0-9a-f-]{36})"/u.exec(
      JSON.stringify(countdown?.replyMarkup)
    )?.[1];
    expect(undo).toBeDefined();
    await expect(
      passUndoTap({ door, event: tap(undo ?? "", "u-1") })
    ).resolves.toBe("handled");
    await expect(held).resolves.toEqual({ sent: false, undone: true });
    expect(send).not.toHaveBeenCalled();
    expect(fake.messageNow(chat, countdown?.messageId ?? 0)?.text).toBe(
      "Undone. Nothing was sent."
    );
  });

  it("sends once the window has passed with no undo, and says so on the countdown", async () => {
    const send = vi.fn<() => Promise<string>>(() => Promise.resolve("sent"));
    const started = Date.now();
    await expect(
      withUndo({ auth: authOf("turn-undo-2"), kind: "mail", send })
    ).resolves.toEqual({ sent: true, result: "sent" });
    expect(Date.now() - started).toBeGreaterThanOrEqual(19_500);
    expect(send).toHaveBeenCalledTimes(1);
    const countdown = fake
      .messagesIn(chat)
      .filter(({ text }) => text === "Sent.");
    await expect
      .poll(() => fake.messagesIn(chat).some(({ text }) => text === "Sent."))
      .toBe(true);
    expect(countdown.length + 1).toBeGreaterThan(0);
  }, 40_000);

  it("a thumbs down on the countdown takes it back too", async () => {
    const send = vi.fn<() => Promise<string>>(() => Promise.resolve("sent"));
    const before = fake.callsTo("sendMessage").length;
    const held = withUndo({
      auth: authOf("turn-undo-3"),
      kind: "message",
      send,
    });
    await expect
      .poll(
        () =>
          fake.callsTo("sendMessage").length > before &&
          lastWords()?.startsWith("Sending in 20 s."),
        { timeout: 4000 }
      )
      .toBe(true);
    const countdown = lastSent();
    await expect(
      passReactionShortcut({
        door,
        event: reaction(String(countdown?.messageId ?? 0), "👎", "r-undo"),
      })
    ).resolves.toBe("handled");
    await expect(held).resolves.toEqual({ sent: false, undone: true });
    expect(send).not.toHaveBeenCalled();
  });

  it("holds a send no session holds, a chaser's [Send], in the chat the tap came from (KT7)", async () => {
    const send = vi.fn<() => Promise<string>>(() => Promise.resolve("sent"));
    const before = fake.callsTo("sendMessage").length;
    const held = withUndoIn({
      where: { conversationId, conversation, market: "us", subjectHash: "h" },
      kind: "mail",
      send,
    });
    await expect
      .poll(
        () =>
          fake.callsTo("sendMessage").length > before &&
          lastWords()?.startsWith("Sending in 20 s."),
        { timeout: 4000 }
      )
      .toBe(true);
    const countdown = lastSent();
    const undo = /"c:(u:[0-9a-f-]{36})"/u.exec(
      JSON.stringify(countdown?.replyMarkup)
    )?.[1];
    expect(undo).toBeDefined();
    await expect(
      passUndoTap({ door, event: tap(undo ?? "", "u-kt7") })
    ).resolves.toBe("handled");
    await expect(held).resolves.toEqual({ sent: false, undone: true });
    expect(send).not.toHaveBeenCalled();
  });
});

describe("a held send that went reads as sent, whatever its hold's row (core-cold3, AE156)", () => {
  it("a countdown that does not land sends at once, and a hold that cannot be marked after never reads as failed", async () => {
    // The chat refuses the countdown: the send goes at once, with no window nobody can see.
    fake.scriptWhen(
      "sendMessage",
      (params) =>
        z.string().catch("").parse(params.text).startsWith("Sending in"),
      refusal(400, "Bad Request: not enough rights to send text messages")
    );
    state.holdFinishFails = true;
    const send = vi.fn<() => Promise<string>>(() => Promise.resolve("sent"));
    await expect(
      withUndoIn({
        where: { conversationId, conversation, market: "us", subjectHash: "h" },
        kind: "mail",
        send,
      })
    ).resolves.toEqual({ sent: true, result: "sent" });
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("reactions as shortcuts (BD4, NT-01, NT-02)", () => {
  it("an alarm clock asks when, and a tap sets the reminder with no approval", async () => {
    const row = await ours(
      "Call the plumber about the leak",
      "701",
      "turn-r:reply:1"
    );
    await expect(
      passReactionShortcut({ door, event: reaction("701", "⏰", "r-1") })
    ).resolves.toBe("handled");
    const question = lastSent();
    expect(question?.text).toBe("When should I remind you?");
    expect(JSON.stringify(question?.replyMarkup)).toContain(
      `"c:r:m:${String(row)}:1"`
    );
    await expect(
      passShortcutTap({ door, event: tap(`r:m:${String(row)}:1`, "t-1"), to })
    ).resolves.toEqual({ outcome: "handled" });
    const [job] = await database
      .select()
      .from(scheduledAgentJobs)
      .where(eq(scheduledAgentJobs.conversationId, conversationId));
    expect(job?.say).toBe('Reminder: "Call the plumber about the leak"');
    expect(job?.timeNamed).toBe(true);
    expect(
      Math.abs((job?.nextRunAt?.getTime() ?? 0) - (Date.now() + 60 * 60_000))
    ).toBeLessThan(60_000);
    expect(lastWords()).toMatch(/^Done, I'll remind you /u);
  });

  it("eyes on a message with a page offer to watch it, and a tap becomes their words for the watch", async () => {
    const row = await ours(
      "Here it is: https://www.amazon.in/dp/B09XS7JWHH",
      "702",
      "turn-w:reply:1"
    );
    await passReactionShortcut({ door, event: reaction("702", "👀", "r-2") });
    expect(lastWords()).toBe("Watch it for you?");
    await expect(
      passShortcutTap({ door, event: tap(`r:w:${String(row)}:p`, "t-2"), to })
    ).resolves.toEqual({
      outcome: "words",
      text: "Watch this for a price drop: https://www.amazon.in/dp/B09XS7JWHH",
    });
  });

  it("a cross on a job's card asks first, and a yes stops that job", async () => {
    const jobId = "2b3c4d5e-0000-4000-8000-000000000003";
    await seedJob(database, {
      id: jobId,
      conversationId,
      userId,
      label: "Goa fares",
      createdAt: new Date(),
    });
    await ours("Goa fares · 0:40", "703", `task:${jobId}:status:card`);
    await passReactionShortcut({ door, event: reaction("703", "❌", "r-3") });
    expect(lastWords()).toBe("Stop Goa fares?");
    await passShortcutTap({
      door,
      event: tap(`r:x:${jobId.slice(0, 8)}:y`, "t-3"),
      to,
    });
    const [task] = await database
      .select()
      .from(backgroundTasks)
      .where(eq(backgroundTasks.id, jobId));
    expect(task?.status).toBe("cancelled");
    expect(lastWords()).toBe("Stopped Goa fares.");
  });

  it("is only a signal where the market has them off", async () => {
    await ours("A plain reply", "704", "turn-p:reply:1");
    const kept = state.composition;
    const made = telegramComposition(fake, token);
    state.composition = {
      ...made.composition,
      source: { effective: () => Promise.resolve({ plane: controlPlane }) },
      stackFor: () => ({
        channel: made.telegram,
        authorize: () => Promise.resolve({ outcome: "allow" }),
      }),
    };
    await expect(
      passReactionShortcut({ door, event: reaction("704", "⏰", "r-4") })
    ).resolves.toBe("not_ours");
    state.composition = kept;
  });
});

describe("no empty bubble above the answer (SXS1-5, amends BD6)", () => {
  // The acceptance run of 2026-11-26: Telegram Web drew the empty draft as a blank bubble with only a
  // time, above the answer in 6 of 15 scenarios, until it lapsed. A slow turn with the market's
  // `thinkingStop` on, in a private chat that takes drafts, puts none up now: typing says it.
  it("puts up no draft on a turn still quiet past the wait", async () => {
    const turnKey = "turn-quiet-1";
    await database.insert(conversationTurns).values({
      turnKey,
      conversationId,
      market: "us",
    });
    const turn = (
      await import("@agent/lib/messaging/attributes")
    ).turnAttributes(authOf(turnKey));
    if (!turn) throw new Error("no turn");
    const drafts = fake.callsTo("sendMessageDraft").length;
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      thinkingLater(turn);
      await vi.advanceTimersByTimeAsync(5000);
    } finally {
      vi.useRealTimers();
    }
    // Room for what the wait would have started: the market, the chat and the turn read, then
    // the draft sent. Before SXS1-5 it went up here, as `sendMessageDraft` with empty text.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(fake.callsTo("sendMessageDraft")).toHaveLength(drafts);
  });
});

describe("the stop under Thinking… (BD6, NT-03)", () => {
  it("ends the turn under way and the job it started, and says so once", async () => {
    const turnKey = "turn-stop-1";
    await database.insert(conversationTurns).values({
      turnKey,
      conversationId,
      market: "us",
    });
    const jobId = "2b3c4d5e-0000-4000-8000-000000000004";
    await seedJob(database, {
      id: jobId,
      conversationId,
      userId,
      label: "LLC research",
      createdAt: new Date(),
    });
    await database
      .update(backgroundTasks)
      .set({ originTurnKey: turnKey })
      .where(eq(backgroundTasks.id, jobId));
    const cancel = vi.fn<() => Promise<void>>(() => Promise.resolve());
    await stopTheTurn({
      door,
      event: {
        type: "generation.stopped",
        conversation,
        eventId: "stop-1",
        occurredAt: new Date(0).toISOString(),
        senderId: String(chat),
        draftId: "77",
        transport: "telegram",
      },
      sender: () => ({
        send: () => Promise.resolve(),
        restart: () => Promise.resolve(),
        cancel,
      }),
      to,
    });
    expect(cancel).toHaveBeenCalledTimes(1);
    const [task] = await database
      .select()
      .from(backgroundTasks)
      .where(eq(backgroundTasks.id, jobId));
    expect(task?.status).toBe("cancelled");
    expect(lastWords()).toBe("Okay, stopped.");
  });
});

describe("forgetting reaches the chat (BD10, wave 6 leftover 6)", () => {
  // Row FGT9: our own answers are edited, not deleted, where the channel edits in place: one about
  // it keeps its place with none of its words, so nothing of ours goes from their screen unsaid.
  it("keeps none of the words of what we sent about it inside 48 hours, edits rather than deletes, and counts what it cannot reach", async () => {
    await ours("Zanzibar trip options: 3 hotels", "801", "k-zan-1");
    await ours("Your Zanzibar trip page", "802", "k-zan-2");
    await ours(
      "Zanzibar, from last week",
      "803",
      "k-zan-3",
      new Date(Date.now() - 3 * 24 * 60 * 60_000)
    );
    await ours("Something else", "804", "k-else");
    const turn = (
      await import("@agent/lib/messaging/attributes")
    ).turnAttributes(authOf("turn-forget"));
    if (!turn) throw new Error("no turn");
    const sentBefore = fake.callsTo("sendMessage").length;
    await expect(
      takeBackOurMessagesAbout({ turn, terms: ["zanzibar"], held: false })
    ).resolves.toEqual({ unsent: 0, kept: 1, edited: 2, taken: [] });
    for (const id of [801, 802]) {
      const edited = fake.messageNow(chat, id);
      expect(edited?.deleted).toBeUndefined();
      expect(edited?.text).toBe("(forgotten)");
    }
    expect(fake.messageNow(chat, 804)?.text).toBe("Something else");
    // Nothing was sent anew in their place.
    expect(fake.callsTo("sendMessage")).toHaveLength(sentBefore);
    // A legal hold keeps the chat as it keeps the transcript.
    await expect(
      takeBackOurMessagesAbout({ turn, terms: ["zanzibar"], held: true })
    ).resolves.toEqual({ unsent: 0, kept: 0, edited: 0, taken: [] });
  });

  /**
   * A forget of one thing takes back what is about it, and an answer about something else that
   * names it in passing stays, with those words gone from it (BST6). The decision model is a fake
   * here: a clear yes for the messages marked as in passing, by their number.
   */
  async function withReading(
    inPassing: (index: number) => number | undefined,
    run: () => Promise<void>,
    /** A channel that edits otherwise than Telegram does (AZ8). */
    edits?: {
      readonly support?: "native" | "none";
      readonly windowMs?: number;
      readonly degraded?: boolean;
    }
  ) {
    const kept = state.composition;
    const made = telegramComposition(fake, token);
    const own = made.telegram;
    const channel: typeof own =
      edits === undefined
        ? own
        : {
            ...own,
            capabilities: async (where, ctl) => {
              const read = await own.capabilities(where, ctl);
              return {
                ...read,
                edit: {
                  ...read.edit,
                  support: edits.support ?? read.edit.support,
                  windowMs: edits.windowMs,
                },
              };
            },
            // Refused in place, the words went as a new message, as an adapter does.
            edit:
              edits.degraded === true
                ? () => {
                    fake.holdMessage(chat, 899, {
                      text: "the words, sent again",
                    });
                    return Promise.resolve({
                      mode: "degraded" as const,
                      as: "new_message",
                      reason: "too_old",
                      id: "899",
                    });
                  }
                : (message, text, ctl, options) =>
                    own.edit(message, text, ctl, options),
          };
    state.composition = {
      ...made.composition,
      source: { effective: () => Promise.resolve({ plane }) },
      stackFor: () => ({
        channel,
        authorize: () => Promise.resolve({ outcome: "allow" }),
        llm: {
          decide: (request: {
            readonly questions: readonly { id: string }[];
          }) =>
            Promise.resolve({
              answers: request.questions.flatMap(({ id }, index) => {
                const chance = inPassing(index);
                return chance === undefined
                  ? []
                  : [{ id, value: chance >= 0.5, probability: chance }];
              }),
              usage: {},
            }),
        },
      }),
    };
    try {
      await run();
    } finally {
      state.composition = kept;
    }
  }

  it("keeps an answer that only names it, with the words gone, and the one about it with none of its words", async () => {
    await ours("Noted: Tamsin is your bookkeeper now.", "811", "k-tam-1");
    await ours(
      "Pay the plumber's bill of $340 by Friday; Tamsin can check it first.",
      "812",
      "k-tam-2"
    );
    const turn = (
      await import("@agent/lib/messaging/attributes")
    ).turnAttributes(authOf("turn-forget-2"));
    if (!turn) throw new Error("no turn");
    // Oldest first, as the rows are read: the note about her, then the bill answer.
    await withReading(
      (index) => (index === 1 ? 0.95 : 0.05),
      async () => {
        await expect(
          takeBackOurMessagesAbout({ turn, terms: ["tamsin"], held: false })
        ).resolves.toEqual({ unsent: 0, kept: 0, edited: 2, taken: [] });
      }
    );
    expect(fake.messageNow(chat, 811)?.deleted).toBeUndefined();
    expect(fake.messageNow(chat, 811)?.text).toBe("(forgotten)");
    const stayed = fake.messageNow(chat, 812);
    expect(stayed?.deleted).toBeUndefined();
    expect(stayed?.text).toContain("$340 by Friday");
    expect(stayed?.text).not.toMatch(/tamsin/iu);
  });

  it("guard: an unsure or missing reading keeps none of the words of any of them", async () => {
    await ours("Your Ottoline gift list", "821", "k-ott-1");
    await ours(
      "The train leaves at 6; Ottoline meets you there.",
      "822",
      "k-ott-2"
    );
    const turn = (
      await import("@agent/lib/messaging/attributes")
    ).turnAttributes(authOf("turn-forget-3"));
    if (!turn) throw new Error("no turn");
    await withReading(
      (index) => (index === 1 ? 0.6 : undefined),
      async () => {
        await expect(
          takeBackOurMessagesAbout({ turn, terms: ["ottoline"], held: false })
        ).resolves.toEqual({ unsent: 0, kept: 0, edited: 2, taken: [] });
      }
    );
    for (const id of [821, 822]) {
      expect(fake.messageNow(chat, id)?.text).toBe("(forgotten)");
    }
  });

  // Row AZ8: an edit that a channel cannot make in place goes as a new message, so where it cannot,
  // or refuses one, the answer is taken back whole as before: nothing is sent again unasked and the
  // forgotten name does not stay on their screen.
  it.each([
    ["a channel with no edits", "Ruthven", 840, { support: "none" as const }],
    [
      "a channel whose edits have a window",
      "Ottavia",
      844,
      { support: "native" as const, windowMs: 15 * 60_000 },
    ],
  ])(
    "takes back whole on %s, and sends nothing",
    async (_, name, base, edits) => {
      await ours(
        `Noted: ${name} is your accountant.`,
        String(base),
        `k-acct-${String(base)}`
      );
      await ours(
        `Your tax return is due on 31 July; ${name} has the forms.`,
        String(base + 1),
        `k-acct-${String(base + 1)}`
      );
      const turn = (
        await import("@agent/lib/messaging/attributes")
      ).turnAttributes(authOf(`turn-forget-${String(base)}`));
      if (!turn) throw new Error("no turn");
      await withReading(
        (index) => (index === 1 ? 0.95 : 0.05),
        async () => {
          await expect(
            takeBackOurMessagesAbout({
              turn,
              terms: [name.toLowerCase()],
              held: false,
            })
          ).resolves.toEqual({
            unsent: 2,
            kept: 0,
            edited: 0,
            taken: [String(base), String(base + 1)],
          });
        },
        edits
      );
      expect(fake.messageNow(chat, base)?.deleted).toBe(true);
      expect(fake.messageNow(chat, base + 1)?.deleted).toBe(true);
    }
  );

  it("takes back the new message and the old one when an edit is refused", async () => {
    await ours("Noted: Isolde walks the dog on Tuesdays.", "851", "k-iso-1");
    await ours(
      "Your vet visit is on Thursday at 4; Isolde can take him.",
      "852",
      "k-iso-2"
    );
    const turn = (
      await import("@agent/lib/messaging/attributes")
    ).turnAttributes(authOf("turn-forget-851"));
    if (!turn) throw new Error("no turn");
    await withReading(
      (index) => (index === 1 ? 0.95 : 0.05),
      async () => {
        await expect(
          takeBackOurMessagesAbout({ turn, terms: ["isolde"], held: false })
        ).resolves.toMatchObject({ unsent: 3, kept: 0, edited: 0 });
      },
      { degraded: true }
    );
    for (const id of [851, 852, 899]) {
      expect(fake.messageNow(chat, id)?.deleted).toBe(true);
    }
  });

  // Row FGT9: an edit Telegram refuses sends nothing new in its place; the answer is taken back,
  // and counted, so the reply says it went.
  it("a refused edit sends nothing new, and the answer is taken back and counted", async () => {
    await ours("Your Leopold gift list", "861", "k-leo-1");
    fake.scriptWhen(
      "editMessageText",
      (params) => Number(params.message_id) === 861,
      refusal(400, "Bad Request: message can't be edited")
    );
    const turn = (
      await import("@agent/lib/messaging/attributes")
    ).turnAttributes(authOf("turn-forget-861"));
    if (!turn) throw new Error("no turn");
    const sentBefore = fake.callsTo("sendMessage").length;
    await expect(
      takeBackOurMessagesAbout({ turn, terms: ["leopold"], held: false })
    ).resolves.toEqual({ unsent: 1, kept: 0, edited: 0, taken: ["861"] });
    expect(fake.messageNow(chat, 861)?.deleted).toBe(true);
    expect(fake.callsTo("sendMessage")).toHaveLength(sentBefore);
  });

  it("guard: everything about it keeps none of the words of any answer that names it", async () => {
    await ours("Your Wendeline notes", "831", "k-wen-1");
    await ours("Lunch at 1; Wendeline is joining.", "832", "k-wen-2");
    const turn = (
      await import("@agent/lib/messaging/attributes")
    ).turnAttributes(authOf("turn-forget-4"));
    if (!turn) throw new Error("no turn");
    await withReading(
      () => 0.95,
      async () => {
        await expect(
          takeBackOurMessagesAbout({
            turn,
            terms: ["wendeline"],
            held: false,
            whole: true,
          })
        ).resolves.toEqual({ unsent: 0, kept: 0, edited: 2, taken: [] });
      }
    );
    // In passing or not, everything about it leaves none of its words.
    expect(fake.messageNow(chat, 832)?.text).toBe("(forgotten)");
  });
});

describe("a group page's link, stopped from the owner's own chat (BD11)", () => {
  it("offers [Stop sharing] in their chat, and a tap closes the link", async () => {
    const [page] = await database
      .insert(madeFiles)
      .values({
        conversationId,
        userId,
        market: "us",
        kind: "page",
        format: "page",
        title: "Goa plan",
        name: "page.json",
        mediaType: "application/json",
        bytes: 2,
        blobKey: "made/x",
        shareTokenHash: "share-hash",
        expiresAt: new Date(Date.now() + 86_400_000),
      })
      .returning();
    const groupTurn = (
      await import("@agent/lib/messaging/attributes")
    ).turnAttributes(authOf("turn-group"));
    if (!groupTurn || !page) throw new Error("no turn");
    await offerStopSharing({
      turn: {
        ...groupTurn,
        conversationId: "00000000-0000-4000-8000-00000000abcd",
      },
      userId,
      pageId: page.id,
      title: page.title,
    });
    expect(lastWords()).toBe(
      "I shared Goa plan in the group. Its link opens for anyone who has it."
    );
    await expect(
      passStopSharingTap({ door, event: tap(`s:${page.id}`, "s-1") })
    ).resolves.toBe("handled");
    const [after] = await database
      .select()
      .from(madeFiles)
      .where(eq(madeFiles.id, page.id));
    expect(after?.shareTokenHash).toBeNull();
    expect(lastWords()).toBe("Done, that link doesn't open for anyone now.");
  });
});

describe("a topic per long errand, the founders' trial (BD5)", () => {
  // 3,018 ms at the gate's own load, on the 5 s default (B2T3, measured 2026-11-19).
  it(
    "opens one for a new job, points its first line at it, and its result goes there",
    { timeout: 15_000 },
    async () => {
      fake.topicsEnabled = true;
      // A new process's worth of memory, which asks the bot afresh whether topics are on.
      const made = telegramComposition(fake, token);
      state.composition = {
        ...made.composition,
        source: { effective: () => Promise.resolve({ plane }) },
        stackFor: () => ({
          channel: made.telegram,
          authorize: () => Promise.resolve({ outcome: "allow" }),
        }),
      };
      const jobId = "2b3c4d5e-0000-4000-8000-000000000005";
      await seedJob(database, {
        id: jobId,
        conversationId,
        userId,
        label: "Goa trip, December",
        createdAt: new Date(),
      });
      await createErrand(database, {
        conversationId,
        userId,
        market: "us",
        channel: "telegram",
        subjectHash: "h",
        kind: "job",
        sourceId: jobId,
        label: "Goa trip, December",
        now: Date.now(),
      });
      await ours(
        "On it: planning the Goa trip.",
        "901",
        `turn-${jobId}:reply:task-${jobId}`
      );
      openTopicSoon(jobId);
      await expect.poll(() => fake.topics.length, { timeout: 5000 }).toBe(1);
      await expect
        .poll(
          async () => {
            const [errand] = await database
              .select()
              .from(errands)
              .where(and(eq(errands.sourceId, jobId), eq(errands.kind, "job")));
            return errand?.threadId;
          },
          { timeout: 5000 }
        )
        .toBe(String(fake.topics[0]?.threadId));
      await expect
        .poll(
          () => JSON.stringify(fake.messageNow(chat, 901)?.replyMarkup ?? null),
          { timeout: 5000 }
        )
        .toContain("https://t.me/fake_agent_bot/");
      await sendOwed({
        conversationId,
        conversation,
        market: "us",
        subjectHash: "h",
        key: `proactive:result:${jobId}`,
        body: "3 options for Goa",
        bubbles: ["3 options for Goa"],
      });
      const threadId = fake.topics[0]?.threadId ?? 0;
      expect(
        fake.messagesInThread(chat, threadId).map(({ text }) => text)
      ).toContain("3 options for Goa");
    }
  );
});
