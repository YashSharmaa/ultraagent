/**
 * A job's hand-back may end on one specific offer of the next step (SXS2-4), on real SQL through
 * the job's real delivery. Every hand-back's composer was once told "no offer of more help", where a
 * specific next step serves the person better (an offer to draft the note the person needs). Where
 * a question of the job's or a card's offer of code's goes after the message, the composer is not
 * told it may, so one message never ends on two asks. The composer and the decision layer are scripted. Made-up businesses.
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
import { seedPrompts, seedRegistry } from "@tests/helpers/prompts";
import controlPlane from "@config/control-plane";
import type { CompleteRequest, DecideRequest } from "@core/ports/llm";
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
  overflows: new Array<string | undefined>(),
  composed: "",
  systems: new Array<string>(),
}));

vi.mock("@agent/lib/orchestration/control", () => ({
  tickSoon: () => undefined,
  retireWorkers: async () => undefined,
}));
vi.mock("@agent/lib/messaging/proactive", () => ({
  deliverWorkResult: async (input: { text: string; overflow?: string }) => {
    out.results.push(input.text);
    out.overflows.push(input.overflow);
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
// The screen stood in for, as answers-table's: a composed sentence read on the decision layer is
// screened first, and nothing here is held (OWN186).
vi.mock("@agent/lib/messaging/screen", async (original) => ({
  ...(await original<object>()),
  ...(await import("@tests/helpers/background-screen")).backgroundScreen({
    held: () => false,
  }),
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    get prompts() {
      return seedRegistry;
    },
    source: { effective: async () => ({ plane: controlPlane }) },
    meter: { flush: async () => undefined },
    stackFor: () => ({
      blob: { get: async () => undefined },
      llm: {
        complete: async (request: CompleteRequest) => {
          out.systems.push(
            request.messages
              .filter((message) => message.role === "system")
              .flatMap((message) => message.content.map((part) => part.text))
              .join(" ")
          );
          return {
            text: out.composed,
            finishReason: "stop",
            toolCalls: [],
            usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
          };
        },
        // Every reading a clear no: nothing composed reads as unavailable, nothing left out was
        // asked for. And a composed sentence's figures read clearly as what the findings state
        // (OWN186): each here is a true rephrase of them ("₹54,000 inside the first year").
        decide: async (request: DecideRequest) => ({
          answers: request.questions.map(({ id }) =>
            /^(?:claim_stated|working_holds)_\d+$/u.test(id)
              ? { id, value: true, probability: 0.95 }
              : { id, value: false, probability: 0.04 }
          ),
          answeredBy: "typesafe",
        }),
      },
    }),
  },
}));

const client = new PGlite();
const database = drizzle(client);
const { deliverIfFinished } = await import("@agent/lib/orchestration/fan-in");
const offerWords = seedPrompts.text("system/fan-in-compose.may-offer").text;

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
  out.overflows.length = 0;
  out.systems.length = 0;
});

/**
 * A research job that finished with these claims kept, the question it ended on if any, and what
 * it could not find out.
 */
async function finished(
  name: string,
  request: string,
  kept: readonly string[],
  question?: string,
  couldNotCheck: readonly string[] = []
) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: `offer-${name}`,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `offer-${name}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-offer-${name}`,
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
    originTurnKey: `turn-offer-${name}`,
    kind: "research",
    label: "Contract terms",
    request,
    assignment: request,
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
      couldNotCheck: [...couldNotCheck],
      honest: false,
      question,
    },
  });
  await deliverIfFinished(id);
  return out.results.at(-1) ?? "";
}

describe("a hand-back's one offer (SXS2-4)", () => {
  it("may end on one specific offer where nothing of code's follows it, and keeps it", async () => {
    out.composed =
      "Exit costs ₹54,000 inside the first year, and it renews by itself unless you give 60 days' notice.\nWant me to write Northwind a note asking to leave early?";
    const said = await finished(
      "plain",
      "How do I get out of the Northwind agreement and what would it cost, and does it renew by itself?",
      [
        "Leaving inside the first 12 months costs three months' retainer, ₹54,000.",
        "It renews for 12 months unless either side gives 60 days' written notice.",
      ]
    );
    expect(out.systems.at(-1)).toContain(offerWords);
    expect(said).toContain(
      "Want me to write Northwind a note asking to leave early?"
    );
  }, 30_000);

  // The step's cold check, in its own words: the composer's offer, then a line of code's that
  // follows the words, and "Want the rest?" after both, so a bare yes took the rest, not the draft.
  const offer = "Want me to write Northwind a note asking to leave early?";
  const exit = [
    "Leaving inside the first 12 months costs three months' retainer, ₹54,000.",
    "It renews for 12 months unless either side gives 60 days' written notice.",
  ];
  const asked =
    "How do I get out of the Northwind agreement and what would it cost, and does it renew by itself?";

  it("says its offer last, after code's own lines, as the one thing it asks (SXS3-3)", async () => {
    out.composed = [
      "Exit costs ₹54,000 inside the first year, which is three months' retainer, and nothing after that beyond the months you have already been billed for. It renews for another 12 months by itself unless either side gives 60 days' written notice before the end.",
      offer,
    ].join("\n");
    const said = await finished("last", asked, exit, undefined, [
      "the address the notice goes to",
    ]);
    expect(out.systems.at(-1)).toContain(offerWords);
    expect(said).toContain("the address the notice goes to");
    expect(said.split("\n").at(-1)).toBe(offer);
    expect(said).not.toContain(controlPlane.copy.overflowHint);
    expect(said.split(offer)).toHaveLength(2);
  }, 30_000);

  it("leaves its offer to the rest where the words run over and nothing holds them, so one ask ends the message (SXS3-3)", async () => {
    out.composed = [
      "Exit costs ₹54,000 inside the first year, three months' retainer, and the agreement renews for another 12 months by itself unless either side gives 60 days' written notice before the end. So the cheapest way out is to send notice now and leave at the term's end, which costs nothing extra beyond the months already owed.",
      offer,
    ].join("\n");
    const said = await finished("over", asked, exit, undefined, [
      "the address the notice goes to",
    ]);
    expect(said.split("\n").at(-1)).toBe(controlPlane.copy.overflowHint);
    expect(said).not.toContain(offer);
    // The rest, which "Want the rest?" gives, ends on the offer.
    expect(out.overflows.at(-1)?.endsWith(offer)).toBe(true);
  }, 30_000);

  it("is not told it may where the job ends on a question of its own", async () => {
    out.composed =
      "Exit costs ₹54,000 inside the first year, and it renews by itself unless you give 60 days' notice.";
    const said = await finished(
      "question",
      "How do I get out of the Northwind agreement and what would it cost?",
      [
        "Leaving inside the first 12 months costs three months' retainer, ₹54,000.",
        "It renews for 12 months unless either side gives 60 days' written notice.",
      ],
      "Which of the two Northwind agreements do you mean, the site or the app?"
    );
    expect(out.systems.at(-1)).not.toContain(offerWords);
    expect(said).toContain("Which of the two Northwind agreements");
  }, 30_000);
});
