/**
 * The live view on real Chromium, against local pages served under public names through pinned
 * egress (decision BW11). Elements sit at fixed places on a phone-sized screen, so a tap is a
 * coordinate the test knows. What a page saw comes back to the fixture server, never through a
 * read the agent could make while the person holds the browser.
 */
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";

import { chromium } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { BrowserHeldError } from "@core/ports/browser";
import type { BrowserPort } from "@core/ports/browser";
import { LiveInputRefusedError } from "@core/ports/browser-live";
import type {
  LiveFrame,
  LiveNotice,
  LiveStream,
  LiveViewRequest,
} from "@core/ports/browser-live";
import type { AdapterDeps, Ctl, PinnedEgress } from "@core/ports/common";
import { createLocalChromiumPort } from "../port";
import { chromiumForSuite } from "@tests/helpers/chromium";

// Found on any machine, or skipped loudly; under CI a missing Chromium fails the suite (RC7).
const chromiumPath = chromiumForSuite("the live view on local Chromium") ?? "";
const haveChromium = chromiumPath !== "";
const ctl: Ctl = { market: "us", signal: new AbortController().signal };
const phone: LiveViewRequest = {
  width: 390,
  height: 844,
  dpr: 2,
  mobile: true,
  reason: "details",
};

const head =
  '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;font:16px sans-serif} .at{position:absolute;box-sizing:border-box}</style></head><body>';
const html = (body: string) => `${head}${body}</body></html>`;

/** What pages reported back, by path. */
const hits: string[] = [];
const cookiesSeen: string[] = [];

const pages = new Map(
  Object.entries({
    "shop.example/form": html(`
    <h1 class="at" style="top:0;left:16px">Checkout details</h1>
    <input id="name" class="at" style="top:80px;left:16px;width:300px;height:44px" aria-label="Full name"
      oninput="fetch('/typed?v=' + encodeURIComponent(this.value))">
    <input id="email" type="email" class="at" style="top:140px;left:16px;width:300px;height:44px" aria-label="Email"
      oninput="document.getElementById('echo').textContent = 'Signed in as ' + this.value + '.'">
    <p id="echo" class="at" style="top:190px;left:16px">Signed out</p>
    <button class="at" style="top:240px;left:16px;width:200px;height:44px" onclick="this.textContent='Done';fetch('/hit/main')">Place order</button>
    <iframe class="at" src="http://widget.example/frame" style="top:300px;left:16px;width:320px;height:120px;border:0"></iframe>
    <a class="at" href="http://other.example/" style="top:440px;left:16px;display:block;width:200px;height:40px">Elsewhere</a>
    <input type="file" class="at" style="top:500px;left:16px;width:200px;height:40px"
      onchange="document.getElementById('picked').textContent = 'picked ' + this.files[0].name + ' ' + this.files[0].size">
    <p id="picked" class="at" style="top:500px;left:240px">none picked</p>
    <button class="at" style="top:560px;left:16px;width:200px;height:44px" onclick="window.open('/child','_blank','popup')">Sign in with a popup</button>
    <input autocomplete="cc-number" class="at" style="top:620px;left:16px;width:300px;height:44px" aria-label="Card">
    <a class="at" href="/next" style="top:680px;left:16px;display:block;width:200px;height:40px">Same site</a>
  `),
    "widget.example/frame": html(
      `<button class="at" style="top:10px;left:10px;width:200px;height:44px" onclick="this.textContent='frame clicked';fetch('/hit/frame')">Inside the frame</button>`
    ),
    "shop.example/child": html(
      `<button class="at" style="top:20px;left:16px;width:200px;height:44px" onclick="fetch('/hit/child').then(() => window.close())">Close me</button>`
    ),
    "shop.example/next": html(`<p>Next page</p>`),
    "other.example/": html(`<p>Another site</p>`),
    "shop.example/probe": html(`
    <div id="probe" class="at" style="top:0;left:0;width:390px;height:844px;background:#123456;color:#fff;font-size:64px"
      onclick="this.style.background = this.style.background === 'rgb(250, 200, 10)' ? '#123456' : 'rgb(250, 200, 10)'; this.textContent = String(Number(this.textContent || 0) + 1)">0</div>
  `),
    "shop.example/probe-net": html(`
    <div id="probe" class="at" style="top:0;left:0;width:390px;height:844px;background:#123456;color:#fff;font-size:64px"
      onclick="fetch('/tick').then(r => r.text()).then(t => { this.style.background = this.style.background === 'rgb(250, 200, 10)' ? '#123456' : 'rgb(250, 200, 10)'; this.textContent = t })">0</div>
  `),
    "shop.example/canary": html(`
    <input id="secret" class="at" style="top:80px;left:16px;width:300px;height:44px" aria-label="Your words"
      oninput="document.getElementById('echo').textContent = 'You typed ' + this.value + ' just now'">
    <p id="echo" class="at" style="top:140px;left:16px">Nothing yet</p>
  `),
    "shop.example/login": html(`
    <script>localStorage.setItem('session-token', 'tok-12345'); document.cookie = 'visible=yes; path=/; max-age=3600';</script>
    <p>Signed in</p>
  `),
    "shop.example/whoami": html(
      `<p id="who"></p><script>document.getElementById('who').textContent = 'token:' + localStorage.getItem('session-token') + ' cookie:' + document.cookie;</script>`
    ),
  })
);

let site: { server: Server; port: number };
let ticks = 0;

function listen(
  handler: (request: IncomingMessage, response: ServerResponse) => void
) {
  const server = createServer(handler);
  return new Promise<{ server: Server; port: number }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({
        server,
        port: z.object({ port: z.number() }).parse(server.address()).port,
      });
    });
  });
}

beforeAll(async () => {
  site = await listen((request, response) => {
    const named = z.string().safeParse(request.headers["x-site-host"]);
    const host = named.success ? named.data : "";
    const path = (request.url ?? "/").split("?")[0] ?? "/";
    if (path.startsWith("/hit/") || path === "/typed") {
      hits.push(`${host}${request.url ?? ""}`);
      response.end("ok");
      return;
    }
    if (path === "/tick") {
      ticks += 1;
      response.end(String(ticks));
      return;
    }
    if (host === "shop.example" && path === "/login") {
      response.setHeader(
        "set-cookie",
        "session=abc123; Path=/; HttpOnly; Max-Age=3600"
      );
    }
    if (host === "shop.example" && path === "/whoami") {
      cookiesSeen.push(request.headers.cookie ?? "");
    }
    const found = pages.get(`${host}${path}`);
    response.writeHead(found ? 200 : 404, { "content-type": "text/html" });
    response.end(found ?? "nothing");
  });
});

afterAll(() => {
  site.server.close();
});

function egress(): PinnedEgress {
  return {
    resolve: (host) =>
      ["shop.example", "widget.example", "other.example"].includes(host)
        ? Promise.resolve([{ address: "93.184.216.34", family: 4 }])
        : Promise.reject(new Error("no such name")),
    fetch: (url, init) => {
      const headers = new Headers(init.headers);
      // Fetch will not send a Host of our choosing, so the site is named in a header of its own.
      headers.set("x-site-host", url.hostname);
      return fetch(
        `http://127.0.0.1:${String(site.port)}${url.pathname}${url.search}`,
        { ...init, headers }
      );
    },
  };
}

function portWith(now: () => number = Date.now): BrowserPort {
  const deps: AdapterDeps = {
    env: { CHROMIUM_PATH: chromiumPath },
    fetch,
    pinnedEgress: egress(),
    routeFor: () => ({ model: "none" }),
    now,
  };
  return createLocalChromiumPort(deps);
}

const wait = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

async function until(check: () => boolean, ms = 5000) {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > ms) throw new Error("timed out");
    // oxlint-disable-next-line eslint/no-await-in-loop -- Polling, one look at a time.
    await wait(20);
  }
}

/** Every frame and notice, with when it came, read as the phone would. */
function watch(stream: LiveStream) {
  const frames: { frame: LiveFrame; at: number }[] = [];
  const notices: LiveNotice[] = [];
  void (async () => {
    for await (const frame of stream.frames())
      frames.push({ frame, at: performance.now() });
  })();
  void (async () => {
    for await (const notice of stream.notices()) notices.push(notice);
  })();
  return { frames, notices };
}

async function handOver(port: BrowserPort, id: string, request = phone) {
  await port.control(id, "person", ctl);
  const started = performance.now();
  const view = await port.openLiveView(id, request, ctl);
  if (view.kind !== "stream") throw new Error("no stream");
  const seen = watch(view.stream);
  await until(() => seen.frames.length > 0);
  const [first] = seen.frames;
  const firstFrameMs = (first ? first.at : started) - started;
  return { stream: view.stream, ...seen, firstFrameMs };
}

function quantile(values: readonly number[], q: number) {
  const sorted = values.toSorted((a, b) => a - b);
  return (
    sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0
  );
}

describe.skipIf(!haveChromium)("the live view on local Chromium", () => {
  it("draws, follows taps into a cross-origin frame, types any script, and refuses the agent meanwhile", async () => {
    const port = portWith();
    const session = await port.create(
      {
        workspaceId: "w",
        persistProfile: false,
        startUrl: "http://shop.example/form",
      },
      ctl
    );
    try {
      const view = await handOver(port, session.id);
      console.log(`live: first frame ${view.firstFrameMs.toFixed(0)} ms`);
      expect(view.firstFrameMs).toBeLessThan(800);

      // Seven calls, each refused while the person holds it, fifty times over.
      let refused = 0;
      let calls = 0;
      for (let round = 0; round < 50; round += 1) {
        const attempts = [
          port.observe(session.id, ctl),
          port.target(session.id, { x: 10, y: 10 }, ctl),
          port.act(session.id, { type: "click", ref: "e1" }, ctl),
          port.act(
            session.id,
            { type: "navigate", url: "http://shop.example/next" },
            ctl
          ),
          port.input(session.id, [{ type: "click", x: 1, y: 1 }], ctl),
          port.capture(session.id, { kind: "viewport" }, ctl),
          port.debugEndpoint(session.id, ctl),
          (async () => {
            // Drained: only that the stream ends matters here.
            await Array.fromAsync(
              port.navigations(session.id, "0", ctl),
              () => null
            );
          })(),
        ];
        // oxlint-disable-next-line eslint/no-await-in-loop -- Each round after the last.
        const outcomes = await Promise.allSettled(attempts);
        calls += outcomes.length;
        refused += outcomes.filter(
          (outcome) =>
            outcome.status === "rejected" &&
            outcome.reason instanceof BrowserHeldError
        ).length;
      }
      console.log(
        `live: refused ${String(refused)} of ${String(calls)} agent calls while held`
      );
      expect(refused).toBe(calls);

      await view.stream.tap(100, 262);
      await view.stream.tap(26 + 100, 300 + 32);
      await until(
        () =>
          hits.includes("shop.example/hit/main") &&
          hits.includes("widget.example/hit/frame")
      );

      await view.stream.tap(100, 102);
      await wait(200);
      await view.stream.insertText("नमस्ते दुनिया");
      await until(() =>
        hits.some(
          (hit) =>
            hit === `shop.example/typed?v=${encodeURIComponent("नमस्ते दुनिया")}`
        )
      );

      await view.stream.tap(100, 162);
      await wait(200);
      await view.stream.insertText("asha.rao@example.org");
      expect(view.stream.personFilled()).toBe(2);
      expect(view.stream.pressedCommit()).toMatchObject({
        label: "Place order",
      });

      await port.control(session.id, "agent", ctl);
      const after = await port.observe(session.id, ctl);
      const whole = JSON.stringify(after);
      expect(whole).not.toContain("नमस्ते");
      expect(whole).not.toContain("asha.rao@example.org");
      expect(after.text).toContain("Signed in as [yours]");
      const fields = after.elements.filter(
        (element) => element.name === "Full name" || element.name === "Email"
      );
      expect(fields.length).toBe(2);
      for (const field of fields) expect(field.value).toBeUndefined();
      const target = await port.target(session.id, { x: 50, y: 200 }, ctl);
      expect(JSON.stringify(target)).not.toContain("asha.rao");
      // Capture still runs, with the marked fields under the mask.
      expect(
        (await port.capture(session.id, { kind: "viewport" }, ctl)).byteLength
      ).toBeGreaterThan(0);
    } finally {
      await port.destroy(session.id, ctl);
    }
  }, 60_000);

  it("blocks another site, takes the file they pick for a chooser, follows a popup, and stops at a card field", async () => {
    const port = portWith();
    const session = await port.create(
      {
        workspaceId: "w",
        persistProfile: false,
        startUrl: "http://shop.example/form",
      },
      ctl
    );
    try {
      const view = await handOver(port, session.id);
      await view.stream.tap(60, 460);
      await until(() => view.notices.includes("other_site"));
      // The page's chooser opens nothing on our machine: their phone offers its own, and the file
      // they pick goes into that field from memory, its name sealed as theirs (decision FN4).
      await view.stream.tap(60, 520);
      await until(() => view.notices.includes("file_wanted"));
      if (!view.stream.chooseFile) throw new Error("no file chooser");
      await view.stream.chooseFile({
        name: "lease-signed.pdf",
        mediaType: "application/pdf",
        bytes: new TextEncoder().encode("%PDF-1.4 lease"),
      });
      // A second file with no chooser open goes nowhere.
      await expect(
        view.stream.chooseFile({
          name: "other.pdf",
          mediaType: "application/pdf",
          bytes: new TextEncoder().encode("%PDF-1.4 other"),
        })
      ).rejects.toBeInstanceOf(LiveInputRefusedError);

      await view.stream.tap(100, 582);
      await until(() => view.notices.includes("popup_opened"));
      await wait(300);
      await view.stream.tap(100, 42);
      await until(() => hits.includes("shop.example/hit/child"));
      await until(() => view.notices.includes("popup_closed"));

      await view.stream.tap(100, 642);
      await until(() => view.notices.includes("card_field"));
      const framesAtCard = view.frames.length;
      await expect(
        view.stream.insertText("4242424242424242")
      ).rejects.toBeInstanceOf(LiveInputRefusedError);
      await wait(600);
      expect(view.frames.length).toBe(framesAtCard);

      await port.control(session.id, "agent", ctl);
      const handedBack = await port.observe(session.id, ctl);
      expect(handedBack.url).toBe("http://shop.example/form");
      // The page took their file, and the agent's reading never shows its name.
      expect(handedBack.text).toContain("picked");
      expect(handedBack.text).toContain("14");
      expect(handedBack.text).not.toContain("lease-signed");

      // The same site is fine, and a new view starts with no card lock.
      const again = await handOver(port, session.id);
      await again.stream.tap(60, 700);
      await wait(600);
      await port.control(session.id, "agent", ctl);
      const after = await port.observe(session.id, ctl);
      expect(after.url).toBe("http://shop.example/next");
      // Their part is not in the agent's navigations.
      const urls: string[] = [];
      for await (const event of port.navigations(session.id, "0", ctl))
        urls.push(event.url);
      expect(urls).toEqual(["http://shop.example/form"]);
    } finally {
      await port.destroy(session.id, ctl);
    }
  }, 60_000);

  it("meets the tap-to-pixel, first-frame and idle budgets on loopback", async () => {
    const port = portWith();
    const measure = async (path: string, emulate4g: boolean) => {
      const session = await port.create(
        {
          workspaceId: "w",
          persistProfile: false,
          startUrl: `http://shop.example/${path}`,
        },
        ctl
      );
      try {
        let release: (() => Promise<void>) | undefined;
        if (emulate4g) {
          const endpoint = await port.debugEndpoint(session.id, ctl);
          const remote = await chromium.connectOverCDP(endpoint);
          const page = remote.contexts()[0]?.pages()[0];
          if (!page) throw new Error("no page");
          const cdp = await page.context().newCDPSession(page);
          await cdp.send("Network.enable");
          await cdp.send("Network.emulateNetworkConditions", {
            offline: false,
            latency: 40,
            downloadThroughput: (20 * 1024 * 1024) / 8,
            uploadThroughput: (20 * 1024 * 1024) / 8,
          });
          release = async () => {
            await remote.close().catch(() => undefined);
          };
        }
        const view = await handOver(port, session.id);
        const firstFrameMs = view.firstFrameMs;
        await wait(500);
        const samples: number[] = [];
        for (let index = 0; index < 40; index += 1) {
          const before = view.frames.length;
          const started = performance.now();
          // oxlint-disable-next-line eslint/no-await-in-loop -- One tap at a time, so each is timed alone.
          await view.stream.tap(195, 422);
          // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
          await until(() => view.frames.length > before, 3000);
          samples.push((view.frames[before]?.at ?? started) - started);
          // oxlint-disable-next-line eslint/no-await-in-loop -- Let it settle between taps.
          await wait(250);
        }
        // Idle: nothing moves, so nothing should be sent.
        await wait(800);
        const idleFrom = view.frames.length;
        const idleBytesBefore = view.frames.reduce(
          (sum, { frame }) => sum + frame.jpeg.byteLength,
          0
        );
        await wait(3000);
        const idleBytes =
          view.frames.reduce(
            (sum, { frame }) => sum + frame.jpeg.byteLength,
            0
          ) - idleBytesBefore;
        const idleFrames = view.frames.length - idleFrom;
        await port.control(session.id, "agent", ctl);
        await release?.();
        return {
          samples,
          firstFrameMs,
          idleBytesPerSecond: idleBytes / 3,
          idleFrames,
        };
      } finally {
        await port.destroy(session.id, ctl);
      }
    };
    const plain = await measure("probe", false);
    const slow = await measure("probe-net", true);
    const line = (name: string, result: typeof plain) =>
      `live: ${name} tap-to-pixel p50 ${quantile(result.samples, 0.5).toFixed(0)} ms, p95 ${quantile(result.samples, 0.95).toFixed(0)} ms (n=${String(result.samples.length)}), first frame ${result.firstFrameMs.toFixed(0)} ms, idle ${result.idleBytesPerSecond.toFixed(0)} B/s over 3 s (${String(result.idleFrames)} frames)`;
    console.log(line("loopback", plain));
    console.log(line("4G-emulated page network", slow));
    expect(quantile(plain.samples, 0.5)).toBeLessThanOrEqual(120);
    expect(quantile(plain.samples, 0.95)).toBeLessThanOrEqual(300);
    expect(quantile(slow.samples, 0.5)).toBeLessThanOrEqual(250);
    expect(plain.firstFrameMs).toBeLessThanOrEqual(800);
    expect(plain.idleBytesPerSecond).toBeLessThanOrEqual(2048);
  }, 120_000);

  it("keeps a held browser past the idle reaper, and no further than the hold", async () => {
    let now = Date.now();
    const port = portWith(() => now);
    const session = await port.create(
      { workspaceId: "w", persistProfile: false },
      ctl
    );
    try {
      await port.hold(session.id, now + 30 * 60 * 1000, ctl);
      now += 11 * 60 * 1000;
      expect(await port.get(session.id, ctl)).not.toBeNull();
      now += 20 * 60 * 1000;
      expect(await port.get(session.id, ctl)).toBeNull();
    } finally {
      await port.destroy(session.id, ctl);
    }
  }, 30_000);

  it("takes one site's sign-in and puts it back into a new browser", async () => {
    const port = portWith();
    const first = await port.create(
      {
        workspaceId: "w",
        persistProfile: false,
        startUrl: "http://shop.example/login",
      },
      ctl
    );
    let state;
    try {
      state = await port.exportSignIn(first.id, "http://shop.example/", ctl);
    } finally {
      await port.destroy(first.id, ctl);
    }
    expect(state.origin).toBe("http://shop.example");
    expect(state.cookies.map(({ name }) => name).toSorted()).toEqual([
      "session",
      "visible",
    ]);
    expect(state.localStorage).toEqual([
      { name: "session-token", value: "tok-12345" },
    ]);
    const second = await port.create(
      {
        workspaceId: "w",
        persistProfile: false,
        startUrl: "http://shop.example/whoami",
        restore: state,
      },
      ctl
    );
    try {
      const page = await port.observe(second.id, ctl);
      expect(page.text).toContain("token:tok-12345");
      expect(page.text).toContain("visible=yes");
      expect(cookiesSeen.at(-1)).toContain("session=abc123");
    } finally {
      await port.destroy(second.id, ctl);
    }
  }, 30_000);
});
