/**
 * OWN186 through the job's real delivery, on real SQL: the composer's words and a pick line asked
 * for on its own go only where each figure is in the form its finding writes, or where the decision
 * layer reads a sentence clearly as stating only what the findings state. "A 2-month warranty" never
 * goes on a kept "2-year"; a true rephrase goes on a clear yes; a reading that is late twice is a
 * no, and the findings go as they stood; a pick line that fails by form is not put ahead of them.
 * The composer, the pick, the screen and the decision layer are scripted. Made-up products.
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
import { seedRegistry } from "@tests/helpers/prompts";
import { plantedWords } from "@tests/helpers/kept-words";
import { asWrittenChance } from "@tests/helpers/careful-reader";
import controlPlane from "@config/control-plane";
import type { DecideRequest } from "@core/ports/llm";
import { workerKinds } from "@core/orchestration/kinds";
import * as Database from "@db";
import { backgroundTasks } from "@db/schema/tasks";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { moveTask } from "@db/services/tasks";

const out = vi.hoisted(() => ({
  results: new Array<string>(),
  composed: "",
  pick: "",
  /** The chance of yes the decision layer gives a composed sentence's figures. */
  figures: 0.05,
  /** Whether each figure question fails, as a late call does. */
  figuresFail: false,
  /** The figure questions' calls, each one call. */
  figureCalls: 0,
  /** The words each figure call was handed, as the lanes' stand-ins read them. */
  figureWords: new Array<string>(),
  /** Each composed reading's count, by its outcome. */
  composedRead: new Array<string>(),
}));

/** A figure question of the research reading: a working of one token, or the claim whole. */
const figureQuestion = /^(?:claim_stated|working_holds)_\d+$/u;

vi.mock("@agent/lib/orchestration/control", () => ({
  tickSoon: () => undefined,
  retireWorkers: async () => undefined,
}));
vi.mock("@agent/lib/messaging/proactive", () => ({
  deliverWorkResult: async (input: { text: string }) => {
    out.results.push(input.text);
    return { outcome: "sent" };
  },
}));
vi.mock("@agent/lib/documents/results", () => ({
  prepareResultFile: async () => undefined,
  resultFileLine: () => undefined,
  pageOnWords: async () => undefined,
  pageRidesOnFile: async () => false,
  resultFileCarrier: async () => undefined,
  picturesToGo: async () => false,
  stillToGo: async () => [],
  previewOfJob: async () => ({ listed: [], main: undefined }),
  sendResultFiles: async () => undefined,
}));
vi.mock("@agent/lib/messaging/intro", () => ({
  askSpeakUpAfterJob: async () => undefined,
}));
// The screen stood in for: nothing composed here is held.
vi.mock("@agent/lib/messaging/screen", async (original) => ({
  ...(await original<object>()),
  ...(await import("@tests/helpers/background-screen")).backgroundScreen({
    held: () => false,
  }),
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    // The real registry on its deployed seeds: the questions are worded as production words them.
    get prompts() {
      return seedRegistry;
    },
    source: { effective: async () => ({ plane: controlPlane }) },
    meter: { flush: async () => undefined },
    telemetry: {
      metric: (
        name: string,
        value: number,
        labels: { readonly outcome?: string }
      ) => {
        if (name === "answer.composed_read") {
          out.composedRead.push(`${labels.outcome ?? ""}:${String(value)}`);
        }
      },
    },
    stackFor: () => ({
      blob: { get: async () => undefined },
      llm: {
        // The pick line is asked for in one line's room; the composer in an answer's.
        complete: async (request: { maxOutputTokens?: number }) => ({
          text: request.maxOutputTokens === 120 ? out.pick : out.composed,
          finishReason: "stop",
          toolCalls: [],
          usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
        }),
        decide: async (request: DecideRequest) => {
          const figures = request.questions.filter(({ id }) =>
            figureQuestion.test(id)
          );
          if (figures.length > 0) {
            out.figureCalls += 1;
            out.figureWords.push(
              request.input
                .flatMap((message) =>
                  message.content.flatMap((part) =>
                    part.type === "text" ? [part.text] : []
                  )
                )
                .join("\n")
            );
            if (out.figuresFail) throw new Error("Late.");
          }
          return {
            answers: request.questions.map(({ id }) => {
              // The findings past the words are extra detail (MW4).
              if (id === "cut_part_was_asked_for") {
                return { id, value: false, probability: 0.1 };
              }
              if (figureQuestion.test(id)) {
                return {
                  id,
                  value: out.figures >= 0.5,
                  probability: out.figures,
                };
              }
              // Nothing called unavailable, nothing promised, nothing picked apart.
              return { id, value: false, probability: 0.04 };
            }),
            usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
            answeredBy: "typesafe",
          };
        },
      },
    }),
  },
}));

const client = new PGlite();
const database = drizzle(client);
const { deliverIfFinished } = await import("@agent/lib/orchestration/fan-in");

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
afterAll(async () => {
  await client.close();
});
beforeEach(() => {
  out.results.length = 0;
  out.composed = "";
  out.pick = "";
  out.figures = 0.05;
  out.figuresFail = false;
  out.figureCalls = 0;
  out.figureWords.length = 0;
  out.composedRead.length = 0;
});

/** A research job that finished with these claims kept, and what they read. */
async function finished(
  name: string,
  request: string,
  kept: readonly string[],
  /** Their own words, kept on the row, where the job's request is the planner's (CBF4). */
  theirWords?: string
) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: `by-form-${name}`,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `by-form-${name}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-by-form-${name}`,
    userId: identity.userId,
    market: "dev",
  });
  const id = randomUUID();
  const spec = workerKinds.research;
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId,
    userId: identity.userId,
    market: "dev",
    channel: "simulator",
    subjectHash: "h",
    originTurnKey: `turn-by-form-${name}`,
    kind: "research",
    label: "Kettle check",
    request,
    assignment: request,
    asked:
      theirWords === undefined
        ? undefined
        : plantedWords([{ framed: "person", words: theirWords }]),
    grantedTools: [...spec.tools],
    readOnly: spec.readOnly,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(Date.now() + spec.deadlineMs),
    budgetMicros: spec.budgetMicros,
    traceId: randomUUID().replaceAll("-", ""),
  });
  const now = Date.now();
  await moveTask(database, { taskId: id, to: "running", now });
  await moveTask(database, { taskId: id, to: "judging", now });
  await moveTask(database, {
    taskId: id,
    to: "done",
    now,
    verdict: "pass",
    judged: {
      kept: kept.map((text) => ({ text, evidence: ["e1"] })),
      hedged: [],
      marked: false,
      incomplete: false,
      couldNotCheck: [],
      honest: false,
    },
  });
  await deliverIfFinished(id);
  return out.results.at(-1) ?? "";
}

const kettle = [
  "The Brava kettle has a 2-year limited warranty.",
  "The Brava kettle boils a litre in 4 minutes.",
];

describe("the composer's words, held by form (OWN186)", () => {
  it("gives the findings as they stood where a figure's form changed and the reading says no", async () => {
    out.composed =
      "The Brava kettle comes with a 2-month warranty. It boils a litre in 4 minutes.";
    out.figures = 0.05;
    const said = await finished(
      "warranty-no",
      "What warranty does the Brava kettle have, and how fast does it boil?",
      kettle
    );
    expect(said).not.toContain("2-month");
    expect(said).toContain("The Brava kettle has a 2-year limited warranty.");
    expect(out.figureCalls).toBe(1);
    // Counted by outcome, never its words (the cold check's CF47-4). Both sentences are read in
    // the one call: "It boils" of "The Brava kettle boils" has other words ahead of its figure
    // (figr5).
    expect(out.composedRead).toEqual(["no:2"]);
  }, 30_000);

  it("reads no opening line where no pick is owed (the cold check's F3)", async () => {
    // The words hold a figure nothing stood states, so they cannot go; their opening, which fails
    // by form, would be said only ahead of the findings as a pick, and none was asked for.
    out.composed =
      "The Brava kettle comes with a 2-month warranty.\nIt boils a litre in 9 minutes.";
    const said = await finished(
      "opening-unread",
      "What warranty does the Brava kettle have, and how fast does it boil?",
      kettle
    );
    expect(said).toContain("The Brava kettle has a 2-year limited warranty.");
    expect(out.figureCalls).toBe(0);
  }, 30_000);

  it("says a true rephrase on the decision layer's clear yes", async () => {
    out.composed =
      "Its warranty runs 2 years, limited. It boils a litre in 4 minutes.";
    out.figures = 0.95;
    const said = await finished(
      "rephrase-yes",
      "What warranty does the Brava kettle have, and how fast does it boil?",
      kettle
    );
    expect(said).toContain("Its warranty runs 2 years, limited.");
    expect(said).toContain("It boils a litre in 4 minutes.");
    expect(out.figureCalls).toBe(1);
    // Both sentences read in the one call, the second for its words ahead (figr5).
    expect(out.composedRead).toEqual(["yes:2"]);
  }, 30_000);

  it("gives the findings as they stood where the reading is late twice (fail closed)", async () => {
    out.composed =
      "Its warranty runs 2 years, limited. It boils a litre in 4 minutes.";
    out.figures = 0.95;
    out.figuresFail = true;
    const said = await finished(
      "rephrase-late",
      "What warranty does the Brava kettle have, and how fast does it boil?",
      kettle
    );
    expect(said).not.toContain("Its warranty runs");
    expect(said).toContain("The Brava kettle has a 2-year limited warranty.");
    // Asked once more with a fresh deadline before it is a no.
    expect(out.figureCalls).toBe(2);
  }, 30_000);

  it("puts no pick line that fails by form ahead of the answer", async () => {
    const plans = [
      "Plan A costs A$35 total for the group.",
      "Plan B costs A$20 total for the group.",
    ];
    out.composed = "Plan B costs A$20 total for the group.";
    out.pick = "My pick: Plan B at A$20 per person.";
    out.figures = 0.05;
    const said = await finished(
      "pick-no",
      "Which group plan should we go with? Recommend one.",
      plans
    );
    expect(said).not.toContain("My pick");
    expect(said).not.toContain("per person");
    expect(out.figureCalls).toBe(1);
    // The same pick read clearly as stated goes ahead of it.
    out.figureCalls = 0;
    out.pick = "My pick: Plan B, at A$20 total.";
    out.figures = 0.95;
    const picked = await finished(
      "pick-yes",
      "Which group plan should we go with? Recommend one.",
      plans
    );
    expect(picked).toMatch(/^My pick: Plan B, at A\$20 total\.\n/u);
  }, 30_000);
});

describe("every sentence the composed words send to be read is asked, never let go by its tokens (the cold check's F1 and CF47-1)", () => {
  const delivery = [
    "Delivery is A$20; free over A$100.",
    "The Brava kettle boils a litre in 4 minutes.",
  ];
  const ask = "What does delivery cost for the Brava kettle?";

  it("gives the findings where swapped prices are read as a no, with the question asked", async () => {
    out.composed = "Delivery is A$100, free over A$20.";
    const said = await finished("swap-prices", ask, delivery);
    expect(said).not.toContain("Delivery is A$100");
    expect(said).toContain("Delivery is A$20; free over A$100.");
    expect(out.figureCalls).toBe(1);
  }, 30_000);

  it("gives the findings where 'over' turned to 'under' is read as a no", async () => {
    out.composed = "Delivery is A$20, free under A$100.";
    const said = await finished("swap-under", ask, delivery);
    expect(said).not.toContain("free under");
    expect(said).toContain("Delivery is A$20; free over A$100.");
    expect(out.figureCalls).toBe(1);
  }, 30_000);

  it("says a true rephrase of the same delivery on a clear yes", async () => {
    out.composed = "Delivery is A$20, free over A$100.";
    out.figures = 0.95;
    const said = await finished("swap-true", ask, delivery);
    expect(said).toContain("Delivery is A$20, free over A$100.");
  }, 30_000);

  it("gives the findings where 'Over 40 stores' is read late twice, asked once more first", async () => {
    out.composed = "Over 40 stores carry the Brava kettle.";
    out.figures = 0.95;
    out.figuresFail = true;
    const said = await finished(
      "stores-late",
      "Where can I buy the Brava kettle?",
      ["The Brava kettle is sold in 40 stores nationwide."]
    );
    expect(said).not.toContain("Over 40 stores");
    expect(said).toContain("The Brava kettle is sold in 40 stores nationwide.");
    expect(out.figureCalls).toBe(2);
  }, 30_000);

  it("gives the findings where 'at least 2 years' is read as a no", async () => {
    out.composed = "It has at least 2 years of warranty.";
    const said = await finished("at-least-no", "What warranty does it have?", [
      "Warranty: 2 years",
    ]);
    expect(said).not.toContain("at least");
    expect(said).toContain("Warranty: 2 years");
    expect(out.figureCalls).toBe(1);
  }, 30_000);
});

describe("their own words are a figure's value, never its form (the cold check's CF47-3)", () => {
  it("reads a warranty only they named before saying it of the kettle, and gives the findings on a no", async () => {
    out.composed =
      "The Brava kettle has a 3-year warranty. It boils a litre in 4 minutes.";
    const said = await finished(
      "their-warranty",
      "I want a kettle with a 3-year warranty",
      [
        "The Brava kettle has a 1-year warranty.",
        "The Brava kettle boils a litre in 4 minutes.",
      ],
      "I want a kettle with a 3-year warranty"
    );
    expect(said).not.toContain("3-year");
    expect(said).toContain("The Brava kettle has a 1-year warranty.");
    expect(out.figureCalls).toBe(1);
  }, 30_000);
});

describe("a figure only the planner's label gives is never a source (CBF4, the cold check's F2)", () => {
  it("gives the findings where the words count the plans by the planner's step, not their words", async () => {
    out.composed =
      "All 5 group plans are listed here. Plan A costs A$35 total for the group.";
    out.figures = 0.95;
    const said = await finished(
      "planner-label",
      "Step 2 of 3: list the 5 group plans",
      [
        "Plan A costs A$35 total for the group.",
        "Plan B costs A$20 total for the group.",
      ],
      "Which group plans are there?"
    );
    expect(said).not.toContain("All 5 group plans");
    expect(said).toContain("Plan B costs A$20 total for the group.");
  }, 30_000);
});

describe("the lanes' careful reader reads a figure's unit as the real reading hands it on (the cold check's lanes F1)", () => {
  /** The words of the one figure call a composed sentence over one finding is read in. */
  async function handedOn(name: string, composed: string, finding: string) {
    out.composed = composed;
    await finished(name, "Tell me about it.", [finding]);
    expect(out.figureCalls).toBe(1);
    return out.figureWords[0] ?? "";
  }

  it.each([
    ["unit-years", "It has a 2-month warranty.", "Warranty: 2-year limited"],
    ["unit-weeks", "Delivery takes 12 weeks.", "Delivery: 12 business days"],
    [
      "unit-pa",
      "The loan charges 1.5% p.a. in interest.",
      "Interest: 1.5% a month",
    ],
    ["unit-each", "Plan B is A$20 per person.", "Plan B: A$20 total"],
  ])(
    "answers no where the unit after the figure changed (%s)",
    async (name, composed, finding) => {
      const words = await handedOn(name, composed, finding);
      expect(asWrittenChance("working_holds_1", words)).toBe(0.05);
    },
    30_000
  );

  it("answers yes to a true rephrase of the same figure and unit", async () => {
    const words = await handedOn(
      "unit-true",
      "Its warranty runs 2 years, limited.",
      "Warranty: 2-year limited"
    );
    expect(asWrittenChance("working_holds_1", words)).toBe(0.95);
  }, 30_000);
});
