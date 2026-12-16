/**
 * CH-AS-SETTLED on real SQL (PGlite with the tree's migrations; coding-harness review area 3b, as
 * amended): the code agent's reply, settled by our code, is kept on the job's record, and the relay's
 * `finish_task` with `reply: "as_settled"` hands back exactly that record, byte for byte, with the
 * same hold run on it. The record is kept out of the judge's evidence, so no claim can stand on it.
 * Only a code job's relay is offered the field, and one whose code never ran is sent back once to
 * run it (QC2). Made-up people and figures.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import * as Database from "@db";
import {
  figuresDoubted,
  heldNumberLine,
  resultsPath,
} from "@core/compute/figures";
import { blockOf } from "@core/judge/deterministic";
import { backingOf } from "@core/judge/questions";
import { workerKinds } from "@core/orchestration/kinds";
import type { workerReportSchema } from "@core/orchestration/report";
import { taskWorkerAuth } from "@agent/lib/orchestration/identity";
import { backgroundTasks, taskEvidence } from "@db/schema/tasks";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { evidenceOfTask, readTask } from "@db/services/tasks";
import {
  dynamicContextFor,
  dynamicTool,
  evaluateDynamic,
} from "@tests/helpers/dynamic";
import { toolContextFor } from "@tests/helpers/tool-context";

vi.mock("eve/tools", async (original) =>
  (await import("@tests/helpers/dynamic")).withEvaluableDynamic(
    await original<never>()
  )
);
vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: { effective: async () => ({ plane }) },
      meter: { flush: async () => undefined },
    },
  };
});

const client = new PGlite();
const database = drizzle(client);
const { checkResults } =
  await import("@agent/subagents/code-agent/lib/results");
const { noteCodeStarted, settleCodeReply, stoppedCodeReply } =
  await import("@agent/subagents/code-agent/lib/settle");
const { codeCompletionSchema } =
  await import("@agent/subagents/code-agent/lib/completion");
const { stoppedLines } =
  await import("@agent/subagents/code-agent/lib/stopped");
const { keepSettledReply, settledReplyOf } =
  await import("@db/services/code-jobs");
const { default: taskTools } = await import("@agent/tools/tasks");

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
afterAll(async () => {
  await client.close();
});

async function job(name: string, kind: "code" | "research" = "code") {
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
  const spec = workerKinds[kind];
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId,
    userId: identity.userId,
    market: "dev",
    channel: "simulator",
    subjectHash: "h",
    originTurnKey: `turn-${name}`,
    kind,
    status: "running",
    attempts: 1,
    label: "Where my money went",
    request: "Where did my money go each month?",
    assignment: "Total each month's money out from the statement.",
    grantedTools: [...spec.tools],
    readOnly: spec.readOnly,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(Date.now() + spec.deadlineMs),
    budgetMicros: spec.budgetMicros,
    traceId: randomUUID().replaceAll("-", ""),
  });
  const row = await readTask(database, id);
  if (!row) throw new Error("no task");
  return { row, auth: { current: taskWorkerAuth(row), initiator: null } };
}
type Job = Awaited<ReturnType<typeof job>>;

/** A machine as the sandbox's read calls see it. */
function machine(files: Readonly<Record<string, string>>) {
  const encoder = new TextEncoder();
  return {
    resolvePath: (path: string) =>
      path.startsWith("/") ? path : `/workspace/${path}`,
    readTextFile: async ({ path }: { readonly path: string }) =>
      files[path] ?? null,
    readBinaryFile: async ({ path }: { readonly path: string }) =>
      files[path] === undefined ? null : encoder.encode(files[path]),
  };
}

const statement = [
  "date,description,amount,month",
  "2026-04-01,Rent,-25000.00,2026-04",
  "2026-04-03,Groceries,-1234.50,2026-04",
  "2026-05-01,Rent,-25000.00,2026-05",
  "2026-05-09,Pharmacy,-412.25,2026-05",
].join("\n");
const figure = (id: string, value: string, month: string) => ({
  id,
  label: `Money out in ${month}`,
  value,
  unit: "INR",
  kind: "money",
  derivation: {
    file: "/workspace/out/statement.csv",
    op: "sum",
    column: "amount",
    where: [{ column: "month", equals: month }],
  },
});

/** Two figures checked: April confirmed, May planted 412.25 short. Their evidence ids, in order. */
async function checkedFigures(owner: Job) {
  const checked = await checkResults({
    session: { auth: owner.auth },
    callId: `check-${owner.row.id}`,
    getSandbox: async () => {
      const files = machine({
        [resultsPath]: JSON.stringify({
          figures: [
            figure("april", "-26234.50", "2026-04"),
            figure("may", "-25000.00", "2026-05"),
          ],
        }),
        "/workspace/out/statement.csv": statement,
      });
      // SAFETY: the stand-in has every sandbox call the check makes.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The machine's read calls only.
      return files as never;
    },
  });
  if (!checked.checked) throw new Error("not checked");
  return checked.figures.map(({ evidence_id }) => evidence_id ?? "");
}

const answer = z.looseObject({
  received: z.boolean(),
  note: z.string().optional(),
});

/** What a relay passes to finish_task: the claims as copied, or the word "as_settled". */
type HandBack = Partial<z.input<typeof workerReportSchema>> & {
  readonly reply?: "as_settled";
};

async function finish(owner: Job, input: HandBack) {
  const tools = await evaluateDynamic(
    taskTools,
    dynamicContextFor({ auth: owner.auth })
  );
  return answer.parse(
    await dynamicTool(tools, "finish_task").execute(
      input,
      toolContextFor({ auth: owner.auth, callId: randomUUID() })
    )
  );
}

describe("a code job's reply, handed back as settled (CH-AS-SETTLED)", () => {
  it("is kept as our code settled it, and finish_task saves exactly that, byte for byte, held as before", async () => {
    const owner = await job("settled");
    const [april = "", may = ""] = await checkedFigures(owner);
    const settled = await settleCodeReply(
      owner.auth,
      codeCompletionSchema.parse({
        status: "partial",
        message: "Totalled both months.",
        claims: [
          { text: "You spent ₹26,234.50 in April.", evidence: [april] },
          { text: "You spent ₹25,000.00 in May.", evidence: [may] },
          { text: "The statement has 412 rows.", evidence: [] },
          { text: "Rent is the largest payee each month.", evidence: [april] },
        ],
        could_not_check: ["The March statement was not among their files."],
        question: "Should the joint account be included too?",
        made_files: [],
      })
    );
    // Row ANA1: the settle step takes out May's mismatch, which our recompute found wrong, and keeps
    // the uncited count, which nothing worked out again: it is said with its marker and never as
    // checked (figuresDoubted), as before it was held.
    expect(settled.claims.map(({ text }) => text)).toEqual([
      "You spent ₹26,234.50 in April.",
      "The statement has 412 rows.",
      "Rent is the largest payee each month.",
    ]);
    expect(settled.could_not_check).toEqual([
      heldNumberLine,
      "The March statement was not among their files.",
    ]);
    const doubted = figuresDoubted(
      await evidenceOfTask(database, owner.row.id)
    );
    expect(settled.claims.filter(doubted).map(({ text }) => text)).toEqual([
      "The statement has 412 rows.",
    ]);
    const kept = await settledReplyOf(database, owner.row.id);
    expect(JSON.stringify(kept)).toBe(
      JSON.stringify({
        claims: settled.claims,
        could_not_check: settled.could_not_check,
        question: settled.question,
      })
    );
    // Each part of what was saved, byte for byte, against the reply as settled. (The task row keeps
    // the report as jsonb, which orders an object's keys its own way, so each part is compared.)
    const sameAsSettled = async () => {
      const saved = (await readTask(database, owner.row.id))?.report;
      expect(JSON.stringify(saved?.claims)).toBe(
        JSON.stringify(settled.claims)
      );
      expect(JSON.stringify(saved?.could_not_check)).toBe(
        JSON.stringify(settled.could_not_check)
      );
      expect(saved?.question).toBe(settled.question);
    };

    // The relay passes nothing but the word, and code copies the record.
    expect(await finish(owner, { reply: "as_settled" })).toEqual({
      received: true,
    });
    await sameAsSettled();
    // Whatever the relay wrote beside the word is not what goes.
    await finish(owner, {
      reply: "as_settled",
      claims: [{ text: "You spent ₹9,99,999.00 in May.", evidence: [may] }],
    });
    await sameAsSettled();
    // Nor its own copy without the word (RPL31): sent back by the judge, the lease job's relay
    // retyped four of the reply's claims and those went to the judge in place of the record.
    expect(
      await finish(owner, {
        claims: [
          { text: "You spent ₹25,000.00 in May.", evidence: [may] },
          { text: "You spent ₹26,234.50 in April.", evidence: [] },
        ],
        could_not_check: [],
      })
    ).toEqual({ received: true });
    await sameAsSettled();
  });

  // The held-out check (H17): an ask about an attached export went to a code job, whose reply had no
  // ranking, so the pick, the skip and the next step had no lawful place (OWN63).
  it("keeps a ranking of the code's figures, its places moved past a claim our recompute took out", async () => {
    const owner = await job("ranked");
    const [april = "", may = ""] = await checkedFigures(owner);
    const settled = await settleCodeReply(
      owner.auth,
      codeCompletionSchema.parse({
        status: "success",
        message: "Ranked the months.",
        claims: [
          { text: "You spent ₹26,234.50 in April.", evidence: [april] },
          { text: "You spent ₹25,000.00 in May.", evidence: [may] },
          { text: "Rent is the largest payee each month.", evidence: [april] },
        ],
        could_not_check: [],
        ranking: {
          items: [
            { option: "April", reason: "₹26,234.50 out.", rests_on: [0] },
            { option: "May", reason: "₹25,000.00 out.", rests_on: [1] },
          ],
          skip: {
            option: "Rent",
            reason: "It is fixed each month.",
            rests_on: [2],
          },
        },
        made_files: [],
      })
    );
    // May's figure was found wrong and taken out, so the item resting on it alone goes, and the
    // skip's place follows its claim from 2 to 1.
    expect(settled.ranking?.items).toEqual([
      { option: "April", reason: "₹26,234.50 out.", rests_on: [0] },
    ]);
    expect(settled.ranking?.skip?.rests_on).toEqual([1]);
    expect((await settledReplyOf(database, owner.row.id))?.ranking).toEqual(
      settled.ranking
    );
    expect(await finish(owner, { reply: "as_settled" })).toEqual({
      received: true,
    });
    const saved = (await readTask(database, owner.row.id))?.report;
    expect(saved?.ranking?.items.map(({ option }) => option)).toEqual([
      "April",
    ]);
    expect(saved?.ranking?.skip?.rests_on).toEqual([1]);
  });

  it("runs the same hold on what it copies", async () => {
    const owner = await job("held-again");
    const [april = "", may = ""] = await checkedFigures(owner);
    // A record that holds what the settle step would have held, as one kept before a fix would.
    await keepSettledReply(database, {
      taskId: owner.row.id,
      report: {
        claims: [
          { text: "You spent ₹26,234.50 in April.", evidence: [april] },
          { text: "You spent ₹25,000.00 in May.", evidence: [may] },
          { text: "You spent ₹4,050 on food.", evidence: [] },
        ],
        could_not_check: [],
      },
    });
    expect(await finish(owner, { reply: "as_settled" })).toEqual({
      received: true,
    });
    // Row ANA1: May's mismatch, which our recompute found wrong, is taken out of the copy as it is at
    // the settle step; the uncited amount nothing worked out again stays, never as checked
    // (figuresDoubted).
    const saved = (await readTask(database, owner.row.id))?.report;
    expect(saved?.claims.map(({ text }) => text)).toEqual([
      "You spent ₹26,234.50 in April.",
      "You spent ₹4,050 on food.",
    ]);
    expect(saved?.could_not_check).toEqual([heldNumberLine]);
    const doubted = figuresDoubted(
      await evidenceOfTask(database, owner.row.id)
    );
    expect(saved?.claims.filter(doubted).map(({ text }) => text)).toEqual([
      "You spent ₹4,050 on food.",
    ]);
  });

  it("is out of the judge's evidence, so no claim can cite it or stand on it", async () => {
    const owner = await job("judge");
    await checkedFigures(owner);
    const before = await evidenceOfTask(database, owner.row.id);
    await settleCodeReply(
      owner.auth,
      codeCompletionSchema.parse({
        status: "success",
        message: "Done.",
        claims: [
          { text: "Groceries were the second payee in April.", evidence: [] },
        ],
        could_not_check: [],
        made_files: [],
      })
    );
    const records = await database
      .select({ id: taskEvidence.id, kind: taskEvidence.kind })
      .from(taskEvidence)
      .where(eq(taskEvidence.taskId, owner.row.id));
    const record = records.find(({ kind }) => kind === "settled_reply");
    expect(record).toBeDefined();
    const after = await evidenceOfTask(database, owner.row.id);
    // The judge's reader returns the evidence it returned before, and not the record.
    expect(after.map(({ id }) => id)).toEqual(before.map(({ id }) => id));
    const claim = {
      text: "Groceries were the second payee in April.",
      evidence: [],
    };
    // A claim that cites nothing is judged against all the evidence: never the record.
    expect(backingOf(claim, after).some(({ id }) => id === record?.id)).toBe(
      false
    );
    // A claim that cites the record is citing evidence nobody recorded.
    expect(blockOf({ ...claim, evidence: [record?.id ?? ""] }, after)).toBe(
      "invented_evidence"
    );
  });

  it("hands back the latest of several replies, and a stopped run's own line", async () => {
    const owner = await job("follow-up");
    // Its code ran on its machine (RPL30).
    await checkedFigures(owner);
    await settleCodeReply(
      owner.auth,
      codeCompletionSchema.parse({
        status: "partial",
        message: "First half.",
        claims: [],
        could_not_check: ["May was not done yet."],
        made_files: [],
      })
    );
    await settleCodeReply(
      owner.auth,
      codeCompletionSchema.parse({
        status: "success",
        message: "Both halves.",
        claims: [],
        could_not_check: ["The joint account was not among their files."],
        made_files: [],
      })
    );
    await finish(owner, { reply: "as_settled" });
    expect(
      (await readTask(database, owner.row.id))?.report?.could_not_check
    ).toEqual(["The joint account was not among their files."]);
    const stopped = await job("stopped");
    await stoppedCodeReply(stopped.auth, `Error: ${stoppedLines.budget}`);
    await finish(stopped, { reply: "as_settled" });
    // A stopped run hands back nothing at all, so the job ends as failed, as when it was copied.
    expect((await readTask(database, stopped.row.id))?.report).toEqual({
      claims: [],
      could_not_check: [],
    });
  });

  it("is offered to a code job's relay alone, and with no record it asks for the copy instead", async () => {
    const owner = await job("no-record");
    // Its code never ran: sent back to run it (QC2), never taken as a job with nothing done.
    const notRun = await finish(owner, { reply: "as_settled" });
    expect(notRun.received).toBe(false);
    expect(notRun.note).toMatch(/run_code has not run/u);
    expect((await readTask(database, owner.row.id))?.report).toBeNull();
    // The cold check's S04 (RPL30): after that send-back the relay called run_code and handed back
    // its own words while the code agent was still at work. Not once only: sent back again, to wait.
    await noteCodeStarted(owner.auth);
    const again = await finish(owner, {
      claims: [{ text: "Rent is the largest payee.", evidence: [] }],
      could_not_check: [],
    });
    expect(again.received).toBe(false);
    expect(again.note).toMatch(/still at work/u);
    expect(again.note).toMatch(/Call eve__task_wait now/u);
    expect((await readTask(database, owner.row.id))?.report).toBeNull();
    // Where no go and its hand-back can be paid for, the hand-back is taken as it is, so the job is
    // never wedged: with no record, the word asks for the copy, and the copy is taken.
    await database
      .update(backgroundTasks)
      .set({ spentMicros: workerKinds.code.budgetMicros - 1000, stepsUsed: 6 })
      .where(eq(backgroundTasks.id, owner.row.id));
    const refused = await finish(owner, { reply: "as_settled" });
    expect(refused.received).toBe(false);
    expect(refused.note).toMatch(/no settled reply/u);
    expect((await readTask(database, owner.row.id))?.report).toBeNull();
    expect(
      await finish(owner, {
        claims: [{ text: "Rent is the largest payee.", evidence: [] }],
        could_not_check: [],
      })
    ).toEqual({ received: true });

    const handBackInputOf = async (worker: Job) => {
      const tools = await evaluateDynamic(
        taskTools,
        dynamicContextFor({ auth: worker.auth })
      );
      const schema = dynamicTool(tools, "finish_task").inputSchema;
      if (!(schema instanceof z.ZodObject)) {
        throw new TypeError("finish_task takes an object");
      }
      return schema;
    };
    const code = await handBackInputOf(owner);
    expect(Object.keys(code.shape)).toContain("reply");
    expect(code.safeParse({ reply: "as_settled" }).success).toBe(true);
    const research = await handBackInputOf(
      await job("research-worker", "research")
    );
    expect(Object.keys(research.shape)).not.toContain("reply");
    // Another worker still owes its claims, and has no word to hand back instead.
    expect(research.safeParse({ reply: "as_settled" }).success).toBe(false);
  });
});

describe("a code job's relay that hands back before its code ran, at its limit (LQC10)", () => {
  it("is not sent back to run it where the ledger leaves no room for the run and its hand-back", async () => {
    const owner = await job("not-run-spent");
    await database
      .update(backgroundTasks)
      .set({
        spentMicros: workerKinds.code.budgetMicros - 1000,
        stepsUsed: 4,
      })
      .where(eq(backgroundTasks.id, owner.row.id));
    const handed = await finish(owner, { reply: "as_settled" });
    // Not the send-back to run the code, which its next step's gate would stop on its budget: the
    // hand-back is read as it stands, and with nothing settled it is asked for its copy instead.
    expect(handed.note ?? "").not.toMatch(
      /run_code's reply has not come back/u
    );
    expect(handed.note).toMatch(/no settled reply/u);
  });
});

describe("a code job's reply that came back with nothing run on its machine (RPL30)", () => {
  it("is sent back once to run its code there, then taken as it is", async () => {
    const owner = await job("not-on-machine");
    await settleCodeReply(
      owner.auth,
      codeCompletionSchema.parse({
        status: "success",
        message: "Reviewed the statement.",
        claims: [
          { text: "Two payments to Acme look like duplicates.", evidence: [] },
        ],
        could_not_check: [],
        made_files: [],
      })
    );
    const first = await finish(owner, { reply: "as_settled" });
    expect(first.received).toBe(false);
    expect(first.note).toMatch(/nothing ran on the job's machine/u);
    expect((await readTask(database, owner.row.id))?.report).toBeNull();
    // Once only: its next hand-back is the reply as settled.
    expect(await finish(owner, { reply: "as_settled" })).toEqual({
      received: true,
    });
    expect(
      (await readTask(database, owner.row.id))?.report?.claims.map(
        ({ text }) => text
      )
    ).toEqual(["Two payments to Acme look like duplicates."]);
  });

  it("is sent back for a gap of the model's own with no file brought in, never for our stop line", async () => {
    // The after run's S12: no claim, one gap, nothing on its machine, and the lease attached.
    const lease = await job("gap-only");
    await settleCodeReply(
      lease.auth,
      codeCompletionSchema.parse({
        status: "failure",
        message: "Could not verify.",
        claims: [],
        could_not_check: [
          "The clauses and the licence fee over the full term could not be verified.",
        ],
        made_files: [],
      })
    );
    const first = await finish(lease, { reply: "as_settled" });
    expect(first.received).toBe(false);
    expect(first.note).toMatch(/nothing ran on the job's machine/u);
    // Run 7 after this round's fix, S04: a question for the CSV its brief listed, never brought in.
    const asked = await job("asks-for-file");
    await settleCodeReply(
      asked.auth,
      codeCompletionSchema.parse({
        status: "failure",
        message: "Need the file.",
        claims: [],
        could_not_check: [
          "The bank transactions could not be checked without the statement.",
        ],
        question: "Could you attach the statement again?",
        made_files: [],
      })
    );
    expect((await finish(asked, { reply: "as_settled" })).note).toMatch(
      /nothing ran on the job's machine/u
    );
    // A held run says so in our own words: no go of the relay's changes the hold.
    const held = await job("held-gap");
    await stoppedCodeReply(held.auth, stoppedLines.screen_hold);
    expect(await finish(held, { reply: "as_settled" })).toEqual({
      received: true,
    });
  });
});
