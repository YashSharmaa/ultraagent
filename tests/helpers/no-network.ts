/**
 * No unit test reaches the network (decision R3Y3). Every test file's process loads this from
 * `tests/setup-env.ts`: a connection, a lookup or a fetch to anywhere but this machine fails as an
 * unreachable network does, and the host is written down, so the test that tried fails after it
 * with the host named, even where its code caught the error and carried on. A test that means to
 * see the refusal takes it with `takeRefusedHosts()`. The live tests (`LIVE=1`) keep the network.
 */
import dns from "node:dns";
import net from "node:net";
import { z } from "zod";

const refusedHosts: string[] = [];
const guarded = { installed: false };

/** This machine: loopback, an unspecified address, or no host at all. */
export function isLocalHost(host: string | undefined) {
  if (host === undefined || host === "") return true;
  const name = host.toLowerCase().replace(/^\[|\]$/gu, "");
  return (
    name === "localhost" ||
    name.endsWith(".localhost") ||
    name === "::1" ||
    name === "::" ||
    name === "0.0.0.0" ||
    name === "::ffff:127.0.0.1" ||
    /^127\.\d+\.\d+\.\d+$/u.test(name)
  );
}

function refused(host: string) {
  refusedHosts.push(host);
  return Object.assign(new Error(`network blocked in tests: ${host}`), {
    code: "ENETUNREACH",
  });
}

/** `Socket#connect`'s options, read only for where they go. */
const connectOptions = z.looseObject({
  host: z.string().optional(),
  path: z.string().optional(),
});
/** A port, as a number or its digits, which `connect(port, host)` takes first. */
const portFirst = z.union([z.number(), z.string().regex(/^\d+$/u)]);

/** The host a `Socket#connect` call names; undefined for a Unix socket or this machine. */
function hostOf(args: readonly unknown[]): string | undefined {
  const [first, second] = args;
  // Node's own normalised form, `[options, callback]`, as `net.connect` hands it on.
  if (Array.isArray(first)) return hostOf(first);
  const options = connectOptions.safeParse(first);
  if (options.success) {
    return options.data.path === undefined
      ? (options.data.host ?? "localhost")
      : undefined;
  }
  if (portFirst.safeParse(first).success) {
    return z.string().safeParse(second).data ?? "localhost";
  }
  // A string that is not a port is a Unix socket's path.
  return undefined;
}

/** Takes the network away from this process, once. */
export function installNetworkGuard() {
  if (guarded.installed) return;
  guarded.installed = true;

  /* oxlint-disable typescript/unbound-method, typescript/no-unsafe-type-assertion, anti-slop/require-safety-comment-for-type-assertion, anti-slop/no-reflect-apply, typescript/no-unsafe-call, typescript/no-unsafe-return, anti-slop/no-runtime-typeof -- Node's own overloaded socket and resolver functions, replaced in place: what is local is passed through untouched, with the same receiver and arguments. */
  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function guardedConnect(
    this: net.Socket,
    ...args: unknown[]
  ) {
    const host = hostOf(args);
    if (isLocalHost(host)) return Reflect.apply(connect, this, args);
    const error = refused(host ?? "");
    process.nextTick(() => this.destroy(error));
    return this;
  } as typeof connect;

  const lookup = dns.lookup;
  dns.lookup = function guardedLookup(host: string, ...rest: unknown[]) {
    if (isLocalHost(host)) {
      Reflect.apply(lookup, dns, [host, ...rest]);
      return;
    }
    const callback = rest.at(-1);
    const error = refused(host);
    if (typeof callback === "function") process.nextTick(() => callback(error));
  } as typeof lookup;

  const lookupAsync = dns.promises.lookup;
  dns.promises.lookup = (async (host: string, ...rest: unknown[]) => {
    if (isLocalHost(host)) {
      return Reflect.apply(lookupAsync, dns.promises, [host, ...rest]);
    }
    throw refused(host);
  }) as typeof lookupAsync;
  /* oxlint-enable typescript/unbound-method, typescript/no-unsafe-type-assertion, anti-slop/require-safety-comment-for-type-assertion, anti-slop/no-reflect-apply, typescript/no-unsafe-call, typescript/no-unsafe-return, anti-slop/no-runtime-typeof */

  const fetched = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(
      input instanceof Request
        ? input.url
        : input instanceof URL
          ? input.href
          : input
    );
    if (
      (url.protocol === "http:" || url.protocol === "https:") &&
      !isLocalHost(url.hostname)
    ) {
      throw new TypeError("fetch failed", { cause: refused(url.hostname) });
    }
    return fetched(input, init);
  };
}

/** The hosts refused since the last take, and the list emptied. */
export function takeRefusedHosts() {
  return refusedHosts.splice(0, refusedHosts.length);
}

/** Fails the test that reached for the network, naming the hosts (run after each test). */
export function failOnRefusedHosts() {
  const hosts = takeRefusedHosts();
  if (hosts.length > 0) {
    throw new Error(
      `This test reached for the network, which unit tests never do: ${[...new Set(hosts)].join(", ")}`
    );
  }
}
