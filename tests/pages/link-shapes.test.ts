/**
 * Every link shape the code builds works where it is sent (the guards round, GDC1; the fresh-eyes
 * audit's class 6). The audit found a status mail's leave link no route could match and the
 * "link has run out" page refused behind the founders' tunnel; v0.21.1 fixed those two. This holds
 * every shape in `tests/pages/link-registry.ts` to the four places a link has to get through:
 *
 * (a) the development ingress's table (`scripts/lib/ingress/routes.ts`), behind the edge its
 *     origin may be sent on;
 * (b) production's Caddy (`deploy/Caddyfile`, and its made-things host) and the droplet edge
 *     (`deploy/edge/Caddyfile`);
 * (c) `next.config.ts`' rewrites, for an ingress that sends everything to the web app;
 * (d) a handler that serves it: a channel's route, a page or route file, or a public file.
 *
 * And the registry has to claim every site the code builds an address at, found by what the code
 * does (`tests/pages/link-sites.ts`), so a new link cannot ship unchecked.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  caddyMatches,
  edgePassed,
  filesHostPaths,
  nextRewriteSources,
  productionRules,
  productionTarget,
} from "../../scripts/lib/ingress/caddy";
import { routeFor } from "../../scripts/lib/ingress/routes";
import {
  type Fill,
  linkFamilies,
  notOurLinks,
  unservedLinks,
} from "./link-registry";
import {
  type LinkSite,
  linkSites,
  linkSitesInTexts,
  siteKey,
} from "./link-sites";

const caddyfile = readFileSync("deploy/Caddyfile", "utf8");
const edgeCaddyfile = readFileSync("deploy/edge/Caddyfile", "utf8");
const nextConfig = readFileSync("next.config.ts", "utf8");

const sites = linkSites();

/** A site's template, filled with a made-up value for each `${...}`. */
const fill: Fill = (key, ...values) => {
  const site = sites.find((each) => siteKey(each) === key);
  if (site === undefined) {
    throw new Error(
      `No site "${key}" in the code any more: the link's shape changed or moved, so its entry in tests/pages/link-registry.ts has to follow it.`
    );
  }
  if (values.length !== site.pieces.length - 1) {
    throw new Error(
      `"${key}" (${site.file}:${String(site.line)}) has ${String(site.pieces.length - 1)} values to fill, and the registry gave ${String(values.length)}.`
    );
  }
  return site.pieces.reduce(
    (built, piece, index) => `${built}${values[index - 1] ?? ""}${piece}`
  );
};

// What serves a path ---------------------------------------------------------------------

const channelModule = z.object({
  default: z.object({
    routes: z.array(z.object({ method: z.string(), path: z.string() })),
  }),
});

/** Every route the agent's channels mount, as a method and a pattern. */
async function agentRoutes() {
  const files = readdirSync("agent/channels").filter((name) =>
    name.endsWith(".ts")
  );
  const modules = await Promise.all(
    files.map(async (file) =>
      channelModule.parse(
        await import(`@agent/channels/${file.replace(/\.ts$/u, "")}`)
      )
    )
  );
  return modules.flatMap((module) =>
    module.default.routes.map((route) => ({
      method: route.method,
      path: new RegExp(
        `^${route.path.replaceAll(/:[A-Za-z]+/gu, "[^/]+")}$`,
        "u"
      ),
    }))
  );
}

/** Every page and route file of the web app, as the methods it answers and a pattern. */
function webRoutes() {
  const found: { methods: readonly string[]; path: RegExp }[] = [];
  const walk = (folder: string, segments: readonly string[]) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const at = `${folder}/${entry.name}`;
      if (entry.isDirectory()) {
        // A private folder (`_lib`, `_portal`) is never a route; a group (`(console)`) adds no part.
        if (entry.name.startsWith("_")) continue;
        walk(
          at,
          /^\(.*\)$/u.test(entry.name) ? segments : [...segments, entry.name]
        );
        continue;
      }
      const page = /^page\.tsx?$/u.test(entry.name);
      const route = /^route\.tsx?$/u.test(entry.name);
      if (!page && !route) continue;
      const methods = page
        ? ["GET", "HEAD"]
        : [
            ...readFileSync(at, "utf8").matchAll(
              /export (?:async function|const|function) (GET|HEAD|POST|PUT|DELETE)\b/gu
            ),
          ].map((match) => match[1] ?? "");
      const pattern = segments
        .map((segment) =>
          segment.startsWith("[[...")
            ? "(?:/.+)?"
            : segment.startsWith("[...")
              ? "/.+"
              : segment.startsWith("[")
                ? "/[^/]+"
                : `/${segment.replaceAll(".", "\\.")}`
        )
        .join("");
      found.push({
        methods,
        path: new RegExp(`^${pattern === "" ? "/" : pattern}$`, "u"),
      });
    }
  };
  walk("app", []);
  return found;
}

const rules = productionRules(caddyfile);
const edgePasses = edgePassed(edgeCaddyfile);
const filesPasses = filesHostPaths(caddyfile);
const rewrites = nextRewriteSources(nextConfig);
const web = webRoutes();

/** What is wrong with one sample of one family, in words that name both; empty when nothing. */
function faultsOf(
  family: (typeof linkFamilies)[number],
  sample: string,
  agent: Awaited<ReturnType<typeof agentRoutes>>
) {
  const faults: string[] = [];
  const url = new URL(sample, "https://agent.example.test");
  const path = url.pathname;
  const named = `${family.name}: ${path}${url.search}`;
  // (a) the development ingress, behind the edge this link may be sent on.
  if (family.edge !== "none") {
    const route = routeFor({
      method: family.method,
      url: `${path}${url.search}`,
      edge: family.edge,
      webServed: true,
    });
    if (route === undefined) {
      faults.push(
        `${named}: no row of the development ingress (scripts/lib/ingress/routes.ts) takes a ${family.method} behind a ${family.edge} edge`
      );
    } else if (route.upstream !== family.upstream) {
      faults.push(
        `${named}: the ingress sends it to ${route.upstream}, not ${family.upstream}`
      );
    }
    // The droplet edge passes it on to that ingress.
    if (!edgePasses.some((pattern) => caddyMatches(pattern, path))) {
      faults.push(`${named}: deploy/edge/Caddyfile does not pass it`);
    }
  }
  // (b) production's Caddy.
  const target = productionTarget(rules, path);
  if (target !== family.upstream) {
    faults.push(
      `${named}: deploy/Caddyfile sends it to ${target ?? "nothing"}, not ${family.upstream}`
    );
  }
  if (
    family.filesHost === true &&
    !filesPasses.some((pattern) => caddyMatches(pattern, path))
  ) {
    faults.push(`${named}: production's made-things host does not pass it`);
  }
  // (c) next.config.ts, for an ingress that sends all to the web app.
  if (
    family.upstream === "agent" &&
    !rewrites.some((source) => caddyMatches(source, path))
  ) {
    faults.push(`${named}: next.config.ts has no rewrite to the agent for it`);
  }
  // (d) a handler.
  const served =
    family.upstream === "agent"
      ? agent.some(
          (route) =>
            route.path.test(path) &&
            (route.method === family.method ||
              (route.method === "WEBSOCKET" && family.method === "GET"))
        )
      : web.some(
          (route) =>
            route.path.test(path) && route.methods.includes(family.method)
        ) ||
        (family.method === "GET" && existsSync(`public${path}`));
  if (!served) {
    faults.push(
      `${named}: nothing in ${family.upstream === "agent" ? "agent/channels" : "app/ or public/"} serves a ${family.method} there`
    );
  }
  return faults;
}

describe("every link shape the code builds", () => {
  it("opens through the ingress, both Caddyfiles, the rewrites and a handler", async () => {
    const agent = await agentRoutes();
    const faults: string[] = [];
    let samples = 0;
    for (const family of linkFamilies) {
      const made = family.samples(fill);
      if (made.length === 0) faults.push(`${family.name}: no samples`);
      for (const sample of made) {
        samples += 1;
        faults.push(
          ...(sample === ""
            ? [`${family.name}: a builder gave nothing`]
            : faultsOf(family, sample, agent))
        );
      }
    }
    expect(faults).toEqual([]);
    // So the walk cannot quietly check nothing.
    expect(linkFamilies.length).toBeGreaterThanOrEqual(25);
    expect(samples).toBeGreaterThanOrEqual(60);
  });

  it("says why each shape kept off the development ingress is kept off", () => {
    expect(
      linkFamilies
        .filter(
          (family) =>
            family.edge === "none" && (family.noIngress ?? "").length === 0
        )
        .map((family) => family.name)
    ).toEqual([]);
  });

  it("still serves none of the shapes held unserved, and each names its open issue", async () => {
    const agent = await agentRoutes();
    const faults: string[] = [];
    for (const unserved of unservedLinks) {
      if (unserved.knownIssue.trim().length === 0) {
        faults.push(`${unserved.site}: names no open issue`);
      }
      const made = unserved.samples(fill);
      if (made.length === 0) faults.push(`${unserved.site}: no samples`);
      for (const sample of made) {
        const path = new URL(sample, "https://agent.example.test").pathname;
        // Served now: it belongs with the families above, checked in full.
        if (
          agent.some((route) => route.path.test(path)) ||
          web.some((route) => route.path.test(path))
        ) {
          faults.push(
            `${unserved.site}: ${path} is served now, so move it into linkFamilies`
          );
        }
      }
    }
    expect(faults).toEqual([]);
  });
});

/** Where a site is, and what it builds. */
const where = (site: LinkSite) =>
  `${site.file}:${String(site.line)} builds "${site.code}" (${site.kind})`;

describe("the registry of link builders", () => {
  const claimed = new Map<string, string>();
  for (const family of linkFamilies) {
    for (const key of family.sites) claimed.set(key, family.name);
  }
  for (const unserved of unservedLinks) claimed.set(unserved.site, "unserved");
  for (const key of Object.keys(notOurLinks)) claimed.set(key, "not ours");

  it("claims every place the code builds an address, found by what the code does", () => {
    // So the walk cannot quietly find nothing: three kinds it must see.
    expect(sites.map(siteKey)).toEqual(
      expect.arrayContaining([
        "agent/lib/web-link.ts origin ${}/grant/${}",
        "proxy.ts url /vault/expired",
        "agent/tools/memory_page.ts grant /memory",
      ])
    );
    const unclaimed = sites
      .filter((site) => !claimed.has(siteKey(site)))
      .map(
        (site) =>
          `${where(site)}, which no entry in tests/pages/link-registry.ts claims: add it to a shape with a sample, or to notOurLinks with why`
      );
    expect(unclaimed).toEqual([]);
  });

  it("finds a link built by +, by a join, through a parameter or relative to an origin (GDV4)", () => {
    const planted = linkSitesInTexts(
      new Map([
        [
          "agent/lib/zz-planted-build.ts",
          [
            'import { publicWebOrigin } from "@shared/environment/origin";',
            "export function a(path: string) {",
            '  return (publicWebOrigin() ?? "") + path;',
            "}",
            "export function b(token: string) {",
            '  return [publicWebOrigin(), "plant-c", token].join("/");',
            "}",
            "function build(base: string, token: string) {",
            "  return `${base}/plant-d/${token}`;",
            "}",
            "export function c(token: string) {",
            '  return build(publicWebOrigin() ?? "", token);',
            "}",
            "export function d(token: string, site = publicWebOrigin()) {",
            "  return new URL(`plant-e/${token}`, site);",
            "}",
          ].join("\n"),
        ],
      ])
    ).map(siteKey);
    expect(planted).toEqual([
      "agent/lib/zz-planted-build.ts origin ${}${}",
      "agent/lib/zz-planted-build.ts origin ${}/plant-c/${}",
      "agent/lib/zz-planted-build.ts origin ${}/plant-d/${}",
      "agent/lib/zz-planted-build.ts url plant-e/${}",
    ]);
    expect(planted.filter((key) => !claimed.has(key))).toEqual(planted);
  });

  it("claims no site the code no longer has", () => {
    const found = new Set(sites.map(siteKey));
    expect([...claimed.keys()].filter((key) => !found.has(key))).toEqual([]);
  });
});
