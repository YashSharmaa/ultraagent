/**
 * Trace mode's https (F02, KX5): every name resolves to a placeholder that is nobody's site, so a
 * browser's tunnel goes to the logging proxy, asked for by name, and never to that address. A
 * market's way out is not used then, and a proxy that serves no https is said as ours. Loopback
 * only: a fake logging proxy, and the tests' own network guard fails any connection off this
 * machine, so a tunnel straight to the placeholder fails the test.
 */
import { createServer as createTcpServer, connect } from "node:net";
import type { Server as TcpServer } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { PinnedEgress } from "@core/ports/common";
import { startEgressGuard } from "../egress";

const servers: TcpServer[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

function listen(server: TcpServer) {
  servers.push(server);
  return new Promise<number>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve(z.object({ port: z.number() }).parse(server.address()).port);
    });
  });
}

/** A logging proxy that says what each tunnel asked for, and opens it or turns it down. */
async function loggingProxy(answer: "open" | "refuse") {
  const asked: string[] = [];
  const port = await listen(
    createTcpServer((client) => {
      client.once("data", (chunk: Buffer) => {
        asked.push(chunk.toString("latin1").split("\r\n")[0] ?? "");
        client.end(
          answer === "open"
            ? "HTTP/1.1 200 Connection Established\r\n\r\n"
            : "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n"
        );
      });
    })
  );
  return { asked, port };
}

const traced = (port: number): PinnedEgress => ({
  resolve: () => Promise.resolve([{ address: "93.184.216.34", family: 4 }]),
  fetch: () => Promise.reject(new Error("nothing is fetched here")),
  traceTunnel: { host: "127.0.0.1", port },
});

/** What the guard answers a browser's CONNECT with: its status line and any refusal header. */
function tunnelThrough(proxyUrl: string, to: string) {
  const { port } = new URL(proxyUrl);
  return new Promise<string>((resolve) => {
    const socket = connect({ host: "127.0.0.1", port: Number(port) }, () => {
      socket.write(`CONNECT ${to} HTTP/1.1\r\nHost: ${to}\r\n\r\n`);
    });
    socket.once("data", (chunk: Buffer) => {
      resolve(chunk.toString("latin1"));
      socket.destroy();
    });
    socket.on("error", () => {
      resolve("error");
    });
  });
}

describe("a browser's https in trace mode (F02, KX5)", () => {
  it("goes to the logging proxy by name, never to the placeholder address", async () => {
    const proxy = await loggingProxy("open");
    const guard = await startEgressGuard({
      egress: traced(proxy.port),
      now: Date.now,
    });
    try {
      const answer = await tunnelThrough(guard.proxyUrl, "www.google.com:443");
      expect(answer.split("\r\n")[0]).toBe(
        "HTTP/1.1 200 Connection Established"
      );
      expect(proxy.asked).toEqual(["CONNECT www.google.com:443 HTTP/1.1"]);
    } finally {
      await guard.close();
    }
  });

  it("leaves a market's way out alone then: it would be asked for nobody's address", async () => {
    const proxy = await loggingProxy("open");
    const wayOut = await loggingProxy("open");
    const guard = await startEgressGuard({
      egress: traced(proxy.port),
      now: Date.now,
      upstream: { host: "127.0.0.1", port: wayOut.port },
    });
    try {
      await tunnelThrough(guard.proxyUrl, "www.makemytrip.com:443");
      expect(proxy.asked).toEqual(["CONNECT www.makemytrip.com:443 HTTP/1.1"]);
      expect(wayOut.asked).toEqual([]);
    } finally {
      await guard.close();
    }
  });

  it("says a proxy that serves no https as ours, and the page does not open", async () => {
    const proxy = await loggingProxy("refuse");
    const guard = await startEgressGuard({
      egress: traced(proxy.port),
      now: Date.now,
    });
    try {
      const answer = await tunnelThrough(guard.proxyUrl, "www.qantas.com:443");
      expect(answer.split("\r\n")[0]).toBe("HTTP/1.1 502 Bad Gateway");
      expect(guard.refusals.at(-1)?.detail).toBe(
        "the logging proxy serves no https for that name"
      );
    } finally {
      await guard.close();
    }
  });

  it("still checks where first: a private address never reaches the proxy", async () => {
    const proxy = await loggingProxy("open");
    const guard = await startEgressGuard({
      egress: traced(proxy.port),
      now: Date.now,
    });
    try {
      const answer = await tunnelThrough(guard.proxyUrl, "10.0.0.7:443");
      expect(answer.split("\r\n")[0]).toBe("HTTP/1.1 403 Forbidden");
      expect(proxy.asked).toEqual([]);
    } finally {
      await guard.close();
    }
  });
});
