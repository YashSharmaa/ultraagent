/**
 * A start address a site's budget refuses is kept on the job, as a navigate's is (CO-1, CO-4):
 * `manage_browsers create` meets the same gate, and the person hears whose limit it was, in fixed
 * words with the site's front page, only when the job keeps it (`browser_paced`). Made-up stores.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as EveContext from "eve/context";
import type * as Browsers from "@db/services/browsers";
import { BrowserPacedError } from "@core/ports/browser";
import { pacedSites } from "@core/orchestration/report";
import type { EvidenceItem } from "@core/orchestration/report";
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

interface Recorded {
  readonly kept: EvidenceItem[];
  refuse: Error | undefined;
}

const recorded = vi.hoisted((): Recorded => ({ kept: [], refuse: undefined }));

vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: {
        browser: {
          create: () =>
            recorded.refuse === undefined
              ? Promise.resolve({ id: "b1", createdAt: "2026-11-20T00:00:00Z" })
              : Promise.reject(recorded.refuse),
          destroy: () => Promise.resolve(),
        },
        authorize: () => Promise.resolve({ outcome: "allow", reasons: [] }),
      },
      ctl: () => ({ market: "in", signal: new AbortController().signal }),
      routing: { market: "in" },
    }),
}));
vi.mock("@agent/subagents/browser-agent/lib/access", () => ({
  requireWorkerScope: () =>
    Promise.resolve({ userId: "user-1", workspaceId: "workspace-1" }),
}));
vi.mock("@db/services/browsers", async (original) => ({
  ...(await original<typeof Browsers>()),
  createBrowserSession: () => Promise.resolve(),
}));
vi.mock("@db/services/vault", () => ({
  shownDetailsOf: () => Promise.resolve([]),
}));
vi.mock("@db/services/browser-traces", () => ({
  recordBrowserTraceDomains: () => Promise.resolve(),
}));
vi.mock("@agent/subagents/browser-agent/lib/signin", () => ({
  keptSignIn: () => Promise.resolve(undefined),
}));
vi.mock("@agent/lib/live/watch", () => ({
  takeOverWaited: () => Promise.resolve(undefined),
}));
vi.mock("@agent/subagents/browser-agent/lib/sites", () => ({
  inTheirMarketFor: (address: string) => Promise.resolve(address),
  siteVerdict: () => Promise.resolve({ policy: "allow" }),
  verdictWords: () => undefined,
}));
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: (
    _context: { readonly session: object },
    item: EvidenceItem
  ) => {
    recorded.kept.push(item);
    return Promise.resolve();
  },
}));

const { default: manageBrowsers } =
  await import("@agent/subagents/browser-agent/tools/manage_browsers");

const context = toolContextFor({ parentSessionId: "root-1" });

beforeEach(() => {
  recorded.kept.length = 0;
  recorded.refuse = undefined;
});

describe("a start address a site's budget refuses (CO-1, CO-4)", () => {
  it("is kept on the job, whose limit it was and the minutes, and still refused", async () => {
    recorded.refuse = new BrowserPacedError(
      "site",
      3 * 60_000,
      "store.example"
    );
    await expect(
      manageBrowsers.execute(
        { action: "create", start_url: "https://store.example/products/cabin" },
        context
      )
    ).rejects.toThrow("asked for fewer visits");
    expect(pacedSites(recorded.kept)).toEqual([
      {
        site: "store.example",
        url: "https://store.example/",
        by: "site",
        minutes: 3,
      },
    ]);
  });

  it("keeps nothing for any other failure, or when the browser opens", async () => {
    recorded.refuse = new Error("the browser could not start");
    await expect(
      manageBrowsers.execute(
        { action: "create", start_url: "https://store.example/" },
        context
      )
    ).rejects.toThrow("could not start");
    recorded.refuse = undefined;
    await expect(
      manageBrowsers.execute(
        { action: "create", start_url: "https://store.example/" },
        context
      )
    ).resolves.toMatchObject({ opened: true });
    expect(recorded.kept).toEqual([]);
  });
});
