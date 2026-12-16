/**
 * "Payments you allowed" (PY-7; decision WTP8): what the person let us pay without asking, and what
 * went under it, for the weekly money card and the memory page. Each active mandate's summary,
 * what it has spent this period against its budget, and its last receipts. Built from the desk's
 * own book, never from a model. Pure.
 */
import { amountText, mandateSummary, payWords } from "./copy";
import { windowStart } from "./evaluate";
import { liveStatus } from "./mandate";
import type { LedgerEntry, Mandate } from "./types";

/** States that hold money or may: they count against a budget until they fail. */
const counts: ReadonlySet<LedgerEntry["state"]> = new Set([
  "claimed",
  "succeeded",
  "pending",
  "scheduled",
  "requires_action",
]);

const money = (amountMinor: number, currency: string) =>
  amountText({ amountMinor, currency });

export interface AllowedBlock {
  readonly heading: string;
  readonly lines: readonly string[];
}

/** The block, or undefined when nothing is allowed (an empty card stays empty). */
export function allowedPayments(input: {
  readonly mandates: readonly Mandate[];
  readonly entriesOf: (mandateId: string) => readonly LedgerEntry[];
  readonly now: number;
  /** How many of each one's last payments to name. */
  readonly receipts?: number | undefined;
}): AllowedBlock | undefined {
  const active = input.mandates.filter(
    (mandate) => liveStatus(mandate, input.now) === "active"
  );
  if (active.length === 0) return undefined;
  const lines: string[] = [];
  for (const mandate of active) {
    const since = windowStart(mandate, input.now);
    const under = input
      .entriesOf(mandate.id)
      .filter(
        (entry) => entry.refundOf === undefined && counts.has(entry.state)
      );
    const spent = under
      .filter((entry) => Date.parse(entry.createdAt) >= since)
      .reduce((total, entry) => total + entry.amount.amountMinor, 0);
    // What it allows and until when; how to stop it is said where it was set up.
    const [allows = "", until = ""] = mandateSummary(mandate).split("\n");
    lines.push(
      `• ${allows}`,
      `  ${until}`,
      `  ${money(spent, mandate.currency)} of ${money(mandate.budgetMinor, mandate.currency)} used so far.`
    );
    for (const entry of under
      .filter((each) => each.state === "succeeded")
      .toSorted((x, y) => y.createdAt.localeCompare(x.createdAt))
      .slice(0, input.receipts ?? 2)) {
      lines.push(
        `  ${entry.createdAt.slice(0, 10)}: ${money(entry.amount.amountMinor, entry.amount.currency)} to ${entry.payee.name}${entry.receiptUrl ? ` (${entry.receiptUrl})` : ""}`
      );
    }
  }
  return { heading: payWords.allowedHeading, lines };
}
