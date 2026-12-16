/**
 * Reading a flight's status page on the day (decision TR5), as a monitor reads a page (MN4, MN5,
 * WT1): through the market's gated page reader first, fresh and never a cached copy, following a
 * redirect only within the same site; where the page draws its words with scripts, in our own browser
 * in their own workspace, pressing and typing nothing. The words are judged in code with no model
 * (`core/trips/status.ts`). One site is read at most 30 times an hour across everyone, and every page
 * at most 3,000, as a monitor's are, so a busy morning waits its turn rather than hammering a site.
 */
import type { Ctl } from "@core/ports/common";
import type { TripLeg } from "@core/trips/model";
import { readStatusPage } from "@core/trips/status";
import type { StatusRead } from "@core/trips/status";
import { db } from "@db";
import { takeRequestSlot } from "@db/services/request-windows";
import { readSlotPage, readWatchedPage } from "../monitors/read";
import { logFailure } from "../messaging/trace";
import type { Stack } from "./context";
import { siteOf, workspaceOf } from "./context";

const hourMs = 60 * 60_000;

export type LegRead =
  | {
      readonly outcome: "read";
      readonly read: Extract<StatusRead, { outcome: "read" }>;
      readonly site: string;
    }
  /** The page said nothing of the flight, or could not be read: a failed read. */
  | { readonly outcome: "unreadable" }
  /** The site is at its limit this hour: not a failure, just later. */
  | { readonly outcome: "waiting" };

export async function readLegStatus(input: {
  readonly stack: Stack;
  readonly leg: TripLeg;
  readonly userId: string;
  readonly ctl: Ctl;
  readonly now: number;
  /** Our browser may read it where the plain reader cannot. */
  readonly browser: boolean;
}): Promise<LegRead> {
  const url = input.leg.statusPage;
  const site = url === undefined ? undefined : siteOf(url);
  if (url === undefined || site === undefined) return { outcome: "unreadable" };
  const allowed = await takeRequestSlot(db, {
    door: "trip-status",
    source: site,
    windowMs: hourMs,
    perSource: 30,
    perEveryone: 3000,
    now: input.now,
  });
  if (!allowed) return { outcome: "waiting" };
  const plain = await readWatchedPage(input.stack, url, input.ctl)
    .then((page) => readStatusPage({ text: page.text, leg: input.leg }))
    .catch((cause: unknown) => {
      logFailure("trip status read", cause);
      return undefined;
    });
  if (plain?.outcome === "read") return { outcome: "read", read: plain, site };
  if (!input.browser) return { outcome: "unreadable" };
  const drawn = await readSlotPage({
    stack: input.stack,
    url,
    workspaceId: workspaceOf(input.userId),
    ctl: input.ctl,
  }).catch((cause: unknown) => {
    logFailure("trip status browser", cause);
    return undefined;
  });
  if (!drawn?.complete) return { outcome: "unreadable" };
  const read = readStatusPage({ text: drawn.text, leg: input.leg });
  return read.outcome === "read"
    ? { outcome: "read", read, site }
    : { outcome: "unreadable" };
}
