/**
 * The way out of this process, for every adapter. It keeps connections to vendors open
 * between messages, and it can send traffic through a local logging proxy, so a test can
 * check what is really on the wire. Production cannot turn that on, whatever the
 * environment says.
 */
import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { LookupFunction } from "node:net";
import { Readable } from "node:stream";
import {
  Agent,
  buildConnector,
  Client,
  Pool,
  setGlobalDispatcher,
  WebSocket as UndiciSocket,
} from "undici";
import { z } from "zod";
import {
  decideMachineEgress,
  egressPort,
  neverReachable,
  presetHosts,
} from "@core/compute/egress";
import type { PortId } from "@core/control-plane/types";
import type {
  AdapterDeps,
  PinnedEgress,
  ResolvedAddress,
} from "@core/ports/common";
import type { MachineEgress } from "@core/ports/compute";

/**
 * How long an idle connection stays open. Node's own fetch gives up after 4 seconds, and
 * people write back slower than that, so a message after a pause paid for a new connection:
 * 443 ms on a Telegram call from India, and 580 ms on a search. This is under the shortest
 * limit a vendor was seen to keep, 60 seconds, so this side always closes first and never
 * writes to a connection the other side just shut. See decision S1.
 */
const idleConnectionMs = 50_000;

declare global {
  /** A built server loads this module more than once, and it has one set of connections. */
  var egressConnections: Agent | undefined;
}

/** More than one person's turn would ever have going at once on one connection. */
const sharedStreams = 100;

/**
 * This client counts as busy after one request, so a reaction leaving while typing is in flight
 * would pay for a connection of its own. Over HTTP/2 they can share one, and only the connection
 * can say which protocol it got, so that is where this is told. HTTP/1.1 stays one at a time.
 */
function clientSharingHttp2(origin: URL, options: Client.Options) {
  const connector = buildConnector({ allowH2: true });
  const client = new Client(origin, {
    ...options,
    connect: (target, done) => {
      connector(target, (error, socket) => {
        if (error) {
          done(error, null);
          return;
        }
        if ("alpnProtocol" in socket && socket.alpnProtocol === "h2") {
          client.pipelining = sharedStreams;
        }
        done(null, socket);
      });
    },
  });
  return client;
}

/**
 * For every fetch in this process. A pinned request has its own socket, on purpose. Where an
 * adapter says its host keeps an idle connection longer, it is held longer, and its first
 * message after a lull does not pay for a new one. A warmer that sends requests is not needed:
 * undici's own ping held these open through 420 s (decision J9).
 */
export function keepConnectionsOpen(
  idleByOrigin: ReadonlyMap<string, number> = new Map()
) {
  globalThis.egressConnections ??= new Agent({
    keepAliveTimeout: idleConnectionMs,
    keepAliveMaxTimeout: idleConnectionMs,
    allowH2: true,
    factory: (origin, options) => {
      const idle = idleByOrigin.get(String(origin));
      return new Pool(
        origin,
        Object.assign(
          { factory: clientSharingHttp2 },
          options,
          idle === undefined
            ? {}
            : { keepAliveTimeout: idle, keepAliveMaxTimeout: idle }
        )
      );
    },
  });
  setGlobalDispatcher(globalThis.egressConnections);
}

export function egressFetch(options: {
  readonly production: boolean;
  readonly traceProxy: string | undefined;
  readonly fetch: typeof fetch;
}): typeof fetch {
  const { production, traceProxy, fetch: send } = options;
  if (production || !traceProxy) return send;
  const proxy = traceProxy.replace(/\/$/u, "");
  return (input, init) => {
    const target = new URL(input instanceof Request ? input.url : input);
    if (isLoopback(target.hostname)) return send(input, init);
    const proxied = `${proxy}/${target.host}${target.pathname}${target.search}`;
    return input instanceof Request
      ? send(new Request(proxied, input), init)
      : send(proxied, init);
  };
}

/**
 * The helper jobs: the content screen's guard, memory search and the page reader, the three ports
 * a test run may send out a way of their own (`helperEgress`, decision LHG1).
 */
export const helperPorts = [
  "content-screen",
  "memory-search",
  "ocr",
] as const satisfies readonly PortId[];

/**
 * Outside production, the helper jobs' calls through a proxy of their own, each under its port's
 * name (`<proxy>/<port>/<host><path>`), so a test lane's relay takes its guard's question to the
 * vendor with the run's own key while every other call goes on to the lane's fakes through the trace
 * proxy (decisions LHG1, LHG2). Production, or no proxy named, gives none, and a helper goes out as
 * every adapter does. Undefined for any other port.
 */
export function helperEgress(options: {
  readonly production: boolean;
  readonly helperProxy: string | undefined;
  readonly fetch: typeof fetch;
}): ((port: PortId) => typeof fetch | undefined) | undefined {
  const { production, helperProxy, fetch: send } = options;
  if (production || !helperProxy) return undefined;
  const proxy = helperProxy.replace(/\/$/u, "");
  const ways = new Map<PortId, typeof fetch>(
    helperPorts.map((port) => [
      port,
      egressFetch({ production, traceProxy: `${proxy}/${port}`, fetch: send }),
    ])
  );
  return (port) => ways.get(port);
}

function isLoopback(hostname: string) {
  return (
    hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]"
  );
}

/** What an adapter is handed to open a vendor's socket with (FI8). */
type OpenSocket = NonNullable<AdapterDeps["openSocket"]>;

/**
 * The socket counterpart of `egressFetch`, for a vendor that speaks over a WebSocket, such as the
 * speech model (FI8). Its connections are its own and HTTP/1.1 only: the process's shared ones
 * offer HTTP/2 (`keepConnectionsOpen`), a vendor that takes it but not the extended CONNECT a
 * socket needs over it (RFC 8441) refuses the socket, and every spoken reply failed that way in a
 * built server while a script that never loaded production passed. Each call makes connections
 * of its own, so whoever calls it owns them. Outside production, with a logging proxy, it goes
 * through that proxy as fetch does, `wss://host/path` as `ws://<proxy>/host/path`, so a socket is
 * on the wire record and inside a test's budget. Production cannot turn that on.
 */
export function egressSocket(options: {
  readonly production: boolean;
  readonly traceProxy: string | undefined;
}): OpenSocket {
  const connections = new Agent({ allowH2: false });
  const open: OpenSocket = (url, init) =>
    new UndiciSocket(url, {
      headers: { ...init.headers },
      dispatcher: connections,
    });
  const { production, traceProxy } = options;
  if (production || !traceProxy) return open;
  const proxy = new URL(traceProxy);
  const proxyBase = `${proxy.protocol === "https:" ? "wss:" : "ws:"}//${proxy.host}${proxy.pathname.replace(/\/$/u, "")}`;
  return (url, init) => {
    const target = new URL(url);
    if (isLoopback(target.hostname)) return open(url, init);
    return open(
      `${proxyBase}/${target.host}${target.pathname}${target.search}`,
      init
    );
  };
}

/** Every name on this connection answers with the address that was checked. */
function lookupFor(to: ResolvedAddress): LookupFunction {
  return (_host, options, done) => {
    if (options.all) {
      done(null, [{ address: to.address, family: to.family }]);
      return;
    }
    done(null, to.address, to.family);
  };
}

const noBody: ReadonlySet<number> = new Set([204, 205, 304]);
const sendableBody = z.union([z.string(), z.instanceof(Uint8Array)]);

/** One request to one address, over Node's own client, which lets a lookup be replaced. */
export function pinnedRequest(
  url: URL,
  init: RequestInit,
  to: ResolvedAddress
): Promise<Response> {
  const send = url.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const outgoing = send(
      url,
      {
        method: init.method ?? "GET",
        headers: Object.fromEntries(new Headers(init.headers)),
        signal: init.signal ?? undefined,
        lookup: lookupFor(to),
        // No pool: a socket kept from an earlier answer would be another way in.
        agent: false,
      },
      (incoming) => {
        const status = incoming.statusCode ?? 502;
        const headers = new Headers();
        for (const [name, value] of Object.entries(incoming.headers)) {
          for (const item of [value ?? []].flat()) headers.append(name, item);
        }
        resolve(
          new Response(
            noBody.has(status)
              ? null
              : new Response(
                  // SAFETY: Node's web stream and the global one are the same class at runtime.
                  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Two lib types for one class.
                  Readable.toWeb(incoming) as ReadableStream
                ).body,
            { status, headers }
          )
        );
      }
    );
    outgoing.on("error", reject);
    // A browser's form posts come this way, so a body that is bytes or text goes with it.
    const body = sendableBody.safeParse(init.body);
    if (body.success) {
      outgoing.end(body.data);
      return;
    }
    outgoing.end();
  });
}

/** Resolves a name once, and connects only where it said. */
export function pinnedEgress(options: {
  readonly production: boolean;
  readonly traceProxy: string | undefined;
  readonly fetch: typeof fetch;
}): PinnedEgress {
  const { production, traceProxy } = options;
  // The logging proxy connects for us and resolves for itself, so there is nothing to pin
  // and no answer that means anything. Production cannot get here.
  if (!production && traceProxy) {
    const proxied = egressFetch(options);
    const proxy = new URL(traceProxy);
    return {
      resolve: () =>
        Promise.resolve([{ address: "93.184.216.34", family: 4 as const }]),
      fetch: (url, init) => proxied(url, init),
      // A browser's https goes to the logging proxy too, by name, never to that placeholder
      // (F02, KX5): a proxy that serves no https refuses it, and nothing leaves this machine.
      traceTunnel: {
        host: proxy.hostname.replace(/^\[|\]$/gu, ""),
        port: proxy.port === "" ? 80 : Number(proxy.port),
      },
    };
  }
  return {
    resolve: async (host) => {
      const addresses = await lookup(host, { all: true });
      return addresses.flatMap(
        ({ address, family }): readonly ResolvedAddress[] =>
          family === 4 || family === 6 ? [{ address, family }] : []
      );
    },
    fetch: pinnedRequest,
  };
}

// A code job's machine ------------------------------------------------------------------------

/**
 * Where a code job's machine may reach, as the gated compute port puts it on the machine's spec
 * (decision HX15). This process's own way out above is for adapters; a machine has none of it. It
 * gets `deny-all`, a fact of its own network namespace, unless a founder's job at `internal` asks
 * for a preset before anything of theirs is in it, or the person said yes to a host by name.
 * Every one of this deployment's own addresses is refused as a host, whatever was asked.
 */
export function machineEgressFor(
  input: Omit<Parameters<typeof decideMachineEgress>[0], "ours">,
  deployment: {
    /** This deployment's own addresses: the app, its files host and any other it serves. */
    readonly origins: readonly string[];
  }
) {
  const ours = deployment.origins.flatMap((origin) => {
    try {
      return [new URL(origin).hostname];
    } catch {
      return [];
    }
  });
  return decideMachineEgress({ ...input, ours });
}

/**
 * What the runner's egress proxy lets one machine reach: hosts on 443 by preset and by grant, the
 * `packages` preset only to the cell's own mirrors, and the never-list dropped whatever a name
 * resolves to. `deny-all` has no proxy at all: the machine has no route to one.
 */
export function machineProxyAllowList(
  egress: MachineEgress,
  mirrors: readonly string[]
) {
  if (egress === "deny-all") return undefined;
  const hosts = new Set<string>(egress.hosts);
  for (const preset of egress.presets) {
    for (const host of presetHosts(preset, mirrors)) hosts.add(host);
  }
  return {
    hosts: [...hosts].toSorted((left, right) => left.localeCompare(right)),
    port: egressPort,
    denyRanges: [...neverReachable],
  };
}
