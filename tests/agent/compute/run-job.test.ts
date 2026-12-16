/**
 * A long command on a code job's machine (plan 2, SR14): started once, detached, in its own process
 * group with its output in files; looked at by its tails only, keeping its worker alive; stopped as
 * a group when the job is cancelled or reaches its deadline; and written on the judge's record as a
 * run, with every card number taken out. The machine is faked at its shell, as the runner's checks
 * are until the founders' runner exists.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkflowStepToolContext } from "eve/tools";
import type {
  EvidenceInput,
  recordEvidence,
} from "@agent/lib/orchestration/worker";
import type { nextLegOf } from "@agent/lib/compute/run-job/legs";
import { codeJob, jobContext } from "@tests/helpers/code-job";
import type { CodeJobRow } from "@tests/helpers/code-job";
import { fakeMachine, onMachine, textOn } from "@tests/helpers/fake-machine";

interface State {
  task: CodeJobRow | undefined;
  /** What the next leg comes to (XH2): a new deadline, or none; and what it was asked with. */
  nextLeg: number | undefined;
  legAsked: { quietMs: number | undefined }[];
  alive: number;
  evidence: EvidenceInput[];
  /** Whether another long job fits in their workspace (HX171), and how often it was asked. */
  room: { fits: boolean; words?: string };
  roomAsked: number;
}

const state = vi.hoisted((): State => ({
  task: undefined,
  nextLeg: undefined,
  legAsked: [],
  alive: 0,
  evidence: [],
  room: { fits: true },
  roomAsked: 0,
}));

vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/tasks", () => ({
  readTask: () => Promise.resolve(state.task),
}));
vi.mock("@agent/lib/compute/run-job/legs", () => ({
  nextLegOf: (...[, input]: Parameters<typeof nextLegOf>) => {
    state.legAsked.push({ quietMs: input.quietMs });
    return Promise.resolve(state.nextLeg);
  },
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  traceMetric: () => undefined,
  logFailure: () => undefined,
}));
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: { blob: {} },
      ctl: () => ({ market: "in", signal: new AbortController().signal }),
    }),
}));
vi.mock("@agent/lib/compute/workspace/places", () => ({
  ownerOf: (input: { userId: string; market: string }) =>
    Promise.resolve({ userId: input.userId, market: input.market }),
}));
vi.mock("@agent/lib/compute/workspace/quota", () => ({
  workspaceRoom: (input: { adding: { jobs?: number } }) => {
    state.roomAsked += input.adding.jobs ?? 0;
    return Promise.resolve(state.room);
  },
}));
vi.mock("@agent/lib/orchestration/worker", () => ({
  noteChildProgress: () => {
    state.alive += 1;
    return Promise.resolve(true);
  },
  recordEvidence: (...[, item]: Parameters<typeof recordEvidence>) => {
    state.evidence.push(item);
    return Promise.resolve("e1");
  },
}));

const { finishJob, lookAtJob, startJob } =
  await import("@agent/lib/compute/run-job/steps");
const { runJobLimits } = await import("@agent/lib/compute/run-job/limits");

const baseTask = codeJob();

/** A machine whose shell starts a job as pid 4242 and answers each look as the test says. */
function machine(answer: () => string) {
  return fakeMachine((command) => {
    if (command.includes("setsid"))
      return { exitCode: 0, stdout: "4242\n", stderr: "" };
    if (command.includes("@@run-job-out@@"))
      return { exitCode: 0, stdout: answer(), stderr: "" };
    return { exitCode: 0, stdout: "", stderr: "" };
  });
}

function contextOn(
  box: ReturnType<typeof fakeMachine>
): WorkflowStepToolContext {
  return onMachine(jobContext(baseTask), box);
}

const looked = (head: string, out: string, err: string, sizes: string) =>
  `${head}\n@@run-job-out@@\n${out}\n@@run-job-err@@\n${err}\n@@run-job-size@@\n${sizes}\n`;

beforeEach(() => {
  state.task = baseTask;
  state.nextLeg = undefined;
  state.legAsked = [];
  state.alive = 0;
  state.evidence = [];
  state.room = { fits: true };
  state.roomAsked = 0;
});

describe("starting a long job", () => {
  it("starts it once, detached in its own session, named after the call, inside the job's time", async () => {
    const box = machine(() => "");
    const started = await startJob(contextOn(box), "python3 work/analyse.py");
    if ("refused" in started) throw new Error(started.refused);
    expect(started.folder).toMatch(/^\/workspace\/\.jobs\/run-[0-9a-f]{12}$/u);
    expect(textOn(box, `${started.folder}/command.sh`)).toBe(
      "python3 work/analyse.py\n"
    );
    expect(box.commands[0]).toContain("setsid bash -c");
    // A rerun of the step finds the pid it wrote and starts nothing new.
    expect(box.commands[0]).toContain(`if [ ! -f '${started.folder}'/pid ]`);
    // The job is told its own folder, for its progress and a change sent while it runs (HX165).
    expect(box.commands[0]).toContain(
      `JOB_DIR='${started.folder}' JOB_RESUMED=0 setsid bash -c`
    );
    expect(started.deadlineAt).toBe(
      baseTask.deadlineAt.getTime() - runJobLimits.wrapUpMs
    );
    // One more long job was asked of their workspace's quota.
    expect(state.roomAsked).toBe(1);
  });

  it("refuses in fixed words when their workspace holds as many long jobs as it may (HX171)", async () => {
    state.room = {
      fits: false,
      words: "Their workspace already runs as many long jobs as it can.",
    };
    const box = machine(() => "");
    expect(await startJob(contextOn(box), "sleep 999")).toEqual({
      refused: "Their workspace already runs as many long jobs as it can.",
    });
    expect(box.commands).toEqual([]);
  });

  it("never asks the quota again for a job this call already started", async () => {
    state.room = { fits: false, words: "full" };
    const box = machine(() => "");
    const folder = box.sandbox.resolvePath(
      (await import("@agent/lib/compute/run-job/machine")).jobFolder(
        jobContext(baseTask).callId
      )
    );
    await box.sandbox.writeTextFile({
      path: `${folder}/pid`,
      content: "4242\n",
    });
    expect(await startJob(contextOn(box), "sleep 999")).not.toHaveProperty(
      "refused"
    );
    expect(state.roomAsked).toBe(0);
  });

  it("refuses to start with too little of the job's time left, or outside a job", async () => {
    state.task = codeJob({ deadlineAt: new Date(Date.now() + 60_000) });
    const box = machine(() => "");
    expect(await startJob(contextOn(box), "sleep 999")).toHaveProperty(
      "refused"
    );
    state.task = undefined;
    expect(await startJob(contextOn(box), "sleep 999")).toHaveProperty(
      "refused"
    );
  });
});

describe("looking at a long job", () => {
  const started = {
    folder: "/workspace/.jobs/run-abc",
    startedAt: Date.now() - 5000,
    deadlineAt: Date.now() + 600_000,
  };

  it("reads only the tails of its files, and keeps its worker counted as alive", async () => {
    const box = machine(() =>
      looked("running", "row 4000 of 60000", "", "18 0")
    );
    const look = await lookAtJob(contextOn(box), started);
    expect(look).toMatchObject({
      state: "running",
      out: "row 4000 of 60000",
      outBytes: 18,
    });
    expect(box.commands[0]).toContain(
      `tail -c ${String(runJobLimits.outTailBytes)}`
    );
    expect(state.alive).toBe(1);
  });

  it("knows when it ended and how", async () => {
    const box = machine(() =>
      looked("exit:3", "partial", "Traceback: KeyError", "7 19")
    );
    expect(await lookAtJob(contextOn(box), started)).toMatchObject({
      state: "exited",
      exitCode: 3,
      err: "Traceback: KeyError",
    });
  });

  it("stops the whole group when the job was cancelled", async () => {
    state.task = codeJob({ status: "cancelled" });
    const box = machine(() => looked("running", "", "", "0 0"));
    const look = await lookAtJob(contextOn(box), started);
    expect(look).toMatchObject({ state: "stopped", why: "cancelled" });
    expect(box.commands.at(-1)).toContain('kill -TERM -- -"$pid"');
    expect(box.commands.at(-1)).toContain('kill -KILL -- -"$pid"');
  });

  it("reads a stop by the long-job watch, and why it stopped it (HX166)", async () => {
    const box = machine(() =>
      looked("vanished\nwhy:changed", "row 300", "", "7 0")
    );
    expect(await lookAtJob(contextOn(box), started)).toMatchObject({
      state: "stopped",
      why: "changed",
    });
  });

  it("stops it at the job's deadline when it has no leg left", async () => {
    state.task = codeJob({ deadlineAt: new Date(Date.now() - 1) });
    const box = machine(() => looked("running\nquiet:3", "", "", "0 0"));
    const look = await lookAtJob(contextOn(box), {
      ...started,
      deadlineAt: Date.now() - 1,
    });
    expect(look).toMatchObject({ state: "stopped", why: "deadline" });
    expect(state.legAsked).toEqual([{ quietMs: 3000 }]);
  });

  it("carries a job still making progress into its next leg, and stops nothing (XH2)", async () => {
    state.task = codeJob({ deadlineAt: new Date(Date.now() + 30_000) });
    state.nextLeg = Date.now() + 15 * 60_000;
    const box = machine(() =>
      looked("running\nquiet:12", "row 9000 of 60000", "", "18 0")
    );
    const look = await lookAtJob(contextOn(box), {
      ...started,
      deadlineAt: Date.now() - 1,
    });
    expect(look).toMatchObject({ state: "running", quietMs: 12_000 });
    expect(state.legAsked).toEqual([{ quietMs: 12_000 }]);
    expect(box.commands.some((command) => command.includes("kill -TERM"))).toBe(
      false
    );
  });

  it("goes by the task's deadline as it stands, so a leg already moved on is not stopped at the old one", async () => {
    // The job started with the first leg's deadline; the task's has since moved on.
    const box = machine(() => looked("running\nquiet:5", "", "", "0 0"));
    const look = await lookAtJob(contextOn(box), {
      ...started,
      deadlineAt: Date.now() - 1,
    });
    expect(look).toMatchObject({ state: "running" });
    expect(state.legAsked).toEqual([]);
  });

  it("reads how long the job has been quiet from its files' times, only while it runs", async () => {
    const box = machine(() => looked("running", "", "", "0 0"));
    expect((await lookAtJob(contextOn(box), started)).quietMs).toBeUndefined();
    expect(box.commands[0]).toContain("stat -c %Y");
  });
});

describe("the end of a long job", () => {
  // The outside review of 7 December, Part C 1 (ONP4): a detached job that failed at the name
  // lookup went on the record as an ordinary run, so a claim on it ("the retry failed at DNS
  // resolution") stood and reached a person. It is now a run that failed for want of the network.
  it("records a job that failed for want of the network as that, and tells the model our words", async () => {
    const box = machine(() => "");
    const result = await finishJob(
      contextOn(box),
      "python3 work/fetch.py",
      {
        folder: "/workspace/.jobs/run-abc",
        startedAt: Date.now() - 60_000,
        deadlineAt: Date.now() + 600_000,
      },
      {
        state: "exited",
        exitCode: 1,
        out: "",
        err: "socket.gaierror: [Errno -3] Temporary failure in name resolution",
        outBytes: 0,
        errBytes: 64,
        elapsedMs: 60_000,
      }
    );
    expect(state.evidence[0]).toMatchObject({
      kind: "execution",
      source: "bash.no_network",
    });
    expect(result.no_network).toContain("bring_page_file");
  });

  it("records an ordinary failure as a run, with no word about the network", async () => {
    const box = machine(() => "");
    const result = await finishJob(
      contextOn(box),
      "python3 work/analyse.py",
      {
        folder: "/workspace/.jobs/run-abc",
        startedAt: Date.now() - 60_000,
        deadlineAt: Date.now() + 600_000,
      },
      {
        state: "exited",
        exitCode: 1,
        out: "",
        err: "KeyError: 'amount'",
        outBytes: 0,
        errBytes: 18,
        elapsedMs: 60_000,
      }
    );
    expect(state.evidence[0]).toMatchObject({ source: "run_job" });
    expect(result.no_network).toBeUndefined();
  });

  it("says a job stopped for their change, and where the change is", async () => {
    const box = machine(() => "");
    const result = await finishJob(
      contextOn(box),
      "python3 work/analyse.py",
      {
        folder: "/workspace/.jobs/run-abc",
        startedAt: Date.now() - 120_000,
        deadlineAt: Date.now() + 600_000,
      },
      {
        state: "stopped",
        why: "changed",
        out: "",
        err: "",
        outBytes: 0,
        errBytes: 0,
        elapsedMs: 120_000,
      }
    );
    expect(result.status).toBe("stopped");
    expect(result.message).toContain("changed what they asked for");
    expect(result.message).toContain("/workspace/.jobs/run-abc/change");
  });

  it("goes on the judge's record as a run, with no card number in it", async () => {
    const box = machine(() => "");
    const result = await finishJob(
      contextOn(box),
      "python3 work/analyse.py",
      {
        folder: "/workspace/.jobs/run-abc",
        startedAt: Date.now() - 120_000,
        deadlineAt: Date.now() + 600_000,
      },
      {
        state: "exited",
        exitCode: 0,
        out: "Total 1,234.50 from card 4242 4242 4242 4242",
        err: "",
        outBytes: 40,
        errBytes: 0,
        elapsedMs: 120_000,
      }
    );
    expect(result).toMatchObject({
      status: "completed",
      exit_code: 0,
      evidence_id: "e1",
    });
    expect(result.output_tail).not.toContain("4242 4242 4242 4242");
    expect(state.evidence[0]).toMatchObject({
      kind: "execution",
      source: "run_job",
    });
    expect(state.evidence[0]?.text).not.toContain("4242 4242 4242 4242");
  });
});
