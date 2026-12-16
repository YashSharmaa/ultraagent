/**
 * The phone page's reconnecting, on real Chromium as an iPhone-sized touch screen (decision CB3).
 * The socket is answered by this test through Playwright, as a server that beats every 3 s would:
 * a banner while it is down and gone once it is back; back at once when the phone says it is
 * online again rather than at the next retry; a silent socket left after 10 s for a new one with
 * the same device key; nothing a left socket says reaches the page; and a tap shows where it
 * landed before any frame does. The real server's side runs in `pnpm test:e2e-live`.
 */
import { chromium } from "playwright-core";
import type { Browser, Page, WebSocketRoute } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { viewerPage } from "@agent/lib/live/viewer/page";
import { chromiumForSuite } from "@tests/helpers/chromium";

const chromiumPath = chromiumForSuite("viewer-reconnect.test.ts");
const haveChromium = chromiumPath !== undefined;
const viewerId = "00000000-0000-4000-8000-0000000000bb";
const deviceKey = "q".repeat(43);
const words = controlPlane.copy.liveView.page;

let phoneBrowser: Browser;

beforeAll(async () => {
  if (haveChromium) {
    phoneBrowser = await chromium.launch({ executablePath: chromiumPath });
  }
});

afterAll(async () => {
  if (haveChromium) await phoneBrowser.close();
});

interface Socket {
  readonly route: WebSocketRoute;
  readonly hellos: string[];
}

/** The viewer page, with every socket it opens handed to `onSocket` in order. */
async function viewer(onSocket: (socket: Socket, index: number) => void) {
  const context = await phoneBrowser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  const sockets: Socket[] = [];
  await page.route("http://agent.test/live/v/**", async (route) => {
    await route.fulfill({
      contentType: "text/html",
      body: viewerPage({ words, nonce: "n" }),
    });
  });
  await page.routeWebSocket(/\/live\/v\/.*\/ws$/u, (route) => {
    const socket: Socket = { route, hellos: [] };
    sockets.push(socket);
    route.onMessage((message) => {
      const raw = Buffer.isBuffer(message) ? message.toString("utf8") : message;
      if (raw.includes('"t":"hello"')) socket.hellos.push(raw);
    });
    onSocket(socket, sockets.length - 1);
  });
  await page.addInitScript(
    ({ id, key }) => {
      sessionStorage.setItem(`live:${id}`, key);
    },
    { id: viewerId, key: deviceKey }
  );
  await page.goto(`http://agent.test/live/v/${viewerId}`);
  return { page, sockets, close: () => context.close() };
}

const wait = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

async function until(
  what: string,
  check: () => boolean | Promise<boolean>,
  ms = 15_000
) {
  const deadline = Date.now() + ms;
  for (;;) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One look at a time.
    if (await check()) return;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    await wait(25);
  }
}

const beat = (route: WebSocketRoute) => {
  route.send(JSON.stringify({ t: "time", leftMs: 600_000, totalMs: 900_000 }));
};

const bannerUp = (page: Page) => page.locator("#net").isVisible();

describe.skipIf(!haveChromium)("the phone page reconnecting", () => {
  it("shows a banner while down, and comes back at once when the phone is online again", async () => {
    const phone = await viewer((socket, index) => {
      // The first socket works and then drops; the next four fail, so the retry grows to 8 s.
      if (index === 0) {
        beat(socket.route);
        setTimeout(() => {
          void socket.route.close();
        }, 300);
      } else if (index <= 4) {
        void socket.route.close();
      } else {
        beat(socket.route);
      }
    });
    await until("the banner", () => bannerUp(phone.page));
    await until("four failed tries", () => phone.sockets.length >= 5, 20_000);
    // The next try is 8 s away now; the phone coming online brings it forward.
    await wait(300);
    const asked = phone.sockets.length;
    const onlineAt = Date.now();
    await phone.page.evaluate(() => {
      window.dispatchEvent(new Event("online"));
    });
    await until("a socket on online", () => phone.sockets.length > asked, 2000);
    const tookMs = Date.now() - onlineAt;
    expect(tookMs).toBeLessThan(1500);
    const last = phone.sockets.at(-1);
    await until("its hello", () => (last?.hellos.length ?? 0) > 0, 2000);
    expect(last?.hellos[0]).toContain(deviceKey);
    await until("the banner gone", async () => !(await bannerUp(phone.page)));
    expect(await phone.page.locator("#gate").isVisible()).toBe(false);
    await phone.close();
  }, 60_000);

  it("leaves a socket gone silent for a new one, and hears nothing more from the old", async () => {
    const phone = await viewer((socket, index) => {
      // The first beats once and then says nothing, as a dead connection would.
      if (index === 0) beat(socket.route);
      if (index === 1) {
        const ticking = setInterval(() => {
          beat(socket.route);
        }, 1000);
        socket.route.onClose(() => {
          clearInterval(ticking);
        });
      }
    });
    await until(
      "the first hello",
      () => (phone.sockets[0]?.hellos.length ?? 0) > 0
    );
    await until("a second socket", () => phone.sockets.length >= 2, 20_000);
    const second = phone.sockets[1];
    await until("its hello", () => (second?.hellos.length ?? 0) > 0, 3000);
    expect(second?.hellos[0]).toContain(deviceKey);
    // The left socket's last word reaches nothing.
    phone.sockets[0]?.route.send(JSON.stringify({ t: "ended", how: "gone" }));
    await wait(800);
    expect(await phone.page.locator("#gate").isVisible()).toBe(false);
    // The live one's does.
    second?.route.send(JSON.stringify({ t: "ended", how: "ended" }));
    await until(
      "the ended gate",
      async () =>
        (await phone.page.locator("#gatemsg").textContent()) === words.ended
    );
    await phone.close();
  }, 60_000);

  it("shows where a tap landed before any frame comes back", async () => {
    const phone = await viewer((socket) => {
      beat(socket.route);
    });
    await until("the hello", () => (phone.sockets[0]?.hellos.length ?? 0) > 0);
    await phone.page.touchscreen.tap(200, 300);
    await phone.page.waitForSelector(".tapdot", {
      state: "attached",
      timeout: 1000,
    });
    expect(await phone.page.locator(".tapdot").count()).toBe(1);
    await phone.page.waitForSelector(".tapdot", {
      state: "detached",
      timeout: 2000,
    });
    await phone.close();
  }, 30_000);
});
