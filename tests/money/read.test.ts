/**
 * Reading money out of a forward by code (decisions AC2 and MO2): bank alerts as Indian banks write
 * them, never the balance at their end; a price notice's old and new price; a bill's due day and
 * UPI ID; and a photo's values checked as if they were written.
 */
import { describe, expect, it } from "vitest";
import { daysIn, moneyInPhoto, moneyInWords } from "@core/money/read";
import {
  bareSite,
  cancelSiteOf,
  sourceLineHolds,
  statementSubscriptionsSchema,
} from "@core/money/subscriptions";
import { moneyDesk } from "@config/money";
import { protectionAlert, worthAClaim } from "@core/money/protect";
import { chaserMessage, nextChaseAt } from "@core/money/chasers";

const options = {
  today: "2026-11-16",
  currency: "INR",
  dayFirst: true,
} as const;

describe("money in a forward", () => {
  it("reads a UPI debit alert: the amount, the day, and who it went to, never the balance", () => {
    const read = moneyInWords(
      "Rs.1,250.50 debited from a/c **1234 on 10-11-26 to VPA swiggy@axisbank(UPI Ref No 631245789012). Avl Bal Rs 45,210.75. Not you? Call 18002586161",
      options
    );
    expect(read).toMatchObject({
      kind: "spent",
      title: "Swiggy",
      amountMinor: 125_050,
      currency: "INR",
      day: "2026-11-10",
    });
  });

  it("reads alerts written other ways", () => {
    expect(
      moneyInWords(
        "ICICI Bank Acct XX123 debited for Rs 367.00 on 12-Nov-26; UBER INDIA credited. UPI:631245. Call 18002662 for dispute.",
        options
      )
    ).toMatchObject({
      kind: "spent",
      title: "Uber India",
      amountMinor: 36_700,
      day: "2026-11-12",
    });
    expect(
      moneyInWords(
        "Dear UPI user A/C X1234 debited by Rs 3000.00 on date 14Nov26 trf to AMAZON Refno 631245. If not u? call 1800111109. -SBI",
        options
      )
    ).toMatchObject({
      kind: "spent",
      title: "Amazon",
      amountMinor: 300_000,
      day: "2026-11-14",
    });
    expect(
      moneyInWords(
        "Your A/c XX7781 is credited with INR 53,100.00 on 13-11-2026 from NORTHWIND DESIGN. Avl bal INR 1,02,334.00",
        options
      )
    ).toMatchObject({
      kind: "received",
      amountMinor: 5_310_000,
      day: "2026-11-13",
    });
  });

  it("reads a price notice's old and new price, and the service", () => {
    const read = moneyInWords(
      "Hi Asha, we're writing to let you know that the price of your Netflix Standard plan is changing from ₹649 to ₹799 a month, starting with your billing date on 15 December.",
      options
    );
    expect(read).toMatchObject({
      kind: "price_change",
      title: "Netflix",
      previousMinor: 64_900,
      amountMinor: 79_900,
      day: "2026-12-15",
    });
  });

  it("reads a bill with its due day and the UPI ID written in it", () => {
    const read = moneyInWords(
      "Rent ₹32,000 due on 5 Dec, UPI landlord@okhdfc",
      options
    );
    expect(read).toMatchObject({
      kind: "bill",
      title: "Rent",
      amountMinor: 3_200_000,
      day: "2026-12-05",
      upi: "landlord@okhdfc",
    });
  });

  it("reads nothing from words with no amount, or no way to tell what it is", () => {
    expect(moneyInWords("see you at 5", options)).toBeUndefined();
    expect(moneyInWords("the flat is 1203", options)).toBeUndefined();
    expect(moneyInWords("₹500 lol", options)).toBeUndefined();
  });

  it("puts a day without a year on the right side of today", () => {
    expect(daysIn("on 20 Nov", { ...options, ahead: false })).toEqual([
      "2025-11-20",
    ]);
    expect(daysIn("on 20 Nov", { ...options, ahead: true })).toEqual([
      "2026-11-20",
    ]);
    expect(
      daysIn("12/11/2026", { ...options, ahead: false, dayFirst: false })
    ).toEqual(["2026-12-11"]);
  });
});

describe("money in a photo", () => {
  it("keeps what checks, and drops a figure that is no figure or a day ahead for money that moved", () => {
    expect(
      moneyInPhoto(
        {
          kind: "debit",
          amount: "₹3,000.00",
          date: "14 Nov 2026",
          party: "AMAZON PAY",
        },
        { ...options, currency: "INR" }
      )
    ).toMatchObject({
      kind: "spent",
      title: "Amazon Pay",
      amountMinor: 300_000,
      day: "2026-11-14",
    });
    expect(
      moneyInPhoto(
        { kind: "debit", amount: "3000", date: "14 Nov 2026" },
        { ...options, currency: "INR" }
      )
    ).toBeUndefined();
    expect(
      moneyInPhoto(
        { kind: "debit", amount: "₹10", date: "20 Dec 2026" },
        { ...options, currency: "INR" }
      )
    ).toBeUndefined();
    expect(
      moneyInPhoto(
        { kind: "bill", amount: "₹2,340", date: "25 Nov", upi: "not an id" },
        { ...options, currency: "INR" }
      )
    ).toMatchObject({
      kind: "bill",
      amountMinor: 234_000,
      day: "2026-11-25",
      upi: undefined,
    });
  });
});

describe("subscriptions from a statement", () => {
  it("holds a CSV line to the very line, and a PDF's to its page", () => {
    const statement =
      "date,description,amount_usd,balance_usd\n2026-08-05,Notion,-96.00,45184.91\n";
    expect(
      sourceLineHolds({
        where: "line 2",
        text: "2026-08-05,Notion,-96.00,45184.91",
        statement,
      })
    ).toBe(true);
    expect(
      sourceLineHolds({
        where: "line 2",
        text: "2026-08-05,Notion,-192.00,45184.91",
        statement,
      })
    ).toBe(false);
    expect(
      sourceLineHolds({
        where: "page 1",
        text: "Notion -192.00",
        statement: "05 Aug Notion   -96.00 45,184.91",
      })
    ).toBe(false);
    expect(
      sourceLineHolds({
        where: "page 1",
        text: "Notion -96.00",
        statement: "05 Aug Notion -96.00 45,184.91",
      })
    ).toBe(true);
  });

  // Finding 220 (cold audit, 2026-11-18): only the line was checked; the payee and the amount
  // came from the job's file unchecked, so a true line could carry a made-up amount or payee.
  it("holds the payee and the amount to that line too", () => {
    const statement =
      "date,description,amount_usd,balance_usd\n2026-08-05,Notion,-96.00,45184.91\n";
    const line = {
      where: "line 2",
      text: "2026-08-05,Notion,-96.00,45184.91",
      statement,
    };
    expect(sourceLineHolds({ ...line, payee: "Notion", lastMinor: 9600 })).toBe(
      true
    );
    expect(
      sourceLineHolds({ ...line, payee: "Notion", lastMinor: 19_200 })
    ).toBe(false);
    expect(
      sourceLineHolds({ ...line, payee: "Netflix", lastMinor: 9600 })
    ).toBe(false);
    expect(
      sourceLineHolds({
        where: "page 1",
        text: "Spotify Premium 1,299.00",
        statement: "05 Aug Spotify Premium 1,299.00 45,184.91",
        payee: "Spotify",
        lastMinor: 129_900,
      })
    ).toBe(true);
  });

  it("reads the job's file only in its own shape", () => {
    expect(
      statementSubscriptionsSchema.safeParse({
        version: 1,
        currency: "USD",
        subscriptions: [
          {
            payee: "Notion",
            usual_minor: 9600,
            last_minor: 19_200,
            last_date: "2026-10-05",
            months: ["2026-08", "2026-09", "2026-10"],
            charges: 3,
            price_change: {
              from_minor: 9600,
              to_minor: 19_200,
              month: "2026-10",
            },
            duplicate: false,
            source: {
              file: "transactions-aug-oct.csv",
              where: "line 160",
              text: "2026-10-05,Notion,-192.00,1.00",
            },
          },
        ],
      }).success
    ).toBe(true);
    expect(
      statementSubscriptionsSchema.safeParse({
        version: 1,
        currency: "USD",
        subscriptions: [{ payee: "x" }],
      }).success
    ).toBe(false);
  });

  it("cancels a known service on the config's site, and takes only a bare host for another", () => {
    expect(cancelSiteOf("Netflix", moneyDesk.cancelSites)).toBe("netflix.com");
    expect(cancelSiteOf("Some Gym", moneyDesk.cancelSites)).toBeUndefined();
    expect(bareSite("https://www.cultfit.com/account?x=1")).toBe("cultfit.com");
    expect(bareSite("javascript:alert(1)")).toBeUndefined();
  });
});

describe("price protection and chasers", () => {
  it("tells them once a drop is worth a claim, and how to claim", () => {
    expect(
      worthAClaim({ paidMinor: 499_900, nowMinor: 379_900, floorBp: 100 })
    ).toBe(true);
    expect(
      worthAClaim({ paidMinor: 499_900, nowMinor: 497_900, floorBp: 100 })
    ).toBe(false);
    const line = protectionAlert({
      item: "Sony WH-1000XM5",
      site: "shop.test",
      paidMinor: 499_900,
      nowMinor: 379_900,
      currency: "INR",
      until: "2026-11-20",
    });
    expect(line).toMatch(/^It dropped ₹1,200 inside your return window/u);
    expect(line).toContain(
      "To claim: ask shop.test to refund the ₹1,200 difference"
    );
  });

  it("chases the day after it was due, then weekly, three at most, at nine on their clock", () => {
    const config = moneyDesk.chasers;
    const first = nextChaseAt({
      dueOn: "2026-11-14",
      chased: 0,
      zone: "Asia/Kolkata",
      config,
    });
    expect(new Date(first ?? 0).toISOString()).toBe("2026-11-15T03:30:00.000Z");
    const third = nextChaseAt({
      dueOn: "2026-11-14",
      chased: 2,
      zone: "Asia/Kolkata",
      config,
    });
    expect(new Date(third ?? 0).toISOString()).toBe("2026-11-29T03:30:00.000Z");
    expect(
      nextChaseAt({
        dueOn: "2026-11-14",
        chased: 3,
        zone: "Asia/Kolkata",
        config,
      })
    ).toBeUndefined();
    const message = chaserMessage({
      number: "INV-2627-0007",
      client: "Northwind",
      clientEmail: "accounts@northwind.example",
      totalMinor: 5_310_000,
      currency: "INR",
      issuedOn: "2026-10-30",
      dueOn: "2026-11-14",
      sellerName: "Asha Design Studio",
      sellerUpi: "asha@okhdfc",
    });
    expect(message).toContain(
      "Northwind hasn't paid INV-2627-0007 (₹53,100.00), due Sat 14 Nov."
    );
    expect(message).toContain("ready to go to accounts@northwind.example");
    expect(message).toContain("You can pay by UPI to asha@okhdfc.");
  });
});
