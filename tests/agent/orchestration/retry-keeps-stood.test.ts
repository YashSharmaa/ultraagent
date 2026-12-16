/**
 * A retry keeps what already stood (ruling R8; the acceptance run's S05 and S19), on real SQL (PGlite
 * with the tree's migrations). The first pass of S05's comparison had three supported claims and one
 * blocked link, so the judge asked for its one retry; the retry handed back two claims nothing
 * backed, was judged alone, and the person got the honest line. Here the claims that stood are kept
 * on the job when it is sent back, and judged again beside the second hand-back, so one the new
 * evidence contradicts is still dropped and nothing the judge refused goes out.
 *
 * The judge is stood in for at its own boundary, since it asks a model: it supports a claim only
 * where its words are in `supports`. Made-up banks and figures.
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
import * as Database from "@db";
import { evidenceShown } from "@core/judge/questions";
import { decideOutcome } from "@core/judge/verdict";
import { framedFromModel } from "@core/control-plane/registry/framed";
import { seedPrompts } from "@tests/helpers/prompts";
import type { ClaimJudgment } from "@core/judge/verdict";
import { workerKinds } from "@core/orchestration/kinds";
import type {
  EvidenceItem,
  WorkerClaim,
  WorkerReport,
} from "@core/orchestration/report";
import { costLedger } from "@db/schema/audit";
import {
  figureEvidenceSource,
  figureEvidenceText,
} from "@core/compute/figures";
import { backgroundTasks } from "@db/schema/tasks";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import {
  evidenceOfTask,
  moveTask,
  readTask,
  saveEvidence,
  saveTaskReport,
} from "@db/services/tasks";

interface Heard {
  readonly results: string[];
  /** The claims each judge call was asked about, in order. */
  readonly asked: (readonly string[])[];
  /** What the judge supports this call; anything else is silent. */
  supports: ReadonlySet<string>;
  /** What the new evidence contradicts this call. */
  contradicts: ReadonlySet<string>;
  /** What the judge could not answer on this call (late, or its model failed). */
  unchecked: ReadonlySet<string>;
  /** Words on a page that contradict a claim, by the claim's words, when the judge is shown it. */
  against: ReadonlyMap<string, string>;
  /** The evidence ids the judge was shown for each claim on the last call, by the claim's words. */
  shown: Map<string, readonly string[]>;
}
const out = vi.hoisted((): Heard => ({
  results: [],
  asked: [],
  supports: new Set(),
  contradicts: new Set(),
  unchecked: new Set(),
  against: new Map(),
  shown: new Map(),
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
// The judge's model, stood in for; what its answers come to is the real `decideOutcome`.
vi.mock("@agent/lib/orchestration/judge", () => ({
  judgeResult: async (input: {
    readonly claims: readonly WorkerClaim[];
    readonly evidence: readonly EvidenceItem[];
    readonly mayRetry: boolean;
    readonly stood?: ReadonlySet<WorkerClaim>;
  }) => {
    out.asked.push(input.claims.map(({ text }) => text));
    out.shown.clear();
    // What the real judge would be shown for each claim (`evidenceShown`), and a page among it
    // that says otherwise contradicts the claim, as the judge's model would read it.
    const shownFor = (claim: WorkerClaim) => {
      const items = evidenceShown(claim, input.evidence).map(
        ({ item }) => item
      );
      out.shown.set(
        claim.text,
        items.map(({ id }) => id)
      );
      const words = out.against.get(claim.text);
      return (
        words !== undefined && items.some(({ text }) => text.includes(words))
      );
    };
    const judgments = input.claims.map((claim): ClaimJudgment => ({
      claim,
      state: out.unchecked.has(claim.text)
        ? "unchecked"
        : shownFor(claim) || out.contradicts.has(claim.text)
          ? "contradicted"
          : out.supports.has(claim.text)
            ? "supported"
            : claim.text.includes("https://")
              ? "blocked"
              : "silent",
    }));
    return decideOutcome({
      prompts: seedPrompts,
      // Each with its claim's words as the judge reads them off the report: a model's (PRG244).
      judgments: judgments.map((judged) =>
        Object.assign({ said: framedFromModel(judged.claim.text) }, judged)
      ),
      coverage: "complete",
      mayRetry: input.mayRetry,
      stood: input.stood,
    });
  },
}));
vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: { effective: async () => ({ plane }) },
      meter: { flush: async () => undefined },
      stackFor: () => ({}),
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
});
afterAll(async () => {
  await client.close();
});
beforeEach(() => {
  out.results.length = 0;
  out.asked.length = 0;
  out.supports = new Set();
  out.contradicts = new Set();
  out.unchecked = new Set();
  out.against = new Map();
  out.shown.clear();
});

const feeA = { text: "Bank A has no monthly fee.", evidence: ["p1"] };
const daysB = { text: "Bank B pays out in one day.", evidence: ["p2"] };
const fxC = { text: "Bank C takes 1% on conversion.", evidence: ["p3"] };
const link = {
  text: "Apply at https://unseen.example/apply",
  evidence: ["p1"],
};
const vague = { text: "Bank D is the best overall.", evidence: ["p1"] };

/** A research job its worker has handed back with this report, its pages on the record. */
async function researchJob(name: string, report: WorkerReport) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: `stood-${name}`,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `stood-${name}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-stood-${name}`,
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
    label: "Business accounts",
    request: "Compare the 5 best business bank accounts for US clients",
    assignment: "Compare fees, payout days and conversion at five banks.",
    grantedTools: [...spec.tools],
    readOnly: spec.readOnly,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(Date.now() + spec.deadlineMs),
    budgetMicros: spec.budgetMicros,
    traceId: randomUUID().replaceAll("-", ""),
  });
  await saveEvidence(database, {
    taskId: id,
    items: (
      [
        ["p1", "Bank A: no monthly fee."],
        ["p2", "Bank B: payouts in one business day."],
        ["p3", "Bank C: 1% on currency conversion."],
      ] as const
    ).map(([page, text]) => ({
      id: page,
      kind: "page" as const,
      source: "web_fetch",
      url: `https://bank.example/${page}`,
      text,
    })),
  });
  await moveTask(database, { taskId: id, to: "running", now: Date.now() });
  await saveTaskReport(database, { taskId: id, report });
  return id;
}

/** The first pass: three stand, a link blocks, and the judge sends it back once. */
async function firstPass(name: string) {
  const id = await researchJob(name, {
    claims: [feeA, daysB, fxC, link, vague],
    could_not_check: [],
  });
  out.supports = new Set([feeA.text, daysB.text, fxC.text]);
  const sent = await concludeWorker(id, { canContinue: true });
  expect(sent.gap?.text).toMatch(/These stood/u);
  expect((await readTask(database, id))?.status).toBe("running");
  return id;
}

describe("a retry (W2)", () => {
  it("keeps the claims that stood when the second hand-back holds none of them (S05)", async () => {
    const id = await firstPass("s05");
    // The retry sent back two claims nothing backs, and not the three that stood.
    await saveTaskReport(database, {
      taskId: id,
      report: {
        claims: [vague, { text: "Bank E is cheap.", evidence: ["p1"] }],
        could_not_check: [],
      },
    });
    await concludeWorker(id, { canContinue: true });
    // The three were judged again beside it, with all the evidence, not let through on the first word.
    expect(out.asked.at(-1)).toEqual(
      expect.arrayContaining([feeA.text, daysB.text, fxC.text])
    );
    expect((await readTask(database, id))?.status).toBe("done");
    // What they read is what stood, not the honest line (the record is cleared once it is sent).
    const said = out.results.at(-1) ?? "";
    expect(said).not.toMatch(/couldn't back up/u);
    for (const stood of [feeA, daysB, fxC]) expect(said).toContain(stood.text);
    // Row ANA1: the claim nothing backs is no longer left out: it is said after what stood, with
    // the one marker, and never as checked.
    expect(said.indexOf(vague.text)).toBeGreaterThan(said.indexOf(fxC.text));
    // Row AZ3: its marker comes right before it, so which part is unconfirmed is plain.
    const marker = said.search(
      /I couldn't double-check (?:this part|these parts) a second way/u
    );
    expect(marker).toBeGreaterThan(said.indexOf(fxC.text));
    expect(marker).toBeLessThan(said.indexOf(vague.text));
  });

  it("drops one that the new evidence contradicts, and sends a claim sent again only once", async () => {
    const id = await firstPass("contradicted");
    await saveTaskReport(database, {
      taskId: id,
      report: { claims: [feeA], could_not_check: [] },
    });
    out.contradicts = new Set([daysB.text]);
    await concludeWorker(id, { canContinue: true });
    const asked = out.asked.at(-1) ?? [];
    expect(asked.filter((text) => text === feeA.text)).toHaveLength(1);
    const said = out.results.at(-1) ?? "";
    expect(said).not.toContain(daysB.text);
    expect(said).toContain(feeA.text);
    expect(said).toContain(fxC.text);
  });

  // Cold verifier v1: a stood claim was shown only the page it cited, so a newer page the retry read
  // that says otherwise was never weighed against it, and the superseded fact went out (SX12).
  it("weighs a stood claim against what the retry read after it, and drops it when that says otherwise", async () => {
    const id = await firstPass("superseded");
    await saveEvidence(database, {
      taskId: id,
      items: [
        {
          id: "p9",
          kind: "page",
          source: "web_fetch",
          url: "https://bank.example/p9",
          text: "Bank A: from 1 November a $15 monthly fee.",
        },
      ],
    });
    const newFee = {
      text: "Bank A charges $15 a month from 1 November.",
      evidence: ["p9"],
    };
    await saveTaskReport(database, {
      taskId: id,
      report: { claims: [newFee], could_not_check: [] },
    });
    out.supports = new Set([feeA.text, daysB.text, fxC.text, newFee.text]);
    out.against = new Map([[feeA.text, "$15 monthly fee"]]);
    await concludeWorker(id, { canContinue: true });
    expect(out.shown.get(feeA.text)).toEqual(["p1", "p9"]);
    // A stood claim the retry's pages do not touch still goes.
    const said = out.results.at(-1) ?? "";
    expect(said).not.toContain(feeA.text);
    expect(said).toContain(newFee.text);
    expect(said).toContain(daysB.text);
  });

  // Ruling R8, made exact: a stood claim is weighed against what it cites and what the retry read
  // after it; where that cannot run, the claim is dropped (decision SX19).
  it("weighs a stood claim the retry sent again against what it read after it", async () => {
    const id = await firstPass("sent-again");
    await saveEvidence(database, {
      taskId: id,
      items: [
        {
          id: "p9",
          kind: "page",
          source: "web_fetch",
          url: "https://bank.example/p9",
          text: "Bank A: from 1 November a $15 monthly fee.",
        },
      ],
    });
    // As the retry note tells it: what stood, sent again exactly, citing only its own page.
    await saveTaskReport(database, {
      taskId: id,
      report: { claims: [feeA, daysB], could_not_check: [] },
    });
    out.against = new Map([[feeA.text, "$15 monthly fee"]]);
    await concludeWorker(id, { canContinue: true });
    expect(out.shown.get(feeA.text)).toEqual(["p1", "p9"]);
    const said = out.results.at(-1) ?? "";
    expect(said).not.toContain(feeA.text);
    expect(said).toContain(daysB.text);
  });

  it("drops a stood claim the judge could not weigh again, and keeps the rest", async () => {
    const id = await firstPass("unweighed");
    await saveTaskReport(database, {
      taskId: id,
      report: { claims: [], could_not_check: [] },
    });
    out.unchecked = new Set([feeA.text]);
    await concludeWorker(id, { canContinue: true });
    const said = out.results.at(-1) ?? "";
    expect(said).not.toContain(feeA.text);
    expect(said).toContain(daysB.text);
    expect(said).toContain(fxC.text);
  });

  it("drops a stood claim when what the retry read does not fit beside it", async () => {
    const id = await firstPass("crowded");
    // Six pages after it; the judge is shown six at most, the claim's own among them.
    await saveEvidence(database, {
      taskId: id,
      items: ["p4", "p5", "p6", "p7", "p8", "p9"].map((page, at) => ({
        id: page,
        kind: "page" as const,
        source: "web_fetch",
        url: `https://bank.example/${page}`,
        text:
          at === 0
            ? "Bank A: from 1 November a $15 monthly fee."
            : `Bank F: note ${page}.`,
      })),
    });
    await saveTaskReport(database, {
      taskId: id,
      report: { claims: [], could_not_check: [] },
    });
    out.against = new Map([[feeA.text, "$15 monthly fee"]]);
    await concludeWorker(id, { canContinue: true });
    const said = out.results.at(-1) ?? "";
    expect(said).not.toContain(feeA.text);
  });

  it("still delivers what stood when the retry never handed back", async () => {
    const id = await firstPass("silent");
    // The retry's worker ended without finish_task: the report on the row is gone.
    await concludeWorker(id, { canContinue: true });
    expect((await readTask(database, id))?.status).toBe("done");
    const said = out.results.at(-1) ?? "";
    for (const stood of [feeA, daysB, fxC]) expect(said).toContain(stood.text);
  });

  it("keeps nothing out of the judge's evidence, and judges a job with no first pass alone", async () => {
    const id = await firstPass("evidence");
    // What stood is kept beside the evidence, never as evidence a claim could cite.
    expect(
      (await evidenceOfTask(database, id)).map(({ id: item }) => item)
    ).toEqual(["p1", "p2", "p3"]);
    // A job judged once, with no retry taken, has nothing kept to add.
    const once = await researchJob("once", {
      claims: [feeA],
      could_not_check: [],
    });
    out.supports = new Set([feeA.text]);
    await concludeWorker(once, { canContinue: false });
    expect(out.asked.at(-1)).toEqual([feeA.text]);
  });
});

// LQC1: the live job of 2026-12-02 handed back at 253,614 micros of its 200,000, was sent back once,
// was stopped on its budget at the very next step's gate, and the person got "nothing I can stand
// behind" for a report it had finished. A worker with no room for one more go is judged in full and
// what stands goes; what nothing backs is still said only with its marker, and what was found wrong
// still never goes.
describe("a hand-back made at its limit (LQC1)", () => {
  async function spent(
    id: string,
    set: Partial<typeof backgroundTasks.$inferInsert>
  ) {
    await database
      .update(backgroundTasks)
      .set(set)
      .where(eq(backgroundTasks.id, id));
  }

  it("is judged once and said, never sent back for a go its budget cannot pay", async () => {
    const id = await researchJob("over-budget", {
      claims: [feeA, daysB, fxC, link, vague],
      could_not_check: [],
    });
    // Spent past its budget by the live job's share: 253,614 of 200,000.
    await spent(id, {
      spentMicros: Math.ceil(
        (workerKinds.research.budgetMicros * 253_614) / 200_000
      ),
      stepsUsed: 10,
    });
    out.supports = new Set([feeA.text, daysB.text, fxC.text]);
    const sent = await concludeWorker(id, { canContinue: true });
    expect(sent.gap).toBeUndefined();
    expect(out.asked).toHaveLength(1);
    expect((await readTask(database, id))?.status).toBe("done");
    const said = out.results.at(-1) ?? "";
    for (const stood of [feeA, daysB, fxC]) expect(said).toContain(stood.text);
    // The link the judge blocked never goes, and what nothing backs carries its marker.
    expect(said).not.toContain("unseen.example");
    expect(said).toMatch(/I couldn't double-check (?:this part|these parts)/u);
  });

  it("is judged once with no step left, or no time left, as with no money left", async () => {
    const steps = await researchJob("no-steps", {
      claims: [feeA, link],
      could_not_check: [],
    });
    await spent(steps, { stepsUsed: workerKinds.research.stepLimit - 1 });
    out.supports = new Set([feeA.text]);
    expect(
      (await concludeWorker(steps, { canContinue: true })).gap
    ).toBeUndefined();
    expect(out.results.at(-1)).toContain(feeA.text);
    const late = await researchJob("no-time", {
      claims: [feeA, link],
      could_not_check: [],
    });
    await spent(late, { deadlineAt: new Date(Date.now() + 5000) });
    expect(
      (await concludeWorker(late, { canContinue: true })).gap
    ).toBeUndefined();
    expect(out.results.at(-1)).toContain(feeA.text);
  });

  it("reads what it spent from the ledger, its hand-back's own call included", async () => {
    // The live shape: the row's count was taken at step 10's gate, before that step's call, and
    // that call (the hand-back, 108,204 micros uncached) is on the ledger alone. By the row it
    // had two steps and room in its budget; by the ledger it is past the budget.
    const id = await researchJob("ledger-spend", {
      claims: [feeA, link],
      could_not_check: [],
    });
    const scale = workerKinds.research.budgetMicros / 200_000;
    await spent(id, {
      spentMicros: Math.ceil(145_410 * scale),
      stepsUsed: workerKinds.research.stepLimit - 2,
    });
    const row = await readTask(database, id);
    if (!row) throw new Error("no job");
    await database.insert(costLedger).values(
      [145_410, 108_204].map((micros) => ({
        at: new Date(),
        traceId: row.traceId,
        market: "dev",
        port: "llm",
        adapter: "openai",
        kind: "model",
        costMicros: Math.ceil(micros * scale),
      }))
    );
    out.supports = new Set([feeA.text]);
    const sent = await concludeWorker(id, { canContinue: true });
    expect(sent.gap).toBeUndefined();
    expect(out.asked).toHaveLength(1);
    expect((await readTask(database, id))?.status).toBe("done");
    expect(out.results.at(-1)).toContain(feeA.text);
  });

  it("is still sent back once where a go fits", async () => {
    const id = await researchJob("room", {
      claims: [feeA, link],
      could_not_check: [],
    });
    await spent(id, { spentMicros: 20_000, stepsUsed: 2 });
    out.supports = new Set([feeA.text]);
    expect((await concludeWorker(id, { canContinue: true })).gap).toBeDefined();
  });
});

describe("a worker that handed back nothing (LQC10)", () => {
  /** A research job whose worker ended without a report, at this spend. */
  async function silentJob(
    name: string,
    set: Partial<typeof backgroundTasks.$inferInsert>
  ) {
    const id = await researchJob(name, { claims: [], could_not_check: [] });
    await database
      .update(backgroundTasks)
      .set({ report: null, ...set })
      .where(eq(backgroundTasks.id, id));
    return id;
  }

  it("is not sent back for a go its budget, by the ledger, cannot pay", async () => {
    const id = await silentJob("silent-spent", {
      spentMicros: workerKinds.research.budgetMicros - 1000,
      stepsUsed: 4,
    });
    const sent = await concludeWorker(id, { canContinue: true });
    expect(sent.gap).toBeUndefined();
    const row = await readTask(database, id);
    expect(row?.retryUsed).toBe(false);
    expect(row?.status).toBe("failed");
  });

  it("is still sent back once where a go fits", async () => {
    const id = await silentJob("silent-room", {
      spentMicros: 20_000,
      stepsUsed: 2,
    });
    expect((await concludeWorker(id, { canContinue: true })).gap).toBeDefined();
  });
});

// RPL30: the after run's S04 relay was sent back for its run's reply, answered in words, and the
// plain "handed back nothing" note brought words again: a code job with no reply of run_code's on
// its record is told, on that go too, that the reply is what it owes.
describe("a code job's relay that ends its turn with no reply of run_code's (RPL30)", () => {
  it("is sent back on its one go to run the code and wait for its reply", async () => {
    const id = await researchJob("code-no-report", {
      claims: [],
      could_not_check: [],
    });
    await database
      .update(backgroundTasks)
      .set({
        kind: "code",
        grantedTools: [...workerKinds.code.tools],
        stepLimit: workerKinds.code.stepLimit,
        budgetMicros: workerKinds.code.budgetMicros,
        report: null,
      })
      .where(eq(backgroundTasks.id, id));
    const sent = await concludeWorker(id, { canContinue: true });
    expect(sent.gap?.text).toMatch(/run_code has not run/u);
    expect(sent.gap?.text).toMatch(/Call run_code now/u);
  });
});

// RPL35: a code job's retry reran its code and checked its figures again; those runs counted as
// newer reads, and SX19's limit of six dropped every stood claim beside them. The lease's year
// lines, supported on the first pass, went on the second.
/** Year 1's fee as the job's code wrote it, ₹21,60,000, as one check of ours came out. */
const yearOneChecked = (
  verdict: "confirmed" | "mismatch",
  recomputed: string
) =>
  figureEvidenceText({
    figure: {
      id: "year_one_fee",
      label: "Year 1 licence fee",
      value: "2160000",
      unit: "INR",
      kind: "money",
    },
    check: { verdict, recomputed, rows: 12 },
    onOriginal: true,
  });

describe("a code job's stood claims, after its retry's runs (RPL35)", () => {
  it("are weighed as they stood, not dropped for the runs on its own machine", async () => {
    const id = await researchJob("code-stood", {
      claims: [feeA, daysB, fxC, link, vague],
      could_not_check: [],
    });
    await database
      .update(backgroundTasks)
      .set({
        kind: "code",
        grantedTools: [...workerKinds.code.tools],
        stepLimit: workerKinds.code.stepLimit,
        budgetMicros: workerKinds.code.budgetMicros,
      })
      .where(eq(backgroundTasks.id, id));
    out.supports = new Set([feeA.text, daysB.text, fxC.text]);
    const sent = await concludeWorker(id, { canContinue: true });
    expect(sent.gap?.text).toMatch(/These stood/u);
    // The retry's run and its checks on the job's own machine: six records after the first pass.
    await saveEvidence(database, {
      taskId: id,
      items: ["r1", "r2", "r3", "r4", "r5", "r6"].map((run) => ({
        id: run,
        kind: "execution" as const,
        source: "bash",
        text: `Ran on the job's own machine (command ${run}): python3 fees.py\nExit code 0 after 0.4 s.`,
      })),
    });
    await saveTaskReport(database, {
      taskId: id,
      report: { claims: [], could_not_check: [] },
    });
    await concludeWorker(id, { canContinue: true });
    const said = out.results.at(-1) ?? "";
    for (const stood of [feeA, daysB, fxC]) expect(said).toContain(stood.text);
  });

  // The cold check of RPL35: a stood figure its retry's own later check found wrong is shown wrong,
  // and goes, though the judge no longer weighs it against that run (CZ6: a figure checked again
  // stands on the later check). One that check confirms again stays, and so does one citing no figure.
  it("cuts one its retry's later check of the same figure shows wrong, and keeps the rest", async () => {
    const yearOne = {
      text: "The licence fee comes to ₹21,60,000 in year 1.",
      evidence: ["c1"],
    };
    const yearTwo = {
      text: "The licence fee comes to ₹24,84,000 in year 2.",
      evidence: ["c2"],
    };
    const id = await researchJob("code-stood-wrong", {
      claims: [feeA, yearOne, yearTwo, link],
      could_not_check: [],
    });
    await saveEvidence(database, {
      taskId: id,
      items: [
        {
          id: "c1",
          kind: "execution" as const,
          source: figureEvidenceSource,
          text: yearOneChecked("confirmed", "2160000"),
        },
        {
          id: "c2",
          kind: "execution" as const,
          source: figureEvidenceSource,
          text: figureEvidenceText({
            figure: {
              id: "year_two_fee",
              label: "Year 2 licence fee",
              value: "2484000",
              unit: "INR",
              kind: "money",
            },
            check: { verdict: "confirmed", recomputed: "2484000", rows: 12 },
            onOriginal: true,
          }),
        },
      ],
    });
    await database
      .update(backgroundTasks)
      .set({
        kind: "code",
        grantedTools: [...workerKinds.code.tools],
        stepLimit: workerKinds.code.stepLimit,
        budgetMicros: workerKinds.code.budgetMicros,
      })
      .where(eq(backgroundTasks.id, id));
    out.supports = new Set([feeA.text, yearOne.text, yearTwo.text]);
    const sent = await concludeWorker(id, { canContinue: true });
    expect(sent.gap?.text).toMatch(/These stood/u);
    // The retry ran its code again and checked year 1 again: our recompute now says otherwise.
    await saveEvidence(database, {
      taskId: id,
      items: [
        {
          id: "c3",
          kind: "execution" as const,
          source: figureEvidenceSource,
          text: yearOneChecked("mismatch", "2140000"),
        },
      ],
    });
    await saveTaskReport(database, {
      taskId: id,
      report: { claims: [], could_not_check: [] },
    });
    await concludeWorker(id, { canContinue: true });
    const said = out.results.at(-1) ?? "";
    expect(said).toContain(feeA.text);
    expect(said).toContain(yearTwo.text);
    expect(said).not.toContain("21,60,000");
  });
});
