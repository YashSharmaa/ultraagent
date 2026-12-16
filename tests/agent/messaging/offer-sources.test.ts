/**
 * A yes to every kind of offer we make runs its tool, and never lands tools-off (F88, decision KA4;
 * MEMORY-33, CC1). One table over every offer source and every action in code, on real SQL: the
 * offer is kept as its sender keeps it, a bare "yes" comes in, and the reading, the route and the
 * run are the ones a turn takes. A source or an action added to `@core/errands/model` without a row
 * here fails to compile, and an action no row exercises fails the run. Offers made in words alone,
 * with no row, and short answers to a pick (F06) are the second table. Made-up people and stores.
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
import type * as Restart from "@agent/lib/errands/restart";
import { backgroundTasks } from "@db/schema/tasks";
import { createJobErrandIn, markErrandEnded } from "@db/services/errands";
import {
  ensureConversation,
  finishOutboundMessage,
  provisionChannelIdentity,
  reserveOutboundMessage,
  storeInboundMessage,
} from "@db/services/messaging";
import { keepOffer, readOffer } from "@db/services/offers";
import {
  actionsRunInCode,
  offerActions,
  offerSources,
} from "@core/errands/model";
import type { OfferAction, OfferDraft, OfferSource } from "@core/errands/model";
import { isBareYes, writtenInReply } from "@core/turn/offer";
import { answerLift } from "@core/turn/short-answer";
import { answersOurQuestion } from "@core/turn/short-answer";
import { turnRouteOf } from "@core/turn/triage";
import type { DecideRequest } from "@core/ports/llm";
import controlPlane from "@config/control-plane";
import { applyTreeSchema } from "../../helpers/living-world";
import { buildTurnNote, offerNote } from "@tests/helpers/turn-notes";

interface Seen {
  readonly said: string[];
  readonly chains: string[];
  readonly restarts: string[];
  /** What each restart was asked to leave out (SCP3). */
  readonly leftOut: (readonly string[] | undefined)[];
}
const out = vi.hoisted((): Seen => ({
  said: [],
  chains: [],
  restarts: [],
  leftOut: [],
}));

vi.mock("@compose/production", async () => {
  const { default: file } = await import("@config/control-plane");
  const { ownEntry } = await import("@core/control-plane/decide");
  const dev = file.markets.dev;
  if (!dev) throw new Error("no dev market");
  // iMessage on beside the simulator, so a link's yes makes its code (IMO5).
  const plane = {
    ...file,
    markets: {
      ...file.markets,
      dev: {
        ...dev,
        channels: { ...dev.channels, imessage: { enabled: true, rcs: false } },
      },
    },
  };
  return {
    productionComposition: {
      source: { effective: async () => ({ plane }) },
      // The day the meter holds a person to: the market's, for these people (PRG212, PRG214).
      spendFor: (market: string) => ownEntry(plane.markets, market)?.spend,
      stackFor: () => ({}),
      // The iMessage line a link's code is sent to; nothing is ever sent through it here.
      openDoor: async (channel: string) =>
        channel === "imessage"
          ? { reachLink: async () => "sms:+15550100171" }
          : undefined,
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
  tickSoon: () => undefined,
}));
vi.mock("@agent/lib/orchestration/status", () => ({
  silenceLaterFor: () => undefined,
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  newTraceId: () => "trace-offer-sources",
  traceMetric: () => undefined,
}));
// A chain's conductor and a job's restart are their own suites' (8A, ER8): here, only that the yes
// reached them with the offer it took.
vi.mock("@agent/lib/errands/chain-events", () => ({
  answerChainOffer: async (input: { offer: { id: string } }) => {
    out.chains.push(input.offer.id);
    return "started";
  },
}));
vi.mock("@agent/lib/errands/restart", async (importOriginal) => ({
  ...(await importOriginal<typeof Restart>()),
  restartErrand: async (input: {
    errandId: string;
    how: string;
    leaveOut?: readonly string[];
  }) => {
    out.restarts.push(`${input.how}:${input.errandId}`);
    out.leftOut.push(input.leaveOut);
    return { outcome: "started" };
  },
}));

const client = new PGlite();
const database = drizzle(client);
const { replyToOffer, runOffer } = await import("@agent/lib/messaging/offers");

/**
 * Everything allowed, and a decision layer a bare yes never needs.
 * SAFETY: `replyToOffer` and `runOffer` read `authorize`, `available` and `llm.decide` alone.
 */
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The three members these read.
const stack = {
  authorize: async () => ({ outcome: "allow" as const, reasons: [] }),
  available: async () => true,
  llm: {
    decide: async (_request: DecideRequest) => {
      throw new Error("a bare yes is read in code");
    },
  },
} as never;
const ctl = { market: "dev", signal: new AbortController().signal };

const picks = [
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
];
const flightPicks = [
  {
    number: 1,
    title: "IndiGo 6E 203",
    site: "flights.example",
    link: "https://flights.example/6e-203",
    price: "₹5,499",
    facts: "07:10 to 09:05, non-stop",
  },
];

/**
 * Every source, with each action its senders keep today (`keepOffer` and `draftOfCard` callers):
 * a card's picks; a model's own `offer_next` and a chain's [Start]; a watch's fare; help we thought
 * of (an EQ follow-up's draft, a trip's update, a chain, the one offer of iMessage on Telegram); a
 * job's ending; an automation's card (the routines and the money desk's runs); and the forward and
 * voice sources, whose senders keep action cards today, read the same way the day one keeps an
 * offer.
 */
const sourceActions: Readonly<Record<OfferSource, readonly OfferAction[]>> = {
  card: ["checkout", "flight"],
  turn: ["tool", "chain"],
  watch: ["flight"],
  help: ["tool", "chain", "link"],
  failure: ["restart", "keep_going"],
  forward: ["tool"],
  voice: ["tool"],
  automation: ["checkout", "flight"],
};

const rows = offerSources.flatMap((source) =>
  sourceActions[source].map((action) => ({ source, action }))
);

let conversationId = "";
let userId = "";
let count = 0;

beforeAll(async () => {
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
  out.chains.length = 0;
  out.restarts.length = 0;
  out.leftOut.length = 0;
  count += 1;
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: `person-sources-${String(count)}`,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `person-sources-${String(count)}@channel.invalid`,
  });
  userId = identity.userId;
  conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-sources-${String(count)}`,
    userId,
    market: "dev",
  });
});

/** An errand that stopped short, for what a job's ending offers to pick up again. */
async function stoppedErrand() {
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
  return errand.id;
}

async function draftFor(
  source: OfferSource,
  action: OfferAction
): Promise<OfferDraft> {
  const line = "Want me to go ahead?";
  switch (action) {
    case "checkout":
      return { source, action, label: "baby cot", line, picks, pick: 1 };
    case "flight":
      return {
        source,
        action,
        label: "Pune to Delhi",
        line,
        picks: flightPicks,
        pick: 1,
      };
    case "tool":
      return {
        source,
        action,
        tool: "schedules-create",
        slots: { at: "2026-11-15T09:00:00+05:30", say: "call the bank" },
        label: "remind me to call the bank",
        line,
      };
    case "chain":
      return {
        source,
        action,
        label: "plan the offsite",
        line,
        slots: { chain: "00000000-0000-4000-8000-0000000000c1", place: 0 },
      };
    case "link":
      return {
        source,
        action,
        label: "iMessage",
        line,
        slots: { channel: "imessage" },
      };
    default:
      // A job's ending: "restart" and "keep_going".
      return {
        source,
        action,
        label: "coworking spaces",
        line,
        errandId: await stoppedErrand(),
      };
  }
}

async function offerThenYes(draft: OfferDraft, words = "yes") {
  const key = `proactive:result:${String(count)}`;
  const id = await reserveOutboundMessage(database, {
    conversationId,
    channel: "simulator",
    idempotencyKey: key,
    body: draft.line,
  });
  if (id === undefined) throw new Error("not reserved");
  await finishOutboundMessage(database, id, "sent");
  await keepOffer(database, {
    ...draft,
    conversationId,
    userId,
    market: "dev",
    channel: "simulator",
    messageKey: key,
    now: Date.now(),
  });
  const stored = await storeInboundMessage(database, {
    conversationId,
    channel: "simulator",
    providerEventId: `simulator:yes-${String(count)}`,
    providerMessageId: `message-yes-${String(count)}`,
    body: words,
  });
  return stored.id;
}

/** The route the turn takes on it, as `inbound.ts` composes it, with triage at its worst: chat. */
function routeOf(lift: ReturnType<typeof answerLift>) {
  return turnRouteOf({
    triaged: "chat",
    lookedUp: false,
    held: false,
    offerWork: lift.offerWork,
    needsTools: {
      depth: false,
      keepsSomething: false,
      yesToUs: lift.toTools,
      resumes: false,
      demo: false,
      billFile: false,
    },
  });
}

describe("a bare yes to every offer source runs its tool (F88, KA4)", () => {
  it("covers every action in code", () => {
    expect(new Set(rows.map(({ action }) => action))).toEqual(
      new Set(offerActions)
    );
  });

  it.each(rows)(
    "a yes to a $source offer that does $action is read in code, goes tools-on and runs it",
    async ({ source, action }) => {
      const draft = await draftFor(source, action);
      const inbound = await offerThenYes(draft);
      const read = await replyToOffer({
        prompts: () => Promise.resolve(seedPrompts),
        conversationId,
        beforeId: inbound,
        words: "yes",
        stack,
        ctl,
        channel: "simulator",
      });
      if (!read) throw new Error(`no offer read for ${source} ${action}`);
      expect(read.offer.source).toBe(source);
      expect(read.reply.kind).toBe("run");
      const lift = answerLift({
        offerReply: read.reply.kind,
        answersUs: true,
        bareYes: isBareYes("yes"),
      });
      expect(routeOf(lift)).toBe("work");
      const turnKey = `turn-sources-${String(count)}`;
      const ran = await runOffer({
        offer: read.offer,
        pick: read.reply.kind === "run" ? read.reply.pick : 1,
        words: "yes",
        conversationId,
        conversation: {
          channel: "simulator",
          conversationId: `thread-sources-${String(count)}`,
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
      expect((await readOffer(database, read.offer.id))?.state).toBe("taken");
      // A code action starts; a tool action is the model's, with tools on and told what to call.
      expect(ran).toBe(
        actionsRunInCode.has(action) ? "started" : "not_started"
      );
      const [task] = await database
        .select()
        .from(backgroundTasks)
        .where(eq(backgroundTasks.conversationId, conversationId));
      const note = offerNote(read.offer, "run") ?? "";
      expect({
        toolNamed:
          note.includes(`call ${draft.tool ?? "nothing"}`) &&
          note.includes("Never say you can't do this"),
        chains: out.chains,
        restarts: out.restarts,
        browserJob:
          task?.kind === "browser" &&
          task.assignment.includes("step before payment"),
        // A link's code, in fixed words, for them to send from iMessage themselves (IMO5).
        linkCode: out.said.some((text) => /PAIR \d{3} \d{3}/u.test(text)),
      }).toEqual({
        toolNamed: action === "tool",
        chains: action === "chain" ? [read.offer.id] : [],
        restarts:
          action === "restart" || action === "keep_going"
            ? [`${action}:${draft.errandId ?? ""}`]
            : [],
        browserJob: action === "checkout" || action === "flight",
        linkCode: action === "link",
      });
    },
    20_000
  );

  it("a yes to a bill's draft offer (OM-3) is read in code, goes tools-on, and has the model write it", async () => {
    const draft: OfferDraft = {
      source: "help",
      action: "tool",
      tool: writtenInReply,
      label: "note to Larkspur Signworks",
      line: "Want me to draft a note to Larkspur Signworks asking them to correct it?",
      slots: {
        draft: "a note asking them to correct the bill",
        party: "Larkspur Signworks",
      },
    };
    const inbound = await offerThenYes(draft);
    const read = await replyToOffer({
      prompts: () => Promise.resolve(seedPrompts),
      conversationId,
      beforeId: inbound,
      words: "yes",
      stack,
      ctl,
      channel: "simulator",
    });
    if (!read) throw new Error("no offer read for the bill's draft");
    expect(read.reply.kind).toBe("run");
    expect(
      routeOf(
        answerLift({
          offerReply: read.reply.kind,
          answersUs: true,
          bareYes: isBareYes("yes"),
        })
      )
    ).toBe("work");
    const note = offerNote(read.offer, "run");
    expect(note).toContain("Write it now");
    expect(note).toContain("Never say you can't do this");
    expect(note).not.toContain(`call ${writtenInReply}`);
  });

  it("a yes to a held document's offer (SCP3) starts it again, leaving out the site it was bound to", async () => {
    const errandId = await stoppedErrand();
    const draft: OfferDraft = {
      source: "failure",
      action: "restart",
      label: "coworking spaces",
      line: "Want me to make it again without rates-steer.example?",
      errandId,
      slots: { errand: 1, leaveOut: "rates-steer.example" },
    };
    const inbound = await offerThenYes(draft);
    const read = await replyToOffer({
      prompts: () => Promise.resolve(seedPrompts),
      conversationId,
      beforeId: inbound,
      words: "yes",
      stack,
      ctl,
      channel: "simulator",
    });
    if (!read) throw new Error("no offer read for the held document");
    expect(read.reply.kind).toBe("run");
    const ran = await runOffer({
      offer: read.offer,
      pick: 1,
      words: "yes",
      conversationId,
      conversation: {
        channel: "simulator",
        conversationId: `thread-sources-${String(count)}`,
      },
      userId,
      market: "dev",
      subject: "abcdefabcdefabcd",
      turnKey: `turn-sources-${String(count)}`,
      inboundId: inbound,
      triage: "offer",
      stages: {},
      stack,
      ctl,
    });
    expect(ran).toBe("started");
    expect(out.restarts).toEqual([`restart:${errandId}`]);
    expect(out.leftOut).toEqual([["rates-steer.example"]]);
  });

  it("a Hinglish bare yes to a held document's offer for two sites starts it again leaving both out (SCP3's cold check)", async () => {
    const errandId = await stoppedErrand();
    const draft: OfferDraft = {
      source: "failure",
      action: "restart",
      label: "remittance rates",
      line: "Want me to make it again without paisa-fast.example and rate-guru.example?",
      errandId,
      slots: {
        errand: 1,
        leaveOut: "paisa-fast.example,rate-guru.example",
      },
    };
    const inbound = await offerThenYes(draft, "haan ji");
    const read = await replyToOffer({
      prompts: () => Promise.resolve(seedPrompts),
      conversationId,
      beforeId: inbound,
      words: "haan ji",
      stack,
      ctl,
      channel: "simulator",
    });
    if (!read) throw new Error("no offer read for the held document");
    expect(read.reply.kind).toBe("run");
    const ran = await runOffer({
      offer: read.offer,
      pick: 1,
      words: "haan ji",
      conversationId,
      conversation: {
        channel: "simulator",
        conversationId: `thread-sources-${String(count)}`,
      },
      userId,
      market: "dev",
      subject: "abcdefabcdefabcd",
      turnKey: `turn-sources-${String(count)}`,
      inboundId: inbound,
      triage: "offer",
      stages: {},
      stack,
      ctl,
    });
    expect(ran).toBe("started");
    expect(out.leftOut).toEqual([["paisa-fast.example", "rate-guru.example"]]);
  });
});

/**
 * The question of whom a count of who went quiet includes (QCN50, QCN51): a help offer of
 * `start_task` bound to the job, whose three choices are its picks. A tap says its button's words;
 * on a chat with no buttons a number or a choice's own words say the same. Each is read in code,
 * with no model, goes tools-on as work, and has the model start the job through `start_task`, which
 * reads the choice again from their words and keeps it on the job as data.
 */
describe("a choice to the question of whom to count runs start_task (QCN51)", () => {
  const [first = "", , third = ""] = controlPlane.copy.tasks.quietWhomChoices;
  it.each([
    ["a tap on the first", first, 1],
    ["a tap on the third", third, 3],
    ["a typed number", "2", 2],
    ["a choice's own words", "everything", 3],
    ["a yes, the first choice", "yes", 1],
  ] as const)("%s", async (_label, words, pick) => {
    const draft: OfferDraft = {
      source: "help",
      action: "tool",
      tool: "start_task",
      label: "who you've gone quiet with",
      line: controlPlane.copy.tasks.quietWhom,
      slots: {
        scope: "quiet",
        kind: "connector",
        label: "who you've gone quiet with",
        assignment: "Who they have gone quiet with, from their own mail.",
      },
    };
    const inbound = await offerThenYes(draft, words);
    const read = await replyToOffer({
      prompts: () => Promise.resolve(seedPrompts),
      conversationId,
      beforeId: inbound,
      words,
      stack,
      ctl,
      channel: "simulator",
    });
    if (!read)
      throw new Error("no offer read for the question of whom to count");
    expect(read.reply).toEqual({ kind: "run", pick });
    expect(
      routeOf(
        answerLift({
          offerReply: read.reply.kind,
          answersUs: true,
          bareYes: isBareYes(words),
        })
      )
    ).toBe("work");
    const note = offerNote(read.offer, "run") ?? "";
    expect(note).toContain("call start_task");
    expect(note).toContain("Never say you can't do this");
  });
});

describe("a yes or a short answer with no row behind it is never tools-off", () => {
  it.each([
    [
      "an offer in a model's own words",
      "i can draft it for you if you like.",
      "yes",
    ],
    ["a question of ours", "Want me to book it?", "yup 👍"],
    // A job's hand-back may end on one offer of the next step in its composer's words (SXS2-4).
    [
      "the one offer a job's hand-back ends on",
      "Leaving inside the first year costs ₹54,000, and it renews by itself unless you give 60 days' notice.\nWant me to write Northwind a note asking to leave early?",
      "yes",
    ],
    // google-connect's second wording, with nothing connected (FCV2): the draft, then the offer.
    // A yes to it calls google-connect, which the turn holds once it goes tools-on.
    [
      "the offer to link a calendar",
      `Here's a message for Neha: "Hi Neha, are you free for a call tomorrow evening?"\n${controlPlane.copy.calendarLink.offer}`,
      "yes",
    ],
    // A tap whose session could not be read (W8, SX20): their yes after it goes to the model.
    [
      "the line after a tap that could not be taken",
      controlPlane.copy.tasks.tapNotTaken,
      "yes",
    ],
    // One code could not tie to a question (SX14): their yes after it goes to the model too.
    [
      "the line after a tap code could not place",
      controlPlane.copy.tasks.tapUnplaced,
      "yes",
    ],
  ])("a bare yes to %s goes tools-on", (_label, ours, theirs) => {
    const lift = answerLift({
      answersUs: true,
      bareYes: isBareYes(theirs),
      ourQuestion: answersOurQuestion({
        lastOutbound: { body: ours },
        rows: [{ body: theirs, attachments: [] }],
      }),
    });
    expect(routeOf(lift)).toBe("tools");
  });

  it.each([
    ["the 7:10 or the 9:05 train to pune tomorrow?", "the 9"],
    ["which pharmacy, apollo or the one near home?", "apollo"],
  ])("a short answer to %j goes tools-on (F06)", (ours, theirs) => {
    const lift = answerLift({
      answersUs: true,
      bareYes: isBareYes(theirs),
      ourQuestion: answersOurQuestion({
        lastOutbound: { body: ours },
        rows: [{ body: theirs, attachments: [] }],
      }),
    });
    expect(routeOf(lift)).toBe("tools");
  });

  it("leaves chat as chat when nothing of ours was answered", () => {
    expect(
      routeOf(answerLift({ answersUs: false, bareYes: isBareYes("yes") }))
    ).toBe("chat");
  });
});

describe("a yes to our offer to try again (PX19)", () => {
  // The founder's 4 December chat: "Yes" to "I looked into it but came back with nothing useful.
  // Want me to try again?" after a message had gone was answered "The request to Dhruv was already
  // sent.", about another turn's ask. A yes to the failure line is a retry of that turn's own ask.
  const ours = controlPlane.copy.failure.empty_after_work;

  it("goes tools-on, told it is that turn's ask, run again, with nothing it already did done twice", () => {
    const question = answersOurQuestion({
      lastOutbound: { body: ours, idempotencyKey: "turn-px41:failure" },
      rows: [{ body: "Yes", attachments: [] }],
    });
    expect(question).toBeDefined();
    const lift = answerLift({
      answersUs: true,
      bareYes: isBareYes("Yes"),
      ourQuestion: question,
    });
    expect(routeOf(lift)).toBe("tools");
    const told = buildTurnNote({
      now: Date.parse("2026-12-04T04:11:00Z"),
      route: "tools",
      disclosedThisTurn: false,
      unansweredEarlier: false,
      answersQuestion: question?.text ?? "",
      retryAsked: true,
    }).notes.join("\n");
    expect(told).toContain(
      "what they asked in their message just before that line"
    );
    expect(told).toContain("Never do twice what that turn already sent");
    expect(told).not.toContain(
      "This short message answers what you just asked"
    );
  });

  it("leaves a yes to any other question of ours read as its answer", () => {
    const told = buildTurnNote({
      now: Date.parse("2026-12-04T04:11:00Z"),
      route: "tools",
      disclosedThisTurn: false,
      unansweredEarlier: false,
      answersQuestion: "Want me to book it?",
    }).notes.join("\n");
    expect(told).toContain("This short message answers what you just asked");
    expect(told).not.toContain("what they asked in their message just before");
  });
});
