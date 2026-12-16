/**
 * Browsing a person can see (decision VS1): the worker sends a picture of the page by itself at
 * each milestone of a job, once each, masked by the port's own capture and drawn again as a
 * phone-sized JPEG, with our fixed caption, and never for a session that is not a job. A cart or a
 * checkout is proof (decision CD3): kept, framed, with the part of the page that matters, for the
 * job's result, where a job's carts go together as one album. Since PCM5 a picture goes while the
 * job works only in a booking flow as code holds it: the tests that send hold their yes on the run,
 * and a job with none sends none (the hotel ask of 2026-12-02).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as EveContext from "eve/context";
import type {
  BrowserPort,
  PageElement,
  PageSnapshot,
} from "@core/ports/browser";
import type { MediaPort } from "@core/ports/media";
import {
  showMilestone as showView,
  shownAsMilestone,
} from "@agent/subagents/browser-agent/lib/milestones";
import { viewOf } from "@agent/subagents/browser-agent/lib/reading";
import type * as ScreenModule from "@agent/lib/messaging/screen";
import type { keepProof, ProofCapture } from "@agent/lib/cards/album";
import type { sendPicture } from "@agent/subagents/browser-agent/lib/proof";
import type { noteScreen } from "@agent/subagents/browser-agent/lib/screen";
import { endRun, updateRun } from "@agent/subagents/browser-agent/lib/session";
import { toolContextFor } from "@tests/helpers/tool-context";

interface SentPicture {
  readonly caption: string;
  readonly mediaType: string | undefined;
  readonly bytes: Uint8Array;
  readonly key: string;
  readonly milestone: string | undefined;
  /** Its page's link, as the button beside it (SXS2-P3-3), as it was sent: none where it has none. */
  readonly links: Parameters<typeof sendPicture>[1]["links"];
}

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

const sent = vi.hoisted(() => {
  const pictures: SentPicture[] = [];
  const proofs: ProofCapture[] = [];
  /** What the job's screen was handed, and whether it shows here (decision SW4). */
  const screen: { milestone: string | undefined; taken: boolean }[] = [];
  return { pictures, proofs, job: true, screen, screenShows: false };
});

// Where the job's screen shows in the chat, a milestone's picture is a frame of it (SW4).
vi.mock("@agent/subagents/browser-agent/lib/screen", () => ({
  noteScreen: (...[, , , options]: Parameters<typeof noteScreen>) => {
    sent.screen.push({
      milestone: options?.milestone?.kind,
      taken: options?.taken !== undefined,
    });
    return Promise.resolve(sent.screenShows);
  },
}));

// The boundary's browser step off: each page's view is as v0.33.7 read it, its words as written.
vi.mock("@agent/lib/messaging/screen", async (original) => ({
  ...(await original<typeof ScreenModule>()),
  boundaryOn: () => Promise.resolve(false),
}));

vi.mock("@agent/lib/cards/album", () => ({
  keepProof: (...[, capture]: Parameters<typeof keepProof>) => {
    sent.proofs.push(capture);
    return Promise.resolve(true);
  },
}));

vi.mock("@agent/subagents/browser-agent/lib/proof", () => ({
  sayStatus: () => undefined,
  sendPicture: (
    ...[, picture, key, milestone]: Parameters<typeof sendPicture>
  ) => {
    sent.pictures.push({
      caption: picture.caption,
      mediaType: picture.mediaType,
      bytes: picture.bytes,
      key,
      milestone,
      links: picture.links,
    });
  },
}));
vi.mock("@agent/lib/orchestration/identity", () => ({
  taskWorkerIdentity: () =>
    sent.job ? { taskId: "task-1", rootId: "task-1" } : undefined,
}));

const context = toolContextFor({ parentSessionId: "root-1" });
const ctl = { market: "in", signal: new AbortController().signal };

/** A milestone of a page, through the page's one view, as the tools hand it on (SCV-PV7). */
async function showMilestone(
  on: typeof context,
  id: string,
  page: PageSnapshot,
  handle: Parameters<typeof showView>[3]
) {
  return showView(on, id, await viewOf(on, page, id), handle);
}
const png = new Uint8Array([137, 80, 78, 71]);
const jpeg = new Uint8Array([255, 216, 255]);

function browser(
  options: { capture?: () => Promise<Uint8Array>; draws?: boolean } = {}
) {
  const capture = vi.fn<BrowserPort["capture"]>(
    options.capture ?? (() => Promise.resolve(png))
  );
  // The product page's own markup names it as the store's title does not.
  const readMedia = vi.fn<BrowserPort["readMedia"]>(() =>
    Promise.resolve({
      url: "https://www.valisetta.example/products/cabin-pro",
      title: "",
      meta: [
        ["og:type", "product"],
        ["og:title", "Cabin Pro Suitcase | Valisetta"],
      ],
      jsonLd: [],
      images: [],
      links: [
        {
          rel: "apple-touch-icon",
          href: "https://www.valisetta.example/icon.png",
          sizes: "180x180",
        },
      ],
      // On the cart, the page's own reading of its order summary (CD3).
      focus: { x: 40, y: 180, width: 1200, height: 420, viewportWidth: 1280 },
    })
  );
  const normalizeImage = vi.fn<MediaPort["normalizeImage"]>(() =>
    options.draws === false
      ? Promise.reject(new Error("no"))
      : Promise.resolve({
          bytes: jpeg,
          mediaType: "image/jpeg",
          width: 1280,
          height: 800,
          droppedFrames: 0,
        })
  );
  return {
    capture,
    normalizeImage,
    handle: {
      port: { capture, readMedia },
      stack: { media: { normalizeImage } },
      ctl,
    },
  };
}

let refs = 0;
function element(role: string, name: string, extra: Partial<PageElement> = {}) {
  refs += 1;
  return { ref: `e${String(refs)}`, role, name, ...extra };
}

function reading(
  url: string,
  title: string,
  text: string,
  elements: readonly PageElement[],
  fingerprint: string
): PageSnapshot {
  return {
    url,
    title,
    text,
    elements,
    fingerprint,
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

const results = reading(
  "https://www.valisetta.example/search?q=cabin",
  "Search: cabin – Valisetta",
  "Cabin Pro ₹14,999",
  [element("button", "Add to cart")],
  "f-results"
);
const product = reading(
  "https://www.valisetta.example/products/cabin-pro",
  "Cabin Pro – Valisetta",
  "Cabin Pro ₹14,999 In stock",
  [element("button", "Add to cart")],
  "f-product"
);
const anotherProduct = reading(
  "https://www.valisetta.example/products/cabin-lite",
  "Cabin Lite – Valisetta",
  "Cabin Lite ₹9,999 In stock",
  [element("button", "Add to cart")],
  "f-product-2"
);
const cart = reading(
  "https://www.valisetta.example/cart",
  "Your cart – Valisetta",
  "Cabin Pro ₹14,999 Subtotal ₹14,999",
  [element("button", "Check out")],
  "f-cart"
);
const payment = reading(
  "https://www.valisetta.example/checkouts/cn/abc/payment",
  "Payment – Valisetta",
  "Payment method Total ₹14,999",
  [element("button", "Pay now")],
  "f-payment"
);

/** The pictures go in the background, after the capture: let them land. */
async function settled() {
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

/**
 * Their yes to take the Cabin Pro to its checkout, on this browser's run (RR4): the job is in a
 * booking flow, so its milestones go while it works (PCM5).
 */
function theirYes(...ids: readonly string[]) {
  for (const id of ids) {
    updateRun(id, (run) => ({
      ...run,
      offerPass: {
        kind: "checkout",
        number: 1,
        title: "Cabin Pro",
        site: "valisetta.example",
        price: "₹14,999",
      },
    }));
  }
}

let session = 0;
beforeEach(() => {
  // Each test is a job of its own: no browser run of the one before is left.
  for (const id of [
    `b${String(session)}`,
    `b${String(session)}x`,
    `b${String(session)}y`,
  ]) {
    endRun(id);
  }
  session += 1;
  sent.pictures.length = 0;
  sent.proofs.length = 0;
  sent.screen.length = 0;
  sent.screenShows = false;
  sent.job = true;
});

describe("a milestone where the job's screen shows (SW4)", () => {
  it("is the screen's next frame, and is not sent again by itself", async () => {
    sent.screenShows = true;
    const id = `b${String(session)}`;
    theirYes(id);
    const { handle } = browser();
    await showMilestone(context, id, results, handle);
    await showMilestone(context, id, product, handle);
    await settled();
    expect(sent.pictures).toEqual([]);
    expect(sent.screen).toEqual([
      { milestone: "results", taken: true },
      { milestone: "product", taken: true },
    ]);
  });

  it("asks the screen for a frame of a page that is no milestone", async () => {
    sent.screenShows = true;
    const article = reading(
      "https://news.example.com/story",
      "A story",
      "Words",
      [],
      "f-story-screen"
    );
    await showMilestone(
      context,
      `b${String(session)}`,
      article,
      browser().handle
    );
    expect(sent.screen).toEqual([{ milestone: undefined, taken: false }]);
  });
});

describe("a picture at each milestone, by itself", () => {
  it("sends the results, the product and the step before payment, once each, as JPEGs, and keeps the cart as proof", async () => {
    const id = `b${String(session)}`;
    theirYes(id);
    const { handle, capture } = browser();
    for (const page of [results, product, anotherProduct, cart, payment]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Pages are read one after another.
      await showMilestone(context, id, page, handle);
    }
    await settled();
    expect(capture).toHaveBeenCalledTimes(4);
    // Phone-shaped, at the page's own layout (decision SW5).
    expect(capture).toHaveBeenCalledWith(
      id,
      { kind: "viewport", frame: "phone" },
      ctl
    );
    expect(sent.pictures.map((picture) => picture.milestone)).toEqual([
      "results",
      "product",
      "payment",
    ]);
    expect(sent.pictures.map((picture) => picture.caption)).toEqual([
      'On valisetta.example, the results for "cabin".\nNothing is confirmed yet.',
      "On valisetta.example, the product page for Cabin Pro Suitcase.\nNothing is confirmed yet.",
      "On valisetta.example, the last step before payment, total ₹14,999.\nNothing is paid or confirmed yet.",
    ]);
    // Each page's link goes beside its picture as a button, never in its words, and a payment's
    // page, a session of its own, has none, so it sends no buttons at all (SXS2-P3-3, SXR2I-2).
    expect(sent.pictures.map((picture) => picture.links)).toEqual([
      [
        {
          label: "Open on valisetta.example",
          url: "https://www.valisetta.example/search?q=cabin",
        },
      ],
      [
        {
          label: "Open on valisetta.example",
          url: "https://www.valisetta.example/products/cabin-pro",
        },
      ],
      undefined,
    ]);
    // The cart, captured as every milestone is, kept for the result with what frames it (CD3).
    expect(sent.proofs).toEqual([
      {
        bytes: png,
        site: "valisetta.example",
        stage: "cart",
        line: "On valisetta.example, the cart.\nNothing is confirmed yet.",
        focus: { x: 40, y: 180, width: 1200, height: 420, viewportWidth: 1280 },
        icon: "https://www.valisetta.example/icon.png",
      },
    ]);
    expect(
      sent.pictures.every((picture) => picture.mediaType === "image/jpeg")
    ).toBe(true);
    expect(sent.pictures[0]?.key).toBe("milestone:results");
    // The capture tool will not send the same reading again.
    expect(shownAsMilestone(id, "f-product")).toBe(true);
    expect(shownAsMilestone(id, "f-product-2")).toBe(false);
  });

  // C3's cold check: a shop's tracked results link of about 1,100 characters made a caption past
  // the 1,024 a picture's caption holds, and Telegram sent the caption as a second message.
  it("sends a link too long for its words whole as a button under the picture, and the caption within one message (C3)", async () => {
    theirYes(`b${String(session)}`, `b${String(session)}x`);
    const link = `https://www.shop.example/s?k=cabin+bag&dib=${"eyJ2IjoiMSJ9.Q2FiaW4gYmFn".repeat(44)}&qid=1764100000`;
    const listing = reading(
      link,
      "Shop.example : cabin bag",
      "Cabin Pro ₹14,999 Cabin Lite ₹9,999 Cabin Max ₹19,999",
      [
        element("button", "Add to cart"),
        element("button", "Add to cart"),
        element("button", "Add to cart"),
      ],
      "f-long-results"
    );
    await showMilestone(
      context,
      `b${String(session)}`,
      listing,
      browser().handle
    );
    await settled();
    expect(sent.pictures).toHaveLength(1);
    const [picture] = sent.pictures;
    expect(picture?.caption).toBe(
      'On shop.example, the results for "cabin bag".\nNothing is confirmed yet.'
    );
    expect(picture?.links).toEqual([
      { label: "Open on shop.example", url: link },
    ]);
    // A link that fits the words goes the same way, a button and never words (SXS2-P3-3, SXR2I-2).
    await showMilestone(
      context,
      `b${String(session)}x`,
      product,
      browser().handle
    );
    await settled();
    expect(sent.pictures[1]?.caption).not.toContain("https://");
    expect(sent.pictures[1]?.links).toEqual([
      {
        label: "Open on valisetta.example",
        url: "https://www.valisetta.example/products/cabin-pro",
      },
    ]);
  });

  it("says nothing is confirmed only until a press that commits", async () => {
    const id = `b${String(session)}`;
    updateRun(id, (run) => ({
      ...run,
      pressed: ["place-order"],
    }));
    await showMilestone(context, id, product, browser().handle);
    await settled();
    expect(sent.pictures[0]?.caption).not.toContain("Nothing is confirmed");
  });

  it("sends a page once a job, even from a second browser on the same store", async () => {
    theirYes(`b${String(session)}`, `b${String(session)}x`);
    const { handle, capture } = browser();
    await showMilestone(context, `b${String(session)}`, product, handle);
    await showMilestone(context, `b${String(session)}x`, product, handle);
    await settled();
    expect(capture).toHaveBeenCalledTimes(1);
    expect(sent.pictures).toHaveLength(1);
  });

  // PCM5: a hotel ask asked which to book, and a picture of a page its
  // browser was on went between "On it" and the answer, "Nothing is confirmed yet." beside it.
  it("sends nothing while a job in no booking flow works: its results and its product page are held", async () => {
    const id = `b${String(session)}`;
    const { handle, capture } = browser();
    await showMilestone(context, id, results, handle);
    await showMilestone(context, id, product, handle);
    await settled();
    expect(capture).not.toHaveBeenCalled();
    expect(sent.pictures).toEqual([]);
    expect(sent.screen).toEqual([]);
  });

  // The connections check of 2026-12-02: a held milestone was marked shown before the hold, so
  // `capture_browser_image` said "A picture of this page already went to them", and the group was
  // spent for a booking flow that followed.
  it("records a held milestone as held, never as shown, and shows it once the job is in a booking flow (PCM17)", async () => {
    const id = `b${String(session)}`;
    const { handle, capture } = browser();
    await showMilestone(context, id, results, handle);
    await settled();
    expect(shownAsMilestone(id, "f-results")).toBe(false);
    expect(sent.pictures).toEqual([]);
    theirYes(id);
    await showMilestone(context, id, results, handle);
    await settled();
    expect(capture).toHaveBeenCalledTimes(1);
    expect(sent.pictures).toHaveLength(1);
    expect(shownAsMilestone(id, "f-results")).toBe(true);
  });

  it("sends the step before payment, a step of a booking code reads off the page, with no yes on the record", async () => {
    const id = `b${String(session)}`;
    await showMilestone(context, id, payment, browser().handle);
    await settled();
    expect(sent.pictures).toHaveLength(1);
  });

  it("takes nothing for a session that is not a job, or a page that is no milestone", async () => {
    sent.job = false;
    const quiet = browser();
    await showMilestone(context, `b${String(session)}`, product, quiet.handle);
    sent.job = true;
    const article = reading(
      "https://news.example.com/story",
      "A story",
      "Words",
      [],
      "f-story"
    );
    await showMilestone(context, `b${String(session)}x`, article, quiet.handle);
    await settled();
    expect(quiet.capture).not.toHaveBeenCalled();
    expect(sent.pictures).toEqual([]);
  });

  it("goes on without a picture when the capture fails, and as PNG when it cannot be drawn again", async () => {
    theirYes(`b${String(session)}`);
    const failing = browser({
      capture: () => Promise.reject(new Error("held")),
    });
    await expect(
      showMilestone(context, `b${String(session)}`, product, failing.handle)
    ).resolves.toBeUndefined();
    await settled();
    expect(sent.pictures).toEqual([]);
    const raw = browser({ draws: false });
    await showMilestone(context, `b${String(session)}`, product, raw.handle);
    await settled();
    expect(sent.pictures[0]).toMatchObject({
      mediaType: "image/png",
      bytes: png,
    });
  });
});
