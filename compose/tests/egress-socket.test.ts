/**
 * The speech model's socket (FI8) over the way out a built server really has. The process's shared
 * connections offer HTTP/2 (`keepConnectionsOpen`), and a vendor that takes HTTP/2 but not the
 * extended CONNECT a socket needs over it (RFC 8441) refused every spoken reply, while a script
 * that never loaded production passed. Here a local TLS server offers HTTP/2 the same way.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage } from "node:http";
import { createSecureServer } from "node:http2";
import type { Duplex } from "node:stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { WebSocket as UndiciSocket } from "undici";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import type { AdapterSocket } from "@core/ports/common";
import { egressSocket, keepConnectionsOpen } from "../egress";
import { takeRefusedHosts } from "@tests/helpers/no-network";

/** A throwaway certificate for this machine, made for the run: nothing kept, nothing secret. */
function certificate() {
  const folder = mkdtempSync(join(tmpdir(), "egress-socket-"));
  try {
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-nodes",
        "-days",
        "1",
        "-subj",
        "/CN=localhost",
        "-addext",
        "subjectAltName=IP:127.0.0.1,DNS:localhost",
        "-keyout",
        join(folder, "key.pem"),
        "-out",
        join(folder, "cert.pem"),
      ],
      { stdio: "ignore" }
    );
    return {
      key: readFileSync(join(folder, "key.pem"), "utf8"),
      cert: readFileSync(join(folder, "cert.pem"), "utf8"),
    };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

function hasOpenssl() {
  try {
    execFileSync("openssl", ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** Every connection a server here took, so each can be ended: an upgraded one outlives close. */
const opened = new Set<{ destroy(): void }>();

/** Takes a socket's HTTP/1.1 upgrade, and says "hello" on it, once. */
function acceptSocket(seen: string[]) {
  return (request: IncomingMessage, socket: Duplex) => {
    opened.add(socket);
    seen.push(request.url ?? "");
    const key = request.headers["sec-websocket-key"] ?? "";
    const accept = createHash("sha1")
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`
    );
    const words = Buffer.from("hello");
    socket.write(Buffer.concat([Buffer.from([0x81, words.length]), words]));
  };
}

/** What the socket heard first, or that it never opened. */
function firstWords(socket: AdapterSocket) {
  return new Promise<string>((resolve) => {
    const timer = setTimeout(() => {
      resolve("timed out");
    }, 5000);
    socket.addEventListener("message", (event) => {
      clearTimeout(timer);
      const words = z.string().safeParse(event.data);
      resolve(words.success ? words.data : "not words");
      socket.close();
    });
    socket.addEventListener("error", () => {
      clearTimeout(timer);
      resolve("error");
    });
  });
}

describe.skipIf(!hasOpenssl())(
  "a vendor that offers HTTP/2 without extended CONNECT",
  () => {
    const seen: string[] = [];
    /** How many HTTP/2 sessions it took. A socket cannot open on one of these. */
    let http2Sessions = 0;
    let server: ReturnType<typeof createSecureServer> | undefined;
    let origin = "";
    let trusted: string[] = [];

    beforeAll(async () => {
      const { key, cert } = certificate();
      trusted = getCACertificates("default");
      setDefaultCACertificates([...trusted, cert]);
      // HTTP/2 first, as the vendor's edge does, and no extended CONNECT: Node's default.
      server = createSecureServer({ key, cert, allowHTTP1: true });
      server.on("upgrade", acceptSocket(seen));
      server.on("secureConnection", (socket: { destroy(): void }) => {
        opened.add(socket);
      });
      server.on("session", (session) => {
        http2Sessions += 1;
        opened.add(session);
      });
      await new Promise<void>((resolve) => {
        server?.listen(0, "127.0.0.1", resolve);
      });
      const address = server.address();
      origin = `wss://127.0.0.1:${String(address instanceof Object ? address.port : 0)}`;
      // What a built server installs when production loads.
      keepConnectionsOpen();
    });

    afterAll(async () => {
      setDefaultCACertificates(trusted);
      for (const connection of opened) connection.destroy();
      await new Promise((resolve) => {
        server?.close(resolve);
      });
    });

    it("refuses a socket that rides the process's shared connections, which is what went wrong", async () => {
      const heard = await firstWords(new UndiciSocket(`${origin}/shared`));
      expect(heard).toBe("error");
      // It got HTTP/2, so the socket was never asked for.
      expect(http2Sessions).toBeGreaterThan(0);
      expect(seen).not.toContain("/shared");
    });

    it("takes the composition's socket, whose connections are its own and HTTP/1.1", async () => {
      const sessionsBefore = http2Sessions;
      const open = egressSocket({ production: false, traceProxy: undefined });
      const heard = await firstWords(
        open(`${origin}/v1/realtime?model=a-model`, {
          headers: { authorization: "Bearer not-a-key" },
        })
      );
      expect(heard).toBe("hello");
      expect(seen).toContain("/v1/realtime?model=a-model");
      expect(http2Sessions).toBe(sessionsBefore);
    });
  }
);

describe("a socket outside production, with a logging proxy", () => {
  const seen: string[] = [];
  const proxy = createServer();
  proxy.on("upgrade", acceptSocket(seen));
  let proxyOrigin = "";

  beforeAll(async () => {
    await new Promise<void>((resolve) => {
      proxy.listen(0, "127.0.0.1", resolve);
    });
    const address = proxy.address();
    proxyOrigin = `http://127.0.0.1:${String(address instanceof Object ? address.port : 0)}`;
  });

  afterAll(async () => {
    for (const connection of opened) connection.destroy();
    proxy.closeAllConnections();
    await new Promise((resolve) => {
      proxy.close(resolve);
    });
  });

  it("goes through the proxy, the vendor's host first in the path, as fetch does", async () => {
    const open = egressSocket({ production: false, traceProxy: proxyOrigin });
    const heard = await firstWords(
      open("wss://speech.example/v1/realtime?model=a-model", { headers: {} })
    );
    expect(heard).toBe("hello");
    expect(seen).toContain("/speech.example/v1/realtime?model=a-model");
  });

  it("never in production, whatever the environment says", async () => {
    const before = seen.length;
    const open = egressSocket({ production: true, traceProxy: proxyOrigin });
    const heard = await firstWords(
      open("wss://nothing.invalid/v1/realtime", { headers: {} })
    );
    expect(heard).toBe("error");
    expect(seen.length).toBe(before);
    // It went straight for the name, not through the proxy, and the tests' network guard turned
    // it away on this machine (R3Y3).
    expect(takeRefusedHosts()).toEqual(["nothing.invalid"]);
  });
});
