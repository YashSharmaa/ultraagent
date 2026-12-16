/**
 * `pnpm exec tsx scripts/ticket-sites-check.ts`: the read-only check of every ticket seller's real
 * site (round 2b, builder TX, decision TKX8). For each seller it opens one public page in real
 * Chromium with our honest user agent, after robots.txt allows it, reads the page's accessibility
 * tree, and says whether the anchors its recipe or its link starts from are there. It never presses,
 * types, signs in or shares anything, opens each site once, and treats a bot check, a 403 or a 429
 * as the site's answer: recorded, never worked around. There is no model in it.
 *
 *   pnpm exec tsx scripts/ticket-sites-check.ts [--only fandango,hoyts] [--dump] [--out report.json]
 */
import { writeFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { agentToken } from "../core/ports/browser.ts";
import { ticketSiteProfiles } from "../core/tickets/sites/profiles.ts";
import type { Anchor } from "../core/tickets/sites/profile.ts";
import { robotsAllows } from "./lib/real-sites.ts";
import { processEnvironment } from "../shared/environment/process.ts";
import { findChromium } from "../tests/helpers/chromium.ts";

interface Target {
  readonly seller: string;
  readonly address: string;
  readonly anchors: readonly Anchor[];
  /** What the check is for: a recipe's start, or the page a link opens. */
  readonly kind: "recipe" | "link";
}

/** The sellers handed over by link: the page their link opens, read the same way. */
const linkTargets: readonly Target[] = [
  {
    seller: "bookmyshow",
    address: "https://in.bookmyshow.com/explore/home/mumbai",
    anchors: [
      { role: "button", name: /^search for movies/iu },
      { role: "link", name: /^movies$/iu },
    ],
    kind: "link",
  },
  {
    seller: "ticketmaster",
    address: "https://www.ticketmaster.com/search?q=comedy",
    anchors: [
      { role: "textbox", name: /^search$/iu },
      { role: "link", name: /^find tickets /iu },
    ],
    kind: "link",
  },
  {
    seller: "ticketmaster-au",
    address: "https://www.ticketmaster.com.au/search?q=comedy",
    anchors: [
      { role: "textbox", name: /^search$/iu },
      { role: "link", name: /^find tickets /iu },
    ],
    kind: "link",
  },
  {
    seller: "seatgeek",
    address: "https://seatgeek.com/search?search=comedy",
    anchors: [{ role: "link", name: /comedy|tickets/iu }],
    kind: "link",
  },
  {
    seller: "stubhub",
    address: "https://www.stubhub.com/search?q=comedy",
    anchors: [
      { role: "textbox", name: /^search events/iu },
      { role: "link", name: /^my tickets$/iu },
    ],
    kind: "link",
  },
  {
    seller: "axs",
    address: "https://www.axs.com/search?q=comedy",
    anchors: [{ role: "link", name: /comedy|tickets|events/iu }],
    kind: "link",
  },
];

const argv = process.argv.slice(2);
const flag = (name: string) => {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
};
const only = flag("--only")?.split(",");
const dump = argv.includes("--dump");
const out = flag("--out");

// CHROMIUM_PATH, the pinned Chrome for Testing build, or playwright-core's own (cold audit 155).
const chromiumPath = findChromium(processEnvironment());

const targets: readonly Target[] = [
  ...ticketSiteProfiles().map((profile) => ({
    seller: profile.seller,
    address: `https://${profile.publicPage.address}`,
    anchors: profile.publicPage.anchors,
    kind: "recipe" as const,
  })),
  ...linkTargets,
].filter((target) => only === undefined || only.includes(target.seller));

/** Words a bot-check or block page shows in place of the site. */
const walled =
  /just a moment|verify you are (?:a )?human|are you a robot|access denied|attention required|checking your browser|pardon our interruption|request blocked|captcha|unusual traffic/iu;

const roleLine =
  /^\s*- (link|button|textbox|combobox|searchbox|heading|tab)\s+"([^"]*)"/u;

interface Result {
  readonly seller: string;
  readonly kind: Target["kind"];
  readonly address: string;
  readonly outcome:
    | "anchors_found"
    | "anchors_missing"
    | "walled"
    | "robots_disallow"
    | "failed";
  readonly status?: number | undefined;
  readonly title?: string | undefined;
  readonly found: readonly string[];
  readonly missing: readonly string[];
  readonly ms: number;
}

async function robotsFor(address: URL, userAgent: string) {
  try {
    const response = await fetch(new URL("/robots.txt", address), {
      headers: { "user-agent": userAgent },
      signal: AbortSignal.timeout(10_000),
    });
    return response.ok ? await response.text() : undefined;
  } catch {
    return undefined;
  }
}

async function main() {
  if (!chromiumPath)
    throw new Error("No Chromium for Testing in the Playwright cache.");
  const browser = await chromium.launch({
    executablePath: chromiumPath,
    headless: true,
  });
  const own = await browser.newPage().then(async (page) => {
    const agent = await page.evaluate(() => navigator.userAgent);
    await page.close();
    return agent;
  });
  const userAgent = `${own.replace(/HeadlessChrome\//u, "Chrome/")} ${agentToken}`;
  const results: Result[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- One site at a time, each opened once. */
  for (const target of targets) {
    const started = Date.now();
    const address = new URL(target.address);
    const robots = await robotsFor(address, userAgent);
    if (!robotsAllows(robots, "AIAgentBrowser", address.pathname)) {
      results.push({
        seller: target.seller,
        kind: target.kind,
        address: target.address,
        outcome: "robots_disallow",
        found: [],
        missing: target.anchors.map((one) => `${one.role} ${String(one.name)}`),
        ms: Date.now() - started,
      });
      continue;
    }
    const context = await browser.newContext({ userAgent, locale: "en-US" });
    const page = await context.newPage();
    try {
      const response = await page.goto(target.address, {
        waitUntil: "domcontentloaded",
        timeout: 30_000,
      });
      await page
        .waitForLoadState("networkidle", { timeout: 8000 })
        .catch(() => undefined);
      const status = response?.status();
      const title = await page.title();
      const tree = await page.locator("body").ariaSnapshot({ timeout: 10_000 });
      const elements = tree
        .split("\n")
        .map((line) => roleLine.exec(line))
        .filter((match) => match !== null)
        .map((match) => ({ role: match[1] ?? "", name: match[2] ?? "" }));
      const text = `${title}\n${tree.slice(0, 4000)}`;
      const blocked =
        status === 403 ||
        status === 429 ||
        (walled.test(text) && elements.length < 15);
      const found: string[] = [];
      const missing: string[] = [];
      for (const one of target.anchors) {
        const hit = elements.find(
          (element) => element.role === one.role && one.name.test(element.name)
        );
        if (hit) found.push(`${hit.role} "${hit.name}"`);
        else missing.push(`${one.role} ${String(one.name)}`);
      }
      if (dump) {
        process.stdout.write(
          `\n== ${target.seller} ${String(status)} ${title}\n${elements
            .slice(0, 40)
            .map((element) => `  ${element.role} "${element.name}"`)
            .join("\n")}\n`
        );
      }
      results.push({
        seller: target.seller,
        kind: target.kind,
        address: target.address,
        outcome: blocked
          ? "walled"
          : missing.length === 0
            ? "anchors_found"
            : "anchors_missing",
        status,
        title: title.slice(0, 80),
        found,
        missing,
        ms: Date.now() - started,
      });
    } catch (cause) {
      results.push({
        seller: target.seller,
        kind: target.kind,
        address: target.address,
        outcome: "failed",
        title: cause instanceof Error ? cause.message.slice(0, 120) : "failed",
        found: [],
        missing: [],
        ms: Date.now() - started,
      });
    } finally {
      await context.close();
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  await browser.close();
  for (const result of results) {
    process.stdout.write(
      `${result.seller.padEnd(16)} ${result.kind.padEnd(7)} ${result.outcome.padEnd(16)} ${String(result.status ?? "-").padEnd(4)} ${result.found.join("; ") || result.missing.join("; ")}\n`
    );
  }
  if (out)
    writeFileSync(
      out,
      `${JSON.stringify({ at: new Date().toISOString(), results }, null, 2)}\n`
    );
}

await main();
