/**
 * `check_results` with checks on the job's tables, on real SQL (PGlite with the tree's migrations;
 * CH-BALANCE-ANCHORED): each check worked out by our own code and put on the record, a figure from a
 * table whose check did not hold carried as held and held at the hand-back with the line that names
 * both readings, the provenance mark read from what `bring_file` recorded, and a figure's repeated
 * mismatch counted as the same failure again (`tool.repeat_failure`, carried from CJ4). The machine
 * is a stand-in with the sandbox's own read calls. Made-up people and figures.
 */
import { createHash, randomUUID } from "node:crypto";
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
import * as Database from "@db";
import { seedPrompts } from "@tests/helpers/prompts";
import {
  checkedTablesOf,
  heldTableLine,
  numbersAllConfirmed,
  resultsPath,
} from "@core/compute/figures";
import { workerKinds } from "@core/orchestration/kinds";
import type { MetricLabels } from "@core/ports/telemetry";
import { taskWorkerAuth } from "@agent/lib/orchestration/identity";
import { backgroundTasks } from "@db/schema/tasks";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { evidenceOfTask, readTask, saveEvidence } from "@db/services/tasks";

const points = vi.hoisted((): { name: string; labels: MetricLabels }[] => []);

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  const { seedRegistry } = await import("@tests/helpers/prompts");
  return {
    productionComposition: {
      // The real registry on its deployed seeds: why a figure backs no claim, as it is worded.
      get prompts() {
        return seedRegistry;
      },
      source: { effective: async () => ({ plane }) },
      meter: { flush: async () => undefined },
      telemetry: {
        metric: (name: string, _value: number, labels: MetricLabels) => {
          points.push({ name, labels });
        },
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
const { checkResults } =
  await import("@agent/subagents/code-agent/lib/results");
const { settleCodeReply } =
  await import("@agent/subagents/code-agent/lib/settle");
const { codeCompletionSchema } =
  await import("@agent/subagents/code-agent/lib/completion");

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
  points.length = 0;
});

async function codeJob(name: string) {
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
    status: "running",
    attempts: 1,
    label: "Statement review",
    request: "Review my statement",
    assignment: "Review the statement and total the spending.",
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

// Their statement as they sent it, and the table the job's code made from it.
const theirs = [
  "date,description,amount,balance",
  "2026-08-01,Google Workspace,-72.00,48178.00",
  "2026-08-01,Shell,-124.23,48053.77",
  "2026-08-02,Office rent,-1800.00,46253.77",
  "2026-08-03,Stripe payout,5000.00,51253.77",
].join("\n");
const made = (rent: string) =>
  [
    "row,month,spend,income,amount,balance,run",
    "1,2026-08,72.00,0.00,-72.00,48178.00,0",
    "2,2026-08,124.23,0.00,-124.23,48053.77,1",
    `3,2026-08,${rent.replace("-", "")},0.00,${rent},46253.77,2`,
    "4,2026-08,0.00,5000.00,5000.00,51253.77,3",
  ].join("\n");

const results = (spending: string) =>
  JSON.stringify({
    figures: [
      {
        id: "spending",
        label: "Spending in August",
        value: spending,
        unit: "USD",
        kind: "money",
        decimals: 2,
        derivation: {
          file: "/workspace/work/transactions.csv",
          op: "sum",
          column: "spend",
          where: [],
        },
      },
      {
        id: "money-in",
        label: "Money in, August",
        value: "5000.00",
        unit: "USD",
        kind: "money",
        decimals: 2,
        derivation: {
          file: "/workspace/in/statement.csv",
          op: "sum",
          column: "amount",
          where: [{ column: "description", equals: "Stripe payout" }],
        },
      },
    ],
    checks: [
      {
        check: "balance",
        file: "/workspace/work/transactions.csv",
        amount: "amount",
        balance: "balance",
        order: "run",
      },
    ],
  });

async function check(
  owner: Awaited<ReturnType<typeof codeJob>>,
  files: Readonly<Record<string, string>>,
  callId: string
) {
  return checkResults({
    session: { auth: owner.auth },
    callId,
    // SAFETY: the stand-in has every sandbox call the check makes.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The machine's read calls only.
    getSandbox: async () => machine(files) as never,
  });
}

describe("check_results with checks on the job's tables (CH-BALANCE-ANCHORED)", () => {
  it("holds every figure from a table whose balance does not run, however its sum came out, and marks their own file", async () => {
    const owner = await codeJob("broken-balance");
    // bring_file's record of their statement, as it writes it.
    await saveEvidence(database, {
      taskId: owner.row.id,
      items: [
        {
          id: "e1bring",
          kind: "file_readback",
          source: "bring_file",
          text: `Brought in their file statement.csv (a table, 1 KB) exactly as they sent it in the chat: sha256 ${createHash("sha256").update(theirs).digest("hex")}.`,
        },
      ],
    });
    // The rent misread as 1,080.00: the job's code summed what it read, so the sum is "right".
    const checked = await check(
      owner,
      {
        [resultsPath]: results("1276.23"),
        "/workspace/work/transactions.csv": made("-1080.00"),
        "/workspace/in/statement.csv": theirs,
      },
      "call-1"
    );
    expect(checked).toMatchObject({
      checked: true,
      figures: [
        {
          id: "spending",
          verdict: "confirmed",
          held_by: "balance",
          on_their_file: undefined,
        },
        { id: "money-in", verdict: "confirmed", on_their_file: true },
      ],
      checks: [
        {
          check: "balance",
          verdict: "breaks",
          at: 4,
          expected: "46973.77",
          stated: "46253.77",
        },
      ],
    });
    if (!checked.checked) throw new Error("not checked");
    const evidence = await evidenceOfTask(database, owner.row.id);
    expect(
      [...checkedTablesOf(evidence).values()].map(
        ({ outcome }) => outcome.verdict
      )
    ).toEqual(["breaks"]);
    const [spending, moneyIn] = checked.figures.map(
      ({ evidence_id }) => evidence_id ?? ""
    );
    const settled = await settleCodeReply(
      owner.auth,
      codeCompletionSchema.parse({
        status: "success",
        message: "Reviewed.",
        claims: [
          { text: "You spent $1,276.23 in August.", evidence: [spending] },
          { text: "$5,000.00 came in from Stripe.", evidence: [moneyIn] },
        ],
        could_not_check: [],
        made_files: [],
      })
    );
    expect(settled.claims.map(({ text }) => text)).toEqual([
      "$5,000.00 came in from Stripe.",
    ]);
    expect(settled.could_not_check).toEqual([heldTableLine]);
    expect(
      points
        .filter(({ name }) => name === "judge.held")
        .map(({ labels }) => labels.kind)
    ).toEqual(["conservation_failed"]);
  });

  it("lets the figures stand once the table is read right, and counts a figure's mismatch only when it comes again", async () => {
    const owner = await codeJob("read-right");
    const right = {
      [resultsPath]: results("1996.23"),
      "/workspace/work/transactions.csv": made("-1800.00"),
      "/workspace/in/statement.csv": theirs,
    };
    expect(await check(owner, right, "call-a")).toMatchObject({
      figures: [
        {
          id: "spending",
          verdict: "confirmed",
          held_by: undefined,
          on_their_file: undefined,
        },
        { id: "money-in", verdict: "confirmed" },
      ],
      checks: [{ check: "balance", verdict: "holds", rows: 4, unanchored: 1 }],
    });
    // The same figure wrong three times in a row: counted from the second, as 2 then 3.
    const wrong = { ...right, [resultsPath]: results("1999.99") };
    for (const callId of ["call-b", "call-c", "call-d"]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One check after another, as a job runs them.
      await check(owner, wrong, callId);
    }
    expect(
      points
        .filter(({ name }) => name === "tool.repeat_failure")
        .map(({ labels }) => ({ kind: labels.kind, state: labels.state }))
    ).toEqual([
      // Its own kind since B4X, the one name nobody foresaw that FG6 asked for (was `other`).
      { kind: "check_results", state: "2" },
      { kind: "check_results", state: "3" },
    ]);
  });
});

/**
 * A money figure of the results file: read back from the job's own audit table, or summed from
 * their statement's payout rows.
 */
function money(id: string, unit: string, file: string, value: string) {
  return {
    id,
    label: id,
    value,
    unit,
    kind: "money",
    decimals: 2,
    derivation: file.endsWith("audit.csv")
      ? { file, op: "first", column: "value", where: [] }
      : {
          file,
          op: "sum",
          column: "amount",
          where: [{ column: "description", equals: "Stripe payout" }],
        },
  };
}

/**
 * Their Stripe payout summed from their own statement as a figure of kind "other", with a unit of
 * its own where one is given (39's shape: "number").
 */
function payout(id: string, unit?: string) {
  const figure = {
    id,
    label: id,
    value: "5000",
    kind: "other",
    decimals: 0,
    derivation: {
      file: "/workspace/in/statement.csv",
      op: "sum",
      column: "amount",
      where: [{ column: "description", equals: "Stripe payout" }],
    },
  };
  return unit === undefined ? figure : { ...figure, unit };
}

/**
 * Lane P step P2 (decision SXS2-P2-8): `check_results` says of each figure whether a claim can stand
 * on it, and why not where the agent can put it right. The acceptance run's invoice job (39) typed its
 * corrected total into a table of its own and was told "confirmed", and no claim could stand on it.
 */
describe("check_results says whether each figure can back a claim, and why not (SXS2-P2-8)", () => {
  it("backs a figure worked out from their file, and tells a typed table and money with no currency's code apart", async () => {
    const owner = await codeJob("backing");
    await saveEvidence(database, {
      taskId: owner.row.id,
      items: [
        {
          id: "e1bring",
          kind: "file_readback",
          source: "bring_file",
          text: `Brought in their file statement.csv (a table, 1 KB) exactly as they sent it in the chat: sha256 ${createHash("sha256").update(theirs).digest("hex")}.`,
        },
      ],
    });
    const checked = await check(
      owner,
      {
        [resultsPath]: JSON.stringify({
          figures: [
            money(
              "from-their-file",
              "USD",
              "/workspace/in/statement.csv",
              "5000.00"
            ),
            money("typed-total", "USD", "/workspace/work/audit.csv", "7257.00"),
            money(
              "no-currency",
              "number",
              "/workspace/in/statement.csv",
              "5000.00"
            ),
          ],
          checks: [],
        }),
        "/workspace/in/statement.csv": theirs,
        "/workspace/work/audit.csv": "label,value\nCorrected total,7257.00",
      },
      "call-backing"
    );
    if (!checked.checked) throw new Error("not checked");
    const typed = seedPrompts.text("note/figure.typed-table").text;
    const noCode = seedPrompts.text("note/figure.no-currency").text;
    expect(
      checked.figures.map(({ id, verdict, backs_a_claim, why_not }) => ({
        id,
        verdict,
        backs_a_claim,
        why_not,
      }))
    ).toEqual([
      {
        id: "from-their-file",
        verdict: "confirmed",
        backs_a_claim: true,
        why_not: undefined,
      },
      {
        id: "typed-total",
        verdict: "confirmed",
        backs_a_claim: false,
        why_not: typed,
      },
      {
        id: "no-currency",
        verdict: "confirmed",
        backs_a_claim: false,
        why_not: noCode,
      },
    ]);
    expect(typed).toMatch(/table your own code wrote/u);
  });

  // The step's cold check (decision SXS2-P2-13): the acceptance run's own shape (39), a total worked
  // out from their file as kind "other" with the unit "number", was told it backed a claim, and no
  // claim as people write it stood on it.
  it("tells a figure with a unit of its own that only a claim writing that unit stands on it, as the hand-back reads each claim", async () => {
    const owner = await codeJob("unit-of-its-own");
    await saveEvidence(database, {
      taskId: owner.row.id,
      items: [
        {
          id: "e1bring",
          kind: "file_readback",
          source: "bring_file",
          text: `Brought in their file statement.csv (a table, 1 KB) exactly as they sent it in the chat: sha256 ${createHash("sha256").update(theirs).digest("hex")}.`,
        },
      ],
    });
    const checked = await check(
      owner,
      {
        [resultsPath]: JSON.stringify({
          figures: [payout("as-number", "number"), payout("plain")],
          checks: [],
        }),
        "/workspace/in/statement.csv": theirs,
      },
      "call-units"
    );
    if (!checked.checked) throw new Error("not checked");
    const unitWritten = seedPrompts.text("note/figure.unit-written").text;
    expect(
      checked.figures.map(({ id, verdict, backs_a_claim, why_not }) => ({
        id,
        verdict,
        backs_a_claim,
        why_not,
      }))
    ).toEqual([
      {
        id: "as-number",
        verdict: "confirmed",
        backs_a_claim: false,
        why_not: unitWritten,
      },
      {
        id: "plain",
        verdict: "confirmed",
        backs_a_claim: true,
        why_not: undefined,
      },
    ]);
    expect(unitWritten).toMatch(/never an amount of money/u);
    // As the hand-back reads a claim on each alone: none as people write it stands on the first.
    const record = await evidenceOfTask(database, owner.row.id);
    const onlyFigure = (id: string) => {
      const evidenceId = checked.figures.find(
        (one) => one.id === id
      )?.evidence_id;
      return record.filter(
        (item) => item.source === "bring_file" || item.id === evidenceId
      );
    };
    for (const claim of [
      "$5,000 came in from Stripe.",
      "USD 5,000 came in from Stripe.",
      "5,000 came in from Stripe.",
    ]) {
      expect(numbersAllConfirmed(claim, onlyFigure("as-number"))).toBe(false);
    }
    expect(
      numbersAllConfirmed("5,000 came in from Stripe.", onlyFigure("plain"))
    ).toBe(true);
  });
});
