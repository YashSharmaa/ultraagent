/**
 * CH-PARTIAL-DELIVERY on real SQL (PGlite with the tree's schema; decision RW5; coding-harness review
 * area 3a): a code job stopped on its budget, its steps or its deadline, or one whose words nothing
 * backed, still sends what code checked. Its kept files go after the words, and each figure our
 * recompute confirmed goes as its label and value only once the judge, asked about that figure
 * alone, kept the label. Never the job's own claims, never a figure the recompute did not confirm,
 * and none at all when the judge could not judge. Each is said as their money is written (CMA3: "A
 * figure reaches a person in plain words, its value as their money is written, never under a label
 * written as a variable"), so "₹4,050", not "4050.00 INR". The judge is stood in for at its own boundary,
 * since it asks a model. Made-up people, files and figures only.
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
import { figureEvidenceSource, heldNumberLine } from "@core/compute/figures";
import { workerKinds } from "@core/orchestration/kinds";
import type { TaskStopReason } from "@core/orchestration/task";
import type { WorkerClaim } from "@core/orchestration/report";
import { backgroundTasks } from "@db/schema/tasks";
import { createMadeFile } from "@db/services/files";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { moveTask, saveEvidence, saveTaskReport } from "@db/services/tasks";
import { applyTreeSchema } from "@tests/helpers/living-world";

interface Heard {
  readonly results: string[];
  readonly order: string[];
  /** Each question put to the judge: the claims, and the evidence each cites. */
  readonly asked: { claims: readonly WorkerClaim[] }[];
  /** What the judge keeps: a label it reads as wrong is held. */
  holds: RegExp | undefined;
  /** The judge could not judge, and everything came back marked. */
  unable: boolean;
  database?: ReturnType<typeof drizzle>;
}

const out = vi.hoisted((): Heard => ({
  results: [],
  order: [],
  asked: [],
  holds: undefined,
  unable: false,
}));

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
vi.mock("@agent/lib/messaging/proactive", () => ({
  deliverWorkResult: async (input: {
    text: string;
    beforeText?: () => Promise<void>;
  }) => {
    if (input.beforeText) await input.beforeText();
    out.results.push(input.text);
    out.order.push("words");
    return { outcome: "sent" };
  },
}));
vi.mock("@agent/lib/orchestration/judge", () => ({
  judgeResult: async (input: { claims: readonly WorkerClaim[] }) => {
    out.asked.push({ claims: input.claims });
    const kept = input.claims.filter(
      (claim) => out.holds === undefined || !out.holds.test(claim.text)
    );
    return {
      action: kept.length === 0 ? "honest" : "deliver",
      verdict: kept.length === input.claims.length ? "pass" : "partial",
      kept,
      hedged: [],
      droppedCount: input.claims.length - kept.length,
      marked: out.unable,
      incomplete: false,
    };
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
const { deliverIfFinished } = await import("@agent/lib/orchestration/fan-in");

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
  out.holds = undefined;
  out.unable = false;
});

/** The words first, then both kept files, in the order they were made (same-millisecond ties by id). */
function expectFilesAfterWords() {
  expect(out.order[0]).toBe("words");
  expect(out.order.slice(1).toSorted()).toEqual([
    "by-category.csv",
    "by-month.xlsx",
  ]);
}

/** A figure the job's code wrote, with what our own recompute made of it, as `check_results` keeps it. */
function checkedFigure(input: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly unit?: string;
  readonly verdict?: "confirmed" | "mismatch";
  /** A check on its table that did not hold (CH-BALANCE-ANCHORED). */
  readonly tableBroke?: true;
}) {
  // Only a figure on a table whose check broke carries that check.
  const tableChecks = input.tableBroke
    ? [{ check: "balance", verdict: "breaks" }]
    : undefined;
  return {
    id: input.id,
    kind: "execution" as const,
    source: figureEvidenceSource,
    text: JSON.stringify({
      figure: {
        id: input.id,
        label: input.label,
        value: input.value,
        unit: input.unit,
        kind: "money",
        derivation: {
          file: "/workspace/in/statement.csv",
          op: "sum",
          column: "amount",
          where: [],
        },
      },
      check: {
        verdict: input.verdict ?? "confirmed",
        recomputed: input.value,
        rows: 412,
      },
      tableChecks,
    }),
  };
}

/** A code job that stopped as given, with two kept files, three confirmed figures and one that was not. */
async function codeJob(
  name: string,
  end:
    | { readonly stop: TaskStopReason; readonly empty?: true }
    | { readonly unbacked: true; readonly held?: true }
) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: `coder-${name}`,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `coder-${name}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${name}`,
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
    originTurnKey: `turn-${name}`,
    kind: "code",
    label: "Statement check",
    request: "total my card statement by category",
    assignment: "Total the spend in their card statement by category.",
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
  if (!("stop" in end && end.empty === true)) {
    await saveEvidence(database, {
      taskId: id,
      items: [
        checkedFigure({
          id: "f-food",
          label: "Total food spend",
          value: "4050.00",
          unit: "INR",
        }),
        checkedFigure({
          id: "f-travel",
          label: "Total travel spend",
          value: "1200.50",
          unit: "INR",
        }),
        checkedFigure({
          id: "f-rent",
          label: "Rent paid",
          value: "25000.00",
          unit: "INR",
        }),
        // The same figure checked twice is said once, and one under a label written as a
        // variable is never said (CMA3).
        checkedFigure({
          id: "f-rent-again",
          label: "Rent paid",
          value: "25000.00",
          unit: "INR",
        }),
        checkedFigure({
          id: "f-raw",
          label: "rent_y2",
          value: "26000.00",
          unit: "INR",
        }),
        checkedFigure({
          id: "f-wrong",
          label: "Total refunds",
          value: "999.00",
          unit: "INR",
          verdict: "mismatch",
        }),
        // Confirmed by the recompute, on a table whose balance does not run: never sent.
        checkedFigure({
          id: "f-unbalanced",
          label: "Total fees",
          value: "310.00",
          unit: "INR",
          tableBroke: true,
        }),
      ],
    });
    for (const [file, format] of [
      ["by-category.csv", "csv"],
      ["by-month.xlsx", "xlsx"],
    ] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Two files, in order.
      await createMadeFile(database, {
        id: randomUUID(),
        conversationId,
        userId: identity.userId,
        market: "dev",
        taskId: id,
        kind: "document",
        format,
        title: file,
        name: file,
        mediaType:
          format === "csv"
            ? "text/csv"
            : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        bytes: 3,
        blobKey: `made/${file}`,
        expiresAt: new Date(now + 86_400_000),
      });
    }
  }
  if ("stop" in end) {
    // Its relay was refused at the limit: no report, nothing judged.
    await moveTask(database, {
      taskId: id,
      to: "failed",
      now,
      stopReason: end.stop,
    });
  } else {
    await saveTaskReport(database, {
      taskId: id,
      report: {
        claims: [
          { text: "Food was the biggest spend at about 4,000", evidence: [] },
        ],
        could_not_check: [],
      },
    });
    await moveTask(database, { taskId: id, to: "judging", now });
    await moveTask(database, {
      taskId: id,
      to: "done",
      now,
      verdict: "fail",
      judged: {
        kept: [],
        hedged: [],
        marked: false,
        incomplete: false,
        couldNotCheck: "held" in end ? [heldNumberLine] : [],
        honest: true,
      },
    });
  }
  return id;
}

describe("a code job stopped short still sends what code checked (CH-PARTIAL-DELIVERY)", () => {
  it("stopped on its budget with 2 kept files and 3 confirmed figures: both go, each label judged, no claim text", async () => {
    const id = await codeJob("budget", { stop: "budget" });
    await deliverIfFinished(id);
    const text = out.results[0] ?? "";
    expect(text.split("\n")).toEqual([
      "I hit my limit on Statement check before I could finish. Here's what I'd worked out and checked:",
      "Total food spend: ₹4,050",
      "Total travel spend: ₹1,200.50",
      "Rent paid: ₹25,000",
    ]);
    // Each confirmed figure was put to the judge as its own claim, citing its own figure only.
    expect(out.asked).toHaveLength(1);
    expect(out.asked[0]?.claims).toEqual([
      { text: "Total food spend: ₹4,050", evidence: ["f-food"] },
      { text: "Total travel spend: ₹1,200.50", evidence: ["f-travel"] },
      { text: "Rent paid: ₹25,000", evidence: ["f-rent"] },
    ]);
    // The figure the recompute did not confirm never goes, nor one whose table does not add up
    // (CH-BALANCE-ANCHORED), and nor does anything the model said.
    expect(text).not.toMatch(/refunds|999|fees|310/u);
    expect(text).not.toMatch(/rent_y2|26000|26,000/u);
    // The files follow the words.
    expectFilesAfterWords();
  });

  it("stopped on its deadline or its steps: the same, said as out of time", async () => {
    for (const stop of ["deadline", "steps"] as const) {
      out.results.length = 0;
      // oxlint-disable-next-line eslint/no-await-in-loop -- One job after another.
      const id = await codeJob(`limit-${stop}`, { stop });
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await deliverIfFinished(id);
      expect(out.results[0]).toMatch(
        /^Statement check ran out of time before I could finish\. Here's what I'd worked out and checked:\nTotal food spend: ₹4,050/u
      );
    }
  });

  it("finished with nothing backed: its figures and files, and never its own claim", async () => {
    const id = await codeJob("unbacked", { unbacked: true });
    await deliverIfFinished(id);
    const text = out.results[0] ?? "";
    expect(text).toMatch(
      /^Here's what I worked out and checked on Statement check:/u
    );
    expect(text).not.toMatch(/couldn't back up everything/u);
    expect(text).toContain("Rent paid: ₹25,000");
    // What was left out is said in one plain line, never in silence (QZ5). Row ANA1: the judge kept
    // none and carried none on as unconfirmed, so the rest was found wrong, and the line says so.
    expect(
      text.split("\n").filter((line) => line.includes("left the rest"))
    ).toEqual([
      "I left the rest of my answer out, because it didn't hold up when I checked it.",
    ]);
    expect(text).not.toMatch(/biggest spend|about 4,000/u);
    expectFilesAfterWords();
  });

  it("finished with a figure held: what was checked, then the figures our check held, by name, in one plain line (QC3, OF2)", async () => {
    const id = await codeJob("unbacked-held", { unbacked: true, held: true });
    await deliverIfFinished(id);
    const text = out.results[0] ?? "";
    expect(text).toMatch(
      /^Here's what I worked out and checked on Statement check:\n/u
    );
    expect(text).toContain("Rent paid: ₹25,000");
    // The refunds figure our recompute worked out otherwise, and the fees on a table that does not
    // add up: both are named, never their values (OF2), each with the reason that is true of it.
    // Row ANA4: "a cited figure our recompute worked out otherwise ... a table check that breaks"
    // is what was found wrong, and "`figureLeftOut` reads ... because it came out differently when
    // I worked it out again", so neither is said as one we could not check (JM1).
    expect(
      text.split("\n").filter((line) => line.includes("left out"))
    ).toEqual([
      "I left out Total refunds because it came out differently when I worked it out again.",
      "I left out Total fees because the rows it came from don't add up to the file's own total, either in the file or in how I read it.",
    ]);
    expect(text).not.toMatch(
      /couldn't back up|Couldn't confirm|left the rest/u
    );
  });

  it("leaves out a figure whose label the judge held, and every figure when the judge could not judge", async () => {
    out.holds = /travel/u;
    const held = await codeJob("held", { stop: "budget" });
    await deliverIfFinished(held);
    expect(out.results[0]).not.toContain("travel");
    expect(out.results[0]).toContain("Total food spend: ₹4,050");
    out.results.length = 0;
    out.order.length = 0;
    out.holds = undefined;
    out.unable = true;
    const unjudged = await codeJob("unjudged", { stop: "budget" });
    await deliverIfFinished(unjudged);
    // The files still go. Row ANA1: nobody could read the labels, so each figure our recompute
    // confirmed is said with the marker, never as checked.
    expect(out.results[0]).toMatch(
      /^I hit my limit on Statement check before I could finish\. Here's what I'd worked out and checked:\nTotal food spend: ₹4,050[^]*I couldn't double-check all of this a second way/u
    );
    expectFilesAfterWords();
  });

  it("with no file and no figure, it is said as before: the honest line", async () => {
    const id = await codeJob("empty", { stop: "budget", empty: true });
    await deliverIfFinished(id);
    expect(out.results[0]).toBe(
      "I hit my limit on Statement check, so I stopped there and have nothing I can stand behind."
    );
    expect(out.asked).toHaveLength(0);
  });
});
