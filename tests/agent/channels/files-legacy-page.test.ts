/**
 * Pages kept as HTML before wave 4 opened for their owner under the old share script's hash (HP9),
 * for the 7 days a made file lasts. That was in v0.7.0; no code writes such a row, so the branch,
 * its script and its hash are gone (cold audit 300). A row of that shape, if one were left, opens
 * as gone, with no HTML and no script allowed.
 */
import type * as EveChannels from "eve/channels";
import { describe, expect, it, vi } from "vitest";
import type { MadeFileRow } from "@db/services/files";

const token = "T".repeat(43);
const html = new TextEncoder().encode(
  '<!doctype html><title>Old</title><button id="share">Share</button>'
);

vi.mock("eve/channels", async (importOriginal) => ({
  ...(await importOriginal<typeof EveChannels>()),
  // The channel value hides its parts. A test needs to call them.
  defineChannel: <T>(definition: T) => definition,
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/files", () => ({
  readMadeFileByToken: () =>
    Promise.resolve({
      id: "file-1",
      kind: "page",
      format: "html",
      market: "au",
      blobKey: "pages/old.html",
      title: "Old",
      name: "old.html",
      mediaType: "text/html",
      shareTokenHash: null,
      shareExpiresAt: null,
    } satisfies Partial<MadeFileRow>),
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    stackFor: () => ({ blob: { get: () => Promise.resolve(html) } }),
    source: { effective: () => Promise.reject(new Error("not asked")) },
  },
}));

const { default: channel } = await import("@agent/channels/files");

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

describe("a page kept as HTML before wave 4, opened by its owner", () => {
  it("is gone, with no HTML body and no script allowed", async () => {
    const route = routes.find(
      (candidate) =>
        candidate.path === "/files/:token" && candidate.method === "GET"
    );
    if (!route) throw new Error("No page route.");
    const response = await route.handler(
      new Request(`https://example.com/files/${token}`),
      { params: { token } }
    );
    const body = await response.text();
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(body).not.toContain('<button id="share">');
    expect(response.headers.get("content-security-policy") ?? "").not.toMatch(
      /script-src 'sha256-/u
    );
  });
});
