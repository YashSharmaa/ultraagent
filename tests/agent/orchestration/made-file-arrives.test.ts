/**
 * A made file always arrives (decisions MDF1 to MDF3), on real SQL (PGlite with the tree's schema): a
 * code job whose relay hands back nothing on its retry, whose turn fails, whose process dies, or
 * which never hands back at all, still ends on what our code kept of its work. The reply our code
 * settled is judged as if handed back as settled, and a file that passed its checks goes with our
 * own words for what was left out. "Something broke" is said only where nothing was kept. The
 * judge is stood in for at its own boundary, since it asks a model, and keeps no claim here, so no
 * figure of a job's own words ever reaches the person. Made-up people, files and figures only, in
 * several languages, number formats and file kinds.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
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
import { workerKinds } from "@core/orchestration/kinds";
import type {
  EvidenceItem,
  WorkerClaim,
  WorkerReport,
} from "@core/orchestration/report";
import {
  figureEvidenceSource,
  figureEvidenceText,
} from "@core/compute/figures";
import { backgroundTasks } from "@db/schema/tasks";
import { keepSettledReply } from "@db/services/code-jobs";
import { eq } from "drizzle-orm";
import { madeFiles } from "@db/schema/files";
import { createMadeFile } from "@db/services/files";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import {
  moveTask,
  readTask,
  saveEvidence,
  saveTaskReport,
} from "@db/services/tasks";
import { applyTreeSchema } from "@tests/helpers/living-world";

interface Heard {
  readonly results: string[];
  readonly order: string[];
  /** The claims put to the judge on each call. */
  readonly asked: (readonly WorkerClaim[])[];
  database?: ReturnType<typeof drizzle>;
}

const out = vi.hoisted((): Heard => ({ results: [], order: [], asked: [] }));

vi.mock("@db", async () => ({
  ...(await import("@db/schema")),
  get db() {
    return out.database;
  },
}));
vi.mock("@agent/lib/orchestration/control", () => ({
  tickSoon: () => undefined,
  retireWorkers: async () => undefined,
}));
// As `deliver` does with a carrier (OF1, MG3): words that fit a caption ride on the one file the
// job made, so that file is the message; otherwise the words go, and anything first goes ahead.
vi.mock("@agent/lib/messaging/proactive", () => ({
  deliverWorkResult: async (input: {
    text: string;
    beforeText?: () => Promise<void>;
    carrier?: {
      send: (
        words: string,
        conversation: { channel: string; conversationId: string }
      ) => Promise<{ mode: string }>;
    };
  }) => {
    out.results.push(input.text);
    if (input.carrier !== undefined && input.text.length <= 1000) {
      await input.carrier.send(input.text, {
        channel: "telegram",
        conversationId: "carried",
      });
      return { outcome: "sent" };
    }
    if (input.beforeText) await input.beforeText();
    out.order.push("words");
    return { outcome: "sent" };
  },
}));
// Keeps none of what it is asked: a job's own words never stand here.
vi.mock("@agent/lib/orchestration/judge", () => ({
  judgeResult: async (input: { claims: readonly WorkerClaim[] }) => {
    out.asked.push(input.claims);
    return { action: "honest", verdict: "unsupported" };
  },
}));
vi.mock("@agent/lib/documents/files", async (original) => ({
  ...(await original<object>()),
  sendMadeFile: async (input: { file: { name: string } }) => {
    out.order.push(input.file.name);
  },
}));
vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: { effective: async () => ({ plane }) },
      meter: { flush: async () => undefined },
      stackFor: () => ({
        blob: { get: async () => new Uint8Array([1, 2, 3]) },
      }),
      telemetry: {
        metric: () => undefined,
        span: () => undefined,
        newTraceId: () => "0".repeat(32),
      },
      ledger: {
        require: async () => undefined,
        record: async () => undefined,
      },
    },
  };
});

const client = new PGlite();
const database = drizzle(client);
const { concludeWorker, endFailedWorker, workerFailed } =
  await import("@agent/lib/orchestration/outcome");

beforeAll(async () => {
  await applyTreeSchema(client, database);
  out.database = database;
}, 120_000);
afterAll(async () => {
  await client.close();
});
beforeEach(() => {
  out.results.length = 0;
  out.order.length = 0;
  out.asked.length = 0;
});

const mediaTypes = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  csv: "text/csv",
  png: "image/png",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pdf: "application/pdf",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
} as const;

interface Job {
  readonly name: string;
  readonly label: string;
  /** The reply our code settled from the code agent's run, if one was kept. */
  readonly settled?: WorkerReport;
  /** What its relay handed back, if it handed anything back. */
  readonly handedBack?: WorkerReport;
  /** The file the job's code made and kept, if any. */
  readonly file?: {
    readonly name: string;
    readonly format: keyof typeof mediaTypes;
  };
  /** Its one retry is spent already. */
  readonly retried?: true;
  /** What its code recorded, in order. */
  readonly evidence?: readonly EvidenceItem[];
}

/** A running code job, with what its code kept and what its relay handed back. */
async function codeJob(job: Job) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: `maker-${job.name}`,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `maker-${job.name}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${job.name}`,
    userId: identity.userId,
    market: "dev",
  });
  const id = randomUUID();
  const spec = workerKinds.code;
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId,
    userId: identity.userId,
    market: "dev",
    channel: "simulator",
    subjectHash: "h",
    originTurnKey: `turn-${job.name}`,
    kind: "code",
    label: job.label,
    request: `make the ${job.label}`,
    assignment: `Make the ${job.label}.`,
    grantedTools: [...spec.tools],
    readOnly: spec.readOnly,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(Date.now() + spec.deadlineMs),
    budgetMicros: spec.budgetMicros,
    traceId: randomUUID().replaceAll("-", ""),
    retryUsed: job.retried === true,
    // Claimed once, as a worker that ran is.
    attempts: 1,
  });
  const now = Date.now();
  await moveTask(database, { taskId: id, to: "running", now });
  if (job.settled) {
    await keepSettledReply(database, { taskId: id, report: job.settled });
  }
  const fileId = randomUUID();
  if (job.file) {
    await createMadeFile(database, {
      id: fileId,
      conversationId,
      userId: identity.userId,
      market: "dev",
      taskId: id,
      kind: job.file.format === "png" ? "image" : "document",
      format: job.file.format,
      title: job.file.name,
      name: job.file.name,
      mediaType: mediaTypes[job.file.format],
      bytes: 3,
      blobKey: `made/${job.file.name}`,
      expiresAt: new Date(now + 86_400_000),
    });
  }
  if (job.handedBack) {
    await saveTaskReport(database, { taskId: id, report: job.handedBack });
  }
  // One at a time, so each is recorded after the one before it.
  await (job.evidence ?? []).reduce(
    (before, item) =>
      before.then(() => saveEvidence(database, { taskId: id, items: [item] })),
    Promise.resolve(true)
  );
  return { id, fileId };
}

/** A job whose code kept a file. */
type MadeJob = Job & { readonly file: NonNullable<Job["file"]> };

const nothing: WorkerReport = { claims: [], could_not_check: [] };

/**
 * The rubric, written before any result was read. A job whose code kept a file passes only where
 * (1) it ends done, never failed; (2) its file is sent; (3) the words never say "something
 * broke"; (4) none of the job's own claims reaches the words, since the judge kept none; and (5)
 * the words say plainly what was left out.
 */
async function expectArrived(id: string, job: MadeJob) {
  const task = await readTask(database, id);
  expect(task?.status).toBe("done");
  expect(out.order).toContain(job.file.name);
  const words = out.results.at(-1) ?? "";
  expect(words).not.toMatch(/something broke/u);
  for (const claim of job.settled?.claims ?? []) {
    expect(words).not.toContain(claim.text);
  }
  expect(words).toContain(
    `Here's what I worked out and checked on ${job.label}:`
  );
  // Either the rest as a whole, or the one figure our check held (QZ5, QC3), in row ANA1's words.
  expect(words).toMatch(
    /I left the rest of my answer out, because it didn't hold up when I checked it\.|One figure is left out because it came out differently when I worked it out again\./u
  );
}

describe("a made file always arrives (MDF1)", () => {
  it("a retry's empty hand-back: the settled reply is judged, the job is done and its workbook goes", async () => {
    const job: MadeJob = {
      name: "nominas",
      label: "Resumen de nóminas",
      settled: {
        claims: [
          {
            text: "La hoja tiene una fila por empleado y una fila de total con fórmulas",
            evidence: [],
          },
          { text: "El total de nóminas es 12.345,67 €", evidence: [] },
        ],
        could_not_check: [],
      },
      handedBack: nothing,
      file: { name: "nominas-octubre.xlsx", format: "xlsx" },
      retried: true,
    };
    const { id } = await codeJob(job);
    await concludeWorker(id, { canContinue: true });
    // The judge read our code's settled reply, not the relay's empty one. Row ANA1: the figure
    // nothing worked out again is no longer taken out before it, only never said as checked.
    expect(out.asked).toHaveLength(1);
    expect(out.asked[0]?.map(({ text }) => text)).toEqual([
      "La hoja tiene una fila por empleado y una fila de total con fórmulas",
      "El total de nóminas es 12.345,67 €",
    ]);
    await expectArrived(id, job);
  });

  it("a stopped run that kept a table: no reply to judge, and the CSV still goes", async () => {
    const job: MadeJob = {
      name: "lager",
      label: "Lagerbestand",
      settled: nothing,
      handedBack: nothing,
      file: { name: "lagerbestand.csv", format: "csv" },
      retried: true,
    };
    const { id } = await codeJob(job);
    await concludeWorker(id, { canContinue: false });
    expect(out.asked).toHaveLength(0);
    await expectArrived(id, job);
  });

  it("a chart picture it drew carries the words, ahead of anything else, when the relay hands back nothing", async () => {
    const job: MadeJob = {
      name: "kousui",
      label: "年間降水量グラフ",
      settled: {
        claims: [{ text: "年間降水量は1,530mmです", evidence: [] }],
        could_not_check: [],
      },
      handedBack: nothing,
      file: { name: "kousui.png", format: "png" },
      retried: true,
    };
    const { id } = await codeJob(job);
    await concludeWorker(id, { canContinue: true });
    const task = await readTask(database, id);
    expect(task?.status).toBe("done");
    expect(out.order[0]).toBe("kousui.png");
    expect(out.results.at(-1)).not.toMatch(/something broke|1,530/u);
  });

  it("a relay whose turn failed after the code kept a document: done, and the document goes", async () => {
    const job: MadeJob = {
      name: "minutes",
      label: "Board minutes",
      settled: {
        claims: [{ text: "The next review is on 3 March 2027", evidence: [] }],
        could_not_check: [],
      },
      file: { name: "board-minutes.docx", format: "docx" },
    };
    const { id } = await codeJob(job);
    await workerFailed(id, 1);
    // One result, said once.
    expect(out.results).toHaveLength(1);
    await expectArrived(id, job);
  });

  it("a relay that never handed back and has no retry left: the PDF still goes", async () => {
    const job: MadeJob = {
      name: "devis",
      label: "Devis cuisine",
      file: { name: "devis-cuisine.pdf", format: "pdf" },
      retried: true,
    };
    const { id } = await codeJob(job);
    await concludeWorker(id, { canContinue: true });
    // One result, said once.
    expect(out.results).toHaveLength(1);
    await expectArrived(id, job);
  });

  it("a worker whose process died after its code kept a deck: done, and the deck goes", async () => {
    const job: MadeJob = {
      name: "bikri",
      label: "बिक्री प्रस्तुति",
      settled: {
        claims: [{ text: "कुल बिक्री ₹2.5 करोड़ रही", evidence: [] }],
        could_not_check: [],
      },
      file: { name: "bikri.pptx", format: "pptx" },
      retried: true,
    };
    const { id } = await codeJob(job);
    const task = await readTask(database, id);
    if (!task) throw new Error("no task");
    await endFailedWorker(task, "worker_died");
    // One result, said once.
    expect(out.results).toHaveLength(1);
    await expectArrived(id, job);
  });
});

/** Our recompute's check of one figure, as check_results records it. */
function checkedFigure(
  call: string,
  value: string,
  verdict: "confirmed" | "mismatch",
  recomputed: string
): EvidenceItem {
  return {
    id: `fig-${call}`,
    kind: "execution",
    source: figureEvidenceSource,
    text: figureEvidenceText({
      figure: {
        id: "total",
        label: "Total dues",
        value,
        unit: "CAD",
        kind: "money",
        derivation: {
          file: "/workspace/projects/club/dues.csv",
          op: "sum",
          column: "paid",
          where: [],
        },
      },
      check: { verdict, recomputed, rows: 48 },
    }),
  };
}

describe("a file is never sent on a job's behalf where our check rejected its figure (CZ6)", () => {
  it("a job whose last check of its total came out other than our recompute: failed, and its workbook stays", async () => {
    const job: MadeJob = {
      name: "dues-wrong",
      label: "Club dues",
      settled: nothing,
      handedBack: nothing,
      file: { name: "club-dues.xlsx", format: "xlsx" },
      retried: true,
      evidence: [checkedFigure("a", "6240.00", "mismatch", "6195.00")],
    };
    const { id } = await codeJob(job);
    await concludeWorker(id, { canContinue: true });
    const task = await readTask(database, id);
    expect(task?.status).toBe("failed");
    expect(out.order).not.toContain("club-dues.xlsx");
  });

  it("a job that fixed its table and checked the total again: the later check stands, and the file goes", async () => {
    const job: MadeJob = {
      name: "dues-fixed",
      label: "Club dues fixed",
      settled: nothing,
      handedBack: nothing,
      file: { name: "club-dues-fixed.csv", format: "csv" },
      retried: true,
      evidence: [
        checkedFigure("a", "6240.00", "mismatch", "6195.00"),
        checkedFigure("b", "6195.00", "confirmed", "6195.00"),
      ],
    };
    const { id } = await codeJob(job);
    await concludeWorker(id, { canContinue: true });
    expect(out.order).toContain("club-dues-fixed.csv");
    await expectArrived(id, job);
  });
});

describe("something broke is said only where nothing was kept (HX86 stands)", () => {
  it("no settled reply and no file: failed, and they hear it did not finish", async () => {
    const { id } = await codeJob({
      name: "empty",
      label: "Fleet mileage",
      handedBack: nothing,
      retried: true,
    });
    await concludeWorker(id, { canContinue: true });
    const task = await readTask(database, id);
    expect(task?.status).toBe("failed");
    expect(task?.stopReason).toBe("worker_failed");
    expect(out.asked).toHaveLength(0);
    expect(out.results.at(-1)).toMatch(
      /Fleet mileage didn't finish because something broke on my side/u
    );
  });

  it("a file they asked to forget is never the reason to say it finished, nor sent", async () => {
    const { id, fileId } = await codeJob({
      name: "forgotten",
      label: "Clinic rota",
      settled: nothing,
      handedBack: nothing,
      file: { name: "rota.xlsx", format: "xlsx" },
      retried: true,
    });
    await database
      .update(madeFiles)
      .set({ forgottenAt: new Date() })
      .where(eq(madeFiles.id, fileId));
    await concludeWorker(id, { canContinue: true });
    const task = await readTask(database, id);
    expect(task?.status).toBe("failed");
    expect(out.order).not.toContain("rota.xlsx");
  });

  it("a turn that failed with nothing kept still ends failed", async () => {
    const { id } = await codeJob({ name: "nokept", label: "Tide table" });
    await workerFailed(id, 1);
    const task = await readTask(database, id);
    expect(task?.status).toBe("failed");
    expect(task?.stopReason).toBe("worker_failed");
  });
});
