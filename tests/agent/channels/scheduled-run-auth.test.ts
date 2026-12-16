import type {
  ChannelResolveSession,
  ChannelSource,
  EveModelWords,
  EveSourceSinks,
  RouteHandlerArgs,
} from "eve/channels";
import type { Delivery } from "eve/sessions";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import scheduledRunChannel from "@agent/channels/scheduled-run";
import { workerTurn } from "@agent/lib/registry/eve-words";
import {
  sourceCreate,
  sourceRespond,
  sourceSend,
} from "@tests/helpers/eve-sinks";
import { seedPrompts } from "@tests/helpers/prompts";

// The ledger's store, which the door writes each turn's digests to first: this test holds no
// database, so it stands in for the store at its own module, as the dispatch tests do (PRG253).
vi.mock("@db/services/session-words", () => ({
  recordSessionDigests: vi.fn<() => Promise<void>>(() => Promise.resolve()),
}));

const scheduledRunPaths = [
  "/internal/scheduled-run/report",
  "/internal/scheduled-run/respond",
] as const;

describe("scheduled run channel authentication", () => {
  for (const path of scheduledRunPaths) {
    it(`rejects an unauthenticated request to ${path}`, async () => {
      const route = scheduledRunChannel.routes.find(
        (candidate) =>
          candidate.transport !== "websocket" &&
          candidate.method === "POST" &&
          candidate.path === path
      );
      if (!route || route.transport === "websocket") {
        throw new Error(`The scheduled run route ${path} is unavailable.`);
      }

      const response = await route.handler(
        new Request(`https://assistant.example${path}`, {
          body: "not valid JSON",
          method: "POST",
        }),
        unexpectedRouteContext()
      );

      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toBe("Bearer");
    });

    it(`takes this server's own secret on ${path}, and nothing else that looks like it`, async () => {
      vi.stubEnv("MESSAGING_SWEEP_SECRET", "a-secret-for-this-test");
      try {
        const route = scheduledRunChannel.routes.find(
          (candidate) =>
            candidate.transport !== "websocket" &&
            candidate.method === "POST" &&
            candidate.path === path
        );
        if (!route || route.transport === "websocket") {
          throw new Error(`The scheduled run route ${path} is unavailable.`);
        }
        const asking = (authorization: string) =>
          route.handler(
            new Request(`https://assistant.example${path}`, {
              body: "{}",
              headers: { authorization },
              method: "POST",
            }),
            unexpectedRouteContext()
          );
        expect((await asking("Bearer not-the-secret")).status).toBe(401);
        // Past the door, whatever an empty body then gets from the route itself.
        const past = await asking("Bearer a-secret-for-this-test").then(
          (response) => response.status,
          () => "the route read it"
        );
        expect(past).not.toBe(401);
      } finally {
        vi.unstubAllEnvs();
      }
    });
  }
});

describe("scheduled run channel handoff", () => {
  it("starts a scheduled worker from the channel's native receive hook", async () => {
    const send = vi
      .fn<EveSourceSinks["send"]>()
      .mockResolvedValue(workerDelivery());
    const end = vi.fn<ChannelSource["end"]>();
    const source: ChannelSource = {
      cancel: vi.fn<ChannelSource["cancel"]>(),
      clear: vi.fn<ChannelSource["clear"]>(),
      compact: vi.fn<ChannelSource["compact"]>(),
      create: sourceCreate(vi.fn<EveSourceSinks["create"]>()),
      end,
      respond: sourceRespond(vi.fn<EveSourceSinks["respond"]>()),
      send: sourceSend(send),
    };
    const from = vi.fn<(address: string) => ChannelSource>(() => source);
    const receive = scheduledRunChannel.receive;
    if (!receive) throw new Error("The scheduled-run channel cannot receive.");
    const auth = {
      attributes: { scheduledRunId: "00000000-0000-4000-8000-000000000001" },
      authenticator: "scheduled-worker",
      principalId: "user-1",
      principalType: "user" as const,
    };

    // A scheduled run's opening, as the dispatcher hands it eve: the registry's words, made by the
    // door and carried in the target, with eve's own message empty (PRG231, PRG265).
    const opening = await workerTurn(
      seedPrompts.text("message/routine.opening"),
      {
        conversationId: null,
      }
    );
    const result = await receive(
      {
        auth,
        message: z.custom<EveModelWords>().parse(""),
        target: {
          restart: true,
          runId: "00000000-0000-4000-8000-000000000001",
          carried: opening,
        },
      },
      {
        from,
        resolveSession: vi
          .fn<ChannelResolveSession>()
          .mockResolvedValue(undefined),
      }
    );

    expect(from).toHaveBeenCalledExactlyOnceWith(
      "scheduled-run:00000000-0000-4000-8000-000000000001"
    );
    expect(end).toHaveBeenCalledExactlyOnceWith({
      reason: "Scheduled worker exceeded its runtime.",
    });
    expect(send).toHaveBeenCalledWith(
      "Complete this user-owned scheduled task in an isolated background session.",
      expect.objectContaining({
        auth,
        title: "Scheduled run 00000000-0000-4000-8000-000000000001",
      })
    );
    expect(result.sessionId).toBe("worker-session");
  });
});

function unexpectedRouteContext() {
  return {
    attachSession: unexpectedRouteRequest,
    describe: unexpectedRouteRequest,
    from: unexpectedRouteRequest,
    invokeTool: unexpectedRouteRequest,
    listSkillFiles: unexpectedRouteRequest,
    params: {},
    readSkill: unexpectedRouteRequest,
    requestIp: null,
    resolveSession: unexpectedRouteRequest,
    to: unexpectedRouteRequest,
    waitUntil: unexpectedRouteRequest,
  } satisfies RouteHandlerArgs;
}

function unexpectedRouteRequest(): never {
  throw new Error("The request should stop at authentication.");
}

function workerDelivery(): Delivery {
  return {
    deliveryId: "worker-delivery",
    result: vi.fn<Delivery["result"]>(),
    sessionId: "worker-session",
    stream: vi.fn<Delivery["stream"]>(),
  };
}
