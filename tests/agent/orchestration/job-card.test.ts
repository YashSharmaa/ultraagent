/**
 * A ten-minute job's card on Telegram (C-10, GAP-74, decisions LM5 to LM9), on real SQL, the real
 * Telegram adapter and a fake Bot API, with a moving clock: one card that changes in place at least
 * five times as the job moves and never sits 90 s with news unshown, no "Still on it" lines, the
 * clock alone never counted as news, a question that goes as a new message with keyed buttons and is
 * answered by a tap on it, the card posted again at the bottom once it is buried, and settled when the
 * job ends. Made-up people and jobs, and the schema as the tree has it before the wave's migration.
 */
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type * as settings from "@config/settings";
import { livingMessages } from "@db/schema/living";
import { conversationMessages } from "@db/schema/messaging";
import { backgroundTasks, taskEvidence } from "@db/schema/tasks";
import { claimStatusLine } from "@db/services/tasks";
import { startFakeTelegram, textOf } from "@tests/helpers/fake-telegram";
import type { FakeTelegram } from "@tests/helpers/fake-telegram";
import { oneReplySwitch } from "@tests/helpers/one-reply-switch";
import {
  applyTreeSchema,
  seedJob,
  seedPerson,
  telegramComposition,
} from "@tests/helpers/living-world";

interface Hoisted {
  database?: ReturnType<typeof drizzle>;
  composition?: unknown;
}

const state = vi.hoisted((): Hoisted => ({}));

vi.mock("@db", () => ({
  get db() {
    return state.database;
  },
}));
vi.mock("@config/settings", async (importOriginal) =>
  (await import("@tests/helpers/one-reply-switch")).withOneReplySwitch(
    await importOriginal<typeof settings>()
  )
);
vi.mock("@compose/production", () => ({
  get productionComposition() {
    return state.composition;
  },
}));

const { refreshJobCard, placeJobStep, saySilence } =
  await import("@agent/lib/orchestration/status");

const client = new PGlite();
const database = drizzle(client);
const token = "777000:job-card-test-token-never-to-appear";
const chat = 4242;
const rootId = "3f2a9c1e-77aa-4c1b-9d2e-0123456789ab";
const start = Date.parse("2026-11-09T10:00:00Z");
const second = 1000;
let fake: FakeTelegram;
let conversationId = "";
let userId = "";
let now = start;

function at(seconds: number) {
  now = start + seconds * second;
  vi.setSystemTime(now);
}

async function setTask(values: Partial<typeof backgroundTasks.$inferInsert>) {
  await database
    .update(backgroundTasks)
    .set(values)
    .where(eq(backgroundTasks.id, rootId));
}

async function addEvidence(
  id: string,
  kind: string,
  source: string,
  url: string,
  text: string
) {
  await database.insert(taskEvidence).values({
    taskId: rootId,
    id,
    kind,
    source,
    url,
    text,
  });
}

/** The card as it shows, leaving out an older copy that only says where it went. */
function cards() {
  return fake
    .messagesIn(chat)
    .filter(
      ({ text }) => text?.startsWith("Delhi to Sydney flights ·") === true
    );
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
  await applyTreeSchema(client, database);
  state.database = database;
  fake = await startFakeTelegram(token);
  state.composition = telegramComposition(fake, token).composition;
  // They were told what this is when they started, so no notice is due on the card.
  ({ userId, conversationId } = await seedPerson(database, {
    chat,
    disclosedAt: new Date(start),
  }));
  await seedJob(database, {
    id: rootId,
    conversationId,
    userId,
    label: "Delhi to Sydney flights",
    kind: "flight",
    createdAt: new Date(start),
  });
});

afterEach(() => {
  vi.clearAllTimers();
});

afterAll(async () => {
  vi.useRealTimers();
  await fake.close();
  await client.close();
});

describe("a ten-minute job's card on Telegram", () => {
  // A job's card, as a market listed in `oneReply.offIn` has it: where one reply holds no card
  // goes up (ONR6), shown by this block's own case at 16 s.
  beforeAll(() => {
    oneReplySwitch.on = false;
  });
  afterAll(() => {
    oneReplySwitch.on = undefined;
  });

  it("does not go out for a job that has run under 15 seconds", async () => {
    at(8);
    await expect(refreshJobCard(rootId)).resolves.toBe("waiting");
    expect(cards()).toEqual([]);
  });

  it("takes the browser's steps as its stage, with no bubble, before it has even gone", async () => {
    at(10);
    await expect(placeJobStep(rootId, "Opening google.com now.")).resolves.toBe(
      "card"
    );
    expect(fake.callsTo("sendMessage")).toEqual([]);
  });

  it("does not go out at all where one reply holds, at 16 seconds or later (ONR6)", async () => {
    oneReplySwitch.on = true;
    onTestFinished(() => {
      oneReplySwitch.on = false;
    });
    at(16);
    await expect(refreshJobCard(rootId)).resolves.toBe("waiting");
    at(120);
    await expect(refreshJobCard(rootId)).resolves.toBe("waiting");
    expect(cards()).toEqual([]);
    expect(fake.callsTo("sendMessage")).toEqual([]);
  });

  it("goes out once, threaded under nothing it was not asked for, with Stop and What's left", async () => {
    at(16);
    await expect(refreshJobCard(rootId)).resolves.toBe("sent");
    const [card] = cards();
    expect(card?.text).toBe(
      [
        "Delhi to Sydney flights · 0:16",
        "Opening google.com now.",
        "Next: a card of fares.",
      ].join("\n")
    );
    expect(JSON.stringify(card?.replyMarkup)).toContain(
      '"callback_data":"c:t:3f2a9c1e:stop"'
    );
    expect(JSON.stringify(card?.replyMarkup)).toContain(
      '"callback_data":"c:t:3f2a9c1e:left"'
    );
  });

  it("changes in place for each piece of news, and never for the clock alone within 45 s", async () => {
    at(20);
    await expect(refreshJobCard(rootId)).resolves.toBe("unchanged");
    at(40);
    // The step goes onto the card as it is said.
    await expect(placeJobStep(rootId, "Looking on google.com.")).resolves.toBe(
      "card"
    );
    expect(cards()[0]?.text).toContain("Looking on google.com.");
    await expect(refreshJobCard(rootId)).resolves.toBe("unchanged");
    at(75);
    await addEvidence(
      "p1",
      "page",
      "browser_snapshot",
      "https://www.google.com/travel/flights?q=1",
      "Flights\nDEL to SYD"
    );
    await expect(refreshJobCard(rootId)).resolves.toBe("edited");
    at(140);
    await addEvidence(
      "o1",
      "options",
      "report_options",
      "https://www.google.com/travel/flights?q=1",
      JSON.stringify({
        heading: "Fares",
        vertical: "flight",
        offers: [
          {
            id: "1",
            title: "IndiGo and Qantas",
            supplier: "IndiGo",
            price: { amountMinor: 3_940_400, currency: "INR" },
          },
          {
            id: "2",
            title: "Cathay Pacific",
            supplier: "Cathay Pacific",
            price: { amountMinor: 4_768_900, currency: "INR" },
          },
        ],
      })
    );
    await expect(refreshJobCard(rootId)).resolves.toBe("edited");
    const [card] = cards();
    expect(card?.text).toBe(
      [
        "Delhi to Sydney flights · 2:20",
        "Looking on google.com.",
        "1 page read",
        "Found so far: 2 options, from ₹39,404",
        "Next: a card of fares.",
      ].join("\n")
    );
    // Only the clock has moved: past 45 s it shows, and counts as no news.
    at(200);
    await expect(refreshJobCard(rootId)).resolves.toBe("edited");
    const [row] = await database
      .select()
      .from(livingMessages)
      .where(eq(livingMessages.subjectId, rootId));
    expect(row?.lastChangeAt?.getTime()).toBe(start + 140 * second);
    // The transcript says what the person sees.
    const [said] = await database
      .select({ body: conversationMessages.body })
      .from(conversationMessages)
      .where(
        eq(conversationMessages.idempotencyKey, `task:${rootId}:status:card`)
      );
    expect(said?.body).toContain("Delhi to Sydney flights · 3:20");
  });

  it("says no silence line where the card changes in place", async () => {
    at(260);
    const [task] = await database
      .select()
      .from(backgroundTasks)
      .where(eq(backgroundTasks.id, rootId));
    if (!task) throw new Error("no task");
    await saySilence(task, now);
    expect(
      fake
        .callsTo("sendMessage")
        .some((call) => textOf(call).startsWith("Still on"))
    ).toBe(false);
  });

  it("shows the question it waits on, which itself goes as a new message", async () => {
    at(300);
    await setTask({
      status: "waiting_approval",
      question: {
        interactionId: "call-press-1",
        kind: "approval",
        prompt: 'Okay to press "Select flight"?',
      },
    });
    await expect(refreshJobCard(rootId)).resolves.toBe("edited");
    expect(cards()[0]?.text).toBe(
      [
        "Delhi to Sydney flights · 5:00 · waiting on you",
        'Waiting on you: Okay to press "Select flight"?',
      ].join("\n")
    );
  });

  it("goes again at the bottom once five messages have buried it, and the old copy says where", async () => {
    at(330);
    await setTask({ status: "running", question: null });
    // They talk about other things meanwhile.
    for (let index = 0; index < 6; index += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Rows in order, as messages arrive.
      await database.insert(conversationMessages).values({
        conversationId,
        channel: "telegram",
        direction: "in",
        body: `something else ${String(index)}`,
        status: "received",
        providerMessageId: String(900 + index),
      });
    }
    const before = fake.callsTo("sendMessage").length;
    await expect(placeJobStep(rootId, "Filling in the form.")).resolves.toBe(
      "card"
    );
    expect(fake.callsTo("sendMessage")).toHaveLength(before + 1);
    const shown = cards();
    expect(shown).toHaveLength(1);
    expect(shown[0]?.text).toContain("Filling in the form.");
    const moved = fake
      .messagesIn(chat)
      .find(
        ({ text }) =>
          text === "Delhi to Sydney flights: its card is further down."
      );
    expect(moved?.replyMarkup).toBeUndefined();
  });

  it("changes at least five times over the ten minutes, each with news, and settles when it ends", async () => {
    at(400);
    await addEvidence(
      "p2",
      "page",
      "browser_snapshot",
      "https://www.qantas.com/booking",
      "Qantas\nReview"
    );
    await expect(refreshJobCard(rootId)).resolves.toBe("edited");
    at(600);
    await setTask({
      status: "done",
      finishedAt: new Date(start + 600 * second),
    });
    await expect(refreshJobCard(rootId, { mayStart: false })).resolves.toBe(
      "edited"
    );
    const [card] = cards();
    expect(card?.text).toBe(
      "Delhi to Sydney flights · done in 10:00.\n2 pages read."
    );
    expect(card?.replyMarkup).toBeUndefined();
    const [row] = await database
      .select()
      .from(livingMessages)
      .where(eq(livingMessages.subjectId, rootId));
    expect(row?.status).toBe("settled");
    // Edits across both copies of the card, each a change a person could see.
    const edits = fake
      .callsTo("editMessageText")
      .filter((call) => !call.refused);
    expect(edits.length).toBeGreaterThanOrEqual(5);
    // Every sound the phone made was a new message: the first card and its move, never an edit.
    expect(fake.notificationsIn(chat).map(({ method }) => method)).toEqual([
      "sendMessage",
      "sendMessage",
    ]);
    // Settled, it takes no more changes, and whoever follows it stops.
    at(700);
    await expect(refreshJobCard(rootId)).resolves.toBe("refused");
  });
});

describe("a channel that cannot change a message (wave 5's leftover 10)", () => {
  // Step lines as a market listed in `oneReply.offIn` has them: where one reply holds a step of
  // the work is no message of its own (ONR6), shown by this block's own last case.
  beforeAll(() => {
    oneReplySwitch.on = false;
  });
  afterAll(() => {
    oneReplySwitch.on = undefined;
  });

  it("says no step of the work as a message of its own where one reply holds (ONR6)", async () => {
    oneReplySwitch.on = true;
    onTestFinished(() => {
      oneReplySwitch.on = false;
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const card = telegramComposition(fake, token);
    const heldId = "4d5e6f70-0000-4000-8000-0000000000e7";
    await seedJob(database, {
      id: heldId,
      conversationId,
      userId,
      label: "una lámpara de pie",
      createdAt: new Date(now),
    });
    state.composition = {
      ...card.composition,
      stackFor: () => ({
        channel: {
          ...card.telegram,
          capabilities: async (
            ...args: Parameters<typeof card.telegram.capabilities>
          ) => ({
            ...(await card.telegram.capabilities(...args)),
            edit: { support: "none" as const },
          }),
        },
      }),
    };
    const before = fake.callsTo("sendMessage").length;
    await expect(
      placeJobStep(heldId, "Buscando en tienda-a.example.")
    ).resolves.toBe("held");
    // Five minutes on, where a market in `offIn` says a step again, it is still held.
    vi.setSystemTime(now + 5 * 60 * second);
    await expect(
      placeJobStep(heldId, "Buscando en tienda-b.example.")
    ).resolves.toBe("held");
    expect(fake.callsTo("sendMessage")).toHaveLength(before);
    vi.setSystemTime(now);
    state.composition = card.composition;
  });

  it("drops a step that repeats the job's own first line, holds the rest to one line an errand every 5 minutes (BD2), and says one after that", async () => {
    // The cadence reads the clock: this job starts now, on the test's own clock.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const card = telegramComposition(fake, token);
    const otherId = "4d5e6f70-0000-4000-8000-0000000000d2";
    await seedJob(database, {
      id: otherId,
      conversationId,
      userId,
      label: "a cabin bag",
      createdAt: new Date(now),
    });
    await database.insert(conversationMessages).values({
      conversationId,
      channel: "telegram",
      direction: "out",
      body: "On it: opening cradleworks.example to take the cradle to the step before payment. Nothing gets paid.",
      status: "sent",
      idempotencyKey: `turn-${otherId}:reply:task-${otherId}`,
    });
    // The same adapter, saying it cannot edit: lines go as before there.
    state.composition = {
      ...card.composition,
      stackFor: () => ({
        channel: {
          ...card.telegram,
          capabilities: async (
            ...args: Parameters<typeof card.telegram.capabilities>
          ) => ({
            ...(await card.telegram.capabilities(...args)),
            edit: { support: "none" as const },
          }),
        },
      }),
    };
    await expect(
      placeJobStep(otherId, "Opening cradleworks.example now.")
    ).resolves.toBe("repeat");
    // Seconds after its first line, a step is progress the cadence holds (BD2), whatever its site.
    await expect(
      placeJobStep(otherId, "Opening goindigo.in now.")
    ).resolves.toBe("held");
    await expect(
      placeJobStep(otherId, "Looking on cradleworks.example.")
    ).resolves.toBe("held");
    // Five minutes on, with nothing said since, a step goes again.
    vi.setSystemTime(now + 5 * 60 * second);
    await expect(
      placeJobStep(otherId, "Looking on cradleworks.example.")
    ).resolves.toBe("say");
    vi.setSystemTime(now);
    state.composition = card.composition;
  });

  it("holds a line from another of their errands inside 2 minutes of the last one, one a person (BD2, XB1)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // Well past every line and card above, so only these two jobs are in it.
    const t0 = now + 60 * 60 * second;
    vi.setSystemTime(t0);
    const card = telegramComposition(fake, token);
    const fares = "5e6f7081-0000-4000-8000-0000000000e1";
    const lamp = "6f708192-0000-4000-8000-0000000000e2";
    for (const [id, label] of [
      [fares, "fares to Goa"],
      [lamp, "a reading lamp"],
    ] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Two rows, one after the other.
      await seedJob(database, {
        id,
        conversationId,
        userId,
        label,
        createdAt: new Date(t0 - 60 * 60 * second),
      });
    }
    state.composition = {
      ...card.composition,
      stackFor: () => ({
        channel: {
          ...card.telegram,
          capabilities: async (
            ...args: Parameters<typeof card.telegram.capabilities>
          ) => ({
            ...(await card.telegram.capabilities(...args)),
            edit: { support: "none" as const },
          }),
        },
      }),
    };
    const claimAt = (taskId: string, moment: number) =>
      claimStatusLine(database, {
        taskId,
        before: new Date(moment - 5 * 60 * second),
        now: moment,
        personBefore: new Date(moment - 2 * 60 * second),
      });
    await expect(
      placeJobStep(fares, "Looking on shop-a.example.")
    ).resolves.toBe("say");
    // Said, as the browser's hook says one.
    await expect(claimAt(fares, t0)).resolves.toBe(true);
    // 30 s on, the other errand's own 5 minutes are long past, but the person had one just now.
    vi.setSystemTime(t0 + 30 * second);
    await expect(
      placeJobStep(lamp, "Looking on shop-b.example.")
    ).resolves.toBe("held");
    // A replica that read the moment before still cannot say one: the claim is the person's.
    await expect(claimAt(lamp, t0 + 30 * second)).resolves.toBe(false);
    // Two minutes after the last one, it goes.
    vi.setSystemTime(t0 + 2 * 60 * second + second);
    await expect(
      placeJobStep(lamp, "Looking on shop-b.example.")
    ).resolves.toBe("say");
    await expect(claimAt(lamp, t0 + 2 * 60 * second + second)).resolves.toBe(
      true
    );
    vi.setSystemTime(now);
    state.composition = card.composition;
  });
});

describe("a browser job whose own screen shows in the chat (SW4, WZ13)", () => {
  // A job's card, as a market listed in `oneReply.offIn` has it: where one reply holds no card
  // goes up (ONR6), shown in the ten-minute block.
  beforeAll(() => {
    oneReplySwitch.on = false;
  });
  afterAll(() => {
    oneReplySwitch.on = undefined;
  });

  it("waits for the screen before a text card, and sends one only if no screen came", async () => {
    const card = telegramComposition(fake, token);
    const screenId = "5e6f7081-0000-4000-8000-0000000000e3";
    const startedAt = now;
    await seedJob(database, {
      id: screenId,
      conversationId,
      userId,
      label: "a cot on cradleworks.example",
      kind: "browser",
      createdAt: new Date(startedAt),
    });
    const { plane } = await card.composition.source.effective();
    const us = plane.markets.us;
    if (!us) throw new Error("No us market in the file.");
    const withScreen = {
      ...plane,
      markets: {
        ...plane.markets,
        us: { ...us, features: { ...us.features, liveScreen: true } },
      },
    };
    state.composition = {
      ...card.composition,
      source: { effective: () => Promise.resolve({ plane: withScreen }) },
    };
    const shown = () =>
      fake
        .messagesIn(chat)
        .filter(
          ({ text }) =>
            text?.startsWith("a cot on cradleworks.example") === true
        );
    // Past the 15 s a card would start at, the screen still has the time to be this job's card.
    now = startedAt + 20 * second;
    vi.setSystemTime(now);
    await refreshJobCard(screenId);
    expect(shown()).toEqual([]);
    // No screen came: the card goes, well inside 90 s.
    now = startedAt + 41 * second;
    vi.setSystemTime(now);
    await expect(refreshJobCard(screenId)).resolves.toBe("sent");
    expect(shown()).toHaveLength(1);
    state.composition = card.composition;
  });
});
