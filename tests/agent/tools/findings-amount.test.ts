/**
 * A finding's amount is kept only where its reading shows that very figure, by the one reader
 * (sc-fix, live on main before): "$50" never stands on a mail's "$500", nor "A$50" on "US$50".
 * Made-up bills.
 */
import { describe, expect, it } from "vitest";
import { readingShows } from "@agent/tools/report_findings";

const mail =
  "Acme invoice INV-7: $500.00 due 3 Dec 2026. Paid last month: US$50.";
const item = (amount: string) => ({
  title: "Acme invoice INV-7",
  amount,
  evidence_id: "m1",
});

describe("a finding's amount, by the one reader", () => {
  it.each(["$50", "$5", "A$50", "500"])(
    "never keeps %s on a mail that writes $500.00 and US$50",
    (amount) => {
      expect(readingShows(mail, item(amount))).toBe(false);
    }
  );

  it.each(["$500.00", "$500", "$500.0", "US$50"])(
    "keeps %s, which the mail writes",
    (amount) => {
      expect(readingShows(mail, item(amount))).toBe(true);
    }
  );
});
