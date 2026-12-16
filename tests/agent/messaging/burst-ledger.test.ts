/**
 * Every message of a burst gets its answer (OA-2, ruling E12): after a burst's turn, one typed
 * question per message asks whether what we sent dealt with it, and a clear no gets one follow-up
 * turn told only those messages. Every answered: no extra call. A late or failed reading: nothing
 * sent, and its code on the turn's row. Once a turn. Real SQL; the decision layer and the follow-up's sender are the
 * boundaries faked. Cases marked "(was not)" had no follow-up before OA-2. Made-up people and words.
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
import controlPlane from "@config/control-plane";
import { conversationMessages, conversationTurns } from "@db/schema/messaging";
import { backgroundTasks } from "@db/schema/tasks";
import {
  claimBurst,
  ensureConversation,
  openConversationTurn,
  provisionChannelIdentity,
  readConversationTurn,
  storeInboundMessage,
} from "@db/services/messaging";
import type { RegisteredText } from "@core/ports/registered-text";
import { PersonTurn } from "@agent/lib/registry/eve-words";
import { contextWords } from "@tests/helpers/turn-notes";

const client = new PGlite();
const database = drizzle(client);

interface HoistedWiring {
  database?: typeof database;
  /** The chance each message was answered, by question id; missing ids get no answer. */
  readonly chances: Map<string, number>;
  fails: boolean;
  /** How many readings, from the next, come back late: the ledger's own time running out. */
  late: number;
  asked: number;
  evidence: string;
  /** Sound is made for them here: the stack has the port and the market has it on. */
  soundMade: boolean;
}
const state = vi.hoisted((): HoistedWiring => ({
  chances: new Map(),
  fails: false,
  late: 0,
  asked: 0,
  evidence: "",
  soundMade: false,
}));

vi.mock("@db", () => ({
  get db() {
    return state.database;
  },
}));

/** The decision layer's answers, faked on the real composition: nothing else of it changes. */
const fakeStack = {
  available: (port: string) =>
    Promise.resolve(port === "sound" && state.soundMade),
  llm: {
    decide: (request: {
      input: readonly { content: readonly { text: string }[] }[];
      questions: readonly { id: string }[];
    }) => {
      state.asked += 1;
      state.evidence = request.input[0]?.content[0]?.text ?? "";
      if (state.fails) return Promise.reject(new Error("Too late."));
      if (state.late > 0) {
        state.late -= 1;
        return Promise.reject(
          new DOMException("The operation timed out.", "TimeoutError")
        );
      }
      return Promise.resolve({
        answers: request.questions.flatMap(({ id }) => {
          const chance = state.chances.get(id);
          return chance === undefined
            ? []
            : [{ id, value: chance >= 0.5, probability: chance }];
        }),
        usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1 },
        asked: "one_judgment",
      });
    },
  },
};

const { productionComposition } = await import("@compose/production");
const { answerTheRest, asksTrainingTag, burstLedgerTag, burstRestTag } =
  await import("@agent/lib/messaging/burst-ledger");
const { messagingAuth, turnAttributes } =
  await import("@agent/lib/messaging/attributes");
const { default: burstLedgerHook } = await import("@agent/hooks/burst-ledger");
const { hookContextFor } = await import("@tests/helpers/hook-context");
const { recordTag } = await import("@agent/lib/messaging/trace");

let conversationId = "";
let turnCount = 0;

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  state.database = database;
  // SAFETY: the ledger reads `llm.decide` alone from a market's stack; the rest stays real.
  vi.spyOn(productionComposition, "stackFor").mockReturnValue(
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- One port of the stack, faked.
    fakeStack as never
  );
});

beforeEach(async () => {
  await database.delete(conversationTurns);
  await database.delete(conversationMessages);
  state.chances.clear();
  state.fails = false;
  state.late = 0;
  state.asked = 0;
  state.evidence = "";
  turnCount += 1;
  const externalId = `ledger-${String(turnCount)}`;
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

afterAll(async () => {
  await client.close();
});

/** A burst of their messages on one turn, and the lines we sent on it. */
async function aBurst(
  messages: readonly string[],
  replies: readonly string[],
  extra: {
    readonly crisis?: boolean;
    readonly inGroup?: boolean;
    /** The turn's one status line, sent under its status key: the "On it" line (S2). */
    readonly status?: string;
  } = {}
) {
  const key = `ledger-turn-${String(turnCount)}`;
  let throughId = 0n;
  /* oxlint-disable eslint/no-await-in-loop -- Stored in the order they came. */
  for (const [index, body] of messages.entries()) {
    const stored = await storeInboundMessage(database, {
      conversationId,
      channel: "simulator",
      providerEventId: `${key}-event-${String(index)}`,
      providerMessageId: `${key}-message-${String(index)}`,
      body,
    });
    throughId = stored.id;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  await claimBurst(database, { conversationId, throughId, claimKey: key });
  await openConversationTurn(database, {
    turnKey: key,
    conversationId,
    market: "dev",
    stages: {},
    tags: {},
  });
  // The status line goes first, as the "On it" line goes before the turn settles.
  const lines = [
    ...(extra.status === undefined
      ? []
      : [{ body: extra.status, idempotencyKey: `${key}:status` }]),
    ...replies.map((body, index) => ({
      body,
      idempotencyKey: `${key}:reply:part-${String(index)}`,
    })),
  ];
  if (lines.length > 0) {
    await database.insert(conversationMessages).values(
      lines.map((line) => ({
        conversationId,
        channel: "simulator",
        direction: "out" as const,
        body: line.body,
        status: "sent" as const,
        turnKey: key,
        idempotencyKey: line.idempotencyKey,
      }))
    );
  }
  const auth = {
    current: messagingAuth({
      userId: "u",
      channel: "simulator",
      conversationId,
      conversation: { channel: "simulator", conversationId: "thread" },
      market: "dev",
      route: "tools",
      turnKey: key,
      inboundId: throughId,
      subjectHash: `ledger-subject-${String(turnCount)}`,
      crisis: extra.crisis,
      inGroup: extra.inGroup,
    }),
    initiator: null,
  };
  const turn = turnAttributes(auth);
  if (!turn) throw new Error("No turn.");
  return Object.assign(turn, { auth });
}

/** The turn's tags, once the writes that do not hold the turn up have landed. */
async function tagsOf(turnKey: string) {
  await new Promise((resolve) => {
    setTimeout(resolve, 30);
  });
  return (await readConversationTurn(database, turnKey))?.tags ?? {};
}

/**
 * The follow-up as the session would get it: their own messages as a person's turn, which only
 * their turn's record makes (registry batch 7b, PRG234), read back as that record holds them.
 */
function aSender() {
  const sent: {
    message: ReturnType<typeof PersonTurn.messageOf>;
    context: readonly string[];
  }[] = [];
  return {
    sent,
    send: (message: PersonTurn, context: readonly RegisteredText[]) => {
      sent.push({
        message: PersonTurn.messageOf(message),
        context: contextWords(context),
      });
      return Promise.resolve(true);
    },
  };
}

describe("a burst whose reply left some messages unanswered", () => {
  it("sends one follow-up naming only those messages (was not)", async () => {
    const turn = await aBurst(
      [
        "did you book the dentist for thursday?",
        "what was the total on the Corvid Tools quote",
        "and order more printer paper",
        "also can you speak tamil?",
      ],
      [
        "Not yet: nothing is booked for Thursday.",
        "The Corvid Tools quote came to 18,450 in total.",
      ]
    );
    state.chances.set("answered_1", 0.96);
    state.chances.set("answered_2", 0.93);
    state.chances.set("answered_3", 0.04);
    state.chances.set("answered_4", 0.08);
    const sender = aSender();
    expect(await answerTheRest(turn, sender.send)).toBe("followed_up");
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]?.message).toBe(
      "and order more printer paper\nalso can you speak tamil?"
    );
    expect(sender.sent[0]?.context.at(-1)).toContain("left these unanswered");
    expect(state.evidence).toContain("4. ");
    expect(state.evidence).toContain("Corvid Tools quote came to");
    // Once a turn, whichever process ends the follow-up's own turn; on its row as codes alone.
    const tags = await tagsOf(turn.turnKey);
    expect(tags[burstRestTag]).toBe("2");
    expect(tags[burstLedgerTag]).toBe("followed_up");
    expect(await answerTheRest(turn, sender.send)).toBe("skipped");
    expect(sender.sent).toHaveLength(1);
  });

  it("holds in Hindi in Devanagari, with the unanswered one first (was not)", async () => {
    const turn = await aBurst(
      [
        "किराया अभी भर दो",
        "कल सुबह की मीटिंग कितने बजे है?",
        "और अनन्या को जन्मदिन की बधाई का मैसेज लिख दो",
      ],
      [
        "कल की मीटिंग सुबह 10:30 बजे है।",
        "अनन्या के लिए: जन्मदिन मुबारक हो! आज का दिन शानदार रहे।",
      ]
    );
    state.chances.set("answered_1", 0.03);
    state.chances.set("answered_2", 0.97);
    state.chances.set("answered_3", 0.91);
    const sender = aSender();
    expect(await answerTheRest(turn, sender.send)).toBe("followed_up");
    expect(sender.sent[0]?.message).toBe("किराया अभी भर दो");
    expect(sender.sent[0]?.context.at(-1)).toContain("left this one");
  });

  it("gives a training question the true line the turn note holds for it", async () => {
    const turn = await aBurst(
      ["what's the weather in Lisbon tomorrow?", "do you train on my chats?"],
      ["Lisbon tomorrow: sunny, 19°C."]
    );
    state.chances.set("answered_1", 0.9);
    state.chances.set("answered_2", 0.05);
    const sender = aSender();
    await answerTheRest(turn, sender.send);
    expect(sender.sent[0]?.context.join("\n")).toContain(
      "no AI model that reads their messages here may train on them"
    );
  });

  it("says what made sound stays with the audio vendor, as the turn does, where sound is made (OX4)", async () => {
    // The founders' market makes sound at internal: the follow-up carries the same caveat the
    // turn's own note does, so the training line never says less than is kept.
    state.soundMade = true;
    const real = await productionComposition.source.effective();
    const dev = real.plane.markets.dev;
    if (!dev) throw new Error("No dev market.");
    // The founders' overlay turns sound on at internal (FD1); the development market has it off.
    const effective = vi
      .spyOn(productionComposition.source, "effective")
      .mockResolvedValue({
        ...real,
        plane: {
          ...real.plane,
          markets: {
            ...real.plane.markets,
            dev: { ...dev, features: { ...dev.features, soundMaking: true } },
          },
        },
      });
    try {
      const turn = await aBurst(
        [
          "book the dentist for Thursday",
          "क्या आप मेरी बातों पर मॉडल ट्रेन करते हो?",
        ],
        ["Thursday at the dentist is noted."]
      );
      // The turn's own typed read found the training question, which no English pattern reads.
      recordTag(turn.turnKey, asksTrainingTag, "yes");
      await tagsOf(turn.turnKey);
      state.chances.set("answered_1", 0.9);
      state.chances.set("answered_2", 0.05);
      const sender = aSender();
      await answerTheRest(turn, sender.send);
      expect(sender.sent[0]?.context.join("\n")).toContain(
        "sound effects and music you made for them stay with our audio vendor"
      );
    } finally {
      state.soundMade = false;
      effective.mockRestore();
    }
  });
});

describe("what sends nothing more", () => {
  it("every message answered: no follow-up", async () => {
    const turn = await aBurst(
      ["is the Rowan Street flat still free?", "and does it allow pets?"],
      ["It's still listed as free, and the listing says small pets are fine."]
    );
    state.chances.set("answered_1", 0.95);
    state.chances.set("answered_2", 0.9);
    const sender = aSender();
    expect(await answerTheRest(turn, sender.send)).toBe("answered");
    expect(sender.sent).toHaveLength(0);
    expect(state.asked).toBe(1);
  });

  it("a late or failed reading: nothing sent, and counted", async () => {
    const turn = await aBurst(["hey", "can you call the bank for me"], ["Hi!"]);
    state.fails = true;
    const sender = aSender();
    expect(await answerTheRest(turn, sender.send)).toBe("unread");
    expect(sender.sent).toHaveLength(0);
    expect((await tagsOf(turn.turnKey))[burstLedgerTag]).toBe("unread");
    // Asked once more before it is left unread (TKA5), and no more.
    expect(state.asked).toBe(2);
  });

  // TKA5 (known issue C8): a reading past its 4 seconds left every unanswered message of the burst
  // unanswered. Now it is asked once more, and a clear no on that reading is followed up.
  it("a reading late once is asked once more, and the rest of the burst is answered (was not)", async () => {
    const turn = await aBurst(["hey", "can you call the bank for me"], ["Hi!"]);
    state.late = 1;
    state.chances.set("answered_1", 0.95);
    state.chances.set("answered_2", 0.04);
    const sender = aSender();
    expect(await answerTheRest(turn, sender.send)).toBe("followed_up");
    expect(state.asked).toBe(2);
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]?.message).toBe("can you call the bank for me");
  });

  it("an unsure reading is not a no", async () => {
    const turn = await aBurst(["ok", "send me the Ferrow notes"], ["Sure."]);
    state.chances.set("answered_1", 0.9);
    state.chances.set("answered_2", 0.5);
    const sender = aSender();
    expect(await answerTheRest(turn, sender.send)).toBe("answered");
    expect(sender.sent).toHaveLength(0);
  });

  it("a lone message reads nothing and costs no call", async () => {
    const turn = await aBurst(
      ["what time does the Oakhill pharmacy close?"],
      ["It closes at 9 pm."]
    );
    const sender = aSender();
    expect(await answerTheRest(turn, sender.send)).toBe("single");
    expect(state.asked).toBe(0);
  });

  it("a crisis turn, and a chat that has moved on since, are left alone", async () => {
    const crisis = await aBurst(
      ["i can't do this anymore", "and cancel my gym"],
      ["I'm here with you."],
      { crisis: true }
    );
    const sender = aSender();
    expect(await answerTheRest(crisis, sender.send)).toBe("skipped");
    turnCount += 1;
    const turn = await aBurst(
      ["book a table for 4 at 8", "also what's 15% of 2,340"],
      ["15% of 2,340 is 351."]
    );
    await storeInboundMessage(database, {
      conversationId,
      channel: "simulator",
      providerEventId: "later-event",
      providerMessageId: "later-message",
      body: "never mind the table",
    });
    expect(await answerTheRest(turn, sender.send)).toBe("skipped");
    expect(sender.sent).toHaveLength(0);
    expect(state.asked).toBe(0);
  });
});

// Every line of the rotating set (OIR4): the ledger knows the line by its status key, never by its
// words, so whichever a turn drew answers nothing.
describe.each(controlPlane.copy.onIt)(
  "the turn's status line, the 'On it' line among them, answers nothing (PRG304): %s",
  (onIt) => {
    it("a burst whose only line was the On it line is the silent-turn path's: no read, no second turn (was read, and a clear no followed up)", async () => {
      // A job's start under one reply is a reaction, and past 30 s the On it line goes before the
      // turn settles: before PRG304 the ledger read it as the turn's reply, and a clear no sent a
      // second turn beside the job already under way.
      const turn = await aBurst(
        ["find flights to goa for friday", "and a stay near baga too"],
        [],
        { status: onIt }
      );
      state.chances.set("answered_1", 0.9);
      state.chances.set("answered_2", 0.04);
      const sender = aSender();
      expect(await answerTheRest(turn, sender.send)).toBe("skipped");
      expect(sender.sent).toHaveLength(0);
      expect(state.asked).toBe(0);
      expect((await tagsOf(turn.turnKey))[burstRestTag]).toBeUndefined();
    });

    it("beside a reply it is not read as one: only the reply is the evidence", async () => {
      const turn = await aBurst(
        ["what's 15% of 2,340", "and is the Rowan Street flat still free?"],
        [
          "15% of 2,340 is 351, and the Rowan Street flat is still listed as free.",
        ],
        { status: onIt }
      );
      state.chances.set("answered_1", 0.95);
      state.chances.set("answered_2", 0.92);
      const sender = aSender();
      expect(await answerTheRest(turn, sender.send)).toBe("answered");
      expect(state.evidence).toContain("15% of 2,340 is 351");
      expect(state.evidence).not.toContain(onIt);
    });
  }
);

describe("a job the turn started is read with its reply (BLJ1)", () => {
  /** A job the turn set going, its root, as `start_task` writes one. */
  async function aJob(
    turnKey: string,
    job: { readonly label: string; readonly assignment: string },
    status: "running" | "done" = "running"
  ) {
    const id = randomUUID();
    await database.insert(backgroundTasks).values({
      id,
      rootId: id,
      conversationId,
      userId: "u",
      market: "dev",
      channel: "simulator",
      subjectHash: "h",
      originTurnKey: turnKey,
      kind: "research",
      status,
      label: job.label,
      request: "Their own words.",
      assignment: job.assignment,
      stepLimit: 10,
      deadlineAt: new Date(Date.now() + 60_000),
      budgetMicros: 1000,
      traceId: randomUUID().replaceAll("-", ""),
    });
  }

  it("a burst handed to a job, with words beside it, reads the job: no second turn beside it (was read on the words alone, and a clear no followed up)", async () => {
    // v0.33.29's e2e-sim: the model set both sums going as a job and said only the name question
    // beside it. Read on that line alone, both messages had a clear no, and a second turn went
    // beside the job already working them out.
    const turn = await aBurst(
      ["what's 17 times 3", "and what's 9 plus 4"],
      ["What would you like me to call you?"]
    );
    await aJob(turn.turnKey, {
      label: "17 times 3 and 9 plus 4",
      assignment: "Work out 17 × 3 and 9 + 4 and give both results.",
    });
    state.chances.set("answered_1", 0.93);
    state.chances.set("answered_2", 0.91);
    const sender = aSender();
    expect(await answerTheRest(turn, sender.send)).toBe("answered");
    expect(state.evidence).toContain("<started>");
    expect(state.evidence).toContain("17 times 3 and 9 plus 4");
    expect(state.evidence).toContain(
      "Work out 17 × 3 and 9 + 4 and give both results."
    );
    expect(state.evidence).toContain("What would you like me to call you?");
    expect(sender.sent).toHaveLength(0);
  });

  it("a job that already ended is still what the turn did", async () => {
    const turn = await aBurst(
      ["is the Rowan Street flat still free?", "and what does it cost"],
      ["Checking."]
    );
    await aJob(
      turn.turnKey,
      {
        label: "Rowan Street flat",
        assignment: "Whether the Rowan Street flat is free, and its rent.",
      },
      "done"
    );
    state.chances.set("answered_1", 0.9);
    state.chances.set("answered_2", 0.9);
    expect(await answerTheRest(turn, aSender().send)).toBe("answered");
    expect(state.evidence).toContain(
      "Whether the Rowan Street flat is free, and its rent."
    );
  });

  it("a message the job was not set to do still gets its follow-up, and only that one", async () => {
    const turn = await aBurst(
      [
        "find me a stay near baga for friday",
        "and pay the Corvid Tools invoice",
      ],
      ["Looking for stays near Baga now."]
    );
    await aJob(turn.turnKey, {
      label: "Stay near Baga, Friday",
      assignment: "Find stays near Baga beach for Friday night.",
    });
    state.chances.set("answered_1", 0.95);
    state.chances.set("answered_2", 0.04);
    const sender = aSender();
    expect(await answerTheRest(turn, sender.send)).toBe("followed_up");
    expect(state.evidence).toContain("Find stays near Baga beach");
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]?.message).toBe("and pay the Corvid Tools invoice");
  });

  it("a turn that started nothing is read as before, with no started section", async () => {
    const turn = await aBurst(
      ["what's 17 times 3", "and what's 9 plus 4"],
      ["17 × 3 = 51, and 9 + 4 = 13."]
    );
    state.chances.set("answered_1", 0.97);
    state.chances.set("answered_2", 0.96);
    expect(await answerTheRest(turn, aSender().send)).toBe("answered");
    expect(state.evidence).not.toContain("<started>");
  });
});

describe("a group's burst (OG8)", () => {
  it("is left alone, whatever was left unanswered, in either script", async () => {
    const sender = aSender();
    const group = await aBurst(
      ["who's bringing the cake on Sunday?", "and can someone book the hall"],
      ["Mira said she'd bring the cake."],
      { inGroup: true }
    );
    expect(await answerTheRest(group, sender.send)).toBe("skipped");
    turnCount += 1;
    const hindi = await aBurst(
      ["रविवार को केक कौन लाएगा?", "और हॉल कौन बुक करेगा"],
      ["मीरा केक लाएगी।"],
      { inGroup: true }
    );
    expect(await answerTheRest(hindi, sender.send)).toBe("skipped");
    expect(sender.sent).toHaveLength(0);
    expect(state.asked).toBe(0);
  });
});

describe("a fixed 'I'm an AI' beside other questions in one message", () => {
  it("is read, so the other questions get their answer (was not)", async () => {
    const turn = await aBurst(
      ["are you a bot? and who made you? can you see my calendar?"],
      [
        "No, I'm an AI, not a person. I'm your assistant, and what I do for you is real.",
      ]
    );
    state.chances.set("answered_1", 0.06);
    const sender = aSender();
    expect(await answerTheRest(turn, sender.send)).toBe("followed_up");
    expect(sender.sent[0]?.context.join("\n")).toContain(
      "a fixed line has just told them you are an AI"
    );
  });
});

describe("what else ends a turn its own way", () => {
  it("a held reply, a stop, a forget or an erasure gets no follow-up beside it", async () => {
    for (const tag of [
      "reply_held",
      "stop_requested",
      "session_retired",
      "erasure_requested",
    ]) {
      turnCount += 1;
      /* oxlint-disable eslint/no-await-in-loop -- One turn at a time, each with its own tag. */
      const turn = await aBurst(
        ["stop", "and what's on my list for Friday?"],
        ["Stopped."]
      );
      recordTag(turn.turnKey, tag, "1");
      await tagsOf(turn.turnKey);
      state.chances.set("answered_2", 0.02);
      const sender = aSender();
      expect(await answerTheRest(turn, sender.send)).toBe("skipped");
      /* oxlint-enable eslint/no-await-in-loop */
      expect(sender.sent).toHaveLength(0);
    }
    expect(state.asked).toBe(0);
  });

  it("a follow-up the framework would not take is on the row as dropped", async () => {
    const turn = await aBurst(
      ["hi", "renew my passport appointment"],
      ["Hi there!"]
    );
    state.chances.set("answered_1", 0.9);
    state.chances.set("answered_2", 0.04);
    expect(await answerTheRest(turn, () => Promise.resolve(false))).toBe(
      "dropped"
    );
    const tags = await tagsOf(turn.turnKey);
    expect(tags[burstLedgerTag]).toBe("dropped");
    expect(tags[burstRestTag]).toBe("1");
  });
});

function settled(outcome: "completed" | "failed") {
  // SAFETY: the handler reads the outcome alone from the event.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- One field of the event, faked.
  return { data: { outcome } } as never;
}

describe("the hook a settled turn runs (was not wired)", () => {
  const handler = burstLedgerHook.events["turn.settled"];

  it("continues the same session once, with the turn's own auth, and not on its own end", async () => {
    const turn = await aBurst(
      [
        "Rahel here, need the gym cancelled",
        "¿y a qué hora abre la farmacia del centro?",
      ],
      ["La farmacia del centro abre a las 9:00."]
    );
    state.chances.set("answered_1", 0.05);
    state.chances.set("answered_2", 0.95);
    const continued: { message: unknown; options: unknown }[] = [];
    const context = hookContextFor({
      auth: turn.auth,
      continueTurn: (message, options) => {
        continued.push({ message, options });
        return { queued: true };
      },
    });
    await handler?.(settled("completed"), context);
    expect(continued).toHaveLength(1);
    expect(continued[0]?.message).toBe("Rahel here, need the gym cancelled");
    expect(continued[0]?.options).toMatchObject({ auth: turn.auth.current });
    // The follow-up's own turn settles with the same attributes, and is not read again.
    await handler?.(settled("completed"), context);
    expect(continued).toHaveLength(1);
    expect(state.asked).toBe(1);
  });

  it("a failed turn or a subagent's turn reads nothing", async () => {
    const turn = await aBurst(
      ["move my 3pm", "and what's 18% of 940?"],
      ["18% of 940 is 169.20."]
    );
    state.chances.set("answered_1", 0.02);
    let continued = 0;
    const continueTurn = () => {
      continued += 1;
      return { queued: true } as const;
    };
    await handler?.(
      settled("failed"),
      hookContextFor({ auth: turn.auth, continueTurn })
    );
    await handler?.(
      settled("completed"),
      hookContextFor({
        auth: turn.auth,
        continueTurn,
        parent: {
          rootSessionId: "the-root-session",
          sessionId: "the-root-session",
          callId: "c",
          turn: { id: "t", sequence: 0 },
        },
      })
    );
    expect(continued).toBe(0);
    expect(state.asked).toBe(0);
  });
});
