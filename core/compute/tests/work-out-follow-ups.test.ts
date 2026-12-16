/**
 * nx-figures, OWN211 to OWN216: the figures verifier's lows on v0.33.22's counts, dates and bases,
 * each closed for its class. A count by a field never marks a record whose field nothing says as
 * not counted; a count of none stands only as our code can show it; the days between two dates say
 * how they were counted; a negation in a later sentence is held both ways; and a grid's cell holds
 * the basis past its figure's clause in value mode too. Made-up records and pages.
 */
import { describe, expect, it } from "vitest";
import { tokensOf } from "../amounts";
import {
  countListed,
  countWaysIn,
  countWorked,
  daysBetween,
  listPassageOf,
  rederiveCount,
  wholeDateOf,
} from "../work-out";
import { statesByForm, statesOnlyWhatStood } from "../../orchestration/fan-in";

/** A whole list of mail, one row of it held by the content screen: its row, ids, date and notice. */
const withHeld = JSON.stringify({
  listed_whole: ["messages"],
  messages: [
    { from: "Ann <ann@y.example>", subject: "Lunch" },
    { from: "Tom Smith <tom@x.example>", subject: "Invoice INV-7" },
    {
      row: 3,
      id: "18c2f0a9be41d7aa",
      date: "2026-11-30",
      notice: "Held back for safety",
    },
  ],
});

const mails = JSON.stringify({
  listed_whole: ["messages"],
  messages: [
    { from: "Ann <ann@y.example>", to: "tom@x.example" },
    { from: "Tom Smith <tom@q.example>", to: "me@z.example" },
    { from: "Ann <ann@y.example>", to: "me@z.example" },
  ],
});

const from = (is: string) => ({ field: ["from"], is });

describe("a count by a field never marks a record whose field nothing says (OWN211)", () => {
  it("refuses a count by a field a held row has lost, and counts the whole list as before", () => {
    // Before: { records: 3, counted: 1 }, the held row shown as "not counted: from: none".
    expect(
      countListed(withHeld, {
        path: ["messages"],
        where: from("Tom Smith <tom@x.example>"),
      })
    ).toEqual({ worked: false, why: "field_unknown" });
    expect(
      listPassageOf(
        {
          path: "messages",
          where: { field: "from", is: "Tom Smith <tom@x.example>" },
          listed: { records: 3, counted: 1, values: [] },
        },
        withHeld,
        { screenChars: 1000 }
      )
    ).toBeUndefined();
    // The whole list, unfiltered, is all of it, the held row included.
    expect(countListed(withHeld, { path: ["messages"] })).toMatchObject({
      worked: true,
      records: 3,
      counted: 3,
    });
  });

  it("re-derives no count by a field some record holds no plain value in", () => {
    expect(
      countWaysIn(withHeld).map(({ where, listed }) => [where, listed.counted])
    ).toEqual([[undefined, 3]]);
    expect(
      rederiveCount({
        target: tokensOfCount("1"),
        reads: [{ id: "m1", text: withHeld }],
      })
    ).toEqual([]);
    expect(
      rederiveCount({
        target: tokensOfCount("3"),
        reads: [{ id: "m1", text: withHeld }],
      })
    ).toHaveLength(1);
  });
});

/** A count as the reader reads one. */
function tokensOfCount(written: string) {
  const [token] = tokensOf(`${written} emails`);
  if (token?.class !== "figure") throw new Error("No count.");
  return token.figure;
}

describe("a count of none stands only as our code can show it (OWN212)", () => {
  it("refuses a value named loosely and hands back the values the field holds", () => {
    for (const loose of ["tom", "Tom Smith", "tom@q.example", "ann"]) {
      const counted = countListed(mails, {
        path: ["messages"],
        where: from(loose === "ann" ? "ann@y" : loose),
      });
      expect(counted).toEqual({
        worked: false,
        why: "no_match",
        values: [
          ["ann <ann@y.example>", 2],
          ["tom smith <tom@q.example>", 1],
        ],
      });
    }
    // The exact value counts.
    expect(
      countListed(mails, {
        path: ["messages"],
        where: from("Tom Smith <tom@q.example>"),
      })
    ).toMatchObject({ worked: true, counted: 1 });
  });

  it("says a true none where the list writes the value exactly in another field, and shows it", () => {
    const none = countListed(mails, {
      path: ["messages"],
      where: from("tom@x.example"),
    });
    expect(none).toMatchObject({
      worked: true,
      records: 3,
      counted: 0,
      none: "named_elsewhere",
    });
    if (!none.worked) throw new Error("Refused.");
    const where = { field: "from", is: "tom@x.example" };
    expect(countWorked(none, { path: "messages", where }).shown).toBe(
      'the records listed under messages whose from is "tom@x.example", counted; none of them holds it, and "tom@x.example" is written in another field of this list'
    );
    expect(
      listPassageOf({ path: "messages", where, listed: none }, mails, {
        screenChars: 1000,
      })?.passage
    ).toContain("0 of them; none of them holds it");
  });

  it("says a true none where every value the field holds is shown beside it", () => {
    const invited = JSON.stringify({
      listed_whole: ["attendees"],
      attendees: [
        { email: "ana@n.example", responseStatus: "accepted" },
        { email: "ben@n.example", responseStatus: "needsAction" },
        { email: "cy@n.example", responseStatus: "accepted" },
      ],
    });
    const where = { field: ["responseStatus"], is: "declined" };
    const none = countListed(invited, { path: ["attendees"], where });
    expect(none).toMatchObject({
      worked: true,
      counted: 0,
      none: "every_value_shown",
    });
    if (!none.worked) throw new Error("Refused.");
    expect(
      countWorked(none, {
        path: "attendees",
        where: { field: "responseStatus", is: "declined" },
      }).shown
    ).toContain(
      'none of them holds it, and every value its responseStatus holds is "accepted" (2), "needsaction" (1)'
    );
    // A value apart from one the field holds only by spacing, marks, case or its ending is named
    // loosely (OWN233): refused, with the values handed back to count again by an exact one.
    for (const loose of [
      "needs action",
      "needs-action",
      "Needs Action",
      "accept",
      "needs",
    ]) {
      expect({
        loose,
        counted: countListed(invited, {
          path: ["attendees"],
          where: { field: ["responseStatus"], is: loose },
        }),
      }).toEqual({
        loose,
        counted: {
          worked: false,
          why: "no_match",
          values: [
            ["accepted", 2],
            ["needsaction", 1],
          ],
        },
      });
    }
    expect(
      countListed(mails, { path: ["messages"], where: from("tomsmith") })
    ).toMatchObject({
      worked: false,
      why: "no_match",
    });
    expect(
      countListed(mails, { path: ["messages"], where: from("tom smi") })
    ).toMatchObject({
      worked: false,
      why: "no_match",
    });
    // Too many values to show every one, and none written elsewhere: refused.
    const many = JSON.stringify({
      listed_whole: ["messages"],
      messages: Array.from({ length: 9 }, (_, at) => ({
        from: `Person ${String.fromCodePoint(97 + at)} <p${String(at)}@k.example>`,
      })),
    });
    expect(
      countListed(many, { path: ["messages"], where: from("jane@q.example") })
    ).toMatchObject({ worked: false, why: "no_match" });
  });
});

describe("the days between two dates say how they were counted (OWN213)", () => {
  const first = wholeDateOf({ year: 2026, month: 12, day: 3 });
  const last = wholeDateOf({ year: 2026, month: 12, day: 7 });
  if (first === undefined || last === undefined) throw new Error("No date.");
  const shown = { from: "3 December 2026", to: "7 December 2026" };

  it("counts nights by default and says the first day is not counted", () => {
    const nights = daysBetween(first, last, shown);
    expect(nights.written).toBe("4 days");
    expect(nights.shown).toBe(
      "from 3 December 2026 to 7 December 2026, the first day not counted, as nights are: each day after 3 December 2026 up to and including 7 December 2026"
    );
  });

  it("counts both ends where named so, and says both are counted", () => {
    const days = daysBetween(first, last, shown, "both_ends");
    expect(days.written).toBe("5 days");
    expect(days.shown).toBe(
      "from 3 December 2026 to 7 December 2026, both 3 December 2026 and 7 December 2026 counted"
    );
    expect(daysBetween(first, first, shown, "both_ends").written).toBe("1 day");
    expect(daysBetween(last, first, shown, "both_ends").written).toBe(
      "-5 days"
    );
  });
});

describe("a negation in a later sentence is held both ways (OWN215)", () => {
  it("never stands on a source that writes a negation the claim drops", () => {
    expect(
      statesByForm("Rent is $2,000 a month. Bills included.", [
        "Rent $2,000 a month. Bills not included.",
      ])
    ).toBe(false);
    expect(
      statesByForm("Rent is $2,000 a month. Bills are included.", [
        "Rent $2,000 a month. Bills are not included.",
      ])
    ).toBe(false);
    expect(
      statesByForm("The deposit is A$500. Refundable.", [
        "Deposit A$500, non-refundable. Refundable: shoes and bags.",
      ])
    ).toBe(false);
    expect(
      statesByForm("Rent is €2.000 a month. Bills included.", [
        "Rent €2.000 a month. Bills nicht included.",
      ])
    ).toBe(false);
  });

  it("never stands where the claim writes a negation its source does not", () => {
    expect(
      statesByForm("Rent is $2,000 a month. Bills not included.", [
        "Rent $2,000 a month. Bills not included and not water.",
      ])
    ).toBe(true);
    expect(
      statesByForm("Rent is $2,000 a month. Bills not included.", [
        "Rent $2,000 a month. Bills included.",
      ])
    ).toBe(false);
  });

  it("stands where the claim keeps the source's negation, or writes nothing after", () => {
    expect(
      statesByForm("Rent is $2,000 a month. Bills not included.", [
        "Rent $2,000 a month. Bills not included.",
      ])
    ).toBe(true);
    expect(
      statesByForm("Rent is $2,000 a month. Bills included.", [
        "Rent $2,000 a month. Bills included.",
      ])
    ).toBe(true);
    expect(
      statesByForm("Rent is $2,000 a month.", [
        "Rent $2,000 a month. Bills not included.",
      ])
    ).toBe(true);
  });

  it("never holds a true claim on a negation the source writes in a sentence the claim leaves out (OWN232)", () => {
    for (const [claim, source] of [
      [
        "£29 a month. Bills included.",
        "£29 a month. Bills included. No pets allowed.",
      ],
      [
        "£29 a month. Cancel anytime.",
        "£29 a month. Cancel anytime. Not available in Ireland.",
      ],
      [
        "£29 a month. Returns accepted.",
        "£29 a month. Returns accepted. No returns on sale items.",
      ],
    ] as const) {
      expect({ source, stands: statesByForm(claim, [source]) }).toEqual({
        source,
        stands: true,
      });
    }
  });

  it("still holds a negation within the sentences that carry the claim's words (OWN232's other half)", () => {
    expect(
      statesByForm("£29 a month. Bills included.", [
        "£29 a month. Bills not included. Pets allowed.",
      ])
    ).toBe(false);
    expect(
      statesByForm("£29 a month. Bills included.", [
        "£29 a month. Bills included. Bills not included for short stays.",
      ])
    ).toBe(false);
    expect(
      statesByForm("£29 a month. Pets not allowed.", [
        "£29 a month. Pets allowed. Not in Ireland.",
      ])
    ).toBe(false);
  });

  it("holds a negation or a cut written in Hinglish, a Nordic language or as 'hardly' or 'except' (OWN240)", () => {
    for (const source of [
      "£29 a month. Bills included nahi.",
      "£29 a month. Bills hardly ever included.",
      "£29 a month. Bills included except electricity.",
      "£29 a month. Bills inte included.",
      "£29 a month. Bills ikke included.",
    ]) {
      expect({
        source,
        stands: statesByForm("£29 a month. Bills included.", [source]),
      }).toEqual({ source, stands: false });
    }
    expect(
      statesByForm("£29 a month. Bills included except electricity.", [
        "£29 a month. Bills included except electricity.",
      ])
    ).toBe(true);
  });

  it("holds a word in another script it cannot read, for the decision layer to read", () => {
    expect(
      statesByForm("Rent is $2,000 a month. Bills included.", [
        "Rent $2,000 a month. Bills included नहीं.",
      ])
    ).toBe(false);
  });
});

describe("a grid's cell holds the basis past its figure's clause in value mode too (OWN216)", () => {
  const page = "Pro: $20 a month, billed annually.";

  it("never stands on another basis where value mode decides alone", () => {
    expect(
      statesOnlyWhatStood("Pro is $20 a month, billed monthly.", [page], {
        basis: true,
      })
    ).toBe(false);
  });

  it("stands on the same basis, or with none written", () => {
    expect(
      statesOnlyWhatStood("Pro is $20 a month, billed annually.", [page], {
        basis: true,
      })
    ).toBe(true);
    expect(
      statesOnlyWhatStood("Pro is $20 a month.", [page], { basis: true })
    ).toBe(true);
  });

  it("leaves a line the decision layer reads after it as before", () => {
    expect(
      statesOnlyWhatStood("Pro is $20 a month, billed monthly.", [page])
    ).toBe(true);
  });
});
