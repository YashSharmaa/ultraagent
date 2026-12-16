/**
 * The phone page and the relay on real Chromium, both ends (plan 3.8 and 4.C): the agent's browser
 * is local-chromium against made-up sites under public names through pinned egress, and the phone
 * is a second Chromium as an iPhone-sized touch screen, driving the real viewer page. The socket
 * between them is the page's own WebSocket, answered by this test through Playwright and handed to
 * the real `LiveRelay`, with a 4G-like link simulated there: 20 ms each way and 20 Mbps for frames.
 * Measured: first frame, tap to pixel. Checked: the code field's keyboard, a card field cut, a
 * cleared check handing back by itself, and a canary typed on the phone that no agent read shows.
 */
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createLocalChromiumPort } from "@adapters/browser/local-chromium/port";
import controlPlane from "@config/control-plane";
import type { BrowserPort } from "@core/ports/browser";
import type { Ctl, PinnedEgress } from "@core/ports/common";
import type { HandoffOutcome } from "@core/browser/handoff";
import { helloSchema, LiveRelay, upstreamSchema } from "@agent/lib/live/relay";
import type { LiveEnding } from "@agent/lib/live/offer";
import { viewerPage } from "@agent/lib/live/viewer/page";
import { chromiumForSuite } from "@tests/helpers/chromium";

// Found on any machine, or skipped loudly; under CI a missing Chromium fails the suite (RC7).
const chromiumPath = chromiumForSuite("the phone page on real Chromium") ?? "";
const haveChromium = chromiumPath !== "";
const ctl: Ctl = { market: "us", signal: new AbortController().signal };
const oneWayMs = 20;
const bitsPerSecond = 20_000_000;
const canary = "cnry7Qx41zz";

const head =
  '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;font:16px sans-serif}.at{position:absolute;box-sizing:border-box}</style></head><body>';
const html = (body: string) => `${head}${body}</body></html>`;
const pages = new Map(
  Object.entries({
    "/probe": html(
      `<div id="p" class="at" style="top:0;left:0;width:390px;height:744px;background:#123456" onclick="this.style.background=this.style.background==='rgb(250, 200, 10)'?'#123456':'rgb(250, 200, 10)'"></div>`
    ),
    "/captcha": html(
      `<div id="captcha" data-captcha class="at" style="top:60px;left:16px;width:300px;height:80px;border:1px solid #888"><button class="at" style="top:10px;left:10px;width:200px;height:56px" onclick="document.getElementById('captcha').remove();document.body.insertAdjacentHTML('beforeend','<p>Thanks</p>')">I am not a robot</button></div>`
    ),
    "/otp": html(
      `<input id="code" autocomplete="one-time-code" inputmode="numeric" class="at" style="top:60px;left:16px;width:200px;height:44px" aria-label="Code">`
    ),
    "/login": html(
      `<input id="email" type="email" class="at" style="top:60px;left:16px;width:300px;height:44px" aria-label="Email" oninput="document.getElementById('echo').textContent='Signed in as '+this.value"><p id="echo" class="at" style="top:120px;left:16px">Signed out</p><input autocomplete="cc-number" class="at" style="top:200px;left:16px;width:300px;height:44px" aria-label="Card number">`
    ),
  })
);

let site: { server: Server; port: number };
let phoneBrowser: Browser;

beforeAll(async () => {
  const server = createServer((request, response) => {
    const found = pages.get((request.url ?? "/").split("?")[0] ?? "/");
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
  if (haveChromium) {
    phoneBrowser = await chromium.launch({ executablePath: chromiumPath });
  }
});

afterAll(async () => {
  site.server.close();
  if (haveChromium) await phoneBrowser.close();
});

function egress(): PinnedEgress {
  return {
    resolve: (host) =>
      host === "shop.example"
        ? Promise.resolve([{ address: "93.184.216.34", family: 4 }])
        : Promise.reject(new Error("no such name")),
    fetch: (url, init) =>
      fetch(
        `http://127.0.0.1:${String(site.port)}${url.pathname}${url.search}`,
        init
      ),
  };
}

const wait = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

function quantile(values: readonly number[], q: number) {
  const sorted = values.toSorted((a, b) => a - b);
  return (
    sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0
  );
}

const viewerId = "00000000-0000-4000-8000-0000000000aa";
const deviceKey = "k".repeat(43);

/**
 * The phone, on the viewer page, wired to a relay over the agent's real browser. Returns what
 * the relay ended with, if anything.
 */
async function phoneOn(port: BrowserPort, browserId: string) {
  const context = await phoneBrowser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => {
    console.log(`phone page error: ${error.message}`);
  });
  const ended: { outcome: HandoffOutcome; ending: LiveEnding }[] = [];
  let firstFrameMs = -1;
  await page.route("http://agent.test/live/v/**", async (route) => {
    await route.fulfill({
      contentType: "text/html",
      body: viewerPage({ words: controlPlane.copy.liveView.page, nonce: "n" }),
    });
  });
  await page.routeWebSocket(/\/live\/v\/.*\/ws$/u, (socket) => {
    let relay: LiveRelay | undefined;
    socket.onMessage((message) => {
      const raw = Buffer.isBuffer(message) ? message.toString("utf8") : message;
      void (async () => {
        await wait(oneWayMs);
        if (!relay) {
          const hello = helloSchema.parse(JSON.parse(raw));
          if (hello.key !== deviceKey)
            throw new Error("the phone sent another key");
          const view = await port.openLiveView(
            browserId,
            {
              width: hello.w,
              height: hello.h,
              dpr: hello.dpr,
              mobile: true,
              reason: "captcha",
            },
            ctl
          );
          if (view.kind !== "stream") throw new Error("no stream");
          relay = new LiveRelay(view.stream, {
            send: (data) => {
              const bytes =
                data instanceof Uint8Array ? data.byteLength : data.length;
              setTimeout(
                () => {
                  socket.send(
                    data instanceof Uint8Array ? Buffer.from(data) : data
                  );
                },
                oneWayMs + (bytes * 8 * 1000) / bitsPerSecond
              );
            },
            noticeText: (code) => controlPlane.copy.liveView.notices[code],
            active: () => undefined,
            committed: () => undefined,
            firstFrame: (ms) => {
              firstFrameMs = ms;
            },
            end: async (outcome, ending) => {
              ended.push({ outcome, ending });
              await Promise.resolve();
            },
            extend: () => Promise.resolve(false),
          });
          void relay.pump();
          return;
        }
        const parsed = upstreamSchema.safeParse(JSON.parse(raw));
        if (parsed.success)
          await relay.receive(parsed.data).catch(() => undefined);
      })();
    });
  });
  await page.addInitScript(
    ({ id, key }) => {
      sessionStorage.setItem(`live:${id}`, key);
    },
    { id: viewerId, key: deviceKey }
  );
  const openedAt = performance.now();
  await page.goto(`http://agent.test/live/v/${viewerId}`);
  return {
    page,
    ended,
    openedAt,
    firstFrame: () => firstFrameMs,
    close: () => context.close(),
  };
}

/** The phone canvas's colour at a point on the agent's page, as the person sees it. */
async function pixelAt(page: Page, x: number, y: number) {
  return page.evaluate(
    ({ px, py }) => {
      const canvas = document.querySelector("canvas");
      if (!canvas) return "";
      const scale = canvas.width / canvas.getBoundingClientRect().width;
      const data = canvas
        .getContext("2d")
        ?.getImageData(
          Math.round(px * scale),
          Math.round(py * scale),
          1,
          1
        ).data;
      return data
        ? `${String(data[0])},${String(data[1])},${String(data[2])}`
        : "";
    },
    { px: x, py: y }
  );
}

async function untilPixel(
  page: Page,
  x: number,
  y: number,
  differsFrom: string,
  ms = 5000
) {
  const started = performance.now();
  for (;;) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One look at a time.
    const now = await pixelAt(page, x, y);
    if (now !== "" && now !== differsFrom && now !== "0,0,0") return now;
    if (performance.now() - started > ms)
      throw new Error(
        `the pixel never changed from ${differsFrom} (now ${now})`
      );
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    await wait(5);
  }
}

async function browserAt(port: BrowserPort, path: string) {
  const session = await port.create(
    {
      workspaceId: "w",
      persistProfile: false,
      startUrl: `http://shop.example${path}`,
    },
    ctl
  );
  await port.control(session.id, "person", ctl);
  return session.id;
}

/** The top bar is 44 px: a point on the agent's page is that much lower on the phone. */
const bar = 44;

describe.skipIf(!haveChromium)("the phone page on real Chromium", () => {
  it("draws the first frame fast and puts a tap on the page within the 4G budget", async () => {
    const port = createLocalChromiumPort({
      env: { CHROMIUM_PATH: chromiumPath },
      fetch,
      pinnedEgress: egress(),
      routeFor: () => ({ model: "none" }),
      now: Date.now,
    });
    const id = await browserAt(port, "/probe");
    const phone = await phoneOn(port, id);
    const before = await untilPixel(phone.page, 200, 300, "");
    const firstFramePhoneMs = performance.now() - phone.openedAt;
    const times: number[] = [];
    let shown = before;
    for (let tap = 0; tap < 30; tap += 1) {
      const started = performance.now();
      // oxlint-disable-next-line eslint/no-await-in-loop -- One tap, then its pixel, in turn.
      await phone.page.touchscreen.tap(200, 300 + bar);
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      shown = await untilPixel(phone.page, 200, 300, shown);
      times.push(performance.now() - started);
      // A person taps a moment apart: two taps inside 300 ms are the viewer's double-tap zoom.
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await wait(350);
    }
    const p50 = quantile(times, 0.5);
    const p95 = quantile(times, 0.95);
    const line = `phone: first frame ${firstFramePhoneMs.toFixed(0)} ms from page load (relay ${String(phone.firstFrame())} ms), tap to pixel p50 ${p50.toFixed(0)} ms p95 ${p95.toFixed(0)} ms, n=${String(times.length)}`;
    // The runner keeps a passing test quiet, so the numbers also go to a file of their own.
    appendFileSync(join(tmpdir(), "live-phone-numbers.txt"), `${line}\n`);
    expect(firstFramePhoneMs).toBeLessThan(2000);
    expect(p50).toBeLessThan(250);
    expect(p95).toBeLessThan(600);
    await phone.close();
    await port.destroy(id, ctl);
  }, 120_000);

  it("opens a code keyboard on a code field, and hands a cleared check back by itself", async () => {
    const port = createLocalChromiumPort({
      env: { CHROMIUM_PATH: chromiumPath },
      fetch,
      pinnedEgress: egress(),
      routeFor: () => ({ model: "none" }),
      now: Date.now,
    });
    const otp = await browserAt(port, "/otp");
    const phone = await phoneOn(port, otp);
    await untilPixel(phone.page, 300, 500, "");
    await phone.page.touchscreen.tap(100, 82 + bar);
    await expect
      .poll(() => phone.page.locator("#proxy").getAttribute("autocomplete"), {
        timeout: 5000,
      })
      .toBe("one-time-code");
    expect(await phone.page.locator("#proxy").getAttribute("inputmode")).toBe(
      "numeric"
    );
    await phone.close();
    await port.destroy(otp, ctl);

    const check = await browserAt(port, "/captcha");
    const second = await phoneOn(port, check);
    await untilPixel(second.page, 300, 500, "");
    await wait(1500);
    await second.page.touchscreen.tap(100, 98 + bar);
    await expect.poll(() => second.ended.length, { timeout: 10_000 }).toBe(1);
    expect(second.ended[0]?.outcome).toBe("handed_back");
    await second.close();
    await port.destroy(check, ctl);
  }, 120_000);

  it("keeps a canary typed on the phone out of every agent read, and cuts a card field", async () => {
    const port = createLocalChromiumPort({
      env: { CHROMIUM_PATH: chromiumPath },
      fetch,
      pinnedEgress: egress(),
      routeFor: () => ({ model: "none" }),
      now: Date.now,
    });
    const id = await browserAt(port, "/login");
    const phone = await phoneOn(port, id);
    await untilPixel(phone.page, 300, 500, "");
    await phone.page.touchscreen.tap(100, 82 + bar);
    await expect
      .poll(() => phone.page.locator("#proxy").getAttribute("type"), {
        timeout: 5000,
      })
      .toBe("email");
    await phone.page.keyboard.type(`${canary}@mail.test`, { delay: 15 });
    await wait(800);
    await phone.page.touchscreen.tap(100, 222 + bar);
    await expect
      .poll(() => phone.page.locator("#notice").textContent(), {
        timeout: 5000,
      })
      .toBe(controlPlane.copy.liveView.notices.card_field);
    await phone.page.locator("#done").click();
    await expect.poll(() => phone.ended.length, { timeout: 5000 }).toBe(1);
    const [ending] = phone.ended;
    expect(ending?.outcome).toBe("handed_back");
    expect(JSON.stringify(ending)).not.toContain(canary);
    expect(ending?.ending.filled).toBeGreaterThanOrEqual(1);
    await port.control(id, "agent", ctl);
    const reading = await port.observe(id, ctl);
    expect(JSON.stringify(reading)).not.toContain(canary);
    await phone.close();
    await port.destroy(id, ctl);
  }, 120_000);
});
