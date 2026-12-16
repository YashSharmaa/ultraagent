/**
 * The browser's only way out. Chromium is started with this as its proxy and with nothing
 * bypassing it, loopback included, so every request it makes comes here first: each page, each
 * redirect hop, each picture and each script. A name is resolved here once and the connection goes
 * to the address that was checked, so a name that answers one way for the check and another way
 * for the fetch reaches nothing. Only http and https to a public address get through.
 */
import { createServer, request as httpRequest } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { connect } from "node:net";
import type { Socket } from "node:net";
import { z } from "zod";
import { hostHeldBack, isTestHost } from "@core/ports/browser";
import type { CreateBrowser } from "@core/ports/browser";
import type { PinnedEgress, ResolvedAddress } from "@core/ports/common";
import { isAddressLiteral, isGlobalAddress, isPrivateName } from "./addresses";

/**
 * The market's own way out (decision BR3): an http proxy in its country. Every request still has
 * its destination checked and pinned here first, and the proxy is asked for a tunnel to that very
 * address, never to a name, so the proxy resolves nothing and reaches nothing the guard refused.
 */
export interface UpstreamProxy {
  readonly host: string;
  readonly port: number;
  /**
   * `user:password` for a way out that asks for one, from the market's own env name
   * (`BROWSER_EGRESS_PROXY_LOGIN_<MARKET>`), never from the file (decision RR10).
   */
  readonly login?: string | undefined;
}

/** The env name a market's way-out login is read from: `BROWSER_EGRESS_PROXY_LOGIN_IN`. */
export function egressLoginName(market: string) {
  return `BROWSER_EGRESS_PROXY_LOGIN_${market.toUpperCase().replace(/[^A-Z0-9]/gu, "_")}`;
}

/** How long the way out has to open a tunnel. */
const upstreamMs = 15_000;
/** What is said when the way out itself fails: ours, never the site's. */
const wayOutFailed = "the market's way out did not open a connection";
/** What is said when the logging proxy of trace mode serves no tunnel to that name. */
const traceTunnelFailed = "the logging proxy serves no https for that name";

/** `http://host:port` with no login, path or query, as `CreateBrowser.egressProxy` says. */
export function egressProxyOf(raw: string): UpstreamProxy | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (
    url.protocol !== "http:" ||
    url.username !== "" ||
    url.password !== "" ||
    !["", "/"].includes(url.pathname) ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    return undefined;
  }
  const port = url.port === "" ? 80 : Number(url.port);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return undefined;
  return { host: url.hostname.replace(/^\[|\]$/gu, ""), port };
}

/** A tunnel through the way out to an address the guard checked, open once it answered 200. */
function throughProxy(
  proxy: UpstreamProxy,
  to: ResolvedAddress,
  port: number
): Promise<Socket> {
  return tunnelTo(
    proxy,
    to.family === 6
      ? `[${to.address}]:${String(port)}`
      : `${to.address}:${String(port)}`
  );
}

/** A CONNECT to `target` through `proxy`, open once it answered 200. */
function tunnelTo(proxy: UpstreamProxy, target: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: proxy.host, port: proxy.port });
    let head = Buffer.alloc(0);
    const fail = (cause: Error) => {
      socket.destroy();
      reject(cause);
    };
    const read = (chunk: Buffer) => {
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf("\r\n\r\n");
      if (end === -1) {
        if (head.byteLength > 8192) fail(new Error(wayOutFailed));
        return;
      }
      socket.off("data", read);
      socket.off("error", fail);
      socket.setTimeout(0);
      const status = /^HTTP\/1\.[01] (\d{3})/u.exec(
        head.subarray(0, end).toString("latin1")
      )?.[1];
      if (status !== "200") {
        fail(new Error(wayOutFailed));
        return;
      }
      const rest = head.subarray(end + 4);
      if (rest.byteLength > 0) socket.unshift(rest);
      resolve(socket);
    };
    socket.setTimeout(upstreamMs, () => {
      fail(new Error(wayOutFailed));
    });
    socket.on("error", fail);
    socket.on("data", read);
    // A way out that asks for a login gets it on the tunnel's own request, and nowhere else.
    const login =
      proxy.login === undefined
        ? ""
        : `Proxy-Authorization: Basic ${Buffer.from(proxy.login).toString("base64")}\r\n`;
    socket.once("connect", () => {
      socket.write(
        `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${login}\r\n`
      );
    });
  });
}

/** Ports a page may be on. Anything else is a service, not a site. */
const sitePorts: ReadonlySet<number> = new Set([80, 443, 8080, 8443]);
const maxRequestBytes = 10 * 1024 * 1024;

/** Headers that belong to one hop and are never passed on. */
const hopHeaders: ReadonlySet<string> = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-length",
]);

const listeningPort = z.object({ port: z.number().int() });

/** The marker on an answer this guard wrote itself, so the adapter can tell a refusal apart. */
export const refusedHeader = "x-browser-refused";

interface Refusal {
  readonly url: string;
  readonly detail: string;
  readonly at: number;
}

export type Checked =
  | { readonly ok: true; readonly to: ResolvedAddress }
  | { readonly ok: false; readonly detail: string };

/** What a refusal of a site the reader's table holds back says, so the adapter knows it as that. */
export const heldBackDetail = "that is a site nothing automated reads";

/**
 * Whether a host and port may be reached, and at which address. With `onlyTestSites` the host has
 * to be a test site as well, whatever it resolves to (decision RV1); with `heldBack`, on no site
 * the reader's table holds back from every read (`CreateBrowser.heldBack`, the SXSY3-14 cold
 * check).
 */
async function checkDestination(
  egress: PinnedEgress | undefined,
  rawHost: string,
  port: number,
  onlyTestSites?: readonly string[],
  heldBack?: CreateBrowser["heldBack"]
): Promise<Checked> {
  const host = rawHost
    .replace(/^\[|\]$/gu, "")
    .replace(/\.+$/u, "")
    .toLowerCase();
  if (!sitePorts.has(port)) {
    // The class of what was refused, with its port, so a refusal can be traced to what asked (RR9).
    return {
      ok: false,
      detail: `that port (${String(port)}) is not a website`,
    };
  }
  // The inside of a network is refused as that first, whatever else holds, so the refusal says
  // what it is (wave 3d integration: a test-site browser had called it "a real site").
  const literal = isAddressLiteral(host);
  if ((literal && !isGlobalAddress(host)) || isPrivateName(host)) {
    return { ok: false, detail: "that is a private address" };
  }
  if (onlyTestSites !== undefined && !isTestHost(host, onlyTestSites)) {
    return {
      ok: false,
      detail: "that is a real site, and here the browser opens test sites only",
    };
  }
  if (heldBack !== undefined && hostHeldBack(host, heldBack)) {
    return { ok: false, detail: heldBackDetail };
  }
  if (literal) {
    return {
      ok: true,
      to: { address: host, family: host.includes(":") ? 6 : 4 },
    };
  }
  if (!egress) return { ok: false, detail: "no name can be checked here" };
  let addresses: readonly ResolvedAddress[];
  try {
    addresses = await egress.resolve(host);
  } catch {
    return { ok: false, detail: "that name does not resolve" };
  }
  const [first] = addresses;
  if (!first || !addresses.every(({ address }) => isGlobalAddress(address))) {
    return { ok: false, detail: "that name points at a private address" };
  }
  return { ok: true, to: first };
}

/** Whether an address may be opened at all, before anything is asked of the network. */
export async function checkAddress(
  egress: PinnedEgress | undefined,
  raw: string,
  onlyTestSites?: readonly string[],
  heldBack?: CreateBrowser["heldBack"]
): Promise<Checked> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, detail: "that is not an address" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, detail: "only http and https can be opened" };
  }
  if (url.username || url.password) {
    return { ok: false, detail: "an address cannot carry a login" };
  }
  const port =
    url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
  return checkDestination(egress, url.hostname, port, onlyTestSites, heldBack);
}

async function bodyOf(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += part.byteLength;
    if (size > maxRequestBytes) throw new Error("request too large");
    chunks.push(part);
  }
  return Buffer.concat(chunks);
}

function refuse(response: ServerResponse, detail: string) {
  response.writeHead(403, {
    "content-type": "text/plain; charset=utf-8",
    [refusedHeader]: "1",
  });
  response.end(`This browser does not open that: ${detail}.`);
}

export interface EgressGuard {
  /** Where Chromium sends everything. */
  readonly proxyUrl: string;
  /** What was refused, newest last, for the adapter to say why a page did not open. */
  readonly refusals: readonly Refusal[];
  close(): Promise<void>;
}

/** One guard per browser, listening on loopback only, for that browser alone. */
export async function startEgressGuard(options: {
  readonly egress: PinnedEgress | undefined;
  readonly now: () => number;
  /** Set, every request has to be to a test site (`CreateBrowser.onlyTestSites`). */
  readonly onlyTestSites?: readonly string[] | undefined;
  /** Set, no request goes to a site this table holds back from every read (`CreateBrowser.heldBack`). */
  readonly heldBack?: CreateBrowser["heldBack"];
  /** Set, every request leaves through the market's own way out (BR3), to the pinned address. */
  readonly upstream?: UpstreamProxy | undefined;
}): Promise<EgressGuard> {
  const { egress, now, onlyTestSites, heldBack } = options;
  // In trace mode every name resolves to a placeholder, so a market's way out would be asked for
  // a tunnel to nobody's address: the logging proxy takes everything instead (F02, KX5).
  const wayOut = egress?.traceTunnel ? undefined : options.upstream;
  const refusals: Refusal[] = [];
  const sockets = new Set<Socket>();
  const note = (url: string, detail: string) => {
    refusals.push({ url, detail, at: now() });
    if (refusals.length > 50) refusals.shift();
  };
  const tracked = (socket: Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    return socket;
  };

  /** Plain http through the way out: the request goes down a tunnel to the pinned address. */
  const forwardThroughProxy = async (
    proxy: UpstreamProxy,
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
    to: ResolvedAddress
  ) => {
    const port = url.port === "" ? 80 : Number(url.port);
    let socket: Socket;
    try {
      socket = tracked(await throughProxy(proxy, to, port));
    } catch {
      note(url.href, wayOutFailed);
      refuse(response, wayOutFailed);
      return;
    }
    const headers = Object.fromEntries([
      ["host", url.host],
      ...Object.entries(request.headers).filter(
        (entry): entry is [string, string | string[]] =>
          !hopHeaders.has(entry[0]) && entry[1] !== undefined
      ),
    ]);
    const method = request.method ?? "GET";
    const body =
      method === "GET" || method === "HEAD" ? undefined : await bodyOf(request);
    await new Promise<void>((resolve) => {
      const outgoing = httpRequest(
        {
          createConnection: () => socket,
          method,
          path: `${url.pathname}${url.search}`,
          headers,
        },
        (answer) => {
          const out: Record<string, string | string[]> = {};
          for (const [name, value] of Object.entries(answer.headers)) {
            if (hopHeaders.has(name) || value === undefined) continue;
            out[name] = value;
          }
          response.writeHead(answer.statusCode ?? 502, out);
          answer.pipe(response);
          answer.on("end", resolve);
          answer.on("error", () => {
            response.destroy();
            resolve();
          });
        }
      );
      outgoing.on("error", () => {
        if (!response.headersSent) response.writeHead(502);
        response.end();
        resolve();
      });
      outgoing.end(body && body.byteLength > 0 ? body : undefined);
    });
  };

  const forward = async (
    request: IncomingMessage,
    response: ServerResponse
  ) => {
    const target = request.url ?? "";
    const checked = await checkAddress(egress, target, onlyTestSites, heldBack);
    if (!checked.ok || !egress) {
      const detail = checked.ok ? "no way out here" : checked.detail;
      note(target, detail);
      refuse(response, detail);
      return;
    }
    if (wayOut) {
      await forwardThroughProxy(
        wayOut,
        request,
        response,
        new URL(target),
        checked.to
      );
      return;
    }
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) {
      if (hopHeaders.has(name) || value === undefined) continue;
      for (const item of [value].flat()) headers.append(name, item);
    }
    const method = request.method ?? "GET";
    const body =
      method === "GET" || method === "HEAD" ? undefined : await bodyOf(request);
    const upstream = await egress.fetch(
      new URL(target),
      {
        method,
        headers,
        body: body && body.byteLength > 0 ? new Uint8Array(body) : undefined,
        // Chromium follows a redirect itself, through here, so each hop is checked.
        redirect: "manual",
      },
      checked.to
    );
    const out: Record<string, string | string[]> = {};
    upstream.headers.forEach((value, name) => {
      // The body below is already decoded, so what it was encoded with no longer applies.
      if (hopHeaders.has(name) || name === "content-encoding") return;
      if (name === "set-cookie") return;
      out[name] = value;
    });
    const cookies = upstream.headers.getSetCookie();
    if (cookies.length > 0) out["set-cookie"] = cookies;
    response.writeHead(upstream.status, out);
    if (upstream.body && method !== "HEAD") {
      for await (const chunk of upstream.body) response.write(chunk);
    }
    response.end();
  };

  const tunnel = async (
    client: Socket,
    where: string,
    check: () => Promise<Checked>
  ) => {
    const checked = await check();
    if (!checked.ok) {
      note(`https://${where}`, checked.detail);
      client.end(
        `HTTP/1.1 403 Forbidden\r\n${refusedHeader}: 1\r\nContent-Length: 0\r\n\r\n`
      );
      return;
    }
    const port = Number(where.slice(where.lastIndexOf(":") + 1));
    if (wayOut) {
      // Through the market's way out, to the address checked here (BR3). Its failure is ours,
      // said as that, so it is never taken for the site turning the browser away.
      let socket: Socket;
      try {
        socket = tracked(await throughProxy(wayOut, checked.to, port));
      } catch {
        note(`https://${where}`, wayOutFailed);
        client.end(
          `HTTP/1.1 502 Bad Gateway\r\n${refusedHeader}: 1\r\nContent-Length: 0\r\n\r\n`
        );
        return;
      }
      socket.on("error", () => client.destroy());
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      socket.pipe(client);
      client.pipe(socket);
      return;
    }
    const traced = egress?.traceTunnel;
    if (traced) {
      // Trace mode (F02, KX5): every name resolved to the placeholder address, which is nobody's
      // site here, so the tunnel goes to the logging proxy, asked for by name, and never off
      // this machine. A proxy that serves no https turns it down, and the page does not open.
      let socket: Socket;
      try {
        socket = tracked(await tunnelTo(traced, where));
      } catch {
        note(`https://${where}`, traceTunnelFailed);
        client.end(
          `HTTP/1.1 502 Bad Gateway\r\n${refusedHeader}: 1\r\nContent-Length: 0\r\n\r\n`
        );
        return;
      }
      socket.on("error", () => client.destroy());
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      socket.pipe(client);
      client.pipe(socket);
      return;
    }
    const direct = tracked(connect({ host: checked.to.address, port }));
    direct.on("error", () => client.destroy());
    direct.on("connect", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      direct.pipe(client);
      client.pipe(direct);
    });
  };

  const server: Server = createServer((request, response) => {
    forward(request, response).catch(() => {
      if (!response.headersSent) {
        response.writeHead(502, { "content-type": "text/plain" });
      }
      response.end();
    });
  });

  // A tunnel for https. What goes through it is encrypted end to end, so the check is on where.
  server.on("connect", (request: IncomingMessage, client: Socket) => {
    sockets.add(client);
    client.on("close", () => sockets.delete(client));
    client.on("error", () => client.destroy());
    const [host = "", portText = "443"] = (request.url ?? "").split(
      /:(?=\d+$)/u
    );
    const port = Number(portText);
    void tunnel(client, `${host}:${String(port)}`, () =>
      checkDestination(egress, host, port, onlyTestSites, heldBack)
    );
  });

  // A plain-http upgrade is a websocket to somewhere nobody looked at. Pages get https ones.
  server.on("upgrade", (_request, socket: Socket) => {
    socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = listeningPort.parse(server.address()).port;
  return {
    proxyUrl: `http://127.0.0.1:${String(port)}`,
    refusals,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      }),
  };
}
