/**
 * CH-REPEAT-COUNT's count on real SQL (coding-harness review area 8, amended; consolidated plan 3.4
 * BG3-X; decision CJ4): a command or a Python cell that fails the way it failed before in the same
 * job is counted, by how many times, from the job's own run records. The tools run for real
 * (`bash` through eve's own `bash`, `python_session` through its own client protocol) on a machine
 * faked at eve's sandbox seam, and write their records to a code job's evidence on PGlite with the
 * tree's migrations. The note that would act on the count waits for the counts (section 4).
 *
 * Pass: 6 repeats of one failure are counted as 2, 3, then 4 to 6 three times, with a different
 * failure and a success between them changing nothing; and 20 pairs of near-identical but different
 * failures are kept apart. Made-up commands and errors only.
 *
 * Beside it, the two other counts this builder's rows emit from the same code paths: each code
 * tool's result length against the cut (`tool.output`, CH-VERDICT-FIRST), and each claim the
 * figures hold, by why (`judge.held`, CH-NUMERAL-CITED), from `run_code`'s settle step.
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
import * as Database from "@db";
import { workerKinds } from "@core/orchestration/kinds";
import type { MetricLabels } from "@core/ports/telemetry";
import type { SessionReply } from "@agent/lib/compute/workspace/session";
import { taskWorkerAuth } from "@agent/lib/orchestration/identity";
import { runRecordText } from "@agent/subagents/code-agent/lib/runs";
import { backgroundTasks } from "@db/schema/tasks";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { evidenceOfTask, readTask, saveEvidence } from "@db/services/tasks";
import {
  figureEvidenceSource,
  figureEvidenceText,
} from "@core/compute/figures";
import { fakeMachine, onMachine } from "@tests/helpers/fake-machine";
import { toolContextFor } from "@tests/helpers/tool-context";

const points = vi.hoisted((): { name: string; labels: MetricLabels }[] => []);

vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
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
const { default: bashTool } =
  await import("@agent/subagents/code-agent/tools/bash");
const { default: pythonTool } =
  await import("@agent/subagents/code-agent/tools/python_session");
const { cellFailureKey, commandFailureKey } =
  await import("@core/compute/repeat-failure");
const { settleCodeReply } =
  await import("@agent/subagents/code-agent/lib/settle");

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

const encoder = new TextEncoder();
function stream(text: string) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (text !== "") controller.enqueue(encoder.encode(text));
      controller.close();
    },
  });
}

/** A machine whose next process prints this and exits with this: a command, or the cell client. */
function machineOf(
  process: () => { stdout: string; stderr: string; exitCode: number }
) {
  const machine = fakeMachine();
  return {
    ...machine,
    sandbox: {
      ...machine.sandbox,
      spawn: () => {
        const next = process();
        return Promise.resolve({
          stdin: new WritableStream<Uint8Array>(),
          stdout: stream(next.stdout),
          stderr: stream(next.stderr),
          wait: () => Promise.resolve({ exitCode: next.exitCode }),
          kill: () => Promise.resolve(),
        });
      },
    },
  };
}

let calls = 0;
async function runCommand(
  job: Awaited<ReturnType<typeof codeJob>>,
  commandLine: string,
  printed: { stdout?: string; stderr?: string; exitCode: number }
) {
  calls += 1;
  const machine = machineOf(() => ({
    stdout: printed.stdout ?? "",
    stderr: printed.stderr ?? "",
    exitCode: printed.exitCode,
  }));
  const context = onMachine(
    toolContextFor({
      auth: job.auth,
      callId: `call-bash-${String(calls)}`,
      toolName: "bash",
    }),
    machine
  );
  const result = await bashTool.execute({ command: commandLine }, context);
  if (Symbol.asyncIterator in result) throw new Error("a stream of results");
  return result;
}

async function runCell(
  job: Awaited<ReturnType<typeof codeJob>>,
  code: string,
  reply: SessionReply
) {
  calls += 1;
  const machine = machineOf(() => ({
    stdout: `${JSON.stringify({ kernel: "running", seconds: 0.2, ...reply })}\n`,
    stderr: "",
    exitCode: 0,
  }));
  const context = onMachine(
    toolContextFor({
      auth: job.auth,
      callId: `call-cell-${String(calls)}`,
      toolName: "python_session",
    }),
    machine
  );
  const result = await pythonTool.execute({ code }, context);
  if (Symbol.asyncIterator in result) throw new Error("a stream of results");
  return result;
}

/** A cell that fails on line 3 with a key whose only difference is its digits. */
function cellTraceback(attempt: number) {
  return `Traceback (most recent call last):\n  File "<cell>", line 3, in <module>\nKeyError: 'amount_${String(attempt)}x'\n`;
}

/** A finished command's record, as the bash wrapper writes it for the judge. */
function command(text: string, stderr: string, exitCode = 1) {
  return runRecordText(
    text,
    { status: "completed", exitCode, stdout: "", stderr, truncated: false },
    800
  );
}

/** Output of about `chars` characters in lines of 50, as a script prints it. */
function lines(chars: number) {
  return `${"x".repeat(49)}\n`.repeat(Math.ceil(chars / 50));
}

const counted = () =>
  points
    .filter(({ name }) => name === "tool.repeat_failure")
    .map(({ labels }) => `${String(labels.kind)}:${String(labels.state)}`);

const keyError = (key: string, line: number) =>
  `Traceback (most recent call last):\n  File "/workspace/projects/statement/run.py", line ${String(line)}, in <module>\n    total = rows[${JSON.stringify(key)}].sum()\nKeyError: '${key}'\n`;

describe("CH-REPEAT-COUNT: the same failure again, counted", () => {
  it("counts 6 repeats of one command's failure as 2, 3, then 4 to 6, whatever runs between", async () => {
    const job = await codeJob("repeat-bash");
    const failing = "python3 /workspace/projects/statement/run.py --month 4";
    /* oxlint-disable eslint/no-await-in-loop -- Runs in order: each count reads the records written before it. */
    for (let attempt = 1; attempt <= 6; attempt += 1) {
      // The model changes an argument each time; the failure is the same one.
      await runCommand(job, failing.replace("4", String(attempt)), {
        stdout: `read ${String(1200 + attempt)} rows\n`,
        stderr: keyError("amount", 40 + attempt),
        exitCode: 1,
      });
      if (attempt === 2) {
        // Another failure and a success between the repeats count nothing of their own.
        await runCommand(job, "cat /workspace/in/missing.csv", {
          stderr: "cat: /workspace/in/missing.csv: No such file or directory\n",
          exitCode: 1,
        });
        await runCommand(job, "head -3 /workspace/in/statement.csv", {
          stdout: "date,amount\n2026-04-01,120.50\n",
          exitCode: 0,
        });
      }
    }
    /* oxlint-enable eslint/no-await-in-loop */
    expect(counted()).toEqual([
      "bash:2",
      "bash:3",
      "bash:4_6",
      "bash:4_6",
      "bash:4_6",
    ]);
    // A seventh is past six.
    await runCommand(job, failing, {
      stderr: keyError("amount", 47),
      exitCode: 1,
    });
    expect(counted().at(-1)).toBe("bash:gt_6");
  });

  it("counts 6 repeats of one cell's failure the same way", async () => {
    const job = await codeJob("repeat-cell");
    /* oxlint-disable eslint/no-await-in-loop -- Runs in order: each count reads the records written before it. */
    for (let attempt = 1; attempt <= 6; attempt += 1) {
      await runCell(job, `df["amount_${String(attempt)}x"].sum()`, {
        ok: false,
        error: cellTraceback(attempt),
      });
    }
    /* oxlint-enable eslint/no-await-in-loop */
    expect(counted()).toEqual([
      "python_session:2",
      "python_session:3",
      "python_session:4_6",
      "python_session:4_6",
      "python_session:4_6",
    ]);
    // Each count is a code and a bucket: nothing of the cell, its error or its file.
    for (const { labels } of points.filter(
      ({ name }) => name === "tool.repeat_failure"
    )) {
      expect(Object.keys(labels).toSorted()).toEqual([
        "kind",
        "market",
        "state",
      ]);
    }
  });

  it("keeps 20 near-identical failures apart, pair by pair, from the records the tools write", async () => {
    const job = await codeJob("repeat-pairs");
    const commandPairs: [string, string][] = [
      [
        command("python3 run.py", "KeyError: 'amount'", 1),
        command("python3 run.py", "KeyError: 'amount'", 2),
      ],
      [
        command("python3 run.py", "KeyError: 'amount'"),
        command("python3 run.py", "KeyError: 'amounts'"),
      ],
      [
        command(
          "python3 run.py",
          "FileNotFoundError: [Errno 2] No such file or directory: 'in/a.csv'"
        ),
        command(
          "python3 run.py",
          "FileNotFoundError: [Errno 2] No such file or directory: 'in/b.csv'"
        ),
      ],
      [
        command("python3 run.py", "KeyError: 'amount'"),
        command("python run.py", "KeyError: 'amount'"),
      ],
      [
        command(
          "python3 run.py",
          "ModuleNotFoundError: No module named 'polars'"
        ),
        command(
          "python3 run.py",
          "ModuleNotFoundError: No module named 'pyarrow'"
        ),
      ],
      [
        command(
          "python3 run.py",
          "ValueError: could not convert string to float: 'abc'"
        ),
        command(
          "python3 run.py",
          "ValueError: could not convert string to float: 'n/a'"
        ),
      ],
      [
        command(
          "python3 run.py",
          "TypeError: unsupported operand type(s) for +: 'int' and 'str'"
        ),
        command(
          "python3 run.py",
          "TypeError: unsupported operand type(s) for +: 'float' and 'str'"
        ),
      ],
      [
        command("bash run.sh", "run.sh: line 4: jq: command not found", 127),
        command("bash run.sh", "run.sh: line 4: yq: command not found", 127),
      ],
      [
        command("cat in/x.csv", "cat: in/x.csv: No such file or directory"),
        command("cat in/y.csv", "cat: in/y.csv: No such file or directory"),
      ],
      [
        command(
          "node merge.js",
          "Error: ENOENT: no such file or directory, open 'a.json'"
        ),
        command(
          "node merge.js",
          "Error: ENOENT: no such file or directory, open 'b.json'"
        ),
      ],
      [
        command("python3 run.py", "SyntaxError: invalid syntax"),
        command("python3 run.py", "SyntaxError: unexpected EOF while parsing"),
      ],
      [
        command("python3 run.py", "IndexError: list index out of range"),
        command("python3 run.py", "IndexError: string index out of range"),
      ],
      [
        command(
          "sandbox-recalc out/book.xlsx",
          "error: sheet 'Summary' not found"
        ),
        command(
          "sandbox-recalc out/book.xlsx",
          "error: sheet 'Totals' not found"
        ),
      ],
      [
        command("python3 run.py", "Killed", 137),
        command("python3 run.py", "Killed", 143),
      ],
    ];
    for (const [first, second] of commandPairs) {
      const [a, b] = [commandFailureKey(first), commandFailureKey(second)];
      expect(a).toBeDefined();
      expect(b).toBeDefined();
      expect(a, `${first}\n---\n${second}`).not.toBe(b);
    }

    const cellPairs: [SessionReply, SessionReply][] = [
      [
        {
          ok: false,
          error:
            "Traceback (most recent call last):\n  File \"<cell>\", line 3, in <module>\nKeyError: 'amount'",
        },
        {
          ok: false,
          error:
            "Traceback (most recent call last):\n  File \"<cell>\", line 4, in <module>\nKeyError: 'amount'",
        },
      ],
      [
        {
          ok: false,
          error:
            "Traceback (most recent call last):\n  File \"<cell>\", line 6, in <module>\nKeyError: 'date'",
        },
        {
          ok: false,
          error:
            "Traceback (most recent call last):\n  File \"<cell>\", line 6, in <module>\nKeyError: 'dates'",
        },
      ],
      [
        {
          ok: false,
          error:
            'Traceback (most recent call last):\n  File "<cell>", line 2, in <module>\nZeroDivisionError: division by zero',
        },
        {
          ok: false,
          error:
            'Traceback (most recent call last):\n  File "<cell>", line 2, in <module>\nValueError: math domain error',
        },
      ],
      [
        { ok: false, error: "timeout" },
        { ok: false, error: "interrupted" },
      ],
      [
        {
          ok: false,
          error:
            "Traceback (most recent call last):\n  File \"<cell>\", line 1, in <module>\nNameError: name 'df' is not defined",
        },
        {
          ok: false,
          error:
            "Traceback (most recent call last):\n  File \"<cell>\", line 1, in <module>\nNameError: name 'frame' is not defined",
        },
      ],
      [
        {
          ok: false,
          error:
            "Traceback (most recent call last):\n  File \"<cell>\", line 5, in <module>\nAttributeError: 'DataFrame' object has no attribute 'amout'",
        },
        {
          ok: false,
          error:
            "Traceback (most recent call last):\n  File \"<cell>\", line 5, in <module>\nAttributeError: 'Series' object has no attribute 'amout'",
        },
      ],
    ];
    /* oxlint-disable eslint/no-await-in-loop -- Runs in order: each count reads the records written before it. */
    for (const [first, second] of cellPairs) {
      await runCell(job, "x = 1", first);
      await runCell(job, "x = 2", second);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    const cells = (await evidenceOfTask(database, job.row.id)).filter(
      ({ source }) => source === "python_session"
    );
    expect(cells).toHaveLength(12);
    for (let pair = 0; pair < 6; pair += 1) {
      const [a, b] = [
        cellFailureKey(cells[pair * 2]?.text ?? ""),
        cellFailureKey(cells[pair * 2 + 1]?.text ?? ""),
      ];
      expect(a).toBeDefined();
      expect(b).toBeDefined();
      expect(a, `cell pair ${String(pair + 1)}`).not.toBe(b);
    }
    expect(commandPairs.length + cellPairs.length).toBe(20);
    // Kept apart, and none of them counted as a repeat of another.
    expect(counted()).toEqual([]);
  });

  it("reads a run's own failure the same way it was written: a digit is not a different failure", () => {
    const record = (stderr: string) =>
      command("python3 run.py --month 4", stderr);
    expect(commandFailureKey(record("KeyError: 'row 12'"))).toBe(
      commandFailureKey(record("KeyError: 'row 913'"))
    );
    expect(
      commandFailureKey(
        runRecordText(
          "python3 run.py",
          {
            status: "completed",
            exitCode: 0,
            stdout: "ok",
            stderr: "",
            truncated: false,
          },
          10
        )
      )
    ).toBeUndefined();
  });
});

// The outside review of 7 December, Part C 1 (ONP4): a Python cell that failed at the name lookup
// went on the record as an ordinary cell, so a claim citing it stood and reached a person. It is
// now a run that failed for want of the network, as a command's is, and the model is told so.
describe("a Python cell on a machine with no network (ONP4)", () => {
  it("records a cell the resolver refused as offline, and tells the model our words", async () => {
    const job = await codeJob("cell-offline");
    const result = await runCell(job, "requests.get(url)", {
      ok: false,
      error:
        "ConnectionError: HTTPSConnectionPool: Failed to resolve 'www.example-news.test' ([Errno -3] Temporary failure in name resolution)",
    });
    const record = (await evidenceOfTask(database, job.row.id)).find(
      (item) => item.kind === "execution"
    );
    expect(record?.source).toBe("bash.no_network");
    expect(record?.text).toContain("It needed the network");
    const shown = await pythonTool.toModelOutput?.(result);
    expect(JSON.stringify(shown)).toContain("bring_page_file");
  });

  it("records an ordinary failed cell as a cell", async () => {
    const job = await codeJob("cell-keyerror");
    const result = await runCell(job, "df['amount']", {
      ok: false,
      error: cellTraceback(1),
    });
    const record = (await evidenceOfTask(database, job.row.id)).find(
      (item) => item.kind === "execution"
    );
    expect(record?.source).toBe("python_session");
    const shown = await pythonTool.toModelOutput?.(result);
    expect(JSON.stringify(shown)).not.toContain("bring_page_file");
  });
});

describe("each code tool's result counted against the cut (tool.output)", () => {
  it("buckets a command's output and a cell's at 24,000 and 31,000 characters", async () => {
    const job = await codeJob("output-lengths");
    // Lines, as a script prints them: eve cuts any one line at 2,000 characters itself.
    /* oxlint-disable eslint/no-await-in-loop -- Runs in order: each count reads the records written before it. */
    for (const chars of [100, 25_000, 40_000]) {
      await runCommand(job, "python3 run.py", {
        stdout: lines(chars),
        exitCode: 0,
      });
    }
    /* oxlint-enable eslint/no-await-in-loop */
    await runCell(job, "df.describe()", {
      ok: true,
      stdout: "y".repeat(24_000),
      stderr: "z".repeat(24_000),
    });
    expect(
      points
        .filter(({ name }) => name === "tool.output")
        .map(({ labels }) => `${String(labels.kind)}:${String(labels.class)}`)
    ).toEqual([
      "bash:le_24k",
      "bash:le_31k",
      "bash:gt_31k",
      "python_session:gt_31k",
    ]);
  });
});

describe("each claim the figures hold, counted by why (judge.held)", () => {
  it("counts the settle step's holds with their codes, and nothing of the claims", async () => {
    const job = await codeJob("held-claims");
    await saveEvidence(database, {
      taskId: job.row.id,
      items: [
        {
          id: "fig-food",
          kind: "execution",
          source: figureEvidenceSource,
          text: figureEvidenceText({
            figure: {
              id: "food",
              label: "Food in October",
              value: "4050.37",
              unit: "INR",
              kind: "money",
              derivation: {
                file: "/workspace/work/t.csv",
                op: "sum",
                column: "amount",
                where: [],
              },
            },
            check: { verdict: "confirmed", recomputed: "4050.37", rows: 31 },
          }),
        },
      ],
    });
    const reply = await settleCodeReply(job.auth, {
      status: "success",
      message: "Totalled October.",
      claims: [
        { text: "Food came to ₹4,050.37 in October.", evidence: ["fig-food"] },
        { text: "Food came to 4,500 in October.", evidence: ["fig-food"] },
        { text: "The statement has 412 rows.", evidence: [] },
      ],
      could_not_check: [],
      made_files: [],
    });
    // Row ANA1: only what the check found wrong is held and counted; the uncited count nothing
    // worked out again stays, to be said with its marker (figuresDoubted), so it is not a hold.
    expect(reply.claims.map(({ text }) => text)).toEqual([
      "Food came to ₹4,050.37 in October.",
      "The statement has 412 rows.",
    ]);
    expect(
      points
        .filter(({ name }) => name === "judge.held")
        .map(({ labels }) => labels)
    ).toEqual([{ market: "dev", kind: "value_mismatch" }]);
  });
});
