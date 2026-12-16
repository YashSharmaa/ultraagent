/**
 * The browser service on real Chromium, reached by three pod clients that stand for three agent
 * copies: a browser one made is driven by the others, a live view opened from one carries frames
 * and input, the secret is required, and a drain ends live views as gone. The service's overhead
 * per port call is measured against the same call made in-process.
 */
import { createServer } from "node:http";
import type { Server } from "node:http";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { BrowserBusyError, BrowserHeldError } from "@core/ports/browser";
import type { BrowserPort } from "@core/ports/browser";
import type { Ctl } from "@core/ports/common";
import { createLocalChromiumPort } from "@adapters/browser/local-chromium/port";
import { createPodPort } from "@adapters/browser/browser-pod/port";
import { serveBrowserPort } from "@adapters/browser/browser-pod/service";
import type { BrowserService } from "@adapters/browser/browser-pod/service";
import { rpcPath } from "@adapters/browser/browser-pod/wire";
import { chromiumForSuite } from "@tests/helpers/chromium";

// Found on any machine, or skipped loudly; under CI a missing Chromium fails the suite (RC7).
const chromiumPath =
  chromiumForSuite("the browser service on real Chromium") ?? "";
const haveChromium = chromiumPath !== "";
const ctl: Ctl = { market: "us", signal: new AbortController().signal };
const secret = "pod-test-secret-0123456789abcdef0123456789";

const page = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0">
<h1>Pod page</h1>
<input id="q" aria-label="Search" style="position:absolute;top:80px;left:16px;width:300px;height:44px">
<button style="position:absolute;top:140px;left:16px;width:200px;height:44px" onclick="this.textContent='pressed'">Press</button>
</body></html>`;

let site: Server;
let sitePort = 0;
let service: BrowserService;
let local: BrowserPort;

const pod = () =>
  createPodPort({
    env: { BROWSER_POD_URL: service.url, BROWSER_POD_SECRET: secret },
    fetch,
    now: Date.now,
    routeFor: () => ({ model: "none" }),
  });

function quantile(values: readonly number[], q: number) {
  const sorted = values.toSorted((a, b) => a - b);
  return (
    sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0
  );
}

beforeAll(async () => {
  site = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(page);
  });
  await new Promise<void>((resolve) => {
    site.listen(0, "127.0.0.1", resolve);
  });
  sitePort = z.object({ port: z.number() }).parse(site.address()).port;
  local = createLocalChromiumPort({
    env: { CHROMIUM_PATH: chromiumPath },
    fetch,
    now: Date.now,
    routeFor: () => ({ model: "none" }),
    pinnedEgress: {
      resolve: (host) =>
        host === "pod.example"
          ? Promise.resolve([{ address: "93.184.216.34", family: 4 }])
          : Promise.reject(new Error("no such name")),
      fetch: (url, init) =>
        fetch(`http://127.0.0.1:${String(sitePort)}${url.pathname}`, init),
    },
  });
  service = await serveBrowserPort({ port: local, secret });
});

afterAll(async () => {
  await service.close();
  site.close();
});

describe("the browser service", () => {
  it("answers nothing without the secret, and the same 404 for a wrong one", async () => {
    const bare = await fetch(`${service.url}${rpcPath}`, {
      method: "POST",
      body: JSON.stringify({ method: "capabilities", args: [], market: "us" }),
    });
    expect(bare.status).toBe(404);
    const wrong = await fetch(`${service.url}${rpcPath}`, {
      method: "POST",
      headers: { "x-browser-pod-secret": "x".repeat(secret.length) },
      body: JSON.stringify({ method: "capabilities", args: [], market: "us" }),
    });
    expect(wrong.status).toBe(404);
    await expect(
      serveBrowserPort({ port: local, secret: "short" })
    ).rejects.toThrow("at least 32");
  });
});

describe.skipIf(!haveChromium)("the browser service on real Chromium", () => {
  it("lets any of three agent copies drive a browser another made, live view included", async () => {
    const [first, second, third] = [pod(), pod(), pod()];
    const session = await first.create(
      {
        workspaceId: "w",
        persistProfile: false,
        startUrl: "http://pod.example/",
      },
      ctl
    );
    try {
      const reading = await second.observe(session.id, ctl);
      expect(reading.title === "" ? reading.text : reading.text).toContain(
        "Pod page"
      );
      // The reading's lines, whether it was read whole, and its true length cross the wire as
      // they are (BA-LINES-FIELD), so a bound press asks only where every line was read.
      expect(reading.lines?.split("\n")).toContain("Pod page");
      expect(reading.whole).toBe(true);
      expect(reading.textChars).toBeGreaterThan(0);
      await third.control(session.id, "person", ctl);
      await expect(first.observe(session.id, ctl)).rejects.toBeInstanceOf(
        BrowserHeldError
      );
      const view = await second.openLiveView(
        session.id,
        { width: 390, height: 844, dpr: 1, mobile: true, reason: "details" },
        ctl
      );
      if (view.kind !== "stream") throw new Error("no stream");
      const frames: number[] = [];
      void (async () => {
        for await (const frame of view.stream.frames()) frames.push(frame.seq);
      })();
      const started = Date.now();
      while (frames.length === 0 && Date.now() - started < 5000) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- Waiting for the first frame.
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(frames.length).toBeGreaterThan(0);
      await view.stream.tap(100, 162);
      await view.stream.tap(100, 102);
      await new Promise((resolve) => setTimeout(resolve, 200));
      await view.stream.insertText("kept from the agent");
      expect(view.stream.personFilled()).toBe(1);
      await first.control(session.id, "agent", ctl);
      const after = await third.observe(session.id, ctl);
      expect(after.text).toContain("pressed");
      expect(JSON.stringify(after)).not.toContain("kept from the agent");

      // RPC overhead: the same cheap call, through the service and in-process.
      const through: number[] = [];
      const direct: number[] = [];
      for (let index = 0; index < 200; index += 1) {
        const a = performance.now();
        // oxlint-disable-next-line eslint/no-await-in-loop -- One call at a time, so each is timed alone.
        await first.get(session.id, ctl);
        const b = performance.now();
        // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
        await local.get(session.id.replace(/^.*~/u, ""), ctl);
        direct.push(performance.now() - b);
        through.push(b - a);
      }
      const observeThrough: number[] = [];
      const observeDirect: number[] = [];
      for (let index = 0; index < 30; index += 1) {
        const a = performance.now();
        // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
        await second.observe(session.id, ctl);
        const b = performance.now();
        // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
        await local.observe(session.id, ctl);
        observeDirect.push(performance.now() - b);
        observeThrough.push(b - a);
      }
      const overhead = quantile(through, 0.5) - quantile(direct, 0.5);
      const observeOverhead =
        quantile(observeThrough, 0.5) - quantile(observeDirect, 0.5);
      console.log(
        `pod: get p50 ${quantile(through, 0.5).toFixed(2)} ms through the service vs ${quantile(direct, 0.5).toFixed(2)} ms in-process (n=200), overhead ${overhead.toFixed(2)} ms; observe overhead p50 ${observeOverhead.toFixed(2)} ms (n=30)`
      );
      expect(overhead).toBeLessThanOrEqual(15);
      expect(observeOverhead).toBeLessThanOrEqual(15);

      // A drain on deploy: no new browser, and every live view ends as gone.
      await third.control(session.id, "person", ctl);
      const again = await first.openLiveView(
        session.id,
        { width: 390, height: 844, dpr: 1, mobile: true, reason: "details" },
        ctl
      );
      if (again.kind !== "stream") throw new Error("no stream");
      const ended = (async () => {
        await Array.fromAsync(again.stream.frames(), () => null);
        return "gone";
      })();
      expect(await service.drain()).toBe(1);
      expect(
        await Promise.race([
          ended,
          new Promise((resolve) => {
            setTimeout(() => {
              resolve("still open");
            }, 5000);
          }),
        ])
      ).toBe("gone");
      await expect(
        second.create({ workspaceId: "w", persistProfile: false }, ctl)
      ).rejects.toMatchObject({ code: "browser.busy" });
    } finally {
      await local.destroy(session.id, ctl);
    }
  }, 60_000);
});

/** A browser session as the slow made-up port below reports it. */
function slowSession(id: string) {
  return {
    id,
    active: true,
    writable: true,
    createdAt: "2026-11-14T00:00:00Z",
  };
}

// Decision VA10: under Docker a 1 GiB browser container was killed at its 4th browser, every
// browser in it with it, so the service refuses one past what it holds, before Chromium starts.
describe("the browser service at its most browsers", () => {
  it("refuses one more as busy, and takes one again once another has closed", async () => {
    const live = new Set<string>();
    let made = 0;
    // The suite's real port for everything else, and these three counted here.
    const fake: BrowserPort = {
      ...local,
      create: () => {
        made += 1;
        const id = `fake-${String(made)}`;
        live.add(id);
        return Promise.resolve({
          id,
          active: true,
          writable: true,
          createdAt: "2026-11-08T00:00:00Z",
        });
      },
      get: (id: string) =>
        Promise.resolve(
          live.has(id)
            ? {
                id,
                active: true,
                writable: true,
                createdAt: "2026-11-08T00:00:00Z",
              }
            : null
        ),
      destroy: (id: string) => {
        live.delete(id);
        return Promise.resolve();
      },
    };
    const capped = await serveBrowserPort({
      port: fake,
      secret,
      maxOpen: 2,
    });
    try {
      const client = createPodPort({
        env: { BROWSER_POD_URL: capped.url, BROWSER_POD_SECRET: secret },
        fetch,
        now: Date.now,
        routeFor: () => ({ model: "none" }),
      });
      const request = { workspaceId: "w", persistProfile: false };
      const first = await client.create(request, ctl);
      await client.create(request, ctl);
      await expect(client.create(request, ctl)).rejects.toBeInstanceOf(
        BrowserBusyError
      );
      expect(made).toBe(2);
      await client.destroy(first.id, ctl);
      await client.create(request, ctl);
      // One that went away on its own, as a killed browser does, does not count either.
      live.clear();
      await client.create(request, ctl);
      expect(made).toBe(4);
    } finally {
      await capped.close();
    }
  });

  // Found by the soak (decision LS17): with a pool of 2 and one held, two people's looks that
  // arrived together both passed the check while the first browser was still starting, and three
  // were open at once.
  it("refuses the one past its most when two ask at once, while the first is still starting", async () => {
    const live = new Set<string>();
    let made = 0;
    let mostAtOnce = 0;
    const slow: BrowserPort = {
      ...local,
      // A browser takes a while to start, as Chromium does.
      create: async () => {
        await new Promise((resolve) => {
          setTimeout(resolve, 100);
        });
        made += 1;
        const id = `slow-${String(made)}`;
        live.add(id);
        mostAtOnce = Math.max(mostAtOnce, live.size);
        return slowSession(id);
      },
      get: (id: string) =>
        Promise.resolve(live.has(id) ? slowSession(id) : null),
      destroy: (id: string) => {
        live.delete(id);
        return Promise.resolve();
      },
    };
    const capped = await serveBrowserPort({
      port: slow,
      secret,
      maxOpen: 2,
    });
    try {
      const client = createPodPort({
        env: { BROWSER_POD_URL: capped.url, BROWSER_POD_SECRET: secret },
        fetch,
        now: Date.now,
        routeFor: () => ({ model: "none" }),
      });
      const request = { workspaceId: "w", persistProfile: false };
      await client.create(request, ctl);
      const both = await Promise.allSettled([
        client.create(request, ctl),
        client.create(request, ctl),
      ]);
      const outcomes = both.map((result) =>
        result.status === "fulfilled"
          ? "made"
          : result.reason instanceof BrowserBusyError
            ? "busy"
            : "other"
      );
      expect(outcomes.toSorted()).toEqual(["busy", "made"]);
      expect(made).toBe(2);
      expect(mostAtOnce).toBe(2);
    } finally {
      await capped.close();
    }
  });
});
