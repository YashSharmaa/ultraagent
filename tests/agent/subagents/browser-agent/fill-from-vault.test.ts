/**
 * A saved contact or address goes into a site only after their yes to giving that site those
 * details (the founders' answer F10, decision C3F10, finding 236). fill_from_vault asked its own
 * fixed "Okay to fill in your saved details on this page?" before it had read which site the page
 * was on, and never checked share_details' per-site yes, so a yes to one site's question was a yes
 * for whatever page the browser had reached. Now a contact or an address is refused before any
 * question until share_details has a yes for that site with every detail the item would fill. With
 * that yes it is still asked, as every irreversible tool is (decision N1,
 * tests/control-plane/tool-chokepoints.test.ts): the plan's "no second question" waits for the
 * session's word. A login keeps its own question. Every question holds the browser for the answer,
 * and the fill lets that hold go, whatever the item (KF7). The fill re-reads the site, so a page
 * that moved to another site is refused.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type * as EveContext from "eve/context";
import type * as Browsers from "@db/services/browsers";
import type * as Native from "@agent/subagents/browser-agent/lib/autofill/native";
import type { AccessScope } from "@shared/identity/access-scope";
import { toolContextFor } from "@tests/helpers/tool-context";

vi.mock("eve/context", async (original) => ({
  ...(await original<typeof EveContext>()),
  defineState: <T>(_name: string, initial: () => T) => {
    let value = initial();
    return {
      get: () => value,
      update: (change: (current: T) => T) => {
        value = change(value);
      },
    };
  },
}));

interface World {
  kind: "contact" | "address" | "login";
  origin: string;
  /** What reached the page: each fill's tokens. */
  filled: string[][];
  /** Each hold put on the browser while a question waits: its end, 0 for a release. */
  holds: number[];
  /** How many reads of the page's origin fail before one answers. */
  originFails: number;
}
const world = vi.hoisted((): World => ({
  kind: "contact",
  origin: "https://shop.example",
  filled: [],
  holds: [],
  originFails: 0,
}));

vi.mock("@agent/lib/turn-stack", () => {
  const browser = {
    observe: () =>
      Promise.resolve({
        url: `${world.origin}/checkout`,
        title: "",
        text: "",
        elements: [],
        fingerprint: "0",
        signals: {
          captcha: false,
          twoFactor: false,
          login: false,
          blocked: false,
          legalNotice: false,
          canvas: false,
        },
      }),
    debugEndpoint: () => Promise.resolve("ws://x"),
    hold: (_id: string, until: number) => {
      world.holds.push(until);
      return Promise.resolve();
    },
  };
  return {
    requireFeature: () => Promise.resolve(),
    requirePort: () => Promise.resolve(),
    turnStack: () =>
      Promise.resolve({
        stack: { browser },
        ctl: () => ({ market: "us", signal: new AbortController().signal }),
        routing: { market: "us" },
      }),
  };
});
vi.mock("@agent/subagents/browser-agent/lib/access", () => ({
  requireWorkerScope: () =>
    Promise.resolve({ userId: "user-1", workspaceId: "workspace-1" }),
}));
vi.mock("@db/services/browsers", async (original) => ({
  ...(await original<typeof Browsers>()),
  readBrowserSession: () =>
    Promise.resolve({
      sessionId: "b1",
      createdAt: "2026-11-19T00:00:00Z",
      heldBy: null,
    }),
}));
vi.mock("@db/services/vault", () => ({
  readVaultItem: (_scope: AccessScope, id: string) =>
    Promise.resolve({
      id,
      kind: world.kind,
      label: "Saved",
      account: "",
      createdAt: "2026-11-19T00:00:00Z",
      updatedAt: "2026-11-19T00:00:00Z",
    }),
}));
// What the saved item holds: a contact with a name, an email and a phone, and no birthday.
vi.mock("@agent/subagents/browser-agent/lib/autofill/provider", () => ({
  vaultAutofillProvider: {
    listSuggestions: () => Promise.resolve([]),
    materializeClaims: (
      _scope: AccessScope,
      _id: string,
      target: { availableTokens: ReadonlySet<string> }
    ) => {
      const held: Record<World["kind"], readonly string[]> = {
        contact: ["name", "email", "tel"],
        address: ["name", "street-address", "postal-code", "country"],
        login: ["username", "current-password"],
      };
      return Promise.resolve(
        held[world.kind]
          .filter((token) => target.availableTokens.has(token))
          .map((token) => ({ id: token, token, value: `made-up-${token}` }))
      );
    },
  },
}));
vi.mock(
  "@agent/subagents/browser-agent/lib/autofill/native",
  async (original) => ({
    ...(await original<typeof Native>()),
    currentPageOrigin: () => {
      if (world.originFails > 0) {
        world.originFails -= 1;
        return Promise.reject(new Error("The page did not answer."));
      }
      return Promise.resolve(world.origin);
    },
    fillWithNativeAutofill: ({
      claims,
    }: {
      claims: readonly { token: string }[];
    }) => {
      world.filled.push(claims.map(({ token }) => token));
      return Promise.resolve({
        filledClaims: claims.length,
        origin: world.origin,
      });
    },
  })
);
vi.mock("@agent/lib/live/watch", () => ({
  takeOverWaited: () => Promise.resolve(undefined),
}));
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: () => Promise.resolve(undefined),
  noteWorkerRead: () => Promise.resolve(),
}));

const { default: fillFromVault } =
  await import("@agent/subagents/browser-agent/tools/fill_from_vault");
const { updateRun } =
  await import("@agent/subagents/browser-agent/lib/session");

const context = toolContextFor({ parentSessionId: "root-1" });
const input = { browserSessionId: "b1", candidateId: "c1" };

const approval = z
  .looseObject({
    request: z.custom<(context: never) => Promise<string | object>>(
      (value) => value instanceof Function
    ),
  })
  .parse(fillFromVault.approval);

function asked() {
  return approval.request(
    // SAFETY: the gate reads `session`, `toolInput` and `callId`, and nothing else of it.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The fields a gate reads.
    { session: context.session, toolInput: input, callId: "call-1" } as never
  );
}

/** Why the gate refused before any question, or what it answered instead. */
async function refusedFor() {
  const answer = await asked();
  const denied = z
    .object({ type: z.literal("denied"), reason: z.string() })
    .safeParse(answer);
  return denied.success ? denied.data.reason : JSON.stringify(answer);
}

function shareWith(
  site: string,
  kinds: readonly ("name" | "email" | "phone" | "address")[]
) {
  updateRun("b1", (run) => ({
    ...run,
    shared: { ...run.shared, [site]: kinds },
  }));
}

beforeEach(() => {
  world.kind = "contact";
  world.origin = "https://shop.example";
  world.filled = [];
  world.holds = [];
  world.originFails = 0;
  updateRun("b1", (run) => ({ ...run, shared: {} }));
});

describe("fill_from_vault needs share_details' yes for that site (F10)", () => {
  it("refuses a saved contact on a site they have not said yes to, and fills nothing", async () => {
    expect(await refusedFor()).toContain("Call share_details for shop.example");
    await expect(fillFromVault.execute(input, context)).rejects.toThrow(
      /Nothing was filled/u
    );
    expect(world.filled).toEqual([]);
  });

  it("asks and fills a saved contact once share_details has a yes for every detail it holds", async () => {
    shareWith("shop.example", ["name", "email", "phone"]);
    // Still asked: the fill is irreversible, and every irreversible tool asks (decision N1).
    expect(await asked()).toBe("user-approval");
    expect(world.holds[0]).toBeGreaterThan(0);
    await fillFromVault.execute(input, context);
    expect(world.filled).toEqual([["name", "email", "tel"]]);
    // The question held the browser for their answer; the fill lets it go (KF7).
    expect(world.holds.at(-1)).toBe(0);
  });

  it("asks when the gate cannot read the page, and lets the browser's hold go at the fill", async () => {
    shareWith("shop.example", ["name", "email", "phone"]);
    world.originFails = 1;
    expect(await asked()).toBe("user-approval");
    expect(world.holds).toHaveLength(1);
    expect(world.holds[0]).toBeGreaterThan(0);
    await fillFromVault.execute(input, context);
    expect(world.filled).toEqual([["name", "email", "tel"]]);
    expect(world.holds.at(-1)).toBe(0);
  });

  it("refuses when the yes left out a detail the item would fill", async () => {
    shareWith("shop.example", ["name", "email"]);
    expect(await refusedFor()).toContain('"phone"');
  });

  it("refuses the fill when the page has moved to another site since the yes", async () => {
    shareWith("shop.example", ["name", "address"]);
    world.kind = "address";
    expect(await asked()).toBe("user-approval");
    world.origin = "https://elsewhere.example";
    await expect(fillFromVault.execute(input, context)).rejects.toThrow(
      /Nothing was filled/u
    );
    expect(world.filled).toEqual([]);
  });

  it("still asks its own question for a saved login", async () => {
    world.kind = "login";
    expect(await asked()).toBe("user-approval");
  });
});
