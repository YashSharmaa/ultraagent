/**
 * The guard every test file runs under (decision R3Y3): nothing beyond this machine is reached,
 * by a fetch, a socket or a lookup, while this machine still answers. Each refusal is taken here,
 * so this file's own tests do not fail for the hosts they try on purpose.
 */
import { createServer } from "node:http";
import dns from "node:dns";
import net from "node:net";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { isLocalHost, takeRefusedHosts } from "./no-network";

// Documentation addresses (RFC 5737) and a reserved name: never anyone's.
const farAddress = "203.0.113.7";
const farName = "guard-check.example.org";

describe("no unit test reaches the network", () => {
  it("refuses a fetch beyond this machine, and writes the host down", async () => {
    await expect(fetch(`https://${farName}/`)).rejects.toThrow("fetch failed");
    expect(takeRefusedHosts()).toEqual([farName]);
  });

  it("refuses a socket to an address beyond this machine", async () => {
    const error = await new Promise<NodeJS.ErrnoException>((resolve) => {
      net
        .connect({ host: farAddress, port: 443 })
        .on("error", resolve)
        .on("connect", () => {
          resolve(Object.assign(new Error("connected"), { code: "CONNECTED" }));
        });
    });
    expect(error.code).toBe("ENETUNREACH");
    expect(takeRefusedHosts()).toEqual([farAddress]);
  });

  it("refuses a lookup of a name beyond this machine, both ways", async () => {
    const code = await new Promise<string | undefined>((resolve) => {
      dns.lookup(farName, (error) => {
        resolve(error?.code);
      });
    });
    expect(code).toBe("ENETUNREACH");
    await expect(dns.promises.lookup(farName)).rejects.toThrow(
      "network blocked"
    );
    expect(takeRefusedHosts()).toEqual([farName, farName]);
  });

  it("still lets a test talk to a server on this machine", async () => {
    const server = createServer((_request, response) => {
      response.end("here");
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve)
    );
    const { port } = z.object({ port: z.number() }).parse(server.address());
    try {
      const response = await fetch(`http://127.0.0.1:${String(port)}/`);
      expect(await response.text()).toBe("here");
      const local = await fetch(`http://localhost:${String(port)}/`);
      expect(await local.text()).toBe("here");
    } finally {
      server.close();
    }
    expect(takeRefusedHosts()).toEqual([]);
  });

  it("reads only loopback, an unspecified address and no host as this machine", () => {
    for (const host of [
      "localhost",
      "127.0.0.1",
      "127.9.9.9",
      "::1",
      "[::1]",
      "0.0.0.0",
      "",
      undefined,
      "app.localhost",
    ]) {
      expect(isLocalHost(host)).toBe(true);
    }
    for (const host of [
      farName,
      farAddress,
      "10.0.0.1",
      "192.168.1.1",
      "localhost.example.com",
      "127.0.0.1.example.com",
    ]) {
      expect(isLocalHost(host)).toBe(false);
    }
  });
});
