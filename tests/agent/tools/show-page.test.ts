/**
 * "Show me this page" (decision SW7, I-14): a public address opened in a browser of ours at a
 * phone's size, through the market's own port, pictured one screen at a time, sent with code's own
 * caption and the page's link, and closed again whatever happens; a page that turned the browser
 * away is said as that, with no link. Nothing outside a conversation with the person runs it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import type {
  CreateBrowser,
  PageElement,
  PageSnapshot,
} from "@core/ports/browser";
import { toolContextFor } from "@tests/helpers/tool-context";

interface Sent {
  readonly caption: string | undefined;
  readonly buttons: unknown;
}

interface World {
  turn: boolean;
  /** How far the clock moves while the page opens, as a slow page's does. */
  openingMs: number;
  /** The capture that fails, counted from 1, as a browser that broke part way does. */
  failsAtCapture: number | undefined;
  page: PageSnapshot | undefined;
  moves: boolean[];
  created: CreateBrowser[];
  captures: number;
  destroyed: number;
  sent: Sent[];
}

const world = vi.hoisted((): World => ({
  turn: true,
  openingMs: 0,
  failsAtCapture: undefined,
  page: undefined,
  moves: [],
  created: [],
  captures: 0,
  destroyed: 0,
  sent: [],
}));

vi.mock("@db", () => ({ db: {} }));
vi.mock("@compose/production", () => ({
  productionComposition: {
    source: { effective: () => Promise.resolve({ plane: controlPlane }) },
  },
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  traceMetric: () => undefined,
}));
vi.mock("@agent/lib/messaging/attributes", () => ({
  turnAttributes: () =>
    world.turn
      ? {
          conversationId: "c1",
          conversation: { channel: "telegram", conversationId: "42" },
          market: "us",
          subjectHash: "h",
          turnKey: "turn-1",
          inboundId: 1n,
        }
      : undefined,
}));
vi.mock("@agent/lib/messaging/delivery", () => ({
  sendOwed: (input: {
    readonly file?: { readonly caption?: string; readonly buttons?: unknown };
  }) => {
    world.sent.push({
      caption: input.file?.caption,
      buttons: input.file?.buttons,
    });
    return Promise.resolve("landed");
  },
}));
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: {
        browser: {
          create: (request: CreateBrowser) => {
            world.created.push(request);
            return Promise.resolve({ id: "local-chromium~p1" });
          },
          observe: () => {
            vi.setSystemTime(Date.now() + world.openingMs);
            return Promise.resolve(world.page);
          },
          act: () => Promise.resolve({ moved: world.moves.shift() ?? false }),
          capture: () => {
            world.captures += 1;
            if (world.captures === world.failsAtCapture) {
              return Promise.reject(new Error("The browser broke."));
            }
            return Promise.resolve(new Uint8Array([world.captures]));
          },
          destroy: () => {
            world.destroyed += 1;
            return Promise.resolve();
          },
        },
        media: {
          normalizeImage: (request: { readonly bytes: Uint8Array }) =>
            Promise.resolve({ bytes: request.bytes, mediaType: "image/jpeg" }),
        },
      },
      ctl: () => ({ market: "us", signal: new AbortController().signal }),
    }),
}));

const { showPage } = await import("@agent/tools/show_page");

function reading(
  url: string,
  title: string,
  text: string,
  elements: readonly PageElement[] = []
): PageSnapshot {
  return {
    url,
    title,
    text,
    elements,
    fingerprint: url,
    signals: {
      captcha: false,
      twoFactor: false,
      login: false,
      blocked: false,
      legalNotice: false,
      canvas: false,
    },
  };
}

const context = toolContextFor({
  auth: {
    current: {
      authenticator: "messaging",
      principalId: "better-auth:user-1",
      principalType: "user",
      attributes: {},
    },
    initiator: null,
  },
});

beforeEach(() => {
  // The tests' own clock: only `Date` is faked, so the page's opening can take as long as a case says.
  vi.useFakeTimers({ toFake: ["Date"] });
  world.turn = true;
  world.openingMs = 0;
  world.failsAtCapture = undefined;
  world.moves = [];
  world.created = [];
  world.captures = 0;
  world.destroyed = 0;
  world.sent = [];
  world.page = reading(
    "https://www.decathlon.in/p/cabin-bag",
    "Cabin bag 40 L | Decathlon",
    "Cabin bag 40 L, ₹2,999, in stock, free delivery in 3 days to most places",
    [{ ref: "e1", role: "button", name: "Add to cart" }]
  );
});

afterEach(() => {
  vi.useRealTimers();
});

describe("show_page (SW7)", () => {
  it("opens a phone-sized browser on the address, sends its first screen with its link, and closes it", async () => {
    const result = await showPage.execute(
      { url: "https://www.decathlon.in/p/cabin-bag" },
      context
    );
    expect(world.created).toEqual([
      expect.objectContaining({
        startUrl: "https://www.decathlon.in/p/cabin-bag",
        viewport: { width: 390, height: 844 },
        persistProfile: false,
      }),
    ]);
    expect(world.captures).toBe(1);
    expect(world.destroyed).toBe(1);
    expect(result).toMatchObject({ shown: true, pictures: 1, met: "ok" });
    expect(world.sent).toHaveLength(1);
    expect(world.sent[0]?.caption).toBe(
      "decathlon.in, as my browser sees it now."
    );
    expect(JSON.stringify(world.sent[0]?.buttons)).toContain(
      "https://www.decathlon.in/p/cabin-bag"
    );
  });

  it("sends more screens when asked, one screen down at a time, until the page stops moving", async () => {
    world.moves = [true, false];
    const result = await showPage.execute(
      { url: "https://www.decathlon.in/p/cabin-bag", screens: 3 },
      context
    );
    expect(world.captures).toBe(2);
    expect(result).toMatchObject({ shown: true, pictures: 2 });
    // The caption and the link go once, with the top of the page.
    expect(world.sent[1]?.caption).toBeUndefined();
    expect(world.sent[1]?.buttons).toBeUndefined();
  });

  it("takes every screen asked for on a page slow to open, within the turn's own time (C9)", async () => {
    world.moves = [true, true];
    // Past the 6 s look the tool had of its own: it sent one screen of three and said nothing.
    world.openingMs = 7000;
    const result = await showPage.execute(
      { url: "https://www.decathlon.in/p/cabin-bag", screens: 3 },
      context
    );
    expect(world.captures).toBe(3);
    expect(result).toMatchObject({ shown: true, pictures: 3 });
  });

  it("says how many of the screens asked for came through where the browser broke part way (C9)", async () => {
    world.moves = [true, true];
    world.failsAtCapture = 2;
    const result = await showPage.execute(
      { url: "https://www.decathlon.in/p/cabin-bag", screens: 3 },
      context
    );
    expect(result).toMatchObject({ shown: true, pictures: 1 });
    expect(JSON.stringify(result)).toContain(
      "Only 1 of the 3 screens they asked for came through"
    );
  });

  it("says a page that turned the browser away as that, with no link to it", async () => {
    world.page = reading(
      "https://in.bookmyshow.com/",
      "Attention Required! | Cloudflare",
      "Sorry, you have been blocked"
    );
    const result = await showPage.execute(
      { url: "https://in.bookmyshow.com/", screens: 3 },
      context
    );
    expect(result).toMatchObject({ shown: true, met: "blocked" });
    expect(world.captures).toBe(1);
    expect(world.sent[0]?.caption).toBe(
      "bookmyshow.com turned my browser away. This is what it showed."
    );
    expect(world.sent[0]?.buttons).toBeUndefined();
    expect(world.destroyed).toBe(1);
  });

  it("runs nowhere but a conversation with the person", async () => {
    world.turn = false;
    const result = await showPage.execute(
      { url: "https://www.decathlon.in/p/cabin-bag" },
      context
    );
    expect(result).toMatchObject({ shown: false });
    expect(world.created).toEqual([]);
  });
});
