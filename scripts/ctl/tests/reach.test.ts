/**
 * The doctor's origin check (decision RH8): every kind of link we send, where it opens or what goes
 * in its place, and what a public address answers from outside, route by route, here through the
 * real development ingress on loopback.
 */
import { createServer } from "node:http";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { fileStores } from "@config/settings";
import { publicOriginsOf } from "../../../core/net/origin";
import { startIngress } from "../../lib/live-gate";
import type { Ingress } from "../../lib/live-gate";
import { linkKinds, probeReach, reachLines } from "../reach";

const facts = {
  application: "https://t.example.com",
  files: undefined,
  production: false,
  behindIngress: true,
  webServed: false,
  ownTls: false,
};

describe("which links open on a phone", () => {
  it("names every kind of link as degraded, with what goes in its place, where nothing opens", () => {
    const lines = reachLines({
      ...publicOriginsOf({ ...facts, application: "http://localhost:3000" }),
      linksDieOnRestart: false,
    });
    expect(lines).toHaveLength(linkKinds.length);
    expect(lines.every((line) => line.startsWith("link.degraded: "))).toBe(
      true
    );
    expect(lines.join("\n")).toContain(
      "the memory page: a picture of it, with its copy as a file"
    );
  });

  it("opens the agent's links behind a named tunnel, the web app's once it runs beside, and the vault only behind our own TLS", () => {
    const named = reachLines({
      ...publicOriginsOf(facts),
      linksDieOnRestart: false,
    });
    expect(named).toContain(
      "link.opens: pages and research pages, at https://t.example.com"
    );
    expect(named).toContain(
      "link.opens: connect links (Google, Outlook, Slack, Notion), at https://t.example.com"
    );
    expect(named.join("\n")).toContain("link.degraded: the memory page");
    const withWeb = reachLines({
      ...publicOriginsOf({ ...facts, webServed: true }),
      linksDieOnRestart: false,
    });
    expect(withWeb).toContain(
      "link.opens: the memory page, at https://t.example.com"
    );
    expect(withWeb.join("\n")).toContain("link.degraded: the vault");
    const edge = reachLines({
      ...publicOriginsOf({ ...facts, webServed: true, ownTls: true }),
      linksDieOnRestart: false,
    });
    expect(edge).toContain("link.opens: the vault, at https://t.example.com");
  });

  it("says a quick tunnel's links die on restart, and sends no connect link to its name", () => {
    const quick = "https://quiet-river-1234.trycloudflare.com";
    const lines = reachLines({
      ...publicOriginsOf({ ...facts, application: quick }),
      linksDieOnRestart: true,
    });
    expect(lines.join("\n")).toContain("link.degraded: connect links");
    expect(lines.at(-1)).toContain("link.dies_on_restart");
  });
});

describe("asking the public address from outside", () => {
  const servers: Server[] = [];
  let ingress: Ingress;
  let wide: number;

  beforeAll(async () => {
    const echo = async () => {
      const server = createServer((_request, response) => {
        response.writeHead(200, { "content-type": "text/html" });
        response.end("<p>ours</p>");
      });
      await new Promise<void>((resolve) => {
        server.listen(0, "127.0.0.1", resolve);
      });
      servers.push(server);
      return z.object({ port: z.number() }).parse(server.address()).port;
    };
    const agent = await echo();
    const web = await echo();
    wide = agent;
    ingress = await startIngress({
      port: 0,
      agent: { host: "127.0.0.1", port: agent },
      web: { host: "127.0.0.1", port: web },
      edge: "vendor",
    });
  });

  afterAll(async () => {
    await ingress.close();
    for (const server of servers) server.close();
  });

  it("passes through the ingress: our routes answer, and what nobody outside may reach is refused", async () => {
    const { lines, failed } = await probeReach(
      `http://127.0.0.1:${String(ingress.port)}`,
      fetch
    );
    expect(failed).toBe(false);
    expect(lines).toContain("reach.ok: the agent opens from outside");
    expect(lines).toContain(
      "reach.ok: Google's return, with its query opens from outside"
    );
    expect(lines).toContain(
      "reach.ok: the web app's /trust opens from outside"
    );
    expect(lines).toContain(
      "reach.missing: the vault answered 404 from outside"
    );
    expect(lines).toContain("reach.refused: the sweep is refused from outside");
    // The ingress says no-transform on every answer, as production's Caddy does (LND11).
    expect(lines).toContain(
      "reach.untouched: the public record reaches a browser as we sent it"
    );
  });

  it("fails where a server answers everything, with nothing in front of it", async () => {
    const { lines, failed } = await probeReach(
      `http://127.0.0.1:${String(wide)}`,
      fetch
    );
    expect(failed).toBe(true);
    expect(lines).toContain(
      "reach.open: the sweep answered 200 from outside, and should be refused"
    );
  });

  it("fails where nothing answers at all", async () => {
    // A port that was free a moment ago, so nothing is listening there.
    const closed = createServer();
    await new Promise<void>((resolve) => {
      closed.listen(0, "127.0.0.1", resolve);
    });
    const { port } = z.object({ port: z.number() }).parse(closed.address());
    await new Promise<void>((resolve) => {
      closed.close(() => {
        resolve();
      });
    });
    const { failed, lines } = await probeReach(
      `http://127.0.0.1:${String(port)}`,
      fetch
    );
    expect(failed).toBe(true);
    expect(lines).toContain(
      "reach.missing: the agent no answer (ECONNREFUSED) from outside"
    );
  });
});

/**
 * A stand-in deployment: what nobody outside may reach is an empty 404, the operator console
 * answers as `ops` says, and every other route answers a page, unless `missing` says otherwise.
 */
function deployment(options: {
  readonly ops: () => Response;
  readonly missing?: (path: string) => boolean;
  /** A page as something in front of the app hands it on, where that differs. */
  readonly page?: (path: string) => Response | undefined;
}) {
  return async (input: string) => {
    const path = new URL(input).pathname;
    if (path === "/ops") return options.ops();
    if (path.startsWith("/internal/") || path === "/eve/v1/info") {
      return new Response(null, { status: 404 });
    }
    if (options.missing?.(path) === true) {
      return new Response(null, { status: 404 });
    }
    return (
      options.page?.(path) ??
      new Response("<p>ours</p>", {
        status: 200,
        headers: { "cache-control": "no-store, no-transform" },
      })
    );
  };
}

describe("what the probes count as a good answer", () => {
  const origin = "https://probe.example.com";

  it("takes the operator console's redirect to its own sign-in as guarded, and a page that opens as open", async () => {
    const signIn = await probeReach(
      origin,
      deployment({
        ops: () =>
          new Response(null, {
            status: 307,
            headers: { location: `${origin}/ops/login` },
          }),
      })
    );
    expect(
      signIn.lines.filter((line) => line.startsWith("reach.open"))
    ).toEqual([]);
    expect(signIn.lines).toContain(
      "reach.guarded: the operator console needs its own sign-in"
    );
    const closed = await probeReach(
      origin,
      deployment({ ops: () => new Response(null, { status: 404 }) })
    );
    expect(closed.lines).toContain(
      "reach.guarded: the operator console needs its own sign-in"
    );
    const open = await probeReach(
      origin,
      deployment({ ops: () => new Response("<p>console</p>", { status: 200 }) })
    );
    expect(
      open.lines.some((line) =>
        line.startsWith("reach.open: the operator console answered 200")
      )
    ).toBe(true);
    // The console is named, never required.
    expect(open.failed).toBe(false);
  });

  it("fails where the Drive Picker's return is refused, though every other route answers (DX3)", async () => {
    const { lines, failed } = await probeReach(
      origin,
      deployment({
        ops: () => new Response(null, { status: 404 }),
        missing: (path) => path === fileStores.pickerPath,
      })
    );
    expect(failed).toBe(true);
    expect(lines).toContain(
      "reach.missing: the Drive Picker's return answered 404 from outside"
    );
  });

  // The site audit of 2026-11-28's first high (LND11): the edge put its analytics script into the
  // app's pages and rewrote their e-mail addresses, which a plain fetch never saw.
  it("fails where a page reaches a browser with the edge's script or address rewriting in it", async () => {
    const injected = await probeReach(
      origin,
      deployment({
        ops: () => new Response(null, { status: 404 }),
        page: (path) =>
          path === "/trust/privacy"
            ? new Response(
                '<p>ours</p><a href="/cdn-cgi/l/email-protection">[email protected]</a><script src="https://static.cloudflareinsights.com/beacon.min.js"></script>',
                { status: 200, headers: { "cache-control": "no-store" } }
              )
            : undefined,
      })
    );
    expect(injected.failed).toBe(true);
    expect(injected.lines).toContain(
      "reach.rewritten: the privacy policy reaches a browser with cloudflareinsights, /cdn-cgi/, email-protection added by something in front of us"
    );
    expect(injected.lines).toContain(
      "reach.untouched: the public record reaches a browser as we sent it"
    );
  });

  it("fails where a page does not say no-transform, so an edge may still rewrite it", async () => {
    const plain = await probeReach(
      origin,
      deployment({
        ops: () => new Response(null, { status: 404 }),
        page: (path) =>
          path === "/waitlist"
            ? new Response("<p>ours</p>", { status: 200 })
            : undefined,
      })
    );
    expect(plain.failed).toBe(true);
    expect(plain.lines).toContain(
      "reach.transformable: the waitlist does not say no-transform, so an edge in front may rewrite it"
    );
  });
});
