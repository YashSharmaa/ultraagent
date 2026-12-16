/**
 * Watching the agent work, and what its pictures show, on real Chromium (decisions SW3, SW5 and
 * SW6). A watch draws frames while the agent keeps the browser and refuses every input; it stops
 * for good where a card can be typed; the person's own view takes its place. A picture masks the
 * fields of a personal kind and the person's details where the page shows them as text, and leaves
 * the search box and the hotel's name; a phone-shaped picture is a column of the page at its own
 * layout. Local pages under public names, through pinned egress, as `live.test.ts` serves them.
 */
import { createServer } from "node:http";
import type { Server } from "node:http";
import { chromium } from "playwright-core";
import sharp from "sharp";
import type { Browser as Chromium, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { BrowserPort } from "@core/ports/browser";
import { LiveInputRefusedError } from "@core/ports/browser-live";
import type {
  LiveFrame,
  LiveNotice,
  LiveStream,
  LiveViewRequest,
} from "@core/ports/browser-live";
import {
  inPage,
  markShownPersonal,
  markTypedFields,
  maskColour,
  personalAttribute,
  phoneColumn,
  typedAttribute,
} from "@core/ports/browser-page";
import type { AdapterDeps, Ctl, PinnedEgress } from "@core/ports/common";
import { markForPicture, sealShownDetail } from "../frames";
import { newHand } from "../hand";
import { createLocalChromiumPort } from "../port";
import { chromiumForSuite } from "@tests/helpers/chromium";

// Each case opens a page in real Chromium, as `seeing.test.ts` does, and its cases missed the 5 s
// default under a full check's load while passing alone (decision DTS6).
vi.setConfig({ testTimeout: 30_000 });

const chromiumPath = chromiumForSuite("watching on local Chromium") ?? "";
const haveChromium = chromiumPath !== "";
const ctl: Ctl = { market: "us", signal: new AbortController().signal };
const watching: LiveViewRequest = {
  width: 390,
  height: 844,
  dpr: 2,
  mobile: true,
  reason: "person_asked",
  watch: true,
};

const head =
  '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;font:16px sans-serif}</style></head><body>';
const html = (body: string) => `${head}${body}</body></html>`;

const pages = new Map(
  Object.entries({
    "shop.example/results": html(`
      <input type="search" name="q" value="cabin bag" aria-label="Search">
      <ul id="list"><li>Cabin Pro, ₹7,999</li><li>Cabin Lite, ₹5,499</li></ul>
      <button onclick="document.getElementById('list').append(Object.assign(document.createElement('li'), {textContent: 'More'}))">Load more</button>
    `),
    "shop.example/checkout": html(`
      <p id="hi">Hi there</p>
      <input id="full" name="fullName" aria-label="Full name">
      <input id="email" type="email" value="asha.rao@mail.test">
      <input id="dest" name="destination" placeholder="Where to?" value="Goa">
      <p id="addr">Deliver to: 12 MG Road, Bengaluru, 560001</p>
      <p id="phone">Call +91 98765 43210 if late</p>
      <p id="total">Total ₹7,999</p>
    `),
    // A signed-in store's header (B-17, FN10): their name shown as the site's own text, which
    // nothing typed, at a fixed place so a picture's pixels can be read there (decision FS5).
    "shop.example/account": html(`
      <div id="hi" style="position:absolute;left:0;top:0;width:360px;height:60px;background:#1d4ed8;color:#fff;font:bold 28px sans-serif">Hi, Asha</div>
      <div id="menu" style="position:absolute;left:0;top:80px;width:360px;height:60px;background:#047857;color:#fff;font:bold 28px sans-serif">Asha Rao ▾</div>
      <div id="price" style="position:absolute;left:0;top:160px;width:360px;height:60px;background:#b91c1c;color:#fff;font:bold 28px sans-serif">Cabin Pro ₹7,999</div>
    `),
    "shop.example/pay": html(`
      <h1>Payment</h1>
      <input autocomplete="cc-number" aria-label="Card number">
    `),
  })
);

let site: { server: Server; port: number };

beforeAll(async () => {
  const server = createServer((request, response) => {
    const named = z.string().safeParse(request.headers["x-site-host"]);
    const host = named.success ? named.data : "";
    const path = (request.url ?? "/").split("?")[0] ?? "/";
    const found = pages.get(`${host}${path}`);
    response.writeHead(found ? 200 : 404, { "content-type": "text/html" });
    response.end(found ?? "nothing");
  });
  site = await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({
        server,
        port: z.object({ port: z.number() }).parse(server.address()).port,
      });
    });
  });
});

afterAll(() => {
  site.server.close();
});

function egress(): PinnedEgress {
  return {
    resolve: (host) =>
      host === "shop.example"
        ? Promise.resolve([{ address: "93.184.216.34", family: 4 }])
        : Promise.reject(new Error("no such name")),
    fetch: (url, init) => {
      const headers = new Headers(init.headers);
      headers.set("x-site-host", url.hostname);
      return fetch(
        `http://127.0.0.1:${String(site.port)}${url.pathname}${url.search}`,
        { ...init, headers }
      );
    },
  };
}

function port(): BrowserPort {
  const deps: AdapterDeps = {
    env: { CHROMIUM_PATH: chromiumPath },
    fetch,
    pinnedEgress: egress(),
    routeFor: () => ({ model: "none" }),
    now: Date.now,
  };
  return createLocalChromiumPort(deps);
}

const wait = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

async function until(check: () => boolean, ms = 6000) {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > ms) throw new Error("timed out");
    // oxlint-disable-next-line eslint/no-await-in-loop -- Polling, one look at a time.
    await wait(25);
  }
}

function collect(stream: LiveStream) {
  const frames: LiveFrame[] = [];
  const notices: LiveNotice[] = [];
  let done = false;
  void (async () => {
    for await (const frame of stream.frames()) frames.push(frame);
    done = true;
  })();
  void (async () => {
    for await (const notice of stream.notices()) notices.push(notice);
  })();
  return { frames, notices, done: () => done };
}

describe.skipIf(!haveChromium)("watching the agent work (SW3)", () => {
  it("draws frames while the agent keeps the browser, and refuses every input", async () => {
    const browser = port();
    const session = await browser.create(
      {
        workspaceId: "w",
        persistProfile: false,
        startUrl: "http://shop.example/results",
      },
      ctl
    );
    try {
      const view = await browser.openLiveView(session.id, watching, ctl);
      if (view.kind !== "stream") throw new Error("no stream");
      const seen = collect(view.stream);
      await until(() => seen.frames.length > 0);
      // The agent still holds it: it reads, acts and pictures the page while it is watched.
      const reading = await browser.observe(session.id, ctl);
      expect(reading.url).toBe("http://shop.example/results");
      const before = seen.frames.length;
      await browser.act(
        session.id,
        { type: "navigate", url: "http://shop.example/checkout" },
        ctl
      );
      await until(() => seen.frames.length > before);
      expect(
        (await browser.capture(session.id, { kind: "viewport" }, ctl))
          .byteLength
      ).toBeGreaterThan(1000);
      // Nothing from the phone reaches the page.
      const attempts = await Promise.allSettled([
        view.stream.tap(10, 10),
        view.stream.insertText("hello"),
        view.stream.key("Enter"),
        view.stream.scroll(200),
        view.stream.back(),
      ]);
      expect(
        attempts.every(
          (attempt) =>
            attempt.status === "rejected" &&
            attempt.reason instanceof LiveInputRefusedError
        )
      ).toBe(true);
      expect(view.stream.personFilled()).toBe(0);
      expect(view.stream.pressedCommit()).toBeNull();
      await view.stream.close();
      expect(seen.done()).toBe(true);
    } finally {
      await browser.destroy(session.id, ctl);
    }
  });

  it("stops for good where a card can be typed, and the person's own view takes its place", async () => {
    const browser = port();
    const session = await browser.create(
      {
        workspaceId: "w",
        persistProfile: false,
        startUrl: "http://shop.example/results",
      },
      ctl
    );
    try {
      const view = await browser.openLiveView(session.id, watching, ctl);
      if (view.kind !== "stream") throw new Error("no stream");
      const seen = collect(view.stream);
      await until(() => seen.frames.length > 0);
      await browser.act(
        session.id,
        { type: "navigate", url: "http://shop.example/pay" },
        ctl
      );
      await until(() => seen.notices.includes("card_field"));
      const stopped = seen.frames.length;
      await wait(1500);
      expect(seen.frames.length).toBe(stopped);
      // Taking over: the person's own view closes the watch.
      await browser.act(
        session.id,
        { type: "navigate", url: "http://shop.example/results" },
        ctl
      );
      await browser.control(session.id, "person", ctl);
      const own = await browser.openLiveView(
        session.id,
        { ...watching, watch: false },
        ctl
      );
      expect(own.kind).toBe("stream");
      await until(() => seen.done());
      if (own.kind === "stream") await own.stream.close();
      await browser.control(session.id, "agent", ctl);
    } finally {
      await browser.destroy(session.id, ctl);
    }
  });
});

describe.skipIf(!haveChromium)("what a picture masks (SW5, SW6)", () => {
  let chrome: Chromium;
  let page: Page;

  beforeAll(async () => {
    chrome = await chromium.launch({ executablePath: chromiumPath });
    page = await chrome.newPage({ viewport: { width: 1280, height: 800 } });
  });

  afterAll(async () => {
    await chrome.close();
  });

  const marked = (selector: string, attribute: string) =>
    page.$eval(
      selector,
      (element, name) => element.hasAttribute(name),
      attribute
    );

  it("masks a field of a personal kind and any field nothing shows to be plain, and leaves the search box, the destination and the hotel", async () => {
    await page.setContent(
      html(`
      <input id="full" name="fullName" aria-label="Full name">
      <input id="email" type="email" value="asha.rao@mail.test">
      <input id="dest" name="destination" placeholder="Where to?" value="Goa">
      <input id="hotel" placeholder="Hotel name or city" value="Hotel Kestrel">
      <input id="when" type="date" value="2026-12-01">
      <textarea id="note" aria-label="Delivery note">Leave it at 42 Long Road</textarea>
      <input id="bare" value="something">`)
    );
    await page.fill("#full", "Asha Rao");
    await page.evaluate(inPage(markTypedFields, typedAttribute));
    expect(await marked("#full", typedAttribute)).toBe(true);
    expect(await marked("#note", typedAttribute)).toBe(true);
    expect(await marked("#bare", typedAttribute)).toBe(true);
    expect(await marked("#dest", typedAttribute)).toBe(false);
    expect(await marked("#hotel", typedAttribute)).toBe(false);
    expect(await marked("#when", typedAttribute)).toBe(false);
    await page.setContent(pages.get("shop.example/results") ?? "");
    await page.evaluate(inPage(markTypedFields, typedAttribute));
    expect(await marked("input[name=q]", typedAttribute)).toBe(false);
  });

  it("masks an address, a phone number and an email shown as text, and leaves a price", async () => {
    await page.setContent(
      html(`
      <p id="addr">Deliver to: 12 MG Road, Bengaluru, 560001</p>
      <p id="phone">Call +91 98765 43210 if late</p>
      <p id="mail">Receipt to asha.rao@mail.test</p>
      <p id="total">Total ₹7,999 · Order 2026</p>`)
    );
    await page.evaluate(
      inPage(markShownPersonal, {
        attribute: personalAttribute,
        collect: false,
        most: 100,
      })
    );
    expect(await marked("#addr", personalAttribute)).toBe(true);
    expect(await marked("#phone", personalAttribute)).toBe(true);
    expect(await marked("#mail", personalAttribute)).toBe(true);
    expect(await marked("#total", personalAttribute)).toBe(false);
  });

  it("masks their name where the page echoes what the agent typed into a name field", async () => {
    await page.setContent(
      html(`
      <input id="full" name="fullName" aria-label="Full name"
        oninput="document.getElementById('hi').textContent = 'Hi ' + this.value + ', almost done'">
      <p id="hi">Hi there</p>
      <input id="q" type="search" name="q"
        oninput="document.getElementById('words').textContent = 'Results for ' + this.value">
      <p id="words">Results</p>`)
    );
    const hand = newHand();
    await page.fill("#full", "Asha Rao");
    await sealShownDetail(
      page.mainFrame(),
      page.locator("#full"),
      hand,
      "Asha Rao"
    );
    await page.fill("#q", "cabin bag");
    await sealShownDetail(
      page.mainFrame(),
      page.locator("#q"),
      hand,
      "cabin bag"
    );
    expect(await markForPicture(page, hand)).toBe(true);
    expect(await marked("#hi", personalAttribute)).toBe(true);
    expect(await marked("#words", personalAttribute)).toBe(false);
  });

  it("paints over their name in a signed-in header that nothing typed, from the details sealed at create (B-17, FS5)", async () => {
    const browser = port();
    const session = await browser.create(
      {
        workspaceId: "w",
        persistProfile: false,
        startUrl: "http://shop.example/account",
        viewport: { width: 400, height: 300 },
      },
      ctl
    );
    try {
      /** Each block's middle colour on a picture, at the device's own scale. */
      const colours = async () => {
        const png = await browser.capture(
          session.id,
          { kind: "viewport" },
          ctl
        );
        const { data, info } = await sharp(Buffer.from(png))
          .raw()
          .toBuffer({ resolveWithObject: true });
        const scale = info.width / 400;
        const at = (x: number, y: number) => {
          const offset =
            (Math.round(y * scale) * info.width + Math.round(x * scale)) *
            info.channels;
          return `#${[0, 1, 2].map((index) => (data[offset + index] ?? 0).toString(16).padStart(2, "0")).join("")}`;
        };
        // Each block's left edge, which the text never reaches, so its colour is the block's.
        return { hi: at(4, 30), menu: at(4, 110), price: at(4, 190) };
      };
      // Before anything is sealed, the page is as it is.
      expect(await colours()).toEqual({
        hi: "#1d4ed8",
        menu: "#047857",
        price: "#b91c1c",
      });
      // Their vault's name and first name, sealed as hashes when the worker opened the browser.
      await browser.sealShown?.(session.id, ["Asha Rao", "Asha"], ctl);
      const after = await colours();
      expect(after.hi).toBe(maskColour);
      expect(after.menu).toBe(maskColour);
      // What is not theirs stays on the picture.
      expect(after.price).toBe("#b91c1c");
      // A reading the agent takes shows the price, and never what was sealed.
      const reading = await browser.observe(session.id, ctl);
      expect(reading.text).toContain("Cabin Pro");
    } finally {
      await browser.destroy(session.id, ctl);
    }
  });

  it("frames a phone-shaped column around the page's heading and its main button", async () => {
    await page.setContent(
      html(`
      <div style="display:flex;gap:40px;padding:0 80px">
        <div style="width:420px;height:420px;background:#ddd"></div>
        <div style="width:380px"><h1>Cabin Pro</h1><p>₹7,999</p><button>Add to cart</button></div>
      </div>`)
    );
    const column = z
      .object({ x: z.number(), width: z.number() })
      .nullable()
      .parse(
        await page.evaluate(
          inPage(phoneColumn, { minWidth: 390, maxWidth: 624 })
        )
      );
    expect(column).not.toBeNull();
    expect(column?.width).toBeGreaterThanOrEqual(390);
    expect(column?.width).toBeLessThanOrEqual(624);
    // The heading sits at 540 to 920 px: the column holds it.
    expect(column?.x).toBeLessThanOrEqual(540);
    expect((column?.x ?? 0) + (column?.width ?? 0)).toBeGreaterThanOrEqual(900);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(
      await page.evaluate(inPage(phoneColumn, { minWidth: 390, maxWidth: 624 }))
    ).toBeNull();
    await page.setViewportSize({ width: 1280, height: 800 });
  });
});
