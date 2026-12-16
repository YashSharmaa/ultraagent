/**
 * A replay's made-up https, end to end in real Chromium (F02, KX5): the browser adapter in trace
 * mode tunnels to the replay's front by name, the front ends TLS on this run's own key and serves
 * test 6's made-up flight search, and a name the front does not serve is refused there. Loopback
 * only; the tests' network guard fails any connection off this machine.
 */
import { createServer, IncomingMessage } from "node:http";
import { Socket } from "node:net";
import type { Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import type { BrowserPort } from "@core/ports/browser";
import type { Ctl, PinnedEgress } from "@core/ports/common";
import { chromiumForSuite } from "@tests/helpers/chromium";
import { createLocalChromiumPort } from "@adapters/browser/local-chromium/port";
import { fareSite, flightSearchHost } from "../../scripts/lib/acceptance-fares";
import {
  answerTunnels,
  requestTarget,
  runCertificate,
} from "../../scripts/lib/trace-tls";

const chromiumPath = chromiumForSuite("a replay's made-up https") ?? "";
const haveChromium = chromiumPath !== "";
const ctl: Ctl = { market: "us", signal: new AbortController().signal };

const folder = mkdtempSync(join(tmpdir(), "trace-tls-"));
const seen: { host: string; path: string; tunnelled: boolean }[] = [];
let front: Server;
let refusedNames: string[] = [];
let port: BrowserPort;

beforeAll(async () => {
  front = createServer((request, response) => {
    const target = requestTarget(request);
    seen.push(target);
    const page = fareSite(
      target.host,
      new URL(target.path, "http://fares.invalid"),
      new Date("2026-11-14T06:00:00Z")
    );
    response.writeHead(page?.status ?? 404, { "content-type": "text/html" });
    response.end(page?.html ?? "<p>Nothing here.</p>");
  });
  ({ refusedNames } = answerTunnels(
    front,
    runCertificate(folder),
    (host) => host !== "www.qantas.com"
  ));
  await new Promise<void>((resolve) => {
    front.listen(0, "127.0.0.1", resolve);
  });
  const frontPort = z.object({ port: z.number() }).parse(front.address()).port;
  const egress: PinnedEgress = {
    resolve: () => Promise.resolve([{ address: "93.184.216.34", family: 4 }]),
    fetch: (url, init) =>
      fetch(
        `http://127.0.0.1:${String(frontPort)}/${url.host}${url.pathname}${url.search}`,
        init
      ),
    traceTunnel: { host: "127.0.0.1", port: frontPort },
  };
  port = createLocalChromiumPort({
    env: { CHROMIUM_PATH: chromiumPath },
    fetch,
    routeFor: () => ({ model: "none" }),
    now: Date.now,
    pinnedEgress: egress,
  });
});

afterAll(() => {
  front.close();
  rmSync(folder, { recursive: true, force: true });
});

async function read(url: string) {
  const session = await port.create(
    {
      workspaceId: "trace-tls",
      persistProfile: false,
      takeoverExpected: false,
      startUrl: url,
    },
    ctl
  );
  try {
    return await port.observe(session.id, ctl);
  } finally {
    await port.destroy(session.id, ctl);
  }
}

describe.skipIf(!haveChromium)("a replay's made-up https (F02, KX5)", () => {
  it("opens test 6's flight search over https on this machine, in real Chromium", async () => {
    const snapshot = await read(
      `https://${flightSearchHost}/travel/flights?gl=US&hl=en&curr=USD`
    );
    expect(snapshot.title).toBe("New Delhi to Sydney | Google Flights");
    expect(snapshot.text).toContain("Cheapest from $540");
    expect(seen).toContainEqual({
      host: flightSearchHost,
      path: "/travel/flights?gl=US&hl=en&curr=USD",
      tunnelled: true,
    });
  }, 60_000);

  it("refuses a name the front does not serve, and nothing leaves", async () => {
    await expect(read("https://www.qantas.com/")).rejects.toThrow(
      "the logging proxy serves no https for that name"
    );
    expect(refusedNames).toContain("www.qantas.com");
  }, 60_000);
});

describe("a front's request target", () => {
  it("reads a request through the http proxy by its path", () => {
    const request = new IncomingMessage(new Socket());
    request.url = "/www.makemytrip.com/flights/review?x=1";
    const target = requestTarget(request);
    expect(target).toEqual({
      host: "www.makemytrip.com",
      path: "/flights/review?x=1",
      tunnelled: false,
    });
  });
});
