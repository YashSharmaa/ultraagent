/**
 * The real-site check for every appointment provider, read-only and with no model (decision
 * APT10): one GET of each provider's deep link and one of its terms page, a pause between each,
 * and nothing pressed, typed or signed into. It records each page's status, whether a bot check
 * or a block answered instead, which of its recipe's labels the page's own HTML holds, and whether
 * its terms speak of automated access. A bot check or a block is recorded and never worked
 * around: that site is handed to the person, as the browser agent already does.
 *
 *   pnpm exec tsx scripts/appointments-anchors.ts --out <folder>
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import { appointmentProviders } from "../core/appointments/providers.ts";
import { appointmentSite } from "../core/appointments/sites.ts";
import { appointmentPages } from "../compose/appointments.ts";
import type { AppointmentQuery } from "../core/ports/booking/appointments.ts";

const { values } = parseArgs({ options: { out: { type: "string" } } });
const out = values.out ?? ".markets-state/AP";

const sample = (country: string): AppointmentQuery => ({
  category: "beauty",
  service: country === "IN" ? "dentist" : "haircut",
  near: country === "IN" ? "Bangalore" : country === "AU" ? "Sydney" : "Austin",
  window: { from: "2026-12-03T09:00", to: "2026-12-03T18:00" },
  forWhom: { relation: "self", count: 1 },
  maxResults: 3,
});

const wall =
  /captcha|cf-chl|challenge-platform|px-captcha|access denied|are you a robot|verify you are human|request blocked|unusual traffic/iu;

async function read(url: string) {
  try {
    const response = await fetch(url, {
      redirect: "follow",
      headers: {
        "user-agent": "Mozilla/5.0 (read-only anchor check; one request)",
        accept: "text/html",
      },
      signal: AbortSignal.timeout(15_000),
    });
    const html = (await response.text()).slice(0, 2_000_000);
    return { status: response.status, finalUrl: response.url, html };
  } catch (error) {
    return {
      status: 0,
      finalUrl: url,
      html: "",
      error: String(error).slice(0, 120),
    };
  }
}

const labelsOf = (siteId: string | undefined) => {
  const profile = siteId ? appointmentSite(siteId) : undefined;
  if (!profile) return [];
  const names = new Set<string>();
  for (const flow of Object.values(profile.flows)) {
    for (const step of flow.steps) {
      if ("at" in step && step.at.name) names.add(step.at.name);
    }
  }
  return [...names];
};

const results = [];
/* oxlint-disable eslint/no-await-in-loop -- One request at a time, with a pause, by design. */
const pages = appointmentPages();
for (const provider of appointmentProviders) {
  const vendor = pages.find((one) => one.id === provider.link);
  const link = vendor?.link(sample(provider.countries[0] ?? "US")) ?? "";
  const page = await read(link);
  await sleep(1500);
  const terms = await read(vendor?.terms ?? "");
  await sleep(1500);
  const labels = labelsOf(provider.site);
  const text = page.html.toLowerCase();
  const found = labels.filter((label) => text.includes(label.toLowerCase()));
  results.push({
    provider: provider.id,
    link,
    status: page.status,
    finalUrl: page.finalUrl,
    walled:
      page.status === 403 ||
      page.status === 429 ||
      wall.test(page.html.slice(0, 200_000)),
    anchors: { checked: labels.length, found },
    terms: {
      url: vendor?.terms,
      status: terms.status,
      speaksOfAutomation: /automat|robot|scrap|spider|crawl|bot\b/iu.test(
        terms.html
      ),
    },
  });
  console.log(
    `${provider.id}: link ${String(page.status)}${results.at(-1)?.walled ? " (walled)" : ""}, anchors ${String(found.length)}/${String(labels.length)}, terms ${String(terms.status)}`
  );
}
mkdirSync(out, { recursive: true });
writeFileSync(
  join(out, "anchors-2026-11-14.json"),
  `${JSON.stringify(results, null, 2)}\n`
);
