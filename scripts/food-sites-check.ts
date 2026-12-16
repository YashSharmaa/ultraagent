/**
 * `pnpm exec tsx scripts/food-sites-check.ts`: the read-only check of every food delivery site's
 * real pages (round 2b, builder FD, decision FDL6). For each provider it opens the public page its
 * recipe and its link start from, once, in real Chromium with our honest user agent, after
 * robots.txt allows it, reads the page's accessibility tree, and says whether the anchors are
 * there. It never presses, types, signs in, adds to a cart or shares anything; every ordering page
 * past the menu sits behind the person's own sign-in, which only they can pass, so the check
 * stops at the public pages, well before the step that places an order. A bot check, a 403 or a
 * 429 is the site's answer: recorded, never worked around. There is no model in it.
 *
 *   pnpm exec tsx scripts/food-sites-check.ts [--only doordash,zomato] [--dump] [--out report.json]
 */
import { writeFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { agentToken } from "../core/ports/browser.ts";
import { robotsAllows } from "./lib/real-sites.ts";
import { processEnvironment } from "../shared/environment/process.ts";
import { findChromium } from "../tests/helpers/chromium.ts";

interface Anchor {
  readonly role: string;
  readonly name: RegExp;
}

interface Target {
  readonly provider: string;
  readonly address: string;
  readonly anchors: readonly Anchor[];
}

/** The public page each provider's link opens, and what a person would find there. */
const targets: readonly Target[] = [
  {
    provider: "doordash",
    address: "https://www.doordash.com/search/store/biryani/",
    anchors: [{ role: "textbox|searchbox|combobox", name: /search|address/iu }],
  },
  {
    provider: "ubereats",
    address: "https://www.ubereats.com/search?q=biryani",
    anchors: [
      { role: "textbox|searchbox|combobox", name: /search|address|food/iu },
    ],
  },
  {
    provider: "grubhub",
    address: "https://www.grubhub.com/search?queryText=biryani",
    anchors: [{ role: "textbox|searchbox|combobox", name: /search|address/iu }],
  },
  {
    provider: "zomato",
    address: "https://www.zomato.com/bangalore/delivery/dish-biryani",
    anchors: [
      {
        role: "textbox|searchbox|combobox",
        name: /search|restaurant|cuisine|dish/iu,
      },
    ],
  },
  {
    provider: "swiggy",
    address: "https://www.swiggy.com/search?query=biryani",
    anchors: [
      {
        role: "textbox|searchbox|combobox|button|link",
        name: /search|location|restaurant|dish/iu,
      },
    ],
  },
  {
    provider: "magicpin",
    address: "https://magicpin.in/india/All/All/Restaurant/",
    anchors: [{ role: "link", name: /restaurant|order|delivery|\w+/iu }],
  },
  {
    provider: "menulog",
    address: "https://www.menulog.com.au/",
    anchors: [{ role: "heading|link|button", name: /closed|uber eats/iu }],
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

/** Words a bot-check or block page shows in place of the site. */
const walled =
  /just a moment|verify you are (?:a )?human|are you a robot|access denied|attention required|checking your browser|pardon our interruption|request blocked|captcha|unusual traffic|challenge/iu;

const roleLine =
  /^\s*- (link|button|textbox|combobox|searchbox|heading|tab)\s+"([^"]*)"/u;

interface Result {
  readonly provider: string;
  readonly address: string;
  readonly outcome:
    | "anchors_found"
    | "anchors_missing"
    | "walled"
    | "robots_disallow"
    | "failed";
  readonly status?: number | undefined;
  readonly finalAddress?: string | undefined;
  readonly title?: string | undefined;
  readonly found: readonly string[];
  readonly missing: readonly string[];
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
  for (const target of targets.filter(
    (one) => only === undefined || only.includes(one.provider)
  )) {
    const address = new URL(target.address);
    const robots = await robotsFor(address, userAgent);
    if (!robotsAllows(robots, "AIAgentBrowser", address.pathname)) {
      results.push({
        provider: target.provider,
        address: target.address,
        outcome: "robots_disallow",
        found: [],
        missing: [],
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
      const blocked =
        status === 403 ||
        status === 429 ||
        (walled.test(`${title}\n${tree.slice(0, 4000)}`) &&
          elements.length < 15);
      const found: string[] = [];
      const missing: string[] = [];
      for (const one of target.anchors) {
        const roles = new Set(one.role.split("|"));
        const hit = elements.find(
          (element) => roles.has(element.role) && one.name.test(element.name)
        );
        if (hit) found.push(`${hit.role} "${hit.name.slice(0, 60)}"`);
        else missing.push(`${one.role} ${String(one.name)}`);
      }
      if (dump) {
        process.stdout.write(
          `\n== ${target.provider} ${String(status)} ${title}\n${elements
            .slice(0, 30)
            .map(
              (element) => `  ${element.role} "${element.name.slice(0, 80)}"`
            )
            .join("\n")}\n`
        );
      }
      results.push({
        provider: target.provider,
        address: target.address,
        outcome: blocked
          ? "walled"
          : missing.length === 0
            ? "anchors_found"
            : "anchors_missing",
        status,
        finalAddress: page.url().split("?")[0],
        title: title.slice(0, 80),
        found,
        missing,
      });
    } catch (cause) {
      results.push({
        provider: target.provider,
        address: target.address,
        outcome: "failed",
        title: cause instanceof Error ? cause.message.slice(0, 120) : "failed",
        found: [],
        missing: [],
      });
    } finally {
      await context.close();
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  await browser.close();
  for (const result of results) {
    process.stdout.write(
      `${result.provider.padEnd(10)} ${result.outcome.padEnd(16)} ${String(result.status ?? "-").padEnd(4)} ${result.title ?? ""} | ${result.found.join("; ") || result.missing.join("; ")}\n`
    );
  }
  if (out)
    writeFileSync(
      out,
      `${JSON.stringify({ at: new Date().toISOString(), results }, null, 2)}\n`
    );
}

await main();
