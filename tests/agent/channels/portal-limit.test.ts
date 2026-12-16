/**
 * The sign-up page's own routes (`agent/channels/portal.ts`) hold their request limit closed: when
 * the database that counts requests cannot answer, a request is answered busy, never let through
 * uncounted (cold audit 194).
 */
import type * as EveChannels from "eve/channels";
import { describe, expect, it, vi } from "vitest";

const counted = vi.hoisted(() => ({ calls: 0 }));

vi.mock("eve/channels", async (importOriginal) => ({
  ...(await importOriginal<typeof EveChannels>()),
  // The channel value hides its parts. A test needs to call them.
  defineChannel: <T>(definition: T) => definition,
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/request-windows", () => ({
  takeRequestSlot: () => {
    counted.calls += 1;
    return Promise.reject(new Error("The database cannot be reached."));
  },
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      effective: () => {
        throw new Error("Nothing past the limit should be read.");
      },
    },
  },
}));

const { default: channel } = await import("@agent/channels/portal");

interface CapturedDefinition {
  readonly routes: readonly {
    readonly path: string;
    readonly method: string;
    handler(
      request: Request,
      context: { params: Record<string, string> }
    ): Promise<Response>;
  }[];
}
// SAFETY: `defineChannel` is mocked above to return its definition unchanged, and these are the
// parts of that definition a channel hands to the framework.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The channel value is opaque by design.
const { routes } = channel as unknown as CapturedDefinition;

describe("the sign-up page's request limit", () => {
  it("answers busy when the count cannot be read, and reads nothing past it", async () => {
    const route = routes.find(
      (candidate) => candidate.path === "/portal/prepare"
    );
    if (!route) throw new Error("No prepare route.");
    const response = await route.handler(
      new Request("https://example.com/portal/prepare"),
      { params: {} }
    );
    expect(counted.calls).toBe(1);
    expect(response.status).toBe(429);
  });
});
