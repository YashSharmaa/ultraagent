/**
 * A yes to our own offer runs it in code, on real SQL (decisions CC1 and ER6). The founder's "yup" to
 * "Want me to open the store and take it to the step before payment?" ran on the chat route with no
 * tools and was told "I can't take it to checkout here". Every offer is now a row, from any source:
 * a card's, a watch's, a job's ending, a model's own. Here a yes, a number, a tap's link or a few
 * words later each take the right one, a finished job's kept picks answer "get me the second one"
 * days on, a restart keeps its #n, and what only a model can do is handed to it with its tool and
 * values. Made-up people, stores and links.
 */
import { seedPrompts } from "@tests/helpers/prompts";
import { jobWords } from "@tests/helpers/job-words";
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
import { errands, offers } from "@db/schema/errands";
import { conversationMessages, conversationTurns } from "@db/schema/messaging";
import { backgroundTasks } from "@db/schema/tasks";
import {
  createJobErrandIn,
  keepResultSet,
  linkMessage,
  markErrandEnded,
} from "@db/services/errands";
import {
  ensureConversation,
  finishOutboundMessage,
  provisionChannelIdentity,
  reserveOutboundMessage,
  storeInboundMessage,
} from "@db/services/messaging";
import { keepOffer, openOfferBefore, readOffer } from "@db/services/offers";
import type { OfferRow } from "@db/services/offers";
import { inboundRef, offerStandsMs } from "@core/errands/model";
import type { OfferDraft } from "@core/errands/model";
import type { OfferReply, OpenOffer } from "@core/turn/offer";
import type { DecideRequest } from "@core/ports/llm";
import { applyTreeSchema } from "../../helpers/living-world";
import { offerNote } from "@tests/helpers/turn-notes";

interface Seen {
  readonly said: string[];
  readonly asked: string[];
  ticks: number;
  answer: string;
  which: string;
}
const out = vi.hoisted((): Seen => ({
  said: [],
  asked: [],
  ticks: 0,
  answer: "something_else",
  which: "not_said",
}));

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: { effective: async () => ({ plane }) },
      // The day the meter holds a person to: the market's, for these people (PRG212, PRG214).
      spendFor: (market: string) => plane.markets[market]?.spend,
      stackFor: () => ({}),
    },
  };
});
vi.mock("@agent/lib/messaging/delivery", () => ({
  // Nothing rides these turns: no line goes to them from elsewhere while one is answered.
  sendRiders: async () => undefined,
  sendOwed: async (input: { body: string }) => {
    out.said.push(input.body);
    return "landed";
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
  logFailure: () => undefined,
  newTraceId: () => "trace-offer",
  traceMetric: () => undefined,
}));

const client = new PGlite();
const database = drizzle(client);
const { replyToOffer, runOffer } = await import("@agent/lib/messaging/offers");

/**
 * The stack a turn holds: everything allowed, and a decision layer that says what it is told.
 * SAFETY: `replyToOffer` and `runOffer` read `authorize`, `available` and `llm.decide` alone.
 */
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The three members these read.
const stack = {
  authorize: async () => ({ outcome: "allow" as const, reasons: [] }),
  available: async () => true,
  llm: {
    decide: async (request: DecideRequest) => {
      out.asked.push(request.questions.map(({ id }) => id).join(","));
      return {
        answers: [
          {
            id: "takes_up_offer",
            value: out.answer,
            options: { [out.answer]: 0.9 },
          },
          {
            id: "which_option",
            value: out.which,
            options: { [out.which]: 0.9 },
          },
        ],
        usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
      };
    },
  },
} as never;
const ctl = { market: "dev", signal: new AbortController().signal };

const offer: OpenOffer = {
  kind: "checkout",
  label: "baby cot",
  pick: 1,
  picks: [
    {
      number: 1,
      title: "Comfy Baby Crib",
      site: "babies.example",
      link: "https://babies.example/comfy-crib",
      price: "₹8,999",
    },
    {
      number: 2,
      title: "Cuddle Up Wooden Cot",
      site: "cots.example",
      link: "https://cots.example/wooden-cot",
      price: "₹12,999",
    },
  ],
};

let conversationId = "";
let userId = "";
let count = 0;

beforeAll(async () => {
  // The migrations, then this wave's own tables beyond them (WX1).
  await applyTreeSchema(client, database);
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
afterAll(async () => {
  await client.close();
});
beforeEach(async () => {
  out.said.length = 0;
  out.asked.length = 0;
  out.ticks = 0;
  out.answer = "something_else";
  out.which = "not_said";
  count += 1;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: `person-offer-${String(count)}`,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `person-offer-${String(count)}@channel.invalid`,
  });
  userId = identity.userId;
  conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-offer-${String(count)}`,
    userId,
    market: "dev",
  });
});

const cardDraft = (
  line: string,
  source: OfferDraft["source"] = "card"
): OfferDraft => ({
  source,
  action: offer.kind,
  label: offer.label,
  line,
  picks: offer.picks,
  pick: offer.pick,
});

/** What we said, as delivered, with an offer kept for it when there is one. */
async function weSaid(body: string, key: string, withOffer?: OfferDraft) {
  const id = await reserveOutboundMessage(database, {
    conversationId,
    channel: "simulator",
    idempotencyKey: key,
    body,
  });
  if (id === undefined) throw new Error("not reserved");
  await finishOutboundMessage(database, id, "sent");
  const kept = withOffer
    ? await keepOffer(database, {
        ...withOffer,
        conversationId,
        userId,
        market: "dev",
        channel: "simulator",
        messageKey: key,
        now: Date.now(),
      })
    : undefined;
  return { id, kept };
}

async function theySaid(body: string, quiet = false, eventId?: string) {
  const event = eventId ?? `event-${body}-${String(Math.random())}`;
  const stored = await storeInboundMessage(database, {
    conversationId,
    channel: "simulator",
    providerEventId: `simulator:${event}`,
    providerMessageId: `message-${body}-${String(Math.random())}`,
    body,
  });
  if (quiet) {
    await database
      .update(conversationMessages)
      .set({ claimKey: `quiet-${body}` })
      .where(eq(conversationMessages.id, stored.id));
  }
  return stored.id;
}

const offerLine =
  "Want me to open babies.example and take number 1 to the step before payment? Or say another number.";

/** The one offer of iMessage on Telegram, as its sender keeps it (IMO1, IMO5). */
const linkLine =
  "By the way, I'm on iMessage too. Want to link it? You'd send me a code from Messages, and both chats would share your memory and your list.";
const linkDraft: OfferDraft = {
  source: "help",
  action: "link",
  label: "iMessage",
  line: linkLine,
  slots: { channel: "imessage" },
};

function read(words: string, inbound: bigint) {
  return replyToOffer({
    prompts: () => Promise.resolve(seedPrompts),
    conversationId,
    beforeId: inbound,
    words,
    stack,
    ctl,
    channel: "simulator",
  });
}

function run(
  given: OfferRow,
  words: string,
  inbound: bigint,
  turnKey: string,
  pick = 1,
  /** A tap or a swipe on the offer's own message named it (QCN63). */
  linked?: true
) {
  return runOffer({
    offer: given,
    pick,
    linked,
    words,
    conversationId,
    conversation: {
      channel: "simulator",
      conversationId: `thread-offer-${String(count)}`,
    },
    userId,
    market: "dev",
    subject: "abcdefabcdefabcd",
    turnKey,
    inboundId: inbound,
    triage: "offer",
    stages: {},
    stack,
    ctl,
  });
}

describe("the offer they may be answering", () => {
  it("is the row on the last thing said, while nothing of theirs has been answered since", async () => {
    const { kept } = await weSaid(
      `1. Comfy Baby Crib, solid pine.\n${offerLine}`,
      "proactive:result:a",
      cardDraft(offerLine)
    );
    // A job's own picture after it and a thank-you that got only a reaction leave it open.
    await weSaid("On babies.example, the product page.", "task:t1:picture:m1");
    await theySaid("thanks", true);
    const yes = await theySaid("yup");
    const found = await openOfferBefore(database, {
      conversationId,
      beforeId: yes,
      now: Date.now(),
    });
    expect(found?.id).toBe(kept?.id);
    expect(found?.picks).toEqual(offer.picks);
  });

  it("is closed by anything of theirs that was answered, by a newer reply, and by time", async () => {
    await weSaid(offerLine, "proactive:result:b", cardDraft(offerLine));
    const asked = await theySaid("what's the delivery time?");
    expect(
      await openOfferBefore(database, {
        conversationId,
        beforeId: asked,
        now: Date.now(),
      })
    ).toBeDefined();
    await weSaid("About a week to Gurgaon.", "turn-2:reply");
    const yes = await theySaid("ok");
    expect(
      await openOfferBefore(database, {
        conversationId,
        beforeId: yes,
        now: Date.now(),
      })
    ).toBeUndefined();
    await weSaid(offerLine, "proactive:result:c", cardDraft(offerLine));
    const late = await theySaid("yes");
    expect(
      await openOfferBefore(database, {
        conversationId,
        beforeId: late,
        now: Date.now() + 13 * 60 * 60_000,
      })
    ).toBeUndefined();
  });

  it("is the one a tap or a swipe-reply named, whatever was said after it", async () => {
    const { kept: older } = await weSaid(
      offerLine,
      "proactive:result:older",
      cardDraft(offerLine)
    );
    await weSaid("Your reminder is set for 9.", "turn-3:reply");
    await linkMessage(database, {
      conversationId,
      ref: inboundRef("simulator", "tap-1"),
      offerId: older?.id,
      role: "tap",
      now: Date.now(),
    });
    const tap = await theySaid("#2", false, "tap-1");
    const found = await read("#2", tap);
    expect(found?.offer.id).toBe(older?.id);
    expect(found?.reply).toEqual({ kind: "run", pick: 2 });
    expect(out.asked).toEqual([]);
  });
});

describe("a yes starts the browser on that pick, in code (CC1)", () => {
  async function yesTo(words: string) {
    const { kept } = await weSaid(
      offerLine,
      `proactive:result:${words}`,
      cardDraft(offerLine)
    );
    const inbound = await theySaid(words);
    return { read: await read(words, inbound), inbound, kept };
  }

  it("reads a bare yes and a number from the card with no model, and starts the job as an errand", async () => {
    const { read: got, inbound } = await yesTo("yup");
    expect(got?.reply).toEqual({ kind: "run", pick: 1 });
    expect(out.asked).toEqual([]);
    const turnKey = `turn-${String(count)}`;
    if (!got) throw new Error("no offer");
    expect(await run(got.offer, "yup", inbound, turnKey)).toBe("started");
    const [task] = await database
      .select()
      .from(backgroundTasks)
      .where(eq(backgroundTasks.conversationId, conversationId));
    expect(task?.kind).toBe("browser");
    expect(task?.assignment).toContain(
      "Open https://babies.example/comfy-crib"
    );
    expect(task?.assignment).toContain("step before payment");
    expect(task?.vouchedHosts).toEqual(["babies.example"]);
    expect(task?.grantedTools).toContain("run_browser");
    expect(task?.request).toContain("yup");
    expect(out.said).toEqual([
      "On it: opening babies.example to take Comfy Baby Crib to the step before payment. Nothing gets paid.",
    ]);
    expect(out.ticks).toBe(1);
    const [turn] = await database
      .select()
      .from(conversationTurns)
      .where(eq(conversationTurns.turnKey, turnKey));
    expect(turn?.tags).toMatchObject({ route: "offer", offer: "checkout" });
    expect(turn?.outcome).toBe("answered");
    // Its errand has the person's first #n, and the offer is taken once.
    const [errand] = await database
      .select()
      .from(errands)
      .where(eq(errands.conversationId, conversationId));
    expect(errand).toMatchObject({
      kind: "job",
      handle: 1,
      sourceId: task?.id,
    });
    expect((await readOffer(database, got.offer.id))?.state).toBe("taken");
  });

  it("starts one job for a yes read twice, by a retry or a sweep", async () => {
    const { read: got, inbound } = await yesTo("yes");
    if (!got) throw new Error("no offer");
    const turnKey = `turn-twice-${String(count)}`;
    expect(await run(got.offer, "yes", inbound, turnKey)).toBe("started");
    expect(await run(got.offer, "yes", inbound, turnKey)).toBe("started");
    const tasks = await database
      .select()
      .from(backgroundTasks)
      .where(eq(backgroundTasks.originTurnKey, turnKey));
    expect(tasks).toHaveLength(1);
    expect(out.said).toHaveLength(1);
  });

  it("takes another number from the card", async () => {
    const { read: got } = await yesTo("go with 2");
    expect(got?.reply).toEqual({ kind: "run", pick: 2 });
  });

  it("asks the decision layer about anything short the list cannot settle", async () => {
    out.answer = "accepts_with_a_change";
    const { read: change } = await yesTo("yes but in white");
    expect(out.asked).toEqual(["takes_up_offer,which_option"]);
    expect(change?.reply).toEqual({ kind: "change" });
    out.answer = "accepts";
    expect((await yesTo("sounds lovely, go")).read?.reply).toEqual({
      kind: "run",
      pick: 1,
    });
  });

  it("reads nothing when we offered nothing, and a long message as a message of its own", async () => {
    await weSaid("Here are three cots.", "turn-x:reply");
    const inbound = await theySaid("yes");
    expect(await read("yes", inbound)).toBeUndefined();
    const long = await yesTo(
      "actually before that can you tell me which of these is the safest for a newborn who sleeps badly"
    );
    expect(long.read?.reply).toEqual({ kind: "other" });
    expect(out.asked).toEqual([]);
  });
});

describe("offers from other sources, and later", () => {
  it("takes a watch's offer three messages on, on a clear answer, never on a bare yes (C-08)", async () => {
    await weSaid(
      "The Sony WH-1000XM5 is ₹21,990 on shop.example. Want me to get it?",
      "proactive:watch:hit-1",
      {
        source: "watch",
        action: "checkout",
        label: "Sony WH-1000XM5",
        line: "The Sony WH-1000XM5 is ₹21,990 on shop.example. Want me to get it?",
        picks: [
          {
            number: 1,
            title: "Sony WH-1000XM5",
            site: "shop.example",
            link: "https://shop.example/xm5",
            price: "₹21,990",
          },
        ],
        pick: 1,
      }
    );
    await theySaid("what's the weather tomorrow?");
    await weSaid("Sunny, 31°C.", "turn-w1:reply");
    await theySaid("and on Sunday?");
    await weSaid("Rain after 4pm.", "turn-w2:reply");
    const bare = await theySaid("ok");
    expect(await read("ok", bare)).toBeUndefined();
    out.answer = "accepts";
    const yes = await theySaid("yes, get it");
    const got = await read("yes, get it", yes);
    expect(got?.offer.source).toBe("watch");
    expect(got?.reply).toEqual({ kind: "run", pick: 1 });
  });

  it("never reads a change as taking up an offer further up: the change is to what was said last (AR5)", async () => {
    await weSaid(
      "Want your notes kept in your cloud folder? Say yes and I'll send you a link.",
      "turn-help-1:offer",
      {
        source: "help",
        action: "tool",
        tool: "google-connect",
        slots: {},
        label: "Cloud folder",
        line: "Want your notes kept in your cloud folder? Say yes and I'll send you a link.",
      }
    );
    await theySaid("compare four gyms near the station for me");
    await weSaid("Here are four gyms, with prices.", "turn-help-2:reply");
    // The decision layer misreads the change as a take-up with a change: nothing reaches back.
    out.answer = "accepts_with_a_change";
    const change = await theySaid(
      "only the two cheapest, and add yoga studios"
    );
    expect(
      await read("only the two cheapest, and add yoga studios", change)
    ).toBeUndefined();
    // A plain take-up a few messages on still does (C-08).
    out.answer = "accepts";
    const yes = await theySaid("yes please, send that link");
    const got = await read("yes please, send that link", yes);
    expect(got?.offer.source).toBe("help");
    expect(got?.reply.kind).toBe("run");
  });

  /** The question of whom to count, as its start keeps it (QCN50), said as turn `turn`. */
  const quietQuestion = (turn: string) => {
    const question = "Before I count, who should I include?";
    return weSaid(question, `${turn}:reply:quiet`, {
      source: "help",
      action: "tool",
      tool: "start_task",
      label: "who you've gone quiet with",
      line: question,
      slots: {
        scope: "quiet",
        kind: "connector",
        label: "who you've gone quiet with",
        assignment: "Who they have gone quiet with, from their own mail.",
      },
    });
  };

  it.each(["2", "everything", "the first"])(
    "never takes %j in code for the question of whom to count once something else of ours came after it: the decision layer reads it, as every offer further up (QCN57, AR5, SAF30)",
    async (words) => {
      await quietQuestion("turn-quiet-1");
      await theySaid("actually what's the weather tomorrow?");
      // Ours, after the question, may be what "2" answers: "1. Hourly 2. The week".
      await weSaid(
        "Sunny, 31°C. Want 1. hourly or 2. the week?",
        "turn-quiet-2:reply"
      );
      out.answer = "something_else";
      const inbound = await theySaid(words);
      const got = await read(words, inbound);
      expect(
        got?.reply.kind === "run" && got.offer.slots.scope === "quiet"
      ).toBe(false);
      // The decision layer was asked, with the question as said earlier.
      expect(out.asked.some((ids) => ids.includes("takes_up_offer"))).toBe(
        true
      );
    }
  );

  it("still takes the question of whom to count further up where the decision layer reads a reply as taking it up, and the start reads which choice (QCN57)", async () => {
    await quietQuestion("turn-quiet-3");
    await theySaid("actually what's the weather tomorrow?");
    await weSaid("Sunny, 31°C.", "turn-quiet-4:reply");
    out.answer = "accepts";
    const inbound = await theySaid("2");
    const got = await read("2", inbound);
    expect(got?.offer.slots).toMatchObject({ scope: "quiet" });
    expect(got?.reply.kind).toBe("run");
    expect(out.asked.some((ids) => ids.includes("takes_up_offer"))).toBe(true);
  });

  it("takes a short choice in code only while the question of whom to count is the last thing we said (QCN51, QCN57)", async () => {
    await quietQuestion("turn-quiet-5");
    out.answer = "something_else";
    const inbound = await theySaid("2");
    const got = await read("2", inbound);
    expect(got?.offer.slots).toMatchObject({ scope: "quiet" });
    expect(got?.reply).toEqual({ kind: "run", pick: 2 });
    expect(out.asked).toEqual([]);
  });

  it("keeps which turn took the question of whom to count, in the one update that takes it, so a later turn's take never wins it twice (QCN58)", async () => {
    const { kept } = await quietQuestion("turn-quiet-6");
    if (!kept) throw new Error("no question kept");
    const first = await theySaid("1");
    expect(await run(kept, "1", first, "turn-quiet-7")).toBe("not_started");
    const second = await theySaid("1");
    expect(await run(kept, "1", second, "turn-quiet-8")).toBe("not_started");
    const row = await readOffer(database, kept.id);
    expect(row?.state).toBe("taken");
    expect(row?.slots.taken_by).toBe("turn-quiet-7");
  });

  it("'2' after a card of three restaurants that came after the question of whom to count picks the restaurant, never a scope (QCN57, the second cold check)", async () => {
    await quietQuestion("turn-quiet-9");
    await theySaid("also, somewhere to eat tonight?");
    await weSaid(
      "Three near you: 1. Lotus 2. Basil 3. Ember",
      "turn-quiet-10:reply",
      {
        source: "card",
        action: "checkout",
        label: "dinner tonight",
        line: "Three near you: 1. Lotus 2. Basil 3. Ember",
        picks: ["Lotus", "Basil", "Ember"].map((title, at) => ({
          number: at + 1,
          title,
          site: "eat.example",
          link: `https://eat.example/${title.toLowerCase()}`,
          price: "₹1,200",
        })),
        pick: 1,
      }
    );
    out.answer = "accepts";
    const inbound = await theySaid("2");
    const got = await read("2", inbound);
    expect(got?.offer.label).toBe("dinner tonight");
    expect(got?.offer.slots.scope).toBeUndefined();
    expect(got?.reply).toEqual({ kind: "run", pick: 2 });
  });

  /** The question as it stands `agoMs` after it was asked: its own few minutes long past. */
  const askedAgo = async (offerId: string, agoMs: number) => {
    await database
      .update(offers)
      .set({
        createdAt: new Date(Date.now() - agoMs),
        expiresAt: new Date(Date.now() - agoMs + 15 * 60_000),
      })
      .where(eq(offers.id, offerId));
  };

  /** Their message, linked to the offer they tapped or swiped on, as the door links it. */
  const namedBy = async (
    offerId: string,
    words: string,
    role: "tap" | "reply"
  ) => {
    const event = `${role}-${String(Math.random())}`;
    await linkMessage(database, {
      conversationId,
      ref: inboundRef("simulator", event),
      offerId,
      role,
      now: Date.now(),
    });
    return theySaid(words, false, event);
  };

  it.each(["tap", "reply"] as const)(
    "a %s on the question of whom to count twenty minutes on still names it, and its choice is read in code: a button of ours stands as long as any (QCN63)",
    async (role) => {
      const { kept } = await quietQuestion("turn-quiet-11");
      if (!kept) throw new Error("no question kept");
      await askedAgo(kept.id, 20 * 60_000);
      // Something else was said since, which a tap or a swipe passes over.
      await theySaid("what's the weather?");
      await weSaid("Sunny, 31°C.", "turn-quiet-12:reply");
      const words = role === "tap" ? "Everyone who wrote to me" : "2";
      const inbound = await namedBy(kept.id, words, role);
      const got = await read(words, inbound);
      expect(got?.offer.id).toBe(kept.id);
      expect(got?.reply).toEqual({ kind: "run", pick: 2 });
      expect(got?.linked).toBe(true);
      expect(out.asked).toEqual([]);
    }
  );

  it("never reads a typed '2' twenty minutes on as the question's answer, even with the question still the last thing said (QCN59)", async () => {
    const { kept } = await quietQuestion("turn-quiet-13");
    if (!kept) throw new Error("no question kept");
    await askedAgo(kept.id, 20 * 60_000);
    out.answer = "accepts";
    const inbound = await theySaid("2");
    const got = await read("2", inbound);
    expect(got?.offer.id).not.toBe(kept.id);
  });

  it("a tap past the time every button of ours stands names nothing (QCN63)", async () => {
    const { kept } = await quietQuestion("turn-quiet-14");
    if (!kept) throw new Error("no question kept");
    await askedAgo(kept.id, offerStandsMs + 60_000);
    const inbound = await namedBy(kept.id, "Everyone who wrote to me", "tap");
    const got = await read("Everyone who wrote to me", inbound);
    expect(got?.offer.id).not.toBe(kept.id);
  });

  it("takes a late-tapped question for its turn, once, as early as late (QCN58, QCN63)", async () => {
    const { kept } = await quietQuestion("turn-quiet-15");
    if (!kept) throw new Error("no question kept");
    await askedAgo(kept.id, 20 * 60_000);
    const first = await namedBy(kept.id, "Everyone who wrote to me", "tap");
    expect(
      await run(
        kept,
        "Everyone who wrote to me",
        first,
        "turn-quiet-16",
        2,
        true
      )
    ).toBe("not_started");
    const second = await namedBy(kept.id, "Everyone who wrote to me", "tap");
    expect(
      await run(
        kept,
        "Everyone who wrote to me",
        second,
        "turn-quiet-17",
        2,
        true
      )
    ).toBe("not_started");
    const row = await readOffer(database, kept.id);
    expect(row?.state).toBe("taken");
    expect(row?.slots.taken_by).toBe("turn-quiet-16");
  });

  it("never takes a question past its few minutes for a reply no tap or swipe named (QCN59)", async () => {
    const { kept } = await quietQuestion("turn-quiet-18");
    if (!kept) throw new Error("no question kept");
    await askedAgo(kept.id, 20 * 60_000);
    const inbound = await theySaid("2");
    expect(await run(kept, "2", inbound, "turn-quiet-19", 2)).toBe(
      "not_started"
    );
    expect((await readOffer(database, kept.id))?.state).toBe("open");
  });

  it("never reads a change as taking up a link offer further up either (AR5, IMO5)", async () => {
    await weSaid(`Sunny all week.\n\n${linkLine}`, "turn-link-1:reply:p", {
      ...linkDraft,
    });
    await theySaid("compare four gyms near the station for me");
    await weSaid("Here are four gyms, with prices.", "turn-link-2:reply");
    // Read as a yes with a change, the change is to what was said last: no code takes the turn.
    out.answer = "accepts_with_a_change";
    const change = await theySaid(
      "only the two cheapest, and add yoga studios"
    );
    expect(
      await read("only the two cheapest, and add yoga studios", change)
    ).toBeUndefined();
    // A plain take-up a few messages on still does (C-08).
    out.answer = "accepts";
    const yes = await theySaid("yes please, link it");
    const got = await read("yes please, link it", yes);
    expect([got?.offer.action, got?.reply]).toEqual([
      "link",
      { kind: "run", pick: 1 },
    ]);
  });

  it("takes a change to a link offer said last as offered, unless it names another chat (IMO5)", async () => {
    out.answer = "accepts_with_a_change";
    const outcomes: [string, OfferReply | undefined][] = [];
    for (const words of [
      "yes, from my other phone",
      "yes, my iMessage on the iPad",
      "no, WhatsApp instead",
      "iMessage, not WhatsApp",
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One offer, then its answer, each.
      await weSaid(`Clear tomorrow.\n\n${linkLine}`, `turn-${words}:reply:p`, {
        ...linkDraft,
      });
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const inbound = await theySaid(words);
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      outcomes.push([words, (await read(words, inbound))?.reply]);
    }
    // The code works from whichever of their devices sends it; another chat named is not this
    // offer's, so the turn is told the one way there rather than given the iMessage code.
    expect(outcomes).toEqual([
      ["yes, from my other phone", { kind: "run", pick: 1 }],
      ["yes, my iMessage on the iPad", { kind: "run", pick: 1 }],
      ["no, WhatsApp instead", { kind: "change" }],
      ["iMessage, not WhatsApp", { kind: "change" }],
    ]);
  });

  it("finds the offer a reply carried under its own voice note, so a typed yes still takes it (VR1)", async () => {
    const { kept } = await weSaid(
      "Rain after 4pm. Want me to remind you to take an umbrella?",
      "turn-spoken:reply:p",
      {
        source: "turn",
        action: "tool",
        tool: "schedules-create",
        label: "a reminder",
        line: "Want me to remind you to take an umbrella?",
        slots: { at: "2026-11-28T15:30:00+05:30" },
      }
    );
    // The answer said again as a voice note, with the line before a first one where a channel
    // cannot caption it (VR3): neither says anything new to answer.
    for (const key of ["voice:first", "turn-spoken:voice"]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- In the order they go.
      const id = await reserveOutboundMessage(database, {
        conversationId,
        channel: "simulator",
        idempotencyKey: key,
        turnKey: "turn-spoken",
        body: "Rain after 4pm. Want me to remind you to take an umbrella?",
      });
      if (id === undefined) throw new Error("not reserved");
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await finishOutboundMessage(database, id, "sent");
    }
    const yes = await theySaid("yes");
    expect((await read("yes", yes))?.offer.id).toBe(kept?.id);
    // Any other line of ours after it is still the last thing said.
    await weSaid("Your calendar needs a new sign-in.", "turn-other:reply");
    const later = await theySaid("yes");
    expect(await read("yes", later)).toBeUndefined();
  });

  it("opens the second pick of a card days after its offer ran out, while the card is still the last thing said (GAP-16, C-09, SAF30)", async () => {
    const twoDays = 2 * 24 * 60 * 60_000;
    await weSaid("Here are the cots I found.", "turn-cots:result");
    await keepResultSet(database, {
      conversationId,
      userId,
      market: "dev",
      action: "checkout",
      label: "baby cot",
      picks: offer.picks,
      pick: 1,
      messageKey: "turn-cots:result",
      keepForMs: 90 * 24 * 60 * 60_000,
      now: Date.now() - twoDays,
    });
    const asked = await theySaid("get me the second one");
    const got = await read("get me the second one", asked);
    expect(got?.reply).toEqual({ kind: "run", pick: 2 });
    expect(got?.offer.picks).toEqual(offer.picks);
    if (!got) throw new Error("no offer");
    expect(
      await run(
        got.offer,
        "get me the second one",
        asked,
        `turn-days-${String(count)}`,
        2
      )
    ).toBe("started");
    const [task] = await database
      .select()
      .from(backgroundTasks)
      .where(eq(backgroundTasks.conversationId, conversationId));
    expect(task?.assignment).toContain("https://cots.example/wooden-cot");
    // A word that names no pick never reaches back to a card from days ago.
    const other = await theySaid("what's the second largest city in India?");
    out.answer = "something_else";
    expect(
      await read("what's the second largest city in India?", other)
    ).toBeUndefined();
  });

  it("takes no pick from a kept card once anything of ours came after it, nor from one with no message (SAF30, F1)", async () => {
    const twoDays = 2 * 24 * 60 * 60_000;
    await weSaid("Here are the cots I found.", "turn-cots:result");
    await keepResultSet(database, {
      conversationId,
      userId,
      market: "dev",
      action: "checkout",
      label: "baby cot",
      picks: offer.picks,
      pick: 1,
      messageKey: "turn-cots:result",
      keepForMs: 90 * 24 * 60 * 60_000,
      now: Date.now() - twoDays,
    });
    // A numbered question of ours since: "the second one" answers that, not the card.
    await weSaid("Meet 1. Mon 10am or 2. Tue 2pm?", "turn-meet:reply");
    // Even a reading that took it up would not be asked: the card is not the last thing said.
    out.answer = "accepts";
    const asked = await theySaid("the second one");
    expect(await read("the second one", asked)).toBeUndefined();
    // Its message unknown, a card is never shown to be the last thing said.
    await keepResultSet(database, {
      conversationId,
      userId,
      market: "dev",
      action: "checkout",
      label: "baby cot",
      picks: offer.picks,
      pick: 1,
      keepForMs: 90 * 24 * 60 * 60_000,
      now: Date.now(),
    });
    const again = await theySaid("get me the second one");
    expect(await read("get me the second one", again)).toBeUndefined();
    const [started] = await database
      .select()
      .from(backgroundTasks)
      .where(eq(backgroundTasks.conversationId, conversationId));
    expect(started).toBeUndefined();
  });

  // The cold check (SAF30): what leaves a card the last thing said, as `openOfferBefore` reads it.
  it("still takes a pick from a kept card after only the job's own picture, a failed send of ours and a message of theirs that got a reaction (SAF30)", async () => {
    const twoDays = 2 * 24 * 60 * 60_000;
    await weSaid("Here are the cots I found.", "turn-cots:result");
    await keepResultSet(database, {
      conversationId,
      userId,
      market: "dev",
      action: "checkout",
      label: "baby cot",
      picks: offer.picks,
      pick: 1,
      messageKey: "turn-cots:result",
      keepForMs: 90 * 24 * 60 * 60_000,
      now: Date.now() - twoDays,
    });
    await weSaid("(a picture)", "task:cots:picture:1");
    const failed = await reserveOutboundMessage(database, {
      conversationId,
      channel: "simulator",
      idempotencyKey: "turn-later:reply",
      body: "Meet 1. Mon or 2. Tue?",
    });
    if (failed === undefined) throw new Error("not reserved");
    await finishOutboundMessage(database, failed, "failed");
    await theySaid("nice", true);
    const asked = await theySaid("get me the second one");
    expect((await read("get me the second one", asked))?.reply).toEqual({
      kind: "run",
      pick: 2,
    });
  });

  it("starts a job that stopped short again in its own errand, keeping its #n (ER8)", async () => {
    const errand = await database.transaction((transaction) =>
      createJobErrandIn(transaction, {
        conversationId,
        userId,
        market: "dev",
        channel: "simulator",
        subjectHash: "abcdefabcdefabcd",
        sourceId: "00000000-0000-4000-8000-000000000001",
        label: "coworking spaces",
        // Its plan as a job's own writer keeps it, its words by their pieces (R1).
        plan: {
          kind: "research",
          label: "coworking spaces",
          vouchedHosts: [],
          ...jobWords({
            request: "4 coworking spaces in HSR Layout with day passes",
            assignment:
              "Find 4 coworking spaces in HSR Layout with day-pass prices.",
          }),
        },
        now: Date.now(),
      })
    );
    await markErrandEnded(database, {
      errandId: errand.id,
      outcome: "failed",
      keepPlan: true,
      now: Date.now(),
    });
    const line =
      "Coworking spaces ran out of time before I could check it all. Want me to keep going?";
    await weSaid(
      line,
      "proactive:result:00000000-0000-4000-8000-000000000001",
      {
        source: "failure",
        action: "keep_going",
        label: "coworking spaces",
        line,
        errandId: errand.id,
      }
    );
    const yes = await theySaid("yes please");
    const got = await read("yes please", yes);
    expect(got?.reply).toEqual({ kind: "run", pick: 1 });
    if (!got) throw new Error("no offer");
    expect(
      await run(got.offer, "yes please", yes, `turn-again-${String(count)}`)
    ).toBe("started");
    const [row] = await database
      .select()
      .from(errands)
      .where(eq(errands.id, errand.id));
    expect(row?.handle).toBe(errand.handle);
    expect(row?.endedAt).toBeNull();
    expect(row?.sourceId).not.toBe("00000000-0000-4000-8000-000000000001");
    const [task] = await database
      .select()
      .from(backgroundTasks)
      .where(eq(backgroundTasks.id, row?.sourceId ?? ""));
    expect(task?.kind).toBe("research");
    expect(task?.assignment).toContain("The last try stopped short");
    expect(out.said).toEqual([
      `Picking #${String(errand.handle)} back up: coworking spaces, from where it got to.`,
    ]);
  });

  it("hands a yes to what only a model can do to the turn, with the tool and its values, once", async () => {
    const turnKey = `turn-model-${String(count)}`;
    const id = await reserveOutboundMessage(database, {
      conversationId,
      channel: "simulator",
      idempotencyKey: `${turnKey}:reply:main`,
      turnKey,
      body: "Done. Want me to remind you at 9am to call the bank?",
    });
    if (id === undefined) throw new Error("not reserved");
    await finishOutboundMessage(database, id, "sent");
    await keepOffer(database, {
      conversationId,
      userId,
      market: "dev",
      channel: "simulator",
      source: "turn",
      action: "tool",
      tool: "schedules-create",
      slots: { at: "2026-11-10T09:00:00+05:30", say: "call the bank" },
      label: "remind me to call the bank",
      line: "Want me to remind you at 9am to call the bank?",
      turnKey,
      now: Date.now(),
    });
    const yes = await theySaid("yes");
    const got = await read("yes", yes);
    expect(got?.reply).toEqual({ kind: "run", pick: 1 });
    if (!got) throw new Error("no offer");
    expect(
      await run(got.offer, "yes", yes, `turn-after-${String(count)}`)
    ).toBe("not_started");
    expect((await readOffer(database, got.offer.id))?.state).toBe("taken");
    const note = offerNote(got.offer, "run");
    expect(note).toContain("call schedules-create");
    expect(note).toContain("call the bank");
    expect(note).toContain("Never say you can't do this");
  });
});
