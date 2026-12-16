/**
 * The weekly money card (MY-01, MY-02; decisions MO1, MO7): it adds up exactly, section by section
 * and currency by currency; it flags a price rise with what it costs a month; a payee is due on its
 * day and a [Pay] goes only where a UPI ID in rupees is known and the money last mile is on; and an
 * invoice owed is on it with [Chase]. Taps carry the row, never a value.
 */
import { describe, expect, it } from "vitest";
import { readMoneyKey } from "../keys";
import type { MoneyItemView } from "../model";
import { lastOccurrence, nextOccurrence, payeeStanding } from "../payees";
import { mondayOf, moneyCard, nextCharge } from "../week";
import type { InvoiceView } from "../week";

let next = 0;
const id = () => {
  next += 1;
  return `00000000-0000-4000-8000-${String(next).padStart(12, "0")}`;
};

function item(
  fields: Partial<MoneyItemView> &
    Pick<MoneyItemView, "kind" | "title" | "amountMinor">
): MoneyItemView {
  return {
    id: id(),
    status: "open",
    currency: "INR",
    source: { kind: "forward" },
    ...fields,
  };
}

// Monday 16 November 2026: the card covers 9 to 15 November, and looks ahead to the 22nd.
const today = "2026-11-16";

const alerts = [
  item({
    kind: "spent",
    title: "Swiggy",
    amountMinor: 125_050,
    day: "2026-11-10",
  }),
  item({
    kind: "spent",
    title: "Uber India",
    amountMinor: 36_700,
    day: "2026-11-12",
    source: { kind: "photo" },
  }),
  item({
    kind: "spent",
    title: "Amazon",
    amountMinor: 300_000,
    day: "2026-11-14",
  }),
  // Outside the week: never counted.
  item({
    kind: "spent",
    title: "Earlier",
    amountMinor: 999_900,
    day: "2026-11-08",
  }),
  item({
    kind: "spent",
    title: "Today",
    amountMinor: 888_800,
    day: "2026-11-16",
  }),
  // Dismissed: not theirs, off every card.
  item({
    kind: "spent",
    title: "Not mine",
    amountMinor: 50_000,
    day: "2026-11-11",
    status: "dismissed",
  }),
];
const netflix = item({
  kind: "price_change",
  title: "Netflix",
  amountMinor: 79_900,
  previousMinor: 64_900,
  day: "2026-12-15",
});
const rent = item({
  kind: "bill",
  title: "Rent",
  amountMinor: 3_200_000,
  day: "2026-11-20",
  upi: "landlord@okhdfc",
});
const sunita = item({
  kind: "payee",
  title: "Sunita",
  amountMinor: 800_000,
  everyDay: 21,
  upi: "sunita@okaxis",
  source: { kind: "their_words" },
});
const owed: InvoiceView = {
  id: id(),
  number: "INV-2627-0007",
  client: "Northwind",
  totalMinor: 5_310_000,
  currency: "INR",
  issuedOn: "2026-10-30",
  dueOn: "2026-11-14",
  status: "sent",
};

describe("the weekly money card", () => {
  const card = moneyCard({
    items: [...alerts, netflix, rent, sunita],
    invoices: [owed],
    today,
    mode: "weekly",
    buttons: true,
    payButtons: true,
  });

  it("adds up exactly: each section's total is the sum of the rows it shows", () => {
    const out = card.rows.filter((row) => row.section === "out");
    expect(out.map((row) => row.amountMinor)).toEqual([
      125_050, 36_700, 300_000,
    ]);
    expect(card.totals.out.get("INR")).toBe(461_750);
    expect(card.text).toContain("Out: ₹4,617.50");
    for (const section of ["out", "due"] as const) {
      const total = card.rows
        .filter((row) => row.section === section)
        .reduce((sum, row) => sum + row.amountMinor, 0);
      expect(card.totals[section].get("INR")).toBe(total);
    }
    expect(card.text).toContain("Due in the next 7 days: ₹40,000.00");
    expect(card.text).not.toContain("Earlier");
    expect(card.text).not.toContain("Not mine");
  });

  it("says where each row came from", () => {
    expect(card.text).toContain(
      "1. Swiggy ₹1,250.50, Tue 10 Nov (from your forward)"
    );
    expect(card.text).toContain(
      "2. Uber India ₹367.00, Thu 12 Nov (from your photo)"
    );
  });

  it("flags the price rise with what a month more costs", () => {
    expect(card.text).toContain(
      "Netflix goes up from ₹649.00 to ₹799.00 a month from 15 Dec (+₹150.00) (from your forward)"
    );
  });

  // Requirement 5 of wave 9 (XJ3): a subscription found in a statement shows its file and line on
  // every card, however far off its next charge, and so does a price change read there.
  it("shows every subscription and price change with where it was read", () => {
    const statement = {
      kind: "statement" as const,
      file: "statement.csv",
      where: "line 4",
      text: "2026-10-20,Figma,-15.00,3893.00",
    };
    const subscriptions = moneyCard({
      items: [
        item({
          kind: "subscription",
          title: "Notion",
          amountMinor: 19_200,
          currency: "USD",
          day: "2026-10-18",
          source: { ...statement, where: "line 3" },
        }),
        // Its next charge is 20 December: nowhere near the week ahead.
        item({
          kind: "subscription",
          title: "Figma",
          amountMinor: 1500,
          currency: "USD",
          day: "2026-10-20",
          source: statement,
        }),
        item({
          kind: "price_change",
          title: "Figma",
          amountMinor: 1500,
          previousMinor: 1200,
          currency: "USD",
          day: "2026-11-01",
          source: statement,
        }),
      ],
      invoices: [],
      today,
      mode: "now",
      buttons: true,
      payButtons: true,
    });
    expect(subscriptions.text).toContain(
      [
        "Subscriptions: $207.00 a month",
        "Figma $15.00 a month (statement.csv, line 4)",
        "Notion $192.00 a month (statement.csv, line 3)",
      ].join("\n")
    );
    expect(subscriptions.text).toContain(
      "Figma goes up from $12.00 to $15.00 a month from 1 Nov (+$3.00) (statement.csv, line 4)"
    );
  });

  it("offers [Pay] only for a row with a UPI ID, and [Paid] beside it", () => {
    const labels = card.buttons?.map((row) =>
      row.map((button) => button.label)
    );
    const rentRow = card.rows.find((row) => row.id === rent.id);
    const sunitaRow = card.rows.find((row) => row.id === sunita.id);
    expect(labels).toContainEqual([
      `Pay ${String(rentRow?.n)}`,
      `Paid ${String(rentRow?.n)}`,
    ]);
    expect(labels).toContainEqual([
      `Pay ${String(sunitaRow?.n)}`,
      `Paid ${String(sunitaRow?.n)}`,
    ]);
    const keys = card.buttons
      ?.flat()
      .map((button) => readMoneyKey(button.value));
    expect(keys).toContainEqual({ of: "item", id: rent.id, action: "pay" });
    expect(keys).toContainEqual({
      of: "invoice",
      id: owed.id,
      action: "chase",
    });
    // Every key fits Telegram's 64 bytes with room for the adapter's mark.
    for (const button of card.buttons?.flat() ?? []) {
      expect(
        new TextEncoder().encode(button.value).byteLength
      ).toBeLessThanOrEqual(62);
    }
  });

  it("offers no [Pay] where the money last mile is off, and keeps [Paid]", () => {
    const off = moneyCard({
      items: [rent],
      invoices: [],
      today,
      mode: "weekly",
      buttons: true,
      payButtons: false,
    });
    expect(off.buttons?.flat().map((button) => button.label)).toEqual([
      "Paid 1",
    ]);
  });

  it("puts an invoice owed on it, overdue, with [Chase]", () => {
    expect(card.text).toContain(
      "Northwind ₹53,100.00 (INV-2627-0007) was due Sat 14 Nov, 2 days overdue"
    );
  });

  it("is empty when there is nothing, so a Monday with nothing sends nothing", () => {
    const empty = moneyCard({
      items: [],
      invoices: [],
      today,
      mode: "weekly",
      buttons: true,
      payButtons: true,
    });
    expect(empty.empty).toBe(true);
    expect(empty.buttons).toBeUndefined();
  });

  it("keeps each currency's total apart", () => {
    const mixed = moneyCard({
      items: [
        item({
          kind: "spent",
          title: "Cafe",
          amountMinor: 8420,
          currency: "AUD",
          day: "2026-11-11",
        }),
        item({
          kind: "spent",
          title: "Chai",
          amountMinor: 2000,
          day: "2026-11-11",
        }),
      ],
      invoices: [],
      today,
      mode: "weekly",
      buttons: false,
      payButtons: false,
    });
    expect(mixed.text).toContain("Out: A$84.20 and ₹20.00");
    expect(mixed.buttons).toBeUndefined();
  });

  it("this week so far, when asked mid-week", () => {
    const now = moneyCard({
      items: alerts,
      invoices: [],
      today: "2026-11-18",
      mode: "now",
      buttons: false,
      payButtons: false,
    });
    expect(now.text.split("\n")[0]).toBe(
      "Your money so far this week, since Mon 16 Nov"
    );
    expect(now.totals.out.get("INR")).toBe(888_800);
  });
});

describe("payees and subscriptions on their days", () => {
  it("falls on the month's last day when the month is shorter", () => {
    expect(nextOccurrence(31, "2026-11-02")).toBe("2026-11-30");
    expect(nextOccurrence(1, "2026-11-02")).toBe("2026-12-01");
    expect(lastOccurrence(31, "2027-02-10")).toBe("2027-01-31");
  });

  it("is due in the week before its day, overdue in the week after, and settled once paid", () => {
    const since = "2026-10-01";
    expect(payeeStanding({ everyDay: 1, since, today: "2026-11-27" })).toEqual({
      state: "due",
      day: "2026-12-01",
    });
    expect(payeeStanding({ everyDay: 1, since, today: "2026-12-03" })).toEqual({
      state: "overdue",
      day: "2026-12-01",
    });
    expect(
      payeeStanding({
        everyDay: 1,
        since,
        today: "2026-12-03",
        paidDay: "2026-12-01",
      }).state
    ).toBe("settled");
    // Set up after its day this month: nothing is owed for it.
    expect(
      payeeStanding({ everyDay: 1, since: "2026-12-02", today: "2026-12-03" })
        .state
    ).toBe("settled");
  });

  it("estimates a subscription's next charge a month after its last", () => {
    expect(nextCharge("2026-10-05", "2026-11-17")).toBe("2026-12-05");
    expect(nextCharge("2026-01-31", "2026-02-10")).toBe("2026-02-28");
    expect(mondayOf("2026-11-22")).toBe("2026-11-16");
  });
});
