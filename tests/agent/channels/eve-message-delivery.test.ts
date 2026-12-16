import type { ChannelEventContext } from "eve/channels";
import type { EveChannelConfig } from "eve/channels/eve";
import type { SessionView } from "eve/events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { viewOf } from "@tests/helpers/session-view";
import type {
  finalizeScheduledReport,
  releaseScheduledReport,
} from "@db/services/scheduled-agent-jobs";

const channelCapture = vi.hoisted(() => {
  const configs: EveChannelConfig[] = [];
  return { configs };
});
const delivery = vi.hoisted(() => ({
  finalize: vi.fn<typeof finalizeScheduledReport>(),
  release: vi.fn<typeof releaseScheduledReport>(),
}));

vi.mock(import("eve/channels/eve"), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    eveChannel(config: EveChannelConfig) {
      channelCapture.configs.push(config);
      return original.eveChannel(config);
    },
  };
});
vi.mock("@db/services/scheduled-agent-jobs", () => ({
  finalizeScheduledReport: delivery.finalize,
  releaseScheduledReport: delivery.release,
}));

// Loads the production channel so the mocked factory captures its event configuration.
await import("@agent/channels/eve");

const events = channelCapture.configs[0]?.events;
const handleContentCompleted = events?.["content.completed"];
const handleTurnSettled = events?.["turn.settled"];
if (!handleContentCompleted || !handleTurnSettled) {
  throw new Error("The Eve channel must configure scheduled report delivery.");
}

const reply = (
  value: string,
  extra: {
    readonly kind?: string;
    readonly interrupted?: boolean;
    readonly phase?: string;
  } = {}
) => ({
  data: {
    kind: extra.kind ?? "text",
    partId: "part-1",
    phase: extra.phase ?? "reply",
    runId: "run-1",
    value,
    interrupted: extra.interrupted,
  },
  scope: { runId: "run-1", turnId: "turn-1" },
  type: "content.completed",
});

describe("Eve scheduled report delivery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delivery.finalize.mockResolvedValue(true);
    delivery.release.mockResolvedValue(true);
  });

  it("finalizes a report when its reply reaches them", async () => {
    await handleContentCompleted(
      // SAFETY: the shape the framework sends for one finished text part.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A focused test builds only the fields this handler reads.
      reply("The price fell.") as never,
      scheduledReportContext(viewOf([]))
    );

    expect(delivery.finalize).toHaveBeenCalledExactlyOnceWith(
      "00000000-0000-4000-8000-000000000002",
      "00000000-0000-4000-8000-000000000004",
      "delivered"
    );
  });

  it.each([
    ["an empty reply", reply("   ")],
    [
      "a status line on the way to a tool",
      reply("Checking.", { phase: "narration" }),
    ],
    ["a reply cut off", reply("The pri", { interrupted: true })],
    ["reasoning", reply("Let me think.", { kind: "reasoning" })],
  ])("does not count %s as delivered", async (_name, event) => {
    await handleContentCompleted(
      // SAFETY: the shape the framework sends for one finished part.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A focused test builds only the fields this handler reads.
      event as never,
      scheduledReportContext(viewOf([]))
    );
    expect(delivery.finalize).not.toHaveBeenCalled();
  });

  it("suppresses a report when the turn finishes without a reply", async () => {
    await handleTurnSettled(
      {
        data: { outcome: "completed", turnId: "turn-1" },
        scope: { turnId: "turn-1" },
        type: "turn.settled",
      },
      scheduledReportContext(viewOf([]))
    );

    expect(delivery.finalize).toHaveBeenCalledExactlyOnceWith(
      "00000000-0000-4000-8000-000000000002",
      "00000000-0000-4000-8000-000000000004",
      "suppressed"
    );
  });
});

function scheduledReportContext(view: SessionView) {
  return {
    channel: {},
    async getSandbox() {
      throw new Error("Sandbox access is outside this focused test.");
    },
    session: {
      auth: {
        current: {
          attributes: {
            scheduleId: "00000000-0000-4000-8000-000000000001",
            scheduledReportLeaseToken: "00000000-0000-4000-8000-000000000004",
            scheduledReportSequence: "1",
            scheduledRunId: "00000000-0000-4000-8000-000000000002",
          },
          authenticator: "scheduled-result",
          principalId: "user-1",
          principalType: "user",
        },
        initiator: null,
      },
      id: "session-1",
      turn: { id: "turn-1", sequence: 0 },
    },
    position: { index: 0, line: 2 },
    view,
  } satisfies ChannelEventContext;
}
