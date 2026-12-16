/**
 * The memory page's Mini App opening (`agent/channels/app-open.ts`), on the real channel and a real
 * composition on the real config. Its form posts to `/grant/<token>/open`, whose check
 * (`app/_lib/public-form.ts`) refuses `Origin: null`, and a browser sends `Origin: null` on a form
 * posted from a page whose referrer policy is `no-referrer`. So the page itself must send the
 * referrer to its own origin, or the memory page never opens from a Telegram chat (cold audit 28).
 */
import type * as EveChannels from "eve/channels";
import { describe, expect, it, vi } from "vitest";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";

const composition = createComposition({
  file: controlPlane,
  registry: adapterRegistry,
  production: false,
  readEnv: () => undefined,
});

vi.mock("eve/channels", async (importOriginal) => ({
  ...(await importOriginal<typeof EveChannels>()),
  // The channel value hides its parts. A test needs to call them.
  defineChannel: <T>(definition: T) => definition,
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@compose/production", () => ({
  get productionComposition() {
    return {
      source: composition.source,
      stackFor: () => ({
        channel: {
          appFrameOrigins: () => Promise.resolve(["https://web.telegram.org"]),
        },
      }),
    };
  },
}));

const { default: channel } = await import("@agent/channels/app-open");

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

function open(token: string) {
  const route = routes.find(
    (candidate) => candidate.path === "/app-open/memory/:token"
  );
  if (!route) throw new Error("No opening route.");
  return route.handler(
    new Request(`https://example.com/app-open/memory/${token}`),
    { params: { token } }
  );
}

describe("the memory page's Mini App opening", () => {
  const token = "M".repeat(43);

  it("sends its referrer to its own origin, so the one-time link's form is not posted with Origin: null", async () => {
    const response = await open(token);
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(html).toContain(`action="/grant/${token}/open"`);
    expect(response.headers.get("referrer-policy")).toBe("same-origin");
    expect(html).toContain('<meta name="referrer" content="same-origin">');
    expect(html).not.toContain('content="no-referrer"');
  });
});
