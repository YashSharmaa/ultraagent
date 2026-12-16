import {
  SessionNotActiveError,
  type Delivery,
  type Session,
} from "eve/sessions";
import type { EveSessionSinks } from "eve/channels";
import type { ScheduleHandlerArgs, ScheduleToFn } from "eve/schedules";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { sessionParagraphDigests } from "@core/ports/session-words";
import { sessionLedgerKey } from "@shared/identity/subject-hash";
import type * as ScheduledJobs from "@db/services/scheduled-agent-jobs";
import type * as SessionWords from "@db/services/session-words";
import type { reachFailed, reachPerson } from "@agent/lib/messaging/proactive";
import type * as Proactive from "@db/services/proactive";
import {
  sessionRespond,
  sessionSend,
  toStandIn,
} from "@tests/helpers/eve-sinks";
import type {
  claimReadyScheduledAgentRuns,
  claimScheduledReport,
  completeScheduledAgentRun,
  finalizeScheduledReport,
  holdScheduledRun,
  listRecoverableScheduledReports,
  materializeDueScheduledAgentRuns,
  releaseScheduledAgentRun,
  releaseScheduledReport,
  setScheduledRunSession,
} from "@db/services/scheduled-agent-jobs";

const services = vi.hoisted(() => ({
  claimReports: vi.fn<typeof claimScheduledReport>(),
  claimRuns: vi.fn<typeof claimReadyScheduledAgentRuns>(),
  completeRun: vi.fn<typeof completeScheduledAgentRun>(),
  finalizeReport: vi.fn<typeof finalizeScheduledReport>(),
  holdRun: vi.fn<typeof holdScheduledRun>(),
  jobStatus: vi.fn<() => Promise<string | undefined>>(() =>
    Promise.resolve("active")
  ),
  listReports: vi.fn<typeof listRecoverableScheduledReports>(),
  materialize: vi.fn<typeof materializeDueScheduledAgentRuns>(),
  releaseReport: vi.fn<typeof releaseScheduledReport>(),
  releaseRun: vi.fn<typeof releaseScheduledAgentRun>(),
  setSession: vi.fn<typeof setScheduledRunSession>(),
}));
const requests = vi.hoisted(() => ({
  report: vi.fn<(runId: string) => Promise<void>>(),
}));
/** What the door put on the ledger at the model's door, as its store was handed it (PRG250). */
interface Ledger {
  readonly recorded: Parameters<typeof SessionWords.recordSessionDigests>[1][];
}
const ledger = vi.hoisted((): Ledger => ({ recorded: [] }));
const proactive = vi.hoisted(() => ({
  reach: vi.fn<typeof reachPerson>(),
  failed: vi.fn<typeof reachFailed>(() => Promise.resolve(false)),
  unplaced: vi.fn<() => Promise<readonly never[]>>(),
}));
// How often standing news may reach one person (BD2, AT14) is its own module's, read from rows
// these tests do not hold; each case says what it answers.
const cadence = vi.hoisted(() => ({
  waits: vi.fn<() => Promise<number | undefined>>(() =>
    Promise.resolve(undefined)
  ),
}));

// The pause gate every claim reads (SAF42): their account's pause is its own module's, read from
// rows these tests do not hold. It lets the work go unless a case says it holds.
const pause = vi.hoisted(() => ({
  standing: vi.fn<
    () => Promise<
      | { readonly runs: true }
      | {
          readonly runs: false;
          readonly until: number;
          readonly reason: "paused" | "unread";
        }
    >
  >(() => Promise.resolve({ runs: true })),
}));
vi.mock("@agent/lib/rights/may-run", () => ({
  mayRunFor: pause.standing,
  mayRunIn: pause.standing,
}));

vi.mock("@agent/lib/messaging/proactive", () => ({
  reachFailed: proactive.failed,
  reachPerson: proactive.reach,
}));
// Only what the dispatcher calls is mocked: the KPI fold, which the telemetry beside it loads,
// reads this module's key prefixes (E11 version 2, decision EQ63).
vi.mock("@db/services/proactive", async (importOriginal) => ({
  ...(await importOriginal<typeof Proactive>()),
  listSchedulesWithNoMarket: proactive.unplaced,
  pauseScheduleWithNoMarket: vi.fn<() => Promise<void>>(),
  setScheduleMarket: vi.fn<() => Promise<void>>(),
}));
vi.mock("@db/services/scheduled-agent-jobs", async (importOriginal) => ({
  // The store's own reader of a routine's task by its piece, as it is: pure (registry batch 7b).
  routineTaskOf: (await importOriginal<typeof ScheduledJobs>()).routineTaskOf,
  claimReadyScheduledAgentRuns: services.claimRuns,
  claimScheduledReport: services.claimReports,
  completeScheduledAgentRun: services.completeRun,
  finalizeScheduledReport: services.finalizeReport,
  holdScheduledRun: services.holdRun,
  scheduledJobStatus: services.jobStatus,
  listRecoverableScheduledReports: services.listReports,
  materializeDueScheduledAgentRuns: services.materialize,
  releaseScheduledAgentRun: services.releaseRun,
  releaseScheduledReport: services.releaseReport,
  setScheduledRunSession: services.setSession,
}));
// The ledger's store, at its own boundary, as the routine store is above (PRG246, PRG250).
vi.mock("@db/services/session-words", async (importOriginal) => ({
  ...(await importOriginal<typeof SessionWords>()),
  recordSessionDigests: (
    ...[, input]: Parameters<typeof SessionWords.recordSessionDigests>
  ) => {
    ledger.recorded.push(input);
    return Promise.resolve();
  },
}));
vi.mock("@agent/lib/automations/cadence", () => ({
  standingNewsWaits: cadence.waits,
}));
vi.mock("@agent/lib/schedules/request", () => ({
  postScheduledReport: requests.report,
}));
// What an outage left is its own module's work (decision NL1), and timers at a reminder's exact
// moment are armed from rows these tests do not hold (NL12): both are the dispatcher's neighbours.
vi.mock("@agent/lib/orchestration/recovery", () => ({
  recoverIfDown: vi.fn<
    () => Promise<{ noted: boolean; recovered: number; told: number }>
  >(() => Promise.resolve({ noted: true, recovered: 0, told: 0 })),
}));
vi.mock("@agent/lib/schedules/exact", () => ({
  armRemindersDueSoon: vi.fn<() => Promise<number>>(() => Promise.resolve(0)),
  noteDispatcher: vi.fn<() => void>(),
}));
vi.mock("@agent/channels/scheduled-run", () => ({
  default: { channel: "scheduled-run" },
}));

import dynamicSchedule from "@agent/schedules/dynamic";
import { dispatchScheduledReport } from "@agent/lib/schedules/report";
import { plantedWords } from "@tests/helpers/kept-words";

describe("dynamic schedule dispatch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ledger.recorded.length = 0;
    services.materialize.mockResolvedValue([]);
    services.listReports.mockResolvedValue([]);
    services.claimRuns.mockResolvedValue([]);
    services.releaseRun.mockResolvedValue("queued");
    services.setSession.mockResolvedValue(true);
    requests.report.mockResolvedValue();
    proactive.unplaced.mockResolvedValue([]);
  });

  it("hands due work directly to the scheduled-run channel", async () => {
    const claim = scheduledClaim();
    services.claimRuns.mockResolvedValue([claim]);
    const { to, sends } = toStandIn(() => acceptedDelivery());

    await runSchedule(to);

    // The run's opening rides in its target as the door's turn, eve's own message empty (PRG265).
    expect(sends.map(({ target }) => target)).toEqual([
      { restart: false, runId: claim.run.id },
    ]);
    expect(sends[0]?.message).toBe("");
    expect(sends[0]?.turn?.text).toContain("Task: Watch the price.");
    expect(sends[0]?.options.auth?.authenticator).toBe("scheduled-worker");
    // Its words went on the ledger first, by their digests alone, with no conversation: an
    // evaluation's routine on the framework's own channel has no conversation row of ours (PRG250).
    // Each paragraph by its own, as the gate reads a turn eve may have joined (PRG257).
    expect(ledger.recorded).toEqual([
      {
        conversationId: null,
        digests: sessionParagraphDigests(
          sessionLedgerKey(),
          z.string().parse(sends[0]?.turn?.text)
        ),
      },
    ]);
    expect(ledger.recorded[0]?.digests.length).toBeGreaterThan(1);
    expect(services.setSession).toHaveBeenCalledExactlyOnceWith(
      claim.run.id,
      claim.run.leaseToken,
      "worker-session"
    );
    expect(services.claimRuns).toHaveBeenCalledWith(
      expect.objectContaining({ leaseForMs: 300_000 })
    );
  });

  it("requests a clean restart for a reclaimed interrupted worker", async () => {
    const claim = scheduledClaim();
    claim.run.workerSessionId = "interrupted-worker-session";
    services.claimRuns.mockResolvedValue([claim]);
    const { to, sends } = toStandIn(() => acceptedDelivery());

    await runSchedule(to);

    expect(sends.map(({ target }) => target)).toEqual([
      { restart: true, runId: claim.run.id },
    ]);
  });

  describe("a reminder with words of its own, on a messaging channel", () => {
    function reminder() {
      const claim = scheduledClaim();
      claim.job.conversationChannel = "telegram";
      claim.job.conversationId = "conversation-1";
      claim.job.say = "call your mother";
      claim.job.timeNamed = true;
      return claim;
    }

    it("goes straight to the one path that reaches a person, with no worker", async () => {
      const claim = reminder();
      services.claimRuns.mockResolvedValue([claim]);
      proactive.reach.mockResolvedValue({ outcome: "sent" });
      const to = vi.fn<ScheduleToFn>();

      await runSchedule(to);

      expect(to).not.toHaveBeenCalled();
      // Framed as a reminder, never the model's words bare (SXS1-8): "Call the plumber." on the
      // acceptance run of 2026-11-26 read as an order of ours. Before, the text was the words alone.
      expect(proactive.reach).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          kind: "reminder",
          conversationId: "conversation-1",
          key: `reminder:${claim.run.id}`,
          text: "⏰ Time to call your mother",
          askedForThisTime: true,
        })
      );
      expect(services.completeRun).toHaveBeenCalledExactlyOnceWith(
        claim.run.id,
        claim.run.leaseToken,
        { kind: "nothing_to_report", reason: "The reminder went out." }
      );
    });

    it("does not count a time a model picked as one anyone named", async () => {
      const claim = reminder();
      claim.job.timeNamed = false;
      services.claimRuns.mockResolvedValue([claim]);
      proactive.reach.mockResolvedValue({ outcome: "sent" });
      await runSchedule(vi.fn<ScheduleToFn>());
      expect(proactive.reach).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ askedForThisTime: false })
      );
    });

    it("does not count a fixed rhythm as a time anyone named", async () => {
      const claim = reminder();
      claim.job.timing = {
        anchoredAt: "2026-09-01T12:00:00.000Z",
        everyMinutes: 60,
        kind: "interval",
      };
      services.claimRuns.mockResolvedValue([claim]);
      proactive.reach.mockResolvedValue({ outcome: "sent" });

      await runSchedule(vi.fn<ScheduleToFn>());

      expect(proactive.reach).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ askedForThisTime: false })
      );
    });

    it("waits for what a hold says, and it does not count as a try", async () => {
      const claim = reminder();
      const until = Date.parse("2026-09-03T08:00:00.000Z");
      services.claimRuns.mockResolvedValue([claim]);
      proactive.reach.mockResolvedValue({
        action: "hold",
        until,
        reason: "daily_cap",
      });

      await runSchedule(vi.fn<ScheduleToFn>());

      expect(services.holdRun).toHaveBeenCalledExactlyOnceWith(
        claim.run.id,
        claim.run.leaseToken,
        new Date(until)
      );
      expect(services.completeRun).not.toHaveBeenCalled();
      expect(services.releaseRun).not.toHaveBeenCalled();
    });

    // SAF42: their account paused, or a pause nobody could read, holds the reminder and looks again
    // at the time the gate gives; it is never sent, ended or counted as a try, so it goes on resume.
    it.each(["paused", "unread"] as const)(
      "waits, never sent or ended, while their account's pause is %s",
      async (reason) => {
        const claim = reminder();
        const until = Date.parse("2026-09-03T08:05:00.000Z");
        services.claimRuns.mockResolvedValue([claim]);
        pause.standing.mockResolvedValueOnce({ runs: false, until, reason });
        const to = vi.fn<ScheduleToFn>();

        await runSchedule(to);

        expect(pause.standing).toHaveBeenCalledExactlyOnceWith([
          claim.job.createdByUserId,
        ]);
        expect(services.holdRun).toHaveBeenCalledExactlyOnceWith(
          claim.run.id,
          claim.run.leaseToken,
          new Date(until)
        );
        expect(proactive.reach).not.toHaveBeenCalled();
        expect(to).not.toHaveBeenCalled();
        expect(services.completeRun).not.toHaveBeenCalled();
        expect(services.releaseRun).not.toHaveBeenCalled();
      }
    );

    it("ends, saying why, when a person said not to", async () => {
      const claim = reminder();
      services.claimRuns.mockResolvedValue([claim]);
      proactive.reach.mockResolvedValue({
        action: "drop",
        reason: "proactive_off",
      });

      await runSchedule(vi.fn<ScheduleToFn>());

      expect(services.completeRun).toHaveBeenCalledExactlyOnceWith(
        claim.run.id,
        claim.run.leaseToken,
        { kind: "nothing_to_report", reason: "Not sent: proactive_off." }
      );
    });

    it("tries again later when a channel would not carry it", async () => {
      const claim = reminder();
      services.claimRuns.mockResolvedValue([claim]);
      proactive.reach.mockResolvedValue({ outcome: "refused" });

      await runSchedule(vi.fn<ScheduleToFn>());

      expect(services.releaseRun).toHaveBeenCalledOnce();
      expect(services.completeRun).not.toHaveBeenCalled();
    });
  });

  it("delivers a report on a messaging channel with no route of the framework's", async () => {
    const report = scheduledReport();
    report.job.conversationChannel = "telegram";
    report.job.conversationId = "conversation-1";
    services.listReports.mockResolvedValue([
      { conversationChannel: "telegram", runId: report.run.id },
    ]);
    services.claimReports.mockResolvedValue(report);
    services.finalizeReport.mockResolvedValue(true);
    proactive.reach.mockResolvedValue({ outcome: "sent" });

    await runSchedule(vi.fn<ScheduleToFn>());

    expect(requests.report).not.toHaveBeenCalled();
    expect(proactive.reach).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        kind: "report",
        conversationId: "conversation-1",
        askedForThisTime: false,
      })
    );
    expect(services.finalizeReport).toHaveBeenCalledExactlyOnceWith(
      report.run.id,
      report.run.reportLeaseToken,
      "delivered"
    );
  });

  it("posts a recoverable report to the route that can reach its session", async () => {
    const report = scheduledReport();
    services.listReports.mockResolvedValue([
      { conversationChannel: "eve", runId: report.run.id },
    ]);
    const { to, send } = toStandIn(() => acceptedDelivery("main-session"));

    await runSchedule(to);

    expect(requests.report).toHaveBeenCalledExactlyOnceWith(report.run.id);
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps Eve debug reports on its active-session callback", async () => {
    const report = scheduledReport();
    services.listReports.mockResolvedValue([
      { conversationChannel: "eve", runId: report.run.id },
    ]);
    const to = vi.fn<ScheduleToFn>();

    await runSchedule(to);

    expect(to).not.toHaveBeenCalled();
    expect(requests.report).toHaveBeenCalledExactlyOnceWith(report.run.id);
  });

  it("reports a worker that exhausts its dispatch attempts", async () => {
    const claim = scheduledClaim();
    services.claimRuns.mockResolvedValue([claim]);
    services.releaseRun.mockResolvedValue("dead_letter");
    const { to } = toStandIn(() => {
      throw new Error("Workflow did not accept the candidate.");
    });

    await runSchedule(to);

    expect(services.releaseRun).toHaveBeenCalledWith(
      claim.run.id,
      claim.run.leaseToken,
      "Workflow did not accept the candidate."
    );
    expect(requests.report).toHaveBeenCalledExactlyOnceWith(claim.run.id);
  });
});

describe("scheduled report delivery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    services.releaseReport.mockResolvedValue(true);
  });

  it("takes a report on a messaging channel down the one path, and it needs no session", async () => {
    const report = scheduledReport();
    report.job.conversationChannel = "imessage";
    services.claimReports.mockResolvedValue(report);
    services.finalizeReport.mockResolvedValue(true);
    proactive.reach.mockResolvedValue({ outcome: "sent" });
    const attachSession = vi.fn<(sessionId: string) => Session>();

    await dispatchScheduledReport({ attachSession }, report.run.id);

    expect(attachSession).not.toHaveBeenCalled();
    expect(services.finalizeReport).toHaveBeenCalledExactlyOnceWith(
      report.run.id,
      report.run.reportLeaseToken,
      "delivered"
    );
    expect(services.releaseReport).not.toHaveBeenCalled();
  });

  it("gives back a report held for quiet hours, and it goes when they end", async () => {
    const report = scheduledReport();
    report.job.conversationChannel = "imessage";
    services.claimReports.mockResolvedValue(report);
    proactive.reach.mockResolvedValue({
      action: "hold",
      until: Date.now() + 1000,
      reason: "quiet_hours",
    });

    await dispatchScheduledReport(
      { attachSession: vi.fn<(sessionId: string) => Session>() },
      report.run.id
    );

    expect(services.releaseReport).toHaveBeenCalledOnce();
    expect(services.finalizeReport).not.toHaveBeenCalled();
  });

  it("holds a routine's report on a rhythm while the cadence says wait, and asks nobody", async () => {
    const report = scheduledReport();
    report.job.conversationChannel = "imessage";
    // A daily routine at no time they named is on a rhythm (AT14).
    expect(report.job.timeNamed).toBe(false);
    services.claimReports.mockResolvedValue(report);
    cadence.waits.mockResolvedValueOnce(Date.now() + 60_000);

    await dispatchScheduledReport(
      { attachSession: vi.fn<(sessionId: string) => Session>() },
      report.run.id
    );

    expect(services.releaseReport).toHaveBeenCalledOnce();
    expect(proactive.reach).not.toHaveBeenCalled();
    expect(services.finalizeReport).not.toHaveBeenCalled();
  });

  it("gives back a report whose send failed, so the next tick sends it, and suppresses a refusal (KX7)", async () => {
    const report = scheduledReport();
    report.job.conversationChannel = "imessage";
    report.run.scheduledFor = new Date();
    services.claimReports.mockResolvedValue(report);
    services.finalizeReport.mockResolvedValue(true);
    proactive.reach.mockResolvedValue({ outcome: "refused" });
    // Its send was tried and cut off waiting for the chat's turn: nothing landed.
    proactive.failed.mockResolvedValueOnce(true);
    const attachSession = vi.fn<(sessionId: string) => Session>();

    await dispatchScheduledReport({ attachSession }, report.run.id);

    expect(proactive.failed).toHaveBeenCalledExactlyOnceWith({
      conversationId: report.job.conversationId,
      key: `report:${report.run.id}:${String(report.run.reportSequence)}`,
    });
    expect(services.releaseReport).toHaveBeenCalledOnce();
    expect(services.finalizeReport).not.toHaveBeenCalled();

    // A refusal leaves no failed send, and is suppressed as before.
    vi.clearAllMocks();
    services.claimReports.mockResolvedValue(report);
    services.finalizeReport.mockResolvedValue(true);
    proactive.reach.mockResolvedValue({ outcome: "refused" });
    await dispatchScheduledReport({ attachSession }, report.run.id);
    expect(services.releaseReport).not.toHaveBeenCalled();
    expect(services.finalizeReport).toHaveBeenCalledExactlyOnceWith(
      report.run.id,
      report.run.reportLeaseToken,
      "suppressed"
    );
  });

  it("suppresses a report that a person said not to send", async () => {
    const report = scheduledReport();
    report.job.conversationChannel = "imessage";
    services.claimReports.mockResolvedValue(report);
    services.finalizeReport.mockResolvedValue(true);
    proactive.reach.mockResolvedValue({ action: "drop", reason: "withdrawn" });

    await dispatchScheduledReport(
      { attachSession: vi.fn<(sessionId: string) => Session>() },
      report.run.id
    );

    expect(services.finalizeReport).toHaveBeenCalledExactlyOnceWith(
      report.run.id,
      report.run.reportLeaseToken,
      "suppressed"
    );
  });

  it("routes Eve reports to the stored debug session", async () => {
    const report = scheduledReport();
    report.job.conversationChannel = "eve";
    report.job.conversationId = "web-session";
    services.claimReports.mockResolvedValue(report);
    const send = vi.fn<EveSessionSinks["send"]>();
    const attached = attachedSession("web-session", send);
    send.mockResolvedValue(acceptedDelivery("web-session"));
    const attachSession = vi
      .fn<(sessionId: string) => Session>()
      .mockReturnValue(attached);

    await dispatchScheduledReport({ attachSession }, report.run.id);

    expect(attachSession).toHaveBeenCalledExactlyOnceWith("web-session");
    expect(send.mock.calls[0]?.[0]).toContain(
      "A background scheduled run has completed."
    );
    expect(send.mock.calls[0]?.[0]).not.toContain("send_message");
    expect(send.mock.calls[0]?.[1].auth?.authenticator).toBe(
      "scheduled-result"
    );
    expect(send.mock.calls[0]?.[1].turnPolicy).toBe("queue");
  });

  it("suppresses reports for inactive Eve debug sessions", async () => {
    const report = scheduledReport();
    report.job.conversationChannel = "eve";
    report.job.conversationId = "retired-session";
    services.claimReports.mockResolvedValue(report);
    const send = vi
      .fn<EveSessionSinks["send"]>()
      .mockRejectedValue(new SessionNotActiveError());
    const attachSession = vi
      .fn<(sessionId: string) => Session>()
      .mockReturnValue(attachedSession("retired-session", send));

    await dispatchScheduledReport({ attachSession }, report.run.id);

    expect(services.finalizeReport).toHaveBeenCalledExactlyOnceWith(
      report.run.id,
      report.run.reportLeaseToken,
      "suppressed"
    );
  });
});

async function runSchedule(to: ScheduleToFn) {
  let task: Promise<unknown> | undefined;
  const args: ScheduleHandlerArgs = {
    appAuth: {
      attributes: {},
      authenticator: "test",
      principalId: "test-app",
      principalType: "app",
    },
    to,
    waitUntil(backgroundTask) {
      task = backgroundTask;
    },
  };
  dynamicSchedule.run(args);
  await task;
}

const resultOutcome = {
  kind: "result" as const,
  summary: "The price fell to $250.",
  urgency: "normal" as const,
};

function acceptedDelivery(sessionId = "worker-session"): Delivery {
  return {
    deliveryId: `${sessionId}-delivery`,
    result: vi.fn<Delivery["result"]>(),
    sessionId,
    stream: vi.fn<Delivery["stream"]>(),
  };
}

function attachedSession(
  id: string,
  send = vi.fn<EveSessionSinks["send"]>()
): Session {
  return {
    cancel: vi.fn<Session["cancel"]>(),
    clear: vi.fn<Session["clear"]>(),
    compact: vi.fn<Session["compact"]>(),
    end: vi.fn<Session["end"]>(),
    id,
    prewarm: vi.fn<Session["prewarm"]>(),
    respond: sessionRespond(vi.fn<EveSessionSinks["respond"]>()),
    send: sessionSend(send),
    stream: vi.fn<Session["stream"]>(),
  };
}

function scheduledClaim(): Awaited<
  ReturnType<typeof claimReadyScheduledAgentRuns>
>[number] {
  return {
    job: {
      createdAt: new Date("2026-09-01T12:00:00.000Z"),
      createdByUserId: "user-1",
      id: "00000000-0000-4000-8000-000000000001",
      lastError: null,
      lastRunAt: new Date("2026-09-02T13:00:00.000Z"),
      market: "us",
      conversationChannel: "eve",
      conversationId: "web-session",
      missedRunPolicy: "run_latest",
      nextRunAt: new Date("2026-09-03T13:00:00.000Z"),
      prompt: "Watch the price.",
      // Its task by its piece, as the row keeps it (registry batch 7b, PRG238).
      task: plantedWords([{ framed: "person", words: "Watch the price." }]),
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
    },
    run: {
      attempts: 1,
      completedAt: null,
      createdAt: new Date("2026-09-02T13:00:00.000Z"),
      deferredCompletionTurnId: null,
      id: "00000000-0000-4000-8000-000000000002",
      pendingInputRequests: null,
      jobId: "00000000-0000-4000-8000-000000000001",
      lastError: null,
      leaseExpiresAt: new Date("2026-09-02T13:05:00.000Z"),
      leaseToken: "00000000-0000-4000-8000-000000000003",
      outcome: null,
      reportStatus: "not_ready",
      reportSequence: 0,
      reportLeaseExpiresAt: null,
      reportLeaseToken: null,
      retryAt: null,
      scheduledFor: new Date("2026-09-02T13:00:00.000Z"),
      startedAt: null,
      status: "running",
      stepsUsed: 0,
      tainted: false,
      taintTaken: false,
      readableAddresses: [],
      readTools: [],
      updatedAt: new Date("2026-09-02T13:00:00.000Z"),
      workerSessionId: null,
    },
  };
}

function scheduledReport(): NonNullable<
  Awaited<ReturnType<typeof claimScheduledReport>>
> {
  const claim = scheduledClaim();
  return {
    job: claim.job,
    run: {
      ...claim.run,
      outcome: resultOutcome,
      reportSequence: 1,
      reportStatus: "queued",
      reportLeaseToken: "00000000-0000-4000-8000-000000000004",
      status: "completed",
    },
  };
}
