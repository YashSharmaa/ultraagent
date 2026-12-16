import { createServer } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  egressFetch,
  keepConnectionsOpen,
  pinnedEgress,
  pinnedRequest,
} from "../egress";
import { takeRefusedHosts } from "@tests/helpers/no-network";

const server = createServer((request, response) => {
  if (request.url === "/move") {
    response.writeHead(302, { location: "http://elsewhere.example/" });
    response.end();
    return;
  }
  response.writeHead(200, {
    "content-type": "text/plain",
    "x-seen-host": request.headers.host ?? "",
  });
  response.end("reached the pinned address");
});
let port = 0;

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  port = address instanceof Object ? address.port : 0;
});

afterAll(async () => {
  await new Promise((resolve) => {
    server.close(resolve);
  });
});

describe("a pinned request", () => {
  it("connects to the address it was given, whatever the name says", async () => {
    // No resolver on earth answers this name. Only the pin can get it here.
    const response = await pinnedRequest(
      new URL(`http://nothing.invalid:${String(port)}/page`),
      { headers: { accept: "text/plain" } },
      { address: "127.0.0.1", family: 4 }
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("x-seen-host")).toBe(
      `nothing.invalid:${String(port)}`
    );
    expect(await response.text()).toBe("reached the pinned address");
  });

  it("hands a redirect back rather than following it", async () => {
    const response = await pinnedRequest(
      new URL(`http://nothing.invalid:${String(port)}/move`),
      {},
      { address: "127.0.0.1", family: 4 }
    );
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("http://elsewhere.example/");
  });

  it("stops when the caller gives up", async () => {
    await expect(
      pinnedRequest(
        new URL(`http://nothing.invalid:${String(port)}/`),
        { signal: AbortSignal.abort() },
        { address: "127.0.0.1", family: 4 }
      )
    ).rejects.toThrow(/abort/iu);
  });
});

describe("a connection to a vendor", () => {
  it("is still open when someone writes back a few seconds later", async () => {
    const vendor = createServer((_request, response) => {
      response.end("answered");
    });
    // A real vendor's limit is a minute or more. A test server's default is shorter.
    vendor.keepAliveTimeout = 30_000;
    let opened = 0;
    vendor.on("connection", () => {
      opened += 1;
    });
    await new Promise<void>((resolve) => {
      vendor.listen(0, "127.0.0.1", resolve);
    });
    const address = vendor.address();
    const url = `http://127.0.0.1:${String(address instanceof Object ? address.port : 0)}/`;

    keepConnectionsOpen();
    expect(await (await fetch(url)).text()).toBe("answered");
    // Past the 4 seconds Node's own fetch would have kept it.
    await new Promise((resolve) => {
      setTimeout(resolve, 4500);
    });
    expect(await (await fetch(url)).text()).toBe("answered");

    expect(opened).toBe(1);
    vendor.closeAllConnections();
    vendor.close();
  }, 10_000);

  it("keeps one pool however many times the module is loaded", () => {
    keepConnectionsOpen();
    const first = globalThis.egressConnections;
    keepConnectionsOpen();
    expect(globalThis.egressConnections).toBe(first);
  });
});

describe("the way out", () => {
  it("ignores a logging proxy in production, for pinning as for anything", async () => {
    const egress = pinnedEgress({
      production: true,
      traceProxy: "http://127.0.0.1:1",
      fetch: () => Promise.reject(new Error("Not this way.")),
    });
    expect(egress.fetch).toBe(pinnedRequest);
    const plain = fetch;
    expect(
      egressFetch({ production: true, traceProxy: "http://x", fetch: plain })
    ).toBe(plain);
  });

  it("sends a browser's https to the logging proxy by name, and only outside production (F02, KX5)", () => {
    const traced = pinnedEgress({
      production: false,
      traceProxy: "http://127.0.0.1:46602/",
      fetch,
    });
    expect(traced.traceTunnel).toEqual({ host: "127.0.0.1", port: 46_602 });
    for (const [production, traceProxy] of [
      [true, "http://127.0.0.1:46602"],
      [false, undefined],
    ] as const) {
      expect(
        pinnedEgress({ production, traceProxy, fetch }).traceTunnel
      ).toBeUndefined();
    }
  });

  it("really does resolve outside the proxy, and refuses what will not resolve", async () => {
    const egress = pinnedEgress({
      production: true,
      traceProxy: undefined,
      fetch,
    });
    // Offline (R3Y3): this process's own resolver is the one the tests' network guard answers
    // for, so the name reaching it is the proof the lookup went outside the proxy, and its refusal
    // is what a name that will not resolve gets. No query leaves this machine.
    await expect(egress.resolve("nothing.invalid")).rejects.toThrow(
      /ENOTFOUND|EAI_AGAIN|network blocked in tests/u
    );
    expect(takeRefusedHosts()).toEqual(["nothing.invalid"]);
  });
});
