/**
 * A market's way out that asks for a login (decision RR10, extending BR3): the login comes from the
 * market's own env name, goes on the tunnel's own request to the way out and nowhere else, and the
 * guard still asks for the address it checked, never a name. A way out that turns the login down
 * is said as ours. Loopback only: a fake way out and a fake site.
 */
import { createServer as createTcpServer, connect } from "node:net";
import type { Server as TcpServer } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { PinnedEgress } from "@core/ports/common";
import { egressLoginName, egressProxyOf, startEgressGuard } from "../egress";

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

/** A way out that wants `user:secret`, and says what each tunnel asked for. */
async function wayOutWithLogin() {
  const asked: string[] = [];
  const port = await listen(
    createTcpServer((client) => {
      client.once("data", (chunk: Buffer) => {
        const head = chunk.toString("latin1");
        asked.push(head);
        const authorised = head.includes(
          `Proxy-Authorization: Basic ${Buffer.from("user:secret").toString("base64")}`
        );
        client.end(
          authorised
            ? "HTTP/1.1 200 Connection Established\r\n\r\n"
            : "HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n"
        );
      });
    })
  );
  return { asked, port };
}

const egress: PinnedEgress = {
  resolve: () => Promise.resolve([{ address: "93.184.216.34", family: 4 }]),
  fetch: () => Promise.reject(new Error("nothing is fetched here")),
};

/** What the guard answers a browser's CONNECT with. */
function tunnelThrough(proxyUrl: string, to: string) {
  const { port } = new URL(proxyUrl);
  return new Promise<string>((resolve) => {
    const socket = connect({ host: "127.0.0.1", port: Number(port) }, () => {
      socket.write(`CONNECT ${to} HTTP/1.1\r\nHost: ${to}\r\n\r\n`);
    });
    socket.once("data", (chunk: Buffer) => {
      resolve(chunk.toString("latin1").split("\r\n")[0] ?? "");
      socket.destroy();
    });
    socket.on("error", () => {
      resolve("error");
    });
  });
}

describe("a market's way out with a login (RR10)", () => {
  it("names one env variable a market, and keeps the login out of the file's address", () => {
    expect(egressLoginName("in")).toBe("BROWSER_EGRESS_PROXY_LOGIN_IN");
    expect(egressLoginName("au")).toBe("BROWSER_EGRESS_PROXY_LOGIN_AU");
    expect(egressProxyOf("http://user:secret@10.0.0.9:3128")).toBeUndefined();
  });

  it("sends the login on the tunnel's request, to the address the guard checked", async () => {
    const wayOut = await wayOutWithLogin();
    const guard = await startEgressGuard({
      egress,
      now: Date.now,
      upstream: { host: "127.0.0.1", port: wayOut.port, login: "user:secret" },
    });
    try {
      expect(await tunnelThrough(guard.proxyUrl, "www.example.com:443")).toBe(
        "HTTP/1.1 200 Connection Established"
      );
      expect(wayOut.asked[0]).toContain("CONNECT 93.184.216.34:443 HTTP/1.1");
      expect(wayOut.asked[0]).not.toContain("www.example.com");
    } finally {
      await guard.close();
    }
  });

  it("says a way out that turns the login down as ours, never as the site", async () => {
    const wayOut = await wayOutWithLogin();
    const guard = await startEgressGuard({
      egress,
      now: Date.now,
      upstream: { host: "127.0.0.1", port: wayOut.port, login: "user:wrong" },
    });
    try {
      expect(await tunnelThrough(guard.proxyUrl, "www.example.com:443")).toBe(
        "HTTP/1.1 502 Bad Gateway"
      );
      expect(guard.refusals.at(-1)?.detail).toBe(
        "the market's way out did not open a connection"
      );
    } finally {
      await guard.close();
    }
  });
});
