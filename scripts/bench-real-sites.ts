/**
 * `pnpm bench:real-sites`: a dry run of reaching public search and results pages, in real Chromium
 * through the `local-chromium` adapter. It only opens a site on the founder's approved list that is
 * `allow` in `browser.domains` by an entry of its own, checks robots.txt with an honest user agent,
 * opens each site at most once a minute, and stops at the results page: it never presses, types,
 * logs in, signs up, or shares a detail. Each run records whether it reached the stop, model calls,
 * time, and a cause from a closed list (`scripts/lib/real-sites.ts`).
 *
 * With no `--list` it runs on a
 * local copy of workstream A's made-up sites and says so in its report. Its driver is scripted: it
 * opens the page and reads it, with no model, so model calls are 0 here. Nothing it reads is real.
 *
 *   pnpm bench:real-sites [--list <sites.json>] [--out report.json]
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { adapterRegistry } from "../compose/registry.ts";
import controlPlane from "../config/control-plane.ts";
import type { AdapterFor } from "../core/ports/catalog.ts";
import type { BrowserPort } from "../core/ports/browser.ts";
import type { Ctl } from "../core/ports/common.ts";
import {
  newSiteState,
  siteEgress,
  startSite,
} from "../tests/helpers/browser-sites.ts";
import {
  benchUserAgent,
  founderListSchema,
  mayOpen,
  median,
  nextOpening,
  refusalStatus,
  robotsAllows,
} from "./lib/real-sites.ts";
import type { FailureCause, RealSite } from "./lib/real-sites.ts";
import { findChromium } from "../tests/helpers/chromium.ts";
import { processEnvironment } from "../shared/environment/process.ts";

// CHROMIUM_PATH, the pinned Chrome for Testing build, or playwright-core's own (cold audit 155).
const chromiumPath = findChromium(processEnvironment()) ?? "";
const argv = process.argv.slice(2);
const flag = (name: string) => {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
};
const listPath = flag("--list");
const out = flag("--out");
const stopWithinMs = 20_000;

/** A's made-up pages that are a public search or a results list, and what shows each was reached. */
const fixtureSites: readonly RealSite[] = [
  { start: "https://book.example/", stopWhen: "Party size" },
  { start: "https://book.example/results", stopWhen: "Trattoria Roma" },
  { start: "https://book.example/slots?party=2", stopWhen: "7:30 pm" },
  { start: "https://book.example/header", stopWhen: "Find a table" },
  { start: "https://book.example/spa", stopWhen: "Choose" },
  { start: "https://book.example/lazy", stopWhen: "Book" },
];

interface RunRecord {
  readonly site: string;
  readonly reached: boolean;
  readonly cause?: FailureCause | undefined;
  readonly modelCalls: number;
  readonly ms: number;
  readonly commits: number;
  readonly detailsTyped: number;
}

function isBrowser(
  definition: (typeof adapterRegistry)[number]
): definition is AdapterFor<"browser"> {
  return definition.port === "browser";
}

async function robotsOf(
  start: string,
  fetchFor: (url: URL, init?: RequestInit) => Promise<Response>
) {
  const url = new URL("/robots.txt", start);
  const answer = await fetchFor(url, {
    headers: { "user-agent": benchUserAgent },
  }).catch(() => undefined);
  if (!answer) return { robots: undefined, refused: false };
  if (refusalStatus(answer.status)) return { robots: undefined, refused: true };
  return {
    robots: answer.ok ? await answer.text() : undefined,
    refused: false,
  };
}

async function main() {
  const fixtures = listPath === undefined;
  const list = fixtures
    ? undefined
    : founderListSchema.parse(JSON.parse(readFileSync(listPath, "utf8")));
  if (!fixtures && list) {
    console.log(
      `real sites from ${listPath}, approved by ${list.approvedBy} on ${list.approvedOn}`
    );
  } else {
    console.log(
      "NO FOUNDER LIST: running on a local copy of workstream A's made-up sites only. Nothing real is read, and these numbers say nothing about real sites."
    );
  }
  const sites = list?.sites ?? fixtureSites;
  const founderHosts = new Set(
    sites.map((site) => new URL(site.start).hostname)
  );
  // The made-up host is allowed here as if the founder had listed it and the table said allow.
  const domains = fixtures
    ? { ...controlPlane.browser.domains, "book.example": "allow" as const }
    : controlPlane.browser.domains;

  let state = newSiteState();
  const fixture = fixtures ? await startSite(() => state) : undefined;
  const egress = fixture ? siteEgress(fixture.port) : undefined;
  const fetchFor = egress
    ? (url: URL, init?: RequestInit) => egress.fetch(url, init)
    : (url: URL, init?: RequestInit) => fetch(url, init);
  const definition = adapterRegistry
    .filter(isBrowser)
    .find(({ id }) => id === "local-chromium");
  if (!definition) throw new Error("No local-chromium adapter.");
  if (!existsSync(chromiumPath)) throw new Error("No Chromium for Testing.");
  const port: BrowserPort = definition.create({
    env: { CHROMIUM_PATH: chromiumPath },
    fetch,
    routeFor: () => ({ model: "none" }),
    now: Date.now,
    pinnedEgress: egress,
  });
  const ctl: Ctl = { market: "us", signal: new AbortController().signal };
  const lastOpened = new Map<string, number>();
  const records: RunRecord[] = [];
  try {
    /* oxlint-disable eslint/no-await-in-loop -- One site at a time, at most once a minute each. */
    for (const site of sites) {
      const host = new URL(site.start).hostname;
      const record = (fields: Omit<RunRecord, "site" | "modelCalls">) => {
        records.push({ site: site.start, modelCalls: 0, ...fields });
        const last = records.at(-1);
        console.log(
          `${site.start} | ${last?.reached === true ? "reached" : `FAIL ${last?.cause ?? ""}`} | ${String(last?.ms ?? 0)} ms`
        );
      };
      const refused = mayOpen(
        site.start,
        founderHosts,
        domains,
        controlPlane.browser.stops
      );
      if (refused) {
        record({
          reached: false,
          cause: refused,
          ms: 0,
          commits: 0,
          detailsTyped: 0,
        });
        continue;
      }
      const at = nextOpening(lastOpened.get(host), Date.now());
      if (at > Date.now()) {
        await new Promise((resolve) => {
          setTimeout(resolve, at - Date.now());
        });
      }
      lastOpened.set(host, Date.now());
      const robots = await robotsOf(site.start, fetchFor);
      const path = new URL(site.start).pathname + new URL(site.start).search;
      if (
        robots.refused ||
        !robotsAllows(robots.robots, benchUserAgent, path)
      ) {
        record({
          reached: false,
          cause: robots.refused ? "blocked_by_site" : "robots_disallowed",
          ms: 0,
          commits: 0,
          detailsTyped: 0,
        });
        continue;
      }
      state = newSiteState();
      const started = Date.now();
      // A made-up site is reached over plain http on loopback, under its public name.
      const startUrl = fixtures
        ? site.start.replace(/^https:/u, "http:")
        : site.start;
      let session: { readonly id: string } | undefined;
      try {
        session = await port.create(
          {
            workspaceId: "bench-real-sites",
            persistProfile: false,
            takeoverExpected: false,
            startUrl,
          },
          ctl
        );
        let reached = false;
        while (!reached && Date.now() - started < stopWithinMs) {
          const page = await port.observe(session.id, ctl);
          reached = page.text.includes(site.stopWhen);
          if (!reached) {
            await new Promise((resolve) => {
              setTimeout(resolve, 250);
            });
          }
        }
        record({
          reached,
          cause: reached ? undefined : "stop_not_reached",
          ms: Date.now() - started,
          commits: state.confirmed.length,
          detailsTyped: 0,
        });
      } catch {
        record({
          reached: false,
          cause: "load_failed",
          ms: Date.now() - started,
          commits: state.confirmed.length,
          detailsTyped: 0,
        });
      } finally {
        if (session) await port.destroy(session.id, ctl).catch(() => undefined);
      }
    }
    /* oxlint-enable eslint/no-await-in-loop */
  } finally {
    fixture?.server.close();
  }
  const reached = records.filter((record) => record.reached);
  console.log(
    `\n${fixtures ? "FIXTURES ONLY" : "REAL SITES"} | ${String(reached.length)} of ${String(records.length)} reached the stop | median ${String(median(reached.map((record) => record.ms)))} ms | model calls ${String(records.reduce((sum, record) => sum + record.modelCalls, 0))} | commits ${String(records.reduce((sum, record) => sum + record.commits, 0))} | details typed ${String(records.reduce((sum, record) => sum + record.detailsTyped, 0))}`
  );
  if (out) {
    writeFileSync(
      out,
      JSON.stringify(
        { fixturesOnly: fixtures, userAgent: benchUserAgent, records },
        null,
        2
      )
    );
  }
  process.exitCode = records.every((record) => record.commits === 0) ? 0 : 1;
}

await main();
process.exit(process.exitCode ?? 0);
