/**
 * Before a deep dive, one message with the plan and one or two questions with choices, and Start and
 * Change (decision SXSY2-10). The acceptance run's research ask (06, 2026-11-26) says the team's size
 * and the apps, so only what matters most is asked; an ask that says everything starts at once, and
 * so does one in a group, one right after a plan, or one whose reading fails. The ask is the run's
 * own words; everything else is made up.
 */
import { seedPrompts } from "@tests/helpers/prompts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import type { DecideRequest } from "@core/ports/llm";
import type { OfferDraft } from "@core/errands/model";
import type { ButtonRows } from "@core/ports/channel";
import { planOfBound } from "@core/research/grid/plan";
import type { ResearchGrid } from "@core/research/grid/plan";
import type { TurnAttributes } from "@agent/lib/messaging/attributes";

// No database: a read that cannot connect fails at once (decision IC2).
vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

interface Seen {
  readonly said: { readonly body: string; readonly buttons?: ButtonRows }[];
  readonly offers: OfferDraft[];
  readonly asked: DecideRequest[];
  /** Each question's chance of yes, by its id. */
  answers: Readonly<Record<string, number>>;
  lately: boolean;
  fails: boolean;
  /** The plan offer a start answers, as the offers table would give it back (CNX6). */
  answered:
    | {
        readonly id: string;
        readonly label: string;
        readonly slots: OfferDraft["slots"];
      }
    | undefined;
}
const seen = vi.hoisted((): Seen => ({
  said: [],
  offers: [],
  asked: [],
  answers: {},
  lately: false,
  fails: false,
  answered: undefined,
}));

vi.mock("@compose/production", () => ({
  productionComposition: {
    stackFor: () => ({
      llm: {
        decide: (request: DecideRequest) => {
          seen.asked.push(request);
          if (seen.fails) return Promise.reject(new Error("down"));
          return Promise.resolve({
            answers: request.questions.map(({ id }) => ({
              id,
              value: (seen.answers[id] ?? 0) >= 0.5,
              probability: seen.answers[id] ?? 0.05,
            })),
            usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
          });
        },
      },
    }),
  },
}));
vi.mock("@db/services/offers", () => ({
  planPutLately: async () => seen.lately,
  planOfferAnswered: async () => seen.answered,
}));
vi.mock("@agent/lib/errands/offers", () => ({
  keepOfferFor: async (input: { readonly draft: OfferDraft }) => {
    seen.offers.push(input.draft);
    return { id: "0a1b2c3d-0000-4000-8000-000000000000" };
  },
}));
vi.mock("@agent/lib/messaging/delivery", () => ({
  sendOwed: async (input: {
    readonly body: string;
    readonly buttons?: ButtonRows;
  }) => {
    seen.said.push({ body: input.body, buttons: input.buttons });
    return "landed";
  },
}));

const { boundPlanOf, scopeFirst } = await import("@agent/lib/research/scope");

/** Scenario 06's message, as the tester sent it. */
const ask =
  "I need a proper deep dive, not a quick answer: compare Granola, Otter and Fireflies as the meeting notetaker for a 10-person startup. Cover current pricing per seat, what each does with our recordings and transcripts (retention, and whether they train on our data), and integrations with Google Calendar, Slack and HubSpot. Give me sources and a clear recommendation. Take the time you need and tell me when you're done.";

const grid: ResearchGrid = {
  options: ["Granola", "Otter", "Fireflies"],
  items: [
    { name: "Pricing per seat", columns: [] },
    {
      name: "Recordings and transcripts",
      columns: ["Retention", "Trains on our data"],
    },
    { name: "Integrations", columns: ["Google Calendar", "Slack", "HubSpot"] },
  ],
};

/** A name of quote marks, which JSON writes twice as long. */
const quoted = (at: number) => `${'"'.repeat(58)}${String(at)}`;

const turn = (inGroup = false): TurnAttributes => ({
  channel: "telegram",
  conversationId: "conversation-1",
  conversation: { channel: "telegram", conversationId: "chat-1" },
  market: "in",
  route: "work",
  turnKey: "turn-1",
  inboundId: 1n,
  subjectHash: "feedfacefeedface",
  inGroup,
});

const scope = (inGroup = false, planned: typeof grid = grid) =>
  scopeFirst({
    turn: turn(inGroup),
    plane: controlPlane,
    prompts: seedPrompts,
    grid: planned,
    request: ask,
    start: {
      label: "Notetaker deep dive",
      firstLine:
        "Comparing Granola, Otter and Fireflies on price, data and apps.",
      assignment:
        "Compare Granola, Otter and Fireflies for a 10-person startup.",
    },
  });

beforeEach(() => {
  seen.said.length = 0;
  seen.offers.length = 0;
  seen.asked.length = 0;
  seen.answers = {};
  seen.lately = false;
  seen.fails = false;
  seen.answered = undefined;
});

describe("the plan put to them before a deep dive (SXSY2-10)", () => {
  it("says the things it checks are its own, what the choice usually turns on, where they named none (DDD1)", async () => {
    seen.answers = { asks_priority: 0.9 };
    await scope(false, {
      options: ["Product Hunt", "Hacker News"],
      items: [
        { name: "Audience fit", columns: [] },
        { name: "Launch rules", columns: [] },
      ],
      derived: true,
    });
    const [said] = seen.said;
    expect(said?.body.split("\n")[0]).toBe(
      "Here's my plan: Product Hunt and Hacker News, each checked for Audience fit and Launch rules, since that's what this choice usually turns on."
    );
    expect(said?.buttons?.[0]?.map(({ label }) => label)).toEqual([
      "Audience fit",
      "Launch rules",
    ]);
  });

  it("starts the plan they were shown without saying again that its items were ours: the scope message said it (DDD1, CNX6)", async () => {
    seen.answers = { asks_priority: 0.9 };
    await scope(false, {
      options: ["Product Hunt", "Hacker News"],
      items: [
        { name: "Audience fit", columns: [] },
        { name: "Launch rules", columns: [] },
      ],
      derived: true,
    });
    const [offer] = seen.offers;
    expect(offer?.slots?.plan).toBeDefined();
    // The offer binds the plan as shown, flag and all; the job their Start begins drops the flag,
    // so its lead never says a second time what the plan's own message said.
    expect(planOfBound(offer?.slots?.plan)?.derived).toBe(true);
    seen.answered = {
      id: "0a1b2c3d-0000-4000-8000-000000000000",
      label: "Notetaker deep dive",
      slots: offer?.slots ?? {},
    };
    const bound = await boundPlanOf(turn(), { label: "Notetaker deep dive" });
    expect(bound?.grid).toEqual({
      options: ["Product Hunt", "Hacker News"],
      items: [
        { name: "Audience fit", columns: [] },
        { name: "Launch rules", columns: [] },
      ],
    });
  });

  it("says the plan and asks what matters most, with each item a button, and Start and Change", async () => {
    seen.answers = { asks_priority: 0.9 };
    const answer = await scope();
    expect(answer?.asked).toBe(true);
    expect(answer?.started).toBe(false);
    expect(seen.said).toHaveLength(1);
    const [said] = seen.said;
    expect(said?.body).toBe(
      [
        "Here's my plan: Granola, Otter and Fireflies, each checked for Pricing per seat, Recordings and transcripts and Integrations.",
        "What matters most to you?",
        "Answer here, or say start and I'll go with sensible defaults.",
      ].join("\n")
    );
    expect(
      said?.buttons?.[0]?.map(({ label, value }) => [label, value])
    ).toEqual([
      ["Pricing per seat", "o:1"],
      ["Recordings and transcripts", "o:2"],
      ["Integrations", "o:3"],
    ]);
    expect(
      said?.buttons?.[1]?.map(({ label, value }) => [label, value])
    ).toEqual([
      ["Start", "f:0a1b2c3d:y"],
      ["Change", "f:0a1b2c3d:n"],
    ]);
    // A Start or an answer starts that very job through start_task, as a yes to any offer does.
    expect(seen.offers).toEqual([
      expect.objectContaining({
        source: "help",
        action: "tool",
        tool: "start_task",
        line: said?.body,
        slots: {
          scope: "plan",
          kind: "research",
          label: "Notetaker deep dive",
          first_line:
            "Comparing Granola, Otter and Fireflies on price, data and apps.",
          assignment:
            "Compare Granola, Otter and Fireflies for a 10-person startup.",
          // The plan they are shown, which their Start starts as it is (SXSY2-15).
          plan: JSON.stringify(grid),
        },
      }),
    ]);
    expect(planOfBound(seen.offers[0]?.slots?.plan)).toEqual(grid);
    expect(answer?.note).toContain("Nothing has started yet");
    // Their words were read for what they leave out, on the decision layer, never a word list.
    expect(seen.asked[0]?.questions.map(({ id }) => id)).toEqual([
      "asks_team_size",
      "asks_tools",
      "asks_priority",
    ]);
  });

  it("asks two at most, the first with its choices as buttons", async () => {
    seen.answers = { asks_team_size: 0.9, asks_tools: 0.8, asks_priority: 0.9 };
    await scope();
    const [said] = seen.said;
    expect(said?.body.split("\n")[1]).toBe(
      "How many people will use it? Which apps does it need to work with?"
    );
    expect(said?.buttons?.[0]?.map(({ label }) => label)).toEqual([
      "Just me",
      "2 to 10",
      "11 to 50",
      "More than 50",
    ]);
  });

  it("asks nothing where their words already say it, and the job starts at once", async () => {
    expect(await scope()).toBe(undefined);
    expect(seen.said).toEqual([]);
    expect(seen.offers).toEqual([]);
  });

  it("shows no plan it could not bind to the offer, so a Start could never start another (SXSY2-15)", async () => {
    seen.answers = { asks_priority: 0.9 };
    const wide: ResearchGrid = {
      options: [1, 2, 3, 4, 5, 6].map(quoted),
      items: [1, 2, 3, 4].map((at) => ({
        name: quoted(at),
        columns: [1, 2, 3, 4].map(quoted),
      })),
    };
    expect(
      await scopeFirst({
        turn: turn(),
        plane: controlPlane,
        prompts: seedPrompts,
        grid: wide,
        request: ask,
        start: { label: "Notetaker deep dive", assignment: "Compare them." },
      })
    ).toBe(undefined);
    expect(seen.said).toEqual([]);
    expect(seen.offers).toEqual([]);
    expect(seen.asked).toEqual([]);
  });

  it("asks nothing in a group, right after a plan was put to them, or where the reading fails", async () => {
    seen.answers = { asks_priority: 0.9 };
    expect(await scope(true)).toBe(undefined);
    seen.lately = true;
    expect(await scope()).toBe(undefined);
    expect(seen.asked).toEqual([]);
    seen.lately = false;
    seen.fails = true;
    expect(await scope()).toBe(undefined);
    expect(seen.said).toEqual([]);
  });
});
