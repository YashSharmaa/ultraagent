/**
 * What our public status page says (decisions MS8 and KI1), in the product's voice: sentence case,
 * short, plain. `{{name}}` is the product's name. As with the sign-up page (`core/portal/copy.ts`),
 * the schema here carries the words as defaults and `copy.statusPage` in the control plane holds
 * them, so counsel or the founders change a line in config, never in the page.
 *
 * `componentNames` and `statusBoardWords` read what the plane holds and fill in what it does not
 * yet name, so a component added here has its public name even before config lists it.
 */
import { z } from "zod";
import type { StatusComponent } from "./model";

const copyText = z.string().min(1);

/** Each component's public name: a part of the product, never a vendor. */
export const statusComponentNamesSchema = z.strictObject({
  messaging: copyText.default("Replies"),
  telegram: copyText.default("Telegram"),
  imessage: copyText.default("iMessage"),
  reactions: copyText.default("Reactions"),
  models: copyText.default("Thinking and writing"),
  tasks: copyText.default("Tasks in the background"),
  browser: copyText.default("Browsing and bookings"),
  email: copyText.default("Email"),
  calendar: copyText.default("Calendar"),
  voice: copyText.default("Voice notes"),
  files: copyText.default("Photos and files"),
  payments: copyText.default("Payments"),
  signup: copyText.default("Sign-up"),
}) satisfies z.ZodType<Record<StatusComponent, string>>;

/** The page's own lines. Times are written in UTC, as `{{time}}`. */
export const statusBoardCopySchema = z.strictObject({
  title: copyText.default("{{name}} status"),
  states: z
    .strictObject({
      operational: copyText.default("Working normally"),
      unknown: copyText.default("Not checked recently"),
      degraded_performance: copyText.default("Slower than usual"),
      partial_outage: copyText.default("Partly down"),
      major_outage: copyText.default("Down"),
    })
    .prefault({}),
  overall: z
    .strictObject({
      operational: copyText.default("Everything is working normally."),
      unknown: copyText.default("We can't confirm the service right now."),
      degraded_performance: copyText.default(
        "Some things are slower than usual."
      ),
      partial_outage: copyText.default("Some things aren't working right now."),
      major_outage: copyText.default("Something is down right now."),
    })
    .prefault({}),
  incidentStatuses: z
    .strictObject({
      investigating: copyText.default("Investigating"),
      identified: copyText.default("Identified"),
      monitoring: copyText.default("Monitoring"),
      resolved: copyText.default("Resolved"),
    })
    .prefault({}),
  impacts: z
    .strictObject({
      degraded_performance: copyText.default("Slower than usual"),
      partial_outage: copyText.default("Partial outage"),
      major_outage: copyText.default("Major outage"),
    })
    .prefault({}),
  uptime: copyText.default("{{uptime}}% uptime"),
  noUptime: copyText.default("No checks yet"),
  barDay: copyText.default("{{day}}: {{uptime}}% of checks passed"),
  barNoData: copyText.default("{{day}}: no checks ran"),
  daysAgo: copyText.default("90 days ago"),
  /** On a phone, where the bars show the last 30 days. */
  daysAgoShort: copyText.default("30 days ago"),
  today: copyText.default("Today"),
  componentsHeading: copyText.default("Components"),
  noComponents: copyText.default("Nothing is being checked yet."),
  openHeading: copyText.default("Happening now"),
  pastHeading: copyText.default("Past 14 days"),
  noIncidents: copyText.default("No incidents in the past 14 days."),
  affects: copyText.default("Affects {{components}}"),
  updated: copyText.default("Checked {{time}} UTC"),
  unavailable: copyText.default(
    "We can't show our status right now. Please try again in a minute."
  ),
});
export type StatusBoardWords = z.infer<typeof statusBoardCopySchema>;

/** The public name of each component, from the plane where it names one. */
export function componentNames(statusPage: { readonly components: object }) {
  return statusComponentNamesSchema.parse(statusPage.components);
}

/** The page's lines, from the plane's `copy.statusPage.board` where it holds them. */
export function statusBoardWords(statusPage: { readonly board?: unknown }) {
  return statusBoardCopySchema.parse(statusPage.board ?? {});
}
