/**
 * The sign-up page's own script, run on the page's own HTML in a small stand-in for the browser
 * (no DOM library is in the tree): the elements are the page's, by id, with the attributes it
 * draws them with, and our server's answers are made up. Two rules of the onboarding polish: where
 * Telegram is the main way in, the line that Telegram is needed shows on every device, an iPhone
 * with iMessage off included (OB-9); and a visit that could not be prepared, because our server
 * failed, says so with the same way to try again, never that it took a while (OB-12). The page on
 * a real phone is `pnpm test:e2e-portal`'s.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import { portalCopySchema } from "@core/portal/copy";
import type { PortalAnswer, VisitLinks } from "@core/portal/view";
import { fillName } from "@core/turn/entry";
import { portalPage } from "../page";
import { portalScript } from "../script";

const words = portalCopySchema.parse(
  JSON.parse(fillName(controlPlane, JSON.stringify(controlPlane.copy.portal)))
);

/** One element of the page, with as much of an element as the script reaches. */
class FakeElement {
  hidden = false;
  textContent = "";
  value = "";
  checked = false;
  disabled = false;
  className = "";
  readonly attributes = new Map<string, string>();
  readonly listeners = new Map<string, (() => void)[]>();
  readonly children: FakeElement[] = [];
  constructor(
    readonly tag: string,
    readonly id: string
  ) {}
  get childElementCount() {
    return this.children.length;
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }
  getClientRects() {
    return this.hidden ? [] : [{}];
  }
  focus() {
    page.active = this;
  }
  closest() {
    return this;
  }
  append(...nodes: FakeElement[]) {
    this.children.push(...nodes);
  }
  replaceChildren() {
    this.children.length = 0;
  }
  addEventListener(kind: string, run: () => void) {
    this.listeners.set(kind, [...(this.listeners.get(kind) ?? []), run]);
  }
  click() {
    for (const run of this.listeners.get("click") ?? []) run();
  }
}
class FakeInput extends FakeElement {}
class FakeSelect extends FakeElement {}
class FakeButton extends FakeElement {}
class FakeAnchor extends FakeElement {}

/** The page as the script sees it: its elements by id, and the one that holds focus. */
interface FakePage {
  readonly elements: Map<string, FakeElement>;
  active: FakeElement | undefined;
}
const page: FakePage = { elements: new Map(), active: undefined };

/** The page's own elements, from its own HTML: every tag with an id, and whether it starts hidden. */
function buildPage() {
  page.elements.clear();
  const html = portalPage({ invite: false });
  for (const [whole, tag = "", id = ""] of html.matchAll(
    /<([a-z0-9]+)\b[^>]*?\bid="([^"]+)"[^>]*>/gu
  )) {
    const made =
      tag === "input"
        ? new FakeInput(tag, id)
        : tag === "select"
          ? new FakeSelect(tag, id)
          : tag === "button"
            ? new FakeButton(tag, id)
            : tag === "a"
              ? new FakeAnchor(tag, id)
              : new FakeElement(tag, id);
    made.hidden = /\shidden(?=[\s>])/u.test(whole);
    page.elements.set(id, made);
  }
  const data =
    /<script type="application\/json" id="portal-words">(.*?)<\/script>/u.exec(
      html
    )?.[1];
  const node = page.elements.get("portal-words");
  if (node === undefined || data === undefined) throw new Error("No words.");
  node.textContent = data;
}

const shown = (id: string) => page.elements.get(id)?.hidden === false;

/** What our server answers, by path: a function per route, or a failure where none is given. */
type Routes = Readonly<Record<string, () => object>>;

function serve(routes: Routes) {
  vi.stubGlobal("fetch", (input: string) => {
    const path = input.split("?")[0] ?? "";
    const answer = routes[path];
    if (answer === undefined) {
      return Promise.resolve(new Response("{}", { status: 503 }));
    }
    return Promise.resolve(
      new Response(JSON.stringify(answer()), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    );
  });
}

function startPage(routes: Routes) {
  buildPage();
  serve(routes);
  vi.stubGlobal("HTMLElement", FakeElement);
  vi.stubGlobal("Element", FakeElement);
  vi.stubGlobal("HTMLInputElement", FakeInput);
  vi.stubGlobal("HTMLSelectElement", FakeSelect);
  vi.stubGlobal("HTMLButtonElement", FakeButton);
  vi.stubGlobal("HTMLAnchorElement", FakeAnchor);
  vi.stubGlobal("document", {
    getElementById: (id: string) => page.elements.get(id) ?? null,
    createElement: (tag: string) => new FakeElement(tag, ""),
    createElementNS: (_space: string, tag: string) => new FakeElement(tag, ""),
    get activeElement() {
      return page.active ?? null;
    },
    body: new FakeElement("body", ""),
  });
  vi.stubGlobal("window", {
    location: { pathname: "/", search: "" },
    sessionStorage: { getItem: () => null, setItem: () => undefined },
    addEventListener: () => undefined,
  });
  vi.stubGlobal("navigator", { languages: ["en-IN"], maxTouchPoints: 5 });
  portalScript();
}

/** Lets every answer of ours land, and the page's own short timers run. */
async function settle() {
  for (let round = 0; round < 6; round += 1) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One turn of the page's own work at a time.
    await vi.advanceTimersByTimeAsync(400);
  }
}

const prepared = () => ({
  start: "start-made-up",
  ref: "ref-made-up",
  watch: "watch-made-up",
  expiresAt: Date.now() + 30 * 60_000,
});

/** The view of an open market whose apps are `apps`, on this device. */
function viewOf(
  device: PortalAnswer["device"],
  primary: "telegram" | "imessage" | "qr"
): PortalAnswer {
  return {
    device,
    inApp: false,
    country: "IN",
    kind: "open",
    line: undefined,
    waitlist: false,
    route: {
      primary,
      secondary: [],
      qrOrder: primary === "qr" ? ["telegram"] : [],
    },
    attest: true,
    noTraining: true,
    codes: false,
    teamPass: false,
  };
}

const telegramLinks: VisitLinks = {
  telegram: "https://t.me/made_up_bot?start=made-up",
  qr: {},
};
const imessageLinks: VisitLinks = {
  imessage: {
    line: "+15555550100",
    ios: "sms:+15555550100&body=hi",
    android: "sms:+15555550100?body=hi",
    qr: "SMSTO:+15555550100:hi",
  },
  telegram: "https://t.me/made_up_bot?start=made-up",
  qr: {},
};

/** Types their number and taps Continue, as a person would. */
async function continueWith(number: string) {
  const field = page.elements.get("portal-number");
  if (field === undefined) throw new Error("No number field.");
  field.value = number;
  page.elements.get("continue")?.click();
  await settle();
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the line that Telegram is needed (OB-9)", () => {
  it.each(["ios", "android", "other"] as const)(
    "shows on %s wherever Telegram is the main way in",
    async (device) => {
      startPage({
        "/portal/prepare": prepared,
        "/portal/view": () => viewOf(device, "telegram"),
        "/portal/start": () => ({ state: "open", links: telegramLinks }),
      });
      await settle();
      await continueWith("98765 43210");
      expect(shown("telegram")).toBe(true);
      expect(shown("need-telegram")).toBe(true);
      expect(page.elements.get("need-telegram")?.tag).toBe("span");
    }
  );

  it("stays off where iMessage is an iPhone's main way in", async () => {
    startPage({
      "/portal/prepare": prepared,
      "/portal/view": () => viewOf("ios", "imessage"),
      "/portal/start": () => ({ state: "open", links: imessageLinks }),
    });
    await settle();
    await continueWith("98765 43210");
    expect(shown("imessage")).toBe(true);
    expect(shown("need-telegram")).toBe(false);
  });

  it("says what happens to what they write on the Telegram way in, as on iMessage's (OB-3)", async () => {
    startPage({
      "/portal/prepare": prepared,
      "/portal/view": () => viewOf("android", "telegram"),
      "/portal/start": () => ({ state: "open", links: telegramLinks }),
    });
    await settle();
    await continueWith("98765 43210");
    expect(shown("no-training-telegram")).toBe(true);
  });
});

describe("a visit that could not be prepared (OB-12)", () => {
  it("says our side went wrong on first paint, with the way to try again, never that it took a while", async () => {
    startPage({ "/portal/view": () => viewOf("android", "telegram") });
    await settle();
    expect(shown("again")).toBe(true);
    expect(shown("again-failed")).toBe(true);
    expect(shown("again-expired")).toBe(false);
    expect(words.busy).toBe(
      "Something went wrong on our side. Try again in a minute."
    );
  });

  it("tries again on the same button, and a visit that ran out still says so", async () => {
    let ready = false;
    startPage({
      "/portal/prepare": () => (ready ? prepared() : {}),
      "/portal/view": () => viewOf("android", "telegram"),
      "/portal/start": () => ({ state: "expired" }),
    });
    await settle();
    expect(shown("again-failed")).toBe(true);
    ready = true;
    page.elements.get("again")?.click();
    await settle();
    expect(shown("again")).toBe(false);
    expect(shown("fields")).toBe(true);
    // A visit that really ran out is the one that took a while.
    await continueWith("98765 43210");
    expect(shown("again")).toBe(true);
    expect(shown("again-expired")).toBe(true);
    expect(shown("again-failed")).toBe(false);
  });
});
