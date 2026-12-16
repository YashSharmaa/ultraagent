/**
 * The words beside a research page (RV-1, RV-10), on real SQL through the job's real hand-back:
 * a sources line from the kept claims' own pages when they asked for sources (acceptance test 4),
 * and the first thing it could not check (acceptance test 5), never only "isn't established by these
 * findings" without saying what it could not open. Beside a page that may be
 * two bubbles, inside the founders' two of 30 words. Made-up people and pages.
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
import * as Database from "@db";
import { workerKinds } from "@core/orchestration/kinds";
import { backgroundTasks } from "@db/schema/tasks";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { moveTask, readTask, saveEvidence } from "@db/services/tasks";

const out = vi.hoisted(() => {
  const order: string[] = [];
  const results: { text: string; bubbles?: readonly string[] }[] = [];
  return { order, results, composed: "" };
});

// The screen stood in for, as answers-table's: a composed sentence read on the decision layer is
// screened first, and nothing here is held (OWN186).
vi.mock("@agent/lib/messaging/screen", async (original) => ({
  ...(await original<object>()),
  ...(await import("@tests/helpers/background-screen")).backgroundScreen({
    held: () => false,
  }),
}));
vi.mock("@agent/lib/orchestration/control", () => ({
  tickSoon: () => undefined,
  retireWorkers: async () => undefined,
}));
vi.mock("@agent/lib/messaging/proactive", () => ({
  deliverWorkResult: async (input: {
    text: string;
    bubbles?: readonly string[];
  }) => {
    out.results.push({ text: input.text, bubbles: input.bubbles });
    return { outcome: "sent" };
  },
}));
// The job's page went ahead of the words, as research's does (PR9).
vi.mock("@agent/lib/documents/results", () => ({
  prepareResultFile: async () => ({ row: { kind: "page" } }),
  resultFileLine: () => undefined,
  // No file carries the words here (OF1).
  pageOnWords: async () => undefined,
  pageRidesOnFile: async () => false,
  resultFileCarrier: async () => undefined,
  // No picture is left to go, and nothing was listed to preview (CBK12).
  picturesToGo: async () => false,
  stillToGo: async () => [],
  previewOfJob: async () => ({ listed: [], main: undefined }),
  sendResultFiles: async () => undefined,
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
      meter: { flush: async () => undefined },
      stackFor: () => ({
        blob: { get: async () => undefined },
        llm: {
          // As the port ends a call that finished: a cut one's words never go (SXS4-7).
          complete: async () => ({ text: out.composed, finishReason: "stop" }),
          // Whether the words leave out what they asked (MW4): here the findings past the answer
          // are extra detail, as the decision layer reads them. And whether a composed sentence's
          // figures are what the findings state (OWN186): each here is a true rephrase of them.
          decide: async (request: {
            readonly questions: readonly { readonly id: string }[];
          }) => ({
            answers: [
              { id: "cut_part_was_asked_for", probability: 0.1 },
              ...request.questions.flatMap(({ id }) =>
                /^(?:claim_stated|working_holds)_\d+$/u.test(id)
                  ? [{ id, value: true, probability: 0.95 }]
                  : []
              ),
            ],
            answeredBy: "typesafe",
          }),
        },
      }),
    },
  };
});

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
});

type Item = Parameters<typeof saveEvidence>[1]["items"][number];

const pages: Item[] = [
  ["e1", "https://wise.com/in/business/pricing"],
  ["e2", "https://www.payoneer.com/fees/"],
  ["e3", "https://www.hdfcbank.com/sme/current-account"],
].map(([id = "", url = ""]) => ({
  id,
  kind: "page" as const,
  source: "web_fetch",
  url,
  text: `${id} page`,
}));

async function researchJob(
  name: string,
  input: {
    readonly request: string;
    readonly kept: readonly { text: string; evidence: string[] }[];
    readonly couldNotCheck?: readonly string[];
  }
) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: `person-${name}`,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `person-${name}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${name}`,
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
    originTurnKey: `turn-${name}`,
    kind: "research",
    label: "business bank accounts",
    request: input.request,
    assignment: input.request,
    grantedTools: [...spec.tools],
    readOnly: spec.readOnly,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(Date.now() + spec.deadlineMs),
    budgetMicros: spec.budgetMicros,
    traceId: randomUUID().replaceAll("-", ""),
  });
  await saveEvidence(database, { taskId: id, items: pages });
  const now = Date.now();
  await moveTask(database, { taskId: id, to: "running", now });
  await moveTask(database, { taskId: id, to: "judging", now });
  await moveTask(database, {
    taskId: id,
    to: "done",
    now,
    verdict: "pass",
    judged: {
      kept: [...input.kept],
      hedged: [],
      marked: false,
      incomplete: false,
      couldNotCheck: [...(input.couldNotCheck ?? [])],
      honest: false,
    },
  });
  const row = await readTask(database, id);
  if (!row) throw new Error("no task");
  await deliverIfFinished(row.rootId);
  return out.results.at(-1);
}

const banks = [
  { text: "Wise Business charges 0.43% FX on USD to INR.", evidence: ["e1"] },
  {
    text: "Payoneer charges up to 2% to withdraw to an Indian bank.",
    evidence: ["e2"],
  },
  { text: "HDFC's current account costs ₹1,500 a month.", evidence: ["e3"] },
];

describe("the words beside a research page (RV-1, RV-10)", () => {
  it("carries a sources line from the claims' own pages when they asked for sources, in a second bubble", async () => {
    // An answer near its 30 words, as the composer is told to write beside a page.
    out.composed =
      "My pick: Wise Business, for its 0.43% FX on USD to INR. Payoneer charges up to 2% to withdraw to an Indian bank, and HDFC's current account costs ₹1,500 a month.";
    const sent = await researchJob("sources", {
      request:
        "Compare the best business bank accounts for a small software company in India that bills US clients. Give me a table with sources and your one pick.",
      kept: banks,
    });
    // Inside the founders' shape, and the link is in what they read, not left on the row.
    expect(sent?.bubbles).toHaveLength(2);
    expect(sent?.bubbles?.[0]).toBe(
      "My pick: Wise Business, for its 0.43% FX on USD to INR."
    );
    expect(sent?.bubbles?.[1]).toMatch(
      /\nSources: https:\/\/wise\.com\/in\/business\/pricing https:\/\/www\.payoneer\.com\/fees\/ https:\/\/www\.hdfcbank\.com\/sme\/current-account$/u
    );
  });

  it("stays one bubble, with no link, when they did not ask for sources and nothing was left unchecked", async () => {
    out.composed = "Wise Business has the lowest FX, at 0.43%.";
    const sent = await researchJob("plain", {
      request: "Which business account has the lowest FX for USD to INR?",
      kept: banks,
    });
    expect(sent?.bubbles).toEqual([
      "Wise Business has the lowest FX, at 0.43%.",
    ]);
  });

  it("says the first thing it could not check, beside the page too", async () => {
    out.composed = "An IRS EIN is free.";
    const sent = await researchJob("gap", {
      request: "What's the cheapest way to set up a US LLC?",
      kept: [banks[0] ?? { text: "", evidence: [] }].map(() => ({
        text: "An IRS EIN is free.",
        evidence: ["e1"],
      })),
      couldNotCheck: ["the New Mexico filing fee", "Wyoming's annual report"],
    });
    expect(sent?.bubbles?.length).toBeLessThanOrEqual(2);
    expect(sent?.bubbles?.join("\n")).toBe(
      // Row AZ10 (under ANA1): the worker's first gap, said as what it couldn't find out.
      "An IRS EIN is free.\nI couldn't find out: the New Mexico filing fee."
    );
  });
});
