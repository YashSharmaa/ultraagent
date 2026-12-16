/**
 * The development ingress (decision RH1, amending CB4 and LK5), on real loopback sockets: with the
 * agent alone behind it, as the live view's run uses it, and with the web app beside the agent.
 * What the table passes reaches the right half with its body, its query only where the route
 * reads one, and the live view's socket; every other path, method, upgrade or oversized body is
 * an empty 404 that reaches neither. Also the four ways a phone reaches it.
 */
import { connect } from "node:net";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { startIngress, startLiveGate } from "../live-gate";
import type { Ingress, LiveGate } from "../live-gate";
import { routeFor } from "../ingress/routes";
import {
  edgeOf,
  fixedOriginOf,
  funnelOriginIn,
  linksDieOnRestart,
  publicOriginIn,
  tunnelChoice,
  tunnelCommand,
  tunnelModeOf,
} from "../ingress/tunnel";
import type { TunnelMode } from "../ingress/tunnel";

const token = "A".repeat(43);

/** Whether the ingress passes a request at all, with no web app and a vendor's edge. */
const passes = (method: string, url: string) =>
  routeFor({ method, url, edge: "vendor", webServed: false });

/** An address on one ingress. */
const on = (ingress: Ingress, path: string) =>
  `http://127.0.0.1:${String(ingress.port)}${path}`;

/** The mode the flags ask for, which these cases expect to be one. */
function mode(input: Parameters<typeof tunnelModeOf>[0]) {
  const found = tunnelModeOf(input);
  if ("refused" in found) throw new Error(found.refused);
  return found;
}

/** Why a mode cannot work, or nothing. */
function refusalOf(input: Parameters<typeof tunnelModeOf>[0]) {
  const found = tunnelModeOf(input);
  return "refused" in found ? found.refused : "";
}
const view = "0f0e0d0c-0b0a-4908-8706-050403020100";

/** An echo server that says which half it is and what reached it. */
async function echo(name: string, reached: string[]) {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      reached.push(`${name} ${request.method ?? ""} ${request.url ?? ""}`);
      response.writeHead(200, {
        "content-type": "text/plain",
        "x-seen-origin": request.headers.origin ?? "",
      });
      response.end(`ok ${Buffer.concat(chunks).toString("utf8")}`);
    });
  });
  server.on("upgrade", (request, socket) => {
    reached.push(`${name} UPGRADE ${request.url ?? ""}`);
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\nhello-through"
    );
    socket.end();
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = z.object({ port: z.number() }).parse(server.address());
  return { server, port };
}

function rawUpgrade(port: number, path: string) {
  return new Promise<string>((resolve) => {
    const socket = connect(port, "127.0.0.1", () => {
      socket.write(
        `GET ${path} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nOrigin: https://phone.example\r\n\r\n`
      );
    });
    let heard = "";
    socket.on("data", (chunk: Buffer) => {
      heard += chunk.toString("utf8");
    });
    socket.on("close", () => {
      resolve(heard);
    });
  });
}

describe("the ingress with the agent alone, as the live view's run uses it", () => {
  const reached: string[] = [];
  let agent: Server;
  let gate: LiveGate;
  const at = (path: string) => `http://127.0.0.1:${String(gate.port)}${path}`;

  beforeAll(async () => {
    const started = await echo("agent", reached);
    agent = started.server;
    gate = await startLiveGate({
      port: 0,
      target: { host: "127.0.0.1", port: started.port },
    });
  });

  afterAll(async () => {
    await gate.close();
    agent.close();
  });

  it("passes the live view's own routes, with their bodies and the phone's origin", async () => {
    reached.length = 0;
    const page = await fetch(at(`/live/${token}?utm=x`));
    expect(page.status).toBe(200);
    await page.body?.cancel();
    const headed = await fetch(at(`/live/v/${view}`), { method: "HEAD" });
    expect(headed.status).toBe(200);
    const opened = await fetch(at(`/live/${token}/open`), {
      method: "POST",
      headers: {
        origin: "https://phone.example",
        "content-type": "application/json",
      },
      body: '{"initData":"x"}',
    });
    expect(opened.headers.get("x-seen-origin")).toBe("https://phone.example");
    expect(await opened.text()).toBe('ok {"initData":"x"}');
    const relinked = await fetch(at(`/live/${token}/relink`), {
      method: "POST",
    });
    expect(relinked.status).toBe(200);
    await relinked.body?.cancel();
    // The query never reaches the server.
    expect(reached).toEqual([
      `agent GET /live/${token}`,
      `agent HEAD /live/v/${view}`,
      `agent POST /live/${token}/open`,
      `agent POST /live/${token}/relink`,
    ]);
  });

  it("carries the phone's socket upgrade, and refuses any other upgrade", async () => {
    reached.length = 0;
    expect(await rawUpgrade(gate.port, `/live/v/${view}/ws`)).toContain(
      "hello-through"
    );
    expect(await rawUpgrade(gate.port, "/eve/v1/ws")).toMatch(
      /^HTTP\/1\.1 404/u
    );
    expect(await rawUpgrade(gate.port, `/live/${token}/ws`)).toMatch(
      /^HTTP\/1\.1 404/u
    );
    expect(reached).toEqual([`agent UPGRADE /live/v/${view}/ws`]);
  });

  it("answers everything else with an empty 404 that never reaches the server", async () => {
    reached.length = 0;
    const refused = [
      ["GET", "/eve/v1/info"],
      ["POST", "/eve/v1/session"],
      ["POST", "/webhooks/telegram"],
      ["POST", "/webhooks/whatsapp"],
      ["POST", "/internal/live/sweep"],
      ["POST", "/internal/messaging/sweep"],
      ["POST", "/.well-known/workflow/v1/flow"],
      ["GET", "/record/adapters"],
      ["GET", "/ops"],
      // No web app runs beside it here, so the web app's routes are refused rather than a 502.
      ["GET", "/vault"],
      ["GET", "/trust"],
      ["GET", `/grant/${token}`],
      ["GET", "/live/short"],
      ["GET", `/live/${token}/open`],
      ["DELETE", `/live/${token}`],
      ["PUT", `/live/${token}/open`],
      ["GET", `/live/v/${view}/../../ops`],
      ["GET", `/live/v/NOT-A-UUID`],
      // A client folds the dots before it sends, so this arrives as /eve/v1/info.
      ["GET", `/live/${token}/../../eve/v1/info`],
      ["GET", `/connect/github/callback?code=x`],
      ["GET", `/files/${token}%2F..%2F..%2Fops`],
    ] as const;
    for (const [method, path] of refused) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time, so each is its own.
      const answer = await fetch(at(path), { method });
      expect({ method, path, status: answer.status }).toEqual({
        method,
        path,
        status: 404,
      });
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      expect(await answer.text()).toBe("");
    }
    const big = await fetch(at(`/live/${token}/open`), {
      method: "POST",
      body: "x".repeat(9000),
    });
    expect(big.status).toBe(404);
    await big.body?.cancel();
    expect(reached).toEqual([]);
  });

  it("passes the routes our links in chat land on, and connecting, with OAuth's query kept", async () => {
    const shareToken = "B".repeat(44);
    const receipt = "0f0e0d0c-0b0a-4908-8706-050403020101";
    for (const [method, path] of [
      ["GET", `/files/${token}`],
      ["HEAD", `/files/${shareToken}`],
      ["GET", `/files/${token}/card.png`],
      ["POST", `/files/${token}`],
      ["POST", `/files/${token}/share`],
      ["POST", `/files/${token}/unshare`],
      ["GET", `/rights/receipt/${receipt}`],
      ["GET", `/rights/export/${token}`],
      ["POST", `/rights/export/${token}`],
      ["GET", `/connect/link/${token}`],
      ["POST", `/connect/link/${token}`],
      ["GET", "/connect/google/callback?state=s&code=c"],
      ["GET", "/connect/microsoft/callback?state=s&code=c"],
      ["POST", "/webhooks/imessage?version=2026-02-03"],
      ["POST", "/webhooks/agent-mail"],
      ["GET", "/eve/v1/health"],
      ["GET", `/live/${token}#tgWebAppData=x`],
    ] as const) {
      expect(passes(method, path), `${method} ${path}`).toBeDefined();
    }
    for (const [method, path] of [
      ["GET", `/files/${token}/share`],
      ["POST", `/files/short`],
      ["GET", `/files/${token}/../../ops`],
      ["GET", `/rights/receipt/not-a-receipt`],
      ["POST", `/rights/receipt/${receipt}`],
      ["DELETE", `/files/${token}`],
      ["POST", "/connect/google/callback"],
      ["OPTIONS", `/live/${token}`],
      ["GET", `/grant/${token}`],
      ["GET", "/memory"],
      ["GET", "/memory/export"],
      ["GET", "/vault"],
    ] as const) {
      expect(passes(method, path), `${method} ${path}`).toBeUndefined();
    }
    expect(
      routeFor({
        method: "GET",
        url: undefined,
        edge: "vendor",
        webServed: false,
      })
    ).toBeUndefined();
    reached.length = 0;
    const page = await fetch(at(`/files/${token}?utm=x`));
    expect(page.status).toBe(200);
    await page.body?.cancel();
    const back = await fetch(
      at("/connect/google/callback?state=abc&code=xyz&scope=s")
    );
    expect(back.status).toBe(200);
    await back.body?.cancel();
    expect(reached).toEqual([
      `agent GET /files/${token}`,
      "agent GET /connect/google/callback?state=abc&code=xyz&scope=s",
    ]);
  });
});

describe("the ingress with the web app beside the agent", () => {
  const reached: string[] = [];
  const servers: Server[] = [];
  let behindVendor: Ingress;
  let behindOurs: Ingress;

  beforeAll(async () => {
    const agent = await echo("agent", reached);
    const web = await echo("web", reached);
    servers.push(agent.server, web.server);
    const upstreams = {
      agent: { host: "127.0.0.1", port: agent.port },
      web: { host: "127.0.0.1", port: web.port },
    };
    behindVendor = await startIngress({
      port: 0,
      ...upstreams,
      edge: "vendor",
    });
    behindOurs = await startIngress({ port: 0, ...upstreams, edge: "own" });
  });

  afterAll(async () => {
    await behindVendor.close();
    await behindOurs.close();
    for (const server of servers) server.close();
  });

  it("sends the web app's pages to it, keeping the query where a page reads one", async () => {
    reached.length = 0;
    for (const path of [
      "/",
      "/trust",
      "/trust/privacy",
      `/grant/${token}?x=1`,
      "/memory?tab=done",
      "/waitlist",
      "/status/v1",
      "/_next/static/chunks/main-abc123.js?v=2",
      "/fonts/vault-variable.woff2",
      "/icon.svg",
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time, so the order is known.
      const answer = await fetch(on(behindVendor, path));
      expect({ path, status: answer.status }).toEqual({ path, status: 200 });
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await answer.body?.cancel();
    }
    const opened = await fetch(on(behindVendor, `/grant/${token}/open`), {
      method: "POST",
      body: "go",
    });
    expect(await opened.text()).toBe("ok go");
    expect(reached).toEqual([
      "web GET /",
      "web GET /trust",
      "web GET /trust/privacy",
      `web GET /grant/${token}`,
      "web GET /memory?tab=done",
      "web GET /waitlist",
      "web GET /status/v1",
      "web GET /_next/static/chunks/main-abc123.js",
      "web GET /fonts/vault-variable.woff2",
      "web GET /icon.svg",
      `web POST /grant/${token}/open`,
    ]);
  });

  it("keeps the vault and its calls closed behind a vendor's edge, and opens them behind our own TLS", async () => {
    reached.length = 0;
    for (const path of ["/vault", "/vault/confirm", "/api/trpc/vault.save"]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time.
      const closed = await fetch(on(behindVendor, path));
      expect({ path, status: closed.status }).toEqual({ path, status: 404 });
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await closed.body?.cancel();
    }
    expect(reached).toEqual([]);
    const open = await fetch(on(behindOurs, "/vault?setup=vault&kind=address"));
    expect(open.status).toBe(200);
    await open.body?.cancel();
    const saved = await fetch(on(behindOurs, "/api/trpc/vault.save"), {
      method: "POST",
      body: "x".repeat(100_000),
    });
    expect(saved.status).toBe(200);
    await saved.body?.cancel();
    expect(reached).toEqual([
      "web GET /vault?setup=vault&kind=address",
      "web POST /api/trpc/vault.save",
    ]);
  });

  it("holds each route to its own body cap", async () => {
    reached.length = 0;
    const post = async (path: string, size: number) => {
      const answer = await fetch(on(behindVendor, path), {
        method: "POST",
        body: "x".repeat(size),
      });
      await answer.body?.cancel();
      return answer.status;
    };
    expect(await post(`/files/${token}/share`, 900)).toBe(200);
    expect(await post(`/files/${token}/share`, 2000)).toBe(404);
    expect(await post("/webhooks/imessage?version=2026-02-03", 500_000)).toBe(
      200
    );
    expect(await post("/webhooks/imessage", 1_100_000)).toBe(404);
    expect(await post("/memory/entries", 60_000)).toBe(200);
    expect(await post("/memory/entries", 70_000)).toBe(404);
    expect(reached).toEqual([
      `agent POST /files/${token}/share`,
      "agent POST /webhooks/imessage?version=2026-02-03",
      "web POST /memory/entries",
    ]);
  });

  it("refuses what neither half serves to anyone outside", async () => {
    reached.length = 0;
    for (const [method, path] of [
      ["GET", "/ops"],
      ["GET", "/ops/login"],
      ["POST", "/ops/session"],
      ["GET", "/api/auth/session"],
      ["GET", "/api/link?attempt=x"],
      ["GET", "/healthz"],
      ["GET", "/record/statement"],
      ["GET", "/trust/../ops"],
      ["GET", "/_next/image?url=x"],
      ["POST", "/trust/privacy/../../ops/session"],
    ] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time.
      const answer = await fetch(on(behindOurs, path), { method });
      expect({ path, status: answer.status }).toEqual({ path, status: 404 });
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await answer.body?.cancel();
    }
    expect(reached).toEqual([]);
  });

  it("listens on loopback or a WireGuard address, and nowhere else", async () => {
    await Promise.all(
      ["0.0.0.0", "::", "203.0.113.7", "8.8.8.8"].map((listen) =>
        expect(
          startIngress({
            port: 0,
            listen,
            agent: { host: "127.0.0.1", port: 9 },
            edge: "own",
          })
        ).rejects.toThrow("loopback or a WireGuard address")
      )
    );
  });
});

describe("the ways a phone reaches it", () => {
  it("is off unless a way is named", () => {
    expect(tunnelChoice(undefined)).toBe("off");
    expect(tunnelChoice("")).toBe("off");
    expect(tunnelChoice("1")).toBe("off");
    expect(tunnelChoice("true")).toBe("off");
    expect(tunnelChoice("localtunnel")).toBe("off");
    expect(tunnelChoice(" Cloudflared ")).toBe("cloudflared");
    expect(tunnelChoice("ngrok")).toBe("ngrok");
    expect(tunnelChoice("tailscale")).toBe("tailscale");
    expect(tunnelChoice("edge")).toBe("edge");
  });

  it("opens a quick tunnel, a named one, Funnel or nothing at all for the edge, each at the ingress", () => {
    const quick = mode({ via: "cloudflared" });
    expect(tunnelCommand(quick, 4319)).toEqual([
      "tunnel",
      "--no-autoupdate",
      "--url",
      "http://127.0.0.1:4319",
    ]);
    expect(linksDieOnRestart(quick)).toBe(true);
    expect(fixedOriginOf(quick)).toBeUndefined();
    expect(tunnelCommand(mode({ via: "ngrok" }), 4319)?.slice(0, 2)).toEqual([
      "http",
      "http://127.0.0.1:4319",
    ]);
    const named = mode({
      via: "cloudflared",
      hostname: "T.Example.com",
      tunnel: "my-tunnel",
    });
    expect(tunnelCommand(named, 4319)).toEqual([
      "tunnel",
      "--no-autoupdate",
      "run",
      "--url",
      "http://127.0.0.1:4319",
      "my-tunnel",
    ]);
    expect(fixedOriginOf(named)).toBe("https://t.example.com");
    expect(linksDieOnRestart(named)).toBe(false);
    expect(edgeOf(named)).toBe("vendor");
    const funnel = mode({ via: "tailscale" });
    expect(tunnelCommand(funnel, 4319)).toEqual(["funnel", "4319"]);
    expect(edgeOf(funnel)).toBe("vendor");
    const edge: TunnelMode = mode({
      via: "edge",
      hostname: "t.example.com",
      listen: "10.88.0.2",
    });
    expect(tunnelCommand(edge, 4319)).toBeUndefined();
    expect(fixedOriginOf(edge)).toBe("https://t.example.com");
    expect(edgeOf(edge)).toBe("own");
  });

  it("refuses a mode that cannot work, and says why", () => {
    expect(refusalOf({ via: "cloudflared", hostname: "localhost" })).toContain(
      "public name"
    );
    expect(
      refusalOf({ via: "cloudflared", hostname: "https://t.example.com" })
    ).toContain("public name");
    expect(
      refusalOf({
        via: "cloudflared",
        hostname: "t.example.com",
        tunnel: "a b",
      })
    ).toContain("--tunnel");
    expect(
      refusalOf({ via: "cloudflared", hostname: "t.example.com" })
    ).toContain("LIVE_TUNNEL_NAME");
    expect(refusalOf({ via: "ngrok", hostname: "t.example.com" })).toContain(
      "cloudflared"
    );
    expect(
      refusalOf({ via: "tailscale", hostname: "t.example.com" })
    ).toContain("ts.net");
    expect(refusalOf({ via: "edge" })).toContain("--hostname");
    expect(
      refusalOf({ via: "edge", hostname: "t.example.com", listen: "0.0.0.0" })
    ).toContain("--listen");
    expect(
      refusalOf({
        via: "edge",
        hostname: "t.example.com",
        listen: "203.0.113.4",
      })
    ).toContain("--listen");
  });

  it("reads the https address each vendor gives, and nothing else", () => {
    expect(
      publicOriginIn(
        "cloudflared",
        "2026-11-07T10:00:00Z INF |  https://quiet-river-1234.trycloudflare.com  |"
      )
    ).toBe("https://quiet-river-1234.trycloudflare.com");
    expect(
      publicOriginIn("cloudflared", "see https://www.cloudflare.com/terms")
    ).toBeUndefined();
    expect(
      publicOriginIn(
        "ngrok",
        '{"lvl":"info","msg":"started tunnel","obj":"tunnels","url":"https://ab12-34.ngrok-free.app"}'
      )
    ).toBe("https://ab12-34.ngrok-free.app");
    expect(
      publicOriginIn(
        "ngrok",
        '{"msg":"started tunnel","url":"http://ab12.ngrok.io"}'
      )
    ).toBeUndefined();
    expect(
      funnelOriginIn(
        JSON.stringify({ Self: { DNSName: "dev-box.tail1234.ts.net." } })
      )
    ).toBe("https://dev-box.tail1234.ts.net");
    expect(
      funnelOriginIn(JSON.stringify({ Self: { DNSName: "mac.local." } }))
    ).toBeUndefined();
    expect(funnelOriginIn("not json")).toBeUndefined();
  });
});
