import type * as EveTools from "eve/tools";
import type { DynamicContext, ToolContext, ToolDefinition } from "eve/tools";
import { z } from "zod";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { piecesText } from "@core/orchestration/job-words";
import {
  dynamicContextFor,
  dynamicTool,
  evaluateDynamic,
  withEvaluableDynamic,
} from "@tests/helpers/dynamic";
import { toolContextFor } from "@tests/helpers/tool-context";
import { messagingAuth } from "@agent/lib/messaging/attributes";

vi.mock("eve/tools", async (importOriginal) =>
  withEvaluableDynamic(await importOriginal<typeof EveTools>())
);
import type {
  createScheduledAgentJob,
  getScheduledAgentRunInput,
  getScheduledAgentRunInputForReport,
  listScheduledAgentJobs,
  updateScheduledAgentJob,
} from "@db/services/scheduled-agent-jobs";

const services = vi.hoisted(() => ({
  create: vi.fn<typeof createScheduledAgentJob>(),
  getInput: vi.fn<typeof getScheduledAgentRunInput>(),
  getInputForReport: vi.fn<typeof getScheduledAgentRunInputForReport>(),
  list: vi.fn<typeof listScheduledAgentJobs>(),
  update: vi.fn<typeof updateScheduledAgentJob>(),
}));

const turnBodies = vi.hoisted(() => {
  const said: readonly string[] = [];
  return { said };
});
vi.mock("@db/services/messaging", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  wordsAnsweringQuestion: () => Promise.resolve(turnBodies.said),
}));

// The real registry on its deployed seeds, as a server with no rows reads it: what a result tells
// the model is worded as production words it (decision PRG80).
vi.mock("@agent/lib/registry/turn", async () => {
  const { seedRegistry } = await import("@tests/helpers/prompts");
  return {
    turnPrompts: (turn: {
      readonly turnKey?: string | undefined;
      readonly market: string;
      readonly population?: string | undefined;
    }) =>
      seedRegistry.forTurn(turn.turnKey, {
        market: turn.market,
        population: turn.population,
      }),
  };
});

/** The calls whose approval took the routine as a check of theirs (SXS2-C2-10), as taint keeps them. */
const takenCalls = vi.hoisted(() => new Set<string>());
vi.mock("@agent/lib/messaging/taint", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  takenAsLooking: (callId: string | undefined) =>
    callId !== undefined && takenCalls.delete(callId),
}));

vi.mock("@db/services/scheduled-agent-jobs", () => ({
  createScheduledAgentJob: services.create,
  getScheduledAgentRunInput: services.getInput,
  getScheduledAgentRunInputForReport: services.getInputForReport,
  listScheduledAgentJobs: services.list,
  updateScheduledAgentJob: services.update,
}));

import schedules, {
  createSchedule,
  listSchedules,
  updateSchedule,
} from "@agent/tools/schedules";
import { plantedWords } from "@tests/helpers/kept-words";

describe("schedule tools", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(null, { status: 202 }))
    );
  });

  it("lets interactive and reporting turns resume scheduled input", async () => {
    expect(
      await evaluateDynamic(schedules, dynamicContext("scheduled-worker"))
    ).toBeNull();
    expect(await evaluateDynamic(schedules, resumedWorkerContext())).toBeNull();
    expect(
      await evaluateDynamic(schedules, dynamicContext("scheduled-result"))
    ).not.toBeNull();
    const interactiveTools = await evaluateDynamic(
      schedules,
      dynamicContext("messaging")
    );
    const answer = dynamicTool(interactiveTools, "schedules-answer");
    services.getInput.mockResolvedValue({
      leaseToken: "00000000-0000-4000-8000-000000000003",
      runId: "00000000-0000-4000-8000-000000000002",
      asksApproval: false,
    });
    await answer.execute(
      {
        answer: "DCA",
        runId: "00000000-0000-4000-8000-000000000002",
      },
      toolContext("schedules-answer", "messaging")
    );
    expect(services.getInput).toHaveBeenCalledExactlyOnceWith(
      { userId: "user-1", workspaceId: "workspace-1" },
      {
        conversationChannel: "eve",
        conversationId: "session-1",
      },
      "00000000-0000-4000-8000-000000000002"
    );

    expect(fetch).toHaveBeenCalledWith(
      new URL("https://example.com/internal/scheduled-run/respond"),
      expect.objectContaining({ method: "POST" })
    );

    services.getInputForReport.mockResolvedValue({
      leaseToken: "00000000-0000-4000-8000-000000000003",
      runId: "00000000-0000-4000-8000-000000000002",
      asksApproval: false,
    });
    const reportTools = await evaluateDynamic(
      schedules,
      dynamicContext("scheduled-result")
    );
    const reportAnswer = dynamicTool(reportTools, "schedules-answer");
    await reportAnswer.execute(
      {
        answer: "LGA",
        runId: "00000000-0000-4000-8000-000000000002",
      },
      scheduledReportToolContext()
    );
    expect(services.getInputForReport).toHaveBeenCalledExactlyOnceWith(
      "00000000-0000-4000-8000-000000000002",
      "00000000-0000-4000-8000-000000000004"
    );

    await expect(
      reportAnswer.execute(
        {
          answer: "LGA",
          runId: "00000000-0000-4000-8000-000000000002",
        },
        toolContext("schedules-answer", "scheduled-result")
      )
    ).rejects.toThrow("This reporting turn cannot resume that run.");
    expect(services.getInput).toHaveBeenCalledOnce();
  });

  it("never lets a reporting turn answer a routine's approval itself: nobody is in it to say yes (LPX7)", async () => {
    services.getInputForReport.mockResolvedValue({
      leaseToken: "00000000-0000-4000-8000-000000000003",
      runId: "00000000-0000-4000-8000-000000000002",
      asksApproval: true,
    });
    const reportTools = await evaluateDynamic(
      schedules,
      dynamicContext("scheduled-result")
    );
    await expect(
      dynamicTool(reportTools, "schedules-answer").execute(
        { answer: "approve", runId: "00000000-0000-4000-8000-000000000002" },
        scheduledReportToolContext()
      )
    ).rejects.toThrow(/answered by them/u);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("in a chat, takes a routine's approval only in words they wrote this turn (LPX7)", async () => {
    services.getInput.mockResolvedValue({
      leaseToken: "00000000-0000-4000-8000-000000000003",
      runId: "00000000-0000-4000-8000-000000000002",
      asksApproval: true,
    });
    const tools = await evaluateDynamic(schedules, dynamicContext("messaging"));
    const answer = dynamicTool(tools, "schedules-answer");
    const inChat = toolContextFor({
      auth: {
        current: messagingAuth({
          userId: "user-1",
          channel: "telegram",
          conversationId: "conversation-1",
          conversation: { channel: "telegram", conversationId: "chat-1" },
          market: "us",
          route: "tools",
          turnKey: "turn-routine-1",
          inboundId: 1n,
          subjectHash: "subject-1",
        }),
        initiator: null,
      },
      toolName: "schedules-answer",
    });
    turnBodies.said = ["what's on tomorrow?"];
    await expect(
      answer.execute(
        { answer: "approve", runId: "00000000-0000-4000-8000-000000000002" },
        inChat
      )
    ).rejects.toThrow(/answered by them/u);
    expect(fetch).not.toHaveBeenCalled();
    turnBodies.said = ["yes"];
    await answer.execute(
      { answer: "yes", runId: "00000000-0000-4000-8000-000000000002" },
      inChat
    );
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("does not report a scheduled answer as resumed when the callback hits an HTML fallback", async () => {
    services.getInput.mockResolvedValue({
      leaseToken: "00000000-0000-4000-8000-000000000003",
      runId: "00000000-0000-4000-8000-000000000002",
      asksApproval: false,
    });
    vi.mocked(fetch).mockResolvedValue(
      new Response("<h1>404</h1>", { status: 200 })
    );
    const tools = await evaluateDynamic(schedules, dynamicContext("messaging"));
    await expect(
      dynamicTool(tools, "schedules-answer").execute(
        { answer: "Beta", runId: "00000000-0000-4000-8000-000000000002" },
        toolContext("schedules-answer", "messaging")
      )
    ).rejects.toThrow("The scheduled task could not be resumed.");
  });

  // A time is theirs only where their own words show it (EVA1): with no turn to read them in, a
  // model's word that they named it is no proof, so it waits for daytime.
  it.each([
    [true, false],
    [false, false],
  ])(
    "keeps a time a model says they named, as %j, only on proof, because it decides what a quiet night lets through",
    async (given, kept) => {
      services.create.mockResolvedValue(scheduledJob());
      await createSchedule.execute(
        {
          missedRunPolicy: "run_latest",
          onlyLooksUp: false,
          prompt: "Call the dentist.",
          theyNamedTheTime: given,
          timing: { kind: "once", at: "2031-01-01T03:00:00.000Z" },
        },
        toolContext("schedules-create")
      );
      expect(services.create).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ timeNamed: kept })
      );
    }
  );

  // Scenario 44: a routine the model never marked, which the typed reading took as a check of
  // theirs, is stored to run with reads alone, so the question it skipped is never owed.
  it("stores a routine its approval took as one that only looks to run with reads alone (SXS2-C2-10)", async () => {
    services.create.mockResolvedValue(scheduledJob());
    const routine = {
      missedRunPolicy: "run_latest" as const,
      prompt:
        "Each weekday at 09:00 check the USD to INR rate. Tell the user only if it moved more than 0.5%.",
      theyNamedTheTime: true,
      timing: {
        frequency: "weekdays" as const,
        kind: "calendar" as const,
        localTime: "09:00",
        timezone: "Asia/Kolkata",
      },
    };
    takenCalls.add("taken-call");
    const taken = await createSchedule.execute(routine, {
      ...toolContext("schedules-create"),
      callId: "taken-call",
    });
    expect(services.create).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ onlyReads: true })
    );
    // Said back as one that only looks, so the reply never promises a send its runs would refuse
    // (the cold check of SXS2-C2-10).
    const onlyLooks: unknown = expect.stringContaining(
      "it can send, share, pay for or change nothing, and messages nobody else"
    );
    expect(taken).toEqual(expect.objectContaining({ readsOnly: onlyLooks }));
    // One the approval did not take as looking keeps its tools, as the model left it.
    const kept = await createSchedule.execute(routine, {
      ...toolContext("schedules-create"),
      callId: "other-call",
    });
    expect(services.create).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ onlyReads: false })
    );
    expect(kept).not.toHaveProperty("readsOnly");
  });

  it("creates a schedule without a multiplexed action field", async () => {
    const job = scheduledJob();
    services.create.mockResolvedValue(job);

    const result = await createSchedule.execute(
      {
        missedRunPolicy: "run_latest",
        onlyLooksUp: false,
        prompt: "Send the morning summary.",
        theyNamedTheTime: false,
        timing: {
          frequency: "daily",
          kind: "calendar",
          localTime: "09:00",
          timezone: "America/New_York",
        },
      },
      toolContext("schedules-create")
    );

    expect(inputProperties(createSchedule.inputSchema)).toEqual([
      "missedRunPolicy",
      "prompt",
      "say",
      // A routine that only looks something up holds reads alone in its runs (RV-2).
      "onlyLooksUp",
      "theyNamedTheTime",
      "timing",
    ]);
    expect(services.create).toHaveBeenCalledOnce();
    const [scope, created] = services.create.mock.calls[0] ?? [];
    expect(scope).toEqual({ userId: "user-1", workspaceId: "workspace-1" });
    // Not twice within the hour, for a once-reminder (W17): the check goes with every create.
    const {
      notTwice,
      prompt: task,
      prompts,
      ...rest
    } = created ?? {
      notTwice: undefined,
      prompt: undefined,
      prompts: undefined,
    };
    expect(notTwice).toBeTypeOf("function");
    // Its task is the model's words as its call sent them, by their piece, worded as plain text
    // from the market's view (registry batch 7b, PRG238).
    expect(task !== undefined && "framed" in task && task.framed.kind).toBe(
      "model"
    );
    expect(task === undefined ? undefined : piecesText(prompts, [task])).toBe(
      "Send the morning summary."
    );
    expect(rest).toEqual({
      conversationChannel: "eve",
      conversationId: "session-1",
      market: "dev",
      missedRunPolicy: "run_latest",
      onlyReads: false,
      say: undefined,
      timeNamed: false,
      timing: {
        frequency: "daily",
        kind: "calendar",
        localTime: "09:00",
        timezone: "America/New_York",
      },
    });
    // The job as stored, and when it goes, with the line that has the reply say it back (WQ2).
    expect(result).toMatchObject({
      ...scheduleSummary(job),
      goes: "every day at 09:00",
    });
    expect(JSON.stringify(result)).toMatch(
      /say back every reminder and schedule/u
    );
  });

  it("lists schedules through a dedicated empty-input tool", async () => {
    const job = scheduledJob();
    services.list.mockResolvedValue([job]);

    const result = await listSchedules.execute(
      {},
      toolContext("schedules-list")
    );

    expect(inputProperties(listSchedules.inputSchema)).toEqual([]);
    expect(services.list).toHaveBeenCalledExactlyOnceWith(
      { userId: "user-1", workspaceId: "workspace-1" },
      {
        conversationChannel: "eve",
        conversationId: "session-1",
      }
    );
    expect(result).toEqual([scheduleListSummary(job)]);
  });

  it("does not carry over that they named a time onto a new time nobody said they named", async () => {
    services.update.mockResolvedValue(scheduledJob());
    const timing = { kind: "once", at: "2031-01-01T03:00:00.000Z" } as const;
    await updateSchedule.execute(
      { id: scheduledJob().id, timing },
      toolContext("schedules-update")
    );
    expect(services.update).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      scheduledJob().id,
      { timing, timeNamed: false }
    );
  });

  it("updates a schedule without carrying an action discriminator", async () => {
    const job = scheduledJob();
    services.update.mockResolvedValue(job);

    const result = await updateSchedule.execute(
      {
        id: job.id,
        status: "paused",
      },
      toolContext("schedules-update")
    );

    expect(inputProperties(updateSchedule.inputSchema)).toEqual([
      "id",
      "prompt",
      "say",
      "status",
      "theyNamedTheTime",
      "timing",
    ]);
    expect(services.update).toHaveBeenCalledExactlyOnceWith(
      { userId: "user-1", workspaceId: "workspace-1" },
      {
        conversationChannel: "eve",
        conversationId: "session-1",
      },
      job.id,
      { status: "paused" }
    );
    expect(result).toEqual(scheduleSummary(job));
  });

  it("gives a reminder new words of its own, as a new one's are kept (RMV6)", async () => {
    const job = scheduledJob();
    services.update.mockResolvedValue(job);

    await updateSchedule.execute(
      { id: job.id, say: "Time to buy oat milk and eggs." },
      toolContext("schedules-update")
    );

    expect(services.update).toHaveBeenCalledExactlyOnceWith(
      { userId: "user-1", workspaceId: "workspace-1" },
      {
        conversationChannel: "eve",
        conversationId: "session-1",
      },
      job.id,
      { say: "Time to buy oat milk and eggs." }
    );
  });

  it("owns web schedules by their Eve session", async () => {
    const job = scheduledJob({
      conversationChannel: "eve",
      conversationId: "session-1",
    });
    services.create.mockResolvedValue(job);

    await createSchedule.execute(
      {
        missedRunPolicy: "run_latest",
        onlyLooksUp: false,
        prompt: "Send the morning summary.",
        theyNamedTheTime: false,
        timing: {
          frequency: "daily",
          kind: "calendar",
          localTime: "09:00",
          timezone: "America/New_York",
        },
      },
      toolContext("schedules-create", "local-dev", "eve")
    );

    expect(services.create).toHaveBeenCalledWith(
      { userId: "user-1", workspaceId: "workspace-1" },
      expect.objectContaining({
        conversationChannel: "eve",
        conversationId: "session-1",
      })
    );
  });
});

function dynamicContext(
  authenticator: string,
  kind: DynamicContext["channel"]["kind"] = "channel:scheduled-run"
) {
  return dynamicContextFor({
    auth: {
      current: {
        attributes: {},
        authenticator,
        principalId: "user-1",
        principalType: "user",
      },
      initiator: null,
    },
    channel: { kind, metadata: {} },
    sessionId: "session-1",
  });
}

function resumedWorkerContext() {
  const context = dynamicContext("messaging");
  return dynamicContextFor({
    auth: {
      ...context.session.auth,
      initiator: {
        attributes: {},
        authenticator: "scheduled-worker",
        principalId: "user-1",
        principalType: "user",
      },
    },
    channel: context.channel,
    sessionId: context.session.id,
  });
}

function toolContext(
  toolName: string,
  authenticator = "messaging",
  conversationChannel: "eve" | "imessage" = "eve",
  attributes: Record<string, string> = {}
): ToolContext {
  return toolContextFor({
    auth: {
      current: {
        attributes: {
          conversationChannel,
          conversationId: "conversation-1",
          workspaceId: "workspace-1",
          ...attributes,
        },
        authenticator,
        principalId: "user-1",
        principalType: "user",
      },
      initiator: null,
    },
    callId: "call-schedule",
    sessionId: "session-1",
    toolName,
  });
}

function scheduledReportToolContext() {
  return toolContext("schedules-answer", "scheduled-result", "eve", {
    scheduleId: "00000000-0000-4000-8000-000000000001",
    scheduledReportLeaseToken: "00000000-0000-4000-8000-000000000004",
    scheduledReportSequence: "1",
    scheduledRunId: "00000000-0000-4000-8000-000000000002",
  });
}

function inputProperties(schema: ToolDefinition["inputSchema"]) {
  if (!(schema instanceof z.ZodType)) {
    throw new TypeError("Expected an authored Zod input schema.");
  }
  return Object.keys(z.toJSONSchema(schema).properties ?? {});
}

function scheduledJob(
  conversation: {
    conversationChannel: "eve" | "imessage";
    conversationId: string;
  } = {
    conversationChannel: "eve",
    conversationId: "session-1",
  }
): Awaited<ReturnType<typeof listScheduledAgentJobs>>[number] {
  return {
    createdAt: new Date("2026-09-01T12:00:00.000Z"),
    createdByUserId: "user-1",
    id: "00000000-0000-4000-8000-000000000001",
    lastError: null,
    lastRunAt: null,
    latestRun: null,
    market: "us",
    ...conversation,
    missedRunPolicy: "run_latest",
    nextRunAt: new Date("2026-09-02T13:00:00.000Z"),
    prompt: "Send the morning summary.",
    // Its task by its piece, as the row keeps it (registry batch 7b, PRG238).
    task: plantedWords([
      { framed: "person", words: "Send the morning summary." },
    ]),
    say: null,
    replyAnchorMessageId: null,
    revision: 0,
    stateTainted: false,
    onlyReads: false,
    fromApp: null,
    state: null,
    status: "active",
    timeNamed: false,
    timing: {
      frequency: "daily",
      kind: "calendar",
      localTime: "09:00",
      timezone: "America/New_York",
    },
    updatedAt: new Date("2026-09-01T12:00:00.000Z"),
    workspaceId: "workspace-1",
  };
}

function scheduleSummary(job: ReturnType<typeof scheduledJob>) {
  return {
    createdAt: job.createdAt.toISOString(),
    id: job.id,
    lastError: job.lastError,
    lastRunAt: job.lastRunAt?.toISOString() ?? null,
    nextRunAt: job.nextRunAt?.toISOString() ?? null,
    // On their clock with their zone named; with no zone known, the offset it holds (W7, RH7).
    goesShown: "Wed 2 Sep, 1:00 pm UTC",
    prompt: job.prompt,
    say: job.say,
    status: job.status,
    timing: job.timing,
  };
}

function scheduleListSummary(job: ReturnType<typeof scheduledJob>) {
  return { ...scheduleSummary(job), latestRun: null };
}
