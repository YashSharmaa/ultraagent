/**
 * The route a host with no schedule runner calls. It starts turns, so the secret is the
 * whole of what stands in front of it, and a wrong one has to be as good as none.
 */
import type * as EveChannels from "eve/channels";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sweeps = vi.hoisted(() => ({ count: 0, due: 0, tasks: 0, live: 0 }));

vi.mock("eve/channels", async (importOriginal) => ({
  ...(await importOriginal<typeof EveChannels>()),
  defineChannel: <T>(definition: T) => definition,
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@compose/production", () => ({ productionComposition: {} }));
vi.mock("@agent/lib/messaging/sweep", () => ({
  sweepMessaging: () => {
    sweeps.count += 1;
    return Promise.resolve({ swept: 0 });
  },
}));

vi.mock("@agent/lib/orchestration/sweep", () => ({
  sweepTasks: () => {
    sweeps.tasks += 1;
    return Promise.resolve({ recovered: 0 });
  },
}));

vi.mock("@agent/lib/schedules/dispatch", () => ({
  dispatchDueWork: () => {
    sweeps.due += 1;
    return Promise.resolve({ runs: 0 });
  },
}));

vi.mock("@agent/lib/live/offer", () => ({
  sweepLiveHandoffs: () => {
    sweeps.live += 1;
    return Promise.resolve(0);
  },
}));

const { default: operations } = await import("@agent/channels/messaging-ops");

interface SweepRoute {
  handler(
    request: Request,
    args: { readonly to: () => undefined }
  ): Promise<Response>;
}
// SAFETY: `defineChannel` is mocked above to return its definition unchanged.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The parts of a definition this test calls.
const { routes } = operations as unknown as {
  readonly routes: readonly SweepRoute[];
};

function ask(authorization?: string) {
  const [route] = routes;
  if (!route) throw new Error("There is no sweep route.");
  return route.handler(
    new Request("https://agent.example/internal/messaging/sweep", {
      method: "POST",
      headers: authorization === undefined ? {} : { authorization },
      body: "{}",
    }),
    { to: () => undefined }
  );
}

beforeEach(() => {
  sweeps.count = 0;
  sweeps.due = 0;
  sweeps.tasks = 0;
  sweeps.live = 0;
  vi.stubEnv("MESSAGING_SWEEP_SECRET", "the-right-secret");
  vi.stubEnv("VERCEL", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the sweep route", () => {
  it("runs for whoever holds the secret", async () => {
    const response = await ask("Bearer the-right-secret");
    expect(response.status).toBe(200);
    expect(sweeps.count).toBe(1);
    // A host with no schedule runner has only this to bring a reminder due.
    expect(sweeps.due).toBe(1);
    // Or to find work whose worker died.
    expect(sweeps.tasks).toBe(1);
    // And to end a live link that ran out or was switched off (CB1).
    expect(sweeps.live).toBe(1);
  });

  it.each([
    ["a wrong secret", "Bearer the-wrong-secret"],
    ["the secret with more after it", "Bearer the-right-secret-and-more"],
    ["the start of the secret", "Bearer the-right"],
    ["the secret with another scheme", "Basic the-right-secret"],
    ["the secret alone", "the-right-secret"],
    ["no secret at all", "Bearer "],
  ])("does not run for %s", async (_name, authorization) => {
    const response = await ask(authorization);
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(sweeps.count).toBe(0);
    expect(sweeps.due).toBe(0);
    expect(sweeps.tasks).toBe(0);
    expect(sweeps.live).toBe(0);
  });

  it("does not run for no header", async () => {
    const response = await ask();
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(sweeps.count).toBe(0);
  });

  it("opens for nobody when the secret is not set, whatever they send", async () => {
    vi.stubEnv("MESSAGING_SWEEP_SECRET", "");
    for (const guess of [
      "Bearer ",
      "Bearer undefined",
      "Bearer the-right-secret",
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One request at a time, for a count that means something.
      const response = await ask(guess);
      expect(response.status).toBeGreaterThanOrEqual(400);
    }
    expect(sweeps.count).toBe(0);
  });
});
