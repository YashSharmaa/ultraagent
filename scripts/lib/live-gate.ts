/**
 * The development ingress: what a tunnel, Funnel or the droplet edge points at, never the server
 * (decision RH1, amending CB4 and LK5). It is `deploy/Caddyfile` for a development run: two
 * upstreams, the agent's server and the web app beside it, and the route table in
 * `scripts/lib/ingress/routes.ts`, which the production tests read too.
 *
 * - A request goes on only if the table has its method and path. Everything else, a body over
 *   that route's cap included, is an empty 404 that never reaches either upstream.
 * - The query string goes on only where the route reads one: OAuth's return, Linq's webhook and
 *   the web app's own pages. Everywhere else it is dropped.
 * - The live view's socket is the only upgrade.
 * - The web app's routes pass only when one runs beside the agent, and the vault only behind our
 *   own TLS (the droplet edge), never behind a vendor's edge, which can read what is typed there.
 *
 * It logs nothing and keeps nothing. It listens on loopback, or on this machine's WireGuard address
 * for the droplet edge, and on no other address.
 */
import { connect } from "node:net";
import type { Socket } from "node:net";
import { createServer, request as forward } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { z } from "zod";
import { isPrivateListenAddress } from "./ingress/tunnel";
import { pathOf, routeFor } from "./ingress/routes";
import type { IngressEdge, IngressRoute } from "./ingress/routes";

interface Upstream {
  readonly host: string;
  readonly port: number;
}

const hopByHop = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
]);

function refuse(response: ServerResponse) {
  response.writeHead(404, {
    "content-length": "0",
    "cache-control": "no-store, no-transform",
  });
  response.end();
}

/** What reaches the upstream: the path, and the query only where the route reads it. */
function forwardedPath(route: IngressRoute, url: string | undefined) {
  if (route.query === "dropped") return pathOf(url);
  const raw = url ?? "/";
  const fragment = raw.indexOf("#");
  return fragment === -1 ? raw : raw.slice(0, fragment);
}

/**
 * A Cache-Control value that also says no-transform, so an edge in front adds no script and
 * rewrites no address in a page (the site audit of 2026-11-28, LND11), as `deploy/Caddyfile` sets.
 */
function noTransform(sent: string | undefined) {
  if (sent === undefined || sent.trim() === "") return "no-transform";
  return /(?:^|,)\s*no-transform\s*(?:,|$)/iu.test(sent)
    ? sent
    : `${sent}, no-transform`;
}

export interface Ingress {
  readonly port: number;
  readonly host: string;
  close(): Promise<void>;
}

/**
 * Listens on `listen` (loopback unless the droplet edge names this machine's WireGuard address) at
 * `port` (0 for any), and sends what the table passes to the agent or the web app.
 */
export async function startIngress(input: {
  readonly port: number;
  readonly listen?: string | undefined;
  readonly agent: Upstream;
  readonly web?: Upstream | undefined;
  readonly edge: IngressEdge;
}): Promise<Ingress> {
  const listen = input.listen ?? "127.0.0.1";
  if (!isPrivateListenAddress(listen)) {
    throw new Error(
      `The ingress listens on loopback or a WireGuard address only, not ${listen}.`
    );
  }
  const webServed = input.web !== undefined;
  const upstreamOf = (route: IngressRoute) =>
    route.upstream === "web" && input.web ? input.web : input.agent;
  const sockets = new Set<Socket>();
  const server: Server = createServer((request, response) => {
    const method = request.method ?? "GET";
    const route = routeFor({
      method,
      url: request.url,
      edge: input.edge,
      webServed,
    });
    const length = Number(request.headers["content-length"] ?? "0");
    if (
      route === undefined ||
      !Number.isFinite(length) ||
      length > route.bodyCap
    ) {
      request.resume();
      refuse(response);
      return;
    }
    const target = upstreamOf(route);
    const headers: Record<string, string | string[]> = {};
    for (const [name, value] of Object.entries(request.headers)) {
      if (value !== undefined && !hopByHop.has(name)) headers[name] = value;
    }
    headers.host = `${target.host}:${String(target.port)}`;
    let seen = 0;
    const upstream = forward(
      {
        host: target.host,
        port: target.port,
        method,
        path: forwardedPath(route, request.url),
        headers,
      },
      (answer) => {
        const back: Record<string, string | string[]> = {};
        for (const [name, value] of Object.entries(answer.headers)) {
          if (value !== undefined && !hopByHop.has(name)) back[name] = value;
        }
        // As production's Caddy does (LND11): a tunnel's edge may not rewrite what we send.
        back["cache-control"] = noTransform(answer.headers["cache-control"]);
        response.writeHead(answer.statusCode ?? 502, back);
        answer.pipe(response);
      }
    );
    upstream.on("error", () => {
      if (!response.headersSent) response.writeHead(502);
      response.end();
    });
    request.on("data", (chunk: Buffer) => {
      seen += chunk.byteLength;
      if (seen > route.bodyCap) {
        upstream.destroy();
        request.destroy();
      }
    });
    request.pipe(upstream);
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  server.on("upgrade", (request: IncomingMessage, socket: Socket, head) => {
    const route =
      request.headers.upgrade?.toLowerCase() === "websocket"
        ? routeFor({
            method: request.method ?? "GET",
            url: request.url,
            edge: input.edge,
            webServed,
            upgrade: true,
          })
        : undefined;
    if (route === undefined) {
      socket.end("HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\n\r\n");
      return;
    }
    const target = upstreamOf(route);
    const upstream = connect(target.port, target.host, () => {
      const lines = [`GET ${forwardedPath(route, request.url)} HTTP/1.1`];
      for (let index = 0; index < request.rawHeaders.length; index += 2) {
        const name = request.rawHeaders[index] ?? "";
        const value = request.rawHeaders[index + 1] ?? "";
        if (name.toLowerCase() === "host") continue;
        lines.push(`${name}: ${value}`);
      }
      lines.push(`Host: ${target.host}:${String(target.port)}`);
      upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head.byteLength > 0) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    sockets.add(upstream);
    const end = () => {
      upstream.destroy();
      socket.destroy();
    };
    upstream.on("error", end);
    upstream.on("close", end);
    socket.on("error", end);
    socket.on("close", end);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(input.port, listen, () => {
      resolve();
    });
  });
  const { port } = z.object({ port: z.number() }).parse(server.address());
  return {
    port,
    host: listen,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => {
          resolve();
        });
      }),
  };
}

export type LiveGate = Ingress;

/**
 * The ingress with the agent alone behind it and a vendor's edge in front, as the live view's
 * end-to-end run uses it: the web app's routes are 404 there, since no web app runs.
 */
export function startLiveGate(input: {
  readonly port: number;
  readonly target: Upstream;
}): Promise<LiveGate> {
  return startIngress({
    port: input.port,
    agent: input.target,
    edge: "vendor",
  });
}
