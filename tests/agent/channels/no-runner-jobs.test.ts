/**
 * A host with no schedule runner calls a route for each of the timers (cold audit 29, decision
 * A2V14): every schedule in `agent/schedules` has a job a route runs, so none of them stops on a
 * host that sets `EVE_SCHEDULES_DISABLED` everywhere. This file holds the jobs that had no route:
 * each one is reached for whoever holds the secret, and runs the schedule's own function. The
 * jobs themselves are the boundaries faked.
 */
import type * as EveChannels from "eve/channels";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ran = vi.hoisted((): string[] => []);
const job = (name: string) => () => {
  ran.push(name);
  return Promise.resolve(undefined);
};

vi.mock("eve/channels", async (importOriginal) => ({
  ...(await importOriginal<typeof EveChannels>()),
  defineChannel: <T>(definition: T) => definition,
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@compose/production", () => ({
  productionComposition: {},
  ledgerJobs: {},
  vendorItemJobs: { sweep: job("vendor-items") },
  observabilityJobs: {
    fold: job("usage-fold"),
    minute: job("telemetry-rollups"),
  },
  alertJobs: { tick: job("ops-alerts") },
  statusJobs: { tick: job("status-checks") },
}));
vi.mock("@agent/lib/payments/settle", () => ({
  settleOpenPayments: job("pay-settle"),
}));
vi.mock("@agent/lib/commerce/after-sale-looks", () => ({
  sweepFollowedOrders: job("followed-orders"),
}));
vi.mock("@agent/lib/messaging/invites", () => ({
  sendBetaNotices: job("beta-notices"),
}));
vi.mock("@agent/lib/travel/sweep", () => ({
  sweepTravelDesk: job("travel-holds"),
}));
vi.mock("@db/services/fields-at-rest", () => ({
  sealFieldsAtRest: job("fields-at-rest"),
}));

const { default: operations } = await import("@agent/channels/messaging-ops");

interface Route {
  handler(
    request: Request,
    args: {
      readonly params: Readonly<Record<string, string>>;
      readonly to: () => undefined;
    }
  ): Promise<Response>;
}
// SAFETY: `defineChannel` is mocked above to return its definition unchanged.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The parts of a definition this test calls.
const { routes } = operations as unknown as {
  readonly routes: readonly Route[];
};

function routeOf(path: string) {
  const route = routes.find((each) => JSON.stringify(each).includes(path));
  if (!route) throw new Error(`There is no ${path} route.`);
  return route;
}

beforeEach(() => {
  ran.length = 0;
  vi.stubEnv("MESSAGING_SWEEP_SECRET", "the-right-secret");
  vi.stubEnv("VERCEL", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const jobs = [
  ["/internal/ledger/:job", "vendor-items"],
  ["/internal/ledger/:job", "usage-fold"],
  ["/internal/ledger/:job", "telemetry-rollups"],
  // The pass that seals in place what was kept before sealing began (DAR6).
  ["/internal/ledger/:job", "fields-at-rest"],
  ["/internal/proactive/:job", "pay-settle"],
  ["/internal/proactive/:job", "ops-alerts"],
  ["/internal/proactive/:job", "status-checks"],
  ["/internal/proactive/:job", "travel-holds"],
  ["/internal/proactive/:job", "followed-orders"],
  ["/internal/proactive/:job", "beta-notices"],
] as const;

describe("the timers a host with no runner calls (cold audit 29)", () => {
  it.each(jobs)(
    "%s runs %s for whoever holds the secret",
    async (path, name) => {
      const response = await routeOf(path).handler(
        new Request(`https://agent.example${path.replace(":job", name)}`, {
          method: "POST",
          headers: { authorization: "Bearer the-right-secret" },
          body: "{}",
        }),
        { params: { job: name }, to: () => undefined }
      );
      expect(response.status, `a host with no runner cannot run ${name}`).toBe(
        200
      );
      expect(ran).toEqual([name]);
    }
  );

  it.each(jobs)("%s does not run %s without the secret", async (path, name) => {
    const response = await routeOf(path).handler(
      new Request(`https://agent.example${path.replace(":job", name)}`, {
        method: "POST",
        headers: { authorization: "Bearer the-wrong-secret" },
        body: "{}",
      }),
      { params: { job: name }, to: () => undefined }
    );
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(ran).toEqual([]);
  });
});
