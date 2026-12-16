/**
 * Made-up https for a replay's own web (F02, KX5). In trace mode the browser's https tunnel goes to
 * the logging proxy by name (`PinnedEgress.traceTunnel`), and the browser takes the proxy's key
 * there. This answers those tunnels on a replay's front: a name the replay serves gets a TLS
 * session ended here, on a key made for this run alone, and its requests go to the front's own
 * handler as `https://<name><path>`; any other name is refused, so nothing leaves this machine.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import type { IncomingMessage, Server } from "node:http";
import type { Socket } from "node:net";
import { join } from "node:path";
import { TLSSocket } from "node:tls";

/** A key and certificate for this run only, made with the system's openssl in `folder`. */
export function runCertificate(folder: string) {
  const key = join(folder, "trace-key.pem");
  const cert = join(folder, "trace-cert.pem");
  const made = spawnSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      key,
      "-out",
      cert,
      "-days",
      "2",
      "-subj",
      "/CN=made-up-replay-web",
    ],
    { stdio: ["ignore", "ignore", "pipe"] }
  );
  if (made.status !== 0) {
    throw new Error(
      `openssl made no certificate: ${made.stderr.toString("utf8").slice(-400)}`
    );
  }
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

/** The name and path a front's request is for: from the path through the proxy, or a tunnel's. */
export function requestTarget(request: IncomingMessage) {
  const url = request.url ?? "/";
  if (tunnelled(request)) {
    const host = (request.headers.host ?? "").replace(/:\d+$/u, "");
    return { host, path: url, tunnelled: true };
  }
  const slash = url.indexOf("/", 1);
  return {
    host: url.slice(1, slash === -1 ? undefined : slash),
    path: slash === -1 ? "/" : url.slice(slash),
    tunnelled: false,
  };
}

/** A request that came down a tunnel this module ended, as against one through the http proxy. */
function tunnelled(request: IncomingMessage) {
  return request.socket instanceof TLSSocket;
}

/**
 * Ends the browser's tunnels on `front` for the names `serves` takes, with `identity`'s key, and
 * refuses every other. Each tunnel's requests reach the front's own request handler.
 */
export function answerTunnels(
  front: Server,
  identity: { readonly key: Buffer; readonly cert: Buffer },
  serves: (host: string) => boolean
) {
  const refusedNames: string[] = [];
  front.on("connect", (request: IncomingMessage, client: Socket, head) => {
    const [host = "", port = "443"] = (request.url ?? "").split(/:(?=\d+$)/u);
    client.on("error", () => client.destroy());
    if (port !== "443" || !serves(host)) {
      refusedNames.push(host);
      client.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n", () => {
      if (head.byteLength > 0) client.unshift(head);
      const secure = new TLSSocket(client, {
        isServer: true,
        key: identity.key,
        cert: identity.cert,
        ALPNProtocols: ["http/1.1"],
      });
      secure.on("error", () => secure.destroy());
      front.emit("connection", secure);
    });
  });
  return { refusedNames };
}
