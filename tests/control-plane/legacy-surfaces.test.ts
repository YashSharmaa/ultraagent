/**
 * The older surfaces, in production. Real config, registry and gate. No vendor traffic
 * leaves this machine: Kernel points at a local fake, and no model call is made.
 */
import { createServer } from "node:http";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type * as MessagingService from "@db/services/messaging";
import { toolContextFor } from "@tests/helpers/tool-context";

// Each case loads the composition root afresh in production (`inProduction`), whose first load
// takes 2.6 s alone and went past the 5 s default in two of four full parallel runs, so every case
// has the time that loading needs (decision B2Y2).
vi.setConfig({ testTimeout: 30_000 });

const stored = vi.hoisted(() => {
  const rows: { path: string; value: boolean | string | string[] }[] = [];
  const declines: string[] = [];
  return {
    rows,
    declines,
    runLeases: new Set<string>(),
    reportLeases: new Set<string>(),
  };
});

vi.mock("@db/services/scheduled-agent-run-leases", () => ({
  isScheduledAgentRunLeaseActive: (runId: string, token: string) =>
    Promise.resolve(stored.runLeases.has(`${runId}:${token}`)),
  isScheduledReportLeaseActive: (runId: string, token: string) =>
    Promise.resolve(stored.reportLeases.has(`${runId}:${token}`)),
}));

vi.mock("@db/services/control-plane", () => ({
  listControlPlaneOverrides: () => Promise.resolve(stored.rows),
  insertControlPlaneDecisions: () => Promise.resolve(),
}));
vi.mock("@db/services/compliance", async () => ({
  listSignoffs: (await import("@tests/helpers/compliance")).readEverySignoff,
}));
vi.mock("@db/services/messaging", async (original) => ({
  ...(await original<typeof MessagingService>()),
  claimDecline: (...[, input]: readonly [never, { handleHash: string }]) => {
    const first = !stored.declines.includes(input.handleHash);
    stored.declines.push(input.handleHash);
    return Promise.resolve(first);
  },
}));
vi.mock("@db/services/browsers", () => ({
  createBrowserSession: () => Promise.resolve(),
  listBrowserSessions: () => Promise.resolve([]),
  deleteBrowserSession: () => Promise.resolve(),
}));
vi.mock("@db/services/browser-traces", () => ({
  recordBrowserTraceDomains: () => Promise.resolve(),
}));
vi.mock("@agent/subagents/browser-agent/lib/access", () => ({
  requireWorkerScope: () => Promise.resolve({ userId: "u", workspaceId: "w" }),
}));
vi.mock("@agent/subagents/browser-agent/lib/owned-browser", () => ({
  requireOwnedBrowserSession: () => Promise.resolve(),
}));

const usNumber = "+12025550123";
const run = "11111111-1111-4111-8111-111111111111";
const lease = "22222222-2222-4222-8222-222222222222";

function auth(phoneNumber?: string, conversationChannel = "eve") {
  return {
    current: {
      authenticator: conversationChannel,
      principalId: "better-auth:u",
      principalType: "user" as const,
      attributes: { conversationChannel, phoneNumber: phoneNumber ?? "" },
    },
    initiator: null,
  };
}

async function inProduction(extraEnv: Readonly<Record<string, string>> = {}) {
  vi.resetModules();
  stored.declines.length = 0;
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("OPENAI_API_KEY", "test-key");
  vi.stubEnv("SUBJECT_HASH_KEY", "test-subject-key");
  // The ledger at the model's door's own key, which production asks for (H7).
  vi.stubEnv(
    "SESSION_WORDS_KEY",
    "5b0e9c27d4a1f86e3c7b29d0a4e8f51c6d93b27e0a1f4c85d6e2b97a3c0f18d4"
  );
  for (const [name, value] of Object.entries(extraEnv)) {
    vi.stubEnv(name, value);
  }
  const { resolveTurnRouting } = await import("@agent/lib/turn-routing");
  const { productionComposition } = await import("@compose/production");
  const { subjectHash } = await import("@agent/lib/messaging/subject");
  return {
    resolveTurnRouting,
    productionComposition,
    subjectHash,
  };
}

function ctl(market: string, correlationHash?: string) {
  return { market, signal: new AbortController().signal, correlationHash };
}

describe("a session from an older surface, in production", () => {
  it("is not treated as already admitted", async () => {
    stored.rows.length = 0;
    const { resolveTurnRouting, productionComposition } = await inProduction();
    const routing = await resolveTurnRouting(auth(usNumber));
    expect(routing).toMatchObject({ market: "us", asDeployment: false });
    await expect(
      productionComposition
        .stackFor(routing.market, { asDeployment: routing.asDeployment })
        .llm.runtimeModel(
          { route: routing.route, channel: routing.channel },
          ctl(routing.market, routing.correlationHash)
        )
    ).rejects.toMatchObject({ code: "chain.empty" });
  });

  it("is served when the number is on the market's list", async () => {
    const { subjectHash } = await inProduction();
    stored.rows.push(
      { path: "markets.us.status", value: "beta" },
      {
        path: "markets.us.beta.allowlist",
        value: [subjectHash("web", usNumber)],
      },
      { path: "markets.us.channels.web.enabled", value: true }
    );
    const { resolveTurnRouting, productionComposition } = await inProduction();
    const routing = await resolveTurnRouting(auth(usNumber));
    const binding = await productionComposition
      .stackFor(routing.market, { asDeployment: routing.asDeployment })
      .llm.runtimeModel(
        { route: routing.route, channel: routing.channel },
        ctl(routing.market, routing.correlationHash)
      );
    expect(binding.modelContextWindowTokens).toBeGreaterThan(0);
    stored.rows.length = 0;
  });

  it("stops when its channel is switched off, even for someone on the list", async () => {
    const { subjectHash } = await inProduction();
    stored.rows.push(
      { path: "markets.us.status", value: "beta" },
      {
        path: "markets.us.beta.allowlist",
        value: [subjectHash("web", usNumber)],
      },
      { path: "markets.us.channels.web.enabled", value: false }
    );
    const { resolveTurnRouting, productionComposition } = await inProduction();
    const routing = await resolveTurnRouting(auth(usNumber));
    await expect(
      productionComposition
        .stackFor(routing.market, { asDeployment: routing.asDeployment })
        .llm.runtimeModel(
          { route: routing.route, channel: routing.channel },
          ctl(routing.market, routing.correlationHash)
        )
    ).rejects.toMatchObject({ code: "chain.empty" });
    stored.rows.length = 0;
  });

  it("cannot get a market with no phone, or with something that is not a number", async () => {
    stored.rows.length = 0;
    const { resolveTurnRouting } = await inProduction();
    await expect(resolveTurnRouting(auth())).rejects.toThrow("no market");
    await expect(resolveTurnRouting(auth("+999123456789"))).rejects.toThrow(
      "no market"
    );
  });

  it("is routed to a closed market on a number from anywhere else, which then serves nothing", async () => {
    stored.rows.length = 0;
    const { resolveTurnRouting, productionComposition } = await inProduction();
    const routing = await resolveTurnRouting(auth("+818012345678"));
    expect(routing.market).toBe("jp");
    await expect(
      productionComposition
        .stackFor(routing.market, { asDeployment: routing.asDeployment })
        .llm.runtimeModel(
          { route: routing.route, channel: routing.channel },
          ctl(routing.market, routing.correlationHash)
        )
    ).rejects.toMatchObject({ code: "chain.empty" });
  });
});

const scheduledCaller = (
  authenticator: string,
  attributes: Readonly<Record<string, string>>
) => ({
  current: {
    authenticator,
    principalId: "better-auth:u",
    principalType: "user" as const,
    attributes: { conversationChannel: "eve", market: "us", ...attributes },
  },
  initiator: null,
});

describe("work with no person on hand, in production", () => {
  it("a scheduled run takes the market stored with its schedule", async () => {
    stored.runLeases.add(`${run}:${lease}`);
    stored.rows.length = 0;
    const { resolveTurnRouting } = await inProduction();
    const routing = await resolveTurnRouting({
      current: {
        authenticator: "scheduled-worker",
        principalId: "better-auth:u",
        principalType: "user",
        attributes: {
          conversationChannel: "eve",
          conversationId: "c",
          market: "us",
          scheduleId: "s",
          scheduledRunLeaseToken: lease,
          scheduledRunId: run,
          workspaceId: "w",
        },
      },
      initiator: null,
    });
    expect(routing).toMatchObject({ market: "us", asDeployment: true });
  });

  it.each(["scheduled-input", "scheduled-worker", "scheduled-result"])(
    "does not take a session calling itself %s at its word, with no lease",
    async (authenticator) => {
      stored.rows.length = 0;
      stored.runLeases.clear();
      stored.reportLeases.clear();
      const { resolveTurnRouting } = await inProduction();
      await expect(
        resolveTurnRouting(
          scheduledCaller(authenticator, { subjectHash: "made-up" })
        )
      ).rejects.toThrow("no market");
    }
  );

  it("does not take a lease nobody holds, however well it is formed", async () => {
    stored.rows.length = 0;
    stored.runLeases.clear();
    const { resolveTurnRouting } = await inProduction();
    await expect(
      resolveTurnRouting(
        scheduledCaller("scheduled-worker", {
          scheduledRunId: run,
          scheduledRunLeaseToken: lease,
        })
      )
    ).rejects.toThrow("no market");
  });

  it("takes a report's own lease for a report", async () => {
    stored.rows.length = 0;
    stored.reportLeases.add(`${run}:${lease}`);
    const { resolveTurnRouting } = await inProduction();
    await expect(
      resolveTurnRouting(
        scheduledCaller("scheduled-result", {
          scheduleId: "11111111-1111-4111-8111-111111111111",
          scheduledReportLeaseToken: lease,
          scheduledReportSequence: "1",
          scheduledRunId: run,
        })
      )
    ).resolves.toMatchObject({ market: "us", asDeployment: true });
  });

  it("takes an answer to a scheduled worker for that worker, on the worker's lease", async () => {
    stored.rows.length = 0;
    stored.runLeases.add(`${run}:${lease}`);
    const { resolveTurnRouting } = await inProduction();
    const worker = scheduledCaller("scheduled-worker", {
      scheduledRunId: run,
      scheduledRunLeaseToken: lease,
    }).current;
    await expect(
      resolveTurnRouting({
        current: scheduledCaller("scheduled-input", {}).current,
        initiator: worker,
      })
    ).resolves.toMatchObject({ market: "us", asDeployment: true });
  });

  it("a schedule from before markets were stored has none, and says so", async () => {
    stored.rows.length = 0;
    const { resolveTurnRouting } = await inProduction();
    await expect(
      resolveTurnRouting({
        current: {
          authenticator: "scheduled-worker",
          principalId: "better-auth:u",
          principalType: "user",
          attributes: { conversationChannel: "eve", market: "" },
        },
        initiator: null,
      })
    ).rejects.toThrow("no market");
  });

  it("a worker reads the market of the person who started it", async () => {
    stored.rows.length = 0;
    const { resolveTurnRouting } = await inProduction();
    const routing = await resolveTurnRouting({
      current: {
        authenticator: "runtime",
        principalId: "runtime",
        principalType: "service",
        attributes: {},
      },
      initiator: auth(usNumber).current,
    });
    expect(routing).toMatchObject({ market: "us" });
  });
});

describe("the browser worker, through the port", () => {
  let server: Server;
  const vendorCalls: string[] = [];

  beforeAll(async () => {
    server = createServer((request, response) => {
      vendorCalls.push(`${request.method ?? ""} ${request.url ?? ""}`);
      request.resume();
      request.on("end", () => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ id: "p", name: "p", session_id: "b" }));
      });
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const { port } = z.object({ port: z.number() }).parse(server.address());
    vi.stubEnv("KERNEL_BASE_URL", `http://127.0.0.1:${String(port)}`);
    vi.stubEnv("KERNEL_API_KEY", "test-kernel-key");
  });
  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it.each([
    ["policy denies it", false],
    ["policy denies it and it is killed", true],
  ])("sends nothing when %s", async (_name, killed) => {
    vendorCalls.length = 0;
    stored.rows.length = 0;
    if (killed) {
      stored.rows.push({ path: "adapters.kernel.enabled", value: false });
    }
    await inProduction({ KERNEL_API_KEY: "test-kernel-key" });
    const { default: manageBrowsers } =
      await import("@agent/subagents/browser-agent/tools/manage_browsers");
    const context = toolContextFor({
      auth: auth(usNumber),
      parentSessionId: "parent",
    });
    await expect(
      Promise.resolve().then(() =>
        manageBrowsers.execute({ action: "create" }, context)
      )
    ).rejects.toThrow("not available");
    stored.rows.length = 0;
    expect(vendorCalls).toEqual([]);
  });
});
