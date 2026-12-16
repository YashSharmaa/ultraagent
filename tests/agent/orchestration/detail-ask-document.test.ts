/**
 * An ask that needs detail gets a proper document (decisions OWN43 to OWN52), on real SQL through
 * the worker's real hand-back, the real outcome, the real fan-in and the real result file: the
 * judge, the content screen, the decision layer, the document's maker and the store stood in for
 * at their ports. The case's shape is the cofounder's test of 2026-11-30: he had told us about his
 * product and asked for one strategy for outreach and a waitlist's closed beta, several questions
 * at once, and got three thin parts each labelled "(my suggestion)", one with a slot nobody filled,
 * one a stray clause, a list of the worker's own research gaps and no document. Made-up product,
 * places, forum and figures, on example domains; no logic here or in the code reads these words.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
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
import * as Database from "@db";
import { decideOutcome } from "@core/judge/verdict";
import { framedFromModel } from "@core/control-plane/registry/framed";
import type { ClaimJudgment } from "@core/judge/verdict";
import { parseBrief } from "@core/orchestration/brief";
import type { StoredBrief } from "@core/orchestration/brief";
import { workerKinds } from "@core/orchestration/kinds";
import type {
  EvidenceItem,
  WorkerClaim,
  WorkerReport,
} from "@core/orchestration/report";
import type { DocumentBlock, DocumentSpec } from "@core/ports/document";
import { madeFiles } from "@db/schema/files";
import { backgroundTasks } from "@db/schema/tasks";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { writeMemoryDocument } from "@db/services/memory-documents";
import { moveTask, saveEvidence, saveTaskReport } from "@db/services/tasks";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { framedFromPerson } from "@core/control-plane/registry/framed";
import { storedOf } from "@core/control-plane/registry/pieces";
import { aboutChance, asWrittenChance } from "@tests/helpers/careful-reader";

interface Heard {
  readonly results: string[];
  /** What the judge supports; anything else is silent. */
  supports: ReadonlySet<string>;
  /** The decision layer's readings, a chance of yes by question id; one left out is unread. */
  readings: Record<string, number>;
  /** Each document made, by the blocks its maker was handed. */
  readonly made: (readonly DocumentBlock[])[];
}
const out = vi.hoisted((): Heard => ({
  results: [],
  supports: new Set(),
  readings: {},
  made: [],
}));

vi.mock("@agent/lib/orchestration/control", () => ({
  tickSoon: () => undefined,
  retireWorkers: async () => undefined,
}));
vi.mock("@agent/lib/messaging/proactive", () => ({
  deliverWorkResult: async (input: { readonly text: string }) => {
    out.results.push(input.text);
    return { outcome: "sent" };
  },
}));
vi.mock("@agent/lib/orchestration/judge", () => ({
  judgeResult: async (input: { readonly claims: readonly WorkerClaim[] }) => {
    const judgments = input.claims.map((claim): ClaimJudgment => ({
      claim,
      state: out.supports.has(claim.text) ? "supported" : "silent",
    }));
    return decideOutcome({
      prompts: seedPrompts,
      // Each with its claim's words as the judge reads them off the report: a model's (PRG244).
      judgments: judgments.map((judged) =>
        Object.assign({ said: framedFromModel(judged.claim.text) }, judged)
      ),
      coverage: "complete",
      mayRetry: false,
    });
  },
}));
// The result file is made for real; only what goes after the words is stood in for, since the
// channel's sends are not what this holds.
vi.mock("@agent/lib/documents/results", async (original) => ({
  ...(await original<object>()),
  pageOnWords: async () => undefined,
  pageRidesOnFile: async () => false,
  resultFileCarrier: async () => undefined,
  picturesToGo: async () => false,
  stillToGo: async () => [],
  previewOfJob: async () => ({ listed: [], main: undefined }),
  sendResultFiles: async () => undefined,
}));
// Their files go nowhere of theirs, and no team kit is theirs.
vi.mock("@agent/lib/documents/stores", () => ({
  destinationOf: async () => undefined,
}));
vi.mock("@agent/lib/teams/kits", () => ({
  brandLookFor: async () => undefined,
}));

/** A block's words, as a parser reads them back off the made file. */
function wordsOf(block: DocumentBlock): readonly string[] {
  switch (block.type) {
    case "heading":
    case "paragraph":
    case "note":
      return [block.text];
    case "bullets":
      return block.items;
    case "table":
      return [...block.columns, ...block.rows.flat().map(String)];
    default:
      return [];
  }
}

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
      telemetry: {
        metric: () => undefined,
        span: () => undefined,
        newTraceId: () => "0".repeat(32),
      },
      ledger: { require: async () => undefined, record: async () => undefined },
      stackFor: () => ({
        blob: {
          get: async () => undefined,
          put: async () => undefined,
          delete: async () => undefined,
        },
        // The made file as its maker is handed it, and read back as its blocks' words.
        document: {
          render: async (request: { readonly spec: DocumentSpec }) => {
            out.made.push("blocks" in request.spec ? request.spec.blocks : []);
            return {
              format: request.spec.format,
              name: "answer.pdf",
              mediaType: "application/pdf",
              bytes: new TextEncoder().encode(JSON.stringify(out.made.at(-1))),
            };
          },
          readBack: async () => ({
            text: (out.made.at(-1) ?? []).flatMap(wordsOf).join("\n"),
          }),
        },
        // The content screen at the port, clean, so each reading is asked.
        contentScreen: {
          screen: async () => ({
            status: "clean",
            windows: [],
            canonicalWindows: [],
            ms: 1,
            model: undefined,
            unreadBecause: [],
          }),
        },
        llm: {
          // No composer answers here: the full shape is code's own (OWN5).
          complete: () => Promise.reject(new Error("no composer here")),
          // A test's own readings, else a careful reader's for the lead's and the figures'
          // questions (sb-fix-3).
          decide: async (request: {
            readonly questions: readonly { readonly id: string }[];
            readonly input: readonly {
              readonly content: readonly { readonly text: string }[];
            }[];
          }) => ({
            answers: request.questions.flatMap(({ id }) => {
              const words = request.input
                .flatMap((message) => message.content.map(({ text }) => text))
                .join("\n");
              // A figure the reader could not class ("4,200 members") is read where its page
              // writes it (JDG14), as a careful reader reads one: as its words write it.
              const chance =
                out.readings[id] ??
                aboutChance(id, words) ??
                asWrittenChance(id, words);
              return chance === undefined ? [] : [{ id, probability: chance }];
            }),
            // The chain's first arm, as the gate's port names it (ARM1).
            answeredBy: "typesafe",
          }),
        },
      }),
    },
  };
});

const client = new PGlite();
const database = drizzle(client);
const { concludeWorker } = await import("@agent/lib/orchestration/outcome");

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
}, 120_000);
afterAll(async () => {
  await client.close();
});
beforeEach(() => {
  out.results.length = 0;
  out.made.length = 0;
  out.supports = new Set();
  out.readings = {};
});

/** Their own product, as they keep it with us: what a strategy for it is built on (OWN47). */
const keptAboutThem = [
  "is building Pebblework, a scheduling tool for small physiotherapy clinics in Perth",
  "has a waitlist page at pebblework.example",
];

/** What they asked: one strategy, several questions at once. Made-up. */
const asked =
  "Let's start on one plan for outreach and for getting our first closed beta users off the waitlist. Where do we begin? What's our value prop? Who do we go after, and where do we find testers to check there's demand? And how do we land our first paying clinic?";

/** What was read, each a page: three stood, one nothing read could confirm. */
const facts = [
  "Australia has about 9,800 physiotherapy practices, most with fewer than five staff.",
  "The Physio Owners Forum has 4,200 members and allows founder posts on Fridays.",
  "Clinic booking tools such as Bookwell charge from A$45 a month.",
  "Most clinics lose 12% of bookings to no-shows.",
];

/** The worker's hand-back, as the cofounder's job handed its back, with a plan of ours too. */
const report: WorkerReport = {
  claims: facts.map((text, at) => ({ text, evidence: [`p${String(at)}`] })),
  // The first is the worker's own research it would have liked; the second is of their ask.
  could_not_check: [
    "Live waitlist fields, workflow performance, demand and willingness to pay",
    "What clinic booking tools charge per seat beyond their starting price",
  ],
  parts: [
    {
      asked: "Where do we begin?",
      answer:
        "Start in the Physio Owners Forum, which allows founder posts on Fridays.",
      detail:
        "Post there on Fridays about the Pebblework closed beta, with a link to pebblework.example. Ask owners how they fill a cancelled slot today.",
      rests_on: [1],
      advice: true,
    },
    {
      asked: "What's our value prop?",
      answer:
        "Pebblework fills a cancelled slot from the waitlist, so a small clinic stops losing bookings.",
      rests_on: [],
      advice: true,
    },
    {
      asked: "Who do we go after, and where do we find testers?",
      answer:
        "Owners of physiotherapy practices with fewer than five staff. Saw you lead client delivery at [clinic].",
      rests_on: [0],
      advice: true,
    },
    {
      asked: "How do we land our first paying clinic?",
      answer:
        "Taking today as Monday, offer the first 20 clinics A$30 a month.",
      rests_on: [2],
      advice: true,
    },
  ],
  plan: {
    recommendation:
      "Lead with the Pebblework closed beta for small physiotherapy clinics in Perth, starting in the Physio Owners Forum. Offer each clinic that joins from the waitlist a free pilot in return for feedback each week.",
    steps: [
      "Post in the Physio Owners Forum on Fridays with a link to pebblework.example.",
      "Call the first five clinics that join the waitlist.",
      "Sign up [number] clinics this month.",
    ],
  },
};

/** Each part read as asking what to do; the cut clause read as no whole sentence (OWN46). */
const readings = {
  asks_what_to_do_1: 0.95,
  asks_what_to_do_2: 0.95,
  asks_what_to_do_3: 0.95,
  asks_what_to_do_4: 0.95,
  // A gap read clearly as the worker's own, and one read as of their ask (OWN51).
  gap_of_their_ask_1: 0.05,
  gap_of_their_ask_2: 0.9,
  answer_reads_whole_1: 0.1,
  answer_reads_whole_2: 0.1,
  answer_reads_whole_3: 0.1,
  answer_reads_whole_4: 0.1,
};

/** Their job, handed back with this report, its brief read as a plan, their memory as given. */
async function strategyJob(input: {
  readonly name: string;
  readonly brief: StoredBrief | undefined;
  readonly kept: readonly string[];
}) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: `detail-${input.name}`,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `detail-${input.name}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-detail-${input.name}`,
    userId: identity.userId,
    market: "dev",
  });
  if (input.kept.length > 0) {
    await writeMemoryDocument(database, {
      key: `profile-detail-${input.name}`,
      workspaceId: accessScopeForUser(`better-auth:${identity.userId}`)
        .workspaceId,
      content: `<!-- eve-memory-file-v1 lastAllocatedIndex=${String(input.kept.length)} -->\n${input.kept.map((line, at) => `${String(at + 1)}: ${line}\n`).join("")}`,
      expectedVersion: null,
    });
  }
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
    originTurnKey: `turn-${input.name}`,
    kind: "research",
    label: "Outreach and beta plan",
    request: asked,
    // Their own words, as a job of theirs keeps them (sb-fix-3: what the figure checks read).
    asked: storedOf([{ framed: framedFromPerson(asked) }]),
    assignment: asked,
    derivedBrief: input.brief,
    grantedTools: [...spec.tools],
    readOnly: spec.readOnly,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(Date.now() + spec.deadlineMs),
    budgetMicros: spec.budgetMicros,
    traceId: randomUUID().replaceAll("-", ""),
  });
  const pages: EvidenceItem[] = facts.map((text, at) => ({
    id: `p${String(at)}`,
    kind: "page",
    source: "web_fetch",
    url: `https://p${String(at)}.example/`,
    text,
  }));
  await saveEvidence(database, { taskId: id, items: pages });
  await moveTask(database, { taskId: id, to: "running", now: Date.now() });
  await saveTaskReport(database, { taskId: id, report });
  await concludeWorker(id, { canContinue: false });
  const files = await database
    .select({ kind: madeFiles.kind })
    .from(madeFiles)
    .where(eq(madeFiles.taskId, id));
  return { said: out.results.join("\n"), messages: out.results.length, files };
}

// A strategy as the coordinator first read it, with no depth said: a plan's own raise reads it
// deep, so it owes its document (OWN43; a depth nobody said is never quick, OWN76).
const planBrief = () =>
  parseBrief({ answer: "plan" }, { connected: undefined, depth: false });
// The same strategy with its depth said, as `start_task`'s `depth` reads one (OWN66).
const deepPlanBrief = () =>
  parseBrief(
    { answer: "plan", depth: "analysis" },
    { connected: undefined, depth: false }
  );

/** A slot left to be filled, in any form a template leaves one (OWN45). */
const openSlot = /\[(?=[^\]]*\p{L})[^\]]+\](?!\()|\{\{|<\p{L}[^>]*>/u;

describe("a strategy with several questions, as the cofounder asked one (OWN43 to OWN52)", () => {
  it("goes as one message that carries the recommendation and each answer, with the whole of it in a document", async () => {
    out.supports = new Set(facts.slice(0, 3));
    out.readings = readings;
    const { said, messages, files } = await strategyJob({
      name: "whole",
      brief: planBrief(),
      kept: keptAboutThem,
    });
    expect(messages).toBe(1);
    // The recommendation, said as ours once, on what they told us (OWN47, OWN48).
    expect(said).toContain(
      "Here's what I'd do: Lead with the Pebblework closed beta for small physiotherapy clinics in Perth"
    );
    expect(said).toContain(
      "What's our value prop: Pebblework fills a cancelled slot from the waitlist"
    );
    expect(said).toContain(
      "Where do we begin: Start in the Physio Owners Forum, which allows founder posts on Fridays."
    );
    // The steps that hold, numbered; one with a slot nobody filled is dropped whole (OWN45).
    expect(said).toContain(
      "1. Post in the Physio Owners Forum on Fridays with a link to pebblework.example."
    );
    expect(said).toContain(
      "2. Call the first five clinics that join the waitlist."
    );
    expect(said).not.toContain("this month");
    // The document follows, and the message says so (OWN50).
    expect(said).toContain("The detail and sources are in the file.");
    expect(files.map(({ kind }) => kind)).toEqual(["document"]);
  });

  it("labels no line, sends no slot, no fragment, and no gap of the worker's own research", async () => {
    out.supports = new Set(facts.slice(0, 3));
    out.readings = readings;
    const { said } = await strategyJob({
      name: "clean",
      brief: planBrief(),
      kept: keptAboutThem,
    });
    // A judgment is said as ours once, never as a label on every line (OWN48).
    expect(said).not.toContain("(my suggestion)");
    expect(said.match(/Here's what I'd do/gu)).toHaveLength(1);
    // No slot nobody filled, in any form (OWN45).
    expect(said).not.toMatch(openSlot);
    expect(said).not.toContain("client delivery");
    // The part the hold cut to a clause is dropped whole, never sent as one (OWN46).
    expect(said).not.toContain("Taking today");
    expect(said).not.toContain("first paying clinic");
    // What could not be found names only what they asked for (OWN51).
    expect(said).not.toContain("workflow performance");
    expect(said).toContain(
      "What clinic booking tools charge per seat beyond their starting price"
    );
  });

  it("makes the document with the recommendation first, each question under its own heading, the steps, what it rests on and the sources last", async () => {
    out.supports = new Set(facts.slice(0, 3));
    out.readings = readings;
    await strategyJob({ name: "doc", brief: planBrief(), kept: keptAboutThem });
    const [blocks = []] = out.made;
    const headings = blocks.flatMap((block) =>
      block.type === "heading" ? [block.text] : []
    );
    expect(headings).toEqual([
      "Recommendation",
      "Where do we begin",
      "What's our value prop",
      "Who do we go after, and where do we find testers",
      "The plan, step by step",
      "What this rests on",
      // What could not be found is a line under what it rests on, never a heading (DDD3).
      "Sources",
    ]);
    const words = blocks.flatMap(wordsOf).join("\n");
    // A suggestion's fuller answer is the document's, on what they keep with us (OWN46, OWN47).
    expect(words).toContain(
      "Post there on Fridays about the Pebblework closed beta, with a link to pebblework.example."
    );
    expect(words).not.toMatch(openSlot);
    expect(words).not.toContain("(my suggestion)");
    expect(words).not.toContain("Taking today");
    expect(words).not.toContain("workflow performance");
    // What it rests on, each finding with its source's number, and the sources last.
    expect(words).toContain(`${facts[1] ?? ""} [2]`);
    expect(words.indexOf("[1] ")).toBeGreaterThan(words.indexOf("Sources"));
    expect(words).toContain("https://p0.example/");
  });

  it("without what they keep with us, says no sentence that names their product or city inside it, and still says what stood", async () => {
    out.supports = new Set(facts.slice(0, 3));
    out.readings = readings;
    const { said } = await strategyJob({
      name: "unkept",
      brief: planBrief(),
      kept: [],
    });
    // A name nobody gave is never said inside a sentence: fail closed on facts (OWN47). The
    // recommendation's first sentence names their product and their city, and goes unsaid.
    expect(said).not.toContain("the Pebblework closed beta");
    expect(said).not.toContain("Perth");
    expect(said).toContain(
      "Where do we begin: Start in the Physio Owners Forum, which allows founder posts on Fridays."
    );
  });

  // The held-out check (p4): a plan the brief read at the everyday depth, such as an evening's,
  // got a PDF once OWN52 raised every plan's depth (OWN66).
  it("owes no document to a plan the brief read at the everyday depth", async () => {
    out.supports = new Set(facts);
    out.readings = readings;
    const { files } = await strategyJob({
      name: "quickplan",
      brief: parseBrief(
        { answer: "plan", depth: "quick" },
        { connected: undefined, depth: false }
      ),
      kept: [],
    });
    expect(files.map(({ kind }) => kind)).not.toContain("document");
  });

  // The cold check of OWN66: a brief with no depth said was kept as quick, so a strategy whose
  // depth the coordinator left out lost its document (OWN76).
  it("owes the document to a strategy whose depth was said, and to one whose depth nobody said", async () => {
    out.supports = new Set(facts.slice(0, 3));
    out.readings = readings;
    const saidDeep = await strategyJob({
      name: "said-deep",
      brief: deepPlanBrief(),
      kept: keptAboutThem,
    });
    expect(saidDeep.files.map(({ kind }) => kind)).toContain("document");
    out.results.length = 0;
    const unsaid = await strategyJob({
      name: "unsaid",
      brief: planBrief(),
      kept: keptAboutThem,
    });
    expect(unsaid.files.map(({ kind }) => kind)).toContain("document");
  });

  it("owes the document by the brief and what code settled, not by how many findings stood: with no brief, several suggestions still get one", async () => {
    out.supports = new Set(facts.slice(0, 1));
    out.readings = readings;
    const { files, said } = await strategyJob({
      name: "nobrief",
      brief: undefined,
      kept: [],
    });
    expect(files.map(({ kind }) => kind)).toEqual(["document"]);
    expect(said).not.toContain("(my suggestion)");
  });
});
