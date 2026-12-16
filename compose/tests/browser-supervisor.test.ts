/**
 * The browser service's supervisor on real Chromium, with no container (decision ST2): it measures
 * each browser's whole process tree off the host's own table, kills one over its memory cap or
 * running a CPU flat out from outside any port call, closes one nothing used, and a browser it
 * killed is gone to every agent copy. What it measured is printed, for the stress report's numbers.
 * The container's own caps beneath this (compose.yaml) need Docker, and are not run here.
 */
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import type { BrowserPort } from "@core/ports/browser";
import type { Ctl } from "@core/ports/common";
import { createLocalChromiumPort } from "@adapters/browser/local-chromium/port";
import { createPodPort } from "@adapters/browser/browser-pod/port";
import { serveBrowserPort } from "@adapters/browser/browser-pod/service";
import type { BrowserService } from "@adapters/browser/browser-pod/service";
import { createSupervisor } from "@adapters/browser/browser-pod/supervisor";
import type {
  SupervisorLimits,
  SupervisorSample,
} from "@adapters/browser/browser-pod/supervisor";
import { healthPath, secretHeader } from "@adapters/browser/browser-pod/wire";
import { chromiumForSuite } from "@tests/helpers/chromium";
import { hostProcessTable } from "../browser-service";

// Found on any machine, or skipped loudly; under CI a missing Chromium fails the suite (RC7).
const chromiumPath =
  chromiumForSuite("the browser supervisor on real Chromium") ?? "";
const haveChromium = chromiumPath !== "";
const ctl: Ctl = { market: "us", signal: new AbortController().signal };
const secret = "supervisor-test-secret-0123456789abcdef0123";
const megabyte = 1024 * 1024;

const pages = {
  "/": `<!doctype html><html><body><h1>A made-up shop</h1><p>Nothing here is real.</p></body></html>`,
  // A script that never yields: one renderer at a whole CPU until something stops it.
  "/spin": `<!doctype html><html><body><h1>Spinning</h1><script>setTimeout(() => { for (;;) {} }, 50)</script></body></html>`,
} as const;

let site: Server;
let sitePort = 0;

function localPort(): BrowserPort {
  return createLocalChromiumPort({
    env: { CHROMIUM_PATH: chromiumPath },
    fetch,
    now: Date.now,
    routeFor: () => ({ model: "none" }),
    pinnedEgress: {
      resolve: (host) =>
        host === "shop.example"
          ? Promise.resolve([{ address: "93.184.216.34", family: 4 }])
          : Promise.reject(new Error("no such name")),
      fetch: (url, init) =>
        fetch(`http://127.0.0.1:${String(sitePort)}${url.pathname}`, init),
    },
  });
}

const generous: SupervisorLimits = {
  browserMemoryBytes: 4096 * megabyte,
  cpuPercent: 400,
  cpuStrikes: 1000,
  reapOrphans: false,
  profilePrefix: join(tmpdir(), "browser-"),
};

async function serviceWith(
  limits: Partial<SupervisorLimits>,
  timing: {
    readonly everyMs: number;
    readonly idleMs: number;
    readonly lookFromStart?: boolean;
  }
) {
  const port = localPort();
  const table = hostProcessTable();
  // A test that kills on sight starts looking once its browser is up, not while it starts.
  const looking = { on: timing.lookFromStart ?? true };
  const supervisor = createSupervisor({
    readProcesses: () => (looking.on ? table() : Promise.resolve([])),
    kill: (pid) => {
      process.kill(pid, "SIGKILL");
    },
    ownPid: process.pid,
    now: Date.now,
    limits: { ...generous, ...limits },
  });
  const service = await serveBrowserPort({
    port,
    secret,
    supervision: {
      supervisor,
      everyMs: timing.everyMs,
      idleMs: timing.idleMs,
      now: Date.now,
    },
  });
  const pod = createPodPort({
    env: { BROWSER_POD_URL: service.url, BROWSER_POD_SECRET: secret },
    fetch,
    now: Date.now,
    routeFor: () => ({ model: "none" }),
  });
  /** Every browser it made closed, then the service. */
  const stop = async () => {
    await Promise.all(
      [...service.open].map((id) =>
        port.destroy(id, ctl).catch(() => undefined)
      )
    );
    await service.close();
  };
  const look = () => {
    looking.on = true;
  };
  return { service, supervisor, pod, stop, look };
}

const healthSchema = z.object({
  browsers: z.number(),
  supervisor: z.object({
    browsers: z.number(),
    memoryBytes: z.number(),
    killed: z.object({
      memory: z.number(),
      cpu: z.number(),
      orphan: z.number(),
    }),
  }),
});

async function healthOf(service: BrowserService) {
  const response = await fetch(`${service.url}${healthPath}`, {
    headers: { [secretHeader]: secret },
  });
  return healthSchema.parse(await response.json());
}

async function until(condition: () => Promise<boolean>, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then waits, then checks again. */
  while (Date.now() < deadline) {
    if (await condition()) return true;
    await new Promise((resolve) => {
      setTimeout(resolve, 100);
    });
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return false;
}

beforeAll(async () => {
  site = createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(request.url === "/spin" ? pages["/spin"] : pages["/"]);
  });
  await new Promise<void>((resolve) => {
    site.listen(0, "127.0.0.1", resolve);
  });
  sitePort = z.object({ port: z.number() }).parse(site.address()).port;
});

afterAll(() => {
  site.close();
});

describe.skipIf(!haveChromium)(
  "the browser supervisor on real Chromium",
  () => {
    it("measures each browser's whole tree, and leaves two under their caps alone", async () => {
      const { supervisor, pod, stop } = await serviceWith(
        {},
        { everyMs: 60_000, idleMs: 60_000 }
      );
      try {
        const made = await Promise.all(
          [1, 2].map(() =>
            pod.create(
              {
                workspaceId: "w",
                persistProfile: false,
                startUrl: "http://shop.example/",
              },
              ctl
            )
          )
        );
        let sample: SupervisorSample = supervisor.latest();
        for (let look = 0; look < 3; look += 1) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- Each look follows the last.
          sample = await supervisor.check();
        }
        expect(sample.browsers).toBe(2);
        expect(sample.processes).toBeGreaterThanOrEqual(4);
        expect(sample.memoryBytes).toBeGreaterThan(20 * megabyte);
        expect(sample.killed).toEqual({ memory: 0, cpu: 0, orphan: 0 });
        for (const session of made) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time is enough.
          await expect(pod.get(session.id, ctl)).resolves.toMatchObject({
            active: true,
          });
        }
        console.log(
          `supervisor: 2 browsers on one made-up page, ${String(sample.processes)} processes, ${String(Math.round(sample.memoryBytes / megabyte))} MB together, largest ${String(Math.round(sample.largestBrowserBytes / megabyte))} MB (${existsSync("/proc/self/stat") ? "Pss from /proc" : "footprint, from ps and top"})`
        );
      } finally {
        await stop();
      }
    }, 60_000);

    it("kills a browser over its memory cap from outside any call, and it is gone to every copy", async () => {
      const { service, pod, stop, look } = await serviceWith(
        { browserMemoryBytes: 1 * megabyte },
        { everyMs: 250, idleMs: 60_000, lookFromStart: false }
      );
      try {
        const session = await pod.create(
          {
            workspaceId: "w",
            persistProfile: false,
            startUrl: "http://shop.example/",
          },
          ctl
        );
        look();
        const killed = await until(
          async () => (await healthOf(service)).supervisor.killed.memory >= 1,
          15_000
        );
        expect(killed).toBe(true);
        const forgotten = await until(
          async () => (await pod.get(session.id, ctl)) === null,
          15_000
        );
        expect(forgotten).toBe(true);
        await expect(pod.observe(session.id, ctl)).rejects.toThrow(
          "no longer exists"
        );
        // The service forgets it on its next round.
        expect(
          await until(
            async () => (await healthOf(service)).browsers === 0,
            5000
          )
        ).toBe(true);
      } finally {
        await stop();
      }
    }, 60_000);

    it("kills a page that runs a CPU flat out, and not before it has for its strikes", async () => {
      const { service, pod, stop } = await serviceWith(
        { cpuPercent: 60, cpuStrikes: 3 },
        { everyMs: 1000, idleMs: 60_000 }
      );
      try {
        const started = Date.now();
        const session = await pod.create(
          {
            workspaceId: "w",
            persistProfile: false,
            startUrl: "http://shop.example/spin",
          },
          ctl
        );
        const killed = await until(
          async () => (await healthOf(service)).supervisor.killed.cpu >= 1,
          30_000
        );
        expect(killed).toBe(true);
        // Three looks over the line, a second apart, after one that only set the baseline.
        expect(Date.now() - started).toBeGreaterThanOrEqual(2500);
        expect(
          await until(
            async () => (await pod.get(session.id, ctl)) === null,
            15_000
          )
        ).toBe(true);
      } finally {
        await stop();
      }
    }, 60_000);

    it("closes a browser nothing has used, held or watched for its idle bound", async () => {
      const { service, pod, stop } = await serviceWith(
        {},
        { everyMs: 200, idleMs: 600 }
      );
      try {
        const idle = await pod.create(
          {
            workspaceId: "w",
            persistProfile: false,
            startUrl: "http://shop.example/",
          },
          ctl
        );
        const held = await pod.create(
          {
            workspaceId: "w",
            persistProfile: false,
            startUrl: "http://shop.example/",
          },
          ctl
        );
        await pod.hold(held.id, Date.now() + 60_000, ctl);
        expect(
          await until(
            async () => (await pod.get(idle.id, ctl)) === null,
            10_000
          )
        ).toBe(true);
        await expect(pod.get(held.id, ctl)).resolves.toMatchObject({
          active: true,
        });
        expect(
          await until(() => Promise.resolve(service.open.size === 1), 5000)
        ).toBe(true);
        expect([...service.open]).toEqual([held.id]);
        await pod.destroy(held.id, ctl);
      } finally {
        await stop();
      }
    }, 60_000);
  }
);
