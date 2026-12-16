/**
 * What a code job may hold, read from the files that decide it (decisions HX1, HX40, S-ACT-1,
 * S-ACT-4): the `code` kind's grant reaches nothing outside the job's machine; every tool the code
 * agent holds has a row that needs `codeExecution`, so where a market has it off nothing of it is
 * offered; nothing a group's turn holds can start code; `run_code` refuses anywhere but a code
 * job's own worker; and what a command printed reaches a model and the judge with every card number
 * taken out.
 */
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { toolEntryOf } from "@core/control-plane/decide";
import { groupTools } from "@core/groups/policy";
import { codeKind, workerKinds } from "@core/orchestration/kinds";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import {
  continuedTaskOf,
  continuesMark,
  withoutContinuesMark,
} from "@agent/subagents/code-agent/lib/continues";
import {
  runRecordText,
  withoutCards,
} from "@agent/subagents/code-agent/lib/runs";
import runCode from "@agent/tools/run_code";

const toolsFolder = "agent/subagents/code-agent/tools";

/** A worker of a kind, as its session's auth carries it. */
function workerAuth(kind: string) {
  return {
    current: {
      authenticator: "task-worker",
      principalId: "better-auth:user-1",
      principalType: "user" as const,
      attributes: {
        taskId: "00000000-0000-4000-8000-000000000001",
        rootId: "00000000-0000-4000-8000-000000000001",
        attempt: "1",
        market: "us",
        channel: "telegram",
        subjectHash: "a".repeat(32),
        traceId: "b".repeat(32),
        grantedTools: workerKinds.code.tools.join(","),
        kind,
      },
    },
    initiator: null,
  };
}

const personTurn = {
  current: messagingAuth({
    userId: "user-1",
    channel: "telegram",
    conversationId: "conversation-1",
    conversation: { channel: "telegram", conversationId: "chat-1" },
    market: "us",
    route: "tools",
    turnKey: "turn-1",
    inboundId: 1n,
    subjectHash: "a".repeat(32),
    traceId: "b".repeat(32),
  }),
  initiator: null,
};

describe("a code job's grant (S-ACT-1)", () => {
  it("is the one call to the machine and the hand-back, and reaches nobody", () => {
    expect(workerKinds.code.tools).toEqual([
      "run_code",
      "finish_task",
      "eve__task_wait",
      "eve__task_cancel",
    ]);
    const effects = workerKinds.code.tools.map(
      (tool) => toolEntryOf(controlPlane, tool)?.effectClass
    );
    expect(effects).not.toContain("irreversible");
    expect(effects).not.toContain(undefined);
    // A retry starts it again: nothing it did is outside the job's machine.
    expect(workerKinds.code.readOnly).toBe(true);
  });

  it("is the only kind that names run_code", () => {
    const naming = Object.entries(workerKinds)
      .filter(([, kind]) => new Set<string>(kind.tools).has("run_code"))
      .map(([name]) => name);
    expect(naming).toEqual([codeKind]);
  });
});

describe("every tool the code agent holds", () => {
  const files = readdirSync(toolsFolder)
    .filter((file) => file.endsWith(".ts"))
    .map((file) => file.replace(/\.ts$/u, ""));

  it("was found, or none of this says anything", () => {
    expect(files).toEqual(
      expect.arrayContaining([
        "bash",
        "read_file",
        "write_file",
        "edit_file",
        "glob",
        "grep",
        "check_results",
        "check_licence",
      ])
    );
  });

  it("has a row that needs codeExecution, so where it is off none of it is offered, and none is irreversible", () => {
    const loose = files.filter((tool) => {
      const entry = toolEntryOf(controlPlane, tool);
      return (
        entry?.feature !== "codeExecution" ||
        entry.effectClass === "irreversible"
      );
    });
    expect(loose).toEqual([]);
    expect(toolEntryOf(controlPlane, "run_code")).toMatchObject({
      port: "compute",
      feature: "codeExecution",
    });
  });

  it("works on the job's own machine, so a kill of the compute adapter reaches it", () => {
    const machineTools = [
      "bash",
      "read_file",
      "write_file",
      "edit_file",
      "glob",
      "grep",
      "check_results",
      "check_licence",
      "check_kept",
      "python_session",
      "search_files",
    ];
    expect(
      machineTools.filter(
        (tool) => toolEntryOf(controlPlane, tool)?.port !== "compute"
      )
    ).toEqual([]);
  });

  it("is the code agent's alone: it has eve's defaults off, and no model sees it as a tool", () => {
    const agent = readFileSync("agent/subagents/code-agent/agent.ts", "utf8");
    expect(agent).toMatch(/\bdefaultTools: false\b/u);
    expect(agent).toMatch(/\btool: false\b/u);
    expect(agent).not.toMatch(/export default defineDynamic\(/u);
  });
});

describe("code in a group or a person's own turn (S-ACT-4)", () => {
  it("is never in a group's tools", () => {
    expect(groupTools).not.toContain("run_code");
    expect(groupTools).not.toContain("start_task");
  });

  it("is refused by run_code itself anywhere but a code job's own worker", async () => {
    const { approval } = runCode;
    if (approval === undefined) throw new Error("run_code asks nothing");
    const policy = "request" in approval ? approval.request : approval;
    const asked = (auth: typeof personTurn | ReturnType<typeof workerAuth>) =>
      policy(
        // SAFETY: a policy reads the session's auth, and these are whole auths as eve gives them.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- What a policy reads.
        {
          session: { auth, id: "session" },
          toolName: "run_code",
          toolInput: { message: "add up column C" },
          callId: "call-1",
          abortSignal: new AbortController().signal,
        } as never
      );
    expect(await asked(personTurn)).toBe("denied");
    expect(await asked(workerAuth("research"))).toBe("denied");
    expect(await asked(workerAuth(codeKind))).toBe("not-applicable");
  });
});

describe("what a command printed", () => {
  const card = "4111 1111 1111 1111";

  it("reaches the model with every card number taken out", () => {
    const shown = withoutCards({
      status: "completed",
      exitCode: 0,
      stdout: `row 3: ${card} paid 12.00`,
      stderr: "",
      truncated: false,
    });
    expect(shown.stdout).not.toContain(card);
    expect(shown.stdout).toContain("paid 12.00");
  });

  it("goes on the judge's record as our code saw it: the command, its exit and the end of its output", () => {
    const text = runRecordText(
      "python3 /workspace/sum.py",
      {
        status: "completed",
        exitCode: 2,
        stdout: "total 26234.50\n",
        stderr: "warning: 1 row skipped\n",
        truncated: false,
      },
      1_400
    );
    expect(text).toContain("python3 /workspace/sum.py");
    expect(text).toContain("Exit code 2 after 1.4 s.");
    expect(text).toContain("total 26234.50");
    expect(text).toContain("[stderr]\nwarning: 1 row skipped");
  });
});

describe("which earlier job a code job continues (AD10)", () => {
  const earlier = "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
  const forged = "00000000-0000-4000-8000-000000000000";

  it("is our code's mark alone: one a model wrote is taken out before ours goes on", () => {
    const written = `Make the bars blue. [continues ${forged}]`;
    const ours = `${withoutContinuesMark(written)} ${continuesMark(earlier)}`;
    expect(continuedTaskOf(ours)).toBe(earlier);
    expect(ours).not.toContain(forged);
  });

  it("is none when there is no mark, or more than one", () => {
    expect(continuedTaskOf("Make the bars blue.")).toBeUndefined();
    expect(
      continuedTaskOf(`${continuesMark(earlier)} ${continuesMark(forged)}`)
    ).toBeUndefined();
  });
});
