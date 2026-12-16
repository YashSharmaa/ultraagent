/**
 * The sign-up page and a number the founders accepted from the waitlist (FD2, decision CBT11):
 * typed at `/`, a number holding a place in a market taking testers reads as invited, so the page
 * opens the chat as an open market does; any other number there keeps today's invite-only answer.
 * Nothing is kept by `view`, and the place is looked up by the number's keyed hash alone.
 */
import type * as EveChannels from "eve/channels";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import { subjectHash } from "@shared/identity/subject-hash";
import { everySignoff } from "@tests/helpers/compliance";

const accepted = "+61412345678";
const asked = vi.hoisted(() => {
  const hashes: string[] = [];
  /** The visits `start` kept, by the market each starts in (CBA4). */
  const visits: { readonly market?: string | undefined }[] = [];
  return { hashes, visits };
});

/** Where Australia stands: `internal` with the founders, where testers come in (answer (a)). */
const standing = vi.hoisted(() => ({ status: "internal" }));
const planeAt = (status: string) =>
  buildEffectiveControlPlane({
    file: controlPlane,
    declarations: adapterRegistry.map((definition) => definition.handling),
    layers: [
      {
        source: "db",
        entries: [
          { path: "markets.au.status", value: status },
          // As the host's derive states it (CBA5).
          { path: "markets.closed-beta.status", value: "internal" },
          { path: "markets.us.status", value: "internal" },
          { path: "markets.us-ca.status", value: "internal" },
          { path: "markets.us-co.status", value: "internal" },
          { path: "markets.us-ny.status", value: "internal" },
        ],
      },
    ],
  });

vi.mock("eve/channels", async (importOriginal) => ({
  ...(await importOriginal<typeof EveChannels>()),
  defineChannel: <T>(definition: T) => definition,
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/request-windows", () => ({
  takeRequestSlot: () => Promise.resolve(true),
}));
vi.mock("@db/services/beta", () => ({
  inviteCodeHash: (code: string) => code,
  inviteCounts: () => Promise.resolve({ taken: 0, takenByThem: 0 }),
  inviteForPage: () => Promise.resolve(undefined),
  grantHolds: (
    ...[, input]: readonly [
      unknown,
      { readonly numberHash: string; readonly market: string },
    ]
  ) => {
    asked.hashes.push(input.numberHash);
    return Promise.resolve(
      (input.market === "au" &&
        input.numberHash === subjectHash("waitlist", "+61412345678")) ||
        // A seat in the closed beta's market of places alone, for one Ghanaian number (CBA4) and
        // one German number, from a market the file holds (CBA14).
        (input.market === "closed-beta" &&
          (input.numberHash === subjectHash("waitlist", "+233241234567") ||
            input.numberHash === subjectHash("waitlist", "+4915123456789"))) ||
        // A place in each US state with a market of its own (CBA14).
        (input.market === "us-ca" &&
          input.numberHash === subjectHash("waitlist", "+14155552671")) ||
        (input.market === "us-co" &&
          input.numberHash === subjectHash("waitlist", "+13035552671")) ||
        (input.market === "us-ny" &&
          input.numberHash === subjectHash("waitlist", "+12125552671"))
    );
  },
}));
vi.mock("@db/services/portal", () => ({
  portalVisitState: () => Promise.resolve(undefined),
  recordPortalVisit: (
    ...[, visit]: readonly [unknown, { readonly market?: string | undefined }]
  ) => {
    asked.visits.push(visit);
    return Promise.resolve();
  },
}));
// A deployment with a Telegram bot, so `start` has a way into the chat to hand over (CBA4).
vi.mock("@compose/door", () => ({
  openDoor: (...[, channel]: readonly [unknown, string]) =>
    channel === "telegram"
      ? Promise.resolve({
          reachLink: () => Promise.resolve("https://t.me/agent_test_bot"),
        })
      : Promise.reject(new Error("No door in this test.")),
}));
vi.mock("@db/services/installation-secrets", () => ({
  getInstallationSecrets: () =>
    Promise.resolve({ secretEncryptionKey: "a-test-key" }),
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      effective: () => {
        const effective = planeAt(standing.status);
        return Promise.resolve({
          plane: effective.plane,
          version: effective.version,
          signoffs: everySignoff,
        });
      },
    },
  },
}));
vi.mock("@agent/lib/messaging/portal", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  teamPassHolds: () => Promise.resolve(false),
  mintVisit: (now: number) =>
    Promise.resolve({
      token: "go_test-start-token",
      ref: "ABC123",
      watch: "w".repeat(32),
      expiresAt: now + 60_000,
    }),
  verifiedStart: (_token: string, now: number) =>
    Promise.resolve({ ref: "ABC123", expiresAt: now + 60_000 }),
}));

const { default: channel } = await import("@agent/channels/portal");

interface CapturedDefinition {
  readonly routes: readonly {
    readonly path: string;
    handler(
      request: Request,
      context: { params: Record<string, string> }
    ): Promise<Response>;
  }[];
}
// SAFETY: `defineChannel` is mocked above to return its definition unchanged.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The channel value is opaque by design.
const { routes } = channel as unknown as CapturedDefinition;

async function view(number: string) {
  const route = routes.find((candidate) => candidate.path === "/portal/view");
  if (!route) throw new Error("No view route.");
  const response = await route.handler(
    new Request("https://example.com/portal/view", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ number }),
    }),
    { params: {} }
  );
  expect(response.status).toBe(200);
  return z.object({ kind: z.string() }).parse(await response.json());
}

describe("the sign-up page for an accepted number, where the founders stand (CBT1, CBT11)", () => {
  it("opens the chat for the number the founders accepted", async () => {
    standing.status = "internal";
    expect((await view(accepted)).kind).toBe("open");
    expect(asked.hashes).toContain(subjectHash("waitlist", accepted));
    expect(asked.hashes.join(" ")).not.toContain("412345678");
  });

  it("keeps today's waitlist answer for any other number there", async () => {
    standing.status = "internal";
    expect((await view("+61412345679")).kind).toBe("waitlist");
  });
});

describe("the same at a market standing at beta (LB2)", () => {
  it("opens the chat for the accepted number, and invite-only for any other", async () => {
    standing.status = "beta";
    // Past the page's cached view of every market, so the new standing is read.
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60 * 60 * 1000);
    expect((await view(accepted)).kind).toBe("open");
    expect((await view("+61412345679")).kind).toBe("invite_only");
  });
});

describe("a number seated in the closed beta's market of places alone (CBA4)", () => {
  it("opens the chat for a +233 number with a place there, and keeps Ghana's waitlist for any other", async () => {
    standing.status = "internal";
    expect((await view("+233241234567")).kind).toBe("open");
    expect(asked.hashes).toContain(subjectHash("waitlist", "+233241234567"));
    expect((await view("+233241234568")).kind).toBe("waitlist");
  });
});

describe("the portal's start for a number seated in the market of places alone (CBA4)", () => {
  it("starts the visit in closed-beta and hands over the way into the chat, and keeps none for another +233 number", async () => {
    standing.status = "internal";
    const start = routes.find(
      (candidate) => candidate.path === "/portal/start"
    );
    if (!start) throw new Error("No start route.");
    const startWith = async (number: string) => {
      const response = await start.handler(
        new Request("https://example.com/portal/start", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            start: "go_test-start-token",
            watch: "w".repeat(32),
            number,
            device: "android",
          }),
        }),
        { params: {} }
      );
      return { status: response.status, text: await response.text() };
    };
    asked.visits.length = 0;
    const seated = await startWith("+233241234567");
    expect(seated.status).toBe(200);
    expect(seated.text).toContain("t.me/agent_test_bot");
    expect(asked.visits.map((visit) => visit.market)).toEqual(["closed-beta"]);
    asked.visits.length = 0;
    const other = await startWith("+233241234568");
    expect(other.text).not.toContain("t.me/agent_test_bot");
    expect(asked.visits).toEqual([]);
  });
});

describe("a tester placed in a US state, and one seated from a held market, at the sign-up page (CBA14)", () => {
  async function startWith(number: string) {
    const start = routes.find(
      (candidate) => candidate.path === "/portal/start"
    );
    if (!start) throw new Error("No start route.");
    const response = await start.handler(
      new Request("https://example.com/portal/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          start: "go_test-start-token",
          watch: "w".repeat(32),
          number,
          device: "android",
        }),
      }),
      { params: {} }
    );
    return { status: response.status, text: await response.text() };
  }

  it("opens the page under the US view for a place in us-ca, us-co or us-ny, and starts the visit in that state's own market", async () => {
    standing.status = "internal";
    /* oxlint-disable eslint/no-await-in-loop -- One number at a time through the page. */
    for (const [number, market] of [
      ["+14155552671", "us-ca"],
      ["+13035552671", "us-co"],
      ["+12125552671", "us-ny"],
    ] as const) {
      expect({ number, kind: (await view(number)).kind }).toEqual({
        number,
        kind: "open",
      });
      asked.visits.length = 0;
      const started = await startWith(number);
      expect(started.status).toBe(200);
      expect(started.text).toContain("t.me/agent_test_bot");
      expect(asked.visits.map((visit) => visit.market)).toEqual([market]);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    // Another number in the same state holds no place: the page keeps it on the waitlist path.
    expect((await view("+14155552672")).kind).not.toBe("open");
  });

  it("opens the page for a German number seated from the EU's held market, and starts its visit in closed-beta", async () => {
    standing.status = "internal";
    expect((await view("+4915123456789")).kind).toBe("open");
    asked.visits.length = 0;
    const started = await startWith("+4915123456789");
    expect(started.text).toContain("t.me/agent_test_bot");
    expect(asked.visits.map((visit) => visit.market)).toEqual(["closed-beta"]);
    expect((await view("+4915123456788")).kind).not.toBe("open");
  });
});
