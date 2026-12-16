/**
 * The ingress in `deploy/Caddyfile` is what stands between a deployment and everyone else, so it
 * is read here against what the agent really serves. A path that falls through it gets the web
 * app's 404, and a webhook that gets a 404 is a message nobody hears about.
 */
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import scheduledRun from "@agent/channels/scheduled-run";
import { fileStores } from "@config/settings";
import { leaveToken } from "@db/services/status";
import {
  caddyMatches,
  edgePassed,
  productionRules,
  productionTarget,
} from "../scripts/lib/ingress/caddy";
import {
  edgePaths,
  ingressRoutes,
  routeFor,
} from "../scripts/lib/ingress/routes";

const caddyfile = readFileSync("deploy/Caddyfile", "utf8");

/** Each rule in the order Caddy takes it, as a route block keeps them. */
const rules = productionRules(caddyfile);

/**
 * A Caddyfile's global options block, which sets Caddy's own runtime log, apart from the sites
 * after it, where a `log` would be an access log.
 */
function globalAndSites(file: string) {
  const start = file.search(/^\{\s*$/mu);
  const end = file.indexOf("\n}\n", start);
  return { global: file.slice(start, end + 3), sites: file.slice(end + 3) };
}

/**
 * What a Caddyfile would log that it must not: an access log in any site, or a runtime log, which
 * Caddy writes for a handler's error, without the filter that keeps out every header, a path past
 * its first part, a query and a whole address (observability plan 3.11, A3).
 */
function loggedTooMuch(file: string) {
  const { global, sites } = globalAndSites(file);
  return [
    ...(/^\s*log\b/mu.test(sites) ? ["an access log"] : []),
    ...[
      "request>headers delete",
      "request>uri regexp ^(/[^/?]*)[^?]*([?].*)?$ ${1}",
      "request>remote_ip ip_mask",
      "request>client_ip ip_mask",
    ]
      .filter((line) => !global.includes(line))
      .map((line) => `no "${line}"`),
  ];
}

const matches = caddyMatches;

function goesTo(path: string) {
  return productionTarget(rules, path);
}

/** Each path a channel names, as written, with what stands in for a `:param`. */
function pathsTheAgentServes() {
  const paths = new Set<string>();
  for (const file of readdirSync("agent/channels")) {
    const source = readFileSync(`agent/channels/${file}`, "utf8");
    for (const [, path] of source.matchAll(
      /(?:(?:GET|POST)\(\s*|path(?:: | = ))"(\/[^"]+)"/gu
    )) {
      if (path) paths.add(path);
    }
  }
  return [...paths];
}

/** Refused out here on purpose: a replica calls these on another, inside. */
const internal = (path: string) => path.startsWith("/internal/");

/**
 * Refused out here on purpose too: the operator console's door, which the web app asks on the
 * network behind Caddy (`app/_lib/agent-record.ts`, AF10, adding to O1).
 */
const askedOnlyInside = new Set(["/record/adapters"]);

it("found the rules, in the order that matters", () => {
  expect(rules.at(-1)?.to).toBe("web");
  expect(rules.length).toBeGreaterThan(3);
});

it("sends every public path the agent serves to it", () => {
  const paths = pathsTheAgentServes();
  // The ones a person or a vendor uses, so the walk above cannot quietly find nothing.
  expect(paths).toEqual(
    expect.arrayContaining([
      "/webhooks/telegram",
      "/webhooks/imessage",
      "/webhooks/whatsapp",
      "/record/statement",
      "/record/crisis-counts",
      "/rights/export/:token",
      "/rights/receipt/:id",
    ])
  );
  const unrouted = paths
    .filter((path) => !internal(path) && !askedOnlyInside.has(path))
    .map((path) => path.replace(/:[a-zA-Z]+/u, "a-value"))
    .filter((path) => goesTo(path) !== "agent");
  expect(unrouted).toEqual([]);
});

it.each([
  "/.well-known/workflow/v1/flow",
  "/.well-known/workflow/v1/step",
  "/internal/messaging/sweep",
  "/internal/ledger/retention",
  "/internal/scheduled-run/report",
  "/eve/v1/session",
  "/eve/v1/session/wrun_a/stream",
  "/eve/v1/info",
  "/record/adapters",
  // With a trailing slash or anything under it too: the agent's router drops the slash, so the
  // operator door would answer from outside (cold audit routes-6).
  "/record/adapters/",
  "/record/adapters/x",
])("refuses %s from outside", (path) => {
  expect(goesTo(path)).toBe("refused");
});

it.each(["/record/statement", "/record/crisis-counts"])(
  "still sends %s to the agent",
  (path) => {
    expect(goesTo(path)).toBe("agent");
  }
);

it("gives every prefix Caddy sends the agent a rewrite in next.config.ts, for an ingress that sends all to web (AF10)", () => {
  const nextConfig = readFileSync("next.config.ts", "utf8");
  const sources = new Set(
    [...nextConfig.matchAll(/source: "(?<source>[^"]+)"/gu)].map(
      ({ groups }) => groups?.source
    )
  );
  const agentLine = /^\s*@agent path (?<paths>.+)$/mu.exec(caddyfile)?.groups
    ?.paths;
  const prefixes = (agentLine ?? "")
    .split(" ")
    .filter((prefix) => !prefix.startsWith("/eve/v1/"));
  expect(prefixes.length).toBeGreaterThan(5);
  expect(
    prefixes.filter(
      (prefix) => !sources.has(prefix.replace(/\/\*$/u, "/:path*"))
    )
  ).toEqual([]);
});

it.each([
  "/eve/v1/health",
  "/eve/v1/callback/a-token",
  "/eve/v1/connections/link/callback/attempt/a-token",
])("leaves %s open, as what has to be", (path) => {
  expect(goesTo(path)).toBe("agent");
});

it.each(["/", "/vault", "/waitlist", "/trust", "/ops", "/grant/a-token"])(
  "leaves %s to the web app",
  (path) => {
    expect(goesTo(path)).toBe("web");
  }
);

it("keeps every scheduled callback out of Eve's reserved namespace, and off the public address", () => {
  const callbackPaths = scheduledRun.routes.map((route) => route.path);
  expect(callbackPaths).toHaveLength(2);
  for (const path of callbackPaths) {
    expect(path.startsWith("/eve/v1/")).toBe(false);
    expect(goesTo(path)).toBe("refused");
  }
});

it("sends the live view to the agent, which reaches the browser service inside, and never exposes that service", () => {
  expect(goesTo("/live/a-token")).toBe("agent");
  expect(goesTo("/live/a-token/open")).toBe("agent");
  expect(goesTo("/live/v/a-value")).toBe("agent");
  expect(goesTo("/live/v/a-value/ws")).toBe("agent");
  expect(goesTo("/internal/browser/rpc")).toBe("refused");
  expect(goesTo("/internal/browser/live/a-stream")).toBe("refused");
  // Decision BWC2: the phone's socket ends at an agent copy, never at the browser service.
  expect(caddyfile).not.toMatch(/browser:3200/u);
  // A request has to be refused before it could reach the agent, in the order Caddy reads.
  expect(caddyfile.indexOf("respond /internal/* 404")).toBeLessThan(
    caddyfile.indexOf("@agent path")
  );
});

it("keeps no access log, because an address can hold a one-time link, and filters its own", () => {
  expect(loggedTooMuch(caddyfile)).toEqual([]);
});

// The development ingress and the droplet edge (decision RH1) --------------------------------

/** What stands in for a `:param` the agent's channels name: an id, or a one-time token. */
const sampleId = "0f0e0d0c-0b0a-4908-8706-050403020100";
const sampleValue = "A".repeat(43);

/** Paths the agent serves that no phone, vendor or preview reaches through a development run. */
const notThroughTheIngress = new Map<string, string>([
  ["/webhooks/telegram", "a development run polls Telegram"],
  ["/webhooks/whatsapp", "WhatsApp is off, and production's ingress takes it"],
  ["/webhooks/simulator", "the simulator is for the dev market's own tests"],
  ["/webhooks/simulator/turns/:turnKey", "as above"],
  ["/record/statement", "the web app asks it from inside, not a phone"],
  ["/record/crisis-counts", "as above"],
  ["/record/adapters", "the operator console's, with its own token"],
  // A founder's sign-in for the console's changes (PRG117): `/ops` itself is not through a
  // development run's ingress either; production's Caddy sends `/account/*` to the agent.
  ["/account/ops/signin", "the operator console's, which no ingress row opens"],
  ["/account/ops/code", "as above"],
]);

/**
 * eve's own routes (`agent/channels/eve.ts`): an operator's token and a development server on this
 * machine, never a person (AGENTS.md), and the workflow queue's. Production's Caddy passes
 * `/eve/v1/health` and the framework's callbacks; a development run is sent none of them.
 */
function frameworkOwn(path: string) {
  return (
    (path.startsWith("/eve/v1/") ||
      path.startsWith("/.well-known/workflow/")) &&
    path !== "/eve/v1/health"
  );
}

/** A route's path with a stand-in of the right shape for each `:param`. */
function concreteOf(path: string) {
  return path
    .replaceAll(":id", sampleId)
    .replaceAll(":index", "1")
    .replaceAll(":market", "in")
    .replaceAll(/:[a-zA-Z]+/gu, sampleValue);
}

/** Every route each channel under `agent/channels` defines, by its method and path. */
async function routesTheChannelsDefine() {
  const files = readdirSync("agent/channels").filter((name) =>
    name.endsWith(".ts")
  );
  const channels = await Promise.all(
    files.map(async (file) => ({
      file,
      channel: channelRoutes.safeParse(
        await import(`@agent/channels/${file.replace(/\.ts$/u, "")}`)
      ),
    }))
  );
  return channels.flatMap(({ file, channel }) => {
    if (!channel.success) throw new Error(`${file} defines no routes.`);
    return channel.data.default.routes.map((route) => ({
      file,
      method: route.method,
      path: route.path,
    }));
  });
}

const channelRoutes = z.object({
  default: z.object({
    routes: z.array(z.object({ method: z.string(), path: z.string() })),
  }),
});

describe("the development ingress's route table", () => {
  it("matches every sample to its own route, as a phone would send it", () => {
    for (const route of ingressRoutes) {
      for (const sample of route.samples) {
        expect(route.path.test(sample), `${route.name}: ${sample}`).toBe(true);
        const taken = routeFor({
          method: route.methods[0] ?? "GET",
          url: sample,
          edge: "own",
          webServed: true,
          upgrade: route.upgrade === true,
        });
        expect(taken?.name, `${route.name}: ${sample}`).toBe(route.name);
      }
    }
  });

  it("sends each route to the same half of the app as production's Caddy does", () => {
    for (const route of ingressRoutes) {
      for (const sample of route.samples) {
        expect(goesTo(sample), `${route.name}: ${sample}`).toBe(route.upstream);
      }
    }
  });

  it("has a row for every path the agent serves to anyone outside, or says why not", () => {
    const missing = pathsTheAgentServes()
      .filter((path) => !internal(path))
      .filter((path) => !notThroughTheIngress.has(path))
      .filter((path) => {
        const concrete = path
          .replaceAll(":id", sampleId)
          .replaceAll(/:[a-zA-Z]+/gu, sampleValue);
        return !ingressRoutes.some((route) => route.path.test(concrete));
      });
    expect(missing).toEqual([]);
  });

  it("has a row, for its own method, for every route a channel defines, or says why not (DX3)", async () => {
    // The channels' own route lists, as the server mounts them: a path built from a setting
    // (`fileStores.pickerPath`) or a list (the OAuth callbacks) is found here as well as a literal.
    const served = await routesTheChannelsDefine();
    // So this cannot quietly find nothing: the Picker's return, which the walk above missed.
    expect(served).toEqual(
      expect.arrayContaining([
        { file: "connect.ts", method: "GET", path: fileStores.pickerPath },
        { file: "connect.ts", method: "GET", path: "/connect/google/callback" },
        { file: "connect.ts", method: "POST", path: "/connect/key/:token" },
      ])
    );
    const missing = served
      .filter(({ path }) => !internal(path))
      .filter(({ path }) => !notThroughTheIngress.has(path))
      .filter(({ path }) => !frameworkOwn(path))
      .filter(({ method, path }) => {
        const upgrade = method === "WEBSOCKET";
        return (
          routeFor({
            method: upgrade ? "GET" : method,
            url: concreteOf(path),
            edge: "own",
            webServed: true,
            upgrade,
          }) === undefined
        );
      });
    expect(missing).toEqual([]);
  });

  it("takes the Drive picker's return as the connect callback is taken: GET alone, no body, the query kept (DX3)", () => {
    const route = ingressRoutes.find(
      (each) => each.name === "drive picker return"
    );
    expect(route).toMatchObject({
      methods: ["GET"],
      upstream: "agent",
      bodyCap: 0,
      query: "kept",
    });
    const url = `${fileStores.pickerPath}?state=s1&picked_file_ids=f1`;
    for (const edge of ["own", "vendor"] as const) {
      expect(
        routeFor({ method: "GET", url, edge, webServed: false })?.name
      ).toBe("drive picker return");
    }
    for (const method of ["POST", "PUT", "HEAD"]) {
      expect(
        routeFor({ method, url, edge: "own", webServed: true })
      ).toBeUndefined();
    }
    expect(goesTo(fileStores.pickerPath)).toBe("agent");
  });

  it("opens the link-run-out page behind a vendor's edge, and keeps the vault itself closed there (AF8)", () => {
    expect(
      routeFor({
        method: "GET",
        url: "/vault/expired",
        edge: "vendor",
        webServed: true,
      })?.upstream
    ).toBe("web");
    for (const url of ["/vault", "/vault/confirm"]) {
      expect(
        routeFor({ method: "GET", url, edge: "vendor", webServed: true })
      ).toBeUndefined();
    }
  });

  it("takes a status mail's leave link, the subscriber's id and its mac, to the status page (AF9)", () => {
    // A stand-in key built here, never a real one.
    const key = Buffer.from("k".repeat(32)).toString("base64");
    const leave = leaveToken(sampleId, key);
    expect(
      routeFor({
        method: "POST",
        url: `/status/leave/${leave}/open`,
        edge: "vendor",
        webServed: true,
      })?.name
    ).toBe("public pages");
    expect(
      routeFor({
        method: "GET",
        url: `/status/leave/${leave}`,
        edge: "vendor",
        webServed: true,
      })?.name
    ).toBe("public pages");
  });

  it("caps agent mail's body where its handler refuses, 64 KB (AF11)", () => {
    expect(
      ingressRoutes.find((route) => route.name === "agent mail webhook")
        ?.bodyCap
    ).toBe(64 * 1024);
  });

  it("keeps the vault and its calls behind our own TLS only, and the query only where a route reads it", () => {
    expect(
      ingressRoutes
        .filter((route) => route.ownTlsOnly)
        .map((route) => route.name)
    ).toEqual(["connect key", "app connect key", "vault", "vault calls"]);
    expect(
      ingressRoutes
        .filter((route) => route.query === "kept")
        .map((route) => route.name)
    ).toEqual([
      // The account page's flash (`?done=`) and the disconnect confirm's account (FCO11).
      "account pages",
      // People's flash (`?done=`) after Accept, Not now, Decline, a new link or Pause (WD5), and
      // Invites' after a new invite link (WD18).
      "places pages",
      "connect callback",
      // `state` and `picked_file_ids` (DX3).
      "drive picker return",
      // The connection service's one `session_uri` (the apps round).
      "app connect return",
      // The sign-up page's routes read their team pass and watch token there (FI1).
      "portal",
      "iMessage webhook",
      "memory page",
      "vault",
      "vault calls",
      "public pages",
      // An MCP client's authorization request is all query (RFC 6749 section 4.1.1, P3).
      "mcp sign-in pages",
    ]);
  });
});

describe("the droplet edge", () => {
  const edge = readFileSync("deploy/edge/Caddyfile", "utf8");
  const passed = edgePassed(edge);

  it("passes exactly the route table's paths, and refuses the rest before WireGuard", () => {
    expect(passed).toEqual(edgePaths());
    for (const route of ingressRoutes) {
      for (const sample of route.samples) {
        expect(
          passed.some((pattern) => matches(pattern, sample)),
          `${route.name}: ${sample}`
        ).toBe(true);
      }
    }
    const outside = [
      "/ops",
      "/internal/messaging/sweep",
      "/eve/v1/info",
      "/.well-known/workflow/v1/flow",
      "/webhooks/telegram",
      "/record/adapters",
      "/record/adapters/",
      "/record/adapters/x",
      "/api/auth/session",
    ];
    expect(
      outside.filter((path) => passed.some((pattern) => matches(pattern, path)))
    ).toEqual([]);
    expect(edge).toMatch(/^\s*respond 404\s*$/mu);
    expect(loggedTooMuch(edge)).toEqual([]);
  });

  it("gives production's made-things host /files alone, with no cookie", () => {
    const block = caddyfile.slice(caddyfile.indexOf("{$PUBLIC_FILES_HOST"));
    expect(block).toContain("@files path /files/*");
    expect(block).toContain("-Set-Cookie");
    expect(block).toMatch(/^\s*respond 404\s*$/mu);
    expect(block).not.toContain("web:3000");
  });
});
