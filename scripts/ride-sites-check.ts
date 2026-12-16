/**
 * `pnpm exec tsx scripts/ride-sites-check.ts`: the read-only check of every ride provider's real
 * pages (round 2b, builder RD, decision RDE10). Two kinds of check, no model in either:
 * - link: each deep link is requested once without following redirects, and the provider's own
 *   answer must keep the ride (its redirect carries the drop-off, or its page is the provider's);
 * - recipe: each recipe's start page is opened once in real Chromium with our honest user agent,
 *   after robots.txt allows it, and its accessibility tree is read for the recipe's anchors.
 *
 * It never presses, types, signs in or shares anything, opens each page once, and treats a bot
 * check, a login wall, a 403 or a 429 as the site's answer: recorded, never worked around.
 *
 *   pnpm exec tsx scripts/ride-sites-check.ts [--only uber,13cabs] [--dump] [--out report.json]
 */
import { writeFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { agentToken } from "../core/ports/browser.ts";
import { rideSiteChecks } from "../core/rides/sites.ts";
import { robotsAllows } from "./lib/real-sites.ts";
import { processEnvironment } from "../shared/environment/process.ts";
import { findChromium } from "../tests/helpers/chromium.ts";

/** Each documented link, with what the provider's own answer must keep. */
const linkChecks: readonly {
  provider: string;
  link: string;
  keeps: readonly RegExp[];
}[] = [
  {
    provider: "uber",
    link: "https://m.uber.com/ul/?action=setPickup&pickup=my_location&dropoff%5Bformatted_address%5D=Sydney%20Opera%20House&dropoff%5Blatitude%5D=-33.8568&dropoff%5Blongitude%5D=151.2153",
    keeps: [/dropoff%5Blatitude%5D=-33\.8568/u],
  },
  {
    provider: "lyft",
    link: "https://ride.lyft.com/u?id=lyft&pickup%5Blatitude%5D=37.7763&pickup%5Blongitude%5D=-122.4242&destination%5Blatitude%5D=37.7648&destination%5Blongitude%5D=-122.463",
    keeps: [
      /destination=37\.7648%2C-122\.463/u,
      /origin=37\.7763%2C-122\.4242/u,
    ],
  },
  {
    provider: "ola",
    link: "https://olawebcdn.com/assets/ola-universal-link.html?lat=12.935&lng=77.614&drop_lat=12.979&drop_lng=77.59&landing_page=bk&bk_act=rn",
    // The page forwards the link's own query to the app and, failing that, to the booking page.
    keeps: [
      /"olacabs:\/\/app\/launch"\s*\+\s*params/u,
      /"https:\/\/book\.olacabs\.com"\s*\+\s*params/u,
    ],
  },
  {
    provider: "didi",
    link: "https://global-rides-passenger.onelink.me/xNlo/globalhomepage",
    keeps: [/id1362398401|didiglobal|didi/iu],
  },
  {
    provider: "rapido",
    link: "https://rapido.onelink.me/KKhL/4ce7fd6d",
    keeps: [/rapido/iu],
  },
  {
    provider: "namma-yatri",
    link: "https://nammayatri.in/",
    keeps: [/namma ?yatri/iu],
  },
  {
    provider: "13cabs",
    link: "https://book.13cabs.com.au/",
    keeps: [/13cabs/iu, /Request booking/u],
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
const wanted = (provider: string) =>
  only === undefined || only.includes(provider);

// CHROMIUM_PATH, the pinned Chrome for Testing build, or playwright-core's own (cold audit 155).
const chromiumPath = findChromium(processEnvironment());

const walled =
  /just a moment|verify you are (?:a )?human|are you a robot|access denied|attention required|checking your browser|pardon our interruption|request blocked|captcha|unusual traffic/iu;
const loginWords =
  /\b(?:log ?in|sign ?in|continue with (?:google|apple|phone)|enter your (?:phone|mobile) number)\b/iu;
const roleLine =
  /^\s*- (link|button|textbox|combobox|searchbox|heading|tab|radio)\s+"([^"]*)"/u;

interface Result {
  readonly provider: string;
  readonly kind: "link" | "recipe";
  readonly address: string;
  readonly outcome:
    | "kept"
    | "lost"
    | "anchors_found"
    | "anchors_missing"
    | "login_wall"
    | "walled"
    | "robots_disallow"
    | "failed";
  readonly status?: number | undefined;
  readonly note?: string | undefined;
  readonly found: readonly string[];
  readonly missing: readonly string[];
}

async function checkLink(
  check: (typeof linkChecks)[number],
  userAgent: string
): Promise<Result> {
  try {
    const response = await fetch(check.link, {
      redirect: "manual",
      headers: { "user-agent": userAgent },
      signal: AbortSignal.timeout(20_000),
    });
    const location = response.headers.get("location") ?? "";
    const body =
      response.status >= 300 && response.status < 400
        ? ""
        : (await response.text()).slice(0, 200_000);
    const seen = `${location}\n${body}`;
    return {
      provider: check.provider,
      kind: "link",
      address: check.link,
      outcome:
        response.status === 403 || response.status === 429
          ? "walled"
          : check.keeps.every((one) => one.test(seen))
            ? "kept"
            : "lost",
      status: response.status,
      note: location ? `to ${location.slice(0, 90)}` : undefined,
      found: [],
      missing: [],
    };
  } catch (cause) {
    return {
      provider: check.provider,
      kind: "link",
      address: check.link,
      outcome: "failed",
      note: cause instanceof Error ? cause.message.slice(0, 120) : "failed",
      found: [],
      missing: [],
    };
  }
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
  /* oxlint-disable eslint/no-await-in-loop -- One page at a time, each opened once. */
  for (const check of linkChecks.filter((one) => wanted(one.provider))) {
    results.push(await checkLink(check, userAgent));
  }
  for (const site of rideSiteChecks().filter((one) => wanted(one.provider))) {
    const address = new URL(site.start);
    const robots = await robotsFor(address, userAgent);
    if (!robotsAllows(robots, "AIAgentBrowser", address.pathname)) {
      results.push({
        provider: site.provider,
        kind: "recipe",
        address: site.start,
        outcome: "robots_disallow",
        found: [],
        missing: [],
      });
      continue;
    }
    const context = await browser.newContext({
      userAgent,
      locale: site.locale,
    });
    const page = await context.newPage();
    try {
      const response = await page.goto(site.start, {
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
      const text = `${title}\n${tree.slice(0, 6000)}`;
      const found: string[] = [];
      const missing: string[] = [];
      for (const anchor of site.anchors) {
        const hit = elements.find(
          (element) =>
            element.role === anchor.role && anchor.name.test(element.name)
        );
        if (hit) found.push(`${hit.role} "${hit.name}"`);
        else missing.push(`${anchor.role} ${String(anchor.name)}`);
      }
      if (dump) {
        process.stdout.write(
          `\n== ${site.provider} ${String(status)} ${title} ${page.url()}\n${elements
            .slice(0, 60)
            .map((element) => `  ${element.role} "${element.name}"`)
            .join("\n")}\n`
        );
      }
      const blocked =
        status === 403 ||
        status === 429 ||
        (walled.test(text) && elements.length < 15);
      const login =
        missing.length > 0 &&
        (loginWords.test(text) || /login|signin|auth/iu.test(page.url()));
      results.push({
        provider: site.provider,
        kind: "recipe",
        address: site.start,
        outcome: blocked
          ? "walled"
          : missing.length === 0
            ? "anchors_found"
            : login
              ? "login_wall"
              : "anchors_missing",
        status,
        note: `${title.slice(0, 60)} at ${new URL(page.url()).host}`,
        found,
        missing,
      });
    } catch (cause) {
      results.push({
        provider: site.provider,
        kind: "recipe",
        address: site.start,
        outcome: "failed",
        note: cause instanceof Error ? cause.message.slice(0, 120) : "failed",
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
      `${result.provider.padEnd(12)} ${result.kind.padEnd(7)} ${result.outcome.padEnd(16)} ${String(result.status ?? "-").padEnd(4)} ${result.note ?? ""} ${result.found.join("; ")}${result.missing.length ? ` missing: ${result.missing.join("; ")}` : ""}\n`
    );
  }
  if (out)
    writeFileSync(
      out,
      `${JSON.stringify({ at: new Date().toISOString(), results }, null, 2)}\n`
    );
}

await main();
