/**
 * An automation's read step, through the market's gated ports and the same readers a watch uses
 * (decision AT3; `agent/lib/monitors/read.ts`): a fare on Google Flights' own results page, a
 * product page's price (its markup, else our browser), a page's words, a booking page's open times,
 * and today's weather through the search we already have. Every read of a site is taken from the
 * same hourly budget as every watch's (MN4), so a [Run now] tapped in a loop is never a crawl.
 * Nothing here judges: what was read goes to `judgeRun`, in code.
 */
import type { productionComposition } from "@compose/production";
import type { AutomationReading, FareLook } from "@core/automations/condition";
import type { AutomationRead } from "@core/automations/model";
import { fareDatesOf } from "@core/automations/timing";
import { monitorLimits } from "@core/monitors/model";
import type { MonitorTarget } from "@core/monitors/model";
import type { Ctl } from "@core/ports/common";
import { db } from "@db";
import { takeRequestSlot } from "@db/services/request-windows";
import { accessScopeForUser } from "@shared/identity/access-scope";
import {
  priceSeenInBrowser,
  priceSeenOf,
  readFareDate,
  readSlotPage,
  readWatchedPage,
} from "../monitors/read";
import { logFailure } from "../messaging/trace";

type GatedStack = ReturnType<typeof productionComposition.stackFor>;

const hourMs = 60 * 60_000;
const readLimitMs = 15_000;
const browserLimitMs = 40_000;

/** One read of a site, from its hourly budget across everyone, or nothing when it has none left. */
function siteTurn(host: string, now: number) {
  return takeRequestSlot(db, {
    door: "monitor-site",
    source: host,
    windowMs: hourMs,
    perSource: monitorLimits.perSitePerHour,
    perEveryone: monitorLimits.pageReadsPerHour,
    now,
  });
}

function hostOf(url: string) {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./u, "");
  } catch {
    return undefined;
  }
}

/** The fare watch's own target, for one date, so the fare is read exactly as a watch reads it. */
function fareTargetOf(
  read: Extract<AutomationRead, { kind: "fare" }>,
  date: string,
  returnOn: string | undefined
): Extract<MonitorTarget, { kind: "fare" }> {
  return {
    kind: "fare",
    from: read.from,
    to: read.to,
    dates: [date],
    returnOn,
    adults: read.adults,
    cabin: read.cabin,
    maxStops: read.maxStops,
    currency: read.currency,
  };
}

export type ReadOutcome =
  | { readonly outcome: "read"; readonly reading: AutomationReading }
  /** The site's hourly budget is spent: it runs again when the next hour opens. */
  | { readonly outcome: "site_busy" }
  | { readonly outcome: "failed" };

/** Read once, as the read step says. A read that throws is a failed read, never a finding. */
export async function readStep(input: {
  readonly read: AutomationRead;
  readonly stack: GatedStack;
  readonly userId: string;
  readonly market: string;
  readonly subject: string;
  readonly zone: string;
  readonly now: number;
}): Promise<ReadOutcome> {
  const { read, stack, now } = input;
  const ctl = (limit = readLimitMs): Ctl => ({
    market: input.market,
    signal: AbortSignal.timeout(limit),
    correlationHash: input.subject,
  });
  const workspaceId = accessScopeForUser(
    `better-auth:${input.userId}`
  ).workspaceId;
  try {
    switch (read.kind) {
      case "none":
        return { outcome: "read", reading: { kind: "none" } };
      case "fare": {
        const dates = fareDatesOf({ dates: read.dates, zone: input.zone, now });
        const looks: FareLook[] = [];
        for (const { date, returnOn } of dates) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- One page at a time, each on the site's budget.
          if (!(await siteTurn("google.com", now))) break;
          // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
          const looked = await readFareDate({
            stack,
            target: fareTargetOf(read, date, returnOn),
            date,
            workspaceId,
            ctl: ctl(browserLimitMs),
          }).catch((cause: unknown) => {
            logFailure("automation fare", cause);
            return {
              read: { outcome: "unreadable", reason: "not_results" } as const,
              link: undefined,
            };
          });
          looks.push({ date, returnOn, read: looked.read, link: looked.link });
        }
        if (dates.length > 0 && looks.length === 0)
          return { outcome: "site_busy" };
        return {
          outcome: "read",
          reading: { kind: "fare", currency: read.currency, looks },
        };
      }
      case "price": {
        const host = hostOf(read.url) ?? "unknown";
        if (!(await siteTurn(host, now))) return { outcome: "site_busy" };
        const page = await readWatchedPage(stack, read.url, ctl());
        const seen = priceSeenOf(page);
        if (seen.complete && seen.amount !== undefined) {
          return { outcome: "read", reading: { kind: "price", seen } };
        }
        // A page drawn by scripts: our browser reads it as a person's would (WT1).
        if (!(await siteTurn(host, now))) return { outcome: "site_busy" };
        const drawn = await priceSeenInBrowser({
          stack,
          url: read.url,
          workspaceId,
          currency: read.currency ?? seen.currency ?? "USD",
          ctl: ctl(browserLimitMs),
        });
        return { outcome: "read", reading: { kind: "price", seen: drawn } };
      }
      case "page": {
        const host = hostOf(read.url) ?? "unknown";
        if (!(await siteTurn(host, now))) return { outcome: "site_busy" };
        const page = await readWatchedPage(stack, read.url, ctl());
        return {
          outcome: "read",
          reading: {
            kind: "page",
            page: {
              complete: page.complete,
              text: page.text,
              title: page.title,
            },
          },
        };
      }
      case "slot": {
        const host = hostOf(read.url) ?? "unknown";
        if (!(await siteTurn(host, now))) return { outcome: "site_busy" };
        const page = await readSlotPage({
          stack,
          url: read.url,
          workspaceId,
          ctl: ctl(browserLimitMs),
        });
        return { outcome: "read", reading: { kind: "slot", page } };
      }
      case "code":
        // A recipe is run by its automation's own run, in its window (HX83), never as a plain read.
        return { outcome: "failed" };
      default: {
        const text = await weatherTextOf({
          stack,
          city: read.city,
          ctl: ctl(),
        });
        return { outcome: "read", reading: { kind: "weather", text } };
      }
    }
  } catch (cause) {
    logFailure("automation read", cause);
    return { outcome: "failed" };
  }
}

/**
 * Today's weather in a city, as the search we already have answers it: a live feed's line where
 * the vendor gives one, else the first results' snippets. Read in code by `readWeather`, which takes
 * only figures and a few fixed words from it. Undefined where nothing came back.
 */
export async function weatherTextOf(input: {
  readonly stack: GatedStack;
  readonly city: string;
  readonly ctl: Ctl;
}) {
  const found = await input.stack.search.search(
    {
      text: `weather in ${input.city} today high low chance of rain`,
      maxResults: 3,
      freshness: "day",
    },
    input.ctl
  );
  if (found.answer !== undefined && found.answer.trim() !== "")
    return found.answer;
  const snippets = found.hits
    .slice(0, 3)
    .map((hit) => `${hit.title}. ${hit.snippet}`)
    .join("\n");
  return snippets.trim() === "" ? undefined : snippets;
}
