/**
 * A host with no schedule runner calls `/internal/ledger/<job>` for the ledger's jobs. Every
 * deletion's second pass is one of them (finding 29 of the cold audit), or on such a host a late
 * cost or usage row of someone who was deleted would stay.
 */
import type * as EveChannels from "eve/channels";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const passes = vi.hoisted(() => ({ late: 0 }));

vi.mock("eve/channels", async (importOriginal) => ({
  ...(await importOriginal<typeof EveChannels>()),
  defineChannel: <T>(definition: T) => definition,
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@compose/production", () => ({
  productionComposition: {},
  ledgerJobs: {},
}));
vi.mock("@db/services/erasure", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  eraseLateRows: () => {
    passes.late += 1;
    return Promise.resolve(0);
  },
}));

const { default: operations } = await import("@agent/channels/messaging-ops");

interface Route {
  readonly path?: string;
  readonly pattern?: string;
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

function ledgerRoute() {
  const route = routes.find((each) =>
    JSON.stringify(each).includes("/internal/ledger/:job")
  );
  if (!route) throw new Error("There is no ledger route.");
  return route;
}

beforeEach(() => {
  passes.late = 0;
  vi.stubEnv("MESSAGING_SWEEP_SECRET", "the-right-secret");
  vi.stubEnv("VERCEL", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the ledger's job route", () => {
  it("runs every deletion's second pass for whoever holds the secret", async () => {
    const response = await ledgerRoute().handler(
      new Request("https://agent.example/internal/ledger/erasure-late-rows", {
        method: "POST",
        headers: { authorization: "Bearer the-right-secret" },
        body: "{}",
      }),
      { params: { job: "erasure-late-rows" }, to: () => undefined }
    );
    expect(response.status, "a host with no runner cannot reach it").toBe(200);
    expect(passes.late).toBe(1);
  });

  it("does not run it without the secret", async () => {
    const response = await ledgerRoute().handler(
      new Request("https://agent.example/internal/ledger/erasure-late-rows", {
        method: "POST",
        headers: { authorization: "Bearer the-wrong-secret" },
        body: "{}",
      }),
      { params: { job: "erasure-late-rows" }, to: () => undefined }
    );
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(passes.late).toBe(0);
  });
});
