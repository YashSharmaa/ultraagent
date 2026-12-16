/**
 * A finished job never says something is unavailable after it was delivered (OJ-2), on real SQL
 * through the job's real delivery. In the replay of 2026-11-21 (S04) the composer, which reads only
 * the kept claims, wrote "Subscription totals and spreadsheet aren't available." after the turn had
 * sent both, and the one gap said was our own figures check's line. Here each composed sentence is
 * read by a typed question, a clear "that isn't available" goes, and the figures check's lines are
 * never a gap a person reads; a real gap still is. The composer and the decision layer are
 * scripted. Made-up figures, another script, another order.
 */
import { seedPrompts } from "@tests/helpers/prompts";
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
import controlPlane from "@config/control-plane";
import {
  heldFigureLine,
  heldNumberLine,
  heldTableLine,
} from "@core/compute/figures";
import type { DecideRequest } from "@core/ports/llm";
import { workerKinds } from "@core/orchestration/kinds";
import { sentencesOf, unavailableQuestions } from "@core/orchestration/fan-in";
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
  /** The sentences, by their place from 0, the decision layer reads as "unavailable". */
  unavailable: new Array<number>(),
  /** Whether the decision layer reads a composed sentence's figures as stated (figr5). */
  figuresStated: false,
  decideFails: false,
}));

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
vi.mock("@agent/lib/messaging/intro", () => ({
  askSpeakUpAfterJob: async () => undefined,
}));
// The screen stood in for, as composed-by-form.test.ts stands it in: nothing composed here is
// held, so a sentence read for its figures (figr5) reaches its reading.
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
    stackFor: () => ({
      blob: { get: async () => undefined },
      llm: {
        complete: async () => ({
          text: out.composed,
          finishReason: "stop",
          toolCalls: [],
          usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
        }),
        decide: async (request: DecideRequest) => {
          // Whether the words leave out what they asked (MW4): the findings past them are extra.
          if (
            request.questions.some(({ id }) => id === "cut_part_was_asked_for")
          ) {
            return {
              answers: [{ id: "cut_part_was_asked_for", probability: 0.1 }],
            };
          }
          if (out.decideFails) throw new Error("Late.");
          // A composed sentence's figures (`claim_stated_<n>`, figr5): read as stated only where
          // the case says so; no by default, as before.
          if (
            request.questions.some(({ id }) => /^claim_stated_\d+$/u.test(id))
          ) {
            return {
              answers: request.questions.map(({ id }) => ({
                id,
                value: out.figuresStated,
                probability: out.figuresStated ? 0.95 : 0.05,
              })),
              usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
              answeredBy: "typesafe",
            };
          }
          return {
            answers: request.questions.map(({ id }, at) => ({
              id,
              value: out.unavailable.includes(at),
              probability: out.unavailable.includes(at) ? 0.94 : 0.04,
            })),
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
  out.unavailable = [];
  out.figuresStated = false;
  out.decideFails = false;
});

/** A research job that finished with these claims kept and these gaps, and what they read. */
async function finished(
  name: string,
  request: string,
  kept: readonly string[],
  couldNotCheck: readonly string[]
) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: `composed-${name}`,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `composed-${name}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-composed-${name}`,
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
    originTurnKey: `turn-composed-${name}`,
    kind: "research",
    label: "Card statement check",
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
    },
  });
  await deliverIfFinished(id);
  return out.results.at(-1) ?? "";
}

describe("a finished job's words (OJ-2)", () => {
  it("drop a sentence calling something asked for unavailable, and never the figures check's line", async () => {
    out.composed =
      "Two charges of €49 on 3 October look like a duplicate.\nThe cleaned spreadsheet and the monthly totals aren't available.";
    out.unavailable = [1];
    const said = await finished(
      "english",
      "Find duplicate charges on my card and send back a cleaned spreadsheet with monthly totals.",
      [
        "Two charges of €49 on 3 October look like a duplicate.",
        "Software subscriptions came to €212 in October.",
      ],
      [heldNumberLine, "Whether the second €49 charge was refunded"]
    );
    expect(said).toContain("€49");
    expect(said).not.toContain("aren't available");
    expect(said).not.toContain(heldNumberLine);
    expect(said).toContain("Whether the second €49 charge was refunded");
  }, 30_000);

  it("say in plain words that a figure was left out, where only the figures check held it (OG6)", async () => {
    out.composed =
      "Your rent and utilities are listed by month.\nThe yearly total isn't available.";
    out.unavailable = [1];
    const said = await finished(
      "held-only",
      "Add up what I paid Calloway Lettings this year and list it by month.",
      ["Rent went out on the first of every month."],
      [heldNumberLine]
    );
    expect(said).not.toContain("isn't available");
    expect(said).not.toContain(heldNumberLine);
    expect(said).toContain("left out");
  }, 30_000);

  it("say it beside another gap, and for a table that does not add up, in another order (OG6)", async () => {
    out.composed = "अक्टूबर के चार्ज महीने के हिसाब से दिए हैं।";
    out.unavailable = [];
    const said = await finished(
      "held-table",
      "मेरे स्टेटमेंट का कुल जोड़ बताओ",
      ["अक्टूबर के चार्ज महीने के हिसाब से दिए हैं।"],
      ["Whether the October refund posted", heldTableLine, heldFigureLine]
    );
    expect(said).not.toContain(heldTableLine);
    expect(said).not.toContain(heldFigureLine);
    expect(said).toContain("Whether the October refund posted");
    expect(said).toContain("don't add up");
  }, 30_000);

  it("drop it in Hindi in Devanagari too, where it comes first", async () => {
    out.composed = "मासिक कुल उपलब्ध नहीं है। अक्टूबर में सॉफ़्टवेयर पर ₹4,800 खर्च हुए।";
    out.unavailable = [0];
    const said = await finished(
      "hindi",
      "मेरे कार्ड स्टेटमेंट में दोहराए गए चार्ज ढूँढो और मासिक कुल बताओ",
      [
        "अक्टूबर में सॉफ़्टवेयर पर ₹4,800 खर्च हुए।",
        "3 अक्टूबर को ₹999 का चार्ज दो बार लगा।",
      ],
      []
    );
    expect(said).toContain("₹4,800");
    expect(said).not.toContain("उपलब्ध नहीं");
  }, 30_000);

  it("stay as written when the reading does not come", async () => {
    out.composed =
      "Two charges of €49 on 3 October look like a duplicate. The monthly totals aren't available.";
    out.decideFails = true;
    const said = await finished(
      "late",
      "Find duplicate charges and the monthly totals.",
      [
        "Two charges of €49 on 3 October look like a duplicate.",
        "Software subscriptions came to €212 in October.",
      ],
      []
    );
    expect(said).toContain("aren't available");
  }, 30_000);
});

describe("what the reading leaves as it was (OX7)", () => {
  it("keeps a paragraph a paragraph once a sentence goes, and never splits at an abbreviation", async () => {
    out.composed =
      "Wise charges 0.6% for U.S. dollar transfers, about $6 on $1,000. It lands in two days.\n\nThe fee table isn't available.";
    out.unavailable = [2];
    // "It lands in two days." of "A transfer lands in two days.": other words ahead of its figure,
    // so it is read (figr5) and said on the reading's clear yes.
    out.figuresStated = true;
    const said = await finished(
      "paragraph",
      "Compare the fee for sending $1,000 from the U.S. with Wise, and give me the fee table.",
      [
        "Wise charges 0.6% for U.S. dollar transfers, about $6 on $1,000.",
        "A transfer lands in two days.",
      ],
      []
    );
    // One paragraph stays one line, and "U.S." did not cut a sentence in two.
    expect(said).toContain(
      "Wise charges 0.6% for U.S. dollar transfers, about $6 on $1,000. It lands in two days."
    );
    expect(said).not.toContain("isn't available");
  }, 30_000);

  it("asks about a part we could not give, never about a finding that says no", () => {
    const [question] = unavailableQuestions(seedPrompts, [
      "Neither fare allows free cancellation.",
    ]);
    expect(
      question?.kind === "predicate" ? question.whenFalse?.text : undefined
    ).toContain("even one that says no");
    expect(sentencesOf("Pay by Apr. 30. Dr. Iyer signs it.")).toEqual([
      "Pay by Apr. 30.",
      "Dr. Iyer signs it.",
    ]);
  });
});
